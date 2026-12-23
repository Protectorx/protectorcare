-- Late and missed clock-in alerts, and cover for sick calls (work board P06).
--
-- 1. Missed check-in. The alert type 'missed_checkin' existed (the Shift alerts panel draws it) but nothing raised
--    it: the only code that could, detectMissedCheckins() in geofence-engine.ts, was never called, and it read the
--    shift's times as UTC. sweep_missed_checkins() now runs every five minutes. A rostered shift whose worker has
--    not checked in once the organisation's grace period after the start has passed gets one missed_checkin alert,
--    and the organisation's managers (who do the rostering) and the worker are told. When the worker then checks
--    in, the alert closes itself and says how late they were, and the managers are told.
--    Per organisation, in tenant_settings.settings: missed_checkin_alerts_enabled (default on) and
--    missed_checkin_grace_minutes (default 15, from 1 to 240). Company admins set them on the Settings page.
--    Which shifts have been alerted is kept in missed_checkin_log, which only the database writes. Alerts are not
--    used for that: a signed-in worker may write alerts that name them (worker_self_scope), so a row there could
--    have been written to keep the real alert away.
--
-- 2. Sick calls. A worker who cannot work a rostered shift (sick, or declining it) says so from the worker app
--    (worker_mobile_report_absence) or the signed-in worker portal, or the office records the call
--    (report_shift_absence). The shift is released, so it is vacant, a shift alert is raised and the managers are
--    told. A manager then approves the replacements to offer it to (the app ranks them within the sick worker's
--    provider: triggerSickLeaveReplacement), and approve_sick_call_cover sends the offers through
--    broadcast_shift_offer, so the first to accept wins and the accept-time gates (leave, double booking,
--    compliance) apply as for any offer. The sick call closes itself when the shift is filled or cancelled.
--
-- 3. Workers and shift alerts. A worker can no longer change an alert (worker_no_update): with worker_self_scope
--    alone, a signed-in worker could mark their own missed check-in resolved. A worker can still add only the
--    alert the worker web check-in raises (geofence_violation); staff are unchanged.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Missed check-in
-- ---------------------------------------------------------------------------------------------------------------

-- The grace period, in minutes, or null when the organisation has switched the alerts off.
create or replace function public._missed_checkin_grace_minutes(_tenant uuid)
returns integer
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case
           when lower(coalesce(ts.settings->>'missed_checkin_alerts_enabled', 'true')) in ('false', 'f', '0', 'no', 'off')
             then null
           when (ts.settings->>'missed_checkin_grace_minutes') ~ '^\s*\d{1,6}\s*$'
             then least(240, greatest(1, btrim(ts.settings->>'missed_checkin_grace_minutes')::int))
           else 15
         end
    from (select 1) one
    left join public.tenant_settings ts on ts.tenant_id = _tenant;
$$;
revoke all on function public._missed_checkin_grace_minutes(uuid) from public, anon, authenticated;

-- One row per shift that has had its missed check-in alert. Written only by the definer functions below.
create table if not exists public.missed_checkin_log (
  shift_id uuid primary key references public.client_shifts(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  alert_id uuid references public.shift_alerts(id) on delete set null,
  employee_id uuid references public.employees(id) on delete set null,
  raised_at timestamptz not null default now(),
  checked_in_at timestamptz
);
alter table public.missed_checkin_log enable row level security;
revoke all on public.missed_checkin_log from public, anon, authenticated;
-- auditors write nothing (security catalogue gate W), here or in shift_sick_calls below
create trigger trg_auditor_read_only before insert or update or delete or truncate on public.missed_checkin_log
  for each statement execute function public.tg_block_auditor_writes();
comment on table public.missed_checkin_log is
  'Shifts that have had a missed_checkin alert (sweep_missed_checkins), so each shift is alerted once. No policies: only the definer functions read or write it.';

create or replace function public.sweep_missed_checkins()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  r record;
  v_alert uuid;
  v_raised int := 0;
  v_when text;
  v_link text;
begin
  for r in
    with t as (
      select tn.id as tenant_id, public.tenant_tz(tn.id) as tz, public._missed_checkin_grace_minutes(tn.id) as grace
        from public.tenants tn
    )
    select cs.id, cs.tenant_id, cs.client_id, cs.employee_id, cs.shift_date, cs.start_time, cs.end_time, t.grace,
           c.name as client_name, e.full_name as employee_name, e.user_id as employee_user
      from public.client_shifts cs
      join t on t.tenant_id = cs.tenant_id and t.grace is not null
      join public.employees e on e.id = cs.employee_id
      left join public.clients c on c.id = cs.client_id
     where cs.status = 'scheduled'
       and cs.employee_id is not null
       and cs.start_time is not null
       and coalesce(cs.is_demo_data, false) = false
       -- the index-friendly bound; the exact window is the next three lines
       and cs.shift_date between current_date - 2 and current_date + 1
       and (cs.shift_date + cs.start_time) at time zone t.tz <= now() - make_interval(mins => t.grace)
       and (cs.shift_date + cs.start_time) at time zone t.tz > now() - interval '24 hours'
       -- a shift entered after it started is a record of work, not a roster the worker could have missed
       and cs.created_at < (cs.shift_date + cs.start_time) at time zone t.tz
       and not exists (select 1 from public.client_attendance a where a.shift_id = cs.id)
       and not exists (select 1 from public.missed_checkin_log l where l.shift_id = cs.id)
     order by cs.shift_date, cs.start_time
  loop
    insert into public.missed_checkin_log (shift_id, tenant_id, employee_id)
    values (r.id, r.tenant_id, r.employee_id)
    on conflict (shift_id) do nothing;
    continue when not found;

    v_when := to_char(r.shift_date, 'FMDay DD Mon') || ' ' || to_char(r.start_time, 'HH24:MI');
    v_link := format('/client-management?tab=shift_alerts&shift=%s&date=%s', r.id, r.shift_date);

    insert into public.shift_alerts (tenant_id, shift_id, client_id, employee_id, alert_type, severity, status, title, description)
    values (r.tenant_id, r.id, r.client_id, r.employee_id, 'missed_checkin', 'high', 'open', 'Missed check-in',
            format('%s has not checked in to the shift with %s that started %s. The grace period is %s minutes.',
                   coalesce(r.employee_name, 'The worker'), coalesce(r.client_name, 'the client'), v_when, r.grace))
    returning id into v_alert;
    update public.missed_checkin_log set alert_id = v_alert where shift_id = r.id;

    perform public._notify_tenant_managers(r.tenant_id, 'Missed check-in',
      format('%s has not checked in to the %s shift with %s, %s minutes after the start.',
             coalesce(r.employee_name, 'A worker'), v_when, coalesce(r.client_name, 'a client'), r.grace),
      'warning', v_link);
    perform public._notify_user(r.tenant_id, r.employee_user, 'You have not checked in',
      format('Your shift with %s started %s. Check in now, or tell the office if you cannot make it.',
             coalesce(r.client_name, 'your client'), v_when),
      'warning', '/m/today');
    v_raised := v_raised + 1;
  end loop;

  return jsonb_build_object('raised', v_raised);
end;
$$;
revoke all on function public.sweep_missed_checkins() from public, anon, authenticated;

-- A check-in after the alert closes it, with how late it was. Never blocks the check-in itself.
create or replace function public.tg_attendance_closes_missed_checkin()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  l record;
  v_tz text;
  v_at timestamptz;
  v_late int;
  v_note text;
begin
  if new.shift_id is null then return null; end if;
  select ml.shift_id, ml.alert_id, ml.tenant_id, cs.shift_date, cs.start_time, c.name as client_name, e.full_name as employee_name
    into l
    from public.missed_checkin_log ml
    join public.client_shifts cs on cs.id = ml.shift_id
    left join public.clients c on c.id = cs.client_id
    left join public.employees e on e.id = new.employee_id
   where ml.shift_id = new.shift_id and ml.checked_in_at is null
   for update of ml;
  if l.shift_id is null then return null; end if;

  v_tz := public.tenant_tz(l.tenant_id);
  v_at := coalesce(new.check_in, now());
  v_late := greatest(0, floor(extract(epoch from (v_at - (l.shift_date + l.start_time) at time zone v_tz)) / 60))::int;
  v_note := format('Checked in late at %s, %s minutes after the rostered start.', to_char(v_at at time zone v_tz, 'HH24:MI'), v_late);

  update public.missed_checkin_log set checked_in_at = v_at where shift_id = l.shift_id;
  update public.shift_alerts
     set status = 'resolved', resolved_at = now(), resolution_notes = v_note, updated_at = now()
   where id = l.alert_id and status in ('open', 'escalated');
  perform public._notify_tenant_managers(l.tenant_id, 'Late check-in',
    format('%s checked in to the shift with %s %s minutes after the start.',
           coalesce(l.employee_name, 'A worker'), coalesce(l.client_name, 'a client'), v_late),
    'info', format('/client-management?tab=shift_alerts&shift=%s&date=%s', l.shift_id, l.shift_date));
  return null;
exception when others then
  raise warning '[tg_attendance_closes_missed_checkin] shift %: %', new.shift_id, sqlerrm;
  return null;
end;
$$;
revoke all on function public.tg_attendance_closes_missed_checkin() from public, anon, authenticated;

drop trigger if exists attendance_closes_missed_checkin on public.client_attendance;
create trigger attendance_closes_missed_checkin
  after insert on public.client_attendance
  for each row execute function public.tg_attendance_closes_missed_checkin();

do $$
begin
  if not exists (select 1 from cron.job where jobname = 'sweep-missed-checkins') then
    perform cron.schedule('sweep-missed-checkins', '*/5 * * * *', 'select public.sweep_missed_checkins();');
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Sick calls
-- ---------------------------------------------------------------------------------------------------------------

create table if not exists public.shift_sick_calls (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  shift_id uuid not null references public.client_shifts(id) on delete cascade,
  -- the worker who cannot work the shift
  employee_id uuid references public.employees(id) on delete set null,
  kind text not null check (kind in ('sick', 'declined')),
  reason text check (reason is null or length(reason) <= 1000),
  reported_via text not null check (reported_via in ('worker_app', 'worker_portal', 'office')),
  reported_by uuid,
  reported_at timestamptz not null default now(),
  status text not null default 'awaiting_approval'
    check (status in ('awaiting_approval', 'offered', 'covered', 'closed')),
  approved_by uuid,
  approved_at timestamptz,
  offered_employee_ids uuid[] not null default '{}',
  covered_by_employee_id uuid references public.employees(id) on delete set null,
  closed_at timestamptz,
  close_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists shift_sick_calls_one_open
  on public.shift_sick_calls (shift_id) where status in ('awaiting_approval', 'offered');
create index if not exists shift_sick_calls_tenant_status on public.shift_sick_calls (tenant_id, status);
comment on table public.shift_sick_calls is
  'A worker could not work a rostered shift (sick, or declined it). The shift was released; a manager approves who it is offered to (approve_sick_call_cover). Written only by definer functions.';

alter table public.shift_sick_calls enable row level security;
create trigger trg_auditor_read_only before insert or update or delete or truncate on public.shift_sick_calls
  for each statement execute function public.tg_block_auditor_writes();
revoke all on public.shift_sick_calls from public, anon, authenticated;
grant select on public.shift_sick_calls to authenticated;
drop policy if exists shift_sick_calls_read on public.shift_sick_calls;
create policy shift_sick_calls_read on public.shift_sick_calls
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid())
              or (select public._worker_scope_office_reader())
              or employee_id = public.my_employee_id()));

-- Records the call for the worker assigned to the shift. Callers have checked who is asking.
create or replace function public._record_shift_absence(_shift uuid, _employee uuid, _kind text, _reason text,
                                                        _via text, _by uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  s record;
  v_id uuid;
  v_tz text;
  v_reason text := nullif(btrim(coalesce(_reason, '')), '');
  v_name text;
  v_when text;
  v_alert_type text;
  v_title text;
  v_link text;
begin
  if _kind is null or _kind not in ('sick', 'declined') then raise exception 'invalid_kind'; end if;
  if v_reason is not null and length(v_reason) > 1000 then raise exception 'reason_too_long'; end if;

  select cs.id, cs.tenant_id, cs.client_id, cs.employee_id, cs.shift_date, cs.start_time, cs.end_time, cs.status,
         coalesce(cs.is_locked, false) as is_locked
    into s
    from public.client_shifts cs
   where cs.id = _shift
   for update;
  if s.id is null or _employee is null or s.employee_id is distinct from _employee then
    raise exception 'Shift not found for this worker';
  end if;
  if s.status is distinct from 'scheduled' or s.is_locked then raise exception 'shift_not_open'; end if;
  v_tz := public.tenant_tz(s.tenant_id);
  if s.start_time is null or s.end_time is null
     or (s.shift_date + s.end_time + case when s.end_time < s.start_time then interval '1 day' else interval '0' end)
          at time zone v_tz <= now() then
    raise exception 'shift_ended';
  end if;
  if exists (select 1 from public.client_attendance a where a.shift_id = s.id) then raise exception 'already_checked_in'; end if;
  if exists (select 1 from public.shift_sick_calls sc where sc.shift_id = s.id and sc.status in ('awaiting_approval', 'offered')) then
    raise exception 'already_reported';
  end if;

  insert into public.shift_sick_calls (tenant_id, shift_id, employee_id, kind, reason, reported_via, reported_by)
  values (s.tenant_id, s.id, _employee, _kind, v_reason, _via, _by)
  returning id into v_id;

  -- Release the shift: it is vacant until a replacement accepts an offer (or the office assigns one).
  update public.client_shifts set employee_id = null, updated_at = now() where id = s.id;

  select full_name into v_name from public.employees where id = _employee;
  v_when := to_char(s.shift_date, 'FMDay DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI') || '-' || to_char(s.end_time, 'HH24:MI');
  v_alert_type := case _kind when 'sick' then 'sick_leave' else 'shift_declined' end;
  v_title := case _kind when 'sick' then 'Sick call: cover needed' else 'Shift declined: cover needed' end;
  v_link := format('/client-management?tab=shift_alerts&shift=%s&date=%s', s.id, s.shift_date);

  perform public._raise_shift_alert(s.tenant_id, s.id, s.client_id, _employee, v_alert_type, 'high', v_title,
    format('%s %s the shift on %s%s. The shift is vacant: approve who to offer it to.',
           coalesce(v_name, 'The worker'),
           case _kind when 'sick' then 'called in sick for' else 'cannot work' end,
           v_when, coalesce(' (' || v_reason || ')', '')));
  -- the worker said why they are not there, so the missed check-in, if any, is answered
  update public.shift_alerts sa
     set status = 'resolved', resolved_at = now(), updated_at = now(),
         resolution_notes = case _kind when 'sick' then 'The worker called in sick.' else 'The worker said they cannot work the shift.' end
    from public.missed_checkin_log ml
   where ml.shift_id = s.id and sa.id = ml.alert_id and sa.status in ('open', 'escalated');

  perform public._notify_tenant_managers(s.tenant_id, v_title,
    format('%s %s the shift on %s. Approve who to offer it to.', coalesce(v_name, 'A worker'),
           case _kind when 'sick' then 'called in sick for' else 'cannot work' end, v_when),
    'warning', v_link);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, _by, 'shift_sick_call_reported', 'client_shift', s.id,
          jsonb_build_object('sick_call_id', v_id, 'kind', _kind, 'employee_id', _employee, 'via', _via));

  return jsonb_build_object('sick_call_id', v_id, 'status', 'awaiting_approval');
end;
$$;
revoke all on function public._record_shift_absence(uuid, uuid, text, text, text, uuid) from public, anon, authenticated;

-- Signed in: the office records a call for the shift's worker, or a worker reports their own shift.
create or replace function public.report_shift_absence(p_shift_id uuid, p_kind text, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_emp uuid;
  v_mine uuid;
begin
  if v_uid is null then raise exception 'Shift not found for this worker'; end if;
  select tenant_id, employee_id into v_tenant, v_emp from public.client_shifts where id = p_shift_id;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'Shift not found for this worker';
  end if;
  if public.is_tenant_staff(v_uid) then
    if v_emp is null then raise exception 'no worker is assigned to this shift'; end if;
    return public._record_shift_absence(p_shift_id, v_emp, p_kind, p_reason, 'office', v_uid);
  end if;
  v_mine := public.my_employee_id();
  if v_mine is not null and v_emp is not distinct from v_mine then
    return public._record_shift_absence(p_shift_id, v_mine, p_kind, p_reason, 'worker_portal', v_uid);
  end if;
  raise exception 'Shift not found for this worker';
end;
$$;
revoke all on function public.report_shift_absence(uuid, text, text) from public, anon;
grant execute on function public.report_shift_absence(uuid, text, text) to authenticated;

-- The worker app (PIN session): a worker reports their own shift.
create or replace function public.worker_mobile_report_absence(_session_token text, _shift_id uuid, _kind text,
                                                               _reason text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  _session record;
  v_uid uuid;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not exists (select 1 from public.client_shifts cs
                  where cs.id = _shift_id and cs.tenant_id = _session.tenant_id and cs.employee_id = _session.employee_id) then
    raise exception 'Shift not found for this worker';
  end if;
  select user_id into v_uid from public.employees where id = _session.employee_id;
  return public._record_shift_absence(_shift_id, _session.employee_id, _kind, _reason, 'worker_app', v_uid);
end;
$$;
revoke all on function public.worker_mobile_report_absence(text, uuid, text, text) from public;
grant execute on function public.worker_mobile_report_absence(text, uuid, text, text) to anon, authenticated;

-- A manager approves the workers to offer the shift to. The offers go out through broadcast_shift_offer (staff of
-- the shift's organisation only; the shift must still be open). Can be repeated to offer to more workers.
create or replace function public.approve_sick_call_cover(p_sick_call_id uuid, p_employee_ids uuid[],
                                                          p_note text default null, p_expires_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_shift uuid;
  v_tenant uuid;
  sc public.shift_sick_calls;
  v_ids uuid[];
  v_res jsonb;
begin
  select shift_id, tenant_id into v_shift, v_tenant from public.shift_sick_calls where id = p_sick_call_id;
  if v_shift is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'sick call not found';
  end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'only tenant staff may approve cover for a sick call';
  end if;
  -- the shift first, then the sick call: the order accepting an offer takes them in
  perform 1 from public.client_shifts where id = v_shift for update;
  select * into sc from public.shift_sick_calls where id = p_sick_call_id for update;
  if sc.status not in ('awaiting_approval', 'offered') then
    raise exception 'this sick call is already %', sc.status;
  end if;
  select array_agg(distinct e.id) into v_ids
    from public.employees e
   where e.id = any(coalesce(p_employee_ids, '{}'::uuid[])) and e.tenant_id = sc.tenant_id;
  if v_ids is null then raise exception 'choose at least one worker to offer the shift to'; end if;
  if sc.employee_id = any(v_ids) then raise exception 'the worker who called in cannot be offered the shift'; end if;

  v_res := public.broadcast_shift_offer(sc.shift_id, v_ids, nullif(btrim(coalesce(p_note, '')), ''), p_expires_at);

  update public.shift_sick_calls
     set status = 'offered',
         approved_by = coalesce(approved_by, v_uid),
         approved_at = coalesce(approved_at, now()),
         offered_employee_ids = (select array_agg(distinct x) from unnest(offered_employee_ids || v_ids) x),
         updated_at = now()
   where id = sc.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (sc.tenant_id, v_uid, 'sick_call_cover_approved', 'client_shift', sc.shift_id,
          jsonb_build_object('sick_call_id', sc.id, 'employee_ids', to_jsonb(v_ids), 'offered', v_res->'offered'));
  return v_res || jsonb_build_object('sick_call_id', sc.id);
end;
$$;
revoke all on function public.approve_sick_call_cover(uuid, uuid[], text, timestamptz) from public, anon;
grant execute on function public.approve_sick_call_cover(uuid, uuid[], text, timestamptz) to authenticated;

-- An open sick call closes when its shift gets a worker (an accepted offer, or the office assigning one) or is
-- cancelled, and so does its alert. Never blocks the roster change itself.
create or replace function public.tg_shift_sick_call_follow()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_status text;
  v_note text;
begin
  if new.employee_id is not null and new.employee_id is distinct from old.employee_id then
    v_status := 'covered';
    v_note := format('Covered by %s.', coalesce((select full_name from public.employees where id = new.employee_id), 'another worker'));
  elsif new.status = 'cancelled' and old.status is distinct from 'cancelled' then
    v_status := 'closed';
    v_note := 'The shift was cancelled.';
  else
    return null;
  end if;

  update public.shift_sick_calls
     set status = v_status,
         covered_by_employee_id = case when v_status = 'covered' then new.employee_id end,
         closed_at = now(), close_note = v_note, updated_at = now()
   where shift_id = new.id and status in ('awaiting_approval', 'offered');
  if found then
    update public.shift_alerts
       set status = 'resolved', resolved_at = now(), resolution_notes = v_note, updated_at = now()
     where shift_id = new.id and alert_type in ('sick_leave', 'shift_declined') and status in ('open', 'escalated');
  end if;
  return null;
exception when others then
  raise warning '[tg_shift_sick_call_follow] shift %: %', new.id, sqlerrm;
  return null;
end;
$$;
revoke all on function public.tg_shift_sick_call_follow() from public, anon, authenticated;

drop trigger if exists client_shift_sick_call_follow on public.client_shifts;
create trigger client_shift_sick_call_follow
  after update of employee_id, status on public.client_shifts
  for each row execute function public.tg_shift_sick_call_follow();

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Workers and shift alerts
-- ---------------------------------------------------------------------------------------------------------------

drop policy if exists worker_no_update on public.shift_alerts;
create policy worker_no_update on public.shift_alerts
  as restrictive for update to authenticated
  using (public.is_tenant_staff(auth.uid()) or (select public._worker_scope_exempt()));

drop policy if exists worker_insert_geofence_only on public.shift_alerts;
create policy worker_insert_geofence_only on public.shift_alerts
  as restrictive for insert to authenticated
  with check (public.is_tenant_staff(auth.uid()) or (select public._worker_scope_exempt())
              or alert_type = 'geofence_violation');
