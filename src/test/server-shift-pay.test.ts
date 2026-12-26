// @vitest-environment node
/**
 * Worker pay is calculated on the server (20260929050000_payroll_lock_server_pay). These guards keep
 * the browser from drifting back into pricing or writing pay, and from inventing a rate:
 *   - no client code writes shift_pay (the DB also refuses it for workers: staff_write_* policies),
 *   - no $30/h (or any) flat fallback rate in the payroll run or the attendance automation,
 *   - unpriced hours are carried as pay_needs_review (which the DB refuses to approve).
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(__dirname, "../..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    const rel = path.join(dir, e.name);
    if (e.isDirectory()) walk(rel, out);
    else if (/\.(ts|tsx)$/.test(e.name) && !rel.includes(`${path.sep}test${path.sep}`) && !rel.endsWith("types.ts")) out.push(rel);
  }
  return out;
}

describe("server-side worker pay", () => {
  it("no client code inserts, updates or upserts shift_pay", () => {
    const offenders = walk("src").filter((f) => {
      const src = read(f);
      return /(insertMutation|updateMutation|migrateMutation)\(\s*["']shift_pay["']/.test(src)
        || /from\(\s*["']shift_pay["']\s*\)\s*\.\s*(insert|update|upsert|delete)\b/.test(src);
    });
    expect(offenders).toEqual([]);
  });

  it("the completion wizard no longer prices pay in the browser", () => {
    const src = read("src/components/compliance/ShiftCompletionWizard.tsx");
    expect(src).not.toMatch(/calculateShiftSchadsPayForEmployee/);
    expect(src).not.toMatch(/\|\|\s*30\b/);
  });

  it("payroll runs have no flat fallback rate", () => {
    const engine = read("src/lib/payroll-engine.ts");
    expect(engine).not.toMatch(/defaultHourlyRate/);
    expect(engine).not.toMatch(/flat_rate/);
    expect(engine).toMatch(/pay_needs_review/);
    const auto = read("src/lib/automations/attendance-payroll.ts");
    expect(auto).not.toMatch(/hourlyRate/);
    // the automation has the server work out and save the run (SEC7 part d), the same path as Payroll → Generate
    expect(auto).toMatch(/generatePayrollRunOnServer/);
    expect(read("src/lib/automation-registrations.ts")).not.toMatch(/hourly_rate \|\| 30/);
  });

  it("the approval guard and the engine agree on the needs-review key", () => {
    const sql = read("supabase/migrations/20260929050000_payroll_lock_server_pay.sql");
    expect(sql).toMatch(/breakdown_json->'pay_needs_review'/);
    expect(read("src/lib/payroll-engine.ts")).toMatch(/pay_needs_review: payNeedsReview/);
  });
});
