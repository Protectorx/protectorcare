import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// Allowlist of safe URL patterns for webhook calls
const ALLOWED_WEBHOOK_PATTERNS = [
  /^https:\/\//,  // Must be HTTPS
];

const BLOCKED_WEBHOOK_PATTERNS = [
  /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+)/i,
  /^https?:\/\/metadata\.google/i,
  /^https?:\/\/169\.254\./,
];

function isWebhookUrlSafe(url: string): boolean {
  if (!ALLOWED_WEBHOOK_PATTERNS.some((p) => p.test(url))) return false;
  if (BLOCKED_WEBHOOK_PATTERNS.some((p) => p.test(url))) return false;
  return true;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // --- JWT validation ---
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const anonClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const token = authHeader.replace("Bearer ", "");
    const { data: claimsData, error: claimsError } = await anonClient.auth.getClaims(token);
    if (claimsError || !claimsData?.claims) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const callerUserId = claimsData.claims.sub;

    // --- Service role client for DB operations ---
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { trigger_type, tenant_id, record, user_id, _depth = 0 } = await req.json();

    // Workflow loop protection: max 3 levels of recursion
    if (_depth > 3) {
      return new Response(JSON.stringify({ error: "Workflow recursion limit reached", executed: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // --- Tenant ownership check ---
    const { data: profile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", callerUserId)
      .single();

    if (!profile || profile.tenant_id !== tenant_id) {
      return new Response(JSON.stringify({ error: "Forbidden: tenant mismatch" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Find active workflows matching this trigger
    const { data: workflows } = await supabase
      .from("workflows")
      .select("*, workflow_actions(*)")
      .eq("tenant_id", tenant_id)
      .eq("trigger_type", trigger_type)
      .eq("is_active", true);

    if (!workflows || workflows.length === 0) {
      return new Response(JSON.stringify({ executed: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let executed = 0;

    for (const wf of workflows) {
      try {
        const actions = wf.workflow_actions || [];
        
        for (const action of actions) {
          if (action.action_type === "send_notification") {
            const targetUserId = record?.assigned_to || record?.created_by || user_id;
            if (targetUserId) {
              const link = getLink(trigger_type);
              await supabase.from("notifications").insert({
                tenant_id,
                user_id: targetUserId,
                title: `Workflow: ${wf.name}`,
                message: `Triggered by ${trigger_type.replace(/_/g, " ")}${record?.title ? `: ${record.title}` : ""}`,
                type: "info",
                link,
              });
            }
          }

          if (action.action_type === "create_task") {
            const targetUserId = record?.assigned_to || record?.created_by || user_id;
            await supabase.from("tasks").insert({
              tenant_id,
              title: `Follow up: ${record?.title || trigger_type.replace(/_/g, " ")}`,
              description: `Auto-created by workflow "${wf.name}"`,
              status: "todo",
              priority: "medium",
              assigned_to: targetUserId,
              created_by: user_id,
            });
          }

          if (action.action_type === "call_webhook") {
            const config = action.action_config || {};
            const webhookUrl = config.url;
            if (webhookUrl) {
              if (!isWebhookUrlSafe(webhookUrl)) {
                console.error(`Blocked unsafe webhook URL: ${webhookUrl}`);
                continue;
              }
              try {
                await fetch(webhookUrl, {
                  method: config.method || "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    event: trigger_type,
                    workflow: wf.name,
                    tenant_id,
                    record,
                    timestamp: new Date().toISOString(),
                  }),
                });
              } catch (webhookErr: unknown) {
                const msg = webhookErr instanceof Error ? webhookErr.message : "Unknown";
                console.error(`Webhook call failed for ${webhookUrl}:`, msg);
              }
            }
          }
        }

        await supabase.from("workflow_logs").insert({
          workflow_id: wf.id,
          tenant_id,
          status: "success",
          trigger_data: { trigger_type, record_id: record?.id },
        });

        executed++;
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        await supabase.from("workflow_logs").insert({
          workflow_id: wf.id,
          tenant_id,
          status: "error",
          error_message: msg,
          trigger_data: { trigger_type, record_id: record?.id },
        });
      }
    }

    return new Response(JSON.stringify({ executed }), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Unknown error";
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

function getLink(trigger_type: string): string | null {
  if (trigger_type.startsWith("deal_")) return "/crm";
  if (trigger_type.startsWith("invoice_")) return "/finance";
  if (trigger_type.startsWith("task_")) return "/projects";
  if (trigger_type.startsWith("order_")) return "/sales";
  if (trigger_type === "employee_added") return "/hr";
  if (trigger_type === "care_plan_created" || trigger_type === "shift_roster_created") return "/client-management";
  if (trigger_type === "shift_completed_notify") return "/client-management";
  if (trigger_type === "service_record_created") return "/client-management";
  if (trigger_type === "budget_warning") return "/client-management";
  if (trigger_type === "sla_breach") return "/client-management";
  return null;
}
