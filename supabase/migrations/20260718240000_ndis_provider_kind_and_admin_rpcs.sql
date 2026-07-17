-- v4 refinement + provider-admin write path.
-- 1. ndis.providers.kind discriminator {subcontractor, marketplace, external} so v4's
--    ndis_subcontractors / ndis_providers are one table (don't split prematurely).
-- 2. Service-role-only admin RPCs for the PRTCAS allocation UI (the ndis schema is
--    unexposed to PostgREST; the ndis-admin edge function calls these after gating
--    the caller to platform_admin).

BEGIN;

DO $$ BEGIN CREATE TYPE ndis.provider_kind AS ENUM ('subcontractor','marketplace','external');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE ndis.providers
  ADD COLUMN IF NOT EXISTS kind ndis.provider_kind NOT NULL DEFAULT 'subcontractor';

-- ── overview (providers + linked users + active allocations) ─────────────────
CREATE OR REPLACE FUNCTION public.ndis_admin_overview()
 RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog'
AS $function$
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'id', p.id, 'entity_name', p.entity_name, 'abn', p.abn, 'kind', p.kind,
    'supplier_type', p.supplier_type, 'status', p.status,
    'users', (SELECT COALESCE(jsonb_agg(u.email ORDER BY u.email), '[]'::jsonb)
              FROM ndis.provider_users pu JOIN auth.users u ON u.id = pu.user_id
              WHERE pu.provider_id = p.id),
    'allocations', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                        'allocation_id', a.id, 'participant_id', c.id, 'name', c.name) ORDER BY c.name), '[]'::jsonb)
                    FROM ndis.provider_allocations a JOIN public.clients c ON c.id = a.participant_id
                    WHERE a.provider_id = p.id AND a.status = 'active')
  ) ORDER BY p.entity_name), '[]'::jsonb)
  FROM ndis.providers p;
$function$;

-- ── create provider ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ndis_admin_create_provider(
  _entity_name text, _abn text, _kind ndis.provider_kind, _supplier_type ndis.provider_supplier_type)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog'
AS $function$
DECLARE _id uuid;
BEGIN
  INSERT INTO ndis.providers (entity_name, abn, kind, supplier_type, status)
  VALUES (_entity_name, NULLIF(_abn,''), _kind, _supplier_type, 'active')
  RETURNING id INTO _id;
  RETURN _id;
END;
$function$;

-- ── link an auth user (by email) to a provider ───────────────────────────────
CREATE OR REPLACE FUNCTION public.ndis_admin_link_user(_provider_id uuid, _email text)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog'
AS $function$
DECLARE _uid uuid;
BEGIN
  SELECT id INTO _uid FROM auth.users WHERE lower(email) = lower(trim(_email)) LIMIT 1;
  IF _uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_user_with_that_email');
  END IF;
  INSERT INTO ndis.provider_users (user_id, provider_id, role)
  VALUES (_uid, _provider_id, 'provider_admin')
  ON CONFLICT (user_id, provider_id) DO NOTHING;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- ── allocate a participant (public.clients) to a provider ────────────────────
CREATE OR REPLACE FUNCTION public.ndis_admin_allocate(_provider_id uuid, _participant_id uuid, _by uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog'
AS $function$
BEGIN
  INSERT INTO ndis.provider_allocations (provider_id, participant_id, allocated_by, status)
  VALUES (_provider_id, _participant_id, _by, 'active')
  ON CONFLICT (provider_id, participant_id) WHERE (status = 'active') DO NOTHING;
  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- ── end an allocation ────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ndis_admin_end_allocation(_allocation_id uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog'
AS $function$
BEGIN
  UPDATE ndis.provider_allocations
     SET status = 'ended', ended_at = now()
   WHERE id = _allocation_id AND status = 'active';
  RETURN jsonb_build_object('ok', true);
END;
$function$;

-- Service-role only (called by the ndis-admin edge function after a platform_admin gate).
DO $$
DECLARE fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.ndis_admin_overview()',
    'public.ndis_admin_create_provider(text, text, ndis.provider_kind, ndis.provider_supplier_type)',
    'public.ndis_admin_link_user(uuid, text)',
    'public.ndis_admin_allocate(uuid, uuid, uuid)',
    'public.ndis_admin_end_allocation(uuid)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', fn);
  END LOOP;
END $$;

COMMIT;
