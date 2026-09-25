-- CAPACITY — Desktop design → Provider "Capacity: worker utilisation this week — open capacity
-- feeds the shift matcher".
--
-- * employees.weekly_capacity_hours: how many hours a week a worker is available for. When not set
--   it defaults by employment type (full-time 38, part-time 24, casual 20) so the view works on
--   day one; managers set the real figure from the capacity view.
-- * worker_capacity_week(week): each active worker's capacity, rostered hours, open hours,
--   utilisation and whether they're blocked (compliance gap or leave all week).
-- * suggest_roster_fills (the unfilled-shift matcher) now skips workers blocked by compliance and
--   workers the shift would take past capacity, and lists the rest most-open-capacity first.

alter table public.employees add column if not exists weekly_capacity_hours numeric(5,2);
do $$ begin
  alter table public.employees add constraint employees_weekly_capacity_ck
    check (weekly_capacity_hours is null or (weekly_capacity_hours >= 0 and weekly_capacity_hours <= 80));
exception when duplicate_object then null; end $$;

create or replace function public._worker_capacity(_emp public.employees)
returns numeric language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select coalesce(_emp.weekly_capacity_hours,
                  case _emp.schads_employment_type when 'full_time' then 38 when 'part_time' then 24 else 20 end)::numeric;
$$;

-- Rostered (not cancelled) hours for a worker in the Monday-start week containing _day.
create or replace function public._worker_week_hours(_employee_id uuid, _day date, _exclude_shift uuid default null)
returns numeric language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(round(sum(extract(epoch from (
           (s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '1 day' else interval '0' end)
           - (s.shift_date + s.start_time))) / 3600.0)::numeric, 2), 0)
    from public.client_shifts s
   where s.employee_id = _employee_id
     and s.shift_date between date_trunc('week', _day)::date and date_trunc('week', _day)::date + 6
     and coalesce(s.status, '') <> 'cancelled'
     and s.start_time is not null and s.end_time is not null
     and (_exclude_shift is null or s.id <> _exclude_shift);
$$;
revoke all on function public._worker_week_hours(uuid, date, uuid) from public, anon, authenticated;

create or replace function public.worker_capacity_week(_week_start date)
returns table(employee_id uuid, full_name text, employment_type text, capacity_hours numeric, capacity_is_default boolean,
              rostered_hours numeric, open_hours numeric, utilisation_pct numeric, leave_days integer,
              blocked_reason text, status text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_mon date := date_trunc('week', _week_start)::date;
begin
  if v_uid is null then return; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.is_tenant_staff(v_uid) then return; end if;
  return query
  with w as (
    select e.id, e.full_name, e.schads_employment_type, public._worker_capacity(e) as cap, e.weekly_capacity_hours is null as dflt,
           public._worker_week_hours(e.id, v_mon) as hrs,
           (select count(distinct d)::int from public.leave_requests l, generate_series(v_mon, v_mon + 6, interval '1 day') d
             where l.employee_id = e.id and l.status = 'approved' and d::date between l.start_date and l.end_date) as leave,
           public.worker_compliance_gap(e.id, greatest(v_mon, current_date)) as gap
      from public.employees e
     where e.tenant_id = v_tenant and e.is_active
  )
  select w.id, w.full_name, w.schads_employment_type, w.cap, w.dflt, w.hrs, greatest(w.cap - w.hrs, 0),
         case when w.cap > 0 then round(w.hrs / w.cap * 100, 0) end,
         w.leave,
         case when w.gap is not null then 'Compliance: ' || w.gap
              when w.leave >= 7 then 'On leave all week' end,
         case when w.gap is not null or w.leave >= 7 then 'blocked'
              when w.cap > 0 and w.hrs > w.cap then 'over'
              when w.cap > 0 and w.hrs >= w.cap * 0.85 then 'near'
              when w.hrs = 0 then 'idle'
              else 'ok' end
    from w
   order by case when w.gap is not null or w.leave >= 7 then 1 else 0 end, (w.cap - w.hrs) desc, w.full_name;
end; $$;
revoke all on function public.worker_capacity_week(date) from public, anon;
grant execute on function public.worker_capacity_week(date) to authenticated;

create or replace function public.set_worker_capacity(_employee_id uuid, _hours numeric)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_old numeric;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)
          or public.has_role(v_uid, 'platform_admin'::app_role)) then raise exception 'not_authorised'; end if;
  select tenant_id, weekly_capacity_hours into v_tenant, v_old from public.employees where id = _employee_id;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if _hours is not null and (_hours < 0 or _hours > 80) then raise exception 'invalid_hours'; end if;
  update public.employees set weekly_capacity_hours = _hours where id = _employee_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'worker_capacity_set', 'employee', _employee_id, jsonb_build_object('hours', v_old), jsonb_build_object('hours', _hours));
end; $$;
revoke all on function public.set_worker_capacity(uuid, numeric) from public, anon;
grant execute on function public.set_worker_capacity(uuid, numeric) to authenticated;

-- The unfilled-shift matcher, capacity-aware. Unchanged otherwise (see 20260807104000).
create or replace function public.suggest_roster_fills()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  rec record; mgr record;
  v_all text[]; v_count int; v_names text; v_hrs numeric;
  v_gaps int := 0; v_suggested int := 0;
begin
  for rec in
    select cs.id, cs.tenant_id, cs.shift_date, cs.start_time, cs.end_time, c.name as client_name
    from public.client_shifts cs
    left join public.clients c on c.id = cs.client_id
    where cs.status in ('scheduled', 'draft') and cs.employee_id is null
      and cs.shift_date >= current_date and cs.shift_date < current_date + 14
  loop
    v_gaps := v_gaps + 1;
    if exists (select 1 from public.roster_fill_log where shift_id=rec.id and suggested_on=current_date) then
      continue;
    end if;

    v_hrs := case when rec.start_time is null or rec.end_time is null then 0
                  else extract(epoch from ((rec.shift_date + rec.end_time + case when rec.end_time <= rec.start_time then interval '1 day' else interval '0' end)
                                           - (rec.shift_date + rec.start_time))) / 3600.0 end;

    select array_agg(x.full_name order by x.open_hours desc, x.full_name) into v_all
    from (
      select e.full_name, public._worker_capacity(e) - public._worker_week_hours(e.id, rec.shift_date) as open_hours
      from public.employees e
      where e.tenant_id = rec.tenant_id and e.is_active = true and e.onboarding_status = 'approved'
        and public.worker_compliance_gap(e.id, rec.shift_date) is null
        and not exists (
          select 1 from public.leave_requests l
          where l.employee_id = e.id and l.status = 'approved' and rec.shift_date between l.start_date and l.end_date
        )
        and not exists (
          select 1 from public.worker_unavailability wu
          where wu.employee_id = e.id
            and (
              (wu.is_recurring and wu.day_of_week = extract(dow from rec.shift_date)::int)
              or (not wu.is_recurring and rec.shift_date between wu.start_date and coalesce(wu.end_date, wu.start_date))
            )
            and (
              wu.start_time is null or wu.end_time is null or rec.start_time is null or rec.end_time is null
              or (wu.start_time < rec.end_time and wu.end_time > rec.start_time)
            )
        )
        and not exists (
          select 1 from public.client_shifts cs2
          where cs2.employee_id = e.id and cs2.shift_date = rec.shift_date and cs2.id <> rec.id
            and cs2.status in ('scheduled','completed')
            and (rec.start_time is null or rec.end_time is null
                 or (cs2.start_time < rec.end_time and cs2.end_time > rec.start_time))
        )
    ) x
    where x.open_hours >= v_hrs;

    v_count := coalesce(array_length(v_all, 1), 0);
    v_names := array_to_string(v_all[1:5], ', ');
    if v_count > 5 then v_names := v_names || ' and ' || (v_count - 5) || ' more'; end if;

    for mgr in
      select distinct ur.user_id from public.user_roles ur join public.profiles pr on pr.id=ur.user_id
      where pr.tenant_id=rec.tenant_id and ur.role in ('manager'::app_role,'company_admin'::app_role)
    loop
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (rec.tenant_id, mgr.user_id,
        case when v_count > 0 then 'Unfilled shift — workers available' else 'Unfilled shift — no cover found' end,
        'Shift'||coalesce(' for '||rec.client_name,'')||' on '||to_char(rec.shift_date,'DD Mon')||
          coalesce(' at '||to_char(rec.start_time,'HH24:MI'),'')||' has no worker assigned. '||
          case when v_count > 0 then v_count||' with open capacity: '||v_names||'.'
               else 'No compliant worker has capacity — please arrange cover.' end,
        case when v_count > 0 then 'warning' else 'error' end,
        false, '/planning');
    end loop;

    insert into public.roster_fill_log (tenant_id, shift_id, suggested_on)
      values (rec.tenant_id, rec.id, current_date) on conflict do nothing;
    v_suggested := v_suggested + 1;
  end loop;

  return jsonb_build_object('gaps', v_gaps, 'suggested', v_suggested, 'run_at', now());
end; $$;
