// Line items read off a provider invoice (extract-provider-invoice). Pure — no Deno or network — so the
// normalisation is unit-tested in vitest. Anything not clearly legible stays null: the plan manager
// fills it in the confirm dialog, where a line with a null field is shown as "to confirm".

export interface ReadLine {
  description: string | null;
  support_item_number: string | null;
  service_date: string | null;
  quantity: number | null;
  unit_price: number | null;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => {
  if (typeof v === "number") return Number.isFinite(v) && v >= 0 ? v : null;
  const s = str(v);
  if (!s) return null;
  const n = parseFloat(s.replace(/[^0-9.-]/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : null;
};
const isoDate = (v: unknown) => {
  const s = str(v);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
};
/** NDIS support item numbers look like 01_011_0107_1_1 (digits in underscore-separated groups). */
const item = (v: unknown) => {
  const s = str(v)?.toUpperCase().replace(/\s+/g, "") ?? null;
  return s && /^\d{2}_[0-9A-Z_]{3,}$/.test(s) ? s : null;
};

export function normaliseInvoiceLines(raw: unknown, max = 60): ReadLine[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l): l is Record<string, unknown> => !!l && typeof l === "object" && !Array.isArray(l))
    .slice(0, max)
    .map((l) => ({
      description: str(l.description)?.slice(0, 300) ?? null,
      support_item_number: item(l.support_item_number),
      service_date: isoDate(l.service_date),
      quantity: num(l.quantity),
      unit_price: num(l.unit_price) == null ? null : Number(num(l.unit_price)!.toFixed(2)),
    }));
}

/** A line the plan manager has to finish by hand (something unreadable). */
export const lineNeedsConfirming = (l: ReadLine) =>
  !l.support_item_number || !l.service_date || l.quantity == null || l.unit_price == null;

/** Plain-language issues for the confirm dialog. total = GST-inclusive, tax = GST. */
export function lineIssues(lines: ReadLine[], total: number | null, tax: number | null): string[] {
  const out: string[] = [];
  if (lines.length === 0) return ["No line items could be read — enter each line from the document."];
  const unread = lines.map((l, i) => (lineNeedsConfirming(l) ? i + 1 : 0)).filter(Boolean);
  if (unread.length) out.push(`Line${unread.length === 1 ? "" : "s"} ${unread.join(", ")} couldn’t be fully read — confirm ${unread.length === 1 ? "it" : "them"} against the document.`);
  if (total != null && unread.length === 0) {
    const sum = lines.reduce((s, l) => s + (l.quantity ?? 0) * (l.unit_price ?? 0), 0);
    const ex = total - (tax ?? 0);
    if (Math.abs(Math.round(sum * 100) / 100 - Math.round(ex * 100) / 100) > 0.01) {
      out.push(`The lines add up to $${sum.toFixed(2)} but the invoice is $${ex.toFixed(2)} before GST — check the quantities and prices.`);
    }
  }
  return out;
}
