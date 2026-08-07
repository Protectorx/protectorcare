import { supabase } from "@/integrations/supabase/client";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";
import { dbUntyped, dbRpc } from "@/integrations/supabase/db";

interface EscalationParams {
  tenantId: string;
  entityType: string;
  entityId: string;
  escalationType: string;
  severity?: "low" | "medium" | "high" | "critical";
  assignedTo?: string;
  notifyUserId?: string;
  notificationTitle?: string;
  notificationMessage?: string;
}

async function createEscalation(params: EscalationParams): Promise<void> {
  try {
    await dbUntyped.from("system_escalations").insert({
      tenant_id: params.tenantId,
      entity_type: params.entityType,
      entity_id: params.entityId,
      escalation_type: params.escalationType,
      severity: params.severity || "medium",
      assigned_to: params.assignedTo || null,
    });

    if (params.notifyUserId && params.notificationTitle) {
      await insertMutation("notifications", {
        tenant_id: params.tenantId,
        user_id: params.notifyUserId,
        title: params.notificationTitle,
        message: params.notificationMessage || "",
        type: "warning",
        link: "/manager-dashboard",
      });
    } else if (params.notificationTitle) {
      // No explicit recipient. Every call site in the codebase omitted managerId, which meant an
      // escalation wrote a system_escalations row and told NOBODY — a billing failure was only
      // discoverable by opening ManagerDashboard on the right day. The RPC notifies every manager
      // of the tenant server-side (a client-side manager lookup sees only what RLS shows the
      // caller, which for a worker is nothing).
      await dbRpc("notify_tenant_managers", {
        _title: params.notificationTitle,
        _message: params.notificationMessage || "",
        _type: "error",
        _link: "/manager-dashboard",
      });
    }
  } catch (err) {
    console.error("[Escalation] Failed to create escalation:", err);
  }
}

/**
 * Escalate a downstream failure (invoice/payroll generation failed after compliance was saved).
 * The compliance record is NEVER rolled back — instead we flag and escalate.
 */
export async function escalateFailure(
  tenantId: string,
  shiftId: string,
  failureType: string,
  error: unknown,
  managerId?: string
): Promise<void> {
  // Set compliance_status to 'error' on the shift
  await dbUntyped.from("client_shifts")
    .update({ compliance_status: "error", sync_status: "failed" })
    .eq("id", shiftId);

  await createEscalation({
    tenantId,
    entityType: "client_shift",
    entityId: shiftId,
    escalationType: `downstream_${failureType}_failure`,
    severity: "high",
    assignedTo: managerId,
    notifyUserId: managerId,
    notificationTitle: "⚠️ Downstream Process Failed",
    notificationMessage: `Shift ${shiftId.slice(0, 8)} completed but ${failureType} generation failed: ${error instanceof Error ? error.message : "Unknown error"}. Compliance record preserved.`,
  });
}

/**
 * Escalate an SLA breach (notes submitted > 2 hours after shift end).
 */
export async function escalateSLABreach(
  tenantId: string,
  shiftId: string,
  delayMinutes: number,
  clientName: string,
  managerId?: string
): Promise<void> {
  await createEscalation({
    tenantId,
    entityType: "client_shift",
    entityId: shiftId,
    escalationType: "sla_breach",
    severity: delayMinutes > 240 ? "high" : "medium",
    assignedTo: managerId,
    notifyUserId: managerId,
    notificationTitle: "⏰ SLA Breach — Late Documentation",
    notificationMessage: `Shift notes for ${clientName} submitted ${delayMinutes} minutes after completion (limit: 120 min).`,
  });
}

/**
 * Escalate a compliance error (record in invalid state).
 */
export async function escalateComplianceError(
  tenantId: string,
  shiftId: string,
  errorDescription: string,
  managerId?: string
): Promise<void> {
  await createEscalation({
    tenantId,
    entityType: "client_shift",
    entityId: shiftId,
    escalationType: "compliance_error",
    severity: "critical",
    assignedTo: managerId,
    notifyUserId: managerId,
    notificationTitle: "🚨 Compliance Error",
    notificationMessage: errorDescription,
  });
}

/**
 * Escalate a sync failure after retries exhausted.
 */
export async function escalateSyncFailure(
  tenantId: string,
  entityType: string,
  entityId: string,
  managerId?: string
): Promise<void> {
  await createEscalation({
    tenantId,
    entityType,
    entityId,
    escalationType: "sync_failure_exhausted",
    severity: "high",
    assignedTo: managerId,
    notifyUserId: managerId,
    notificationTitle: "🔄 Sync Failed — Retries Exhausted",
    notificationMessage: `Record ${entityId.slice(0, 8)} failed to sync after all retries. Manual intervention required.`,
  });
}
