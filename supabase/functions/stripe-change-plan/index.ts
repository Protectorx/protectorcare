// Change the plan of an EXISTING Stripe subscription (tenant admins only).
//
// Before this, a paying tenant who picked a new plan was sent to Stripe Checkout, which creates a
// SECOND subscription — the old one kept billing, and whichever webhook landed last decided the
// tenant's plan. Now:
//   upgrade   → the subscription item's price is swapped now; Stripe invoices the pro-rata
//               difference immediately (error_if_incomplete: no payment, no upgrade).
//   downgrade → a subscription schedule moves to the new price at the end of the current period;
//               access stays on the current plan until then. No refund for the current cycle.
//   same plan → cancels a scheduled downgrade (releases the schedule).
//   billing cycle ({interval: "month" | "year"}, optional; default = the current cycle):
//               monthly → annual applies now like an upgrade (pro-rata invoice, 2 months free);
//               annual → monthly applies at the end of the paid year, like a downgrade.
// Enterprise is contact-sales. The customer.subscription.updated webhook syncs tenants.plan, which
// re-allocates modules — this function never writes entitlement itself.
import { createClient } from "npm:@supabase/supabase-js@2";
import type Stripe from "npm:stripe@17.5.0";
import { getStripe } from "../_shared/stripe.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// Entitlement rank of a billing code (multi_segment is retired and resolves to business).
const RANK: Record<string, number> = { starter: 1, professional: 2, business: 3, multi_segment: 3, enterprise: 4 };

serveWithSentry("stripe-change-plan", async (req) => {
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
  if (!isAdmin) return json({ error: "admin_only" }, 403);
  const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
  if (!tenantId) return json({ error: "no_tenant" }, 403);

  let body: { plan_code?: string; interval?: string };
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const target = String(body.plan_code || "");
  if (target === "enterprise") return json({ error: "contact_sales" }, 400);
  if (!RANK[target]) return json({ error: "unknown_plan" }, 400);

  const { data: row } = await admin
    .from("subscriptions")
    .select("id, plan_code, status, stripe_subscription_id")
    .eq("tenant_id", tenantId)
    .eq("is_platform_billing", true)
    .not("stripe_subscription_id", "is", null)
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!row?.stripe_subscription_id) return json({ error: "no_subscription" }, 409);

  const stripe = getStripe();
  const sub = await stripe.subscriptions.retrieve(row.stripe_subscription_id as string);
  if (!["active", "trialing", "past_due"].includes(sub.status)) return json({ error: "subscription_not_active" }, 409);
  const item = sub.items.data[0];
  if (!item) return json({ error: "subscription_has_no_items" }, 409);
  const interval = item.price.recurring?.interval === "year" ? "year" : "month";
  if (body.interval != null && body.interval !== "month" && body.interval !== "year") return json({ error: "invalid_interval" }, 400);
  const targetInterval: "month" | "year" = body.interval === "year" ? "year" : body.interval === "month" ? "month" : interval;

  const { data: plans } = await admin
    .from("subscription_plans")
    .select("code, stripe_price_monthly_id, stripe_price_annual_id");
  const priceOf = (code: string, iv: "month" | "year") => {
    const p = (plans ?? []).find((x) => x.code === code);
    return (iv === "year" ? p?.stripe_price_annual_id : p?.stripe_price_monthly_id) as string | null | undefined;
  };
  // The plan actually billed: resolve from the live price, not our row, which may lag a webhook.
  const current = (plans ?? []).find((p) => p.stripe_price_monthly_id === item.price.id || p.stripe_price_annual_id === item.price.id)?.code
    ?? (row.plan_code as string);
  const newPrice = priceOf(target, targetInterval);
  if (!newPrice) return json({ error: "plan_not_purchasable" }, 400);

  const meta = { ...sub.metadata, tenant_id: String(tenantId), plan_code: target, user_id: user.id };
  const scheduleId = typeof sub.schedule === "string" ? sub.schedule : sub.schedule?.id ?? null;
  const releaseSchedule = async () => { if (scheduleId) await stripe.subscriptionSchedules.release(scheduleId); };
  const clearPending = () => admin.from("subscriptions").update({ pending_plan_code: null, pending_plan_effective_at: null }).eq("id", row.id);

  // Same plan and cycle: the only thing to do is cancel a scheduled downgrade.
  if (target === current && targetInterval === interval) {
    await releaseSchedule();
    await clearPending();
    return json({ mode: "unchanged", plan_code: current });
  }

  const immediate = RANK[target] > RANK[current] ||
    (RANK[target] === RANK[current] && targetInterval === "year" && interval === "month");
  if (immediate) {
    await releaseSchedule(); // an upgrade supersedes any scheduled downgrade
    try {
      await stripe.subscriptions.update(sub.id, {
        items: [{ id: item.id, price: newPrice, quantity: item.quantity ?? 1 }],
        proration_behavior: "always_invoice",
        payment_behavior: "error_if_incomplete",
        metadata: meta,
      });
    } catch (e) {
      const err = e as Stripe.errors.StripeError;
      return json({ error: err.type === "StripeCardError" ? "payment_failed" : "stripe_error", detail: err.message }, 402);
    }
    await clearPending();
    return json({ mode: "upgraded", plan_code: target, interval: targetInterval });
  }

  // Downgrade at period end, via a subscription schedule. Phase metadata is copied onto the
  // subscription when the phase starts, so the webhook reads the new plan_code at the switch.
  const schedule = scheduleId
    ? await stripe.subscriptionSchedules.retrieve(scheduleId)
    : await stripe.subscriptionSchedules.create({ from_subscription: sub.id });
  const quantity = item.quantity ?? 1;
  await stripe.subscriptionSchedules.update(schedule.id, {
    end_behavior: "release",
    phases: [
      {
        start_date: schedule.phases[0]?.start_date ?? sub.current_period_start,
        end_date: sub.current_period_end,
        items: [{ price: item.price.id, quantity }],
        metadata: { ...meta, plan_code: current },
        proration_behavior: "none",
      },
      {
        items: [{ price: newPrice, quantity }],
        iterations: 1,
        metadata: meta,
        proration_behavior: "none",
      },
    ],
  });
  const effective = new Date(sub.current_period_end * 1000).toISOString();
  await admin.from("subscriptions").update({ pending_plan_code: target, pending_plan_effective_at: effective }).eq("id", row.id);
  return json({ mode: "scheduled", plan_code: target, interval: targetInterval, effective_at: effective });
});
