import { describe, expect, it } from "vitest";
import {
  budgetSub, cancelCopy, canCancelVisit, caseloadImportRows, groupNote, parseCsv, dayLabel, longDate, paceNote, planGroups, portalHomePath, requestColumns, requestCopy,
  routingText, statementCsv, visitTag, visitWho, wellbeingRows, type PortalRequest, type Visit,
} from "@/lib/mobile-portal";

const visit = (over: Partial<Visit> = {}): Visit => ({
  id: "v1", date: "2026-08-12", start: "10:00:00", end: "13:00:00", service: "Community access", status: "scheduled",
  worker: "Alice Johnson", worker_photo: null, offered_to: null, checked_in_at: null, checked_out_at: null, has_note: false,
  notice_hours: 30, fee: 129.24, cancel: null, from_request: false, ...over,
});
const req = (over: Partial<PortalRequest> = {}): PortalRequest => ({
  id: "r1", service: "Community access", date: "2026-08-16", start: "10:00", end: "12:00", note: null, stage: "sent",
  worker: null, declines: 0, requested_by: "client", decision_note: null, created_at: "2026-08-12T00:00:00Z", shift_id: null, ...over,
});

describe("mobile portal routing", () => {
  it("sends each role to its portal, participants to consent first", () => {
    expect(portalHomePath({ role: "participant", consent_pending: [{ id: "f", name: "Karen", relationship: null, email: null, scope: "care", decided: false }] })).toBe("/m/consent");
    expect(portalHomePath({ role: "participant", consent_pending: [] })).toBe("/m/p");
    expect(portalHomePath({ role: "family" })).toBe("/m/f");
    expect(portalHomePath({ role: "coordinator" })).toBe("/m/c");
    expect(portalHomePath({ role: null })).toBeNull();
  });
});

describe("dates", () => {
  it("labels days relative to today", () => {
    expect(dayLabel("2026-08-12", "2026-08-12")).toBe("Today");
    expect(dayLabel("2026-08-13", "2026-08-12")).toBe("Tomorrow");
    expect(dayLabel("2026-08-15", "2026-08-12")).toBe("Sat 15 Aug");
    expect(longDate("2026-08-12")).toBe("Wednesday 12 August");
  });
});

describe("visits", () => {
  it("says who is coming", () => {
    expect(visitWho(visit())).toBe("Alice Johnson");
    expect(visitWho(visit({ worker: null, offered_to: "Ben Carter" }))).toBe("Ben Carter · awaiting confirmation");
    expect(visitWho(visit({ worker: null }))).toBe("Worker being matched");
  });
  it("tags cancellations by notice", () => {
    expect(visitTag(visit({ status: "cancelled", cancel: { by: "family", late: true } })).tag).toBe("Cancelled · short notice");
    expect(visitTag(visit({ status: "cancelled", cancel: { by: "participant", late: false } })).tag).toBe("Cancelled");
    expect(visitTag(visit({ worker: null })).tag).toBe("Matching");
    expect(visitTag(visit({ status: "completed" })).tag).toBe("Completed");
  });
  it("only lets a visit be cancelled before it starts", () => {
    expect(canCancelVisit(visit())).toBe(true);
    expect(canCancelVisit(visit({ checked_in_at: "2026-08-12T00:02:00Z" }))).toBe(false);
    expect(canCancelVisit(visit({ notice_hours: -1 }))).toBe(false);
    expect(canCancelVisit(visit({ status: "completed" }))).toBe(false);
  });
  it("words the 48h policy without promising a charge the provider hasn't applied", () => {
    const late = cancelCopy(true, 129.24, 48);
    expect(late.head).toBe("Under 48 hours notice — the full charge can apply");
    expect(late.msg).toContain("($129.24)");
    expect(cancelCopy(false, 129.24, 48).head).toBe("More than 48 hours notice — no charge");
  });
});

describe("requests", () => {
  it("moves the board along the stages", () => {
    const cols = requestColumns(req({ stage: "matched", worker: "Alice Johnson" }), "2026-08-12", "Grace Kim");
    expect(cols.map((c) => c.reached)).toEqual([true, true, true, false]);
    expect(cols.find((c) => c.hasCard)?.cardSub).toBe("Offered to Alice Johnson");
    expect(requestColumns(req({ stage: "rejected" }), "2026-08-12", "Grace Kim").some((c) => c.reached)).toBe(false);
  });
  it("explains each stage", () => {
    expect(requestCopy(req(), "Grace Kim", "2026-08-12").body).toBe("Sent to Grace Kim, your support coordinator. You’ll hear back shortly.");
    expect(requestCopy(req({ stage: "rejected", decision_note: "Not enough Core budget" }), "Grace Kim", "2026-08-12").body).toBe("Grace: “Not enough Core budget”");
    expect(requestCopy(req({ stage: "scheduled", worker: "Ben Carter", declines: 1 }), "Grace Kim", "2026-08-12").body).toContain("next best match: Ben Carter has accepted");
    expect(requestCopy(req({ stage: "scheduled", worker: "Alice Johnson" }), "Grace Kim", "2026-08-12").settled).toBe(true);
  });
});

describe("budget", () => {
  it("compares spend with time elapsed", () => {
    expect(paceNote({ pct: 50, from: "2026-01-01", until: "2026-12-31" }, "2026-07-01")).toBe("50% used · On track");
    expect(paceNote({ pct: 80, from: "2026-01-01", until: "2026-12-31" }, "2026-07-01")).toBe("80% used · Faster than planned");
    expect(paceNote({ pct: 10, from: "2026-01-01", until: "2026-12-31" }, "2026-07-01")).toBe("10% used · Underspent");
  });
  it("rolls NDIS categories up and keeps plan-managed amounts out", () => {
    const g = planGroups([
      { name: "Daily activities", category: "core_daily_activities", total: 1000, used: 400, pct: 40, from: null, until: "2027-02-28" },
      { name: "Community", category: "core_social_community", total: 1000, used: 600, pct: 60, from: null, until: "2027-02-28" },
      { name: "Improved daily living", category: "cb_improved_daily_living", total: null, used: null, pct: 25, from: null, until: null },
    ]);
    expect(g.find((x) => x.name === "Core supports")).toMatchObject({ total: 2000, used: 1000, pct: 50 });
    expect(g.find((x) => x.name === "Capacity building")).toMatchObject({ total: null, pct: 25 });
  });
  it("words the plan by funding", () => {
    expect(budgetSub("self_managed", { start: "2026-03-01", end: "2027-02-28", level: null }, null)).toBe("Your NDIS plan · 1 Mar 2026 – 28 Feb 2027 · Self-managed");
    expect(budgetSub("aged_care", { start: null, end: null, level: 4 }, "Maria")).toBe("Maria’s Support at Home · Classification 4 · managed by their provider");
  });
  it("leaves the amount column off plan-managed statements", () => {
    const rows = [{ date: "2026-07-01", service: "Community access", worker: "Alice", hours: 3, amount: 129.24 }];
    expect(statementCsv(rows, "plan_managed").split("\n")[0]).toBe("Date,Service,Worker,Hours");
    expect(statementCsv(rows, "self_managed").split("\n").at(-1)).toBe("Total,,,,129.24");
  });
  it("describes what billing already did with a visit", () => {
    expect(routingText("plan_managed", "INV-1", false)).toContain("plan manager's review queue");
    expect(routingText("ndia_managed", null, true)).toContain("PRODA");
    expect(routingText("aged_care", "INV-2", false)).toContain("statement");
  });
});

describe("wellbeing", () => {
  it("summarises the last visits' checks", () => {
    const rows = wellbeingRows({ visits: 5, mood_good: 4, mood_recorded: 5, meals_well: 5, meals_recorded: 5, incidents_30d: 0 });
    expect(rows.map((r) => `${r.k}:${r.v}:${r.tag}`)).toEqual(["Mood:Good on 4 of 5 visits:Steady", "Meals:Ate well on 5 of 5:Great", "Incidents:None in the last 30 days:Clear"]);
  });
});

describe("caseload import", () => {
  it("parses quoted CSV cells, doubled quotes and CRLF", () => {
    expect(parseCsv('a,"b, c","say ""hi"""\r\n1,2,3\r\n')).toEqual([["a", "b, c", 'say "hi"'], ["1", "2", "3"]]);
  });
  it("reads this app's own caseload export back in", () => {
    const csv = 'Participant,Plan,Next visit,Worker,Plan ends,Onboarding\nSarah Mitchell,NDIS · Self-managed,,,,done\n"Hale, Robert",Support at Home,,,,pending\n';
    expect(caseloadImportRows(csv)).toEqual({ rows: [{ name: "Sarah Mitchell", funding: "NDIS" }, { name: "Hale, Robert", funding: "Support at Home" }], error: null });
  });
  it("maps other systems' funding words and drops blanks and repeats", () => {
    const csv = "﻿Name,Funding\nAnn Lee,HCP Level 2\nBo Chan,CHSP\n,NDIS\nann lee,NDIS\nCy Doe,\n";
    expect(caseloadImportRows(csv).rows).toEqual([
      { name: "Ann Lee", funding: "Support at Home" }, { name: "Bo Chan", funding: "CHSP" }, { name: "Cy Doe", funding: "NDIS" },
    ]);
  });
  it("needs a name column", () => {
    expect(caseloadImportRows("Id,Plan\n1,NDIS\n").error).toMatch(/name column/);
    expect(caseloadImportRows("Name\n").error).toMatch(/no participant rows/);
  });
});

describe("plan rows", () => {
  it("say the pace and the plan end, as the design's Core / Capacity building rows do", () => {
    expect(groupNote({ pct: 45, from: "2026-03-01", until: "2027-02-28" }, "2026-08-12")).toBe("On track · plan ends 28 Feb 2027");
    expect(groupNote({ pct: 10, from: null, until: null }, "2026-08-12")).toBe("");
  });
});
