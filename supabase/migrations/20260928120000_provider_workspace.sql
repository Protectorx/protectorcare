-- PROVIDER WORKSPACE — Desktop design → Provider Operations (e.g. Harbour Care on its own tenant).
--
-- * Intake pipeline: every client from referral to active service on one board. The column comes
--   from the client's records (consent / care plan → agreement signed → a visit booked → a visit
--   delivered); a manager can drag a card to override it (client_intake_stages), which is audited.
-- * Care-plan intake chain: what approving a staged care plan will do, step by step, for the
--   design's "Staged for your approval" list (approval itself stays approve_pending_care_plan).
-- * Compliance register: screening records, compliance documents and qualifications with expiry,
--   one row each; "chase" sends the worker an in-app reminder, "escalate" tells the tenant admins.
-- * Costing: generated shift invoices wait as drafts until a provider manager approves them.
-- * Sidebar badges: one call for the counts the design shows beside each Care Operations entry.
-- * Portals: worker invite status for managers (the invite table itself stays admin-readable,
--   because it holds the setup token).

-- ── Intake pipeline ───────────────────────────────────────────────────────────────────────────────
create table if not exists public.client_intake_stages (
  client_id  uuid primary key references public.clients(id) on delete cascade,
  tenant_id  uuid not null references public.tenants(id) on delete cascade,
  stage      text not null check (stage in ('referral','docs','agreement','scheduled','active')),
  moved_by   uuid,
  moved_at   timestamptz not null default now()
);
create index if not exists client_intake_stages_tenant_idx on public.client_intake_stages (tenant_id);
alter table public.client_intake_stages enable row level security;
drop policy if exists cis_staff_read on public.client_intake_stages;
create policy cis_staff_read on public.client_intake_stages for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke insert, update, delete on public.client_intake_stages from anon, authenticated;
revoke all on public.client_intake_stages from anon;

-- Stage order, for comparisons.
create or replace function public._intake_stage_rank(_stage text)
returns int language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select case _stage when 'referral' then 1 when 'docs' then 2 when 'agreement' then 3
                     when 'scheduled' then 4 when 'active' then 5 else 0 end;
$$;

create or replace function public.provider_intake_pipeline()
returns table(client_id uuid, client_name text, segment text, plan_management_type text, created_at timestamptz,
              stage text, auto_stage text, manual boolean, has_consent boolean, care_plan_status text,
              has_signed_agreement boolean, next_visit date, first_delivered date)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if v_uid is null or v_tenant is null or not (public.is_tenant_staff(v_uid) or public.current_user_is_auditor()) then return; end if;
  return query
  with base as (
    select c.id, c.name, c.segment, c.plan_management_type::text as pmt, c.created_at as created,
           public.has_participant_consent(c.id) as consent,
           (select case when bool_or(cp.review_status = 'active') then 'active'
                        when bool_or(cp.review_status = 'pending_review') then 'pending_review' end
              from public.care_plans cp where cp.client_id = c.id) as plan_status,
           (exists (select 1 from public.service_agreements sa where sa.client_id = c.id and sa.status = 'signed')
             or exists (select 1 from public.client_documents d where d.client_id = c.id
                          and d.document_type = 'service_agreement' and d.status = 'signed')) as signed,
           (select min(s.shift_date) from public.client_shifts s where s.client_id = c.id
             and s.status in ('scheduled','confirmed','in_progress') and s.shift_date >= current_date) as next_v,
           (select min(s.shift_date) from public.client_shifts s where s.client_id = c.id and s.status = 'completed') as first_d,
           m.stage as m_stage
      from public.clients c
      left join public.client_intake_stages m on m.client_id = c.id
     where c.tenant_id = v_tenant and c.deleted_at is null
       and coalesce(lower(c.status), 'active') not in ('inactive','archived','discharged','deceased','exited','closed')
  ), staged as (
    select b.*, case when b.first_d is not null then 'active'
                     when b.next_v is not null then 'scheduled'
                     when b.signed then 'agreement'
                     when b.consent or b.plan_status is not null then 'docs'
                     else 'referral' end as auto_s
      from base b
  )
  select s.id, s.name, s.segment, s.pmt, s.created, coalesce(s.m_stage, s.auto_s), s.auto_s, s.m_stage is not null,
         s.consent, s.plan_status, s.signed, s.next_v, s.first_d
    from staged s
   -- Established clients leave the board a month after their first delivered visit.
   where not (coalesce(s.m_stage, s.auto_s) = 'active' and s.first_d is not null and s.first_d < current_date - 30)
   order by s.created desc
   limit 500;
end; $$;
revoke all on function public.provider_intake_pipeline() from public, anon;
grant execute on function public.provider_intake_pipeline() to authenticated;

create or replace function public.move_intake_stage(_client_id uuid, _stage text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_from text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if public._intake_stage_rank(_stage) = 0 then raise exception 'invalid_stage'; end if;
  select c.tenant_id into v_tenant from public.clients c where c.id = _client_id and c.deleted_at is null;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  select cis.stage into v_from from public.client_intake_stages cis where cis.client_id = _client_id;
  insert into public.client_intake_stages (client_id, tenant_id, stage, moved_by, moved_at)
  values (_client_id, v_tenant, _stage, v_uid, now())
  on conflict (client_id) do update set stage = excluded.stage, moved_by = excluded.moved_by, moved_at = excluded.moved_at;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'intake_stage_moved', 'client', _client_id,
          jsonb_build_object('stage', v_from), jsonb_build_object('stage', _stage));
  return jsonb_build_object('client_id', _client_id, 'stage', _stage);
end; $$;
revoke all on function public.move_intake_stage(uuid, text) from public, anon;
grant execute on function public.move_intake_stage(uuid, text) to authenticated;

-- ── Care-plan intake chain ────────────────────────────────────────────────────────────────────────
-- Everything the design's "Staged for your approval" steps say, from the records the approval acts
-- on. Read-only; approval stays approve_pending_care_plan (tenant admins).
create or replace function public.care_plan_intake_chain(_care_plan_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); p record; c record; v jsonb;
begin
  if v_uid is null or not (public.is_tenant_staff(v_uid) or public.current_user_is_auditor()) then return null; end if;
  select cp.* into p from public.care_plans cp where cp.id = _care_plan_id;
  if p.id is null or p.tenant_id is distinct from public.get_user_tenant_id(v_uid) then return null; end if;
  select cl.id, cl.name, cl.segment, cl.plan_management_type::text as pmt, cl.email, cl.phone, cl.is_complex,
         cl.plan_manager_name, cl.support_coordinator_name
    into c from public.clients cl where cl.id = p.client_id;

  select jsonb_build_object(
    'care_plan_id', p.id, 'review_status', p.review_status, 'segment', coalesce(p.segment, c.segment),
    'plan_start', p.plan_start_date, 'plan_end', p.plan_end_date, 'total_budget', p.total_budget,
    'client', jsonb_build_object('id', c.id, 'name', c.name, 'plan_management_type', c.pmt,
                                 'has_email', nullif(btrim(c.email), '') is not null, 'is_complex', coalesce(c.is_complex, false),
                                 'plan_manager', c.plan_manager_name, 'support_coordinator', c.support_coordinator_name),
    'supports', coalesce((select jsonb_agg(jsonb_build_object('category', s.support_category, 'item_code', s.item_code,
                                   'description', s.description, 'hours', s.allocated_hours, 'unit_price', s.unit_price,
                                   'amount', coalesce(s.allocated_amount, round(coalesce(s.allocated_hours, 0) * coalesce(s.unit_price, 0), 2)))
                                   order by s.support_category, s.item_code)
                            from public.care_plan_supports s
                           where s.care_plan_id = p.id and coalesce(s.review_status, 'active') in ('active','pending_review')), '[]'::jsonb),
    'agreement_value', coalesce(nullif((select sum(coalesce(s.allocated_amount, coalesce(s.allocated_hours, 0) * coalesce(s.unit_price, 0)))
                                          from public.care_plan_supports s
                                         where s.care_plan_id = p.id and coalesce(s.review_status, 'active') in ('active','pending_review')), 0),
                                p.total_budget, 0),
    'agreement', (select jsonb_build_object('id', sa.id, 'status', sa.status, 'total_value', sa.total_value)
                    from public.service_agreements sa where sa.care_plan_id = p.id and sa.status in ('draft','sent','signed')
                   order by sa.version desc limit 1),
    'shifts', (select jsonb_build_object(
                  'draft', count(*) filter (where s.status = 'draft'),
                  'scheduled', count(*) filter (where s.status in ('scheduled','confirmed')),
                  'assigned', count(*) filter (where s.status in ('draft','scheduled','confirmed') and s.employee_id is not null),
                  'first', min(s.shift_date) filter (where s.status in ('draft','scheduled','confirmed')),
                  'workers', (select coalesce(jsonb_agg(distinct e.full_name), '[]'::jsonb)
                                from public.client_shifts s2 join public.employees e on e.id = s2.employee_id
                               where s2.care_plan_id = p.id and s2.status in ('draft','scheduled','confirmed')))
                 from public.client_shifts s where s.care_plan_id = p.id),
    'goals', (select count(*) from public.care_plan_goals g where g.care_plan_id = p.id and coalesce(g.review_status, 'active') in ('active','pending_review')),
    'consents', (select count(*) from public.client_consents cc where cc.client_id = c.id and cc.revoked_at is null
                   and cc.granted_at is not null and coalesce(cc.source, 'portal') <> 'referral_attestation'),
    'portal_invites', public._portal_invite_candidates(c.id)
  ) into v;
  return v;
end; $$;
revoke all on function public.care_plan_intake_chain(uuid) from public, anon;
grant execute on function public.care_plan_intake_chain(uuid) to authenticated;

-- ── Compliance register ───────────────────────────────────────────────────────────────────────────
create or replace function public.provider_compliance_register()
returns table(source text, item_id uuid, employee_id uuid, worker text, item text, expiry_date date,
              days_left int, state text, blocks_roster boolean, reminded_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if v_uid is null or v_tenant is null or not (public.is_tenant_staff(v_uid) or public.current_user_is_auditor()) then return; end if;
  return query
  select x.src, x.iid, x.eid, e.full_name, x.label, x.exp, (x.exp - current_date)::int, x.st, x.blocks, x.reminded
    from (
      select 'screening'::text as src, sr.id as iid, sr.employee_id as eid, 'NDIS Worker Screening'::text as label,
             sr.expiry_date as exp, sr.state as st,
             (sr.state in ('interim_bar','suspended','excluded','expired')
               or (sr.state = 'cleared' and sr.expiry_date is not null and sr.expiry_date < current_date)) as blocks,
             null::timestamptz as reminded
        from public.screening_records sr where sr.tenant_id = v_tenant
      union all
      select 'document', d.id, d.employee_id, coalesce(nullif(btrim(d.document_name), ''), initcap(replace(d.document_type, '_', ' '))),
             d.expiry_date, d.status,
             (coalesce(d.blocks_shifts, false) and (d.status is null or d.status not in ('valid','verified','approved')
               or (d.expiry_date is not null and d.expiry_date < current_date))),
             d.reminder_sent_at
        from public.document_compliance d where d.tenant_id = v_tenant and d.employee_id is not null
      union all
      select 'qualification', q.id, q.employee_id, q.qualification_type::text, q.expiry_date,
             case when q.verified_at is not null then 'verified' else 'unverified' end, false, null::timestamptz
        from public.employee_qualifications q where q.tenant_id = v_tenant and q.deleted_at is null and q.expiry_date is not null
    ) x
    join public.employees e on e.id = x.eid and e.tenant_id = v_tenant and e.deleted_at is null and coalesce(e.is_active, true)
   order by x.blocks desc, x.exp nulls last, e.full_name;
end; $$;
revoke all on function public.provider_compliance_register() from public, anon;
grant execute on function public.provider_compliance_register() to authenticated;

-- Chase = remind the worker in the app; escalate = tell the organisation's admins. Both audited.
create or replace function public.chase_compliance_item(_source text, _item_id uuid, _action text)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
        v_emp uuid; v_item text; v_exp date; v_worker text; v_worker_user uuid; v_admins int := 0; r record;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if _action not in ('chase','escalate') then raise exception 'invalid_action'; end if;

  if _source = 'screening' then
    select sr.employee_id, 'NDIS Worker Screening', sr.expiry_date into v_emp, v_item, v_exp
      from public.screening_records sr where sr.id = _item_id and sr.tenant_id = v_tenant;
  elsif _source = 'document' then
    select d.employee_id, coalesce(nullif(btrim(d.document_name), ''), initcap(replace(d.document_type, '_', ' '))), d.expiry_date
      into v_emp, v_item, v_exp from public.document_compliance d where d.id = _item_id and d.tenant_id = v_tenant;
  elsif _source = 'qualification' then
    select q.employee_id, initcap(replace(q.qualification_type::text, '_', ' ')), q.expiry_date into v_emp, v_item, v_exp
      from public.employee_qualifications q where q.id = _item_id and q.tenant_id = v_tenant and q.deleted_at is null;
  else
    raise exception 'invalid_source';
  end if;
  if v_emp is null then raise exception 'not_found'; end if;
  select e.full_name, e.user_id into v_worker, v_worker_user from public.employees e where e.id = v_emp and e.tenant_id = v_tenant;

  if _action = 'chase' then
    perform public._notify_user(v_tenant, v_worker_user, v_item || ' needs renewing',
      case when v_exp is null then 'Please upload a current ' || v_item || ' in the app.'
           when v_exp < current_date then 'Your ' || v_item || ' expired on ' || to_char(v_exp, 'DD Mon YYYY') || '. Upload the renewal in the app.'
           else 'Your ' || v_item || ' expires on ' || to_char(v_exp, 'DD Mon YYYY') || '. Upload the renewal in the app.' end,
      'warning', '/m/qualifications');
    if _source = 'document' then
      update public.document_compliance set reminder_sent_at = now(), updated_at = now() where id = _item_id;
    end if;
  else
    for r in select ur.user_id from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
              where pr.tenant_id = v_tenant and ur.role = 'company_admin' and ur.user_id <> v_uid loop
      perform public._notify_user(v_tenant, r.user_id, 'Compliance escalation: ' || coalesce(v_worker, 'worker'),
        v_item || case when v_exp is null then ' is missing' when v_exp < current_date then ' expired ' || to_char(v_exp, 'DD Mon YYYY')
                       else ' expires ' || to_char(v_exp, 'DD Mon YYYY') end || '. The worker can''t be rostered while it blocks.',
        'warning', '/ops/compliance');
      v_admins := v_admins + 1;
    end loop;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'compliance_' || _action, _source, _item_id,
          jsonb_build_object('employee_id', v_emp, 'item', v_item, 'expiry_date', v_exp));
  return jsonb_build_object('action', _action, 'worker', v_worker, 'worker_notified', _action = 'chase' and v_worker_user is not null,
                            'admins_notified', v_admins);
end; $$;
revoke all on function public.chase_compliance_item(text, uuid, text) from public, anon;
grant execute on function public.chase_compliance_item(text, uuid, text) to authenticated;

-- ── Costing: provider manager approves generated shift invoices ──────────────────────────────────
create or replace function public.approve_shift_invoices(_ids uuid[])
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_n int;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if coalesce(array_length(_ids, 1), 0) = 0 then return jsonb_build_object('approved', 0); end if;
  if array_length(_ids, 1) > 500 then raise exception 'too_many'; end if;
  with done as (
    update public.invoices i set status = 'approved', approved_at = now(), approved_by = v_uid, updated_at = now()
     where i.id = any(_ids) and i.tenant_id = v_tenant and i.deleted_at is null
       and i.source_type = 'client_shift' and i.status = 'draft'
    returning i.id
  )
  select count(*) into v_n from done;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'shift_invoices_approved', 'invoice', null, jsonb_build_object('requested', array_length(_ids, 1), 'approved', v_n));
  return jsonb_build_object('approved', v_n);
end; $$;
revoke all on function public.approve_shift_invoices(uuid[]) from public, anon;
grant execute on function public.approve_shift_invoices(uuid[]) to authenticated;

-- ── Sidebar badges ────────────────────────────────────────────────────────────────────────────────
create or replace function public.provider_nav_counts()
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
        v_monday date := date_trunc('week', current_date)::date; v_roster int := 0; v_agr int := 0; v_rev int := 0;
begin
  if v_uid is null or v_tenant is null or not public.is_tenant_staff(v_uid) then return '{}'::jsonb; end if;
  begin
    select count(*) into v_roster from public.roster_week_flags(v_monday) f where f.severity = 'block';
  exception when others then v_roster := 0; end;
  begin
    select count(*) into v_agr from public.service_agreement_register() r
     where r.status = 'sent' or (r.status = 'signed' and r.open_variation_id is null and r.threshold in ('over_80','exhausted','ending'));
  exception when others then v_agr := 0; end;
  begin
    select count(*) into v_rev from public.plan_review_board() b
     where b.stage in ('due','early_review') and coalesce(b.review_status, 'suggested') in ('suggested','preparing');
  exception when others then v_rev := 0; end;
  return jsonb_build_object(
    'careplan', (select count(*) from public.care_plans cp where cp.tenant_id = v_tenant and cp.review_status = 'pending_review'),
    'agreements', v_agr,
    'roster', v_roster,
    'compliance', (select count(*) from public.provider_compliance_register() r where r.blocks_roster or r.days_left <= 30),
    'reviews', v_rev,
    'portals', (select count(*) from public.portal_requests pr where pr.tenant_id = v_tenant and pr.status = 'pending'));
end; $$;
revoke all on function public.provider_nav_counts() from public, anon;
grant execute on function public.provider_nav_counts() to authenticated;

-- ── Portals: worker invite status ─────────────────────────────────────────────────────────────────
-- Managers send worker invites (worker-mobile-issue-invite) but can't read worker_mobile_invites,
-- which holds the setup token. This returns the status columns only, for the Worker portal tab.
create or replace function public.portal_worker_invites()
returns table(employee_id uuid, created_at timestamptz, used_at timestamptz, expires_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if v_uid is null or v_tenant is null or not (public.is_tenant_staff(v_uid) or public.current_user_is_auditor()) then return; end if;
  return query
  select i.employee_id, i.created_at, i.used_at, i.expires_at
    from public.worker_mobile_invites i
   where i.tenant_id = v_tenant
   order by i.created_at desc
   limit 5000;
end; $$;
revoke all on function public.portal_worker_invites() from public, anon;
grant execute on function public.portal_worker_invites() to authenticated;
