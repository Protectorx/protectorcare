import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { getAdapter } from "../_shared/accounting/registry.ts";

// Disconnects one accounting provider for the caller's tenant (staff-only): clears tokens.
const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

serveWithSentry("accounting-disconnect", async (req) => {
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
    if (!(roles ?? []).some((r: { role: string }) => ["company_admin", "platform_admin", "manager"].includes(r.role))) return json({ error: "forbidden" }, 403);

    const { provider } = await req.json().catch(() => ({}));
    const adapter = getAdapter(provider);
    if (!adapter) return json({ error: "unknown_provider" }, 400);

    await admin.from("accounting_connections").update({
      access_token: null, refresh_token: null, token_expires_at: null,
      status: "disconnected", last_error: null, updated_at: new Date().toISOString(),
    }).eq("tenant_id", tenantId).eq("provider", adapter.provider);

    return json({ ok: true });
  } catch (err) {
    console.error("accounting-disconnect error:", err);
    return json({ error: "internal_error" }, 500);
  }
});
