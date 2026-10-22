// Provider workspace — Desktop design → Provider Operations. Pure shaping only: the plan-gated
// sidebar config, the intake-pipeline board, the care-plan chain steps, the compliance register
// and the costing summary. Data comes from hooks/use-provider-workspace.
import type { TagTone } from "@/components/workspace/primitives";
import type { RegisterRow } from "@/lib/service-agreements";
import { FLAG_LABEL, type RosterFlag } from "@/lib/roster";

// ── sidebar ───────────────────────────────────────────────────────────────────────────────────────

export type ProviderBadgeKey = "careplan" | "agreements" | "roster" | "compliance" | "reviews" | "portals";

export interface ProviderNavEntry {
  id: string;
  label: string;
  route: string;
  /** Registry module the entry follows; omitted = always shown. */
  moduleId?: string;
  /** Shown only while Laya is switched on for the tenant. */
  requiresLaya?: boolean;
  badge?: ProviderBadgeKey;
}

/** "Care Operations" — the design's eight sections, each gated by the module it runs on. */
export const PROVIDER_CARE_OPS: ProviderNavEntry[] = [
  { id: "pipeline", label: "Intake pipeline", route: "/ops/pipeline", moduleId: "crm" },
  { id: "careplan", label: "Care plan intake", route: "/ops/care-plan", moduleId: "client-management", badge: "careplan" },
  { id: "agreements2", label: "Service agreements", route: "/ops/agreements", moduleId: "client-management", badge: "agreements" },
  { id: "roster", label: "Roster builder", route: "/ops/roster", moduleId: "planning", badge: "roster" },
  { id: "compliance", label: "Compliance register", route: "/ops/compliance", moduleId: "compliance-docs", badge: "compliance" },
  { id: "costing", label: "Costing & invoicing", route: "/ops/costing", moduleId: "timesheets" },
  { id: "capacity", label: "Capacity", route: "/ops/capacity", moduleId: "planning" },
  { id: "reviews", label: "Plan reviews", route: "/ops/reviews", moduleId: "client-management", badge: "reviews" },
];

export const PROVIDER_PORTALS: ProviderNavEntry = { id: "portals", label: "Portals", route: "/portals", badge: "portals" };

/** The design's module groups, in order, as registry module ids. A group shows only when at least
 *  one of its modules is enabled for the tenant (the plan decides what can be enabled). */
export const PROVIDER_MODULE_GROUPS: Array<{ key: string; label: string; moduleIds: string[] }> = [
  { key: "care", label: "Care modules", moduleIds: ["manager-dashboard", "sil-homes", "auditor-portal", "field-service", "appointments"] },
  { key: "finance", label: "Finance insights", moduleIds: ["funding-periods", "finance", "subscriptions"] },
  { key: "hr", label: "Human Resources", moduleIds: ["hr", "recruitment", "onboarding-approvals", "time-off", "attendances", "payroll", "expenses", "appraisals", "referrals", "elearning"] },
  { key: "sales", label: "Sales & CRM", moduleIds: ["crm", "contacts", "sales", "email-marketing", "sms-marketing"] },
  { key: "ops", label: "Operations", moduleIds: ["documents", "approvals", "projects", "fleet", "inventory", "purchase", "locations", "franchise", "usign"] },
  { key: "comms", label: "Communications", moduleIds: ["communications", "discuss", "knowledge", "live-chat"] },
  { key: "ai", label: "AI & Automation", moduleIds: ["ai", "agents", "workflows", "ai-forms"] },
  { key: "platform", label: "Platform", moduleIds: ["reporting", "webhooks", "mcp"] },
];

/** Non-module destinations the design's provider still needs, placed in its groups. Shift
 *  profitability is a reporting view (entitled by `reporting`), not a registry module. */
export const PROVIDER_EXTRA_LINKS: Record<string, ProviderNavEntry[]> = {
  finance: [{ id: "profitability", label: "Shift Profitability", route: "/finance/profitability", moduleId: "reporting" }],
  hr: [{ id: "timesheet-approvals", label: "Timesheet Approvals", route: "/admin/timesheet-approvals" }],
  // A manager does Laya's reviews; document items never notify, so the queue needs a way in.
  ai: [{ id: "laya-review", label: "Laya review queue", route: "/laya-review", moduleId: "ai", requiresLaya: true }],
};

/** Modules whose routes are gated to tenant admins — a manager's sidebar must not advertise them. */
export const ADMIN_ONLY_MODULE_IDS = new Set(["auditor-portal", "franchise", "webhooks", "mcp", "enterprise", "data-migration", "monitoring", "install"]);

/** Every provider-only destination, for the sidebar's longest-match highlighting. */
export const PROVIDER_ROUTES: string[] = [
  ...PROVIDER_CARE_OPS.map((e) => e.route),
  ...Object.values(PROVIDER_EXTRA_LINKS).flat().map((e) => e.route),
  "/apps",
];

export function badgeText(counts: Partial<Record<ProviderBadgeKey, number>> | undefined, key: ProviderBadgeKey | undefined): string | null {
  if (!key || !counts) return null;
  const n = Number(counts[key] ?? 0);
  return n > 0 ? String(n > 99 ? "99+" : n) : null;
}

// ── intake pipeline ───────────────────────────────────────────────────────────────────────────────

export type IntakeStage = "referral" | "docs" | "agreement" | "scheduled" | "active";

export const INTAKE_STAGES: Array<{ key: IntakeStage; label: string }> = [
  { key: "referral", label: "Referral received" },
  { key: "docs", label: "Docs & consent" },
  { key: "agreement", label: "Agreement signed" },
  { key: "scheduled", label: "Scheduled" },
  { key: "active", label: "Active" },
];

export interface PipelineRow {
  client_id: string; client_name: string; segment: string | null; plan_management_type: string | null; created_at: string;
  stage: IntakeStage; auto_stage: IntakeStage; manual: boolean; has_consent: boolean;
  care_plan_status: "active" | "pending_review" | null; has_signed_agreement: boolean;
  next_visit: string | null; first_delivered: string | null;
}

const PMT: Record<string, string> = {
  plan_managed: "plan-managed", self_managed: "self-managed", ndia_managed: "NDIA-managed", agency_managed: "NDIA-managed",
};

const dm = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" });

export function daysBetween(fromIso: string, toIso: string): number {
  const a = Date.UTC(+fromIso.slice(0, 4), +fromIso.slice(5, 7) - 1, +fromIso.slice(8, 10));
  const b = Date.UTC(+toIso.slice(0, 4), +toIso.slice(5, 7) - 1, +toIso.slice(8, 10));
  return Math.round((b - a) / 86_400_000);
}

/** Card sub-line and tag, from what the records hold ("NDIS · plan-managed · care plan uploaded"). */
export function pipelineCard(r: PipelineRow, today: string): { sub: string; tag: string; tone: TagTone } {
  const program = r.segment === "aged_care" ? "Aged care" : r.segment === "early_learning" ? "Early learning" : "NDIS";
  const pmt = r.plan_management_type && r.segment !== "aged_care" ? PMT[r.plan_management_type] : null;
  const evidence = r.care_plan_status === "pending_review" ? "care plan awaiting approval"
    : r.care_plan_status === "active" ? "care plan approved" : "no care plan yet";
  const sub = [program, pmt, evidence].filter(Boolean).join(" · ");
  if (r.manual && r.stage !== r.auto_stage) return { sub, tag: "Moved manually", tone: "outline" };
  switch (r.stage) {
    case "referral": {
      const age = daysBetween(r.created_at.slice(0, 10), today);
      return age <= 7 ? { sub, tag: "New", tone: "accent" } : { sub, tag: `Waiting ${age} d`, tone: "outline" };
    }
    case "docs": return r.has_consent ? { sub, tag: "Consent on file", tone: "neutral" } : { sub, tag: "Awaiting consent", tone: "outline" };
    case "agreement": return { sub, tag: "Agreement signed", tone: "neutral" };
    case "scheduled": return { sub, tag: r.next_visit ? `First visit ${dm(r.next_visit)}` : "Booked", tone: "neutral" };
    default: return { sub, tag: "Ongoing", tone: "neutral" };
  }
}

export function pipelineColumns(rows: PipelineRow[]) {
  return INTAKE_STAGES.map((s) => ({ ...s, items: rows.filter((r) => r.stage === s.key) }));
}

/** Moving a card ahead of its records is allowed (paper happens) but said out loud. */
export function moveWarning(r: Pick<PipelineRow, "has_consent" | "care_plan_status" | "has_signed_agreement" | "next_visit" | "first_delivered">, to: IntakeStage): string | null {
  const rank = INTAKE_STAGES.findIndex((s) => s.key === to);
  if (rank >= 1 && !r.has_consent && !r.care_plan_status) return "No consent or care plan is on file yet.";
  if (rank >= 2 && !r.has_signed_agreement) return "No signed service agreement is on file yet.";
  if (rank >= 3 && !r.next_visit && !r.first_delivered) return "No visit is booked yet.";
  if (rank >= 4 && !r.first_delivered) return "No visit has been delivered yet.";
  return null;
}

// ── care-plan intake chain ────────────────────────────────────────────────────────────────────────

export interface IntakeChain {
  care_plan_id: string; review_status: string; segment: string | null; plan_start: string | null; plan_end: string | null; total_budget: number | null;
  client: { id: string; name: string; plan_management_type: string | null; has_email: boolean; is_complex: boolean; plan_manager: string | null; support_coordinator: string | null };
  supports: Array<{ category: string | null; item_code: string | null; description: string | null; hours: number | null; unit_price: number | null; amount: number | null }>;
  agreement_value: number;
  agreement: { id: string; status: string; total_value: number } | null;
  shifts: { draft: number; scheduled: number; assigned: number; first: string | null; workers: string[] } | null;
  goals: number; consents: number;
  portal_invites: Array<{ kind: "client" | "family"; record_id: string; name: string | null; phone: string | null }>;
}

export interface ChainStep { num: string; title: string; sub: string; tag: string; tone: TagTone; done: boolean }

const money = (n: number | null | undefined) => `$${Number(n ?? 0).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** What the route for invoices/claims is, in the design's words. */
export function billingRoute(segment: string | null, pmt: string | null): string {
  if (segment === "aged_care") return "Monthly package statement · itemised charges, no invoices to the client";
  if (pmt === "plan_managed") return "Invoices to the plan manager for approval and payment";
  if (pmt === "self_managed") return "Invoices to the participant (or their nominee) to approve and pay";
  if (pmt === "ndia_managed" || pmt === "agency_managed") return "Claims lodged with the NDIA in the bulk claim run";
  return "Billing route follows the plan's management type once it is set";
}

/** The eight steps the design stages. `approved` flips the first four to done — approving creates
 *  them — and the rest to scheduled, because they happen as services are delivered. */
export function chainSteps(c: IntakeChain, approved: boolean): ChainStep[] {
  const sh = c.shifts ?? { draft: 0, scheduled: 0, assigned: 0, first: null, workers: [] };
  const total = approved ? sh.scheduled : sh.draft;
  const unassigned = Math.max(0, total - sh.assigned);
  const invites = c.portal_invites.map((p) => p.name ?? (p.kind === "client" ? "client" : "family member"));
  const supportsLine = c.supports.slice(0, 3).map((s) => [s.description || s.category, s.hours ? `${s.hours} h` : null].filter(Boolean).join(" ")).join(" · ");
  const rows: Array<[string, string, boolean]> = [
    ["Create client record & consents",
      `${c.client.name}'s record${c.goals ? `, ${plural(c.goals, "goal")}` : ""} and ${plural(c.consents, "consent")} filed${invites.length ? `; portal accounts for ${invites.join(", ")} (email + text link)` : c.client.has_email ? "; portal access already set up" : "; no email on file for a portal account"}`,
      true],
    ["Draft service agreement",
      `${money(c.agreement_value)}${c.supports.length ? ` · ${plural(c.supports.length, "support")} itemised from the care plan` : " · no supports itemised yet"}${c.agreement ? ` · ${c.agreement.status}` : ""}`,
      true],
    ["Generate roster",
      total ? `${plural(total, "visit")} ${approved ? "scheduled" : "drafted"}${sh.first ? `, from ${dm(sh.first)}` : ""}${supportsLine ? ` · ${supportsLine}` : ""}` : "No visits drafted from the plan — roster them in the roster builder",
      total > 0],
    ["Allocate worker",
      sh.workers.length ? `${sh.workers.join(", ")}${unassigned ? ` · ${plural(unassigned, "visit")} still unallocated` : ""}` : total ? "No worker allocated yet — offer the visits from the roster" : "Nothing to allocate yet",
      total > 0 && unassigned === 0],
    ["Track attendance & notes", "Check-in/out, progress notes and completion flow to the client record", false],
    ["Billing & payroll", "Completed visits bill at the support's price; timesheets feed payroll at the worker's SCHADS level", false],
    ["Invoice & statements", billingRoute(c.segment, c.client.plan_management_type), false],
    ["Reconcile", "Payments matched to services; exceptions surface in Billing Ops", false],
  ];
  return rows.map(([title, sub, createdByApproval], i) => {
    const done = approved && i < 4 && createdByApproval;
    return {
      num: String(i + 1), title, sub, done,
      tag: !approved ? "Staged" : done ? "Done" : i < 4 ? "Needs you" : "Scheduled",
      tone: !approved ? "accent" : done ? "neutral" : i < 4 ? "accent" : "outline",
    };
  });
}

/** The left-hand "Extracted from the care plan" facts, only where the record has them. */
export function chainFacts(c: IntakeChain): Array<{ k: string; v: string }> {
  const out: Array<{ k: string; v: string }> = [{ k: "Participant", v: c.client.name }];
  const program = c.segment === "aged_care" ? "Aged care" : "NDIS";
  const funding = c.agreement_value || c.total_budget ? `${program} · ${money(c.agreement_value || c.total_budget)}` : program;
  out.push({ k: "Funding", v: funding });
  if (c.client.plan_management_type) out.push({ k: "Managed by", v: (PMT[c.client.plan_management_type] ?? c.client.plan_management_type.replace(/_/g, " ")).replace(/^\w/, (x) => x.toUpperCase()) });
  if (c.supports.length) out.push({ k: "Supports", v: c.supports.map((s) => [s.description || s.category, s.hours ? `${s.hours} h` : null].filter(Boolean).join(" ")).join(" · ") });
  if (c.client.is_complex) out.push({ k: "Clinical flags", v: "Complex support needs" });
  if (c.client.support_coordinator) out.push({ k: "Support coordinator", v: c.client.support_coordinator });
  if (c.client.plan_manager) out.push({ k: "Plan manager", v: c.client.plan_manager });
  if (c.plan_start) out.push({ k: "Start", v: dm(c.plan_start) + (c.plan_end ? ` → ${dm(c.plan_end)}` : "") });
  return out;
}

// ── compliance register ───────────────────────────────────────────────────────────────────────────

export interface ComplianceRow {
  source: "screening" | "document" | "qualification"; item_id: string; employee_id: string; worker: string; item: string;
  expiry_date: string | null; days_left: number | null; state: string | null; blocks_roster: boolean; reminded_at: string | null;
}

const QUAL_LABEL: Record<string, string> = {
  first_aid: "First Aid", cpr: "CPR", police_check: "Police check", manual_handling: "Manual handling",
  ndis_worker_screening: "NDIS Worker Screening", mental_health_first_aid: "Mental Health First Aid",
  wwcc_nsw: "WWCC (NSW)", wwvp_act: "WWVP (ACT)", blue_card_qld: "Blue Card (QLD)", wwcc_vic: "WWCC (VIC)",
  wwcc_sa: "WWCC (SA)", wwcc_tas: "WWCC (TAS)", wwcc_nt: "WWCC (NT)", wwcc_wa: "WWCC (WA)",
  medication_management: "Medication management", dementia_training: "Dementia training", palliative_care: "Palliative care",
};

export function itemLabel(r: Pick<ComplianceRow, "source" | "item">): string {
  return r.source === "qualification" ? QUAL_LABEL[r.item] ?? r.item.replace(/_/g, " ").replace(/^\w/, (x) => x.toUpperCase()) : r.item;
}

export type ComplianceAction = "chase" | "escalate" | null;

/** Status tag + the row action the design shows: chase inside 30 days, remind inside 60, escalate
 *  once it blocks rostering. */
export function complianceStatus(r: Pick<ComplianceRow, "days_left" | "blocks_roster" | "state">): { label: string; tone: TagTone; action: ComplianceAction; actionLabel: string | null } {
  if (r.blocks_roster) return { label: "Blocked from roster", tone: "accent", action: "escalate", actionLabel: "Escalate" };
  const d = r.days_left;
  if (d == null) return { label: r.state ? r.state.replace(/_/g, " ") : "No expiry", tone: "neutral", action: null, actionLabel: null };
  if (d < 0) return { label: "Expired", tone: "accent", action: "chase", actionLabel: "Chase renewal" };
  if (d <= 30) return { label: `${d} day${d === 1 ? "" : "s"}`, tone: "accent", action: "chase", actionLabel: "Chase renewal" };
  if (d <= 60) return { label: `${d} days`, tone: "outline", action: "chase", actionLabel: "Remind" };
  return { label: "Valid", tone: "neutral", action: null, actionLabel: null };
}

export function expiryText(r: Pick<ComplianceRow, "expiry_date" | "days_left">): string {
  if (!r.expiry_date) return "—";
  const d = new Date(`${r.expiry_date}T00:00:00`).toLocaleDateString("en-AU", { day: "2-digit", month: "short", year: "numeric" });
  return r.days_left != null && r.days_left < 0 ? `Expired ${d}` : d;
}

// ── costing ───────────────────────────────────────────────────────────────────────────────────────

export interface CostedShift {
  shiftId: string; date: string; clientId: string | null; employeeId: string | null; hours: number;
  revenue: number; cost: number; margin: number; marginPct: number | null; dayType: string; rateVerified: boolean;
}

export function costingTotals(rows: CostedShift[]) {
  const revenue = rows.reduce((s, r) => s + r.revenue, 0);
  const cost = rows.reduce((s, r) => s + r.cost, 0);
  return {
    revenue: Math.round(revenue * 100) / 100,
    cost: Math.round(cost * 100) / 100,
    marginPct: revenue > 0 ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : null,
    unverified: rows.filter((r) => !r.rateVerified).length,
  };
}

/** The design's "Profitability insight": weekday vs weekend/holiday margin, and the clients whose
 *  shifts run below the tenant's own average. Null when there isn't enough to say anything. */
export function profitabilityInsight(rows: CostedShift[], names: Map<string, string>): { title: string; meta: string } | null {
  const billed = rows.filter((r) => r.revenue > 0);
  if (billed.length < 3) return null;
  const pct = (rs: CostedShift[]) => {
    const rev = rs.reduce((s, r) => s + r.revenue, 0);
    return rev > 0 ? Math.round(((rev - rs.reduce((s, r) => s + r.cost, 0)) / rev) * 100) : null;
  };
  const weekday = billed.filter((r) => r.dayType === "weekday");
  const other = billed.filter((r) => r.dayType !== "weekday");
  const wd = pct(weekday), ot = pct(other), all = pct(billed);
  const byClient = new Map<string, CostedShift[]>();
  for (const r of billed) if (r.clientId) byClient.set(r.clientId, [...(byClient.get(r.clientId) ?? []), r]);
  const low = [...byClient.entries()]
    .map(([id, rs]) => ({ id, p: pct(rs), short: rs.filter((r) => r.hours < 2).length }))
    .filter((x) => x.p != null && all != null && x.p < all - 10)
    .sort((a, b) => (a.p ?? 0) - (b.p ?? 0))
    .slice(0, 3);
  const title = wd != null && ot != null
    ? (wd >= ot ? "Weekday daytime shifts carry the margin" : "Weekend and holiday shifts carry the margin")
    : `Average margin ${all ?? 0}% this period`;
  const parts: string[] = [];
  if (wd != null) parts.push(`Weekday shifts average ${wd}% margin`);
  if (ot != null) parts.push(`weekend and public-holiday shifts ${ot}%`);
  if (low.length) {
    parts.push(`${low.map((x) => `${names.get(x.id) ?? "a client"} (${x.p}%)`).join(", ")} run${low.length === 1 ? "s" : ""} well below the ${all}% average${low.some((x) => x.short) ? " — short shifts carry the full minimum-engagement cost" : ""}`);
  }
  return { title, meta: parts.join("; ") + "." };
}

/** "Sarah Mitchell" → "Sarah M" (the design's compact client name in a costing row). */
export function shortName(name: string | null | undefined): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "—";
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0]}`;
}

/** SCHADS coordinates as the design prints them: level 3, pay point 2 → "L3.2". */
export function schadsTag(level: number | string | null | undefined, payPoint: number | string | null | undefined): string | null {
  if (level == null || level === "") return null;
  return payPoint == null || payPoint === "" ? `L${level}` : `L${level}.${payPoint}`;
}

export interface FundingRisk {
  care_plan_id?: string; client_id?: string | null; sequence?: number; flag?: string;
  pct_funds_used?: number | null; pct_time_elapsed?: number | null; period_end?: string;
}

const FUNDING_FLAG: Record<string, string> = {
  overspent: "overspent", exhausted: "fully committed", burning_fast: "spending faster than time", no_funds_released: "nothing released yet",
};

/** The design's "Funding period" card on Costing: how many current funding periods are on pace and
 *  which aren't (funding_periods_at_risk). Null when no plan has a current period. */
export function fundingCard(atRisk: FundingRisk[], tracked: number, names: Map<string, string>): { title: string; meta: string; tag: string; tone: TagTone } | null {
  if (tracked <= 0) return null;
  const n = atRisk.length;
  if (n === 0) {
    return { title: "NDIS funding periods on track", meta: `All ${plural(tracked, "current funding period")} are spending at or under the pace of time.`, tag: "On track", tone: "neutral" };
  }
  const lines = atRisk.slice(0, 4).map((r) => {
    const who = shortName(r.client_id ? names.get(r.client_id) ?? "A client" : "A client");
    const used = r.pct_funds_used != null ? `${Math.round(Number(r.pct_funds_used))}% used` : null;
    const gone = r.pct_time_elapsed != null ? `${Math.round(Number(r.pct_time_elapsed))}% of the period gone` : null;
    return `${who}: period ${r.sequence ?? "—"}${used ? ` at ${used}` : ""}${gone ? ` with ${gone}` : ""} — ${FUNDING_FLAG[r.flag ?? ""] ?? "needs attention"}`;
  });
  const more = n > 4 ? ` · and ${n - 4} more` : "";
  return {
    title: `NDIS funding periods — ${n} of ${tracked} need${n === 1 ? "s" : ""} attention`,
    meta: lines.join(". ") + more + ".",
    tag: `${n} flag${n === 1 ? "" : "s"}`, tone: "accent",
  };
}

export type InvoiceState = {
  id: string; invoice_number: string | null; status: string; total: number | null;
  /** Weekly participant invoices (source_type participant_week): whether its billing week has closed. */
  weekly?: boolean; weekClosed?: boolean;
} | undefined;

/** Row action for a costed shift: approve (or issue) a drafted invoice, or say where it stands. */
export function invoiceCell(inv: InvoiceState): { label: string; tone: TagTone; canApprove: boolean; actionLabel: string } {
  if (!inv) return { label: "Not invoiced — check shift alerts", tone: "outline", canApprove: false, actionLabel: "" };
  if (inv.weekly && inv.status === "draft") {
    return inv.weekClosed
      ? { label: "Weekly invoice ready to issue", tone: "accent", canApprove: true, actionLabel: "Issue weekly invoice" }
      : { label: "On this week's invoice", tone: "outline", canApprove: false, actionLabel: "" };
  }
  if (inv.status === "draft") return { label: "Invoice drafted", tone: "accent", canApprove: true, actionLabel: `Approve ${inv.invoice_number ?? "invoice"}` };
  if (inv.status === "approved") return { label: inv.weekly ? `Issued ${inv.invoice_number ?? ""}`.trim() : "Approved", tone: "neutral", canApprove: false, actionLabel: "" };
  return { label: inv.status.replace(/^\w/, (x) => x.toUpperCase()), tone: "neutral", canApprove: false, actionLabel: "" };
}

// ── service agreements (design table) ─────────────────────────────────────────────────────────────


export type AgreementAction = "view" | "vary" | "open" | "sign" | null;

/** One register row in the design's columns: Client · Agreement · Utilised · Status · action. */
export function agreementRow(r: RegisterRow): { agreement: string; utilised: string; status: string; tone: TagTone; action: AgreementAction; actionLabel: string | null } {
  const first = r.lines?.[0];
  const what = first ? [first.description || first.category, first.hours ? `${first.hours} h` : null].filter(Boolean).join(" ") : "No supports itemised";
  const more = (r.lines?.length ?? 0) > 1 ? ` +${r.lines.length - 1}` : "";
  const end = r.end_date ? ` · to ${new Date(`${r.end_date}T00:00:00`).toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "2-digit" })}` : "";
  const agreement = `${what}${more} · ${money(r.total_value)}${end}`;
  const utilised = r.pct_used == null ? "—" : `${Math.round(Number(r.pct_used))}%`;
  if (r.status === "draft") return { agreement, utilised, status: r.parent_id ? "Variation drafted" : "Drafted", tone: "accent", action: "open", actionLabel: "Open" };
  if (r.status === "sent") return { agreement, utilised, status: "Awaiting signature", tone: "outline", action: "sign", actionLabel: "Record signed" };
  if (r.status === "signed") {
    if (r.open_variation_id) return { agreement, utilised, status: "Variation pending", tone: "outline", action: r.signed_document_id ? "view" : null, actionLabel: r.signed_document_id ? "View" : null };
    if (r.threshold === "exhausted") return { agreement, utilised, status: "Fully used", tone: "accent", action: "vary", actionLabel: "Variation" };
    if (r.threshold === "over_80") return { agreement, utilised, status: "80% threshold", tone: "accent", action: "vary", actionLabel: "Variation" };
    if (r.threshold === "ending") return { agreement, utilised, status: "Ends within 30 days", tone: "outline", action: "vary", actionLabel: "Variation" };
    return { agreement, utilised, status: "Active", tone: "neutral", action: r.signed_document_id ? "view" : "vary", actionLabel: r.signed_document_id ? "View" : "Variation" };
  }
  return { agreement, utilised, status: r.status.replace(/^\w/, (x) => x.toUpperCase()), tone: "neutral", action: null, actionLabel: null };
}

// ── roster builder ────────────────────────────────────────────────────────────────────────────────

/** "10:00", "1:00 PM" — the design's compact roster times. */
export function time12(t: string | null): string {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")}${h >= 12 ? " PM" : ""}`;
}

/** The one tag a shift row carries: its worst award flag, else a penalty-rate note, else OK. */
export function shiftTag(flags: RosterFlag[], day: string, holidays: Set<string>): { tag: string; tone: TagTone } {
  const worst = flags.find((f) => f.severity === "block") ?? flags[0];
  if (worst) return { tag: FLAG_LABEL[worst.code] ?? worst.message, tone: "accent" };
  if (holidays.has(day)) return { tag: "Public holiday rate", tone: "outline" };
  const dow = new Date(`${day}T00:00:00`).getDay();
  if (dow === 6) return { tag: "Saturday rate", tone: "outline" };
  if (dow === 0) return { tag: "Sunday rate", tone: "outline" };
  return { tag: "OK", tone: "neutral" };
}
