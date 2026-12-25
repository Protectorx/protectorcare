// @vitest-environment node
/**
 * Pay run SQL port parity (SEC7 part c). The pay run's calculation is ported to SQL in
 * supabase/migrations/20261225152700_pay_run_compute_sql.sql, from src/lib/payroll-engine.ts and the parts of
 * src/lib/schads-engine.ts it uses.
 *
 * This suite is the TS half of the parity check: it runs every fixture through the TS code and asserts the results
 * embedded in supabase/tests/payrun_parity_regression.sql are exactly what the TS code produces today. The SQL half
 * feeds the same fixtures to the SQL functions and compares. So a rule change on either side without the other fails a
 * suite.
 *
 * Regenerate the embedded fixtures after an intentional TS change:
 *   UPDATE_PAYRUN_FIXTURES=1 npx vitest run src/test/payrun-parity.test.ts
 * and then make the SQL port match.
 */
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { generateSchadsPayrollRun, isoWeekKey, weeklyOvertimeTopUp } from "@/lib/payroll-engine";
import { brokenShiftAllowanceFor, computeBrokenShiftTier, type SchadsRate } from "@/lib/schads-engine";
import { buildScenarios, buildServerScenarios } from "@/test/fixtures/payrun-scenarios";

// The browser bands sleepovers in its own zone: run it in the scenarios' (Sydney's). The other zones' scenarios have
// no sleepovers.
const st = vi.hoisted(() => {
  process.env.TZ = "Australia/Sydney";
  return { db: { tables: {} as Record<string, Record<string, unknown>[]>, rpc: undefined as undefined | ((fn: string, a: Record<string, unknown>) => unknown) } };
});
// Every query of the pay run is answered from the scenario's rows, filters applied (src/test/helpers/fake-postgrest.ts).
vi.mock("@/integrations/supabase/client", async () => {
  const { makeFakeClient } = await import("@/test/helpers/fake-postgrest");
  return {
    supabase: {
      from: (t: string) => makeFakeClient(st.db).from(t),
      rpc: (fn: string, a: Record<string, unknown>) => makeFakeClient(st.db).rpc(fn, a),
      functions: { invoke: vi.fn() },
      auth: { onAuthStateChange: vi.fn(), getUser: vi.fn(async () => ({ data: { user: null } })), getSession: vi.fn(async () => ({ data: { session: null } })) },
    },
  };
});

const JUR: Record<string, string> = { "Australia/Sydney": "NSW", "Australia/Perth": "WA", "Australia/Adelaide": "SA" };
async function buildRuns() {
  const runs: unknown[] = [];
  for (const s of buildScenarios()) {
    // the browser's dry run still releases cancellation pay held by drafts (a write): give it a copy of the rows
    st.db.tables = JSON.parse(JSON.stringify(s.tables));
    st.db.rpc = (fn, a) => {
      if (fn !== "effective_public_holidays") throw new Error(`unexpected rpc ${fn}`);
      return s.holidays
        .filter((h) => (h.jurisdiction === "NATIONAL" || h.jurisdiction === a._jurisdiction)
          && String(h.holiday_date) >= String(a._from) && String(h.holiday_date) <= String(a._to))
        .map((h) => ({ ...h, origin: "shared", holiday_id: null }));
    };
    let expected: unknown;
    try {
      const r = await generateSchadsPayrollRun(s.tenantId, "00000000-0000-4000-8000-0000000000aa", s.start, s.end, { ...s.config, dryRun: true });
      expected = { entries: r.entries };
    } catch (e) {
      expected = { error: e instanceof Error ? e.message : String(e) };
    }
    runs.push({ name: s.name, tz: s.tz, jurisdiction: JUR[s.tz] ?? "NATIONAL", tenant_id: s.tenantId, period_start: s.start,
      period_end: s.end, config: s.config, holidays: s.holidays, tables: s.tables, expected });
  }
  return runs;
}

const SQL_FILE = path.resolve(__dirname, "../../supabase/tests/payrun_parity_regression.sql");
const BEGIN = "-- BEGIN PAYRUN FIXTURES";
const END = "-- END PAYRUN FIXTURES";

const rate = (over: Partial<SchadsRate> = {}): SchadsRate => ({
  id: "l21", classification_level: 2, pay_point: 1, description: "SACS L2.1", stream: "sacs", employment_type: "full_time_part_time",
  base_hourly_rate: 36.22, saturday_multiplier: 1.5, sunday_multiplier: 2, public_holiday_multiplier: 2.5, evening_loading: 0.125,
  night_loading: 0.15, overtime_first_2h_multiplier: 1.5, overtime_after_2h_multiplier: 2, sleepover_allowance: 62.87,
  broken_shift_allowance: 21.81, broken_shift_allowance_2br: 28.87, ...over,
} as SchadsRate);
const RATES: Record<string, SchadsRate> = {
  permanent: rate(),
  casual_row: rate({ employment_type: "casual", base_hourly_rate: 45.28, overtime_first_2h_multiplier: 1.4, overtime_after_2h_multiplier: 1.8 }),
  odd_cents: rate({ base_hourly_rate: 41.07 }),
  no_2br: rate({ broken_shift_allowance_2br: null as unknown as number }),
  custom: rate({ broken_shift_allowance: 23.5, broken_shift_allowance_2br: 31.1 }),
};

const ms = (t: string) => Date.parse(t);
function buildFixtures() {
  const isoWeek = ["2026-07-06", "2026-07-12", "2026-12-28", "2026-12-31", "2027-01-01", "2027-01-03", "2027-01-04", "2024-12-30",
    "2025-01-01", "2028-01-02", "2028-02-29", "2020-12-31", "2021-01-03", "2021-01-04"].map((d) => ({ date: d, expected: isoWeekKey(d) }));

  const day = (spans: Array<[string, string]>) => spans.map(([a, b]) => ({ startMs: ms(a), endMs: ms(b) }));
  const brokenCases: Array<[string, Array<{ startMs: number; endMs: number }>]> = [
    ["none", []],
    ["one engagement", day([["2026-07-07T07:00:00+10:00", "2026-07-07T09:00:00+10:00"]])],
    ["a 60-minute gap is not a break", day([["2026-07-07T07:00:00+10:00", "2026-07-07T09:00:00+10:00"], ["2026-07-07T10:00:00+10:00", "2026-07-07T12:00:00+10:00"]])],
    ["a 61-minute gap is", day([["2026-07-07T07:00:00+10:00", "2026-07-07T09:00:00+10:00"], ["2026-07-07T10:01:00+10:00", "2026-07-07T12:00:00+10:00"]])],
    ["two breaks", day([["2026-07-07T06:00:00+10:00", "2026-07-07T08:00:00+10:00"], ["2026-07-07T11:00:00+10:00", "2026-07-07T13:00:00+10:00"], ["2026-07-07T16:00:00+10:00", "2026-07-07T18:00:00+10:00"]])],
    ["unsorted input", day([["2026-07-07T16:00:00+10:00", "2026-07-07T18:00:00+10:00"], ["2026-07-07T06:00:00+10:00", "2026-07-07T08:00:00+10:00"]])],
    ["overlapping engagements", day([["2026-07-07T06:00:00+10:00", "2026-07-07T12:00:00+10:00"], ["2026-07-07T08:00:00+10:00", "2026-07-07T10:00:00+10:00"], ["2026-07-07T13:30:00+10:00", "2026-07-07T15:00:00+10:00"]])],
    ["equal starts", day([["2026-07-07T06:00:00+10:00", "2026-07-07T07:00:00+10:00"], ["2026-07-07T06:00:00+10:00", "2026-07-07T10:00:00+10:00"], ["2026-07-07T11:30:00+10:00", "2026-07-07T12:00:00+10:00"]])],
    ["three breaks still tier 2", day([["2026-07-07T05:00:00+10:00", "2026-07-07T06:00:00+10:00"], ["2026-07-07T08:00:00+10:00", "2026-07-07T09:00:00+10:00"], ["2026-07-07T11:00:00+10:00", "2026-07-07T12:00:00+10:00"], ["2026-07-07T14:00:00+10:00", "2026-07-07T15:00:00+10:00"]])],
  ];
  const brokenTier = brokenCases.map(([name, e]) => ({ name, engagements: e.map((x) => ({ start_ms: x.startMs, end_ms: x.endMs })), expected: computeBrokenShiftTier(e) }));
  const brokenAllowance = Object.entries(RATES).flatMap(([rn, r]) => [0, 1, 2].map((tier) => ({ rate: rn, tier, expected: brokenShiftAllowanceFor(r, tier as 0 | 1 | 2) })));

  const otCases: Array<[string, Record<string, number>, Record<string, { first: number; after: number }>, string, boolean]> = [
    ["2 h over", { "2026-W28": 40 }, {}, "permanent", false],
    ["4 h over", { "2026-W28": 42 }, {}, "permanent", false],
    ["daily overtime already booked", { "2026-W28": 40 }, { "2026-W28": { first: 2, after: 0 } }, "permanent", false],
    ["1 h daily overtime, 42 h", { "2026-W28": 42 }, { "2026-W28": { first: 1, after: 0 } }, "permanent", false],
    ["retiered 44 h", { "2026-W28": 44 }, { "2026-W28": { first: 4, after: 0 } }, "permanent", false],
    ["retiered only 43 h", { "2026-W28": 43 }, { "2026-W28": { first: 5, after: 0 } }, "permanent", false],
    ["never takes daily overtime back", { "2026-W28": 40 }, { "2026-W28": { first: 5, after: 0 } }, "permanent", false],
    ["week by week", { "2026-W28": 40, "2026-W29": 30 }, { "2026-W29": { first: 2, after: 1 } }, "permanent", false],
    ["casual on a permanent row", { "2026-W28": 40 }, {}, "permanent", true],
    ["casual award row", { "2026-W28": 40 }, {}, "casual_row", true],
    ["fractional hours", { "2026-W28": 41.35, "2026-W30": 50.5 }, { "2026-W30": { first: 1.25, after: 3.5 } }, "odd_cents", false],
    ["float noise", { "2026-W28": 38.000000000001 }, {}, "permanent", false],
    ["weeks out of order", { "2026-W53": 45, "2027-W01": 39, "2026-W52": 37 }, { "2027-W01": { first: 0.5, after: 0 } }, "odd_cents", false],
    ["exactly 38", { "2026-W28": 38 }, {}, "permanent", false],
  ];
  const weeklyOt = otCases.map(([name, h, ot, rn, casual]) => ({ name, hours_by_week: h, ot_by_week: ot, rate: rn, is_casual: casual,
    expected: weeklyOvertimeTopUp(h, ot, RATES[rn], casual) }));

  return { rates: RATES, iso_week: isoWeek, broken_tier: brokenTier, broken_allowance: brokenAllowance, weekly_ot: weeklyOt };
}
async function allFixtures() {
  // the server-only scenarios carry their rows and the ids the SQL checks name; the SQL states what each must give
  const serverRuns = buildServerScenarios().map((s) => ({ name: s.name, tz: s.tz, tenant_id: s.tenantId, period_start: s.start,
    period_end: s.end, holidays: s.holidays, tables: s.tables, ids: s.names }));
  return { ...buildFixtures(), runs: await buildRuns(), server_runs: serverRuns };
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

describe("pay run SQL port parity fixtures", () => {
  it("the fixtures embedded in the SQL regression are exactly what the TS code computes", async () => {
    const fixtures = await allFixtures();
    const sql = fs.readFileSync(SQL_FILE, "utf8");
    if (process.env.UPDATE_PAYRUN_FIXTURES === "1") {
      const a = sql.indexOf(BEGIN);
      const b = sql.indexOf(END);
      const list = (xs: unknown[]) => "[\n" + xs.map((x) => JSON.stringify(x)).join(",\n") + "\n]";
      const body = "{\n" + Object.entries(fixtures).map(([k, v]) => `"${k}": ${Array.isArray(v) ? list(v) : JSON.stringify(v)}`).join(",\n") + "\n}";
      fs.writeFileSync(SQL_FILE, sql.slice(0, a + BEGIN.length) + "\n$fx$" + body + "$fx$\n" + sql.slice(b));
    }
    expect(readEmbedded(fs.readFileSync(SQL_FILE, "utf8"))).toEqual(JSON.parse(JSON.stringify(fixtures)));
  });

  it("covers the helpers' edges", () => {
    const f = buildFixtures();
    expect(f.iso_week.find((d) => d.date === "2027-01-01")?.expected).toBe("2026-W53");
    expect(f.broken_tier.map((b) => b.expected)).toContain(2);
    expect(f.broken_tier.find((b) => b.name === "a 60-minute gap is not a break")?.expected).toBe(0);
    expect(f.weekly_ot.some((w) => w.expected.some((x) => x.retiered > 0))).toBe(true);
    expect(f.weekly_ot.some((w) => w.expected.length === 0)).toBe(true);
  });
});
