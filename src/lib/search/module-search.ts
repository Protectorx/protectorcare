/**
 * Module search — the pure, testable half of GlobalSearch.
 *
 *   rankModules(query, modules)          → scored, ordered matches (no visibility rules)
 *   filterModulesForUser(modules, ctx)   → the modules THIS user may open (mirrors AppSidebar)
 *   searchModules(query, ctx, limit)     → filter + rank, what the header search box uses
 *
 * The visibility rules deliberately mirror src/components/AppSidebar.tsx so search never advertises
 * a door the sidebar hides (a route the user would just bounce off). If the sidebar's rules change,
 * change them here too — the unit test in src/test/global-search.test.ts pins the current ones.
 */
import { MODULE_REGISTRY, type ERPModule } from "@/lib/modules";
import { ALWAYS_OFFERED_MODULE_IDS } from "@/lib/module-visibility";

export interface ModuleMatch {
  module: ERPModule;
  /** Higher is better. 0 means "no match" and is never returned. */
  score: number;
}

export interface ModuleVisibilityContext {
  /** From useTenantModules(): tenant enablement + plan tier + dependency closure. */
  isModuleEnabled: (moduleId: string) => boolean;
  /** From useAuth().roles (app_role values; may also contain auditor/family/client). */
  roles: readonly string[];
  /** useAuth().isReadOnly — auditors see every installed module, like the sidebar. */
  isReadOnly?: boolean;
  /** tenant.is_platform — only the PRTCAS umbrella tenant gets the App Store. */
  isPlatformTenant?: boolean;
  /** useComplianceDocsAccess().eligible — the legal doc store is registered-provider-admin only. */
  canSeeComplianceDocs?: boolean;
}

// ── Visibility (mirrors AppSidebar) ────────────────────────────────────────────

/** Sidebar groups whose routes are all gated to MANAGER_ROLES. */
const MANAGER_ONLY_CATEGORIES = new Set<ERPModule["category"]>(["finance", "hr", "platform"]);
/** Core modules in a manager-only category that every signed-in user nevertheless has. */
const EVERYONE_CORE_IDS = new Set(["dashboard", "settings"]);
/** Routes that demand company_admin/platform_admin (tile ↔ route-gate parity). */
const ADMIN_ONLY_IDS = new Set(["install", "monitoring", "enterprise", "data-migration", "admin", "webhooks"]);
/** Never a search destination: the family portal is a separate login, not a staff module. */
const HIDDEN_IDS = new Set(["family-portal"]);
/** A worker-only account (employee role, nothing higher) gets exactly these. */
const WORKER_ALLOWED_IDS = new Set(["worker-portal", "settings"]);

export function filterModulesForUser(modules: readonly ERPModule[], ctx: ModuleVisibilityContext): ERPModule[] {
  const roles = ctx.roles ?? [];
  const has = (r: string) => roles.includes(r);
  const isAdmin = has("company_admin") || has("platform_admin");
  const isManagerPlus = isAdmin || has("manager");
  const isWorkerOnly = roles.length > 0 && has("employee") && !isManagerPlus;
  const readOnly = !!ctx.isReadOnly;

  return modules.filter((m) => {
    if (m.status !== "installed") return false;
    if (HIDDEN_IDS.has(m.id)) return false;
    // workers always have the worker portal, whatever is switched on (Q70, module-visibility.ts)
    if (!readOnly && !ctx.isModuleEnabled(m.id) && !ALWAYS_OFFERED_MODULE_IDS.has(m.id)) return false;
    if (isWorkerOnly && !WORKER_ALLOWED_IDS.has(m.id)) return false;
    if (readOnly) return true; // auditors review everything the tenant has installed

    if (MANAGER_ONLY_CATEGORIES.has(m.category) && !EVERYONE_CORE_IDS.has(m.id) && !isManagerPlus) return false;
    if (ADMIN_ONLY_IDS.has(m.id) && !isAdmin) return false;
    if (m.id === "app-store" && !(isAdmin && ctx.isPlatformTenant)) return false;
    if (m.id === "worker-portal" && !(isAdmin || has("employee"))) return false;
    if (m.id === "auditor-portal" && !(isAdmin || has("auditor"))) return false;
    if (m.id === "compliance-docs" && !ctx.canSeeComplianceDocs) return false;
    return true;
  });
}

// ── Ranking ────────────────────────────────────────────────────────────────────

export function normaliseQuery(q: string): string {
  return (q ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/** Every character of `q` appears in `s` in order (typo-tolerant "rstrng" → "rostering"). */
function isSubsequence(q: string, s: string): boolean {
  let i = 0;
  for (let j = 0; j < s.length && i < q.length; j++) if (s[j] === q[i]) i++;
  return i === q.length;
}

/**
 * Score one module against a query. Tiers, best first:
 *  100 exact name/id · 90 name prefix · 80 name word-prefix · 70 name contains · 60 id contains ·
 *  50 description word-prefix · 40 description contains · 30 every query word prefixes something ·
 *  20 fuzzy subsequence of the name (3+ chars only, so short queries don't match everything).
 */
export function scoreModule(query: string, m: ERPModule): number {
  const q = normaliseQuery(query);
  if (!q) return 0;
  const name = m.name.toLowerCase();
  const id = m.id.toLowerCase();
  const desc = m.description.toLowerCase();
  const nameWords = words(name);
  const descWords = words(desc);

  if (name === q || id === q) return 100;
  if (name.startsWith(q)) return 90;
  if (nameWords.some((w) => w.startsWith(q))) return 80;
  if (name.includes(q)) return 70;
  if (id.includes(q.replace(/ /g, "-")) || id.includes(q)) return 60;
  if (descWords.some((w) => w.startsWith(q))) return 50;
  if (desc.includes(q)) return 40;

  const qWords = words(q);
  if (qWords.length > 1) {
    const hayWords = words(`${name} ${id} ${desc}`);
    if (qWords.every((qw) => hayWords.some((hw) => hw.startsWith(qw)))) return 30;
  }
  const compact = q.replace(/ /g, "");
  if (compact.length >= 3 && isSubsequence(compact, name.replace(/[^a-z0-9]/g, ""))) return 20;
  return 0;
}

export function rankModules(query: string, modules: readonly ERPModule[] = MODULE_REGISTRY, limit = 6): ModuleMatch[] {
  const q = normaliseQuery(query);
  if (!q) return [];
  return modules
    .map((module) => ({ module, score: scoreModule(q, module) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || a.module.name.localeCompare(b.module.name))
    .slice(0, Math.max(0, limit));
}

export function searchModules(query: string, ctx: ModuleVisibilityContext, limit = 6): ModuleMatch[] {
  return rankModules(query, filterModulesForUser(MODULE_REGISTRY, ctx), limit);
}
