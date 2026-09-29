-- Coordinator workspace + coordinator assignment management.
--
-- Release #40 (20260929060000) let a client's ASSIGNED support coordinator (an active
-- coordinator_assignments row) amend — never delete — that client's care plans, goals, funded
-- supports and medication chart. Nothing in the web app could create those assignments, and the
-- only screen that edits plans (/client-management) is manager-only. This migration adds the
-- server side of both halves:
--
-- 1. Assignment lifecycle on coordinator_assignments
--      start_date / end_date      the window the coordinator holds the client (tenant-local dates)
--      assigned_by, notes         who made the assignment and why
--      ended_at / ended_by /      an explicit "unassign" (history is kept — rows are never deleted by
--      end_reason                 the app, so the audit trail shows who coordinated when)
--    is_active stays the ONE flag every existing reader checks (can_write_client_plan, the mobile
--    coordinator portal, job-board approvals, _role_label, notifications). A trigger now derives it:
--      is_active = not ended AND start_date <= today AND (end_date is null OR end_date >= today)
--    in the tenant's timezone, and an hourly job flips rows whose window opened or closed. Legacy
--    writers that set is_active = false directly are read as "ended now".
--    The (user, client, program) UNIQUE constraint becomes a partial unique index over OPEN rows
--    (ended_at is null), so a coordinator can be re-assigned after an unassign with history intact.
--
-- 2. Who may coordinate (coordinator_designations)
--      managers and company admins of the tenant are always eligible;
--      an EMPLOYEE is eligible only once a manager marks them as a coordinator
--      (set_coordinator_designation). Support workers are not coordinators by default: a coordinator
--      can amend care plans and medication charts, which a support worker otherwise cannot.
--    Viewers, auditors, client / family portal users, partners and providers are never eligible.
--
-- 3. Manager RPCs (manager / company_admin / platform_admin of the caller's tenant; auditors refused)
--      coordinator_candidates()                       staff who could coordinate, with designation
--      set_coordinator_designation(user, bool)        mark / unmark an employee as a coordinator
--      coordinator_assignment_list(client?, include_ended)
--      assign_coordinator(client, user, start, end, notes)
--      assign_coordinator_bulk(clients[], user, start, end, notes)
--      update_coordinator_assignment(id, start, end, notes)
--      end_coordinator_assignment(id, reason)
--    Every write is tenant-checked, audit-logged (audit_logs) and notifies the coordinator.
--
-- 4. Coordinator reads (any role — gated on holding an active assignment for the client)
--      my_coordination_access()                       nav / landing decisions
--      coordinator_caseload()                         assigned clients with plan status + alerts
--      coordinator_client_overview(client)            header, assignment, funding (READ-ONLY)
--      coordinator_client_timeline(client, limit)     progress notes, visits, incidents
--    Plan / goal / support / medication WRITES keep using the table paths release #40 authorised
--    (RLS can_write_client_plan / can_delete_client_plan); nothing here widens them.
--
-- 5. client_allergies: an assigned coordinator may READ the client's allergies. They amend the
--    medication chart, and the chart's allergy cross-check (medication-safety) needs the allergies —
--    without this an employee-role coordinator's cross-check would silently see none.
--
-- 6. DELETE of care_plan_goals / care_plan_supports becomes staff-only (can_delete_care_plan), so an
--    assigned coordinator amends goals and supports but cannot delete them — as for plans and meds.

-- =============================================================================================
-- 1. assignment lifecycle
-- =============================================================================================
alter table public.coordinator_assignments
  add column if not exists start_date date,
  add column if not exists end_date date,
  add column if not exists assigned_by uuid,
  add column if not exists notes text,
  add column if not exists ended_at timestamptz,
  add column if not exists ended_by uuid,
  add column if not exists end_reason text,
  add column if not exists updated_at timestamptz not null default now();

-- Backfill: existing rows started when they were created; rows already inactive are ended.
update public.coordinator_assignments
   set start_date = coalesce(start_date, (created_at at time zone public.tenant_tz(tenant_id))::date)
 where start_date is null;
update public.coordinator_assignments
   set ended_at = coalesce(ended_at, created_at)
 where not is_active and ended_at is null;

alter table public.coordinator_assignments alter column start_date set not null;
-- No column default: a server-UTC current_date is the wrong calendar day for an Australian tenant for
-- part of every day. The window trigger fills a missing start date with the tenant's own today.
alter table public.coordinator_assignments alter column start_date drop default;

do $$ begin
  alter table public.coordinator_assignments add constraint coordinator_assignments_window_check
    check (end_date is null or end_date >= start_date);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.coordinator_assignments add constraint coordinator_assignments_notes_len
    check ((notes is null or length(notes) <= 1000) and (end_reason is null or length(end_reason) <= 500));
exception when duplicate_object then null; end $$;

alter table public.coordinator_assignments drop constraint if exists coordinator_assignments_user_id_client_id_program_type_key;
create unique index if not exists coordinator_assignments_open_uidx
  on public.coordinator_assignments (user_id, client_id, program_type) where ended_at is null;
create index if not exists coordinator_assignments_client_idx on public.coordinator_assignments (client_id) where ended_at is null;
create index if not exists coordinator_assignments_user_idx on public.coordinator_assignments (user_id) where ended_at is null;

-- The window, in the tenant's own calendar.
create or replace function public._coordinator_window_open(_tenant uuid, _start date, _end date, _ended_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select _ended_at is null
     and coalesce(_start, current_date) <= (now() at time zone public.tenant_tz(_tenant))::date
     and (_end is null or _end >= (now() at time zone public.tenant_tz(_tenant))::date)
$$;
revoke all on function public._coordinator_window_open(uuid, date, date, timestamptz) from public, anon, authenticated;

create or replace function public.tg_coordinator_assignment_window()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  if new.start_date is null then
    new.start_date := (now() at time zone public.tenant_tz(new.tenant_id))::date;
  end if;
  if tg_op = 'INSERT' then
    -- A legacy writer inserting an inactive row means "not coordinating": record it as ended.
    if new.is_active is false and new.ended_at is null then
      new.ended_at := now();
    end if;
  else
    -- Legacy "deactivate": is_active flipped off while the window is still open → ended now.
    if old.is_active and new.is_active is false and new.ended_at is null
       and public._coordinator_window_open(new.tenant_id, new.start_date, new.end_date, null) then
      new.ended_at := now();
      new.ended_by := coalesce(new.ended_by, auth.uid());
    end if;
    -- Legacy "reactivate": is_active flipped on for an ended row without touching ended_at.
    if not old.is_active and new.is_active and old.ended_at is not null
       and new.ended_at is not distinct from old.ended_at then
      new.ended_at := null; new.ended_by := null; new.end_reason := null;
    end if;
    new.updated_at := now();
  end if;
  new.is_active := public._coordinator_window_open(new.tenant_id, new.start_date, new.end_date, new.ended_at);
  return new;
end;
$$;
revoke all on function public.tg_coordinator_assignment_window() from public, anon, authenticated;

drop trigger if exists trg_coordinator_assignment_window on public.coordinator_assignments;
create trigger trg_coordinator_assignment_window before insert or update on public.coordinator_assignments
  for each row execute function public.tg_coordinator_assignment_window();

-- Hourly: open assignments whose start date arrived, close ones whose end date passed (tenant time).
create or replace function public.sync_coordinator_assignment_windows()
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_n int;
begin
  -- Touching the row re-runs the trigger, which recomputes is_active.
  update public.coordinator_assignments ca
     set updated_at = now()
   where ca.ended_at is null
     and ca.is_active is distinct from public._coordinator_window_open(ca.tenant_id, ca.start_date, ca.end_date, null);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.sync_coordinator_assignment_windows() from public, anon, authenticated;
grant execute on function public.sync_coordinator_assignment_windows() to service_role;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    if exists (select 1 from cron.job where jobname = 'sync-coordinator-assignment-windows') then
      perform cron.unschedule('sync-coordinator-assignment-windows');
    end if;
    perform cron.schedule('sync-coordinator-assignment-windows', '7 * * * *', 'select public.sync_coordinator_assignment_windows();');
  end if;
end $$;

-- Recompute every existing row once under the new rule.
select public.sync_coordinator_assignment_windows();

-- =============================================================================================
-- 2. who may coordinate
-- =============================================================================================
create table if not exists public.coordinator_designations (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references public.tenants(id) on delete cascade,
  user_id        uuid not null references auth.users(id) on delete cascade,
  designated_by  uuid,
  designated_at  timestamptz not null default now(),
  revoked_at     timestamptz,
  revoked_by     uuid,
  unique (tenant_id, user_id)
);
alter table public.coordinator_designations enable row level security;
-- Writes go only through the RPC.
drop policy if exists coordinator_designations_read on public.coordinator_designations;
-- Managers / company admins read the tenant's designations; anyone else only their own row.
create policy coordinator_designations_read on public.coordinator_designations
  for select to authenticated using (tenant_id = public.get_user_tenant_id(auth.uid())
                                     and (public.is_tenant_staff(auth.uid()) or user_id = auth.uid()));
revoke all on public.coordinator_designations from anon;
revoke all on public.coordinator_designations from authenticated;
grant select on public.coordinator_designations to authenticated;
grant all on public.coordinator_designations to service_role;

-- Eligibility of any user in any tenant — internal (triggers, and the wrapper below).
create or replace function public._coordinator_eligible_core(_tenant uuid, _user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select _tenant is not null and _user is not null
     and exists (select 1 from public.profiles p where p.id = _user and p.tenant_id = _tenant)
     -- never a portal / external / read-only identity
     and not exists (select 1 from public.user_roles r where r.user_id = _user
                      and r.role::text in ('auditor', 'client', 'family', 'viewer'))
     and (
       exists (select 1 from public.user_roles r where r.user_id = _user
                and r.role in ('manager'::app_role, 'company_admin'::app_role))
       or (exists (select 1 from public.user_roles r where r.user_id = _user and r.role = 'employee'::app_role)
           and exists (select 1 from public.coordinator_designations d
                        where d.tenant_id = _tenant and d.user_id = _user and d.revoked_at is null))
     )
$$;
revoke all on function public._coordinator_eligible_core(uuid, uuid) from public, anon, authenticated;
grant execute on function public._coordinator_eligible_core(uuid, uuid) to service_role;

-- The caller-facing check: a signed-in user may only ask about their OWN tenant (otherwise this
-- would be an oracle for another organisation's roles). Service-role / cron callers (no auth.uid())
-- are not limited.
create or replace function public._coordinator_eligible(_tenant uuid, _user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select (auth.uid() is null or _tenant = public.get_user_tenant_id(auth.uid()))
     and public._coordinator_eligible_core(_tenant, _user)
$$;
revoke all on function public._coordinator_eligible(uuid, uuid) from public, anon;
-- authenticated needs EXECUTE: the coordinator_assignments write policy below evaluates it.
grant execute on function public._coordinator_eligible(uuid, uuid) to authenticated, service_role;

-- Direct table writes (managers only, since 20260926100000) must also name an eligible coordinator.
drop policy if exists coordinator_assignments_manager_write on public.coordinator_assignments;
create policy coordinator_assignments_manager_write on public.coordinator_assignments for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
              or public.has_role(auth.uid(), 'platform_admin'::app_role)))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
              or public.has_role(auth.uid(), 'platform_admin'::app_role))
         and exists (select 1 from public.clients c where c.id = coordinator_assignments.client_id and c.tenant_id = coordinator_assignments.tenant_id)
         and exists (select 1 from public.profiles p where p.id = coordinator_assignments.user_id and p.tenant_id = coordinator_assignments.tenant_id)
         and public._coordinator_eligible(coordinator_assignments.tenant_id, coordinator_assignments.user_id));

-- =============================================================================================
-- 3. manager RPCs
-- =============================================================================================
-- The caller's tenant when they manage it; otherwise an error.
create or replace function public._coordination_manager_tenant()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor() then raise exception 'not_authorised' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  return v_tenant;
end;
$$;
revoke all on function public._coordination_manager_tenant() from public, anon, authenticated;

create or replace function public._coordination_person_name(_uid uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select coalesce((select nullif(btrim(p.full_name), '') from public.profiles p where p.id = _uid),
                  (select nullif(btrim(u.email), '') from auth.users u where u.id = _uid),
                  'A team member')
$$;
revoke all on function public._coordination_person_name(uuid) from public, anon, authenticated;

create or replace function public._coordination_audit(_tenant uuid, _action text, _entity_type text, _entity uuid, _old jsonb, _new jsonb)
returns void
language sql
volatile
security definer
set search_path = public, pg_catalog
as $$
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (_tenant, auth.uid(), _action, _entity_type, _entity, _old, _new)
$$;
revoke all on function public._coordination_audit(uuid, text, text, uuid, jsonb, jsonb) from public, anon, authenticated;

create or replace function public._coordination_status(_a public.coordinator_assignments)
returns text
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select case
    when _a.ended_at is not null then 'ended'
    when _a.is_active then 'current'
    when _a.start_date > (now() at time zone public.tenant_tz(_a.tenant_id))::date then 'upcoming'
    else 'ended' end
$$;
revoke all on function public._coordination_status(public.coordinator_assignments) from public, anon, authenticated;

create or replace function public.coordinator_candidates()
returns table(user_id uuid, full_name text, email text, role_label text, is_designated boolean,
              eligible boolean, needs_designation boolean, open_assignments integer)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._coordination_manager_tenant();
begin
  return query
  select p.id,
         coalesce(nullif(btrim(p.full_name), ''), u.email::text, 'Unnamed'),
         u.email::text,
         case when exists (select 1 from public.user_roles r where r.user_id = p.id and r.role = 'company_admin'::app_role) then 'Company admin'
              when exists (select 1 from public.user_roles r where r.user_id = p.id and r.role = 'manager'::app_role) then 'Manager'
              else 'Employee' end,
         exists (select 1 from public.coordinator_designations d where d.tenant_id = v_tenant and d.user_id = p.id and d.revoked_at is null),
         public._coordinator_eligible(v_tenant, p.id),
         not exists (select 1 from public.user_roles r where r.user_id = p.id and r.role in ('manager'::app_role, 'company_admin'::app_role)),
         (select count(*)::int from public.coordinator_assignments ca
           where ca.user_id = p.id and ca.tenant_id = v_tenant and ca.ended_at is null)
    from public.profiles p
    left join auth.users u on u.id = p.id
   where p.tenant_id = v_tenant
     and exists (select 1 from public.user_roles r where r.user_id = p.id
                  and r.role in ('manager'::app_role, 'company_admin'::app_role, 'employee'::app_role))
     and not exists (select 1 from public.user_roles r where r.user_id = p.id
                      and r.role::text in ('auditor', 'client', 'family', 'viewer'))
   order by 2;
end;
$$;
revoke all on function public.coordinator_candidates() from public, anon;
grant execute on function public.coordinator_candidates() to authenticated;

create or replace function public.set_coordinator_designation(_user_id uuid, _designated boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._coordination_manager_tenant(); v_id uuid; v_open int;
begin
  if _user_id is null or _designated is null then raise exception 'invalid_input' using errcode = '22023'; end if;
  if not exists (select 1 from public.profiles p where p.id = _user_id and p.tenant_id = v_tenant) then
    raise exception 'user_not_in_tenant' using errcode = '42501';
  end if;
  if not exists (select 1 from public.user_roles r where r.user_id = _user_id and r.role = 'employee'::app_role)
     or exists (select 1 from public.user_roles r where r.user_id = _user_id and r.role::text in ('auditor', 'client', 'family', 'viewer')) then
    -- Managers / company admins are coordinators already; other roles never are.
    raise exception 'designation_not_applicable' using errcode = '22023',
      hint = 'Only employees are marked as coordinators. Managers and company admins can already coordinate.';
  end if;

  if _designated then
    insert into public.coordinator_designations (tenant_id, user_id, designated_by)
    values (v_tenant, _user_id, auth.uid())
    on conflict (tenant_id, user_id) do update
      set revoked_at = null, revoked_by = null,
          designated_by = case when coordinator_designations.revoked_at is null then coordinator_designations.designated_by else excluded.designated_by end,
          designated_at = case when coordinator_designations.revoked_at is null then coordinator_designations.designated_at else now() end
    returning id into v_id;
    perform public._coordination_audit(v_tenant, 'coordinator_designated', 'coordinator_designations', v_id, null,
      jsonb_build_object('user_id', _user_id));
    perform public._notify_user(v_tenant, _user_id, 'You can now coordinate participants',
      'A manager marked you as a support coordinator. Participants assigned to you will appear in Coordination.',
      'info', '/coordination');
  else
    select count(*) into v_open from public.coordinator_assignments ca
     where ca.user_id = _user_id and ca.tenant_id = v_tenant and ca.ended_at is null
       and (ca.is_active or ca.start_date > (now() at time zone public.tenant_tz(v_tenant))::date);
    if v_open > 0 then
      raise exception 'coordinator_has_open_assignments' using errcode = '22023',
        hint = 'End this person''s current and upcoming coordinator assignments first.';
    end if;
    update public.coordinator_designations
       set revoked_at = now(), revoked_by = auth.uid()
     where tenant_id = v_tenant and user_id = _user_id and revoked_at is null
    returning id into v_id;
    if v_id is not null then
      perform public._coordination_audit(v_tenant, 'coordinator_designation_revoked', 'coordinator_designations', v_id,
        jsonb_build_object('user_id', _user_id), null);
    end if;
  end if;
  return jsonb_build_object('user_id', _user_id, 'designated', _designated);
end;
$$;
revoke all on function public.set_coordinator_designation(uuid, boolean) from public, anon;
grant execute on function public.set_coordinator_designation(uuid, boolean) to authenticated;

create or replace function public.coordinator_assignment_list(_client_id uuid default null, _include_ended boolean default false)
returns table(id uuid, client_id uuid, client_name text, user_id uuid, coordinator_name text, program_type text,
              start_date date, end_date date, status text, notes text, assigned_by_name text, created_at timestamptz,
              ended_at timestamptz, ended_by_name text, end_reason text, coordinator_eligible boolean)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._coordination_manager_tenant();
begin
  return query
  select ca.id, ca.client_id, c.name, ca.user_id, public._coordination_person_name(ca.user_id), ca.program_type,
         ca.start_date, ca.end_date, public._coordination_status(ca), ca.notes,
         case when ca.assigned_by is not null then public._coordination_person_name(ca.assigned_by) end,
         ca.created_at, ca.ended_at,
         case when ca.ended_by is not null then public._coordination_person_name(ca.ended_by) end,
         ca.end_reason, public._coordinator_eligible(v_tenant, ca.user_id)
    from public.coordinator_assignments ca
    join public.clients c on c.id = ca.client_id and c.tenant_id = ca.tenant_id
   where ca.tenant_id = v_tenant
     and c.deleted_at is null
     and (_client_id is null or ca.client_id = _client_id)
     and (_include_ended or public._coordination_status(ca) <> 'ended')
   order by c.name, (public._coordination_status(ca) = 'ended'), ca.start_date desc;
end;
$$;
revoke all on function public.coordinator_assignment_list(uuid, boolean) from public, anon;
grant execute on function public.coordinator_assignment_list(uuid, boolean) to authenticated;

-- One assignment; shared by the single and bulk RPCs. Raises on any refusal.
create or replace function public._assign_coordinator_one(_tenant uuid, _client_id uuid, _user_id uuid,
                                                         _start date, _end date, _notes text)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare c record; v_program text; v_id uuid; v_today date := (now() at time zone public.tenant_tz(_tenant))::date;
begin
  select cl.id, cl.name, cl.segment into c from public.clients cl
   where cl.id = _client_id and cl.tenant_id = _tenant and cl.deleted_at is null;
  if c.id is null then raise exception 'client_not_found' using errcode = '42501'; end if;
  v_program := case when c.segment = 'aged_care' then 'aged_care' else 'ndis' end;

  -- An open row whose end date already passed is history: close it so the slot is free.
  update public.coordinator_assignments ca
     set ended_at = now(), ended_by = auth.uid(), end_reason = coalesce(ca.end_reason, 'Assignment period ended')
   where ca.user_id = _user_id and ca.client_id = _client_id and ca.program_type = v_program
     and ca.ended_at is null and ca.end_date is not null and ca.end_date < v_today;

  if exists (select 1 from public.coordinator_assignments ca
              where ca.user_id = _user_id and ca.client_id = _client_id and ca.program_type = v_program
                and ca.ended_at is null) then
    raise exception 'coordinator_already_assigned' using errcode = '23505';
  end if;

  insert into public.coordinator_assignments (tenant_id, user_id, client_id, program_type, start_date, end_date, notes, assigned_by)
  values (_tenant, _user_id, _client_id, v_program, _start, _end, nullif(btrim(_notes), ''), auth.uid())
  returning id into v_id;

  perform public._coordination_audit(_tenant, 'coordinator_assigned', 'coordinator_assignments', v_id, null,
    jsonb_build_object('client_id', _client_id, 'user_id', _user_id, 'program_type', v_program,
                       'start_date', _start, 'end_date', _end, 'notes', nullif(btrim(_notes), '')));
  return v_id;
end;
$$;
revoke all on function public._assign_coordinator_one(uuid, uuid, uuid, date, date, text) from public, anon, authenticated;

create or replace function public._coordination_check_inputs(_tenant uuid, _user_id uuid, _start date, _end date, _notes text)
returns void
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
begin
  if _user_id is null or _start is null then raise exception 'invalid_input' using errcode = '22023'; end if;
  if _end is not null and _end < _start then
    raise exception 'end_before_start' using errcode = '22023', hint = 'The end date must be on or after the start date.';
  end if;
  if _start < (now() at time zone public.tenant_tz(_tenant))::date - 366 then
    raise exception 'start_too_far_back' using errcode = '22023', hint = 'Back-dating is limited to one year.';
  end if;
  if _notes is not null and length(_notes) > 1000 then raise exception 'notes_too_long' using errcode = '22023'; end if;
  if not public._coordinator_eligible(_tenant, _user_id) then
    raise exception 'not_an_eligible_coordinator' using errcode = '42501',
      hint = 'Coordinators are managers, company admins, or employees a manager has marked as a coordinator.';
  end if;
end;
$$;
revoke all on function public._coordination_check_inputs(uuid, uuid, date, date, text) from public, anon, authenticated;

create or replace function public._coordination_window_text(_start date, _end date)
returns text
language sql
immutable
set search_path = pg_catalog
as $$
  select 'from ' || to_char(_start, 'FMDD Mon YYYY') || coalesce(' to ' || to_char(_end, 'FMDD Mon YYYY'), '')
$$;

create or replace function public.assign_coordinator(_client_id uuid, _user_id uuid, _start_date date default null,
                                                     _end_date date default null, _notes text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._coordination_manager_tenant(); v_start date; v_id uuid; v_name text; a public.coordinator_assignments;
begin
  v_start := coalesce(_start_date, (now() at time zone public.tenant_tz(v_tenant))::date);
  perform public._coordination_check_inputs(v_tenant, _user_id, v_start, _end_date, _notes);
  v_id := public._assign_coordinator_one(v_tenant, _client_id, _user_id, v_start, _end_date, _notes);
  select * into a from public.coordinator_assignments where id = v_id;
  select name into v_name from public.clients where id = _client_id;
  perform public._notify_user(v_tenant, _user_id, 'Participant added to your caseload',
    v_name || ' — you are their coordinator ' || public._coordination_window_text(a.start_date, a.end_date) || '.',
    'info', '/coordination?client=' || _client_id::text);
  return jsonb_build_object('id', v_id, 'status', public._coordination_status(a));
end;
$$;
revoke all on function public.assign_coordinator(uuid, uuid, date, date, text) from public, anon;
grant execute on function public.assign_coordinator(uuid, uuid, date, date, text) to authenticated;

create or replace function public.assign_coordinator_bulk(_client_ids uuid[], _user_id uuid, _start_date date default null,
                                                          _end_date date default null, _notes text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._coordination_manager_tenant(); v_start date; v_cid uuid; v_id uuid;
        v_assigned jsonb := '[]'::jsonb; v_skipped jsonb := '[]'::jsonb; v_names text[] := '{}';
begin
  if _client_ids is null or cardinality(_client_ids) = 0 then raise exception 'no_clients_selected' using errcode = '22023'; end if;
  if cardinality(_client_ids) > 200 then raise exception 'too_many_clients' using errcode = '22023'; end if;
  v_start := coalesce(_start_date, (now() at time zone public.tenant_tz(v_tenant))::date);
  perform public._coordination_check_inputs(v_tenant, _user_id, v_start, _end_date, _notes);
  foreach v_cid in array (select array_agg(distinct x) from unnest(_client_ids) x) loop
    begin
      v_id := public._assign_coordinator_one(v_tenant, v_cid, _user_id, v_start, _end_date, _notes);
      v_assigned := v_assigned || jsonb_build_array(jsonb_build_object('client_id', v_cid, 'id', v_id));
      v_names := v_names || (select name from public.clients where id = v_cid);
    exception when others then
      if sqlerrm in ('coordinator_already_assigned', 'client_not_found') then
        v_skipped := v_skipped || jsonb_build_array(jsonb_build_object('client_id', v_cid, 'reason', sqlerrm));
      else
        raise;
      end if;
    end;
  end loop;
  if jsonb_array_length(v_assigned) > 0 then
    perform public._notify_user(v_tenant, _user_id,
      case when jsonb_array_length(v_assigned) = 1 then 'Participant added to your caseload'
           else jsonb_array_length(v_assigned) || ' participants added to your caseload' end,
      array_to_string(v_names[1:5], ', ') || case when cardinality(v_names) > 5 then ' and ' || (cardinality(v_names) - 5) || ' more' else '' end
        || ' — ' || public._coordination_window_text(v_start, _end_date) || '.',
      'info', '/coordination');
  end if;
  return jsonb_build_object('assigned', v_assigned, 'skipped', v_skipped);
end;
$$;
revoke all on function public.assign_coordinator_bulk(uuid[], uuid, date, date, text) from public, anon;
grant execute on function public.assign_coordinator_bulk(uuid[], uuid, date, date, text) to authenticated;

create or replace function public.update_coordinator_assignment(_assignment_id uuid, _start_date date, _end_date date, _notes text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._coordination_manager_tenant(); a public.coordinator_assignments; n public.coordinator_assignments; v_name text;
begin
  select * into a from public.coordinator_assignments where id = _assignment_id and tenant_id = v_tenant for update;
  if a.id is null then raise exception 'assignment_not_found' using errcode = '42501'; end if;
  if a.ended_at is not null then raise exception 'assignment_ended' using errcode = '22023', hint = 'Assign the coordinator again instead.'; end if;
  if _start_date is null then raise exception 'invalid_input' using errcode = '22023'; end if;
  if _end_date is not null and _end_date < _start_date then
    raise exception 'end_before_start' using errcode = '22023', hint = 'The end date must be on or after the start date.';
  end if;
  if _notes is not null and length(_notes) > 1000 then raise exception 'notes_too_long' using errcode = '22023'; end if;
  if _start_date < a.start_date and _start_date < (now() at time zone public.tenant_tz(v_tenant))::date - 366 then
    raise exception 'start_too_far_back' using errcode = '22023', hint = 'Back-dating is limited to one year.';
  end if;
  -- Changing the window of someone who is no longer eligible would extend access they should not have.
  if (_start_date < a.start_date
      or (_end_date is distinct from a.end_date and (_end_date is null or (a.end_date is not null and _end_date > a.end_date))))
     and not public._coordinator_eligible(v_tenant, a.user_id) then
    raise exception 'not_an_eligible_coordinator' using errcode = '42501';
  end if;

  update public.coordinator_assignments
     set start_date = _start_date, end_date = _end_date, notes = nullif(btrim(_notes), '')
   where id = a.id
  returning * into n;

  perform public._coordination_audit(v_tenant, 'coordinator_assignment_updated', 'coordinator_assignments', a.id,
    jsonb_build_object('start_date', a.start_date, 'end_date', a.end_date, 'notes', a.notes),
    jsonb_build_object('start_date', n.start_date, 'end_date', n.end_date, 'notes', n.notes));
  if a.start_date is distinct from n.start_date or a.end_date is distinct from n.end_date then
    select name into v_name from public.clients where id = a.client_id;
    perform public._notify_user(v_tenant, a.user_id, 'Coordination dates changed',
      v_name || ' — you are now their coordinator ' || public._coordination_window_text(n.start_date, n.end_date) || '.',
      'info', '/coordination?client=' || a.client_id::text);
  end if;
  return jsonb_build_object('id', n.id, 'status', public._coordination_status(n));
end;
$$;
revoke all on function public.update_coordinator_assignment(uuid, date, date, text) from public, anon;
grant execute on function public.update_coordinator_assignment(uuid, date, date, text) to authenticated;

create or replace function public.end_coordinator_assignment(_assignment_id uuid, _reason text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._coordination_manager_tenant(); a public.coordinator_assignments; n public.coordinator_assignments;
        v_name text; v_today date := (now() at time zone public.tenant_tz(v_tenant))::date;
begin
  if _reason is not null and length(_reason) > 500 then raise exception 'reason_too_long' using errcode = '22023'; end if;
  select * into a from public.coordinator_assignments where id = _assignment_id and tenant_id = v_tenant for update;
  if a.id is null then raise exception 'assignment_not_found' using errcode = '42501'; end if;
  if a.ended_at is not null then raise exception 'assignment_ended' using errcode = '22023'; end if;

  update public.coordinator_assignments
     set ended_at = now(), ended_by = auth.uid(), end_reason = nullif(btrim(_reason), ''),
         -- The record shows the last day coordinated; an upcoming assignment that never started
         -- keeps its start date as its (empty) window.
         end_date = greatest(start_date, least(coalesce(end_date, v_today), v_today))
   where id = a.id
  returning * into n;

  perform public._coordination_audit(v_tenant, 'coordinator_unassigned', 'coordinator_assignments', a.id,
    jsonb_build_object('client_id', a.client_id, 'user_id', a.user_id, 'start_date', a.start_date, 'end_date', a.end_date),
    jsonb_build_object('ended_at', n.ended_at, 'end_date', n.end_date, 'end_reason', n.end_reason));
  select name into v_name from public.clients where id = a.client_id;
  perform public._notify_user(v_tenant, a.user_id, 'Participant removed from your caseload',
    v_name || ' is no longer on your caseload' || coalesce(' — ' || nullif(btrim(_reason), ''), '') || '.',
    'warning', '/coordination');
  return jsonb_build_object('id', n.id, 'status', public._coordination_status(n));
end;
$$;
revoke all on function public.end_coordinator_assignment(uuid, text) from public, anon;
grant execute on function public.end_coordinator_assignment(uuid, text) to authenticated;

-- =============================================================================================
-- 4. coordinator reads
-- =============================================================================================
-- The caller holds an ACTIVE assignment for this client in their own tenant (same rule as
-- can_write_client_plan's coordinator branch).
create or replace function public._is_client_coordinator(_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select auth.uid() is not null and _client_id is not null
     and exists (select 1 from public.coordinator_assignments ca
                   join public.clients c on c.id = ca.client_id and c.tenant_id = ca.tenant_id
                  where ca.client_id = _client_id and ca.user_id = auth.uid() and ca.is_active
                    and c.deleted_at is null
                    and ca.tenant_id = public.get_user_tenant_id(auth.uid()))
$$;
revoke all on function public._is_client_coordinator(uuid) from public, anon;
grant execute on function public._is_client_coordinator(uuid) to authenticated;

create or replace function public._coordination_client_gate(_client_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid;
begin
  if auth.uid() is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public._is_client_coordinator(_client_id) then
    raise exception 'not_your_participant' using errcode = '42501',
      hint = 'Only the participant''s assigned coordinator can open their coordination record.';
  end if;
  select c.tenant_id into v_tenant from public.clients c where c.id = _client_id;
  return v_tenant;
end;
$$;
revoke all on function public._coordination_client_gate(uuid) from public, anon, authenticated;

create or replace function public.my_coordination_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  return jsonb_build_object(
    'active_assignments', (select count(*)::int from public.coordinator_assignments ca join public.clients c on c.id = ca.client_id
                            where ca.user_id = v_uid and ca.tenant_id = v_tenant and ca.is_active and c.deleted_at is null),
    'upcoming_assignments', (select count(*)::int from public.coordinator_assignments ca join public.clients c on c.id = ca.client_id
                              where ca.user_id = v_uid and ca.tenant_id = v_tenant and ca.ended_at is null and not ca.is_active
                                and ca.start_date > (now() at time zone public.tenant_tz(v_tenant))::date and c.deleted_at is null),
    'is_support_worker', exists (select 1 from public.employees e where e.user_id = v_uid and e.tenant_id = v_tenant
                                  and e.deleted_at is null and coalesce(e.is_active, true)),
    'is_designated', exists (select 1 from public.coordinator_designations d where d.user_id = v_uid and d.tenant_id = v_tenant and d.revoked_at is null));
end;
$$;
revoke all on function public.my_coordination_access() from public, anon;
grant execute on function public.my_coordination_access() to authenticated;

create or replace function public.coordinator_caseload()
returns table(client_id uuid, client_name text, preferred_name text, segment text, assignment_id uuid,
              assignment_status text, start_date date, end_date date,
              plan_id uuid, plan_status text, plan_review_status text, plan_start_date date, plan_end_date date,
              days_to_plan_end integer, goals_active integer, goals_achieved integer, active_medications integer,
              open_incidents integer, last_note_at timestamptz, alerts jsonb)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_today date;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then return; end if;
  v_today := (now() at time zone public.tenant_tz(v_tenant))::date;
  return query
  with mine as (
    select distinct on (ca.client_id) ca.*
      from public.coordinator_assignments ca
     where ca.user_id = v_uid and ca.tenant_id = v_tenant and ca.ended_at is null
       and (ca.is_active or ca.start_date > v_today)
     order by ca.client_id, ca.is_active desc, ca.start_date
  ), base as (
    select c.id cid, c.name, c.preferred_name pname, c.segment seg, m.id aid,
           case when m.is_active then 'current' else 'upcoming' end astatus, m.start_date sd, m.end_date ed,
           cp.id pid, cp.status pst, cp.review_status prs, cp.plan_start_date pstart, cp.plan_end_date pend,
           pp.pending_id,
           (select count(*)::int from public.care_plan_goals g where g.care_plan_id = cp.id and g.status = 'active') ga,
           (select count(*)::int from public.care_plan_goals g where g.care_plan_id = cp.id and g.status = 'achieved') gach,
           (select count(*)::int from public.medications md where md.client_id = c.id and coalesce(md.is_active, true)) meds,
           (select count(*)::int from public.incidents i where i.client_id = c.id and i.tenant_id = v_tenant
              and coalesce(i.status, 'open') not in ('closed', 'resolved')) inc,
           (select max(n.created_at) from public.client_notes n where n.client_id = c.id) lastnote
      from mine m
      join public.clients c on c.id = m.client_id and c.tenant_id = v_tenant and c.deleted_at is null
      left join lateral (
        select p.* from public.care_plans p
         where p.client_id = c.id and p.status = 'active' and coalesce(p.review_status, 'active') <> 'pending_review'
         order by p.plan_start_date desc nulls last, p.created_at desc limit 1) cp on true
      left join lateral (
        select p.id pending_id from public.care_plans p
         where p.client_id = c.id and p.review_status = 'pending_review' limit 1) pp on true
  )
  select b.cid, b.name, b.pname, b.seg, b.aid, b.astatus, b.sd, b.ed,
         b.pid, b.pst, b.prs, b.pstart, b.pend,
         case when b.pend is not null then (b.pend - v_today)::int end,
         coalesce(b.ga, 0), coalesce(b.gach, 0), b.meds, b.inc, b.lastnote,
         (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
            select jsonb_build_object('code', 'no_active_plan', 'severity', 'high', 'label', 'No active care plan') x
             where b.pid is null
            union all
            select jsonb_build_object('code', 'plan_ended', 'severity', 'high',
                     'label', 'Plan ended ' || to_char(b.pend, 'FMDD Mon YYYY'))
             where b.pend is not null and b.pend < v_today
            union all
            select jsonb_build_object('code', 'plan_ending', 'severity', case when b.pend - v_today <= 30 then 'high' else 'medium' end,
                     'label', 'Plan ends in ' || (b.pend - v_today) || ' day' || case when b.pend - v_today = 1 then '' else 's' end)
             where b.pend is not null and b.pend >= v_today and b.pend - v_today <= 60
            union all
            select jsonb_build_object('code', 'plan_pending_review', 'severity', 'medium', 'label', 'Uploaded plan waiting for manager approval')
             where b.pending_id is not null
            union all
            select jsonb_build_object('code', 'no_goals', 'severity', 'medium', 'label', 'Plan has no active goals')
             where b.pid is not null and coalesce(b.ga, 0) = 0
            union all
            select jsonb_build_object('code', 'open_incidents', 'severity', 'high',
                     'label', b.inc || ' open incident' || case when b.inc = 1 then '' else 's' end)
             where b.inc > 0
            union all
            select jsonb_build_object('code', 'assignment_ending', 'severity', 'low',
                     'label', 'Your coordination ends ' || to_char(b.ed, 'FMDD Mon YYYY'))
             where b.ed is not null and b.astatus = 'current' and b.ed - v_today <= 14
          ) al)
    from base b
   order by (b.astatus = 'upcoming'), b.name;
end;
$$;
revoke all on function public.coordinator_caseload() from public, anon;
grant execute on function public.coordinator_caseload() to authenticated;

create or replace function public.coordinator_client_overview(_client_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._coordination_client_gate(_client_id); c record; a record; v_funding jsonb; v_allergies jsonb;
begin
  select cl.id, cl.name, cl.preferred_name, cl.segment, cl.date_of_birth, cl.primary_disability, cl.ndis_number_mask,
         cl.aged_care_number_mask, cl.plan_management_type::text pmt, cl.phone, cl.email, cl.city, cl.state
    into c from public.clients cl where cl.id = _client_id;
  select ca.id, ca.start_date, ca.end_date, ca.program_type, ca.notes into a
    from public.coordinator_assignments ca
   where ca.client_id = _client_id and ca.user_id = auth.uid() and ca.is_active
   order by ca.start_date limit 1;
  -- Funding is shown READ-ONLY: funding buckets stay a manager decision (20260929000100).
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', fb.id, 'category', fb.category_name, 'code', fb.category_code, 'segment', fb.segment,
           'allocated', fb.allocated_amount, 'spent', fb.spent_amount, 'committed', fb.committed_amount,
           'remaining', fb.allocated_amount - coalesce(fb.spent_amount, 0) - coalesce(fb.committed_amount, 0),
           'effective_from', fb.effective_from, 'effective_until', fb.effective_until, 'care_plan_id', fb.care_plan_id)
           order by fb.category_name), '[]'::jsonb)
    into v_funding
    from public.funding_buckets fb
   where fb.client_id = _client_id and fb.tenant_id = v_tenant and fb.is_active;
  select coalesce(jsonb_agg(jsonb_build_object('allergen', al.allergen, 'severity', al.severity, 'reaction', al.reaction)
           order by al.allergen), '[]'::jsonb)
    into v_allergies
    from public.client_allergies al where al.client_id = _client_id and al.ended_at is null;
  return jsonb_build_object(
    'client', jsonb_build_object('id', c.id, 'name', c.name, 'preferred_name', c.preferred_name, 'segment', c.segment,
      'date_of_birth', c.date_of_birth, 'primary_disability', c.primary_disability,
      'identifier_mask', coalesce(c.ndis_number_mask, c.aged_care_number_mask), 'plan_management_type', c.pmt,
      'phone', c.phone, 'email', c.email, 'city', c.city, 'state', c.state),
    'assignment', jsonb_build_object('id', a.id, 'start_date', a.start_date, 'end_date', a.end_date,
      'program_type', a.program_type, 'notes', a.notes),
    'funding', v_funding,
    'allergies', v_allergies);
end;
$$;
revoke all on function public.coordinator_client_overview(uuid) from public, anon;
grant execute on function public.coordinator_client_overview(uuid) to authenticated;

create or replace function public.coordinator_client_timeline(_client_id uuid, _limit integer default 100)
returns table(kind text, item_id uuid, occurred_at timestamptz, title text, body text, author text)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._coordination_client_gate(_client_id); v_lim int := least(greatest(coalesce(_limit, 100), 1), 300);
begin
  return query
  select * from (
    select 'note'::text, n.id, n.created_at,
           initcap(replace(coalesce(n.note_type, 'general'), '_', ' ')) || ' note',
           n.content,
           case when n.author_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                then public._coordination_person_name(n.author_id::uuid) end
      from public.client_notes n
     where n.client_id = _client_id and n.tenant_id = v_tenant
    union all
    select 'visit'::text, s.id,
           coalesce(s.completed_at, (s.shift_date + coalesce(s.start_time, time '00:00')) at time zone public.tenant_tz(v_tenant)),
           coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''), 'Support visit') || ' — ' || replace(s.status, '_', ' '),
           to_char(s.shift_date, 'FMDD Mon YYYY') || coalesce(' · ' || to_char(s.start_time, 'HH24:MI') || '–' || to_char(s.end_time, 'HH24:MI'), ''),
           e.full_name
      from public.client_shifts s left join public.employees e on e.id = s.employee_id
     where s.client_id = _client_id and s.tenant_id = v_tenant
       and s.shift_date <= (now() at time zone public.tenant_tz(v_tenant))::date
    union all
    select 'incident'::text, i.id, coalesce(i.occurred_at, i.reported_at, i.created_at),
           'Incident — ' || initcap(replace(coalesce(i.incident_type, 'other'), '_', ' ')) || coalesce(' (' || i.severity || ')', ''),
           i.description || coalesce(' · Status: ' || replace(i.status, '_', ' '), ''),
           null::text
      from public.incidents i
     where i.client_id = _client_id and i.tenant_id = v_tenant
  ) t
  order by 3 desc nulls last
  limit v_lim;
end;
$$;
revoke all on function public.coordinator_client_timeline(uuid, integer) from public, anon;
grant execute on function public.coordinator_client_timeline(uuid, integer) to authenticated;

-- =============================================================================================
-- 5. allergies readable by the assigned coordinator
-- =============================================================================================
drop policy if exists client_allergies_read on public.client_allergies;
create policy client_allergies_read on public.client_allergies for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid()) or public.my_employee_id() is null or public.is_my_client(client_id)
              or public._is_client_coordinator(client_id)));

-- =============================================================================================
-- 6. goals and funded supports: a coordinator amends, never deletes
-- =============================================================================================
-- Release #40 gated DELETE of care_plan_goals / care_plan_supports on can_write_care_plan, which
-- includes the assigned coordinator. The owner's rule is "amend, not delete" for the plan, its goals,
-- its supports and the medication chart, so deleting a goal or a support line is now staff-only, the
-- same as care plans and medications (can_delete_client_plan). A coordinator retires a goal by
-- setting its status (discontinued / achieved). No app path deletes these rows as a non-manager.
create or replace function public.can_delete_care_plan(_care_plan_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select public.can_delete_client_plan((select cp.client_id from public.care_plans cp where cp.id = _care_plan_id))
$$;
revoke all on function public.can_delete_care_plan(uuid) from public, anon;
grant execute on function public.can_delete_care_plan(uuid) to authenticated, service_role;

drop policy if exists clinical_plan_write_delete on public.care_plan_goals;
create policy clinical_plan_write_delete on public.care_plan_goals as restrictive for delete to authenticated
  using (public.can_delete_care_plan(care_plan_id));
drop policy if exists clinical_plan_write_delete on public.care_plan_supports;
create policy clinical_plan_write_delete on public.care_plan_supports as restrictive for delete to authenticated
  using (public.can_delete_care_plan(care_plan_id));

-- =============================================================================================
-- 7. losing eligibility ends the assignment
-- =============================================================================================
-- is_active is what grants plan / medication writes (can_write_client_plan), the mobile portal and
-- job-board approvals. Eligibility is only checked when a manager ASSIGNS, so without this a
-- coordinator who is later demoted (manager -> employee without the coordinator mark), given a
-- viewer / auditor / client / family role, or moved out of the tenant would keep writing the
-- participant's plan. Any change to a user's roles, tenant or coordinator mark re-checks their open
-- assignments at COMMIT (deferred, so a role swap done as delete + insert is judged on the end
-- state) and ends the ones they may no longer hold — audited, and the coordinator is told.
create or replace function public._end_ineligible_coordinator_assignments(_user uuid)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare r record; v_n int := 0; v_today date; v_name text;
begin
  if _user is null then return 0; end if;
  for r in
    select ca.* from public.coordinator_assignments ca
     where ca.user_id = _user and ca.ended_at is null
       and not public._coordinator_eligible_core(ca.tenant_id, _user)
     for update
  loop
    v_today := (now() at time zone public.tenant_tz(r.tenant_id))::date;
    update public.coordinator_assignments
       set ended_at = now(), ended_by = auth.uid(), end_reason = 'No longer eligible to coordinate',
           end_date = greatest(start_date, least(coalesce(end_date, v_today), v_today))
     where id = r.id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (r.tenant_id, auth.uid(), 'coordinator_unassigned', 'coordinator_assignments', r.id,
            jsonb_build_object('client_id', r.client_id, 'user_id', r.user_id, 'start_date', r.start_date, 'end_date', r.end_date),
            jsonb_build_object('end_reason', 'No longer eligible to coordinate', 'automatic', true));
    select name into v_name from public.clients where id = r.client_id;
    perform public._notify_user(r.tenant_id, _user, 'Participant removed from your caseload',
      coalesce(v_name, 'A participant') || ' is no longer on your caseload — your role no longer allows coordinating.',
      'warning', '/coordination');
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public._end_ineligible_coordinator_assignments(uuid) from public, anon, authenticated;

create or replace function public.tg_coordinator_eligibility_changed()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  if tg_table_name = 'profiles' then
    perform public._end_ineligible_coordinator_assignments(coalesce(new.id, old.id));
  else
    perform public._end_ineligible_coordinator_assignments(coalesce(new.user_id, old.user_id));
  end if;
  return null;
end;
$$;
revoke all on function public.tg_coordinator_eligibility_changed() from public, anon, authenticated;

drop trigger if exists trg_coordinator_eligibility_roles on public.user_roles;
create constraint trigger trg_coordinator_eligibility_roles
  after insert or update or delete on public.user_roles
  deferrable initially deferred
  for each row execute function public.tg_coordinator_eligibility_changed();

drop trigger if exists trg_coordinator_eligibility_profile on public.profiles;
create constraint trigger trg_coordinator_eligibility_profile
  after update of tenant_id on public.profiles
  deferrable initially deferred
  for each row execute function public.tg_coordinator_eligibility_changed();

drop trigger if exists trg_coordinator_eligibility_designation on public.coordinator_designations;
create constraint trigger trg_coordinator_eligibility_designation
  after update or delete on public.coordinator_designations
  deferrable initially deferred
  for each row execute function public.tg_coordinator_eligibility_changed();

select public._attach_auditor_write_block();
