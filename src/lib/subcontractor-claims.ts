// Pure rules for the PRTCAS subcontractor claims screen (src/pages/SubcontractorClaims.tsx). Kept free of React
// and Supabase so they are unit-tested (src/test/subcontractor-claims.test.ts).
//
// The database is the boundary: get_subcontractor_review_claims() says which sign-off the caller would record
// (next_leg_for_me) and review_subcontractor_claim() records it. Everything here only decides what to show.
//
// Two delivery models (docs/business-rules.md, BR-1):
//   - space:  the visit is a PRTCAS shift. The two sign-offs live on the shift and the amount is the shift's price.
//   - mirror: the visit was delivered from the subcontractor's own workspace. The claim carries the two sign-offs
//             and the approved amount; both sign-offs must agree on the same amount and the same support item. When
//             the visit's item changes after a sign-off, the list says so (item_changed) and shows the new item; a
//             sign-off that sends the item it was shown (_seen_item) and the amount starts over on the new item in
//             one call (item_reset). Anyone shown another item gets item_changed and nothing is recorded.
import { BILL_REFUSAL_REASONS, refusalText, visitDateText } from "@/lib/billing-week";
import { rpcMessage } from "@/lib/admin-design";

export { visitDateText };

// ── Support item codes (FIXES7 D23): one whitespace rule on both sides ─────────────────────────────────────────────
//
// The server reads every support item code through public._support_item_code (the list's support_item_number, the
// sign-off's _seen_item, the cover each sign-off records, billing's line): leading and trailing whitespace stripped,
// nothing left = no item. The card uses the same rule for what it shows and sends, so a code padded with a tab, CR,
// LF or a no-break space (pasted from the price guide) reads as the item it names on both sides. The set is written
// out — exactly the characters String.prototype.trim strips, and those the SQL rule lists — so it can't drift with an
// engine's Unicode tables; inner characters and letter case are kept (case counts). The cases both sides are checked
// against: src/test/fixtures/support-item-codes.json, also inlined in supabase/tests/subcontractor_claim_two_legs_regression.sql.
const ITEM_CODE_SPACE = new Set<number>([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
]);

/** A support item code as the server reads it (_support_item_code): whitespace stripped from both ends; null for no
 *  item (null, not text, or nothing left). Also how an item's name is tidied (the server trims names by the same rule). */
export function supportItemCode(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  let start = 0;
  let end = raw.length;
  while (start < end && ITEM_CODE_SPACE.has(raw.charCodeAt(start))) start++;
  while (end > start && ITEM_CODE_SPACE.has(raw.charCodeAt(end - 1))) end--;
  return start < end ? raw.slice(start, end) : null;
}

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
  /** Mirror only: the amount the first sign-off approved. With no sign-off counting (the visit's support item
   *  changed, so both were cleared) it is the earlier amount, kept only as a suggestion. */
  approved_gross: number | string | null;
  coordinator_done: boolean | null;
  prtcas_done: boolean | null;
  signed_by_me: ClaimLeg | null;
  /** What review_subcontractor_claim would record for the caller now; null whenever blocked_reason is set. */
  next_leg_for_me: ClaimLeg | null;
  /** Mirror only: the NDIS support item the sign-offs agreed (once a leg counts), else the item the first sign-off
   *  would record (also the new item after an item change). Only a price-guide item current at the visit date
   *  counts; null = no item. It is what the row displays, and is sent back as _seen_item. */
  approved_item: string | null;
  /** Mirror only: a sign-off was given, then the visit's support item changed. The row already shows the new item,
   *  no sign-off counting, and approved_gross is the earlier amount; signing (with the amount) clears the earlier
   *  sign-off and records this one on the new item. Optional: a server from before round 3 doesn't send it. */
  item_changed?: boolean | null;
  /** Why the caller can't sign now (the review's own refusal), or the code auditor_login_cannot_sign. Mirror claims
   *  can also carry the engagement refusals of the money gate (no plan, two plans, not claimable, no claim route,
   *  an NDIA claim with no item); engagementProblemText puts those into plain words. */
  blocked_reason: string | null;
};

/** The jsonb review_subcontractor_claim() returns. */
export type ReviewResult = {
  /** billing_retried: a space shift already had both sign-offs, so billing ran again and no leg was recorded.
   *  item_changed (mirror): the visit's support item changed since the earlier sign-off, so both sign-offs were
   *  cleared, the new item was taken, and NO leg was recorded: the next sign-off is a first one again. */
  status: "leg_recorded" | "authorized" | "rejected" | "billing_retried" | "item_changed" | string;
  model: DeliveryModel | null;
  leg: ClaimLeg | null;
  coordinator_done: boolean | null;
  prtcas_done: boolean | null;
  approved_gross: number | string | null;
  /** Mirror only: the support item now agreed (null = none). */
  approved_item?: string | null;
  amount_reset: boolean | null;
  /** Mirror only: the visit's support item had changed, so the earlier sign-off was cleared. With item_changed
   *  nothing was recorded; with leg_recorded the caller (shown the new item) signed it in the same call. */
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

/** error: a refusal shown as it is (toast.error); warning: nothing went wrong, but nothing was done either. */
export type ToastSpec = { tone: "success" | "warning" | "info" | "error"; message: string; description?: string };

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

const anyLeg = (c: Pick<ReviewClaim, "coordinator_done" | "prtcas_done">) => !!(c.coordinator_done || c.prtcas_done);

/**
 * Mirror: an amount was agreed, but no sign-off counts any more. That happens only when the visit's support item
 * changed after a sign-off: the list shows such a claim with no sign-off counting (item_changed, until the next
 * review call), and the server clears both sign-offs (keeping the amount as a suggestion) at that call. Either way
 * the next sign-off is a first one again: it states the amount, and two people must sign the new item.
 */
export function signOffsCleared(c: ReviewClaim): boolean {
  return modelOf(c) === "mirror" && !anyLeg(c) && asAmount(c.approved_gross) !== null;
}

/**
 * Mirror: a sign-off was given, then the visit's support item changed (the list's item_changed). The row shows the
 * new item; this caller's sign-off, with the amount, starts over on it in one call.
 */
export function itemChanged(c: ReviewClaim): boolean {
  return modelOf(c) === "mirror" && c.item_changed === true;
}

/** _seen_item: the support item the row displayed, '' when it showed none (space claims ignore it). */
export function seenItem(c: Pick<ReviewClaim, "approved_item">): string {
  return supportItemCode(c.approved_item) ?? "";
}

/**
 * The dialog's notice when the visit's support item changed after a sign-off (null when it didn't). signing: the
 * caller can sign it now (the dialog isn't only for rejecting it).
 */
export function itemChangeNotice(c: ReviewClaim, signing: boolean): string | null {
  const item = supportItemCode(c.approved_item);
  const now = item ? `it is now ${item}` : "it now has no NDIS support item";
  if (itemChanged(c)) {
    if (!signing) return `The visit's support item changed after the earlier sign-off (${now}), so that sign-off no longer counts.`;
    return `The visit's support item changed after the earlier sign-off (${now}). Your sign-off starts over on the new item: the earlier sign-off is cleared, yours is recorded at the amount below, and another person must then sign ${item ? `for item ${item}` : "it too"}.`;
  }
  if (signOffsCleared(c)) {
    return `The visit's support item changed after the earlier sign-off, so it no longer counts. Two people must sign again${item ? ` for item ${item}` : ""}.`;
  }
  return null;
}

/** The amount a row shows: the shift's price (space), else the approved amount, else the suggestion (mirror). */
export function claimAmount(c: ReviewClaim): ClaimAmount {
  const model = modelOf(c);
  if (model === "space") {
    const v = asAmount(c.shift_amount);
    return { value: v, note: v === null ? "The shift has no price, or the claim has no hours" : "From the shift's price" };
  }
  if (model === "mirror") {
    const approved = asAmount(c.approved_gross);
    if (approved !== null) {
      return { value: approved, note: anyLeg(c) ? "Approved at the first sign-off" : "Approved before the item changed — sign again" };
    }
    const est = asAmount(c.est_amount);
    if (est !== null) return { value: est, note: "Suggested — not approved yet" };
    return { value: null, note: "No amount suggested" };
  }
  return { value: null, note: "Delivery type didn't load" };
}

/** The support item a mirror row shows (null for space, whose item is the shift's own). */
export function claimItem(c: ReviewClaim): string | null {
  if (modelOf(c) !== "mirror") return null;
  const item = supportItemCode(c.approved_item);
  if (itemChanged(c)) return `Item changed — now ${item || "no NDIS support item"}`;
  if (!item) return "No NDIS support item";
  return `${anyLeg(c) ? "Agreed item" : "Item"} ${item}`;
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

/** What blocks the claim in the participant's plan, with what to do about it (the server's texts carry codes). */
const ENGAGEMENT_PROBLEMS: Array<[RegExp, (date: string, reason: string) => string]> = [
  [/^No active plan of the participant covers (\S+) \(no_engagement_for_service_date\): the claim can't be billed\.?$/,
    (d) => `No active plan of the participant covers the visit date (${d}), so this claim can't be billed. Add or correct the participant's plan for that date, or reject the claim.`],
  [/^More than one active plan of the participant covers (\S+) \(ambiguous_engagement\): the claim can't be billed\.?$/,
    (d) => `More than one active plan of the participant covers the visit date (${d}), so it isn't clear which plan to bill. Leave one active plan for that date, or reject the claim.`],
  [/^The participant's engagement is not claimable on (\S+) \(([a-z0-9_]+)\): the claim can't be billed\.?$/,
    (d, r) => `The participant's plan can't be claimed on ${d}: ${BILL_REFUSAL_REASONS[r] ?? r.replace(/_/g, " ")}. Fix the plan, or reject the claim.`],
  [/^The participant's engagement has no claim route on (\S+): the claim can't be billed\.?$/,
    (d) => `The participant's plan doesn't say how it is claimed on ${d}, so this claim can't be billed. Set how the plan is claimed, or reject the claim.`],
  [/^An NDIA-managed claim needs an NDIS support item on the visit: the claim can't be billed\.?$/,
    () => "The participant's plan is NDIA-managed, so the claim needs an NDIS support item, and the visit has none that is in the price guide on its date. Ask the subcontractor to set the visit's support item, or reject the claim."],
];

/** The money gate's engagement refusal (list blocked_reason or review error) in plain words; null for any other text. */
export function engagementProblemText(msg: string | null | undefined): string | null {
  const m = (msg ?? "").trim();
  for (const [re, text] of ENGAGEMENT_PROBLEMS) {
    const hit = re.exec(m);
    if (hit) return text(visitDateText(hit[1] ?? ""), hit[2] ?? "");
  }
  return null;
}

/** What the row's button does: the server's next_leg_for_me, or why the caller can't sign (blocked_reason). */
export function claimAction(c: ReviewClaim): ClaimAction {
  if (!modelOf(c)) {
    return { kind: "blocked", reason: "This claim's sign-off details didn't load — reload the page.", canReject: false };
  }
  const blocked = c.blocked_reason?.trim();
  if (blocked) {
    // An auditor login can't reject either (the review refuses both); every other refusal still allows a reject.
    if (blocked === AUDITOR_CANNOT_SIGN) return { kind: "blocked", reason: AUDITOR_TEXT, canReject: false };
    // The engagement refusals come before any sign-off, but rejecting comes first in the review: it is still allowed.
    return { kind: "blocked", reason: engagementProblemText(blocked) ?? asSentence(blocked), canReject: true };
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
  /** Mirror, no sign-off counting: the reviewer sets the amount (prefilled with the suggestion). earlier: the
   *  amount approved before an item change cleared the earlier sign-off (signOffsCleared). */
  | { kind: "mirror_first"; earlier?: number }
  /** Mirror, one sign-off given: the approved amount is shown; changing it clears that sign-off. */
  | { kind: "mirror_second"; approved: number };

export function reviewMode(c: ReviewClaim): ReviewMode | null {
  const model = modelOf(c);
  if (model === "space") return { kind: "space" };
  if (model === "mirror") {
    const approved = asAmount(c.approved_gross);
    if (approved === null) return { kind: "mirror_first" };
    // An amount with no sign-off counting is only a suggestion: this is a first sign-off, not a second.
    return anyLeg(c) ? { kind: "mirror_second", approved } : { kind: "mirror_first", earlier: approved };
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

/**
 * Arguments for review_subcontractor_claim. Space never sends an amount; mirror must when authorising. Every call
 * sends _seen_item, the support item the row displayed, so a sign-off after an item change records on the item the
 * caller saw, or not at all.
 */
export function reviewArgs(
  c: ReviewClaim,
  decision: "authorize" | "reject",
  o: { gross: number | null; feePct: number | null; feeTier: string | null; note: string },
): Record<string, unknown> {
  const note = o.note.trim() || null;
  const base = { _claim_id: c.id, _decision: decision, _note: note, _seen_item: seenItem(c) };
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

/** Why a shift wasn't billed, in words. Reasons that aren't about a claim (awaiting_reauthorisation among them) use
 *  From Shifts' words (BILL_REFUSAL_REASONS), so both screens say the same thing. */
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

/** The amount changed at a mirror second sign-off: whose sign-off was cleared, and who signs next. */
function resetWarning(leg: ClaimLeg, res: ReviewResult): ToastSpec {
  const approved = asAmount(res.approved_gross);
  const at = approved !== null ? ` at ${aud(approved)}` : "";
  // Either earlier leg may have been the one cleared (the server re-picks the caller's leg), so say "earlier".
  return {
    tone: "warning",
    message: `${LEG_LABEL[leg]} sign-off recorded${at}. The amount changed, so the earlier sign-off was cleared — ${SIGNER[otherLeg(leg)]} must sign at the new amount.`,
  };
}

/** leg_recorded with item_reset: the caller was shown the new item, and signed it in the same call. */
function itemResetRecorded(leg: ClaimLeg, res: ReviewResult): ToastSpec {
  const item = supportItemCode(res.approved_item);
  const amount = asAmount(res.approved_gross);
  return {
    tone: "success",
    message: `${LEG_LABEL[leg]} sign-off recorded ${item ? `for item ${item}` : "with no NDIS support item"}${amount !== null ? ` at ${aud(amount)}` : ""} — ${SIGNER[otherLeg(leg)]} must sign next.`,
    description: "The support item had changed, so the earlier sign-off was cleared and the claim started over on the new item.",
  };
}

/** item_changed: nothing was recorded; both people sign again for the new item. */
function itemChangedWarning(res: ReviewResult): ToastSpec {
  const item = supportItemCode(res.approved_item);
  return {
    tone: "warning",
    message: `The visit's support item changed after the earlier sign-off (${item ? `it is now ${item}` : "it now has no NDIS support item"}), so the earlier sign-off was cleared. Your sign-off was not recorded.`,
    description: "Both people must sign again for the new item. Check the item and the amount, then sign.",
  };
}

/** The toast for a review_subcontractor_claim result. Anything short of a confirmed result is a warning. */
export function reviewToast(res: ReviewResult | null | undefined): ToastSpec {
  if (!res || typeof res !== "object" || typeof res.status !== "string") {
    return { tone: "warning", message: "The server didn't confirm the result — reload to check this claim." };
  }
  if (res.status === "rejected") return { tone: "success", message: "Claim rejected — this visit won't be billed." };
  if (res.status === "item_changed") return itemChangedWarning(res);
  // The headline follows billing.billed, not the legs: a shift can be billed while its claim still isn't authorised.
  const billed = res.billing?.billed === true;
  if (res.status === "billing_retried") {
    // Both sign-offs were already on the shift: no leg was recorded, billing ran again and the claim isn't authorised.
    return {
      tone: "warning",
      message: billed
        ? "Both sign-offs were already recorded. Billing was tried again: the shift is billed, but the claim wasn't authorised."
        : "Both sign-offs were already recorded. Billing was tried again, but the shift wasn't billed.",
      description: sentence(billingReasonText(res.billing_reason ?? res.billing?.reason)),
    };
  }
  if (res.status === "leg_recorded") {
    const leg = res.leg === "coordinator" || res.leg === "prtcas" ? res.leg : null;
    if (res.amount_reset && leg) return resetWarning(leg, res);
    if (res.item_reset && leg) return itemResetRecorded(leg, res);
    if (res.coordinator_done && res.prtcas_done) {
      return {
        tone: "warning",
        message: billed
          ? "Both sign-offs are recorded and the shift was billed, but the claim wasn't authorised."
          : "Both sign-offs are recorded, but the shift wasn't billed.",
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
    const total = res.model === "mirror" ? asAmount(res.approved_gross)
      : res.model === "space" ? asAmount(res.billing?.total) : null;
    return {
      tone: "success",
      message: `Authorised${total !== null ? ` at ${aud(total)}` : ""} — remittance created${invoiceTail(invoice)}.`,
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
  "a positive gross claim amount is required": "Enter an amount above $0.00 — this sign-off states the amount.",
};

/** The server's error message, in words where we know a code. */
export function reviewErrorText(msg: string | null | undefined): string {
  const m = (msg ?? "").trim();
  return CLAIM_ERRORS[m] ?? engagementProblemText(m) ?? rpcMessage(m);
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

/**
 * The toast for an authorize_shift result on the Shift authorisations card. `shown` is the row as the card showed it:
 * when it showed the other sign-off as given and the result says it isn't any more, the server cleared it at this
 * sign-off (FIXES6 D18: it no longer covered what the shift bills now) and that person must sign again.
 */
export function shiftAuthToast(
  res: ShiftAuthResult | null | undefined, role: "coordinator" | "provider",
  shown?: Pick<AuthShift, "coordinator_done" | "provider_done"> | null,
): ToastSpec {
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
    const otherCleared = role === "provider"
      ? shown?.coordinator_done === true && res.coordinator_done === false
      : shown?.provider_done === true && res.provider_done === false;
    if (otherCleared) {
      return role === "provider"
        ? {
          tone: "warning", message: "PRTCAS sign-off recorded, but the coordinator's earlier sign-off no longer counts.",
          description: "The shift changed after the coordinator signed, so a coordinator must sign again for what the list shows now.",
        }
        : {
          tone: "warning", message: "Coordinator sign-off recorded, but PRTCAS's earlier sign-off no longer counts.",
          description: "The shift changed after PRTCAS signed, so PRTCAS must sign again for what the list shows now.",
        };
    }
    return {
      tone: "success",
      message: role === "provider"
        ? "PRTCAS sign-off recorded — a coordinator must sign next."
        : "Coordinator sign-off recorded — PRTCAS must sign next.",
    };
  }
  return { tone: "warning", message: `The server returned "${res.status}" — reload to check this shift.` };
}

// ── The Shift authorisations card (FIXES5 D12, FIXES6 D17): the signer is shown what they sign, and the server checks it
//
// Each row says what the shift bills now — the NDIS support item (number and name), the hours, the unit and the total,
// from the helper billing uses — and every sign-off or rejection sends the total and the item back (authorize_shift's
// _seen_total and _seen_item). The server refuses it when the shift now bills another amount (amount_changed) or on
// another item (item_changed) — nothing is recorded, the card reads the list again — and when either is not sent at all
// (amount_required, item_required). So what a sign-off covers is the amount and the item its signer saw.

/** One row of get_shifts_awaiting_authorization(). */
export type AuthShift = {
  shift_id: string; shift_date: string; start_time: string | null; end_time: string | null; status: string;
  client_name: string | null; employee_name: string | null; provider_name: string | null; authorization_status: string;
  subcontractor_liability: boolean; coordinator_done: boolean; provider_done: boolean;
  unit_price: number | string | null;
  /** The hours the shift bills: its attendance hours, else the rostered span. */
  hours: number | string | null;
  /** 'H' hourly, else the item's unit: 'E' each, 'D' day, 'WK' week, 'MON' month, 'YR' year. */
  unit: string | null;
  /** What billing would bill now, to the cent; null when the shift has no price yet. */
  total: number | string | null;
  /** The NDIS support item the shift bills on (the shift's item number, read by the server's _support_item_code); null
   *  when it has none. What the row displays (by the same rule, supportItemCode), and what is sent back as _seen_item
   *  ('' for none). */
  support_item_number: string | null;
  /** The item's name: the price guide's (PAPL) at the visit date, else the organisation's price list; null when
   *  neither has one (a number that isn't in the price guide). */
  support_item_name: string | null;
};

/** The roster as "09:00–11:00" (seconds and fractions dropped); null when either time is missing. */
export function rosterText(start: string | null | undefined, end: string | null | undefined): string | null {
  const hm = (t: string | null | undefined) => {
    const m = /^(\d{1,2}):(\d{2})/.exec((t ?? "").trim());
    return m ? `${m[1].padStart(2, "0")}:${m[2]}` : null;
  };
  const a = hm(start);
  const b = hm(end);
  return a && b ? `${a}–${b}` : null;
}

/** 2.33 → "2.33 h", 2 → "2 h"; null when there are no hours. */
export function hoursText(h: unknown): string | null {
  const n = asAmount(h);
  return n === null ? null : `${round2(n)} h`;
}

/** How a unit's price reads after the amount ("$100.00 each"); H is shown as "/h" next to a price. */
const UNIT_TEXT: Record<string, string> = { H: "per hour", E: "each", D: "per day", WK: "per week", MON: "per month", YR: "per year" };

export type AuthShiftAmount =
  /** The list didn't say what the shift bills (a server from before the amount was added): nothing to sign. */
  | { kind: "missing"; basis: string }
  /** No price yet: it bills nothing, so it is shown — and signed — at $0.00. */
  | { kind: "unpriced"; total: 0; basis: string }
  | { kind: "priced"; total: number; basis: string };

/** What a row of the card shows as the amount (and how it is made up). */
export function authShiftAmount(s: Pick<AuthShift, "hours" | "unit" | "total" | "unit_price">): AuthShiftAmount {
  const hours = hoursText(s.hours);
  const unit = s.unit?.trim() || "H";
  if (s.total === null) {
    // The unit too, so every row says how it is billed (FIXES6 D17).
    return { kind: "unpriced", total: 0, basis: `No price set yet (${UNIT_TEXT[unit] ?? `per ${unit}`})${hours ? ` · ${hours}` : ""}` };
  }
  const total = asAmount(s.total);
  if (total === null) return { kind: "missing", basis: "The amount didn't load — reload the page before signing." };
  const price = asAmount(s.unit_price);
  let basis: string;
  if (unit === "H") {
    basis = hours && price !== null ? `${hours} × ${aud(price)}/h` : hours ?? "Hourly";
  } else {
    const per = UNIT_TEXT[unit] ?? `per ${unit}`;
    basis = `${price !== null ? `1 × ${aud(price)} ${per}` : `1 ${per}`}${hours ? ` · ${hours}` : ""}`;
  }
  return { kind: "priced", total: round2(total), basis };
}

/** _seen_total: the amount the row displayed (0 for a shift with no price yet); null when it displayed none. */
export function seenTotal(s: Pick<AuthShift, "hours" | "unit" | "total" | "unit_price">): number | null {
  const a = authShiftAmount(s);
  return a.kind === "missing" ? null : a.total;
}

export type AuthShiftItem =
  /** The list didn't say which item the shift bills on (a server from before round 6): nothing to sign. */
  | { kind: "missing"; text: string }
  /** The shift has no support item: shown as such, and signed as '' (no item). */
  | { kind: "none"; number: ""; text: string }
  | { kind: "item"; number: string; name: string | null; text: string };

/** What a row of the card shows as the support item (FIXES6 D17): its number and name, or that it has none. */
export function authShiftItem(s: Pick<AuthShift, "support_item_number" | "support_item_name">): AuthShiftItem {
  // A row from a server that doesn't send the item has no such key (undefined): it can't be signed blind.
  const raw: unknown = s.support_item_number;
  if (raw !== null && typeof raw !== "string") {
    return { kind: "missing", text: "The support item didn't load — reload the page before signing." };
  }
  // raw is a string or null here; read by the server's rule (FIXES7 D23), so the item shown and sent is the one it bills on
  const number = supportItemCode(raw as string | null);
  if (number === null) return { kind: "none", number: "", text: "No NDIS support item" };
  const name = supportItemCode(s.support_item_name);
  return { kind: "item", number, name, text: `Support item ${number} · ${name ?? "no name found in the price guide"}` };
}

/** _seen_item: the item number the row displayed, '' for none; null when it displayed none at all. */
export function seenShiftItem(s: Pick<AuthShift, "support_item_number" | "support_item_name">): string | null {
  const i = authShiftItem(s);
  return i.kind === "missing" ? null : i.number;
}

/** Arguments for authorize_shift from the card: always the amount and the item the row displayed (to sign or to reject). */
export function authorizeShiftArgs(
  s: AuthShift, role: "coordinator" | "provider", approve: boolean,
): { _shift_id: string; _role: "coordinator" | "provider"; _approve: boolean; _note: null; _seen_total: number; _seen_item: string } {
  const seen = seenTotal(s);
  if (seen === null) throw new Error("The amount for this shift didn't load — reload the page before signing.");
  const item = seenShiftItem(s);
  if (item === null) throw new Error("The support item for this shift didn't load — reload the page before signing.");
  return { _shift_id: s.shift_id, _role: role, _approve: approve, _note: null, _seen_total: seen, _seen_item: item };
}

export const AMOUNT_CHANGED = "amount_changed";
export const AMOUNT_REQUIRED = "amount_required";
export const ITEM_CHANGED = "item_changed";
export const ITEM_REQUIRED = "item_required";

/** An RPC error as supabase-js hands it over (PostgREST's code / message / details / hint). */
export type RpcError = { message?: string | null; details?: string | null; hint?: string | null; code?: string | null };

/** The server's "<now>; the amount shown was <shown>" detail of amount_changed, as two amounts (null if it isn't). */
function amountChangedDetail(details: string | null | undefined): { now: number; shown: number } | null {
  const m = /now bills (-?\d+(?:\.\d+)?); the amount shown was (-?\d+(?:\.\d+)?)/.exec(details ?? "");
  return m ? { now: Number(m[1]), shown: Number(m[2]) } : null;
}

/** The server's words for "no item" in item_changed's detail. */
const NO_ITEM_DETAIL = "no support item";

/** The server's "now bills on <now>; the item shown was <shown>." detail of item_changed (null if it isn't). */
function itemChangedDetail(details: string | null | undefined): { now: string; shown: string } | null {
  const m = /now bills on (.+?); the item shown was (.+)\.$/.exec(details ?? "");
  return m ? { now: m[1], shown: m[2] } : null;
}

/**
 * The toast for an authorize_shift refusal on the card. amount_changed / item_changed and amount_required /
 * item_required recorded nothing and are nobody's fault, so they are warnings (the page reads the list again); anything
 * else is the error it is, in words.
 */
export function shiftAuthErrorToast(err: RpcError | null | undefined): ToastSpec {
  const m = (err?.message ?? "").trim();
  if (m === AMOUNT_CHANGED) {
    const d = amountChangedDetail(err?.details);
    return {
      tone: "warning",
      message: "The amount changed since the list was loaded, so nothing was recorded.",
      description: `${d ? `This shift now bills ${aud(d.now)}; you were shown ${aud(d.shown)}. ` : ""}The list has been refreshed — check the new amount, then sign or reject again.`,
    };
  }
  if (m === AMOUNT_REQUIRED) {
    return {
      tone: "warning",
      message: "Nothing was recorded: the amount you were shown wasn't sent with your decision.",
      description: "Reload the page, check the amount, then sign or reject again.",
    };
  }
  if (m === ITEM_CHANGED) {
    const d = itemChangedDetail(err?.details);
    return {
      tone: "warning",
      message: "The support item changed since the list was loaded, so nothing was recorded.",
      description: `${d ? `This shift now bills on ${d.now === NO_ITEM_DETAIL ? "no support item" : `item ${d.now}`}; you were shown ${d.shown === NO_ITEM_DETAIL ? "no support item" : `item ${d.shown}`}. ` : ""}The list has been refreshed — check the new support item, then sign or reject again.`,
    };
  }
  if (m === ITEM_REQUIRED) {
    return {
      tone: "warning",
      message: "Nothing was recorded: the support item you were shown wasn't sent with your decision.",
      description: "Reload the page, check the support item, then sign or reject again.",
    };
  }
  return { tone: "error", message: reviewErrorText(m) };
}
