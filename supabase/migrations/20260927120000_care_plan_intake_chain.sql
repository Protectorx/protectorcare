-- CARE-PLAN INTAKE CHAIN — Desktop design → Provider "Care-plan-upload onboarding (AI-staged)":
-- upload → review → approve (one or all) → service agreement drafted → portal users created.
--
-- * service_agreements: the structured agreement (schedule of supports, value, term, status). The
--   signed PDF is still filed in client_documents (document_type 'service_agreement', status
--   'signed') because the onboarding checks and the SC agreements view read that; the two are
--   linked by signed_document_id. parent_id + version carry variations (register, next change).
-- * approve_pending_care_plan now drafts the agreement from the approved supports and returns the
--   portal accounts still to be created (client + consented family with an email and no login).
--   Creating an auth account needs the admin API, so the app calls the portal-invite function for
--   each; the RPC only says who.
-- * approve_pending_care_plans(ids[]) approves several at once, each in its own savepoint, and
--   reports per-plan success or the error — one bad plan doesn't stop the rest.
-- * care_plan_approval_preview(ids[]) says what approving will do, for the approve-all view.

create table if not exists public.service_agreements (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references public.tenants(id) on delete cascade,
  client_id          uuid not null references public.clients(id) on delete cascade,
  care_plan_id       uuid references public.care_plans(id) on delete set null,
  parent_id          uuid references public.service_agreements(id) on delete set null,
  version            integer not null default 1,
  status             text not null default 'draft' check (status in ('draft','sent','signed','superseded','ended','cancelled')),
  start_date         date,
  end_date           date,
  total_value        numeric(12,2) not null default 0,
  lines              jsonb not null default '[]'::jsonb,
  notes              text,
  sent_at            timestamptz,
  signed_at          timestamptz,
  signed_document_id uuid references public.client_documents(id) on delete set null,
  created_by         uuid,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);
create index if not exists service_agreements_client_idx on public.service_agreements (tenant_id, client_id, status);
create unique index if not exists service_agreements_one_open_per_plan
  on public.service_agreements (care_plan_id) where care_plan_id is not null and parent_id is null and status in ('draft','sent','signed');

alter table public.service_agreements enable row level security;
drop policy if exists sa_staff_read on public.service_agreements;
create policy sa_staff_read on public.service_agreements for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke insert, update, delete on public.service_agreements from anon, authenticated;
revoke all on public.service_agreements from anon;
do $$ begin
  create policy auditor_no_insert on public.service_agreements as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.service_agreements as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.service_agreements as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;

-- Draft (or refresh the still-draft) agreement for a care plan from its active supports.
create or replace function public._draft_service_agreement(_care_plan_id uuid, _by uuid)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare p record; v_id uuid; v_lines jsonb; v_total numeric;
begin
  select id, tenant_id, client_id, plan_start_date, plan_end_date, total_budget into p
    from public.care_plans where id = _care_plan_id;
  if p.id is null then return null; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'item_code', s.item_code, 'description', coalesce(nullif(s.description, ''), s.support_category, 'Support'),
           'category', s.support_category, 'hours', s.allocated_hours, 'unit_price', s.unit_price,
           'amount', coalesce(s.allocated_amount, round(coalesce(s.allocated_hours, 0) * coalesce(s.unit_price, 0), 2)))
           order by s.support_category, s.item_code), '[]'::jsonb),
         coalesce(sum(coalesce(s.allocated_amount, round(coalesce(s.allocated_hours, 0) * coalesce(s.unit_price, 0), 2))), 0)
    into v_lines, v_total
    from public.care_plan_supports s
   where s.care_plan_id = _care_plan_id and coalesce(s.review_status, 'active') = 'active';
  if v_total = 0 then v_total := coalesce(p.total_budget, 0); end if;

  -- Any live version in the plan's chain counts (a signed variation supersedes the original).
  select id into v_id from public.service_agreements
   where care_plan_id = _care_plan_id and status in ('draft','sent','signed')
   order by version desc, created_at desc limit 1;
  if v_id is null then
    insert into public.service_agreements (tenant_id, client_id, care_plan_id, start_date, end_date, total_value, lines, created_by)
    values (p.tenant_id, p.client_id, p.id, p.plan_start_date, p.plan_end_date, v_total, v_lines, _by)
    returning id into v_id;
  else
    update public.service_agreements set lines = v_lines, total_value = v_total, start_date = p.plan_start_date,
           end_date = p.plan_end_date, updated_at = now()
     where id = v_id and status = 'draft' and parent_id is null;
  end if;
  return v_id;
end; $$;
revoke all on function public._draft_service_agreement(uuid, uuid) from public, anon, authenticated;

-- Portal accounts still to create for a client: the client and consented family with an email
-- and no login yet.
create or replace function public._portal_invite_candidates(_client_id uuid)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select jsonb_build_object('kind', 'client', 'record_id', c.id, 'name', c.name, 'phone', nullif(btrim(c.phone), '')) as x
      from public.clients c
     where c.id = _client_id and c.user_id is null and nullif(btrim(c.email), '') is not null
    union all
    select jsonb_build_object('kind', 'family', 'record_id', f.id, 'name', f.name, 'phone', null)
      from public.family_portal_users f
     where f.client_id = _client_id and f.user_id is null and f.revoked_at is null
       and coalesce(f.approval_status, 'approved') = 'approved' and nullif(btrim(f.email), '') is not null
  ) q;
$$;
revoke all on function public._portal_invite_candidates(uuid) from public, anon, authenticated;

drop function if exists public.approve_pending_care_plan(uuid);
create function public.approve_pending_care_plan(_care_plan_id uuid)
returns jsonb
language plpgsql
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
    where user_id = auth.uid() and role in ('company_admin','platform_admin')
  ) into _has_role;
  if not _has_role then
    raise exception 'admin_role_required' using errcode = '42501';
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
                       'service_agreement_id', _agreement)
  );

  return jsonb_build_object('care_plan_id', _care_plan_id, 'client_id', _client_id,
                            'shifts_activated', _shifts, 'service_bookings_created', _bookings,
                            'service_agreement_id', _agreement,
                            'portal_invites', public._portal_invite_candidates(_client_id));
end;
$function$;
revoke all on function public.approve_pending_care_plan(uuid) from public, anon;
grant execute on function public.approve_pending_care_plan(uuid) to authenticated;

create or replace function public.approve_pending_care_plans(_ids uuid[])
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_id uuid; v_out jsonb := '[]'::jsonb; v_r jsonb;
begin
  if auth.uid() is null then raise exception 'auth required' using errcode = '42501'; end if;
  if coalesce(array_length(_ids, 1), 0) > 100 then raise exception 'too_many'; end if;
  foreach v_id in array coalesce(_ids, '{}') loop
    begin
      v_r := public.approve_pending_care_plan(v_id) || jsonb_build_object('ok', true);
    exception when others then
      v_r := jsonb_build_object('care_plan_id', v_id, 'ok', false, 'error', sqlerrm);
    end;
    v_out := v_out || jsonb_build_array(v_r);
  end loop;
  return v_out;
end; $$;
revoke all on function public.approve_pending_care_plans(uuid[]) from public, anon;
grant execute on function public.approve_pending_care_plans(uuid[]) to authenticated;

create or replace function public.care_plan_approval_preview(_ids uuid[])
returns table(care_plan_id uuid, client_id uuid, client_name text, draft_shifts integer, supports integer,
              agreement_value numeric, portal_invites jsonb)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if auth.uid() is null or v_tenant is null or not public.is_tenant_staff(auth.uid()) then return; end if;
  return query
  select p.id, p.client_id, c.name,
         (select count(*)::int from public.client_shifts s where s.care_plan_id = p.id and s.status = 'draft'),
         (select count(*)::int from public.care_plan_supports s where s.care_plan_id = p.id),
         coalesce(nullif((select sum(coalesce(s.allocated_amount, coalesce(s.allocated_hours, 0) * coalesce(s.unit_price, 0)))
                            from public.care_plan_supports s where s.care_plan_id = p.id), 0), p.total_budget, 0)::numeric,
         public._portal_invite_candidates(p.client_id)
    from public.care_plans p join public.clients c on c.id = p.client_id
   where p.id = any(_ids) and p.tenant_id = v_tenant and p.review_status = 'pending_review';
end; $$;
revoke all on function public.care_plan_approval_preview(uuid[]) from public, anon;
grant execute on function public.care_plan_approval_preview(uuid[]) to authenticated;

-- Agreement lifecycle: send the draft, then record it signed (files the signed copy where the
-- onboarding checks look for it).
create or replace function public.send_service_agreement(_agreement_id uuid)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); a record; v_client_user uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into a from public.service_agreements where id = _agreement_id;
  if a.id is null or a.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if a.status <> 'draft' then raise exception 'not_draft'; end if;
  update public.service_agreements set status = 'sent', sent_at = now(), updated_at = now() where id = a.id;
  select user_id into v_client_user from public.clients where id = a.client_id;
  if v_client_user is not null then
    perform public._notify_user(a.tenant_id, v_client_user, 'Your service agreement is ready',
      'Please review and sign your service agreement.', 'info', '/client');
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, v_uid, 'service_agreement_sent', 'service_agreement', a.id, jsonb_build_object('client_id', a.client_id));
  return jsonb_build_object('status', 'sent', 'client_notified', v_client_user is not null);
end; $$;
revoke all on function public.send_service_agreement(uuid) from public, anon;
grant execute on function public.send_service_agreement(uuid) to authenticated;

create or replace function public.record_service_agreement_signed(_agreement_id uuid, _file_path text, _file_name text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); a record; v_doc uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into a from public.service_agreements where id = _agreement_id;
  if a.id is null or a.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if a.status not in ('draft','sent') then raise exception 'not_signable'; end if;
  if nullif(btrim(_file_path), '') is null or _file_path not like 'client-docs/' || a.tenant_id::text || '/' || a.client_id::text || '/%' then raise exception 'invalid_file_path'; end if;

  insert into public.client_documents (tenant_id, client_id, file_name, file_path, document_type, status, uploaded_by)
  values (a.tenant_id, a.client_id, coalesce(nullif(btrim(_file_name), ''), 'Service agreement.pdf'), _file_path,
          'service_agreement', 'signed', v_uid::text)
  returning id into v_doc;
  update public.service_agreements set status = 'signed', signed_at = now(), signed_document_id = v_doc, updated_at = now()
   where id = a.id;
  -- A signed variation replaces the agreement it varies.
  if a.parent_id is not null then
    update public.service_agreements set status = 'superseded', updated_at = now() where id = a.parent_id and status = 'signed';
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, v_uid, 'service_agreement_signed', 'service_agreement', a.id, jsonb_build_object('document_id', v_doc));
  return jsonb_build_object('status', 'signed', 'document_id', v_doc);
end; $$;
revoke all on function public.record_service_agreement_signed(uuid, text, text) from public, anon;
grant execute on function public.record_service_agreement_signed(uuid, text, text) to authenticated;

-- Plans that go live without review (manual entry, or an auto-approved extraction) get their
-- draft agreement here, once their supports are saved.
create or replace function public.draft_service_agreement_for_plan(_care_plan_id uuid)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_review text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select tenant_id, review_status into v_tenant, v_review from public.care_plans where id = _care_plan_id;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if v_review is distinct from 'active' then raise exception 'plan_not_active'; end if;
  return public._draft_service_agreement(_care_plan_id, v_uid);
end; $$;
revoke all on function public.draft_service_agreement_for_plan(uuid) from public, anon;
grant execute on function public.draft_service_agreement_for_plan(uuid) to authenticated;

-- Staff: portal accounts still to create for one client (used after a plan goes live directly).
create or replace function public.client_portal_invite_candidates(_client_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then return '[]'::jsonb; end if;
  if not exists (select 1 from public.clients where id = _client_id and tenant_id = public.get_user_tenant_id(v_uid)) then
    return '[]'::jsonb;
  end if;
  return public._portal_invite_candidates(_client_id);
end; $$;
revoke all on function public.client_portal_invite_candidates(uuid) from public, anon;
grant execute on function public.client_portal_invite_candidates(uuid) to authenticated;
