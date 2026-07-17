-- Controlled read interface for the provider portal. The `ndis` schema is unexposed
-- to PostgREST (ADR-001), so this SECURITY DEFINER function (owned by the migration
-- role, which can read `ndis`) is the single curated entry point. service_role only —
-- the provider-portal edge function verifies the caller's JWT and passes the resolved
-- user id; a provider therefore sees ONLY the participants allocated to their provider.

BEGIN;

CREATE OR REPLACE FUNCTION public.ndis_provider_portal_data(_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public','ndis','pg_catalog'
AS $function$
DECLARE
  _pid uuid;
  _provider jsonb;
  _participants jsonb;
BEGIN
  IF _user_id IS NULL THEN RETURN NULL; END IF;

  -- Resolve the caller's provider (login → provider). No row → not a provider.
  SELECT pu.provider_id INTO _pid
  FROM ndis.provider_users pu
  WHERE pu.user_id = _user_id
  LIMIT 1;

  IF _pid IS NULL THEN RETURN NULL; END IF;

  SELECT jsonb_build_object(
    'id', p.id, 'entity_name', p.entity_name, 'abn', p.abn,
    'supplier_type', p.supplier_type, 'status', p.status)
  INTO _provider
  FROM ndis.providers p
  WHERE p.id = _pid;

  -- Only the provider's ACTIVE allocations, joined to the participant (public.clients).
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'allocation_id', a.id,
      'participant_id', c.id,
      'name', c.name,
      'ndis_number', c.ndis_number,
      'plan_management_type', c.plan_management_type,
      'status', c.status,
      'suburb', c.city,
      'state', c.state,
      'allocated_at', a.allocated_at
    ) ORDER BY c.name), '[]'::jsonb)
  INTO _participants
  FROM ndis.provider_allocations a
  JOIN public.clients c ON c.id = a.participant_id
  WHERE a.provider_id = _pid AND a.status = 'active';

  RETURN jsonb_build_object('provider', _provider, 'participants', _participants);
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.ndis_provider_portal_data(uuid) FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public.ndis_provider_portal_data(uuid) TO service_role;

COMMIT;
