// Worker design → Work hub: wording and small calculations shared by the eight tabs.
import { addDays, format, parseISO, startOfWeek } from "date-fns";
import { t12, t12bare } from "@/lib/worker-shift";

export const isoDay = (d: Date) => format(d, "yyyy-MM-dd");
const day = (iso: string) => parseISO(iso);
export const mondayOf = (d: Date) => startOfWeek(d, { weekStartsOn: 1 });

/** "Mon 10 – Sun 16 Aug 2026" (months shown on both ends when the week spans two). */
export function weekLabel(weekStartIso: string): string {
  const a = day(weekStartIso), b = addDays(a, 6);
  return a.getMonth() === b.getMonth()
    ? `${format(a, "EEE d")} – ${format(b, "EEE d MMM yyyy")}`
    : `${format(a, "EEE d MMM")} – ${format(b, "EEE d MMM yyyy")}`;
}

const mer = (t: string | null) => (t && Number(t.slice(0, 2)) >= 12 ? "PM" : "AM");
/** "9:00 – 11:30 AM", or "10:00 AM – 12:00 PM" when it crosses noon. */
export function offerRange(a: string | null, b: string | null): string {
  return mer(a) === mer(b) ? `${t12bare(a)} – ${t12(b)}` : `${t12(a)} – ${t12(b)}`;
}
/** "Thu 14 Aug · 9:00 – 11:30 AM" */
export const offerWhen = (date: string, a: string | null, b: string | null) => `${format(day(date), "EEE d MMM")} · ${offerRange(a, b)}`;
export const shortDay = (date: string) => format(day(date), "EEE d MMM");

/** "NDIS · Core" → "NDIS", "Aged Care · HCP L4" → "HCP L4". */
export function fundingShort(tag: string | null | undefined): string | null {
  if (!tag) return null;
  const [head, tail] = tag.split(" · ");
  if (head === "Aged Care") return tail ?? "Aged Care";
  return head;
}

export const money = (n: number | null | undefined) =>
  `$${(Number(n) || 0).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;

export type Status = "pending" | "approved" | "declined" | "queued" | "saved";
export function statusTag(st: Status): [string, string] {
  switch (st) {
    case "queued": return ["Waiting to sync", "tag-outline"];
    case "approved": return ["Approved", "tag-neutral"];
    case "declined": return ["Declined", "tag-outline"];
    case "saved": return ["Saved", "tag-neutral"];
    default: return ["Pending", "tag-accent"];
  }
}

// ── pay slips ────────────────────────────────────────────────────────────────────────────────────
interface ShiftLine { dayType?: string; hours?: number; total?: number; amount?: number; overtime?: number; kind?: string; breakdown?: string; annual_leave_hours?: number }
export interface PayslipDetail {
  gross: number; tax: number; super: number; net: number; hours: number | null;
  breakdown: { taxBasis?: string; schadsLevel?: number | string; payPoint?: number | string; superRate?: number; salarySacrificePct?: number; salarySacrificeSuper?: number; shifts?: ShiftLine[]; reimbursements?: { km_travel?: number };
    corrections?: Array<{ reason?: string; before?: { gross_pay?: number }; after?: { gross_pay?: number } }>;
    adjustments?: Array<{ source_run_number?: string; reason?: string; delta_gross?: number }> };
}
const DAY_LABEL: Record<string, string> = { weekday: "Ordinary hours", saturday: "Saturday", sunday: "Sunday", public_holiday: "Public holiday" };

/** The design's pay slip lines, from the pay run's own breakdown. */
export function payRows(d: PayslipDetail, fund: string | null): Array<{ k: string; v: string }> {
  const b = d.breakdown ?? {};
  const level = b.schadsLevel ? ` · SCHADS L${b.schadsLevel}${b.payPoint ? `.${b.payPoint}` : ""}` : "";
  const rows: Array<{ k: string; v: string }> = [{ k: "Gross earnings", v: money(d.gross) }];
  const byDay = new Map<string, { h: number; amt: number }>();
  let other = 0;
  for (const s of b.shifts ?? []) {
    const amt = Number(s.total ?? s.amount ?? 0);
    if (s.dayType && DAY_LABEL[s.dayType]) {
      const cur = byDay.get(s.dayType) ?? { h: 0, amt: 0 };
      byDay.set(s.dayType, { h: cur.h + Number(s.hours ?? 0), amt: cur.amt + amt });
    } else other += amt;
  }
  for (const [k, lbl] of Object.entries(DAY_LABEL)) {
    const v = byDay.get(k);
    if (v && v.amt) rows.push({ k: `${lbl} (${Math.round(v.h * 100) / 100} h)${k === "weekday" ? level : ""}`, v: money(v.amt) });
  }
  if (other > 0.004) rows.push({ k: "Allowances, leave & other", v: money(other) });
  // Corrections by a manager/admin: in place before payment, or carried from an earlier PAID run.
  // Without these rows the lines would not add up to the gross after a correction.
  const signedMoney = (n: number) => (n < 0 ? `−${money(-n)}` : `+${money(n)}`);
  let corrected = 0;
  for (const c of Array.isArray(b.corrections) ? b.corrections : []) {
    const before = Number(c?.before?.gross_pay), after = Number(c?.after?.gross_pay);
    if (Number.isFinite(before) && Number.isFinite(after)) corrected += after - before;
  }
  if (Math.abs(corrected) > 0.004) rows.push({ k: "Pay correction before payment", v: signedMoney(Math.round(corrected * 100) / 100) });
  for (const a of Array.isArray(b.adjustments) ? b.adjustments : []) {
    const g = Number(a?.delta_gross ?? 0);
    if (Math.abs(g) > 0.004) rows.push({ k: `Correction to pay run ${a?.source_run_number ?? "(earlier run)"}`, v: signedMoney(g) });
  }
  const km = Number(b.reimbursements?.km_travel ?? 0);
  if (km > 0) rows.push({ k: "Travel allowance (km)", v: money(km) });
  rows.push({ k: "Tax withheld", v: `−${money(d.tax)}` });
  if (d.super) {
    const parts = [b.superRate ? `${Math.round(b.superRate * 1000) / 10}%` : null, fund ? `to ${fund}` : null].filter(Boolean);
    rows.push({ k: parts.length ? `Super (${parts.join(" ")})` : "Super", v: money(d.super) });
  }
  if (Number(b.salarySacrificeSuper) > 0) {
    rows.push({ k: b.salarySacrificePct ? `Voluntary super (${b.salarySacrificePct}% salary sacrifice)` : "Voluntary super (salary sacrifice)", v: `−${money(Number(b.salarySacrificeSuper))}` });
  }
  return rows;
}

// ── leave ────────────────────────────────────────────────────────────────────────────────────────
export const LEAVE_TYPES = [["Annual", "annual"], ["Personal", "personal"], ["FDV", "fdv"]] as const;
export const leaveTitle = (type: string) =>
  ({ annual: "Annual leave", personal: "Personal leave", sick: "Personal leave", fdv: "Family & domestic violence leave", unpaid: "Unpaid leave" } as Record<string, string>)[type] ?? "Leave";

export const EXPENSE_CATS = [["Client activity", "client_activity"], ["Consumables", "consumables"], ["Parking", "parking"]] as const;
