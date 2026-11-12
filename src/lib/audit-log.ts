import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";

/**
 * Write a client audit row. Its user_id is always the user of the session the insert is sent with: the database
 * refuses a client audit row whose user_id is not auth.uid() (task #12 G4), and the actor of a client write is
 * by definition the signed-in user. `userId` is kept for the call sites; if it names someone else the row still
 * records the signed-in user (and says so in the console), and with no session nothing is written. The insert
 * carries the token of the session the actor was read from, so the row and its auth.uid() always agree (no
 * refusal if another tab signs in as someone else between the two).
 */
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
    const { data: auth, error: authError } = await supabase.auth.getSession();
    const actor = auth.session?.user?.id;
    const token = auth.session?.access_token;
    if (authError || !actor || !token) {
      console.warn("Audit log skipped: no signed-in session", { action, entityType });
      return;
    }
    if (userId && userId !== actor) {
      console.warn("Audit log: the caller named another user; recording the signed-in user", { action, entityType });
    }
    const { error } = await supabase.from("audit_logs").insert({
      tenant_id: tenantId,
      user_id: actor,
      action,
      entity_type: entityType,
      entity_id: entityId || null,
      old_data: (oldData as Json) || null,
      new_data: (newData as Json) || null,
    }).setHeader("Authorization", `Bearer ${token}`);
    if (error) console.error("Audit log failed:", error.message);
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
