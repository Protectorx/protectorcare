// SIL reconciliation — PURE compute, composed from the canonical rates engine.
//
// The claiming law of the SIL suite: claims generate from COVERAGE RECONCILED
// AGAINST THE ROC VERSION EFFECTIVE ON THE SERVICE DATE, never from the
// roster. Each hour of delivered coverage is split into NDIS rate windows,
// apportioned across residents by the RoC's share model with a
// LARGEST-REMAINDER split (house totals stay exact — no cent ever appears or
// vanishes), and priced on the dedicated 0138 series. Gaps and extras become
// review lines showing the money either way; an absent resident's share is
// claimed as IRSS where the agreement permits, written off otherwise — and
// NEVER silently redistributed to housemates.
//
// Window boundaries (NDIS Pricing Schedule definitions): weekday daytime
// [06:00, 20:00), evening [20:00, 24:00), night [00:00, 06:00); Saturday /
// Sunday / public holidays are whole-day windows. Overnight blocks anchor to
// their START date and the after-midnight portion takes the NEXT day's type.
import { RATES, splitMinutes, type RateWindow } from "@/lib/rates-engine";
import { getDayType, computeSleepoverActiveBandsByDate, type DayType } from "@/lib/schads-engine";

export interface RocBlockInput {
  day_of_week: number;
  start_time: string;   // "HH:MM"
  end_time: string;     // "HH:MM" (<= start means overnight)
  coverage_type: string; // active_day | evening | sleepover | active_night
  shares: Record<string, number>; // client_id -> fraction, sums to 1
}

export interface CoverageInput {
  id: string;
  shift_date: string;   // anchor date (start date for overnight)
  start_time: string;
  end_time: string;
  coverage_type: string;
  status: string;
}

export interface AbsenceInput {
  client_id: string;
  from_date: string;
  to_date: string;
  treatment: "irss" | "write_off";
  agreement_permits_irss: boolean;
}

export interface SleepoverPeriodInput {
  coverage_shift_id: string;
  start_ts: string;
  end_ts: string | null;
}

export type ReconKind =
  | "delivered" | "gap" | "extra" | "absence_irss" | "absence_writeoff"
  | "sleepover" | "sleepover_active";

export interface ReconLine {
  service_date: string;
  client_id: string | null;
  kind: ReconKind;
  rate_window: RateWindow | null;
  support_item_number: string | null;
  unit: "H" | "E";
  minutes: number;
  quantity: number;       // hours (H, 2dp) or occurrence share (E, 4dp)
  unit_price: number;
  amount: number;         // cents-exact via largest-remainder within a group
  share_fraction: number | null;
  coverage_shift_id?: string | null;
  note?: string;
}

export interface ReconSummary {
  delivered_amount: number;
  irss_amount: number;
  writeoff_amount: number;
  gap_foregone_amount: number;
  gap_minutes: number;
  extra_minutes: number;
  sleepover_nights: number;
}

export interface ReconResult { lines: ReconLine[]; summary: ReconSummary; }

const MIN_DAY = 24 * 60;

const toMin = (t: string): number => {
  const [h, m] = t.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/** date + n days, as YYYY-MM-DD (local-safe: pure calendar arithmetic). */
export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

function* eachDate(from: string, to: string): Generator<string> {
  for (let d = from; d <= to; d = addDays(d, 1)) yield d;
}

const dowOf = (date: string): number => {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

/**
 * Weighted largest-remainder split: whole minutes per resident, exactly
 * summing to totalMinutes. Equal shares defer to the engine's splitMinutes.
 */
export function weightedSplitMinutes(
  totalMinutes: number,
  shares: Record<string, number>,
): Record<string, number> {
  const keys = Object.keys(shares);
  if (keys.length === 0) return {};
  const first = shares[keys[0]];
  if (keys.every((k) => Math.abs(shares[k] - first) < 1e-9)) {
    const parts = splitMinutes(totalMinutes, keys.length);
    return Object.fromEntries(keys.map((k, i) => [k, parts[i]]));
  }
  const raw = keys.map((k) => {
    const exact = totalMinutes * shares[k];
    return { k, floor: Math.floor(exact), rem: exact - Math.floor(exact) };
  });
  let left = totalMinutes - raw.reduce((a, r) => a + r.floor, 0);
  raw.sort((a, b) => b.rem - a.rem);
  const out: Record<string, number> = {};
  for (const r of raw) { out[r.k] = r.floor + (left > 0 ? 1 : 0); if (left > 0) left--; }
  return out;
}

/** Largest-remainder split of a dollar amount into cents-exact shares. */
export function weightedSplitAmount(
  total: number,
  shares: Record<string, number>,
): Record<string, number> {
  const cents = Math.round(total * 100);
  const minuteish = weightedSplitMinutes(cents, shares);
  return Object.fromEntries(Object.entries(minuteish).map(([k, c]) => [k, c / 100]));
}

/** Split a same-axis span [startMin, endMin) (may exceed 1440) into rate windows. */
export function windowSegments(
  startMin: number,
  endMin: number,
  dayType: DayType,
  nextDayType: DayType,
): Array<{ window: RateWindow; minutes: number }> {
  const acc = new Map<RateWindow, number>();
  const add = (w: RateWindow, m: number) => { if (m > 0) acc.set(w, (acc.get(w) ?? 0) + m); };

  const windowsForDay = (dt: DayType, s: number, e: number) => {
    // s,e are minutes within [0, 1440) of THAT day.
    if (dt === "saturday") { add("sat", e - s); return; }
    if (dt === "sunday") { add("sun", e - s); return; }
    if (dt === "public_holiday") { add("ph", e - s); return; }
    const clip = (a: number, b: number) => Math.max(0, Math.min(e, b) - Math.max(s, a));
    add("night", clip(0, 6 * 60));
    add("wd", clip(6 * 60, 20 * 60));
    add("eve", clip(20 * 60, MIN_DAY));
  };

  windowsForDay(dayType, Math.min(startMin, MIN_DAY), Math.min(endMin, MIN_DAY));
  if (endMin > MIN_DAY) windowsForDay(nextDayType, Math.max(startMin - MIN_DAY, 0), endMin - MIN_DAY);
  return [...acc.entries()].map(([window, minutes]) => ({ window, minutes }));
}

/** Merge minute intervals and clip to [clipStart, clipEnd). */
function mergedOverlap(
  spans: Array<[number, number]>,
  clipStart: number,
  clipEnd: number,
): number {
  const clipped = spans
    .map(([a, b]) => [Math.max(a, clipStart), Math.min(b, clipEnd)] as [number, number])
    .filter(([a, b]) => b > a)
    .sort((a, b) => a[0] - b[0]);
  let total = 0; let curS = -1; let curE = -1;
  for (const [a, b] of clipped) {
    if (a > curE) { if (curE > curS) total += curE - curS; curS = a; curE = b; }
    else curE = Math.max(curE, b);
  }
  if (curE > curS) total += curE - curS;
  return total;
}

const spanOf = (start: string, end: string): [number, number] => {
  const s = toMin(start); let e = toMin(end);
  if (e <= s) e += MIN_DAY;
  return [s, e];
};

export interface ReconcileArgs {
  periodStart: string;
  periodEnd: string;
  highIntensity: boolean;
  blocksForDate: (date: string) => RocBlockInput[];
  coverage: CoverageInput[];
  absences: AbsenceInput[];
  sleepoverPeriods: SleepoverPeriodInput[];
  publicHolidays: string[];
  /** (item number, service date) -> unit price; missing items fall back to the engine constants.
   *  The date matters: the house's price region (national / remote / very remote) can change on a
   *  date inside the period (a new MMM release or isolated-town list). */
  priceFor?: (item: string, date: string) => number | null;
}

export function reconcileSil(args: ReconcileArgs): ReconResult {
  const { highIntensity, publicHolidays } = args;
  const items = highIntensity ? RATES.ndis.silItems.highIntensity : RATES.ndis.silItems.standard;
  const engineHourly: Record<RateWindow, number> = highIntensity
    ? RATES.ndis.silItems.highIntensityHourly
    : RATES.ndis.hourly;
  const price = (item: string, fallback: number, date: string): number => {
    const p = args.priceFor?.(item, date);
    return p != null && p > 0 ? p : fallback;
  };

  const lines: ReconLine[] = [];
  const summary: ReconSummary = {
    delivered_amount: 0, irss_amount: 0, writeoff_amount: 0,
    gap_foregone_amount: 0, gap_minutes: 0, extra_minutes: 0, sleepover_nights: 0,
  };

  const absentOn = (client: string, date: string): AbsenceInput | undefined =>
    args.absences.find((a) => a.client_id === client && a.from_date <= date && a.to_date >= date);

  const pushShareLines = (
    date: string,
    window: RateWindow,
    minutes: number,
    shares: Record<string, number>,
    baseKind: "delivered" | "gap",
    note?: string,
  ) => {
    const item = items[window];
    const unitPrice = price(item, engineHourly[window], date);
    const perResident = weightedSplitMinutes(minutes, shares);
    const totalAmount = round2((minutes / 60) * unitPrice);
    const perAmount = weightedSplitAmount(totalAmount, shares);
    for (const [client, mins] of Object.entries(perResident)) {
      if (mins <= 0) continue;
      const amount = perAmount[client] ?? 0;
      let kind: ReconKind = baseKind;
      let lineNote = note;
      if (baseKind === "delivered") {
        const ab = absentOn(client, date);
        if (ab) {
          if (ab.treatment === "irss" && ab.agreement_permits_irss) {
            kind = "absence_irss";
            lineNote = "resident absent — claimed as Irregular SIL Supports (agreement permits)";
          } else {
            kind = "absence_writeoff";
            lineNote = ab.treatment === "irss"
              ? "resident absent — IRSS requested but the service agreement does not permit it; WRITTEN OFF"
              : "resident absent — written off per the recorded treatment";
          }
        }
      }
      lines.push({
        service_date: date, client_id: client, kind, rate_window: window,
        support_item_number: item, unit: "H", minutes: mins,
        quantity: Math.round((mins / 60) * 100) / 100, unit_price: unitPrice,
        amount, share_fraction: shares[client] ?? null, note: lineNote,
      });
      if (kind === "delivered") summary.delivered_amount = round2(summary.delivered_amount + amount);
      if (kind === "absence_irss") summary.irss_amount = round2(summary.irss_amount + amount);
      if (kind === "absence_writeoff") summary.writeoff_amount = round2(summary.writeoff_amount + amount);
      if (kind === "gap") {
        summary.gap_foregone_amount = round2(summary.gap_foregone_amount + amount);
        summary.gap_minutes += mins;
      }
    }
  };

  for (const date of eachDate(args.periodStart, args.periodEnd)) {
    const dayType = getDayType(date, publicHolidays);
    const nextDayType = getDayType(addDays(date, 1), publicHolidays);
    const blocks = args.blocksForDate(date).filter((b) => b.day_of_week === dowOf(date));
    const dayCoverage = args.coverage.filter(
      (c) => c.shift_date === date && c.status === "completed",
    );
    const hourlyCoverSpans = dayCoverage
      .filter((c) => c.coverage_type !== "sleepover")
      .map((c) => spanOf(c.start_time, c.end_time));

    let blockUnionMinutes = 0;

    for (const block of blocks) {
      if (block.coverage_type === "sleepover") {
        // Per-occurrence: one sleepover item per delivered night, split across
        // residents cents-exact; logged active periods price per band.
        const [bs, be] = spanOf(block.start_time, block.end_time);
        blockUnionMinutes += be - bs;
        const sleepCover = dayCoverage.find(
          (c) => c.coverage_type === "sleepover"
            && mergedOverlap([spanOf(c.start_time, c.end_time)], bs, be) > 0,
        );
        if (!sleepCover) {
          lines.push({
            service_date: date, client_id: null, kind: "gap", rate_window: null,
            support_item_number: RATES.ndis.silItems.sleepover, unit: "E", minutes: be - bs,
            quantity: 1, unit_price: price(RATES.ndis.silItems.sleepover, RATES.ndis.sleepoverEach, date),
            amount: price(RATES.ndis.silItems.sleepover, RATES.ndis.sleepoverEach, date),
            share_fraction: null,
            note: "sleepover NOT covered — a coverage gap in SIL is an incident, not an inconvenience",
          });
          summary.gap_minutes += be - bs;
          summary.gap_foregone_amount = round2(
            summary.gap_foregone_amount + price(RATES.ndis.silItems.sleepover, RATES.ndis.sleepoverEach, date));
          continue;
        }
        summary.sleepover_nights += 1;
        const slpItem = RATES.ndis.silItems.sleepover;
        const slpPrice = price(slpItem, RATES.ndis.sleepoverEach, date);
        const perAmount = weightedSplitAmount(slpPrice, block.shares);
        for (const [client, share] of Object.entries(block.shares)) {
          const ab = absentOn(client, date);
          const claimable = !ab || (ab.treatment === "irss" && ab.agreement_permits_irss);
          lines.push({
            service_date: date, client_id: client,
            kind: ab ? (claimable ? "absence_irss" : "absence_writeoff") : "sleepover",
            rate_window: null, support_item_number: slpItem, unit: "E",
            minutes: 0, quantity: Math.round(share * 10000) / 10000,
            unit_price: slpPrice, amount: perAmount[client] ?? 0,
            share_fraction: share, coverage_shift_id: sleepCover.id,
          });
          const amt = perAmount[client] ?? 0;
          if (!ab) summary.delivered_amount = round2(summary.delivered_amount + amt);
          else if (claimable) summary.irss_amount = round2(summary.irss_amount + amt);
          else summary.writeoff_amount = round2(summary.writeoff_amount + amt);
        }
        // Device-logged active periods → hourly lines per band, split at
        // midnight so each piece takes ITS OWN date's rate type (a
        // Sunday-anchored sleepover's 02:00 Monday activity is weekday-night,
        // not Sunday — the module's own overnight rule, applied here too).
        const periods = args.sleepoverPeriods.filter((p) => p.coverage_shift_id === sleepCover.id);
        const bandsByDate = computeSleepoverActiveBandsByDate(periods);
        const bandMinutes: Array<{ window: RateWindow; minutes: number; onDate: string }> = [];
        for (const [bandDate, bands] of bandsByDate) {
          const dt = getDayType(bandDate, publicHolidays);
          if (dt === "saturday" || dt === "sunday" || dt === "public_holiday") {
            const w: RateWindow = dt === "saturday" ? "sat" : dt === "sunday" ? "sun" : "ph";
            const total = Math.round(bands.totalHours * 60);
            if (total > 0) bandMinutes.push({ window: w, minutes: total, onDate: bandDate });
          } else {
            if (bands.nightHours > 0) bandMinutes.push({ window: "night", minutes: Math.round(bands.nightHours * 60), onDate: bandDate });
            if (bands.eveningHours > 0) bandMinutes.push({ window: "eve", minutes: Math.round(bands.eveningHours * 60), onDate: bandDate });
            if (bands.normalHours > 0) bandMinutes.push({ window: "wd", minutes: Math.round(bands.normalHours * 60), onDate: bandDate });
          }
        }
        for (const bm of bandMinutes) {
          const item = items[bm.window];
          const unitPrice = price(item, engineHourly[bm.window], bm.onDate);
          const total = round2((bm.minutes / 60) * unitPrice);
          const perResidentM = weightedSplitMinutes(bm.minutes, block.shares);
          const perResidentA = weightedSplitAmount(total, block.shares);
          for (const [client, mins] of Object.entries(perResidentM)) {
            if (mins <= 0) continue;
            const ab = absentOn(client, bm.onDate);
            const claimable = !ab || (ab.treatment === "irss" && ab.agreement_permits_irss);
            const amt = perResidentA[client] ?? 0;
            lines.push({
              service_date: bm.onDate, client_id: client,
              kind: ab ? (claimable ? "absence_irss" : "absence_writeoff") : "sleepover_active",
              rate_window: bm.window, support_item_number: item, unit: "H",
              minutes: mins, quantity: Math.round((mins / 60) * 100) / 100,
              unit_price: unitPrice, amount: amt,
              share_fraction: block.shares[client] ?? null, coverage_shift_id: sleepCover.id,
              note: "device-logged sleepover active time",
            });
            if (!ab) summary.delivered_amount = round2(summary.delivered_amount + amt);
            else if (claimable) summary.irss_amount = round2(summary.irss_amount + amt);
            else summary.writeoff_amount = round2(summary.writeoff_amount + amt);
          }
        }
        continue;
      }

      // Hourly block: delivered = overlap with completed non-sleepover coverage.
      const [bs, be] = spanOf(block.start_time, block.end_time);
      blockUnionMinutes += be - bs;
      const deliveredMin = mergedOverlap(hourlyCoverSpans, bs, be);
      const gapMin = (be - bs) - deliveredMin;

      // Delivered portion: assume delivery fills from the block start (the
      // conservative window attribution absent per-minute matching).
      if (deliveredMin > 0) {
        for (const seg of windowSegments(bs, bs + deliveredMin, dayType, nextDayType)) {
          pushShareLines(date, seg.window, seg.minutes, block.shares, "delivered");
        }
      }
      if (gapMin > 0) {
        for (const seg of windowSegments(bs + deliveredMin, be, dayType, nextDayType)) {
          pushShareLines(date, seg.window, seg.minutes, block.shares, "gap",
            "coverage gap vs the RoC — foregone revenue, and an incident in SIL");
        }
      }
    }

    // Extra: coverage beyond every block on this date (review item, unpriced).
    const coverMinutes = mergedOverlap(hourlyCoverSpans, 0, 2 * MIN_DAY);
    const blockSpans = blocks.filter((b) => b.coverage_type !== "sleepover")
      .map((b) => spanOf(b.start_time, b.end_time));
    const coveredByBlocks = hourlyCoverSpans.reduce(
      (acc, span) => acc + blockSpans.reduce((a, [s, e]) => a + mergedOverlap([span], s, e), 0), 0);
    const extraMin = Math.max(0, coverMinutes - coveredByBlocks);
    if (extraMin > 0) {
      lines.push({
        service_date: date, client_id: null, kind: "extra", rate_window: null,
        support_item_number: null, unit: "H", minutes: extraMin,
        quantity: Math.round((extraMin / 60) * 100) / 100, unit_price: 0, amount: 0,
        share_fraction: null,
        note: "coverage beyond the RoC — review before claiming (never claim un-rostered hours silently)",
      });
      summary.extra_minutes += extraMin;
    }
  }

  return { lines, summary };
}
