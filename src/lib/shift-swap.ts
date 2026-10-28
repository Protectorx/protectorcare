// Shift swaps (G21): wording shared by the phone (Work › Roster) and the manager panel (Roster builder).
// Flow (20261002040400): requested → the named colleague accepts (pending_manager) or declines →
// the manager approves or declines. The requester can cancel until the manager decides.

export type SwapStatus = "pending_colleague" | "pending_manager" | "approved" | "declined" | "colleague_declined" | "cancelled";
export const SWAP_OPEN: readonly SwapStatus[] = ["pending_colleague", "pending_manager"];
export const isOpenSwap = (s: string) => (SWAP_OPEN as readonly string[]).includes(s);

export interface SwapRow {
  id: string; status: SwapStatus; mine: boolean; can_answer?: boolean;
  shift_id: string; return_shift_id?: string | null; shift: string | null; return_shift: string | null; other_name: string | null;
  note: string | null; colleague_reason?: string | null; decision_reason: string | null; created_at: string; decided_at: string | null;
}

/** One line for the phone: what was asked, of whom, and where it is. The colleague asks first, then
 *  the manager decides. Day and time only — never the other worker's client. */
export function swapLine(r: SwapRow): { title: string; sub: string; tag: string; cls: string } {
  const what = r.return_shift ? `${r.shift} ⇄ ${r.return_shift}` : r.shift ?? "Shift";
  const other = r.other_name ?? (r.mine ? "a colleague" : "A colleague");
  const title = r.mine ? `You asked ${other} to take ${what}` : `${other} asked you to take ${r.return_shift ? `${r.shift}, for your ${r.return_shift}` : r.shift ?? "a shift"}`;
  switch (r.status) {
    case "pending_colleague":
      return r.mine
        ? { title, sub: `Waiting for ${other} to accept`, tag: "Asked", cls: "tag-outline" }
        : { title, sub: "Accept or decline — your manager decides after you accept", tag: "Your answer", cls: "tag-accent" };
    case "pending_manager":
      return { title, sub: r.mine ? `${other} accepted — waiting for your manager` : "You accepted — waiting for your manager", tag: "With manager", cls: "tag-outline" };
    case "colleague_declined":
      return { title, sub: `${r.mine ? `${other} declined` : "You declined"}${r.colleague_reason ? ` — ${r.colleague_reason}` : ""}. Roster unchanged.`, tag: "Declined", cls: "tag-outline" };
    case "approved": return { title, sub: "Approved — your roster is updated", tag: "Approved", cls: "tag-neutral" };
    case "declined": return { title, sub: `Manager declined${r.decision_reason ? ` — ${r.decision_reason}` : ""}. Roster unchanged.`, tag: "Declined", cls: "tag-accent" };
    default: return { title, sub: r.mine ? "You cancelled this request" : "Withdrawn", tag: "Cancelled", cls: "tag-outline" };
  }
}

/** Manager panel: how one worker was told about an outcome (in-app notice or text). Says what really
 *  happened — a text Twilio accepted is "sent", not "delivered"; one that couldn't go says why. */
export interface SwapNotice { event: string; worker: string; channel: "in_app" | "sms"; status: string; detail: string | null }
export function swapNoticeText(n: SwapNotice): string {
  const how = n.channel === "sms" ? "Text" : "App notice";
  switch (n.status) {
    case "sent": return `${how} to ${n.worker}: sent`;
    case "pending": return `${how} to ${n.worker}: not sent yet${n.detail ? ` (${n.detail})` : ""}`;
    case "failed": return `${how} to ${n.worker}: failed${n.detail ? ` (${n.detail})` : ""}`;
    case "suppressed": return `${how} to ${n.worker}: not sent — ${n.detail ?? "opted out"}`;
    case "no_contact": return `${how} to ${n.worker}: not sent — ${n.detail ?? "no contact details"}`;
    default: return `${how} to ${n.worker}: ${n.status}`;
  }
}

/** Plain words for the swap functions' refusals. */
export function swapError(message: string): string {
  const m = message || "";
  const blocked = m.match(/swap_blocked: (.+)$/);
  if (blocked) return blocked[1].charAt(0).toUpperCase() + blocked[1].slice(1);
  if (m.includes("Invalid or expired session")) return "Your session has ended — sign in again.";
  if (m.includes("shift_not_swappable")) return "This shift can't be swapped any more — it has started, changed or been locked.";
  if (m.includes("return_shift_not_swappable")) return "That return shift can't be swapped any more.";
  if (m.includes("colleague_not_found")) return "Choose a colleague.";
  if (m.includes("swap_already_pending")) return "There's already a swap request waiting for one of these shifts.";
  if (m.includes("swap_not_pending")) return "This request has already been answered or decided.";
  if (m.includes("swap_not_found")) return "That swap request isn't there any more.";
  if (m.includes("reason_too_long")) return "Keep the reason under 300 characters.";
  if (m.includes("reason_required")) return "Give a reason when declining.";
  if (m.includes("note_too_long")) return "Keep the note under 500 characters.";
  if (m.includes("not allowed")) return "You don't have permission to do that.";
  // The database's own roster refusals (worker double-booking guard, screening gate, organisation check)
  // are already plain words that name the problem — show them rather than hide them.
  if (
    m.includes("already has a shift at that time") || m.startsWith("Cannot roster this worker")
    || m.includes("can't start and end at the same time") || m.includes("isn't part of this organisation")
  ) return m;
  return "Something went wrong — try again.";
}
