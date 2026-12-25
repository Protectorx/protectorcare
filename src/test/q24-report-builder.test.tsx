// Q24: the report builder said "No results found" for every failed query, offered operators a column type cannot take
// (Contains on a number), and computed Sum / Count / Avg over at most 100 fetched rows, silently.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t-1" } }) }));

type Answer = { data?: unknown[] | null; error?: { code: string; message: string } | null; count?: number };
/** The fake data API: every request made, and the answer for a range (from, to). */
const requests: { table: string; select: string; count?: string; range?: [number, number]; orders: string[]; ops: string[] }[] = [];
let answer: (from: number, to: number) => Answer = () => ({ data: [], error: null, count: 0 });
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const r = { table, select: "", count: undefined as string | undefined, range: undefined as [number, number] | undefined, orders: [] as string[], ops: [] as string[] };
    requests.push(r);
    const q: Record<string, unknown> = {};
    const op = (name: string) => (c: string, v: unknown) => { r.ops.push(`${name}:${c}:${String(v)}`); return q; };
    Object.assign(q, {
      select: (cols: string, opts?: { count?: string }) => { r.select = cols; r.count = opts?.count; return q; },
      eq: op("eq"), neq: op("neq"), gt: op("gt"), lt: op("lt"), ilike: op("ilike"), is: op("is"),
      order: (c: string) => { r.orders.push(c); return q; },
      limit: () => q,
      range: (a: number, b: number) => { r.range = [a, b]; return q; },
      then: (res: (v: unknown) => unknown) => Promise.resolve(answer(r.range?.[0] ?? 0, r.range?.[1] ?? 0)).then(res),
    });
    return q;
  };
  return { supabase: { from, rpc: vi.fn(), auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } } };
});

import { ReportBuilder, type ReportConfig } from "@/components/ReportBuilder";
import {
  OPERATORS, REPORT_MAX_ROWS, aggregateRows, describeReportError, filterProblem, operatorAllowed,
} from "@/lib/report-query";

beforeEach(() => { requests.length = 0; answer = () => ({ data: [], error: null, count: 0 }); });

const run = (cfg: Partial<ReportConfig> & { table: string }) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><ReportBuilder initialConfig={{
    sourceIdx: 0, selectedCols: [], groupBy: "", aggType: "none", aggColumn: "", filters: [], ...cfg,
  } as ReportConfig} /></QueryClientProvider>);
};

/** n shifts: client "C0".."C4" in turn, 1.5 hours each. */
const shifts = (from: number, to: number, total: number) =>
  Array.from({ length: Math.max(0, Math.min(to, total - 1) - from + 1) }, (_, i) => ({ client: `C${(from + i) % 5}`, hours: 1.5 }));

describe("the rules", () => {
  it("offer Contains for text only", () => {
    expect(OPERATORS.number.map((o) => o.value)).not.toContain("ilike");
    expect(OPERATORS.date.map((o) => o.value)).not.toContain("ilike");
    expect(operatorAllowed("text", "ilike")).toBe(true);
    expect(operatorAllowed("number", "ilike")).toBe(false);
  });

  it("say why a filter cannot run", () => {
    expect(filterProblem("number", "Age", { column: "age", operator: "ilike", value: "3" })).toMatch(/^Age is a number column: use Equals, Not Equal, Greater, Less\.$/);
    expect(filterProblem("number", "Age", { column: "age", operator: "gt", value: "three" })).toMatch(/enter a number/);
    expect(filterProblem("date", "Date", { column: "shift_date", operator: "lt", value: "25/12/2026" })).toMatch(/YYYY-MM-DD/);
    expect(filterProblem("date", "Date", { column: "shift_date", operator: "lt", value: "2026-12-25" })).toBeNull();
    expect(filterProblem("number", "Age", { column: "age", operator: "gt", value: "" })).toBeNull();
    expect(filterProblem("text", "Name", { column: "name", operator: "ilike", value: "ann" })).toBeNull();
  });

  it("put a failed query in words", () => {
    expect(describeReportError({ code: "42883", message: "operator does not exist: integer ~~* unknown" })).toMatch(/^A filter does not apply to its column's type/);
    expect(describeReportError({ code: "22P02", message: "invalid input syntax for type integer" })).toMatch(/^A filter value does not fit its column/);
    expect(describeReportError({ code: "42703", message: "column x does not exist" })).toMatch(/^This data source has no such column/);
    expect(describeReportError({ code: "XX000", message: "boom" })).toBe("The report could not be run: boom");
  });

  it("count, sum and average each group", () => {
    const rows = [{ g: "a", v: 1 }, { g: "a", v: 2 }, { g: "b", v: 4 }];
    expect(aggregateRows(rows, "g", "count", "v")).toEqual([{ group: "a", count: 2 }, { group: "b", count: 1 }]);
    expect(aggregateRows(rows, "g", "sum", "v")).toEqual([{ group: "a", sum: 3 }, { group: "b", sum: 4 }]);
    expect(aggregateRows(rows, "g", "avg", "v")).toEqual([{ group: "a", avg: 1.5 }, { group: "b", avg: 4 }]);
  });
});

describe("the report builder", () => {
  it("shows why a query failed instead of 'No results found'", async () => {
    answer = () => ({ data: null, error: { code: "42883", message: "operator does not exist: integer ~~* unknown" } });
    run({ table: "report_shifts", selectedCols: ["client", "hours"] });
    expect(await screen.findByTestId("report-error")).toHaveTextContent(/A filter does not apply to its column's type \(operator does not exist/);
    expect(screen.queryByText(/No results found/)).toBeNull();
  });

  it("runs no query with Contains on a number, and says why", async () => {
    run({ table: "report_clients", filters: [{ column: "age", operator: "ilike", value: "3" }] });
    expect(await screen.findByTestId("report-filter-problem")).toHaveTextContent(/Age is a number column/);
    expect(screen.getByRole("button", { name: /Run Report/ })).toBeDisabled();
    await new Promise((r) => setTimeout(r, 50));
    expect(requests.filter((r) => r.table === "report_clients")).toHaveLength(0);
  });

  it("computes grouped figures over every matching row, a page at a time", async () => {
    answer = (from, to) => ({ data: shifts(from, to, 2500), error: null, count: 2500 });
    run({ table: "report_shifts", groupBy: "client", aggType: "sum", aggColumn: "hours" });
    expect(await screen.findByTestId("report-coverage")).toHaveTextContent("Computed over all 2,500 matching rows.");
    const reads = requests.filter((r) => r.table === "report_shifts");
    expect(reads.map((r) => r.range)).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
    // only the two columns it needs, ordered by them, with the exact count
    expect(reads.every((r) => r.select === "client,hours" && r.count === "exact" && r.orders.join() === "client,hours")).toBe(true);
    // 2,500 shifts over 5 clients: 500 each, 750 hours each (the first 100 alone would give 30)
    expect(screen.getAllByText("750")).toHaveLength(5);
  });

  it("says where a very large grouped report was cut", async () => {
    answer = (from, to) => ({ data: shifts(from, to, 25_000), error: null, count: 25_000 });
    run({ table: "report_shifts", groupBy: "client", aggType: "count", aggColumn: "hours" });
    expect(await screen.findByTestId("report-coverage", {}, { timeout: 10_000 }))
      .toHaveTextContent(`Computed over the first ${REPORT_MAX_ROWS.toLocaleString("en-AU")} of 25,000 matching rows`);
    expect(requests.filter((r) => r.table === "report_shifts")).toHaveLength(REPORT_MAX_ROWS / 1000);
  }, 20_000);

  it("says a plain report shows only the first 100 rows", async () => {
    answer = (from, to) => ({ data: shifts(from, to, 250), error: null, count: 250 });
    run({ table: "report_shifts", selectedCols: ["client", "hours"] });
    expect(await screen.findByTestId("report-coverage")).toHaveTextContent("Showing the first 100 of 250 matching rows.");
    expect(requests.filter((r) => r.table === "report_shifts").map((r) => r.range)).toEqual([[0, 99]]);
  });

  it("treats Group By None as no grouping", async () => {
    answer = (from, to) => ({ data: shifts(from, to, 3), error: null, count: 3 });
    run({ table: "report_shifts", selectedCols: ["client", "hours"], groupBy: "none", aggType: "sum", aggColumn: "hours" });
    expect(await screen.findByText(/Results — 3 rows/)).toBeInTheDocument();
  });

  it("reads the Helpdesk's tickets, not the legacy table, and no free text", async () => {
    answer = () => ({ data: [{ ticket_no: 7, status: "open" }], error: null, count: 1 });
    run({ table: "helpdesk_tickets" });
    await waitFor(() => expect(requests.some((r) => r.table === "helpdesk_tickets")).toBe(true));
    const sel = requests.find((r) => r.table === "helpdesk_tickets")!.select.split(",");
    expect(sel).toContain("ticket_no");
    expect(sel).not.toContain("subject");
    expect(sel).not.toContain("description");
    expect(requests.some((r) => r.table === "tickets")).toBe(false);
  });
});
