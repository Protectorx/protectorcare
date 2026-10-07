/**
 * Coordinator workspace + coordinator assignment management — pure helpers (unit-tested in
 * src/test/coordination.test.ts). Server side: supabase/migrations/20260929100000_coordinator_workspace.sql.
 */
import { describeSaveError } from "@/lib/form-feedback";

export type AssignmentStatus = "current" | "upcoming" | "ended";
export type AlertSeverity = "high" | "medium" | "low";

export interface CaseloadAlert {
  code: string;
  severity: AlertSeverity;
  label: string;
}

export interface CaseloadRow {
  client_id: string;
  client_name: string;
  preferred_name: string | null;
  segment: string | null;
  assignment_id: string;
  assignment_status: "current" | "upcoming";
  start_date: string;
  end_date: string | null;
  plan_id: string | null;
  plan_status: string | null;
  plan_review_status: string | null;
  plan_start_date: string | null;
  plan_end_date: string | null;
  days_to_plan_end: number | null;
  goals_active: number;
  goals_achieved: number;
  active_medications: number;
  open_incidents: number;
  last_note_at: string | null;
  alerts: CaseloadAlert[];
}

export interface CoordinationAccess {
  active_assignments: number;
  upcoming_assignments: number;
  is_support_worker: boolean;
  is_designated: boolean;
}

export interface AssignmentRow {
  id: string;
  client_id: string;
  client_name: string;
  user_id: string;
  coordinator_name: string;
  program_type: string;
  start_date: string;
  end_date: string | null;
  status: AssignmentStatus;
  notes: string | null;
  assigned_by_name: string | null;
  created_at: string;
  ended_at: string | null;
  ended_by_name: string | null;
  end_reason: string | null;
  coordinator_eligible: boolean;
}

export interface CoordinatorCandidate {
  user_id: string;
  full_name: string;
  email: string | null;
  role_label: string;
  is_designated: boolean;
  eligible: boolean;
  needs_designation: boolean;
  open_assignments: number;
}

export interface FundingLine {
  id: string;
  category: string | null;
  code: string | null;
  segment: string | null;
  allocated: number | null;
  spent: number | null;
  committed: number | null;
  remaining: number | null;
  effective_from: string | null;
  effective_until: string | null;
  care_plan_id: string | null;
}

export interface ClientOverview {
  client: {
    id: string;
    name: string;
    preferred_name: string | null;
    segment: string | null;
    date_of_birth: string | null;
    primary_disability: string | null;
    identifier_mask: string | null;
    plan_management_type: string | null;
    phone: string | null;
    email: string | null;
    city: string | null;
    state: string | null;
  };
  assignment: { id: string | null; start_date: string | null; end_date: string | null; program_type: string | null; notes: string | null };
  funding: FundingLine[];
  allergies: Array<{ allergen: string; severity: string | null; reaction: string | null }>;
}

export interface TimelineItem {
  kind: "note" | "visit" | "incident";
  item_id: string;
  occurred_at: string | null;
  title: string;
  body: string | null;
  author: string | null;
}

const SEVERITY_RANK: Record<AlertSeverity, number> = { high: 0, medium: 1, low: 2 };

/** Alerts most-severe first (stable within a severity). */
export function sortAlerts(alerts: CaseloadAlert[] | null | undefined): CaseloadAlert[] {
  return [...(alerts ?? [])].sort((a, b) => (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3));
}

/** Caseload order: current before upcoming, then clients with high alerts, then by name. */
export function sortCaseload(rows: CaseloadRow[]): CaseloadRow[] {
  const worst = (r: CaseloadRow) => Math.min(3, ...(r.alerts ?? []).map((a) => SEVERITY_RANK[a.severity] ?? 3));
  return [...rows].sort((a, b) => {
    if (a.assignment_status !== b.assignment_status) return a.assignment_status === "current" ? -1 : 1;
    const w = worst(a) - worst(b);
    if (w !== 0) return w;
    return a.client_name.localeCompare(b.client_name);
  });
}

/** Free-text caseload filter over name / preferred name / alert labels. */
export function filterCaseload(rows: CaseloadRow[], query: string): CaseloadRow[] {
  const q = query.trim().toLowerCase();
  if (!q) return rows;
  return rows.filter((r) =>
    r.client_name.toLowerCase().includes(q)
    || (r.preferred_name ?? "").toLowerCase().includes(q)
    || (r.alerts ?? []).some((a) => a.label.toLowerCase().includes(q)));
}

/** Plan status in words, from the caseload row. */
export function planStatusLabel(r: Pick<CaseloadRow, "plan_id" | "plan_status" | "days_to_plan_end">): string {
  if (!r.plan_id) return "No active plan";
  if (r.days_to_plan_end !== null && r.days_to_plan_end < 0) return "Plan ended";
  if (r.days_to_plan_end !== null && r.days_to_plan_end <= 60) return "Review due";
  return r.plan_status === "active" ? "Active" : (r.plan_status ?? "Unknown").replace(/_/g, " ");
}

export function statusLabel(s: AssignmentStatus): string {
  return s === "current" ? "Current" : s === "upcoming" ? "Upcoming" : "Ended";
}

/**
 * The landing route when the user is an employee-only account (no manager/admin role).
 * A coordinator who is not ALSO a support worker has no use for the worker portal — they land in
 * their coordination workspace. Anyone who delivers shifts keeps the worker portal as home (it links
 * to Coordination when they also coordinate).
 */
export function employeeHomeRoute(access: Pick<CoordinationAccess, "active_assignments" | "is_support_worker"> | null | undefined): string {
  if (access && access.active_assignments > 0 && !access.is_support_worker) return "/coordination";
  return "/worker";
}

/** True when the sidebar should show the Coordination entry. */
export function showsCoordinationNav(access: Pick<CoordinationAccess, "active_assignments"> | null | undefined): boolean {
  return !!access && access.active_assignments > 0;
}

const ERROR_MESSAGES: Record<string, string> = {
  not_authorised: "Only a manager or company admin can manage coordinator assignments.",
  unauthenticated: "Your session has expired — sign in again.",
  not_an_eligible_coordinator:
    "That person can't coordinate. Coordinators are managers, company admins, or employees a manager has marked as a coordinator.",
  coordinator_already_assigned: "That person already coordinates this participant (current or upcoming).",
  client_not_found: "That participant isn't in your organisation.",
  end_before_start: "The end date must be on or after the start date.",
  start_too_far_back: "The start date can be back-dated by at most one year.",
  notes_too_long: "Notes are limited to 1,000 characters.",
  reason_too_long: "The reason is limited to 500 characters.",
  assignment_not_found: "That assignment no longer exists in your organisation.",
  assignment_ended: "That assignment has already ended — assign the coordinator again instead.",
  user_not_in_tenant: "That person isn't in your organisation.",
  designation_not_applicable:
    "Only employees are marked as coordinators — managers and company admins can already coordinate.",
  coordinator_has_open_assignments:
    "This person still has current or upcoming assignments. End those first, then remove the coordinator mark.",
  no_clients_selected: "Select at least one participant.",
  too_many_clients: "Assign at most 200 participants at a time.",
  not_your_participant: "This participant isn't on your caseload (or your assignment has ended).",
  invalid_input: "Some details are missing — check the form and try again.",
  care_plan_review_requires_manager:
    "A manager approves uploaded plans. You can amend the plan's details, goals and supports, but not approve or reject it.",
};

/** A sentence for an RPC / table error from the coordination paths. */
export function coordinationErrorMessage(error: unknown, fallback: { entity?: string; verb?: string } = {}): string {
  const msg = typeof error === "string" ? error : (error as { message?: unknown } | null)?.message;
  if (typeof msg === "string") {
    const key = msg.trim();
    if (ERROR_MESSAGES[key]) return ERROR_MESSAGES[key];
  }
  return describeSaveError(error, { entity: fallback.entity ?? "assignment", verb: fallback.verb ?? "save" });
}

/** Parse a bulk-assign result into a one-line summary. */
export function bulkResultSummary(
  result: { assigned?: Array<{ client_id: string }>; skipped?: Array<{ client_id: string; reason: string }> } | null,
  nameOf: (clientId: string) => string,
): { assigned: number; skipped: number; message: string } {
  const assigned = result?.assigned?.length ?? 0;
  const skipped = result?.skipped ?? [];
  const parts = [`${assigned} participant${assigned === 1 ? "" : "s"} assigned`];
  if (skipped.length) {
    const already = skipped.filter((s) => s.reason === "coordinator_already_assigned").map((s) => nameOf(s.client_id));
    const other = skipped.filter((s) => s.reason !== "coordinator_already_assigned").map((s) => nameOf(s.client_id));
    if (already.length) parts.push(`already coordinated: ${already.join(", ")}`);
    if (other.length) parts.push(`not found: ${other.join(", ")}`);
  }
  return { assigned, skipped: skipped.length, message: parts.join(" · ") };
}

/** yyyy-mm-dd for the viewer's local today (dates are compared by the server in tenant time). */
export function todayIso(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Client-side form check mirroring the server rules (the server re-checks everything). */
export function validateAssignmentForm(v: { userId: string; startDate: string; endDate: string; notes: string }): Record<string, string> {
  const errs: Record<string, string> = {};
  if (!v.userId) errs.userId = "Choose a coordinator.";
  if (!v.startDate) errs.startDate = "Choose a start date.";
  if (v.startDate && v.endDate && v.endDate < v.startDate) errs.endDate = "The end date must be on or after the start date.";
  if (v.notes.length > 1000) errs.notes = "Notes are limited to 1,000 characters.";
  return errs;
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" });
}

export function formatWindow(start: string | null | undefined, end: string | null | undefined): string {
  return end ? `${formatDate(start)} – ${formatDate(end)}` : `From ${formatDate(start)}`;
}

const AUD = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 2 });
export function formatMoney(n: number | null | undefined): string {
  return typeof n === "number" && Number.isFinite(n) ? AUD.format(n) : "—";
}
