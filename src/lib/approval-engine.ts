// Client API for the generic approval workflow engine (approval_workflows / approval_instances).
// Any flow can start an approval; the assigned role approves/rejects; the engine advances steps.
import { dbRpc } from "@/integrations/supabase/db";

export type ApprovalEntityType =
  | "care_plan" | "incident" | "invoice" | "expense" | "leave" | "restrictive_practice" | "general" | (string & {});

export interface ApprovalStep {
  key: string;
  label: string;
  approver_role: string; // an app_role value: manager | company_admin | platform_admin | auditor
  sla_hours?: number;
  // Optional amount gate: the step only applies when the entity's amount is within [min, max].
  // e.g. min_amount 50 max_amount 500 = coordinator tier; min_amount 500 = finance tier.
  min_amount?: number;
  max_amount?: number;
}

export interface PendingApproval {
  id: string;
  entity_type: string;
  entity_id: string | null;
  subject: string | null;
  current_step: number;
  step_label: string | null;
  approver_role: string | null;
  sla_deadline: string | null;
  created_at: string;
  history: Array<Record<string, unknown>>;
}

/** Approver-role options offered in the workflow builder (app_role values + care-sector labels). */
export const APPROVER_ROLES: { value: string; label: string }[] = [
  { value: "manager", label: "Coordinator / Team Leader (manager)" },
  { value: "company_admin", label: "Compliance / Admin (company_admin)" },
  { value: "auditor", label: "Auditor" },
  { value: "platform_admin", label: "Platform admin" },
];

/**
 * Start an approval for an entity. Returns the instance id, or null if no workflow is configured
 * (or no amount-gated step applies). Pass `amount` to activate conditional amount-gated steps.
 */
export async function startApproval(entityType: ApprovalEntityType, entityId: string | null, subject?: string, amount?: number | null): Promise<string | null> {
  try {
    const { data } = await dbRpc("start_approval_workflow", { _entity_type: entityType, _entity_id: entityId, _subject: subject ?? null, _amount: amount ?? null });
    return (data as string | null) ?? null;
  } catch {
    return null;
  }
}

/** Approve or reject the current step of an instance. Returns the resulting status. */
export async function actOnApproval(instanceId: string, action: "approve" | "reject", notes?: string): Promise<string> {
  const { data, error } = await dbRpc("act_on_approval", { _instance_id: instanceId, _action: action, _notes: notes ?? null });
  if (error) throw new Error((error as { message?: string }).message || "Action failed");
  return (data as string) ?? "";
}

/** Instances whose current step is assigned to the caller's role. */
export async function getMyPendingApprovals(): Promise<PendingApproval[]> {
  const { data } = await dbRpc("my_pending_approvals", {});
  return (data ?? []) as PendingApproval[];
}
