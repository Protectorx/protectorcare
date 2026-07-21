-- Clients-PII cutover, phase A (non-destructive): add the read seams that let every current reader
-- of the plaintext clients.ndis_number / aged_care_number resolve the value from the encrypted column
-- instead. Nothing here nulls plaintext — that is phase B (20260722040000), applied only after all
-- readers are migrated + claiming is verified. See docs/PII_CUTOVER_RUNBOOK.md.
--
-- Three seams by caller type:
--   * authenticated staff        -> existing public.decrypt_client_pii(uuid)  (gated + audit-logged)
--   * service-role edge fns      -> svc_client_pii(uuid) + match_clients_by_pii(text,text)  (server-only)
--   * staff dedup (care-plan)    -> resolve_client_by_ndis(text)              (gated, tenant-scoped, no PII leaves)

-- 1. Service-role single-client decrypt — for print-document (official PDF/HTML docs). Reachable ONLY by
--    the service_role key from server-side edge functions; never granted to anon/authenticated/public.
CREATE OR REPLACE FUNCTION public.svc_client_pii(_client_id uuid)
RETURNS TABLE(ndis_number text, aged_care_number text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE k text := public._pii_key();
BEGIN
  RETURN QUERY
  SELECT
    CASE WHEN c.ndis_number_enc IS NOT NULL THEN pgp_sym_decrypt(c.ndis_number_enc, k)
         ELSE c.ndis_number END,
    CASE WHEN c.aged_care_number_enc IS NOT NULL THEN pgp_sym_decrypt(c.aged_care_number_enc, k)
         ELSE c.aged_care_number END
  FROM public.clients c
  WHERE c.id = _client_id;
END; $$;
REVOKE ALL ON FUNCTION public.svc_client_pii(uuid) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.svc_client_pii(uuid) TO service_role;

-- 2. Service-role ciphertext search — for family-verify, which matches an incoming NDIS/Aged-Care number
--    against active clients. Equality on ciphertext is impossible, so decrypt-and-scan (small n; the
--    endpoint is IP-rate-limited to 5/hr upstream). AND semantics preserved from the original chained
--    .eq() query: when both numbers are supplied, both must match.
CREATE OR REPLACE FUNCTION public.match_clients_by_pii(_ndis text, _aged text)
RETURNS TABLE(id uuid, name text, date_of_birth date, address text, tenant_id uuid, segment text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE k text := public._pii_key();
BEGIN
  IF _ndis IS NULL AND _aged IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT c.id, c.name, c.date_of_birth, c.address, c.tenant_id, c.segment
  FROM public.clients c
  WHERE c.status = 'active' AND c.deleted_at IS NULL
    AND (_ndis IS NULL OR (c.ndis_number_enc IS NOT NULL AND pgp_sym_decrypt(c.ndis_number_enc, k) = _ndis))
    AND (_aged IS NULL OR (c.aged_care_number_enc IS NOT NULL AND pgp_sym_decrypt(c.aged_care_number_enc, k) = _aged));
END; $$;
REVOKE ALL ON FUNCTION public.match_clients_by_pii(text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.match_clients_by_pii(text, text) TO service_role;

-- 3. Staff dedup resolver — for CarePlanUpload auto-matching an uploaded plan to an existing client by
--    exact NDIS number. Returns only the client_id (no PII leaves the DB), gated to staff + caller's
--    tenant, so it can't be used to enumerate other tenants' participants.
CREATE OR REPLACE FUNCTION public.resolve_client_by_ndis(_ndis text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  k text;
  v_id uuid;
BEGIN
  IF _ndis IS NULL OR btrim(_ndis) = '' THEN RETURN NULL; END IF;
  IF v_tenant IS NULL THEN RETURN NULL; END IF;
  IF NOT (public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)
          OR public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'employee'::app_role)) THEN
    RETURN NULL;
  END IF;
  k := public._pii_key();
  SELECT c.id INTO v_id
  FROM public.clients c
  WHERE c.tenant_id = v_tenant AND c.deleted_at IS NULL
    AND c.ndis_number_enc IS NOT NULL
    AND pgp_sym_decrypt(c.ndis_number_enc, k) = btrim(_ndis)
  LIMIT 1;
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.resolve_client_by_ndis(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resolve_client_by_ndis(text) TO authenticated;
