// NDIS claim deadlines (board task C03). claimDeadline() mirrors public.ndis_claim_deadline() in
// supabase/migrations/20261223140300_ndis_claim_deadline_ageing.sql; the CASES table here is the same one
// supabase/tests/ndis_claim_deadline_regression.sql pins on the SQL side, so the two cannot drift apart.
import { describe, expect, it } from "vitest";
import {
  ageingRowLink, claimDeadline, claimDeliveredOn, claimNeedsLodging, daysLeftText, deadlineTitle, levelRank,
  localIsoDate, sortByUrgency, summariseAgeing, CLAIM_DEADLINE_LEVELS, WORK_ORDER, type AgeingRow, type ClaimDeadlineLevel,
} from "@/lib/claim-deadline";

// [delivered, on, org window, window, warn window, deadline, days left, level]
const CASES: Array<[string, string, number, number, number, string, number, ClaimDeadlineLevel]> = [
  // 90-day rule, from 1 Dec 2026: warnings at 60, 75 and 85 days after delivery (30, 15, 5 days left)
  ["2026-12-01", "2026-12-01", 0, 90, 90, "2027-03-01", 90, "ok"],
  ["2026-12-01", "2027-01-29", 0, 90, 90, "2027-03-01", 31, "ok"],
  ["2026-12-01", "2027-01-30", 0, 90, 90, "2027-03-01", 30, "due_soon"],
  ["2026-12-01", "2027-02-13", 0, 90, 90, "2027-03-01", 16, "due_soon"],
  ["2026-12-01", "2027-02-14", 0, 90, 90, "2027-03-01", 15, "urgent"],
  ["2026-12-01", "2027-02-23", 0, 90, 90, "2027-03-01", 6, "urgent"],
  ["2026-12-01", "2027-02-24", 0, 90, 90, "2027-03-01", 5, "final"],
  ["2026-12-01", "2027-03-01", 0, 90, 90, "2027-03-01", 0, "final"],
  ["2026-12-01", "2027-03-02", 0, 90, 90, "2027-03-01", -1, "expired"],
  // a leap year: 90 days after 1 Feb 2028 is 1 May 2028
  ["2028-02-01", "2028-05-01", 0, 90, 90, "2028-05-01", 0, "final"],
  // delivered before 1 Dec 2026: the gate keeps 730 days, but the warnings still count against 90
  ["2026-11-30", "2027-01-28", 0, 730, 90, "2028-11-29", 31, "ok"],
  ["2026-11-30", "2027-01-29", 0, 730, 90, "2028-11-29", 30, "due_soon"],
  ["2026-11-30", "2027-02-28", 0, 730, 90, "2028-11-29", 0, "final"],
  ["2026-11-30", "2027-03-01", 0, 730, 90, "2028-11-29", -1, "past_90_days"],
  ["2026-11-30", "2028-11-29", 0, 730, 90, "2028-11-29", -640, "past_90_days"],
  ["2026-11-30", "2028-11-30", 0, 730, 90, "2028-11-29", -641, "expired"],
  // an organisation's own window narrows, never widens
  ["2026-12-10", "2026-12-20", 30, 30, 30, "2027-01-09", 20, "due_soon"],
  ["2026-12-10", "2026-12-25", 30, 30, 30, "2027-01-09", 15, "urgent"],
  ["2026-12-10", "2027-01-10", 30, 30, 30, "2027-01-09", -1, "expired"],
  ["2026-12-10", "2026-12-20", 200, 90, 90, "2027-03-10", 80, "ok"],
  ["2026-06-01", "2026-12-20", 200, 200, 90, "2026-12-18", -112, "expired"],
  ["2026-06-01", "2026-12-17", 200, 200, 90, "2026-12-18", -109, "past_90_days"],
  // a delivery date after today counts as plenty of time
  ["2027-01-10", "2026-12-23", 0, 90, 90, "2027-04-10", 108, "ok"],
];

describe("claimDeadline: same cases as the SQL suite", () => {
  it.each(CASES)("delivered %s, on %s, org window %i", (delivered, on, org, win, warn, deadline, left, level) => {
    const d = claimDeadline(delivered, on, org);
    expect(d).toMatchObject({ windowDays: win, warnWindowDays: warn, deadline, daysLeft: left, level });
  });

  it("gives the statutory window and the 90-day date to claim by (SQL suite D1b, D1c)", () => {
    expect(claimDeadline("2026-10-01", "2026-12-23")).toMatchObject({
      statutoryWindowDays: 730, windowDays: 730, warnDeadline: "2026-12-30", deadline: "2028-09-30", daysLeft: 7, level: "urgent",
    });
    expect(claimDeadline("2026-12-10", "2026-12-20", 30)).toMatchObject({
      statutoryWindowDays: 90, windowDays: 30, warnDeadline: "2027-01-09", deadline: "2027-01-09",
    });
  });

  it("says when to claim by, and how long the gate still accepts an older support", () => {
    expect(deadlineTitle(claimDeadline("2026-12-01", "2027-01-30"))).toBe("Claim by 2027-03-01");
    expect(deadlineTitle(claimDeadline("2026-10-01", "2026-12-23")))
      .toBe("Claim by 2026-12-30, 90 days after delivery (the claim gate still accepts it until 2028-09-30)");
  });

  it("counts age in whole days, ignoring any time part", () => {
    expect(claimDeadline("2026-12-01T23:59:00Z", "2027-01-30").level).toBe("due_soon");
  });

  it("treats a zero or negative organisation window as the statutory window", () => {
    expect(claimDeadline("2026-12-01", "2027-01-30", 0).windowDays).toBe(90);
    expect(claimDeadline("2026-12-01", "2027-01-30", -5).windowDays).toBe(90);
  });

  it("rejects a value that is not a date", () => {
    expect(() => claimDeadline("soon", "2027-01-30")).toThrow(/not a date/);
  });
});

describe("helpers", () => {
  it("levels are ordered from least to most urgent", () => {
    expect(CLAIM_DEADLINE_LEVELS).toEqual(["ok", "due_soon", "urgent", "final", "past_90_days", "expired"]);
    expect(levelRank("final")).toBeGreaterThan(levelRank("urgent"));
    expect(levelRank("expired")).toBeGreaterThan(levelRank("past_90_days"));
  });

  it("only drafts never exported, and rejected claims, still need lodging", () => {
    expect(claimNeedsLodging({ status: "draft", payment_status: null })).toBe(true);
    expect(claimNeedsLodging({ status: "draft" })).toBe(true);
    expect(claimNeedsLodging({ status: "draft", payment_status: "pending" })).toBe(false);
    expect(claimNeedsLodging({ status: "rejected", payment_status: "rejected" })).toBe(true);
    expect(claimNeedsLodging({ status: "submitted", payment_status: null })).toBe(false);
    expect(claimNeedsLodging({ status: "paid", payment_status: "paid" })).toBe(false);
  });

  it("the window counts from the first day delivered, else the claim date", () => {
    expect(claimDeliveredOn({ supports_delivered_from: "2026-12-02", claim_date: "2026-12-09" })).toBe("2026-12-02");
    expect(claimDeliveredOn({ supports_delivered_from: null, claim_date: "2026-12-09" })).toBe("2026-12-09");
    expect(claimDeliveredOn({})).toBeNull();
  });

  it("days-left text", () => {
    expect(daysLeftText({ level: "due_soon", daysLeft: 30, deadline: "2027-03-01" })).toBe("30 days left");
    expect(daysLeftText({ level: "final", daysLeft: 1, deadline: "2027-03-01" })).toBe("1 day left");
    expect(daysLeftText({ level: "final", daysLeft: 0, deadline: "2027-03-01" })).toBe("Last day");
    expect(daysLeftText({ level: "past_90_days", daysLeft: -1, deadline: "2028-11-29" })).toBe("1 day past the 90-day mark");
    expect(daysLeftText({ level: "past_90_days", daysLeft: -12, deadline: "2028-11-29" })).toBe("12 days past the 90-day mark");
    expect(daysLeftText({ level: "expired", daysLeft: -3, deadline: "2027-03-01" })).toBe("Deadline passed (2027-03-01)");
  });

  it("local date is the browser's calendar date, not UTC", () => {
    // 1 Jan 2027 08:00 in Sydney is still 31 Dec 2026 in UTC; the date parts come from the local clock.
    const tz = process.env.TZ;
    process.env.TZ = "Australia/Sydney";
    try {
      const d = new Date("2026-12-31T21:00:00Z");
      expect(localIsoDate(d)).toBe("2027-01-01");
    } finally {
      if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
    }
  });
});

function row(over: Partial<AgeingRow>): AgeingRow {
  return {
    source_kind: "claim", source_id: Math.random().toString(36).slice(2), tenant_id: "t1", client_id: "c1",
    shift_id: null, client_name: "Sam", stage: "claim_draft", delivered_on: "2026-12-01",
    support_item_number: "01_011_0107_1_1", amount: 100, claim_route: null, claim_reference: null, note: null,
    today: "2027-01-30", age_days: 60, statutory_window_days: 90, window_days: 90, warn_window_days: 90,
    warn_deadline: "2027-03-01", deadline: "2027-03-01", days_left: 30, level: "due_soon", work_order: 3,
    ...over,
  };
}

describe("summariseAgeing", () => {
  it("counts and totals each level, and finds the next deadline", () => {
    const rows = [
      row({ level: "final", days_left: 3, amount: 200.1 }),
      row({ level: "final", days_left: 1, amount: 0.2, client_name: "Next" }),
      row({ level: "urgent", days_left: 10, amount: null, source_kind: "shift", stage: "not_invoiced" }),
      row({ level: "ok", days_left: 70, amount: 50 }),
      row({ level: "past_90_days", days_left: -20, amount: 10 }),
      row({ level: "expired", days_left: -2, amount: 5 }),
    ];
    const s = summariseAgeing(rows);
    expect(s.counts).toEqual({ ok: 1, due_soon: 0, urgent: 1, final: 2, past_90_days: 1, expired: 1 });
    expect(s.amounts.final).toBe(200.3);
    expect(s.amounts.urgent).toBe(0);
    expect(s.unpriced).toBe(1);
    expect(s.needsAction).toBe(5);
    // past-90 and expired rows have negative days left but are not the "next deadline"
    expect(s.nextDeadline?.client_name).toBe("Next");
  });

  it("is all zeros for no rows", () => {
    const s = summariseAgeing([]);
    expect(s.needsAction).toBe(0);
    expect(s.nextDeadline).toBeNull();
    expect(Object.values(s.counts).every((n) => n === 0)).toBe(true);
  });
});

describe("sortByUrgency", () => {
  it("works through final days, then past 90 days, urgent, due soon, on track, and expired last", () => {
    const rows = [
      row({ level: "ok", days_left: 60, delivered_on: "2026-12-20" }),
      row({ level: "expired", days_left: -5, delivered_on: "2026-09-01" }),
      row({ level: "due_soon", days_left: 20, delivered_on: "2026-12-05" }),
      row({ level: "final", days_left: 4, delivered_on: "2026-12-02" }),
      row({ level: "final", days_left: 1, delivered_on: "2026-12-01" }),
      row({ level: "past_90_days", days_left: -30, delivered_on: "2026-08-01" }),
      row({ level: "urgent", days_left: 12, delivered_on: "2026-12-03" }),
      row({ level: "urgent", days_left: 12, delivered_on: "2026-12-02" }),
    ];
    expect(sortByUrgency(rows).map((r) => `${r.level}:${r.days_left}:${r.delivered_on}`)).toEqual([
      "final:1:2026-12-01", "final:4:2026-12-02", "past_90_days:-30:2026-08-01",
      "urgent:12:2026-12-02", "urgent:12:2026-12-03", "due_soon:20:2026-12-05", "ok:60:2026-12-20",
      "expired:-5:2026-09-01",
    ]);
  });

  it("uses the same work order as the view's work_order column", () => {
    expect(WORK_ORDER).toEqual({ final: 0, past_90_days: 1, urgent: 2, due_soon: 3, ok: 4, expired: 5 });
  });

  it("does not reorder its input", () => {
    const rows = [row({ level: "ok" }), row({ level: "final", days_left: 2 })];
    const before = rows.map((r) => r.level);
    sortByUrgency(rows);
    expect(rows.map((r) => r.level)).toEqual(before);
  });
});

describe("ageingRowLink", () => {
  it("links a claim to the claims list and a shift to the shift", () => {
    expect(ageingRowLink({ source_kind: "claim", source_id: "abc", delivered_on: "2026-12-01" })).toBe("/client-management?tab=ndis_claims");
    expect(ageingRowLink({ source_kind: "shift", source_id: "s 1", delivered_on: "2026-12-01" }))
      .toBe("/client-management?tab=shifts&shift=s%201&date=2026-12-01");
  });
});
