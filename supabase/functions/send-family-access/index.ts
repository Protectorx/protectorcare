// Email a family member their Family Portal access code (as a magic link). Admin/manager-gated;
// enqueues via the transactional email queue (sends once the email pipeline is configured).
//
//   automatic ({family_user_id})              → the access email on creation, once: key
//                                               family-access-<id>-initial. If it was already sent or
//                                               is still queued, that is reported and the token is NOT
//                                               rotated (rotating would kill the link already on its way).
//   resend    ({family_user_id, resend:true}) → the "Resend access email" action: a new token and a new
//                                               email every time (fresh nonce in the key, so the #37
//                                               dedupe does not swallow it).
// Every request is tagged {ref_type:'family_portal_user', ref_id} in email_send_log, so the page shows
// the real status via email_delivery_status().
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { emailDeliveryConfigured, enqueueTrackedEmail, priorTrackedEmail, recentTrackedRequest, trackedEmailKey } from "../_shared/tracked-email.ts";
import { appUrlOrResponse } from "../_shared/app-url.ts";
import { checkTenantWritable } from "../_shared/tenant-access.ts";

const SENDER_DOMAIN = "notify.prtcas.com.au";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function esc(s: unknown): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

serveWithSentry("send-family-access", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!bearer || bearer === anonKey) return json({ error: "Authentication required" }, 401);

  const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);

  const isStaff =
    (await admin.rpc("has_role", { _user_id: user.id, _role: "company_admin" })).data === true ||
    (await admin.rpc("has_role", { _user_id: user.id, _role: "platform_admin" })).data === true ||
    (await admin.rpc("has_role", { _user_id: user.id, _role: "manager" })).data === true;
  if (!isStaff) return json({ error: "Admin/manager only" }, 403);

  const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
  if (!tenantId) return json({ error: "No tenant" }, 403);
  // SEC6: not while the organisation's subscription has ended (read-only or closed)
  const writable = await checkTenantWritable(admin, String(tenantId));
  if (!writable.ok) return json(writable.body, writable.status);

  let body: { family_user_id?: string; resend?: unknown };
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const fid = String(body.family_user_id || "");
  if (!fid) return json({ error: "family_user_id required" }, 400);

  const { data: fu } = await admin
    .from("family_portal_users")
    .select("id, tenant_id, email, name, revoked_at, is_active, clients(name)")
    .eq("id", fid).eq("tenant_id", tenantId).maybeSingle();
  if (!fu) return json({ error: "family_user_not_found" }, 404);
  if ((fu as any).revoked_at) return json({ error: "access_revoked" }, 409);
  const email = (fu as any).email as string | null;
  if (!email) return json({ error: "no_email_on_record" }, 400);
  if ((fu as any).is_active === false) return json({ error: "access_inactive" }, 409);

  const resend = body.resend === true;
  const baseKey = `family-access-${fu.id}-initial`;
  // A re-send seconds after another request (double click, second tab) is not a new decision to
  // email again, and rotating the token now would kill the link that request is carrying.
  const prior = resend
    ? await recentTrackedRequest(admin, "family_portal_user", fu.id, String(tenantId))
    : await priorTrackedEmail(admin, baseKey);
  if ("error" in prior) return json({ error: "prior_send_check_failed", detail: prior.error }, 500);
  if (prior.status) {
    return json({
      ok: true,
      status: prior.status === "sent" ? "already_sent" : "already_queued",
      emailed_to: email,
      message_id: prior.messageId,
      delivery_configured: emailDeliveryConfigured(),
    });
  }

  // The portal link goes to the app (the APP_URL secret; no fallback: board task CFG2). Checked before the token is
  // rotated, so a missing setting leaves the current link working rather than sending one that opens nothing.
  const app = appUrlOrResponse(corsHeaders);
  if (app instanceof Response) return app;

  // Tokens are stored only as a sha256 hash (a DB trigger hashes and discards any plaintext), so
  // each send issues a fresh 90-day token — the previous link stops working, which is what a
  // resend after a lost or forwarded email should do anyway.
  const token = crypto.randomUUID();
  const { error: rotErr } = await admin.from("family_portal_users").update({
    access_token_hash: await sha256Hex(token),
    access_token: null,
    expires_at: new Date(Date.now() + 90 * 86400_000).toISOString(),
  }).eq("id", fu.id);
  if (rotErr) return json({ error: "token_issue_failed", detail: rotErr.message }, 500);

  const { data: tenant } = await admin.from("tenants").select("name").eq("id", tenantId).maybeSingle();
  const tenantName = (tenant as any)?.name || "ProtectorCare";
  const link = `${app}/family-portal?token=${encodeURIComponent(token)}`;
  const clientName = (fu as any).clients?.name || "your family member";

  const html = [
    `<div style="font-family:Arial,Helvetica,sans-serif;color:#1a1a1a;max-width:520px;margin:auto">`,
    `<h2 style="color:#ec3013">${esc(tenantName)} — Family Portal access</h2>`,
    `<p>Hi ${esc((fu as any).name || "")},</p>`,
    `<p>You now have read-only access to ${esc(clientName)}'s care information — shift schedule, care notes, and updates.</p>`,
    `<p><a href="${esc(link)}" style="display:inline-block;background:#ec3013;color:#fff;padding:10px 18px;border-radius:0;text-decoration:none;font-weight:600">Open the Family Portal</a></p>`,
    `<p style="font-size:12px;color:#6b7280">If the button doesn't work, paste this access code in the portal:<br><code style="font-size:12px">${esc(token)}</code></p>`,
    `<p style="font-size:12px;color:#9ca3af">Access is read-only and can be revoked at any time by ${esc(tenantName)}.</p>`,
    `</div>`,
  ].join("");

  const r = await enqueueTrackedEmail(admin, {
    to: email,
    from: `${tenantName} <noreply@${SENDER_DOMAIN}>`,
    senderDomain: SENDER_DOMAIN,
    subject: `Your ${tenantName} Family Portal access`,
    html,
    text: `Open the Family Portal: ${link}\n\nOr paste this access code: ${token}`,
    label: "family-portal-access",
    idempotencyKey: trackedEmailKey(baseKey, resend ? crypto.randomUUID() : null),
    ref: { type: "family_portal_user", id: fu.id, tenantId: String(tenantId), resend, requestedBy: user.id },
  });
  if (!r.ok) return json({ error: "enqueue_failed", detail: r.error }, 500);

  return json({
    ok: true,
    status: "queued",
    emailed_to: email,
    message_id: r.messageId,
    // Queued is not sent: mail leaves only once SES is configured.
    delivery_configured: emailDeliveryConfigured(),
  });
});
