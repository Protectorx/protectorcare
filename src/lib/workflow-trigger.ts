import { supabase } from "@/integrations/supabase/client";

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
    if (error) console.error("Workflow trigger error:", error);
    return data;
  } catch (err) {
    console.error("Workflow trigger failed:", err);
  }
}
