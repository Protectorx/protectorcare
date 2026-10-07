import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { callerIsAuditor, AUDITOR_READ_ONLY_ERROR } from "../_shared/auditor-guard.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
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
// Workflow webhook URLs are configured by tenant admins. A compromised
// or hostile admin can otherwise direct fetch() at internal services:
// localhost, cloud metadata endpoints, CGNAT, private RFC1918 ranges,
// IPv6 link-local, IPv6-mapped IPv4, etc.
//
// The previous host-pattern regex missed:
//   - bare-string IPv6 like ::1 or fe80::/10
//   - dotless decimal/hex forms (0x7f.0.0.1, 2130706433)
//   - IPv6-mapped IPv4 ([::ffff:127.0.0.1])
//   - CGNAT 100.64/10
//   - Embedded user-info: https://attacker@127.0.0.1
//
// This rewrite parses the URL, normalises the host, and rejects every
// reserved or internal block at the *resolved* layer where possible.

const PRIVATE_IPV4_BLOCKS: Array<{ base: number; mask: number }> = [
  { base: ipToInt("10.0.0.0"),     mask: 8  },
  { base: ipToInt("172.16.0.0"),   mask: 12 },
  { base: ipToInt("192.168.0.0"),  mask: 16 },
  { base: ipToInt("127.0.0.0"),    mask: 8  }, // loopback
  { base: ipToInt("169.254.0.0"),  mask: 16 }, // link-local + cloud metadata
  { base: ipToInt("100.64.0.0"),   mask: 10 }, // CGNAT
  { base: ipToInt("0.0.0.0"),      mask: 8  }, // "this network"
  { base: ipToInt("224.0.0.0"),    mask: 4  }, // multicast
  { base: ipToInt("240.0.0.0"),    mask: 4  }, // reserved
];

function ipToInt(ip: string): number {
  return ip.split(".").reduce((acc, p) => (acc << 8) + parseInt(p, 10), 0) >>> 0;
}

function isPrivateIpv4(ip: string): boolean {
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(ip)) return false;
  const n = ipToInt(ip);
  return PRIVATE_IPV4_BLOCKS.some((b) => (n >>> (32 - b.mask)) === (b.base >>> (32 - b.mask)));
}

function isUnsafeIpv6(host: string): boolean {
  // Strip the surrounding brackets a URL hostname will retain.
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (!h.includes(":")) return false;
  if (h === "::1" || h === "::") return true;                          // loopback / unspec
  if (h.startsWith("fe80:") || h.startsWith("fe80::")) return true;     // link-local
  if (h.startsWith("fc") || h.startsWith("fd")) return true;            // ULA
  if (h.startsWith("ff")) return true;                                  // multicast
  // IPv6-mapped IPv4: ::ffff:127.0.0.1
  const mapped = h.match(/::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/);
  if (mapped && isPrivateIpv4(mapped[1])) return true;
  return false;
}

function isUnsafeHostname(hostname: string): boolean {
  const h = hostname.toLowerCase();
  if (h === "localhost" || h.endsWith(".localhost") || h.endsWith(".local")) return true;
  // Cloud metadata endpoints (most providers — IMDS, GCE, Azure, Alibaba, etc.).
  if (h === "metadata.google.internal" || h.startsWith("metadata.google")) return true;
  if (h === "metadata" || h.startsWith("metadata.")) return true;
  return false;
}

function isWebhookUrlSafe(rawUrl: string): boolean {
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return false;
  }
  if (u.protocol !== "https:") return false;
  // Reject embedded user-info: prevents `https://x@127.0.0.1`.
  if (u.username || u.password) return false;
  const host = u.hostname; // already lower-cased by URL spec

  // Numeric IPv4 (dotted-quad and dotless).
  if (/^\d+$/.test(host)) {
    // dotless decimal, e.g. 2130706433 -> 127.0.0.1. Reject; tenant
    // admins should not be entering this form.
    return false;
  }
  if (isPrivateIpv4(host)) return false;
  if (host.startsWith("[") || host.includes(":")) {
    if (isUnsafeIpv6(host)) return false;
  }
  if (isUnsafeHostname(host)) return false;
  return true;
}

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

    for (const wf of workflows) {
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
            const targetUserId = record?.assigned_to || record?.created_by || user_id || wf.created_by;
            await supabase.from("tasks").insert({
              tenant_id,
              title: `Follow up: ${record?.title || trigger_type.replace(/_/g, " ")}`,
              description: `Auto-created by workflow "${wf.name}"`,
              status: "todo",
              priority: "medium",
              assigned_to: targetUserId,
              created_by: user_id ?? wf.created_by,
            });
          }

          if (action.action_type === "send_email") {
            // Queued through the shared transactional email queue (drained by process-email-queue),
            // the same path every other product email uses.
            const to = String((action.action_config || {}).to || "").trim();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
              actionErrors.push(`send_email skipped: invalid recipient "${to}"`);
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
            if (webhookUrl) {
              if (!isWebhookUrlSafe(webhookUrl)) {
                console.error(`Blocked unsafe webhook URL: ${webhookUrl}`);
                actionErrors.push(`webhook blocked (unsafe URL): ${webhookUrl}`);
                continue;
              }
              try {
                // redirect: "manual" — a destination URL that passed
                // isWebhookUrlSafe might 302 to a metadata endpoint or
                // a private address. Manual mode treats redirects as
                // an opaque 302 response so we never follow blindly.
                // 5s timeout caps slow-loris and connection-keep-alive
                // abuse.
                const controller = new AbortController();
                const timeout = setTimeout(() => controller.abort(), 5000);
                await fetch(webhookUrl, {
                  method: config.method || "POST",
                  headers: { "Content-Type": "application/json" },
                  redirect: "manual",
                  signal: controller.signal,
                  body: JSON.stringify({
                    event: trigger_type,
                    workflow: wf.name,
                    tenant_id,
                    record,
                    timestamp: new Date().toISOString(),
                  }),
                });
                clearTimeout(timeout);
              } catch (webhookErr: unknown) {
                const msg = webhookErr instanceof Error ? webhookErr.message : "Unknown";
                console.error(`Webhook call failed for ${webhookUrl}:`, msg);
                actionErrors.push(`webhook failed (${webhookUrl}): ${msg}`);
              }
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
