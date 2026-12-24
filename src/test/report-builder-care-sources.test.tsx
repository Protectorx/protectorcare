// P09: the report builder offers the care sources (staff-only views, 20261223182200), reads them by view name, keeps
// old saved reports pointing at their source, and lists only columns the views actually have.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t-1" } }) }));

const calls: { table: string; select: string; eqs: [string, unknown][] }[] = [];
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const call = { table, select: "", eqs: [] as [string, unknown][] };
    calls.push(call);
    const q: Record<string, unknown> = {};
    const chain = () => q;
    Object.assign(q, {
      select: (cols: string) => { call.select = cols; return q; },
      eq: (c: string, v: unknown) => { call.eqs.push([c, v]); return q; },
      neq: chain, gt: chain, lt: chain, ilike: chain, is: chain, limit: chain, order: chain,
      then: (res: (v: unknown) => unknown) => Promise.resolve({ data: [{ client: "Alex Rivers", hours: 2.5 }], error: null }).then(res),
    });
    return q;
  };
  return { supabase: { from, rpc: vi.fn(), auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }), getUser: async () => ({ data: { user: null } }), getSession: async () => ({ data: { session: null } }) } } };
});

import { ReportBuilder, CARE_SOURCES, isCareTable, sourceIndexFor, type ReportConfig } from "@/components/ReportBuilder";

beforeEach(() => { calls.length = 0; });

const MIGRATION = readFileSync(join(process.cwd(), "supabase/migrations/20261223182200_report_care_sources.sql"), "utf8");

/** The output column names of `create or replace view public.<v>` in the migration (its first select list). */
function viewColumns(view: string): string[] {
  const start = MIGRATION.indexOf(`create or replace view public.${view} `);
  const list = MIGRATION.slice(MIGRATION.indexOf("\nselect ", start) + 8, MIGRATION.indexOf("\n  from public.", start));
  const items: string[] = [];
  let depth = 0, cur = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (ch === "," && depth === 0) { items.push(cur); cur = ""; } else cur += ch;
  }
  items.push(cur);
  return items.map((i) => i.replace(/\s+/g, " ").trim())
    .map((i) => (/ as [a-z_]+$/.test(i) ? i.slice(i.lastIndexOf(" as ") + 4) : i.slice(i.lastIndexOf(".") + 1)))
    .filter((c) => c !== "tenant_id");
}

describe("care sources", () => {
  it("are the six views, and list exactly the views' columns", () => {
    expect(CARE_SOURCES.map((s) => s.table)).toEqual(
      ["report_clients", "report_shifts", "report_claims", "report_incidents", "report_budgets", "report_workers"]);
    for (const s of CARE_SOURCES) expect([s.table, s.columns.map((c) => c.key)]).toEqual([s.table, viewColumns(s.table)]);
  });

  it("know a care table from a business one", () => {
    expect(isCareTable("report_claims")).toBe(true);
    expect(isCareTable("invoices")).toBe(false);
    expect(isCareTable(undefined)).toBe(false);
  });

  it("keep a saved report on its source: by table, else by the old index", () => {
    expect(sourceIndexFor({ table: "report_shifts", sourceIdx: 0 })).toBe(sourceIndexFor({ sourceIdx: 9 }));
    expect(sourceIndexFor({ sourceIdx: 0 })).toBe(0);
    expect(sourceIndexFor({ sourceIdx: 99 })).toBe(0);
  });

  it("run against the view for the caller's organisation, and say what they leave out", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const cfg: ReportConfig & { table: string } = { table: "report_shifts", sourceIdx: 0, selectedCols: ["client", "hours"], groupBy: "", aggType: "none", aggColumn: "", filters: [] };
    render(<QueryClientProvider client={qc}><ReportBuilder initialConfig={cfg} /></QueryClientProvider>);
    await waitFor(() => expect(calls.some((c) => c.table === "report_shifts")).toBe(true));
    const call = calls.find((c) => c.table === "report_shifts")!;
    expect(call.select).toBe("client,hours");
    expect(call.eqs).toContainEqual(["tenant_id", "t-1"]);
    expect(screen.getByTestId("care-source-note")).toHaveTextContent(/only managers and administrators/);
  });
});
