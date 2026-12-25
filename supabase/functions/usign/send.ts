// USIGN — send an envelope for signature (staff, JWT). Mints a link token for the
// first recipient (sequential routing), sets access codes for access_code recipients,
// enqueues the magic-link email, and moves the envelope to 'sent'. Subsequent
// recipients are emailed as routing advances (usign-public/sign).
import { createClient } from "npm:@supabase/supabase-js@2";
import { mintAndInvite, genAccessCode, hashAccessCode } from "../_shared/usign-auth.ts";
import { appUrlOrResponse } from "../_shared/app-url.ts";

const cors = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

const TOKEN_TTL_DAYS = 30;

export async function handler(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!bearer || bearer === anonKey) return json({ error: "auth_required" }, 401);

  const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "unauthorized" }, 401);

  // Staff-only (any of manager / company_admin / platform_admin).
  const roleChecks = await Promise.all(
    ["manager", "company_admin", "platform_admin"].map((r) => admin.rpc("has_role", { _user_id: user.id, _role: r })),
  );
  if (!roleChecks.some((r) => r.data === true)) return json({ error: "forbidden" }, 403);

  const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
  if (!tenantId) return json({ error: "no_tenant" }, 403);

  // SEC6: the organisation must have U-Sign now (switched on, in its plan, and not expired), as its tables require.
  const { data: usignOn, error: moduleErr } = await admin.rpc("module_active_for_tenant", { _tenant_id: tenantId, _module_id: "usign" });
  if (moduleErr) return json({ error: "entitlement_check_failed" }, 500);
  if (usignOn !== true) return json({ error: "module_not_enabled", module: "usign" }, 403);

  let body: { envelope_id?: string } = {};
  try { body = await req.json(); } catch { /* */ }
  if (!body.envelope_id) return json({ error: "envelope_id_required" }, 400);

  const { data: env } = await admin.from("usign_envelopes").select("*").eq("id", body.envelope_id).maybeSingle();
  if (!env || env.tenant_id !== tenantId) return json({ error: "not_found" }, 404);
  if (!["draft", "sent"].includes(env.status)) return json({ error: "not_sendable", status: env.status }, 409);
  if (!env.source_document_path) return json({ error: "no_document" }, 400);

  const { data: recipients } = await admin.from("usign_recipients").select("*")
    .eq("envelope_id", env.id).order("routing_order", { ascending: true });
  if (!recipients || recipients.length === 0) return json({ error: "no_recipients" }, 400);

  const { count: fieldCount } = await admin.from("usign_fields")
    .select("id", { count: "exact", head: true }).eq("envelope_id", env.id);
  if ((fieldCount ?? 0) === 0) return json({ error: "no_fields" }, 400);

  // Signing links go to the app (the APP_URL secret; no fallback: board task CFG2). Checked before anything is
  // written, so a missing setting sends nothing rather than an envelope whose links go nowhere.
  const origin = appUrlOrResponse(cors);
  if (origin instanceof Response) return origin;

  // Set access codes for every access_code recipient (staff distributes out-of-band).
  const issuedCodes: Array<{ name: string; email: string; code: string }> = [];
  for (const r of recipients) {
    if (r.auth_method === "access_code" && !r.access_code_hash) {
      const code = genAccessCode();
      await admin.from("usign_recipients").update({ access_code_hash: await hashAccessCode(code, r.id) }).eq("id", r.id);
      issuedCodes.push({ name: r.name, email: r.email, code });
    }
  }

  // Mint a link token + email the first recipient (sequential routing).
  const first = recipients[0];
  await admin.from("usign_envelopes").update({
    status: "sent", current_routing_order: first.routing_order,
  }).eq("id", env.id);
  await mintAndInvite(admin, env, first, origin, TOKEN_TTL_DAYS);

  await admin.from("usign_audit_events").insert({
    envelope_id: env.id, tenant_id: env.tenant_id, recipient_id: first.id,
    event_type: "sent", actor: user.id, detail: { to: first.email, routing_order: first.routing_order },
  });

  return json({ ok: true, sent_to: first.email, access_codes: issuedCodes });
}
