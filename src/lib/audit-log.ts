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
  logAudit(tenantId, userId, action, entityType, entityId, oldData ?? undefined, newData ?? undefined);
}
