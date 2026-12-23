// Plan manager — invoice lines (intake entry and NDIA claim drafting), plan funds and remittance advice.
// Pure helpers for the intake confirm dialog, the draft-claim prefill and the claims board; unit-tested.
import type { ClaimLineInput } from "@/hooks/use-pm-ndia";

/** One line as the plan manager edits it (strings, straight from inputs). */
export interface EntryLine {
  description: string;
  support_item_number: string;
  service_date: string;
  quantity: string;
  unit_price: string;
}

/** A line read off the document (get_pm_intake_queue.extracted_lines). */
export interface ExtractedLine {
  description: string | null;
  support_item_number: string | null;
  service_date: string | null;
  quantity: number | null;
  unit_price: number | null;
  unit?: string | null;
  price_cap: number | null;
}

export const blankEntryLine = (date = ""): EntryLine => ({ description: "", support_item_number: "", service_date: date, quantity: "", unit_price: "" });

export function entryLinesFrom(extracted: ExtractedLine[] | null | undefined, fallback: { item: string | null; date: string | null }): EntryLine[] {
  if (extracted && extracted.length) {
    return extracted.map((l) => ({
      description: l.description ?? "",
      support_item_number: l.support_item_number ?? "",
      service_date: l.service_date ?? fallback.date ?? "",
      quantity: l.quantity == null ? "" : String(l.quantity),
      unit_price: l.unit_price == null ? "" : String(l.unit_price),
    }));
  }
  // Nothing itemised was read: one line with what is known. Quantity and price stay blank — putting the
  // whole amount on one unit is exactly what made Validation compare a total against an hourly cap.
  return [{ ...blankEntryLine(fallback.date ?? ""), support_item_number: fallback.item ?? "" }];
}

const n = (s: string) => (s.trim() === "" ? NaN : Number(s));
export const lineAmount = (l: EntryLine) => {
  const q = n(l.quantity); const p = n(l.unit_price);
  return Number.isFinite(q) && Number.isFinite(p) ? Math.round(q * p * 100) / 100 : 0;
};

/** What is missing on a line before it can be entered (empty = complete). Item may be blank: the invoice
 *  is recorded as billed, and Validation then shows it as "no support item". */
export function lineProblems(l: EntryLine, today: string): string[] {
  const out: string[] = [];
  const q = n(l.quantity); const p = n(l.unit_price);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(l.service_date)) out.push("service date");
  else if (l.service_date > today) out.push("service date is in the future");
  if (!(q > 0)) out.push("quantity");
  if (!(p >= 0) || l.unit_price.trim() === "") out.push("unit price");
  return out;
}

export interface EntryCheck { linesTotal: number; exGst: number; matches: boolean; incomplete: number[] }

export function checkEntry(lines: EntryLine[], total: string, gst: string, today: string): EntryCheck {
  const linesTotal = Math.round(lines.reduce((s, l) => s + (Number(l.quantity) || 0) * (Number(l.unit_price) || 0), 0) * 100) / 100;
  const exGst = Math.round(((Number(total) || 0) - (Number(gst) || 0)) * 100) / 100;
  return {
    linesTotal, exGst,
    matches: Math.abs(linesTotal - exGst) <= 0.01,
    incomplete: lines.map((l, i) => (lineProblems(l, today).length ? i : -1)).filter((i) => i >= 0),
  };
}

export const toLinePayload = (lines: EntryLine[]) => lines.map((l) => ({
  description: l.description.trim() || null,
  support_item_number: l.support_item_number.trim().toUpperCase() || null,
  service_date: l.service_date,
  quantity: Number(l.quantity),
  unit_price: Number(l.unit_price),
}));

/** The design's card line: "04_104_0125_6_1 × 3 @ $67.56 ✓ within cap · … · 1 line to confirm". */
export function extractedSummary(lines: ExtractedLine[]): string | null {
  if (!lines.length) return null;
  const aud = (v: number) => `$${v.toFixed(2)}`;
  const parts = lines.slice(0, 4).map((l) => {
    const head = `${l.support_item_number ?? "no item"}${l.quantity != null ? ` × ${l.quantity}` : ""}${l.unit_price != null ? ` @ ${aud(l.unit_price)}` : ""}`;
    if (l.unit_price == null || !l.support_item_number) return head;
    if (l.price_cap == null) return `${head} (no cap)`;
    return l.unit_price > l.price_cap ? `${head} ✗ over cap ${aud(l.price_cap)}` : `${head} ✓ within cap`;
  });
  const more = lines.length > 4 ? ` · +${lines.length - 4} more` : "";
  const unread = lines.filter((l) => !l.support_item_number || !l.service_date || l.quantity == null || l.unit_price == null).length;
  return `${parts.join(" · ")}${more}${unread ? ` · ${unread} line${unread === 1 ? "" : "s"} to confirm` : ""}`;
}

/** An invoice line as get_pm_invoice_lines returns it. */
export interface InvoiceLine {
  line_id: string; description: string | null; support_item_number: string | null; service_date: string | null;
  quantity: number | null; unit_price: number | null; unit: string | null;
  /** GST rate on the line (10 = taxable, 0 = GST-free). Older rows may not carry it. */
  tax_rate?: number | null;
}

/** Draft-claim lines from the invoice's own lines: hourly items (unit H) claim hours, the rest quantity.
 *  A line the provider charged GST on starts as P1 (taxable), everything else P2 (GST-free); the unit price
 *  is the provider's GST-exclusive rate, and the dialog asks the plan manager to check taxable lines. */
export function claimLinesFromInvoice(lines: InvoiceLine[], today: string): ClaimLineInput[] {
  return lines.map((l) => {
    const date = l.service_date ?? today;
    const hourly = (l.unit ?? "").toUpperCase() === "H";
    const qty = l.quantity == null ? null : Number(l.quantity);
    return {
      support_item_number: l.support_item_number ?? "",
      delivered_from: date, delivered_to: date,
      hours: hourly ? qty : null, quantity: hourly ? null : qty,
      unit_price: Number(l.unit_price ?? 0), geography: "national", gst_code: Number(l.tax_rate ?? 0) > 0 ? "P1" : "P2",
      provider_registered: false,
    };
  });
}

/** Plan funds on an Awaiting Approval card. */
export interface InvoiceFunds { invoice_id: string; invoice_total: number | null; live_categories: number; remaining: number | null }

export function fundsTag(f: InvoiceFunds | undefined): { label: string; tone: "neutral" | "accent" | "outline" } | null {
  if (!f) return null;
  if (f.live_categories === 0) return { label: "No plan budgets loaded", tone: "outline" };
  const left = Number(f.remaining ?? 0); const due = Number(f.invoice_total ?? 0);
  const aud = (v: number) => `$${v.toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  return left >= due ? { label: `Plan funds ✓ — ${aud(left)} left across budgets`, tone: "neutral" } : { label: `Plan funds short — ${aud(left)} left across budgets`, tone: "accent" };
}

/** Coordinator sign-off on the shifts behind a platform invoice (get_pm_invoice_coordinator_release). */
export interface CoordinatorRelease { invoice_id: string; shifts: number; released: number; last_released_at: string | null }

export function releaseTag(r: CoordinatorRelease | undefined): { label: string; tone: "neutral" | "accent" | "outline" } | null {
  if (!r || r.shifts === 0) return null;
  if (r.released >= r.shifts) return { label: r.shifts === 1 ? "Coordinator released ✓" : `Coordinator released all ${r.shifts} shifts ✓`, tone: "neutral" };
  if (r.released === 0) return { label: "Not yet released by the coordinator", tone: "outline" };
  return { label: `Coordinator released ${r.released} of ${r.shifts} shifts`, tone: "outline" };
}
