-- Care Sentinel 2026-07-23: harden the subcontractor delivery reconciliation path.
-- Fixes: B1 (dead review queue — PostgREST embed 400), H2 (double-remittance race),
-- F2 (pe_read leaks ended engagements to entity members), L2 (unrounded gross).

-- B1 — definer RPC feeding the PRTCAS review queue (replaces the cross-table PostgREST embed
-- that 400'd because subcontractor_shift_claims has no FKs). Umbrella-staff + tenant gated.
-- NOT anon-executable → no ANON_ALLOWLIST change required.
CREATE OR REPLACE FUNCTION public.get_subcontractor_review_claims()
RETURNS TABLE(id uuid, participant_id uuid, entity_id uuid, shift_date date, hours numeric,
              service_type text, status text, created_at timestamptz,
              participant_name text, is_complex boolean,
              entity_legal_name text, entity_trading_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
BEGIN
  IF v_uid IS NULL OR v_tenant IS NULL
     OR NOT (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role))
  THEN RETURN; END IF;
  RETURN QUERY
  SELECT c.id, c.participant_id, c.entity_id, c.shift_date, c.hours, c.service_type, c.status, c.created_at,
         cl.name, cl.is_complex, b.legal_name, b.trading_name
  FROM public.subcontractor_shift_claims c
  LEFT JOIN public.clients cl ON cl.id = c.participant_id
  LEFT JOIN public.business_entities b ON b.id = c.entity_id
  WHERE c.tenant_id = v_tenant AND c.status = 'pending_review'
  ORDER BY c.created_at;
END; $$;
REVOKE ALL ON FUNCTION public.get_subcontractor_review_claims() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_subcontractor_review_claims() TO authenticated;

-- H2 — DB backstop against a double remittance for the same delivered shift.
CREATE UNIQUE INDEX IF NOT EXISTS provider_remittances_shift_uidx
  ON public.provider_remittances (shift_id) WHERE shift_id IS NOT NULL;

-- H2 — serialize concurrent authorize calls on the same claim (FOR UPDATE) + L2 round gross.
CREATE OR REPLACE FUNCTION public.review_subcontractor_claim(_claim_id uuid, _decision text, _gross numeric DEFAULT NULL::numeric, _fee_pct numeric DEFAULT NULL::numeric, _fee_tier text DEFAULT NULL::text, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.subcontractor_shift_claims; v_gross numeric; v_fee numeric; v_remit numeric; v_remit_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  -- FOR UPDATE locks the claim so two concurrent authorises can't both pass the status guard.
  SELECT * INTO r FROM public.subcontractor_shift_claims WHERE id = _claim_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'claim_not_found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) = r.tenant_id
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'not_authorised';
  END IF;
  IF r.status <> 'pending_review' THEN RAISE EXCEPTION 'already_reviewed'; END IF;

  IF _decision = 'authorize' THEN
    IF _gross IS NULL OR _gross <= 0 THEN RAISE EXCEPTION 'a positive gross claim amount is required'; END IF;
    IF _fee_pct IS NULL OR _fee_pct < 0 OR _fee_pct >= 100 THEN RAISE EXCEPTION 'a valid fee percent is required'; END IF;
    v_gross := round(_gross, 2);
    v_fee := round(v_gross * _fee_pct / 100.0, 2);
    v_remit := round(v_gross - v_fee, 2);
    INSERT INTO public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount,
      platform_fee_pct, platform_fee_amount, remittance_amount, status, created_by, fee_tier)
    VALUES (r.tenant_id, r.provider_id, r.participant_id, r.shift_id, v_gross,
      _fee_pct, v_fee, v_remit, 'pending', v_uid, _fee_tier)
    RETURNING id INTO v_remit_id;
    UPDATE public.subcontractor_shift_claims
      SET status='authorized', review_note=_note, reviewed_by=v_uid, reviewed_at=now(), remittance_id=v_remit_id, updated_at=now()
      WHERE id=_claim_id;
  ELSIF _decision = 'reject' THEN
    UPDATE public.subcontractor_shift_claims
      SET status='rejected', review_note=_note, reviewed_by=v_uid, reviewed_at=now(), updated_at=now()
      WHERE id=_claim_id;
  ELSE
    RAISE EXCEPTION 'invalid decision';
  END IF;

  RETURN jsonb_build_object('status', _decision, 'remittance_id', v_remit_id);
END; $function$;

-- F2 — an entity member could read ENDED engagements via a direct table select (RPCs correctly
-- gate on active, the base policy did not). Add status='active' to the member arm; the umbrella
-- staff arm (tenant_id) keeps full history.
DROP POLICY IF EXISTS pe_read ON public.participant_engagements;
CREATE POLICY pe_read ON public.participant_engagements FOR SELECT TO authenticated
USING (
  tenant_id = public.get_user_tenant_id(auth.uid())
  OR EXISTS (
    SELECT 1 FROM public.business_entity_members m
    WHERE m.entity_id = participant_engagements.entity_id
      AND m.user_id = auth.uid() AND m.active
      AND participant_engagements.status = 'active'
  )
);
