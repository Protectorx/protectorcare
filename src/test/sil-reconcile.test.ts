// SIL reconciliation engine — the claiming law of the SIL suite, pinned.
//
// What these tests guarantee:
//  - largest-remainder apportionment is EXACT: minutes and cents per resident
//    always sum back to the house total, for equal AND unequal shares;
//  - window boundaries follow the NDIS pricing schedule (06:00 / 20:00 cuts,
//    whole-day Sat/Sun/PH, overnight spillover takes the NEXT day's type);
//  - gaps are priced as foregone revenue, never claimed;
//  - an absent resident's share becomes IRSS (agreement permitting) or a
//    write-off — housemate amounts are UNCHANGED either way (the
//    never-redistribute rule);
//  - sleepovers price per-occurrence on 01_832_0138_1_1 with cents-exact
//    resident splits, plus device-logged active time on the hourly items.
import { describe, expect, it } from "vitest";
import { RATES } from "@/lib/rates-engine";
import {
  addDays,
  reconcileSil,
  weightedSplitAmount,
  weightedSplitMinutes,
  windowSegments,
  type CoverageInput,
  type ReconcileArgs,
  type RocBlockInput,
} from "@/lib/sil-reconcile";

const A = "aaaaaaaa-0000-0000-0000-000000000001";
const B = "bbbbbbbb-0000-0000-0000-000000000002";
const C = "cccccccc-0000-0000-0000-000000000003";

// 2026-09-07 is a Monday.
const MON = "2026-09-07";
const SAT = "2026-09-12";

const dayBlock = (dow: number, shares: Record<string, number>): RocBlockInput => ({
  day_of_week: dow, start_time: "06:00", end_time: "20:00",
  coverage_type: "active_day", shares,
});

const fullCover = (date: string): CoverageInput => ({
  id: `cov-${date}`, shift_date: date, start_time: "06:00", end_time: "20:00",
  coverage_type: "active_day", status: "completed",
});

const baseArgs = (over: Partial<ReconcileArgs>): ReconcileArgs => ({
  periodStart: MON, periodEnd: MON, highIntensity: false,
  blocksForDate: () => [], coverage: [], absences: [], sleepoverPeriods: [],
  publicHolidays: [], ...over,
});

describe("weighted largest-remainder splits", () => {
  it("unequal shares: minutes sum exactly, no resident drifts by more than 1", () => {
    const shares = { [A]: 0.5, [B]: 0.3, [C]: 0.2 };
    const out = weightedSplitMinutes(1000, shares);
    expect(out[A] + out[B] + out[C]).toBe(1000);
    expect(out[A]).toBe(500);
    expect(out[B]).toBe(300);
    expect(out[C]).toBe(200);
  });

  it("thirds of 100 minutes: 34+33+33, exact", () => {
    const out = weightedSplitMinutes(100, { [A]: 1 / 3, [B]: 1 / 3, [C]: 1 / 3 });
    expect(Object.values(out).sort((x, y) => y - x)).toEqual([34, 33, 33]);
  });

  it("cents-exact dollar split: $311.79 three ways reassembles to the cent", () => {
    const out = weightedSplitAmount(311.79, { [A]: 1 / 3, [B]: 1 / 3, [C]: 1 / 3 });
    const total = Object.values(out).reduce((a, b) => a + b, 0);
    expect(Math.round(total * 100)).toBe(31179);
    for (const v of Object.values(out)) expect(Math.abs(v - 103.93)).toBeLessThan(0.011);
  });

  it("uneven cents split still sums exactly", () => {
    const out = weightedSplitAmount(100.01, { [A]: 0.6, [B]: 0.4 });
    expect(Math.round((out[A] + out[B]) * 100)).toBe(10001);
  });
});

describe("windowSegments", () => {
  it("weekday 06:00-22:00 = 14h wd + 2h eve", () => {
    const segs = windowSegments(360, 1320, "weekday", "weekday");
    expect(segs).toEqual(expect.arrayContaining([
      { window: "wd", minutes: 840 }, { window: "eve", minutes: 120 },
    ]));
    expect(segs.reduce((a, s) => a + s.minutes, 0)).toBe(960);
  });

  it("Friday 20:00 → Saturday 08:00 overnight: 4h eve on Friday, 8h sat after midnight", () => {
    const segs = windowSegments(1200, 1200 + 720, "weekday", "saturday");
    expect(segs).toEqual(expect.arrayContaining([
      { window: "eve", minutes: 240 }, { window: "sat", minutes: 480 },
    ]));
  });

  it("public holiday is a whole-day window", () => {
    expect(windowSegments(360, 1200, "public_holiday", "weekday"))
      .toEqual([{ window: "ph", minutes: 840 }]);
  });
});

describe("reconcileSil — delivered claims", () => {
  const shares = { [A]: 1 / 3, [B]: 1 / 3, [C]: 1 / 3 };

  it("fully-covered weekday block: per-resident 0138 standard lines, exact house total", () => {
    const { lines, summary } = reconcileSil(baseArgs({
      blocksForDate: () => [dayBlock(1, shares)],
      coverage: [fullCover(MON)],
    }));
    const delivered = lines.filter((l) => l.kind === "delivered");
    expect(delivered).toHaveLength(3);
    for (const l of delivered) {
      expect(l.support_item_number).toBe(RATES.ndis.silItems.standard.wd);
      expect(l.unit_price).toBe(RATES.ndis.hourly.wd);
    }
    const houseTotal = Math.round((14 * RATES.ndis.hourly.wd) * 100) / 100;
    const sum = delivered.reduce((a, l) => a + l.amount, 0);
    expect(Math.round(sum * 100)).toBe(Math.round(houseTotal * 100));
    expect(delivered.reduce((a, l) => a + l.minutes, 0)).toBe(14 * 60);
    expect(summary.delivered_amount).toBeCloseTo(houseTotal, 2);
    expect(summary.gap_minutes).toBe(0);
  });

  it("high-intensity house uses the 01_81x series at HI prices", () => {
    const { lines } = reconcileSil(baseArgs({
      highIntensity: true,
      blocksForDate: () => [dayBlock(1, { [A]: 1 })],
      coverage: [fullCover(MON)],
    }));
    const l = lines.find((x) => x.kind === "delivered");
    expect(l?.support_item_number).toBe(RATES.ndis.silItems.highIntensity.wd);
    expect(l?.unit_price).toBe(RATES.ndis.silItems.highIntensityHourly.wd);
  });

  it("Saturday block prices the whole day on the sat item", () => {
    const { lines } = reconcileSil(baseArgs({
      periodStart: SAT, periodEnd: SAT,
      blocksForDate: () => [dayBlock(6, { [A]: 1 })],
      coverage: [fullCover(SAT)],
    }));
    const l = lines.find((x) => x.kind === "delivered");
    expect(l?.rate_window).toBe("sat");
    expect(l?.support_item_number).toBe(RATES.ndis.silItems.standard.sat);
  });

  it("tenant price guide overrides the engine fallback price", () => {
    const { lines } = reconcileSil(baseArgs({
      blocksForDate: () => [dayBlock(1, { [A]: 1 })],
      coverage: [fullCover(MON)],
      priceFor: (item) => (item === RATES.ndis.silItems.standard.wd ? 70.0 : null),
    }));
    expect(lines.find((x) => x.kind === "delivered")?.unit_price).toBe(70.0);
  });
});

describe("reconcileSil — gaps and extras", () => {
  it("partial coverage: gap lines carry foregone revenue, never claimable kinds", () => {
    const { lines, summary } = reconcileSil(baseArgs({
      blocksForDate: () => [dayBlock(1, { [A]: 0.5, [B]: 0.5 })],
      coverage: [{ id: "c1", shift_date: MON, start_time: "06:00", end_time: "14:00", coverage_type: "active_day", status: "completed" }],
    }));
    const gaps = lines.filter((l) => l.kind === "gap");
    expect(gaps.reduce((a, l) => a + l.minutes, 0)).toBe(6 * 60);
    expect(summary.gap_minutes).toBe(6 * 60);
    expect(summary.gap_foregone_amount).toBeCloseTo(6 * RATES.ndis.hourly.wd, 2);
    // 8h delivered + 6h gap reassembles the 14h block exactly.
    const delivered = lines.filter((l) => l.kind === "delivered");
    expect(delivered.reduce((a, l) => a + l.minutes, 0)).toBe(8 * 60);
  });

  it("pending coverage does not count as delivered", () => {
    const { summary } = reconcileSil(baseArgs({
      blocksForDate: () => [dayBlock(1, { [A]: 1 })],
      coverage: [{ ...fullCover(MON), status: "planned" }],
    }));
    expect(summary.delivered_amount).toBe(0);
    expect(summary.gap_minutes).toBe(14 * 60);
  });

  it("coverage beyond the RoC becomes an unpriced extra review line", () => {
    const { lines, summary } = reconcileSil(baseArgs({
      blocksForDate: () => [dayBlock(1, { [A]: 1 })],
      coverage: [{ id: "c1", shift_date: MON, start_time: "06:00", end_time: "22:00", coverage_type: "active_day", status: "completed" }],
    }));
    const extra = lines.find((l) => l.kind === "extra");
    expect(extra?.minutes).toBe(120);
    expect(extra?.amount).toBe(0);
    expect(summary.extra_minutes).toBe(120);
  });
});

describe("reconcileSil — absences: IRSS or write-off, NEVER redistribution", () => {
  const shares = { [A]: 1 / 3, [B]: 1 / 3, [C]: 1 / 3 };
  const covered = baseArgs({
    blocksForDate: () => [dayBlock(1, shares)],
    coverage: [fullCover(MON)],
  });

  it("agreement permits IRSS: absent resident's share claims as absence_irss, housemates unchanged", () => {
    const withAbsence = reconcileSil({
      ...covered,
      absences: [{ client_id: C, from_date: MON, to_date: MON, treatment: "irss", agreement_permits_irss: true }],
    });
    const without = reconcileSil(covered);
    const irss = withAbsence.lines.filter((l) => l.kind === "absence_irss");
    expect(irss).toHaveLength(1);
    expect(irss[0].client_id).toBe(C);
    // The housemates' delivered amounts are IDENTICAL to the no-absence run.
    for (const mate of [A, B]) {
      const before = without.lines.find((l) => l.client_id === mate)!;
      const after = withAbsence.lines.find((l) => l.client_id === mate)!;
      expect(after.amount).toBe(before.amount);
      expect(after.minutes).toBe(before.minutes);
      expect(after.kind).toBe("delivered");
    }
    // And the absent share equals what C would have been claimed anyway.
    const cBefore = without.lines.find((l) => l.client_id === C)!;
    expect(irss[0].amount).toBe(cBefore.amount);
    expect(withAbsence.summary.irss_amount).toBe(cBefore.amount);
  });

  it("agreement does NOT permit IRSS: the share is written off, not claimed, not redistributed", () => {
    const res = reconcileSil({
      ...covered,
      absences: [{ client_id: C, from_date: MON, to_date: MON, treatment: "irss", agreement_permits_irss: false }],
    });
    const wo = res.lines.filter((l) => l.kind === "absence_writeoff");
    expect(wo).toHaveLength(1);
    expect(wo[0].note).toMatch(/does not permit/);
    expect(res.summary.writeoff_amount).toBe(wo[0].amount);
    expect(res.lines.filter((l) => l.kind === "absence_irss")).toHaveLength(0);
    const mates = res.lines.filter((l) => l.kind === "delivered");
    expect(mates.map((l) => l.client_id).sort()).toEqual([A, B]);
  });

  it("absence date range respects boundaries", () => {
    const res = reconcileSil({
      ...covered,
      absences: [{ client_id: C, from_date: addDays(MON, 1), to_date: addDays(MON, 3), treatment: "irss", agreement_permits_irss: true }],
    });
    expect(res.lines.filter((l) => l.kind === "absence_irss")).toHaveLength(0);
  });
});

describe("reconcileSil — sleepovers", () => {
  const shares = { [A]: 1 / 3, [B]: 1 / 3, [C]: 1 / 3 };
  const slpBlock: RocBlockInput = {
    day_of_week: 1, start_time: "22:00", end_time: "06:00",
    coverage_type: "sleepover", shares,
  };
  const slpCover: CoverageInput = {
    id: "slp-1", shift_date: MON, start_time: "22:00", end_time: "06:00",
    coverage_type: "sleepover", status: "completed",
  };

  it("delivered sleepover: per-occurrence 01_832 split cents-exact across residents", () => {
    const { lines, summary } = reconcileSil(baseArgs({
      blocksForDate: () => [slpBlock], coverage: [slpCover],
    }));
    const slp = lines.filter((l) => l.kind === "sleepover");
    expect(slp).toHaveLength(3);
    for (const l of slp) {
      expect(l.support_item_number).toBe(RATES.ndis.silItems.sleepover);
      expect(l.unit).toBe("E");
      expect(l.unit_price).toBe(RATES.ndis.sleepoverEach);
    }
    const sum = slp.reduce((a, l) => a + l.amount, 0);
    expect(Math.round(sum * 100)).toBe(Math.round(RATES.ndis.sleepoverEach * 100));
    expect(summary.sleepover_nights).toBe(1);
  });

  it("device-logged active time prices on the hourly items per band", () => {
    const { lines } = reconcileSil(baseArgs({
      blocksForDate: () => [slpBlock], coverage: [slpCover],
      sleepoverPeriods: [{
        coverage_shift_id: "slp-1",
        start_ts: "2026-09-08T02:00:00", end_ts: "2026-09-08T03:00:00",
      }],
    }));
    const active = lines.filter((l) => l.kind === "sleepover_active");
    expect(active).toHaveLength(3);
    expect(active[0].rate_window).toBe("night");
    expect(active[0].support_item_number).toBe(RATES.ndis.silItems.standard.night);
    const total = active.reduce((a, l) => a + l.amount, 0);
    expect(Math.round(total * 100)).toBe(Math.round(RATES.ndis.hourly.night * 100));
    expect(active.reduce((a, l) => a + l.minutes, 0)).toBe(60);
  });

  it("after-midnight activity takes the NEXT day's rate type (Sunday anchor → weekday night)", () => {
    // A Sunday-anchored sleepover whose activity happens 02:00 MONDAY must
    // price as weekday-night, never at Sunday rates (verification-pass fix:
    // the anchor day's type used to apply to the whole night).
    const SUN = "2026-09-13";
    const { lines } = reconcileSil(baseArgs({
      periodStart: SUN, periodEnd: SUN,
      blocksForDate: () => [{ day_of_week: 0, start_time: "22:00", end_time: "06:00", coverage_type: "sleepover", shares: { [A]: 1 } }],
      coverage: [{ id: "slp-sun", shift_date: SUN, start_time: "22:00", end_time: "06:00", coverage_type: "sleepover", status: "completed" }],
      sleepoverPeriods: [{
        coverage_shift_id: "slp-sun",
        start_ts: "2026-09-14T02:00:00", end_ts: "2026-09-14T03:00:00", // Monday 2-3am
      }],
    }));
    const active = lines.filter((l) => l.kind === "sleepover_active");
    expect(active).toHaveLength(1);
    expect(active[0].rate_window).toBe("night");           // weekday night, NOT sun
    expect(active[0].unit_price).toBe(RATES.ndis.hourly.night);
    expect(active[0].service_date).toBe("2026-09-14");     // dated to the actual day
  });

  it("missed sleepover is a gap incident carrying the foregone occurrence price", () => {
    const { lines, summary } = reconcileSil(baseArgs({
      blocksForDate: () => [slpBlock], coverage: [],
    }));
    const gap = lines.find((l) => l.kind === "gap");
    expect(gap?.note).toMatch(/incident/);
    expect(gap?.amount).toBe(RATES.ndis.sleepoverEach);
    expect(summary.sleepover_nights).toBe(0);
  });

  it("absent resident's sleepover share follows the absence rules too", () => {
    const { lines } = reconcileSil(baseArgs({
      blocksForDate: () => [slpBlock], coverage: [slpCover],
      absences: [{ client_id: A, from_date: MON, to_date: MON, treatment: "write_off", agreement_permits_irss: false }],
    }));
    const wo = lines.filter((l) => l.kind === "absence_writeoff");
    expect(wo).toHaveLength(1);
    expect(wo[0].client_id).toBe(A);
    expect(lines.filter((l) => l.kind === "sleepover")).toHaveLength(2);
  });
});

describe("reconcileSil — the handoff reference shape (week of mixed windows)", () => {
  it("a full week of 06:00-20:00 blocks + nightly sleepovers reconciles with zero deltas", () => {
    const shares = { [A]: 1 / 3, [B]: 1 / 3, [C]: 1 / 3 };
    const week = Array.from({ length: 7 }, (_, i) => addDays(MON, i));
    const { summary, lines } = reconcileSil(baseArgs({
      periodStart: MON, periodEnd: addDays(MON, 6),
      blocksForDate: () => [0, 1, 2, 3, 4, 5, 6].flatMap((dow) => [
        dayBlock(dow, shares),
        { day_of_week: dow, start_time: "22:00", end_time: "06:00", coverage_type: "sleepover", shares },
      ]),
      coverage: week.flatMap((d) => [
        fullCover(d),
        { id: `slp-${d}`, shift_date: d, start_time: "22:00", end_time: "06:00", coverage_type: "sleepover", status: "completed" },
      ]),
    }));
    expect(summary.gap_minutes).toBe(0);
    expect(summary.extra_minutes).toBe(0);
    expect(summary.sleepover_nights).toBe(7);
    // 5 weekday + sat + sun day blocks, 14h each, at the right windows.
    const expected = 3 * 14 * RATES.ndis.hourly.wd // per-resident view not needed: house totals
      ; // (kept simple: assert the reassembled house total instead)
    void expected;
    const houseDay = lines.filter((l) => l.kind === "delivered" && l.unit === "H")
      .reduce((a, l) => a + l.amount, 0);
    const wantDay = 5 * 14 * RATES.ndis.hourly.wd + 14 * RATES.ndis.hourly.sat + 14 * RATES.ndis.hourly.sun;
    expect(houseDay).toBeCloseTo(Math.round(wantDay * 100) / 100, 1);
    const houseSlp = lines.filter((l) => l.kind === "sleepover").reduce((a, l) => a + l.amount, 0);
    expect(Math.round(houseSlp * 100)).toBe(Math.round(7 * RATES.ndis.sleepoverEach * 100));
  });
});
