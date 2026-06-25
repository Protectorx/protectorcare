// @ts-nocheck
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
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

    const { action = "load" } = await req.json().catch(() => ({}));

    if (action === "clear") {
      const results: Record<string, number | string> = {};
      for (const table of SEED_TABLES) {
        const { error, count } = await supabase
          .from(table).delete({ count: "exact" })
          .eq("tenant_id", tenantId).eq("is_demo_data", true);
        results[table] = error ? `error: ${error.message}` : (count ?? 0);
      }
      return json({ success: true, cleared: results });
    }

    // Load
    const { seedDemoData } = await import("../_shared/demo-seed.ts");
    await seedDemoData(supabase, tenantId, userId);
    return json({ success: true, demo_seeded: true });
  } catch (err) {
    return json({ error: err.message }, 500);
  }
});

function json(body: any, status = 200) {
  return new Response(JSON.stringify(body), {
    status, headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}
