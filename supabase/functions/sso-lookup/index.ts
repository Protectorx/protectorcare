import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

// CORS inlined; the previous `@supabase/supabase-js@2/cors` subpath does
// not exist as a real export.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // public, IP rate-limited; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  Vary: "Origin",
};

// Per-IP rate ceiling. SSO lookup is a tenant-enumeration vector for an
// unauthenticated attacker: try `acme.com`, `acme-corp.com`, etc., and
// learn which domains have SSO configured (i.e. which orgs have an
// active workspace). Throttle hard.
const MAX_LOOKUPS_PER_IP_PER_5MIN = 20;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

function clientIp(req: Request): string {
  return (
    req.headers.get("cf-connecting-ip") ??
    req.headers.get("x-real-ip") ??
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

serveWithSentry("sso-lookup", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  try {
    const { domain } = await req.json().catch(() => ({}));
    if (!domain || typeof domain !== "string" || domain.length > 255) {
      return json(400, { error: "Invalid domain" });
    }
    const sanitizedDomain = domain.toLowerCase().trim();

    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, serviceKey);

    // ── Per-IP rate limit ─────────────────────────────────────────
    // Best-effort: rely on a generic rate_limit_log table if present.
    const ip = clientIp(req);
    try {
      const fiveMinAgo = new Date(Date.now() - 5 * 60_000).toISOString();
      const { count } = await supabase
        .from("rate_limit_log")
        .select("id", { count: "exact", head: true })
        .eq("identifier", `sso-lookup:${ip}`)
        .gte("hit_at", fiveMinAgo);
      if ((count ?? 0) >= MAX_LOOKUPS_PER_IP_PER_5MIN) {
        return json(429, { error: "rate_limited" });
      }
      await supabase.from("rate_limit_log").insert({
        identifier: `sso-lookup:${ip}`,
        endpoint: "sso-lookup",
      });
    } catch {
      // Rate-limit table not configured — fail open with a log line.
      console.warn("sso-lookup: rate_limit_log unavailable, proceeding");
    }

    const { data, error } = await supabase
      .from("sso_configs")
      .select("provider, enabled")
      .eq("domain", sanitizedDomain)
      .eq("enabled", true)
      .limit(1)
      .maybeSingle();

    if (error) {
      console.error("SSO lookup error:", error);
      return json(500, { error: "Lookup failed" });
    }

    if (!data) {
      return json(200, { found: false });
    }

    // Intentionally NOT returning `enforce_sso`. That field tells an
    // attacker how aggressively to attempt password vs SSO — useful
    // recon. The signed-in client can re-check enforcement at login.
    return json(200, {
      found: true,
      provider: data.provider,
    });
  } catch (err) {
    console.error("SSO lookup error:", err);
    return json(500, { error: "Internal error" });
  }
});
