-- R06B: three fixes from the independent review of R06 (20261223231900_early_childhood_key_worker.sql) against SEC1's
-- rule, before R06 reaches production (the merge desk batches R06 and R06B together).
--
-- 1. tg_client_assignment_key_worker ran as its owner and read clients by the tenant named in the new row, before RLS
--    refused that row: a manager of one organisation who knew another's ids could learn from the error whether that
--    client is an NDIS participant, has a birth date and is under 9. It now runs as the writer (SECURITY INVOKER): the
--    writer sees only their own organisation's clients, so another's gives the same "client not found" every time.
--    Writes through set_ec_team_member and other server functions still run as their owner, and see the client.
--    It leaves SEC1's check G, which lists only SECURITY DEFINER functions.
-- 2. ec_child_workspace showed every active assignee (name, employee id, active flag) to team members, viewers and
--    auditors. Staff still see every assignment, to add someone to the team; everyone else sees only the team.
-- 3. Lookups answered before the role check, so any login of the organisation could probe ids: ec_child_workspace
--    (whether a client exists), open_ec_team_report (whether a client exists, and is NDIS), save_ec_goal_part (whether
--    a goal exists), and (review round 1) save_ec_report_contribution, finalise_ec_team_report and
--    delete_ec_team_report (whether a report exists; the first also locked the report's row before refusing). Each now
--    checks the caller's role first.

create or replace function public.tg_client_assignment_key_worker()
returns trigger
language plpgsql
security invoker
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
  -- who may look comes first, so a client that does not exist answers the same as one the caller may not see
  v_staff := public.is_tenant_staff(v_uid);
  v_disc := public._ec_member_discipline(p_client_id);
  v_kw := public._ec_is_key_worker(p_client_id);
  if not (v_staff or public._worker_scope_office_reader() or v_disc is not null) then
    raise exception 'ec_not_team_member: you are not on this child''s early childhood team' using errcode = '42501';
  end if;
  select * into c from public.clients cl where cl.id = p_client_id and cl.tenant_id = v_tenant and cl.deleted_at is null;
  if not found then
    raise exception 'ec_not_found: client not found' using errcode = '22023';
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
                         and e.deleted_at is null
                         -- staff see every assignment (to add someone to the team); others see only the team
                         and (v_staff or ca.discipline is not null)), '[]'::jsonb),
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
  -- the role comes first, so whether a client exists, or is an NDIS participant, is told only to who may lead
  if not (public.is_tenant_staff(v_uid) or public._ec_is_key_worker(p_client_id)) then
    raise exception 'ec_not_lead: only the child''s key worker or staff can open a team report' using errcode = '42501';
  end if;
  select coalesce(nullif(btrim(c.preferred_name), ''), c.name), c.segment into v_child, v_segment
    from public.clients c where c.id = p_client_id and c.tenant_id = v_tenant and c.deleted_at is null;
  if v_child is null then
    raise exception 'ec_not_found: client not found' using errcode = '22023';
  end if;
  if v_segment is distinct from 'ndis' then
    raise exception 'ec_not_ndis: team reports are for NDIS participants' using errcode = '22023';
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
  v_goal_child uuid;
  v_id uuid;
  v_strategy text := btrim(coalesce(p_strategy, ''));
  v_routine text := nullif(btrim(coalesce(p_routine, '')), '');
  v_status text := coalesce(p_status, 'active');
begin
  if v_uid is null or v_tenant is null then
    raise exception 'ec_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  -- the role comes first, so whether a goal exists is told only to who may split it: the key worker of the goal's child
  -- (whatever state the goal is in), or staff
  v_goal_child := (select cp.client_id from public.care_plan_goals g join public.care_plans cp on cp.id = g.care_plan_id
                    where g.id = p_goal_id and g.tenant_id = v_tenant and cp.tenant_id = v_tenant);
  if not (public.is_tenant_staff(v_uid) or (v_goal_child is not null and public._ec_is_key_worker(v_goal_child))) then
    raise exception 'ec_not_lead: only the child''s key worker or staff can split goals' using errcode = '42501';
  end if;
  v_client := public._ec_goal_client(p_goal_id, v_tenant);
  if v_client is null then
    raise exception 'ec_goal_not_found: goal not found' using errcode = '22023';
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

create or replace function public.save_ec_report_contribution(
  p_report_id uuid, p_goal_id uuid, p_progress text, p_baseline text, p_outcome_measure text, p_recommendations text)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_report_child uuid;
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
  -- the role comes first (on the report's child, read without a lock), so whether a report exists is told only to
  -- who may act on it, and only they wait on its row
  v_report_child := (select rp.client_id from public.ec_team_reports rp where rp.id = p_report_id and rp.tenant_id = v_tenant);
  if v_emp is null or public._ec_member_discipline(v_report_child) is null then
    raise exception 'ec_not_team_member: you are not on this child''s early childhood team' using errcode = '42501';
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

create or replace function public.finalise_ec_team_report(
  p_report_id uuid, p_summary text, p_next_steps text, p_people_involved text, p_services_started date)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_report_child uuid;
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
  -- the role comes first (on the report's child, read without a lock), so whether a report exists is told only to
  -- who may act on it, and only they wait on its row
  v_report_child := (select rp.client_id from public.ec_team_reports rp where rp.id = p_report_id and rp.tenant_id = v_tenant);
  if not (public.is_tenant_staff(v_uid) or (v_report_child is not null and public._ec_is_key_worker(v_report_child))) then
    raise exception 'ec_not_lead: only the child''s key worker or staff can finalise the report' using errcode = '42501';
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

create or replace function public.delete_ec_team_report(p_report_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_report_child uuid;
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  r record;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'ec_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  -- the role comes first (on the report's child, read without a lock), so whether a report exists is told only to
  -- who may act on it, and only they wait on its row
  v_report_child := (select rp.client_id from public.ec_team_reports rp where rp.id = p_report_id and rp.tenant_id = v_tenant);
  if not (public.is_tenant_staff(v_uid) or (v_report_child is not null and public._ec_is_key_worker(v_report_child))) then
    raise exception 'ec_not_lead: only the child''s key worker or staff can delete a draft report' using errcode = '42501';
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
