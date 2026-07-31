-- Link business_entities providers into the ndis.providers / ndis.provider_users layer so the
-- Provider Portal (ndis_provider_portal_data) resolves them and the allocation/remittance workflows
-- operate. (care-sentinel 2026-07-31, operator decision: subcontractor providers ARE ndis providers.)
--
-- BACKGROUND: record_onboarding_review already does this inline when a provider entity is APPROVED
-- (create ndis.providers -> set business_entities.provider_id -> insert ndis.provider_users). But a
-- provider provisioned by any OTHER path (direct seed, or provision_subcontractor_workspace called
-- without going through the review) never got linked, so /provider-portal showed "No provider access".
-- This makes the linkage a reusable idempotent function, calls it from provision_subcontractor_workspace
-- (the funnel every provisioning path hits), and backfills providers already stuck without a link.

-- 1) Reusable, idempotent linker. Provider entities only. Safe to call repeatedly.
CREATE OR REPLACE FUNCTION public.ensure_provider_link(_entity_id uuid)
RETURNS uuid                                   -- the ndis.providers.id (null if not a provider entity)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
DECLARE v_type text; v_pid uuid; v_name text; v_abn text;
BEGIN
  SELECT entity_type, provider_id, legal_name, abn
    INTO v_type, v_pid, v_name, v_abn
    FROM public.business_entities WHERE id = _entity_id;
  IF v_type IS NULL THEN RETURN NULL; END IF;          -- entity not found
  IF v_type <> 'provider' THEN RETURN NULL; END IF;    -- only provider entities get an ndis.providers row

  -- Create the ndis.providers record once, then pin it on the business entity.
  IF v_pid IS NULL THEN
    INSERT INTO ndis.providers (entity_name, abn, supplier_type, kind, status)
    VALUES (v_name, NULLIF(v_abn, ''), 'organisation', 'subcontractor', 'active')
    RETURNING id INTO v_pid;
    UPDATE public.business_entities SET provider_id = v_pid, updated_at = now() WHERE id = _entity_id;
  END IF;

  -- Link owner/admin members as provider users (idempotent via the unique (user_id, provider_id)).
  INSERT INTO ndis.provider_users (user_id, provider_id, role)
  SELECT m.user_id, v_pid, 'owner'
  FROM public.business_entity_members m
  WHERE m.entity_id = _entity_id AND m.active AND m.role IN ('owner','admin')
    AND NOT EXISTS (
      SELECT 1 FROM ndis.provider_users pu
      WHERE pu.user_id = m.user_id AND pu.provider_id = v_pid
    );

  RETURN v_pid;
END;
$function$;

-- Internal helper only (touches the triple-locked ndis schema). Callable by definer callers +
-- service_role; never anon/authenticated, so it stays off the anon-definer CI gate surface.
REVOKE ALL ON FUNCTION public.ensure_provider_link(uuid) FROM PUBLIC, anon, authenticated;

-- 2) Wire it into the provisioning funnel so no path can leave a provider unlinked. Idempotent, so
--    the inline link in record_onboarding_review (which runs BEFORE this) is not double-applied.
CREATE OR REPLACE FUNCTION public.provision_subcontractor_workspace(_entity_id uuid)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
DECLARE v_ent public.business_entities; v_new_tenant uuid; v_slug text; v_name text; m record;
BEGIN
  SELECT * INTO v_ent FROM public.business_entities WHERE id = _entity_id;
  IF v_ent.id IS NULL THEN RAISE EXCEPTION 'entity_not_found'; END IF;

  -- Ensure the NDIS provider link for provider entities (idempotent, covers every provisioning path,
  -- including re-runs on an already-provisioned provider that was seeded without a link).
  PERFORM public.ensure_provider_link(_entity_id);
  SELECT provider_id INTO v_ent.provider_id FROM public.business_entities WHERE id = _entity_id;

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
END;
$function$;

-- 3) Backfill: link every already-active provider entity that was provisioned without an ndis link.
SELECT public.ensure_provider_link(id)
FROM public.business_entities
WHERE entity_type = 'provider' AND status = 'active' AND provider_id IS NULL;
