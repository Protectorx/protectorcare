-- ROSTER: award flags per shift, and publishing a week — Desktop design → Rostering ("weekly grid,
-- SCHADS flag per shift, publish blocked by flags").
--
-- roster_week_flags(week) is the single source of the rules, so the grid and the publish check can't
-- disagree. BLOCK flags stop the week being published; WARN flags are shown (they cost money, e.g.
-- overtime or a minimum-engagement top-up) but don't block.
--
--   BLOCK  rest_break      < 10 hours between one day's work and the next (SCHADS 25.x rest rule)
--   BLOCK  broken_breaks   more than 3 engagements in a day (a broken shift allows at most 2 breaks)
--   BLOCK  broken_span     a day's work spread over more than 12 hours
--   BLOCK  on_leave        worker has approved leave that day
--   BLOCK  compliance      worker's screening / blocking document is missing or expired that day
--   WARN   min_engagement  shift under 2 hours (paid as 2)
--   WARN   daily_overtime  more than 10 hours in a day
--   WARN   weekly_overtime more than 38 hours in the week
--   WARN   unavailable     worker marked themselves unavailable
--   WARN   unassigned      no worker on the shift

create table if not exists public.roster_publications (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  week_start    date not null,
  published_by  uuid not null,
  published_at  timestamptz not null default now(),
  shift_count   integer not null default 0,
  warning_count integer not null default 0,
  notes         text,
  unique (tenant_id, week_start)
);
alter table public.roster_publications enable row level security;
drop policy if exists rp_staff_read on public.roster_publications;
create policy rp_staff_read on public.roster_publications for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke insert, update, delete on public.roster_publications from anon, authenticated;
revoke all on public.roster_publications from anon;
do $$ begin
  create policy auditor_no_insert on public.roster_publications as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.roster_publications as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.roster_publications as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;

-- Rules for one tenant and week (Monday start). Internal: callers are checked by the wrappers.
create or replace function public._roster_flags(_tenant uuid, _week_start date)
returns table(shift_id uuid, employee_id uuid, shift_date date, code text, severity text, message text)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  with sh as (
    select s.id, s.employee_id, s.shift_date,
           (s.shift_date + s.start_time) as st,
           (s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '1 day' else interval '0' end) as en
      from public.client_shifts s
     where s.tenant_id = _tenant
       and s.shift_date between _week_start - 1 and _week_start + 7
       and coalesce(s.status, '') not in ('cancelled')
       and s.start_time is not null and s.end_time is not null
  ), dur as (
    select sh.*, extract(epoch from (en - st)) / 3600.0 as hrs,
           lag(en) over (partition by employee_id order by st) as prev_en,
           lag(shift_date) over (partition by employee_id order by st) as prev_date
      from sh
  ), wk as (select * from dur where shift_date between _week_start and _week_start + 6),
  daily as (
    select employee_id, shift_date, count(*) as n, sum(hrs) as hrs,
           extract(epoch from (max(en) - min(st))) / 3600.0 as span
      from wk where employee_id is not null group by employee_id, shift_date
  ), weekly as (
    select employee_id, sum(hrs) as hrs, (array_agg(id order by st desc))[1] as last_id
      from wk where employee_id is not null group by employee_id
  )
  -- rest between days
  select w.id, w.employee_id, w.shift_date, 'rest_break', 'block',
         format('Only %s h rest since the previous day’s shift — at least 10 h is required.', round((extract(epoch from (w.st - w.prev_en)) / 3600.0)::numeric, 1))
    from wk w
   where w.employee_id is not null and w.prev_en is not null and w.prev_date <> w.shift_date
     and w.st >= w.prev_en and w.st - w.prev_en < interval '10 hours'
  union all
  select w.id, w.employee_id, w.shift_date, 'broken_breaks', 'block',
         format('%s engagements on one day — a broken shift allows at most 2 breaks (3 engagements).', d.n)
    from wk w join daily d on d.employee_id = w.employee_id and d.shift_date = w.shift_date
   where d.n > 3
  union all
  select w.id, w.employee_id, w.shift_date, 'broken_span', 'block',
         format('The day’s work spans %s h — a broken shift must finish within 12 h of starting.', round(d.span::numeric, 1))
    from wk w join daily d on d.employee_id = w.employee_id and d.shift_date = w.shift_date
   where d.n > 1 and d.span > 12
  union all
  select w.id, w.employee_id, w.shift_date, 'daily_overtime', 'warn',
         format('%s h rostered this day — hours past 10 are overtime.', round(d.hrs::numeric, 1))
    from wk w join daily d on d.employee_id = w.employee_id and d.shift_date = w.shift_date
   where d.hrs > 10
  union all
  select k.last_id, k.employee_id, (select shift_date from wk where id = k.last_id), 'weekly_overtime', 'warn',
         format('%s h rostered this week — hours past 38 are overtime.', round(k.hrs::numeric, 1))
    from weekly k where k.hrs > 38
  union all
  select w.id, w.employee_id, w.shift_date, 'min_engagement', 'warn',
         format('%s h shift — paid as the 2 h minimum engagement.', round(w.hrs::numeric, 2))
    from wk w where w.employee_id is not null and w.hrs < 2
  union all
  select w.id, w.employee_id, w.shift_date, 'on_leave', 'block', 'Worker has approved leave this day.'
    from wk w
   where w.employee_id is not null and exists (
     select 1 from public.leave_requests l where l.employee_id = w.employee_id and l.status = 'approved'
        and w.shift_date between l.start_date and l.end_date)
  union all
  select w.id, w.employee_id, w.shift_date, 'compliance', 'block',
         'Worker can’t be rostered: ' || public.worker_compliance_gap(w.employee_id, w.shift_date) || '.'
    from wk w
   where w.employee_id is not null and public.worker_compliance_gap(w.employee_id, w.shift_date) is not null
  union all
  select w.id, w.employee_id, w.shift_date, 'unavailable', 'warn',
         'Worker marked themselves unavailable' || coalesce(' (' || nullif(btrim(u.reason), '') || ')', '') || '.'
    from wk w
    join lateral (
      select wu.reason from public.worker_unavailability wu
       where wu.employee_id = w.employee_id
         and ((wu.is_recurring and wu.day_of_week = extract(dow from w.shift_date)::int)
              or (not wu.is_recurring and w.shift_date between wu.start_date and coalesce(wu.end_date, wu.start_date)))
         and (wu.start_time is null or wu.end_time is null
              or (w.st::time < wu.end_time and w.en::time > wu.start_time))
       limit 1) u on true
   where w.employee_id is not null
  union all
  select w.id, null, w.shift_date, 'unassigned', 'warn', 'No worker on this shift.'
    from wk w where w.employee_id is null;
$$;
revoke all on function public._roster_flags(uuid, date) from public, anon, authenticated;

create or replace function public.roster_week_flags(_week_start date)
returns table(shift_id uuid, employee_id uuid, shift_date date, code text, severity text, message text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then return; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.is_tenant_staff(v_uid) then return; end if;
  return query select * from public._roster_flags(v_tenant, _week_start) order by 3, 5, 4;
end; $$;
revoke all on function public.roster_week_flags(date) from public, anon;
grant execute on function public.roster_week_flags(date) to authenticated;

-- Publish a week: refused while any BLOCK flag remains. Each rostered worker is told their week is
-- ready. Re-publishing after changes updates the record and notifies again.
create or replace function public.publish_roster_week(_week_start date, _notes text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_blocks int; v_warns int; v_shifts int; v_notified int := 0; w record;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)
                              or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  if extract(isodow from _week_start) <> 1 then raise exception 'week_must_start_monday'; end if;

  select count(*) filter (where severity = 'block'), count(*) filter (where severity = 'warn')
    into v_blocks, v_warns from public._roster_flags(v_tenant, _week_start);
  if v_blocks > 0 then raise exception 'roster_has_blocking_flags:%', v_blocks; end if;

  select count(*) into v_shifts from public.client_shifts
   where tenant_id = v_tenant and shift_date between _week_start and _week_start + 6 and coalesce(status, '') <> 'cancelled';

  insert into public.roster_publications (tenant_id, week_start, published_by, shift_count, warning_count, notes)
  values (v_tenant, _week_start, v_uid, v_shifts, v_warns, nullif(btrim(_notes), ''))
  on conflict (tenant_id, week_start) do update
    set published_by = excluded.published_by, published_at = now(), shift_count = excluded.shift_count,
        warning_count = excluded.warning_count, notes = excluded.notes;

  for w in
    select e.user_id, count(*) as n
      from public.client_shifts s join public.employees e on e.id = s.employee_id
     where s.tenant_id = v_tenant and s.shift_date between _week_start and _week_start + 6
       and coalesce(s.status, '') <> 'cancelled' and e.user_id is not null
     group by e.user_id
  loop
    perform public._notify_user(v_tenant, w.user_id, 'Your roster is published',
      format('%s shift%s in the week of %s.', w.n, case when w.n = 1 then '' else 's' end, to_char(_week_start, 'DD Mon')),
      'info', '/worker');
    v_notified := v_notified + 1;
  end loop;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'roster_published', 'roster_week', null,
          jsonb_build_object('week_start', _week_start, 'shifts', v_shifts, 'warnings', v_warns, 'workers_notified', v_notified));
  return jsonb_build_object('shifts', v_shifts, 'warnings', v_warns, 'workers_notified', v_notified);
end; $$;
revoke all on function public.publish_roster_week(date, text) from public, anon;
grant execute on function public.publish_roster_week(date, text) to authenticated;
