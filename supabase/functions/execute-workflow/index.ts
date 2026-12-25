import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
import { checkOutboundUrl, type Resolver } from "../_shared/url-safety.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

const EXECUTABLE_ACTIONS = new Set(["send_notification", "create_task", "call_webhook", "send_email"]);
const WORKFLOW_SENDER_DOMAIN = "notify.prtcas.com.au";

function escapeHtml(v: string): string {
  return v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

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
    // --- Caller authentication ---
    // Two callers:
    //   * the browser (a signed-in user) — tenant must match the caller's profile;
    //   * the server-side dispatcher (public.dispatch_workflow_events, run by pg_cron) — it posts
    //     with the vault service_role key, so tenant workflows fire for invoices/tasks/etc. created
    //     by cron, DB triggers and other edge functions too. isServiceRoleAuth relies on
    //     verify_jwt=true for this function (pinned in supabase/config.toml).
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    const serviceCall = isServiceRoleAuth(req);

    let callerUserId: string | null = null;
    if (!serviceCall) {
      const anonClient = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_ANON_KEY")!,
        { global: { headers: { Authorization: authHeader } } }
      );

      const token = authHeader.replace("Bearer ", "");
      const { data: claimsData, error: claimsError } = await anonClient.auth.getClaims(token);
      if (claimsError || !claimsData?.claims?.sub) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      callerUserId = claimsData.claims.sub as string;
    }

    // --- Service role client for DB operations ---
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const body = await req.json();
    const { trigger_type, tenant_id, record } = body;
    // A browser caller acts as itself; only the service dispatcher may name another actor.
    const user_id: string | null = serviceCall ? (body.user_id ?? null) : callerUserId;
    // Set by the dispatcher: the workflow_event_outbox row this call delivers. Used to make
    // email message ids stable, so a retried delivery is de-duplicated by the email queue.
    const outboxId: string | null = serviceCall && typeof body.outbox_id === "string" ? body.outbox_id : null;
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

    if (typeof tenant_id !== "string" || typeof trigger_type !== "string") {
      return new Response(JSON.stringify({ error: "tenant_id and trigger_type are required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!serviceCall) {
      // --- Tenant ownership check ---
      const { data: profile } = await supabase
        .from("profiles")
        .select("tenant_id")
        .eq("id", callerUserId!)
        .single();

      if (!profile || profile.tenant_id !== tenant_id) {
        return new Response(JSON.stringify({ error: "Forbidden: tenant mismatch" }), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
      if (await callerIsAuditor(supabase, callerUserId!)) {
        return new Response(JSON.stringify(AUDITOR_READ_ONLY_ERROR), {
          status: 403,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }
    }

    // Workflows must be switched on, in the plan and paid up (SEC6), for a browser call and for the dispatcher's
    // service calls alike, before any workflow is read or run.
    const { data: workflowsOn, error: entErr } = await supabase.rpc("module_active_for_tenant", { _tenant_id: tenant_id, _module_id: "workflows" });
    if (entErr) {
      return new Response(JSON.stringify({ error: "entitlement_check_failed" }), {
        status: 500,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
    if (workflowsOn !== true) {
      return new Response(JSON.stringify({ error: "module_not_enabled", module: "workflows", executed: 0 }), {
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

    let alreadyRan = 0;
    for (const wf of workflows) {
      // A retried delivery of the same outbox event (e.g. pg_net timed out while this function was
      // still working) must not run a workflow twice: skip workflows already logged for it.
      if (outboxId) {
        const { data: prior, error: priorErr } = await supabase
          .from("workflow_logs").select("id")
          .eq("workflow_id", wf.id).eq("trigger_data->>outbox_id", outboxId).limit(1);
        if (priorErr) {
          // Non-2xx so the dispatcher retries the event; workflows already run are logged and skipped then.
          return new Response(JSON.stringify({ error: `idempotency check failed: ${priorErr.message}`, executed }), {
            status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" },
          });
        }
        if (prior && prior.length > 0) { alreadyRan++; continue; }
      }
      try {
        const actions = [...(wf.workflow_actions || [])].sort(
          (a: { action_order?: number }, b: { action_order?: number }) => (a.action_order ?? 0) - (b.action_order ?? 0),
        );
        // Track per-action failures so a webhook/notification/task error is not
        // silently reported as a successful run.
        const actionErrors: string[] = [];

        for (const action of actions) {
          if (!EXECUTABLE_ACTIONS.has(action.action_type)) {
            // update_field / assign_user exist in the enum but the engine has never executed them;
            // save_workflow() no longer accepts them. Record the no-op instead of reporting success.
            actionErrors.push(`action "${action.action_type}" is not supported by the workflow engine`);
            continue;
          }
          if (action.action_type === "send_notification") {
            // Server-side events (cron billing etc.) have no acting user: fall back to the
            // person who built the workflow so the notification still reaches someone.
            const targetUserId = record?.assigned_to || record?.created_by || user_id || wf.created_by;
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
            const targetUserId = record?.assigned_to || record?.created_by || user_id || wf.created_by;
            // Through workflow_create_task so the task_created event this insert raises carries the
            // chain depth — the loop guard for "Task Created → Create Task" workflows.
            const { error: tErr } = await supabase.rpc("workflow_create_task", {
              p_tenant: tenant_id,
              p_title: `Follow up: ${record?.title || record?.invoice_number || trigger_type.replace(/_/g, " ")}`,
              p_description: `Auto-created by workflow "${wf.name}"`,
              p_assigned_to: targetUserId ?? null,
              p_created_by: user_id ?? wf.created_by ?? null,
              p_depth: _depth,
            });
            if (tErr) actionErrors.push(`task not created: ${tErr.message}`);
          }

          if (action.action_type === "send_email") {
            // Queued through the shared transactional email queue (drained by process-email-queue),
            // the same path every other product email uses.
            const to = String((action.action_config || {}).to || "").trim();
            // A client of the organisation who asked to be contacted another way (phone or text message) is not
            // emailed by a workflow either (Q25), as send-transactional-email already honours; when the check
            // itself fails, nothing is sent.
            const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to);
            const { data: withheldBy, error: preferenceErr } = valid
              ? await supabase.rpc("client_contact_withheld", { _tenant_id: tenant_id, _channel: "email", _address: to })
              : { data: null, error: null };
            if (!valid) {
              actionErrors.push(`send_email skipped: invalid recipient "${to}"`);
            } else if (preferenceErr) {
              actionErrors.push(`send_email not sent (${to}): the client's contact preference could not be checked`);
            } else if (withheldBy) {
              const how = withheldBy === "sms" ? "text message" : String(withheldBy);
              actionErrors.push(`send_email not sent (${to}): the recipient is a client who asked to be contacted by ${how}, not by email`);
            } else {
              const { data: tenantRow } = await supabase.from("tenants").select("name").eq("id", tenant_id).maybeSingle();
              const tenantName = (tenantRow?.name as string) || "ProtectorCare";
              const what = `${trigger_type.replace(/_/g, " ")}${record?.title ? `: ${record.title}` : record?.invoice_number ? `: ${record.invoice_number}` : ""}`;
              const { error: enqErr } = await supabase.rpc("enqueue_email", {
                queue_name: "transactional_emails",
                payload: {
                  message_id: `workflow-${action.id}-${outboxId ?? crypto.randomUUID()}`,
                  to,
                  from: `${tenantName} <noreply@${WORKFLOW_SENDER_DOMAIN}>`,
                  sender_domain: WORKFLOW_SENDER_DOMAIN,
                  subject: `Workflow: ${wf.name}`,
                  html: `<p>The workflow <strong>${escapeHtml(wf.name)}</strong> ran because of ${escapeHtml(what)}.</p>`,
                  text: `The workflow "${wf.name}" ran because of ${what}.`,
                  purpose: "transactional",
                  label: "workflow_email",
                  tenant_id,
                  // Automated tenant messaging: held, not re-routed, while the tenant's sending domain
                  // is paused for a deliverability review (resolve_email_sender, 20261001030000).
                  email_category: "crm",
                },
              });
              if (enqErr) actionErrors.push(`send_email failed (${to}): ${enqErr.message}`);
            }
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
          trigger_data: { trigger_type, record_id: record?.id, outbox_id: outboxId, depth: _depth },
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
          trigger_data: { trigger_type, record_id: record?.id, outbox_id: outboxId, depth: _depth },
        });
      }
    }

    // Callers see failures, not just a success count.
    return new Response(JSON.stringify({ executed, already_ran: alreadyRan, failed: failedRuns.length, failures: failedRuns }), {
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
