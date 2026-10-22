// @ts-nocheck
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const SEED_TABLES = [
  "shift_completion_steps", "client_attendance", "client_notes", "client_shifts",
  "incidents", "tasks", "projects",
  "budget_ledger", "funding_buckets", "care_plan_supports", "care_plan_goals", "care_plans",
  "client_intake_progress", "referrals",
  "invoices", "products", "employees",
  "clients", "crm_deals", "crm_contacts", "partners",
  "knowledge_articles",
];

serveWithSentry("seed-demo-data", async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    // ── Production gate ──────────────────────────────────────────────
    // This function inserts (and, on action="clear", deletes) bulk rows
    // marked is_demo_data=true across 20+ tables under service-role.
    // It must not be reachable in a live production tenant.
    //
    // Two ways to enable:
    //   * ENVIRONMENT != "production"  (dev/staging/preview)
    //   * ALLOW_DEMO_SEED == "true"    (explicit override for a
    //     controlled production demo tenant, set per-deploy)
    const environment = Deno.env.get("ENVIRONMENT") ?? Deno.env.get("DENO_DEPLOYMENT_ENV") ?? "production";
    const allowOverride = Deno.env.get("ALLOW_DEMO_SEED") === "true";
    if (environment === "production" && !allowOverride) {
      return json({ error: "not_found" }, 404);
    }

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
    const { data: claims, error: claimsErr } = await anon.auth.getClaims(token);
    if (claimsErr || !claims?.claims) return json({ error: "Unauthorized" }, 401);
    const userId = claims.claims.sub;

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data: profile } = await supabase
      .from("profiles").select("tenant_id").eq("id", userId).single();
    const tenantId = profile?.tenant_id;
    if (!tenantId) return json({ error: "No tenant" }, 400);

    // Even in non-production, demo data load/clear is destructive enough
    // to gate on a company_admin role. Returns 403 if the caller is a
    // regular team member.
    const { data: roleRow } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId)
      .in("role", ["company_admin", "platform_admin"])
      .maybeSingle();
    if (!roleRow) return json({ error: "forbidden" }, 403);

    const { action = "load" } = await req.json().catch(() => ({}));

    if (action === "clear") {
      const results: Record<string, number | string> = {};
      for (const table of SEED_TABLES) {
        const { error, count } = await supabase
          .from(table).delete({ count: "exact" })
          .eq("tenant_id", tenantId).eq("is_demo_data", true);
        results[table] = error ? `error: ${error.message}` : (count ?? 0);
      }
      // The seed's sample notifications carry no is_demo_data flag: remove them by their exact titles.
      {
        const { DEMO_NOTIFICATIONS } = await import("../_shared/demo-seed.ts");
        const { error, count } = await supabase
          .from("notifications").delete({ count: "exact" })
          .eq("tenant_id", tenantId).in("title", DEMO_NOTIFICATIONS.map((n) => n.title));
        results.notifications = error ? `error: ${error.message}` : (count ?? 0);
      }
      const clearFailed = Object.entries(results).filter(([, v]) => typeof v === "string");
      if (clearFailed.length > 0) {
        return json({ success: false, error: `Some demo data couldn't be cleared: ${clearFailed.map(([t, v]) => `${t} (${v})`).join("; ")}`, cleared: results }, 207);
      }
      // Nothing demo left: drop the recorded seed outcome so the banner stops reporting it.
      const { data: ts } = await supabase.from("tenant_settings").select("settings").eq("tenant_id", tenantId).maybeSingle();
      if (ts?.settings && "demo_seed" in ts.settings) {
        const { demo_seed: _dropped, ...rest } = ts.settings;
        await supabase.from("tenant_settings").update({ settings: rest, updated_at: new Date().toISOString() }).eq("tenant_id", tenantId);
      }
      return json({ success: true, cleared: results });
    }

    // Load — report exactly what landed; never "loaded" over a partial or failed seed (E2E #3).
    const { seedDemoData, summariseDemoSeed, recordDemoSeedOutcome } = await import("../_shared/demo-seed.ts");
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
