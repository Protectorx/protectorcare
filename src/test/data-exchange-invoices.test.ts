import { describe, it, expect, vi, beforeEach } from "vitest";

// Data Exchange imports invoices the way the server allows (20261224220400_invoices_payments_server.sql):
// one at a time, as a manual draft with one line carrying its amounts, then the file's status. A row an
// earlier import made is finished, not duplicated; any other invoice with the same number is left alone.

const inserts: { table: string; row: Record<string, unknown> }[] = [];
const updates: { table: string; patch: Record<string, unknown> }[] = [];
const rpc = vi.fn();
const insertMutation = vi.fn();
let nextId = 0;
let currentRow: Record<string, unknown> = { status: "draft" };
let insertError: { message: string } | null = null;
let lineError: { message: string; code?: string } | null = null;
let foundRows: Record<string, unknown>[] = [];
let lineRows: { id: string }[] = [];
let owed = 110;

const chain = (table: string) => {
  let op: "select" | "insert" | "update" = "select";
  let head = false;
  const q: Record<string, unknown> = {};
  q.insert = (row: Record<string, unknown>) => { op = "insert"; inserts.push({ table, row }); return q; };
  q.update = (patch: Record<string, unknown>) => { op = "update"; updates.push({ table, patch }); return q; };
  q.select = (_c?: string, o?: { head?: boolean }) => { head = !!o?.head; return q; };
  for (const k of ["eq", "is", "limit"]) q[k] = () => q;
  q.single = () => Promise.resolve(
    op === "insert"
      ? (insertError ? { data: null, error: insertError } : { data: { id: `0000000${++nextId}-1111-4111-8111-111111111111` }, error: null })
      : { data: currentRow, error: null });
  q.then = (ok: (v: unknown) => unknown) => Promise.resolve(
    table === "invoice_line_items" && op === "insert" ? { data: null, error: lineError }
      : table === "invoice_line_items" && head ? { count: lineRows.length, error: null }
      : table === "invoice_line_items" ? { data: lineRows, error: null }
      : table === "invoices" && op === "select" ? { data: foundRows, error: null }
      : { data: null, error: null }).then(ok);
  return q;
};

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (t: string) => chain(t) } }));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => rpc(...a) }));
vi.mock("@/lib/migrate-mutation", () => ({ insertMutation: (...a: unknown[]) => insertMutation(...a) }));

import { EXCHANGE_MODULES, importData, parseCsv } from "@/lib/data-exchange";
import { ensureImportedInvoiceLine, importLineId, importedPaidAt, prepareImportedInvoice, readImportDate } from "@/lib/invoice-import";

const invoicesModule = EXCHANGE_MODULES.find((m) => m.id === "invoices")!;
const lines = () => inserts.filter((i) => i.table === "invoice_line_items").map((i) => i.row);
const invoiceInserts = () => inserts.filter((i) => i.table === "invoices");
const firstId = "00000001-1111-4111-8111-111111111111";
const OLD = "aaaaaaaa-2222-4222-8222-222222222222";
const existing = (over: Record<string, unknown> = {}) =>
  ({ id: OLD, status: "draft", invoice_type: "invoice", source_type: "manual", subtotal: 100, tax_amount: 10, total: 110, ...over });

beforeEach(() => {
  inserts.length = 0; updates.length = 0; nextId = 0; currentRow = { status: "draft" };
  insertError = null; lineError = null; foundRows = []; lineRows = []; owed = 110;
  insertMutation.mockReset();
  rpc.mockReset().mockImplementation((name: string) =>
    Promise.resolve(name === "invoice_outstanding" ? { data: owed, error: null } : { data: { status: "paid" }, error: null }));
});

describe("Data Exchange invoice import", () => {
  it("creates each invoice as a manual draft with one marked line for its subtotal at the rate that gives back its tax", async () => {
    const r = await importData(invoicesModule, "t1", [
      { invoice_number: " INV-9 ", status: "sent", subtotal: "100", tax_amount: "10", total: "110", invoice_type: "invoice" },
    ]);
    expect(r).toEqual({ inserted: 1, errors: [] });
    expect(invoiceInserts()[0].row).toMatchObject({ tenant_id: "t1", invoice_number: "INV-9", status: "draft", source_type: "manual", invoice_type: "invoice", subtotal: 100, tax_amount: 10, total: 110 });
    expect(lines()).toEqual([expect.objectContaining({ id: importLineId(firstId), invoice_id: firstId, quantity: 1, unit_price: 100, tax_rate: 10 })]);
    expect(updates[0]?.patch).toEqual({ status: "sent" });
  });

  it("writes the line directly, not through the per-minute module-action limiter", async () => {
    await importData(invoicesModule, "t1", Array.from({ length: 70 }, (_, k) => ({ invoice_number: `INV-${k}`, total: "10" })));
    expect(lines()).toHaveLength(70);
    expect(insertMutation).not.toHaveBeenCalled();
  });

  it("a paid invoice is issued and paid by a recorded payment for what is owed, dated by the invoice", async () => {
    await importData(invoicesModule, "t1", [{ invoice_number: "INV-10", status: "paid", subtotal: "100", tax_amount: "10", total: "110", due_date: "2026-01-15" }]);
    expect(updates[0]?.patch).toEqual({ status: "sent" });
    expect(rpc).toHaveBeenCalledWith("record_payment", expect.objectContaining({
      _invoice_id: firstId, _amount: 110, _idempotency_key: `import:${firstId}`, _paid_at: "2026-01-15T00:00:00.000Z",
    }));
  });

  it("a $0.00 paid row stays a draft, and says so", async () => {
    owed = 0;
    const r = await importData(invoicesModule, "t1", [{ invoice_number: "INV-0", status: "paid", total: "0" }]);
    expect(r.errors).toEqual([expect.stringMatching(/INV-0\): left as a draft: a \$0.00 invoice is not marked paid/)]);
    expect(updates).toHaveLength(0);
  });

  it("one bad row does not stop the others; a payable, a negative, an unreadable amount and no number are not imported", async () => {
    const r = await importData(invoicesModule, "t1", [
      { invoice_number: "PM-1", status: "draft", total: "50", invoice_type: "payable" },
      { invoice_number: "CR-1", total: "-20" },
      { invoice_number: "TX-1", total: "110", tax_amount: "$10" },
      { invoice_number: "INF-1", total: "Infinity" },
      { total: "30" },
      { invoice_number: "INV-11", status: "draft", total: "50" },
    ]);
    expect(r.inserted).toBe(1);
    expect(r.errors).toEqual([
      expect.stringMatching(/Row 1 \(PM-1\): an invoice of type "payable" is not imported/),
      expect.stringMatching(/Row 2 \(CR-1\): an invoice below \$0.00 is not imported/),
      expect.stringMatching(/Row 3 \(TX-1\): its tax_amount \("\$10"\) is not a plain number/),
      expect.stringMatching(/Row 4 \(INF-1\): its total \("Infinity"\) is not a plain number/),
      "Row 5: it has no invoice number",
    ]);
    expect(invoiceInserts()).toHaveLength(1);
  });

  it("a vendor bill keeps its header (no line: the server does not recompute bills)", async () => {
    await importData(invoicesModule, "t1", [{ invoice_number: "BILL-1", status: "draft", total: "80", invoice_type: "vendor_bill" }]);
    expect(invoiceInserts()[0].row).toMatchObject({ invoice_type: "vendor_bill", total: 80, subtotal: 80, tax_amount: 0 });
    expect(lines()).toHaveLength(0);
  });

  it("reports a server refusal, a failed line and an unknown status against their rows", async () => {
    insertError = { message: "permission denied" };
    expect(await importData(invoicesModule, "t1", [{ invoice_number: "INV-12", total: "5" }]))
      .toEqual({ inserted: 0, errors: [expect.stringMatching(/Row 1 \(INV-12\): permission denied/)] });
    insertError = null; lineError = { message: "line refused" };
    expect(await importData(invoicesModule, "t1", [{ invoice_number: "INV-13", status: "sent", total: "5" }]))
      .toEqual({ inserted: 1, errors: [expect.stringMatching(/INV-13\): imported as a draft, but its line couldn't be added \(line refused\); import the file again/)] });
    expect(updates).toHaveLength(0);
    lineError = null;
    expect((await importData(invoicesModule, "t1", [{ invoice_number: "INV-14", status: "settled", total: "5" }])).errors)
      .toEqual([expect.stringMatching(/INV-14\): imported as a draft: "settled" is not a status the app knows/)]);
  });
});

describe("importing a row again", () => {
  it("finishes a draft an earlier run left with no line (same kind and amounts), without making another", async () => {
    foundRows = [existing()];
    const r = await importData(invoicesModule, "t1", [{ invoice_number: "INV-15", status: "sent", subtotal: "100", tax_amount: "10", total: "110" }]);
    expect(invoiceInserts()).toHaveLength(0);
    expect(lines()).toEqual([expect.objectContaining({ id: importLineId(OLD), invoice_id: OLD, unit_price: 100, tax_rate: 10 })]);
    expect(updates[0]?.patch).toEqual({ status: "sent" });
    expect(r).toEqual({ inserted: 1, errors: [] });
  });

  it("pays an invoice an earlier run issued (it carries the import's line) when the file says paid", async () => {
    foundRows = [existing({ status: "sent" })];
    currentRow = { status: "sent" };
    lineRows = [{ id: importLineId(OLD) }];
    await importData(invoicesModule, "t1", [{ invoice_number: "INV-16", status: "paid", subtotal: "100", tax_amount: "10", total: "110" }]);
    expect(lines()).toHaveLength(0);
    expect(rpc).toHaveBeenCalledWith("record_payment", expect.objectContaining({ _invoice_id: OLD, _amount: 110 }));
  });

  it("leaves alone an invoice with the same number that no import of this row made", async () => {
    foundRows = [existing({ status: "sent", subtotal: 500, tax_amount: 0, total: 500 })];
    currentRow = { status: "sent" };
    const r = await importData(invoicesModule, "t1", [{ invoice_number: "INV-0001", status: "paid", total: "100", due_date: "2026-01-15" }]);
    expect(r).toEqual({ inserted: 0, errors: [expect.stringMatching(/INV-0001\): an invoice numbered INV-0001 already exists and is not this row's import/)] });
    expect(updates).toHaveLength(0);
    expect(rpc).not.toHaveBeenCalledWith("record_payment", expect.anything());
  });

  it("leaves alone a same-number invoice with the same amounts whose lines are someone's own", async () => {
    foundRows = [existing({ status: "sent" })];
    currentRow = { status: "sent" };
    lineRows = [{ id: "bbbbbbbb-3333-4333-8333-333333333333" }];
    const r = await importData(invoicesModule, "t1", [{ invoice_number: "INV-17", status: "paid", subtotal: "100", tax_amount: "10", total: "110" }]);
    expect(r.errors).toEqual([expect.stringMatching(/already exists and is not this row's import/)]);
    expect(rpc).not.toHaveBeenCalledWith("record_payment", expect.anything());
  });

  it("leaves alone an invoice the import made whose amounts no longer match the file", async () => {
    foundRows = [existing({ status: "sent" })];
    currentRow = { status: "sent" };
    lineRows = [{ id: importLineId(OLD) }];
    const r = await importData(invoicesModule, "t1", [{ invoice_number: "INV-19", status: "paid", subtotal: "200", tax_amount: "20", total: "220" }]);
    expect(r.errors).toEqual([expect.stringMatching(/already exists and is not this row's import \(or its amounts differ\)/)]);
    expect(rpc).not.toHaveBeenCalledWith("record_payment", expect.anything());
  });

  it("a line another import added meanwhile is not added twice (its id collides)", async () => {
    foundRows = [existing()];
    lineError = { message: "duplicate key value violates unique constraint", code: "23505" };
    const r = await importData(invoicesModule, "t1", [{ invoice_number: "INV-18", status: "sent", subtotal: "100", tax_amount: "10", total: "110" }]);
    expect(r).toEqual({ inserted: 1, errors: [] });
    expect(updates[0]?.patch).toEqual({ status: "sent" });
  });
});

describe("helpers", () => {
  it("importLineId is a fixed, valid uuid per invoice, distinct for distinct invoices", () => {
    expect(importLineId(OLD)).toBe(importLineId(OLD));
    expect(importLineId(OLD)).toMatch(/^[0-9a-f]{8}-2222-4222-8222-222222222222$/);
    expect(importLineId(OLD)).not.toBe(OLD);
    expect(importLineId(firstId)).not.toBe(importLineId("00000002-1111-4111-8111-111111111111"));
  });

  it("reads ISO and DD/MM/YYYY dates, and refuses impossible ones", () => {
    expect(readImportDate("01/03/2026")?.toISOString()).toBe("2026-03-01T00:00:00.000Z");
    expect(readImportDate("15/03/2026")?.toISOString()).toBe("2026-03-15T00:00:00.000Z");
    expect(readImportDate("2026-03-15T10:00:00Z")?.toISOString()).toBe("2026-03-15T00:00:00.000Z");
    expect(readImportDate("31/02/2026")).toBeNull();
    expect(readImportDate("March 3")).toBeNull();
    expect(importedPaidAt({ due_date: "", created_at: "2026-02-01" })).toBe("2026-02-01T00:00:00.000Z");
    expect(new Date(importedPaidAt({ due_date: "2999-01-01" })!).getTime()).toBeLessThanOrEqual(Date.now());
    expect(importedPaidAt({})).toBeNull();
  });

  it("works out the missing amount to the cent, and checks the amounts add up as stored", () => {
    expect(prepareImportedInvoice({ invoice_number: "A", total: "110", tax_amount: "10" }, "t1")).toMatchObject({ subtotal: 100, tax: 10 });
    expect(prepareImportedInvoice({ invoice_number: "A", total: "8.55", tax_amount: "0.78" }, "t1")).toMatchObject({ subtotal: 7.77 });
    expect(prepareImportedInvoice({ invoice_number: "A", subtotal: "100" }, "t1")).toMatchObject({ subtotal: 100, tax: 0, row: expect.objectContaining({ total: 100 }) });
    expect(prepareImportedInvoice({ invoice_number: "A", subtotal: "100", tax_amount: "10", total: "120" }, "t1")).toEqual({ error: expect.stringMatching(/don't add up/) });
    expect(prepareImportedInvoice({ invoice_number: "A", subtotal: "10.005", tax_amount: "1.005", total: "11.01" }, "t1")).toEqual({ error: expect.stringMatching(/don't add up/) });
    expect(prepareImportedInvoice({ invoice_number: "A", status: "paid" }, "t1")).toEqual({ error: "it has no total" });
  });

  it("parses CSV as exportData writes it: quoted commas, doubled quotes, line breaks", () => {
    expect(parseCsv('invoice_number,status,total,notes\r\nINV-1,paid,"1,234.56","said ""thanks""\nlater"\n\nINV-2,sent,10,\n')).toEqual([
      { invoice_number: "INV-1", status: "paid", total: "1,234.56", notes: 'said "thanks"\nlater' },
      { invoice_number: "INV-2", status: "sent", total: "10", notes: "" },
    ]);
  });

  it("the CSV import gives a manual draft still without a line its line, and nothing else one", async () => {
    currentRow = { status: "draft", invoice_type: "invoice", source_type: "manual" };
    expect(await ensureImportedInvoiceLine("t1", OLD, 40)).toBeNull();
    expect(lines()).toEqual([expect.objectContaining({ id: importLineId(OLD), unit_price: 40 })]);
    inserts.length = 0;
    currentRow = { status: "sent", invoice_type: "invoice", source_type: "manual" };
    expect(await ensureImportedInvoiceLine("t1", OLD, 40)).toBeNull();
    currentRow = { status: "draft", invoice_type: "invoice", source_type: "manual" };
    lineRows = [{ id: "x" }];
    expect(await ensureImportedInvoiceLine("t1", OLD, 40)).toBeNull();
    expect(lines()).toHaveLength(0);
  });
});
