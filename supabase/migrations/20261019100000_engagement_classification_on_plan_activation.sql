-- E2E bug #14 (HIGH): completed shifts of an approved plan could never be invoiced in a new tenant.
--
-- bill_completed_shift resolves the shift's engagement (care plan) and its classification AS AT the
-- service date (Phase 0, 20260811100000 / 20260811110000). The only writer of
-- engagement_classifications was set_engagement_classification(), which no screen, edge function or
-- approval step ever called, so every plan created after the Phase 0 backfill had no classification
-- and every shift came back {billed:false, reason:'no_classification'}.
--
-- Fix: the classification of record is captured from the PLAN'S OWN data whenever a plan is live
-- (review_status = 'active' and status = 'active'):
--   * approve_pending_care_plan records it at approval and returns a `billing` readiness object
--     (approve_pending_care_plans returns it per plan, since it calls the single approval);
--   * a DEFERRED constraint trigger on care_plans records it for every other path that makes a plan
--     live or changes its programme / management type / start date (manual entry, auto-approved AI
--     extraction, onboarding wizard, coordinator edits, the status going back to Active ...);
--   * the existing live plans are backfilled at the end of this migration.
--
-- Never fabricated:
--   * Programme comes from care_plans.segment and plan_type. When they name different claimable
--     programmes (an aged-care plan saved with the column default segment 'ndis', say) nothing is
--     recorded and the readiness message asks for the programme to be chosen. A plan whose type is
--     not NDIS / aged care (e.g. 'private') is reported as not invoiced from shifts.
--   * NDIS management type comes from care_plans.management_type ONLY. clients.plan_management_type
--     is deliberately NOT used: it is NOT NULL with a 'plan_managed' default
--     (20260808140000_no_unknown_plan_management.sql), so a value there does not mean anyone
--     confirmed it (Phase 0 made the same call). An NDIS plan without a management type is recorded
--     PENDING (exactly what set_engagement_classification does for an unknown type), which keeps it
--     unclaimable, and the readiness message names what to fill in. Setting the type on the plan
--     (Client management → Care plans → Edit plan → Plan management) fires the trigger and activates
--     the classification from the plan's start date.
--   * Aged-care plans need no management type and are recorded active ('aged_care.sah').
--
-- History is kept (versioned, as Phase 0 designed):
--   * a PENDING row that gets its missing data is superseded from the same effective date (it was
--     never claimable, so nothing billed under it changes);
--   * an ACTIVE row is only superseded when the plan's own programme / management type / level
--     columns actually change; the new version applies from today (or the plan start, if later).
--     The closed row keeps status 'active' with its effective_to set, so shifts delivered before the
--     change stay billable under the rules that applied on their service date
--     (resolve_engagement_config only treats status = 'active' as claimable);
--   * an explicit classification someone recorded with set_engagement_classification is never
--     overridden by a status change or approval — only by a real change to the plan's own data;
--   * when the plan's start date moves EARLIER than its first classification, the first version is
--     extended back to the new start (nothing could be billed before it, so nothing billed changes).
--
-- Also: bill_selected_shifts (Finance → From Shifts) now attaches a plain-language `blocker` to every
-- shift refused for an engagement / classification reason, naming the participant and what to fix.
--
-- set_engagement_classification, classification_config_key and resolve_shift_engagement (all on the
-- production drift list) are NOT modified; the config key is derived inline here.

-- ---------------------------------------------------------------------------------------------
-- 1. Derive the classification a plan's own data supports (read-only)
-- ---------------------------------------------------------------------------------------------
create or replace function public._derive_engagement_classification(_care_plan_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  p record;
  v_seg text; v_type text; v_program text; v_issue text;
  v_mgmt text; v_key text; v_status text;
  v_missing text[] := '{}';
begin
  select cp.id, cp.tenant_id, cp.client_id, cp.segment, cp.plan_type,
         cp.management_type::text as management_type, cp.hcp_level, cp.sah_classification,
         cp.status, cp.review_status, cp.plan_start_date, cp.plan_end_date
    into p
  from public.care_plans cp where cp.id = _care_plan_id;
  if p.id is null then
    return jsonb_build_object('found', false);
  end if;

  v_seg := case when lower(btrim(coalesce(p.segment, ''))) in ('aged_care','agedcare','hcp','sah') then 'aged_care'
                when lower(btrim(coalesce(p.segment, ''))) = 'ndis' then 'ndis'
                when btrim(coalesce(p.segment, '')) = '' then null
                else 'other' end;
  v_type := case when lower(btrim(coalesce(p.plan_type, ''))) in ('aged_care','agedcare','hcp','sah') then 'aged_care'
                 when lower(btrim(coalesce(p.plan_type, ''))) = 'ndis' then 'ndis'
                 when btrim(coalesce(p.plan_type, '')) = '' then null
                 else 'other' end;

  if v_seg = 'other' or v_type = 'other' then
    -- e.g. a 'private' plan: not funded by a programme that is invoiced from shifts.
    v_issue := 'programme_not_claimable';
  elsif v_seg is not null and v_type is not null and v_seg <> v_type then
    v_issue := 'programme_conflict';
    v_missing := array_append(v_missing, 'programme');
  else
    v_program := coalesce(v_seg, v_type);
    if v_program is null then
      v_issue := 'programme_missing';
      v_missing := array_append(v_missing, 'programme');
    end if;
  end if;

  if v_program = 'aged_care' then
    v_key := 'aged_care.sah';
    v_status := 'active';
  elsif v_program = 'ndis' then
    v_mgmt := p.management_type;
    v_key := case v_mgmt when 'ndia_managed' then 'ndis.ndia_managed'
                         when 'plan_managed' then 'ndis.plan_managed'
                         when 'self_managed' then 'ndis.self_managed'
                         else null end;
    if v_key is null then
      -- Same convention as set_engagement_classification: an unknown NDIS management type is
      -- recorded PENDING against the plan-managed key (the route that never auto-lodges with the
      -- NDIA). Pending is never claimable.
      v_key := 'ndis.plan_managed';
      v_status := 'pending';
      v_missing := array_append(v_missing, 'management_type');
    else
      v_status := 'active';
    end if;
  end if;

  return jsonb_build_object(
    'found', true,
    'live', (p.review_status = 'active' and p.status = 'active'),
    'review_status', p.review_status,
    'plan_status', p.status,
    'segment', p.segment,
    'plan_type', p.plan_type,
    'program', v_program,
    'programme_issue', v_issue,
    'classifiable', v_key is not null,
    'config_key', v_key,
    'status', v_status,
    'management_type', v_mgmt,
    'hcp_level', p.hcp_level,
    'sah_classification', p.sah_classification,
    'plan_start_date', p.plan_start_date,
    'missing', to_jsonb(v_missing)
  );
end;
$$;
revoke all on function public._derive_engagement_classification(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. Billing readiness of a plan: is it claimable now, and if not, exactly what to fill in
-- ---------------------------------------------------------------------------------------------
create or replace function public._care_plan_billing_readiness(_care_plan_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare
  p record; d jsonb; cur public.engagement_classifications; v_label text;
  v_who text; v_msg text; v_missing jsonb := '[]'::jsonb;
  v_where constant text := 'Client management → Care plans → Edit plan';
begin
  select cp.id, cp.client_id, cp.status, cp.review_status, cp.plan_start_date, cp.plan_end_date,
         cp.plan_type, cp.segment, c.name as client_name
    into p
  from public.care_plans cp join public.clients c on c.id = cp.client_id
  where cp.id = _care_plan_id;
  if p.id is null then
    return jsonb_build_object('care_plan_id', _care_plan_id, 'ready', false, 'status', 'none',
                              'reason', 'care_plan_not_found', 'missing', '[]'::jsonb,
                              'message', 'The care plan was not found.');
  end if;
  v_who := coalesce(nullif(btrim(p.client_name), ''), 'This participant') || '''s care plan ('
           || to_char(p.plan_start_date, 'DD Mon YYYY') || ' – ' || to_char(p.plan_end_date, 'DD Mon YYYY') || ')';

  select * into cur from public.engagement_classifications
   where care_plan_id = _care_plan_id and effective_to is null;

  if p.review_status = 'pending_review' then
    v_missing := '["approval"]'::jsonb;
    v_msg := v_who || ' is waiting for approval. A manager or company admin approves it in Care plan intake '
             || '(or the Client management review queue); its shifts can''t be invoiced until then.';
  elsif p.review_status = 'dismissed' then
    v_missing := '["approval"]'::jsonb;
    v_msg := v_who || ' was rejected, so shifts can''t be invoiced against it. Upload or create the correct plan.';
  elsif cur.id is not null and cur.status = 'active' then
    select label into v_label from public.classification_configs where key = cur.config_key;
    return jsonb_build_object('care_plan_id', _care_plan_id, 'ready', true, 'status', 'active',
      'classification_id', cur.id, 'version', cur.version, 'config_key', cur.config_key, 'label', v_label,
      'program', cur.program, 'management_type', cur.management_type, 'effective_from', cur.effective_from,
      'plan_live', (p.status = 'active'),
      'missing', '[]'::jsonb, 'message', null);
  elsif p.status is distinct from 'active' then
    v_missing := '["plan_status"]'::jsonb;
    v_msg := v_who || ' is marked "' || replace(coalesce(p.status, 'unknown'), '_', ' ')
             || '". Set its status to Active (' || v_where || ') to invoice its shifts.';
  else
    d := public._derive_engagement_classification(_care_plan_id);
    if d->>'programme_issue' = 'programme_conflict' then
      v_missing := '["programme"]'::jsonb;
      v_msg := v_who || ' has conflicting programmes (filed under "' || coalesce(p.segment, '—')
               || '", plan type "' || coalesce(p.plan_type, '—') || '"). Choose its programme (NDIS or Aged care) in '
               || v_where || ' and save; its shifts can''t be invoiced until then.';
    elsif d->>'programme_issue' = 'programme_missing' then
      v_missing := '["programme"]'::jsonb;
      v_msg := v_who || ' has no programme. Choose NDIS or Aged care in ' || v_where || ' and save.';
    elsif d->>'programme_issue' = 'programme_not_claimable' then
      v_msg := v_who || ' is a "' || replace(coalesce(nullif(p.plan_type, 'ndis'), p.segment, 'other'), '_', ' ')
               || '" plan. Only NDIS and aged-care plans are invoiced from shifts.';
    elsif d->'missing' ? 'management_type' then
      v_missing := '["management_type"]'::jsonb;
      v_msg := 'Set the NDIS plan management type (NDIA-managed, plan-managed or self-managed) on ' || v_who
               || ' in ' || v_where || ' → Plan management. Its shifts can''t be invoiced until it is set.';
    elsif cur.id is not null then
      v_msg := v_who || ' has a ' || cur.status || ' billing classification. Save the plan again to confirm it.';
    else
      v_msg := v_who || ' has no billing classification yet. Save the plan again to record it.';
    end if;
  end if;

  return jsonb_build_object('care_plan_id', _care_plan_id, 'ready', false,
    'status', case when cur.id is null then 'none' else cur.status end,
    'classification_id', cur.id, 'config_key', cur.config_key,
    'missing', v_missing, 'message', v_msg);
end;
$$;
revoke all on function public._care_plan_billing_readiness(uuid) from public, anon, authenticated;

-- Staff (and a client's assigned support coordinator, who can edit the plan): readiness of plans in
-- the caller's tenant. Plans the caller may not see are left out rather than reported.
create or replace function public.care_plan_billing_readiness(_care_plan_ids uuid[])
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_out jsonb := '[]'::jsonb; r record;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if coalesce(array_length(_care_plan_ids, 1), 0) > 500 then
    raise exception 'too_many' using hint = 'Ask for at most 500 care plans at a time.';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  for r in
    select cp.id from public.care_plans cp
     where cp.id = any(coalesce(_care_plan_ids, '{}')) and cp.tenant_id = v_tenant
       and (public.is_tenant_staff(v_uid) or public.can_write_client_plan(cp.client_id))
  loop
    v_out := v_out || jsonb_build_array(public._care_plan_billing_readiness(r.id));
  end loop;
  return v_out;
end;
$$;
revoke all on function public.care_plan_billing_readiness(uuid[]) from public, anon;
grant execute on function public.care_plan_billing_readiness(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. Record / refresh a live plan's classification from its own data
-- ---------------------------------------------------------------------------------------------
-- _inputs_changed = the plan's programme / management type / level columns changed in this write.
-- Only then may an ACTIVE classification be superseded; approval, status flips and the backfill
-- only ever create a missing classification or complete a pending one.
create or replace function public._sync_engagement_classification(
  _care_plan_id uuid, _actor uuid, _context text, _inputs_changed boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  d jsonb; p record; cur public.engagement_classifications; v_first date;
  v_key text; v_status text; v_mgmt text; v_hcp int; v_sah int; v_from date; v_next int; v_id uuid;
begin
  select id, tenant_id, client_id, plan_start_date into p from public.care_plans where id = _care_plan_id;
  if p.id is null then
    return public._care_plan_billing_readiness(_care_plan_id);
  end if;

  -- The plan now starts before its first classification: extend the version(s) that start on the
  -- earliest date back to the plan start. Nothing could be billed before that date (there was no
  -- classification), so nothing already billed changes.
  select min(effective_from) into v_first from public.engagement_classifications where care_plan_id = _care_plan_id;
  if v_first is not null and p.plan_start_date < v_first then
    update public.engagement_classifications
       set effective_from = p.plan_start_date
     where care_plan_id = _care_plan_id and effective_from = v_first;
  end if;

  d := public._derive_engagement_classification(_care_plan_id);
  if not coalesce((d->>'live')::boolean, false) or not coalesce((d->>'classifiable')::boolean, false) then
    return public._care_plan_billing_readiness(_care_plan_id);
  end if;

  v_key := d->>'config_key';
  v_status := d->>'status';
  v_mgmt := d->>'management_type';
  v_hcp := nullif(d->>'hcp_level', '')::int;
  v_sah := nullif(d->>'sah_classification', '')::int;
  if v_sah is not null and (v_sah < 1 or v_sah > 8) then v_sah := null; end if;

  select * into cur from public.engagement_classifications
   where care_plan_id = _care_plan_id and effective_to is null
   for update;

  if cur.id is not null then
    -- Nothing material changed.
    if cur.config_key = v_key
       and coalesce(cur.management_type, '') = coalesce(v_mgmt, '')
       and coalesce(cur.hcp_level, -1) = coalesce(v_hcp, -1)
       and coalesce(cur.sah_classification, -1) = coalesce(v_sah, -1)
       and cur.status = v_status then
      return public._care_plan_billing_readiness(_care_plan_id);
    end if;
    -- Missing data never downgrades a confirmed classification, and only a real change to the
    -- plan's own data supersedes an active one (an explicit set_engagement_classification stands).
    if cur.status = 'active' and (v_status <> 'active' or not _inputs_changed) then
      return public._care_plan_billing_readiness(_care_plan_id);
    end if;
    -- Still pending with nothing new: leave it.
    if cur.status = 'pending' and v_status = 'pending' and not _inputs_changed then
      return public._care_plan_billing_readiness(_care_plan_id);
    end if;

    if cur.status = 'active' then
      -- Genuine re-classification: applies from today (or the plan start, if later). The closed
      -- row keeps status 'active' so shifts before the change stay billable under their own rules.
      v_from := greatest(current_date, p.plan_start_date, cur.effective_from);
      update public.engagement_classifications
         set effective_to = greatest(v_from - 1, effective_from)
       where id = cur.id;
    else
      -- Completing (or correcting) an unconfirmed classification: it was never claimable, so the
      -- confirmed version covers the same period from the same date.
      v_from := cur.effective_from;
      update public.engagement_classifications
         set effective_to = cur.effective_from, status = 'superseded'
       where id = cur.id;
    end if;
  else
    v_from := p.plan_start_date;
  end if;

  select coalesce(max(version), 0) + 1 into v_next
    from public.engagement_classifications where care_plan_id = _care_plan_id;

  insert into public.engagement_classifications
    (tenant_id, care_plan_id, client_id, version, config_key, program, management_type,
     hcp_level, sah_classification, status, effective_from, reason, created_by)
  values
    (p.tenant_id, _care_plan_id, p.client_id, v_next, v_key,
     case when v_key like 'aged_care.%' then 'aged_care' else 'ndis' end,
     v_mgmt, v_hcp, v_sah, v_status, v_from,
     format('Recorded from the care plan (%s)%s', _context,
            case when v_status = 'pending' then ' | NDIS management type not set on the plan — pending until it is' else '' end),
     _actor)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (p.tenant_id, _actor, 'engagement_classification_set', 'care_plan', _care_plan_id,
          jsonb_build_object('classification_id', v_id, 'version', v_next, 'config_key', v_key,
                             'status', v_status, 'management_type', v_mgmt, 'effective_from', v_from,
                             'source', 'care_plan', 'context', _context,
                             'superseded_classification_id', cur.id));

  return public._care_plan_billing_readiness(_care_plan_id);
end;
$$;
revoke all on function public._sync_engagement_classification(uuid, uuid, text, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 4. Every path that makes a plan live (or changes its classification inputs / start date)
-- ---------------------------------------------------------------------------------------------
-- DEFERRED to commit: it runs once the writing transaction has settled the plan (several writes in
-- one transaction, or a classification recorded explicitly alongside the plan, are seen as a
-- whole), and a transaction that rolls back records nothing. Errors are NOT swallowed: if the
-- classification cannot be recorded the plan write fails loudly rather than leaving a live plan
-- that silently can't be billed.
create or replace function public.tg_care_plan_engagement_classification()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_changed boolean := false; v_live boolean;
begin
  -- The row may have been deleted later in the same transaction.
  select (review_status = 'active' and status = 'active') into v_live from public.care_plans where id = new.id;
  if v_live is null then
    return null;
  end if;
  if tg_op = 'UPDATE' then
    v_changed := new.segment is distinct from old.segment
              or new.plan_type is distinct from old.plan_type
              or new.management_type is distinct from old.management_type
              or new.hcp_level is distinct from old.hcp_level
              or new.sah_classification is distinct from old.sah_classification;
  end if;
  perform public._sync_engagement_classification(
    new.id, auth.uid(),
    case when tg_op = 'INSERT' then 'plan saved live' when v_changed then 'plan details changed' else 'plan made live' end,
    v_changed);
  return null;
end;
$$;
revoke all on function public.tg_care_plan_engagement_classification() from public, anon, authenticated;

drop trigger if exists trg_care_plan_engagement_classification on public.care_plans;
create constraint trigger trg_care_plan_engagement_classification
  after insert or update of review_status, status, segment, plan_type, management_type, hcp_level,
                            sah_classification, plan_start_date
  on public.care_plans
  deferrable initially deferred
  for each row execute function public.tg_care_plan_engagement_classification();

-- ---------------------------------------------------------------------------------------------
-- 5. approve_pending_care_plan records the classification at approval and reports readiness
-- ---------------------------------------------------------------------------------------------
-- Restated from 20260927120000 as patched by 20260929030000 (manager role, approver_role_required).
-- Only additions: the _sync_engagement_classification call, and `billing` in the audit row and the
-- result.
create or replace function public.approve_pending_care_plan(_care_plan_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  _tenant_id     uuid;
  _client_id     uuid;
  _segment       text;
  _start         date;
  _end           date;
  _review        text;
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
  _has_role      bool;
  _shifts        int := 0;
  _bookings      int := 0;
  _agreement     uuid;
  _billing       jsonb;
begin
  if auth.uid() is null then
    raise exception 'auth required' using errcode = '42501';
  end if;

  select tenant_id, client_id, segment, plan_start_date, plan_end_date, review_status
    into _tenant_id, _client_id, _segment, _start, _end, _review
  from public.care_plans where id = _care_plan_id;
  if _tenant_id is null then
    raise exception 'care_plan_not_found' using errcode = '02000';
  end if;
  if _tenant_id is distinct from _caller_tenant then
    raise exception 'cross_tenant_denied' using errcode = '42501';
  end if;

  select exists (
    select 1 from public.user_roles
    where user_id = auth.uid() and role in ('company_admin','platform_admin','manager')
  ) into _has_role;
  if not _has_role then
    raise exception 'approver_role_required' using errcode = '42501';
  end if;
  if _review is distinct from 'pending_review' then
    raise exception 'not_pending_review';
  end if;

  update public.care_plans          set review_status = 'active' where id = _care_plan_id and review_status = 'pending_review';
  update public.care_plan_goals     set review_status = 'active' where care_plan_id = _care_plan_id and review_status = 'pending_review';
  update public.care_plan_supports  set review_status = 'active' where care_plan_id = _care_plan_id and review_status = 'pending_review';
  update public.funding_buckets     set review_status = 'active' where care_plan_id = _care_plan_id and review_status = 'pending_review';

  with promoted as (
    update public.client_shifts
    set status = 'scheduled', updated_at = now()
    where care_plan_id = _care_plan_id and status = 'draft'
    returning 1
  )
  select count(*) into _shifts from promoted;

  if coalesce(_segment, 'ndis') = 'ndis' then
    with created as (
      insert into public.ndis_service_bookings
        (tenant_id, client_id, care_plan_id, support_item_number, start_date, end_date,
         allocated_hours, allocated_amount, status)
      select _tenant_id, _client_id, _care_plan_id, s.item_code, _start, _end,
             s.allocated_hours, s.allocated_amount, 'active'
      from public.care_plan_supports s
      where s.care_plan_id = _care_plan_id
        and s.item_code is not null
        and not exists (
          select 1 from public.ndis_service_bookings b
          where b.care_plan_id = _care_plan_id and b.support_item_number = s.item_code)
      returning 1
    )
    select count(*) into _bookings from created;
  end if;

  _agreement := public._draft_service_agreement(_care_plan_id, auth.uid());

  -- The classification of record that billing reads (bill_completed_shift). Recorded from the
  -- plan's own programme / management type; pending (and reported) when the type is missing.
  _billing := public._sync_engagement_classification(_care_plan_id, auth.uid(), 'plan approval', false);

  insert into public.system_events (tenant_id, event_name, payload, source_module)
  values (
    _tenant_id,
    'care_plan_created',
    jsonb_build_object(
      'care_plan_id', _care_plan_id,
      'client_id',    _client_id,
      'approved_by',  auth.uid(),
      'approved_at',  now()
    ),
    'approve_pending_care_plan'
  );

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (
    _tenant_id, auth.uid(),
    'care_plan_approved', 'care_plan', _care_plan_id,
    jsonb_build_object('review_status', 'active', 'shifts_activated', _shifts, 'service_bookings_created', _bookings,
                       'service_agreement_id', _agreement,
                       'billing_ready', coalesce((_billing->>'ready')::boolean, false),
                       'billing_classification', _billing->>'config_key')
  );

  return jsonb_build_object('care_plan_id', _care_plan_id, 'client_id', _client_id,
                            'shifts_activated', _shifts, 'service_bookings_created', _bookings,
                            'service_agreement_id', _agreement,
                            'portal_invites', public._portal_invite_candidates(_client_id),
                            'billing', _billing);
end;
$function$;
revoke all on function public.approve_pending_care_plan(uuid) from public, anon;
grant execute on function public.approve_pending_care_plan(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 6. Finance → From Shifts: say exactly what blocks a refused shift
-- ---------------------------------------------------------------------------------------------
-- Plain-language blocker for a shift bill_completed_shift refused for an engagement or
-- classification reason. NULL for other reasons (the UI has its own text for those).
create or replace function public._shift_billing_blocker(_shift_id uuid, _reason text)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare s record; v_plan uuid; v_ready jsonb; v_first date; v_who text;
begin
  select cs.id, cs.shift_date, cs.segment, c.name as client_name
    into s
  from public.client_shifts cs join public.clients c on c.id = cs.client_id
  where cs.id = _shift_id;
  if s.id is null then return null; end if;
  v_who := coalesce(nullif(btrim(s.client_name), ''), 'This participant');

  if _reason = 'no_engagement_for_service_date' then
    return format('%s has no %s care plan covering %s. Add or extend the plan (Client management → Care plans), or link the shift to the right plan.',
                  v_who, case when s.segment = 'aged_care' then 'aged-care' else 'NDIS' end, to_char(s.shift_date, 'DD Mon YYYY'));
  elsif _reason = 'ambiguous_engagement' then
    return format('%s has more than one care plan covering %s. Link the shift to the plan it was delivered under, then invoice again.',
                  v_who, to_char(s.shift_date, 'DD Mon YYYY'));
  elsif _reason = 'care_plan_not_for_client' then
    return format('The shift on %s is linked to a care plan that belongs to another participant. Link it to %s''s plan, then invoice again.',
                  to_char(s.shift_date, 'DD Mon YYYY'), v_who);
  elsif coalesce(_reason, '') not in ('no_classification', 'classification_pending', 'classification_superseded',
                                      'config_missing', 'classification_not_claimable') then
    return null;
  end if;

  v_plan := nullif(public.resolve_shift_engagement(_shift_id)->>'care_plan_id', '')::uuid;
  if v_plan is null then return null; end if;
  v_ready := public._care_plan_billing_readiness(v_plan);
  if not coalesce((v_ready->>'ready')::boolean, false) then
    return v_ready->>'message';
  end if;
  -- The plan is claimable today but not on this shift's date.
  select min(effective_from) into v_first from public.engagement_classifications
   where care_plan_id = v_plan and status = 'active';
  if _reason = 'classification_superseded' then
    return format('%s''s plan classification in force on %s was replaced and is no longer claimable for that date. A manager confirms the programme and management type that applied then.',
                  v_who, to_char(s.shift_date, 'DD Mon YYYY'));
  end if;
  return format('%s''s plan is invoiceable from %s, but this shift is on %s. Check the shift date is inside the plan period.',
                v_who, coalesce(to_char(v_first, 'DD Mon YYYY'), 'its classification date'), to_char(s.shift_date, 'DD Mon YYYY'));
end;
$$;
revoke all on function public._shift_billing_blocker(uuid, text) from public, anon, authenticated;

-- Restated from 20260929000100 (latest). Only addition: `care_plan_id` + `blocker` on refused
-- results whose reason is an engagement / classification reason.
create or replace function public.bill_selected_shifts(_shift_ids uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_ids uuid[];
  v_found int;
  v_unpriced text;
  v_id uuid;
  v_res jsonb;
  v_blocker text;
  v_results jsonb := '[]'::jsonb;
  v_billed int := 0;
  v_skipped int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'Only managers and admins can invoice shifts' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select array_agg(distinct x) into v_ids from unnest(_shift_ids) x where x is not null;
  if coalesce(array_length(v_ids, 1), 0) = 0 then raise exception 'Select at least one shift'; end if;

  select count(*) into v_found from public.client_shifts where id = any(v_ids) and tenant_id = v_tenant;
  if v_found <> array_length(v_ids, 1) then
    raise exception 'Some selected shifts were not found in your organisation' using errcode = 'P0002';
  end if;

  -- Never bill at an invented rate: refuse the whole batch while any selected shift has no price.
  select string_agg(format('%s on %s', coalesce(c.name, 'participant'), cs.shift_date), '; ' order by cs.shift_date)
    into v_unpriced
  from public.client_shifts cs left join public.clients c on c.id = cs.client_id
  where cs.id = any(v_ids) and coalesce(cs.unit_price, 0) <= 0;
  if v_unpriced is not null then
    raise exception 'UNPRICED_SHIFTS: these shifts have no price set, so nothing was invoiced: %', v_unpriced
      using errcode = 'P0001', hint = 'Set the support item / price on each shift (NDIS price guide), then invoice again.';
  end if;

  foreach v_id in array v_ids loop
    v_res := public.bill_completed_shift(v_id, v_uid);
    if coalesce((v_res->>'billed')::boolean, false) and not coalesce((v_res->>'existing')::boolean, false) then
      v_billed := v_billed + 1;
    else
      v_skipped := v_skipped + 1;
    end if;
    if not coalesce((v_res->>'billed')::boolean, false) then
      v_blocker := public._shift_billing_blocker(v_id, v_res->>'reason');
      if v_blocker is not null then
        v_res := v_res || jsonb_build_object(
          'blocker', v_blocker,
          'care_plan_id', public.resolve_shift_engagement(v_id)->>'care_plan_id');
      end if;
    end if;
    v_results := v_results || (jsonb_build_object('shift_id', v_id) || v_res);
  end loop;

  return jsonb_build_object('billed', v_billed, 'not_billed', v_skipped, 'results', v_results);
end;
$$;
revoke all on function public.bill_selected_shifts(uuid[]) from public, anon;
grant execute on function public.bill_selected_shifts(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. Backfill: every live plan gets its classification of record (or a pending one + readiness)
-- ---------------------------------------------------------------------------------------------
do $$
declare r record; v_before int; v_after int; v_active int; v_pending int;
begin
  select count(*) into v_before from public.engagement_classifications;
  for r in
    select cp.id from public.care_plans cp
     where cp.review_status = 'active' and cp.status = 'active'
     order by cp.created_at
  loop
    perform public._sync_engagement_classification(r.id, null, 'backfill 20261019100000', false);
  end loop;
  select count(*) into v_after from public.engagement_classifications;
  select count(*) filter (where status = 'active'), count(*) filter (where status = 'pending')
    into v_active, v_pending
    from public.engagement_classifications where effective_to is null;
  raise notice 'engagement classification backfill: % row(s) written; current active %, current pending %',
    v_after - v_before, v_active, v_pending;
end $$;
