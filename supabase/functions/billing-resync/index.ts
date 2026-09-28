// Platform-admin repair: re-read every tenant's live Stripe subscription and resync the billing row
// and tenants.plan through the same code path as payments-webhook. For recovering from missed or
// failed webhooks (including a missed invoice.paid: first_paid_at is recovered from Stripe's paid
// invoices), or from state written by older code (e.g. the AI-usage meter that overwrote the
// billing status with 'warning' / 'blocked' before 20260925140000). POST {dry_run?: boolean}.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getStripe } from "../_shared/stripe.ts";
import { firstPaidAtFromStripe } from "../_shared/billing-grace.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { handleSubscriptionEvent } from "../_shared/billing-sync.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serveWithSentry("billing-resync", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  if (!bearer || bearer === (Deno.env.get("SUPABASE_ANON_KEY") || "")) return json({ error: "Authentication required" }, 401);
  const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);
  if ((await admin.rpc("has_role", { _user_id: user.id, _role: "platform_admin" })).data !== true) {
    return json({ error: "platform_admin_only" }, 403);
  }

  let body: { dry_run?: boolean } = {};
  try { body = await req.json(); } catch { /* empty body = run */ }

  const { data: rows, error } = await admin
    .from("subscriptions")
    .select("tenant_id, status, plan_code, stripe_subscription_id")
    .eq("is_platform_billing", true)
    .not("stripe_subscription_id", "is", null);
  if (error) return json({ error: "read_failed", detail: error.message }, 500);

  const stripe = getStripe();
  const results: Array<Record<string, unknown>> = [];
  for (const r of rows ?? []) {
    try {
      const sub = await stripe.subscriptions.retrieve(r.stripe_subscription_id as string);
      const changed = sub.status !== r.status;
      if (!body.dry_run) {
        // Stripe's subscription metadata carries tenant_id; fall back to our row if an old
        // subscription predates that.
        if (!sub.metadata?.tenant_id) sub.metadata = { ...sub.metadata, tenant_id: String(r.tenant_id) };
        // Has it ever collected money? first_paid_at is reported to the tenant (a failed FIRST charge
        // vs a failed renewal; both get the same 10-day grace). Recovers a missed invoice.paid webhook.
        const firstPaidAt = await firstPaidAtFromStripe(stripe, sub.id);
        await handleSubscriptionEvent(() => admin, sub, { firstPaidAt });
      }
      results.push({ tenant_id: r.tenant_id, was: r.status, stripe: sub.status, changed });
    } catch (e) {
      results.push({ tenant_id: r.tenant_id, error: (e as Error).message });
    }
  }
  const { data: adminTenant } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
  const { error: auditErr } = await admin.from("audit_logs").insert({
    tenant_id: adminTenant ?? null, user_id: user.id, action: body.dry_run ? "billing_resync_dry_run" : "billing_resync",
    entity_type: "subscriptions", new_data: { checked: results.length, changed: results.filter((x) => x.changed).length },
  });
  if (auditErr) console.warn("audit log failed", auditErr.message);
  return json({ dry_run: !!body.dry_run, checked: results.length, results });
});
