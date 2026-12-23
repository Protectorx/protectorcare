// Reads for provider reports (R02), and the calls that write them. Every read goes through orThrow
// and is paged: a failed read stops the compile, it never reads as "no shifts" or "no incidents" in a
// report the NDIA relies on. Reads run under the signed-in staff member's own row security; writes go
// only through the SECURITY DEFINER functions of 20261223190200_provider_reports.sql.

import { dbUntyped } from "@/integrations/supabase/db";
import { orThrow } from "@/lib/db-result";
import { safeTimeZone, type BillKind, type Recommendation, type ReportEvidence, type ReportType, type SectionKey } from "@/lib/provider-report";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Client = any;
const PAGE = 1000;
const ID_CHUNK = 100;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function allRows(build: (from: number, to: number) => any, what: string): Promise<any[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const out: any[] = [];
  for (let start = 0; ; start += PAGE) {
    const data = orThrow(await build(start, start + PAGE - 1), what) ?? [];
    out.push(...data);
    if (data.length < PAGE) break;
  }
  return out;
}

function chunks<T>(xs: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}

const addDays = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Hours of a shift from its date and clock times; an end at or before the start runs past midnight
 *  (the same rule as the plan-review evidence pack). */
export function shiftHours(start: string | null, end: string | null): number {
  if (!start || !end) return 0;
  const m = (t: string) => { const [h, mi] = t.split(":").map(Number); return (h || 0) * 60 + (mi || 0); };
  let d = m(end) - m(start);
  if (d <= 0) d += 24 * 60;
  return Math.round((d / 60) * 100) / 100;
}

export interface ReportScope {
  /** The organisation: its timezone decides which day a timestamp (an incident, a note) falls on. */
  tenantId: string;
  clientId: string;
  carePlanId: string | null;
  from: string;
  to: string;
}

export async function loadReportEvidence(scope: ReportScope, client: Client = dbUntyped): Promise<ReportEvidence> {
  const { tenantId, clientId, carePlanId, from, to } = scope;
  const t = orThrow(await client.from("tenants").select("timezone").eq("id", tenantId).maybeSingle(), "the organisation's timezone");
  const timeZone: string = safeTimeZone((t as { timezone?: string } | null)?.timezone);
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  /** The organisation-local date of a timestamp; a bare date stays as it is. */
  const localDate = (v: unknown): string => {
    const x = String(v ?? "");
    if (!x.includes("T") && !x.includes(" ")) return x.slice(0, 10);
    const d = new Date(x);
    return Number.isNaN(d.getTime()) ? x.slice(0, 10) : fmt.format(d);
  };

  const cl = orThrow(await client.from("clients").select("id, name").eq("id", clientId).maybeSingle(), "the participant");
  if (!cl) throw new Error("That participant could not be found.");
  const plan = carePlanId
    ? orThrow(await client.from("care_plans").select("id, plan_start_date, plan_end_date").eq("id", carePlanId).maybeSingle(), "the plan")
    : null;

  const shifts = await allRows((a, b) => client.from("client_shifts")
    .select("id, shift_date, start_time, end_time, status, ndis_support_item_number, service_type, employee_id, is_demo_data")
    .eq("client_id", clientId).gte("shift_date", from).lte("shift_date", to)
    .in("status", ["completed", "approved", "cancelled"])
    .order("shift_date").order("id").range(a, b), "the participant's shifts");
  const real = shifts.filter((s) => s.is_demo_data !== true);
  const delivered = real.filter((s) => s.status === "completed" || s.status === "approved").map((s) => ({
    date: String(s.shift_date), hours: shiftHours(s.start_time, s.end_time),
    supportItem: s.ndis_support_item_number ?? null, serviceType: s.service_type ?? null, employeeId: s.employee_id ?? null,
  }));
  const cancelledShifts = real.filter((s) => s.status === "cancelled");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const cancelRows: any[] = [];
  for (const ids of chunks(cancelledShifts.map((s) => String(s.id)), ID_CHUNK)) {
    cancelRows.push(...await allRows((a, b) => client.from("shift_cancellations")
      .select("id, shift_id, reason, cancelled_by_kind").in("shift_id", ids).order("id").range(a, b), "the cancellations"));
  }
  const cancellations = cancelledShifts.map((s) => {
    const c = cancelRows.find((r) => String(r.shift_id) === String(s.id));
    return { date: String(s.shift_date), reason: c?.reason ?? null,
      byParticipant: c ? ["participant", "family"].includes(String(c.cancelled_by_kind)) : null };
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let goalRows: any[] = [];
  if (carePlanId) {
    goalRows = (await allRows((a, b) => client.from("care_plan_goals")
      .select("id, goal_text, status, target_date, progress_notes, review_status, created_at, is_demo_data")
      .eq("care_plan_id", carePlanId).order("created_at").order("id").range(a, b), "the plan's goals"))
      .filter((g) => (g.review_status ?? "active") === "active" && g.is_demo_data !== true);
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const notes: any[] = [];
  for (const ids of chunks(goalRows.map((g) => String(g.id)), ID_CHUNK)) {
    // A day either side in UTC, then each note is kept by its organisation-local date.
    notes.push(...await allRows((a, b) => client.from("client_notes")
      .select("id, related_goal_id, content, created_at, is_demo_data")
      .in("related_goal_id", ids).gte("created_at", `${addDays(from, -1)}T00:00:00Z`).lt("created_at", `${addDays(to, 2)}T00:00:00Z`)
      .order("created_at", { ascending: false }).order("id").range(a, b), "the goal notes"));
  }
  const goals = goalRows.map((g) => ({
    id: String(g.id), text: String(g.goal_text ?? ""), status: g.status ?? null, targetDate: g.target_date ?? null,
    progressNotes: g.progress_notes ?? null,
    notes: notes.filter((n) => String(n.related_goal_id) === String(g.id) && n.is_demo_data !== true)
      .map((n) => ({ at: Date.parse(String(n.created_at)), date: localDate(n.created_at), content: String(n.content ?? "") }))
      .filter((n) => n.date >= from && n.date <= to)
      .sort((x, y) => y.at - x.at)
      .map(({ date, content }) => ({ date, content })),
  }));

  const inc = await allRows((a, b) => client.from("incidents")
    .select("id, occurred_at, created_at, incident_type, severity, is_demo_data")
    .eq("client_id", clientId).order("id").range(a, b), "the participant's incidents");
  const incidents = inc.filter((i) => i.is_demo_data !== true).map((i) => ({
    date: localDate(i.occurred_at ?? i.created_at), type: i.incident_type ?? null, severity: i.severity ?? null,
  })).filter((i) => i.date >= from && i.date <= to);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let budgetRows: any[] = [];
  if (carePlanId) {
    budgetRows = (await allRows((a, b) => client.from("funding_buckets")
      .select("id, category_name, allocated_amount, spent_amount, committed_amount, is_active, review_status, is_demo_data")
      .eq("care_plan_id", carePlanId).order("category_name").order("id").range(a, b), "the plan's funding"))
      .filter((r) => r.is_active !== false && (r.review_status ?? "active") === "active" && r.is_demo_data !== true);
  }
  const budgets = budgetRows.map((r) => ({
    category: String(r.category_name ?? "Funding"), allocated: Number(r.allocated_amount ?? 0),
    spent: Number(r.spent_amount ?? 0), committed: Number(r.committed_amount ?? 0),
  }));

  const contacts = (await allRows((a, b) => client.from("client_contacts")
    .select("id, name, relationship, is_primary, is_demo_data").eq("client_id", clientId)
    .order("is_primary", { ascending: false }).order("name").range(a, b), "the participant's contacts"))
    .filter((c) => c.is_demo_data !== true)
    .map((c) => ({ name: String(c.name ?? ""), relationship: c.relationship ?? null }));

  return {
    clientName: String(cl.name ?? "Participant"),
    period: { from, to },
    plan: plan ? { start: plan.plan_start_date ?? null, end: plan.plan_end_date ?? null } : null,
    delivered, cancellations, goals, incidents, budgets, contacts,
  };
}

// ─── Saved reports ───────────────────────────────────────────────────────────────────────────────

export interface ProviderReportRow {
  id: string;
  client_id: string;
  care_plan_id: string | null;
  report_type: ReportType;
  title: string;
  period_from: string;
  period_to: string;
  sections: Partial<Record<SectionKey, string>>;
  recommendations: Recommendation[];
  ndia_requested: boolean;
  ndia_request_ref: string | null;
  status: "draft" | "final";
  finalised_at: string | null;
  writing_minutes: number | null;
  claim_id: string | null;
  billed_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function listProviderReports(clientId: string, client: Client = dbUntyped): Promise<ProviderReportRow[]> {
  return await allRows((a, b) => client.from("provider_reports")
    .select("id, client_id, care_plan_id, report_type, title, period_from, period_to, sections, recommendations, ndia_requested, ndia_request_ref, status, finalised_at, writing_minutes, claim_id, billed_at, created_at, updated_at")
    .eq("client_id", clientId).order("created_at", { ascending: false }).order("id").range(a, b), "the saved reports") as ProviderReportRow[];
}

export interface SaveInput {
  id: string | null;
  clientId: string;
  carePlanId: string | null;
  reportType: ReportType;
  title: string;
  from: string;
  to: string;
  sections: Partial<Record<SectionKey, string>>;
  recommendations: Recommendation[];
  ndiaRequested: boolean;
  ndiaRequestRef: string | null;
}

async function rpc<T>(client: Client, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await Promise.resolve(client.rpc(fn, args));
  if (error) throw new Error(error.message);
  return data as T;
}

export const saveProviderReport = (v: SaveInput, client: Client = dbUntyped) => rpc<string>(client, "save_provider_report", {
  _report_id: v.id, _client_id: v.clientId, _care_plan_id: v.carePlanId, _report_type: v.reportType, _title: v.title,
  _period_from: v.from, _period_to: v.to, _sections: v.sections, _recommendations: v.recommendations,
  _ndia_requested: v.ndiaRequested, _ndia_request_ref: v.ndiaRequestRef,
});

export const finaliseProviderReport = (id: string, client: Client = dbUntyped) =>
  rpc<null>(client, "finalise_provider_report", { _report_id: id });

export const deleteProviderReport = (id: string, client: Client = dbUntyped) =>
  rpc<null>(client, "delete_provider_report", { _report_id: id });

export const billProviderReport = (v: { id: string; supportItem: string; minutes: number; kind: BillKind; date: string; unitPrice: number | null },
  client: Client = dbUntyped) => rpc<string>(client, "bill_provider_report", {
  _report_id: v.id, _support_item_number: v.supportItem.trim(), _minutes: v.minutes, _kind: v.kind,
  _claim_date: v.date, _unit_price: v.unitPrice,
});
