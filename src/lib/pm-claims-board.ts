// Plan manager "Claims board" (Desktop design) built from the PM firm's real states, not a free
// drag surface: an invoice moves between lanes only through the decisions that move it — intake
// conversion, review decision, payment run, payment. Pure, so the lane rules are unit-tested.

export interface IntakeItem {
  id: string; status: string; extraction_status: string; created_at: string;
  provider_name: string | null; invoice_number: string | null; total: number | null;
  participant_name: string | null; rejected_reason: string | null;
}
export interface ReviewItem {
  review_id: string; invoice_id: string; invoice_number: string | null; invoice_total: number | null;
  participant_name: string | null; provider_name: string | null; provider_affiliated: boolean;
  decision: string; created_at: string;
}
export interface PayableItem {
  invoice_id: string; invoice_number: string | null; total: number | null; participant_name: string | null;
  provider_name: string | null; provider_affiliated: boolean; due_date: string | null;
}
export interface BatchItem { invoice_id: string; invoice_number: string | null; provider_name: string | null; participant_name: string | null; amount: number | null }
export interface Batch {
  id: string; batch_number: string | null; status: string; item_count: number; total_amount: number | null;
  payment_reference: string | null; paid_at: string | null; created_at: string;
}

export type LaneId = "to_review" | "awaiting_approval" | "ready_to_pay" | "in_payment_run" | "paid" | "exceptions";
export type CardTone = "accent" | "neutral" | "outline";

export interface BoardCard {
  key: string;
  title: string;
  sub: string;
  tag: string | null;
  tone: CardTone;
  /** Review id for cards a decision can move (awaiting approval / queried). */
  reviewId?: string;
  invoiceId?: string;
  affiliated?: boolean;
}
export interface Lane { id: LaneId; name: string; cards: BoardCard[] }

const LANES: Array<[LaneId, string]> = [
  ["to_review", "To review"],
  ["awaiting_approval", "Awaiting approval"],
  ["ready_to_pay", "Ready to pay"],
  ["in_payment_run", "In payment run"],
  ["paid", "Paid"],
  ["exceptions", "Exceptions"],
];

const aud = (n: number | null) => (n == null ? "—" : `$${Number(n).toLocaleString("en-AU", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const who = (...parts: Array<string | null>) => parts.filter(Boolean).join(" · ") || "—";

const INTAKE_TAG: Record<string, [string, CardTone]> = {
  received: ["Received", "outline"],
  extracting: ["Reading…", "outline"],
  extracted: ["Extracted — review", "accent"],
  needs_info: ["Needs info", "accent"],
};

export function buildPmBoard(input: {
  intake: IntakeItem[]; reviews: ReviewItem[]; payable: PayableItem[];
  openBatchItems: Array<BatchItem & { batch: Batch }>; paidBatches: Batch[];
}): Lane[] {
  const lanes = new Map<LaneId, BoardCard[]>(LANES.map(([id]) => [id, []]));
  const push = (id: LaneId, c: BoardCard) => lanes.get(id)!.push(c);

  for (const i of input.intake) {
    if (i.status === "converted") continue; // now an invoice — it appears through its review
    if (i.status === "rejected") {
      push("exceptions", { key: `in-${i.id}`, title: `${i.provider_name ?? "Unknown provider"} — ${i.invoice_number ?? "no number"} · ${aud(i.total)}`, sub: who(i.participant_name, i.rejected_reason), tag: "Rejected at intake", tone: "neutral" });
      continue;
    }
    const [tag, tone] = INTAKE_TAG[i.status] ?? [i.status, "outline"];
    push("to_review", { key: `in-${i.id}`, title: `${i.provider_name ?? "Unknown provider"} — ${i.invoice_number ?? "no number"} · ${aud(i.total)}`, sub: who(i.participant_name), tag: i.extraction_status === "failed" ? "Read failed — enter manually" : tag, tone });
  }

  for (const r of input.reviews) {
    const base = { title: `${r.invoice_number ?? "Invoice"} · ${aud(r.invoice_total)}`, sub: who(r.participant_name, r.provider_name), reviewId: r.review_id, invoiceId: r.invoice_id, affiliated: r.provider_affiliated };
    if (r.decision === "pending") push("awaiting_approval", { key: `rv-${r.review_id}`, ...base, tag: r.provider_affiliated ? "Affiliated — disclose" : null, tone: "accent" });
    else if (r.decision === "queried") push("exceptions", { key: `rv-${r.review_id}`, ...base, tag: "Queried with provider", tone: "outline" });
    else if (r.decision === "rejected") push("exceptions", { key: `rv-${r.review_id}`, ...base, reviewId: undefined, tag: "Rejected", tone: "neutral" });
    // approved: shown by the payable / payment-run lanes below, which carry the money state; once
    // paid it is represented by its batch in the Paid lane.
  }

  for (const p of input.payable) {
    push("ready_to_pay", { key: `pay-${p.invoice_id}`, title: `${p.invoice_number ?? "Invoice"} · ${aud(p.total)}`, sub: who(p.participant_name, p.provider_name), tag: p.due_date ? `Due ${p.due_date}` : null, tone: "neutral", invoiceId: p.invoice_id });
  }
  for (const b of input.openBatchItems) {
    push("in_payment_run", { key: `run-${b.batch.id}-${b.invoice_id}`, title: `${b.invoice_number ?? "Invoice"} · ${aud(b.amount)}`, sub: who(b.participant_name, b.provider_name), tag: b.batch.batch_number ?? "Payment run", tone: "neutral", invoiceId: b.invoice_id });
  }
  for (const b of input.paidBatches) {
    push("paid", { key: `paid-${b.id}`, title: `${b.batch_number ?? "Payment run"} · ${aud(b.total_amount)}`, sub: `${b.item_count} invoice${b.item_count === 1 ? "" : "s"}${b.payment_reference ? ` · ref ${b.payment_reference}` : ""}`, tag: b.paid_at ? `Paid ${b.paid_at.slice(0, 10)}` : "Paid", tone: "neutral" });
  }

  return LANES.map(([id, name]) => ({ id, name, cards: lanes.get(id)! }));
}
