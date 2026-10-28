// G5 (worker phone uploads other documents), G10 (pay slip tax basis + verified logo) and G21 (shift
// swaps): the pure rules behind the phone, the edge function and the manager screens.
import { describe, expect, it } from "vitest";
import {
  bytesMatch, checkWorkerDocument, checkWorkerDocumentMeta, isWorkerDocumentType, workerDocumentError, workerDocumentPath,
} from "../../supabase/functions/_shared/worker-document";
import { buildPayslipHtml, payslipDataFromEntry, payslipLogo, payslipTaxBasis } from "../../supabase/functions/_shared/payslip";
import { calculateWithholding } from "@/lib/payg-tax";
import { parseDocumentUploadResponse } from "@/lib/worker-document-upload";
import { docRow } from "@/lib/worker-profile";
import { workerComplianceStatus } from "@/lib/compliance-docs";
import { swapError, swapLine, type SwapRow } from "@/lib/shift-swap";

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);

describe("G5 worker document upload rules", () => {
  it("accepts PDF / JPG / PNG up to 10 MB and refuses the rest", () => {
    expect(checkWorkerDocumentMeta({ size: 1000, type: "application/pdf" })).toEqual({ ok: true, ext: "pdf" });
    expect(checkWorkerDocumentMeta({ size: 10 * 1024 * 1024, type: "image/png" })).toEqual({ ok: true, ext: "png" });
    expect(checkWorkerDocumentMeta({ size: 10 * 1024 * 1024 + 1, type: "image/png" }).ok).toBe(false);
    expect(checkWorkerDocumentMeta({ size: 0, type: "image/png" }).ok).toBe(false);
    expect(checkWorkerDocumentMeta({ size: 100, type: "image/heic" }).ok).toBe(false);
    expect(checkWorkerDocumentMeta({ size: 100, type: "text/html" }).ok).toBe(false);
  });
  it("checks the real bytes, so a renamed file is refused", () => {
    expect(bytesMatch("pdf", PDF)).toBe(true);
    expect(bytesMatch("jpg", JPG)).toBe(true);
    expect(bytesMatch("png", PNG)).toBe(true);
    expect(checkWorkerDocument({ size: PNG.length, type: "application/pdf" }, PNG).ok).toBe(false);
    expect(checkWorkerDocument({ size: JPG.length, type: "image/jpeg" }, JPG)).toEqual({ ok: true, ext: "jpg" });
  });
  it("stores under the worker's own folder with the checked extension", () => {
    const p = workerDocumentPath("t1", "e1", "pdf", "../../My Licence (front).HEIC", 42);
    expect(p).toBe("t1/e1/worker-uploads/42-My_Licence_front.pdf");
    expect(p.startsWith("t1/e1/worker-uploads/")).toBe(true);
    expect(p).not.toContain("..");
  });
  it("knows only the phone's document types", () => {
    expect(isWorkerDocumentType("drivers_licence")).toBe(true);
    expect(isWorkerDocumentType("worker_screening")).toBe(false);
  });
  it("maps refusals to plain words", () => {
    expect(workerDocumentError("invalid_expiry")).toMatch(/expiry/);
    expect(workerDocumentError("Invalid or expired session")).toMatch(/sign in/);
    expect(workerDocumentError("boom")).toMatch(/try again/);
  });
  it("only reports success for a 2xx with ok:true — everything else is an error with the server's words", () => {
    expect(parseDocumentUploadResponse(200, JSON.stringify({ ok: true, id: "d1", expiry_date: "2027-01-01" })).id).toBe("d1");
    expect(() => parseDocumentUploadResponse(200, "{}")).toThrow();
    expect(() => parseDocumentUploadResponse(400, JSON.stringify({ error: "File too large — max 10 MB." }))).toThrow("File too large — max 10 MB.");
    expect(() => parseDocumentUploadResponse(0, "")).toThrow(/No connection/);
    expect(() => parseDocumentUploadResponse(502, "<html>")).toThrow(/502/);
  });
  it("a worker's upload reads 'Awaiting manager check' until ticked off", () => {
    const base = { expiry_date: "2027-03-01", issued_date: null, status: "pending_review", verified: false, source: "worker_mobile", scan: "pending" };
    expect(docRow(base, "2026-10-02").tag).toBe("Awaiting manager check");
    expect(docRow({ ...base, status: "valid", verified: true }, "2026-10-02").tag).toBe("Checked");
    expect(docRow({ ...base, scan: "infected" }, "2026-10-02").tag).toBe("Failed virus scan");
    expect(docRow({ ...base, expiry_date: "2026-01-01" }, "2026-10-02").tag).toBe("Expired");
  });
  it("an unchecked upload never makes a required document count as on file", () => {
    const r = workerComplianceStatus(["drivers_licence"], [{ document_type: "drivers_licence", expiry_date: "2028-01-01", status: "pending_review" }], { todayISO: "2026-10-02" });
    expect(r.docs[0].state).toBe("awaiting_check");
    expect(r.compliant).toBe(false);
    const ok = workerComplianceStatus(["drivers_licence"], [
      { document_type: "drivers_licence", expiry_date: "2028-01-01", status: "pending_review" },
      { document_type: "drivers_licence", expiry_date: "2027-06-01", status: "valid" },
    ], { todayISO: "2026-10-02" });
    expect(ok.docs[0].state).toBe("valid");
    expect(ok.docs[0].expiryDate).toBe("2027-06-01");
  });
});

describe("G10 pay slip tax basis", () => {
  const decl = { tfn_status: "provided" as const, residency: "resident" as const, claims_tax_free_threshold: true, has_study_loan: false, declared_at: "2026-09-01T00:00:00Z" };
  const asOf = new Date("2026-10-02T00:00:00Z");
  it("prints the basis the engine records for each case", () => {
    const cases: Array<[Parameters<typeof calculateWithholding>[2], RegExp, RegExp | null]> = [
      [{ ...decl, tfn_status: "not_provided" }, /^No TFN quoted — 47% flat$/, /flat no-TFN rate/],
      [{ ...decl, tfn_status: "applied", claims_tax_free_threshold: false, declared_at: "2026-09-25T00:00:00Z" }, /TFN applied for/, /28 days/],
      [{ ...decl, residency: "foreign", claims_tax_free_threshold: false }, /^Foreign resident$/, null],
      [{ ...decl, residency: "working_holiday", claims_tax_free_threshold: false }, /^Working holiday maker$/, null],
      [{ ...decl, has_study_loan: true }, /study loan/, null],
      [null, /^No TFN declaration on file/, /declaration/],
    ];
    for (const [d, text, advice] of cases) {
      const w = calculateWithholding(1500, 26, d, asOf);
      const line = payslipTaxBasis(w.basis)!;
      expect(line.text).toMatch(text);
      if (advice) expect(line.advice).toMatch(advice); else expect(line.advice).toBeNull();
    }
  });
  it("prints nothing for entries from before the engine recorded a basis", () => {
    expect(payslipTaxBasis(undefined)).toBeNull();
    expect(payslipTaxBasis("")).toBeNull();
  });
  it("puts the basis and the verified logo on the pay slip HTML, escaped", () => {
    const run = { run_number: "PAY-1", period_start: "2026-09-01", period_end: "2026-09-14", approved_at: "2026-09-16T01:00:00Z" };
    const entry = { gross_pay: 1000, tax_amount: 470, super_amount: 120, net_pay: 530, breakdown_json: { taxBasis: "no TFN quoted — 47% flat", shifts: [] } };
    const html = buildPayslipHtml(payslipDataFromEntry({ entry, run, tenant: { name: "Harbour <Care>" }, employee: { full_name: "Ann" },
      branding: { logo_url: "https://cdn.example.com/logo.png?a=1&b=2", verified: true } }));
    expect(html).toContain("Tax worked out as");
    expect(html).toContain("No TFN quoted — 47% flat");
    expect(html).toContain('<img src="https://cdn.example.com/logo.png?a=1&amp;b=2"');
    expect(html).toContain("Harbour &lt;Care&gt; logo");
    const plain = buildPayslipHtml(payslipDataFromEntry({ entry: { ...entry, breakdown_json: { shifts: [] } }, run, tenant: { name: "X" }, employee: null,
      branding: { logo_url: "https://cdn.example.com/logo.png", verified: false } }));
    expect(plain).not.toContain("<img");
    expect(plain).not.toContain("Tax worked out as");
  });
  it("uses a logo only when verified and https", () => {
    expect(payslipLogo({ logo_url: "https://a.example/l.png", verified: true })).toBe("https://a.example/l.png");
    expect(payslipLogo({ logo_url: "http://a.example/l.png", verified: true })).toBeNull();
    expect(payslipLogo({ logo_url: "javascript:alert(1)", verified: true })).toBeNull();
    expect(payslipLogo({ logo_url: "https://a.example/l.png", verified: false })).toBeNull();
    expect(payslipLogo(null)).toBeNull();
  });
});

describe("G21 shift swap wording", () => {
  const row: SwapRow = { id: "r", status: "pending_manager", mine: true, shift_id: "s", shift: "Tue 14 Oct, 9:00am–1:00pm", return_shift: null,
    other_name: "Ben", note: null, decision_reason: null, created_at: "2026-10-02T00:00:00Z", decided_at: null };
  it("says who was asked and what happened", () => {
    expect(swapLine(row).title).toBe("You asked Ben to take Tue 14 Oct, 9:00am–1:00pm");
    expect(swapLine(row).tag).toBe("With manager");
    expect(swapLine({ ...row, status: "declined", decision_reason: "No cover" }).sub).toMatch(/No cover.*unchanged/);
    expect(swapLine({ ...row, mine: false, other_name: "Ann", return_shift: "Thu 16 Oct, 2:00pm–6:00pm" }).title).toMatch(/^Ann asked you to take .*for your Thu/);
  });
  it("maps refusals to plain words", () => {
    expect(swapError("swap_blocked: that colleague isn't available for this shift")).toBe("That colleague isn't available for this shift");
    expect(swapError("shift_not_swappable")).toMatch(/can't be swapped/);
    expect(swapError("swap_already_pending")).toMatch(/already/);
    expect(swapError("reason_required")).toMatch(/reason/);
  });
  it("shows the database's own roster refusals instead of a generic error", () => {
    const clash = "This worker already has a shift at that time (Mon 03 Nov 22:00 to 06:00, with Sam Lee). A worker can only be on one shift at a time — move or reassign one of them.";
    expect(swapError(clash)).toBe(clash);
    const screening = "Cannot roster this worker: NDIS worker screening expired (screening gate — no role may override; renew the document or choose another worker)";
    expect(swapError(screening)).toBe(screening);
    expect(swapError("swap_blocked: Ben Swap already has a shift at that time")).toBe("Ben Swap already has a shift at that time");
    const noHours = "A shift can't start and end at the same time (09:00). Set its real hours before rostering a worker.";
    expect(swapError(noHours)).toBe(noHours);
    const foreign = "That worker isn't part of this organisation, so they can't be rostered on its shifts.";
    expect(swapError(foreign)).toBe(foreign);
    expect(swapError("swap_blocked: the shift has no hours set (it starts and ends at 09:00)")).toBe("The shift has no hours set (it starts and ends at 09:00)");
    expect(swapError("some internal failure")).toBe("Something went wrong — try again.");
  });
});
