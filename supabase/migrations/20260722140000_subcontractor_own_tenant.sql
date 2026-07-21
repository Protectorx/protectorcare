-- Subcontractor access model, Phase 2a: mint an OWN tenant per subcontractor on approval, so each
-- approved provider/PM/SC gets the full business app (their own care ops, finance, HR, comms, AI, forms,
-- billing) — naturally isolated by tenant. Engaged participants are shared IN later (Phase 2b bridge).
--
-- business_entities.tenant_id stays the UMBRELLA (who owns the registration); own_tenant_id is the
-- subcontractor's own workspace. Provisioning is done ONLY from record_onboarding_review (staff
-- approval) — the atomic-onboard self-provision guard is unchanged, so a subcontractor still can't mint
-- a tenant for themselves. The tenants triggers (trg_tenant_plan_sync_modules / _set_cap / seed_rates)
-- seed modules + limits on insert; we add care.ndis capability and promote owner/admin members.

ALTER TABLE public.business_entities ADD COLUMN IF NOT EXISTS own_tenant_id uuid REFERENCES public.tenants(id);

CREATE OR REPLACE FUNCTION public.provision_subcontractor_workspace(_entity_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_ent public.business_entities; v_new_tenant uuid; v_slug text; v_name text; m record;
BEGIN
  SELECT * INTO v_ent FROM public.business_entities WHERE id = _entity_id;
  IF v_ent.id IS NULL THEN RAISE EXCEPTION 'entity_not_found'; END IF;
  IF v_ent.own_tenant_id IS NOT NULL THEN RETURN v_ent.own_tenant_id; END IF; -- idempotent

  v_name := COALESCE(NULLIF(btrim(v_ent.trading_name), ''), v_ent.legal_name, 'Subcontractor');
  v_slug := left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || left(replace(gen_random_uuid()::text, '-', ''), 8);

  -- Full-business tier. The tenant triggers seed the professional module set + limits + default rates.
  INSERT INTO public.tenants (name, slug, plan) VALUES (v_name, v_slug, 'professional')
  RETURNING id INTO v_new_tenant;

  UPDATE public.business_entities SET own_tenant_id = v_new_tenant, updated_at = now() WHERE id = _entity_id;

  -- Subcontractors operate NDIS under the umbrella.
  INSERT INTO public.tenant_capabilities (tenant_id, capability, enabled, enabled_at)
  VALUES (v_new_tenant, 'care.ndis', true, now());

  -- Promote owner/admin members into their own workspace as company_admin (full app). Regular workers
  -- are added as tenant employees via invite-entity-worker / the HR module, not here.
  FOR m IN SELECT bem.user_id FROM public.business_entity_members bem
           WHERE bem.entity_id = _entity_id AND bem.active AND bem.role IN ('owner','admin')
  LOOP
    UPDATE public.profiles SET tenant_id = v_new_tenant, updated_at = now()
      WHERE id = m.user_id AND tenant_id IS NULL;
    INSERT INTO public.user_roles (user_id, role) VALUES (m.user_id, 'company_admin')
      ON CONFLICT (user_id, role) DO NOTHING;
  END LOOP;

  RETURN v_new_tenant;
END; $$;
REVOKE ALL ON FUNCTION public.provision_subcontractor_workspace(uuid) FROM public, anon, authenticated;

-- Extend the approval to provision the workspace for every approved subcontractor (provider/PM/SC).
CREATE OR REPLACE FUNCTION public.record_onboarding_review(_entity_id uuid, _decision text, _notes text DEFAULT NULL::text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_type text; v_pid uuid; v_name text; v_abn text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _decision NOT IN ('approve','request_changes','reject') THEN RAISE EXCEPTION 'invalid decision'; END IF;
  SELECT tenant_id, entity_type, provider_id, legal_name, abn INTO v_tenant, v_type, v_pid, v_name, v_abn
    FROM public.business_entities WHERE id = _entity_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'entity not found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) = v_tenant
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  IF _decision IN ('request_changes','reject') AND COALESCE(length(btrim(_notes)),0) < 5 THEN
    RAISE EXCEPTION 'a note is required when requesting changes or rejecting';
  END IF;
  UPDATE public.business_entities SET
    onboarding_status = CASE _decision WHEN 'approve' THEN 'active' WHEN 'request_changes' THEN 'changes_requested' ELSE 'rejected' END,
    status            = CASE _decision WHEN 'approve' THEN 'active' WHEN 'reject' THEN 'suspended' ELSE status END,
    review_notes = _notes, reviewed_by = v_uid, reviewed_at = now(), updated_at = now()
  WHERE id = _entity_id;
  IF _decision = 'approve' AND v_type = 'provider' THEN
    IF v_pid IS NULL THEN
      INSERT INTO ndis.providers (entity_name, abn, supplier_type, kind, status)
      VALUES (v_name, v_abn, 'organisation', 'subcontractor', 'active') RETURNING id INTO v_pid;
      UPDATE public.business_entities SET provider_id = v_pid WHERE id = _entity_id;
    ELSE
      UPDATE ndis.providers SET status = 'active', updated_at = now() WHERE id = v_pid;
    END IF;
  END IF;
  -- Provision the subcontractor's OWN full-business workspace (idempotent).
  IF _decision = 'approve' THEN
    PERFORM public.provision_subcontractor_workspace(_entity_id);
  END IF;
  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
  SELECT v_tenant, m.user_id,
    CASE _decision WHEN 'approve' THEN 'Application approved' WHEN 'request_changes' THEN 'Changes requested' ELSE 'Application declined' END,
    CASE _decision
      WHEN 'approve' THEN 'Your ProtectorCare application is approved — your business workspace is ready. Sign in to manage your team, finances and operations.'
      WHEN 'request_changes' THEN COALESCE(_notes, 'Please review and update your application.')
      ELSE COALESCE(_notes, 'Your application was declined.') END,
    'onboarding_review', CASE _decision WHEN 'approve' THEN '/dashboard' ELSE '/entity' END
  FROM public.business_entity_members m WHERE m.entity_id = _entity_id AND m.active;
END; $function$;
