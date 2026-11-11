// FIXES7 D22: restoring a deleted draft invoice never bills an unsigned visit. When a visit on it wouldn't be billed now
// at its line's amount and support item (its sign-offs were cleared, or don't cover the line), the server refuses the
// restore and changes nothing; Data Recycle - the screen that restores it - says so in plain words and never says
// "restored". The bodies are real (fix7-ui/probe/r7_probe.sql, a rolled-back probe on the branch's database: the
// restore exactly as the page sends it, PATCH invoices?id=eq.<id> {deleted_at: null} returning id; the R7_* constants
// below are its captures, checked equal by fix7-ui/vt/fixtures7.py).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement as h } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { invoiceRestoreRefusal } from "@/lib/billing-week";

// ── Real round-7 bodies (fix7-ui/probe/r7_probe.out) ─────────────────────────────────────────────────────────────────
const R7_RESTORE_OK = {"data": [{"id": "4deb1e95-8772-4117-882c-6ac03f6bf386"}]};
const R7_RESTORE_RESIGN = {"code": "23514", "hint": "Their sign-offs were cleared, or don't cover the amount and support item on this invoice. Both sign-offs given again (Subcontractor Claims) bill each visit on a new invoice line.", "details": null, "message": "Re-sign these visits first, then bill them again: RV Alice on 6 Oct 2026 09:00–11:00; RV Alice on 7 Oct 2026 13:30–15:30."};
const R7_INV_AFTER_REFUSAL = {"week": "2026-10-05", "links": [["invoice_deleted", false], ["invoice_deleted", false]], "source": "participant_week", "status": "draft", "deleted": true};
const R7_RESTORE_AUDITOR = {"code": "42501", "hint": null, "details": null, "message": "auditor_read_only: Tier 1 auditor access is read-only — invoices cannot be changed"};
const R7_RESTORE_NO_ROW = {"data": []};
const R7_RESTORE_OPEN_WEEK = {"code": "23505", "hint": null, "details": null, "message": "duplicate key value violates unique constraint \"invoices_open_week_draft_uq\""};
const R7_RESTORE_BILLED_ELSEWHERE = {"code": "23505", "hint": null, "details": null, "message": "This invoice can't be restored: one of its shifts has been billed on another invoice since it was deleted"};

const RESIGN_MESSAGE = "Invoice not restored: these visits must be signed again first.";
const RESIGN_DESCRIPTION = "RV Alice on 6 Oct 2026 09:00–11:00; RV Alice on 7 Oct 2026 13:30–15:30. Their sign-offs were cleared, or don't cover the amount and support item on this invoice, so restoring it would bill them without both sign-offs. Nothing was changed. Once two people sign each visit again (Subcontractor Claims), it is billed on a new invoice line.";

describe("a refused restore of a deleted invoice, in plain words (real bodies)", () => {
  it("visits that need their sign-offs again: names each visit, says nothing changed and what to do", () => {
    expect(invoiceRestoreRefusal(R7_RESTORE_RESIGN)).toEqual({ message: RESIGN_MESSAGE, description: RESIGN_DESCRIPTION });
    // the server changed nothing: the invoice is still deleted and both visits' links are still released
    expect(R7_INV_AFTER_REFUSAL).toMatchObject({ deleted: true, links: [["invoice_deleted", false], ["invoice_deleted", false]] });
  });
  it("one visit, and a message without its closing full stop", () => {
    expect(invoiceRestoreRefusal({ message: "Re-sign these visits first, then bill them again: Sam on 1 Oct 2026 09:00–11:00." })?.description)
      .toBe("Sam on 1 Oct 2026 09:00–11:00. Their sign-offs were cleared, or don't cover the amount and support item on this invoice, so restoring it would bill them without both sign-offs. Nothing was changed. Once two people sign each visit again (Subcontractor Claims), it is billed on a new invoice line.");
    expect(invoiceRestoreRefusal({ message: "Re-sign these visits first, then bill them again: Sam on 1 Oct 2026 09:00–11:00" })?.description)
      .toMatch(/^Sam on 1 Oct 2026 09:00–11:00\. Their sign-offs/);
  });
  it("names with full stops in them are kept whole", () => {
    expect(invoiceRestoreRefusal({ message: "Re-sign these visits first, then bill them again: Mary J. Smith on 1 Oct 2026 09:00–11:00; Dr. Lee on 2 Oct 2026 10:00–12:00." })?.description)
      .toMatch(/^Mary J\. Smith on 1 Oct 2026 09:00–11:00; Dr\. Lee on 2 Oct 2026 10:00–12:00\. Their sign-offs were cleared/);
  });
  it("a visit billed on another invoice since, and an open draft for the same week", () => {
    expect(invoiceRestoreRefusal(R7_RESTORE_BILLED_ELSEWHERE)).toEqual({
      message: "Invoice not restored: one of its visits has been billed since.",
      description: "A visit on this invoice was billed on another invoice after this one was deleted, so restoring it would bill that visit twice. Nothing was changed.",
    });
    expect(invoiceRestoreRefusal(R7_RESTORE_OPEN_WEEK)).toEqual({
      message: "Invoice not restored: the participant already has a draft invoice for that week.",
      description: "A participant has one draft invoice per week, and a new one was started for that week after this one was deleted. Nothing was changed.",
    });
  });
  it("anything else is not one of these refusals (the page shows it as it is)", () => {
    expect(invoiceRestoreRefusal(R7_RESTORE_AUDITOR)).toBeNull();
    expect(invoiceRestoreRefusal({ message: "permission denied for table invoices" })).toBeNull();
    expect(invoiceRestoreRefusal({ message: "duplicate key value violates unique constraint \"invoices_pkey\"" })).toBeNull();
    expect(invoiceRestoreRefusal({ message: "Re-sign these visits first" })).toBeNull();
    expect(invoiceRestoreRefusal(null)).toBeNull();
    expect(invoiceRestoreRefusal({})).toBeNull();
  });
});

// ── The page ─────────────────────────────────────────────────────────────────────────────────────────────────────────
type Res = { data: unknown; error: unknown };
const restoreRes: { current: Res } = { current: { data: [], error: null } };
const updates: Array<{ table: string; values: unknown; ops: Array<[string, unknown[]]> }> = [];
const listReads = { invoices: 0 };
// the deleted draft the probe restored (its id), listed under its placeholder number
const INVOICE_ID = R7_RESTORE_OK.data[0].id;
const INVOICE_NAME = `DRAFT-${INVOICE_ID.slice(0, 8)}`;
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    const ops: Array<[string, unknown[]]> = [];
    let update: { table: string; values: unknown; ops: Array<[string, unknown[]]> } | null = null;
    const b: Record<string, unknown> = {};
    for (const m of ["select", "not", "order", "limit", "eq"]) b[m] = (...a: unknown[]) => { ops.push([m, a]); return b; };
    b.update = (values: unknown) => { update = { table, values, ops }; updates.push(update); return b; };
    b.then = (ok: (r: Res) => unknown, bad?: (e: unknown) => unknown) => {
      if (!update && table === "invoices") listReads.invoices += 1;
      const res: Res = update ? restoreRes.current
        : { data: table === "invoices" ? [{ id: INVOICE_ID, deleted_at: "2026-11-05T09:00:00Z", invoice_number: INVOICE_NAME }] : [], error: null };
      return Promise.resolve(res).then(ok, bad);
    };
    return b;
  };
  return { supabase: { from } };
});
vi.mock("@/lib/migrate-mutation", () => ({
  insertMutation: vi.fn(), updateMutation: vi.fn(), softDeleteMutation: vi.fn(), migrateMutation: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ tenantId: "t1" }) }));
vi.mock("@/components/ModuleHeader", () => ({ ModuleHeader: ({ title }: { title: string }) => h("h1", null, title) }));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));

import DataRecycle from "@/pages/DataRecycle";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(h(QueryClientProvider, { client: qc }, h(DataRecycle)));
}
const restore = async () => {
  const row = (await screen.findByText(INVOICE_NAME)).closest("tr")!;
  fireEvent.click(within(row).getByRole("button", { name: /Restore/ }));
};

describe("Data Recycle: restoring a deleted invoice (D22)", () => {
  beforeEach(() => {
    updates.length = 0;
    listReads.invoices = 0;
    restoreRes.current = { data: [], error: null };
    Object.values(toastMock).forEach((f) => f.mockClear());
  });

  it("a restore the server refuses (visits to re-sign) is an error in plain words, never 'restored'", async () => {
    restoreRes.current = { data: null, error: R7_RESTORE_RESIGN };
    renderPage();
    await restore();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(RESIGN_MESSAGE, { description: RESIGN_DESCRIPTION }));
    expect(toastMock.success).not.toHaveBeenCalled();
    // the restore is the one PATCH the probe sent: deleted_at back to null on that invoice, the changed row returned
    expect(updates).toEqual([{ table: "invoices", values: { deleted_at: null }, ops: [["eq", ["id", INVOICE_ID]], ["select", ["id"]]] }]);
    await waitFor(() => expect(screen.getByRole("button", { name: /Restore/ })).toBeEnabled());
  });

  it("the other refusals have their own words; an error that isn't one is shown as it is", async () => {
    renderPage();
    for (const [error, message, description] of [
      [R7_RESTORE_BILLED_ELSEWHERE, "Invoice not restored: one of its visits has been billed since.", "A visit on this invoice was billed on another invoice after this one was deleted, so restoring it would bill that visit twice. Nothing was changed."],
      [R7_RESTORE_OPEN_WEEK, "Invoice not restored: the participant already has a draft invoice for that week.", "A participant has one draft invoice per week, and a new one was started for that week after this one was deleted. Nothing was changed."],
    ] as const) {
      restoreRes.current = { data: null, error };
      await restore();
      await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith(message, { description }));
      await waitFor(() => expect(screen.getByRole("button", { name: /Restore/ })).toBeEnabled());
    }
    restoreRes.current = { data: null, error: R7_RESTORE_AUDITOR };
    await restore();
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Restore failed: auditor_read_only: Tier 1 auditor access is read-only — invoices cannot be changed"));
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it("a restore that changed no row (another organisation's record, or purged meanwhile) is not 'restored'", async () => {
    restoreRes.current = { data: R7_RESTORE_NO_ROW.data, error: null };
    renderPage();
    await restore();
    const reads = listReads.invoices;
    await waitFor(() => expect(toastMock.error).toHaveBeenCalledWith("Nothing was restored.",
      { description: "The record may have been restored or purged meanwhile, or you can't change it. The list has been refreshed." }));
    expect(toastMock.success).not.toHaveBeenCalled();
    await waitFor(() => expect(listReads.invoices).toBeGreaterThan(reads));
  });

  it("a restore the server allowed (its visits still covered) says so", async () => {
    restoreRes.current = { data: R7_RESTORE_OK.data, error: null };
    renderPage();
    await restore();
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith("Record restored"));
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});
