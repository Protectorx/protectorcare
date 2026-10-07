-- BR-1 space rework, step 6: in-house coordination scoped to a PRTCAS space.
--
-- Owner: subcontractors under PRTCAS can offer in-house coordination to their clients once 5 clients they onboarded
-- are active (20261002020600 / 0700). In a space the coordinators are the space's OWN workers (PRTCAS-held employees
-- partitioned to it, tenant-less logins) and the clients are the PRTCAS clients allocated to it.
--   * eligibility: a space worker is an eligible coordinator in the PRTCAS tenant — but only for its own space's
--     allocated clients (enforced in the assignment trigger, so PRTCAS's own /coordination can't hand a space worker
--     a PRTCAS client either);
--   * the space owner/admin assigns and ends its coordinators (space_assign_coordinator / space_end_coordinator_assignment),
--     reads its coordination (get_my_space_coordination), and a space coordinator reads their caseload
--     (get_my_space_caseload) — all scoped to the space;
--   * the 5-onboarded-client unlock and "below 5: existing continue, nothing new" (owner decision 1) still apply.
-- Ordinary tenants' in-house coordination is unchanged.

create or replace function public._coordinator_eligible_core(_tenant uuid, _user uuid)
returns boolean language sql stable security definer set search_path = public, pg_catalog as $$
  select _tenant is not null and _user is not null
     and (
       (exists (select 1 from public.profiles p where p.id = _user and p.tenant_id = _tenant)
        and not exists (select 1 from public.user_roles r where r.user_id = _user
                         and r.role::text in ('auditor', 'client', 'family', 'viewer'))
        and (exists (select 1 from public.user_roles r where r.user_id = _user
                      and r.role in ('manager'::app_role, 'company_admin'::app_role))
             or (exists (select 1 from public.user_roles r where r.user_id = _user and r.role = 'employee'::app_role)
                 and exists (select 1 from public.coordinator_designations d
                              where d.tenant_id = _tenant and d.user_id = _user and d.revoked_at is null))))
       -- BR-1 space: an active worker of an operating space held in this tenant (scoped to its own clients by the
       -- assignment trigger below)
       or exists (select 1 from public.employees w join public.business_entities b on b.id = w.subcontractor_entity_id
                   where w.user_id = _user and w.tenant_id = _tenant and w.is_active and w.deleted_at is null
                     and b.exited_at is null and b.status = 'active')
     )
$$;

-- The unlock trigger also keeps a space worker's coordination inside its own space.
create or replace function public.tg_subcontractor_coordination_unlock()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare v_entity uuid; v_n int; v_space_worker uuid;
begin
  if tg_table_name = 'coordinator_assignments' then
    if tg_op = 'UPDATE' and not (old.ended_at is not null and new.ended_at is null) then return new; end if;
    select w.subcontractor_entity_id into v_space_worker from public.employees w
     where w.tenant_id = new.tenant_id and w.user_id = new.user_id and w.subcontractor_entity_id is not null and w.deleted_at is null limit 1;
    if v_space_worker is not null and not exists (
         select 1 from public.business_entities b join ndis.provider_allocations pa on pa.provider_id = b.provider_id and pa.status = 'active'
          where b.id = v_space_worker and pa.participant_id = new.client_id) then
      raise exception 'subcontractor_space_partition: a subcontractor''s coordinator can only coordinate that subcontractor''s own clients'
        using errcode = 'check_violation';
    end if;
  else
    if tg_op = 'UPDATE' and not (old.revoked_at is not null and new.revoked_at is null) then return new; end if;
  end if;
  v_entity := coalesce(public._subcontractor_for_workspace(new.tenant_id),
                       (select w.subcontractor_entity_id from public.employees w
                         where w.tenant_id = new.tenant_id and w.user_id = new.user_id and w.subcontractor_entity_id is not null
                           and w.deleted_at is null limit 1));
  if v_entity is null then return new; end if;
  v_n := public._subcontractor_onboarded_client_count(v_entity);
  if v_n < 5 then
    raise exception 'subcontractor_coordination_locked: in-house coordination unlocks once 5 clients you onboarded are active under PRTCAS (you have %).', v_n
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;

create or replace function public.get_my_space_coordination()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_space_entity(); v_n int;
begin
  if v_entity is null then return null; end if;
  v_n := public._subcontractor_onboarded_client_count(v_entity);
  return jsonb_build_object(
    'entity_id', v_entity, 'onboarded_clients', v_n, 'required', 5, 'unlocked', v_n >= 5,
    'assignments', coalesce((select jsonb_agg(jsonb_build_object(
        'id', ca.id, 'client_id', ca.client_id, 'client_name', c.name, 'coordinator', w.full_name, 'employee_id', w.id,
        'start_date', ca.start_date, 'end_date', ca.end_date, 'active', ca.is_active, 'notes', ca.notes) order by c.name)
       from public.coordinator_assignments ca
       join public.employees w on w.user_id = ca.user_id and w.tenant_id = ca.tenant_id and w.subcontractor_entity_id = v_entity
       join public.clients c on c.id = ca.client_id
      where ca.ended_at is null), '[]'::jsonb),
    'candidates', coalesce((select jsonb_agg(jsonb_build_object('employee_id', w.id, 'full_name', w.full_name) order by w.full_name)
       from public.employees w where w.subcontractor_entity_id = v_entity and w.is_active and w.deleted_at is null and w.user_id is not null), '[]'::jsonb));
end; $$;
revoke all on function public.get_my_space_coordination() from public, anon;
grant execute on function public.get_my_space_coordination() to authenticated;

create or replace function public.space_assign_coordinator(_client_id uuid, _employee_id uuid, _start_date date default null,
                                                           _end_date date default null, _notes text default null)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); e public.business_entities; w public.employees; v_seg text; v_name text; v_id uuid;
        v_start date := coalesce(_start_date, current_date);
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  e := public._my_space_entity_for_writes();
  if not exists (select 1 from public._sub_client_pairs(e.id) p where p.client_id = _client_id) then raise exception 'client_not_yours'; end if;
  select * into w from public.employees where id = _employee_id and subcontractor_entity_id = e.id and is_active and deleted_at is null;
  if w.id is null then raise exception 'worker_not_yours'; end if;
  if w.user_id is null then raise exception 'worker_has_no_login'; end if;
  if _end_date is not null and _end_date < v_start then raise exception 'end_before_start'; end if;
  if _notes is not null and length(_notes) > 1000 then raise exception 'notes_too_long'; end if;
  select c.segment::text, c.name into v_seg, v_name from public.clients c where c.id = _client_id;
  if exists (select 1 from public.coordinator_assignments ca where ca.user_id = w.user_id and ca.client_id = _client_id
              and ca.program_type = case when v_seg = 'aged_care' then 'aged_care' else 'ndis' end and ca.ended_at is null) then
    raise exception 'coordinator_already_assigned';
  end if;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, program_type, start_date, end_date, notes, assigned_by)
  values (e.tenant_id, w.user_id, _client_id, case when v_seg = 'aged_care' then 'aged_care' else 'ndis' end, v_start, _end_date,
          nullif(btrim(_notes), ''), v_uid)
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (e.tenant_id, v_uid, 'sub_space_coordinator_assigned', 'coordinator_assignments', v_id,
          jsonb_build_object('entity_id', e.id, 'client_id', _client_id, 'employee_id', w.id, 'start_date', v_start, 'end_date', _end_date));
  perform public._notify_user(e.tenant_id, w.user_id, 'Participant added to your caseload',
    v_name || ' — you are their coordinator from ' || to_char(v_start, 'FMDD Mon YYYY') || '.', 'info', '/provider-portal');
  return v_id;
end; $$;
revoke all on function public.space_assign_coordinator(uuid, uuid, date, date, text) from public, anon;
grant execute on function public.space_assign_coordinator(uuid, uuid, date, date, text) to authenticated;

create or replace function public.space_end_coordinator_assignment(_assignment_id uuid, _reason text default null)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); e public.business_entities; a public.coordinator_assignments;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into e from public.business_entities where id = public._my_space_entity();
  if e.id is null then raise exception 'not_authorised'; end if;
  select ca.* into a from public.coordinator_assignments ca
    join public.employees w on w.user_id = ca.user_id and w.tenant_id = ca.tenant_id and w.subcontractor_entity_id = e.id
   where ca.id = _assignment_id for update of ca;
  if a.id is null then raise exception 'assignment_not_yours'; end if;
  if a.ended_at is not null then raise exception 'already_ended'; end if;
  update public.coordinator_assignments
     set ended_at = now(), ended_by = v_uid, end_reason = coalesce(nullif(btrim(_reason), ''), 'Ended by the subcontractor'),
         end_date = greatest(start_date, least(coalesce(end_date, current_date), current_date))
   where id = a.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (a.tenant_id, v_uid, 'sub_space_coordinator_unassigned', 'coordinator_assignments', a.id,
          jsonb_build_object('client_id', a.client_id, 'user_id', a.user_id), jsonb_build_object('reason', _reason));
end; $$;
revoke all on function public.space_end_coordinator_assignment(uuid, text) from public, anon;
grant execute on function public.space_end_coordinator_assignment(uuid, text) to authenticated;

-- A space coordinator's caseload (tenant-less worker login): their open assignments within their space.
create or replace function public.get_my_space_caseload()
returns table(assignment_id uuid, client_id uuid, client_name text, suburb text, start_date date, end_date date, next_visit date)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  return query
  select ca.id, c.id, c.name, c.city, ca.start_date, ca.end_date,
         (select min(s.shift_date) from public.client_shifts s
           where s.client_id = c.id and s.subcontractor_entity_id = w.subcontractor_entity_id and s.shift_date >= current_date
             and s.status not in ('cancelled', 'completed'))
    from public.coordinator_assignments ca
    join public.employees w on w.user_id = ca.user_id and w.tenant_id = ca.tenant_id and w.subcontractor_entity_id is not null
                            and w.is_active and w.deleted_at is null
    join public.clients c on c.id = ca.client_id
   where ca.user_id = v_uid and ca.ended_at is null and ca.is_active
   order by c.name;
end; $$;
revoke all on function public.get_my_space_caseload() from public, anon;
grant execute on function public.get_my_space_caseload() to authenticated;
