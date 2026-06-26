-- ─────────────────────────────────────────────────────────────────────
-- Family portal: hash access tokens at rest, add expiry + revocation
-- ─────────────────────────────────────────────────────────────────────
-- Today `family_portal_users.access_token` is a UUID stored plaintext,
-- with no expiry and no revocation. A row leak (e.g. a backup
-- extracted by a contractor or an accidental log line) hands the
-- attacker a permanent bearer credential to NDIS participant care
-- notes and shift PHI.
--
-- This migration:
--   1. Adds access_token_hash (sha256 hex, 64 chars), expires_at,
--      revoked_at, last_used_at.
--   2. Backfills hashes from any existing plaintext rows.
--   3. Backfills a default 365-day expiry on existing rows so nothing
--      breaks immediately for a current portal user. Going forward,
--      family-verify will issue 90-day tokens.
--   4. Indexes the hash column so look-ups stay fast.
--
-- The plaintext `access_token` column is RETAINED for one release so
-- the rollout can be staged (family-portal-data + family-portal-feedback
-- look at hash first, then plaintext during the transition). A
-- subsequent migration should DROP that column once those functions
-- are confirmed living on the hash.
-- ─────────────────────────────────────────────────────────────────────

ALTER TABLE public.family_portal_users
  ADD COLUMN IF NOT EXISTS access_token_hash text,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS revoked_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_used_at timestamptz;

COMMENT ON COLUMN public.family_portal_users.access_token_hash IS
  'sha256 hex of the issued bearer token. Plaintext is shown to the user once at issuance and never persisted.';
COMMENT ON COLUMN public.family_portal_users.expires_at IS
  'Token validity expiry. Reader functions must compare with now() and reject if past.';
COMMENT ON COLUMN public.family_portal_users.revoked_at IS
  'Set non-null to immediately invalidate a token without deleting the row (preserves audit history).';
COMMENT ON COLUMN public.family_portal_users.last_used_at IS
  'Updated by reader functions on every successful lookup. Lets us detect abandoned tokens to prune.';

-- Backfill existing plaintext tokens into the hash column. Uses
-- pgcrypto's digest(); enable_pgcrypto migration already loaded.
UPDATE public.family_portal_users
SET access_token_hash = encode(digest(access_token, 'sha256'), 'hex')
WHERE access_token IS NOT NULL
  AND access_token_hash IS NULL;

-- Default expiry for any existing user so they don't lose access at
-- the moment of this migration. New issuances use a tighter window.
UPDATE public.family_portal_users
SET expires_at = COALESCE(expires_at, now() + interval '365 days');

CREATE INDEX IF NOT EXISTS idx_family_portal_users_token_hash
  ON public.family_portal_users (access_token_hash)
  WHERE access_token_hash IS NOT NULL;
