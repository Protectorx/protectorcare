import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { xeroEnv, XERO_AUTHORIZE_URL, XERO_SCOPES } from "../_shared/xero.ts";

// Starts the Xero OAuth flow: staff-only, returns the authorize URL for the browser to open.
const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "*",
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serveWithSentry("xero-connect", async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });
  try {
    const authHeader = req.headers.get("Authorization");
    if (!authHeader?.startsWith("Bearer ")) return json({ error: "Unauthorized" }, 401);
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return json({ error: "Unauthorized" }, 401);

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: profile } = await admin.from("profiles").select("tenant_id").eq("id", user.id).maybeSingle();
    const tenantId = profile?.tenant_id as string | undefined;
    if (!tenantId) return json({ error: "no_tenant" }, 403);
    const { data: roles } = await admin.from("user_roles").select("role").eq("user_id", user.id);
    const isStaff = (roles ?? []).some((r: { role: string }) => ["company_admin", "platform_admin", "manager"].includes(r.role));
    if (!isStaff) return json({ error: "forbidden" }, 403);

    const env = xeroEnv();
    if (!env) return json({ error: "xero_not_configured", message: "Xero app credentials are not set (XERO_CLIENT_ID / XERO_CLIENT_SECRET)." }, 503);

    const state = `${crypto.randomUUID()}${crypto.randomUUID().replace(/-/g, "")}`;
    await admin.from("xero_oauth_states").insert({ state, tenant_id: tenantId, created_by: user.id });

    const url = new URL(XERO_AUTHORIZE_URL);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", env.clientId);
    url.searchParams.set("redirect_uri", env.redirectUri);
    url.searchParams.set("scope", XERO_SCOPES);
    url.searchParams.set("state", state);
    return json({ authorizeUrl: url.toString() });
  } catch (err) {
    console.error("xero-connect error:", err);
    return json({ error: "internal_error" }, 500);
  }
});
