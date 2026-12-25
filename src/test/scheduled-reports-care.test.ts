// @vitest-environment node
// P09: the scheduled-report job (edge function run-scheduled-reports) runs what staff saved with the schedule, reads
// only the builder's own sources and columns, runs a care source through report_schedule_rows (as the member of staff
// who saved it), emails it only to the recipients that returns, and never puts anyone's care row in an email.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn(), rpc: vi.fn(), auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } } }));
import { DATA_SOURCES } from "@/components/ReportBuilder";
import { BUSINESS_COLUMNS, CARE_TABLES, businessSelect, emailRows, normaliseCfg } from "../../supabase/functions/_shared/report-sources";

const SRC = readFileSync(join(process.cwd(), "supabase/functions/run-scheduled-reports/index.ts"), "utf8");

describe("what the scheduled job may read", () => {
  it("is exactly the builder's sources and columns", () => {
    expect([...CARE_TABLES].sort()).toEqual(DATA_SOURCES.filter((d) => d.group === "care").map((d) => d.table).sort());
    const business = Object.fromEntries(DATA_SOURCES.filter((d) => d.group !== "care").map((d) => [d.table, d.columns.map((c) => c.key)]));
    expect(BUSINESS_COLUMNS).toEqual(business);
  });

  it("refuses anything else in a business report", () => {
    expect(businessSelect({ table: "employees", selectedCols: ["full_name", "bank_bsb"] })).toEqual({ problem: "column_not_allowed" });
    expect(businessSelect({ table: "invoices", selectedCols: ["*,clients(*)"] })).toEqual({ problem: "column_not_allowed" });
    expect(businessSelect({ table: "invoices", selectedCols: ["*"] })).toEqual({ problem: "column_not_allowed" });
    expect(businessSelect({ table: "payslips" })).toEqual({ problem: "not_a_report_source" });
    expect(businessSelect({ table: "invoices", filters: [{ column: "notes", operator: "eq", value: "x" }] })).toEqual({ problem: "filter_not_allowed" });
    expect(businessSelect({ table: "invoices", filters: [{ column: "status", operator: "in", value: "x" }] })).toEqual({ problem: "filter_not_allowed" });
    expect(businessSelect({ table: "invoices", groupBy: "client_id", aggType: "count" })).toEqual({ problem: "column_not_allowed" });
  });

  it("treats Group by None as no grouping (older saves keep running)", () => {
    expect(normaliseCfg({ table: "invoices", groupBy: "none" }).groupBy).toBe("");
    expect(businessSelect({ table: "invoices", groupBy: "none", aggType: "none" })).toEqual({ cols: BUSINESS_COLUMNS.invoices });
    expect(businessSelect({ table: "invoices", groupBy: "status", aggType: "count" })).toEqual({ cols: BUSINESS_COLUMNS.invoices });
  });

  it("reads the builder's columns, never *", () => {
    expect(businessSelect({ table: "invoices", selectedCols: ["status", "total"] })).toEqual({ cols: ["status", "total"] });
    expect(businessSelect({ table: "crm_deals" })).toEqual({ cols: ["title", "stage", "value", "probability", "created_at"] });
  });
});

describe("what goes in the email", () => {
  const rows = [{ client: "Alex Rivers", hours: 2.5 }];
  const totals = [{ group: "Alex Rivers", count: 3 }];
  it("for a care report: nothing but the count, grouped or not (totals can name people)", () => {
    expect(emailRows(true, rows)).toBeNull();
    expect(emailRows(true, totals)).toBeNull();
  });
  it("for a business report: the rows, as before", () => {
    expect(emailRows(false, rows)).toBe(rows);
  });
});

describe("run-scheduled-reports", () => {
  it("asks report_schedule_blocked first, then runs the snapshot saved with the schedule, not the live definition", () => {
    expect(SRC).toMatch(/\.select\("id, tenant_id, report_definition_id, frequency, recipients, run_snapshot"\)/);
    const blocked = SRC.indexOf('admin.rpc("report_schedule_blocked"');
    expect(blocked).toBeGreaterThan(0);
    expect(blocked).toBeLessThan(SRC.indexOf("const snapshot ="));
    expect(SRC).toMatch(/if \(blocked\) \{ results\.push\(\{ schedule: s\.id, skipped: blocked \}\); continue; \}/);
    expect(SRC).toMatch(/const cfg = snapshot\?\.config \? normaliseCfg\(snapshot\.config\) : null;/);
    expect(SRC).toMatch(/const name = snapshot\?\.name \|\| "Report";/);
    expect(SRC).not.toMatch(/query_config|from\("report_definitions"\)/);
  });

  it("reports a schedule whose next run could not be saved, instead of sending it again tomorrow unnoticed", () => {
    expect(SRC).toMatch(/const \{ error: advanceErr \} = await admin\.from\("report_schedules"\)\.update\(/);
    expect(SRC).toMatch(/if \(advanceErr\) \{ results\.push\(/);
  });

  it("runs a care source through report_schedule_rows and sends only to the recipients it returns", () => {
    const care = SRC.slice(SRC.indexOf("if (CARE_TABLES.has(cfg.table))"), SRC.indexOf("} else if (Object.hasOwn(BUSINESS_COLUMNS, cfg.table))"));
    expect(care).toMatch(/admin\.rpc\("report_schedule_rows", \{ _schedule_id: s\.id as string/);
    expect(care).toMatch(/sendTo = \(\(run as \{ recipients\?: string\[\] \} \| null\)\?\.recipients \?\? \[\]\)/);
    expect(care).not.toMatch(/admin\.from\(/);
    expect(SRC).toMatch(/for \(const to of sendTo\)/);
    expect(SRC).not.toMatch(/for \(const to of recipients\)/);
  });

  it("reads a business report only through businessSelect, and skips anything else", () => {
    expect(SRC).toContain("} else if (Object.hasOwn(BUSINESS_COLUMNS, cfg.table)) {");
    // Q48: read a page at a time; a grouped report reads its grouped columns, which businessSelect has checked
    expect(SRC).toMatch(/const sel = businessSelect\(cfg\);\s*if \("problem" in sel\) \{ results\.push\(\{ schedule: s\.id, skipped: sel\.problem \}\); continue; \}\s*\/\/[^\n]*\n\s*const by = groupColumns\(cfg\);\s*const source = cfg\.table;\s*(\/\/[^\n]*\n\s*)*const got = await readBusinessRows\(cfg, \(from, to, withCount\) => \{\s*let q = admin\.from\(source\)\.select\(\(by \?\? sel\.cols\)\.join\(","\)/);
    expect(SRC.match(/admin\.from\(/g)).toHaveLength(4); // the business read, tenants, report_schedules twice
    expect(SRC).toMatch(/\} else \{\s*results\.push\(\{ schedule: s\.id, skipped: "not_a_report_source" \}\);\s*continue;/);
  });

  it("builds the email from emailRows", () => {
    expect(SRC).toMatch(/const shown = emailRows\(isCare, out\);/);
    expect(SRC).toMatch(/This care report has <strong>\$\{count\}<\/strong>/);
    expect(SRC).toMatch(/total = Number\(\(run as \{ total\?: number \} \| null\)\?\.total \?\? rows\.length\);/);
    expect(SRC).toMatch(/shown\.slice\(0, MAX_ROWS_EMAILED\)/);
    expect(SRC).not.toMatch(/out\.slice\(0, MAX_ROWS_EMAILED\)/);
  });
});
