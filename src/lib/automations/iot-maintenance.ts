import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { triggerWorkflow } from "@/lib/workflow-trigger";
import { toast } from "sonner";

/**
 * IoT → Maintenance
 * Sensor threshold breach → auto-create maintenance request.
 */
export async function onSensorThresholdBreach(
  tenantId: string,
  userId: string,
  alert: {
    deviceId: string;
    deviceName: string;
    metric: string;
    currentValue: number;
    threshold: number;
    equipmentId?: string;
    equipmentName?: string;
    severity: "low" | "medium" | "high" | "critical";
  }
) {
  // Prevent duplicate requests for the same device within 24h
  const oneDayAgo = new Date(Date.now() - 86400000).toISOString();
  const { data: recent } = await supabase
    .from("maintenance_requests")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("equipment_id", alert.equipmentId || alert.deviceId)
    .gte("created_at", oneDayAgo)
    .limit(1);

  if (recent?.length) {
    toast.info(`Maintenance request already exists for ${alert.deviceName} (within 24h)`);
    return;
  }

  const priority = alert.severity === "critical" ? "urgent" : alert.severity === "high" ? "high" : "normal";

  const { data: request, error } = await supabase
    .from("maintenance_requests")
    .insert({
      tenant_id: tenantId,
      title: `IoT Alert: ${alert.deviceName} - ${alert.metric} threshold breach`,
      description: `Sensor ${alert.metric} on ${alert.deviceName} reached ${alert.currentValue} (threshold: ${alert.threshold}). Severity: ${alert.severity}.`,
      equipment_id: alert.equipmentId || alert.deviceId,
      priority,
      status: "pending",
      created_by: userId,
    })
    .select("id")
    .single();

  if (error || !request) {
    console.error("Failed to create IoT maintenance request:", error);
    return;
  }

  logAuditAction(tenantId, userId, "created", "maintenance_request", request.id, null, {
    source: "iot_sensor",
    device_id: alert.deviceId,
    metric: alert.metric,
    severity: alert.severity,
  });

  triggerWorkflow("maintenance_request_created", tenantId, { id: request.id, source: "iot", severity: alert.severity }, userId);

  toast.warning(`Maintenance request created: ${alert.deviceName} ${alert.metric} alert`, {
    action: { label: "View", onClick: () => window.location.assign("/maintenance") },
  });
}
