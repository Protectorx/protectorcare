import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

export async function logAudit(
  tenantId: string,
  userId: string,
  action: string,
  entityType: string,
  entityId?: string,
  oldData?: Record<string, unknown>,
  newData?: Record<string, unknown>
) {
  try {
    await supabase.from("audit_logs").insert({
      tenant_id: tenantId,
      user_id: userId,
      action,
      entity_type: entityType,
      entity_id: entityId || null,
      old_data: (oldData as Json) || null,
      new_data: (newData as Json) || null,
    });
  } catch (err) {
    console.error("Audit log failed:", err);
  }
}

/**
 * Tables that already carry the DB-level `audit_row_trigger` (migrations
 * 20260628000600 / 20260628002100). That trigger writes an audit_logs row for every
 * INSERT/UPDATE/DELETE, capturing the FULL before/after row and auth.uid().
 *
 * Application code also calls logAuditAction for these tables (executeModuleAction does it for
 * every migrateMutation), so one "create client" produced TWO audit_logs rows ~150ms apart with
 * the same action/entity_type/entity_id — verified in prod. The trigger row is the better of the
 * two (full row incl. the generated id, and it cannot be bypassed by a non-app write), so the
 * app-level duplicate is suppressed for exactly these tables and exactly the row-level actions
 * the trigger covers. Any other action on the same table (e.g. "client_pii_decrypt",
 * "employee_details_updated", "invited") is NOT trigger-generated and still logs.
 */
const DB_TRIGGER_AUDITED_TABLES = new Set(["clients", "care_plans", "invoices", "payments", "employees"]);
const DB_TRIGGER_ACTIONS = new Set(["created", "updated", "deleted"]);

/** True when the DB trigger will already have written this exact audit row. */
export function isDbTriggerAudited(entityType: string, action: string): boolean {
  return DB_TRIGGER_AUDITED_TABLES.has(entityType) && DB_TRIGGER_ACTIONS.has(action);
}

/**
 * Convenience wrapper for use inside mutation onSuccess callbacks.
 * Usage: logAuditAction(tenant?.id, user?.id, "created", "deal", deal.id, null, dealData)
 */
export function logAuditAction(
  tenantId: string | undefined | null,
  userId: string | undefined | null,
  action: string,
  entityType: string,
  entityId?: string,
  oldData?: Record<string, unknown> | null,
  newData?: Record<string, unknown> | null
) {
  if (!tenantId || !userId) return;
  // De-duplicate against the DB trigger rather than dropping the app call sites.
  if (isDbTriggerAudited(entityType, action)) return;
  logAudit(tenantId, userId, action, entityType, entityId, oldData ?? undefined, newData ?? undefined);
}
