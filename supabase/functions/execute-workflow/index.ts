import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";
import { checkOutboundUrl, type Resolver } from "../_shared/url-safety.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

// ─── SSRF guard ──────────────────────────────────────────────────────
// Workflow webhook URLs are configured by tenant admins. Shared rules with deliver-webhooks
// (_shared/url-safety.ts): https only, no credentials, no private / loopback / link-local / CGNAT /
// metadata targets (IPv4 + IPv6 incl. mapped forms), re-checked against the resolved DNS answer.
const resolveDns: Resolver | undefined = typeof Deno.resolveDns === "function"
  ? async (host, type) => {
    try {
      return await Deno.resolveDns(host, type);
    } catch (e) {
      if (e instanceof Deno.errors.NotFound) return [];
      throw e;
    }
  }
  : undefined;

serveWithSentry("execute-workflow", async (req: Request) => {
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

    const body = await req.json();
    const { trigger_type, tenant_id, record, user_id } = body;
    // Caller-controlled depth was previously trusted as-is — a
    // negative or non-numeric value bypassed the recursion guard.
    // Clamp to a non-negative integer.
    const _depth = Math.max(0, Math.floor(Number(body._depth) || 0));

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
    if (await callerIsAuditor(supabase, callerUserId)) {
      return new Response(JSON.stringify(AUDITOR_READ_ONLY_ERROR), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Find active workflows matching this trigger
    const { data: workflows, error: wfErr } = await supabase
      .from("workflows")
      .select("*, workflow_actions(*)")
      .eq("tenant_id", tenant_id)
      .eq("trigger_type", trigger_type)
      .eq("is_active", true);

    if (wfErr) {
      // 22P02: trigger_type is not a workflow_trigger enum member — no workflow
      // row can exist for it, so it's zero matches, not a failure. Anything else
      // is a real error and must not be silently treated as "no workflows".
      if ((wfErr as { code?: string }).code === "22P02") {
        return new Response(JSON.stringify({ executed: 0, skipped: "unknown_trigger_type" }), {
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: wfErr.message }), {
        status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!workflows || workflows.length === 0) {
      return new Response(JSON.stringify({ executed: 0 }), {
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    let executed = 0;
    const failedRuns: Array<{ workflow_id: string; errors: string[] }> = [];

    for (const wf of workflows) {
      try {
        const actions = wf.workflow_actions || [];
        // Track per-action failures so a webhook/notification/task error is not
        // silently reported as a successful run.
        const actionErrors: string[] = [];

        for (const action of actions) {
          if (action.action_type === "send_notification") {
            const targetUserId = record?.assigned_to || record?.created_by || user_id;
            if (targetUserId) {
              const link = getLink(trigger_type);
              const { error: nErr } = await supabase.from("notifications").insert({
                tenant_id,
                user_id: targetUserId,
                title: `Workflow: ${wf.name}`,
                message: `Triggered by ${trigger_type.replace(/_/g, " ")}${record?.title ? `: ${record.title}` : ""}`,
                type: "info",
                link,
              });
              if (nErr) actionErrors.push(`notification not created: ${nErr.message}`);
            } else {
              actionErrors.push("notification not created: no recipient (record has no assignee/creator and no user_id)");
            }
          }

          if (action.action_type === "create_task") {
            const targetUserId = record?.assigned_to || record?.created_by || user_id;
            const { error: tErr } = await supabase.from("tasks").insert({
              tenant_id,
              title: `Follow up: ${record?.title || trigger_type.replace(/_/g, " ")}`,
              description: `Auto-created by workflow "${wf.name}"`,
              status: "todo",
              priority: "medium",
              assigned_to: targetUserId,
              created_by: user_id,
            });
            if (tErr) actionErrors.push(`task not created: ${tErr.message}`);
          }

          if (action.action_type === "call_webhook") {
            const config = action.action_config || {};
            const webhookUrl = config.url;
            if (!webhookUrl) {
              actionErrors.push("webhook not called: no URL configured");
              continue;
            }
            const safety = await checkOutboundUrl(String(webhookUrl), resolveDns);
            if (!safety.ok) {
              console.error(`Blocked unsafe webhook URL: ${webhookUrl} (${safety.reason})`);
              actionErrors.push(`webhook blocked (${safety.reason}): ${webhookUrl}`);
              continue;
            }
            try {
              // redirect: "manual" — a URL that passed the guard might 302 to a metadata endpoint or a
              // private address; a redirect is treated as a failure, never followed. 5s timeout caps
              // slow-loris and keep-alive abuse.
              const res = await fetch(webhookUrl, {
                method: config.method || "POST",
                headers: { "Content-Type": "application/json" },
                redirect: "manual",
                signal: AbortSignal.timeout(5000),
                body: JSON.stringify({
                  event: trigger_type,
                  workflow: wf.name,
                  tenant_id,
                  record,
                  timestamp: new Date().toISOString(),
                }),
              });
              await res.text().catch(() => "");
              if (res.status >= 300 && res.status < 400) {
                actionErrors.push(`webhook ${webhookUrl} answered HTTP ${res.status} (redirects are not followed)`);
              } else if (!res.ok) {
                actionErrors.push(`webhook ${webhookUrl} answered HTTP ${res.status}`);
              }
            } catch (webhookErr: unknown) {
              const msg = webhookErr instanceof Error ? webhookErr.message : "Unknown";
              console.error(`Webhook call failed for ${webhookUrl}:`, msg);
              actionErrors.push(`webhook failed (${webhookUrl}): ${msg}`);
            }
          }
        }

        // Mark the run honestly: partial when some actions failed, success when
        // all completed. Previously every run was logged as "success".
        await supabase.from("workflow_logs").insert({
          workflow_id: wf.id,
          tenant_id,
          status: actionErrors.length > 0 ? "partial" : "success",
          error_message: actionErrors.length > 0 ? actionErrors.join("; ") : null,
          trigger_data: { trigger_type, record_id: record?.id },
        });

        if (actionErrors.length === 0) executed++;
        else failedRuns.push({ workflow_id: wf.id, errors: actionErrors });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : "Unknown error";
        failedRuns.push({ workflow_id: wf.id, errors: [msg] });
        await supabase.from("workflow_logs").insert({
          workflow_id: wf.id,
          tenant_id,
          status: "error",
          error_message: msg,
          trigger_data: { trigger_type, record_id: record?.id },
        });
      }
    }

    // Callers see failures, not just a success count.
    return new Response(JSON.stringify({ executed, failed: failedRuns.length, failures: failedRuns }), {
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
