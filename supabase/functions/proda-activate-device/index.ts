// proda-activate-device — first-time activation of a PRODA B2B device.
//
// Lifecycle (spec §4.2):
//   1. An authorised person registers the device in the PRODA web app
//      and obtains a Device Activation Code (DAC). This is manual.
//   2. They enter the DAC into our admin UI, along with the PRODA
//      organisation ID, device name, and OAuth client_id (issued during
//      vendor onboarding).
//   3. THIS FUNCTION:
//        a. Generates a fresh 2048-bit RSA keypair.
//        b. Stores the encrypted private key + public JWK on the
//           tenant_proda_credentials row.
//        c. PUTs the public JWK + DAC to PRODA.
//        d. On success, marks the credential 'active' and records the
//           returned key/device expiry timestamps.
//
// The DAC is one-time-use — if this function fails partway, the operator
// must request a new DAC from the PRODA web app and try again.

import { checkTenantWritable } from "../_shared/tenant-access.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { serveWithSentry } from "../_shared/sentry-edge.ts";
import {
  activateDevice,
  generateRsaKeyPair,
  parseSydneyTimestamp,
  PRODA_ENDPOINTS,
  statusFromProdaError,
  type ProdaEnvironment,
} from "../_shared/proda.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

const PRODUCT_ID = "ProtectorCare.v1.0"; // dhs-productId — bump on releases

interface ActivateRequestBody {
  environment: ProdaEnvironment; // 'test' | 'prod'
  org_id: string;                // PRODA Organisation ID (numeric)
  device_name: string;           // matches the name registered in PRODA
  client_id: string;             // OAuth client_id issued by PRODA
  device_activation_code: string; // 10-char alphanumeric DAC
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serveWithSentry("proda-activate-device", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  // ── Auth: only company_admin / platform_admin may activate devices.
  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return jsonResponse({ error: "Missing Authorization" }, 401);

  const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData?.user) return jsonResponse({ error: "Unauthenticated" }, 401);
  const userId = userData.user.id;

  const adminClient = createClient(supabaseUrl, serviceKey);

  const { data: tenantId, error: tenantErr } = await adminClient.rpc(
    "get_user_tenant_id",
    { _user_id: userId },
  );
  if (tenantErr || !tenantId) return jsonResponse({ error: "No tenant for user" }, 403);
  // SEC6: not while the organisation's subscription has ended (read-only or closed)
  const writable = await checkTenantWritable(adminClient, tenantId as string);
  if (!writable.ok) return jsonResponse(writable.body, writable.status);

  // Role check.
  const { data: hasAdmin } = await adminClient.rpc("has_role", {
    _user_id: userId,
    _role: "company_admin",
  });
  const { data: hasPlatformAdmin } = await adminClient.rpc("has_role", {
    _user_id: userId,
    _role: "platform_admin",
  });
  if (!hasAdmin && !hasPlatformAdmin) {
    return jsonResponse({ error: "Insufficient role" }, 403);
  }

  // ── Parse + validate input.
  let body: ActivateRequestBody;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const validationErrors: string[] = [];
  if (body.environment !== "test" && body.environment !== "prod") {
    validationErrors.push("environment must be 'test' or 'prod'");
  }
  if (!body.org_id?.match(/^\d+$/)) validationErrors.push("org_id must be numeric");
  if (!body.device_name?.match(/^[A-Za-z0-9_-]{1,40}$/)) {
    validationErrors.push("device_name must be 1–40 alphanumeric/dash/underscore chars");
  }
  if (!body.client_id?.length) validationErrors.push("client_id required");
  if (!body.device_activation_code?.match(/^[A-Za-z0-9]{10}$/)) {
    // Spec §4.2.2.4.2 — DAC is alphanumeric, length 10.
    validationErrors.push("device_activation_code must be 10 alphanumeric chars");
  }
  if (validationErrors.length > 0) {
    return jsonResponse({ error: "Validation failed", details: validationErrors }, 400);
  }

  // ── Upsert the credential row (status=pending) so we have an id to
  // bind the encrypted private key to.
  const { data: credRow, error: credErr } = await adminClient
    .from("tenant_proda_credentials")
    .upsert(
      {
        tenant_id: tenantId,
        environment: body.environment,
        org_id: body.org_id,
        device_name: body.device_name,
        client_id: body.client_id,
        status: "pending",
        created_by: userId,
      },
      { onConflict: "tenant_id,environment,device_name" },
    )
    .select("id")
    .single();

  if (credErr || !credRow) {
    return jsonResponse(
      { error: "Failed to upsert credential", detail: credErr?.message },
      500,
    );
  }
  const credentialId = credRow.id as string;

  await adminClient.from("proda_audit_log").insert({
    tenant_id: tenantId,
    credential_id: credentialId,
    event_type: "activate_attempted",
    acted_by: userId,
    details: {
      environment: body.environment,
      org_id: body.org_id,
      device_name: body.device_name,
    },
  });

  // ── Generate the keypair + store encrypted BEFORE the network call.
  // If we did the network call first and then crashed before storing
  // the key, we'd burn the DAC for nothing.
  let keyPair: Awaited<ReturnType<typeof generateRsaKeyPair>>;
  try {
    keyPair = await generateRsaKeyPair(body.device_name);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await logFailure(adminClient, tenantId, credentialId, userId, "activate_failed", "keygen", message);
    return jsonResponse({ error: "Key generation failed", detail: message }, 500);
  }

  // Encrypt + store via SECURITY DEFINER function.
  const { error: storeErr } = await adminClient.rpc("proda_set_private_key", {
    _credential_id: credentialId,
    _pem: keyPair.privateKeyPem,
    _public_key_jwk: keyPair.publicKeyJwk,
    _key_fingerprint: keyPair.fingerprint,
  });
  if (storeErr) {
    await logFailure(adminClient, tenantId, credentialId, userId, "activate_failed", "store_key", storeErr.message);
    return jsonResponse({ error: "Failed to store private key", detail: storeErr.message }, 500);
  }

  // ── Network call to PRODA.
  let prodaResp;
  try {
    prodaResp = await activateDevice({
      env: body.environment,
      orgId: body.org_id,
      deviceName: body.device_name,
      deviceActivationCode: body.device_activation_code,
      publicKeyJwk: keyPair.publicKeyJwk,
      productId: PRODUCT_ID,
    });
  } catch (e) {
    const err = e as Error & { prodaCode?: string; prodaMessage?: string; httpStatus?: number };
    const newStatus = statusFromProdaError(err.prodaCode, undefined);
    await adminClient
      .from("tenant_proda_credentials")
      .update({ status: newStatus ?? "pending" })
      .eq("id", credentialId);
    await adminClient.from("proda_audit_log").insert({
      tenant_id: tenantId,
      credential_id: credentialId,
      event_type: "activate_failed",
      proda_error_code: err.prodaCode,
      message: err.prodaMessage ?? err.message,
      acted_by: userId,
      details: {
        http_status: err.httpStatus,
        environment: body.environment,
        endpoint: PRODA_ENDPOINTS[body.environment].deviceBase,
      },
    });
    return jsonResponse(
      {
        error: "PRODA activation failed",
        proda_code: err.prodaCode,
        proda_message: err.prodaMessage,
        http_status: err.httpStatus,
      },
      502,
    );
  }

  // ── Success. Persist expiries + flip to active.
  const keyExpiryUtc = parseSydneyTimestamp(prodaResp.keyExpiry).toISOString();
  const deviceExpiryUtc = parseSydneyTimestamp(prodaResp.deviceExpiry).toISOString();
  const nowIso = new Date().toISOString();

  const { error: updErr } = await adminClient
    .from("tenant_proda_credentials")
    .update({
      status: "active",
      key_expiry: keyExpiryUtc,
      device_expiry: deviceExpiryUtc,
      last_activated_at: nowIso,
      last_refreshed_at: nowIso,
    })
    .eq("id", credentialId);
  if (updErr) {
    return jsonResponse(
      { error: "Activated in PRODA but failed to persist locally", detail: updErr.message },
      500,
    );
  }

  await adminClient.from("proda_audit_log").insert({
    tenant_id: tenantId,
    credential_id: credentialId,
    event_type: "activate_succeeded",
    acted_by: userId,
    details: {
      key_expiry: keyExpiryUtc,
      device_expiry: deviceExpiryUtc,
      key_fingerprint: keyPair.fingerprint,
    },
  });

  return jsonResponse({
    ok: true,
    credential_id: credentialId,
    device_name: prodaResp.deviceName,
    device_status: prodaResp.deviceStatus,
    key_status: prodaResp.keyStatus,
    key_expiry: keyExpiryUtc,
    device_expiry: deviceExpiryUtc,
    key_fingerprint: keyPair.fingerprint,
  });
});

async function logFailure(
  client: ReturnType<typeof createClient>,
  tenantId: string,
  credentialId: string,
  userId: string,
  eventType: "activate_failed" | "refresh_failed",
  stage: string,
  message: string,
) {
  await client.from("proda_audit_log").insert({
    tenant_id: tenantId,
    credential_id: credentialId,
    event_type: eventType,
    message,
    acted_by: userId,
    details: { stage },
  });
}
