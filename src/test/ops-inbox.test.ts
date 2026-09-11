// Ops inbox ranking/grouping/metrics — the queue's order is canon (spec §3).
import { describe, expect, it } from "vitest";
import {
  buildQueue, computeMetrics, stpRateAtTolerance,
  type OpsExceptionRow,
} from "@/lib/ops-inbox";

let seq = 0;
const ex = (over: Partial<OpsExceptionRow>): OpsExceptionRow => ({
  id: `e${++seq}`,
  type: "timesheet_delta",
  severity: "money",
  cause: "test",
  source_table: "worker_timesheets", source_id: `src-${seq}`,
  rule_id: null, rule_version: null,
  entities: [], impact: {}, deadline: null, group_key: null, actions: [],
  status: "open",
  created_at: `2026-09-0${(seq % 8) + 1}T00:00:00Z`,
  ...over,
});

describe("buildQueue ranking", () => {
  it("statutory pins above money above operational, regardless of dollars", () => {
    const cards = buildQueue([
      ex({ severity: "money", impact: { net: -99999 }, created_at: "2026-09-01T00:00:00Z" }),
      ex({ severity: "operational", created_at: "2026-08-01T00:00:00Z" }),
      ex({ severity: "statutory", type: "incident_clock", deadline: "2026-09-09T00:00:00Z", created_at: "2026-09-08T00:00:00Z" }),
    ]);
    expect(cards.map((c) => c.severity)).toEqual(["statutory", "money", "operational"]);
  });

  it("statutory orders by time remaining — least first; undated sink last", () => {
    const cards = buildQueue([
      ex({ severity: "statutory", type: "screening_block", deadline: null, created_at: "2026-09-01T00:00:00Z" }),
      ex({ severity: "statutory", type: "incident_clock", deadline: "2026-09-20T00:00:00Z", created_at: "2026-09-01T00:00:00Z" }),
      ex({ severity: "statutory", type: "incident_clock", deadline: "2026-09-09T00:00:00Z", created_at: "2026-09-01T00:00:00Z" }),
    ]);
    expect(cards.map((c) => c.deadline)).toEqual(["2026-09-09T00:00:00Z", "2026-09-20T00:00:00Z", null]);
  });

  it("money orders by |net| descending — a big write-off outranks a small gain", () => {
    const cards = buildQueue([
      ex({ severity: "money", impact: { net: 50 }, created_at: "2026-09-01T00:00:00Z" }),
      ex({ severity: "money", impact: { net: -800 }, created_at: "2026-09-02T00:00:00Z" }),
      ex({ severity: "money", impact: { net: 200 }, created_at: "2026-09-03T00:00:00Z" }),
    ]);
    expect(cards.map((c) => c.net)).toEqual([-800, 200, 50]);
  });

  it("operational orders oldest first (SLA age)", () => {
    const cards = buildQueue([
      ex({ severity: "operational", created_at: "2026-09-05T00:00:00Z" }),
      ex({ severity: "operational", created_at: "2026-09-01T00:00:00Z" }),
    ]);
    expect(cards.map((c) => c.createdAt)).toEqual(["2026-09-01T00:00:00Z", "2026-09-05T00:00:00Z"]);
  });
});

describe("buildQueue grouping", () => {
  it("same-cause money exceptions collapse into ONE card with aggregated net", () => {
    const cards = buildQueue([
      ex({ severity: "money", type: "claim_rejection", group_key: "price_mismatch:X", impact: { net: -100.5 } }),
      ex({ severity: "money", type: "claim_rejection", group_key: "price_mismatch:X", impact: { net: -200.25 } }),
      ex({ severity: "money", type: "claim_rejection", group_key: "no_funds:c9", impact: { net: -50 } }),
    ]);
    expect(cards).toHaveLength(2);
    const big = cards[0];
    expect(big.isGroup).toBe(true);
    expect(big.items).toHaveLength(2);
    expect(big.net).toBe(-300.75);
  });

  it("statutory exceptions NEVER group — one card each, even with a shared key", () => {
    const cards = buildQueue([
      ex({ severity: "statutory", type: "screening_block", group_key: "same", deadline: "2026-09-10T00:00:00Z" }),
      ex({ severity: "statutory", type: "screening_block", group_key: "same", deadline: "2026-09-11T00:00:00Z" }),
    ]);
    expect(cards).toHaveLength(2);
    expect(cards.every((c) => !c.isGroup)).toBe(true);
  });

  it("resolved exceptions never enter the queue", () => {
    const cards = buildQueue([ex({ status: "resolved" }), ex({ status: "open" })]);
    expect(cards).toHaveLength(1);
  });
});

describe("computeMetrics", () => {
  it("dollars at risk sums |net| across open items only", () => {
    const m = computeMetrics([
      ex({ impact: { net: -300 } }),
      ex({ impact: { net: 200 } }),
      ex({ impact: { net: -999 }, status: "resolved", resolved_at: "2026-09-05T00:00:00Z" }),
    ]);
    expect(m.dollarsAtRisk).toBe(500);
    expect(m.openCount).toBe(2);
  });

  it("median time-to-clear from resolved items; null with none", () => {
    const m = computeMetrics([
      ex({ status: "resolved", created_at: "2026-09-01T00:00:00Z", resolved_at: "2026-09-01T02:00:00Z" }),
      ex({ status: "resolved", created_at: "2026-09-01T00:00:00Z", resolved_at: "2026-09-01T10:00:00Z" }),
    ]);
    expect(m.medianClearHours).toBe(6);
    expect(computeMetrics([ex({})]).medianClearHours).toBeNull();
  });
});

describe("stpRateAtTolerance (evidence-based tuning)", () => {
  // Small weeks so the 2% proportional floor (12 min at 10h) stays below the
  // tolerance being tested — the tolerance itself is what varies.
  const samples = [
    { submittedHours: 10.1, rosteredHours: 10 },   // 6 min out
    { submittedHours: 10.35, rosteredHours: 10 },  // 21 min out
    { submittedHours: 20, rosteredHours: 20 },     // exact
    { submittedHours: 25, rosteredHours: 20 },     // way out
  ];
  it("a wider tolerance auto-approves more — the preview shows the trade", () => {
    const at15 = stpRateAtTolerance(samples, 15)!;
    const at30 = stpRateAtTolerance(samples, 30)!;
    expect(at15).toBe(50);   // 2 of 4
    expect(at30).toBe(75);   // 3 of 4
    expect(at30).toBeGreaterThan(at15);
  });
  it("returns null with no usable history — never invents a rate", () => {
    expect(stpRateAtTolerance([], 15)).toBeNull();
    expect(stpRateAtTolerance([{ submittedHours: 5, rosteredHours: 0 }], 15)).toBeNull();
  });
});
