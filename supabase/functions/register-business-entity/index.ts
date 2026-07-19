// Public self-registration for Plan Management / Support Coordination businesses joining under the
// umbrella. Creates a business_entities row in status 'pending' — it does NOT go live until PRTCAS
// (the platform owner/operator) approves it in the PM/SC Providers admin. No auth required (public
// signup), rate-limited by the shared check_public_rate_limit, attached to the platform tenant.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": Deno.env.get("PUBLIC_SITE_ORIGIN") ?? "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

const TYPE_MAP: Record<string, string> = { pm: "plan_management", plan_management: "plan_management", sc: "support_coordination", support_coordination: "support_coordination" };

serveWithSentry("register-business-entity", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });
  try {
    const body = await req.json().catch(() => ({}));
    const entity_type = TYPE_MAP[String(body.entity_type || "").toLowerCase()];
    const legal_name = String(body.legal_name || "").trim();
    const contact_email = String(body.contact_email || "").trim();
    if (!entity_type) return json(400, { error: "entity_type must be pm or sc" });
    if (legal_name.length < 2) return json(400, { error: "legal_name required" });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact_email)) return json(400, { error: "valid contact_email required" });

    const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);

    // Best-effort IP rate limit (mirrors other public forms).
    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    try {
      const { data: allowed } = await admin.rpc("check_public_rate_limit", { _key: `register-entity:${ip}`, _max: 5, _window_seconds: 3600 });
      if (allowed === false) return json(429, { error: "too_many_requests" });
    } catch { /* rate-limit helper optional */ }

    // Attach to the platform/umbrella tenant (the owner/operator that approves onboardings).
    const { data: t } = await admin.from("tenants").select("id").eq("is_platform", true).order("created_at", { ascending: true }).limit(1).maybeSingle();
    const tenantId = (t?.id as string | undefined);
    if (!tenantId) return json(503, { error: "platform_not_configured" });

    const { error } = await admin.from("business_entities").insert({
      tenant_id: tenantId,
      entity_type,
      legal_name,
      trading_name: (body.trading_name ? String(body.trading_name).trim() : null),
      abn: (body.abn ? String(body.abn).trim() : null),
      contact_email,
      ndis_registration_id: (body.ndis_registration_id ? String(body.ndis_registration_id).trim() : null),
      status: "pending",   // awaits PRTCAS approval
    });
    if (error) { console.error("[register-business-entity]", error.message); return json(500, { error: "could_not_register" }); }
    return json(200, { ok: true, status: "pending" });
  } catch (err) {
    console.error("[register-business-entity] fatal", err);
    return json(500, { error: "internal_error" });
  }
});
