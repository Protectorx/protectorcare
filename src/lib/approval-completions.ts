// Entity-specific side effects to run when a generic approval reaches a FINAL status. Keeps the
// generic ApprovalInbox generic while care-plan (and future types) run their real cascade + the
// AI learning loop. For care_plan the step role MUST be company_admin — approve_pending_care_plan
// enforces that, and my_pending_approvals only surfaces a step to holders of its role, so only
// company_admins ever act on a care_plan step.
import { dbRpc } from "@/integrations/supabase/db";
import { recordAiFeedback } from "@/lib/ai-learning";

export async function finaliseApproval(
  entityType: string,
  entityId: string | null,
  status: "approved" | "rejected",
  notes?: string,
): Promise<void> {
  if (!entityId) return;
  if (entityType === "care_plan") {
    if (status === "approved") {
      const { error } = await dbRpc("approve_pending_care_plan", { _care_plan_id: entityId });
      if (error) throw new Error((error as { message?: string }).message || "Care plan activation failed");
      await recordAiFeedback("care_plan_extraction", "approved", { refId: entityId });
    } else {
      const { error } = await dbRpc("reject_pending_care_plan", { _care_plan_id: entityId, _notes: notes || "Rejected via approvals" });
      if (error) throw new Error((error as { message?: string }).message || "Care plan rejection failed");
      await recordAiFeedback("care_plan_extraction", "rejected", { notes, refId: entityId });
    }
  }
  // Other entity types: the approval_instance IS the record; no downstream cascade (yet).
}
