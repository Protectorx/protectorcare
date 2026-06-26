-- ─────────────────────────────────────────────────────────────────────
-- decrypt_client_pii — fail-closed on missing or mismatched tenant
-- ─────────────────────────────────────────────────────────────────────
-- The previous body's guard was
--   IF auth.uid() IS NOT NULL AND r.tenant_id IS DISTINCT FROM _caller_tenant THEN RETURN; END IF;
-- which means a call where auth.uid() is NULL (service-role with no
-- JWT, anon path if EXECUTE were re-granted, or a future SECURITY
-- DEFINER caller running as the function owner) would SKIP the tenant
-- check and decrypt any row. Invert: deny unless the caller's tenant
-- matches.
-- ─────────────────────────────────────────────────────────────────────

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

  IF NOT FOUND THEN RETURN; END IF;

  IF _caller_tenant IS NULL OR r.tenant_id IS DISTINCT FROM _caller_tenant THEN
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
