import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

import { serveWithSentry } from "../_shared/sentry-edge.ts";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version",
};

serveWithSentry("security-scan", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Check admin role
    const { data: roles } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", user.id);

    const isAdmin = roles?.some(
      (r: any) => r.role === "company_admin" || r.role === "platform_admin"
    );
    if (!isAdmin) {
      return new Response(JSON.stringify({ error: "Forbidden — admin only" }), {
        status: 403,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const { data: profile } = await supabase
      .from("profiles")
      .select("tenant_id")
      .eq("id", user.id)
      .single();
    const tenantId = profile?.tenant_id;
    if (!tenantId) throw new Error("No tenant");

    const now = new Date();
    const oneDayAgo = new Date(now.getTime() - 86_400_000).toISOString();
    const oneWeekAgo = new Date(now.getTime() - 7 * 86_400_000).toISOString();

    // Gather security metrics
    const { data: recentLogs } = await supabase
      .from("security_logs")
      .select("risk_level, action, created_at")
      .eq("tenant_id", tenantId)
      .gte("created_at", oneWeekAgo)
      .order("created_at", { ascending: false })
      .limit(200);

    const logs = (recentLogs || []) as any[];
    const last24h = logs.filter((l) => l.created_at >= oneDayAgo);

    const riskBreakdown = { low: 0, medium: 0, high: 0, critical: 0 };
    for (const l of last24h) {
      riskBreakdown[l.risk_level as keyof typeof riskBreakdown]++;
    }

    const topActions: Record<string, number> = {};
    for (const l of logs) {
      topActions[l.action] = (topActions[l.action] || 0) + 1;
    }

    const report = {
      generated_at: now.toISOString(),
      period: { start: oneWeekAgo, end: now.toISOString() },
      total_events_7d: logs.length,
      events_24h: last24h.length,
      risk_breakdown_24h: riskBreakdown,
      top_actions: Object.entries(topActions)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([action, count]) => ({ action, count })),
      risk_score:
        riskBreakdown.critical * 50 +
        riskBreakdown.high * 15 +
        riskBreakdown.medium * 5 +
        riskBreakdown.low,
      recommendations: [] as string[],
    };

    if (riskBreakdown.critical > 0)
      report.recommendations.push("CRITICAL alerts detected — review immediately");
    if (riskBreakdown.high > 5)
      report.recommendations.push("High volume of high-risk events — investigate patterns");
    if (last24h.length > 100)
      report.recommendations.push("Unusual activity volume — check for automated abuse");

    return new Response(JSON.stringify(report), {
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (e) {
    console.error("security-scan error:", e);
    return new Response(
      JSON.stringify({ error: e instanceof Error ? e.message : "Unknown error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
