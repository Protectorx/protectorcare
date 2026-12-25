import { serveWithSentry } from "../_shared/sentry-edge.ts";
// submit-proda-claims — submit pending NDIS claims via PRODA B2B (Unattended).
//
// PRODA1: before anything else (a credential read, an NDIS-number decryption, a PRODA call) the
// function asks public.svc_proda_submit_gate whether the caller may send its organisation's claims:
// the organisation's "Send claims to NDIA from the app" setting (tenants.ndia_claiming_enabled, off
// by default, changed only by its company admins) must be on. See gate.ts. Until live lodgement is
// wired (LIVE_LODGEMENT_WIRED, task X07) it then answers vendor_registration_required at once: no
// credential read, no NDIS-number decryption, no PRODA call.
//
// Refactored from the previous single-file impl to:
//   * Use per-tenant credentials (not env vars) — multi-tenant.
//   * Use the shared PRODA helper for assertion building + token exchange,
//     which fixes:
//       - Timestamp parsing: PRODA returns "yyyy-MM-dd HH:mm:ss" Sydney
//         strings, NOT epoch seconds. Old code multiplied by 1000 →
//         silent NaN → expiry warnings never fired (spec §4.3.4.2.3.1).
//       - Distinguishing device_error sub-cases (§4.3.4.2.3.4) so the
//         credential row gets flipped to 'expired' / 'locked' correctly.
//   * Cache access tokens for ~55 min (§4.3.1) instead of minting one
//     per invocation.
//
// What this function still does NOT do (intentional, separate work):
//   * The actual NDIS B2B submission payload + endpoint. Mapping invoice
//     line items to the NDIA Bulk Payment Request shape is a separate
//     integration. The bearer token is now correctly minted; plugging
//     it into the right NDIS endpoint is a one-line change in
//     submitClaimsToNdis() once the contract is finalised.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { gateAnswer, LIVE_LODGEMENT_WIRED, VENDOR_REGISTRATION_REQUIRED } from "./gate.ts";
import {
  buildAssertion,
  exchangeForAccessToken,
  expiringWithinDays,
  importRsaPrivateKey,
  parseSydneyTimestamp,
  PRODA_SERVICE_AUDIENCES,
  type ProdaEnvironment,
} from "../_shared/proda.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

// Reuse cached tokens until <60s remain on the lifetime.
const TOKEN_REUSE_SAFETY_BUFFER_MS = 60_000;

interface QueueRow {
  id: string;
  tenant_id: string;
  invoice_id: string;
  claim_type: string;
  ndis_number: string | null;
  claim_reference: string | null;
  line_items: unknown;
  retry_count: number;
}

interface CredRow {
  id: string;
  environment: ProdaEnvironment;
  org_id: string;
  device_name: string;
  client_id: string;
  status: string;
  key_expiry: string | null;
  device_expiry: string | null;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

serveWithSentry("submit-proda-claims", async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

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

  // PRODA1: the organisation's setting, the caller's role (and that it is not an auditor) and the
  // organisation's NDIS registration, decided in the database. Anything but an explicit yes refuses.
  const { data: gateRow, error: gateErr } = await adminClient.rpc("svc_proda_submit_gate", {
    _user_id: userId,
  });
  const gate = gateAnswer(gateRow, gateErr);
  if (!gate.ok) return jsonResponse(gate.body, gate.status);
  const tenantId = gate.tenantId;
  // No claims while the organisation's trial or payment grace has run out (SEC6).
  const { data: accessOpen, error: accessErr } = await adminClient.rpc("tenant_access_open", { _tenant_id: tenantId });
  if (accessErr) return jsonResponse({ error: "entitlement_check_failed" }, 500);
  if (accessOpen !== true) return jsonResponse({ error: "subscription_inactive" }, 403);

  // ── Nothing can be sent until live lodgement is wired (X07), so nothing below runs: no credential is
  // read, no NDIS number is decrypted, PRODA is not called and nothing is written (an event row would
  // fire the agent dispatch on every call) for a submission that cannot happen.
  if (!LIVE_LODGEMENT_WIRED) {
    return jsonResponse(
      { ok: false, ...VENDOR_REGISTRATION_REQUIRED, integration_status_key: "proda", submitted_count: 0 },
      412,
    );
  }

  // ── Find the active prod PRODA credential for this tenant.
  // (Test-env credentials are kept around for vendor testing but claim
  // submission targets prod only.)
  const { data: credData, error: credErr } = await adminClient
    .from("tenant_proda_credentials")
    .select("id, environment, org_id, device_name, client_id, status, key_expiry, device_expiry")
    .eq("tenant_id", tenantId)
    .eq("environment", "prod")
    .in("status", ["active", "expired", "locked"]) // surface expired/locked for clearer errors
    .order("updated_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (credErr) return jsonResponse({ error: credErr.message }, 500);
  if (!credData) {
    return jsonResponse(
      {
        error: "no_proda_credential",
        message:
          "No PRODA credential configured for this tenant. Activate a device in Admin → PRODA Setup first.",
      },
      412,
    );
  }
  const cred = credData as CredRow;
  if (cred.status !== "active") {
    return jsonResponse(
      {
        error: `credential_${cred.status}`,
        message:
          cred.status === "locked"
            ? "PRODA device is locked. The authorised person must reactivate it via the PRODA web app and run a fresh activation here."
            : "PRODA key or device has expired. Run reactivation from Admin → PRODA Setup.",
        credential_id: cred.id,
      },
      412,
    );
  }

  // ── Pull pending queue rows.
  const { data: queueData, error: queueErr } = await adminClient
    .from("proda_claim_queue")
    .select(
      "id, tenant_id, invoice_id, claim_type, ndis_number, claim_reference, line_items, retry_count",
    )
    .eq("tenant_id", tenantId)
    .eq("status", "pending")
    .limit(500);
  if (queueErr) return jsonResponse({ error: queueErr.message }, 500);
  const queueRows = (queueData ?? []) as QueueRow[];

  if (queueRows.length === 0) {
    return jsonResponse({ ok: true, claim_count: 0, submitted_count: 0 });
  }

  // NDIS numbers are encrypted at rest (PII cutover) — the queue's ndis_number column is nulled and
  // the real value lives in ndis_number_enc. Resolve it via the service-role decrypt seam so the
  // PRODA bulk-payment payload carries the actual participant number.
  {
    const { data: decrypted, error: decErr } = await adminClient.rpc("svc_proda_claim_ndis", {
      _ids: queueRows.map((r) => r.id),
    });
    if (decErr) return jsonResponse({ error: "ndis_decrypt_failed", message: decErr.message }, 500);
    const ndisById = new Map<string, string | null>(
      ((decrypted ?? []) as Array<{ id: string; ndis_number: string | null }>).map((d) => [d.id, d.ndis_number]),
    );
    for (const r of queueRows) {
      if (ndisById.has(r.id)) r.ndis_number = ndisById.get(r.id) ?? null;
    }
  }

  // ── Get an access token (cached, with auto-mint fallback).
  let accessToken: string;
  let tokenKeyExpiry: string | null = cred.key_expiry;
  let tokenDeviceExpiry: string | null = cred.device_expiry;
  try {
    const tokenResult = await getAccessToken(adminClient, cred);
    accessToken = tokenResult.access_token;
    tokenKeyExpiry = tokenResult.key_expiry ?? tokenKeyExpiry;
    tokenDeviceExpiry = tokenResult.device_expiry ?? tokenDeviceExpiry;
  } catch (e) {
    const err = e as Error & { prodaError?: string; prodaDescription?: string };
    await adminClient.from("proda_audit_log").insert({
      tenant_id: tenantId,
      credential_id: cred.id,
      event_type: "token_failed",
      message: err.prodaDescription ?? err.message,
      proda_error_code: err.prodaError,
    });
    return jsonResponse(
      {
        error: "proda_token_failed",
        proda_error: err.prodaError,
        proda_description: err.prodaDescription,
        message: err.message,
      },
      502,
    );
  }

  // ── Expiry warnings (now actually correct — string parsing fixed).
  const warnings: Array<{ kind: string; message: string }> = [];
  if (expiringWithinDays(tokenDeviceExpiry, 7)) {
    warnings.push({
      kind: "device_expiry",
      message: `PRODA device expires at ${tokenDeviceExpiry} (Sydney) — within 7 days`,
    });
  }
  if (expiringWithinDays(tokenKeyExpiry, 3)) {
    // 3-day warning for keys (vs 7 for device) because the cron job
    // refreshes within 72h — anything still inside 3 days deserves
    // human attention.
    warnings.push({
      kind: "key_expiry",
      message: `PRODA signing key expires at ${tokenKeyExpiry} (Sydney) — auto-refresh may have failed`,
    });
  }
  for (const w of warnings) {
    await adminClient.from("proda_audit_log").insert({
      tenant_id: tenantId,
      credential_id: cred.id,
      event_type: "expiry_warning",
      message: w.message,
      details: { kind: w.kind },
    });
    await adminClient.from("system_events").insert({
      tenant_id: tenantId,
      event_name: "proda_credential_expiring",
      source_module: "proda",
      source_user_id: userId,
      payload: { kind: w.kind, message: w.message },
    });
  }

  // ── Live submission is gated on Services Australia vendor registration.
  // The OAuth/signing pipeline above runs as preparation, but we do NOT
  // pretend to submit. See Settings → Integrations Status (key: "proda").
  const payload = buildProdaPayload(queueRows);

  await adminClient.from("system_events").insert({
    tenant_id: tenantId,
    event_name: "proda_submission_blocked_vendor_registration",
    source_module: "proda",
    source_user_id: userId,
    payload: {
      claim_count: queueRows.length,
      request_id: payload.request_id,
      key_expiry: tokenKeyExpiry,
      device_expiry: tokenDeviceExpiry,
      warnings,
    },
  });

  return jsonResponse(
    {
      ok: false,
      ...VENDOR_REGISTRATION_REQUIRED,
      integration_status_key: "proda",
      claim_count: queueRows.length,
      submitted_count: 0,
      request_id: payload.request_id,
      warnings,
    },
    412,
  );
});

// ── Token cache + mint ─────────────────────────────────────────────

interface CachedToken {
  access_token: string;
  key_expiry: string | null;
  device_expiry: string | null;
}

async function getAccessToken(
  client: ReturnType<typeof createClient>,
  cred: CredRow,
): Promise<CachedToken> {
  const audience = PRODA_SERVICE_AUDIENCES.NDIS;
  const safeNow = new Date(Date.now() + TOKEN_REUSE_SAFETY_BUFFER_MS).toISOString();

  // 1. Try cache.
  const { data: cached } = await client
    .from("proda_token_cache")
    .select("access_token, expires_at")
    .eq("credential_id", cred.id)
    .eq("service_audience", audience)
    .gt("expires_at", safeNow)
    .maybeSingle();

  if (cached?.access_token) {
    // Resolve tenant_id from the credential row for the audit entry.
    const { data: tRow } = await client
      .from("tenant_proda_credentials")
      .select("tenant_id")
      .eq("id", cred.id)
      .single();
    if (tRow?.tenant_id) {
      await client.from("proda_audit_log").insert({
        tenant_id: tRow.tenant_id,
        credential_id: cred.id,
        event_type: "token_reused",
      });
    }
    return {
      access_token: cached.access_token,
      key_expiry: cred.key_expiry,
      device_expiry: cred.device_expiry,
    };
  }

  // 2. Mint a new one.
  const pem = await client.rpc("proda_get_decrypted_private_key", {
    _credential_id: cred.id,
  });
  if (!pem.data) throw new Error("Could not decrypt PRODA private key");

  const privateKey = await importRsaPrivateKey(pem.data as string);
  const assertion = await buildAssertion({
    privateKey,
    orgId: cred.org_id,
    deviceName: cred.device_name,
    serviceAudience: audience,
  });
  const tokenResp = await exchangeForAccessToken({
    env: cred.environment,
    clientId: cred.client_id,
    assertion,
  });

  // Cache it. Use expires_in (seconds) rather than parsing the JWT.
  const expiresAt = new Date(Date.now() + tokenResp.expires_in * 1000).toISOString();
  await client.from("proda_token_cache").upsert(
    {
      tenant_id: (await client
        .from("tenant_proda_credentials")
        .select("tenant_id")
        .eq("id", cred.id)
        .single()).data?.tenant_id,
      credential_id: cred.id,
      service_audience: audience,
      access_token: tokenResp.access_token,
      token_type: tokenResp.token_type ?? "bearer",
      expires_at: expiresAt,
    },
    { onConflict: "credential_id,service_audience" },
  );

  // Update the credential's last_authenticated_at + freshen expiries
  // (the token response carries them).
  try {
    await client
      .from("tenant_proda_credentials")
      .update({
        last_authenticated_at: new Date().toISOString(),
        key_expiry: parseSydneyTimestamp(tokenResp.key_expiry).toISOString(),
        device_expiry: parseSydneyTimestamp(tokenResp.device_expiry).toISOString(),
      })
      .eq("id", cred.id);
  } catch {
    // Non-fatal — we still got a working token.
  }

  return {
    access_token: tokenResp.access_token,
    key_expiry: tokenResp.key_expiry,
    device_expiry: tokenResp.device_expiry,
  };
}

// ── Domain payload builder + NDIS submitter (still stubs) ──────────

function buildProdaPayload(rows: QueueRow[]) {
  // TODO(NDIS): Replace with the official NDIA Bulk Payment Request shape
  // once the contract is finalised. The bearer-token path above is now
  // spec-correct, so this is a pure data-mapping task.
  return {
    request_type: "bulk_payment_request",
    request_id: crypto.randomUUID(),
    generated_at: new Date().toISOString(),
    claim_count: rows.length,
    claims: rows.map((r) => ({
      queue_id: r.id,
      invoice_id: r.invoice_id,
      claim_type: r.claim_type,
      ndis_number: r.ndis_number,
      claim_reference: r.claim_reference,
      line_items: r.line_items,
    })),
  };
}

async function submitClaimsToNdis(_opts: {
  env: ProdaEnvironment;
  accessToken: string;
  payload: ReturnType<typeof buildProdaPayload>;
}): Promise<{ ok: true; reference?: string }> {
  // NOT IMPLEMENTED. This stub must never report success.
  // The live handler intentionally does not call this yet — claims stay
  // queued behind the vendor_registration_required gate. If you wire this
  // in, replace the throw with a real submission; do not return a fake ok.
  //
  // TODO(NDIS): POST `_opts.payload` to the NDIS B2B claim endpoint with
  //   Authorization: Bearer ${_opts.accessToken}
  // and the right Content-Type (CSV per NDIA bulk-payment spec, or JSON
  // for the newer API). Map line-level errors back onto queue rows.
  throw new Error(
    "submitClaimsToNdis is not implemented — NDIS B2B live submission is not wired yet. Claims remain queued (vendor_registration_required).",
  );
}
