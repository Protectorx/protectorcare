import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { getAdapter } from "../_shared/accounting/registry.ts";

// Shared OAuth redirect target for all accounting providers. Browser-invoked (no Supabase JWT) —
// deploy with verify_jwt=false. The single-use `state` (tied to tenant + provider) is the CSRF gate.
serveWithSentry("accounting-callback", async (req) => {
  const appOrigin = Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "";
  // Subcontractors (a provider entity's own tenant) manage this under Accounting integrations.
  let page = "/finance?tab=invoices&";
  const back = (provider: string, status: string) => new Response(null, { status: 302, headers: { Location: `${appOrigin}${page}accounting=${provider}:${status}` } });
  try {
    const u = new URL(req.url);
    const code = u.searchParams.get("code");
    const state = u.searchParams.get("state");
    if (u.searchParams.get("error") || !code || !state) return back("", "error");

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const { data: st } = await admin.from("accounting_oauth_states").select("*").eq("state", state).maybeSingle();
    if (!st) return back("", "error");
    await admin.from("accounting_oauth_states").delete().eq("state", state); // one-time use
    const { data: sub } = await admin.from("business_entities").select("id").eq("own_tenant_id", st.tenant_id).eq("entity_type", "provider").limit(1).maybeSingle();
    if (sub) page = "/provider-portal/accounting?";

    const adapter = getAdapter(st.provider);
    if (!adapter) return back(st.provider, "error");
    const env = adapter.env();
    if (!env) return back(st.provider, "error");

    const t = await adapter.exchangeCode(env, code, u.searchParams);
    const org = await adapter.resolveOrg(t.access_token, u.searchParams);

    await admin.from("accounting_connections").upsert({
      tenant_id: st.tenant_id,
      provider: st.provider,
      external_org_id: org?.id ?? null,
      org_name: org?.name ?? null,
      provider_meta: (org?.meta ?? {}) as Record<string, unknown>,
      access_token: t.access_token,
      refresh_token: t.refresh_token,
      token_expires_at: new Date(Date.now() + (t.expires_in ?? 1800) * 1000).toISOString(),
      scopes: t.scope ?? adapter.scopes,
      status: org?.id ? "connected" : "error",
      last_error: org?.id ? null : "no organisation returned",
      connected_by: st.created_by,
      connected_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }, { onConflict: "tenant_id,provider" });

    return back(st.provider, org?.id ? "connected" : "error");
  } catch (err) {
    console.error("accounting-callback error:", err);
    return back("", "error");
  }
});
