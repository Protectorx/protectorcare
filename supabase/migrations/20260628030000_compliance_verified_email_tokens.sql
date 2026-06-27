-- Compliance docs flow: verified-email tokens (OTP -> session) so that
-- compliance-doc-download and compliance-business-profile stop trusting a
-- body-supplied `email` as identity (CSO findings #1 and #2).
--
-- Mirrors the family-verify pattern already in the codebase:
--   * hashed secrets at rest (never store the plaintext code/token)
--   * active / revoked / expired checks on the session
--   * an IP-keyed attempts ledger for rate limiting
--
-- All three tables are written only by edge functions running with the
-- service role. There are deliberately NO anon/authenticated RLS policies:
-- default-deny keeps OTP hashes and session tokens unreadable from the client.

-- 1. One-time codes emailed to a buyer. Single-use, short TTL, hashed,
--    with a per-row failed-attempt lockout (5 tries / 15 min).
CREATE TABLE IF NOT EXISTS public.compliance_email_otps (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email           text NOT NULL,
  code_hash       text NOT NULL,
  expires_at      timestamptz NOT NULL,
  consumed_at     timestamptz,
  failed_attempts int NOT NULL DEFAULT 0,
  locked_until    timestamptz,
  ip_address      text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_compliance_email_otps_email
  ON public.compliance_email_otps (lower(email), created_at DESC);
ALTER TABLE public.compliance_email_otps ENABLE ROW LEVEL SECURITY;

-- 2. Session tokens issued after a code is verified. The plaintext token is
--    returned once to the caller; only its SHA-256 hash is stored.
CREATE TABLE IF NOT EXISTS public.compliance_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  token_hash    text NOT NULL UNIQUE,
  is_active     boolean NOT NULL DEFAULT true,
  revoked_at    timestamptz,
  expires_at    timestamptz NOT NULL,
  ip_address    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_used_at  timestamptz
);
CREATE INDEX IF NOT EXISTS idx_compliance_sessions_token_hash
  ON public.compliance_sessions (token_hash);
ALTER TABLE public.compliance_sessions ENABLE ROW LEVEL SECURITY;

-- 3. IP-keyed attempts ledger for rate limiting OTP issuance, OTP verify,
--    and downloads (mirrors public.family_verification_attempts).
CREATE TABLE IF NOT EXISTS public.compliance_access_attempts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ip_address   text NOT NULL,
  action       text NOT NULL,            -- 'otp_request' | 'otp_verify' | 'download'
  email        text,
  success      boolean NOT NULL DEFAULT false,
  attempted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_compliance_access_attempts_ip_action
  ON public.compliance_access_attempts (ip_address, action, attempted_at DESC);
ALTER TABLE public.compliance_access_attempts ENABLE ROW LEVEL SECURITY;

-- Optional housekeeping: callers can prune expired rows. Kept as a comment so
-- this migration stays side-effect-free; wire to pg_cron if desired.
-- DELETE FROM public.compliance_email_otps        WHERE expires_at < now() - interval '1 day';
-- DELETE FROM public.compliance_sessions          WHERE expires_at < now() - interval '7 days';
-- DELETE FROM public.compliance_access_attempts   WHERE attempted_at < now() - interval '7 days';
