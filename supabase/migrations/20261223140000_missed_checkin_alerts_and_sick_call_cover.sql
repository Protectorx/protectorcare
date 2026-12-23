-- Late and missed clock-in alerts, and cover for sick calls (work board P06).
--
-- 1. Missed check-in. The alert type 'missed_checkin' existed (the Shift alerts panel draws it) but nothing raised
--    it: the only code that could, detectMissedCheckins() in geofence-engine.ts, was never called, and it read the
--    shift's times as UTC. sweep_missed_checkins() now runs every five minutes. A rostered shift (scheduled,
--    confirmed or approved: all before delivery) whose worker has not checked in once the organisation's grace
--    period after the start has passed gets one missed_checkin alert for that worker, and the organisation's managers
--    (who do the rostering) are told, and so is the worker if they have a login (the PIN-only worker app has no
--    notification feed yet). A worker who took the shift over from an offer gets the grace
--    period from when they accepted it. When the worker then checks in, the alert closes itself and says how late
--    they were (or that the check-in was on time and only recorded late), and the managers are told.
--    A check-in counts whether it names the shift or, as the Attendance tab records it, only the worker and the client,
--    at a time within the shift's check-in window (two hours either side, as the roster guard allows).
--    Per organisation, in tenant_settings.settings: missed_checkin_alerts_enabled (default on) and
--    missed_checkin_grace_minutes (default 15, from 1 to 240). Company admins set them on the Settings page.
--    Which shift and worker have been alerted is kept in missed_checkin_log, which only the database writes. Alerts
--    are not used for that: a signed-in worker could write alerts that name them (worker_self_scope).
--    The sweep and a check-in both take a lock on the shift (an advisory lock, so a check-in does not lock the shift's
--    row) before they look at the log, so a check-in made while the sweep runs either stops the alert or closes it.
--
-- 2. Sick calls. A worker who cannot work a rostered shift (sick, or declining it) says so from the worker app
--    (worker_mobile_report_absence) or the signed-in worker portal, or the office records the call
--    (report_shift_absence). The shift is released, so it is vacant; open swap requests on it are cancelled; a
--    shift alert is raised and the managers are told. A manager then approves the replacements to offer it to (the
--    app ranks them within the sick worker's provider: triggerSickLeaveReplacement), and approve_sick_call_cover sends
--    the offers through broadcast_shift_offer, so the first to accept wins and the accept-time gates (leave, double
--    booking, compliance) apply as for any offer. The sick call closes itself when the shift is filled or cancelled,
--    or when it ends unfilled.
--    Releasing an authorised shift whose subcontractor comes from its worker resets its authorisation (the provider is
--    briefly none). When a worker of the same provider then fills it while it is still pending, it is marked as
--    awaiting re-authorisation (shift_awaiting_reauthorisation), so it waits for two fresh sign-offs like any other
--    reset. Nothing is put back automatically: a decision recorded while it was vacant stands.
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

-- Has this worker checked in to this shift? A check-in that names the shift, or one recorded without a shift (the
-- Attendance tab) for the same client within the shift's check-in window: two hours either side, as the roster guard
-- allows (so a split shift's morning check-in does not count for the evening).
create or replace function public._shift_has_check_in(_shift uuid, _employee uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (
    select 1
      from public.client_shifts cs
      left join lateral public._shift_bounds(cs.id) b on true
      join public.client_attendance a
        on a.employee_id = _employee
       and (a.shift_id = cs.id
            or (a.shift_id is null and a.client_id = cs.client_id
                and a.check_in >= b.starts_at - interval '2 hours' and a.check_in <= b.ends_at + interval '2 hours'))
     where cs.id = _shift);
$$;
revoke all on function public._shift_has_check_in(uuid, uuid) from public, anon, authenticated;

-- One row per shift and worker that has had a missed check-in alert. Written only by the definer functions below.
create table if not exists public.missed_checkin_log (
  shift_id uuid not null references public.client_shifts(id) on delete cascade,
  employee_id uuid not null references public.employees(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  alert_id uuid references public.shift_alerts(id) on delete set null,
  raised_at timestamptz not null default now(),
  checked_in_at timestamptz,
  primary key (shift_id, employee_id)
);
alter table public.missed_checkin_log enable row level security;
revoke all on public.missed_checkin_log from public, anon, authenticated;
-- auditors write nothing (security catalogue gate W), here or in shift_sick_calls below
drop trigger if exists trg_auditor_read_only on public.missed_checkin_log;
create trigger trg_auditor_read_only before insert or update or delete or truncate on public.missed_checkin_log
  for each statement execute function public.tg_block_auditor_writes();
comment on table public.missed_checkin_log is
  'Shifts and workers that have had a missed_checkin alert (sweep_missed_checkins), so each is alerted once. No policies: only the definer functions read or write it.';

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Sick calls (the table first: the sweep also closes sick calls whose shift ended unfilled)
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
  -- the shift's authorisation when it was released, to put back when the same provider fills it
  held_authorization jsonb,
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
drop trigger if exists trg_auditor_read_only on public.shift_sick_calls;
create trigger trg_auditor_read_only before insert or update or delete or truncate on public.shift_sick_calls
  for each statement execute function public.tg_block_auditor_writes();
revoke all on public.shift_sick_calls from public, anon, authenticated;
grant select on public.shift_sick_calls to authenticated;
-- Staff and office readers of the organisation. Not workers: a sick call names who else was offered the shift.
drop policy if exists shift_sick_calls_read on public.shift_sick_calls;
create policy shift_sick_calls_read on public.shift_sick_calls
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.is_tenant_staff(auth.uid()) or (select public._worker_scope_office_reader())));

-- ---------------------------------------------------------------------------------------------------------------
-- The sweep (every five minutes)
-- ---------------------------------------------------------------------------------------------------------------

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
  v_closed int := 0;
  v_when text;
  v_link text;
begin
  for r in
    with t as (
      select tn.id as tenant_id, public.tenant_tz(tn.id) as tz, public._missed_checkin_grace_minutes(tn.id) as grace
        from public.tenants tn
    )
    select cs.id, cs.tenant_id, cs.client_id, cs.employee_id, cs.shift_date, cs.start_time, t.grace,
           c.name as client_name, e.full_name as employee_name, e.user_id as employee_user
      from public.client_shifts cs
      join t on t.tenant_id = cs.tenant_id and t.grace is not null
      join public.employees e on e.id = cs.employee_id
      left join public.clients c on c.id = cs.client_id
     where cs.status in ('scheduled', 'confirmed', 'approved')
       and cs.employee_id is not null
       and cs.start_time is not null
       and coalesce(cs.is_demo_data, false) = false
       -- the index-friendly bound; the exact window is the next three lines
       and cs.shift_date between current_date - 2 and current_date + 1
       and (cs.shift_date + cs.start_time) at time zone t.tz <= now() - make_interval(mins => t.grace)
       and (cs.shift_date + cs.start_time) at time zone t.tz > now() - interval '24 hours'
       -- a shift entered after it started is a record of work, not a roster the worker could have missed
       and cs.created_at < (cs.shift_date + cs.start_time) at time zone t.tz
       -- a worker who took the shift over from an offer has the grace period from when they accepted it
       and not exists (select 1 from public.shift_offers o
                        where o.shift_id = cs.id and o.offered_to_employee_id = cs.employee_id and o.status = 'accepted'
                          and o.responded_at > now() - make_interval(mins => t.grace))
       and not exists (select 1 from public.missed_checkin_log l where l.shift_id = cs.id and l.employee_id = cs.employee_id)
       and not public._shift_has_check_in(cs.id, cs.employee_id)
     order by cs.shift_date, cs.start_time
  loop
    -- Take the shift (a sick call holds its row) and the check-in lock (a check-in holds that), then look again. A
    -- check-in or sick call that committed meanwhile is seen now; one still in progress is left for the next run. A
    -- check-in that comes after this waits for the check-in lock, and so finds the log row below and closes the alert.
    perform 1 from public.client_shifts cs
     where cs.id = r.id and cs.employee_id = r.employee_id and cs.status in ('scheduled', 'confirmed', 'approved')
     for update skip locked;
    continue when not found;
    continue when not pg_try_advisory_xact_lock(hashtext('missed_checkin'), hashtext(r.id::text));
    continue when public._shift_has_check_in(r.id, r.employee_id);

    insert into public.missed_checkin_log (shift_id, employee_id, tenant_id)
    values (r.id, r.employee_id, r.tenant_id)
    on conflict (shift_id, employee_id) do nothing;
    continue when not found;

    v_when := to_char(r.shift_date, 'FMDay DD Mon') || ' ' || to_char(r.start_time, 'HH24:MI');
    v_link := format('/client-management?tab=shift_alerts&shift=%s&date=%s', r.id, r.shift_date);

    insert into public.shift_alerts (tenant_id, shift_id, client_id, employee_id, alert_type, severity, status, title, description)
    values (r.tenant_id, r.id, r.client_id, r.employee_id, 'missed_checkin', 'high', 'open', 'Missed check-in',
            format('%s has not checked in to the shift with %s that started %s. The grace period is %s minutes.',
                   coalesce(r.employee_name, 'The worker'), coalesce(r.client_name, 'the client'), v_when, r.grace))
    returning id into v_alert;
    update public.missed_checkin_log set alert_id = v_alert where shift_id = r.id and employee_id = r.employee_id;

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

  -- A sick call whose shift ended with nobody covering it is over (its alert stays open for the office).
  with closed as (
    update public.shift_sick_calls sc
       set status = 'closed', closed_at = now(), close_note = 'The shift ended without cover.', updated_at = now()
     where sc.status in ('awaiting_approval', 'offered')
       and (select b.ends_at from public._shift_bounds(sc.shift_id) b) <= now()
    returning 1
  )
  select count(*) into v_closed from closed;

  return jsonb_build_object('raised', v_raised, 'sick_calls_closed', v_closed);
end;
$$;
revoke all on function public.sweep_missed_checkins() from public, anon, authenticated;

-- A check-in after the alert closes it, saying when the worker checked in. Never blocks the check-in itself.
create or replace function public.tg_attendance_closes_missed_checkin()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tz text := public.tenant_tz(new.tenant_id);
  v_shift uuid := new.shift_id;
  l record;
  v_at timestamptz := coalesce(new.check_in, now());
  v_late int;
  v_grace int;
  v_entered text := '';
  v_title text;
  v_note text;
begin
  if v_shift is null then
    -- recorded without its shift (the Attendance tab): the worker's shift with that client whose check-in window holds
    -- this time, the nearest start first. Found before the lock below, so the log is read only after it.
    select cs.id into v_shift
      from public.client_shifts cs
      cross join lateral public._shift_bounds(cs.id) b
     where cs.employee_id = new.employee_id and cs.client_id = new.client_id
       and cs.status in ('scheduled', 'confirmed', 'approved', 'in_progress')
       and v_at >= b.starts_at - interval '2 hours' and v_at <= b.ends_at + interval '2 hours'
     order by abs(extract(epoch from (b.starts_at - v_at)))
     limit 1;
    if v_shift is null then return null; end if;
  end if;

  -- The sweep holds this lock while it writes the log; waiting for it here means that log row, if any, is there. An
  -- advisory lock, not the shift row's: a check-in leaves the row's own locks as they were.
  perform pg_advisory_xact_lock(hashtext('missed_checkin'), hashtext(v_shift::text));
  select ml.shift_id, ml.alert_id, ml.tenant_id, cs.shift_date, cs.start_time,
         c.name as client_name, e.full_name as employee_name
    into l
    from public.missed_checkin_log ml
    join public.client_shifts cs on cs.id = ml.shift_id
    left join public.clients c on c.id = cs.client_id
    left join public.employees e on e.id = ml.employee_id
   where ml.shift_id = v_shift and ml.employee_id = new.employee_id and ml.checked_in_at is null
   for update of ml;
  if l.shift_id is null then return null; end if;

  v_grace := coalesce(public._missed_checkin_grace_minutes(l.tenant_id), 15);
  v_late := greatest(0, floor(extract(epoch from (v_at - (l.shift_date + l.start_time) at time zone v_tz)) / 60))::int;
  -- the server's clock, not the check-in's own time: an offline check-in synced later, or a backdated one, shows
  if now() - v_at > interval '2 minutes' then
    v_entered := format(' (entered at %s)', to_char(now() at time zone v_tz, 'HH24:MI'));
  end if;
  if v_late > v_grace then
    v_title := 'Late check-in';
    v_note := format('Checked in late at %s, %s minutes after the rostered start%s.', to_char(v_at at time zone v_tz, 'HH24:MI'), v_late, v_entered);
  else
    v_title := 'Check-in recorded';
    v_note := format('Check-in recorded for %s, within the grace period%s.', to_char(v_at at time zone v_tz, 'HH24:MI'), v_entered);
  end if;

  update public.missed_checkin_log set checked_in_at = v_at where shift_id = l.shift_id and employee_id = new.employee_id;
  update public.shift_alerts
     set status = 'resolved', resolved_at = now(), resolution_notes = v_note, updated_at = now()
   where id = l.alert_id and status in ('open', 'escalated');
  perform public._notify_tenant_managers(l.tenant_id, v_title,
    format('%s, shift with %s: %s', coalesce(l.employee_name, 'A worker'), coalesce(l.client_name, 'a client'), v_note),
    'info', format('/client-management?tab=shift_alerts&shift=%s&date=%s', l.shift_id, l.shift_date));
  return null;
exception when others then
  raise warning '[tg_attendance_closes_missed_checkin] shift %: %', coalesce(v_shift, new.shift_id), sqlerrm;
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
-- Reporting a sick call
-- ---------------------------------------------------------------------------------------------------------------

-- Records the call for the worker assigned to the shift. Callers have checked who is asking; this checks again,
-- under the shift's row lock, that the worker is still the shift's.
create or replace function public._record_shift_absence(_shift uuid, _employee uuid, _kind text, _reason text,
                                                        _via text, _by uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  s public.client_shifts;
  v_id uuid;
  v_reason text := nullif(btrim(coalesce(_reason, '')), '');
  v_held jsonb;
  v_name text;
  v_when text;
  v_alert_type text;
  v_title text;
  v_link text;
begin
  if _kind is null or _kind not in ('sick', 'declined') then raise exception 'invalid_kind'; end if;
  if v_reason is not null and length(v_reason) > 1000 then raise exception 'reason_too_long'; end if;

  select * into s from public.client_shifts where id = _shift for update;
  if s.id is null or _employee is null or s.employee_id is distinct from _employee then
    raise exception 'Shift not found for this worker';
  end if;
  if s.status is null or s.status not in ('scheduled', 'confirmed', 'approved') or coalesce(s.is_locked, false) then
    raise exception 'shift_not_open';
  end if;
  if s.start_time is null or s.end_time is null or (select b.ends_at from public._shift_bounds(s.id) b) <= now() then
    raise exception 'shift_ended';
  end if;
  if public._shift_has_check_in(s.id, _employee) then raise exception 'already_checked_in'; end if;
  if exists (select 1 from public.shift_sick_calls sc where sc.shift_id = s.id and sc.status in ('awaiting_approval', 'offered')) then
    raise exception 'already_reported';
  end if;

  if s.authorization_status = 'authorized' or s.coordinator_authorized_at is not null or s.provider_authorized_at is not null then
    v_held := jsonb_build_object(
      'provider', public._shift_live_provider(s.employee_id, s.delivered_by_entity_id, s.subcontractor_entity_id),
      'authorization_status', s.authorization_status,
      'coordinator_authorized_by', s.coordinator_authorized_by, 'coordinator_authorized_at', s.coordinator_authorized_at,
      'provider_authorized_by', s.provider_authorized_by, 'provider_authorized_at', s.provider_authorized_at,
      'client_id', s.client_id, 'shift_date', s.shift_date, 'start_time', s.start_time, 'end_time', s.end_time,
      'unit_price', s.unit_price, 'item', public._support_item_code(s.ndis_support_item_number));
  end if;

  insert into public.shift_sick_calls (tenant_id, shift_id, employee_id, kind, reason, reported_via, reported_by, held_authorization)
  values (s.tenant_id, s.id, _employee, _kind, v_reason, _via, _by, v_held)
  returning id into v_id;

  -- Release the shift: it is vacant until a replacement accepts an offer (or the office assigns one).
  update public.client_shifts set employee_id = null, updated_at = now() where id = s.id;
  -- a swap of this shift can no longer happen, and the other worker in each request is told (the one who called in knows)
  with cancelled as (
    update public.shift_swap_requests
       set status = 'cancelled', decided_at = now(), updated_at = now(),
           decision_reason = 'The shift was released: its worker cannot work it.'
     where status in ('pending_colleague', 'pending_manager') and (shift_id = s.id or return_shift_id = s.id)
    returning requester_employee_id, target_employee_id
  )
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select s.tenant_id, e.user_id, 'Shift swap cancelled',
         format('The swap for the shift on %s was cancelled: the shift was released.', to_char(s.shift_date, 'FMDay DD Mon')),
         'info', '/m/work'
    from cancelled c
    join public.employees e
      on e.id = case when c.requester_employee_id = _employee then c.target_employee_id else c.requester_employee_id end
   where e.user_id is not null;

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
  -- the worker said why they are not there, so their missed check-in, if any, is answered
  update public.shift_alerts sa
     set status = 'resolved', resolved_at = now(), updated_at = now(),
         resolution_notes = case _kind when 'sick' then 'The worker called in sick.' else 'The worker said they cannot work the shift.' end
    from public.missed_checkin_log ml
   where ml.shift_id = s.id and ml.employee_id = _employee and sa.id = ml.alert_id and sa.status in ('open', 'escalated');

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

-- ---------------------------------------------------------------------------------------------------------------
-- Approving cover, and closing the sick call
-- ---------------------------------------------------------------------------------------------------------------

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
  if (select b.ends_at from public._shift_bounds(sc.shift_id) b) <= now() then raise exception 'shift_ended'; end if;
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
-- cancelled, and so does its alert. A shift that was authorised before the release, filled again by the same provider,
-- is marked as awaiting re-authorisation. Never blocks the roster change itself.
create or replace function public.tg_shift_sick_call_follow()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_status text;
  v_note text;
  v_held jsonb;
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
   where shift_id = new.id and status in ('awaiting_approval', 'offered')
  returning held_authorization into v_held;
  if not found then return null; end if;

  update public.shift_alerts
     set status = 'resolved', resolved_at = now(), resolution_notes = v_note, updated_at = now()
   where shift_id = new.id and alert_type in ('sick_leave', 'shift_declined') and status in ('open', 'escalated');

  -- Filled by a worker of the provider it was authorised for, and still pending (nobody has decided it since the
  -- release): it waits for two fresh sign-offs, as any reset authorised shift does. Its own block, so a failure here
  -- never undoes the sick call's closing above.
  if v_status = 'covered' and v_held is not null and v_held->>'provider' is not null
     and public._shift_live_provider(new.employee_id, new.delivered_by_entity_id, new.subcontractor_entity_id)
           is not distinct from (v_held->>'provider')::uuid
     and new.authorization_status = 'pending'
     and new.coordinator_authorized_at is null and new.provider_authorized_at is null then
    begin
      insert into public.shift_awaiting_reauthorisation (shift_id, reset_at, changed, reset_by)
      values (new.id, now(), 'worker (sick call cover)', auth.uid())
      on conflict (shift_id) do update
         set reset_at = excluded.reset_at, changed = excluded.changed, reset_by = excluded.reset_by;
    exception when others then
      raise warning '[tg_shift_sick_call_follow] shift % re-authorisation mark: %', new.id, sqlerrm;
    end;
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
-- The audit actions only the server writes: as before, plus this change's two (shift_sick_call_reported and
-- sick_call_cover_approved), so a client cannot write rows that look like them. This replaces the function whole: a
-- later migration that replaces it must keep these.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_server_only_actions()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  select array[
    'ai_auto_act_mistake', 'ai_connection_unreadable', 'api_client_created', 'applicant_hired', 'approve',
    'audit_export',
    'audit_export_approved', 'audit_export_declined', 'audit_export_requested', 'auditor_consent_bypass',
    'auditor_document_opened', 'auditor_export', 'auditor_session_started', 'auto_linked', 'billing_resync',
    'billing_resync_dry_run', 'billing_run_created', 'billing_run_status', 'br1_subcontractor_referred',
    'br1_transition_cancelled', 'br1_transition_completed', 'br1_transition_declared',
    'br1_transition_notice_started', 'br1_transition_rejected', 'br1_transition_verified', 'branding_updated',
    'cancellation_pay_superseded', 'care_plan_approved', 'care_plan_ndis_decrypt', 'care_plan_rejected',
    'chat_channel_archived', 'claim_ndis_decrypt', 'claim_ndis_draft_failed',
    'claim_outside_funding_periods', 'claim_pricing_region_set', 'claim_priced_above_recommended_max', 'cleared',
    'client_document_opened_in_app', 'client_document_shared', 'client_document_unshared', 'client_ndis_lookup',
    'client_pii_decrypt', 'client_pii_match', 'compliance_chase', 'compliance_escalate', 'coordinator_assigned',
    'coordinator_assignment_updated', 'coordinator_designated', 'coordinator_designation_revoked',
    'coordinator_unassigned', 'demo_data_cleared', 'document_request_fulfilled', 'document_verified',
    'dual_factor_disabled', 'dual_factor_enabled', 'email_campaign_failed', 'email_campaign_scheduled',
    'email_campaign_sent', 'email_campaign_unscheduled', 'employee_bank_decrypt', 'employee_details_updated',
    'engagement_classification_set', 'entity_bank_decrypt', 'entity_contact_updated', 'fairness_alert_actioned',
    'family_access_revoked', 'family_contact_nominated', 'family_request_approved', 'family_request_denied',
    'final_report_required', 'firewall_mode_changed', 'funder_payment_recorded', 'funding_period_rolled_over',
    'funding_periods_generated',
    'hcp_prices_approved', 'hcp_prices_rejected',
    'helpdesk_ticket_logged', 'helpdesk_ticket_updated', 'hours_overrun_approved', 'infected_public_object_removed',
    'intake_stage_moved', 'integration_status_updated', 'invoice_skipped_no_rate', 'invoice_skipped_zero_total',
    'job_position_created', 'job_position_deleted', 'job_position_updated', 'kb_article_archived',
    'kb_article_created', 'kb_article_draft', 'kb_article_published', 'kb_article_updated', 'laya_decision_flagged',
    'laya_decision_reviewed', 'laya_settings_updated', 'leave_approved', 'leave_rejected', 'leave_requested',
    'legal_nominee_ended', 'legal_nominee_marked', 'manual_timesheet_approved', 'manual_timesheet_declined',
    'mportal_caseload_imported', 'mportal_client_onboarded', 'mportal_invoice_approve', 'mportal_invoice_query',
    'mportal_invoice_resolved', 'mportal_note_dismissed', 'mportal_note_satisfied', 'ndis_claim_ndis_decrypt',
    'ndis_claims_invoiced', 'ndis_claims_submitted', 'ops_exception_group_resolved', 'ops_exception_resolved',
    'participant_provider_choice', 'payment_release_requested', 'payment_restricted', 'payment_restriction_cleared',
    'payroll_adjustments_applied', 'payroll_entry_corrected', 'payroll_entry_flag_dismissed',
    'payroll_entry_flagged', 'payroll_run_discarded', 'payslip_generated', 'plan_review_evidence_built',
    'plan_review_status', 'platform_inbound_email_changed', 'platform_operator_claimed', 'platform_support_status',
    'pm_ndia_claim_export', 'pm_ndia_claim_reexport', 'pm_risk_cleared', 'pm_risk_held', 'portal_request_actioned',
    'portal_request_rejected', 'print_document_opened', 'profile_change_applied', 'profile_change_approved',
    'profile_change_cancelled', 'profile_change_first_approval', 'profile_change_rejected',
    'provider_remittance_created',
    'qualification_added', 'qualification_verified', 'regulatory_notice_acknowledged', 'remittance_paid',
    'remittance_payment_request_cancelled', 'remittance_payment_requested', 'remittance_shift_netted',
    'remittance_shift_paid', 'remittance_shift_recovered', 'reportable_incident_recorded', 'retention_destruction',
    'roc_version_activated', 'roster_published', 'sah_carryover', 'sah_quarter_provisioned', 'sales_enquiry_status',
    'sc_audit_finding_recorded', 'schads_award_cutover', 'schads_award_rates_provisioned',
    'schads_mapping_confirmed', 'schads_mapping_unconfirmed', 'schads_mappings_created',
    'screening_verification_recorded', 'service_agreement_accepted_in_app', 'service_agreement_amounts_repaired',
    'service_agreement_cancelled', 'service_agreement_edited', 'service_agreement_sent', 'service_agreement_signed',
    'service_agreement_variation_started', 'shift_added', 'shift_authorization_leg', 'shift_authorization_rejected',
    'shift_authorization_reset', 'shift_authorized', 'shift_charges_reconciled', 'shift_invoices_approved',
    'shift_offer_accepted', 'shift_offer_broadcast', 'shift_offers_all_declined', 'shift_pay_recalculated', 'shift_sick_call_reported',
    'shift_swap_approved', 'shift_swap_cancelled', 'shift_swap_colleague_accepted', 'shift_swap_colleague_declined',
    'shift_swap_declined', 'shift_swap_requested', 'sick_call_cover_approved', 'space_coordinator_goal_added', 'space_coordinator_goal_amended',
    'space_coordinator_plan_added', 'space_coordinator_plan_amended', 'space_coordinator_support_added',
    'space_coordinator_support_amended', 'sub_space_coordinator_assigned', 'sub_space_coordinator_unassigned',
    'sub_space_shift_booked', 'sub_space_shift_cancelled', 'sub_space_shift_changed',
    'sub_worker_screening_submitted', 'subcontractor_care_note', 'subcontractor_claim_amount_reset',
    'subcontractor_claim_authorized', 'subcontractor_claim_item_reset', 'subcontractor_claim_leg_recorded',
    'subcontractor_claim_rejected', 'subcontractor_claim_reopened', 'subcontractor_disengaged',
    'subcontractor_liability_unauthorized', 'subcontractor_participant_report', 'submission_converted_to_incident',
    'submission_marked_paid', 'tax_declaration_recorded', 'tenant_holiday_override_deleted',
    'tenant_holiday_override_set', 'tenant_mfa_policy_changed', 'timesheet_approved', 'timesheet_rejected',
    'timesheet_submitted', 'umbrella_invoice_from_claim', 'umbrella_invoice_from_claim_failed',
    'upload_quarantine_manual_release', 'user_mfa_disabled', 'user_mfa_enabled', 'user_role_granted',
    'user_role_revoked', 'voluntary_super_changed', 'weekly_invoice_disputed', 'weekly_invoice_issued',
    'weekly_invoice_line_corrected', 'weekly_invoice_line_removed', 'weekly_invoice_reissued',
    'weekly_invoice_reopened', 'weekly_invoice_withdrawn_empty', 'worker_capacity_set',
    'worker_date_of_birth_added', 'worker_document_uploaded', 'worker_mobile_pin_set',
    'worker_mobile_setup_completed', 'worker_onboarding_approved', 'worker_onboarding_changes_requested',
    'worker_onboarding_details', 'worker_onboarding_submitted', 'worker_qualification_added'
  ]::text[]
$function$;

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
