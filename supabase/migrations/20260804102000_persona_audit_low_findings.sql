-- Portal persona audit — LOW / cleanup batch (2026-08-04).
--
-- Three independent findings from the 8-persona UI-vs-intended-access audit, none of them
-- exploitable on their own, all of them wrong:
--   L1  plan managers can author clinical progress notes
--   L2  the provider portal's "Remittances" card can never populate
--   L3  the full NDIS provider directory is readable by every authenticated user

-- ---------------------------------------------------------------------------
-- L1 — a plan manager is not a care deliverer: no clinical notes.
-- ---------------------------------------------------------------------------
-- _caller_delivery_entity() resolves ANY entity the caller belongs to that has a live link to the
-- participant — an active participant_engagement (plan management OR support coordination) or an
-- active provider allocation. That is the right gate for READS (a PM legitimately sees the
-- participant they administer), and it is shared by get_entity_participants/_detail/_budget, so it
-- must not change here.
--
-- But log_participant_note() reuses it as a WRITE gate, which means a plan manager — whose role is
-- administering the participant's FUNDING, not delivering their supports — can write clinical
-- progress notes into the participant's care record in the provider's tenant. Support coordinators
-- (case notes) and providers (delivery notes) legitimately author care records; plan managers do
-- not. Narrow the check at the point of the clinical write only.
--
-- Safe to apply: 0 existing client_notes rows are attributed to a plan_management entity.
create or replace function public.log_participant_note(
  _participant_id uuid,
  _content text,
  _note_type text default 'progress'
)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
DECLARE v_uid uuid := auth.uid(); v_entity uuid; v_entity_type text; v_tenant uuid; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF COALESCE(length(btrim(_content)), 0) < 1 THEN RAISE EXCEPTION 'note content required'; END IF;
  v_entity := public._caller_delivery_entity(_participant_id);
  IF v_entity IS NULL THEN RAISE EXCEPTION 'not_authorised'; END IF;

  -- Care record = care deliverers only. A plan-management entity administers funding.
  SELECT entity_type INTO v_entity_type FROM public.business_entities WHERE id = v_entity;
  IF v_entity_type = 'plan_management' THEN
    RAISE EXCEPTION 'plan managers cannot author clinical notes — plan management administers funding, not care delivery'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'participant_not_found'; END IF;

  INSERT INTO public.client_notes (tenant_id, client_id, author_id, note_type, content, delivered_by_entity_id)
  VALUES (v_tenant, _participant_id, v_uid::text, COALESCE(NULLIF(btrim(_note_type), ''), 'progress'), btrim(_content), v_entity)
  RETURNING id INTO v_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_tenant, v_uid, 'subcontractor_care_note', 'client_notes',
          jsonb_build_object('participant_id', _participant_id, 'entity_id', v_entity, 'note_id', v_id));
  RETURN v_id;
END;
$$;

revoke all on function public.log_participant_note(uuid, text, text) from public;
revoke all on function public.log_participant_note(uuid, text, text) from anon;
grant execute on function public.log_participant_note(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------
-- L2 — make the provider portal's Remittances card real.
-- ---------------------------------------------------------------------------
-- ProviderPortal.tsx renders a full remittances table from `data.remittances`, but the only source
-- of `data` is the provider-portal edge function → ndis_provider_portal_data(), which returns just
-- {provider, participants}. The key never existed, so the card was permanently stuck on its empty
-- state: "No remittances yet. When PRTCAS bills supports you've delivered, your 85% share appears
-- here." A subcontractor could not see money owed to them, and would have had no way to notice a
-- missing or wrong remittance.
--
-- provider_remittances is also unreadable by the provider directly (RLS is umbrella-STAFF-only), so
-- this definer RPC is the correct channel: it returns only the rows for the provider the caller
-- actually resolves to. Shape matches what the UI already renders — no frontend change needed.
create or replace function public.ndis_provider_portal_data(_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'ndis', 'pg_catalog'
as $$
DECLARE _pid uuid; _provider jsonb; _participants jsonb; _remittances jsonb;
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

  -- The provider's OWN remittances only. Deliberately excludes client_id / shift_id: this is a
  -- payment statement, and the provider already sees the participants they're allocated to above.
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
      'id', r.id, 'created_at', r.created_at, 'gross_amount', r.gross_amount,
      'platform_fee_pct', r.platform_fee_pct, 'platform_fee_amount', r.platform_fee_amount,
      'remittance_amount', r.remittance_amount, 'status', r.status, 'fee_tier', r.fee_tier
    ) ORDER BY r.created_at DESC), '[]'::jsonb)
  INTO _remittances
  FROM public.provider_remittances r
  WHERE r.provider_id = _pid;

  RETURN jsonb_build_object('provider', _provider, 'participants', _participants, 'remittances', _remittances);
END;
$$;

comment on function public.ndis_provider_portal_data(uuid) is
  'Provider portal payload: the caller''s provider record, active participant allocations, and their OWN remittances. provider_remittances RLS is umbrella-staff-only, so this definer RPC is the provider''s only read channel for their payments.';

-- ---------------------------------------------------------------------------
-- L3 — the provider directory is not public reading for every logged-in account.
-- ---------------------------------------------------------------------------
-- list_selectable_providers() was granted to `authenticated` with no internal check, so ANY signed-in
-- account — an employee, a participant, a family guardian — could enumerate every NDIS provider
-- record in the system together with is_provider_affiliated(), which discloses PRTCAS's internal
-- commercial relationships ('umbrella_self' / 'marketplace'). Its single caller is
-- ScRecommendationDialog: a support coordinator choosing providers to recommend.
--
-- Keep the grant (revoking it would error rather than deny for legitimate callers) and gate the body
-- instead: entity members and tenant staff get the directory, everyone else gets nothing.
create or replace function public.list_selectable_providers()
returns table(provider_id uuid, entity_name text, affiliated boolean)
language sql
stable
security definer
set search_path to 'public'
as $$
  SELECT p.id, p.entity_name, public.is_provider_affiliated(p.id)
  FROM ndis.providers p
  WHERE p.entity_name IS NOT NULL
    AND (
      EXISTS (
        SELECT 1 FROM public.business_entity_members m
        WHERE m.user_id = auth.uid() AND m.active
      )
      OR public.has_role(auth.uid(), 'manager'::app_role)
      OR public.has_role(auth.uid(), 'company_admin'::app_role)
      OR public.has_role(auth.uid(), 'platform_admin'::app_role)
    )
  ORDER BY p.entity_name;
$$;

comment on function public.list_selectable_providers() is
  'Provider directory for support-coordinator recommendations. Restricted to active business-entity members and tenant staff — the affiliation flag exposes internal commercial relationships and must not be readable by employees/participants/family.';

revoke all on function public.list_selectable_providers() from public;
revoke all on function public.list_selectable_providers() from anon;
grant execute on function public.list_selectable_providers() to authenticated;
