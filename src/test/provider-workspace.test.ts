import { describe, expect, it } from "vitest";
import {
  fundingCard, schadsTag, shortName,
  ADMIN_ONLY_MODULE_IDS, PROVIDER_CARE_OPS, PROVIDER_MODULE_GROUPS, agreementRow, badgeText, chainFacts, chainSteps,
  complianceStatus, costingTotals, daysBetween, expiryText, invoiceCell, itemLabel, moveWarning, pipelineCard,
  pipelineColumns, profitabilityInsight, shiftTag, time12, type CostedShift, type IntakeChain, type PipelineRow,
} from "@/lib/provider-workspace";
import type { RegisterRow } from "@/lib/service-agreements";

const pipe = (o: Partial<PipelineRow>): PipelineRow => ({
  client_id: "c1", client_name: "Thomas Brown", segment: "ndis", plan_management_type: "plan_managed", created_at: "2026-09-20T10:00:00Z",
  stage: "referral", auto_stage: "referral", manual: false, has_consent: false, care_plan_status: null, has_signed_agreement: false,
  next_visit: null, first_delivered: null, ...o,
});

describe("provider sidebar config", () => {
  it("lists the design's eight Care Operations sections in order, each gated by a module", () => {
    expect(PROVIDER_CARE_OPS.map((e) => e.label)).toEqual([
      "Intake pipeline", "Care plan intake", "Service agreements", "Roster builder", "Compliance register", "Costing & invoicing", "Capacity", "Plan reviews",
    ]);
    expect(PROVIDER_CARE_OPS.every((e) => !!e.moduleId)).toBe(true);
  });
  it("keeps the design's group order and never lists admin-gated modules as reachable", () => {
    expect(PROVIDER_MODULE_GROUPS.map((g) => g.label)).toEqual([
      "Care modules", "Finance insights", "Human Resources", "Sales & CRM", "Operations", "Communications", "AI & Automation", "Platform",
    ]);
    expect(ADMIN_ONLY_MODULE_IDS.has("webhooks")).toBe(true);
  });
  it("shows a badge only for a positive count", () => {
    expect(badgeText({ roster: 2 }, "roster")).toBe("2");
    expect(badgeText({ roster: 0 }, "roster")).toBeNull();
    expect(badgeText({ roster: 140 }, "roster")).toBe("99+");
    expect(badgeText(undefined, "roster")).toBeNull();
  });
});

describe("intake pipeline", () => {
  it("tags a fresh referral New and an old one with its wait", () => {
    expect(pipelineCard(pipe({}), "2026-09-26").tag).toBe("New");
    expect(pipelineCard(pipe({ created_at: "2026-09-01T00:00:00Z" }), "2026-09-26").tag).toBe("Waiting 25 d");
  });
  it("describes the record honestly", () => {
    const c = pipelineCard(pipe({ stage: "docs", auto_stage: "docs", care_plan_status: "pending_review" }), "2026-09-26");
    expect(c.sub).toBe("NDIS · plan-managed · care plan awaiting approval");
    expect(c.tag).toBe("Awaiting consent");
    expect(pipelineCard(pipe({ segment: "aged_care", stage: "active", auto_stage: "active" }), "2026-09-26").sub).toBe("Aged care · no care plan yet");
  });
  it("flags a manual move that runs ahead of the records", () => {
    const r = pipe({ stage: "agreement", auto_stage: "referral", manual: true });
    expect(pipelineCard(r, "2026-09-26").tag).toBe("Moved manually");
    expect(moveWarning(r, "agreement")).toBe("No consent or care plan is on file yet.");
    expect(moveWarning(pipe({ has_consent: true, has_signed_agreement: true, next_visit: "2026-10-01" }), "active")).toBe("No visit has been delivered yet.");
  });
  it("groups rows into the five design columns", () => {
    const cols = pipelineColumns([pipe({}), pipe({ client_id: "c2", stage: "active" })]);
    expect(cols.map((c) => c.label)).toEqual(["Referral received", "Docs & consent", "Agreement signed", "Scheduled", "Active"]);
    expect(cols[0].items).toHaveLength(1);
    expect(cols[4].items).toHaveLength(1);
  });
  it("counts days across months", () => { expect(daysBetween("2026-08-30", "2026-09-02")).toBe(3); });
});

const chain = (o: Partial<IntakeChain> = {}): IntakeChain => ({
  care_plan_id: "p1", review_status: "pending_review", segment: "aged_care", plan_start: "2026-08-18", plan_end: null, total_budget: 40529.6,
  client: { id: "c1", name: "Thomas Brown", plan_management_type: null, has_email: true, is_complex: true, plan_manager: null, support_coordinator: null },
  supports: [{ category: "Domestic", item_code: null, description: "Domestic assistance", hours: 2.5, unit_price: null, amount: 40529.6 }],
  agreement_value: 40529.6, agreement: null,
  shifts: { draft: 2, scheduled: 0, assigned: 1, first: "2026-08-21", workers: ["Bob Martinez"] },
  goals: 1, consents: 0, portal_invites: [{ kind: "family", record_id: "f1", name: "Jean Brown", phone: null }], ...o,
});

describe("care-plan intake chain", () => {
  it("stages eight steps until approval", () => {
    const s = chainSteps(chain(), false);
    expect(s).toHaveLength(8);
    expect(s.every((x) => x.tag === "Staged")).toBe(true);
    expect(s[0].sub).toContain("Jean Brown");
    expect(s[6].sub).toContain("statement");
  });
  it("marks only what approval created as done; an unallocated visit needs you", () => {
    const s = chainSteps(chain({ shifts: { draft: 0, scheduled: 2, assigned: 1, first: "2026-08-21", workers: ["Bob Martinez"] } }), true);
    expect(s.slice(0, 3).map((x) => x.tag)).toEqual(["Done", "Done", "Done"]);
    expect(s[3].tag).toBe("Needs you");
    expect(s[3].sub).toContain("1 visit still unallocated");
    expect(s.slice(4).every((x) => x.tag === "Scheduled")).toBe(true);
  });
  it("lists only the facts the record holds", () => {
    const f = chainFacts(chain());
    expect(f.map((x) => x.k)).toEqual(["Participant", "Funding", "Supports", "Clinical flags", "Start"]);
    expect(f[1].v).toBe("Aged care · $40,529.60");
  });
});

describe("compliance register", () => {
  it("maps expiry to the design's status and action", () => {
    expect(complianceStatus({ days_left: 20, blocks_roster: false, state: "valid" })).toMatchObject({ label: "20 days", action: "chase", actionLabel: "Chase renewal" });
    expect(complianceStatus({ days_left: 50, blocks_roster: false, state: "valid" })).toMatchObject({ tone: "outline", actionLabel: "Remind" });
    expect(complianceStatus({ days_left: 400, blocks_roster: false, state: "cleared" })).toMatchObject({ label: "Valid", action: null });
    expect(complianceStatus({ days_left: -3, blocks_roster: true, state: "expired" })).toMatchObject({ label: "Blocked from roster", actionLabel: "Escalate" });
    expect(complianceStatus({ days_left: -3, blocks_roster: false, state: "unverified" }).label).toBe("Expired");
  });
  it("labels qualifications and expiry", () => {
    expect(itemLabel({ source: "qualification", item: "first_aid" })).toBe("First Aid");
    expect(itemLabel({ source: "document", item: "Police check" })).toBe("Police check");
    expect(expiryText({ expiry_date: "2026-08-01", days_left: -10 })).toMatch(/^Expired /);
    expect(expiryText({ expiry_date: null, days_left: null })).toBe("—");
  });
});

describe("costing", () => {
  const row = (o: Partial<CostedShift>): CostedShift => ({ shiftId: "s", date: "2026-09-22", clientId: "a", employeeId: "e", hours: 3, revenue: 200, cost: 100, margin: 100, marginPct: 50, dayType: "weekday", rateVerified: true, ...o });
  it("totals revenue, cost and margin", () => {
    expect(costingTotals([row({}), row({ revenue: 100, cost: 80 })])).toEqual({ revenue: 300, cost: 180, marginPct: 40, unverified: 0 });
    expect(costingTotals([]).marginPct).toBeNull();
  });
  it("compares weekday with weekend margin and names low-margin clients", () => {
    const names = new Map([["a", "Sarah M"], ["b", "David C"]]);
    const i = profitabilityInsight([row({}), row({}), row({ dayType: "saturday", revenue: 200, cost: 170 }), row({ clientId: "b", revenue: 100, cost: 95, hours: 1 })], names);
    expect(i?.title).toBe("Weekday daytime shifts carry the margin");
    expect(i?.meta).toContain("David C");
    expect(profitabilityInsight([row({})], names)).toBeNull();
  });
  it("offers approval only for a drafted invoice", () => {
    expect(invoiceCell({ id: "i", invoice_number: "N-1", status: "draft", total: 1 }).canApprove).toBe(true);
    expect(invoiceCell({ id: "i", invoice_number: "N-1", status: "approved", total: 1 }).label).toBe("Approved");
    expect(invoiceCell(undefined).canApprove).toBe(false);
  });
  it("offers to issue a weekly invoice only once its week has closed", () => {
    const open = invoiceCell({ id: "w", invoice_number: "DRAFT-x", status: "draft", total: 100, weekly: true, weekClosed: false });
    expect(open.canApprove).toBe(false);
    expect(open.label).toBe("On this week's invoice");
    const closed = invoiceCell({ id: "w", invoice_number: "DRAFT-x", status: "draft", total: 100, weekly: true, weekClosed: true });
    expect(closed.canApprove).toBe(true);
    expect(closed.actionLabel).toBe("Issue weekly invoice");
    expect(closed.actionLabel).not.toContain("DRAFT-");
    expect(invoiceCell({ id: "w", invoice_number: "NDIS-0012", status: "approved", total: 100, weekly: true }).label).toBe("Issued NDIS-0012");
  });
});

describe("roster builder", () => {
  it("formats times compactly", () => { expect(time12("10:00")).toBe("10:00"); expect(time12("21:30")).toBe("9:30 PM"); expect(time12(null)).toBe("—"); });
  it("prefers a blocking flag, then penalty days, then OK", () => {
    const f = [{ shift_id: "s", employee_id: null, shift_date: "2026-09-24", code: "daily_overtime", severity: "warn" as const, message: "" },
      { shift_id: "s", employee_id: null, shift_date: "2026-09-24", code: "min_engagement", severity: "block" as const, message: "" }];
    expect(shiftTag(f, "2026-09-24", new Set())).toEqual({ tag: "Min engagement", tone: "accent" });
    expect(shiftTag([], "2026-09-26", new Set()).tag).toBe("Saturday rate");
    expect(shiftTag([], "2026-09-24", new Set(["2026-09-24"])).tag).toBe("Public holiday rate");
    expect(shiftTag([], "2026-09-24", new Set())).toEqual({ tag: "OK", tone: "neutral" });
  });
});

describe("service agreements", () => {
  const agr = (o: Partial<RegisterRow>): RegisterRow => ({
    id: "a", client_id: "c", client_name: "James Cooper", care_plan_id: null, parent_id: null, version: 1, status: "signed",
    start_date: "2026-06-01", end_date: "2027-05-31", total_value: 20000, spent: 16200, pct_used: 81, threshold: "over_80",
    lines: [{ description: "Daily activities", hours: 9 }], notes: null, sent_at: null, signed_at: null, signed_document_id: null,
    open_variation_id: null, created_at: "2026-06-01", ...o,
  });
  it("shows the 80% threshold with a Variation action", () => {
    const r = agreementRow(agr({}));
    expect(r).toMatchObject({ utilised: "81%", status: "80% threshold", action: "vary", actionLabel: "Variation" });
    expect(r.agreement).toMatch(/^Daily activities 9 h · \$20,000\.00 · to /);
  });
  it("covers drafts, pending signatures and pending variations", () => {
    expect(agreementRow(agr({ status: "draft", threshold: null, pct_used: null })).status).toBe("Drafted");
    expect(agreementRow(agr({ status: "sent" })).actionLabel).toBe("Record signed");
    expect(agreementRow(agr({ open_variation_id: "v" })).status).toBe("Variation pending");
    expect(agreementRow(agr({ threshold: "ok", signed_document_id: "d" }))).toMatchObject({ status: "Active", actionLabel: "View" });
  });
});

describe("costing names and funding periods", () => {
  it("shortens names and prints SCHADS coordinates", () => {
    expect(shortName("Sarah Mitchell")).toBe("Sarah M");
    expect(shortName("Cher")).toBe("Cher");
    expect(shortName(null)).toBe("—");
    expect(schadsTag(3, 2)).toBe("L3.2");
    expect(schadsTag(3, null)).toBe("L3");
    expect(schadsTag(null, 1)).toBeNull();
  });
  it("says nothing without current periods, on track without risks, and names the risky ones", () => {
    const names = new Map([["c1", "Maria Santos"]]);
    expect(fundingCard([], 0, names)).toBeNull();
    expect(fundingCard([], 3, names)).toMatchObject({ title: "NDIS funding periods on track", tag: "On track", tone: "neutral" });
    const c = fundingCard([{ client_id: "c1", sequence: 2, flag: "burning_fast", pct_funds_used: 82.4, pct_time_elapsed: 45 }], 3, names)!;
    expect(c.title).toBe("NDIS funding periods — 1 of 3 needs attention");
    expect(c.meta).toBe("Maria S: period 2 at 82% used with 45% of the period gone — spending faster than time.");
    expect(c.tag).toBe("1 flag");
  });
});
