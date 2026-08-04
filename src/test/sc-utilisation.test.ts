import { describe, it, expect } from "vitest";
import {
  bandFor,
  summariseBucket,
  summariseParticipantUtilisation,
  summariseCohort,
  daysBetween,
  addDays,
  formatRatio,
  DEFAULT_BANDS,
  type FundingBucketInput,
} from "@/lib/sc-utilisation";

const bucket = (
  allocated: number,
  spent: number,
  committed = 0,
  category = "Core",
): FundingBucketInput => ({
  category_name: category,
  allocated_amount: allocated,
  spent_amount: spent,
  committed_amount: committed,
});

describe("bandFor", () => {
  it("matches the aged-care coordination bands at their boundaries", () => {
    expect(bandFor(0.0)).toBe("under");
    expect(bandFor(0.49)).toBe("under");
    expect(bandFor(0.5)).toBe("attention");
    expect(bandFor(0.69)).toBe("attention");
    expect(bandFor(0.7)).toBe("on_track");
    expect(bandFor(0.95)).toBe("on_track");
    expect(bandFor(0.951)).toBe("over");
    expect(bandFor(1.4)).toBe("over");
  });

  it("is unknown — never 0% under-spend — when nothing is allocated", () => {
    expect(bandFor(null)).toBe("unknown");
    expect(bandFor(Number.NaN)).toBe("unknown");
  });

  it("honours custom thresholds", () => {
    expect(bandFor(0.55, { under: 0.6, attention: 0.8, onTrack: 0.99 })).toBe("under");
  });
});

describe("summariseBucket", () => {
  it("counts committed as used — booked money cannot be re-spent", () => {
    const b = summariseBucket(bucket(1000, 400, 200));
    expect(b.used).toBe(600);
    expect(b.remaining).toBe(400);
    expect(b.ratio).toBeCloseTo(0.6);
    expect(b.band).toBe("attention");
  });

  it("coerces numeric strings from PostgREST", () => {
    const b = summariseBucket({
      category_name: "Core",
      allocated_amount: "1000.00",
      spent_amount: "250.50",
      committed_amount: null,
    });
    expect(b.allocated).toBe(1000);
    expect(b.spent).toBe(250.5);
    expect(b.ratio).toBeCloseTo(0.2505);
  });

  it("returns a null ratio (not 0) for an unfunded bucket", () => {
    const b = summariseBucket(bucket(0, 0));
    expect(b.ratio).toBeNull();
    expect(b.band).toBe("unknown");
  });

  it("falls back to a readable category label", () => {
    expect(summariseBucket({ category_name: null, allocated_amount: 1, spent_amount: 0, committed_amount: 0 }).category)
      .toBe("Uncategorised");
  });
});

describe("date helpers", () => {
  it("computes signed day differences", () => {
    expect(daysBetween("2026-01-01", "2026-01-31")).toBe(30);
    expect(daysBetween("2026-01-31", "2026-01-01")).toBe(-30);
    expect(daysBetween("not-a-date", "2026-01-01")).toBeNull();
  });

  it("adds days across a month boundary", () => {
    expect(addDays("2026-01-30", 3)).toBe("2026-02-02");
    expect(addDays("bad", 1)).toBeNull();
  });
});

describe("summariseParticipantUtilisation — pace", () => {
  // A 365-day plan; asOf is exactly half way (day 182).
  const plan = { planStartDate: "2026-01-01", planEndDate: "2027-01-01", asOf: "2026-07-02" };

  it("flags overspending when spend outruns elapsed plan time", () => {
    const u = summariseParticipantUtilisation([bucket(10_000, 9_000)], plan);
    expect(u.ratio).toBeCloseTo(0.9);
    expect(u.elapsedRatio).toBeCloseTo(0.5, 1);
    expect(u.pace).toBe("overspending");
    expect(u.exhaustsBeforePlanEnd).toBe(true);
    expect(u.flags.some((f) => f.includes("run out"))).toBe(true);
  });

  it("flags underspending, because unused funding cuts the next plan", () => {
    const u = summariseParticipantUtilisation([bucket(10_000, 500)], plan);
    expect(u.pace).toBe("underspending");
    expect(u.band).toBe("under");
    expect(u.flags.some((f) => f.includes("reduce the next plan"))).toBe(true);
    expect(u.projectedUnderspend).toBeGreaterThan(0);
  });

  it("calls a plan tracking its elapsed time on_pace and raises nothing", () => {
    const u = summariseParticipantUtilisation([bucket(10_000, 5_000)], plan);
    expect(u.pace).toBe("on_pace");
    expect(u.exhaustsBeforePlanEnd).toBe(false);
    expect(u.flags).toEqual([]);
  });

  it("does not cry wolf when the projection lands near plan end (alarm-fatigue guard)", () => {
    // Spending exactly on pace projects exhaustion within a day or two of plan end. A naive
    // `projected < planEnd` check flagged that as "will run out" on virtually every healthy plan.
    const onPace = summariseParticipantUtilisation([bucket(10_000, 5_000)], plan);
    expect(onPace.projectedExhaustDate).not.toBeNull();
    expect(onPace.exhaustsBeforePlanEnd).toBe(false);
    expect(onPace.flags.some((f) => f.includes("run out"))).toBe(false);

    // But a genuinely early projection still flags.
    const early = summariseParticipantUtilisation([bucket(10_000, 6_500)], plan);
    expect(early.exhaustsBeforePlanEnd).toBe(true);
  });

  it("never shows a pace that contradicts the run-out flag", () => {
    // Found by walking the real portal: 58% used at 55% elapsed is inside the ±10% pace tolerance,
    // but the straight-line projection still landed 18 days before plan end — so the row rendered
    // "On pace" next to "runs out ~29 Dec". If the money runs out materially early, the burn rate is
    // too high; the projection wins so the two readings can never disagree.
    const u = summariseParticipantUtilisation(
      [bucket(50_000, 27_400, 1_500)],
      { planStartDate: "2026-01-16", planEndDate: "2027-01-16", asOf: "2026-08-04" },
    );
    expect(u.exhaustsBeforePlanEnd).toBe(true);
    expect(u.pace).toBe("overspending");
    // And the invariant, stated generally.
    if (u.exhaustsBeforePlanEnd) expect(u.pace).not.toBe("on_pace");
  });

  it("reports exhausted when everything is spent or committed", () => {
    const u = summariseParticipantUtilisation([bucket(10_000, 6_000, 4_000)], plan);
    expect(u.pace).toBe("exhausted");
    expect(u.remaining).toBe(0);
    expect(u.flags[0]).toContain("no budget left");
  });

  it("never extrapolates without both plan dates", () => {
    const u = summariseParticipantUtilisation([bucket(10_000, 5_000)], { asOf: "2026-07-02" });
    expect(u.elapsedRatio).toBeNull();
    expect(u.pace).toBe("unknown");
    expect(u.projectedExhaustDate).toBeNull();
    expect(u.projectedUnderspend).toBeNull();
    // The raw band is still reported — it does not depend on dates.
    expect(u.band).toBe("attention");
  });

  it("never extrapolates from a zero-length plan window", () => {
    const u = summariseParticipantUtilisation([bucket(1_000, 100)], {
      planStartDate: "2026-05-01",
      planEndDate: "2026-05-01",
      asOf: "2026-05-01",
    });
    expect(u.elapsedRatio).toBeNull();
    expect(u.pace).toBe("unknown");
  });

  it("flags an imminent plan end and a lapsed one", () => {
    const soon = summariseParticipantUtilisation([bucket(1_000, 700)], {
      planStartDate: "2026-01-01",
      planEndDate: "2026-08-15",
      asOf: "2026-08-01",
    });
    expect(soon.daysRemaining).toBe(14);
    expect(soon.flags.some((f) => f.includes("start the reassessment"))).toBe(true);

    const lapsed = summariseParticipantUtilisation([bucket(1_000, 700)], {
      planStartDate: "2026-01-01",
      planEndDate: "2026-07-01",
      asOf: "2026-08-01",
    });
    expect(lapsed.daysRemaining).toBe(-31);
    expect(lapsed.flags).toContain("Plan end date has passed");
  });

  it("says so honestly when there are no buckets at all", () => {
    const u = summariseParticipantUtilisation([], plan);
    expect(u.allocated).toBe(0);
    expect(u.ratio).toBeNull();
    expect(u.band).toBe("unknown");
    expect(u.flags).toContain("No funding buckets loaded — utilisation cannot be assessed");
  });

  it("aggregates across multiple categories", () => {
    const u = summariseParticipantUtilisation(
      [bucket(6_000, 3_000, 0, "Core"), bucket(4_000, 1_000, 500, "Capacity Building")],
      plan,
    );
    expect(u.allocated).toBe(10_000);
    expect(u.used).toBe(4_500);
    expect(u.buckets).toHaveLength(2);
    expect(u.buckets.map((b) => b.category)).toEqual(["Core", "Capacity Building"]);
  });
});

describe("summariseCohort", () => {
  const plan = { planStartDate: "2026-01-01", planEndDate: "2027-01-01", asOf: "2026-07-02" };
  const row = (id: string, name: string, allocated: number, spent: number) => ({
    participantId: id,
    participantName: name,
    utilisation: summariseParticipantUtilisation([bucket(allocated, spent)], plan),
  });

  it("counts the RAG tiles and triages the work list most-urgent first", () => {
    const c = summariseCohort([
      row("1", "On Track", 10_000, 5_000),
      row("2", "Over", 10_000, 9_800),
      row("3", "Under", 10_000, 200),
      row("4", "Attention", 10_000, 5_500),
    ]);
    expect(c.total).toBe(4);
    expect(c.byBand.over).toBe(1);
    expect(c.byBand.under).toBe(1);
    expect(c.allocated).toBe(40_000);
    // "On Track" has no flags, so it is not in the work list.
    expect(c.needsAttention.map((r) => r.participantName)).not.toContain("On Track");
    // Over-utilisation outranks under-utilisation.
    expect(c.needsAttention[0].participantName).toBe("Over");
  });

  it("handles an empty caseload without dividing by zero", () => {
    const c = summariseCohort([]);
    expect(c.total).toBe(0);
    expect(c.ratio).toBeNull();
    expect(c.needsAttention).toEqual([]);
    expect(Object.values(c.byBand).every((n) => n === 0)).toBe(true);
  });
});

describe("formatRatio", () => {
  it("renders whole percentages and an em dash for unknown", () => {
    expect(formatRatio(0.732)).toBe("73%");
    expect(formatRatio(null)).toBe("—");
  });
});

describe("DEFAULT_BANDS", () => {
  it("documents the aged-care coordination thresholds it was adapted from", () => {
    expect(DEFAULT_BANDS).toEqual({ under: 0.5, attention: 0.7, onTrack: 0.95 });
  });
});
