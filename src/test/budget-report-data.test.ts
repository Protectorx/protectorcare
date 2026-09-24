import { describe, it, expect } from "vitest";
import {
  type BucketRow,
  type LedgerRow,
  type PlanRow,
  toNumber,
  round2,
  daysBetween,
  addDays,
  localDate,
  formatAud,
  formatAudCompact,
  formatSignedAud,
  formatPeriodLabel,
  summarizeBuckets,
  hasBudget,
  groupByCategory,
  resolvePeriod,
  buildBurnDown,
  elapsedFraction,
  computePace,
  computeRunway,
  topVariances,
} from "@/lib/budget-report-data";

const bucket = (over: Partial<BucketRow> & { id: string }): BucketRow => ({
  client_id: "c1",
  care_plan_id: "p1",
  category_name: "Core Supports",
  category_code: "core",
  allocated_amount: 1000,
  spent_amount: 0,
  committed_amount: 0,
  effective_from: null,
  effective_until: null,
  clients: { name: "Ari" },
  ...over,
});

const entry = (over: Partial<LedgerRow>): LedgerRow => ({
  funding_bucket_id: "b1",
  entry_type: "debit",
  amount: 0,
  created_at: "2026-07-10T00:00:00Z",
  ...over,
});

const plan = (id: string, start: string, end: string): PlanRow => ({ id, plan_start_date: start, plan_end_date: end });

describe("primitives", () => {
  it("toNumber tolerates PostgREST numerics-as-strings and junk", () => {
    expect(toNumber("12.50")).toBe(12.5);
    expect(toNumber(7)).toBe(7);
    expect(toNumber(null)).toBe(0);
    expect(toNumber("abc")).toBe(0);
  });
  it("round2 rounds to cents without the 1.005 float trap", () => {
    expect(round2(1.005)).toBe(1.01);
    expect(round2(0.1 + 0.2)).toBe(0.3);
    expect(round2(-2.345)).toBe(-2.35);
  });
  it("daysBetween / addDays are calendar-exact across month ends", () => {
    expect(daysBetween("2026-07-01", "2026-07-31")).toBe(30);
    expect(daysBetween("2026-07-31", "2026-07-01")).toBe(-30);
    expect(addDays("2026-07-30", 3)).toBe("2026-08-02");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
  });
  it("localDate passes plain dates through and shifts UTC timestamps into the zone", () => {
    expect(localDate("2026-07-03")).toBe("2026-07-03");
    expect(localDate("2026-07-02T23:30:00Z", "UTC")).toBe("2026-07-02");
    expect(localDate("2026-07-02T23:30:00Z", "Australia/Sydney")).toBe("2026-07-03");
  });
});

describe("formatters", () => {
  it("formats whole-dollar and cents AUD", () => {
    expect(formatAud(1234.5)).toBe("$1,235");
    expect(formatAud(1234.5, { cents: true })).toBe("$1,234.50");
    expect(formatAud(null)).toBe("—");
    expect(formatAud(-40)).toBe("-$40");
  });
  it("compacts axis ticks", () => {
    expect(formatAudCompact(0)).toBe("$0");
    expect(formatAudCompact(850)).toBe("$850");
    expect(formatAudCompact(1000)).toBe("$1k");
    expect(formatAudCompact(1250)).toBe("$1.3k");
    expect(formatAudCompact(12345)).toBe("$12k");
    expect(formatAudCompact(1_500_000)).toBe("$1.5M");
    expect(formatAudCompact(-2500)).toBe("-$2.5k");
  });
  it("signs variances", () => {
    expect(formatSignedAud(120)).toBe("+$120");
    expect(formatSignedAud(-120)).toBe("−$120");
    expect(formatSignedAud(0)).toBe("$0");
    expect(formatSignedAud(null)).toBe("—");
  });
  it("labels period ticks in en-AU without a timezone shift", () => {
    expect(formatPeriodLabel("2026-07-01")).toBe("1 Jul");
    expect(formatPeriodLabel("2026-07-01", true)).toBe("1 Jul 2026");
  });
});

describe("summarizeBuckets", () => {
  it("empty input → zeros and null percentages (never a fake 0%)", () => {
    const s = summarizeBuckets([]);
    expect(s).toEqual({
      bucketCount: 0,
      allocated: 0,
      spent: 0,
      committed: 0,
      available: 0,
      utilisationPct: null,
      commitmentPct: null,
    });
    expect(hasBudget([])).toBe(false);
    expect(hasBudget([bucket({ id: "b1", allocated_amount: 0 })])).toBe(false);
    expect(hasBudget([bucket({ id: "b1", allocated_amount: "0.01" })])).toBe(true);
  });
  it("sums trigger-computed columns and rounds to cents", () => {
    const s = summarizeBuckets([
      bucket({ id: "b1", allocated_amount: "1000.10", spent_amount: 0.1, committed_amount: 0.2 }),
      bucket({ id: "b2", allocated_amount: 500, spent_amount: 250, committed_amount: 100 }),
    ]);
    expect(s.allocated).toBe(1500.1);
    expect(s.spent).toBe(250.1);
    expect(s.committed).toBe(100.2);
    expect(s.available).toBe(1149.8);
    expect(s.utilisationPct).toBe(17);
    expect(s.commitmentPct).toBe(23);
  });
  it("available goes negative when over-committed (no clamping)", () => {
    const s = summarizeBuckets([bucket({ id: "b1", allocated_amount: 100, spent_amount: 90, committed_amount: 30 })]);
    expect(s.available).toBe(-20);
    expect(s.commitmentPct).toBe(120);
  });
});

describe("groupByCategory", () => {
  it("rolls buckets across clients into one row per category, largest first", () => {
    const rows = groupByCategory([
      bucket({ id: "b1", client_id: "c1", category_code: "core", allocated_amount: 600, spent_amount: 100 }),
      bucket({ id: "b2", client_id: "c2", category_code: "CORE", allocated_amount: 400, spent_amount: 50, committed_amount: 10 }),
      bucket({ id: "b3", client_id: "c1", category_code: "capacity", category_name: "Capacity Building", allocated_amount: 2000 }),
    ]);
    expect(rows.map((r) => r.name)).toEqual(["Capacity Building", "Core Supports"]);
    expect(rows[1]).toMatchObject({ allocated: 1000, spent: 150, committed: 10, available: 840, bucketCount: 2, overCommitted: false });
  });
  it("flags an over-committed category and falls back to the name when there is no code", () => {
    const rows = groupByCategory([
      bucket({ id: "b1", category_code: null, category_name: "Care Services", allocated_amount: 100, spent_amount: 80, committed_amount: 30 }),
    ]);
    expect(rows[0]).toMatchObject({ key: "care services", available: -10, overCommitted: true });
  });
  it("empty → empty", () => {
    expect(groupByCategory([])).toEqual([]);
  });
});

describe("resolvePeriod", () => {
  const fallback = { start: "2026-04-01", end: "2026-06-30" };
  it("unions the plan windows behind the buckets", () => {
    const p = resolvePeriod(
      [bucket({ id: "b1", care_plan_id: "p1" }), bucket({ id: "b2", care_plan_id: "p2" })],
      [plan("p1", "2026-07-01", "2027-06-30"), plan("p2", "2026-03-01", "2027-02-28"), plan("p9", "2020-01-01", "2020-12-31")],
      fallback,
    );
    expect(p).toEqual({ start: "2026-03-01", end: "2027-06-30", source: "plan" });
  });
  it("falls back to bucket effective dates, then to the caller's window", () => {
    const b = bucket({ id: "b1", care_plan_id: null, effective_from: "2026-07-01", effective_until: "2026-09-30" });
    expect(resolvePeriod([b], [], fallback)).toEqual({ start: "2026-07-01", end: "2026-09-30", source: "bucket" });
    expect(resolvePeriod([bucket({ id: "b1", care_plan_id: null })], [], fallback)).toEqual({ ...fallback, source: "fallback" });
    expect(resolvePeriod([], [], null)).toBeNull();
  });
  it("ignores an inverted window", () => {
    expect(resolvePeriod([bucket({ id: "b1" })], [plan("p1", "2027-01-01", "2026-01-01")], fallback)).toMatchObject({ source: "fallback" });
  });
});

describe("buildBurnDown", () => {
  const period = { start: "2026-07-01", end: "2026-07-10" };
  const buckets = [bucket({ id: "b1", allocated_amount: 1000 })];

  it("empty ledger: flat remaining up to today, null in the future, glide path from full to zero", () => {
    const bd = buildBurnDown(buckets, [], period, "2026-07-05");
    expect(bd.granularity).toBe("day");
    expect(bd.hasMovement).toBe(false);
    expect(bd.allocated).toBe(1000);
    expect(bd.spentInPeriod).toBe(0);
    expect(bd.points).toHaveLength(10);
    expect(bd.points[0]).toEqual({ date: "2026-07-01", ideal: 1000, remaining: 1000, afterCommitments: 1000 });
    expect(bd.points[4]).toMatchObject({ date: "2026-07-05", remaining: 1000 });
    expect(bd.points[5]).toMatchObject({ date: "2026-07-06", remaining: null, afterCommitments: null });
    expect(bd.points[9]).toMatchObject({ date: "2026-07-10", ideal: 0, remaining: null });
  });

  it("a debit releases its earlier commit (trigger formula) and ignores allocation rows", () => {
    const ledger = [
      entry({ entry_type: "allocation", amount: 1000, created_at: "2026-07-01" }),
      entry({ entry_type: "debit", amount: 200, created_at: "2026-07-03" }),
      entry({ entry_type: "commit", amount: 300, created_at: "2026-07-04" }),
      entry({ entry_type: "debit", amount: 300, created_at: "2026-07-06" }),
      entry({ entry_type: "commit", amount: 50, created_at: "2026-07-08", funding_bucket_id: "other-bucket" }),
    ];
    const bd = buildBurnDown(buckets, ledger, period, "2026-07-10");
    const at = (d: string) => bd.points.find((p) => p.date === d)!;
    expect(bd.hasMovement).toBe(true);
    expect(at("2026-07-02")).toMatchObject({ remaining: 1000, afterCommitments: 1000 });
    expect(at("2026-07-03")).toMatchObject({ remaining: 800, afterCommitments: 800 });
    expect(at("2026-07-04")).toMatchObject({ remaining: 800, afterCommitments: 500 });
    expect(at("2026-07-06")).toMatchObject({ remaining: 500, afterCommitments: 500 });
    expect(at("2026-07-10")).toMatchObject({ remaining: 500, afterCommitments: 500 });
    expect(bd.spentInPeriod).toBe(500);
  });

  it("partial period: rows before the window count from the first point, rows after it are out of scope", () => {
    const ledger = [
      entry({ amount: 100, created_at: "2026-06-20" }),
      entry({ amount: 999, created_at: "2026-07-11" }),
    ];
    const bd = buildBurnDown(buckets, ledger, period, "2026-07-10");
    expect(bd.points[0].remaining).toBe(900);
    expect(bd.points[bd.points.length - 1].remaining).toBe(900);
    expect(bd.spentInPeriod).toBe(100);
  });

  it("today before the period: every actual is null, glide path still drawn", () => {
    const bd = buildBurnDown(buckets, [entry({ amount: 10, created_at: "2026-06-01" })], period, "2026-06-15");
    expect(bd.points.every((p) => p.remaining === null)).toBe(true);
    expect(bd.points[0].ideal).toBe(1000);
  });

  it("long periods step weekly and always end on the period end", () => {
    const yr = { start: "2026-07-01", end: "2027-06-30" };
    const bd = buildBurnDown(buckets, [], yr, "2026-12-01");
    expect(bd.granularity).toBe("week");
    expect(bd.points[0].date).toBe("2026-07-01");
    expect(bd.points[1].date).toBe("2026-07-08");
    expect(bd.points[bd.points.length - 1].date).toBe("2027-06-30");
    // 364 days is exactly 52 weeks, so no extra end point is appended.
    expect(bd.points).toHaveLength(53);
    // 96 days: weekly steps from the start land on 30 Sep (13 weeks); the period end is appended.
    const odd = buildBurnDown(buckets, [], { start: "2026-07-01", end: "2026-10-05" }, "2026-08-01");
    expect(odd.granularity).toBe("week");
    expect(odd.points[odd.points.length - 1].date).toBe("2026-10-05");
    expect(odd.points[odd.points.length - 2].date).toBe("2026-09-30");
  });

  it("buckets a UTC timestamp by the tenant's local day", () => {
    const ledger = [entry({ amount: 100, created_at: "2026-07-02T23:30:00Z" })];
    const syd = buildBurnDown(buckets, ledger, period, "2026-07-10", { timeZone: "Australia/Sydney" });
    expect(syd.points.find((p) => p.date === "2026-07-02")!.remaining).toBe(1000);
    expect(syd.points.find((p) => p.date === "2026-07-03")!.remaining).toBe(900);
    const utc = buildBurnDown(buckets, ledger, period, "2026-07-10", { timeZone: "UTC" });
    expect(utc.points.find((p) => p.date === "2026-07-02")!.remaining).toBe(900);
  });

  it("rounds cumulative float sums to cents and accepts string amounts", () => {
    const ledger = [entry({ amount: "0.1", created_at: "2026-07-02" }), entry({ amount: 0.2, created_at: "2026-07-02" })];
    const bd = buildBurnDown(buckets, ledger, period, "2026-07-10");
    expect(bd.points.find((p) => p.date === "2026-07-02")!.remaining).toBe(999.7);
    expect(bd.spentInPeriod).toBe(0.3);
  });

  it("a one-day period never divides by zero", () => {
    const bd = buildBurnDown(buckets, [], { start: "2026-07-01", end: "2026-07-01" }, "2026-07-01");
    expect(bd.points).toHaveLength(1);
    expect(bd.points[0].ideal).toBe(0);
  });
});

describe("computePace", () => {
  const july = { start: "2026-07-01", end: "2026-07-31" };
  const summary = (spent: number, allocated = 1000) => summarizeBuckets([bucket({ id: "b1", allocated_amount: allocated, spent_amount: spent })]);

  it("elapsedFraction clamps to 0..1", () => {
    expect(elapsedFraction(july, "2026-07-16")).toBe(0.5);
    expect(elapsedFraction(july, "2026-06-01")).toBe(0);
    expect(elapsedFraction(july, "2027-01-01")).toBe(1);
    expect(elapsedFraction({ start: "2026-07-01", end: "2026-07-01" }, "2026-07-01")).toBeNull();
  });
  it("classifies over / on / under pace against the pro-rata glide path", () => {
    expect(computePace(summary(700), july, "2026-07-16")).toEqual({
      status: "over_pace",
      elapsedFraction: 0.5,
      expectedSpent: 500,
      variance: 200,
      variancePct: 20,
    });
    expect(computePace(summary(480), july, "2026-07-16").status).toBe("on_pace");
    expect(computePace(summary(300), july, "2026-07-16")).toMatchObject({ status: "under_pace", variance: -200, variancePct: -20 });
  });
  it("degenerate inputs are explicit, not 0%", () => {
    expect(computePace(summary(0, 0), july, "2026-07-16").status).toBe("no_budget");
    expect(computePace(summary(10), null, "2026-07-16").status).toBe("no_period");
    expect(computePace(summary(0), july, "2026-06-01")).toMatchObject({ status: "not_started", expectedSpent: 0, variance: null });
  });
});

describe("computeRunway", () => {
  const july = { start: "2026-07-01", end: "2026-07-31" };
  it("no spend → no burn, no forecast", () => {
    const r = computeRunway(summarizeBuckets([bucket({ id: "b1" })]), july, "2026-07-16");
    expect(r).toEqual({ dailyBurn: null, daysOfRunway: null, exhaustionDate: null, exhaustsBeforePeriodEnd: false });
    expect(computeRunway(summarizeBuckets([bucket({ id: "b1", spent_amount: 10 })]), null, "2026-07-16").dailyBurn).toBeNull();
  });
  it("projects exhaustion from spend per elapsed day", () => {
    const s = summarizeBuckets([bucket({ id: "b1", allocated_amount: 1000, spent_amount: 300 })]);
    const r = computeRunway(s, july, "2026-07-16"); // 15 elapsed days → $20/day, $700 available
    expect(r).toEqual({ dailyBurn: 20, daysOfRunway: 35, exhaustionDate: "2026-08-20", exhaustsBeforePeriodEnd: false });
    const tight = summarizeBuckets([bucket({ id: "b1", allocated_amount: 400, spent_amount: 300 })]);
    expect(computeRunway(tight, july, "2026-07-16")).toMatchObject({ daysOfRunway: 5, exhaustionDate: "2026-07-21", exhaustsBeforePeriodEnd: true });
  });
  it("already exhausted → zero days, today", () => {
    const s = summarizeBuckets([bucket({ id: "b1", allocated_amount: 100, spent_amount: 90, committed_amount: 30 })]);
    expect(computeRunway(s, july, "2026-07-16")).toMatchObject({ daysOfRunway: 0, exhaustionDate: "2026-07-16", exhaustsBeforePeriodEnd: true });
  });
  it("caps elapsed days at the period length once the period has ended", () => {
    const s = summarizeBuckets([bucket({ id: "b1", allocated_amount: 1000, spent_amount: 300 })]);
    expect(computeRunway(s, july, "2026-12-01").dailyBurn).toBe(10);
  });
});

describe("topVariances", () => {
  const plans = [plan("p1", "2026-07-01", "2026-07-31")];
  it("ranks overspent buckets first, then by distance from the glide path, and honours the limit", () => {
    const rows = topVariances(
      [
        bucket({ id: "ok", category_name: "On track", allocated_amount: 1000, spent_amount: 500 }),
        bucket({ id: "hot", category_name: "Hot", allocated_amount: 1000, spent_amount: 900 }),
        bucket({ id: "over", category_name: "Over", allocated_amount: 100, spent_amount: 90, committed_amount: 30, clients: { name: "Bo" } }),
        bucket({ id: "cold", category_name: "Cold", allocated_amount: 1000, spent_amount: 100 }),
      ],
      plans,
      "2026-07-16",
      3,
    );
    expect(rows.map((r) => r.bucketId)).toEqual(["over", "hot", "cold"]);
    expect(rows[0]).toMatchObject({ flag: "overspent", available: -20, clientName: "Bo", expectedToDate: 50, paceVariance: 40 });
    expect(rows[1]).toMatchObject({ flag: "over_pace", expectedToDate: 500, paceVariance: 400, paceVariancePct: 40 });
    expect(rows[2]).toMatchObject({ flag: "under_pace", paceVariance: -400 });
  });
  it("uses bucket effective dates when there is no plan, and flags no_period otherwise", () => {
    const rows = topVariances(
      [
        bucket({ id: "eff", care_plan_id: null, effective_from: "2026-07-01", effective_until: "2026-07-31", allocated_amount: 1000, spent_amount: 500 }),
        bucket({ id: "none", care_plan_id: null, allocated_amount: 1000, spent_amount: 500 }),
      ],
      [],
      "2026-07-16",
    );
    expect(rows.find((r) => r.bucketId === "eff")).toMatchObject({ flag: "on_pace", expectedToDate: 500, paceVariance: 0 });
    expect(rows.find((r) => r.bucketId === "none")).toMatchObject({ flag: "no_period", expectedToDate: null, paceVariance: null });
  });
  it("empty → empty; percentages round to one decimal", () => {
    expect(topVariances([], plans, "2026-07-16")).toEqual([]);
    const [r] = topVariances([bucket({ id: "b", allocated_amount: 300, spent_amount: 151 })], plans, "2026-07-16");
    expect(r.expectedToDate).toBe(150);
    expect(r.paceVariancePct).toBe(0.3);
  });
});
