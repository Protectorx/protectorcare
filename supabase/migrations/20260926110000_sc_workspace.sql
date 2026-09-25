-- SUPPORT COORDINATOR WORKSPACE — Desktop design → Support Coordinator: RFS inbox, goals, report
-- builder, agreements & consents, onboarding board.
--
-- SC firms are usually tenant-less: members read participant data only through the SECURITY DEFINER
-- functions below, each gated on an ACTIVE membership of a support-coordination entity that holds an
-- ACTIVE 'sc' engagement with the participant (same rule as the rest of /entity).
--
-- Requests for service (RFS) — the inbox and the onboarding board are one table:
--   * a tenant (provider / PRTCAS) refers a participant to the firm   → refer_participant_to_sc
--   * the firm logs an NDIA RFS (PACE) or My Aged Care referral it received outside the platform
--     (there is no PACE / MAC API; the firm records what it was sent) → log_sc_request
--   * the firm accepts or declines (with a reason)                     → decide_sc_request
--     accepting a tenant referral activates the 'sc' engagement — the tenant asked for it, so the
--     firm's acceptance completes the choice the tenant would otherwise make in set_participant_engagement
--   * accepted requests move across the onboarding board               → move_sc_onboarding
--     referral → consent → agreement → booking → active

create table if not exists public.sc_service_requests (
  id               uuid primary key default gen_random_uuid(),
  entity_id        uuid not null references public.business_entities(id) on delete cascade,
  tenant_id        uuid references public.tenants(id) on delete cascade,   -- referring tenant (null for external RFS)
  participant_id   uuid references public.clients(id) on delete set null,  -- null until the person is a client
  participant_name text not null check (length(btrim(participant_name)) between 2 and 120),
  source           text not null check (source in ('tenant_referral','ndia_rfs','mac_referral','self_referral')),
  reference        text check (reference is null or length(reference) <= 60),  -- RFS / MAC referral code
  plan_start       date,
  plan_end         date,
  region           text check (region is null or length(region) <= 80),
  details          text check (details is null or length(details) <= 4000),
  status           text not null default 'new' check (status in ('new','accepted','declined','withdrawn')),
  stage            text not null default 'referral' check (stage in ('referral','consent','agreement','booking','active')),
  decided_by       uuid,
  decided_at       timestamptz,
  decision_notes   text,
  created_by       uuid not null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint scr_decline_reason check (status <> 'declined' or nullif(btrim(decision_notes), '') is not null),
  constraint scr_plan_dates check (plan_end is null or plan_start is null or plan_end >= plan_start)
);
create index if not exists scr_entity_status_idx on public.sc_service_requests (entity_id, status);
create unique index if not exists scr_one_open_referral_idx on public.sc_service_requests (entity_id, participant_id)
  where participant_id is not null and status in ('new','accepted') and stage <> 'active';

alter table public.sc_service_requests enable row level security;
drop policy if exists scr_member_read on public.sc_service_requests;
create policy scr_member_read on public.sc_service_requests for select to authenticated
  using (exists (select 1 from public.business_entity_members m where m.entity_id = sc_service_requests.entity_id and m.user_id = auth.uid() and m.active)
         or (tenant_id is not null and tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid())));
revoke insert, update, delete on public.sc_service_requests from anon, authenticated;
revoke all on public.sc_service_requests from anon;
do $$ begin
  create policy auditor_no_insert on public.sc_service_requests as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.sc_service_requests as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.sc_service_requests as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;

-- ── authority helpers ────────────────────────────────────────────────────────────────────────
-- The SC entity through which the caller coordinates this participant (active member + active
-- 'sc' engagement), or null.
create or replace function public._sc_entity_for(_participant_id uuid, _uid uuid)
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select pe.entity_id
    from public.participant_engagements pe
    join public.business_entities b on b.id = pe.entity_id and b.entity_type = 'support_coordination' and b.status = 'active'
    join public.business_entity_members m on m.entity_id = pe.entity_id and m.user_id = _uid and m.active
   where pe.participant_id = _participant_id and pe.service_kind = 'sc' and pe.status = 'active'
   limit 1;
$$;
revoke all on function public._sc_entity_for(uuid, uuid) from public, anon, authenticated;

create or replace function public._is_sc_member(_entity_id uuid, _uid uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.business_entity_members m join public.business_entities b on b.id = m.entity_id
                  where m.entity_id = _entity_id and m.user_id = _uid and m.active
                    and b.entity_type = 'support_coordination' and b.status = 'active');
$$;
revoke all on function public._is_sc_member(uuid, uuid) from public, anon, authenticated;

-- ── RFS: refer, log, decide, move ────────────────────────────────────────────────────────────
create or replace function public.refer_participant_to_sc(_participant_id uuid, _entity_id uuid, _details text default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); c record; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select id, tenant_id, name into c from public.clients where id = _participant_id and deleted_at is null;
  if c.id is null then raise exception 'participant_not_found'; end if;
  if c.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  if not exists (select 1 from public.business_entities where id = _entity_id and entity_type = 'support_coordination' and status = 'active') then
    raise exception 'not_a_support_coordination_firm';
  end if;
  insert into public.sc_service_requests (entity_id, tenant_id, participant_id, participant_name, source, details, created_by)
  values (_entity_id, c.tenant_id, c.id, c.name, 'tenant_referral', nullif(btrim(_details), ''), v_uid)
  returning id into v_id;
  return v_id;
exception when unique_violation then raise exception 'already_referred';
end; $$;
revoke all on function public.refer_participant_to_sc(uuid, uuid, text) from public, anon;
grant execute on function public.refer_participant_to_sc(uuid, uuid, text) to authenticated;

create or replace function public.log_sc_request(
  _entity_id uuid, _source text, _participant_name text, _reference text default null,
  _plan_start date default null, _plan_end date default null, _region text default null, _details text default null
) returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_sc_member(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if _source not in ('ndia_rfs','mac_referral','self_referral') then raise exception 'invalid_source'; end if;
  insert into public.sc_service_requests (entity_id, participant_name, source, reference, plan_start, plan_end, region, details, created_by)
  values (_entity_id, btrim(_participant_name), _source, nullif(btrim(_reference), ''), _plan_start, _plan_end,
          nullif(btrim(_region), ''), nullif(btrim(_details), ''), v_uid)
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.log_sc_request(uuid, text, text, text, date, date, text, text) from public, anon;
grant execute on function public.log_sc_request(uuid, text, text, text, date, date, text, text) to authenticated;

create or replace function public.decide_sc_request(_request_id uuid, _accept boolean, _notes text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.sc_service_requests%rowtype; v_engaged boolean := false;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into r from public.sc_service_requests where id = _request_id for update;
  if r.id is null then raise exception 'request_not_found'; end if;
  if not public._is_sc_member(r.entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if r.status <> 'new' then raise exception 'already_decided'; end if;

  if not _accept then
    if nullif(btrim(_notes), '') is null then raise exception 'reason_required'; end if;
    update public.sc_service_requests set status = 'declined', decided_by = v_uid, decided_at = now(),
           decision_notes = btrim(_notes), updated_at = now() where id = _request_id;
    return jsonb_build_object('status', 'declined');
  end if;

  update public.sc_service_requests set status = 'accepted', decided_by = v_uid, decided_at = now(),
         decision_notes = nullif(btrim(_notes), ''), updated_at = now() where id = _request_id;

  -- A tenant referral names a participant the tenant already holds: accepting activates the SC
  -- engagement (ending any previous SC, same as set_participant_engagement).
  if r.source = 'tenant_referral' and r.participant_id is not null then
    update public.participant_engagements set status = 'ended', ended_at = now()
     where participant_id = r.participant_id and service_kind = 'sc' and status = 'active' and entity_id <> r.entity_id;
    if not exists (select 1 from public.participant_engagements where participant_id = r.participant_id
                    and service_kind = 'sc' and status = 'active' and entity_id = r.entity_id) then
      insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status, chosen_by)
      values (r.tenant_id, r.participant_id, r.entity_id, 'sc', 'active', v_uid);
    end if;
    v_engaged := true;
  end if;
  return jsonb_build_object('status', 'accepted', 'engaged', v_engaged);
end; $$;
revoke all on function public.decide_sc_request(uuid, boolean, text) from public, anon;
grant execute on function public.decide_sc_request(uuid, boolean, text) to authenticated;

create or replace function public.move_sc_onboarding(_request_id uuid, _stage text)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.sc_service_requests%rowtype;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into r from public.sc_service_requests where id = _request_id for update;
  if r.id is null then raise exception 'request_not_found'; end if;
  if not public._is_sc_member(r.entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if r.status <> 'accepted' then raise exception 'not_accepted'; end if;
  if _stage not in ('referral','consent','agreement','booking','active') then raise exception 'invalid_stage'; end if;
  update public.sc_service_requests set stage = _stage, updated_at = now() where id = _request_id;
end; $$;
revoke all on function public.move_sc_onboarding(uuid, text) from public, anon;
grant execute on function public.move_sc_onboarding(uuid, text) to authenticated;

-- Inbox + board for the caller's SC firms. For referrals of a known participant the consent /
-- agreement / booking evidence is looked up so the board can show what is actually done.
create or replace function public.get_sc_requests()
returns table(id uuid, entity_id uuid, entity_name text, participant_id uuid, participant_name text, source text,
              reference text, plan_start date, plan_end date, region text, details text, status text, stage text,
              decision_notes text, decided_at timestamptz, created_at timestamptz, referred_by text,
              has_consent boolean, has_agreement boolean, has_booking boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  return query
  select r.id, r.entity_id, coalesce(b.trading_name, b.legal_name), r.participant_id, r.participant_name, r.source,
         r.reference, r.plan_start, r.plan_end, r.region, r.details, r.status, r.stage, r.decision_notes, r.decided_at,
         r.created_at, t.name,
         r.participant_id is not null and exists (select 1 from public.client_consents cc where cc.client_id = r.participant_id
            and cc.revoked_at is null and (cc.expires_at is null or cc.expires_at > now())
            and coalesce(cc.source, '') <> 'referral_attestation'),
         r.participant_id is not null and exists (select 1 from public.client_documents d where d.client_id = r.participant_id
            and d.document_type = 'service_agreement' and d.status = 'signed'),
         r.participant_id is not null and exists (select 1 from public.client_shifts s where s.client_id = r.participant_id
            and s.status not in ('cancelled'))
    from public.sc_service_requests r
    join public.business_entities b on b.id = r.entity_id
    left join public.tenants t on t.id = r.tenant_id
   where public._is_sc_member(r.entity_id, v_uid)
     and (r.status in ('new','accepted') or r.decided_at > now() - interval '60 days')
   order by (r.status = 'new') desc, r.created_at desc
   limit 300;
end; $$;
revoke all on function public.get_sc_requests() from public, anon;
grant execute on function public.get_sc_requests() to authenticated;

-- ── goals ────────────────────────────────────────────────────────────────────────────────────
-- Goals of the participant's plans, with the progress notes linked to each (client_notes.related_goal_id),
-- including notes written by the delivering provider — they are the evidence the SC reports on.
create or replace function public.get_entity_participant_goals(_participant_id uuid)
returns table(goal_id uuid, goal_text text, category text, status text, target_date date, progress_notes text,
              plan_start date, plan_end date, notes jsonb)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if public._sc_entity_for(_participant_id, auth.uid()) is null then return; end if;
  return query
  select g.id, g.goal_text, g.category, g.status, g.target_date, g.progress_notes, cp.plan_start_date, cp.plan_end_date,
         coalesce((select jsonb_agg(jsonb_build_object('id', n.id, 'content', n.content, 'note_type', n.note_type, 'created_at', n.created_at)
                                     order by n.created_at desc)
                     from (select * from public.client_notes n0 where n0.related_goal_id = g.id order by n0.created_at desc limit 20) n), '[]'::jsonb)
    from public.care_plan_goals g
    join public.care_plans cp on cp.id = g.care_plan_id
   where cp.client_id = _participant_id
     and coalesce(g.review_status, 'active') <> 'dismissed'
   order by (cp.status = 'active') desc, cp.plan_start_date desc nulls last, g.created_at;
end; $$;
revoke all on function public.get_entity_participant_goals(uuid) from public, anon;
grant execute on function public.get_entity_participant_goals(uuid) to authenticated;

-- An SC progress note linked to a goal (the goal must belong to the participant).
create or replace function public.log_sc_goal_note(_participant_id uuid, _goal_id uuid, _content text)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._sc_entity_for(_participant_id, auth.uid()); v_tenant uuid; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_entity is null then raise exception 'not_authorised'; end if;
  if length(btrim(coalesce(_content, ''))) < 3 then raise exception 'note_too_short'; end if;
  select c.tenant_id into v_tenant from public.clients c where c.id = _participant_id;
  if not exists (select 1 from public.care_plan_goals g join public.care_plans cp on cp.id = g.care_plan_id
                  where g.id = _goal_id and cp.client_id = _participant_id) then
    raise exception 'goal_not_found';
  end if;
  insert into public.client_notes (tenant_id, client_id, author_id, note_type, content, delivered_by_entity_id, related_goal_id)
  values (v_tenant, _participant_id, v_uid::text, 'progress', btrim(_content), v_entity, _goal_id)
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.log_sc_goal_note(uuid, uuid, text) from public, anon;
grant execute on function public.log_sc_goal_note(uuid, uuid, text) to authenticated;

-- ── supports delivered (report builder) ──────────────────────────────────────────────────────
create or replace function public.get_entity_participant_delivery(_participant_id uuid, _from date, _to date)
returns table(shifts integer, hours numeric, cancelled integer, workers integer, incidents integer, first_shift date, last_shift date)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if public._sc_entity_for(_participant_id, auth.uid()) is null then return; end if;
  return query
  with s as (
    select cs.*, extract(epoch from (
             (cs.shift_date + cs.end_time) - (cs.shift_date + cs.start_time)
             + case when cs.end_time <= cs.start_time then interval '1 day' else interval '0' end)) / 3600.0 as h
      from public.client_shifts cs
     where cs.client_id = _participant_id and cs.shift_date between _from and _to
  )
  select count(*) filter (where status = 'completed')::int,
         round(coalesce(sum(h) filter (where status = 'completed'), 0)::numeric, 1),
         count(*) filter (where status = 'cancelled')::int,
         count(distinct employee_id) filter (where status = 'completed')::int,
         (select count(*)::int from public.incidents i where i.client_id = _participant_id
            and coalesce(i.occurred_at, i.created_at)::date between _from and _to),
         min(shift_date) filter (where status = 'completed'),
         max(shift_date) filter (where status = 'completed')
    from s;
end; $$;
revoke all on function public.get_entity_participant_delivery(uuid, date, date) from public, anon;
grant execute on function public.get_entity_participant_delivery(uuid, date, date) to authenticated;

-- ── agreements & consents across the caseload ────────────────────────────────────────────────
create or replace function public.get_entity_instruments()
returns table(participant_id uuid, participant_name text, kind text, instrument text, status text, expires_at timestamptz,
              granted_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  return query
  with mine as (
    select distinct pe.participant_id from public.participant_engagements pe
      join public.business_entities b on b.id = pe.entity_id and b.entity_type = 'support_coordination' and b.status = 'active'
      join public.business_entity_members m on m.entity_id = pe.entity_id and m.user_id = v_uid and m.active
     where pe.service_kind = 'sc' and pe.status = 'active'
  )
  select c.id, c.name, 'consent'::text,
         initcap(replace(coalesce(cc.consent_type, 'consent'), '_', ' '))
           || coalesce(' — ' || coalesce(cc.share_with_name, cc.share_with_kind), '')
           || case when cc.scope is not null and cardinality(cc.scope) > 0 then ' (' || array_to_string(cc.scope, ', ') || ')' else '' end,
         case when cc.revoked_at is not null then 'Revoked'
              when cc.expires_at is not null and cc.expires_at <= now() then 'Expired'
              when cc.expires_at is not null and cc.expires_at <= now() + interval '30 days' then 'Expiring'
              else 'Granted' end,
         cc.expires_at, cc.granted_at
    from mine join public.clients c on c.id = mine.participant_id
    join public.client_consents cc on cc.client_id = c.id
   where cc.revoked_at is null or cc.revoked_at > now() - interval '90 days'
  union all
  select c.id, c.name, 'agreement'::text, coalesce(d.file_name, 'Service agreement'),
         case d.status when 'signed' then 'Active' when 'requested' then 'Signature awaited' else initcap(coalesce(d.status, 'draft')) end,
         null::timestamptz, d.created_at
    from mine join public.clients c on c.id = mine.participant_id
    join public.client_documents d on d.client_id = c.id and d.document_type = 'service_agreement'
  union all
  -- Engaged participants with no consent on record at all: the gap the design flags ("Not yet given").
  select c.id, c.name, 'consent'::text, 'Consent — data sharing', 'Not yet given', null::timestamptz, null::timestamptz
    from mine join public.clients c on c.id = mine.participant_id
   where not exists (select 1 from public.client_consents cc where cc.client_id = c.id and cc.revoked_at is null
                       and coalesce(cc.source, '') <> 'referral_attestation')
  order by 2, 3, 4;
end; $$;
revoke all on function public.get_entity_instruments() from public, anon;
grant execute on function public.get_entity_instruments() to authenticated;
