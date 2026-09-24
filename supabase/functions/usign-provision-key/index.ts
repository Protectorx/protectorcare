// USIGN — provision the PLATFORM signing authority (one-time). Generates an RSA
// keypair server-side, stores the private key in Vault via usign_set_signing_key,
// and returns only the public JWK + fingerprint. Platform-admin only. Mirrors
// ccss-set-key / the proda-activate-device pattern. The private key never leaves
// the server.
import { createClient } from "npm:@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { generateRsaKeyPair } from "../_shared/proda.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serveWithSentry("usign-provision-key", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!bearer || bearer === anonKey) return json({ error: "Authentication required" }, 401);

  const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);

  // Platform-level certifying authority — platform_admin only.
  const isPlatformAdmin = (await admin.rpc("has_role", { _user_id: user.id, _role: "platform_admin" })).data === true;
  if (!isPlatformAdmin) return json({ error: "Platform admin only" }, 403);

  let body: { rotate?: boolean } = {};
  try { body = await req.json(); } catch { /* body optional */ }

  // Refuse accidental double-provision. Rotation is explicit (rotate:true) — it
  // deactivates the current key; existing sealed docs keep their own fingerprint.
  const { data: existing } = await admin
    .from("usign_signing_authority")
    .select("id, key_fingerprint, created_at")
    .eq("is_active", true)
    .maybeSingle();
  if (existing && !body.rotate) {
    return json({ error: "already_provisioned", key_fingerprint: (existing as any).key_fingerprint, hint: "pass { rotate: true } to rotate" }, 409);
  }

  const kp = await generateRsaKeyPair("usign-platform-authority");
  const { data: authorityId, error: setErr } = await admin.rpc("usign_set_signing_key", {
    _pem: kp.privateKeyPem,
    _public_key_jwk: kp.publicKeyJwk,
    _key_fingerprint: kp.fingerprint,
  });
  if (setErr) return json({ error: "provision_failed", detail: setErr.message }, 500);

  return json({ ok: true, authority_id: authorityId, public_key_jwk: kp.publicKeyJwk, fingerprint: kp.fingerprint });
});
