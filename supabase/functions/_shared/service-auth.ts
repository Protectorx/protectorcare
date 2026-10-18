// Shared service-role caller authorization for internal (cron / DB-trigger) edge functions.
//
// WHY THIS EXISTS: pg_cron jobs and DB triggers authenticate with the *vault*
// `service_role_key` secret, while the edge runtime env holds SUPABASE_SERVICE_ROLE_KEY —
// two DIFFERENT-but-both-valid service_role tokens (legacy JWT vs new key). Functions that
// exact-string-match the env key 401/403 on every cron/trigger call (the outage class that
// killed process-email-queue, run-scheduled-reports, agent-trigger, compliance-expiry-reminders
// and childcare-compliance-daily-checks). See process-email-queue/index.ts for the original fix.
//
// SECURITY: `parseJwtClaims` only DECODES — it does not verify signatures. Relying on the
// claims check is safe ONLY for functions deployed with verify_jwt=true, where the Supabase
// gateway has already cryptographically verified the JWT before the function runs. If a
// consumer of this helper is ever switched to verify_jwt=false, it MUST stop using
// isServiceRoleAuth and restore a signature-verifying check.

export function parseJwtClaims(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = parts[1]
      .replaceAll("-", "+")
      .replaceAll("_", "/")
      .padEnd(Math.ceil(parts[1].length / 4) * 4, "=");
    return JSON.parse(atob(payload)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

// Constant-time string equality so wrong-key attempts can't be timed.
export function constTimeEq(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

// True when the request carries a service_role bearer token: either the gateway-verified
// JWT claims say role=service_role (verify_jwt=true functions only — see header comment),
// or the token exact-matches the injected SUPABASE_SERVICE_ROLE_KEY (fallback).
export function isServiceRoleAuth(req: Request): boolean {
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  const authHeader = req.headers.get("Authorization") ?? "";
  if (!authHeader.startsWith("Bearer ")) return false;
  const token = authHeader.slice("Bearer ".length).trim();
  if (token.length === 0) return false;
  const claims = parseJwtClaims(token);
  if (claims?.role === "service_role") return true;
  return serviceKey.length > 0 && constTimeEq(token, serviceKey);
}

// ─────────────────────────── internal function-to-function calls ───────────────────────────
//
// The runtime SUPABASE_SERVICE_ROLE_KEY is the new (non-JWT) key format. The gateway in front of a
// verify_jwt=true function rejects it (401 before the function runs), and a verify_jwt=false target
// never sees it verbatim either — so every internal hop that sent it (worker invites → send-
// transactional-email, usign-public/sign → usign/seal, agent-trigger → agent-engine, dlq-processor →
// agent-trigger, submit-form → scan-upload) failed. Internal calls now present the VAULT service_role
// JWT — the key pg_cron already uses successfully — read through public._internal_service_jwt()
// (service_role only). verify_jwt=true targets have it verified by the gateway (isServiceRoleAuth);
// verify_jwt=false targets compare it in constant time (isTrustedServiceCaller).

// Minimal shape of a supabase-js client — keeps this module free of the npm import.
export interface RpcClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

let cachedInternalToken: { value: string; at: number } | null = null;
const INTERNAL_TOKEN_TTL_MS = 5 * 60_000;

export async function getInternalServiceToken(admin: RpcClient): Promise<string> {
  if (cachedInternalToken && Date.now() - cachedInternalToken.at < INTERNAL_TOKEN_TTL_MS) {
    return cachedInternalToken.value;
  }
  const { data, error } = await admin.rpc("_internal_service_jwt");
  if (error) throw new Error(`internal service token unavailable: ${error.message}`);
  const token = typeof data === "string" ? data.trim() : "";
  if (!token) throw new Error("internal service token unavailable: vault secret 'service_role_key' is not set");
  cachedInternalToken = { value: token, at: Date.now() };
  return token;
}

function bearerOf(req: Request): string {
  const h = req.headers.get("Authorization") ?? "";
  return h.toLowerCase().startsWith("bearer ") ? h.slice(7).trim() : "";
}

// For verify_jwt=FALSE targets (the gateway verified nothing): true only when the bearer is exactly
// the runtime service key or exactly the vault service_role JWT. Never trusts decoded claims.
export async function isTrustedServiceCaller(req: Request, admin: RpcClient): Promise<boolean> {
  const token = bearerOf(req);
  if (!token) return false;
  const envKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
  if (envKey.length > 0 && constTimeEq(token, envKey)) return true;
  // Only look the vault key up for something shaped like a JWT, so anonymous traffic never costs a query.
  if (token.split(".").length !== 3) return false;
  try {
    const internal = await getInternalServiceToken(admin);
    return constTimeEq(token, internal);
  } catch (e) {
    console.error("isTrustedServiceCaller: could not load the internal service token", (e as Error).message);
    return false;
  }
}

// POST to another edge function with the internal service token. Returns the raw Response; the
// caller MUST check `.ok`. Throws only when the token cannot be loaded or the network call fails.
export async function fetchInternalFunction(
  admin: RpcClient,
  name: string,
  body: unknown,
  init: { signal?: AbortSignal; headers?: Record<string, string> } = {},
): Promise<Response> {
  const base = Deno.env.get("SUPABASE_URL") ?? "";
  const token = await getInternalServiceToken(admin);
  return await fetch(`${base}/functions/v1/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}), Authorization: `Bearer ${token}` },
    body: JSON.stringify(body ?? {}),
    signal: init.signal,
  });
}

export interface InternalInvokeResult<T = Record<string, unknown>> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

// fetchInternalFunction + JSON parse, never throwing: a failure comes back as ok=false with the reason,
// so a caller can report it truthfully instead of swallowing it.
export async function invokeInternalFunction<T = Record<string, unknown>>(
  admin: RpcClient,
  name: string,
  body: unknown,
  timeoutMs = 20_000,
): Promise<InternalInvokeResult<T>> {
  try {
    const res = await fetchInternalFunction(admin, name, body, { signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text().catch(() => "");
    let data: T | null = null;
    try { data = text ? (JSON.parse(text) as T) : null; } catch { /* non-JSON body */ }
    if (!res.ok) {
      const msg = (data as { error?: string } | null)?.error ?? text.slice(0, 300);
      return { ok: false, status: res.status, data, error: `${name} returned HTTP ${res.status}${msg ? `: ${msg}` : ""}` };
    }
    return { ok: true, status: res.status, data, error: null };
  } catch (e) {
    return { ok: false, status: 0, data: null, error: `${name} call failed: ${(e as Error).message}` };
  }
}
