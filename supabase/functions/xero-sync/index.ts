import { createClient } from "https://esm.sh/@supabase/supabase-js@2.98.0";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { xeroEnv, getValidAccessToken, xeroApi, mapInvoiceToXero } from "../_shared/xero.ts";

// Two-way Xero sync (staff-only): PUSH unsynced local invoices to Xero as DRAFT, then PULL status back.
const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "*",
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const PUSH_CAP = 25, PULL_CAP = 50;
const STATUS_MAP: Record<string, string> = { PAID: "paid", AUTHORISED: "sent", VOIDED: "cancelled", DELETED: "cancelled" };

serveWithSentry("xero-sync", async (req) => {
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

    const env = xeroEnv();
    if (!env) return json({ error: "xero_not_configured" }, 503);
    const { data: conn } = await admin.from("xero_connections").select("*").eq("tenant_id", tenantId).maybeSingle();
    if (!conn || conn.status !== "connected" || !conn.xero_tenant_id) return json({ error: "not_connected" }, 400);

    let accessToken: string;
    try {
      accessToken = await getValidAccessToken(admin, env, conn);
    } catch {
      await admin.from("xero_connections").update({ status: "error", last_error: "token refresh failed — reconnect Xero", updated_at: new Date().toISOString() }).eq("id", conn.id);
      return json({ error: "reauth_required" }, 400);
    }
    const xtid = conn.xero_tenant_id as string;

    // ── PUSH ── unsynced local invoices → Xero DRAFT.
    const { data: toPush } = await admin.from("invoices")
      .select("id, invoice_number, reference, issued_date, due_date, partners(name)")
      .eq("tenant_id", tenantId).is("deleted_at", null).is("external_id", null)
      .in("status", ["draft", "sent", "approved", "overdue"]).limit(PUSH_CAP);
    let pushed = 0, pushSkipped = 0;
    for (const inv of (toPush ?? []) as any[]) {
      const contactName = inv.partners?.name;
      if (!contactName) { pushSkipped++; continue; }
      const { data: lines } = await admin.from("invoice_line_items")
        .select("description, quantity, unit_price, gst_treatment, account_code").eq("invoice_id", inv.id).order("sort_order");
      if (!lines || !lines.length) { pushSkipped++; continue; }
      const payload = mapInvoiceToXero({ ...inv, contact_name: contactName }, lines, "200");
      const res = await xeroApi(accessToken, xtid, "/Invoices", { method: "POST", body: JSON.stringify({ Invoices: [payload] }) });
      if (!res.ok) { pushSkipped++; continue; }
      const body = await res.json().catch(() => null);
      const xeroId = body?.Invoices?.[0]?.InvoiceID;
      if (xeroId) { await admin.from("invoices").update({ external_id: xeroId, updated_at: new Date().toISOString() }).eq("id", inv.id); pushed++; }
      else pushSkipped++;
    }

    // ── PULL ── batch-read status for already-synced invoices → update local status.
    const { data: synced } = await admin.from("invoices")
      .select("id, external_id, status").eq("tenant_id", tenantId).is("deleted_at", null)
      .not("external_id", "is", null).limit(PULL_CAP);
    let pulled = 0;
    if (synced && synced.length) {
      const ids = synced.map((i: any) => i.external_id).join(",");
      const res = await xeroApi(accessToken, xtid, `/Invoices?IDs=${encodeURIComponent(ids)}`, { method: "GET" });
      if (res.ok) {
        const body = await res.json().catch(() => null);
        const byId: Record<string, any> = {};
        for (const xi of (body?.Invoices ?? [])) byId[xi.InvoiceID] = xi;
        for (const inv of synced as any[]) {
          const mapped = STATUS_MAP[byId[inv.external_id]?.Status];
          if (mapped && mapped !== inv.status) {
            await admin.from("invoices").update({ status: mapped, updated_at: new Date().toISOString() }).eq("id", inv.id);
            pulled++;
          }
        }
      }
    }

    const summary = { pushed, pushSkipped, pulled, at: new Date().toISOString() };
    await admin.from("xero_connections").update({
      last_sync_at: new Date().toISOString(), last_sync_summary: summary, status: "connected", last_error: null, updated_at: new Date().toISOString(),
    }).eq("id", conn.id);
    return json({ ok: true, ...summary });
  } catch (err) {
    console.error("xero-sync error:", err);
    return json({ error: "internal_error" }, 500);
  }
});
