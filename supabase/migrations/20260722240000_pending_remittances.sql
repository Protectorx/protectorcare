-- Awaiting-payment list for PRTCAS: authorised subcontractor remittances that haven't been paid yet.
-- Joins the participant + subcontractor name (via provider_id) for the review UI. Umbrella-staff-gated.
-- Pairs with mark_remittance_paid (existing) which flips status -> 'paid'.
CREATE OR REPLACE FUNCTION public.get_pending_remittances()
RETURNS TABLE(id uuid, participant_name text, subcontractor_name text,
              gross_amount numeric, platform_fee_pct numeric, platform_fee_amount numeric,
              remittance_amount numeric, fee_tier text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
BEGIN
  IF v_uid IS NULL OR v_tenant IS NULL
     OR NOT (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role))
  THEN RETURN; END IF;

  RETURN QUERY
  SELECT r.id, c.name, COALESCE(b.trading_name, b.legal_name, p.entity_name),
         r.gross_amount, r.platform_fee_pct, r.platform_fee_amount, r.remittance_amount, r.fee_tier, r.created_at
  FROM public.provider_remittances r
  LEFT JOIN public.clients c ON c.id = r.client_id
  LEFT JOIN ndis.providers p ON p.id = r.provider_id
  LEFT JOIN public.business_entities b ON b.provider_id = r.provider_id
  WHERE r.tenant_id = v_tenant AND r.status = 'pending'
  ORDER BY r.created_at;
END; $$;
REVOKE ALL ON FUNCTION public.get_pending_remittances() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_pending_remittances() TO authenticated;
