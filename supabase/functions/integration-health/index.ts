// Live integration configuration for the Integrations Status page.
//
// Audit 2026-09: the page only showed hand-written rows (last edited 2026-06-25) — Stripe "no
// automated charges", trials "don't auto-disable" — and had no row at all for email, SMS,
// accounting or bank feeds, so nobody was told outbound email had never been configured.
// This function reports, for a signed-in user, WHETHER each integration's server credentials are
// present (booleans only — never a secret value) plus the email queue backlog, so the page can
// show real state instead of static text.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const has = (...keys: string[]) => keys.every((k) => !!(Deno.env.get(k) ?? "").trim());

serveWithSentry("integration-health", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  const url = Deno.env.get("SUPABASE_URL")!;
  const admin = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const bearer = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!bearer) return json({ error: "not_authenticated", detail: "Sign in to view integration status." }, 401);
  const { data: { user }, error: userErr } = await admin.auth.getUser(bearer);
  if (userErr || !user) return json({ error: "not_authenticated", detail: "Your session has expired — sign in again." }, 401);
  // Organisation admins only (the page is company_admin / platform_admin). The email backlog is a
  // platform-wide count, so it is not shown to workers, families or clients.
  const { data: roleRows, error: roleErr } = await admin.from("user_roles").select("role").eq("user_id", user.id);
  if (roleErr) return json({ error: "role_check_failed", detail: "Could not check your access — try again." }, 500);
  const allowed = (roleRows ?? []).some((r: { role: string }) => r.role === "company_admin" || r.role === "platform_admin");
  if (!allowed) return json({ error: "forbidden", detail: "Only organisation administrators can view integration health." }, 403);

  // Email backlog: messages waiting in the log that were never handed to the provider.
  const since = new Date(Date.now() - 60 * 60_000).toISOString();
  const [pendingOld, sentRecent, plans] = await Promise.all([
    admin.from("email_send_log").select("id", { count: "exact", head: true }).eq("status", "pending").lt("created_at", since),
    admin.from("email_send_log").select("id", { count: "exact", head: true }).eq("status", "sent")
      .gte("created_at", new Date(Date.now() - 7 * 86_400_000).toISOString()),
    // Public, priced plans that cannot be bought online because no Stripe price is set.
    admin.from("subscription_plans").select("display_name, monthly_price_cents, stripe_price_monthly_id")
      .eq("is_public", true).not("monthly_price_cents", "is", null),
  ]);
  const plansWithoutPrice = plans.error ? null
    : (plans.data ?? []).filter((p: { stripe_price_monthly_id: string | null }) => !p.stripe_price_monthly_id)
      .map((p: { display_name: string }) => p.display_name);

  return json({
    checked_at: new Date().toISOString(),
    email: {
      configured: has("SES_AWS_ACCESS_KEY_ID", "SES_AWS_SECRET_ACCESS_KEY"),
      stuck_pending: pendingOld.error ? null : (pendingOld.count ?? 0),
      sent_last_7_days: sentRecent.error ? null : (sentRecent.count ?? 0),
      backlog_error: pendingOld.error?.message ?? sentRecent.error?.message ?? null,
    },
    sms: { configured: has("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM") },
    stripe: { configured: has("STRIPE_SECRET_KEY"), webhook_configured: has("STRIPE_WEBHOOK_SECRET"), plans_without_price: plansWithoutPrice },
    bank_feeds: { configured: has("BASIQ_API_KEY") },
    accounting: {
      xero: has("XERO_CLIENT_ID", "XERO_CLIENT_SECRET"),
      quickbooks: has("QBO_CLIENT_ID", "QBO_CLIENT_SECRET"),
      myob: has("MYOB_CLIENT_ID", "MYOB_CLIENT_SECRET"),
    },
  });
});
