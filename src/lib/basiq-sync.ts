import { supabase } from "@/integrations/supabase/client";
import { logAuditAction } from "@/lib/audit-log";
import { edgeFunctionMessage } from "@/lib/edge-function-error";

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

  if (error || (data as { error?: string } | null)?.error) {
    const message = await edgeFunctionMessage(error, data, "Bank sync failed");
    logAuditAction(tenantId, userId, "basiq_sync_failed", "basiq_connection", connectionId, null, {
      error: message,
      sync_type: syncType,
    });
    throw new Error(message);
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
  if (error || (data as { error?: string } | null)?.error) {
    const message = await edgeFunctionMessage(error, data, "Could not start the bank connection");
    throw new Error(/BASIQ_API_KEY not configured/i.test(message) ? "Bank feeds are not configured on this platform." : message);
  }
  const res = data as { consentUrl?: string; basiqUserId?: string } | null;
  if (!res?.consentUrl) throw new Error("The bank connection service did not return a consent link.");
  return { consentUrl: res.consentUrl, basiqUserId: res.basiqUserId ?? "" };
}

/**
 * Disconnect a Basiq connection and mark it inactive.
 */
export async function disconnectBasiq(
  tenantId: string,
  userId: string,
  connectionId: string
): Promise<void> {
  const { error } = await supabase
    .from("basiq_connections")
    .update({ status: "disconnected", updated_at: new Date().toISOString() } as any)
    .eq("id", connectionId);
  if (error) throw new Error(error.message);

  logAuditAction(tenantId, userId, "basiq_disconnected", "basiq_connection", connectionId);
}
