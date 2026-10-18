// Plan manager "Claims board" (Desktop design): To Review → Awaiting Approval → Ready for Claim →
// Pending Payment → Exceptions. Built from the PM firm's real states (get_pm_claims_board +
// get_pm_intake_queue), not a free drag surface: an invoice moves between lanes only through the
// decision, claim or payment that moves it. Pure, so the lane rules are unit-tested.

export interface IntakeItem {
  id: string; status: string; extraction_status: string; created_at: string;
  provider_name: string | null; invoice_number: string | null; total: number | null;
  participant_name: string | null; rejected_reason: string | null;
  /** Set on a re-sent copy (status 'duplicate'): the number of the invoice it duplicates (E2E #22). */
  duplicate_of_number?: string | null;
}

/** One row of get_pm_claims_board — an invoice under the firm's review and what has happened to it. */
export interface BoardInvoice {
  review_id: string; invoice_id: string; invoice_number: string | null; invoice_total: number | null;
  participant_name: string | null; provider_name: string | null; provider_affiliated: boolean;
  decision: string; decided_at: string | null; created_at: string;
  /** The provider has been paid (payment run marked paid). */
  invoice_paid: boolean;
  /** Open (draft) payment run the invoice sits in. */
  payment_run: string | null;
  /** rejected_lines counts open rejections only — lines the invoice hasn't been claimed again since. */
  draft_lines: number; exported_lines: number; paid_lines: number; rejected_lines: number;
  reject_code: string | null; claimed_at: string | null; ndia_paid: number | null;
  line_count: number; problem_lines: number;
}

export type LaneId = "to_review" | "awaiting_approval" | "ready_for_claim" | "pending_payment" | "exceptions";
export type CardTone = "accent" | "neutral" | "outline";
/** What the card's action does — the board maps each to a button. */
export type CardAction = "enter" | "decide" | "draft_claim" | "export" | "pay_provider" | "fix_rejection" | "view_rejection";

export interface BoardCard {
  key: string;
  title: string;
  sub: string;
  tag: string | null;
  tone: CardTone;
  action?: CardAction;
  /** Review id for cards a decision can move (awaiting approval / queried). */
  reviewId?: string;
  invoiceId?: string;
  affiliated?: boolean;
}
export interface Lane { id: LaneId; name: string; cards: BoardCard[] }

export const LANES: Array<[LaneId, string]> = [
  ["to_review", "To Review"],
  ["awaiting_approval", "Awaiting Approval"],
  ["ready_for_claim", "Ready for Claim"],
  ["pending_payment", "Pending Payment"],
  ["exceptions", "Exceptions"],
];

const aud = (n: number | null) => (n == null ? "—" : `$${Number(n).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const who = (...parts: Array<string | null>) => parts.filter(Boolean).join(" · ") || "—";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (iso: string) => { const [, m, d] = iso.slice(0, 10).split("-"); return `${Number(d)} ${MONTHS[Number(m) - 1]}`; };
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

const INTAKE_TAG: Record<string, [string, CardTone]> = {
  received: ["Received", "outline"],
  extracting: ["Reading…", "outline"],
  extracted: ["Extracted — review", "accent"],
  needs_info: ["Needs info", "accent"],
};

/** Which lane an invoice under review sits in, and why. null = settled (off the board). */
export function placeInvoice(i: BoardInvoice): { lane: LaneId; tag: string; tone: CardTone; action?: CardAction } | null {
  if (i.decision === "pending") {
    if (i.problem_lines > 0) return { lane: "awaiting_approval", tag: `${plural(i.problem_lines, "line")} failed validation`, tone: "accent", action: "decide" };
    if (i.provider_affiliated) return { lane: "awaiting_approval", tag: "Affiliated — disclose", tone: "accent", action: "decide" };
    return { lane: "awaiting_approval", tag: i.line_count > 0 ? "Validated" : "No line items", tone: i.line_count > 0 ? "neutral" : "outline", action: "decide" };
  }
  if (i.decision === "queried") return { lane: "exceptions", tag: "Queried with provider", tone: "outline", action: "decide" };
  if (i.decision === "rejected") return { lane: "exceptions", tag: "Rejected", tone: "neutral" };
  if (i.decision !== "approved") return null;

  const live = i.draft_lines + i.exported_lines + i.paid_lines;
  if (live === 0 && i.rejected_lines > 0) return { lane: "exceptions", tag: i.reject_code ?? "NDIA rejected", tone: "accent", action: "fix_rejection" };
  if (live === 0) return { lane: "ready_for_claim", tag: i.invoice_paid ? "Provider paid — claim NDIA" : "Approved — draft claim", tone: "outline", action: "draft_claim" };
  if (i.draft_lines > 0) return { lane: "ready_for_claim", tag: `Draft · ${plural(i.draft_lines, "line")}`, tone: "neutral", action: "export" };
  if (i.exported_lines > 0) return { lane: "pending_payment", tag: i.claimed_at ? `Claimed ${shortDay(i.claimed_at)}` : "Claimed", tone: "neutral" };
  // The NDIA has paid the firm; the provider still has to be.
  if (!i.invoice_paid) {
    return i.payment_run
      ? { lane: "pending_payment", tag: `Payment run ${i.payment_run}`, tone: "neutral" }
      : { lane: "pending_payment", tag: "NDIA paid — pay provider", tone: "accent", action: "pay_provider" };
  }
  // Provider paid, but part of the claim came back rejected and hasn't been claimed again.
  if (i.rejected_lines > 0) {
    return { lane: "exceptions", tag: `${i.reject_code ?? "NDIA rejected"} · ${plural(i.rejected_lines, "line")}`, tone: "accent", action: "view_rejection" };
  }
  return null;
}

export function buildPmBoard(input: { intake: IntakeItem[]; invoices: BoardInvoice[] }): Lane[] {
  const lanes = new Map<LaneId, BoardCard[]>(LANES.map(([id]) => [id, []]));
  const push = (id: LaneId, c: BoardCard) => lanes.get(id)!.push(c);

  for (const i of input.intake) {
    if (i.status === "converted") continue; // now an invoice — it appears through its review
    const title = `${i.invoice_number ?? "No number"} · ${aud(i.total)}`;
    if (i.status === "rejected") {
      push("exceptions", { key: `in-${i.id}`, title, sub: who(i.provider_name, i.participant_name, i.rejected_reason), tag: "Rejected at intake", tone: "neutral" });
      continue;
    }
    if (i.status === "duplicate") {
      // A re-sent copy is never entered; it waits in Exceptions until someone dismisses it (or corrects a misread).
      push("exceptions", { key: `in-${i.id}`, title, sub: who(i.provider_name, `copy of ${i.duplicate_of_number ?? i.invoice_number ?? "an invoice already received"}`), tag: "Duplicate — not entered", tone: "accent", action: "enter" });
      continue;
    }
    const [tag, tone] = INTAKE_TAG[i.status] ?? [i.status, "outline"];
    push("to_review", { key: `in-${i.id}`, title, sub: who(i.participant_name, i.provider_name), tag: i.extraction_status === "failed" ? "Read failed — enter manually" : tag, tone, action: "enter" });
  }

  for (const i of input.invoices) {
    const p = placeInvoice(i);
    if (!p) continue;
    push(p.lane, {
      key: `inv-${i.invoice_id}`,
      title: `${i.invoice_number ?? "Invoice"} · ${aud(i.invoice_total)}`,
      sub: who(i.participant_name, i.provider_name),
      tag: p.tag, tone: p.tone, action: p.action,
      reviewId: p.action === "decide" ? i.review_id : undefined,
      invoiceId: i.invoice_id, affiliated: i.provider_affiliated,
    });
  }

  return LANES.map(([id, name]) => ({ id, name, cards: lanes.get(id)! }));
}
