import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";

/**
 * Trigger a bank feed sync via the basiq-sync edge function.
 * Returns sync results for UI display.
 */
export async function triggerBasiqSync(
  tenantId: string,
  userId: string,
  connectionId: string,
  syncType: "auto" | "manual" = "manual"
): Promise<{ imported: number; duplicated: number; errors: string[] }> {
  const { data, error } = await supabase.functions.invoke("basiq-sync", {
    body: { tenantId, connectionId, syncType },
  });

  if (error) {
    logAuditAction(tenantId, userId, "basiq_sync_failed", "basiq_connection", connectionId, null, {
      error: error.message,
      sync_type: syncType,
    });
    throw error;
  }

  logAuditAction(tenantId, userId, "basiq_sync_completed", "basiq_connection", connectionId, null, {
    imported: data.imported,
    duplicated: data.duplicated,
    sync_type: syncType,
  });

  return data;
}

/**
 * Initiate a Basiq bank connection via the edge function.
 */
export async function connectBankViaBasiq(
  tenantId: string,
  userId: string
): Promise<{ consentUrl: string; basiqUserId: string }> {
  const { data, error } = await supabase.functions.invoke("basiq-connect", {
    body: { tenantId, userId },
  });
  return data;
}

/**
 * Disconnect a Basiq connection and mark it inactive.
 */
export async function disconnectBasiq(
  tenantId: string,
  userId: string,
  connectionId: string
): Promise<void> {
  await supabase
    .from("basiq_connections")
    .update({ status: "disconnected", updated_at: new Date().toISOString() } as any)
    .eq("id", connectionId);

  logAuditAction(tenantId, userId, "basiq_disconnected", "basiq_connection", connectionId);
}
