// Shared identity resolver for the compliance-docs flow.
//
// CSO findings #1/#2: compliance-doc-download and compliance-business-profile
// used to trust a body-supplied `email` as identity. They now derive the email
// from a VERIFIED source only:
//
//   1. A compliance session token (guest flow) — issued by compliance-verify-email
//      after the buyer proves control of the email via a one-time code.
//   2. A signed-in Supabase user JWT (logged-in flow) — the catalog page already
//      carries one, so logged-in users never need a code. Never an auditor
//      login (compliance-buyer-claims.ts): create-auditor makes those already
//      confirmed for any address an administrator types, so their email proves
//      nothing; an auditor who bought templates uses the emailed code.
//
// A body `email` is NEVER used for authorization. Callers MUST treat a null
// return as 401.

import { createClient } from 'npm:@supabase/supabase-js@2';
import { buyerEmailFromClaims } from './compliance-buyer-claims.ts';

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function clientIp(req: Request): string {
  // CF-Connecting-IP is set by the platform proxy and is the only trustworthy
  // source; X-Forwarded-For is spoofable. (Same helper family-verify uses.)
  return (
    req.headers.get('cf-connecting-ip') ??
    req.headers.get('x-real-ip') ??
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    'unknown'
  );
}

// Resolve the caller to a verified, lower-cased email, or null if neither a
// valid compliance session token nor a signed-in user JWT is present.
//
// `admin` must be a service-role client (used to read compliance_sessions).
export async function resolveComplianceEmail(
  admin: any,
  req: Request,
  body: Record<string, unknown>,
): Promise<string | null> {
  // ── 1. Compliance session token (guest flow) ──────────────────────────
  const token = body?.token;
  if (typeof token === 'string' && token.length >= 32) {
    const tokenHash = await sha256Hex(token);
    const { data: row } = await admin
      .from('compliance_sessions')
      .select('id, email, is_active, revoked_at, expires_at')
      .eq('token_hash', tokenHash)
      .maybeSingle();
    if (
      row &&
      row.is_active &&
      !row.revoked_at &&
      (!row.expires_at || new Date(row.expires_at) > new Date())
    ) {
      // best-effort touch; never block the request on this
      admin
        .from('compliance_sessions')
        .update({ last_used_at: new Date().toISOString() })
        .eq('id', row.id)
        .then(() => {}, () => {});
      return String(row.email).trim().toLowerCase();
    }
    // A token was supplied but is invalid/expired/revoked — do not fall
    // through to the JWT path; fail closed.
    return null;
  }

  // ── 2. Signed-in Supabase user JWT (logged-in flow) ───────────────────
  const authHeader = req.headers.get('Authorization') ?? '';
  const jwt = authHeader.replace(/^Bearer\s+/i, '').trim();
  if (jwt) {
    try {
      const anon = createClient(
        Deno.env.get('SUPABASE_URL')!,
        Deno.env.get('SUPABASE_ANON_KEY')!,
      );
      const { data } = await anon.auth.getClaims(jwt);
      // Only a genuine signed-in user (role 'authenticated', not the anon key)
      // with an email, and not an auditor login (asked of the database as the
      // service, through `admin`).
      return await buyerEmailFromClaims(admin, data?.claims);
    } catch {
      // not a verifiable user JWT
    }
  }

  return null;
}
