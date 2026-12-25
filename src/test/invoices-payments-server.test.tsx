import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

// Invoices and payments on the server (20261224220400_invoices_payments_server.sql): the browser records
// payments and credit notes only through record_payment / record_credit_note, never by writing rows,
// and the POS automation issues its invoice and records the cash takings instead of inserting it paid.

const rpc = vi.fn();
const inserts: { table: string; row: Record<string, unknown> }[] = [];
const updates: { table: string; patch: Record<string, unknown> }[] = [];
let paymentsRows: { amount: number }[] = [];
let invoicesRows: Record<string, unknown>[] = [];
let singleRow: Record<string, unknown> = { id: "inv-pos", invoice_number: "POS-0001" };
const lineInserts: { table: string; row: Record<string, unknown> }[] = [];

const chain = (table: string) => {
  const q: Record<string, unknown> = {};
  for (const k of ["select", "eq", "is", "limit", "order"]) q[k] = () => q;
  q.single = () => Promise.resolve({ data: singleRow, error: null });
  q.then = (ok: (v: unknown) => unknown) =>
    Promise.resolve({ data: table === "payments" ? paymentsRows : table === "invoices" ? invoicesRows : [], error: null, count: 0 }).then(ok);
  q.insert = (row: Record<string, unknown>) => { inserts.push({ table, row }); return q; };
  q.update = (patch: Record<string, unknown>) => { updates.push({ table, patch }); return q; };
  return q;
};

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (t: string) => chain(t) } }));
vi.mock("@/integrations/supabase/db", () => ({
  dbUntyped: { from: (t: string) => chain(t) },
  dbRpc: (...a: unknown[]) => rpc(...a),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenant: { id: "t1" }, user: { id: "u1" } }) }));
vi.mock("@/lib/migrate-mutation", () => ({
  insertMutation: vi.fn(async (table: string, row: Record<string, unknown>) => {
    if (table === "payments" || table === "invoice_adjustments") throw new Error("payments and adjustments are not written directly");
    lineInserts.push({ table, row });
    return null;
  }),
}));
vi.mock("@/lib/audit-log", () => ({ logAuditAction: vi.fn() }));
vi.mock("@/lib/workflow-trigger", () => ({ triggerWorkflow: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() } }));

import { PartialPaymentDialog } from "@/components/finance/PartialPaymentDialog";
import { InvoiceAdjustmentLog } from "@/components/finance/InvoiceAdjustmentLog";
import { onPosSessionClosed } from "@/lib/automations/pos-finance";
import { addImportedInvoiceLine, applyImportedInvoiceStatus } from "@/lib/invoice-import";
import { roundCents } from "@/lib/invoice-money";
import { toast } from "sonner";

const wrap = (ui: ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

// invoice_outstanding answers what is owed; the writing functions answer with the invoice's status.
let owed = 40;
const serverRpc = (name: string) =>
  Promise.resolve(name === "invoice_outstanding" ? { data: owed, error: null } : { data: { outstanding: 0, status: "sent" }, error: null });

beforeEach(() => {
  owed = 40;
  rpc.mockReset().mockImplementation(serverRpc);
  inserts.length = 0; updates.length = 0; lineInserts.length = 0; paymentsRows = []; invoicesRows = [];
  singleRow = { id: "inv-pos", invoice_number: "POS-0001" };
  vi.mocked(toast.error).mockClear();
});

describe("payments go through record_payment", () => {
  it("records a part payment with the server function, not a payments row", async () => {
    paymentsRows = [{ amount: 10 }];
    wrap(<PartialPaymentDialog invoice={{ id: "inv1", invoice_number: "INV-1", total: 50 }} existingPayments={0} open onOpenChange={() => {}} />);
    const amount = (await screen.findAllByRole("spinbutton"))[0];
    fireEvent.change(amount, { target: { value: "15" } });
    const record = screen.getByRole("button", { name: /Record Payment/ }) as HTMLButtonElement;
    await waitFor(() => expect(record.disabled).toBe(false));
    fireEvent.click(record);
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("record_payment", { _invoice_id: "inv1", _amount: 15, _method: "bank_transfer", _reference: null }));
    expect(inserts.filter((i) => i.table === "payments")).toHaveLength(0);
  });

  it("takes what is owed from the server, credit notes included, when marking paid", async () => {
    paymentsRows = [{ amount: 10 }];
    owed = 12.5; // total 50, paid 10, credited 27.50
    wrap(<PartialPaymentDialog invoice={{ id: "inv1", invoice_number: "INV-1", total: 50 }} existingPayments={0} open onOpenChange={() => {}} settleInFull />);
    expect(await screen.findByText("Remaining: $12.50")).toBeTruthy();
    const amount = (await screen.findAllByRole("spinbutton"))[0] as HTMLInputElement;
    await waitFor(() => expect(amount.value).toBe("12.50"));
    expect(rpc).toHaveBeenCalledWith("invoice_outstanding", { _invoice_id: "inv1" });
  });

  it("shows the server's refusal", async () => {
    rpc.mockImplementation((name: string) => name === "record_payment"
      ? Promise.resolve({ data: null, error: { message: "This payment ($15.00) is more than is owed on the invoice ($5.00)." } })
      : serverRpc(name));
    wrap(<PartialPaymentDialog invoice={{ id: "inv1", invoice_number: "INV-1", total: 50 }} existingPayments={0} open onOpenChange={() => {}} />);
    const amount = (await screen.findAllByRole("spinbutton"))[0];
    fireEvent.change(amount, { target: { value: "15" } });
    const record = screen.getByRole("button", { name: /Record Payment/ }) as HTMLButtonElement;
    await waitFor(() => expect(record.disabled).toBe(false));
    fireEvent.click(record);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/more than is owed/)));
  });
});

describe("credit notes go through record_credit_note", () => {
  it("sends the amount positive, the type and the reason", async () => {
    wrap(<InvoiceAdjustmentLog invoiceId="inv1" open onOpenChange={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: /Add/ }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "-12.5" } });
    fireEvent.change(screen.getByPlaceholderText("Explain the adjustment..."), { target: { value: "Agreed rounding with the family" } });
    fireEvent.click(screen.getByRole("button", { name: /Save/ }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("record_credit_note", {
      _invoice_id: "inv1", _amount: 12.5, _reason: "Agreed rounding with the family", _adjustment_type: "credit_note",
    }));
  });
});

describe("POS sessions", () => {
  it("creates the invoice as a draft, issues it, and records the cash takings", async () => {
    await onPosSessionClosed("t1", "u1", { id: "s1", name: "Friday", closing_balance: 250, opening_balance: 50 });
    const inv = inserts.find((i) => i.table === "invoices");
    expect(inv?.row).toMatchObject({ status: "draft", total: 200, source_type: "pos_session", source_id: "s1" });
    expect(updates.find((u) => u.table === "invoices")?.patch).toMatchObject({ status: "sent" });
    expect(rpc).toHaveBeenCalledWith("record_payment", {
      _invoice_id: "inv-pos", _amount: 200, _method: "cash", _reference: "POS session Friday", _idempotency_key: "pos-session:s1",
    });
  });

  it("says so when the payment could not be recorded", async () => {
    rpc.mockImplementation(() => Promise.resolve({ data: null, error: { message: "nope" } }));
    await onPosSessionClosed("t1", "u1", { id: "s2", name: "Saturday", closing_balance: 100, opening_balance: 0 });
    expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/cash payment wasn't recorded/));
  });
});

describe("POS sessions closed again", () => {
  it("finishes an invoice an earlier run left as a draft, without making another", async () => {
    invoicesRows = [{ id: "inv-old", invoice_number: "POS-0007", status: "draft" }];
    await onPosSessionClosed("t1", "u1", { id: "s3", name: "Sunday", closing_balance: 90, opening_balance: 0 });
    expect(inserts.filter((i) => i.table === "invoices")).toHaveLength(0);
    expect(updates.find((u) => u.table === "invoices")?.patch).toMatchObject({ status: "sent" });
    expect(rpc).toHaveBeenCalledWith("record_payment", expect.objectContaining({ _invoice_id: "inv-old", _amount: 90, _idempotency_key: "pos-session:s3" }));
  });

  it("leaves a paid one alone", async () => {
    invoicesRows = [{ id: "inv-old", invoice_number: "POS-0007", status: "paid" }];
    await onPosSessionClosed("t1", "u1", { id: "s3", name: "Sunday", closing_balance: 90, opening_balance: 0 });
    expect(updates).toHaveLength(0);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("CSV-imported invoices", () => {
  it("carry one line for their total, so the server's total is the CSV's", async () => {
    await addImportedInvoiceLine("t1", "inv9", 123.45);
    expect(inserts.filter((i) => i.table === "invoice_line_items")).toEqual([
      { table: "invoice_line_items", row: expect.objectContaining({ invoice_id: "inv9", quantity: 1, unit_price: 123.45, tax_rate: 0 }) },
    ]);
    expect(lineInserts).toHaveLength(0);
  });

  it("paid: issued, then paid by a recorded payment for what is owed", async () => {
    singleRow = { status: "draft" };
    owed = 123.45;
    expect(await applyImportedInvoiceStatus("inv9", "Paid")).toBeNull();
    expect(updates[0]?.patch).toEqual({ status: "sent" });
    expect(rpc).toHaveBeenCalledWith("record_payment", expect.objectContaining({ _invoice_id: "inv9", _amount: 123.45, _idempotency_key: "import:inv9" }));
  });

  it("cancelled and disputed are applied; an unknown status is reported, not guessed", async () => {
    singleRow = { status: "draft" };
    expect(await applyImportedInvoiceStatus("inv9", "cancelled")).toBeNull();
    expect(updates[0]?.patch).toEqual({ status: "cancelled" });
    updates.length = 0;
    expect(await applyImportedInvoiceStatus("inv9", "disputed")).toBeNull();
    expect(updates[0]?.patch).toEqual({ status: "disputed" });
    updates.length = 0;
    expect(await applyImportedInvoiceStatus("inv9", "settled")).toMatch(/not a status the app knows/);
    expect(updates).toHaveLength(0);
  });

  it("an existing invoice keeps its status; a $0.00 paid draft stays a draft", async () => {
    singleRow = { status: "paid" };
    expect(await applyImportedInvoiceStatus("inv9", "paid")).toBeNull();
    expect(updates).toHaveLength(0);
    expect(rpc).not.toHaveBeenCalled();
    singleRow = { status: "sent" };
    owed = 0;
    expect(await applyImportedInvoiceStatus("inv9", "paid")).toBeNull();
    expect(rpc).not.toHaveBeenCalledWith("record_payment", expect.anything());
    singleRow = { status: "draft" };
    expect(await applyImportedInvoiceStatus("inv9", "paid")).toMatch(/left as a draft/);
    expect(updates).toHaveLength(0);
  });
});

describe("invoice form preview rounding", () => {
  it("rounds each amount to the cent half away from zero, as the server does", () => {
    expect(roundCents(0.33 * 67.56)).toBe(2229);
    expect(roundCents(1.005)).toBe(101);
    expect(roundCents(-0.025)).toBe(-3);
    expect(roundCents(0.1 + 0.2)).toBe(30);
  });
});
