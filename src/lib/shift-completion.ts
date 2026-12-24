/**
 * Completing a shift (SEC9). The server decides: complete_shift completes a shift only when the visit is evidenced
 * (a closed attendance on the shift, or the worker's own signed completion form), records which, and bills it. A
 * worker's login can no longer write a shift as completed directly; this module is the browser's one way in.
 */
import { dbRpc } from "@/integrations/supabase/db";
import { enqueueWrite } from "@/lib/offline/sync-queue";
import type { CompletionBill } from "@/lib/billing-week";

export const COMPLETE_SHIFT_RPC = "complete_shift";

export type CompletionEvidence = "attendance" | "compliance_record" | "none";

export type ShiftCompletionResult = {
  completed: boolean;
  already: boolean;
  evidence: CompletionEvidence | null;
  attendance_linked?: number;
  compliance_record_id?: string | null;
  bill?: CompletionBill | null;
};

/** Plain words for the server's refusals; anything unknown is shown as the server wrote it. */
export function completionError(message: string | null | undefined): string {
  const m = message ?? "";
  const known: Array<[RegExp, string]> = [
    [/attendance_open/, "You are still clocked in for this shift. Clock out first, then complete it."],
    [/completion_needs_evidence/, "This shift has no clock-in and clock-out and no completion form yet. Clock in and out, or fill in the completion form, then complete it."],
    [/shift_not_yours/, "You can only complete your own shift."],
    [/shift_not_open/, "This shift was cancelled or called off, so it cannot be completed."],
    [/shift_unassigned/, "This shift has no worker, so it cannot be completed."],
    [/shift_no_times/, "This shift has no start or end time. Ask the office to fix the roster."],
    [/compliance_record_not_found/, "The completion form was not found for this shift. Try again."],
    [/shift_completion_rpc_only/, "A shift is completed from the shift itself (clock out, or the completion form)."],
    [/future-dated shift/, "This shift has not started yet, so it cannot be completed."],
    [/shift_not_found/, "Shift not found."],
  ];
  for (const [re, words] of known) if (re.test(m)) return words;
  return m || "The shift could not be completed.";
}

/** Complete a shift now (online). Throws an Error in plain words when the server refuses. */
export async function completeShiftOnServer(shiftId: string, complianceRecordId: string | null): Promise<ShiftCompletionResult> {
  const { data, error } = await dbRpc<ShiftCompletionResult>(COMPLETE_SHIFT_RPC, {
    p_shift_id: shiftId,
    p_compliance_record_id: complianceRecordId,
  });
  if (error) throw new Error(completionError(error.message));
  if (!data?.completed) throw new Error("The shift could not be completed.");
  return data;
}

/**
 * Queue the completion (offline): it runs on the server when the device reconnects, after the completion form it
 * depends on has synced (the sync engine swaps the form's temporary id for its server id).
 */
export async function queueShiftCompletion(params: {
  shiftId: string; recordTempId: string; userId?: string; tenantId: string;
}): Promise<string> {
  return enqueueWrite({
    table: COMPLETE_SHIFT_RPC,
    action: "rpc",
    payload: { p_shift_id: params.shiftId, p_compliance_record_id: params.recordTempId },
    tempId: crypto.randomUUID(),
    dependsOn: params.recordTempId,
    userId: params.userId,
    tenantId: params.tenantId,
    shiftId: params.shiftId,
  });
}
