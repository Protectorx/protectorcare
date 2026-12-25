// SEC4: exports, the QFR and the Timesheets screen read past the data API's 1,000-row cap, a page at a time; an export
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
// the Timesheets screen's writes (SEC19's tests set what a delete returns)
vi.mock("@/lib/migrate-mutation", () => ({ insertMutation: vi.fn(), migrateMutation: vi.fn() }));
vi.mock("@/lib/export-csv", () => ({ exportToCsv: vi.fn() }));

import type React from "react";
import { MemoryRouter } from "react-router-dom";
import { EXCHANGE_MODULES, exportData } from "@/lib/data-exchange";
import { EXPORT_MAX_ROWS, LIST_MAX_ROWS } from "@/lib/paged-query";
import { QfrReportTab } from "@/components/client-management/QfrReportTab";
import { ENTRIES_PER_RUN, generateInvoicesFromTimesheets } from "@/lib/automations/timesheets-finance";
import { dbRpc } from "@/integrations/supabase/db";
import { migrateMutation } from "@/lib/migrate-mutation";
import { exportToCsv } from "@/lib/export-csv";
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
  // SEC18: the invoices and their marks are made by one server-side transaction (public.invoice_timesheet_entries,
  // pinned by supabase/tests/timesheet_invoice_transaction_regression.sql); these pin what the browser sends and
  // what it does with the answer.
  const created = [
    { id: "inv-1", invoice_number: "TS-0001", project_name: "Alpha", hours: "4.00", total: "320.00", entries: 3 },
    { id: "inv-2", invoice_number: "TS-0002", project_name: "Time without a project", hours: "0.50", total: "40.00", entries: 1 },
  ];
  const invoiceCalls = () => vi.mocked(dbRpc).mock.calls.filter(([fn]) => fn === "invoice_timesheet_entries");
  beforeEach(() => vi.mocked(dbRpc).mockClear());

  it("sends a run's entries to the server function in one call, at most ENTRIES_PER_RUN in id order, and says how many are left", async () => {
    vi.mocked(dbRpc).mockResolvedValue({ data: { created: [] }, error: null } as never);
    const given = [...ids("t", 2500)].reverse();
    const res = await generateInvoicesFromTimesheets("t-1", "u-1", [...given, given[0], ""], 92.5);
    // the rate as entered, cents and all
    expect(invoiceCalls()).toEqual([["invoice_timesheet_entries", { _entry_ids: ids("t", ENTRIES_PER_RUN), _hourly_rate: 92.5 }]]);
    expect(res.remaining).toBe(2500 - ENTRIES_PER_RUN);
    // nothing is read, inserted or marked from the browser
    expect([requests.timesheets, requests.invoices]).toEqual([undefined, undefined]);
  });

  it("reports each invoice the server created, with its audit entry (the database queues the workflow event)", async () => {
    const { logAuditAction } = await import("@/lib/audit-log");
    vi.mocked(logAuditAction).mockClear();
    vi.mocked(dbRpc).mockResolvedValue({ data: { created }, error: null } as never);
    const res = await generateInvoicesFromTimesheets("t-1", "u-1", ids("t", 4), 80);
    expect(res).toEqual({
      created: [
        { id: "inv-1", invoice_number: "TS-0001", projectName: "Alpha", hours: 4, total: 320 },
        { id: "inv-2", invoice_number: "TS-0002", projectName: "Time without a project", hours: 0.5, total: 40 },
      ],
      remaining: 0,
    });
    expect(vi.mocked(logAuditAction).mock.calls.map((c) => [c[3], c[4], (c[6] as Row).entries])).toEqual([["invoice", "inv-1", 3], ["invoice", "inv-2", 1]]);
  });

  it("throws the server's refusal, and reports nothing as created", async () => {
    const { logAuditAction } = await import("@/lib/audit-log");
    vi.mocked(logAuditAction).mockClear();
    vi.mocked(dbRpc).mockResolvedValue({ data: null, error: { message: "1 of the entries are already invoiced (another run may have billed them); refresh and try again. Nothing was invoiced." } } as never);
    await expect(generateInvoicesFromTimesheets("t-1", "u-1", ids("t", 3), 80)).rejects.toThrow(/^Timesheet invoicing failed: 1 of the entries are already invoiced/);
    expect(logAuditAction).not.toHaveBeenCalled();
  });

  it("calls nothing for an empty list", async () => {
    const res = await generateInvoicesFromTimesheets("t-1", "u-1", [], 80);
    expect([res, invoiceCalls().length]).toEqual([{ created: [], remaining: 0 }, 0]);
  });

  it("the timesheet_approved automation calls it, and fails on a refusal or a part left for later", async () => {
    await import("@/lib/automation-registrations");
    const { getAutomationsForEvent } = await import("@/lib/automation-registry");
    const [auto] = getAutomationsForEvent("timesheet_approved").filter((a) => a.key === "timesheets_to_invoice");
    vi.mocked(dbRpc).mockResolvedValue({ data: { created }, error: null } as never);
    await auto.handler("t-1", "u-1", { entry_ids: ids("t", 2), hourly_rate: 80 });
    expect(invoiceCalls().at(-1)).toEqual(["invoice_timesheet_entries", { _entry_ids: ids("t", 2), _hourly_rate: 80 }]);
    vi.mocked(dbRpc).mockResolvedValue({ data: null, error: { message: "Only a manager or admin of the organisation can invoice its timesheets." } } as never);
    await expect(auto.handler("t-1", "u-1", { entry_ids: ids("t", 2), hourly_rate: 80 })).rejects.toThrow(/Only a manager or admin/);
    vi.mocked(dbRpc).mockResolvedValue({ data: { created: [] }, error: null } as never);
    await expect(auto.handler("t-1", "u-1", { entry_ids: ids("t", ENTRIES_PER_RUN + 1), hourly_rate: 80 })).rejects.toThrow(/left 1 entries for a later run/);
  });

  it("the screen shows a refused run's reason and reads the open entries again", async () => {
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();
    tables.timesheets = [{ id: "t00000", tenant_id: "t-1", date: "2026-12-01", hours: 2, description: "x", is_billable: true, invoiced: false }];
    vi.mocked(dbRpc).mockResolvedValue({ data: null, error: { message: "1 of the entries are already invoiced (another run may have billed them); refresh and try again. Nothing was invoiced." } } as never);
    show(<Timesheets />);
    const invoice = await screen.findByRole("button", { name: /Invoice Billable/ }, { timeout: 10_000 });
    await waitFor(() => expect(invoice).toBeEnabled());
    fireEvent.click(invoice);
    fireEvent.change(await screen.findByLabelText(/Hourly rate to bill/), { target: { value: "80" } });
    const readsBefore = requests.timesheets.length;
    fireEvent.click(screen.getByRole("button", { name: /Create invoices/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(vi.mocked(toast.error).mock.calls[0][0])).toMatch(/Timesheet invoicing failed: 1 of the entries are already invoiced/);
    expect(invoiceCalls().at(-1)).toEqual(["invoice_timesheet_entries", { _entry_ids: ["t00000"], _hourly_rate: 80 }]);
    await waitFor(() => expect(requests.timesheets.length).toBeGreaterThan(readsBefore));
    // the dialog stays open, with the rate, for a retry after the refresh
    expect(screen.getByLabelText(/Hourly rate to bill/)).toHaveValue(80);
  }, 30_000);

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

describe("timesheet entries (SEC19)", () => {
  const entry = (id: string, invoiced: boolean) =>
    ({ id, tenant_id: "t-1", date: "2026-12-01", hours: 2, description: `entry ${id}`, is_billable: true, invoiced });

  it("show an invoiced entry as Invoiced, with no delete button", async () => {
    tables.timesheets = [entry("t00000", false), entry("t00001", true)];
    show(<Timesheets />);
    expect(await screen.findByText("entry t00001", {}, { timeout: 10_000 })).toBeInTheDocument();
    expect(screen.getAllByText("Invoiced")).toHaveLength(1);
    // one delete button: the open entry's
    expect(screen.getAllByRole("button", { name: "Delete entry" })).toHaveLength(1);
  }, 30_000);

  it("say so when a delete removed nothing, and ask for exactly the deleted row back", async () => {
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();
    vi.mocked(migrateMutation).mockReset();
    tables.timesheets = [entry("t00000", false)];
    // row level security leaves an invoiced entry in place: asked for exactly one row, PostgREST answers PGRST116
    vi.mocked(migrateMutation).mockRejectedValue({ code: "PGRST116", message: "JSON object requested, multiple (or no) rows returned" } as never);
    show(<Timesheets />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete entry" }, { timeout: 10_000 }));
    const readsBefore = requests.timesheets.length;
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(vi.mocked(toast.error).mock.calls[0][0])).toMatch(/not deleted: it is invoiced, or it is already gone/);
    // and the list is read again (the entry may have been invoiced or deleted elsewhere)
    await waitFor(() => expect(requests.timesheets.length).toBeGreaterThan(readsBefore));
    expect(vi.mocked(migrateMutation).mock.calls[0]).toEqual(["timesheets", "delete", {}, expect.objectContaining({ id: "t00000", select: "id", single: true })]);
  }, 30_000);

  it("report a delete that removed the entry as done", async () => {
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.success).mockClear();
    vi.mocked(migrateMutation).mockReset();
    tables.timesheets = [entry("t00000", false)];
    vi.mocked(migrateMutation).mockResolvedValue({ id: "t00000" } as never);
    show(<Timesheets />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete entry" }, { timeout: 10_000 }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Timesheet entry deleted", undefined));
    expect(toast.error).not.toHaveBeenCalled();
  }, 30_000);

  it("pass any other delete error through", async () => {
    const { toast } = await import("sonner");
    vi.mocked(toast.error).mockClear();
    vi.mocked(migrateMutation).mockReset();
    tables.timesheets = [entry("t00000", false)];
    vi.mocked(migrateMutation).mockRejectedValue({ code: "42501", message: "permission denied for table timesheets" } as never);
    show(<Timesheets />);
    fireEvent.click(await screen.findByRole("button", { name: "Delete entry" }, { timeout: 10_000 }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(String(vi.mocked(toast.error).mock.calls[0][0])).not.toMatch(/it is invoiced, or it is already gone/);
  }, 30_000);

  it("export whether each entry is invoiced", async () => {
    vi.mocked(exportToCsv).mockClear();
    tables.timesheets = [entry("t00000", false), entry("t00001", true)];
    show(<Timesheets />);
    expect(await screen.findByText("entry t00001", {}, { timeout: 10_000 })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Export/ }));
    const [, headers, rows] = vi.mocked(exportToCsv).mock.calls[0] as [string, string[], string[][]];
    const col = headers.indexOf("Invoiced");
    expect(col).toBeGreaterThan(-1);
    expect(rows.map((r) => [r[1], r[col]]).sort()).toEqual([["entry t00000", "No"], ["entry t00001", "Yes"]]);
  }, 30_000);
});
