-- Reconciliation: a subcontractor's completed shift (their tenant, against a mirror client) is STAGED
-- for PRTCAS review. PRTCAS reviews + authorises, which creates the provider remittance at gross minus
-- the tiered umbrella fee (PRTCAS is the registered provider of record; it claims NDIS and remits the
-- subcontractor's share). Staged (not auto-claimed) — fits the authorization_status / "unauthorized-
-- subcontractor-wears-cost" model. Applies to PROVIDER subcontractors (they deliver support shifts);
-- PM/SC don't deliver claimable shifts.

CREATE TABLE IF NOT EXISTS public.subcontractor_shift_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,                 -- umbrella (the real participant's tenant)
  participant_id uuid NOT NULL,            -- the real umbrella participant
  entity_id uuid NOT NULL,                 -- the subcontractor business entity
  provider_id uuid NOT NULL,               -- ndis.providers id (delivery provider)
  shift_id uuid NOT NULL UNIQUE,           -- the subcontractor's completed shift (their tenant)
  subcontractor_tenant_id uuid NOT NULL,
  mirror_client_id uuid NOT NULL,
  shift_date date,
  hours numeric,
  service_type text,
  notes text,
  status text NOT NULL DEFAULT 'pending_review',  -- pending_review | authorized | rejected
  review_note text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  remittance_id uuid,                      -- the provider_remittances row created on authorise
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ssc_tenant_status_idx ON public.subcontractor_shift_claims (tenant_id, status);

ALTER TABLE public.subcontractor_shift_claims ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ssc_staff_all ON public.subcontractor_shift_claims;
CREATE POLICY ssc_staff_all ON public.subcontractor_shift_claims FOR ALL
USING (tenant_id = public.get_user_tenant_id(auth.uid())
  AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
  AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));

-- Stage a claim when a subcontractor's shift against a mirror client is completed.
CREATE OR REPLACE FUNCTION public.tg_stage_subcontractor_claim()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_mirror record; v_entity record; v_umbrella uuid;
BEGIN
  IF NEW.client_id IS NULL OR NEW.status <> 'completed' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'completed' THEN RETURN NEW; END IF;

  SELECT source_participant_id INTO v_mirror FROM public.clients
    WHERE id = NEW.client_id AND source_participant_id IS NOT NULL;
  IF v_mirror.source_participant_id IS NULL THEN RETURN NEW; END IF;  -- native shift, not a mirror

  SELECT b.id AS entity_id, b.provider_id INTO v_entity
    FROM public.business_entities b WHERE b.own_tenant_id = NEW.tenant_id LIMIT 1;
  IF v_entity.entity_id IS NULL OR v_entity.provider_id IS NULL THEN RETURN NEW; END IF;

  SELECT tenant_id INTO v_umbrella FROM public.clients WHERE id = v_mirror.source_participant_id;
  IF v_umbrella IS NULL THEN RETURN NEW; END IF;

  INSERT INTO public.subcontractor_shift_claims (
    tenant_id, participant_id, entity_id, provider_id, shift_id, subcontractor_tenant_id,
    mirror_client_id, shift_date, hours, service_type, notes)
  VALUES (v_umbrella, v_mirror.source_participant_id, v_entity.entity_id, v_entity.provider_id, NEW.id, NEW.tenant_id,
    NEW.client_id, NEW.shift_date,
    CASE WHEN NEW.start_time IS NOT NULL AND NEW.end_time IS NOT NULL
         THEN round(extract(epoch FROM (NEW.end_time - NEW.start_time))/3600.0, 2) END,
    COALESCE(NEW.service_type, NEW.ndis_support_item_number), NEW.notes)
  ON CONFLICT (shift_id) DO NOTHING;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_stage_subcontractor_claim() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS stage_subcontractor_claim ON public.client_shifts;
CREATE TRIGGER stage_subcontractor_claim AFTER INSERT OR UPDATE ON public.client_shifts
  FOR EACH ROW EXECUTE FUNCTION public.tg_stage_subcontractor_claim();

-- PRTCAS review: authorise (→ create the provider remittance at gross minus tiered fee) or reject.
-- Fee tier + percent are computed frontend-side via src/lib/umbrella-fee.ts and passed in; the fee
-- amount + remittance are (re)computed here from gross + fee_pct so the money math is server-authoritative.
CREATE OR REPLACE FUNCTION public.review_subcontractor_claim(
  _claim_id uuid, _decision text, _gross numeric DEFAULT NULL, _fee_pct numeric DEFAULT NULL,
  _fee_tier text DEFAULT NULL, _note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); r public.subcontractor_shift_claims; v_fee numeric; v_remit numeric; v_remit_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.subcontractor_shift_claims WHERE id = _claim_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'claim_not_found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) = r.tenant_id
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'not_authorised';
  END IF;
  IF r.status <> 'pending_review' THEN RAISE EXCEPTION 'already_reviewed'; END IF;

  IF _decision = 'authorize' THEN
    IF _gross IS NULL OR _gross <= 0 THEN RAISE EXCEPTION 'a positive gross claim amount is required'; END IF;
    IF _fee_pct IS NULL OR _fee_pct < 0 OR _fee_pct >= 100 THEN RAISE EXCEPTION 'a valid fee percent is required'; END IF;
    v_fee := round(_gross * _fee_pct / 100.0, 2);
    v_remit := round(_gross - v_fee, 2);
    INSERT INTO public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount,
      platform_fee_pct, platform_fee_amount, remittance_amount, status, created_by, fee_tier)
    VALUES (r.tenant_id, r.provider_id, r.participant_id, r.shift_id, _gross,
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
END; $$;
REVOKE ALL ON FUNCTION public.review_subcontractor_claim(uuid, text, numeric, numeric, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.review_subcontractor_claim(uuid, text, numeric, numeric, text, text) TO authenticated;

-- Subcontractor's own claims + resulting remittance status (cross-tenant → definer RPC scoped to their
-- active entity membership / provider-user link).
CREATE OR REPLACE FUNCTION public.get_my_subcontractor_claims()
RETURNS TABLE(id uuid, participant_name text, shift_date date, hours numeric, service_type text,
              status text, gross_amount numeric, remittance_amount numeric, remittance_status text, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT sc.id, cli.name, sc.shift_date, sc.hours, sc.service_type, sc.status,
         pr.gross_amount, pr.remittance_amount, pr.status, sc.created_at
  FROM public.subcontractor_shift_claims sc
  JOIN public.clients cli ON cli.id = sc.participant_id
  LEFT JOIN public.provider_remittances pr ON pr.id = sc.remittance_id
  WHERE
    EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = sc.entity_id AND m.user_id = v_uid AND m.active)
    OR EXISTS (SELECT 1 FROM ndis.provider_users pu WHERE pu.user_id = v_uid AND pu.provider_id = sc.provider_id)
    OR EXISTS (SELECT 1 FROM public.employees e WHERE e.user_id = v_uid AND e.is_active AND e.deleted_at IS NULL AND e.provider_id = sc.provider_id)
  ORDER BY sc.created_at DESC
  LIMIT 200;
END; $$;
REVOKE ALL ON FUNCTION public.get_my_subcontractor_claims() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_my_subcontractor_claims() TO authenticated;
