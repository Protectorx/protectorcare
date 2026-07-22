-- Let provider FIELD WORKERS (not just the owner) log care delivery. Extend the care-delivery
-- resolver so an active employee of a provider that is actively allocated to the participant resolves
-- to that provider's business_entity — enabling log_participant_note / log_participant_shift /
-- get_participant_care_log for the field workers who actually deliver the care.
--
-- Scope is deliberately narrow: this ONLY affects care delivery (the functions that call
-- _caller_delivery_entity). Family-request approval + PM invoice decisions use business_entity_members
-- directly and are NOT broadened — those stay with owners/members. A worker's access ends the moment
-- their provider's allocation ends (disengagement) or they're deactivated.

CREATE OR REPLACE FUNCTION public._caller_delivery_entity(_participant_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
  -- Owner/member of an entity actively engaged to the participant (PM/SC engagement or provider allocation).
  SELECT b.id
  FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id
  WHERE m.user_id = auth.uid() AND m.active
    AND ( EXISTS (SELECT 1 FROM public.participant_engagements pe
                  WHERE pe.entity_id = b.id AND pe.participant_id = _participant_id AND pe.status = 'active')
       OR (b.provider_id IS NOT NULL AND EXISTS (SELECT 1 FROM ndis.provider_allocations a
                  WHERE a.provider_id = b.provider_id AND a.participant_id = _participant_id AND a.status = 'active')) )
  UNION
  -- Provider field worker: an active employee of a provider that is actively allocated to the participant.
  SELECT b.id
  FROM public.employees e
  JOIN public.business_entities b ON b.provider_id = e.provider_id
  JOIN ndis.provider_allocations a ON a.provider_id = e.provider_id
  WHERE e.user_id = auth.uid() AND e.is_active AND e.deleted_at IS NULL AND e.provider_id IS NOT NULL
    AND a.participant_id = _participant_id AND a.status = 'active'
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public._caller_delivery_entity(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public._caller_delivery_entity(uuid) TO authenticated;
