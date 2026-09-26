-- WORKER APP to the Worker design, part B: the Work hub — Offers, Board, Roster, Timesheets,
-- Unavailability, Leave, Pay slips, Expenses.
--
-- * worker_mobile_get_offers_detail: the offer cards — client, service, funding tag, the worker's
--   award rate for that day (confirmed SCHADS mapping × verified pay rate × weekend multiplier) and
--   the client's pin for a distance from the phone.
-- * worker_mobile_get_work_board: "My shifts" in five columns — offered, accepted, in progress,
--   submitted (timesheet ref + hours, awaiting payroll) and paid (pay runs with shift count and net).
-- * worker_mobile_get_roster_week: one week, every day, including shifts the client cancelled and
--   whether the worker is paid for them.
-- * Timesheets: the week's entries (from check-ins) with the week's approval state, whether award
--   rates and the worker's SCHADS level are verified for the period, and manual corrections —
--   timesheet_manual_entries, which a manager approves on the web (that creates the attendance
--   record payroll reads) or declines.

-- ── helpers ──────────────────────────────────────────────────────────────────────────────────────
-- Hourly rate the worker is paid on a given day, or null when the level / rate isn't verified.
create or replace function public._worker_day_rate(_employee_id uuid, _day date)
returns numeric language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select round(r.base_hourly_rate * case extract(isodow from _day)::int
           when 6 then coalesce(r.saturday_multiplier, 1) when 7 then coalesce(r.sunday_multiplier, 1) else 1 end, 2)
    from public.schads_worker_mapping m
    join public.schads_pay_rates r
      on r.tenant_id = m.tenant_id and r.classification_level = m.classification_level
     and coalesce(r.pay_point, 1) = coalesce(m.pay_point, 1)
     and r.stream = m.stream and r.employment_type = m.employment_type and coalesce(r.source, '') <> 'legacy'
     and coalesce(r.is_active, true) and r.verified_at is not null and r.superseded_at is null
     and r.effective_from <= _day and (r.effective_to is null or r.effective_to >= _day)
   where m.employee_id = _employee_id and m.status = 'confirmed'
   order by r.effective_from desc
   limit 1;
$$;
revoke all on function public._worker_day_rate(uuid, date) from public, anon, authenticated;

-- ── offers ───────────────────────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_get_offers_detail(_session_token text)
returns table(id uuid, shift_id uuid, shift_date date, start_time time, end_time time, client_name text, service text,
              funding_tag text, rate numeric, client_lat double precision, client_lng double precision, suburb text,
              note text, expires_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select o.id, o.shift_id, s.shift_date, s.start_time, s.end_time, c.name,
         coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')),
         public._shift_funding_tag(coalesce(s.segment, c.segment), s.ndis_support_item_number, c.support_level),
         public._worker_day_rate(_session.employee_id, s.shift_date),
         c.latitude, c.longitude, nullif(btrim(c.city), ''), o.note, o.expires_at
    from public.shift_offers o
    join public.client_shifts s on s.id = o.shift_id
    left join public.clients c on c.id = s.client_id
   where o.offered_to_employee_id = _session.employee_id and o.tenant_id = _session.tenant_id
     and o.status = 'pending' and (o.expires_at is null or o.expires_at > now())
   order by s.shift_date, s.start_time;
end; $$;
revoke all on function public.worker_mobile_get_offers_detail(text) from public;
grant execute on function public.worker_mobile_get_offers_detail(text) to anon, authenticated;

-- ── board ────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_get_work_board(_session_token text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_today date; v_out jsonb;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;

  with shifts as (
    select s.id, s.shift_date, s.start_time, s.end_time, s.status, c.name as client,
           a.check_in, a.check_out, a.worked_hours
      from public.client_shifts s
      left join public.clients c on c.id = s.client_id
      left join lateral (select x.check_in, x.check_out, x.worked_hours from public.client_attendance x
                          where x.shift_id = s.id and x.employee_id = _session.employee_id order by x.check_in desc limit 1) a on true
     where s.employee_id = _session.employee_id and s.tenant_id = _session.tenant_id
       and coalesce(s.status, '') <> 'cancelled'
       and s.shift_date between v_today - 42 and v_today + 28
  ), paid_runs as (
    select pr.id, pr.period_start, pr.period_end, pr.approved_at, pe.net_pay, pe.shifts
      from public.payroll_entries pe join public.payroll_runs pr on pr.id = pe.payroll_run_id
     where pe.employee_id = _session.employee_id and pr.tenant_id = _session.tenant_id and pr.approved_at is not null
  )
  select jsonb_build_object(
    'offered', coalesce((select jsonb_agg(jsonb_build_object('id', o.id, 'client', c.name, 'shift_date', s.shift_date, 'start_time', s.start_time, 'end_time', s.end_time) order by s.shift_date, s.start_time)
                  from public.shift_offers o join public.client_shifts s on s.id = o.shift_id left join public.clients c on c.id = s.client_id
                 where o.offered_to_employee_id = _session.employee_id and o.tenant_id = _session.tenant_id
                   and o.status = 'pending' and (o.expires_at is null or o.expires_at > now())), '[]'::jsonb),
    'accepted', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'client', client, 'shift_date', shift_date, 'start_time', start_time, 'end_time', end_time) order by shift_date, start_time)
                  from shifts where check_in is null and shift_date >= v_today and coalesce(status, '') not in ('completed')), '[]'::jsonb),
    'in_progress', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'client', client, 'shift_date', shift_date, 'check_in', check_in))
                  from shifts where check_in is not null and check_out is null), '[]'::jsonb),
    'submitted', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'client', s.client, 'shift_date', s.shift_date, 'ref', public._shift_ref(s.id), 'hours', s.worked_hours) order by s.shift_date desc)
                  from shifts s where s.check_out is not null
                   and not exists (select 1 from paid_runs p where s.shift_date between p.period_start and p.period_end)), '[]'::jsonb),
    'paid', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'paid_on', coalesce(p.approved_at::date, p.period_end), 'shifts', p.shifts, 'net', p.net_pay) order by p.period_end desc)
                  from (select * from paid_runs order by period_end desc limit 4) p), '[]'::jsonb)
  ) into v_out;
  return v_out;
end; $$;
revoke all on function public.worker_mobile_get_work_board(text) from public;
grant execute on function public.worker_mobile_get_work_board(text) to anon, authenticated;

-- ── roster week ──────────────────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_get_roster_week(_session_token text, _week_start date)
returns table(id uuid, shift_date date, start_time time, end_time time, client_name text, service text,
              funding_tag text, cancelled boolean, cancel_paid boolean, cancel_notice_hours numeric, cancelled_by text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if _week_start is null then raise exception 'invalid_week'; end if;
  return query
  select s.id, s.shift_date, s.start_time, s.end_time, c.name,
         coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')),
         public._shift_funding_tag(coalesce(s.segment, c.segment), s.ndis_support_item_number, c.support_level),
         s.status = 'cancelled',
         case when s.status = 'cancelled' then sc.worker_pay_outcome = 'payable' end,
         sc.notice_hours, sc.cancelled_by_kind
    from public.client_shifts s
    left join public.clients c on c.id = s.client_id
    left join lateral (select * from public.shift_cancellations x where x.shift_id = s.id and x.superseded_at is null
                        order by x.cancelled_at desc limit 1) sc on true
   where s.employee_id = _session.employee_id and s.tenant_id = _session.tenant_id
     and s.shift_date between _week_start and _week_start + 6
   order by s.shift_date, s.start_time;
end; $$;
revoke all on function public.worker_mobile_get_roster_week(text, date) from public;
grant execute on function public.worker_mobile_get_roster_week(text, date) to anon, authenticated;

-- ── timesheets ───────────────────────────────────────────────────────────────────────────────────
create table if not exists public.timesheet_manual_entries (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  work_date date not null,
  start_time time not null,
  end_time time not null,
  hours numeric(5,2) not null check (hours > 0 and hours <= 16),
  shift_id uuid references public.client_shifts(id) on delete set null,
  client_id uuid references public.clients(id) on delete set null,
  note text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  attendance_id uuid references public.client_attendance(id) on delete set null,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text,
  created_at timestamptz not null default now()
);
create index if not exists tme_employee_idx on public.timesheet_manual_entries (employee_id, work_date);
create index if not exists tme_pending_idx on public.timesheet_manual_entries (tenant_id) where status = 'pending';
alter table public.timesheet_manual_entries enable row level security;
drop policy if exists tme_staff_read on public.timesheet_manual_entries;
create policy tme_staff_read on public.timesheet_manual_entries for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid()) or employee_id = public.my_employee_id()));

create or replace function public.worker_mobile_get_timesheet_week(_session_token text, _week_start date)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_ts record; v_level_ok boolean; v_rate_ok boolean; v_tz text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if _week_start is null then raise exception 'invalid_week'; end if;
  v_tz := public.tenant_tz(_session.tenant_id);
  select status, review_note into v_ts from public.worker_timesheets
   where employee_id = _session.employee_id and week_start = _week_start;
  v_level_ok := exists (select 1 from public.schads_worker_mapping m where m.employee_id = _session.employee_id and m.status = 'confirmed');
  v_rate_ok := public._worker_day_rate(_session.employee_id, _week_start) is not null
           and public._worker_day_rate(_session.employee_id, _week_start + 6) is not null;
  return jsonb_build_object(
    'status', coalesce(v_ts.status, 'open'),
    'review_note', v_ts.review_note,
    'verified', v_level_ok and v_rate_ok,
    'entries', coalesce((
      select jsonb_agg(e order by e->>'sort' desc) from (
        select jsonb_build_object(
                 'id', a.id, 'kind', 'check_in', 'sort', a.check_in,
                 'work_date', (a.check_in at time zone v_tz)::date, 'client', c.name,
                 'start', (a.check_in at time zone v_tz)::time, 'end', (a.check_out at time zone v_tz)::time,
                 'hours', a.worked_hours, 'ref', case when a.shift_id is not null then public._shift_ref(a.shift_id) end,
                 'status', case when coalesce(v_ts.status, 'open') = 'approved' or a.is_locked then 'approved' else 'pending' end) e
          from public.client_attendance a left join public.clients c on c.id = a.client_id
         where a.employee_id = _session.employee_id and a.check_out is not null
           and (a.check_in at time zone v_tz)::date between _week_start and _week_start + 6
           and not exists (select 1 from public.timesheet_manual_entries m where m.attendance_id = a.id)
        union all
        select jsonb_build_object(
                 'id', m.id, 'kind', 'manual', 'sort', (m.work_date + m.start_time),
                 'work_date', m.work_date, 'client', c.name, 'start', m.start_time, 'end', m.end_time,
                 'hours', m.hours, 'ref', null, 'status', m.status, 'review_note', m.review_note)
          from public.timesheet_manual_entries m left join public.clients c on c.id = m.client_id
         where m.employee_id = _session.employee_id and m.work_date between _week_start and _week_start + 6
      ) x(e)), '[]'::jsonb));
end; $$;
revoke all on function public.worker_mobile_get_timesheet_week(text, date) from public;
grant execute on function public.worker_mobile_get_timesheet_week(text, date) to anon, authenticated;

create or replace function public.worker_mobile_add_manual_timesheet(_session_token text, _work_date date, _start time, _end time, _note text default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_hours numeric; v_shift record; v_id uuid; v_name text; v_today date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  if _work_date is null or _start is null or _end is null then raise exception 'invalid_times'; end if;
  if _work_date > v_today or _work_date < v_today - 28 then raise exception 'manual_entry_window'; end if;
  v_hours := round((extract(epoch from (_end - _start)) / 3600.0)::numeric + case when _end <= _start then 24 else 0 end, 2);
  if v_hours <= 0 or v_hours > 16 then raise exception 'invalid_times'; end if;
  if exists (select 1 from public.timesheet_manual_entries m where m.employee_id = _session.employee_id and m.work_date = _work_date
              and m.status <> 'declined' and m.start_time < _end and m.end_time > _start) then
    raise exception 'overlapping_entry';
  end if;
  -- Link it to that day's rostered shift when the times fall in its check-in window (2 h either
  -- side); otherwise the manager picks the client when approving.
  select s.id, s.client_id into v_shift from public.client_shifts s
   where s.employee_id = _session.employee_id and s.tenant_id = _session.tenant_id and s.shift_date = _work_date
     and coalesce(s.status, '') <> 'cancelled'
     and _start between s.start_time - interval '2 hours' and s.end_time + interval '2 hours'
   order by abs(extract(epoch from (s.start_time - _start)))
   limit 1;
  insert into public.timesheet_manual_entries (tenant_id, employee_id, work_date, start_time, end_time, hours, shift_id, client_id, note)
  values (_session.tenant_id, _session.employee_id, _work_date, _start, _end, v_hours, v_shift.id, v_shift.client_id, nullif(btrim(_note), ''))
  returning id into v_id;
  select full_name into v_name from public.employees where id = _session.employee_id;
  perform public._notify_tenant_managers(_session.tenant_id, 'Timesheet correction',
    coalesce(v_name, 'A worker') || ' added a manual entry for ' || to_char(_work_date, 'Dy DD Mon') || ' (' ||
    to_char(_start, 'HH24:MI') || '–' || to_char(_end, 'HH24:MI') || ').', 'info', '/timesheet-approvals');
  return v_id;
end; $$;
revoke all on function public.worker_mobile_add_manual_timesheet(text, date, time, time, text) from public;
grant execute on function public.worker_mobile_add_manual_timesheet(text, date, time, time, text) to anon, authenticated;

-- Manager decision on a manual entry. Approving creates the attendance record payroll reads.
create or replace function public.review_manual_timesheet(_entry_id uuid, _approve boolean, _client_id uuid default null, _note text default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare m public.timesheet_manual_entries; v_tz text; v_in timestamptz; v_att uuid; v_client uuid; v_uid uuid;
begin
  select * into m from public.timesheet_manual_entries where id = _entry_id for update;
  if m.id is null then raise exception 'entry not found'; end if;
  if m.tenant_id <> public.get_user_tenant_id(auth.uid()) or not public.is_tenant_staff(auth.uid()) then raise exception 'not allowed'; end if;
  if m.status <> 'pending' then raise exception 'already reviewed'; end if;
  if m.employee_id = public.my_employee_id() then raise exception 'you cannot review your own entry'; end if;
  if not _approve then
    update public.timesheet_manual_entries set status = 'declined', reviewed_by = auth.uid(), reviewed_at = now(), review_note = nullif(btrim(_note), '') where id = m.id;
  else
    v_client := coalesce(m.client_id, _client_id);
    if v_client is null then raise exception 'choose the client this time was worked for'; end if;
    if not exists (select 1 from public.clients c where c.id = v_client and c.tenant_id = m.tenant_id) then raise exception 'client not found'; end if;
    v_tz := public.tenant_tz(m.tenant_id);
    v_in := (m.work_date + m.start_time) at time zone v_tz;
    -- The manager's approval covers any time beyond the roster.
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, recorded_hours,
                                          overrun_approved_by, overrun_approved_at, notes)
    values (m.tenant_id, v_client, m.employee_id, m.shift_id, v_in, v_in + make_interval(secs => (m.hours * 3600)::int), m.hours, m.hours,
            auth.uid(), now(),
            'Manual timesheet entry approved' || coalesce(' — ' || nullif(btrim(_note), ''), ''))
    returning id into v_att;
    update public.timesheet_manual_entries set status = 'approved', client_id = v_client, attendance_id = v_att,
           reviewed_by = auth.uid(), reviewed_at = now(), review_note = nullif(btrim(_note), '') where id = m.id;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (m.tenant_id, auth.uid(), case when _approve then 'manual_timesheet_approved' else 'manual_timesheet_declined' end,
          'timesheet_manual_entry', m.id, jsonb_build_object('hours', m.hours, 'work_date', m.work_date, 'attendance_id', v_att));
  select user_id into v_uid from public.employees where id = m.employee_id;
  if v_uid is not null then
    perform public._notify_user(m.tenant_id, v_uid, case when _approve then 'Timesheet entry approved' else 'Timesheet entry declined' end,
      to_char(m.work_date, 'Dy DD Mon') || ' ' || to_char(m.start_time, 'HH24:MI') || '–' || to_char(m.end_time, 'HH24:MI')
        || coalesce(' — ' || nullif(btrim(_note), ''), ''), case when _approve then 'success' else 'warning' end, '/worker');
  end if;
  return v_att;
end; $$;
revoke all on function public.review_manual_timesheet(uuid, boolean, uuid, text) from public, anon;
grant execute on function public.review_manual_timesheet(uuid, boolean, uuid, text) to authenticated;

-- ── unavailability ───────────────────────────────────────────────────────────────────────────────
-- Same table the web portal writes; rostering and offers already respect it.
create or replace function public.worker_mobile_get_unavailability(_session_token text)
returns table(id uuid, is_recurring boolean, day_of_week integer, start_date date, end_date date,
              start_time time, end_time time, reason text, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select u.id, u.is_recurring, u.day_of_week, u.start_date, u.end_date, u.start_time, u.end_time, u.reason, u.created_at
    from public.worker_unavailability u
   where u.employee_id = _session.employee_id and u.tenant_id = _session.tenant_id
     and (u.is_recurring or u.end_date is null or u.end_date >= current_date - 1)
   order by u.is_recurring desc, u.start_date nulls last, u.created_at desc;
end; $$;
revoke all on function public.worker_mobile_get_unavailability(text) from public;
grant execute on function public.worker_mobile_get_unavailability(text) to anon, authenticated;

create or replace function public.worker_mobile_add_unavailability(_session_token text, _from date, _to date, _reason text default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if _from is null or _to is null or _to < _from then raise exception 'invalid_dates'; end if;
  if _from < current_date - 1 then raise exception 'past_dates'; end if;
  if _to > _from + 366 then raise exception 'invalid_dates'; end if;
  insert into public.worker_unavailability (tenant_id, employee_id, is_recurring, start_date, end_date, reason)
  values (_session.tenant_id, _session.employee_id, false, _from, _to, nullif(btrim(_reason), ''))
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.worker_mobile_add_unavailability(text, date, date, text) from public;
grant execute on function public.worker_mobile_add_unavailability(text, date, date, text) to anon, authenticated;

-- ── leave: what the balance calculation needs (the app runs the same leave engine as the web) ────
create or replace function public.worker_mobile_get_leave_basis(_session_token text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; e record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select hire_date, schads_employment_type into e from public.employees where id = _session.employee_id;
  return jsonb_build_object('hire_date', e.hire_date, 'employment_type', e.schads_employment_type,
                            'today', (now() at time zone public.tenant_tz(_session.tenant_id))::date);
end; $$;
revoke all on function public.worker_mobile_get_leave_basis(text) from public;
grant execute on function public.worker_mobile_get_leave_basis(text) to anon, authenticated;

-- ── pay slips: list + one slip's lines ──────────────────────────────────────────────────────────
create or replace function public.worker_mobile_get_pay_context(_session_token text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_org text; v_mask text; v_fund text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select coalesce(nullif(btrim(legal_name), ''), name) into v_org from public.tenants where id = _session.tenant_id;
  select nullif(btrim(bank_account_number_mask), ''), nullif(btrim(super_fund_name), '') into v_mask, v_fund
    from public.employees where id = _session.employee_id;
  return jsonb_build_object('employer', v_org, 'account_mask', v_mask, 'super_fund', v_fund,
    'frequency', coalesce((select case when avg(pr.period_end - pr.period_start) <= 8 then 'weekly'
                                       when avg(pr.period_end - pr.period_start) <= 16 then 'fortnightly' else 'monthly' end
                             from public.payroll_runs pr where pr.tenant_id = _session.tenant_id and pr.approved_at is not null), 'fortnightly'));
end; $$;
revoke all on function public.worker_mobile_get_pay_context(text) from public;
grant execute on function public.worker_mobile_get_pay_context(text) to anon, authenticated;

create or replace function public.worker_mobile_get_payslip_detail(_session_token text, _entry_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; r record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select pe.gross_pay, pe.tax_amount, pe.super_amount, pe.net_pay, pe.total_hours, pe.breakdown_json,
         pr.period_start, pr.period_end, pr.approved_at
    into r
    from public.payroll_entries pe join public.payroll_runs pr on pr.id = pe.payroll_run_id
   where pe.id = _entry_id and pe.employee_id = _session.employee_id and pr.tenant_id = _session.tenant_id and pr.approved_at is not null;
  if r.period_start is null then raise exception 'Pay slip not found'; end if;
  return jsonb_build_object('gross', r.gross_pay, 'tax', r.tax_amount, 'super', r.super_amount, 'net', r.net_pay,
    'hours', r.total_hours, 'breakdown', coalesce(r.breakdown_json, '{}'::jsonb),
    'period_start', r.period_start, 'period_end', r.period_end, 'paid_on', r.approved_at::date);
end; $$;
revoke all on function public.worker_mobile_get_payslip_detail(text, uuid) from public;
grant execute on function public.worker_mobile_get_payslip_detail(text, uuid) to anon, authenticated;

-- ── expenses ─────────────────────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_get_expenses(_session_token text)
returns table(id uuid, category text, amount numeric, expense_date date, description text, status text, has_receipt boolean, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select x.id, x.category::text, x.amount, x.expense_date, x.description, x.status::text, x.receipt_path is not null, x.created_at
    from public.expenses x
   where x.employee_id = _session.employee_id and x.tenant_id = _session.tenant_id
     and x.category::text <> 'km_reimbursement'
   order by x.created_at desc limit 100;
end; $$;
revoke all on function public.worker_mobile_get_expenses(text) from public;
grant execute on function public.worker_mobile_get_expenses(text) to anon, authenticated;

create or replace function public.worker_mobile_add_expense(_session_token text, _category text, _amount numeric, _note text default null)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_cat text; v_label text; v_uid uuid;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  -- The design's three categories.
  select c, l into v_cat, v_label from (values ('client_activity', 'participant_activity', 'Client activity'),
                                                ('consumables', 'supplies', 'Consumables'),
                                                ('parking', 'travel', 'Parking')) m(k, c, l)
   where m.k = _category;
  if v_cat is null then raise exception 'invalid_category'; end if;
  if _amount is null or _amount <= 0 or _amount > 5000 then raise exception 'invalid_amount'; end if;
  select user_id into v_uid from public.employees where id = _session.employee_id;
  insert into public.expenses (tenant_id, employee_id, description, amount, category, status, expense_date, created_by, notes)
  values (_session.tenant_id, _session.employee_id,
          v_label || coalesce(' — ' || nullif(btrim(_note), ''), ''), round(_amount, 2), v_cat::public.expense_category,
          'submitted', (now() at time zone public.tenant_tz(_session.tenant_id))::date, v_uid, 'Submitted from the worker app')
  returning id into v_id;
  perform public._notify_tenant_managers(_session.tenant_id, 'Expense claim',
    (select full_name from public.employees where id = _session.employee_id) || ' claimed $' || to_char(round(_amount, 2), 'FM999990.00') || ' (' || v_label || ').',
    'info', '/expenses');
  return v_id;
end; $$;
revoke all on function public.worker_mobile_add_expense(text, text, numeric, text) from public;
grant execute on function public.worker_mobile_add_expense(text, text, numeric, text) to anon, authenticated;
