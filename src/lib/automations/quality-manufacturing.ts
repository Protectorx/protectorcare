import { supabase } from "@/integrations/supabase/client";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * Quality → Manufacturing/Projects: When a quality check fails,
 * auto-create a task for corrective action.
 */
export async function onQualityCheckFailed(
  tenantId: string,
  userId: string,
  check: { id: string; title: string; product_id?: string | null }
) {
  try {
    const { data: task, error } = await supabase
      .from("tasks")
      .insert({
        tenant_id: tenantId,
        title: `QC Fail: ${check.title}`,
        description: `Auto-created from failed quality check. Investigate and resolve the quality issue.`,
        status: "todo",
        priority: "high",
        created_by: userId,
      })
      .select("id, title")
      .single();

    if (error) { console.error("Quality→Task failed:", error); return; }

    triggerWorkflow("task_created", tenantId, {
      id: task.id,
      title: task.title,
      source: "quality_check_failed",
    }, userId);

    toast.warning(`Quality check failed — corrective task created`, {
      action: { label: "View Tasks", onClick: () => window.location.href = "/projects" },
    });
  } catch (err) {
    console.error("Quality→Manufacturing automation failed:", err);
  }
}

/**
 * Quality → Notifications: When a quality alert is created with high/critical severity,
 * trigger a workflow notification.
 */
export function onQualityAlertCreated(
  tenantId: string,
  userId: string,
  alert: { id: string; title: string; severity: string }
) {
  if (alert.severity === "high" || alert.severity === "critical") {
    triggerWorkflow("quality_alert_created", tenantId, {
      id: alert.id,
      title: alert.title,
      severity: alert.severity,
    }, userId);
  }
}
