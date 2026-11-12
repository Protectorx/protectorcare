CREATE OR REPLACE FUNCTION public.decrypt_ndis_claim_ndis(_claim_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); r record;
BEGIN
  IF NOT (public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role) OR public.has_role(v_uid,'manager'::app_role)) THEN
    RETURN NULL;
  END IF;
  SELECT tenant_id, ndis_number_enc INTO r FROM public.ndis_claims WHERE id = _claim_id;
  IF NOT FOUND OR v_tenant IS NULL OR r.tenant_id IS DISTINCT FROM v_tenant THEN RETURN NULL; END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_tenant, v_uid, 'ndis_claim_ndis_decrypt', 'ndis_claims', jsonb_build_object('claim_id', _claim_id));
  RETURN CASE WHEN r.ndis_number_enc IS NOT NULL THEN pgp_sym_decrypt(r.ndis_number_enc, public._pii_key()) END;
END; $function$

