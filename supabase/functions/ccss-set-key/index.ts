// Generate + store a CCSS RSA signing key for a tenant's CCS credential.
// The private key is generated server-side and stored encrypted in Vault via the
// service-role-only ccss_set_private_key RPC — it never reaches the browser. The
// PUBLIC JWK is returned so the admin can register it with CCS (out-of-band).
// Mirrors the PRODA proda-activate-device pattern.
import { createClient } from "npm:@supabase/supabase-js@2";
import { generateRsaKeyPair } from "../_shared/proda.ts";
import { serveWithSentry } from "../_shared/sentry-edge.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*", // bearer-token auth; a pinned origin blocked every non-prod host (QA 2026-09-24)
  "Vary": "Origin",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...corsHeaders, "Content-Type": "application/json" } });

serveWithSentry("ccss-set-key", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Method not allowed" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const authHeader = req.headers.get("Authorization") || "";
  const bearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY") || "";
  if (!bearer || bearer === anonKey) return json({ error: "Authentication required" }, 401);

  const { data: { user }, error: authErr } = await admin.auth.getUser(bearer);
  if (authErr || !user) return json({ error: "Unauthorized" }, 401);

  const isAdmin =
    (await admin.rpc("has_role", { _user_id: user.id, _role: "company_admin" })).data === true ||
    (await admin.rpc("has_role", { _user_id: user.id, _role: "platform_admin" })).data === true;
  if (!isAdmin) return json({ error: "Admin only" }, 403);

  const { data: tenantId } = await admin.rpc("get_user_tenant_id", { _user_id: user.id });
  if (!tenantId) return json({ error: "No tenant" }, 403);

  let body: { credential_id?: string };
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON" }, 400); }
  const credentialId = String(body.credential_id || "");
  if (!credentialId) return json({ error: "credential_id required" }, 400);

  // Ownership: the credential must belong to the caller's tenant.
  const { data: cred } = await admin
    .from("tenant_ccss_credentials")
    .select("id, tenant_id")
    .eq("id", credentialId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if (!cred) return json({ error: "credential_not_found" }, 404);

  // Generate an RS256 key pair. The private PEM is stored via the service-role
  // RPC (Vault) and never returned.
  const kp = await generateRsaKeyPair(`ccss-${credentialId}`);

  const { error: setErr } = await admin.rpc("ccss_set_private_key", {
    _credential_id: credentialId,
    _pem: kp.privateKeyPem,
    _public_key_jwk: kp.publicKeyJwk,
    _key_fingerprint: kp.fingerprint,
  });
  if (setErr) return json({ error: "key_store_failed", detail: setErr.message }, 500);

  // Mark keyed. Registering the PUBLIC JWK with CCS is a manual out-of-band step.
  const keyExpiry = new Date(Date.now() + 730 * 86_400_000).toISOString(); // ~24 months
  await admin
    .from("tenant_ccss_credentials")
    .update({ status: "active", key_expiry: keyExpiry, updated_at: new Date().toISOString() })
    .eq("id", credentialId);

  return json({ ok: true, public_key_jwk: kp.publicKeyJwk, fingerprint: kp.fingerprint });
});
