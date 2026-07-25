// Quarterly Financial Report (QFR) helpers — quarter maths + a DRAFT export of the aggregated
// snapshot. Pure functions (unit-tested). The DB aggregation itself lives in QfrReportTab.
//
// NB: quarters here are CALENDAR quarters (Jan–Mar, Apr–Jun, Jul–Sep, Oct–Dec). The official
// aged-care QFR reporting periods should be confirmed against the Department's schedule before
// lodgement (the UI flags this).

export interface QfrSnapshot {
  quarterLabel: string;
  periodStart: string;   // YYYY-MM-DD
  periodEnd: string;     // YYYY-MM-DD
  revenueTotal: number;
  expensesTotal: number;
  rnHours: number;
  enHours: number;
  pcwHours: number;
  totalCareHours: number;
  totalLabourCost: number;
  notes: string[];
}

export interface QuarterRef {
  label: string;   // e.g. "Jul–Sep 2026"
  key: string;     // e.g. "2026-Q3"
  start: string;   // YYYY-MM-DD
  end: string;     // YYYY-MM-DD
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const iso = (y: number, m0: number, d: number) => `${y}-${String(m0 + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const lastDay = (y: number, m0: number) => new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();

/** Build a QuarterRef for the calendar quarter (0-3) of a given year. */
export function quarterRef(year: number, q: number): QuarterRef {
  const startM = q * 3;      // 0,3,6,9
  const endM = q * 3 + 2;    // 2,5,8,11
  return {
    label: `${MONTHS[startM]}–${MONTHS[endM]} ${year}`,
    key: `${year}-Q${q + 1}`,
    start: iso(year, startM, 1),
    end: iso(year, endM, lastDay(year, endM)),
  };
}

/** The `count` most-recent quarters up to and including the one containing `anchorIso`. */
export function recentQuarters(anchorIso: string, count = 6): QuarterRef[] {
  const [ys, ms] = anchorIso.split("-");
  let year = Number(ys);
  let q = Math.floor((Number(ms) - 1) / 3); // 0-3
  const out: QuarterRef[] = [];
  for (let i = 0; i < count; i++) {
    out.push(quarterRef(year, q));
    q -= 1;
    if (q < 0) { q = 3; year -= 1; }
  }
  return out;
}

const money = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const hrs = (n: number) => Math.round((Number(n) || 0) * 10) / 10;

/** DRAFT QFR export (label,value pairs). Must be reconciled to the official Aged Care Financial
 *  Report / QFR data spec before lodgement — the exact GPMS line items differ. */
export function buildQfrCsv(s: QfrSnapshot): string {
  const rows: [string, string | number][] = [
    ["Quarter", s.quarterLabel],
    ["PeriodStart", s.periodStart],
    ["PeriodEnd", s.periodEnd],
    ["TotalRevenue", money(s.revenueTotal)],
    ["TotalExpenses", money(s.expensesTotal)],
    ["NetResult", money(s.revenueTotal - s.expensesTotal)],
    ["RN_CareHours", hrs(s.rnHours)],
    ["EN_CareHours", hrs(s.enHours)],
    ["PCW_CareHours", hrs(s.pcwHours)],
    ["TotalCareHours", hrs(s.totalCareHours)],
    ["TotalLabourCost", money(s.totalLabourCost)],
  ];
  const esc = (v: unknown) => {
    const str = String(v ?? "");
    return /[",\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  return ["Field,Value", ...rows.map(([k, v]) => `${esc(k)},${esc(v)}`)].join("\n");
}
