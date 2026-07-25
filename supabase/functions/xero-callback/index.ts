import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { xeroEnv, exchangeCode, XERO_CONNECTIONS_URL, XERO_SCOPES } from "../_shared/xero.ts";

// Xero OAuth redirect target. Invoked by the browser (no Supabase JWT) — deploy with verify_jwt=false.
// Security: the `state` (stored server-side, tied to a tenant, single-use) is the CSRF gate.
serveWithSentry("xero-callback", async (req) => {
  const appOrigin = Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "";
  const back = (status: string) => new Response(null, { status: 302, headers: { Location: `${appOrigin}/finance?tab=invoices&xero=${status}` } });
  try {
    const u = new URL(req.url);
    const code = u.searchParams.get("code");
    const state = u.searchParams.get("state");
    if (u.searchParams.get("error") || !code || !state) return back("error");

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: st } = await admin.from("xero_oauth_states").select("*").eq("state", state).maybeSingle();
    if (!st) return back("error");
    await admin.from("xero_oauth_states").delete().eq("state", state); // one-time use

    const env = xeroEnv();
    if (!env) return back("error");

    const t = await exchangeCode(env, code);
    const connRes = await fetch(XERO_CONNECTIONS_URL, { headers: { Authorization: `Bearer ${t.access_token}`, Accept: "application/json" } });
    const conns = connRes.ok ? await connRes.json() : [];
    const org = Array.isArray(conns) && conns.length ? conns[0] : null;

    await admin.from("xero_connections").upsert({
      tenant_id: st.tenant_id,
      xero_tenant_id: org?.tenantId ?? null,
      org_name: org?.tenantName ?? null,
      access_token: t.access_token,
      refresh_token: t.refresh_token,
      token_expires_at: new Date(Date.now() + (t.expires_in ?? 1800) * 1000).toISOString(),
      scopes: t.scope ?? XERO_SCOPES,
      status: org?.tenantId ? "connected" : "error",
      last_error: org?.tenantId ? null : "no Xero organisation returned",
      connected_by: st.created_by,
      connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, { onConflict: "tenant_id" });

    return back(org?.tenantId ? "connected" : "error");
  } catch (err) {
    console.error("xero-callback error:", err);
    return back("error");
  }
});
