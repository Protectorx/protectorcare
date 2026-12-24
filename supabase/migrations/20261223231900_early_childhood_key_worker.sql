-- R06: early childhood key worker teams.
--
-- What the rules say (primary sources, read 23 Dec 2026):
--   * The NDIA's early childhood approach is for children younger than 6 with developmental delay or younger than 9
--     with disability (ndis.gov.au, Guide to the early childhood approach, updated 8 Dec 2026).
--   * The NDIA's early childhood approach guideline (25 Nov 2026) says early intervention works best when the
--     professionals work as one team with the family, with one of them as the family's main contact (a key worker),
--     who works with the family using strategies the whole team developed and helps coordinate the child's services.
--   * NDIS Practice Standards, Early Childhood Supports module (NDIS Commission, updated 10 Oct 2024), Collaboration:
--     if the family wishes to have a key worker, the provider works with the family to find a suitable one and
--     coordinates the team around the child. Outcome-based approach: outcomes are measured and reported to the family.
--   * How to write an early childhood provider report (ndis.gov.au, updated 4 Dec 2026): the report gives the child's
--     NDIS number, when services started, the practitioners' qualifications, the people in the child's life who were
--     involved, and baseline and outcome measures per goal. The NDIA's report writing guidance asks a key worker to
--     write the report and name the other team members and their qualifications.
--   * Pricing (NDIS Pricing Schedule 2026-27, effective 1 Dec 2026): no separate key worker item, and the claiming
--     guidance is not yet published, so nothing here bills.
--
-- What this adds:
--   1. A child's early childhood team is their care team: client_assignments rows that carry a discipline (and the
--      practitioner's qualification). One active member may be the key worker: an NDIS client younger than 9, with a
--      date of birth, in the organisation's own dates. Only staff change the team (set_ec_team_member); SEC1 limits
--      direct writes to client_assignments to staff as well.
--   2. ec_goal_parts: each care plan goal split into what each discipline works on, with who leads it and the everyday
--      routine the family practises it in. Written by staff or the child's key worker.
--   3. ec_team_reports and ec_report_contributions: the key worker (or staff) opens a report for a period, each team
--      member adds their discipline's progress per goal (with optional baseline and outcome measures and
--      recommendations), and the key worker writes the summary and finalises it. Finalising stores the collated team,
--      goals and contributions as they stood, so the final report reads as it was signed off.
--   No client role writes these tables directly: every write goes through the SECURITY DEFINER functions below, each
--   tied to the caller's organisation and role. Staff, office readers and the child's team members read them.

-- ===================================================================================================================
-- 1. The team: discipline, qualification and key worker on client_assignments
-- ===================================================================================================================
create or replace function public._ec_disciplines()
returns text[]
language sql immutable
set search_path to 'public', 'pg_catalog'
as $$
  select array['speech_pathology', 'occupational_therapy', 'physiotherapy', 'psychology', 'early_childhood_teacher',
               'social_work', 'dietetics', 'audiology', 'nursing', 'other']::text[];
$$;

alter table public.client_assignments
  add column if not exists discipline text,
  add column if not exists qualification text,
  add column if not exists is_key_worker boolean not null default false,
  add column if not exists key_worker_since timestamptz;

alter table public.client_assignments drop constraint if exists client_assignments_discipline_check;
alter table public.client_assignments add constraint client_assignments_discipline_check
  check (discipline is null or discipline = any (public._ec_disciplines()));
alter table public.client_assignments drop constraint if exists client_assignments_qualification_check;
alter table public.client_assignments add constraint client_assignments_qualification_check
  check (qualification is null or char_length(qualification) <= 200);

create unique index if not exists client_assignments_one_key_worker
  on public.client_assignments (client_id) where is_key_worker;

comment on column public.client_assignments.discipline is
  'R06: the discipline this practitioner brings to the child''s early childhood team; null = not on that team.';
comment on column public.client_assignments.is_key_worker is
  'R06: the family''s key worker (one per child, an NDIS client younger than 9). Cleared when the assignment ends.';

-- Enforced on every write path, direct or through set_ec_team_member.
create or replace function public.tg_client_assignment_key_worker()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  c record;
  v_age int;
  v_team_old boolean;
  v_team_new boolean;
begin
  -- Only staff (or the server itself, with no signed-in user) write a row on a child's early childhood team, whatever
  -- path the write takes. A worker's login cannot give a row a discipline, a qualification or the key worker role, nor
  -- change, end or delete a row that has one. This holds with or without SEC1, which limits every client_assignments
  -- write to staff; rows with no discipline are SEC1's alone.
  if auth.uid() is not null and not public.is_tenant_staff(auth.uid()) then
    v_team_new := tg_op <> 'DELETE' and (new.discipline is not null or new.qualification is not null
                                         or new.is_key_worker or new.key_worker_since is not null);
    v_team_old := tg_op <> 'INSERT' and (old.discipline is not null or old.qualification is not null
                                         or old.is_key_worker or old.key_worker_since is not null);
    if v_team_old or v_team_new then
      raise exception 'ec_not_staff: only a manager or administrator can change the child''s team' using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  -- An ended assignment leaves the early childhood team: no key worker role, no discipline, no qualification. Adding
  -- the person again starts afresh.
  if not new.is_active then
    new.is_key_worker := false;
    new.discipline := null;
    new.qualification := null;
  end if;
  if not new.is_key_worker then
    new.key_worker_since := null;
    return new;
  end if;
  if new.discipline is null then
    raise exception 'ec_key_worker_needs_discipline: the key worker needs a discipline' using errcode = '22023';
  end if;
  -- Eligibility is checked when someone becomes key worker, not on every later edit (a child who turns 9 keeps the
  -- record until the office changes it).
  if tg_op = 'INSERT' or not old.is_key_worker or old.client_id is distinct from new.client_id
     or old.employee_id is distinct from new.employee_id then
    select cl.segment, cl.date_of_birth, cl.tenant_id into c from public.clients cl where cl.id = new.client_id;
    if c.tenant_id is distinct from new.tenant_id then
      raise exception 'ec_not_found: client not found' using errcode = '22023';
    end if;
    if c.segment is distinct from 'ndis' then
      raise exception 'ec_not_ndis: the key worker role is for NDIS participants' using errcode = '22023';
    end if;
    if c.date_of_birth is null then
      raise exception 'ec_no_birth_date: record the child''s date of birth first' using errcode = '22023';
    end if;
    v_age := date_part('year', age((now() at time zone public.tenant_tz(new.tenant_id))::date, c.date_of_birth))::int;
    if v_age >= 9 then
      raise exception 'ec_child_too_old: a key worker can only be named for a child younger than 9' using errcode = '22023';
    end if;
    new.key_worker_since := now();
  else
    new.key_worker_since := old.key_worker_since;   -- kept by the server, never set by hand
  end if;
  -- The key worker writes the team's report, which must give their qualification (NDIA report guidance).
  if nullif(btrim(coalesce(new.qualification, '')), '') is null then
    raise exception 'ec_key_worker_needs_qualification: record the key worker''s qualification first' using errcode = '22023';
  end if;
  return new;
end $$;

drop trigger if exists trg_client_assignment_key_worker on public.client_assignments;
create trigger trg_client_assignment_key_worker
  before insert or update or delete on public.client_assignments
  for each row execute function public.tg_client_assignment_key_worker();

-- ===================================================================================================================
-- 2. Who the caller is on a child's team
-- ===================================================================================================================
-- The caller's discipline on the child's team (an active assignment with a discipline, an active employee record of
-- the caller's own organisation), or null.
create or replace function public._ec_member_discipline(_client uuid)
returns text
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select ca.discipline
    from public.client_assignments ca
    join public.employees e on e.id = ca.employee_id
   where ca.client_id = _client
     and ca.employee_id = public.my_employee_id()
     and ca.is_active
     and ca.discipline is not null
     and e.is_active
     and e.deleted_at is null
   limit 1;
$$;

create or replace function public._ec_is_key_worker(_client uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (
    select 1
      from public.client_assignments ca
      join public.employees e on e.id = ca.employee_id
     where ca.client_id = _client
       and ca.employee_id = public.my_employee_id()
       and ca.is_active
       and ca.is_key_worker
       and e.is_active
       and e.deleted_at is null);
$$;

-- Read rule for the early childhood tables: the caller's own organisation, and staff, an office reader or a member of
-- the child's team.
create or replace function public._ec_can_read(_client uuid, _tenant uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select _tenant is not null
     and _tenant = public.get_user_tenant_id(auth.uid())
     and (public.is_tenant_staff(auth.uid())
          or public._worker_scope_office_reader()
          or public._ec_member_discipline(_client) is not null);
$$;

-- The child a goal belongs to, when it is a reviewed goal on a live plan of the organisation (the goals the screens
-- and the collated report show); null otherwise.
create or replace function public._ec_goal_client(_goal uuid, _tenant uuid)
returns uuid
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select cp.client_id
    from public.care_plan_goals g
    join public.care_plans cp on cp.id = g.care_plan_id
    join public.clients c on c.id = cp.client_id
   where g.id = _goal and g.tenant_id = _tenant and cp.tenant_id = _tenant and c.tenant_id = _tenant
     and c.deleted_at is null
     and coalesce(cp.review_status, 'active') = 'active' and coalesce(g.review_status, 'active') = 'active'
     and coalesce(cp.status, 'active') in ('active', 'under_review');
$$;
revoke all on function public._ec_goal_client(uuid, uuid) from public, anon, authenticated;
grant execute on function public._ec_goal_client(uuid, uuid) to service_role;

revoke all on function public._ec_member_discipline(uuid) from public, anon;
revoke all on function public._ec_is_key_worker(uuid) from public, anon;
revoke all on function public._ec_can_read(uuid, uuid) from public, anon;
grant execute on function public._ec_member_discipline(uuid) to authenticated, service_role;
grant execute on function public._ec_is_key_worker(uuid) to authenticated, service_role;
grant execute on function public._ec_can_read(uuid, uuid) to authenticated, service_role;

-- ===================================================================================================================
-- 3. Tables
-- ===================================================================================================================
create table if not exists public.ec_goal_parts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  goal_id uuid not null references public.care_plan_goals(id) on delete cascade,
  discipline text not null check (discipline = any (public._ec_disciplines())),
  owner_employee_id uuid references public.employees(id) on delete set null,
  strategy text not null check (char_length(strategy) between 1 and 2000),
  routine text check (routine is null or char_length(routine) <= 500),
  status text not null default 'active' check (status in ('active', 'achieved', 'stopped')),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ec_goal_parts_goal_idx on public.ec_goal_parts (goal_id);
create index if not exists ec_goal_parts_client_idx on public.ec_goal_parts (tenant_id, client_id);

create table if not exists public.ec_team_reports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  period_start date not null,
  period_end date not null,
  status text not null default 'draft' check (status in ('draft', 'final')),
  summary text check (summary is null or char_length(summary) <= 8000),
  next_steps text check (next_steps is null or char_length(next_steps) <= 4000),
  people_involved text check (people_involved is null or char_length(people_involved) <= 1000),
  services_started date,
  collated jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finalised_by uuid,
  finalised_at timestamptz,
  check (period_end >= period_start and period_end - period_start <= 366),
  check ((status = 'final') = (finalised_at is not null))
);
create index if not exists ec_team_reports_client_idx on public.ec_team_reports (tenant_id, client_id, period_end desc);

create table if not exists public.ec_report_contributions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  report_id uuid not null references public.ec_team_reports(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  discipline text not null check (discipline = any (public._ec_disciplines())),
  goal_id uuid references public.care_plan_goals(id) on delete cascade,
  progress text not null check (char_length(progress) between 1 and 4000),
  baseline text check (baseline is null or char_length(baseline) <= 1000),
  outcome_measure text check (outcome_measure is null or char_length(outcome_measure) <= 1000),
  recommendations text check (recommendations is null or char_length(recommendations) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists ec_report_contributions_one_per_goal
  on public.ec_report_contributions (report_id, employee_id, (coalesce(goal_id, '00000000-0000-0000-0000-000000000000'::uuid)));
create index if not exists ec_report_contributions_report_idx on public.ec_report_contributions (report_id);

do $$
declare t text;
begin
  foreach t in array array['ec_goal_parts', 'ec_team_reports', 'ec_report_contributions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public._ec_can_read(client_id, tenant_id))',
                   t || '_read', t);
    execute format('drop trigger if exists trg_auditor_read_only on public.%I', t);
    execute format('create trigger trg_auditor_read_only before insert or update or delete or truncate on public.%I '
                   'for each statement execute function public.tg_block_auditor_writes()', t);
  end loop;
end $$;

-- A final report is a record: nothing changes or deletes it, or its contributions (not the service role, not a later
-- function). Deleting a goal or an employee may still cascade to a final report's contribution rows, because the report
-- keeps its collated snapshot, so what was signed off reads the same. Deleting the child is refused while it has a final
-- report: only a cascade from removing the whole organisation (its row already gone) passes.
create or replace function public.tg_ec_final_report_locked()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_report uuid;
begin
  if tg_table_name = 'ec_team_reports' then
    if old.status = 'final'
       and (tg_op = 'UPDATE' or exists (select 1 from public.tenants t where t.id = old.tenant_id)) then
      raise exception 'ec_report_final: a final report cannot be changed or deleted' using errcode = '22023';
    end if;
  elsif tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  else
    v_report := case when tg_op = 'INSERT' then new.report_id else old.report_id end;
    if exists (select 1 from public.ec_team_reports r where r.id = v_report and r.status = 'final')
       or (tg_op = 'UPDATE' and exists (select 1 from public.ec_team_reports r where r.id = new.report_id and r.status = 'final')) then
      raise exception 'ec_report_final: a final report''s contributions cannot change' using errcode = '22023';
    end if;
  end if;
  return coalesce(new, old);
end $$;
revoke all on function public.tg_ec_final_report_locked() from public, anon, authenticated;

drop trigger if exists trg_ec_final_report_locked on public.ec_team_reports;
create trigger trg_ec_final_report_locked
  before update or delete on public.ec_team_reports
  for each row execute function public.tg_ec_final_report_locked();
drop trigger if exists trg_ec_final_report_locked on public.ec_report_contributions;
create trigger trg_ec_final_report_locked
  before insert or update or delete on public.ec_report_contributions
  for each row execute function public.tg_ec_final_report_locked();

comment on table public.ec_goal_parts is
  'R06: a care plan goal split into what each discipline works on (strategy, everyday routine, who leads it). Written only by save_ec_goal_part.';
comment on table public.ec_team_reports is
  'R06: the early childhood team''s collated report for a period. Written only by open/finalise/delete_ec_team_report; collated holds the team, goals and contributions as finalised.';
comment on table public.ec_report_contributions is
  'R06: one team member''s input to a team report, per goal (or general). Written only by save_ec_report_contribution, by the member themself, while the report is a draft.';

-- ===================================================================================================================
-- 4. Writes
-- ===================================================================================================================
-- Staff add a practitioner to the child's early childhood team, change their discipline or qualification, or name
-- them key worker (which moves the role from whoever held it). A null discipline takes them off the early childhood
-- team but leaves the assignment itself; ending the assignment is the Assign Workers dialog's job.
create or replace function public.set_ec_team_member(
  p_client_id uuid, p_employee_id uuid, p_discipline text, p_qualification text, p_key_worker boolean)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_id uuid;
  v_qual text := nullif(btrim(coalesce(p_qualification, '')), '');
  v_kw boolean := coalesce(p_key_worker, false);
  v_emp_active boolean;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'ec_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'ec_not_staff: only a manager or administrator can change the child''s team' using errcode = '42501';
  end if;
  if not exists (select 1 from public.clients c
                  where c.id = p_client_id and c.tenant_id = v_tenant and c.deleted_at is null) then
    raise exception 'ec_not_found: client not found' using errcode = '22023';
  end if;
  select e.is_active into v_emp_active from public.employees e
   where e.id = p_employee_id and e.tenant_id = v_tenant and e.deleted_at is null;
  if v_emp_active is null then
    raise exception 'ec_not_found: worker not found' using errcode = '22023';
  end if;
  -- Someone whose employee record is inactive can only be taken off the team or stop being key worker, so the office
  -- can always clear a key worker who has left; nobody inactive is added, given a new discipline or named.
  if not v_emp_active and (v_kw or (p_discipline is not null and p_discipline is distinct from (
        select ca.discipline from public.client_assignments ca
         where ca.client_id = p_client_id and ca.employee_id = p_employee_id and ca.tenant_id = v_tenant and ca.is_active))) then
    raise exception 'ec_worker_inactive: this person''s employee record is inactive; they can only be taken off the team' using errcode = '22023';
  end if;
  if p_discipline is not null and not (p_discipline = any (public._ec_disciplines())) then
    raise exception 'ec_bad_discipline: unknown discipline %', p_discipline using errcode = '22023';
  end if;
  if char_length(coalesce(v_qual, '')) > 200 then
    raise exception 'ec_text_too_long: qualification' using errcode = '22023';
  end if;
  if v_kw and p_discipline is null then
    raise exception 'ec_key_worker_needs_discipline: the key worker needs a discipline' using errcode = '22023';
  end if;

  -- One change to a child's team at a time, so moving the key worker never leaves two or none by accident.
  perform pg_advisory_xact_lock(hashtext('ec_team'), hashtext(p_client_id::text));

  if v_kw then
    update public.client_assignments
       set is_key_worker = false, updated_at = now()
     where client_id = p_client_id and is_key_worker and employee_id <> p_employee_id;
  end if;

  -- Update first, insert only when there is no assignment yet: an INSERT ... ON CONFLICT would run the insert
  -- trigger on the proposed row, re-checking the age of a key worker named before the child turned 9.
  update public.client_assignments
     set is_active = case when p_discipline is null then is_active else true end,
         discipline = p_discipline,
         qualification = case when p_discipline is null then null else v_qual end,
         is_key_worker = v_kw,
         updated_at = now()
   where client_id = p_client_id and employee_id = p_employee_id and tenant_id = v_tenant
  returning id into v_id;
  if v_id is null and p_discipline is null then
    raise exception 'ec_not_found: this worker is not on the child''s team' using errcode = '22023';
  end if;
  if v_id is null then
    insert into public.client_assignments (tenant_id, client_id, employee_id, assigned_by, is_active,
                                           discipline, qualification, is_key_worker)
    values (v_tenant, p_client_id, p_employee_id, v_uid::text, true,
            p_discipline, case when p_discipline is null then null else v_qual end, v_kw)
    returning id into v_id;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'ec_team_member_set', 'client', p_client_id,
          jsonb_build_object('assignment_id', v_id, 'employee_id', p_employee_id, 'discipline', p_discipline,
                             'key_worker', v_kw));
  return v_id;
end $$;

-- Staff or the child's key worker split a goal into a discipline's part (or edit one).
create or replace function public.save_ec_goal_part(
  p_part_id uuid, p_goal_id uuid, p_discipline text, p_owner_employee_id uuid,
  p_strategy text, p_routine text, p_status text)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_client uuid;
  v_id uuid;
  v_strategy text := btrim(coalesce(p_strategy, ''));
  v_routine text := nullif(btrim(coalesce(p_routine, '')), '');
  v_status text := coalesce(p_status, 'active');
begin
  if v_uid is null or v_tenant is null then
    raise exception 'ec_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  v_client := public._ec_goal_client(p_goal_id, v_tenant);
  if v_client is null then
    raise exception 'ec_goal_not_found: goal not found' using errcode = '22023';
  end if;
  if not (public.is_tenant_staff(v_uid) or public._ec_is_key_worker(v_client)) then
    raise exception 'ec_not_lead: only the child''s key worker or staff can split goals' using errcode = '42501';
  end if;
  if p_discipline is null or not (p_discipline = any (public._ec_disciplines())) then
    raise exception 'ec_bad_discipline: unknown discipline %', coalesce(p_discipline, 'null') using errcode = '22023';
  end if;
  if v_strategy = '' then
    raise exception 'ec_text_required: strategy' using errcode = '22023';
  end if;
  if char_length(v_strategy) > 2000 or char_length(coalesce(v_routine, '')) > 500 then
    raise exception 'ec_text_too_long: strategy or routine' using errcode = '22023';
  end if;
  if v_status not in ('active', 'achieved', 'stopped') then
    raise exception 'ec_bad_status: %', v_status using errcode = '22023';
  end if;
  if p_owner_employee_id is not null and not exists (
       select 1 from public.client_assignments ca join public.employees e on e.id = ca.employee_id
        where ca.client_id = v_client and ca.employee_id = p_owner_employee_id and ca.tenant_id = v_tenant
          and ca.is_active and ca.discipline is not null and e.is_active and e.deleted_at is null) then
    raise exception 'ec_owner_not_on_team: the person responsible must be on the child''s team' using errcode = '22023';
  end if;

  if p_part_id is null then
    insert into public.ec_goal_parts (tenant_id, client_id, goal_id, discipline, owner_employee_id, strategy, routine,
                                      status, created_by, updated_by)
    values (v_tenant, v_client, p_goal_id, p_discipline, p_owner_employee_id, v_strategy, v_routine, v_status,
            v_uid, v_uid)
    returning id into v_id;
  else
    update public.ec_goal_parts
       set discipline = p_discipline, owner_employee_id = p_owner_employee_id, strategy = v_strategy,
           routine = v_routine, status = v_status, updated_by = v_uid, updated_at = now()
     where id = p_part_id and tenant_id = v_tenant and client_id = v_client and goal_id = p_goal_id
    returning id into v_id;
    if v_id is null then
      raise exception 'ec_not_found: goal part not found' using errcode = '22023';
    end if;
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'ec_goal_part_saved', 'care_plan_goal', p_goal_id,
          jsonb_build_object('part_id', v_id, 'discipline', p_discipline, 'status', v_status));
  return v_id;
end $$;

-- Staff or the key worker open a team report for a period; each team member is told to add their part.
create or replace function public.open_ec_team_report(
  p_client_id uuid, p_period_start date, p_period_end date, p_title text)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_id uuid;
  v_title text := btrim(coalesce(p_title, ''));
  v_child text;
  v_segment text;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'ec_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  select coalesce(nullif(btrim(c.preferred_name), ''), c.name), c.segment into v_child, v_segment
    from public.clients c where c.id = p_client_id and c.tenant_id = v_tenant and c.deleted_at is null;
  if v_child is null then
    raise exception 'ec_not_found: client not found' using errcode = '22023';
  end if;
  if v_segment is distinct from 'ndis' then
    raise exception 'ec_not_ndis: team reports are for NDIS participants' using errcode = '22023';
  end if;
  if not (public.is_tenant_staff(v_uid) or public._ec_is_key_worker(p_client_id)) then
    raise exception 'ec_not_lead: only the child''s key worker or staff can open a team report' using errcode = '42501';
  end if;
  if p_period_start is null or p_period_end is null or p_period_end < p_period_start
     or p_period_end - p_period_start > 366 then
    raise exception 'ec_bad_period: the period must start on or before its end and cover at most a year' using errcode = '22023';
  end if;
  if v_title = '' then
    raise exception 'ec_text_required: title' using errcode = '22023';
  end if;
  if char_length(v_title) > 200 then
    raise exception 'ec_text_too_long: title' using errcode = '22023';
  end if;

  insert into public.ec_team_reports (tenant_id, client_id, title, period_start, period_end, created_by)
  values (v_tenant, p_client_id, v_title, p_period_start, p_period_end, v_uid)
  returning id into v_id;

  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select v_tenant, e.user_id, 'Team report: add your update',
         'A team report for ' || v_child || ' (' || to_char(p_period_start, 'DD Mon YYYY') || ' to '
           || to_char(p_period_end, 'DD Mon YYYY') || ') is open. Add your discipline''s progress on each goal.',
         'info', '/worker?tab=key_worker'
    from public.client_assignments ca
    join public.employees e on e.id = ca.employee_id
   where ca.client_id = p_client_id and ca.tenant_id = v_tenant and ca.is_active and ca.discipline is not null
     and e.is_active and e.deleted_at is null and e.user_id is not null and e.user_id <> v_uid;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'ec_team_report_opened', 'client', p_client_id,
          jsonb_build_object('report_id', v_id, 'period_start', p_period_start, 'period_end', p_period_end));
  return v_id;
end $$;

-- A team member adds or edits their own discipline's input to a draft report (one per goal, or one general entry).
-- The discipline is the one the office recorded for them on this child's team, never one they pass in.
create or replace function public.save_ec_report_contribution(
  p_report_id uuid, p_goal_id uuid, p_progress text, p_baseline text, p_outcome_measure text, p_recommendations text)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  r record;
  v_emp uuid := public.my_employee_id();
  v_disc text;
  v_id uuid;
  v_progress text := btrim(coalesce(p_progress, ''));
  v_baseline text := nullif(btrim(coalesce(p_baseline, '')), '');
  v_outcome text := nullif(btrim(coalesce(p_outcome_measure, '')), '');
  v_recs text := nullif(btrim(coalesce(p_recommendations, '')), '');
begin
  if v_uid is null or v_tenant is null then
    raise exception 'ec_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  select * into r from public.ec_team_reports where id = p_report_id and tenant_id = v_tenant for update;
  if not found then
    raise exception 'ec_not_found: report not found' using errcode = '22023';
  end if;
  v_disc := public._ec_member_discipline(r.client_id);
  if v_emp is null or v_disc is null then
    raise exception 'ec_not_team_member: you are not on this child''s early childhood team' using errcode = '42501';
  end if;
  if r.status <> 'draft' then
    raise exception 'ec_report_final: this report is final' using errcode = '22023';
  end if;
  if p_goal_id is not null and public._ec_goal_client(p_goal_id, v_tenant) is distinct from r.client_id then
    raise exception 'ec_goal_not_found: goal not found' using errcode = '22023';
  end if;
  if v_progress = '' then
    raise exception 'ec_text_required: progress' using errcode = '22023';
  end if;
  if char_length(v_progress) > 4000 or char_length(coalesce(v_baseline, '')) > 1000
     or char_length(coalesce(v_outcome, '')) > 1000 or char_length(coalesce(v_recs, '')) > 2000 then
    raise exception 'ec_text_too_long: contribution' using errcode = '22023';
  end if;

  insert into public.ec_report_contributions as rc (tenant_id, report_id, client_id, employee_id, discipline, goal_id,
                                                    progress, baseline, outcome_measure, recommendations)
  values (v_tenant, r.id, r.client_id, v_emp, v_disc, p_goal_id, v_progress, v_baseline, v_outcome, v_recs)
  on conflict (report_id, employee_id, (coalesce(goal_id, '00000000-0000-0000-0000-000000000000'::uuid))) do update
     set discipline = excluded.discipline, progress = excluded.progress, baseline = excluded.baseline,
         outcome_measure = excluded.outcome_measure, recommendations = excluded.recommendations, updated_at = now()
  returning rc.id into v_id;

  update public.ec_team_reports set updated_at = now() where id = r.id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'ec_report_contribution_saved', 'ec_team_report', r.id,
          jsonb_build_object('contribution_id', v_id, 'goal_id', p_goal_id, 'discipline', v_disc));
  return v_id;
end $$;

-- The collated report: the team, the child's current goals with their parts and this report's contributions, and the
-- contributions not tied to a goal. Internal: called by the workspace read and by finalise.
create or replace function public._ec_collate(_report uuid)
returns jsonb
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  with r as (
    select rp.*, coalesce(nullif(btrim(c.preferred_name), ''), c.name) as child_name, c.ndis_number_mask
      from public.ec_team_reports rp join public.clients c on c.id = rp.client_id
     where rp.id = _report
  ), contrib as (
    select rc.*, e.full_name
      from public.ec_report_contributions rc join public.employees e on e.id = rc.employee_id
     where rc.report_id = _report
  ), team as (
    select ca.employee_id, e.full_name, ca.discipline, ca.qualification, ca.is_key_worker, ca.created_at
      from public.client_assignments ca join public.employees e on e.id = ca.employee_id, r
     where ca.client_id = r.client_id and ca.tenant_id = r.tenant_id and ca.is_active and ca.discipline is not null
       and e.is_active and e.deleted_at is null
  ), goals as (
    select g.id, g.goal_text, g.status, g.target_date, g.created_at
      from public.care_plan_goals g join public.care_plans cp on cp.id = g.care_plan_id, r
     where cp.client_id = r.client_id and cp.tenant_id = r.tenant_id and g.tenant_id = r.tenant_id
       and coalesce(cp.review_status, 'active') = 'active' and coalesce(g.review_status, 'active') = 'active'
       and coalesce(cp.status, 'active') in ('active', 'under_review')
  )
  select jsonb_build_object(
    'child_name', r.child_name,
    'ndis_number_mask', r.ndis_number_mask,
    'key_worker', (select jsonb_build_object('employee_id', t.employee_id, 'name', t.full_name,
                                             'discipline', t.discipline, 'qualification', t.qualification)
                     from team t where t.is_key_worker limit 1),
    'team', coalesce((select jsonb_agg(jsonb_build_object('employee_id', t.employee_id, 'name', t.full_name,
                                                           'discipline', t.discipline, 'qualification', t.qualification,
                                                           'is_key_worker', t.is_key_worker)
                                       order by t.is_key_worker desc, t.full_name) from team t), '[]'::jsonb),
    'goals', coalesce((select jsonb_agg(jsonb_build_object(
                         'id', g.id, 'goal_text', g.goal_text, 'status', g.status, 'target_date', g.target_date,
                         'parts', coalesce((select jsonb_agg(jsonb_build_object(
                                     'id', p.id, 'discipline', p.discipline, 'owner_employee_id', p.owner_employee_id,
                                     'owner_name', oe.full_name, 'strategy', p.strategy, 'routine', p.routine,
                                     'status', p.status) order by p.discipline, p.created_at)
                                     from public.ec_goal_parts p left join public.employees oe on oe.id = p.owner_employee_id
                                    where p.goal_id = g.id and p.tenant_id = r.tenant_id), '[]'::jsonb),
                         'contributions', coalesce((select jsonb_agg(jsonb_build_object(
                                     'id', x.id, 'employee_id', x.employee_id, 'name', x.full_name,
                                     'discipline', x.discipline, 'goal_id', x.goal_id, 'progress', x.progress,
                                     'baseline', x.baseline, 'outcome_measure', x.outcome_measure,
                                     'recommendations', x.recommendations, 'updated_at', x.updated_at)
                                     order by x.discipline, x.full_name)
                                     from contrib x where x.goal_id = g.id), '[]'::jsonb))
                       order by g.created_at, g.id) from goals g), '[]'::jsonb),
    'general', coalesce((select jsonb_agg(jsonb_build_object(
                           'id', x.id, 'employee_id', x.employee_id, 'name', x.full_name, 'discipline', x.discipline,
                           'goal_id', x.goal_id, 'progress', x.progress, 'baseline', x.baseline,
                           'outcome_measure', x.outcome_measure, 'recommendations', x.recommendations,
                           'updated_at', x.updated_at) order by x.discipline, x.full_name)
                           from contrib x where x.goal_id is null or x.goal_id not in (select g.id from goals g)),
                        '[]'::jsonb)
  )
  from r;
$$;
revoke all on function public._ec_collate(uuid) from public, anon, authenticated;
grant execute on function public._ec_collate(uuid) to service_role;

-- The key worker (or staff) finalise a draft: the summary is required and at least one team member must have written.
create or replace function public.finalise_ec_team_report(
  p_report_id uuid, p_summary text, p_next_steps text, p_people_involved text, p_services_started date)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  r record;
  v_summary text := btrim(coalesce(p_summary, ''));
  v_next text := nullif(btrim(coalesce(p_next_steps, '')), '');
  v_people text := nullif(btrim(coalesce(p_people_involved, '')), '');
begin
  if v_uid is null or v_tenant is null then
    raise exception 'ec_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  select * into r from public.ec_team_reports where id = p_report_id and tenant_id = v_tenant for update;
  if not found then
    raise exception 'ec_not_found: report not found' using errcode = '22023';
  end if;
  if not (public.is_tenant_staff(v_uid) or public._ec_is_key_worker(r.client_id)) then
    raise exception 'ec_not_lead: only the child''s key worker or staff can finalise the report' using errcode = '42501';
  end if;
  if r.status <> 'draft' then
    raise exception 'ec_report_final: this report is already final' using errcode = '22023';
  end if;
  if char_length(v_summary) > 8000 or char_length(coalesce(v_next, '')) > 4000
     or char_length(coalesce(v_people, '')) > 1000 then
    raise exception 'ec_text_too_long: report' using errcode = '22023';
  end if;
  if v_summary = '' or not exists (select 1 from public.ec_report_contributions where report_id = r.id) then
    raise exception 'ec_report_empty: add the summary and at least one team contribution first' using errcode = '22023';
  end if;
  if p_services_started is not null and (p_services_started > r.period_end
     or p_services_started < (select c.date_of_birth from public.clients c where c.id = r.client_id)) then
    raise exception 'ec_bad_period: services must start between the child''s birth and the end of the report period' using errcode = '22023';
  end if;

  update public.ec_team_reports
     set status = 'final', summary = v_summary, next_steps = v_next, people_involved = v_people,
         services_started = p_services_started,
         collated = public._ec_collate(r.id), finalised_by = v_uid, finalised_at = now(), updated_at = now()
   where id = r.id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'ec_team_report_finalised', 'ec_team_report', r.id,
          jsonb_build_object('client_id', r.client_id,
                             'contributions', (select count(*) from public.ec_report_contributions where report_id = r.id)));
end $$;

-- A draft can be deleted by the key worker or staff; a final report is a record and stays.
create or replace function public.delete_ec_team_report(p_report_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  r record;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'ec_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  select * into r from public.ec_team_reports where id = p_report_id and tenant_id = v_tenant for update;
  if not found then
    raise exception 'ec_not_found: report not found' using errcode = '22023';
  end if;
  if not (public.is_tenant_staff(v_uid) or public._ec_is_key_worker(r.client_id)) then
    raise exception 'ec_not_lead: only the child''s key worker or staff can delete a draft report' using errcode = '42501';
  end if;
  if r.status <> 'draft' then
    raise exception 'ec_report_final: a final report cannot be deleted' using errcode = '22023';
  end if;
  delete from public.ec_team_reports where id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'ec_team_report_deleted', 'client', r.client_id,
          jsonb_build_object('report_id', r.id, 'title', r.title));
end $$;

-- ===================================================================================================================
-- 5. Reads
-- ===================================================================================================================
-- Everything a screen needs about one child's team, for staff, office readers and the child's team members.
create or replace function public.ec_child_workspace(p_client_id uuid)
returns jsonb
language plpgsql stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  c record;
  v_staff boolean;
  v_disc text;
  v_kw boolean;
  v_age int;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'ec_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  select * into c from public.clients cl where cl.id = p_client_id and cl.tenant_id = v_tenant and cl.deleted_at is null;
  if not found then
    raise exception 'ec_not_found: client not found' using errcode = '22023';
  end if;
  v_staff := public.is_tenant_staff(v_uid);
  v_disc := public._ec_member_discipline(c.id);
  v_kw := public._ec_is_key_worker(c.id);
  if not (v_staff or public._worker_scope_office_reader() or v_disc is not null) then
    raise exception 'ec_not_team_member: you are not on this child''s early childhood team' using errcode = '42501';
  end if;
  v_age := case when c.date_of_birth is null then null
                else date_part('year', age((now() at time zone public.tenant_tz(v_tenant))::date, c.date_of_birth))::int end;
  return jsonb_build_object(
    'client_id', c.id,
    'child_name', coalesce(nullif(btrim(c.preferred_name), ''), c.name),
    'date_of_birth', c.date_of_birth,
    'age', v_age,
    'eligible', c.segment = 'ndis' and v_age is not null and v_age < 9,
    'can_manage_team', v_staff,
    'can_lead', v_staff or v_kw,
    'my_employee_id', public.my_employee_id(),
    'my_discipline', v_disc,
    'team', coalesce((select jsonb_agg(jsonb_build_object(
                         'assignment_id', ca.id, 'employee_id', ca.employee_id, 'name', e.full_name,
                         'discipline', ca.discipline, 'qualification', ca.qualification, 'is_key_worker', ca.is_key_worker,
                         'employee_active', e.is_active)
                       order by ca.is_key_worker desc, ca.discipline nulls last, e.full_name)
                        from public.client_assignments ca join public.employees e on e.id = ca.employee_id
                       where ca.client_id = c.id and ca.tenant_id = v_tenant and ca.is_active
                         and e.deleted_at is null), '[]'::jsonb),
    'goals', coalesce((select jsonb_agg(jsonb_build_object(
                         'id', g.id, 'goal_text', g.goal_text, 'status', g.status, 'target_date', g.target_date,
                         'parts', coalesce((select jsonb_agg(jsonb_build_object(
                                     'id', p.id, 'discipline', p.discipline, 'owner_employee_id', p.owner_employee_id,
                                     'owner_name', oe.full_name, 'strategy', p.strategy, 'routine', p.routine,
                                     'status', p.status) order by p.discipline, p.created_at)
                                     from public.ec_goal_parts p left join public.employees oe on oe.id = p.owner_employee_id
                                    where p.goal_id = g.id and p.tenant_id = v_tenant), '[]'::jsonb))
                       order by g.created_at, g.id)
                        from public.care_plan_goals g join public.care_plans cp on cp.id = g.care_plan_id
                       where cp.client_id = c.id and cp.tenant_id = v_tenant and g.tenant_id = v_tenant
                         and coalesce(cp.review_status, 'active') = 'active' and coalesce(g.review_status, 'active') = 'active'
                         and coalesce(cp.status, 'active') in ('active', 'under_review')), '[]'::jsonb),
    'reports', coalesce((select jsonb_agg(jsonb_build_object(
                           'id', rp.id, 'title', rp.title, 'period_start', rp.period_start, 'period_end', rp.period_end,
                           'status', rp.status, 'summary', rp.summary, 'next_steps', rp.next_steps,
                           'people_involved', rp.people_involved, 'services_started', rp.services_started,
                           'finalised_at', rp.finalised_at,
                           'finalised_by_name', coalesce((select fe.full_name from public.employees fe
                                                           where fe.user_id = rp.finalised_by and fe.tenant_id = v_tenant
                                                           limit 1),
                                                         (select pr.full_name from public.profiles pr where pr.id = rp.finalised_by)),
                           'collated', rp.collated,
                           'contributions', coalesce((select jsonb_agg(jsonb_build_object(
                                       'id', x.id, 'employee_id', x.employee_id, 'name', e.full_name,
                                       'discipline', x.discipline, 'goal_id', x.goal_id, 'progress', x.progress,
                                       'baseline', x.baseline, 'outcome_measure', x.outcome_measure,
                                       'recommendations', x.recommendations, 'updated_at', x.updated_at)
                                       order by x.discipline, e.full_name)
                                       from public.ec_report_contributions x join public.employees e on e.id = x.employee_id
                                      where x.report_id = rp.id), '[]'::jsonb))
                         order by rp.period_end desc, rp.created_at desc)
                          from (select * from public.ec_team_reports
                                 where client_id = c.id and tenant_id = v_tenant
                                 order by period_end desc, created_at desc limit 24) rp), '[]'::jsonb)
  );
end $$;

-- The children whose early childhood team the caller is on (the worker portal's list).
create or replace function public.ec_my_children()
returns jsonb
language sql stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'client_id', c.id, 'child_name', coalesce(nullif(btrim(c.preferred_name), ''), c.name),
           'discipline', ca.discipline, 'is_key_worker', ca.is_key_worker,
           'open_reports', (select count(*) from public.ec_team_reports r
                             where r.client_id = c.id and r.tenant_id = ca.tenant_id and r.status = 'draft'))
         order by ca.is_key_worker desc, c.name), '[]'::jsonb)
    from public.client_assignments ca
    join public.clients c on c.id = ca.client_id
    join public.employees e on e.id = ca.employee_id
   where ca.employee_id = public.my_employee_id()
     and ca.tenant_id = public.get_user_tenant_id(auth.uid())
     and ca.is_active and ca.discipline is not null
     and e.is_active and e.deleted_at is null
     and c.deleted_at is null;
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.set_ec_team_member(uuid, uuid, text, text, boolean)',
    'public.save_ec_goal_part(uuid, uuid, text, uuid, text, text, text)',
    'public.open_ec_team_report(uuid, date, date, text)',
    'public.save_ec_report_contribution(uuid, uuid, text, text, text, text)',
    'public.finalise_ec_team_report(uuid, text, text, text, date)',
    'public.delete_ec_team_report(uuid)',
    'public.ec_child_workspace(uuid)',
    'public.ec_my_children()'] loop
    execute format('revoke all on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $$;
revoke all on function public.tg_client_assignment_key_worker() from public, anon, authenticated;

-- ===================================================================================================================
-- 6. These audit rows are written only by the functions above: a signed-in user cannot insert a look-alike.
--    Appended in place, so no existing entry is lost (a later replacement must keep them).
-- ===================================================================================================================
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text;
  v_names text[] := array['ec_team_member_set', 'ec_goal_part_saved', 'ec_team_report_opened',
                          'ec_report_contribution_saved', 'ec_team_report_finalised', 'ec_team_report_deleted'];
begin
  if position('''ec_team_member_set''' in v_def) = 0 then
    v_new := replace(v_def, '''claim_outside_funding_periods'',',
                     '''claim_outside_funding_periods'', ''ec_team_member_set'', ''ec_goal_part_saved'', '
                     '''ec_team_report_opened'', ''ec_report_contribution_saved'', ''ec_team_report_finalised'', '
                     '''ec_team_report_deleted'',');
    if v_new = v_def then
      raise exception 'audit_server_only_actions(): anchor claim_outside_funding_periods not found';
    end if;
    execute v_new;
  end if;
  if not (v_names <@ public.audit_server_only_actions()) then
    raise exception 'early childhood audit actions are not server-only';
  end if;
end $$;
