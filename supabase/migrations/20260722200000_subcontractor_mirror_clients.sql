-- Subcontractor operations foundation: mirror each ENGAGED participant as a client record inside the
-- subcontractor's OWN tenant. Once the participant is a client in their tenant, ALL existing
-- tenant-scoped care-ops modules work natively for the subcontractor — Client Management, the shift
-- calendar, rostering, attendance, completion, timesheets and SCHADS payroll (paying THEIR workers).
-- No cross-tenant RLS. The umbrella stays the source of truth for the real participant, budget and NDIS
-- claiming; delivered shifts reconcile back for claiming + the existing 85% remittance (next increment).
--
-- The mirror carries name + masked NDIS + DOB/location for rostering/identification only — NOT the
-- encrypted NDIS number (that stays umbrella-side; the umbrella claims). Auto-created when an engagement
-- / allocation goes active, soft-deleted (leaves the subcontractor's view) when it ends.

ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS source_participant_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS clients_mirror_uq
  ON public.clients (tenant_id, source_participant_id) WHERE source_participant_id IS NOT NULL;

-- Create/reactivate the mirror client for a participant in the subcontractor's own tenant.
CREATE OR REPLACE FUNCTION public.ensure_mirror_client(_participant_id uuid, _own_tenant uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_src record; v_id uuid;
BEGIN
  IF _own_tenant IS NULL OR _participant_id IS NULL THEN RETURN NULL; END IF;
  SELECT name, segment, ndis_number_mask, date_of_birth, city, state, primary_disability
    INTO v_src FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;

  INSERT INTO public.clients (tenant_id, name, segment, status, source_participant_id,
                              ndis_number_mask, date_of_birth, city, state, primary_disability)
  VALUES (_own_tenant, v_src.name, COALESCE(v_src.segment, 'ndis'), 'active', _participant_id,
          v_src.ndis_number_mask, v_src.date_of_birth, v_src.city, v_src.state, v_src.primary_disability)
  ON CONFLICT (tenant_id, source_participant_id) WHERE source_participant_id IS NOT NULL
  DO UPDATE SET status = 'active', name = EXCLUDED.name, ndis_number_mask = EXCLUDED.ndis_number_mask,
                date_of_birth = EXCLUDED.date_of_birth, city = EXCLUDED.city, state = EXCLUDED.state,
                deleted_at = NULL, updated_at = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.ensure_mirror_client(uuid, uuid) FROM public, anon, authenticated;

-- Soft-delete the mirror on disengagement — it leaves the subcontractor's Client Management; their own
-- historical shifts/payroll rows (which reference it) are retained.
CREATE OR REPLACE FUNCTION public.deactivate_mirror_client(_participant_id uuid, _own_tenant uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF _own_tenant IS NULL OR _participant_id IS NULL THEN RETURN; END IF;
  UPDATE public.clients SET status = 'inactive', deleted_at = now(), updated_at = now()
  WHERE tenant_id = _own_tenant AND source_participant_id = _participant_id AND deleted_at IS NULL;
END; $$;
REVOKE ALL ON FUNCTION public.deactivate_mirror_client(uuid, uuid) FROM public, anon, authenticated;

-- Keep mirrors in sync with the PM/SC engagement lifecycle.
CREATE OR REPLACE FUNCTION public.tg_sync_mirror_engagement()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_own uuid;
BEGIN
  SELECT own_tenant_id INTO v_own FROM public.business_entities WHERE id = COALESCE(NEW.entity_id, OLD.entity_id);
  IF (TG_OP = 'INSERT' OR TG_OP = 'UPDATE') AND NEW.status = 'active' THEN
    PERFORM public.ensure_mirror_client(NEW.participant_id, v_own);
  ELSIF TG_OP = 'UPDATE' AND NEW.status <> 'active' AND OLD.status = 'active' THEN
    PERFORM public.deactivate_mirror_client(NEW.participant_id, v_own);
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_sync_mirror_engagement() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS sync_mirror_engagement ON public.participant_engagements;
CREATE TRIGGER sync_mirror_engagement AFTER INSERT OR UPDATE ON public.participant_engagements
  FOR EACH ROW EXECUTE FUNCTION public.tg_sync_mirror_engagement();

-- Keep mirrors in sync with the provider allocation lifecycle.
CREATE OR REPLACE FUNCTION public.tg_sync_mirror_allocation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE v_own uuid;
BEGIN
  SELECT own_tenant_id INTO v_own FROM public.business_entities WHERE provider_id = COALESCE(NEW.provider_id, OLD.provider_id);
  IF (TG_OP = 'INSERT' OR TG_OP = 'UPDATE') AND NEW.status = 'active' THEN
    PERFORM public.ensure_mirror_client(NEW.participant_id, v_own);
  ELSIF TG_OP = 'UPDATE' AND NEW.status <> 'active' AND OLD.status = 'active' THEN
    PERFORM public.deactivate_mirror_client(NEW.participant_id, v_own);
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_sync_mirror_allocation() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS sync_mirror_allocation ON ndis.provider_allocations;
CREATE TRIGGER sync_mirror_allocation AFTER INSERT OR UPDATE ON ndis.provider_allocations
  FOR EACH ROW EXECUTE FUNCTION public.tg_sync_mirror_allocation();

-- Backfill mirrors for all currently-active engagements + allocations.
SELECT public.ensure_mirror_client(pe.participant_id, b.own_tenant_id)
FROM public.participant_engagements pe
JOIN public.business_entities b ON b.id = pe.entity_id
WHERE pe.status = 'active' AND b.own_tenant_id IS NOT NULL;

SELECT public.ensure_mirror_client(a.participant_id, b.own_tenant_id)
FROM ndis.provider_allocations a
JOIN public.business_entities b ON b.provider_id = a.provider_id
WHERE a.status = 'active' AND b.own_tenant_id IS NOT NULL;
