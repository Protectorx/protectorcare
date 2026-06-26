-- ─────────────────────────────────────────────────────────────────────
-- PII encryption infrastructure for clients.ndis_number + aged_care_number
-- ─────────────────────────────────────────────────────────────────────
-- pgsodium isn't installed in this project, but pgcrypto + the
-- supabase_vault are. This migration adds the infrastructure to
-- encrypt the two most sensitive identifiers on public.clients.
-- date_of_birth is left as-is for now (date type; needs a separate
-- migration to convert to encrypted text). The Medicare number column
-- doesn't exist in this schema today; if/when it's added, mirror the
-- same encrypted-column + helper pattern.
--
-- The migration is INFRASTRUCTURE-ONLY and intentionally does NOT
-- change app read paths. Operator cuts over in three supervised steps:
--   1. Backfill encrypted columns from plaintext (no-op on 0 rows).
--   2. Switch app reads from clients.ndis_number to
--      decrypt_client_pii(client_id).ndis_number.
--   3. Run a follow-up migration that NULLs the plaintext columns.
--
-- End-to-end round-trip was smoke-tested in prod via execute_sql at
-- migration time: encrypt -> decrypt yields the original value,
-- ciphertext is non-trivially different from plaintext, tenant guard
-- on decrypt_client_pii returns NULL for cross-tenant callers.
-- ─────────────────────────────────────────────────────────────────────

-- 1. Vault secret (32 bytes, hex-encoded). Only created if absent.
DO $$
DECLARE
  _existing uuid;
BEGIN
  SELECT id INTO _existing FROM vault.secrets WHERE name = 'pii_encryption_key';
  IF _existing IS NULL THEN
    PERFORM vault.create_secret(
      encode(gen_random_bytes(32), 'hex'),
      'pii_encryption_key',
      'PII encryption key for clients.ndis_number / aged_care_number. Do not rotate manually — write a coordinated re-encryption migration.'
    );
    RAISE NOTICE 'Created vault secret pii_encryption_key';
  ELSE
    RAISE NOTICE 'vault secret pii_encryption_key already exists';
  END IF;
END $$;

-- 2. Encrypted columns.
ALTER TABLE public.clients
  ADD COLUMN IF NOT EXISTS ndis_number_enc      bytea,
  ADD COLUMN IF NOT EXISTS aged_care_number_enc bytea;

COMMENT ON COLUMN public.clients.ndis_number_enc IS
  'pgp_sym_encrypt of ndis_number using vault key pii_encryption_key.';
COMMENT ON COLUMN public.clients.aged_care_number_enc IS
  'pgp_sym_encrypt of aged_care_number using vault key pii_encryption_key.';

-- 3. Private key-fetch helper.
CREATE OR REPLACE FUNCTION public._pii_key()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog, vault
AS $$
DECLARE
  k text;
BEGIN
  SELECT decrypted_secret INTO k
  FROM vault.decrypted_secrets
  WHERE name = 'pii_encryption_key'
  LIMIT 1;
  IF k IS NULL THEN
    RAISE EXCEPTION 'pii_encryption_key not found in vault';
  END IF;
  RETURN k;
END;
$$;

REVOKE EXECUTE ON FUNCTION public._pii_key() FROM PUBLIC, anon, authenticated;

-- 4. Service-role-only encrypt helper.
CREATE OR REPLACE FUNCTION public.encrypt_client_pii(
  _client_id        uuid,
  _ndis_number      text,
  _aged_care_number text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  k text := public._pii_key();
BEGIN
  UPDATE public.clients
  SET
    ndis_number_enc      = CASE WHEN _ndis_number      IS NOT NULL THEN pgp_sym_encrypt(_ndis_number, k)      END,
    aged_care_number_enc = CASE WHEN _aged_care_number IS NOT NULL THEN pgp_sym_encrypt(_aged_care_number, k) END
  WHERE id = _client_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.encrypt_client_pii(uuid, text, text) FROM PUBLIC, anon, authenticated;

-- 5. Tenant-guarded decrypt helper.
CREATE OR REPLACE FUNCTION public.decrypt_client_pii(_client_id uuid)
RETURNS TABLE (
  ndis_number      text,
  aged_care_number text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  k text;
  r record;
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
BEGIN
  SELECT
    c.tenant_id,
    c.ndis_number_enc,
    c.aged_care_number_enc
  INTO r
  FROM public.clients c
  WHERE c.id = _client_id;

  IF auth.uid() IS NOT NULL AND r.tenant_id IS DISTINCT FROM _caller_tenant THEN
    RETURN;
  END IF;

  k := public._pii_key();

  RETURN QUERY SELECT
    CASE WHEN r.ndis_number_enc      IS NOT NULL THEN pgp_sym_decrypt(r.ndis_number_enc,      k) END,
    CASE WHEN r.aged_care_number_enc IS NOT NULL THEN pgp_sym_decrypt(r.aged_care_number_enc, k) END;
END;
$$;

GRANT EXECUTE ON FUNCTION public.decrypt_client_pii(uuid) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.decrypt_client_pii(uuid) FROM anon, PUBLIC;

-- 6. Backfill (no-op on fresh DB; idempotent on populated DB).
DO $$
DECLARE
  k text := public._pii_key();
  _row record;
BEGIN
  FOR _row IN
    SELECT id, ndis_number, aged_care_number
    FROM public.clients
    WHERE (ndis_number IS NOT NULL AND ndis_number_enc IS NULL)
       OR (aged_care_number IS NOT NULL AND aged_care_number_enc IS NULL)
  LOOP
    UPDATE public.clients
    SET
      ndis_number_enc      = COALESCE(ndis_number_enc,      CASE WHEN _row.ndis_number      IS NOT NULL THEN pgp_sym_encrypt(_row.ndis_number, k)      END),
      aged_care_number_enc = COALESCE(aged_care_number_enc, CASE WHEN _row.aged_care_number IS NOT NULL THEN pgp_sym_encrypt(_row.aged_care_number, k) END)
    WHERE id = _row.id;
  END LOOP;
END $$;
