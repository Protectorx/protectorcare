// @vitest-environment node
/**
 * Provider NDIA reports (R02): the draft each section gets from the records, the checks before a
 * report is final (the server's own, mirrored), the claim the writing time becomes, and the reads.
 */
import { describe, it, expect } from "vitest";
import {
  compileProviderReport, finaliseProblems, defaultPeriod, planElapsedPct, writingClaimPreview, cleanRecommendation,
  serverErrorText, goalStatusLabel, safeTimeZone, todayIn, REPORT_SECTIONS, SERVER_ERRORS, type ReportEvidence,
} from "@/lib/provider-report";
import { loadReportEvidence, shiftHours } from "@/lib/provider-report-data";
import fs from "node:fs";
import path from "node:path";

const ev = (over: Partial<ReportEvidence> = {}): ReportEvidence => ({
  clientName: "Pat Participant",
  period: { from: "2026-10-01", to: "2026-11-25" },
  plan: { start: "2026-07-01", end: "2027-06-30" },
  delivered: [
    { date: "2026-10-02", hours: 3, supportItem: "04_210_0125_6_1", serviceType: null, employeeId: "w1" },
    { date: "2026-10-09", hours: 3, supportItem: "04_210_0125_6_1", serviceType: null, employeeId: "w2" },
    { date: "2026-10-10", hours: 2, supportItem: "01_011_0107_1_1", serviceType: null, employeeId: "w1" },
  ],
  cancellations: [{ date: "2026-10-16", reason: "Unwell", byParticipant: true }, { date: "2026-10-23", reason: null, byParticipant: false }],
  goals: [
    { id: "g1", text: "Catch the bus to work alone", status: "in_progress", targetDate: "2027-03-01", progressNotes: null,
      notes: [{ date: "2026-11-20", content: "Caught the 7:40 with one prompt." }, { date: "2026-10-30", content: "Practised the route." }] },
    { id: "g2", text: "Cook two meals a week", status: "at_risk", targetDate: null, progressNotes: "Paused while kitchen is renovated.", notes: [] },
  ],
  incidents: [{ date: "2026-10-12", type: "fall", severity: "low" }],
  budgets: [{ category: "Core Supports", allocated: 20000, spent: 9000, committed: 1500 }, { category: "Capacity Building", allocated: 5000, spent: 0, committed: 0 }],
  contacts: [{ name: "Sam Parent", relationship: "mother" }, { name: "Local library", relationship: null }],
  ...over,
});

describe("compileProviderReport", () => {
  const c = compileProviderReport(ev());

  it("drafts supports delivered by support item, with hours, a weekly rate and the number of workers", () => {
    expect(c.supports_delivered.split("\n")[0]).toBe("3 supports delivered between 01/10/2026 to 25/11/2026 (8 h, about 1 h a week) by 2 workers.");
    expect(c.supports_delivered).toContain("- 04_210_0125_6_1: 2 sessions, 6 h");
    expect(c.supports_delivered).toContain("- 01_011_0107_1_1: 1 session, 2 h");
  });

  it("lists each goal with its status, target and the latest note in the period", () => {
    expect(c.goals).toContain("- Catch the bus to work alone (in progress, target 01/03/2027)");
    expect(c.goals).toContain("2 notes in the period. Latest, 20/11/2026: Caught the 7:40 with one prompt.");
    expect(c.goals).toContain("- Cook two meals a week (at risk)");
    expect(c.goals).toContain("Paused while kitchen is renovated.");
  });

  it("never writes functional capacity: only the provider can assess it", () => {
    expect(c.functional_capacity).toBe("");
    expect(REPORT_SECTIONS.find((s) => s.key === "functional_capacity")!.drafted).toBe(false);
  });

  it("drafts informal supports from the recorded contacts", () => {
    expect(c.informal_supports).toBe("Recorded contacts:\n- Sam Parent (mother)\n- Local library");
  });

  it("drafts barriers from cancellations and goals at risk", () => {
    expect(c.barriers).toContain("2 supports cancelled in the period (1 by the participant). Reasons given: Unwell.");
    expect(c.barriers).toContain("Goals at risk: Cook two meals a week.");
  });

  it("drafts risks from incidents by severity", () => {
    expect(c.risks).toBe("1 incident recorded in the period (1 low). See the incident register for what happened and what was done.");
  });

  it("drafts the reasonable-and-necessary evidence from plan time and funds used", () => {
    expect(c.reasonable_necessary).toContain("40% of the plan period has passed (plan 01/07/2026 to 30/06/2027).");
    expect(c.reasonable_necessary).toContain("- Core Supports: $9,000 spent of $20,000 (45%), and $1,500 committed to booked supports");
    expect(c.reasonable_necessary).toContain("- Capacity Building: $0 spent of $5,000 (0%)\n");
    expect(c.reasonable_necessary).toContain("The supports delivered work towards 2 current goals.");
  });

  it("says plainly when there is nothing recorded, rather than leaving a section looking complete", () => {
    const e = compileProviderReport(ev({ delivered: [], goals: [], incidents: [], budgets: [], contacts: [], cancellations: [] }));
    expect(e.supports_delivered).toBe("No completed supports are recorded between 01/10/2026 to 25/11/2026.");
    expect(e.goals).toBe("No goals are recorded for this plan.");
    expect(e.risks).toBe("No incidents are recorded between 01/10/2026 to 25/11/2026.");
    expect(e.reasonable_necessary).toContain("No funding categories are recorded for this plan.");
    expect(e.informal_supports).toBe("");
    expect(e.barriers).toBe("");
  });

  it("does not say a plan has no goals or funds when no plan was chosen", () => {
    const e = compileProviderReport(ev({ plan: null, goals: [], budgets: [] }));
    expect(e.goals).toBe("No plan is selected for this report, so the plan's goals are not listed.");
    expect(e.reasonable_necessary).toBe("No plan is selected for this report, so funding is not included.");
  });

  it("keeps a long note short", () => {
    const long = "x".repeat(1000);
    const e = compileProviderReport(ev({ goals: [{ id: "g", text: "G", status: null, targetDate: null, progressNotes: null, notes: [{ date: "2026-11-01", content: long }] }] }));
    expect(e.goals.length).toBeLessThan(400);
    expect(e.goals.endsWith("...")).toBe(true);
  });
});

describe("finaliseProblems (the same checks finalise_provider_report makes)", () => {
  const ok = { sections: { goals: "Progressing" }, recommendations: [], ndiaRequested: false, ndiaRequestRef: null };
  it("passes a report with text and no recommendations", () => expect(finaliseProblems(ok)).toEqual([]));
  it("refuses an empty report", () => expect(finaliseProblems({ ...ok, sections: { goals: "  " } })).toEqual(["The report is empty."]));
  it("refuses a recommendation without its justification or expected outcome", () => {
    expect(finaliseProblems({ ...ok, recommendations: [{ recommendation: "More hours", justification: " ", expected_outcome: "" }] }))
      .toEqual(["Recommendation 1 needs: justification, expected outcome."]);
  });
  it("refuses an NDIA-requested report without the request reference", () => {
    expect(finaliseProblems({ ...ok, ndiaRequested: true, ndiaRequestRef: " " })).toEqual(["An NDIA-requested report needs the NDIA's request reference."]);
  });
  it("the server requires the same three recommendation fields", () => {
    const sql = fs.readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261223190200_provider_reports.sql"), "utf8");
    for (const k of ["recommendation", "justification", "expected_outcome"]) expect(sql).toContain(`r ->> '${k}'`);
  });
});

describe("helpers", () => {
  it("defaultPeriod: 8 weeks for progress, the plan to date for a reassessment", () => {
    expect(defaultPeriod("progress", "2026-11-25", "2026-07-01")).toEqual({ from: "2026-09-30", to: "2026-11-25" });
    expect(defaultPeriod("plan_reassessment", "2026-11-25", "2026-07-01")).toEqual({ from: "2026-07-01", to: "2026-11-25" });
    expect(defaultPeriod("plan_reassessment", "2026-11-25", null)).toEqual({ from: "2026-09-30", to: "2026-11-25" });
  });
  it("planElapsedPct is clamped and null without dates", () => {
    expect(planElapsedPct({ start: "2026-01-01", end: "2026-12-31" }, "2027-02-01")).toBe(100);
    expect(planElapsedPct(null, "2026-01-01")).toBeNull();
  });
  it("writingClaimPreview: hours to 2 decimals, total at the price given", () => {
    expect(writingClaimPreview(90, 73.58)).toEqual({ quantity: 1.5, total: 110.37 });
    expect(writingClaimPreview(20, 193.99)).toEqual({ quantity: 0.33, total: 64.02 });
    expect(writingClaimPreview(45, null)).toEqual({ quantity: 0.75, total: null });
  });
  it("cleanRecommendation keeps only the known fields, trimmed", () => {
    expect(cleanRecommendation({ recommendation: " A ", justification: "B", expected_outcome: "C", support: " ", ...({ note: "x" } as object) }))
      .toEqual({ recommendation: "A", justification: "B", expected_outcome: "C" });
  });
  it("every refusal the server raises has plain words", () => {
    const sql = fs.readFileSync(path.resolve(__dirname, "../../supabase/migrations/20261223190200_provider_reports.sql"), "utf8");
    const codes = [...sql.matchAll(/raise exception '([a-z_]+)'/g)].map((m) => m[1]).filter((c) => c !== "unauthenticated");
    expect(codes.length).toBeGreaterThan(15);
    for (const code of codes) expect(SERVER_ERRORS[code], code).toBeTruthy();
    expect(serverErrorText("item_not_hourly")).toMatch(/by the hour/);
    expect(serverErrorText("something else")).toBe("something else");
  });
  it("todayIn gives the organisation's date, which runs ahead of UTC every Australian morning", () => {
    const at = new Date("2026-12-23T21:30:00Z"); // 08:30 on 24 Dec in Sydney (AEDT)
    expect(todayIn("Australia/Sydney", at)).toBe("2026-12-24");
    expect(todayIn("Australia/Perth", at)).toBe("2026-12-24");
    expect(todayIn("UTC", at)).toBe("2026-12-23");
  });
  it("safeTimeZone falls back to Australia/Sydney for a missing or unknown name, as tenant_tz() does", () => {
    expect(safeTimeZone("Australia/Brisbane")).toBe("Australia/Brisbane");
    expect(safeTimeZone("Mars/Olympus")).toBe("Australia/Sydney");
    expect(safeTimeZone(null)).toBe("Australia/Sydney");
  });
  it("goalStatusLabel", () => {
    expect(goalStatusLabel("achieved")).toBe("achieved");
    expect(goalStatusLabel(null)).toBe("in progress");
  });
  it("shiftHours runs past midnight when the end is not after the start", () => {
    expect(shiftHours("09:00:00", "11:30:00")).toBe(2.5);
    expect(shiftHours("22:00", "06:00")).toBe(8);
    expect(shiftHours(null, "06:00")).toBe(0);
  });
});

// ─── The reads ───────────────────────────────────────────────────────────────────────────────────
type Row = Record<string, unknown>;
function fakeClient(tables: Record<string, Row[]>, failOn?: string) {
  const from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let range: [number, number] | null = null;
    const q = {
      select() { return q; },
      eq(c: string, v: unknown) { filters.push((r) => r[c] === v); return q; },
      in(c: string, vs: unknown[]) { filters.push((r) => vs.includes(r[c])); return q; },
      gte(c: string, v: string) { filters.push((r) => String(r[c]) >= v); return q; },
      lte(c: string, v: string) { filters.push((r) => String(r[c]) <= v); return q; },
      lt(c: string, v: string) { filters.push((r) => String(r[c]) < v); return q; },
      order() { return q; },
      range(a: number, b: number) { range = [a, b]; return q; },
      maybeSingle() { return run(true); },
      then(res: (v: unknown) => void, rej: (e: unknown) => void) { return run(false).then(res, rej); },
    };
    const run = async (single: boolean) => {
      if (failOn === table) return { data: null, error: { message: "permission denied" } };
      let rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      if (range) rows = rows.slice(range[0], range[1] + 1);
      return { data: single ? rows[0] ?? null : rows, error: null };
    };
    return q;
  };
  return { from };
}

const T = (): Record<string, Row[]> => ({
  tenants: [{ id: "t1", timezone: "Australia/Sydney" }],
  clients: [{ id: "c1", name: "Pat Participant" }],
  care_plans: [{ id: "p1", plan_start_date: "2026-07-01", plan_end_date: "2027-06-30" }],
  client_shifts: [
    { id: "s1", client_id: "c1", shift_date: "2026-10-02", start_time: "09:00:00", end_time: "12:00:00", status: "completed", ndis_support_item_number: "04_210_0125_6_1", service_type: null, employee_id: "w1", is_demo_data: false },
    { id: "s2", client_id: "c1", shift_date: "2026-10-03", start_time: "22:00:00", end_time: "06:00:00", status: "approved", ndis_support_item_number: "01_002_0107_1_1", service_type: null, employee_id: "w2", is_demo_data: false },
    { id: "s3", client_id: "c1", shift_date: "2026-10-04", start_time: "09:00:00", end_time: "11:00:00", status: "cancelled", ndis_support_item_number: null, service_type: null, employee_id: null, is_demo_data: false },
    { id: "s4", client_id: "c1", shift_date: "2026-10-05", start_time: "09:00:00", end_time: "11:00:00", status: "completed", ndis_support_item_number: null, service_type: null, employee_id: "w1", is_demo_data: true },
    { id: "s5", client_id: "c1", shift_date: "2026-12-01", start_time: "09:00:00", end_time: "11:00:00", status: "completed", ndis_support_item_number: null, service_type: null, employee_id: "w1", is_demo_data: false },
  ],
  shift_cancellations: [{ id: "x1", shift_id: "s3", reason: "Unwell", cancelled_by_kind: "family" }],
  care_plan_goals: [
    { id: "g1", care_plan_id: "p1", goal_text: "Bus alone", status: "in_progress", target_date: null, progress_notes: null, review_status: "active", created_at: "2026-07-02", is_demo_data: false },
    { id: "g2", care_plan_id: "p1", goal_text: "Old goal", status: "achieved", target_date: null, progress_notes: null, review_status: "superseded", created_at: "2026-07-02", is_demo_data: false },
  ],
  client_notes: [
    { id: "n1", related_goal_id: "g1", content: "Early note", created_at: "2026-10-05T01:00:00Z", is_demo_data: false },
    { id: "n2", related_goal_id: "g1", content: "Latest note", created_at: "2026-11-20T01:00:00Z", is_demo_data: false },
    { id: "n3", related_goal_id: "g1", content: "Before the period", created_at: "2026-09-01T01:00:00Z", is_demo_data: false },
    // 1 Oct 00:00 in Sydney (AEST) is 30 Sep in UTC: inside the period.
    { id: "n4", related_goal_id: "g1", content: "First morning", created_at: "2026-09-30T14:00:00Z", is_demo_data: false },
    // 26 Nov 01:30 in Sydney (AEDT) is still 25 Nov in UTC: after the period.
    { id: "n5", related_goal_id: "g1", content: "Next morning", created_at: "2026-11-25T14:30:00Z", is_demo_data: false },
  ],
  incidents: [
    { id: "i1", client_id: "c1", occurred_at: "2026-10-12T03:00:00Z", created_at: "2026-10-12T04:00:00Z", incident_type: "fall", severity: "low", is_demo_data: false },
    { id: "i2", client_id: "c1", occurred_at: null, created_at: "2026-08-01T00:00:00Z", incident_type: "other", severity: "high", is_demo_data: false },
    // 1 Oct 07:30 in Sydney is 30 Sep in UTC: on the period's first day, dated by the organisation's day.
    { id: "i3", client_id: "c1", occurred_at: "2026-09-30T21:30:00Z", created_at: "2026-09-30T21:40:00Z", incident_type: "behaviour", severity: "medium", is_demo_data: false },
  ],
  funding_buckets: [
    { id: "b1", care_plan_id: "p1", category_name: "Core", allocated_amount: 1000, spent_amount: 200, committed_amount: 50, is_active: true, review_status: "active", is_demo_data: false },
    { id: "b2", care_plan_id: "p1", category_name: "Retired", allocated_amount: 1000, spent_amount: 0, committed_amount: 0, is_active: false, review_status: "active", is_demo_data: false },
  ],
  client_contacts: [{ id: "k1", client_id: "c1", name: "Sam Parent", relationship: "mother", is_primary: true, is_demo_data: false }],
});

describe("loadReportEvidence", () => {
  const scope = { tenantId: "t1", clientId: "c1", carePlanId: "p1", from: "2026-10-01", to: "2026-11-25" };
  it("reads the period's delivered supports, cancellations, active goals with their notes, incidents, funds and contacts", async () => {
    const e = await loadReportEvidence(scope, fakeClient(T()));
    expect(e.delivered.map((d) => [d.date, d.hours])).toEqual([["2026-10-02", 3], ["2026-10-03", 8]]);
    expect(e.cancellations).toEqual([{ date: "2026-10-04", reason: "Unwell", byParticipant: true }]);
    expect(e.goals.map((g) => g.text)).toEqual(["Bus alone"]);
    expect(e.goals[0].notes.map((n) => [n.date, n.content])).toEqual([["2026-11-20", "Latest note"], ["2026-10-05", "Early note"], ["2026-10-01", "First morning"]]);
    expect(e.incidents).toEqual([{ date: "2026-10-12", type: "fall", severity: "low" }, { date: "2026-10-01", type: "behaviour", severity: "medium" }]);
    expect(e.budgets).toEqual([{ category: "Core", allocated: 1000, spent: 200, committed: 50 }]);
    expect(e.contacts).toEqual([{ name: "Sam Parent", relationship: "mother" }]);
    expect(e.plan).toEqual({ start: "2026-07-01", end: "2027-06-30" });
  });
  for (const table of ["tenants", "clients", "care_plans", "client_shifts", "shift_cancellations", "care_plan_goals", "client_notes", "incidents", "funding_buckets", "client_contacts"]) {
    it(`stops when ${table} cannot be read`, async () => {
      await expect(loadReportEvidence(scope, fakeClient(T(), table))).rejects.toThrow(/Couldn't load/);
    });
  }
  it("pages past 1,000 shifts", async () => {
    const t = T();
    t.client_shifts = Array.from({ length: 2100 }, (_, i) => ({ id: `s${i}`, client_id: "c1", shift_date: "2026-10-10", start_time: "09:00", end_time: "10:00",
      status: "completed", ndis_support_item_number: null, service_type: null, employee_id: null, is_demo_data: false }));
    const e = await loadReportEvidence(scope, fakeClient(t));
    expect(e.delivered).toHaveLength(2100);
  });
});
