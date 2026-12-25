import { supabase } from "@/integrations/supabase/client";
import { dbRpc } from "@/integrations/supabase/db";

/**
 * Imported invoices (CSV import and Data Exchange), the way the server allows
 * (20261224220400_invoices_payments_server.sql): created as a manual draft with one line carrying the file's
 * amounts (a manual invoice's amounts come from its lines), then given the file's status, and a paid one
 * settled by a recorded payment for what is still owed.
 */

const ISSUED = ["sent", "approved", "overdue", "disputed", "hold"];

const cents = (v: number) => Math.round(Number((v * 100).toPrecision(12))) / 100;

/**
 * The id of an imported invoice's line, worked out from the invoice's id (its first eight hex digits under a
 * fixed mask: distinct invoices, distinct ids, and still a valid uuid). A second line for the same invoice (a
 * re-run, or two imports at once) collides on the primary key, and a line with this id marks an invoice an
 * import made.
 */
export function importLineId(invoiceId: string): string {
  const head = (parseInt(invoiceId.slice(0, 8), 16) ^ 0x5ec8b1e7) >>> 0;
  return head.toString(16).padStart(8, "0") + invoiceId.slice(8);
}

/**
 * The one line an imported invoice carries, so the server's totals are the file's: its subtotal, at the tax
 * rate that gives back the file's tax (the server rounds the line's tax to the cent, which returns it).
 * Written directly, not through the module-action limiter: one line per invoice of a long file would
 * otherwise run into its per-minute cap part-way through. Returns false when the invoice already has it.
 */
export async function addImportedInvoiceLine(tenantId: string, invoiceId: string, subtotal: number, tax = 0): Promise<boolean> {
  const taxRate = subtotal !== 0 && tax !== 0 ? (tax * 100) / subtotal : 0;
  const { error } = await supabase.from("invoice_line_items").insert({
    id: importLineId(invoiceId), tenant_id: tenantId, invoice_id: invoiceId, description: "Imported invoice total",
    quantity: 1, unit_price: cents(subtotal), tax_rate: taxRate, sort_order: 0,
  } as never);
  if (error && (error as { code?: string }).code === "23505") return false;
  if (error) throw new Error(error.message);
  return true;
}

/**
 * For an invoice the CSV import updates ("update duplicates"): a manual receivable draft with no line gets
 * its imported line, so it can be issued (an earlier run may have stopped before adding it).
 */
export async function ensureImportedInvoiceLine(tenantId: string, invoiceId: string, total: number): Promise<string | null> {
  const { data: inv, error } = await supabase.from("invoices").select("status, invoice_type, source_type").eq("id", invoiceId).single();
  if (error) return `its details couldn't be read: ${error.message}`;
  const i = inv as { status?: string; invoice_type?: string | null; source_type?: string | null } | null;
  if (i?.status !== "draft" || (i.invoice_type ?? "invoice") !== "invoice" || (i.source_type ?? "manual") !== "manual") return null;
  const { count, error: countError } = await supabase.from("invoice_line_items").select("id", { count: "exact", head: true }).eq("invoice_id", invoiceId);
  if (countError) return `its lines couldn't be read: ${countError.message}`;
  if (count) return null;
  try { await addImportedInvoiceLine(tenantId, invoiceId, total, 0); return null; }
  catch (e) { return `its line couldn't be added: ${(e as Error).message}`; }
}

/** An invoice row from an import file, split into what is created now and the status applied after. */
export interface ImportedInvoice {
  row: Record<string, unknown>;
  status: string;
  subtotal: number;
  tax: number;
  /** When a paid one was paid, as near as the file says (its due date, else its date, never later than now). */
  paidAt: string | null;
}

/**
 * When an imported paid invoice was paid, as near as the file says: its due date, else its date, never later
 * than now (null: the server's now). A file has no paid date; the import day would put every historic
 * payment on one day, ahead of the real ones bank reconciliation matches.
 */
export function importedPaidAt(record: Record<string, unknown>): string | null {
  const dated = [record.due_date, record.created_at].map(readImportDate).find((d): d is Date => d !== null);
  return dated ? new Date(Math.min(dated.getTime(), Date.now())).toISOString() : null;
}

/** A date from a file: ISO (2026-03-15, a time may follow) or Australian DD/MM/YYYY; anything else is null. */
export function readImportDate(v: unknown): Date | null {
  if (v === undefined || v === null) return null;
  const s = String(v).trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s);
  let y: number, mo: number, d: number;
  if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
  else if ((m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s))) { d = +m[1]; mo = +m[2]; y = +m[3]; }
  else return null;
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d ? date : null;
}

/** An amount from a file: blank is "not given"; anything else must be a plain finite number. */
function readAmount(v: unknown): number | null | "bad" {
  if (v === undefined || v === null) return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : "bad";
  const s = String(v).trim();
  if (s === "") return null;
  if (!/^-?\d+(\.\d+)?$/.test(s)) return "bad";
  return Number(s);
}

/**
 * Prepares an imported invoice row: a manual draft whose amounts its one line will carry. Returns an error
 * for a row the app does not import (a payable is made by plan-manager intake; an invoice below $0 is a
 * credit, recorded against the invoice it corrects; an amount that isn't a number is not guessed).
 */
export function prepareImportedInvoice(record: Record<string, unknown>, tenantId: string): ImportedInvoice | { error: string } {
  const type = String(record.invoice_type ?? "invoice").trim().toLowerCase() || "invoice";
  if (type !== "invoice" && type !== "vendor_bill") {
    return { error: `an invoice of type "${String(record.invoice_type)}" is not imported (only invoice and vendor_bill)` };
  }
  const read = { total: readAmount(record.total), tax: readAmount(record.tax_amount), subtotal: readAmount(record.subtotal) };
  for (const [k, v] of Object.entries(read)) {
    if (v === "bad") return { error: `its ${k === "tax" ? "tax_amount" : k} ("${String(record[k === "tax" ? "tax_amount" : k])}") is not a plain number` };
  }
  let total = read.total as number | null;
  const tax = (read.tax as number | null) ?? 0;
  let subtotal = read.subtotal as number | null;
  if (subtotal === null) subtotal = total === null ? null : total - tax;
  if (total === null && subtotal !== null) total = subtotal + tax;
  if (subtotal === null || total === null) return { error: "it has no total" };
  // Compared in cents, as they will be stored (the server keeps each to the cent).
  subtotal = cents(subtotal); total = cents(total);
  const taxCents = cents(tax);
  if (Math.round((subtotal + taxCents - total) * 100) !== 0) {
    return { error: `its subtotal (${subtotal.toFixed(2)}) and tax (${taxCents.toFixed(2)}) don't add up to its total (${total.toFixed(2)})` };
  }
  if (total < 0 || subtotal < 0 || taxCents < 0) {
    return { error: "an invoice below $0.00 is not imported: record a credit note against the invoice it corrects" };
  }
  if (subtotal === 0 && tax !== 0) return { error: "it has tax on a $0.00 subtotal" };
  const number = String(record.invoice_number ?? "").trim();
  if (!number) return { error: "it has no invoice number" };
  const row: Record<string, unknown> = {
    ...record, invoice_number: number,
    tenant_id: tenantId, status: "draft", source_type: "manual", invoice_type: type,
    subtotal: cents(subtotal), tax_amount: cents(tax), total: cents(total),
  };
  return { row, status: String(record.status ?? "draft"), subtotal: cents(subtotal), tax: cents(tax), paidAt: importedPaidAt(record) };
}

/**
 * Gives an imported invoice its file status. Returns a note when that could not be done; the invoice itself
 * is in (as a draft or issued), and importing the row again finishes it.
 */
export async function applyImportedInvoiceStatus(id: string, status: string, paidAt: string | null = null): Promise<string | null> {
  const s = status.trim().toLowerCase();
  if (!s || s === "draft") return null;
  const target = s === "paid" ? "sent" : s;
  if (![...ISSUED, "cancelled", "rejected"].includes(target)) {
    return `imported as a draft: "${status}" is not a status the app knows`;
  }
  const { data: current, error: readError } = await supabase.from("invoices").select("status").eq("id", id).single();
  if (readError) return `imported, but its status couldn't be read: ${readError.message}`;
  let now = (current as { status?: string } | null)?.status ?? "draft";
  const owedNow = async () => {
    const { data, error } = await dbRpc<number>("invoice_outstanding", { _invoice_id: id });
    return error ? { error: error.message } : { owed: Number(data) };
  };
  if (now === "draft") {
    // A paid row with nothing to pay ($0) stays a draft: it could be issued, but never marked paid.
    if (s === "paid") {
      const o = await owedNow();
      if ("error" in o) return `imported as a draft; what it owes couldn't be read: ${o.error}`;
      if (!(o.owed > 0)) return "left as a draft: a $0.00 invoice is not marked paid";
    }
    const { error } = await supabase.from("invoices").update({ status: target as never }).eq("id", id);
    if (error) return `imported as a draft; it couldn't be marked ${target}: ${error.message}`;
    now = target;
  }
  if (s !== "paid" || !ISSUED.includes(now)) return null;
  const o = await owedNow();
  if ("error" in o) return `issued, but what is owed couldn't be read: ${o.error}`;
  if (!(o.owed > 0)) return null;
  const { error: payError } = await dbRpc("record_payment", {
    _invoice_id: id, _amount: o.owed, _method: "other", _reference: "Imported (data migration)",
    _idempotency_key: `import:${id}`, ...(paidAt ? { _paid_at: paidAt } : {}),
  });
  return payError ? `issued, but its payment couldn't be recorded: ${payError.message}` : null;
}

/** An existing invoice with the same number, as continueImportedInvoice needs it. */
export interface ExistingInvoice {
  id: string; status: string; invoice_type: string | null; source_type: string | null;
  subtotal: number | string | null; tax_amount: number | string | null; total: number | string | null;
}

/**
 * An invoice with this row's number already exists. It is finished from the file only when an import of this
 * row made it: a manual invoice of the same type and amounts that carries the import's own line (or, still a
 * draft, no line yet: an earlier run stopped before adding it). Any other invoice with the number is not
 * this row's and is left alone: { clash }. Otherwise { note }, null when nothing is left to report.
 */
export async function continueImportedInvoice(tenantId: string, existing: ExistingInvoice, prepared: ImportedInvoice): Promise<{ clash: string } | { note: string | null }> {
  const sameKind = (existing.source_type ?? "manual") === "manual" && (existing.invoice_type ?? "invoice") === prepared.row.invoice_type
    && cents(Number(existing.subtotal)) === prepared.subtotal && cents(Number(existing.tax_amount)) === prepared.tax
    && cents(Number(existing.total)) === cents(prepared.subtotal + prepared.tax);
  const clash = { clash: `an invoice numbered ${String(prepared.row.invoice_number)} already exists and is not this row's import (or its amounts differ); it was left unchanged` };
  if (!sameKind) return clash;
  let addLine = false;
  if (prepared.row.invoice_type === "invoice") {
    const { data: lines, error } = await supabase.from("invoice_line_items").select("id").eq("invoice_id", existing.id);
    if (error) return { note: `already exists; its lines couldn't be read: ${error.message}` };
    const ids = ((lines as { id: string }[] | null) ?? []).map((l) => l.id);
    if (ids.length === 0 && existing.status === "draft") addLine = true;
    else if (!(ids.length === 1 && ids[0] === importLineId(existing.id))) return clash;
  } else if (existing.status !== "draft" && !ISSUED.includes(existing.status)) {
    return { note: null };
  }
  if (addLine) {
    try { await addImportedInvoiceLine(tenantId, existing.id, prepared.subtotal, prepared.tax); }
    catch (e) { return { note: `already exists as a draft with no line, and its line couldn't be added: ${(e as Error).message}` }; }
  }
  const note = await applyImportedInvoiceStatus(existing.id, prepared.status, prepared.paidAt);
  return { note: note ? `already exists: ${note}` : null };
}
