-- Entity organisation self-service (PM / SC / provider business profile).
--
-- GAP: business_entities RLS is umbrella-tenant scoped —
--   be_tenant_read  : tenant_id = get_user_tenant_id(auth.uid())
--   be_admin_write  : same, plus company_admin/platform_admin
-- but an approved PM/SC/provider gets its OWN tenant (business_entities.own_tenant_id), so
-- get_user_tenant_id() for those users never equals the umbrella tenant the entity row lives in.
-- Net effect: an entity currently CANNOT read — let alone maintain — its own business record. The
-- portal only ever learns its own name incidentally, via the entity_name column of
-- get_entity_participants(). There is no organisation screen at all.
--
-- Fixed with two definer RPCs rather than by widening the RLS policy: widening it would have to
-- grant cross-tenant access to business_entities, which would expose OTHER entities' records
-- (including bank columns) to anyone whose tenant matched. The RPC keeps the blast radius to
-- "your own row, whitelisted columns".
--
-- WHAT IS EDITABLE, and why the split:
--   editable  — trading_name, contact_email, registered_address, phone-ish contact detail. Ordinary
--               business-maintenance fields; wrong values here just mean mail goes astray.
--   READ-ONLY — legal_name and abn (identity, verified at onboarding — changing them silently would
--               break the provider-register match that gates claiming), status / onboarding_status /
--               reviewed_* (PRTCAS governance), provider_id / own_tenant_id (wiring), and every bank
--               column (money; already has its own encrypted path via decrypt_entity_bank).
-- Changing legal identity is deliberately a conversation with PRTCAS, not a self-serve text field.

-- ---------------------------------------------------------------------------
-- Read: the caller's own entity profile(s).
-- ---------------------------------------------------------------------------
create or replace function public.get_my_entity_profile()
returns table(
  entity_id uuid,
  entity_type text,
  legal_name text,
  trading_name text,
  abn text,
  contact_email text,
  registered_address text,
  ndis_registration_id text,
  status text,
  onboarding_status text,
  member_role text,
  can_edit boolean,
  umbrella_tenant_name text,
  has_own_workspace boolean,
  active_participants integer,
  team_members integer,
  bank_details_on_file boolean
)
language sql
stable
security definer
set search_path to 'public'
as $function$
  SELECT b.id,
         b.entity_type,
         b.legal_name,
         b.trading_name,
         b.abn,
         b.contact_email,
         b.registered_address,
         b.ndis_registration_id,
         b.status::text,
         b.onboarding_status::text,
         m.role::text,
         (m.role IN ('owner','admin')) AS can_edit,
         t.name AS umbrella_tenant_name,
         (b.own_tenant_id IS NOT NULL) AS has_own_workspace,
         (SELECT count(*)::int FROM public.participant_engagements pe
           WHERE pe.entity_id = b.id AND pe.status = 'active') AS active_participants,
         (SELECT count(*)::int FROM public.business_entity_members mm
           WHERE mm.entity_id = b.id AND mm.active) AS team_members,
         -- Presence only. The value itself never leaves the server here.
         (b.bank_account_number_enc IS NOT NULL OR NULLIF(btrim(COALESCE(b.bank_account_number,'')),'') IS NOT NULL) AS bank_details_on_file
  FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id
  LEFT JOIN public.tenants t ON t.id = b.tenant_id
  WHERE m.user_id = auth.uid() AND m.active
  ORDER BY b.legal_name;
$function$;

comment on function public.get_my_entity_profile() is
  'An entity member reads their OWN business profile. Needed because business_entities RLS is umbrella-tenant scoped and approved entities operate from their own tenant. Whitelisted columns only — bank details are reported as a boolean, never returned.';

revoke all on function public.get_my_entity_profile() from public;
revoke all on function public.get_my_entity_profile() from anon;
grant execute on function public.get_my_entity_profile() to authenticated;

-- ---------------------------------------------------------------------------
-- Write: contact/business-maintenance fields only, owner/admin only.
-- ---------------------------------------------------------------------------
-- NULL means "leave unchanged" so the caller can PATCH one field. Empty string clears a value.
create or replace function public.update_my_entity_contact(
  _entity_id uuid,
  _trading_name text default null,
  _contact_email text default null,
  _registered_address text default null
)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE v_uid uuid := auth.uid(); v_old public.business_entities;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.business_entity_members m
    WHERE m.entity_id = _entity_id AND m.user_id = v_uid AND m.active AND m.role IN ('owner','admin')
  ) THEN
    RAISE EXCEPTION 'not authorised for this entity' USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT * INTO v_old FROM public.business_entities WHERE id = _entity_id;
  IF v_old.id IS NULL THEN RAISE EXCEPTION 'entity not found'; END IF;

  IF _contact_email IS NOT NULL AND btrim(_contact_email) <> ''
     AND position('@' in _contact_email) = 0 THEN
    RAISE EXCEPTION 'contact_email must be a valid email address';
  END IF;

  UPDATE public.business_entities
  SET trading_name       = CASE WHEN _trading_name IS NULL THEN trading_name ELSE NULLIF(btrim(_trading_name),'') END,
      contact_email      = CASE WHEN _contact_email IS NULL THEN contact_email ELSE NULLIF(btrim(_contact_email),'') END,
      registered_address = CASE WHEN _registered_address IS NULL THEN registered_address ELSE NULLIF(btrim(_registered_address),'') END,
      updated_at         = now()
  WHERE id = _entity_id;

  -- Business-detail changes are audit-relevant: they alter who PRTCAS corresponds with.
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, old_data, new_data)
  VALUES (v_old.tenant_id, v_uid, 'entity_contact_updated', 'business_entities',
          jsonb_build_object('trading_name', v_old.trading_name, 'contact_email', v_old.contact_email,
                             'registered_address', v_old.registered_address),
          jsonb_build_object('entity_id', _entity_id,
                             'trading_name', COALESCE(_trading_name, v_old.trading_name),
                             'contact_email', COALESCE(_contact_email, v_old.contact_email),
                             'registered_address', COALESCE(_registered_address, v_old.registered_address)));
END;
$function$;

comment on function public.update_my_entity_contact(uuid, text, text, text) is
  'Entity owner/admin updates their own contact/business-maintenance fields. Deliberately CANNOT touch legal_name, abn, status, onboarding_status, provider_id, own_tenant_id or bank columns — identity and governance changes go through PRTCAS. NULL argument = leave unchanged. Audit-logged.';

revoke all on function public.update_my_entity_contact(uuid, text, text, text) from public;
revoke all on function public.update_my_entity_contact(uuid, text, text, text) from anon;
grant execute on function public.update_my_entity_contact(uuid, text, text, text) to authenticated;
