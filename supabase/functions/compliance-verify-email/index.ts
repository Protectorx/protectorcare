// compliance-verify-email — proves a compliance buyer controls an email, then
// issues a short-lived session token used by compliance-doc-download and
// compliance-business-profile (CSO findings #1/#2).
//
// Two actions, mirroring the family-verify token pattern:
//   POST { action:'request', email }        -> emails a 6-digit code IF the
//                                              email has an active entitlement.
//                                              Silent no-op otherwise (identical
//                                              response) to prevent enumeration.
//   POST { action:'verify', email, code }   -> on success, returns { token }.
//
// OTP: 6 digits, 10-min TTL, single-use, hashed at rest (PBKDF2), 5-attempt
// lockout. OTP issuance is IP rate-limited to 5/hour (mirrors family-verify).

import { createClient } from 'npm:@supabase/supabase-js@2';
import { serveWithSentry } from '../_shared/sentry-edge.ts';
import { sha256Hex, clientIp } from '../_shared/compliance-identity.ts';
import { invokeInternalFunction } from '../_shared/service-auth.ts';
import { appOriginOrEmpty } from "../_shared/app-url.ts";

const corsHeaders = {
  // The app's own origin when PUBLIC_SITE_ORIGIN is unset (APP_URL), never the marketing site (board task CFG2).
  'Access-Control-Allow-Origin': Deno.env.get('PUBLIC_SITE_ORIGIN') ?? appOriginOrEmpty(),
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const OTP_TTL_MS = 10 * 60 * 1000;            // 10 minutes
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;   // 24 hours
const OTP_LOCK_MS = 15 * 60 * 1000;           // lockout window after too many tries
const MAX_OTP_REQUESTS_PER_HOUR = 5;          // per IP (mirror family-verify)
const MAX_VERIFY_ATTEMPTS = 5;                // wrong-code lockout threshold

// Disallow '%' so a lower-cased email can be used directly in an ilike match
// without the value acting as a SQL LIKE wildcard (enumeration guard).
const EMAIL_RE = /^[^@\s%]+@[^@\s%]+\.[^@\s%]+$/;

function admin() {
  return createClient(
    Deno.env.get('SUPABASE_URL')!,
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
  );
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

// PBKDF2 hash for the low-entropy 6-digit code, salted per email — same
// construction as the worker-mobile PIN. TTL + single-use + lockout are the
// primary defenses; the hash protects the code if the OTP table ever leaks.
async function hashCode(code: string, email: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw', enc.encode(code), 'PBKDF2', false, ['deriveBits'],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(`pc-compliance-otp-v1:${email}`), iterations: 200_000, hash: 'SHA-256' },
    keyMaterial, 256,
  );
  return Array.from(new Uint8Array(bits)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

function genCode(): string {
  // Uniform 0..999999 from a rejection-free modulo is fine here; the code is
  // single-use and rate-limited.
  const n = crypto.getRandomValues(new Uint32Array(1))[0] % 1_000_000;
  return n.toString().padStart(6, '0');
}

function genToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}

serveWithSentry('compliance-verify-email', async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  const sb = admin();
  const ip = clientIp(req);

  let body: { action?: string; email?: string; code?: string };
  try { body = await req.json(); } catch { return json({ error: 'Invalid JSON' }, 400); }

  const email = String(body.email ?? '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ error: 'invalid email' }, 400);

  const action = body.action === 'verify' ? 'verify' : 'request';

  // ─────────────────────────── REQUEST ───────────────────────────
  if (action === 'request') {
    // IP rate limit BEFORE any work (mirror family-verify ordering).
    const oneHourAgo = new Date(Date.now() - 3600_000).toISOString();
    const { count } = await sb
      .from('compliance_access_attempts')
      .select('*', { count: 'exact', head: true })
      .eq('ip_address', ip)
      .eq('action', 'otp_request')
      .gte('attempted_at', oneHourAgo);

    if ((count ?? 0) >= MAX_OTP_REQUESTS_PER_HOUR) {
      return json({ error: 'Too many requests. Please try again later.' }, 429);
    }

    // Only mint/send a code if this email has an active entitlement. Anything
    // else is a silent no-op so the response can't be used to probe which
    // emails are customers.
    const { data: ent } = await sb
      .from('compliance_doc_entitlements')
      .select('id')
      .eq('status', 'active')
      .ilike('email', email)
      .limit(1)
      .maybeSingle();

    await sb.from('compliance_access_attempts').insert({
      ip_address: ip, action: 'otp_request', email, success: !!ent,
    });

    if (ent) {
      const code = genCode();
      const codeHash = await hashCode(code, email);
      const { error: otpErr } = await sb.from('compliance_email_otps').insert({
        email,
        code_hash: codeHash,
        expires_at: new Date(Date.now() + OTP_TTL_MS).toISOString(),
        ip_address: ip,
      });
      if (otpErr) {
        console.error('otp insert failed', otpErr);
        return json({ error: 'Could not issue a code. Please try again.' }, 500);
      }
      // Deliver the code. No idempotencyKey: send-transactional-email derives a
      // payload-hash key that includes the code, so every distinct code sends.
      // Internal call with the vault service token (the runtime key was rejected with 401 and the
      // code never queued). The response to the caller stays identical either way (anti-enumeration),
      // so a failure is logged loudly for the operator instead.
      const sent = await invokeInternalFunction(sb, 'send-transactional-email', {
        templateName: 'compliance-access-code',
        recipientEmail: email,
        templateData: { code, ttlMinutes: Math.round(OTP_TTL_MS / 60000) },
      })
      if (!sent.ok || (sent.data as { queued?: boolean } | null)?.queued !== true) {
        console.error('otp email NOT queued', sent.error ?? sent.data)
      }
    }

    // Identical response whether or not a code was actually sent.
    return json({ ok: true, message: 'If that email has compliance purchases, a 6-digit code is on its way.' });
  }

  // ─────────────────────────── VERIFY ────────────────────────────
  const code = String(body.code ?? '').trim();
  if (!/^\d{6}$/.test(code)) return json({ ok: false, reason: 'invalid_code' }, 400);

  await sb.from('compliance_access_attempts').insert({
    ip_address: ip, action: 'otp_verify', email, success: false,
  });

  // Newest unconsumed code for this email.
  const { data: otp } = await sb
    .from('compliance_email_otps')
    .select('id, code_hash, expires_at, consumed_at, failed_attempts, locked_until')
    .ilike('email', email)
    .is('consumed_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!otp) return json({ ok: false, reason: 'no_code' }, 400);
  if (otp.locked_until && new Date(otp.locked_until) > new Date()) {
    return json({ ok: false, reason: 'locked', locked_until: otp.locked_until }, 429);
  }
  if (new Date(otp.expires_at) < new Date()) return json({ ok: false, reason: 'expired' }, 400);

  const codeHash = await hashCode(code, email);
  if (codeHash !== otp.code_hash) {
    const failed = (otp.failed_attempts ?? 0) + 1;
    const lockedUntil = failed >= MAX_VERIFY_ATTEMPTS
      ? new Date(Date.now() + OTP_LOCK_MS).toISOString()
      : null;
    await sb.from('compliance_email_otps')
      .update({ failed_attempts: failed, locked_until: lockedUntil })
      .eq('id', otp.id);
    return json({
      ok: false,
      reason: 'wrong_code',
      remaining_attempts: Math.max(0, MAX_VERIFY_ATTEMPTS - failed),
      locked_until: lockedUntil,
    });
  }

  // Success: mint + persist the session FIRST, then consume the code. This
  // ordering means a failed session insert leaves the OTP unconsumed so the
  // user can retry the same code, rather than burning it and handing back a
  // token that resolves to nothing.
  const token = genToken();
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  const { error: sessErr } = await sb.from('compliance_sessions').insert({
    email, token_hash: tokenHash, expires_at: expiresAt, ip_address: ip,
  });
  if (sessErr) {
    console.error('session insert failed', sessErr);
    return json({ ok: false, reason: 'session_failed' }, 500);
  }
  await sb.from('compliance_email_otps')
    .update({ consumed_at: new Date().toISOString() })
    .eq('id', otp.id);

  // Return the buyer's accessible library in the same round trip. Entitlements
  // aren't readable from the client (no anon RLS policy), so resolving the doc
  // set here keeps listing token-authorized rather than re-exposing the table.
  const documents = await accessibleDocuments(sb, email);

  return json({ ok: true, token, email, expires_at: expiresAt, documents });
});

// Compute the set of active documents an email is entitled to download.
async function accessibleDocuments(sb: any, email: string) {
  const { data: ents } = await sb
    .from('compliance_doc_entitlements')
    .select('scope, document_id')
    .eq('status', 'active')
    .ilike('email', email);
  const { data: docs } = await sb
    .from('compliance_documents')
    .select('id, title, module, category')
    .eq('is_active', true)
    .order('title');

  const e = ents ?? [];
  const hasBoth = e.some((x: any) => x.scope === 'bundle_both');
  const hasCore = hasBoth || e.some((x: any) => x.scope === 'bundle_core');
  const hasSda = hasBoth || e.some((x: any) => x.scope === 'bundle_sda');
  const docIds = new Set<string>(
    e.filter((x: any) => x.scope === 'document' && x.document_id).map((x: any) => x.document_id),
  );

  return (docs ?? []).filter((d: any) => {
    if (docIds.has(d.id)) return true;
    if (hasBoth) return true;
    if (hasCore && (d.module === 'core' || d.module === 'both')) return true;
    if (hasSda && (d.module === 'sda' || d.module === 'both')) return true;
    return false;
  });
}
