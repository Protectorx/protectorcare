// E2E #22: Plan manager → Invoice intake. A provider re-sent an invoice the firm already had (same ABN +
// invoice number): the reader's save failed on the intake dedupe index, extract-provider-invoice still
// answered 200, the screen said "Details read from the document" over an unread row, and keying the
// number again showed the raw "duplicate key value violates unique constraint invoices_tenant_number_live_uq".
// Owner decision 2026-10-21: a provider's invoice numbers are checked PER PROVIDER within the firm, so two
// providers can both send INV-001 and only the same provider re-sending it is a duplicate.
// The database half is supabase/tests/pm_intake_duplicate_regression.sql; this covers the reply the
// function builds, what the panel says, and the entry error wording.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, renderHook, screen, waitFor, fireEvent, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const { dbRpc, invoke, toast } = vi.hoisted(() => ({
  dbRpc: vi.fn(),
  invoke: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke: (...a: unknown[]) => invoke(...a) },
    storage: { from: () => ({ upload: vi.fn(), createSignedUrl: vi.fn() }) },
  },
}));
vi.mock("@/integrations/supabase/db", () => ({ dbRpc: (...a: unknown[]) => dbRpc(...a), dbUntyped: {} }));
vi.mock("sonner", () => ({ toast }));

import { replyAfterSave, SAVE_FAILED_DETAIL } from "../../supabase/functions/_shared/pm-intake-duplicate";
import { readOutcome, rowDuplicate, duplicateMessage } from "@/lib/pm-intake-read";
import { DUPLICATE_INVOICE, WORKSPACE_NUMBER_IN_USE, pmGapError, useEnterIntakeInvoice } from "@/hooks/use-pm-gaps";
import PmInvoiceIntakePanel from "@/components/entities/PmInvoiceIntakePanel";

const ORIGINAL = {
  intake_id: "11111111-1111-1111-1111-111111111111", status: "converted", invoice_number: "E2E-INV-001",
  provider_name: "E2E Therapy Co", provider_abn: "51824753556", invoice_id: "22222222-2222-2222-2222-222222222222",
  received_at: "2026-10-01T05:21:00Z",
};
const BASE = { available: true, flow: "pm_provider_invoice", extracted: { invoice_number: "E2E-INV-001" }, issues: ["Reader note: x"], confidence: 0.95, is_trained: false, recommendation: "looks_clean" };

/** What supabase-js hands back for a non-2xx reply: a FunctionsHttpError with the Response on `context`. */
function httpError(status: number, body: unknown) {
  return { name: "FunctionsHttpError", message: "Edge Function returned a non-2xx status code", context: new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } }) };
}

describe("replyAfterSave (extract-provider-invoice)", () => {
  it("never answers success when the save failed", () => {
    const r = replyAfterSave(BASE, { message: "duplicate key value violates unique constraint \"pm_invoice_intake_dedupe_idx\"" }, null);
    expect(r.status).toBe(500);
    expect(r.body).toMatchObject({ error: "save_failed", detail: SAVE_FAILED_DETAIL, saved: false, extracted: null });
    expect(JSON.stringify(r.body)).not.toMatch(/duplicate key|dedupe_idx/);
  });

  it("carries the duplicate, first in the issues, when the copy was filed as one", () => {
    const r = replyAfterSave(BASE, null, { intake_id: "x", status: "duplicate", extraction_status: "ok", duplicate_of: ORIGINAL });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ saved: true, intake_status: "duplicate", recommendation: "duplicate" });
    expect((r.body.duplicate_of as { intake_id: string }).intake_id).toBe(ORIGINAL.intake_id);
    expect((r.body.issues as string[])[0]).toBe("Duplicate of invoice E2E-INV-001 from E2E Therapy Co — already entered and on the claims board. This copy won’t be entered or paid twice.");
  });

  it("an ordinary read is saved and says so", () => {
    const r = replyAfterSave(BASE, null, { intake_id: "x", status: "extracted", extraction_status: "ok", duplicate_of: null });
    expect(r).toEqual({ status: 200, body: { ...BASE, saved: true, intake_status: "extracted", duplicate_of: null } });
  });
});

describe("readOutcome", () => {
  it("a failed save is an error with the plain-language detail, not 'Details read'", async () => {
    const out = await readOutcome(httpError(500, { error: "save_failed", detail: SAVE_FAILED_DETAIL }), null);
    expect(out).toEqual({ kind: "failed", message: SAVE_FAILED_DETAIL });
  });

  it("an older deployment's 200 { saved: false } is still a failure", async () => {
    expect(await readOutcome(null, { ...BASE, saved: false })).toEqual({ kind: "failed", message: SAVE_FAILED_DETAIL });
  });

  it("a duplicate is called out with what it duplicates and where that stands", async () => {
    const out = await readOutcome(null, { ...BASE, saved: true, intake_status: "duplicate", duplicate_of: { ...ORIGINAL, status: "extracted" },
      issues: ["Duplicate of invoice E2E-INV-001 …", "Reader note: x"] });
    expect(out.kind).toBe("duplicate");
    expect(out.message).toMatch(/^Duplicate of invoice E2E-INV-001 from E2E Therapy Co — already received on 1 Oct 2026 and still waiting to be checked\. This copy won’t be entered or paid twice\.$/);
    expect(out.kind === "duplicate" && out.issues).toEqual(["Reader note: x"]);
  });

  it("an ordinary read, no reader, and an unread document", async () => {
    expect(await readOutcome(null, { ...BASE, saved: true, duplicate_of: null })).toEqual({ kind: "read", message: "Details read from the document — please check them.", issues: ["Reader note: x"] });
    expect((await readOutcome(null, { available: false })).kind).toBe("unavailable");
    expect(await readOutcome(null, { available: true, extracted: null, issues: ["Couldn't open the attached document."] })).toEqual({ kind: "unread", message: "Couldn't open the attached document." });
  });

  it("maps the function's machine codes instead of showing them", async () => {
    expect((await readOutcome(httpError(403, { error: "forbidden" }), null)).message).toMatch(/owners and admins/);
    expect((await readOutcome(httpError(500, { error: "internal_error" }), null)).message).toMatch(/nothing on this invoice changed/);
  });
});

describe("pmGapError (entering an invoice)", () => {
  it("a re-sent invoice is a duplicate of the SAME provider's invoice, never a raw unique violation", () => {
    expect(pmGapError(new Error("duplicate_invoice"))).toBe(DUPLICATE_INVOICE);
    // a racing entry that trips the per-provider index reads the same
    expect(pmGapError(new Error("duplicate key value violates unique constraint \"invoices_pm_intake_provider_number_uq\""))).toBe(DUPLICATE_INVOICE);
    expect(DUPLICATE_INVOICE).toMatch(/^This provider has already sent an invoice with this number \(same ABN, or the same provider name when there’s no ABN\)/);
    expect(DUPLICATE_INVOICE).toMatch(/nothing was entered\.$/);
    expect(pmGapError(new Error("duplicate key value violates unique constraint \"pm_invoice_intake_dedupe_idx\""))).toMatch(/already in your intake/);
    const other = pmGapError(new Error("duplicate key value violates unique constraint \"something_else_key\""));
    expect(other).not.toMatch(/duplicate key|constraint|violates/);
    expect(pmGapError(new Error("Enter the provider’s name."))).toBe("Enter the provider’s name.");
  });

  it("the tenant-wide rule is gone: its retired code is not explained as a rule, and an un-migrated database is described as it is", () => {
    const retired = pmGapError(new Error("invoice_number_in_use"));
    expect(retired).not.toMatch(/invoice_number_in_use|on the platform already/);
    expect(pmGapError(new Error("duplicate key value violates unique constraint \"invoices_tenant_number_live_uq\""))).toBe(WORKSPACE_NUMBER_IN_USE);
    expect(WORKSPACE_NUMBER_IN_USE).not.toMatch(/duplicate key|constraint|violates/);
  });
});

describe("useEnterIntakeInvoice", () => {
  const input = (o: Partial<Parameters<ReturnType<typeof useEnterIntakeInvoice>["mutate"]>[0]> = {}) => ({
    intakeId: "in-2", participantId: "p-1", providerName: "Other Provider", providerAbn: "98765432109", invoiceNumber: "E2E-INV-001",
    invoiceDate: "2026-09-30", dueDate: "", total: 50, tax: 0,
    lines: [{ description: null, support_item_number: null, service_date: "2026-09-28", quantity: 1, unit_price: 50 }], ...o,
  });
  function hook() {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    return renderHook(() => useEnterIntakeInvoice("ent-1"), { wrapper });
  }
  beforeEach(() => { dbRpc.mockReset(); Object.values(toast).forEach((f) => f.mockReset()); });

  it("a second provider's INV-001 is entered and says so", async () => {
    dbRpc.mockResolvedValue({ data: { invoice_id: "inv-g", queued_for_review: true, lines: 1, problem_lines: 0 }, error: null });
    const { result } = hook();
    await act(async () => { await result.current.mutateAsync(input()); });
    expect(dbRpc).toHaveBeenCalledWith("pm_enter_intake_invoice", expect.objectContaining({ _invoice_number: "E2E-INV-001", _provider_abn: "98765432109" }));
    expect(toast.success).toHaveBeenCalledWith("Added to the claims board — 1 line, all within the price limits");
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("the same provider re-sending it is refused with the per-provider sentence, not success", async () => {
    dbRpc.mockResolvedValue({ data: null, error: { message: "duplicate_invoice", code: "P0001" } });
    const { result } = hook();
    await act(async () => { await result.current.mutateAsync(input({ providerName: "E2E Therapy Co", providerAbn: "51824753556" })).catch(() => undefined); });
    expect(toast.error).toHaveBeenCalledWith(DUPLICATE_INVOICE);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

// ── the panel ───────────────────────────────────────────────────────────────────────────────────────
const row = (o: Record<string, unknown>) => ({
  id: "r", status: "extracted", source: "upload", created_at: "2026-10-01T05:21:00Z", file_path: "e/r/inv.png", file_mime: "image/png",
  extraction_status: "ok", extraction_error: null, provider_name: "E2E Therapy Co", provider_abn: "51824753556", invoice_number: "E2E-INV-001",
  invoice_date: "2026-09-30", due_date: null, total: 193.99, tax_amount: 0, support_item_number: null, participant_id: null, participant_name: null,
  invoice_id: null, rejected_reason: null, scan_status: "clean", sender_email: null, email_subject: null, sender_verified: null, extracted_lines: [],
  duplicate_of: null, duplicate_of_status: null, duplicate_of_number: null, duplicate_of_provider: null, duplicate_of_invoice_id: null, duplicate_of_received_at: null,
  ...o,
});
const DUP_ROW = row({ id: "copy", status: "duplicate", duplicate_of: ORIGINAL.intake_id, duplicate_of_status: "converted", duplicate_of_number: "E2E-INV-001",
  duplicate_of_provider: "E2E Therapy Co", duplicate_of_invoice_id: ORIGINAL.invoice_id, duplicate_of_received_at: ORIGINAL.received_at });
const UNREAD_ROW = row({ id: "unread", status: "received", extraction_status: "pending", provider_name: null, provider_abn: null, invoice_number: null, total: null });

function mount(rows: unknown[]) {
  dbRpc.mockImplementation(async (name: string) => {
    if (name === "get_pm_intake_queue") return { data: rows, error: null };
    if (name === "get_entity_participants") return { data: [], error: null };
    if (name === "pm_intake_mailbox") return { data: { address: null }, error: null };
    return { data: null, error: null };
  });
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
  return render(<PmInvoiceIntakePanel entityId="ent-1" />, { wrapper });
}

describe("PmInvoiceIntakePanel", () => {
  beforeEach(() => { dbRpc.mockReset(); invoke.mockReset(); Object.values(toast).forEach((f) => f.mockReset()); });

  it("the entry dialog says numbers are checked per provider", async () => {
    mount([row({ id: "fresh", provider_name: "Other Provider", provider_abn: "98765432109" })]);
    fireEvent.click(await screen.findByRole("button", { name: "Add to claims board" }));
    expect(await screen.findByText(/Invoice numbers are checked per provider/)).toBeTruthy();
    expect(screen.getByText(/Another provider using the same number is fine\./)).toBeTruthy();
    expect(screen.queryByText(/on the platform already/)).toBeNull();
  });

  it("shows a re-sent copy as a duplicate of the entered invoice, set aside and not to process", async () => {
    mount([DUP_ROW, row({ id: ORIGINAL.intake_id, status: "converted", invoice_id: ORIGINAL.invoice_id })]);
    expect(await screen.findByText(/^Duplicate of invoice E2E-INV-001 from E2E Therapy Co — already entered and on the claims board\./)).toBeTruthy();
    expect(screen.getByText("Duplicate")).toBeTruthy();
    expect(screen.getByText(/1 re-sent copy set aside as a duplicate — not entered\./)).toBeTruthy();
    expect(screen.queryByText(/to process/)).toBeNull();
    expect(screen.getByRole("button", { name: "Check details" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Dismiss copy" })).toBeTruthy();
    expect(rowDuplicate(DUP_ROW as never)).toMatchObject({ intake_id: ORIGINAL.intake_id, status: "converted" });
    expect(duplicateMessage(rowDuplicate(DUP_ROW as never)!)).toMatch(/already entered/);
  });

  it("'Read again' whose save failed says so — never 'Details read from the document'", async () => {
    invoke.mockResolvedValue({ data: null, error: httpError(500, { error: "save_failed", detail: SAVE_FAILED_DETAIL }) });
    mount([UNREAD_ROW]);
    fireEvent.click(await screen.findByRole("button", { name: /Read again/ }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(SAVE_FAILED_DETAIL));
    expect(toast.success).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith("extract-provider-invoice", { body: { intake_id: "unread" } });
  });

  it("'Read again' that finds a re-sent invoice warns with the duplicate", async () => {
    invoke.mockResolvedValue({ data: { ...BASE, saved: true, intake_status: "duplicate", duplicate_of: ORIGINAL, issues: [] }, error: null });
    mount([UNREAD_ROW]);
    fireEvent.click(await screen.findByRole("button", { name: /Read again/ }));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledTimes(1));
    expect(String(toast.warning.mock.calls[0][0])).toMatch(/^Duplicate of invoice E2E-INV-001 from E2E Therapy Co — already entered and on the claims board\./);
    expect(toast.success).not.toHaveBeenCalled();
  });
});
