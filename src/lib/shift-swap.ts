// Shift swaps (G21): wording shared by the phone (Work › Roster) and the manager panel (Roster builder).

export interface SwapRow {
  id: string; status: "pending" | "approved" | "declined" | "cancelled"; mine: boolean;
  shift_id: string; shift: string | null; return_shift: string | null; other_name: string | null;
  note: string | null; decision_reason: string | null; created_at: string; decided_at: string | null;
}

/** One line for the phone: what was asked, of whom, and what happened. */
export function swapLine(r: SwapRow): { title: string; sub: string; tag: string; cls: string } {
  const what = r.return_shift ? `${r.shift} ⇄ ${r.return_shift}` : r.shift ?? "Shift";
  const title = r.mine ? `You asked ${r.other_name ?? "a colleague"} to take ${what}` : `${r.other_name ?? "A colleague"} asked you to take ${r.return_shift ? `${r.shift}, for your ${r.return_shift}` : r.shift ?? "a shift"}`;
  switch (r.status) {
    case "pending": return { title, sub: "Waiting for your manager", tag: "Pending", cls: "tag-outline" };
    case "approved": return { title, sub: "Approved — your roster is updated", tag: "Approved", cls: "tag-neutral" };
    case "declined": return { title, sub: `Declined${r.decision_reason ? ` — ${r.decision_reason}` : ""}. Roster unchanged.`, tag: "Declined", cls: "tag-accent" };
    default: return { title, sub: "Cancelled", tag: "Cancelled", cls: "tag-outline" };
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
  if (m.includes("swap_not_pending")) return "This request has already been decided.";
  if (m.includes("reason_required")) return "Give a reason when declining.";
  if (m.includes("note_too_long")) return "Keep the note under 500 characters.";
  if (m.includes("not allowed")) return "You don't have permission to do that.";
  return "Something went wrong — try again.";
}
