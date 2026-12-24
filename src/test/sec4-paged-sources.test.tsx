// SEC4: exports, the QFR and timesheet invoicing read past the data API's 1,000-row cap, a page at a time; an export
// stops at its limit and says so; a list over its limit says so.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

type Row = Record<string, unknown>;
/** Tables of rows behind a fake data API that filters, orders and pages as PostgREST does, at most 1,000 rows a request. */
const tables: Record<string, Row[]> = {};
/** Each request made, by table: the filters' summary and the rows returned. */
const requests: Record<string, Array<{ gt?: unknown; inCount?: number; write?: "insert" | "update"; returned: number }>> = {};
/** Run before each request is answered (to write rows between pages). */
let beforeAnswer: ((table: string) => void) | null = null;
/** Tables whose reads the fake refuses, with this error. */
const failing: Record<string, { message: string; code?: string }> = {};
function builder(table: string) {
  let from = 0, to = Number.MAX_SAFE_INTEGER;
  const filters: Array<(r: Row) => boolean> = [];
  const orders: Array<[string, boolean]> = [];
  const seen: { gt?: unknown; inCount?: number; write?: "insert" | "update" } = {};
  let inserting: Row | null = null;
  let patch: Row | null = null;
  let single = false;
  const q: Record<string, unknown> = {};
  const chain = () => q;
  Object.assign(q, {
    select: chain, neq: chain, gte: chain, lte: chain, is: chain,
    insert: (row: Row) => { inserting = row; seen.write = "insert"; return q; },
    update: (p: Row) => { patch = p; seen.write = "update"; return q; },
    single: () => { single = true; return q; },
    // a filter on a column the fixture rows do not have passes them all
    eq: (c: string, v: unknown) => { filters.push((r) => !(c in r) || r[c] === v); return q; },
    in: (c: string, vs: unknown[]) => { seen.inCount = vs.length; filters.push((r) => vs.includes(r[c])); return q; },
    gt: (c: string, v: unknown) => { seen.gt = v; filters.push((r) => String(r[c]) > String(v)); return q; },
    order: (c: string, o?: { ascending?: boolean }) => { orders.push([c, o?.ascending !== false]); return q; },
    limit: (n: number) => { to = from + n - 1; return q; },
    range: (a: number, b: number) => { from = a; to = b; return q; },
    then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => {
      beforeAnswer?.(table);
      if (inserting) {
        // as idx_invoices_source_dedup: one live invoice per source row
        const ins = inserting;
        if (table === "invoices" && (tables.invoices ?? []).some((i) => i.source_type === ins.source_type && i.source_id === ins.source_id)) {
          (requests[table] ??= []).push({ ...seen, returned: 0 });
          return Promise.resolve({ data: null, error: { message: "duplicate key value violates unique constraint \"idx_invoices_source_dedup\"", code: "23505" } }).then(res, rej);
        }
        const row = { id: `${table}-${(tables[table] ?? []).length + 1}`, ...inserting };
        (tables[table] ??= []).push(row);
        (requests[table] ??= []).push({ ...seen, returned: 1 });
        return Promise.resolve({ data: single ? row : [row], error: null }).then(res, rej);
      }
      if (patch) {
        const hit = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
        for (const r of hit) Object.assign(r, patch);
        (requests[table] ??= []).push({ ...seen, returned: hit.length });
        return Promise.resolve({ data: hit.map((r) => ({ id: r.id })), error: null }).then(res, rej);
      }
      if (failing[table]) return Promise.resolve({ data: null, error: failing[table] }).then(res, rej);
      const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r))).sort((x, y) => {
        for (const [c, asc] of orders) {
          const [a, b] = [String(x[c] ?? ""), String(y[c] ?? "")];
          if (a !== b) return (a < b ? -1 : 1) * (asc ? 1 : -1);
        }
        return 0;
      });
      const out = rows.slice(from, Math.max(from, Math.min(to + 1, from + 1000)));
      (requests[table] ??= []).push({ ...seen, returned: out.length });
      return Promise.resolve({ data: out, error: null }).then(res, rej);
    },
  });
  return q;
}
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { from: (t: string) => builder(t), rpc: vi.fn(), auth: { onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) } },
}));
vi.mock("@/integrations/supabase/db", () => ({ dbUntyped: { from: (t: string) => builder(t) }, dbRpc: vi.fn() }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t-1" }, user: { id: "u-1" }, hasRole: () => true }) }));
vi.mock("@/components/ModuleHeader", () => ({
  ModuleHeader: ({ title, actions }: { title: string; actions?: React.ReactNode }) => <div><h1>{title}</h1>{actions}</div>,
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));
// the budget page's plan upload loads pdf.js's worker by address, as other tests stub it
vi.mock("pdfjs-dist/build/pdf.worker.mjs?url", () => ({ default: "worker.js" }));
vi.mock("@/lib/workflow-trigger", () => ({ triggerWorkflow: vi.fn() }));

import type React from "react";
import { MemoryRouter } from "react-router-dom";
import { EXCHANGE_MODULES, exportData } from "@/lib/data-exchange";
import { EXPORT_MAX_ROWS, LIST_MAX_ROWS } from "@/lib/paged-query";
import { QfrReportTab } from "@/components/client-management/QfrReportTab";
import { ENTRIES_PER_RUN, generateInvoicesFromTimesheets } from "@/lib/automations/timesheets-finance";
import { dbRpc } from "@/integrations/supabase/db";
import Timesheets from "@/pages/Timesheets";
import BudgetReports from "@/components/BudgetReports";

// Radix's select measures itself; jsdom has no ResizeObserver.
if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
}

let invoiceNo = 0;
beforeEach(() => {
  for (const k of Object.keys(tables)) delete tables[k];
  for (const k of Object.keys(requests)) delete requests[k];
  beforeAnswer = null;
  for (const k of Object.keys(failing)) delete failing[k];
  invoiceNo = 0;
  vi.mocked(dbRpc).mockImplementation((async () => ({ data: `TS-${++invoiceNo}`, error: null })) as never);
});

const show = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<MemoryRouter><QueryClientProvider client={qc}>{ui}</QueryClientProvider></MemoryRouter>);
};
const ids = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(5, "0")}`);

const clientsModule = EXCHANGE_MODULES.find((m) => m.table === "clients")!;

describe("exports", () => {
  it("hold every row past the first 1,000", async () => {
    tables.clients = ids("c", 2500).map((id) => ({ id, name: `Client ${id}` }));
    const out = await exportData(clientsModule, "t-1", "csv");
    expect([out.rows, out.truncated]).toEqual([2500, false]);
    expect(out.content.split("\n").length).toBe(2501); // header + rows
    expect(requests.clients.length).toBeGreaterThan(2);
  });

  it("read no row twice when rows are written between pages (by id, not by position)", async () => {
    tables.clients = ids("c", 2500).map((id) => ({ id, name: id }));
    // after the first page, a client is added that sorts before all of them
    beforeAnswer = (t) => { if (t === "clients" && requests.clients?.length === 1) tables.clients.unshift({ id: "a-new", name: "new" }); };
    const out = await exportData(clientsModule, "t-1", "json");
    const got = (JSON.parse(out.content) as Row[]).map((r) => r.name); // the export's columns (no id): name is unique
    expect(new Set(got).size).toBe(got.length);
    expect(got).toHaveLength(2500);
  });

  it("stop at the export limit and say so", async () => {
    tables.clients = ids("c", EXPORT_MAX_ROWS + 50).map((id) => ({ id, name: `Client ${id}` }));
    const out = await exportData(clientsModule, "t-1", "json");
    expect([out.rows, out.truncated]).toEqual([EXPORT_MAX_ROWS, true]);
    expect(JSON.parse(out.content)).toHaveLength(EXPORT_MAX_ROWS);
  });
});

describe("the QFR", () => {
  it("sums every claim of the quarter, not the first 1,000", async () => {
    tables.aged_care_claims = ids("a", 2500).map((id) => ({ id, total: 10 }));
    show(<QfrReportTab />);
    // 2,500 claims of $10: $25,000 (the first 1,000 alone would be $10,000)
    await waitFor(() => expect(screen.getAllByText("$25,000").length).toBeGreaterThan(0));
    expect(screen.queryByText("$10,000")).toBeNull();
  });
});

describe("budget reports", () => {
  it("say the ledger could not be read, rather than draw a burn-down with nothing spent", async () => {
    tables.funding_buckets = [{
      id: "b1", tenant_id: "t-1", is_active: true, client_id: "c1", care_plan_id: null, category_name: "Core Supports",
      category_code: "01", allocated_amount: 10000, spent_amount: 4000, committed_amount: 1000, clients: { name: "Client One" },
    }];
    failing.budget_ledger = { message: "More than 50,000 rows: contact support." };
    show(<BudgetReports />);
    expect(await screen.findByTestId("ledger-error", {}, { timeout: 10_000 })).toHaveTextContent(/Could not load the budget ledger: More than 50,000 rows/);
  }, 30_000);
});

describe("timesheet invoicing", () => {
  it("reads a run's thousands of entries in batches, every one of them", async () => {
    tables.timesheets = ids("t", 2500).map((id) => ({ id, hours: 1, is_billable: true, invoiced: true }));
    const res = await generateInvoicesFromTimesheets("t-1", "u-1", ids("t", 2500), 90);
    // the run's 2,000 were all read (each already invoiced, so none is billed again); 500 wait for the next run
    expect([res.skippedAlreadyInvoiced, res.remaining]).toEqual([ENTRIES_PER_RUN, 2500 - ENTRIES_PER_RUN]);
    const reads = requests.timesheets;
    expect(reads.every((r) => (r.inCount ?? 0) <= 200 && r.returned <= 200)).toBe(true);
    expect(reads.length).toBe(ENTRIES_PER_RUN / 200);
  });

  it("bills a project's long backlog one invoice of at most 200 entries a run, each marked in one request", async () => {
    tables.timesheets = ids("t", 450).map((id) => ({ id, project_id: "p1", hours: 1, is_billable: true, invoiced: false }));
    const openIds = () => tables.timesheets.filter((t) => !t.invoiced).map((t) => String(t.id));
    const runs = [];
    for (let i = 0; i < 3; i++) runs.push(await generateInvoicesFromTimesheets("t-1", "u-1", openIds(), 100));
    expect(runs.map((r) => [r.created.length, r.failed.length, r.remaining])).toEqual([[1, 0, 250], [1, 0, 50], [1, 0, 0]]);
    expect(runs.map((r) => [r.created[0].projectName, r.created[0].hours, r.created[0].total])).toEqual([
      ["Time without a project", 200, 20000],
      ["Time without a project", 200, 20000],
      ["Time without a project", 50, 5000],
    ]);
    // every entry billed once, and marked
    expect(tables.timesheets.every((t) => t.invoiced === true)).toBe(true);
    expect(tables.invoices.reduce((s, i) => s + Number(i.total), 0)).toBe(45000);
    // each invoice keyed to the project's first open entry at the time
    expect(tables.invoices.map((i) => i.source_id)).toEqual(["t00000", "t00200", "t00400"]);
    // the marks: one request per invoice, at most 200 ids each
    const marks = requests.timesheets.filter((r) => r.write === "update");
    expect(marks.map((m) => m.inCount)).toEqual([200, 200, 50]);
  });

  it("does not bill entries again whose invoice exists but whose marking failed (de-duplicated by first entry)", async () => {
    // an earlier run created the invoice for t00000..t00199 and then failed to mark them
    tables.timesheets = ids("t", 450).map((id) => ({ id, project_id: "p1", hours: 1, is_billable: true, invoiced: false }));
    tables.invoices = [{ id: "inv-0", source_type: "timesheet", source_id: "t00000", total: 20000 }];
    const res = await generateInvoicesFromTimesheets("t-1", "u-1", ids("t", 450), 100);
    expect(res.created).toEqual([]);
    expect(res.failed[0].error).toMatch(/idx_invoices_source_dedup/);
    // nothing else billed, nothing marked
    expect(tables.invoices).toHaveLength(1);
    expect(tables.timesheets.some((t) => t.invoiced)).toBe(false);
  });

  it("marks only entries not yet invoiced, and reports an invoice whose entries another run got to first", async () => {
    tables.timesheets = ids("t", 3).map((id) => ({ id, project_id: "p1", hours: 1, is_billable: true, invoiced: false }));
    // between reading and marking, another run invoices one of them
    beforeAnswer = (t) => { if (t === "invoices") tables.timesheets[1].invoiced = true; };
    const res = await generateInvoicesFromTimesheets("t-1", "u-1", ids("t", 3), 100);
    expect(res.created).toEqual([]);
    expect(res.failed[0].error).toMatch(/could not all be marked invoiced/);
  });

  it("looks at most ENTRIES_PER_RUN entries a run and says how many are left", async () => {
    // 21 projects of 100 entries each
    const n = ENTRIES_PER_RUN + 100;
    tables.timesheets = ids("t", n).map((id, i) => ({ id, project_id: `p${Math.floor(i / 100)}`, projects: { name: `P${Math.floor(i / 100)}` }, hours: 1, is_billable: true, invoiced: false }));
    const res = await generateInvoicesFromTimesheets("t-1", "u-1", ids("t", n), 100);
    expect(res.remaining).toBe(100);
    expect(res.created).toHaveLength(ENTRIES_PER_RUN / 100);
    expect(tables.timesheets.filter((t) => t.invoiced).length).toBe(ENTRIES_PER_RUN);
    // the next run, given the entries still open (as the screen reads them again), takes the rest
    const open = tables.timesheets.filter((t) => !t.invoiced).map((t) => String(t.id));
    const again = await generateInvoicesFromTimesheets("t-1", "u-1", open, 100);
    expect([again.remaining, again.skippedAlreadyInvoiced, again.created.length]).toEqual([0, 0, 1]);
    expect(tables.timesheets.every((t) => t.invoiced === true)).toBe(true);
  });

  it("offers every open billable entry, also those older than the list shows, and the list says it is cut", async () => {
    // LIST_MAX_ROWS + 1 entries: the oldest is the only billable one not yet invoiced
    tables.timesheets = ids("t", LIST_MAX_ROWS + 1).map((id, i) => ({
      id,
      tenant_id: "t-1",
      date: `2026-${String(1 + (i % 12)).padStart(2, "0")}-15`,
      hours: 2,
      description: id,
      is_billable: i === 0,
      invoiced: false,
    }));
    tables.timesheets[0].date = "2020-01-01";
    show(<Timesheets />);
    expect(await screen.findByTestId("row-cap-notice", {}, { timeout: 10_000 })).toHaveTextContent(/newest 5,000 entries/);
    const invoice = screen.getByRole("button", { name: /Invoice Billable/ });
    await waitFor(() => expect(invoice).toBeEnabled());
    fireEvent.click(invoice);
    expect(await screen.findByText(/1 billable entry not yet invoiced \(2\.00h\)/)).toBeInTheDocument();
  }, 30_000);
});
