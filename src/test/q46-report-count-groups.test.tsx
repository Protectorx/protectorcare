// Q46: in the report builder, Group By with Aggregate Count never grouped. Count shows no Column picker, so the
// column stayed empty, and grouping needed one: the report ran as a plain list of the first 100 rows, with no counts.
// The scheduled-report job had the same rule, so a scheduled Count went out as rows too.
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { join } from "node:path";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t-1" } }) }));
const insertMutation = vi.fn(async (..._args: unknown[]) => ({}));
vi.mock("@/lib/migrate-mutation", () => ({ insertMutation: (...args: unknown[]) => insertMutation(...args) }));
// Radix Select does not open in jsdom: a native <select> with the same value / onValueChange contract.
vi.mock("@/components/ui/select", () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="">-</option>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectGroup: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectLabel: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

type Answer = { data?: unknown[] | null; error?: { code: string; message: string } | null; count?: number };
/** The fake data API: every request made, and the answer for a range (from, to). */
const requests: { table: string; select: string; count?: string; range?: [number, number]; orders: string[] }[] = [];
let answer: (from: number, to: number) => Answer = () => ({ data: [], error: null, count: 0 });
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const r = { table, select: "", count: undefined as string | undefined, range: undefined as [number, number] | undefined, orders: [] as string[] };
    requests.push(r);
    const q: Record<string, unknown> = {};
    const op = () => () => q;
    Object.assign(q, {
      select: (cols: string, opts?: { count?: string }) => { r.select = cols; r.count = opts?.count; return q; },
      eq: op(), neq: op(), gt: op(), lt: op(), ilike: op(), is: op(),
      order: (c: string) => { r.orders.push(c); return q; },
      limit: () => q,
      range: (a: number, b: number) => { r.range = [a, b]; return q; },
      then: (res: (v: unknown) => unknown) => Promise.resolve(answer(r.range?.[0] ?? 0, r.range?.[1] ?? 0)).then(res),
    });
    return q;
  };
  return { supabase: { from, rpc: vi.fn(), auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } } };
});

import { DATA_SOURCES, ReportBuilder, type ReportConfig } from "@/components/ReportBuilder";
import { aggregateProblem, aggregateRows, groupedColumns } from "@/lib/report-query";
import {
  BUSINESS_COLUMNS, BUSINESS_READ_LIMIT, aggregate, businessSelect, groupColumns, groupedCutNote,
} from "../../supabase/functions/_shared/report-sources";

const INCIDENTS = DATA_SOURCES.findIndex((d) => d.table === "report_incidents");
const SHIFTS = DATA_SOURCES.findIndex((d) => d.table === "report_shifts");
const CLAIMS = DATA_SOURCES.findIndex((d) => d.table === "report_claims");

/** QA's 151 incidents, in the order the request asks for (by severity): 50 high, then 101 low. */
const incidents = (from: number, to: number) => {
  const all = [...Array(50).fill("high"), ...Array(101).fill("low")].map((severity) => ({ severity }));
  return { data: all.slice(from, to + 1), error: null, count: all.length };
};

beforeEach(() => { requests.length = 0; insertMutation.mockClear(); answer = () => ({ data: [], error: null, count: 0 }); });

const mount = (initialConfig?: Partial<ReportConfig> & { table: string }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const cfg = initialConfig && ({ sourceIdx: 0, selectedCols: [], groupBy: "", aggType: "none", aggColumn: "", filters: [], ...initialConfig } as ReportConfig);
  return render(<QueryClientProvider client={qc}><ReportBuilder initialConfig={cfg} /></QueryClientProvider>);
};
/** The builder's pickers, in screen order: Data Source, Group By, Aggregate, then Column when it is shown. */
const pickers = () => screen.getAllByRole("combobox");
const pick = (i: number, value: string) => fireEvent.change(pickers()[i], { target: { value } });
const reads = (table: string) => requests.filter((r) => r.table === table);

describe("the rules", () => {
  it("group a Count by its group column alone, and Sum or Average only with their column", () => {
    expect(groupedColumns("severity", "count", "")).toEqual(["severity"]);
    expect(groupedColumns("severity", "count", "hours")).toEqual(["severity"]);
    expect(groupedColumns("client", "sum", "hours")).toEqual(["client", "hours"]);
    expect(groupedColumns("client", "avg", "")).toBeNull();
    expect(groupedColumns("", "count", "")).toBeNull();
    expect(groupedColumns("client", "none", "hours")).toBeNull();
  });

  it("count rows without a column", () => {
    expect(aggregateRows([{ g: "a" }, { g: "a" }, { g: "b" }], "g", "count")).toEqual([{ group: "a", count: 2 }, { group: "b", count: 1 }]);
  });

  it("say why a grouped Sum or Average cannot run", () => {
    expect(aggregateProblem("client", "sum", "", ["hours"])).toBe("Choose the column to add up.");
    expect(aggregateProblem("client", "avg", "total", ["hours"])).toBe("Choose the column to average.");
    expect(aggregateProblem("severity", "sum", "", [])).toBe("This data source has no number column to add up or average: use Count.");
    expect(aggregateProblem("client", "sum", "hours", ["hours"])).toBeNull();
    expect(aggregateProblem("severity", "count", "", [])).toBeNull();
    expect(aggregateProblem("", "sum", "", ["hours"])).toBeNull();
  });
});

describe("the report builder", () => {
  it("counts each group: Incidents, Group By Severity, Aggregate Count (QA's steps)", async () => {
    answer = incidents;
    mount();
    pick(0, String(INCIDENTS));
    pick(1, "severity");
    pick(2, "count");
    // Count has no Column picker
    expect(pickers()).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: /Run Report/ }));
    expect(await screen.findByText(/Results — 2 groups/)).toBeInTheDocument();
    expect(screen.getByTestId("report-coverage")).toHaveTextContent("Computed over all 151 matching rows.");
    const rows = screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell").map((c) => c.textContent));
    expect(rows).toEqual([["high", "50"], ["low", "101"]]);
    // only the group column, ordered by it, with the exact count, every matching row
    const r = reads("report_incidents");
    expect(r.length).toBeGreaterThan(0);
    expect(r.every((x) => x.select === "severity" && x.orders.join() === "severity" && x.count === "exact" && x.range?.[1] === 999)).toBe(true);
  });

  it("counts every row of a large report, a page at a time, by the group column alone", async () => {
    const all = [...Array(1200).fill("high"), ...Array(1300).fill("low")].map((severity) => ({ severity }));
    answer = (from, to) => ({ data: all.slice(from, to + 1), error: null, count: all.length });
    mount({ table: "report_incidents", groupBy: "severity", aggType: "count" });
    expect(await screen.findByTestId("report-coverage")).toHaveTextContent("Computed over all 2,500 matching rows.");
    const r = reads("report_incidents");
    expect(r.map((x) => x.range)).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    expect(r.every((x) => x.select === "severity" && x.orders.join() === "severity" && x.count === "exact")).toBe(true);
    const rows = screen.getAllByRole("row").slice(1).map((row) => within(row).getAllByRole("cell").map((c) => c.textContent));
    expect(rows).toEqual([["high", "1200"], ["low", "1300"]]);
  });

  it("counts a saved Count report that carries a column from another source", async () => {
    answer = incidents;
    mount({ table: "report_incidents", groupBy: "severity", aggType: "count", aggColumn: "hours" });
    expect(await screen.findByText(/Results — 2 groups/)).toBeInTheDocument();
    expect(reads("report_incidents").every((x) => x.select === "severity")).toBe(true);
  });

  it("does not run a grouped Sum without its column, and says why", async () => {
    mount({ table: "report_shifts", groupBy: "client", aggType: "sum", aggColumn: "" });
    expect(await screen.findByTestId("report-aggregate-problem")).toHaveTextContent("Choose the column to add up.");
    expect(screen.getByRole("button", { name: /Run Report/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Save$/ })).toBeDisabled();
    await new Promise((r) => setTimeout(r, 50));
    expect(reads("report_shifts")).toHaveLength(0);
  });

  it("points a source with no number column to Count", async () => {
    mount({ table: "report_incidents", groupBy: "severity", aggType: "avg", aggColumn: "" });
    expect(await screen.findByTestId("report-aggregate-problem")).toHaveTextContent(/no number column .* use Count/);
    expect(screen.getByRole("button", { name: /Run Report/ })).toBeDisabled();
  });

  it("does not run a saved Sum whose column is not this source's", async () => {
    // Claims has number columns, but not Hours (a Shifts column left over from before the source changed)
    mount({ table: "report_claims", groupBy: "status", aggType: "sum", aggColumn: "hours" });
    expect(await screen.findByTestId("report-aggregate-problem")).toHaveTextContent("Choose the column to add up.");
    expect(screen.getByRole("button", { name: /Run Report/ })).toBeDisabled();
    await new Promise((r) => setTimeout(r, 50));
    expect(reads("report_claims")).toHaveLength(0);
  });

  it("saves a Count report without the column of the source it came from", async () => {
    // a scheduled business report refuses a column that is not its source's, so a stale one would stop it running
    mount();
    pick(0, String(SHIFTS));
    pick(1, "client");
    pick(2, "sum");
    pick(3, "hours");
    pick(0, String(INCIDENTS));
    pick(1, "severity");
    pick(2, "count");
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    fireEvent.change(await screen.findByPlaceholderText(/Overdue invoices/), { target: { value: "Incidents by severity" } });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(insertMutation).toHaveBeenCalledTimes(1));
    expect((insertMutation.mock.calls[0][1] as { query_config: Record<string, unknown> }).query_config)
      .toMatchObject({ table: "report_incidents", groupBy: "severity", aggType: "count", aggColumn: "" });
  });
});

describe("the scheduled-report job", () => {
  const SRC = readFileSync(join(process.cwd(), "supabase/functions/run-scheduled-reports/index.ts"), "utf8");

  it("groups a Count without a column", () => {
    const cfg = { table: "invoices", groupBy: "status", aggType: "count" as const, aggColumn: "" };
    expect(groupColumns(cfg)).toEqual(["status"]);
    expect(aggregate([{ status: "paid" }, { status: "paid" }, { status: "draft" }], cfg))
      .toEqual([{ group: "paid", count: 2 }, { group: "draft", count: 1 }]);
  });

  it("sums and averages with their column, and leaves rows as they are without one", () => {
    const rows = [{ status: "paid", total: 10 }, { status: "paid", total: 30 }];
    expect(aggregate(rows, { groupBy: "status", aggType: "sum", aggColumn: "total" })).toEqual([{ group: "paid", sum: 40 }]);
    expect(aggregate(rows, { groupBy: "status", aggType: "avg", aggColumn: "total" })).toEqual([{ group: "paid", avg: 20 }]);
    expect(aggregate(rows, { groupBy: "status", aggType: "sum", aggColumn: "" })).toBe(rows);
    expect(aggregate(rows, { groupBy: "none", aggType: "count" })).toBe(rows);
  });

  it("reads the group column even when it was not chosen to show", () => {
    expect(businessSelect({ table: "invoices", selectedCols: ["total"], groupBy: "status", aggType: "count" })).toEqual({ cols: ["total", "status"] });
    expect(businessSelect({ table: "invoices", selectedCols: ["status"], groupBy: "invoice_type", aggType: "sum", aggColumn: "total" }))
      .toEqual({ cols: ["status", "invoice_type", "total"] });
    expect(businessSelect({ table: "invoices", selectedCols: ["total"], groupBy: "status", aggType: "none" })).toEqual({ cols: ["total"] });
  });

  it("runs a Count that carries a column of another source, but never reads a column that is not the table's", () => {
    // saved before the builder cleared the column on a source change: Invoices Sum of Total, then Products Count
    expect(businessSelect({ table: "products", groupBy: "category", aggType: "count", aggColumn: "total" }))
      .toEqual({ cols: BUSINESS_COLUMNS.products });
    expect(businessSelect({ table: "products", groupBy: "category", aggType: "sum", aggColumn: "total" })).toEqual({ problem: "column_not_allowed" });
    expect(businessSelect({ table: "products", groupBy: "supplier_id", aggType: "count" })).toEqual({ problem: "column_not_allowed" });
    expect(businessSelect({ table: "products", groupBy: "supplier_id", aggType: "none" })).toEqual({ problem: "column_not_allowed" });
  });

  it("groups any value, even one named like an object property", () => {
    const rows = ["constructor", "__proto__", "toString", "constructor", "2", "1"].map((category) => ({ category }));
    expect(aggregate(rows, { groupBy: "category", aggType: "count" })).toEqual([
      { group: "constructor", count: 2 }, { group: "__proto__", count: 1 }, { group: "toString", count: 1 },
      { group: "2", count: 1 }, { group: "1", count: 1 },
    ]);
  });

  it("says when grouped figures may not cover every row", () => {
    const cfg = { table: "invoices", groupBy: "status", aggType: "count" as const };
    expect(groupedCutNote(cfg, BUSINESS_READ_LIMIT)).toMatch(/cover only 500 of the matching rows/);
    expect(groupedCutNote(cfg, BUSINESS_READ_LIMIT - 1)).toBeNull();
    expect(groupedCutNote({ table: "invoices", groupBy: "status", aggType: "none" }, BUSINESS_READ_LIMIT)).toBeNull();
  });

  it("agrees with the builder on what a grouped report reads", () => {
    for (const group of ["", "none", "status"]) for (const aggType of ["none", "count", "sum", "avg"] as const) for (const aggColumn of ["", "total"]) {
      const builder = groupedColumns(group === "none" ? "" : group, aggType, aggColumn);
      expect(groupColumns({ groupBy: group, aggType, aggColumn })).toEqual(builder);
    }
  });

  it("uses the shared rules, emails what they give, and notes a cut", () => {
    expect(SRC).toMatch(/import \{\s*aggregate, [^}]*\} from "\.\.\/_shared\/report-sources\.ts"/);
    expect(SRC).not.toMatch(/function aggregate\(/);
    expect(SRC).toMatch(/const out = aggregate\(rows, cfg\);/);
    expect(SRC).toMatch(/const shown = emailRows\(isCare, out\);/);
    expect(SRC).toMatch(/\.eq\("tenant_id", tenantId\)\.limit\(BUSINESS_READ_LIMIT\);/);
    expect(SRC).toMatch(/const cut = isCare \? null : groupedCutNote\(cfg, rows\.length\);/);
    expect(SRC).toMatch(/\$\{table\}\$\{moreNote\}\$\{cutNote\}/);
  });
});
