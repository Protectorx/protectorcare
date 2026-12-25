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
 * The geofence check for a shift: on the participant's pin, unless the office recorded the support happening
 * away from the participant's address (#182: a service postcode), where there is no pin to check against (the
 * location is still recorded with the check-in).
 */
export async function checkShiftGeofence(
  shift: { service_postcode?: string | null } | null | undefined,
  clientId: string,
  workerLat: number,
  workerLng: number
): Promise<GeofenceCheckResult> {
  if (shift?.service_postcode) return { allowed: true, distanceMeters: 0, radiusMeters: 0, clientLat: null, clientLng: null };
  return checkGeofence(clientId, workerLat, workerLng);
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

// Missed check-ins are raised by the database (sweep_missed_checkins, every five minutes, with each
// organisation's grace period and timezone), not from a browser.
