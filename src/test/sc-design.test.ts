import { describe, expect, it } from "vitest";
import {
  boardTag, goalHierarchy, hoursLabel, importRows, inboxRows, instrumentAction, monthSplitLine, parseCsv, rfsBody, rfsKicker,
  profileRows, releaseToast, rfsMeta, rfsTitle, routeLine, toCsv, type ScGoal, type ScRequest,
} from "@/lib/sc-workspace";
import { approvalCounts, badge, newRequestRows, shiftHours } from "@/lib/sc-approvals";
import { participantsWithAlerts } from "@/hooks/use-entity-badges";
import type { ScProfile } from "@/hooks/use-sc-workspace";

const req = (o: Partial<ScRequest>): ScRequest => ({
  id: "r", entity_id: "e", entity_name: "SC", participant_id: null, participant_name: "Aisha Patel", source: "ndia_rfs",
  reference: null, plan_start: null, plan_end: null, region: null, details: null, status: "new", stage: "referral",
  decision_notes: null, decided_at: null, created_at: "2026-09-26T09:12:00", referred_by: null,
  has_consent: false, has_agreement: false, has_booking: false, ...o,
});
const goal = (o: Partial<ScGoal>): ScGoal => ({
  goal_id: "g", goal_text: "Catch the bus", category: "community", status: "in_progress", target_date: null,
  progress_notes: null, plan_start: null, plan_end: null, notes: [], progress_pct: null, ...o,
});

describe("RFS inbox cards", () => {
  const now = new Date("2026-09-26T15:00:00");
  it("kicker says where it came from and when, in design wording", () => {
    expect(rfsKicker(req({}), now)).toBe("PACE RFS · received 09:12 today");
    expect(rfsKicker(req({ source: "mac_referral", created_at: "2026-09-25T10:00:00" }), now)).toBe("My Aged Care referral · yesterday");
    expect(rfsKicker(req({ created_at: "2026-09-02T10:00:00" }), now)).toMatch(/^PACE RFS · 2 Sep/);
  });
  it("title carries the NDIS number, meta only what was sent", () => {
    expect(rfsTitle(req({ participant_number: "NDIS 430 887 210" }))).toBe("Aisha Patel — NDIS 430 887 210");
    expect(rfsTitle(req({}))).toBe("Aisha Patel");
    expect(rfsMeta(req({ plan_start: "2026-09-01", plan_end: "2027-08-31", core_budget: 41300, cb_budget: 12400, region: "Western Sydney" })))
      .toBe("Plan 1 Sep 2026 – 31 Aug 2027 · Core $41,300 · CB $12,400 · Western Sydney");
    expect(rfsMeta(req({}))).toBe("");
    expect(rfsBody(req({ details: "Support coordination L2.", consent_to_share: true }))).toBe("Support coordination L2. Consent to share: yes.");
    expect(rfsBody(req({}))).toBeNull();
  });
  it("keeps accepted requests as cards but not direct onboardings", () => {
    const r = inboxRows([req({ id: "n" }), req({ id: "a", status: "accepted" }), req({ id: "d", status: "accepted", source: "direct" }), req({ id: "x", status: "declined" })]);
    expect(r.open.map((x) => x.id)).toEqual(["n"]);
    expect(r.accepted.map((x) => x.id)).toEqual(["a"]);
    expect(r.decided.map((x) => x.id)).toEqual(["x"]);
  });
});

describe("onboarding board tags", () => {
  const now = new Date("2026-09-26T12:00:00Z");
  it("reads from the record", () => {
    expect(boardTag(req({ stage: "active" }), now)?.label).toBe("Complete");
    expect(boardTag(req({ participant_id: "p", has_consent: true, has_agreement: true, stage: "agreement" }), now)?.label).toBe("Docs complete");
    expect(boardTag(req({ participant_id: "p", stage: "consent" }), now)?.label).toBe("Awaiting consent");
    expect(boardTag(req({ created_at: "2026-09-26T08:00:00Z" }), now)?.label).toBe("New");
    expect(boardTag(req({ created_at: "2026-09-01T08:00:00Z" }), now)).toBeNull();
  });
});

describe("goal hierarchy", () => {
  it("puts each area over its goals with the mean recorded progress", () => {
    const rows = goalHierarchy([
      goal({ goal_id: "a", goal_text: "Bus 545", progress_pct: 60 }),
      goal({ goal_id: "b", goal_text: "Library", status: "achieved", progress_pct: 90 }),
      goal({ goal_id: "c", goal_text: "Meal prep", category: "daily_living", status: "at_risk" }),
    ]);
    expect(rows.map((r) => [r.depth, r.label, r.tag?.label, r.pct])).toEqual([
      [0, "Community", "On track", 75],
      [1, "Bus 545", "Progressing", 60],
      [1, "Library", "Achieved", 90],
      [0, "Daily living", "At risk", null],
      [1, "Meal prep", "At risk", null],
    ]);
  });
});

describe("agreements actions", () => {
  it("views settled instruments, chases awaited signatures, requests missing consent", () => {
    expect(instrumentAction({ kind: "agreement", status: "Active" })).toBe("View");
    expect(instrumentAction({ kind: "agreement", status: "Signature awaited" })).toBe("Chase");
    expect(instrumentAction({ kind: "consent", status: "Not yet given" })).toBe("Request");
    expect(instrumentAction({ kind: "consent", status: "Granted" })).toBe("View");
  });
});

describe("case notes and routing copy", () => {
  it("formats hours in tenths", () => {
    expect(hoursLabel(18)).toBe("0.3 h");
    expect(monthSplitLine(72, 12)).toBe("This month: 1.2 h billable · 0.2 h non-billable.");
  });
  it("says where a released shift goes by funding type", () => {
    expect(routeLine("plan_managed")).toMatch(/^Released to the plan manager for payment/);
    expect(routeLine("ndia_managed")).toMatch(/NDIA claim batch/);
    expect(routeLine("self_managed")).toMatch(/client \/ authorised representative/);
  });
});

describe("caseload CSV", () => {
  it("round-trips quoted cells", () => {
    const csv = toCsv(["Name", "Notes"], [["Sarah, M", 'said "hi"'], ["Bob", null]]);
    expect(parseCsv(csv)).toEqual([["Name", "Notes"], ["Sarah, M", 'said "hi"'], ["Bob", ""]]);
  });
  it("imports rows with a name, reports the rest", () => {
    const { rows, errors } = importRows("Name,Source,NDIS number,Plan start,Plan end\nRobert Hale,My Aged Care,AC 1,2026-09-01,2027-08-31\n,NDIA,,,\nX Y,,,01/09/2026,\n");
    expect(rows).toEqual([{ name: "Robert Hale", source: "mac_referral", number: "AC 1", planStart: "2026-09-01", planEnd: "2027-08-31", region: null, details: null }]);
    expect(errors).toEqual(["Row 3: no name.", "Row 4: dates must be YYYY-MM-DD."]);
    expect(importRows("Foo\nbar").errors).toEqual(["Add a “Name” column."]);
  });
});

describe("home and badges", () => {
  const rfs = [{ id: "r1", status: "new", participant_name: "Aisha", source: "ndia_rfs", created_at: "2026-09-26T09:00:00Z" }, { id: "r2", status: "accepted", participant_name: "B", source: "ndia_rfs", created_at: "2026-09-20T09:00:00Z" }];
  const portal = [{ id: "p1", status: "pending", participant_name: "Sarah", requester_role: "family", request_type: "service", message: "Sat community access", created_at: "2026-09-26T10:00:00Z" }];
  const jobs = [{ id: "j1", status: "pending_approval", participant_name: "Dot", service_summary: "Yard clear", raised_at: "2026-09-25T10:00:00Z" }, { id: "j2", status: "open", participant_name: "E", service_summary: "Garden", raised_at: "2026-09-01T10:00:00Z" }];
  it("counts what waits on the coordinator", () => {
    expect(approvalCounts({ rfs, portal, jobs, shifts: [{ reviewed_at: null }, { reviewed_at: "x" }] })).toEqual({ newRequests: 1, jobs: 1, requests: 1, shifts: 1, approvals: 3 });
    expect(badge(0)).toBe("");
    expect(badge(2)).toBe("2");
  });
  it("lists new requests newest first", () => {
    expect(newRequestRows({ rfs, portal, jobs }).map((r) => [r.key, r.go])).toEqual([["p:p1", "approvals"], ["r:r1", "rfs"], ["j:j1", "job-board"]]);
  });
  it("measures shift hours across midnight", () => {
    expect(shiftHours("09:00:00", "12:00:00")).toBe(3);
    expect(shiftHours("22:00", "02:00")).toBe(4);
  });
  it("counts participants whose categories burn ahead of pace", () => {
    const rows = [
      { participant_id: "a", service_kind: "sc", plan_start_date: "2026-03-01", plan_end_date: "2027-02-28", buckets: [{ category_name: "Core", allocated_amount: 14200, spent_amount: 9860, committed_amount: 0 }] },
      { participant_id: "b", service_kind: "sc", plan_start_date: "2026-03-01", plan_end_date: "2027-02-28", buckets: [{ category_name: "Core", allocated_amount: 32400, spent_amount: 14000, committed_amount: 0 }] },
    ];
    expect(participantsWithAlerts(rows, "2026-08-13")).toBe(1);
  });
});

describe("participant profile rows", () => {
  const p: ScProfile = {
    participant_id: "p", name: "Sarah", segment: "ndis", number_label: "NDIS number", number: "*** *** 567",
    plan_start: "2026-03-01", plan_end: "2027-02-28", plan_status: "active", hcp_level: null, management: "plan_managed",
    plan_manager: "Precision Plan Management", primary_contact: { name: "Karen Mitchell", relationship: "mother", nominee: null },
    supports: [{ label: "Community Access", hours: 3 }], provider: "Harbour Care", regular_worker: "Alice Johnson",
    consents: [{ label: "Family Access (Karen)", active: true }, { label: "Photos", active: false }], language: null,
  };
  it("follows the design field order with only recorded values", () => {
    expect(profileRows(p)).toEqual([
      ["NDIS number", "*** *** 567"],
      ["Plan", "1 Mar 2026 – 28 Feb 2027 · Plan-managed"],
      ["Primary contact", "Karen Mitchell (mother)"],
      ["Supports", "Community Access 3 h"],
      ["Provider", "Harbour Care · Alice Johnson (regular worker)"],
      ["Consents", "Family Access (Karen) ✓ · Photos ✗"],
      ["Plan manager", "Precision Plan Management"],
    ]);
    expect(profileRows({ ...p, management: "self_managed", number: null, supports: [], consents: [] }).map((r) => r[1]))
      .toEqual(["Not recorded", "1 Mar 2026 – 28 Feb 2027 · Self-managed", "Karen Mitchell (mother)", "Not recorded", "Harbour Care · Alice Johnson (regular worker)", "None on record"]);
  });
  it("adds the primary contact's own consent, naming only what it covers", () => {
    const withScope = { ...p, primary_contact: { ...p.primary_contact!, consent_scope: ["progress_notes", "personal_details"] } };
    expect(profileRows(withScope)[2]).toEqual(["Primary contact", "Karen Mitchell (mother) — consent: progress notes, personal details"]);
    const empty = { ...p, primary_contact: { ...p.primary_contact!, consent_scope: [] } };
    expect(profileRows(empty)[2][1]).toBe("Karen Mitchell (mother) — family access consent on record");
  });
});

describe("release toast", () => {
  it("names the route and only who was actually notified", () => {
    expect(releaseToast({ route: "plan_managed", notified: 2, plan_manager_notified: 1 }))
      .toBe("Released for payment — routed to the plan manager; the provider and the plan manager notified");
    expect(releaseToast({ route: "self_managed", notified: 0 })).toBe("Released for payment — routed for invoice to the client / family");
  });
});
