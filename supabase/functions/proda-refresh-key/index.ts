// proda-refresh-key — rotate the RSA keypair on an active PRODA device.
//
// Lifecycle (spec §4.4):
//   - PRODA enforces a Time-To-Live on the public key (11 days in prod,
//     180 in test). If we let the key expire, the device falls back to
//     the manual Activate-Device flow with a fresh DAC.
//   - The refresh endpoint requires a valid access token whose
//     `token.aud` is PRODA itself (https://proda.humanservices.gov.au),
//     not the downstream Service Provider.
//   - We generate a new keypair, get a token using the OLD private key,
//     call PUT /orgs/{org}/devices/{name}/jwk with the new public JWK,
//     then atomically swap the stored key.
//
// Two invocation modes:
//   A. Manual:   POST {credential_id: "<uuid>"}  — refresh that one cred.
//   B. Cron:     POST {all_tenants: true, threshold_hours?: 72}
//                — refresh every active credential whose key_expiry is
//                  within `threshold_hours` (default 72h).
//
// The 72h default leaves comfortable headroom on the 11-day prod TTL
// (~6.5 days of buffer) so transient PRODA outages don't break tenants.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import { isServiceRoleAuth } from "../_shared/service-auth.ts";
import {
  buildAssertion,
  exchangeForAccessToken,
  generateRsaKeyPair,
  importRsaPrivateKey,
  parseSydneyTimestamp,
  PRODA_SERVICE_AUDIENCES,
  refreshDeviceKey,
  statusFromProdaError,
  type ProdaEnvironment,
} from "../_shared/proda.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const PRODUCT_ID = "ProtectorCare.v1.0";
const DEFAULT_THRESHOLD_HOURS = 72;

interface ManualBody { credential_id: string }
interface CronBody { all_tenants: true; threshold_hours?: number }
type Body = Partial<ManualBody & CronBody>;

interface CredRow {
  id: string;
  tenant_id: string;
  environment: ProdaEnvironment;
  org_id: string;
  device_name: string;
  client_id: string;
  status: string;
  key_expiry: string | null;
  device_expiry: string | null;
}

interface RefreshResult {
  credential_id: string;
  ok: boolean;
  reason?: string;
  proda_code?: string;
  new_key_expiry?: string;
  new_key_fingerprint?: string;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serveWithSentry("proda-refresh-key", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const adminClient = createClient(supabaseUrl, serviceKey);

  let body: Body = {};
  try {
    body = await req.json();
  } catch { /* allow empty body for cron */ }

  // ── Decide which credentials to refresh.
  let credentials: CredRow[];

  if (body.all_tenants) {
    // Cron mode — service role only. isServiceRoleAuth accepts the pg_cron VAULT service-role
    // key, which differs from the runtime env key (the outage class service-auth.ts documents);
    // an exact env-key match here would 403 every scheduled refresh. Safe because this function
    // deploys with verify_jwt=true — the gateway has verified the JWT before claims are trusted.
    if (!isServiceRoleAuth(req)) {
      return jsonResponse({ error: "Cron mode requires service role" }, 403);
    }
    const thresholdHours = body.threshold_hours ?? DEFAULT_THRESHOLD_HOURS;
    const cutoff = new Date(Date.now() + thresholdHours * 3_600_000).toISOString();

    const { data, error } = await adminClient
      .from("tenant_proda_credentials")
      .select("id, tenant_id, environment, org_id, device_name, client_id, status, key_expiry, device_expiry")
      .eq("status", "active")
      .lte("key_expiry", cutoff)
      .order("key_expiry", { ascending: true });

    if (error) return jsonResponse({ error: error.message }, 500);
    credentials = (data ?? []) as CredRow[];
  } else if (body.credential_id) {
    // Manual mode — must be company_admin / platform_admin for the tenant.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return jsonResponse({ error: "Missing Authorization" }, 401);
    const userClient = createClient(supabaseUrl, Deno.env.get("SUPABASE_ANON_KEY")!, {
      global: { headers: { Authorization: authHeader } },
    });
    const { data: userData, error: userErr } = await userClient.auth.getUser();
    if (userErr || !userData?.user) return jsonResponse({ error: "Unauthenticated" }, 401);

    const { data: hasAdmin } = await adminClient.rpc("has_role", {
      _user_id: userData.user.id,
      _role: "company_admin",
    });
    const { data: hasPlatformAdmin } = await adminClient.rpc("has_role", {
      _user_id: userData.user.id,
      _role: "platform_admin",
    });
    if (!hasAdmin && !hasPlatformAdmin) {
      return jsonResponse({ error: "Insufficient role" }, 403);
    }

    const { data: tenantId } = await adminClient.rpc("get_user_tenant_id", {
      _user_id: userData.user.id,
    });

    const { data, error } = await adminClient
      .from("tenant_proda_credentials")
      .select("id, tenant_id, environment, org_id, device_name, client_id, status, key_expiry, device_expiry")
      .eq("id", body.credential_id)
      .eq("tenant_id", tenantId)
      .single();
    if (error || !data) return jsonResponse({ error: "Credential not found" }, 404);
    credentials = [data as CredRow];
  } else {
    return jsonResponse(
      { error: "Provide either {credential_id} or {all_tenants: true}" },
      400,
    );
  }

  // ── Refresh each in turn. Failures on one tenant must not block others.
  const results: RefreshResult[] = [];
  for (const cred of credentials) {
    results.push(await refreshOne(adminClient, cred));
  }

  const okCount = results.filter((r) => r.ok).length;
  return jsonResponse({
    ok: results.every((r) => r.ok),
    refreshed: okCount,
    total: results.length,
    results,
  });
});

async function refreshOne(
  client: ReturnType<typeof createClient>,
  cred: CredRow,
): Promise<RefreshResult> {
  await client.from("proda_audit_log").insert({
    tenant_id: cred.tenant_id,
    credential_id: cred.id,
    event_type: "refresh_attempted",
    details: {
      environment: cred.environment,
      key_expiry: cred.key_expiry,
      device_expiry: cred.device_expiry,
    },
  });

  // If the device itself has expired, refresh-key won't work — operator
  // must reactivate. Bail early with a clear signal.
  if (cred.device_expiry && new Date(cred.device_expiry).getTime() <= Date.now()) {
    await markStatus(client, cred, "expired", "Device TTL elapsed before refresh");
    return { credential_id: cred.id, ok: false, reason: "device_expired" };
  }
  if (cred.key_expiry && new Date(cred.key_expiry).getTime() <= Date.now()) {
    await markStatus(client, cred, "expired", "Key TTL elapsed before refresh");
    return { credential_id: cred.id, ok: false, reason: "key_already_expired" };
  }

  // 1. Decrypt OLD private key.
  const { data: oldPem, error: pkErr } = await client.rpc(
    "proda_get_decrypted_private_key",
    { _credential_id: cred.id },
  );
  if (pkErr || !oldPem) {
    return failResult(client, cred, "no_old_key", pkErr?.message);
  }
  const oldKey = await importRsaPrivateKey(oldPem as string);

  // 2. Get an access token whose token.aud = PRODA itself (§4.4 auth).
  let accessToken: string;
  try {
    const assertion = await buildAssertion({
      privateKey: oldKey,
      orgId: cred.org_id,
      deviceName: cred.device_name,
      serviceAudience: PRODA_SERVICE_AUDIENCES.PRODA,
    });
    const tokenResp = await exchangeForAccessToken({
      env: cred.environment,
      clientId: cred.client_id,
      assertion,
    });
    accessToken = tokenResp.access_token;
  } catch (e) {
    const err = e as Error & { prodaError?: string; prodaDescription?: string };
    const next = statusFromProdaError(undefined, err.prodaDescription);
    if (next) await markStatus(client, cred, next, err.prodaDescription ?? err.message);
    return failResult(client, cred, "token_exchange", err.message, err.prodaError);
  }

  // 3. Generate the NEW keypair.
  const newKeys = await generateRsaKeyPair(cred.device_name);

  // 4. PUT the new public JWK to PRODA's refresh endpoint.
  let prodaResp;
  try {
    prodaResp = await refreshDeviceKey({
      env: cred.environment,
      orgId: cred.org_id,
      deviceName: cred.device_name,
      publicKeyJwk: newKeys.publicKeyJwk,
      accessToken,
      productId: PRODUCT_ID,
    });
  } catch (e) {
    const err = e as Error & { prodaCode?: string; prodaMessage?: string };
    const next = statusFromProdaError(err.prodaCode, undefined);
    if (next) await markStatus(client, cred, next, err.prodaMessage ?? err.message);
    return failResult(client, cred, "refresh_call", err.message, err.prodaCode);
  }

  // 5. Atomic swap: encrypt + store the new key, then update expiries.
  // (proda_set_private_key updates the row in place; if a later step
  // fails, we still have a working key in PRODA matching what we stored.)
  const { error: storeErr } = await client.rpc("proda_set_private_key", {
    _credential_id: cred.id,
    _pem: newKeys.privateKeyPem,
    _public_key_jwk: newKeys.publicKeyJwk,
    _key_fingerprint: newKeys.fingerprint,
  });
  if (storeErr) {
    return failResult(client, cred, "store_new_key", storeErr.message);
  }

  const keyExpiryUtc = parseSydneyTimestamp(prodaResp.keyExpiry).toISOString();
  const deviceExpiryUtc = parseSydneyTimestamp(prodaResp.deviceExpiry).toISOString();

  await client
    .from("tenant_proda_credentials")
    .update({
      status: "active",
      key_expiry: keyExpiryUtc,
      device_expiry: deviceExpiryUtc,
      last_refreshed_at: new Date().toISOString(),
    })
    .eq("id", cred.id);

  // Invalidate any cached access tokens — they were minted with the OLD key.
  await client.from("proda_token_cache").delete().eq("credential_id", cred.id);

  await client.from("proda_audit_log").insert({
    tenant_id: cred.tenant_id,
    credential_id: cred.id,
    event_type: "refresh_succeeded",
    details: {
      key_expiry: keyExpiryUtc,
      device_expiry: deviceExpiryUtc,
      key_fingerprint: newKeys.fingerprint,
    },
  });

  return {
    credential_id: cred.id,
    ok: true,
    new_key_expiry: keyExpiryUtc,
    new_key_fingerprint: newKeys.fingerprint,
  };
}

async function markStatus(
  client: ReturnType<typeof createClient>,
  cred: CredRow,
  status: "expired" | "locked",
  reason: string,
) {
  await client
    .from("tenant_proda_credentials")
    .update({ status })
    .eq("id", cred.id);
  await client.from("proda_audit_log").insert({
    tenant_id: cred.tenant_id,
    credential_id: cred.id,
    event_type: "status_changed",
    message: `Status -> ${status}: ${reason}`,
  });
}

async function failResult(
  client: ReturnType<typeof createClient>,
  cred: CredRow,
  reason: string,
  message?: string,
  prodaCode?: string,
): Promise<RefreshResult> {
  await client.from("proda_audit_log").insert({
    tenant_id: cred.tenant_id,
    credential_id: cred.id,
    event_type: "refresh_failed",
    proda_error_code: prodaCode,
    message: message ?? reason,
    details: { reason },
  });
  return { credential_id: cred.id, ok: false, reason, proda_code: prodaCode };
}
