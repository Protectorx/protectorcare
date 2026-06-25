import { triggerWorkflow } from "@/lib/workflow-trigger";

/**
 * Approvals → Source Module: When an approval request is approved/rejected,
 * trigger a workflow so downstream modules can react.
 */
export function onApprovalDecision(
  tenantId: string,
  userId: string,
  request: { id: string; title: string; request_type: string; entity_id?: string | null; entity_type?: string | null; status: string }
) {
  triggerWorkflow(`approval_${request.status}`, tenantId, {
    id: request.id,
    title: request.title,
    request_type: request.request_type,
    entity_id: request.entity_id,
    entity_type: request.entity_type,
  }, userId);
}
