// @ts-nocheck
import { checkTenantWritable } from "../_shared/tenant-access.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
import {
  demoSeedRequestGate, DEMO_NOTIFICATIONS, describeDemoClear, seedDemoData, summariseDemoSeed, recordDemoSeedOutcome,
} from "../_shared/demo-seed.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serveWithSentry("seed-demo-data", async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    // ── Which action, and is it offered here (demoSeedRequestGate) ────
    // LOAD inserts bulk rows marked is_demo_data=true across 20+ tables under
    // service-role, so it is hidden in a live production tenant (404) unless:
    //   * ENVIRONMENT != "production"  (dev/staging/preview), or
    //   * ALLOW_DEMO_SEED == "true"    (explicit override for a
    //     controlled production demo tenant, set per-deploy).
    // CLEAR is offered everywhere: onboarding (atomic-onboard) seeds a demo
    // workspace in production too, and "Clear demo data" must work there. It
    // removes only the caller's own tenant's demo-flagged rows, in one
    // transaction (clear_demo_data), and only for a company / platform admin
    // (below). Users cannot flag a real row as demo: trg_demo_flag_fixed
    // (20261023100000) fixes is_demo_data at creation on every flagged table.
    const environment = Deno.env.get("ENVIRONMENT") ?? Deno.env.get("DENO_DEPLOYMENT_ENV") ?? "production";
    const allowOverride = Deno.env.get("ALLOW_DEMO_SEED") === "true";
    const gate = demoSeedRequestGate(await req.json().catch(() => null), environment, allowOverride);
    if (!gate.ok) return json(gate.body, gate.status);
    const action = gate.action;

    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return json({ error: "Unauthorized" }, 401);
    }

    const anon = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );
    const token = authHeader.replace("Bearer ", "");
    // getUser(), as atomic-onboard: getClaims() threw on the deployed supabase-js build. A token that
    // names no user (the anon key) is refused here.
    const { data: { user }, error: userError } = await anon.auth.getUser(token);
    if (userError || !user?.id) return json({ error: "Unauthorized" }, 401);
    const userId = user.id;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data: profile } = await supabase
      .from("profiles").select("tenant_id").eq("id", userId).single();
    const tenantId = profile?.tenant_id;
    if (!tenantId) return json({ error: "No tenant" }, 400);
    // SEC6: not while the organisation's subscription has ended (read-only or closed)
    const writable = await checkTenantWritable(supabase, tenantId);
    if (!writable.ok) return json(writable.body, writable.status);

    // Even in non-production, demo data load/clear is destructive enough
    // to gate on a company_admin role. Returns 403 if the caller is a
    // regular team member.
    const { data: roleRow } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .in("role", ["company_admin", "platform_admin"])
      .limit(1)
      .maybeSingle();
    if (!roleRow) return json({ error: "forbidden" }, 403);

    if (action === "clear") {
      // One database transaction (clear_demo_data): every demo-flagged row of this tenant, the shift pay
      // of demo shifts and workers, and the seed's sample notifications and recorded outcome — all of it,
      // or nothing and the reason (a real record linked to demo data, or a refused delete). The old
      // table-by-table deletes could never empty the workspace (statutory-retention guard on incidents,
      // shift_pay foreign keys) and left it half-cleared.
      const { data, error } = await supabase.rpc("clear_demo_data", {
        _tenant: tenantId,
        _actor: userId,
        _notification_titles: DEMO_NOTIFICATIONS.map((n) => n.title),
      });
      if (error) console.error("[seed-demo-data] clear failed:", error.message);
      const { status, body } = describeDemoClear(data, error?.message ?? null);
      return json(body, status);
    }

    // Load — report exactly what landed; never "loaded" over a partial or failed seed (E2E #3).
    let outcome;
    try {
      outcome = summariseDemoSeed(await seedDemoData(supabase, tenantId, userId));
    } catch (e) {
      outcome = summariseDemoSeed(null, (e as Error).message);
    }
    const recordErr = await recordDemoSeedOutcome(supabase, tenantId, outcome);
    if (recordErr) console.error("[seed-demo-data] outcome not recorded:", recordErr);
    if (outcome.status !== "complete") {
      return json({ success: false, demo_seeded: false, seed_status: outcome.status, error: outcome.message,
                    seed_failed: outcome.failed, inserted: outcome.inserted }, outcome.status === "failed" ? 500 : 207);
    }
    return json({ success: true, demo_seeded: true, seed_status: "complete", inserted: outcome.inserted });
  } catch (err) {
    console.error("[seed-demo-data] fatal:", err);
    return json({ error: "internal_error" }, 500);
  }
});

function json(body: any, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
