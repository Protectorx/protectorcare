// @vitest-environment node
// P09: the scheduled-report job (edge function run-scheduled-reports) reads only the builder's own sources; a care
// source runs through report_schedule_rows (as the scheduling manager) and is emailed only to the recipients it
// returns. Deno code is not run here, so this pins the source.
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: vi.fn(), rpc: vi.fn(), auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } } }));
import { DATA_SOURCES } from "@/components/ReportBuilder";

const SRC = readFileSync(join(process.cwd(), "supabase/functions/run-scheduled-reports/index.ts"), "utf8");
const setOf = (name: string) => {
  const m = SRC.match(new RegExp(`const ${name} = new Set\\(\\[([^\\]]*)\\]\\)`));
  return (m?.[1] ?? "").split(",").map((x) => x.trim().replace(/^"|"$/g, "")).filter(Boolean).sort();
};

describe("run-scheduled-reports", () => {
  it("knows exactly the builder's care and business sources", () => {
    expect(setOf("CARE_TABLES")).toEqual(DATA_SOURCES.filter((d) => d.group === "care").map((d) => d.table).sort());
    expect(setOf("BUSINESS_TABLES")).toEqual(DATA_SOURCES.filter((d) => d.group !== "care").map((d) => d.table).sort());
  });

  it("runs a care source through report_schedule_rows and sends only to the recipients it returns", () => {
    const care = SRC.slice(SRC.indexOf("if (CARE_TABLES.has(cfg.table))"), SRC.indexOf("} else if (BUSINESS_TABLES.has(cfg.table))"));
    expect(care).toMatch(/admin\.rpc\("report_schedule_rows", \{ _schedule_id: s\.id as string/);
    expect(care).toMatch(/sendTo = \(\(run as \{ recipients\?: string\[\] \} \| null\)\?\.recipients \?\? \[\]\)/);
    expect(care).not.toMatch(/admin\.from\(/);
    expect(SRC).toMatch(/for \(const to of sendTo\)/);
    expect(SRC).not.toMatch(/for \(const to of recipients\)/);
  });

  it("skips anything that is not one of the builder's sources", () => {
    expect(SRC).toContain("} else if (BUSINESS_TABLES.has(cfg.table)) {");
    expect(SRC).toMatch(/\} else \{\s*results\.push\(\{ schedule: s\.id, skipped: "not_a_report_source" \}\);\s*continue;/);
  });
});
