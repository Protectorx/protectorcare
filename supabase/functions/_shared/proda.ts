// Shared helpers for PRODA B2B Unattended edge functions.
//
// Spec reference: Services Australia, "Provider Digital Access (PRODA)
// Unattended B2B Software Vendor Developer's Guide", version 3.7 (2020-11).
// All section refs (§x.y) below point at that document.

import { create as createJwt, getNumericDate } from "https://deno.land/x/djwt@v3.0.2/mod.ts";

// ── Endpoints (§5.1) ───────────────────────────────────────────────
// Note that the OAuth token endpoint and the device-mgmt endpoints are
// hosted on different hostnames. Bug-prone — keep them together here.

export const PRODA_ENDPOINTS = {
  test: {
    token: "https://vnd.proda.humanservices.gov.au/mga/sps/oauth/oauth20/token",
    deviceBase: "https://test.5.rsp.humanservices.gov.au/piaweb/api/b2b/v1",
  },
  prod: {
    token: "https://proda.humanservices.gov.au/mga/sps/oauth/oauth20/token",
    deviceBase: "https://5.rsp.humanservices.gov.au/piaweb/api/b2b/v1",
  },
} as const;

// ── Service-Provider audience strings (§5.4) ───────────────────────
// `token.aud` value to put inside the signed assertion when requesting
// an access token destined for a particular Service Provider.
export const PRODA_SERVICE_AUDIENCES = {
  NDIS: "https://www.ndis.gov.au/",
  PRODA: "https://proda.humanservices.gov.au",       // for refresh-key calls
  MEDICARE_ONLINE: "https://medicareaustralia.gov.au/MCOL",
  PBS: "https://medicareaustralia.gov.au/PBS",
  AGED_CARE: "https://medicareaustralia.gov.au/AGC",
  CHILD_CARE: "PRODA.UNATTENDED.B2B",
  E_INVOICING: "https://proda.humanservices.gov.au/relyingparty/EINV",
  DET_TCSI: "https://tcsi.humanservices.gov.au",
} as const;

export type ProdaEnvironment = "test" | "prod";

// ── Types ──────────────────────────────────────────────────────────

export interface ProdaCredentials {
  id: string;
  tenant_id: string;
  environment: ProdaEnvironment;
  org_id: string;
  device_name: string;
  client_id: string;
  status: string;
  key_expiry: string | null;
  device_expiry: string | null;
  key_fingerprint: string | null;
}

export interface ProdaJwk {
  kty: "RSA";
  kid: string;
  use: "sig";
  alg: "RS256";
  n: string;
  e: string;
}

// PRODA returns timestamps as "yyyy-MM-dd HH:mm:ss" Australia/Sydney
// strings, NOT as epoch seconds. The previous implementation typed
// these as numbers and silently produced NaN. Spec §4.3.4.2.3.1.
export interface ProdaDeviceResponseBody {
  orgId: string;
  deviceName: string;
  deviceStatus: "ACTIVE" | string;
  keyStatus: "ACTIVE" | string;
  keyExpiry: string;          // "2024-12-04 15:40:03"
  deviceExpiry: string;       // "2024-12-04 15:40:03"
}

export interface ProdaTokenResponseBody {
  access_token: string;
  token_type: "bearer" | string;
  expires_in: number;
  scope?: string;
  // ⚠ String, despite OAuth norms. See spec §4.3.4.2.3.1.
  key_expiry: string;
  device_expiry: string;
}

// ── Australia/Sydney timestamp parsing ─────────────────────────────
// PRODA returns "yyyy-MM-dd HH:mm:ss" with NO offset, intended as
// Sydney local time. We parse it deterministically by checking which UTC
// instant maps to that wall-clock time in Australia/Sydney, accounting
// for AEST/AEDT.

export function parseSydneyTimestamp(ts: string): Date {
  const m = ts.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/);
  if (!m) {
    throw new Error(`Unparseable PRODA timestamp: ${ts}`);
  }
  const [, y, mo, d, h, mi, s] = m;
  // Pick a UTC instant that, when formatted in Australia/Sydney, matches
  // the input wall-clock. We try UTC+10 (AEST) and UTC+11 (AEDT).
  for (const offsetHours of [10, 11]) {
    const candidate = new Date(
      Date.UTC(+y, +mo - 1, +d, +h - offsetHours, +mi, +s),
    );
    const fmt = new Intl.DateTimeFormat("en-GB", {
      timeZone: "Australia/Sydney",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(candidate);
    const get = (t: string) => fmt.find((p) => p.type === t)?.value;
    if (
      get("year") === y &&
      get("month") === mo &&
      get("day") === d &&
      get("hour") === h &&
      get("minute") === mi &&
      get("second") === s
    ) {
      return candidate;
    }
  }
  // Should never happen for a valid Sydney wall-clock string. Fall back
  // to AEST so the consumer doesn't crash.
  return new Date(`${ts}+10:00`);
}

export function expiringWithinDays(ts: string | null | undefined, days: number): boolean {
  if (!ts) return false;
  try {
    const expiry = parseSydneyTimestamp(ts);
    const msUntil = expiry.getTime() - Date.now();
    return msUntil > 0 && msUntil < days * 86_400_000;
  } catch {
    return false;
  }
}

// ── RSA keypair generation + JWK export (§4.1.4) ───────────────────
// 2048-bit minimum, RS256.

export interface GeneratedKeyPair {
  privateKeyPem: string;
  publicKeyJwk: ProdaJwk;
  fingerprint: string; // first 16 hex chars of SHA-256 over the public modulus + exponent
}

export async function generateRsaKeyPair(deviceName: string): Promise<GeneratedKeyPair> {
  const keys = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([0x01, 0x00, 0x01]), // 65537 (= AQAB)
      hash: "SHA-256",
    },
    true, // extractable
    ["sign", "verify"],
  );

  // Export private key as PKCS#8 PEM (the same format `importRsaPrivateKey` reads).
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  const privateKeyPem = pkcs8ToPem(new Uint8Array(pkcs8));

  // Export public key as JWK and shape it to PRODA's exact expectations.
  const rawJwk = await crypto.subtle.exportKey("jwk", keys.publicKey);
  if (!rawJwk.n || !rawJwk.e) {
    throw new Error("RSA JWK export missing modulus/exponent");
  }
  const publicKeyJwk: ProdaJwk = {
    kty: "RSA",
    kid: deviceName, // §4.1.4 — kid is the software instance name
    use: "sig",
    alg: "RS256",
    n: rawJwk.n,
    e: rawJwk.e,
  };

  // Fingerprint for ops display — not security-sensitive.
  const fpInput = new TextEncoder().encode(`${publicKeyJwk.n}:${publicKeyJwk.e}`);
  const fpDigest = await crypto.subtle.digest("SHA-256", fpInput);
  const fingerprint = bytesToHex(new Uint8Array(fpDigest)).slice(0, 16);

  return { privateKeyPem, publicKeyJwk, fingerprint };
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function pkcs8ToPem(bytes: Uint8Array): string {
  const b64 = btoa(String.fromCharCode(...bytes));
  const lines = b64.match(/.{1,64}/g) ?? [b64];
  return [
    "-----BEGIN PRIVATE KEY-----",
    ...lines,
    "-----END PRIVATE KEY-----",
  ].join("\n");
}

// ── PEM → CryptoKey (private key import) ──────────────────────────

export function pemToArrayBuffer(pem: string): ArrayBuffer {
  const cleaned = pem
    .replace(/-----BEGIN [A-Z ]+-----/g, "")
    .replace(/-----END [A-Z ]+-----/g, "")
    .replace(/\s+/g, "");
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

export async function importRsaPrivateKey(pem: string): Promise<CryptoKey> {
  return await crypto.subtle.importKey(
    "pkcs8",
    pemToArrayBuffer(pem),
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
}

// ── Build the signed JWT assertion (§4.3.4.2.3) ────────────────────
// Required claims: iss, sub, aud, token.aud, iat, exp.
// Required headers: alg=RS256, kid=<deviceName>.
// `exp` MUST be very short — spec recommends ~600s after iat. We use 300s.
// We deliberately do NOT add `jti` or any extra claims; the spec lists
// only the six above and IBM ISAM-backed token endpoints can be strict.

export async function buildAssertion(opts: {
  privateKey: CryptoKey;
  orgId: string;
  deviceName: string;
  // The Service Provider audience this assertion is targeting (e.g. NDIS).
  // For a refresh-key call this MUST be PRODA's own audience.
  serviceAudience: string;
}): Promise<string> {
  const now = getNumericDate(0);
  const exp = getNumericDate(60 * 5); // +5 minutes (spec: "very short")

  return await createJwt(
    { alg: "RS256", typ: "JWT", kid: opts.deviceName },
    {
      iss: opts.orgId,
      sub: opts.deviceName,
      aud: "https://proda.humanservices.gov.au",
      "token.aud": opts.serviceAudience,
      iat: now,
      exp,
    },
    opts.privateKey,
  );
}

// ── Token exchange (§4.3.4) ────────────────────────────────────────

export async function exchangeForAccessToken(opts: {
  env: ProdaEnvironment;
  clientId: string;
  assertion: string;
}): Promise<ProdaTokenResponseBody> {
  const endpoint = PRODA_ENDPOINTS[opts.env].token;
  const body = new URLSearchParams({
    grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
    assertion: opts.assertion,
    client_id: opts.clientId,
  });

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });

  const text = await res.text();
  if (!res.ok) {
    // Spec §4.3.4.2.3.4: error body has shape {error, error_description}.
    // Surface them so callers can map device_error sub-cases.
    let parsed: { error?: string; error_description?: string } = {};
    try {
      parsed = JSON.parse(text);
    } catch { /* non-JSON */ }
    const err = new Error(
      `PRODA token exchange ${res.status}: ${parsed.error ?? "unknown"} — ${parsed.error_description ?? text.slice(0, 200)}`,
    ) as Error & { prodaError?: string; prodaDescription?: string };
    err.prodaError = parsed.error;
    err.prodaDescription = parsed.error_description;
    throw err;
  }

  const json = JSON.parse(text) as ProdaTokenResponseBody;
  if (!json.access_token) {
    throw new Error("PRODA token response missing access_token");
  }
  return json;
}

// ── Activate Device (§4.2) ─────────────────────────────────────────

export async function activateDevice(opts: {
  env: ProdaEnvironment;
  orgId: string;
  deviceName: string;
  deviceActivationCode: string;
  publicKeyJwk: ProdaJwk;
  productId: string; // dhs-productId, e.g. "ProtectorCare.v1.0"
}): Promise<ProdaDeviceResponseBody> {
  const url = `${PRODA_ENDPOINTS[opts.env].deviceBase}/devices/${encodeURIComponent(opts.deviceName)}/jwk`;

  const res = await fetch(url, {
    method: "PUT",
    headers: buildDhsHeaders({
      orgId: opts.orgId,
      deviceName: opts.deviceName,
      productId: opts.productId,
    }),
    body: JSON.stringify({
      orgId: opts.orgId,
      otac: opts.deviceActivationCode,
      key: opts.publicKeyJwk,
    }),
  });

  return await parseDeviceResponse(res, "activateDevice");
}

// ── Refresh Device Key (§4.4) ──────────────────────────────────────

export async function refreshDeviceKey(opts: {
  env: ProdaEnvironment;
  orgId: string;
  deviceName: string;
  publicKeyJwk: ProdaJwk;
  accessToken: string;       // bearer token with token.aud = PRODA itself
  productId: string;
}): Promise<ProdaDeviceResponseBody> {
  const url =
    `${PRODA_ENDPOINTS[opts.env].deviceBase}/orgs/${encodeURIComponent(opts.orgId)}/devices/${encodeURIComponent(opts.deviceName)}/jwk`;

  const res = await fetch(url, {
    method: "PUT",
    headers: {
      ...buildDhsHeaders({
        orgId: opts.orgId,
        deviceName: opts.deviceName,
        productId: opts.productId,
      }),
      Authorization: `Bearer ${opts.accessToken}`,
    },
    body: JSON.stringify(opts.publicKeyJwk),
  });

  return await parseDeviceResponse(res, "refreshDeviceKey");
}

// ── Required dhs-* headers (§4.2.2.2) ──────────────────────────────

function buildDhsHeaders(opts: {
  orgId: string;
  deviceName: string;
  productId: string;
}): Record<string, string> {
  return {
    "Content-Type": "application/json",
    Accept: "application/json",
    "dhs-auditId": opts.orgId,
    "dhs-auditIdType": "http://humanservices.gov.au/PRODA/org",
    "dhs-subjectId": opts.deviceName,
    "dhs-subjectIdType": "http://humanservices.gov.au/PRODA/device",
    "dhs-messageId": `urn:uuid:${crypto.randomUUID()}`,
    "dhs-correlationId": `urn:uuid:${crypto.randomUUID()}`,
    "dhs-productId": opts.productId,
  };
}

async function parseDeviceResponse(
  res: Response,
  stage: string,
): Promise<ProdaDeviceResponseBody> {
  const text = await res.text();
  if (!res.ok) {
    // Spec §4.2.2.5.4: error body has {errors: [{code, message}], reference, status, url}
    let code: string | undefined;
    let message: string | undefined;
    try {
      const parsed = JSON.parse(text);
      code = parsed?.errors?.[0]?.code;
      message = parsed?.errors?.[0]?.message;
    } catch { /* non-JSON */ }
    const err = new Error(
      `PRODA ${stage} ${res.status}: ${code ?? "unknown"} — ${message ?? text.slice(0, 200)}`,
    ) as Error & { prodaCode?: string; prodaMessage?: string; httpStatus?: number };
    err.prodaCode = code;
    err.prodaMessage = message;
    err.httpStatus = res.status;
    throw err;
  }
  return JSON.parse(text) as ProdaDeviceResponseBody;
}

// ── Map PRODA error codes to credential status transitions ─────────
// Spec §4.2.2.5.4 + §4.3.4.2.3.4. Used by all 3 edge functions to
// decide what to write back to tenant_proda_credentials.status.

export function statusFromProdaError(
  prodaCode: string | undefined,
  prodaErrorDescription: string | undefined,
): "expired" | "locked" | null {
  // Auth-stage errors (token endpoint)
  if (prodaErrorDescription?.includes("Device key has expired")) return "expired";
  if (prodaErrorDescription?.includes("Device has expired")) return "expired";
  if (prodaErrorDescription?.includes("Device is inactive")) return "expired";

  // Activation/refresh stage errors
  switch (prodaCode) {
    case "DE.5":  // Device is in invalid state
    case "DE.7":  // Invalid OTAC provided
    case "JWK.9": // Key in history
      return "expired";
    default:
      return null;
  }
}
