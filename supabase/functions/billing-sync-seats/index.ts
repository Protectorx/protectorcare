// "Sync workers now" from Settings → Subscription. Admin-only. Recounts the tenant's billable
// workers (tenant_billable_seats) and pushes the quantity to the Stripe subscription with no
// proration, so the next invoice bills the true count (minimum 5). Also runs automatically on
// Stripe's invoice.upcoming webhook — this endpoint is the on-demand path.
import { createClient } from "npm:@supabase/supabase-js@2";
import { getStripe } from "../_shared/stripe.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { syncStripeSeatQuantity } from "../_shared/billing-seats.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serveWithSentry("billing-sync-seats", async (req) => {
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

  try {
    const result = await syncStripeSeatQuantity({
      stripe: getStripe(), admin, tenantId: String(tenantId), reason: `manual:${user.id}`,
    });
    return json(result);
  } catch (e) {
    console.error("billing-sync-seats failed", e);
    return json({ error: "seat_sync_failed", detail: (e as Error).message }, 500);
  }
});
