-- List a participant's ACTIVE subcontractors (PM/SC engagements + provider allocations) so the
-- participant (or umbrella staff) can pick one to disengage. Powers the participant portal's
-- "Your providers & coordinators" section and the staff engagements view.
--
-- Auth: no arg -> the caller's own client row (clients.user_id = auth.uid()); with _participant_id ->
-- the participant themselves or umbrella staff in the participant's tenant. entity_id is the
-- business_entities id (nullable for a provider allocation that has no business_entity backing it —
-- those are managed centrally by PRTCAS, not participant-disengageable).
CREATE OR REPLACE FUNCTION public.list_participant_subcontractors(_participant_id uuid DEFAULT NULL)
RETURNS TABLE(entity_id uuid, source text, name text, kind text, since timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_pid uuid; v_client public.clients;
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;

  IF _participant_id IS NULL THEN
    SELECT id INTO v_pid FROM public.clients WHERE user_id = v_uid AND deleted_at IS NULL LIMIT 1;
  ELSE
    SELECT * INTO v_client FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
    IF v_client.id IS NULL THEN RETURN; END IF;
    IF NOT (v_client.user_id = v_uid
            OR (public.get_user_tenant_id(v_uid) = v_client.tenant_id
                AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)))) THEN
      RETURN;
    END IF;
    v_pid := _participant_id;
  END IF;
  IF v_pid IS NULL THEN RETURN; END IF;

  RETURN QUERY
  SELECT b.id, 'engagement'::text, COALESCE(b.trading_name, b.legal_name), pe.service_kind::text, pe.chosen_at
  FROM public.participant_engagements pe
  JOIN public.business_entities b ON b.id = pe.entity_id
  WHERE pe.participant_id = v_pid AND pe.status = 'active'
  UNION ALL
  SELECT b.id, 'allocation'::text, COALESCE(b.trading_name, b.legal_name, p.entity_name), 'provider'::text, a.allocated_at
  FROM ndis.provider_allocations a
  JOIN ndis.providers p ON p.id = a.provider_id
  LEFT JOIN public.business_entities b ON b.provider_id = a.provider_id
  WHERE a.participant_id = v_pid AND a.status = 'active';
END; $$;
REVOKE ALL ON FUNCTION public.list_participant_subcontractors(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_participant_subcontractors(uuid) TO authenticated;
