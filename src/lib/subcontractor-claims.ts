// Pure rules for the PRTCAS subcontractor claims screen (src/pages/SubcontractorClaims.tsx). Kept free of React
// and Supabase so they are unit-tested (src/test/subcontractor-claims.test.ts).
//
// The database is the boundary: get_subcontractor_review_claims() says which sign-off the caller would record
// (next_leg_for_me) and review_subcontractor_claim() records it. Everything here only decides what to show.
//
// Two delivery models (docs/business-rules.md, BR-1):
//   - space:  the visit is a PRTCAS shift. The two sign-offs live on the shift and the amount is the shift's price.
//   - mirror: the visit was delivered from the subcontractor's own workspace. The claim carries the two sign-offs
//             and the approved amount; both sign-offs must agree on the same amount.
import { refusalText } from "@/lib/billing-week";
import { rpcMessage } from "@/lib/admin-design";

export type DeliveryModel = "space" | "mirror";
export type ClaimLeg = "coordinator" | "prtcas";

/** One row of get_subcontractor_review_claims(). */
export type ReviewClaim = {
  id: string; participant_id: string; entity_id: string; shift_date: string | null; hours: number | null;
  service_type: string | null; status: string; created_at: string;
  participant_name: string | null; is_complex: boolean | null;
  entity_legal_name: string | null; entity_trading_name: string | null;
  delivery_model: DeliveryModel | null;
  /** The estimate staged with the claim (the shift's roster-time revenue estimate). A suggestion, never approved. */
  est_amount: number | string | null;
  /** Space only: the shift's price x the claim's hours. */
  shift_amount: number | string | null;
  /** Mirror only: the amount the first sign-off approved. */
  approved_gross: number | string | null;
  coordinator_done: boolean | null;
  prtcas_done: boolean | null;
  signed_by_me: ClaimLeg | null;
  /** What review_subcontractor_claim would record for the caller now; null whenever blocked_reason is set. */
  next_leg_for_me: ClaimLeg | null;
  /** Mirror only: the NDIS support item the sign-offs agreed (once a leg exists), else the item the first sign-off
   *  would record. Only a price-guide item current at the visit date counts; null = no item. */
  approved_item: string | null;
  /** Why the caller can't sign now (the review's own refusal), or the code auditor_login_cannot_sign. */
  blocked_reason: string | null;
};

/** The jsonb review_subcontractor_claim() returns. */
export type ReviewResult = {
  /** billing_retried: a space shift already had both sign-offs, so billing ran again and no leg was recorded. */
  status: "leg_recorded" | "authorized" | "rejected" | "billing_retried" | string;
  model: DeliveryModel | null;
  leg: ClaimLeg | null;
  coordinator_done: boolean | null;
  prtcas_done: boolean | null;
  approved_gross: number | string | null;
  /** Mirror only: the support item now agreed (null = none). */
  approved_item?: string | null;
  amount_reset: boolean | null;
  /** Mirror only: the visit's support item changed since the earlier sign-off, so that sign-off was cleared. */
  item_reset?: boolean | null;
  remittance_id: string | null;
  invoice_id: string | null;
  invoice_number: string | null;
  /** bill_completed_shift's result (space only), or {billed: false, reason: 'billing_failed'}. */
  billing: BillingResult | null;
  billing_reason: string | null;
};

/** The part of bill_completed_shift's result the screen reads. */
export type BillingResult = {
  billed?: boolean; reason?: string; invoice_number?: string | null; existing?: boolean;
  /** What the line bills: the same figure the claims list shows as the space amount. */
  total?: number | string | null;
};

export type ToastSpec = { tone: "success" | "warning" | "info"; message: string; description?: string };

export const aud = (n: number) => new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD" }).format(n || 0);

/** Postgres numeric round(x, 2): half away from zero on the decimal digits (12.345 → 12.35, which
 *  Math.round(12.345 * 100) gets wrong because 1234.4999… is what binary floating point holds). */
export function round2(n: number): number {
  if (!Number.isFinite(n)) return n;
  const a = Math.abs(n);
  const s = String(a);
  const r = s.includes("e") ? Math.round(a * 100) / 100 : Number(`${Math.round(Number(`${s}e2`))}e-2`);
  return n < 0 ? -r : r;
}

/** numeric columns can arrive as a number or a string; anything else is no amount. */
export function asAmount(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function modelOf(c: Pick<ReviewClaim, "delivery_model">): DeliveryModel | null {
  return c.delivery_model === "space" || c.delivery_model === "mirror" ? c.delivery_model : null;
}

export const MODEL_LABEL: Record<DeliveryModel, string> = {
  space: "PRTCAS space",
  mirror: "Own workspace",
};

export const MODEL_HINT: Record<DeliveryModel, string> = {
  space: "Delivered in the subcontractor's PRTCAS space. The sign-offs go on the shift and the amount comes from the shift's price.",
  mirror: "Delivered from the subcontractor's own workspace. The sign-offs and the approved amount go on the claim.",
};

export const LEG_LABEL: Record<ClaimLeg, string> = { coordinator: "Coordinator", prtcas: "PRTCAS" };
/** The leg's name inside a sentence. */
export const LEG_NAME: Record<ClaimLeg, string> = { coordinator: "coordinator", prtcas: "PRTCAS" };
export const SIGN_LABEL: Record<ClaimLeg, string> = { coordinator: "Sign as coordinator", prtcas: "Sign as PRTCAS" };

const otherLeg = (leg: ClaimLeg): ClaimLeg => (leg === "coordinator" ? "prtcas" : "coordinator");
/** Who must sign a leg, as the subject of a sentence. */
const SIGNER: Record<ClaimLeg, string> = { coordinator: "a coordinator", prtcas: "PRTCAS" };

export type ClaimAmount = { value: number | null; note: string };

/** The amount a row shows: the shift's price (space), else the approved amount, else the suggestion (mirror). */
export function claimAmount(c: ReviewClaim): ClaimAmount {
  const model = modelOf(c);
  if (model === "space") {
    const v = asAmount(c.shift_amount);
    return { value: v, note: v === null ? "The shift has no price, or the claim has no hours" : "From the shift's price" };
  }
  if (model === "mirror") {
    const approved = asAmount(c.approved_gross);
    if (approved !== null) return { value: approved, note: "Approved at the first sign-off" };
    const est = asAmount(c.est_amount);
    if (est !== null) return { value: est, note: "Suggested — not approved yet" };
    return { value: null, note: "No amount suggested" };
  }
  return { value: null, note: "Delivery type didn't load" };
}

/** The support item a mirror row shows (null for space, whose item is the shift's own). */
export function claimItem(c: ReviewClaim): string | null {
  if (modelOf(c) !== "mirror") return null;
  const item = c.approved_item?.trim();
  if (!item) return "No NDIS support item";
  return `${c.coordinator_done || c.prtcas_done ? "Agreed item" : "Item"} ${item}`;
}

export type LegChip = { leg: ClaimLeg; label: string; done: boolean; mine: boolean };

export function legChips(c: ReviewClaim): LegChip[] {
  return (["coordinator", "prtcas"] as const).map((leg) => {
    const done = !!(leg === "coordinator" ? c.coordinator_done : c.prtcas_done);
    const mine = c.signed_by_me === leg;
    return { leg, done, mine, label: `${LEG_LABEL[leg]} ${done ? "✓" : "pending"}${mine ? " (you)" : ""}` };
  });
}

export type ClaimAction =
  | { kind: "sign"; leg: ClaimLeg; label: string }
  /** canReject: the claim can still be rejected from here even though the caller can't sign it. */
  | { kind: "blocked"; reason: string; canReject: boolean };

export const AUDITOR_CANNOT_SIGN = "auditor_login_cannot_sign";
const AUDITOR_TEXT = "Auditor logins can't sign off deliveries.";

/** Ends a server text with a full stop (the leg refusals have none; the visit re-check's text already does). */
const asSentence = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/** What the row's button does: the server's next_leg_for_me, or why the caller can't sign (blocked_reason). */
export function claimAction(c: ReviewClaim): ClaimAction {
  if (!modelOf(c)) {
    return { kind: "blocked", reason: "This claim's sign-off details didn't load — reload the page.", canReject: false };
  }
  const blocked = c.blocked_reason?.trim();
  if (blocked) {
    // An auditor login can't reject either (the review refuses both); every other refusal still allows a reject.
    if (blocked === AUDITOR_CANNOT_SIGN) return { kind: "blocked", reason: AUDITOR_TEXT, canReject: false };
    return { kind: "blocked", reason: asSentence(blocked), canReject: true };
  }
  if (c.next_leg_for_me === "coordinator" || c.next_leg_for_me === "prtcas") {
    const leg = c.next_leg_for_me;
    return { kind: "sign", leg, label: SIGN_LABEL[leg] };
  }
  // No blocked_reason (a server from before it was added): work the reason out from the legs.
  if (c.coordinator_done && c.prtcas_done) {
    // Space only: the shift is authorised but billing hasn't created the remittance yet. Rejecting the claim is
    // still possible (billing then refuses the shift; the server refuses it once the shift is on an invoice).
    return { kind: "blocked", reason: "Both sign-offs are recorded, but the shift hasn't been billed yet.", canReject: true };
  }
  if (c.signed_by_me === "coordinator" || c.signed_by_me === "prtcas") {
    const mine = c.signed_by_me;
    const other = otherLeg(mine);
    return {
      kind: "blocked", canReject: true,
      reason: `You signed the ${LEG_NAME[mine]} leg — another person must sign the ${LEG_NAME[other]} leg.`,
    };
  }
  if (c.coordinator_done && !c.prtcas_done) {
    return { kind: "blocked", reason: "Only a PRTCAS operator can sign the PRTCAS leg.", canReject: true };
  }
  return { kind: "blocked", reason: "You can't sign the open leg on this claim.", canReject: true };
}

export type ReviewMode =
  /** Space: no amount to enter — it comes from the shift's price. */
  | { kind: "space" }
  /** Mirror, no sign-off yet: the reviewer sets the amount (prefilled with the suggestion). */
  | { kind: "mirror_first" }
  /** Mirror, one sign-off given: the approved amount is shown; changing it clears that sign-off. */
  | { kind: "mirror_second"; approved: number };

export function reviewMode(c: ReviewClaim): ReviewMode | null {
  const model = modelOf(c);
  if (model === "space") return { kind: "space" };
  if (model === "mirror") {
    const approved = asAmount(c.approved_gross);
    return approved !== null ? { kind: "mirror_second", approved } : { kind: "mirror_first" };
  }
  return null;
}

/** What the amount box starts with: the approved amount, else the suggestion, else empty. Space has no box. */
export function initialGross(c: ReviewClaim): string {
  if (modelOf(c) !== "mirror") return "";
  const v = asAmount(c.approved_gross) ?? asAmount(c.est_amount);
  return v !== null && v > 0 ? round2(v).toFixed(2) : "";
}

/** A typed amount the server will accept: finite and above zero once rounded to cents. */
export function parseGross(input: string): number | null {
  const t = input.trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  const r = round2(n);
  return r > 0 ? r : null;
}

/** True when signing with this amount would clear the other person's sign-off (mirror, second leg). */
export function amountClearsOtherSignOff(c: ReviewClaim, input: string): boolean {
  const mode = reviewMode(c);
  if (mode?.kind !== "mirror_second") return false;
  const g = parseGross(input);
  return g !== null && g !== round2(mode.approved);
}

/**
 * The leg signing would record. Normally the server's next_leg_for_me. When a changed amount clears the other
 * sign-off, the server works the leg out again with both legs open — a PRTCAS operator then records the PRTCAS leg,
 * anyone else the coordinator leg — so the button must say that, not the leg it showed before the change.
 */
export function signingLeg(c: ReviewClaim, input: string, isPrtcasOperator: boolean): ClaimLeg | null {
  const action = claimAction(c);
  if (action.kind !== "sign") return null;
  if (amountClearsOtherSignOff(c, input)) return isPrtcasOperator ? "prtcas" : "coordinator";
  return action.leg;
}

/** The dialog's warning once the second signer has changed the approved amount. */
export function amountChangeWarning(leg: ClaimLeg, amount: number | null): string {
  return `Changing the amount clears the other sign-off. You'll sign the ${LEG_NAME[leg]} leg${amount !== null ? ` at ${aud(amount)}` : ""}, and ${SIGNER[otherLeg(leg)]} must then sign at that amount.`;
}

/** The fee and remittance at the flat umbrella fee, rounded the way the server rounds them. */
export function feePreview(gross: number, feeFraction: number): { gross: number; fee: number; remit: number } {
  // Integer arithmetic (cents x millionths of the fraction): a float product such as 1.25 * 0.18 = 0.22499…
  // would round the fee down where the server's numeric round(1.25 * 0.18, 2) gives 0.23.
  const g = round2(gross);
  const cents = Math.round(g * 100);
  const micro = Math.round(feeFraction * 1_000_000);
  const sign = cents < 0 ? -1 : 1;
  const feeCents = sign * Math.floor((Math.abs(cents) * micro + 500_000) / 1_000_000);
  return { gross: g, fee: feeCents / 100, remit: (cents - feeCents) / 100 };
}

/** Arguments for review_subcontractor_claim. Space never sends an amount; mirror must when authorising. */
export function reviewArgs(
  c: ReviewClaim,
  decision: "authorize" | "reject",
  o: { gross: number | null; feePct: number | null; feeTier: string | null; note: string },
): Record<string, unknown> {
  const note = o.note.trim() || null;
  const base = { _claim_id: c.id, _decision: decision, _note: note };
  if (decision === "reject" || modelOf(c) !== "mirror") {
    return { ...base, _gross: null, _fee_pct: null, _fee_tier: null };
  }
  if (o.gross === null || !(round2(o.gross) > 0)) throw new Error("Enter an amount above $0.00.");
  return { ...base, _gross: round2(o.gross), _fee_pct: o.feePct, _fee_tier: o.feeTier };
}

const CLAIM_BILLING_REASONS: Record<string, string> = {
  billing_failed: "billing failed and a billing alert was raised for the shift",
  remittance_not_created: "billing didn't create the subcontractor's remittance",
  awaiting_claim_review: "the subcontractor claim still needs both sign-offs",
  claim_rejected: "the subcontractor claim was rejected",
  claim_not_submitted: "the subcontractor hasn't submitted this visit on an invoice yet",
  billed_through_prtcas_claim: "this visit is billed through its subcontractor claim",
};

/** Why a shift wasn't billed, in words. */
export function billingReasonText(reason: string | null | undefined): string {
  if (!reason) return "no reason was given";
  return CLAIM_BILLING_REASONS[reason] ?? refusalText({ reason });
}

const sentence = (s: string) => `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;

/** A participant-week draft carries the placeholder number DRAFT-<id> until the week is issued: never show it. */
export function isDraftInvoiceNumber(n: string | null | undefined): boolean {
  return typeof n === "string" && n.trim().startsWith("DRAFT-");
}

/** Where the billed visit went, as the end of a sentence: ", invoice N", ", added to the week's draft invoice", or "". */
function invoiceTail(n: string | null | undefined): string {
  if (!n || !n.trim()) return "";
  return isDraftInvoiceNumber(n) ? ", added to the week's draft invoice" : `, invoice ${n.trim()}`;
}

/** Whose sign-off was cleared and why, after the amount or the support item changed (mirror). */
function resetWarning(leg: ClaimLeg, res: ReviewResult): ToastSpec {
  const approved = asAmount(res.approved_gross);
  const item = res.approved_item?.trim() || null;
  const amount = !!res.amount_reset;
  const itemChanged = !!res.item_reset;
  const at = approved !== null ? ` at ${aud(approved)}` : "";
  const forItem = itemChanged ? (item ? ` for item ${item}` : " with no support item") : "";
  const what = amount && itemChanged ? "The amount and the support item changed"
    : amount ? "The amount changed" : "The visit's support item changed";
  const signAt = amount && itemChanged ? "at the new amount and item" : amount ? "at the new amount" : "for the new item";
  // Either earlier leg may have been the one cleared (the server re-picks the caller's leg), so say "earlier".
  return {
    tone: "warning",
    message: `${LEG_LABEL[leg]} sign-off recorded${at}${forItem}. ${what}, so the earlier sign-off was cleared — ${SIGNER[otherLeg(leg)]} must sign ${signAt}.`,
  };
}

/** The toast for a review_subcontractor_claim result. Anything short of a confirmed result is a warning. */
export function reviewToast(res: ReviewResult | null | undefined): ToastSpec {
  if (!res || typeof res !== "object" || typeof res.status !== "string") {
    return { tone: "warning", message: "The server didn't confirm the result — reload to check this claim." };
  }
  if (res.status === "rejected") return { tone: "success", message: "Claim rejected — this visit won't be billed." };
  if (res.status === "billing_retried") {
    // Both sign-offs were already on the shift: no leg was recorded, billing ran again and the claim isn't authorised.
    return {
      tone: "warning",
      message: "Both sign-offs were already recorded. Billing was tried again, but the shift wasn't billed.",
      description: sentence(billingReasonText(res.billing_reason ?? res.billing?.reason)),
    };
  }
  if (res.status === "leg_recorded") {
    const leg = res.leg === "coordinator" || res.leg === "prtcas" ? res.leg : null;
    if ((res.amount_reset || res.item_reset) && leg) return resetWarning(leg, res);
    if (res.coordinator_done && res.prtcas_done) {
      return {
        tone: "warning",
        message: "Both sign-offs are recorded, but the shift wasn't billed.",
        description: sentence(billingReasonText(res.billing_reason ?? res.billing?.reason)),
      };
    }
    if (!leg) return { tone: "warning", message: "The server didn't say which sign-off it recorded — reload to check this claim." };
    const waiting = otherLeg(leg);
    if (res.billing_reason) {
      return {
        tone: "warning",
        message: `${LEG_LABEL[leg]} sign-off recorded — ${SIGNER[waiting]} must sign next.`,
        description: sentence(billingReasonText(res.billing_reason)),
      };
    }
    return { tone: "success", message: `${LEG_LABEL[leg]} sign-off recorded — ${SIGNER[waiting]} must sign next.` };
  }
  if (res.status === "authorized") {
    if (res.billing && res.billing.billed === false) {
      return {
        tone: "warning",
        message: "Authorised, but the shift wasn't billed.",
        description: sentence(billingReasonText(res.billing.reason ?? res.billing_reason)),
      };
    }
    if (!res.remittance_id) {
      return {
        tone: "warning",
        message: "Authorised, but the server didn't confirm a remittance.",
        description: "Check Awaiting payment below before paying anyone.",
      };
    }
    const invoice = res.invoice_number ?? res.billing?.invoice_number ?? null;
    // The amount actually billed: the agreed amount (mirror), or the line's total from billing (space) — which can
    // differ from the roster estimate when attendance differs.
    const billed = res.model === "mirror" ? asAmount(res.approved_gross)
      : res.model === "space" ? asAmount(res.billing?.total) : null;
    return {
      tone: "success",
      message: `Authorised${billed !== null ? ` at ${aud(billed)}` : ""} — remittance created${invoiceTail(invoice)}.`,
    };
  }
  return { tone: "warning", message: `The server returned "${res.status}" — reload to check this claim.` };
}

const CLAIM_ERRORS: Record<string, string> = {
  [AUDITOR_CANNOT_SIGN]: AUDITOR_TEXT,
  already_reviewed: "This claim has already been decided — the list has been refreshed.",
  claim_not_found: "This claim no longer exists — the list has been refreshed.",
  billed_through_prtcas_claim: "This visit is billed through its subcontractor claim — sign it in the claims list.",
  unauthenticated: "Your session has ended — sign in again.",
};

/** The server's error message, in words where we know a code. */
export function reviewErrorText(msg: string | null | undefined): string {
  const m = (msg ?? "").trim();
  return CLAIM_ERRORS[m] ?? rpcMessage(m);
}

/** The jsonb authorize_shift() returns. */
export type ShiftAuthResult = {
  status: "authorized" | "rejected" | "pending" | string;
  already?: boolean;
  coordinator_done?: boolean;
  provider_done?: boolean;
  /** null until the shift is completed and authorised; {billed: false, reason: 'billing_failed'} when billing threw. */
  billing?: BillingResult | null;
};

/** The toast for an authorize_shift result on the Shift authorisations card. */
export function shiftAuthToast(res: ShiftAuthResult | null | undefined, role: "coordinator" | "provider"): ToastSpec {
  if (!res || typeof res.status !== "string") {
    return { tone: "warning", message: "The server didn't confirm the result — reload to check this shift." };
  }
  if (res.status === "authorized") {
    if (res.already) return { tone: "info", message: "This shift was already authorised." };
    if (res.billing?.billed) {
      const total = asAmount(res.billing.total);
      const n = res.billing.invoice_number?.trim() || null;
      if (isDraftInvoiceNumber(n)) {
        return { tone: "success", message: total !== null
          ? `Shift authorised — ${aud(total)} added to the week's draft invoice.`
          : "Shift authorised and added to the week's draft invoice." };
      }
      return { tone: "success", message: `Shift authorised and billed${total !== null ? ` at ${aud(total)}` : ""} (${n ?? "invoice created"}).` };
    }
    if (res.billing && res.billing.billed === false) {
      return { tone: "warning", message: "Shift authorised, but it wasn't billed.", description: sentence(billingReasonText(res.billing.reason)) };
    }
    return { tone: "info", message: "Shift authorised. It hasn't been billed yet." };
  }
  if (res.status === "rejected") return { tone: "success", message: "Shift authorisation rejected." };
  if (res.status === "pending") {
    return {
      tone: "success",
      message: role === "provider"
        ? "PRTCAS sign-off recorded — a coordinator must sign next."
        : "Coordinator sign-off recorded — PRTCAS must sign next.",
    };
  }
  return { tone: "warning", message: `The server returned "${res.status}" — reload to check this shift.` };
}
