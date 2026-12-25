// @vitest-environment node
/**
 * PAYG and super SQL port parity (SEC7 part b). The pay run's withholding, salary sacrifice and super are worked out
 * in SQL by the functions of supabase/migrations/20261225144700_payg_super_sql.sql, a port of src/lib/payg-tax.ts
 * calculateWithholding and src/lib/payroll-engine.ts applySalarySacrifice and periodsPerYearOf.
 *
 * This suite is the TS half of the parity check: it runs every fixture through the TS code and asserts the results
 * embedded in supabase/tests/payg_parity_regression.sql are exactly what the TS code produces today. The SQL half (run
 * in CI against a database built from migrations) feeds the same fixtures to the SQL functions and compares: the
 * ATO's 2026-27 schedules (whole dollars) exactly, and amounts rounded to the cent within one cent (the TS rounds in
 * binary floating point, the SQL in exact decimals). So a rule change on either side without the other fails a suite.
 *
 * Regenerate the embedded fixtures after an intentional TS change:
 *   UPDATE_PAYG_FIXTURES=1 npx vitest run src/test/payg-parity.test.ts
 * and then make the SQL port match.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { calculateWithholding, type TaxDeclaration } from "@/lib/payg-tax";
import { applySalarySacrifice, periodsPerYearOf } from "@/lib/payroll-engine";

const SQL_FILE = path.resolve(__dirname, "../../supabase/tests/payg_parity_regression.sql");
const BEGIN = "-- BEGIN PAYG FIXTURES";
const END = "-- END PAYG FIXTURES";

const decl = (over: Partial<TaxDeclaration> = {}): TaxDeclaration => ({
  tfn_status: "provided", residency: "resident", claims_tax_free_threshold: true, has_study_loan: false,
  declared_at: "2026-01-05T00:00:00.000Z", tfn_applied_at: null, ...over,
});
const DECLS: Record<string, TaxDeclaration | null> = {
  "resident, threshold": decl(),
  "resident, no threshold": decl({ claims_tax_free_threshold: false }),
  "foreign": decl({ residency: "foreign", claims_tax_free_threshold: false }),
  "resident, threshold, loan": decl({ has_study_loan: true }),
  "resident, no threshold, loan": decl({ claims_tax_free_threshold: false, has_study_loan: true }),
  "foreign, loan": decl({ residency: "foreign", claims_tax_free_threshold: false, has_study_loan: true }),
};
const SPECIAL: Record<string, TaxDeclaration | null> = {
  "no declaration": null,
  "no TFN, resident": decl({ tfn_status: "not_provided" }),
  "no TFN, foreign": decl({ tfn_status: "not_provided", residency: "foreign", claims_tax_free_threshold: false }),
  "no TFN, working holiday": decl({ tfn_status: "not_provided", residency: "working_holiday", claims_tax_free_threshold: false }),
  "working holiday": decl({ residency: "working_holiday", claims_tax_free_threshold: false }),
  "under 18": decl({ tfn_status: "under_18" }),
  "pensioner, no threshold": decl({ tfn_status: "pensioner", claims_tax_free_threshold: false }),
};
// weekly amounts at and around the 2026-27 schedules' band edges (scales 1-3 and Schedule 8), and some in between
const WEEKLY = [0, 0.5, 187.99, 188, 188.5, 361.99, 362, 537.99, 538, 672.99, 673, 720.5, 721, 864.99, 865, 931.99, 932,
  986.99, 987, 1281.99, 1282, 1336.99, 1337, 1500.37, 2143.99, 2144, 2245.99, 2246, 2493.99, 2494, 2595.99, 2596,
  2726.99, 2727, 3302.99, 3303, 3576.99, 3577, 3652.99, 3653, 5000, 12345.67];
const PERIODS: Array<[number, (w: number) => number]> = [
  [52, (w) => w],
  [26, (w) => Math.round(w * 2 * 100) / 100],
  [12, (w) => Math.round((w * 13) / 3 * 100) / 100],
  [4, (w) => Math.round(w * 13 * 100) / 100],
];
const MONTHLY_33 = [1000.33, 2345.33, 5400.33, 8173.33];

type WhCase = { name: string; gross: number; periods: number; decl: string | null; as_of: string; ytd: number;
  expected: { tax: number; method: string; basis: string; warning: string | null; tables_notice: string | null } | { error: string } };
type SsCase = { name: string; gross: number; pct: number; super_rate: number; periods: number; decl: string | null;
  ytd: number; pay_date: string; expected: Record<string, unknown> };
type PpyCase = { start: string; end: string; expected: number | { error: string } };

const APPLIED: Record<string, TaxDeclaration> = {
  "applied 27 days ago": decl({ tfn_status: "applied", declared_at: "2026-08-15T12:00:00+10:00" }),
  "applied 29 days ago": decl({ tfn_status: "applied", declared_at: "2026-08-13T12:00:00+10:00" }),
  "applied 29 days ago, re-declared since": decl({ tfn_status: "applied", declared_at: "2026-09-10T00:00:00+10:00", tfn_applied_at: "2026-08-13T12:00:00+10:00" }),
  "applied 29 days ago, foreign": decl({ tfn_status: "applied", residency: "foreign", claims_tax_free_threshold: false, declared_at: "2026-08-13T12:00:00+10:00" }),
  // the grace's edges: exactly 28 days before the pay (still within it), and a second more (past it)
  "applied exactly 28 days ago": decl({ tfn_status: "applied", declared_at: "2026-08-14T12:00:00+10:00" }),
  "applied 28 days and a second ago": decl({ tfn_status: "applied", declared_at: "2026-08-14T11:59:59+10:00" }),
  // for the FY2025-26 path: applied for well before its pay dates
  "applied 2026-05-01": decl({ tfn_status: "applied", declared_at: "2026-05-01T12:00:00+10:00" }),
  "applied 2026-05-01, foreign": decl({ tfn_status: "applied", residency: "foreign", claims_tax_free_threshold: false, declared_at: "2026-05-01T12:00:00+10:00" }),
};
/** Every declaration the cases use, by name (a case's decl is its name, or null for none on file). */
const ALL_DECLS: Record<string, TaxDeclaration> = Object.fromEntries(
  Object.entries({ ...DECLS, ...SPECIAL, ...APPLIED }).filter(([, d]) => d !== null)) as Record<string, TaxDeclaration>;
const JULY_2026 = "2026-09-11T12:00:00+10:00";
const JUNE_2026 = "2026-06-12T12:00:00+10:00";
const JULY_2027 = "2027-07-09T12:00:00+10:00";

function wh(name: string, gross: number, periods: number, dn: string, asOf: string, ytd = 0): WhCase {
  const d = ALL_DECLS[dn] ?? null;
  let expected: WhCase["expected"];
  try {
    const w = calculateWithholding(gross, periods, d, new Date(asOf), { ytdGross: ytd });
    expected = { tax: w.tax, method: w.method, basis: w.basis, warning: w.warning, tables_notice: w.tablesNotice ?? null };
  } catch (e) {
    expected = { error: (e as Error).message };
  }
  return { name, gross, periods, decl: d ? dn : null, as_of: asOf, ytd, expected };
}

function buildFixtures() {
  const withholding: WhCase[] = [];
  // the 2026-27 schedules: every frequency, every scale and loan, across the band edges
  for (const [p, toPeriod] of PERIODS) {
    const grosses = [...new Set([...WEEKLY.map(toPeriod), ...(p === 12 ? MONTHLY_33 : [])])];
    for (const dn of Object.keys(DECLS)) for (const g of grosses) withholding.push(wh(`2026-27 ${p}/yr ${dn} ${g}`, g, p, dn, JULY_2026));
  }
  // the special declarations, fortnightly and monthly
  for (const p of [26, 12]) for (const dn of Object.keys(SPECIAL)) {
    for (const g of [0, 99.99, 731.5, 1500, 3650.5, 9999.99]) withholding.push(wh(`2026-27 ${p}/yr ${dn} ${g}`, g, p, dn, JULY_2026));
  }
  // working holiday makers by the year to date (Schedule 15's columns), with and without a TFN
  for (const ytd of [0, 45000, 45000.99, 45001, 135000, 135000.5, 135001, 190000, 190000.99, 190001, 250000]) {
    for (const dn of ["working holiday", "no TFN, working holiday"]) {
      for (const g of [275.27, 1500, 8173.2]) withholding.push(wh(`2026-27 26/yr ${dn} ytd ${ytd} ${g}`, g, 26, dn, JULY_2026, ytd));
    }
  }
  // a TFN applied for: 28 days of grace from when it was first applied for (declared_at when that is not recorded)
  for (const dn of Object.keys(APPLIED)) {
    for (const g of [1000, 2873.45]) {
      withholding.push(wh(`2026-27 26/yr ${dn} ${g}`, g, 26, dn, JULY_2026));
      withholding.push(wh(`2025-26 26/yr ${dn} ${g} (paid 2026-06-12)`, g, 26, dn, "2026-06-12T12:00:00+10:00"));
    }
  }
  // FY2025-26 (worked out before 1 July 2026): every declaration, weekly, fortnightly and monthly
  for (const p of [52, 26, 12]) for (const dn of Object.keys({ ...DECLS, ...SPECIAL })) {
    for (const g of [0, 150.5, 731.5, 1333.45, 2500, 4409.75, 9000.01]) withholding.push(wh(`2025-26 ${p}/yr ${dn} ${g}`, g, p, dn, JUNE_2026, 47000));
  }
  // the switch at midnight on 1 July 2026 (AEST), and the 2027-28 notice from 1 July 2027
  withholding.push(wh("last moment of 2025-26", 1500, 26, "resident, threshold", "2026-06-30T23:59:59+10:00"));
  withholding.push(wh("first moment of 2026-27", 1500, 26, "resident, threshold", "2026-07-01T00:00:00+10:00"));
  withholding.push(wh("last moment before the notice", 1500, 26, "resident, threshold", "2027-06-30T23:59:59+10:00"));
  withholding.push(wh("first moment of the notice", 1500, 26, "resident, threshold", "2027-07-01T00:00:00+10:00"));
  // a negative gross (a correction) withholds nothing, on both paths
  for (const dn of ["resident, threshold", "no declaration", "no TFN, resident", "working holiday"]) {
    withholding.push(wh(`2026-27 26/yr ${dn} negative`, -100, 26, dn, JULY_2026));
    withholding.push(wh(`2025-26 26/yr ${dn} negative`, -100, 26, dn, JUNE_2026));
  }
  // a year to date summed in floating point (17 pays totalling exactly $45,001): 30%, not 15%
  withholding.push(wh("2026-27 26/yr working holiday ytd float 45001", 1500, 26, "working holiday", JULY_2026, 45000.99999999999));
  for (const dn of [...Object.keys(DECLS), "no declaration", "no TFN, resident"]) {
    withholding.push(wh(`2027-28 notice ${dn}`, 1500, 26, dn, JULY_2027));
  }
  // pay frequencies the schedules do not cover: refused from 2026-27, annualised before it
  for (const p of [13, 24, 1, 365]) {
    withholding.push(wh(`2026-27 ${p}/yr refused`, 1500, p, "resident, threshold", JULY_2026));
    withholding.push(wh(`2025-26 ${p}/yr annualised`, 1500, p, "resident, threshold", JUNE_2026));
  }

  // salary sacrifice and super: every option (and one that is not), two super rates, either side of 1 July 2026
  const sacrifice: SsCase[] = [];
  for (const pct of [0, 5, 10, 20, 7]) for (const rate of [0.12, 0.115]) for (const [when, pd] of [["2026-27", JULY_2026], ["2025-26", JUNE_2026]] as const) {
    for (const dn of ["resident, threshold", "no declaration", "working holiday"]) {
      for (const g of [0, 12.3, 731.55, 1500, 2873.45, 9999.99]) {
        const d = ALL_DECLS[dn] ?? null;
        const r = applySalarySacrifice(g, pct, rate, 26, d, 45001, new Date(pd));
        sacrifice.push({ name: `${when} ${dn} ${pct}% at ${rate} ${g}`, gross: g, pct, super_rate: rate, periods: 26, decl: d ? dn : null, ytd: 45001,
          pay_date: pd, expected: { sacrifice_pct: r.sacrificePct, sacrifice: r.sacrifice, taxable: r.taxable, tax: r.tax, sg: r.sg,
            super_total: r.superTotal, net: r.net, tax_basis: r.taxBasis, tax_warning: r.taxWarning,
            tax_tables_notice: r.taxTablesNotice, tax_method: r.taxMethod } });
      }
    }
  }

  // more salary sacrifice: other frequencies, a study loan, a foreign resident, and grosses whose sacrifice is an exact
  // half cent, where the taxable pay crosses a weekly dollar of the schedules (fortnightly 2802.10 at 5%: $490)
  const extra: Array<[number, number, number, string, number]> = [
    [2802.1, 5, 26, "resident, threshold", 0.12], [3202.1, 5, 12, "resident, no threshold", 0.12], [5185.55, 10, 12, "resident, threshold", 0.12],
    [2802.1, 5, 26, "resident, threshold", 0.115], [1234.57, 10, 52, "resident, threshold, loan", 0.115], [20000.1, 20, 4, "foreign, loan", 0.12],
    [5400.33, 5, 12, "resident, no threshold, loan", 0.115], [999.9, 10, 52, "foreign", 0.12], [7777.77, 5, 4, "resident, threshold", 0.115],
    [12.3, 5, 26, "resident, threshold", 0.115], [100, 5, 26, "resident, threshold", 0.115], [0.1, 5, 26, "resident, threshold", 0.12],
    // the super guarantee on an exact half cent (9.00 x 0.115 = 1.035), and a negative gross whose sacrifice is a half cent
    [9, 0, 26, "resident, threshold", 0.115], [1, 0, 26, "resident, threshold", 0.115], [-2802.1, 5, 26, "resident, threshold", 0.12],
  ];
  for (const [g, pct, p, dn, rate] of extra) for (const [when, pd] of [["2026-27", JULY_2026], ["2025-26", JUNE_2026]] as const) {
    const d = ALL_DECLS[dn] ?? null;
    const r = applySalarySacrifice(g, pct, rate, p, d, 0, new Date(pd));
    sacrifice.push({ name: `${when} ${p}/yr ${dn} ${pct}% at ${rate} ${g}`, gross: g, pct, super_rate: rate, periods: p, decl: d ? dn : null, ytd: 0,
      pay_date: pd, expected: { sacrifice_pct: r.sacrificePct, sacrifice: r.sacrifice, taxable: r.taxable, tax: r.tax, sg: r.sg,
        super_total: r.superTotal, net: r.net, tax_basis: r.taxBasis, tax_warning: r.taxWarning,
        tax_tables_notice: r.taxTablesNotice, tax_method: r.taxMethod } });
  }

  // pays a year from the period
  const periods: PpyCase[] = [];
  for (const [s, e] of [["2026-07-06", "2026-07-12"], ["2026-07-06", "2026-07-19"], ["2026-07-01", "2026-07-31"], ["2027-02-01", "2027-02-28"],
    ["2028-02-01", "2028-02-29"], ["2028-02-01", "2028-02-28"], ["2026-07-01", "2026-09-30"], ["2027-12-01", "2028-02-29"],
    ["2026-07-15", "2026-08-14"], ["2026-07-06", "2026-07-15"], ["2026-07-06", "2026-07-06"], ["2026-12-01", "2026-12-31"],
    ["2026-04-01", "2026-06-30"], ["2026-09-28", "2026-10-11"], ["2026-03-30", "2026-04-05"]]) {
    let expected: PpyCase["expected"];
    try { expected = periodsPerYearOf(s, e); } catch (err) { expected = { error: (err as Error).message }; }
    periods.push({ start: s, end: e, expected });
  }
  return { decls: ALL_DECLS, withholding, sacrifice, periods };
}

function readEmbedded(sql: string) {
  const a = sql.indexOf(BEGIN);
  const b = sql.indexOf(END);
  if (a < 0 || b < 0) throw new Error("fixture markers missing");
  const block = sql.slice(a + BEGIN.length, b).trim();
  const m = block.match(/^\$fx\$([\s\S]*)\$fx\$$/);
  if (!m) throw new Error("fixture block must be a single $fx$...$fx$ literal");
  return JSON.parse(m[1]);
}

describe("PAYG and super SQL port parity fixtures", () => {
  it("the fixtures embedded in the SQL regression are exactly what the TS code computes", () => {
    const fixtures = buildFixtures();
    const sql = fs.readFileSync(SQL_FILE, "utf8");
    if (process.env.UPDATE_PAYG_FIXTURES === "1") {
      const a = sql.indexOf(BEGIN);
      const b = sql.indexOf(END);
      // one case per line: compact, and a changed case shows as a changed line
      const list = (xs: unknown[]) => "[\n" + xs.map((x) => JSON.stringify(x)).join(",\n") + "\n]";
      const body = `{\n"decls": ${JSON.stringify(fixtures.decls)},\n"withholding": ${list(fixtures.withholding)},\n`
        + `"sacrifice": ${list(fixtures.sacrifice)},\n"periods": ${list(fixtures.periods)}\n}`;
      const next = sql.slice(0, a + BEGIN.length) + "\n$fx$" + body + "$fx$\n" + sql.slice(b);
      fs.writeFileSync(SQL_FILE, next);
    }
    expect(readEmbedded(fs.readFileSync(SQL_FILE, "utf8"))).toEqual(JSON.parse(JSON.stringify(fixtures)));
  });

  it("covers every withholding path", () => {
    const f = buildFixtures();
    const ok = f.withholding.filter((c) => "tax" in c.expected) as Array<WhCase & { expected: { tax: number; method: string; tables_notice: string | null; warning: string | null } }>;
    expect(ok.some((c) => c.expected.method === "ATO_SCHEDULES_2026-27")).toBe(true);
    expect(ok.some((c) => c.expected.method === "PAYG_FY2025-26")).toBe(true);
    expect(ok.some((c) => c.expected.tables_notice !== null)).toBe(true);
    expect(f.withholding.some((c) => "error" in c.expected)).toBe(true);
    expect(ok.some((c) => c.expected.warning === "TFN applied for more than 28 days ago and still not provided")).toBe(true);
    // every 2026-27 scale band reached with a non-zero amount, and some nil
    expect(ok.filter((c) => c.expected.method === "ATO_SCHEDULES_2026-27" && c.expected.tax > 0).length).toBeGreaterThan(400);
    expect(ok.some((c) => c.expected.method === "ATO_SCHEDULES_2026-27" && c.gross > 0 && c.expected.tax === 0)).toBe(true);
    expect(f.periods.some((p) => typeof p.expected !== "number")).toBe(true);
    expect(f.sacrifice.some((s) => s.expected.sacrifice_pct === 0 && s.pct === 7)).toBe(true);
    // the rules' edges are reached
    expect(ok.some((c) => c.decl === "applied exactly 28 days ago" && c.expected.warning === null)).toBe(true);
    expect(ok.some((c) => c.decl === "applied 28 days and a second ago" && c.expected.warning !== null)).toBe(true);
    expect(ok.some((c) => c.expected.method === "PAYG_FY2025-26" && c.expected.warning === "TFN applied for more than 28 days ago and still not provided")).toBe(true);
    expect(ok.some((c) => c.as_of === "2027-07-01T00:00:00+10:00" && c.expected.tables_notice !== null)).toBe(true);
    expect(f.sacrifice.find((s) => s.gross === 2802.1 && s.pct === 5 && s.super_rate === 0.12 && s.pay_date === JULY_2026)?.expected.tax).toBe(488);
  });
  it("salary sacrifice is worked out in whole cents, half a cent up", () => {
    // 5% of $2,802.10 is $140.105: $140.11, leaving $2,661.99 taxable ($488 fortnightly, scale 2)
    const r = applySalarySacrifice(2802.1, 5, 0.12, 26, ALL_DECLS["resident, threshold"], 0, new Date(JULY_2026));
    expect([r.sacrifice, r.taxable, r.tax, r.net]).toEqual([140.11, 2661.99, 488, 2173.99]);
    // 11.5% of $1.00 is 11.5 cents: 12 cents
    expect(applySalarySacrifice(1, 0, 0.115, 26, null, 0, new Date(JULY_2026)).sg).toBe(0.12);
  });
});
