// The public NDIS plan budget calculator's arithmetic. Pure: no network, no storage.
//
// Money is worked in whole cents. A support's cost is rate x units per time x times, rounded to the cent once, at
// the end. A year is counted as 52 weeks, 26 fortnights or 12 months, so "weekly for 3 months" is 13 times and
// "weekly for 12 months" is 52. Every figure is an estimate, not a quote: providers may charge less than the
// price limit, and plans can differ from these conventions.

export type Frequency = "weekly" | "fortnightly" | "monthly" | "once";

export const FREQUENCIES: { value: Frequency; label: string; perYear: number | null }[] = [
  { value: "weekly", label: "Weekly", perYear: 52 },
  { value: "fortnightly", label: "Fortnightly", perYear: 26 },
  { value: "monthly", label: "Monthly", perYear: 12 },
  { value: "once", label: "Once", perYear: null },
];

/** Rounds to a whole number, half away from zero, after clearing binary noise past the sixth decimal place
 *  (0.1 * 3 is 0.30000000000000004 in floating point). */
function roundHalfUp(x: number): number {
  const clean = Number(x.toFixed(6));
  return Math.sign(clean) * Math.round(Math.abs(clean));
}

/** Dollars to whole cents. */
export function toCents(dollars: number): number {
  return Number.isFinite(dollars) ? roundHalfUp(dollars * 100) : 0;
}

/** How many times a support happens over `months` months at `frequency`. "Once" is once, whatever the months. */
export function occurrences(frequency: Frequency, months: number): number {
  if (frequency === "once") return 1;
  const perYear = FREQUENCIES.find((f) => f.value === frequency)?.perYear ?? 0;
  if (!(months > 0)) return 0;
  return (months * perYear) / 12;
}

export interface SupportInput {
  /** Dollars per unit (an hour, an item, a day...). */
  rate: number;
  /** Units each time: hours per week for a weekly support, items per month for a monthly one. */
  quantity: number;
  frequency: Frequency;
  months: number;
}

/** A support's estimated cost in cents. Negative or missing inputs count as nothing. */
export function supportCostCents(s: SupportInput): number {
  const rate = toCents(s.rate);
  if (!(rate > 0) || !(s.quantity > 0)) return 0;
  return roundHalfUp(rate * s.quantity * occurrences(s.frequency, s.months));
}

/** Total units over the whole period (for "52 hours over 12 months"). */
export function totalUnits(s: Pick<SupportInput, "quantity" | "frequency" | "months">): number {
  if (!(s.quantity > 0)) return 0;
  return Number((s.quantity * occurrences(s.frequency, s.months)).toFixed(4));
}

// ── Budgets ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type BudgetStatus = "over" | "near" | "within";

/** Share of a budget at which it reads "near" its limit. */
export const NEAR_LIMIT = 0.9;

export interface BudgetSummary {
  fundingCents: number;
  costCents: number;
  /** funding - cost: negative when over. */
  leftCents: number;
  /** Share of the funding the supports use (cost / funding); null when there is no funding. */
  used: number | null;
  status: BudgetStatus;
}

export function summariseBudget(fundingDollars: number, costsCents: number[]): BudgetSummary {
  const fundingCents = Math.max(0, toCents(fundingDollars));
  const costCents = costsCents.reduce((a, c) => a + (c > 0 ? c : 0), 0);
  const leftCents = fundingCents - costCents;
  const used = fundingCents > 0 ? costCents / fundingCents : null;
  let status: BudgetStatus;
  if (costCents > fundingCents) status = "over";
  else if (costCents > 0 && fundingCents > 0 && costCents >= fundingCents * NEAR_LIMIT) status = "near";
  else status = "within";
  return { fundingCents, costCents, leftCents, used, status };
}

// ── Reverse: what a budget buys ──────────────────────────────────────────────────────────────────────────────────

export interface ReverseInput {
  budget: number;
  rate: number;
  /** Units per session (1.5 hours, say); leave out or 0 to count units only. */
  sessionLength?: number;
  /** Spread over this many months, at this frequency, for "per week" figures. */
  months?: number;
  frequency?: Exclude<Frequency, "once">;
}

export interface ReverseResult {
  /** Units the budget pays for, rounded DOWN to 2 decimal places so they never cost more than the budget. */
  units: number;
  /** Whole sessions it pays for (rounded down), when a session length is given. */
  sessions: number | null;
  /** Units per week, fortnight or month across `months`, rounded down to 2 decimal places. */
  unitsPerPeriod: number | null;
  /** Whole sessions per week, fortnight or month across `months`, rounded down. */
  sessionsPerPeriod: number | null;
  /** When the sessions come less often than once a period: how many weeks, fortnights or months apart they are on
   *  average, to one decimal place (1.6 for 33 sessions over 52 weeks). Null when there is at least one a period. */
  periodsBetweenSessions: number | null;
  /** Cost of the whole sessions (or of `units`, without a session length), and what is left of the budget. */
  spentCents: number;
  leftCents: number;
}

export function whatBudgetBuys(input: ReverseInput): ReverseResult {
  const budgetCents = Math.max(0, toCents(input.budget));
  const rateCents = toCents(input.rate);
  const empty: ReverseResult = { units: 0, sessions: null, unitsPerPeriod: null, sessionsPerPeriod: null, periodsBetweenSessions: null, spentCents: 0, leftCents: budgetCents };
  if (!(rateCents > 0)) return empty;
  // floor(budget / rate) to 2 decimal places, in integers: hundredths of a unit the budget pays for
  const hundredths = Math.floor((budgetCents * 100) / rateCents);
  const units = hundredths / 100;
  const session = input.sessionLength && input.sessionLength > 0 ? input.sessionLength : null;
  let sessions: number | null = null;
  let spentCents: number;
  if (session) {
    // in hundredths of a cent, so every number is whole: a session of 1.5 hours at 7358 cents is 1103700
    const sessionHundredths = rateCents * roundHalfUp(session * 100);
    sessions = sessionHundredths > 0 ? Math.floor((budgetCents * 100) / sessionHundredths) : 0;
    spentCents = roundHalfUp((sessions * sessionHundredths) / 100);
  } else {
    spentCents = roundHalfUp(units * rateCents);
  }
  let unitsPerPeriod: number | null = null;
  let sessionsPerPeriod: number | null = null;
  let periodsBetweenSessions: number | null = null;
  if (input.months && input.months > 0 && input.frequency) {
    const times = occurrences(input.frequency, input.months);
    if (times > 0) {
      unitsPerPeriod = Math.floor(Number(((units / times) * 100).toFixed(6))) / 100;
      if (sessions != null) {
        sessionsPerPeriod = Math.floor(Number((sessions / times).toFixed(6)));
        if (sessionsPerPeriod < 1 && sessions > 0) periodsBetweenSessions = Math.round((times / sessions) * 10) / 10;
      }
    }
  }
  return { units, sessions, unitsPerPeriod, sessionsPerPeriod, periodsBetweenSessions, spentCents, leftCents: budgetCents - spentCents };
}

// ── Plan budgets (funding categories) ────────────────────────────────────────────────────────────────────────────

/** The plan budgets a participant's plan shows, and the catalogue's support categories each one pays for. */
export const BUDGET_PRESETS: { key: string; name: string; categories: string[] }[] = [
  { key: "core", name: "Core supports", categories: ["1", "2", "3", "4"] },
  { key: "support_coordination", name: "Support coordination", categories: ["7"] },
  { key: "living", name: "Improved living arrangements", categories: ["8"] },
  { key: "community", name: "Increased social and community participation", categories: ["9"] },
  { key: "work", name: "Finding and keeping a job", categories: ["10"] },
  { key: "relationships", name: "Improved relationships", categories: ["11"] },
  { key: "health", name: "Improved health and wellbeing", categories: ["12"] },
  { key: "learning", name: "Improved learning", categories: ["13"] },
  { key: "choices", name: "Improved life choices (plan management)", categories: ["14"] },
  { key: "daily_living", name: "Improved daily living (therapy)", categories: ["15"] },
  { key: "at", name: "Assistive technology", categories: ["5"] },
  { key: "home_mods", name: "Home modifications and SDA", categories: ["6"] },
];

/** The budget a support item is usually paid from: the first of `budgets` whose preset covers the item's catalogue
 *  category, else the first budget. */
export function defaultBudgetFor<T extends { id: string; preset: string | null }>(
  budgets: T[],
  category: string | null,
): T | undefined {
  const preset = BUDGET_PRESETS.find((p) => category != null && p.categories.includes(category));
  return (preset && budgets.find((b) => b.preset === preset.key)) ?? budgets[0];
}

// ── Formatting ───────────────────────────────────────────────────────────────────────────────────────────────────

const AUD = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" });

export function formatCents(cents: number): string {
  return AUD.format(cents / 100);
}

export function formatDollars(dollars: number): string {
  return AUD.format(dollars);
}

/** 135.9 hours as "135 h 54 min". */
export function hoursAndMinutes(hours: number): string {
  if (!(hours > 0)) return "0 h";
  const totalMinutes = Math.floor(Number((hours * 60).toFixed(6)));
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** A number without trailing zeros: 13, 21.67, 0.5. */
export function formatNumber(n: number, maxDecimals = 2): string {
  return n.toLocaleString("en-AU", { maximumFractionDigits: maxDecimals });
}
