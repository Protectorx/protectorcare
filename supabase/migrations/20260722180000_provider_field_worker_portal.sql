-- Make provider field-worker care logging usable in the UI: a field worker (active employee linked to
-- a provider) can now reach the provider portal and see their provider's allocated participants, so the
-- per-participant care log (log_participant_note / log_participant_shift) is reachable. Display/routing
-- only — the actual write authorization is _caller_delivery_entity (20260722170000).

-- get_my_entities: also surface the provider entity for its field workers, so the sidebar's "Engaged
-- participants" nav appears for them (routes providers → /provider-portal).
CREATE OR REPLACE FUNCTION public.get_my_entities()
RETURNS TABLE(entity_id uuid, entity_type text, legal_name text, trading_name text, status text, member_role text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $function$
  SELECT b.id, b.entity_type, b.legal_name, b.trading_name, b.status, m.role
  FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id
  WHERE m.user_id = auth.uid() AND m.active
  UNION
  SELECT b.id, b.entity_type, b.legal_name, b.trading_name, b.status, 'field_worker'::text
  FROM public.employees e
  JOIN public.business_entities b ON b.provider_id = e.provider_id
  WHERE e.user_id = auth.uid() AND e.is_active AND e.deleted_at IS NULL AND e.provider_id IS NOT NULL;
$function$;

-- Provider portal data: resolve the provider by the owner's provider_users mapping OR the caller's
-- active employee link, so field workers see the same allocated-participant list (masked NDIS).
CREATE OR REPLACE FUNCTION public.ndis_provider_portal_data(_user_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'ndis', 'pg_catalog' AS $function$
DECLARE _pid uuid; _provider jsonb; _participants jsonb;
BEGIN
  IF _user_id IS NULL THEN RETURN NULL; END IF;

  SELECT provider_id INTO _pid FROM (
    SELECT pu.provider_id FROM ndis.provider_users pu WHERE pu.user_id = _user_id
    UNION
    SELECT e.provider_id FROM public.employees e
      WHERE e.user_id = _user_id AND e.is_active AND e.deleted_at IS NULL AND e.provider_id IS NOT NULL
  ) x
  LIMIT 1;
  IF _pid IS NULL THEN RETURN NULL; END IF;

  SELECT jsonb_build_object('id', p.id, 'entity_name', p.entity_name, 'abn', p.abn,
    'supplier_type', p.supplier_type, 'status', p.status)
  INTO _provider FROM ndis.providers p WHERE p.id = _pid;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'allocation_id', a.id, 'participant_id', c.id, 'name', c.name,
      'ndis_number', c.ndis_number_mask, 'plan_management_type', c.plan_management_type,
      'status', c.status, 'suburb', c.city, 'state', c.state, 'allocated_at', a.allocated_at
    ) ORDER BY c.name), '[]'::jsonb)
  INTO _participants
  FROM ndis.provider_allocations a JOIN public.clients c ON c.id = a.participant_id
  WHERE a.provider_id = _pid AND a.status = 'active';

  RETURN jsonb_build_object('provider', _provider, 'participants', _participants);
END;
$function$;
