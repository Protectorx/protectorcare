// @vitest-environment node
// Q48: the scheduled-report job read a business report with .limit(500) in no order and emailed what it read as if it
// were everything: grouped figures over an arbitrary 500 rows, "Showing first 100 of N" with N the rows read, and a
// plain-text "N rows" that, for a grouped report, was its number of groups.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUSINESS_MAX_ROWS, BUSINESS_PAGE, MAX_ROWS_EMAILED, aggregate, businessEmailNotes, businessEmailSummary, readBusinessRows,
  type BusinessPage,
} from "../../supabase/functions/_shared/report-sources";
import { REPORT_MAX_ROWS, REPORT_PAGE, REPORT_SHOW_ROWS } from "@/lib/report-query";

const SRC = readFileSync(join(process.cwd(), "supabase/functions/run-scheduled-reports/index.ts"), "utf8");

/** A fake data API over `all`, in the order asked for: every range requested, whether it asked for the count, and
 *  the exact count when asked (or `count`, to stand for a server that gives none or a broken one). */
function api(all: Record<string, unknown>[], opts: { maxRows?: number; failAt?: number; count?: number | null } = {}) {
  const ranges: [number, number][] = [];
  const counted: boolean[] = [];
  const fetchPage = async (from: number, to: number, withCount: boolean): Promise<BusinessPage> => {
    ranges.push([from, to]);
    counted.push(withCount);
    if (opts.failAt === from) return { data: null, error: { message: "boom" }, count: null };
    const end = Math.min(to + 1, from + (opts.maxRows ?? Infinity));
    const count = !withCount ? null : "count" in opts ? (opts.count as number | null) : all.length;
    return { data: all.slice(from, end), error: null, count };
  };
  return { ranges, counted, fetchPage };
}
const invoices = (paid: number, draft: number) =>
  [...Array(draft).fill("draft"), ...Array(paid).fill("paid")].map((status) => ({ status, total: 10 }));
const COUNT = { table: "invoices", groupBy: "status", aggType: "count" as const };

describe("what the job reads for a business report", () => {
  it("reads every matching row of a grouped report, a page at a time", async () => {
    const { ranges, counted, fetchPage } = api(invoices(1500, 1000));
    const got = await readBusinessRows(COUNT, fetchPage);
    expect(ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    // the count with the first page only
    expect(counted).toEqual([true, false, false]);
    if ("error" in got) throw new Error(got.error);
    expect(got).toMatchObject({ total: 2500, read: 2500 });
    expect(aggregate(got.rows, COUNT)).toEqual([{ group: "draft", count: 1000 }, { group: "paid", count: 1500 }]);
  });

  it("stops at the builder's limit and says how many it read of how many", async () => {
    const { ranges, fetchPage } = api(invoices(25_000, 0));
    const got = await readBusinessRows({ ...COUNT, aggType: "sum", aggColumn: "total" }, fetchPage);
    expect(ranges).toHaveLength(BUSINESS_MAX_ROWS / BUSINESS_PAGE);
    expect(ranges.at(-1)).toEqual([BUSINESS_MAX_ROWS - BUSINESS_PAGE, BUSINESS_MAX_ROWS - 1]);
    expect(got).toMatchObject({ total: 25_000, read: BUSINESS_MAX_ROWS });
  });

  it("reads on without a count, and does not pretend to know one", async () => {
    const more = api(invoices(2500, 0), { count: null });
    expect(await readBusinessRows(COUNT, more.fetchPage)).toMatchObject({ total: null, read: 2500 });
    expect(more.ranges).toHaveLength(3);
    const capped = api(invoices(25_000, 0), { count: null });
    expect(await readBusinessRows(COUNT, capped.fetchPage)).toMatchObject({ total: null, read: BUSINESS_MAX_ROWS });
    expect(await readBusinessRows(COUNT, api(invoices(2500, 0), { count: Number.NaN }).fetchPage)).toMatchObject({ total: null, read: 2500 });
    expect(await readBusinessRows({ table: "invoices" }, api(invoices(250, 0), { count: null }).fetchPage)).toMatchObject({ total: null, read: 100 });
  });

  it("uses the report builder's own limits", () => {
    expect([BUSINESS_PAGE, BUSINESS_MAX_ROWS, MAX_ROWS_EMAILED]).toEqual([REPORT_PAGE, REPORT_MAX_ROWS, REPORT_SHOW_ROWS]);
  });

  it("does not claim every row when the server returns short pages", async () => {
    const { ranges, fetchPage } = api(invoices(2500, 0), { maxRows: 500 });
    const got = await readBusinessRows(COUNT, fetchPage);
    expect(ranges).toEqual([[0, 999]]);
    expect(got).toMatchObject({ total: 2500, read: 500 });
  });

  it("reads only the rows a plain report's email shows, with the exact count", async () => {
    const { ranges, fetchPage } = api(invoices(250, 0));
    const got = await readBusinessRows({ table: "invoices" }, fetchPage);
    expect(ranges).toEqual([[0, MAX_ROWS_EMAILED - 1]]);
    expect(got).toMatchObject({ total: 250, read: 100 });
  });

  it("reports a failed page", async () => {
    expect(await readBusinessRows(COUNT, api(invoices(2500, 0), { failAt: 1000 }).fetchPage)).toEqual({ error: "boom" });
    expect(await readBusinessRows({ table: "invoices" }, api(invoices(250, 0), { failAt: 0 }).fetchPage)).toEqual({ error: "boom" });
  });
});

describe("what the email says it covers", () => {
  const app = "QA Care Co";
  it("a grouped report: over all matching rows, or over how many of how many", () => {
    expect(businessEmailNotes({ grouped: true, read: 2500, total: 2500, shown: 2, app })).toEqual(["Computed over all 2,500 matching rows."]);
    expect(businessEmailNotes({ grouped: true, read: 20_000, total: 25_000, shown: 2, app })).toEqual([
      "These figures are computed over the first 20,000 of 25,000 matching rows, so the last groups may be missing or incomplete: add filters to the report to cover them all.",
    ]);
    expect(businessEmailNotes({ grouped: true, read: 1, total: 1, shown: 1, app })).toEqual(["Computed over all 1 matching row."]);
    expect(businessEmailNotes({ grouped: true, read: 1000, total: null, shown: 2, app }))
      .toEqual(["These figures are computed over the 1,000 rows read. The number of matching rows was not available, so there may be more."]);
    expect(businessEmailNotes({ grouped: true, read: 3000, total: 3000, shown: 150, app })).toEqual([
      "Showing the first 100 of 150 groups: open QA Care Co to see them all.",
      "Computed over all 3,000 matching rows.",
    ]);
  });

  it("a plain report: the true number of matching rows when it shows fewer", () => {
    expect(businessEmailNotes({ grouped: false, read: 100, total: 250, shown: 100, app }))
      .toEqual(["Showing the first 100 of 250 matching rows: open QA Care Co for the full export."]);
    expect(businessEmailNotes({ grouped: false, read: 40, total: 40, shown: 40, app })).toEqual([]);
    expect(businessEmailNotes({ grouped: false, read: 100, total: null, shown: 100, app }))
      .toEqual(["Showing the first 100 rows. The number of matching rows was not available, so there may be more: open QA Care Co for the full export."]);
    expect(businessEmailNotes({ grouped: false, read: 40, total: null, shown: 40, app })).toEqual([]);
  });

  it("nothing more when no rows matched (the email says so already)", () => {
    expect(businessEmailNotes({ grouped: true, read: 0, total: 0, shown: 0, app })).toEqual([]);
    expect(businessEmailNotes({ grouped: false, read: 0, total: 0, shown: 0, app })).toEqual([]);
  });

  it("the plain-text summary: matching rows, and a grouped report's groups", () => {
    expect(businessEmailSummary({ grouped: true, read: 2500, total: 2500, groups: 2 })).toBe("2 groups over 2,500 matching rows");
    expect(businessEmailSummary({ grouped: true, read: 20_000, total: 25_000, groups: 2 })).toBe("2 groups over the first 20,000 of 25,000 matching rows");
    expect(businessEmailSummary({ grouped: true, read: 1000, total: null, groups: 3 })).toBe("3 groups over 1,000 rows read");
    expect(businessEmailSummary({ grouped: true, read: 0, total: 0, groups: 0 })).toBe("0 matching rows");
    expect(businessEmailSummary({ grouped: false, read: 1, total: 1, groups: 1 })).toBe("1 matching row");
    expect(businessEmailSummary({ grouped: false, read: 100, total: 250, groups: 100 })).toBe("250 matching rows");
  });
});

describe("run-scheduled-reports", () => {
  const business = SRC.slice(SRC.indexOf("} else if (Object.hasOwn(BUSINESS_COLUMNS, cfg.table)) {"), SRC.indexOf('skipped: "not_a_report_source"'));

  it("reads a business report through readBusinessRows: the grouped columns ordered, or the chosen ones, with the count", () => {
    expect(business).toMatch(/const by = groupColumns\(cfg\);/);
    expect(business).toMatch(/const got = await readBusinessRows\(cfg, \(from, to, withCount\) => \{/);
    expect(business).toMatch(/\.select\(\(by \?\? sel\.cols\)\.join\(","\), withCount \? \{ count: "exact" \} : undefined\)\.eq\("tenant_id", tenantId\)/);
    // the filters and the soft-delete rule, on every page
    expect(business).toMatch(/for \(const f of cfg\.filters \?\? \[\]\) \{\s*if \(!f\.value\) continue;\s*if \(f\.operator === "eq"\) q = q\.eq\(f\.column, f\.value\);/);
    expect(business).toMatch(/if \(SOFT_DELETE_TABLES\.has\(source\)\) q = q\.is\("deleted_at", null\);/);
    expect(business).toMatch(/for \(const c of by \?\? \[\]\) q = q\.order\(c\);/);
    expect(business).toMatch(/return q\.range\(from, to\)/);
    expect(business).not.toMatch(/\.limit\(/);
    expect(business).toMatch(/rows = got\.rows;\s+total = got\.total;\s+read = got\.read;/);
  });

  it("puts what it covers in the email, for a business report only", () => {
    expect(SRC).toMatch(/const notes = shown \? businessEmailNotes\(\{ grouped, read, total, shown: shown\.length, app: tenantName \}\) : \[\];/);
    expect(SRC).toMatch(/const moreNote = notes\.map\(\(t\) => `<p style="color:#666">\$\{esc\(t\)\}<\/p>`\)\.join\(""\);/);
    expect(SRC).toMatch(/\$\{table\}\$\{moreNote\}`;/);
    expect(SRC).toMatch(/const summary = shown \? businessEmailSummary\(\{ grouped, read, total, groups: out\.length \}\) : `\$\{count\} \$\{count === 1 \? "row" : "rows"\}`;/);
    expect(SRC).toMatch(/text: `Your scheduled report "\$\{name\}" \(\$\{today\}\): \$\{summary\}\./);
  });
});
