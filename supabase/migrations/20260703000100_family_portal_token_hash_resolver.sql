-- SECURITY FIX (CSO #6 / P1-13): family_portal_user_from_token matched the
-- PLAINTEXT access_token and honored only is_active — ignoring the
-- access_token_hash / expires_at / revoked_at columns added in
-- 20260628000500_family_portal_token_hash. Because this resolver gates
-- family_portal_update_health_record (an anon-executable WRITE to
-- childcare_child_health_records / care notes), a leaked OR revoked OR expired
-- plaintext token could still authenticate children's-health writes.
--
-- This redefinition:
--   * compares the sha256 hash of the presented token (not plaintext),
--   * rejects revoked (revoked_at set) and expired (expires_at past) tokens,
--   * keeps a transitional plaintext arm (under the SAME expiry/revocation
--     guard) only while access_token is still populated and its hash is null,
--     per the staged rollout documented in 20260628000500. Drop that arm once
--     the plaintext access_token column is removed.
--
-- family-verify already issues tokens with access_token_hash set, and the hash
-- migration backfilled existing rows, so the hash arm covers all live tokens.

CREATE OR REPLACE FUNCTION public.family_portal_user_from_token(_token text)
RETURNS TABLE (
  user_id     uuid,
  tenant_id   uuid,
  client_id   uuid,
  guardian_id uuid
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
  SELECT fpu.id, fpu.tenant_id, fpu.client_id, fpu.guardian_id
  FROM public.family_portal_users fpu
  WHERE fpu.is_active = true
    AND fpu.revoked_at IS NULL
    AND (fpu.expires_at IS NULL OR fpu.expires_at > now())
    AND (
      fpu.access_token_hash = encode(digest(_token, 'sha256'), 'hex')
      OR (fpu.access_token_hash IS NULL AND fpu.access_token = _token)
    )
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION public.family_portal_user_from_token(text) FROM PUBLIC;
-- Pre-auth family-portal flow: the token itself is the credential (now properly
-- hash-matched + expiry/revocation-checked), so anon EXECUTE remains correct.
GRANT EXECUTE ON FUNCTION public.family_portal_user_from_token(text) TO anon, authenticated, service_role;
