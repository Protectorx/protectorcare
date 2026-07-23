-- Care Sentinel 2026-07-23: F3+M2 (mirror disengagement), M3 (provisioning backfill),
-- M4 (overnight hours), F4 (server-authoritative umbrella fee). CREATE OR REPLACE preserves
-- the existing REVOKE-from-authenticated ACL on the internal/trigger fns (no grant drift).

-- F3 + M2 — only deactivate the mirror when NO other active relationship (engagement or allocation)
-- still needs it; and on disengagement minimise residual PII (retain name for the subcontractor's
-- own historical service record, drop DOB / NDIS mask / disability).
CREATE OR REPLACE FUNCTION public.deactivate_mirror_client(_participant_id uuid, _own_tenant uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog'
AS $function$
DECLARE v_entity_id uuid; v_provider_id uuid; v_still_active boolean;
BEGIN
  IF _own_tenant IS NULL OR _participant_id IS NULL THEN RETURN; END IF;
  SELECT b.id, b.provider_id INTO v_entity_id, v_provider_id
    FROM public.business_entities b WHERE b.own_tenant_id = _own_tenant LIMIT 1;
  v_still_active :=
    EXISTS (SELECT 1 FROM public.participant_engagements pe
            WHERE pe.entity_id = v_entity_id AND pe.participant_id = _participant_id AND pe.status='active')
    OR (v_provider_id IS NOT NULL AND EXISTS (
         SELECT 1 FROM ndis.provider_allocations pa
         WHERE pa.provider_id = v_provider_id AND pa.participant_id = _participant_id AND pa.status='active'));
  IF v_still_active THEN RETURN; END IF;
  UPDATE public.clients
     SET status='inactive', deleted_at=now(),
         date_of_birth=NULL, ndis_number_mask=NULL, primary_disability=NULL, updated_at=now()
   WHERE tenant_id=_own_tenant AND source_participant_id=_participant_id AND deleted_at IS NULL;
END; $function$;

-- M3 — backfill mirror clients for relationships that were already active before the workspace
-- was provisioned (the triggers no-op while own_tenant_id was NULL; the one-time migration backfill
-- doesn't cover entities approved after it ran).
CREATE OR REPLACE FUNCTION public.provision_subcontractor_workspace(_entity_id uuid)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog'
AS $function$
DECLARE v_ent public.business_entities; v_new_tenant uuid; v_slug text; v_name text; m record;
BEGIN
  SELECT * INTO v_ent FROM public.business_entities WHERE id = _entity_id;
  IF v_ent.id IS NULL THEN RAISE EXCEPTION 'entity_not_found'; END IF;
  IF v_ent.own_tenant_id IS NOT NULL THEN RETURN v_ent.own_tenant_id; END IF;

  v_name := COALESCE(NULLIF(btrim(v_ent.trading_name), ''), v_ent.legal_name, 'Subcontractor');
  v_slug := left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || left(replace(gen_random_uuid()::text, '-', ''), 8);

  INSERT INTO public.tenants (name, slug, plan) VALUES (v_name, v_slug, 'professional')
  RETURNING id INTO v_new_tenant;

  UPDATE public.business_entities SET own_tenant_id = v_new_tenant, updated_at = now() WHERE id = _entity_id;

  INSERT INTO public.tenant_capabilities (tenant_id, capability, enabled, enabled_at)
  VALUES (v_new_tenant, 'care.ndis', true, now());

  INSERT INTO public.tenant_modules (tenant_id, module_id, is_enabled)
  VALUES (v_new_tenant, 'payroll', true)
  ON CONFLICT (tenant_id, module_id) DO UPDATE SET is_enabled = true;

  FOR m IN SELECT bem.user_id FROM public.business_entity_members bem
           WHERE bem.entity_id = _entity_id AND bem.active AND bem.role IN ('owner','admin')
  LOOP
    UPDATE public.profiles SET tenant_id = v_new_tenant, updated_at = now()
      WHERE id = m.user_id AND tenant_id IS NULL;
    INSERT INTO public.user_roles (user_id, role) VALUES (m.user_id, 'company_admin')
      ON CONFLICT (user_id, role) DO NOTHING;
  END LOOP;

  -- M3 backfill: mirror every already-active engagement + allocation into the new workspace.
  FOR m IN SELECT pe.participant_id FROM public.participant_engagements pe
           WHERE pe.entity_id = _entity_id AND pe.status = 'active'
  LOOP PERFORM public.ensure_mirror_client(m.participant_id, v_new_tenant); END LOOP;
  IF v_ent.provider_id IS NOT NULL THEN
    FOR m IN SELECT pa.participant_id FROM ndis.provider_allocations pa
             WHERE pa.provider_id = v_ent.provider_id AND pa.status = 'active'
    LOOP PERFORM public.ensure_mirror_client(m.participant_id, v_new_tenant); END LOOP;
  END IF;

  RETURN v_new_tenant;
END; $function$;

-- M4 — a shift crossing midnight (sleepover/active-night — exactly this feature's tier) yielded a
-- NEGATIVE interval from time-only subtraction. Add 24h when end < start.
CREATE OR REPLACE FUNCTION public.tg_stage_subcontractor_claim()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $function$
DECLARE v_mirror record; v_entity record; v_umbrella uuid;
BEGIN
  IF NEW.client_id IS NULL OR NEW.status <> 'completed' THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'completed' THEN RETURN NEW; END IF;

  SELECT source_participant_id INTO v_mirror FROM public.clients
    WHERE id = NEW.client_id AND source_participant_id IS NOT NULL;
  IF v_mirror.source_participant_id IS NULL THEN RETURN NEW; END IF;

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
         THEN round((extract(epoch FROM (NEW.end_time - NEW.start_time))/3600.0
                     + CASE WHEN NEW.end_time < NEW.start_time THEN 24 ELSE 0 END)::numeric, 2) END,
    COALESCE(NEW.service_type, NEW.ndis_support_item_number), NEW.notes)
  ON CONFLICT (shift_id) DO NOTHING;
  RETURN NEW;
END; $function$;

-- F4 — the umbrella fee is now SERVER-authoritative: the caller supplies the tier (a reviewer choice)
-- but the percent is recomputed from tenants.umbrella_fee_schedule + the participant's complexity,
-- never trusted from the client. Mirrors src/lib/umbrella-fee.ts (fractions; +2% complex levy).
CREATE OR REPLACE FUNCTION public.review_subcontractor_claim(_claim_id uuid, _decision text, _gross numeric DEFAULT NULL::numeric, _fee_pct numeric DEFAULT NULL::numeric, _fee_tier text DEFAULT NULL::text, _note text DEFAULT NULL::text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.subcontractor_shift_claims;
        v_tier text; v_sched jsonb; v_flat numeric; v_base numeric; v_complex boolean; v_frac numeric;
        v_gross numeric; v_fee_pct numeric; v_fee numeric; v_remit numeric; v_remit_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.subcontractor_shift_claims WHERE id = _claim_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'claim_not_found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) = r.tenant_id
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'not_authorised';
  END IF;
  IF r.status <> 'pending_review' THEN RAISE EXCEPTION 'already_reviewed'; END IF;

  IF _decision = 'authorize' THEN
    IF _gross IS NULL OR _gross <= 0 THEN RAISE EXCEPTION 'a positive gross claim amount is required'; END IF;
    v_gross := round(_gross, 2);
    v_tier := lower(COALESCE(_fee_tier, 'direct'));
    IF v_tier NOT IN ('direct','sil','sleepover','group','coordination') THEN v_tier := 'direct'; END IF;
    SELECT umbrella_fee_schedule, umbrella_fee_percent INTO v_sched, v_flat FROM public.tenants WHERE id = r.tenant_id;
    v_base := NULLIF(v_sched->>v_tier, '')::numeric;
    IF v_base IS NULL OR v_base <= 0 OR v_base >= 1 THEN
      v_base := CASE v_tier WHEN 'direct' THEN 0.17 WHEN 'coordination' THEN 0.15 ELSE 0.20 END;
      IF v_tier = 'direct' AND v_flat IS NOT NULL AND v_flat > 0 AND v_flat < 1 THEN v_base := v_flat; END IF;
    END IF;
    SELECT is_complex INTO v_complex FROM public.clients WHERE id = r.participant_id;
    v_frac := v_base + CASE WHEN v_complex THEN 0.02 ELSE 0 END;
    IF v_frac >= 1 THEN v_frac := 0.99; END IF;
    v_fee_pct := round(v_frac * 100, 2);
    v_fee := round(v_gross * v_frac, 2);
    v_remit := round(v_gross - v_fee, 2);
    INSERT INTO public.provider_remittances (tenant_id, provider_id, client_id, shift_id, gross_amount,
      platform_fee_pct, platform_fee_amount, remittance_amount, status, created_by, fee_tier)
    VALUES (r.tenant_id, r.provider_id, r.participant_id, r.shift_id, v_gross,
      v_fee_pct, v_fee, v_remit, 'pending', v_uid, v_tier)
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

  RETURN jsonb_build_object('status', _decision, 'remittance_id', v_remit_id, 'fee_pct', v_fee_pct, 'fee_tier', v_tier);
END; $function$;
