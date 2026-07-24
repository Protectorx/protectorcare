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
