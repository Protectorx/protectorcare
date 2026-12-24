import { orgDateOf } from "@/lib/org-date";
import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { dispatchNotification } from "@/lib/notification-dispatcher";
import { insertMutation, updateMutation, softDeleteMutation, migrateMutation } from "@/lib/migrate-mutation";

/**
 * Incident Lifecycle Automation
 * Triggered when an incident is logged.
 * Auto-assigns to manager, creates notification, and creates follow-up task.
 */
export async function onIncidentLogged(
  tenantId: string,
  userId: string,
  incident: { id: string; title: string; severity: string; client_id: string; shift_id?: string }
) {
  try {
    // 1. Check idempotency — skip if escalation already exists
    const { data: existing } = await supabase
      .from("system_escalations")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("entity_type", "incident")
      .eq("entity_id", incident.id)
      .limit(1);

    if (existing && existing.length > 0) return;

    // 2. Create system escalation
    await insertMutation("system_escalations", {
      tenant_id: tenantId,
      entity_type: "incident",
      entity_id: incident.id,
      escalation_type: "incident_logged",
      severity: incident.severity === "critical" ? "critical" : "high",
      status: "open",
    });

    // 3. Dispatch notification to managers
    await dispatchNotification("incident_logged", tenantId, {
      entityType: "incident",
      entityId: incident.id,
      title: `Incident: ${incident.title}`,
      message: `Severity: ${incident.severity}. Requires immediate review.`,
    });

    // 4. Create follow-up activity/task
    await insertMutation("activities", {
      tenant_id: tenantId,
      entity_type: "incident",
      entity_id: incident.id,
      activity_type: "task",
      summary: `Follow up on incident: ${incident.title}`,
      created_by: userId,
      due_date: orgDateOf(Date.now() + 24 * 60 * 60 * 1000),
    });

    // 5. Audit
    logAuditAction(tenantId, userId, "auto_escalated", "incident", incident.id, null, {
      source: "incident_lifecycle_automation",
      severity: incident.severity,
    });
  } catch (err) {
    console.error("Incident lifecycle automation failed:", err);
  }
}
