import { supabase } from "@/integrations/supabase/client";
import { captureMessage, captureError } from "@/lib/error-logger";

export async function triggerWorkflow(
  triggerType: string,
  tenantId: string,
  record: Record<string, unknown>,
  userId: string
) {
  try {
    const { data, error } = await supabase.functions.invoke("execute-workflow", {
      body: {
        trigger_type: triggerType,
        tenant_id: tenantId,
        record,
        user_id: userId,
      },
    });
    if (error) {
      captureMessage(`workflow trigger failed for ${triggerType}`, "error", {
        component: "workflow-trigger", tenantId, metadata: { triggerType, error: error.message },
      });
    }
    return data;
  } catch (err) {
    captureError(err instanceof Error ? err : new Error(String(err)), {
      component: "workflow-trigger", tenantId, action: triggerType,
    });
  }
}
