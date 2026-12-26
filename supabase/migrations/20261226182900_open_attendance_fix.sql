-- Q65: after Q53 a pay run waits for every open attendance record to be closed; this gives a manager the way to close
-- one with its real time, and stops the remaining ways worked time could still go unpaid.
--
-- 1. fix_attendance_record (staff, not for their own record, audited, with a reason): records the real check-out time
--    (and hours) of another worker's open record, care or HR, or of one closed with no hours; or voids such a record
--    entered by mistake. The record's own triggers still run: the roster cap on care hours, and Q35's banning checks
--    as they apply to a change of check-out (one that adds a barred day is refused). A record with no rostered hours
--    (HR, or care with no shift) takes at most 16 hours, or up to 24 when the manager states the hours; a locked care
--    record is not voided. When the time is inside a pay run that is no longer a draft, the answer says so
--    (in_closed_run): that run's entry is corrected for it.
--    record_sleepover_period_end does the same for an active period of a sleepover night with no end. Both say when the
--    time is inside a pay run that is no longer a draft (in_closed_run; not for a void, which was never paid).
-- 2. HR attendance: a check-out more than 16 hours after the check-in, written through the API, is refused
--    (attendance_too_long); a manager records a longer one with fix_attendance_record. The Attendances page's Check Out recorded now and paid the whole time since the check-in: on a record left open
--    three weeks, about 500 hours. A manager records the real time instead (fix_attendance_record).
-- 3. The pay run lists for review, so it is not approved until they are fixed:
--      a closed record with no hours (none recorded, or none though time passed between check-in and check-out) that is
--        not held for its clock times (no_worked_hours); it was skipped;
--      a sleepover whose night has an active period with no end (sleepover_period_open); the period was skipped, and
--        still is in the night's pay, which stays as it was.
--    review_manual_timesheet now reads payroll_runs (a payroll table), so SEC6's C8 probe lists it.
--    Each review item names the record (attendance_id and source, or sleepover_period_id) for the Payroll page.
-- 4. review_manual_timesheet refuses to approve a manual time entry whose time is in the window of a run that is no
--    longer a draft and pays the worker: the next run starts where that run stopped, so the time would never be paid.
--    The manager corrects that run's entry instead (correct_payroll_entry), and declines the manual entry. A worker
--    with no entry in that run (or paid by a subcontractor) has no entry to correct: the entry is approved, and the
--    audit row names the run, for the pay to be made outside it.
-- The three new audit actions are written by these functions only (audit_server_only_actions).
--
-- Patched in place on the live definitions (Q53's 20261226152100 for the pay run's compute and lock; 20261029130000
-- for review_manual_timesheet): LF-normalised, each text found exactly once, skipped when applied. SEC7d's server-side
-- writes and SEC7E's payroll module gate are unchanged.

-- The pay runs, no longer drafts, whose window holds a moment ('PAY-0004 (paid), ...'; null: none): time there is paid
-- only by correcting that run.
create or replace function public._payroll_closed_runs_at(_tenant uuid, _at timestamptz)
returns text language sql stable set search_path to 'public', 'pg_catalog' as $$
  select string_agg(r.run_number || ' (' || r.status || ')', ', ' order by r.period_start)
    from public.payroll_runs r
   where r.tenant_id = _tenant and r.status <> 'draft'
     and _at >= coalesce(r.covered_from, r.period_start::timestamp at time zone public.tenant_tz(_tenant))
     and _at < coalesce(r.covered_to, (r.period_end + 1)::timestamp at time zone public.tenant_tz(_tenant))
$$;
revoke all on function public._payroll_closed_runs_at(uuid, timestamptz) from public, anon, authenticated;

create or replace function public.fix_attendance_record(_source text, _id uuid, _action text, _reason text,
                                                        _check_out timestamptz default null, _worked_hours numeric default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid; v_reason text := btrim(coalesce(_reason, ''));
  v_old jsonb; v_new jsonb; v_emp uuid; v_in timestamptz; v_out timestamptz; v_hours numeric; v_held boolean := false;
  v_elapsed numeric; v_locked boolean := false; v_rostered numeric; v_closed text;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  if public.current_user_is_auditor() then
    raise exception 'auditor_read_only: an auditor reads attendance but never changes it' using errcode = '42501';
  end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'forbidden: only a manager, company admin or platform admin fixes another worker''s attendance' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if _source is null or _source not in ('care', 'hr') or _action is null or _action not in ('check_out', 'void') then
    raise exception 'attendance_fix_invalid: the record is care or hr, and the fix is check_out or void' using errcode = 'check_violation';
  end if;
  if length(v_reason) < 5 then
    raise exception 'attendance_fix_reason_required: say why (at least 5 characters)' using errcode = 'check_violation';
  end if;
  if _source = 'care' then
    select to_jsonb(a), a.employee_id, a.check_in, a.check_out, a.worked_hours, coalesce(a.clock_times_held, false),
           coalesce(a.is_locked, false), (select b.rostered_hours from public._shift_bounds(a.shift_id) b where a.shift_id is not null)
      into v_old, v_emp, v_in, v_out, v_hours, v_held, v_locked, v_rostered
      from public.client_attendance a where a.id = _id and a.tenant_id = v_tenant for update;
  else
    select to_jsonb(a), a.employee_id, a.check_in, a.check_out, a.worked_hours
      into v_old, v_emp, v_in, v_out, v_hours
      from public.attendances a where a.id = _id and a.tenant_id = v_tenant for update;
  end if;
  if v_old is null then raise exception 'attendance record not found'; end if;
  if exists (select 1 from public.employees e where e.id = v_emp and e.user_id = v_uid) then
    raise exception 'attendance_own_record: another manager fixes your own attendance' using errcode = '42501';
  end if;
  if v_held then
    raise exception 'attendance_clock_times_held: this record''s clock times are held; decide them on the shift''s alert' using errcode = 'check_violation';
  end if;
  -- only a record that cannot be paid as it stands: open, or closed with no hours
  if v_out is not null and coalesce(v_hours, 0) > 0 then
    raise exception 'attendance_fix_not_needed: this record is checked out with % hours; a pay run already paying it is corrected with correct_payroll_entry', v_hours
      using errcode = 'check_violation';
  end if;
  if _action = 'void' then
    if v_locked then
      raise exception 'attendance_locked: this record is locked (its timesheet or billing is final); it is not voided' using errcode = 'check_violation';
    end if;
    if _source = 'care' then delete from public.client_attendance where id = _id;
    else delete from public.attendances where id = _id; end if;
  else
    if _check_out is null or _check_out <= v_in or _check_out > now() then
      raise exception 'attendance_check_out_invalid: the check-out is after the check-in (%) and not in the future', v_in
        using errcode = 'check_violation';
    end if;
    v_elapsed := round((extract(epoch from (_check_out - v_in)) / 3600.0)::numeric, 2);
    -- no roster to cap the hours (HR, or care with no rostered shift): at most 16 hours, or 24 when the hours are stated
    if (_source = 'hr' or coalesce(v_rostered, 0) <= 0)
       and (v_elapsed > 24 or (v_elapsed > 16 and _worked_hours is null)) then
      raise exception 'attendance_too_long: a check-out % hours after the check-in: check the time (up to 24 hours when you also enter the hours worked)', v_elapsed
        using errcode = 'check_violation';
    end if;
    v_hours := coalesce(_worked_hours, v_elapsed);
    if v_hours <= 0 or v_hours > v_elapsed then
      raise exception 'attendance_hours_invalid: the hours are more than 0 and at most the % between the check-in and the check-out', v_elapsed
        using errcode = 'check_violation';
    end if;
    if _source = 'care' then
      update public.client_attendance a set check_out = _check_out, worked_hours = v_hours,
             notes = concat_ws(E'\n', nullif(a.notes, ''), 'Check-out recorded by a manager: ' || v_reason)
       where a.id = _id returning to_jsonb(a) into v_new;
    else
      update public.attendances a set check_out = _check_out, worked_hours = v_hours,
             notes = concat_ws(E'\n', nullif(a.notes, ''), 'Check-out recorded by a manager: ' || v_reason)
       where a.id = _id returning to_jsonb(a) into v_new;
    end if;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, case _action when 'void' then 'attendance_voided' else 'attendance_check_out_recorded' end,
          case _source when 'care' then 'client_attendance' else 'attendance' end, _id, v_old,
          coalesce(v_new, '{}'::jsonb) || jsonb_build_object('reason', v_reason));
  -- a check-out recorded inside a pay run that is no longer a draft: that run's entry is corrected for it (the next run
  -- starts after it); a voided record was never paid, so nothing is said
  if _action = 'check_out' then
    v_closed := public._payroll_closed_runs_at(v_tenant, v_in);
  end if;
  return jsonb_build_object('id', _id, 'action', _action, 'check_out', v_new->'check_out', 'worked_hours', v_new->'worked_hours',
                            'in_closed_run', v_closed);
end $$;

create or replace function public.record_sleepover_period_end(_period_id uuid, _end_ts timestamptz, _reason text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_reason text := btrim(coalesce(_reason, '')); p public.sleepover_periods;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  if public.current_user_is_auditor() then
    raise exception 'auditor_read_only: an auditor reads attendance but never changes it' using errcode = '42501';
  end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'forbidden: only a manager, company admin or platform admin fixes another worker''s attendance' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if length(v_reason) < 5 then
    raise exception 'attendance_fix_reason_required: say why (at least 5 characters)' using errcode = 'check_violation';
  end if;
  select * into p from public.sleepover_periods where id = _period_id and tenant_id = v_tenant for update;
  if p.id is null then raise exception 'sleepover period not found'; end if;
  if p.end_ts is not null then
    raise exception 'sleepover_period_closed: this period already ends at %', p.end_ts using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.employees e
              where e.user_id = v_uid and e.id in (p.employee_id, (select s.employee_id from public.client_shifts s where s.id = p.shift_id))) then
    raise exception 'attendance_own_record: another manager fixes your own attendance' using errcode = '42501';
  end if;
  if _end_ts is null or _end_ts <= p.start_ts or _end_ts > now() or _end_ts > p.start_ts + interval '12 hours' then
    raise exception 'sleepover_period_end_invalid: the end is after the start (%), within 12 hours of it, and not in the future', p.start_ts
      using errcode = 'check_violation';
  end if;
  update public.sleepover_periods set end_ts = _end_ts,
         note = concat_ws(E'\n', nullif(note, ''), 'End recorded by a manager: ' || v_reason)
   where id = _period_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'sleepover_period_end_recorded', 'sleepover_period', _period_id, to_jsonb(p),
          jsonb_build_object('end_ts', _end_ts, 'reason', v_reason));
  return jsonb_build_object('id', _period_id, 'end_ts', _end_ts, 'in_closed_run', public._payroll_closed_runs_at(v_tenant, p.start_ts));
end $$;

revoke all on function public.fix_attendance_record(text, uuid, text, text, timestamptz, numeric) from public, anon;
grant execute on function public.fix_attendance_record(text, uuid, text, text, timestamptz, numeric) to authenticated;
revoke all on function public.record_sleepover_period_end(uuid, timestamptz, text) from public, anon;
grant execute on function public.record_sleepover_period_end(uuid, timestamptz, text) to authenticated;

-- 2. An HR check-out more than 16 hours after the check-in (after attendances_worker_clock stamps a worker's own)
create or replace function public.tg_attendances_checkout_window()
returns trigger language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  -- the API's writes (a server function, such as fix_attendance_record, checks its own)
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if new.check_out is not null and new.check_in is not null
     and (tg_op = 'INSERT' or new.check_out is distinct from old.check_out or new.check_in is distinct from old.check_in)
     and new.check_out - new.check_in > interval '16 hours' then
    raise exception 'attendance_too_long: a check-out % hours after the check-in is not a day''s work: a manager records the real check-out time (Attendances, Check Out)',
      round((extract(epoch from (new.check_out - new.check_in)) / 3600.0)::numeric, 1) using errcode = 'check_violation';
  end if;
  return new;
end $$;
revoke all on function public.tg_attendances_checkout_window() from public, anon, authenticated;
drop trigger if exists attendances_zz_checkout_window on public.attendances;
create trigger attendances_zz_checkout_window before insert or update of check_in, check_out on public.attendances
  for each row execute function public.tg_attendances_checkout_window();

-- 3 and 4: in place
do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      -- 3a. each record's id goes with it through the compute
      (1, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o1$'broken', o.broken, 'care', o.src = 1, 'manual', o.src = 2) ORDER BY o.ord)$o1$,
$n1$'broken', o.broken, 'care', o.src = 1, 'manual', o.src = 2, 'id', o.id) ORDER BY o.ord)$n1$),
      (2, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o2$(x->>'care')::boolean AS care, coalesce((x->>'manual')::boolean, false) AS manual
$o2$,
$n2$(x->>'care')::boolean AS care, coalesce((x->>'manual')::boolean, false) AS manual,
             (x->>'id')::uuid AS rec_id
$n2$),
      -- 3b. an open record's review item names it
      (3, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o3$'hours', 0, 'reason', 'no_check_out', 'shift_id', r.shift_id, 'check_in', to_jsonb(r.check_in)));$o3$,
$n3$'hours', 0, 'reason', 'no_check_out', 'shift_id', r.shift_id, 'check_in', to_jsonb(r.check_in),
          'attendance_id', r.rec_id, 'source', CASE WHEN r.care THEN 'care' ELSE 'hr' END));$n3$),
      -- 3c. a closed record whose hours are missing
      (4, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o4$      -- b. no worked hours: nothing to pay
      v_hours := coalesce(r.worked_hours, 0);
      IF v_hours <= 0 THEN CONTINUE; END IF;
$o4$,
$n4$      -- b. no worked hours: nothing to pay; but one whose hours are missing (none recorded, or none though time passed
      -- between its check-in and check-out) is listed for review (Q65): dropped, it would never be paid
      v_hours := coalesce(r.worked_hours, 0);
      IF v_hours <= 0 THEN
        IF r.worked_hours IS NULL OR r.check_out > r.check_in + interval '1 minute' THEN
          v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'),
            'hours', 0, 'reason', 'no_worked_hours', 'shift_id', r.shift_id, 'attendance_id', r.rec_id,
            'source', CASE WHEN r.care THEN 'care' ELSE 'hr' END));
        END IF;
        CONTINUE;
      END IF;
$n4$),
      -- 3d. a sleepover night with an active period that has no end
      (5, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o5$        v_paid_sleep := v_paid_sleep || r.shift_id::text;
      END IF;
$o5$,
$n5$        v_paid_sleep := v_paid_sleep || r.shift_id::text;
      END IF;
      -- c2. an active period of the night with no end (Q65): its time is not known, so the night is listed for review
      -- (the rest of the night is still worked out, as before; the run is not approved until the period has its end)
      IF r.sleepover AND r.shift_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.sleepover_periods sp
           WHERE sp.tenant_id = _tenant AND sp.shift_id = r.shift_id AND sp.end_ts IS NULL) THEN
        v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'),
          'hours', v_hours, 'reason', 'sleepover_period_open', 'shift_id', r.shift_id,
          'sleepover_period_id', (SELECT sp.id FROM public.sleepover_periods sp
                                   WHERE sp.tenant_id = _tenant AND sp.shift_id = r.shift_id AND sp.end_ts IS NULL
                                   ORDER BY sp.start_ts, sp.id LIMIT 1)));
      END IF;
$n5$),
      -- 3e. the approval refusal names them
      (6, 'public.tg_payroll_run_lock()',
$o6$               WHEN 'manual_entry_pending' THEN 'a manual time entry waiting for a manager''s decision'
$o6$,
$n6$               WHEN 'manual_entry_pending' THEN 'a manual time entry waiting for a manager''s decision'
               WHEN 'no_worked_hours' THEN 'a closed shift with no hours recorded'
               WHEN 'sleepover_period_open' THEN 'a sleepover active period with no end recorded'
$n6$),
      -- 4. a manual entry in a run that is no longer a draft is not approved
      (7, 'public.review_manual_timesheet(uuid,boolean,uuid,text)',
$o7$declare m public.timesheet_manual_entries; v_tz text; v_in timestamptz; v_att uuid; v_client uuid; v_uid uuid;
$o7$,
$n7$declare m public.timesheet_manual_entries; v_tz text; v_in timestamptz; v_att uuid; v_client uuid; v_uid uuid;
  v_run_id uuid; v_run_number text; v_run_status text;
$n7$),
      (8, 'public.review_manual_timesheet(uuid,boolean,uuid,text)',
$o8$    v_in := (m.work_date + m.start_time) at time zone v_tz;
$o8$,
$n8$    v_in := (m.work_date + m.start_time) at time zone v_tz;
    -- Q65: a time in the window of a run that is no longer a draft would never be paid (the next run starts where that
    -- one stopped): that run's entry is corrected instead
    select r.id, r.run_number, r.status into v_run_id, v_run_number, v_run_status from public.payroll_runs r
     where r.tenant_id = m.tenant_id and r.status <> 'draft'
       and v_in >= coalesce(r.covered_from, r.period_start::timestamp at time zone v_tz)
       and v_in < coalesce(r.covered_to, (r.period_end + 1)::timestamp at time zone v_tz)
     order by r.period_start limit 1;
    if v_run_number is not null
       and exists (select 1 from public.payroll_entries pe where pe.payroll_run_id = v_run_id and pe.employee_id = m.employee_id) then
      raise exception 'manual_entry_in_closed_run: % is in pay run % (%), which has already worked out this time: correct that run''s entry for this worker with the hours (Payroll, Correct), then decline this entry noting the correction',
        m.work_date, v_run_number, v_run_status using errcode = 'check_violation';
    end if;
$n8$),
      (9, 'public.review_manual_timesheet(uuid,boolean,uuid,text)',
$o9$jsonb_build_object('hours', m.hours, 'work_date', m.work_date, 'attendance_id', v_att)$o9$,
$n9$jsonb_build_object('hours', m.hours, 'work_date', m.work_date, 'attendance_id', v_att, 'inside_closed_run', v_run_number)$n9$)
    ) as t(ord, sig, old, new)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');
    r.old := replace(r.old, E'\r\n', E'\n');
    r.new := replace(r.new, E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    m := (length(d) - length(replace(d, r.new, ''))) / length(r.new);
    -- already applied: the new text once, and the old text only where the new text itself holds it
    continue when m = 1 and n = (length(r.new) - length(replace(r.new, r.old, ''))) / length(r.old);
    if n <> 1 then
      raise exception 'Q65: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- The new audit actions are written by these functions only (appended by anchor, as 20261224151000 does).
DO $$
DECLARE v_def text; v_new text; a text;
BEGIN
  FOREACH a IN ARRAY ARRAY['attendance_check_out_recorded', 'attendance_voided', 'sleepover_period_end_recorded'] LOOP
    v_def := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
    IF position(quote_literal(a) in v_def) = 0 THEN
      v_new := replace(v_def, '''claim_outside_funding_periods'',', '''claim_outside_funding_periods'', ' || quote_literal(a) || ',');
      IF v_new = v_def THEN RAISE EXCEPTION 'audit_server_only_actions(): anchor claim_outside_funding_periods not found'; END IF;
      EXECUTE v_new;
    END IF;
    IF NOT (a = any (public.audit_server_only_actions())) THEN RAISE EXCEPTION '% is not a server-only audit action', a; END IF;
  END LOOP;
END $$;
