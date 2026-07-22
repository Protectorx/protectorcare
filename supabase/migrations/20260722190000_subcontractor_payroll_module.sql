-- Subcontractors run their OWN business — enable the Payroll (SCHADS) premium add-on on their
-- workspace so they can pay their own workers. HR / Sales / CRM / Finance / Expenses / Timesheets /
-- Attendances / Planning are already in the professional set. canAccessPremium('professional') is true,
-- so enabling the premium payroll module just works (no plan bump). Provisioning enables it for new
-- subcontractors; the backfill enables it for existing ones.

CREATE OR REPLACE FUNCTION public.provision_subcontractor_workspace(_entity_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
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

  -- Operational premium add-ons a subcontractor runs for their own business.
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

  RETURN v_new_tenant;
END; $$;
REVOKE ALL ON FUNCTION public.provision_subcontractor_workspace(uuid) FROM public, anon, authenticated;

-- Backfill: enable payroll for every existing subcontractor workspace.
INSERT INTO public.tenant_modules (tenant_id, module_id, is_enabled)
SELECT DISTINCT b.own_tenant_id, 'payroll', true
FROM public.business_entities b
WHERE b.own_tenant_id IS NOT NULL
ON CONFLICT (tenant_id, module_id) DO UPDATE SET is_enabled = true;
