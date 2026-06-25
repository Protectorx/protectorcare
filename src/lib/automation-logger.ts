import { supabase } from "@/integrations/supabase/client";
import { dbUntyped } from "@/integrations/supabase/db";

type AutomationStatus = "success" | "failed" | "retried";

/**
 * Log an automation chain execution to the automation_logs table.
 * Fire-and-forget — never throws.
 */
export async function logAutomation(
  tenantId: string | undefined | null,
  chainName: string,
  status: AutomationStatus,
  triggerData?: Record<string, unknown>,
  resultData?: Record<string, unknown>,
  errorMessage?: string
): Promise<void> {
  if (!tenantId) return;
  try {
    await dbUntyped.from("automation_logs").insert({
      tenant_id: tenantId,
      chain_name: chainName,
      status,
      trigger_data: triggerData ?? null,
      result_data: resultData ?? null,
      error_message: errorMessage ?? null,
    });
  } catch (err) {
    console.error("[AutomationLogger] Failed to persist log:", err);
  }
}
