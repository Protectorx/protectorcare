// Which registry modules a login may be offered: the rule the sidebar applies to its module links, shared with the
// Ctrl+K command palette (board task Q62), so that both list only modules whose page opens for that login.
import type { ERPModule } from "@/lib/modules";
import { routeAdmits } from "@/lib/route-roles";
import { routeModuleOn } from "@/lib/route-modules";

// Registry modules that are PRTCAS platform operations in the design's restricted list.
export const PRTCAS_ONLY_MODULE_IDS = new Set(["monitoring"]);

// Workers (the employee role only) are offered their own portal, their team's chat, the knowledge base (procedures
// they must read and confirm) and their settings.
export const WORKER_ALLOWED_IDS = new Set(["worker-portal", "settings", "discuss", "knowledge"]);

// Modules a login is offered whatever the organisation has switched on: workers always have the worker portal, even
// with Client Management off (owner decision, 26 Dec 2026, Q70); its route (/worker) needs no module either.
export const ALWAYS_OFFERED_MODULE_IDS = new Set(["worker-portal"]);

// Route-gate parity (audit fix): these tiles' ROUTES demand roles beyond `manager`, but the tiles rendered for
// managers anyway, and clicking one ejected the user from the app. Tile visibility must match the route's gate.
const ADMIN_ONLY_TILE_IDS = new Set(["install", "monitoring", "enterprise", "data-migration"]);

export interface ModuleViewer {
  roles: string[];
  /** A live auditor: every installed module, read-only. */
  isReadOnly: boolean;
  devBypass: boolean;
  isModuleEnabled: (id: string) => boolean;
  /** A PRTCAS operator in the PRTCAS workspace view. */
  prtcasView: boolean;
  canSeeComplianceDocs: boolean;
}

export function isWorkerOnlyLogin(roles: string[], devBypass: boolean): boolean {
  return !devBypass && roles.length > 0 && roles.includes("employee")
    && !roles.includes("manager") && !roles.includes("company_admin") && !roles.includes("platform_admin");
}

function tileMatchesRouteGate(id: string, v: ModuleViewer): boolean {
  if (v.devBypass || v.isReadOnly) return true;
  const isAdmin = v.roles.includes("company_admin") || v.roles.includes("platform_admin");
  if (ADMIN_ONLY_TILE_IDS.has(id)) return isAdmin;
  // /worker admits employees (and admins via ?admin_preview=1); a plain manager is rejected.
  if (id === "worker-portal") return isWorkerOnlyLogin(v.roles, v.devBypass) || isAdmin || v.roles.includes("employee");
  // /auditor admits auditors and admins.
  if (id === "auditor-portal") return isAdmin || v.roles.includes("auditor");
  return true;
}

/** Whether a module may be offered to this login: installed; switched on for the organisation, and so is the module
 *  its route needs (route-modules.ts, Q69; live auditors see every installed module, and ALWAYS_OFFERED_MODULE_IDS
 *  need no switch, Q70); PRTCAS-only modules in the
 *  PRTCAS view; the compliance-docs store for eligible admins; a worker's own short list; and a page whose route gate
 *  admits one of the login's roles (route-roles.ts, Q14). */
export function moduleOpensFor(m: ERPModule, v: ModuleViewer): boolean {
  if (m.status !== "installed") return false;
  if (!(v.isReadOnly || ALWAYS_OFFERED_MODULE_IDS.has(m.id)
        || (v.isModuleEnabled(m.id) && routeModuleOn(m.route, v.isModuleEnabled)))) return false;
  if (PRTCAS_ONLY_MODULE_IDS.has(m.id) && !(v.prtcasView || v.isReadOnly)) return false;
  if (m.id === "compliance-docs" && !(v.canSeeComplianceDocs || v.devBypass)) return false;
  if (isWorkerOnlyLogin(v.roles, v.devBypass) && !WORKER_ALLOWED_IDS.has(m.id)) return false;
  if (!tileMatchesRouteGate(m.id, v)) return false;
  return v.isReadOnly || v.devBypass || routeAdmits(m.route, v.roles);
}
