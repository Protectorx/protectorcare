import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serveWithSentry("health", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const checks: Record<string, string> = {};
  let healthy = true;

  // Database connectivity check
  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );
    const { error } = await supabase.from("tenants").select("id").limit(1);
    checks.database = error ? "unhealthy" : "healthy";
    if (error) healthy = false;
  } catch {
    checks.database = "unhealthy";
    healthy = false;
  }

  // Edge function runtime check
  checks.runtime = "healthy";

  // Memory usage
  const memInfo = Deno.memoryUsage();
  checks.memory_rss_mb = (memInfo.rss / 1024 / 1024).toFixed(1);

  return new Response(
    JSON.stringify({
      status: healthy ? "healthy" : "degraded",
      timestamp: new Date().toISOString(),
      checks,
    }),
    {
      status: healthy ? 200 : 503,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    }
  );
});
