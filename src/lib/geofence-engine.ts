import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { toast } from "sonner";
import { dbUntyped } from "@/integrations/supabase/db";

/**
 * Haversine formula — distance between two GPS points in meters.
 */
export function haversineDistance(
  lat1: number, lng1: number,
  lat2: number, lng2: number
): number {
  const R = 6371000; // Earth radius in meters
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export interface GeofenceCheckResult {
  allowed: boolean;
  distanceMeters: number;
  radiusMeters: number;
  clientLat: number | null;
  clientLng: number | null;
}

/**
 * Check if worker location is within client geofence.
 * Returns { allowed, distanceMeters }.
 */
export async function checkGeofence(
  clientId: string,
  workerLat: number,
  workerLng: number
): Promise<GeofenceCheckResult> {
  const { data: client } = await supabase
    .from("clients")
    .select("latitude, longitude, geofence_radius_meters")
    .eq("id", clientId)
    .single();

  if (!client?.latitude || !client?.longitude) {
    // No geofence configured — allow by default
    return { allowed: true, distanceMeters: 0, radiusMeters: 0, clientLat: null, clientLng: null };
  }

  const radius = (client as any).geofence_radius_meters ?? 100;
  const distance = haversineDistance(workerLat, workerLng, client.latitude, client.longitude);

  return {
    allowed: distance <= radius,
    distanceMeters: Math.round(distance),
    radiusMeters: radius,
    clientLat: client.latitude,
    clientLng: client.longitude,
  };
}

/**
 * Log a geofence violation and create a shift alert.
 */
export async function logGeofenceViolation(
  tenantId: string,
  userId: string,
  shiftId: string | null,
  employeeId: string,
  clientId: string,
  workerLat: number,
  workerLng: number,
  result: GeofenceCheckResult
) {
  // Log the violation
  await dbUntyped.from("geofence_violations").insert({
    tenant_id: tenantId,
    shift_id: shiftId,
    employee_id: employeeId,
    client_id: clientId,
    worker_lat: workerLat,
    worker_lng: workerLng,
    client_lat: result.clientLat,
    client_lng: result.clientLng,
    distance_meters: result.distanceMeters,
    allowed_radius_meters: result.radiusMeters,
    action_taken: "blocked",
  });

  // Create alert for admin/manager
  await dbUntyped.from("shift_alerts").insert({
    tenant_id: tenantId,
    shift_id: shiftId,
    employee_id: employeeId,
    client_id: clientId,
    alert_type: "geofence_violation",
    severity: "high",
    title: "Geofence Violation — Check-in Blocked",
    description: `Worker attempted check-in ${result.distanceMeters}m from client (allowed: ${result.radiusMeters}m). GPS: ${workerLat.toFixed(5)}, ${workerLng.toFixed(5)}`,
    gps_lat: workerLat,
    gps_lng: workerLng,
  });

  // Audit
  logAuditAction(tenantId, userId, "geofence_violation", "client_attendance", shiftId || undefined, null, {
    worker_lat: workerLat,
    worker_lng: workerLng,
    distance: result.distanceMeters,
    radius: result.radiusMeters,
  });
}

/**
 * Check for missed check-ins: shifts that started > grace period ago without attendance.
 * Call this periodically or via cron.
 */
export async function detectMissedCheckins(
  tenantId: string,
  graceMinutes: number = 15
) {
  const now = new Date();
  const cutoff = new Date(now.getTime() - graceMinutes * 60000);
  const todayStr = now.toISOString().split("T")[0];

  // Find shifts that should have started but have no attendance
  const { data: shifts } = await supabase
    .from("client_shifts")
    .select("id, employee_id, client_id, start_time, title")
    .eq("tenant_id", tenantId)
    .eq("shift_date", todayStr)
    .in("status", ["scheduled", "approved"])
    .lte("start_time", cutoff.toTimeString().slice(0, 8))
    .not("employee_id", "is", null);

  if (!shifts?.length) return [];

  const alerts: any[] = [];

  for (const shift of shifts) {
    // Check if attendance exists
    const { count } = await dbUntyped
      .from("client_attendances")
      .select("id", { count: "exact", head: true })
      .eq("shift_id", shift.id);

    if ((count || 0) > 0) continue;

    // Check if alert already exists
    const { count: alertCount } = await dbUntyped
      .from("shift_alerts")
      .select("id", { count: "exact", head: true })
      .eq("shift_id", shift.id)
      .eq("alert_type", "missed_checkin")
      .eq("status", "open");

    if ((alertCount || 0) > 0) continue;

    // Create alert
    const { data: alert } = await dbUntyped
      .from("shift_alerts")
      .insert({
        tenant_id: tenantId,
        shift_id: shift.id,
        employee_id: shift.employee_id,
        client_id: shift.client_id,
        alert_type: "missed_checkin",
        severity: "high",
        title: `Missed Check-in: ${shift.title || "Shift"}`,
        description: `Worker failed to check in. Shift was scheduled to start at ${shift.start_time}.`,
      })
      .select("id")
      .single();

    // Mark shift as at-risk
    await supabase
      .from("client_shifts")
      .update({ status: "at_risk" as any, updated_at: new Date().toISOString() })
      .eq("id", shift.id);

    alerts.push(alert);
  }

  return alerts;
}
