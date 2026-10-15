// Switch plan DURING the 30-day trial — no card, no Stripe. Admin-only, own tenant only.
//
// Allowed only while tenant_trial_status() says 'trial' (never 'expired' — that must go through
// Stripe checkout, and never 'paid' — that goes through Stripe so the invoice changes too).
// Writes tenants.plan with the service role (the billing guard permits it); the existing plan
// trigger reallocates the tenant's modules. Keeps exactly one subscriptions row per tenant in
// status 'trialing' so the settings page and the expiry job see the same thing.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// billing code → tenants.plan. Mirrors PLAN_CODE_TO_TENANT_PLAN (atomic-onboard) and
// tenantPlanForCode (payments-webhook). Enterprise is contact-sales, never self-serve.
const TRIAL_PLANS: Record<string, "free" | "starter" | "professional" | "business"> = {
  free: "free", starter: "starter", professional: "professional", business: "business",
};

serveWithSentry("trial-set-plan", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!bearer || bearer === anonKey) return json({ error: "Authentication required" }, 401);

  const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);

  const isAdmin = (await admin.rpc("has_role", { _user_id: user.id, _role: "company_admin" })).data === true ||
    (await admin.rpc("has_role", { _user_id: user.id, _role: "platform_admin" })).data === true;
  if (!isAdmin) return json({ error: "Admin only" }, 403);

  const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
  if (!tenantId) return json({ error: "No tenant" }, 403);

  let body: { plan_code?: string; billing_cycle?: string };
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const planCode = String(body.plan_code || "");
  const tenantPlan = TRIAL_PLANS[planCode];
  if (body.billing_cycle != null && body.billing_cycle !== "monthly" && body.billing_cycle !== "annual") {
    return json({ error: "invalid_billing_cycle" }, 400);
  }
  if (!tenantPlan) return json({ error: "plan_not_switchable", detail: "Enterprise is contact-sales; other codes are unknown." }, 400);

  const { data: status } = await admin.rpc("tenant_trial_status", { _tenant_id: tenantId });
  const state = (status as { state?: string } | null)?.state;
  if (state !== "trial") {
    return json({
      error: "trial_not_active",
      state,
      detail: state === "expired"
        ? "Your trial has ended — add payment details to change plans."
        : state === "paid"
        ? "Plan changes on a paid subscription go through billing."
        : "This workspace is not on a trial.",
    }, 409);
  }

  const { data: tenant } = await admin.from("tenants").select("plan, trial_ends_at").eq("id", tenantId).maybeSingle();
  if (tenant?.plan !== tenantPlan) {
    const { error: upErr } = await admin.from("tenants").update({ plan: tenantPlan }).eq("id", tenantId);
    if (upErr) return json({ error: "plan_update_failed", detail: upErr.message }, 500);
  }

  // One subscriptions row per tenant (same rule as payments-webhook).
  const { data: existing } = await admin
    .from("subscriptions").select("id, stripe_subscription_id, billing_cycle").eq("tenant_id", tenantId).eq("is_platform_billing", true)
    .order("created_at", { ascending: true }).limit(1).maybeSingle();
  const payload = {
    plan_code: tenantPlan === "free" ? null : planCode,
    status: "trialing",
    // The cycle chosen now is the one checkout bills after the trial (annual = 2 months free).
    billing_cycle: body.billing_cycle ?? (existing?.billing_cycle === "annual" ? "annual" : "monthly"),
    trial_ends_at: tenant?.trial_ends_at ?? null,
    updated_at: new Date().toISOString(),
  };
  const { error: subErr } = existing?.id
    ? await admin.from("subscriptions").update(payload).eq("id", existing.id)
    : await admin.from("subscriptions").insert({ tenant_id: tenantId, is_platform_billing: true, ...payload });
  if (subErr) return json({ error: "subscription_update_failed", detail: subErr.message }, 500);

  return json({ ok: true, plan: tenantPlan, plan_code: payload.plan_code, trial_ends_at: tenant?.trial_ends_at ?? null });
});
