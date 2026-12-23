-- P14 (4 of 4): a timesheet week is the organisation's own week, not a UTC week.
--
-- Every path that counts or locks a timesheet's attendance used
--   check_in >= week_start::timestamptz and check_in < (week_start + 7)::timestamptz:
-- submit_timesheet (counts), review_timesheet (locks on approval), the nightly auto-approval by rule TS-01
-- (run_timesheet_automation) and the Ops Inbox approve / trim action (tg_ops_exception_apply_action). On the
-- hosted database the session time zone is UTC, so for an organisation in Sydney a "week starting Monday" ran
-- from Monday 10:00 or 11:00 local time to the next Monday 10:00 or 11:00: a Monday-morning shift was counted and
-- locked in the PREVIOUS week's timesheet. The worker's week view (worker_mobile_get_timesheet_week) already
-- shows the week by local dates.
--
-- Now:
--   * submit_timesheet counts from local midnight to local midnight (tenant_tz) and records the span it counted
--     (worker_timesheets.counted_from / counted_to). Where the same worker's timesheet for the week before or
--     after already exists, its own bound is used instead, so consecutive timesheets never overlap or leave a
--     gap. That matters at the switchover: the week before was counted by its UTC week, which ends on this
--     week's Monday at 10:00 or 11:00 local time, so this week starts there and no early-Monday shift is in two
--     timesheets (_timesheet_week_bounds).
--   * Every approval path locks exactly the span the timesheet was counted over (_timesheet_counted_range). A
--     timesheet submitted before this migration has no recorded span: it was counted by its UTC week, and is
--     locked, and read by the payroll export, by that week, matching the totals that were submitted.
--     Re-submitting it counts it again under the new rule.
--   * Nothing else in the four functions changes (same checks, same audit rows, same grants). The two
--     automation functions are their current definitions with only the lock condition replaced.
--
-- Pay runs record the instants they covered (covered_from / covered_to). A run made before this change covered
-- up to period_end 23:59:59 UTC (Monday 10:00/11:00 in eastern Australia), so the first run after it starts
-- where that run ended, not at local midnight: no early-Monday shift is paid twice.

ALTER TABLE public.worker_timesheets ADD COLUMN IF NOT EXISTS counted_from timestamptz;
ALTER TABLE public.worker_timesheets ADD COLUMN IF NOT EXISTS counted_to timestamptz;
COMMENT ON COLUMN public.worker_timesheets.counted_from IS
  'The first instant of attendance (check_in) this timesheet counted. NULL: submitted before 20261223204100, counted from week_start 00:00 UTC.';
COMMENT ON COLUMN public.worker_timesheets.counted_to IS
  'The first instant after the attendance this timesheet counted (check_in < counted_to). NULL: submitted before 20261223204100, counted to week_start + 7 at 00:00 UTC.';
ALTER TABLE public.payroll_runs ADD COLUMN IF NOT EXISTS covered_from timestamptz;
ALTER TABLE public.payroll_runs ADD COLUMN IF NOT EXISTS covered_to timestamptz;
COMMENT ON COLUMN public.payroll_runs.covered_from IS
  'The first instant (attendance check_in) this run covers. NULL: made before 20261223204100.';
COMMENT ON COLUMN public.payroll_runs.covered_to IS
  'The first instant this run does not cover (attendance check_in < covered_to). NULL: made before 20261223204100, which covered up to period_end 23:59:59 UTC.';

-- The span a timesheet counted: its recorded bounds, or for one submitted before this migration its UTC week.
CREATE OR REPLACE FUNCTION public._timesheet_counted_range(_timesheet_id uuid)
RETURNS tstzrange LANGUAGE sql STABLE SET search_path TO 'public','pg_catalog' AS $$
  SELECT tstzrange(COALESCE(t.counted_from, t.week_start::timestamp AT TIME ZONE 'UTC'),
                   COALESCE(t.counted_to, (t.week_start + 7)::timestamp AT TIME ZONE 'UTC'), '[)')
    FROM public.worker_timesheets t WHERE t.id = _timesheet_id;
$$;
REVOKE ALL ON FUNCTION public._timesheet_counted_range(uuid) FROM public, anon, authenticated;

-- The span a new or re-submitted timesheet counts: local midnight to local midnight, except that an existing
-- timesheet of the same worker for the week before (or after) keeps its own end (or start).
CREATE OR REPLACE FUNCTION public._timesheet_week_bounds(_tenant_id uuid, _employee_id uuid, _week_start date, _tz text,
  OUT counted_from timestamptz, OUT counted_to timestamptz)
LANGUAGE plpgsql STABLE SET search_path TO 'public','pg_catalog' AS $$
DECLARE v timestamptz;
BEGIN
  counted_from := _week_start::timestamp AT TIME ZONE _tz;
  counted_to := (_week_start + 7)::timestamp AT TIME ZONE _tz;
  SELECT upper(public._timesheet_counted_range(p.id)) INTO v FROM public.worker_timesheets p
   WHERE p.tenant_id = _tenant_id AND p.employee_id = _employee_id AND p.week_start = _week_start - 7
   ORDER BY p.updated_at DESC NULLS LAST LIMIT 1;
  IF FOUND THEN counted_from := v; END IF;
  SELECT lower(public._timesheet_counted_range(n.id)) INTO v FROM public.worker_timesheets n
   WHERE n.tenant_id = _tenant_id AND n.employee_id = _employee_id AND n.week_start = _week_start + 7
   ORDER BY n.updated_at DESC NULLS LAST LIMIT 1;
  IF FOUND THEN counted_to := v; END IF;
END $$;
REVOKE ALL ON FUNCTION public._timesheet_week_bounds(uuid, uuid, date, text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.submit_timesheet(_week_start date)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_emp uuid := public.my_employee_id(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
        v_hours numeric; v_lines int; v_id uuid; v_status text; v_from timestamptz; v_to timestamptz;
BEGIN
  IF v_emp IS NULL OR v_tenant IS NULL THEN RAISE EXCEPTION 'not_a_worker'; END IF;
  SELECT b.counted_from, b.counted_to INTO v_from, v_to
    FROM public._timesheet_week_bounds(v_tenant, v_emp, _week_start, public.tenant_tz(v_tenant)) b;
  SELECT COALESCE(sum(worked_hours),0), count(*) INTO v_hours, v_lines
    FROM public.client_attendance
   WHERE employee_id = v_emp
     AND check_in >= v_from
     AND check_in <  v_to;
  SELECT id, status INTO v_id, v_status FROM public.worker_timesheets
    WHERE tenant_id=v_tenant AND employee_id=v_emp AND week_start=_week_start FOR UPDATE;
  IF v_status = 'approved' THEN RAISE EXCEPTION 'already_approved'; END IF;
  IF v_id IS NULL THEN
    INSERT INTO public.worker_timesheets (tenant_id, employee_id, week_start, status, total_hours, line_count, submitted_at, counted_from, counted_to)
      VALUES (v_tenant, v_emp, _week_start, 'submitted', v_hours, v_lines, now(), v_from, v_to) RETURNING id INTO v_id;
  ELSE
    UPDATE public.worker_timesheets
      SET status='submitted', total_hours=v_hours, line_count=v_lines, submitted_at=now(),
          reviewed_by=NULL, reviewed_at=NULL, review_note=NULL, updated_at=now(), counted_from=v_from, counted_to=v_to
      WHERE id=v_id;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (v_tenant, auth.uid(), 'timesheet_submitted', 'worker_timesheet', v_id,
            jsonb_build_object('week_start',_week_start,'total_hours',v_hours,'line_count',v_lines));
  RETURN jsonb_build_object('id',v_id,'status','submitted','total_hours',v_hours,'line_count',v_lines);
END; $$;
REVOKE ALL ON FUNCTION public.submit_timesheet(date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.submit_timesheet(date) TO authenticated;

CREATE OR REPLACE FUNCTION public.review_timesheet(_timesheet_id uuid, _approve boolean, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.worker_timesheets; v_new text; v_locked int := 0; v_span tstzrange;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.worker_timesheets WHERE id=_timesheet_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'timesheet_not_found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id AND public.is_tenant_staff(v_uid)) THEN
    RAISE EXCEPTION 'not_authorised'; END IF;
  IF r.status <> 'submitted' THEN RAISE EXCEPTION 'not_pending_review'; END IF;
  v_new := CASE WHEN _approve THEN 'approved' ELSE 'rejected' END;
  UPDATE public.worker_timesheets
     SET status=v_new, reviewed_by=v_uid, reviewed_at=now(), review_note=_note, updated_at=now()
   WHERE id=_timesheet_id;
  IF _approve THEN
    -- Lock the rows the timesheet was counted over.
    v_span := public._timesheet_counted_range(_timesheet_id);
    UPDATE public.client_attendance
       SET is_locked=true, locked_at=now()
     WHERE tenant_id=r.tenant_id AND employee_id=r.employee_id
       AND check_in >= lower(v_span)
       AND check_in <  upper(v_span)
       AND is_locked=false;
    GET DIAGNOSTICS v_locked = ROW_COUNT;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'timesheet_'||v_new, 'worker_timesheet', _timesheet_id,
            jsonb_build_object('note',_note,'employee_id',r.employee_id,'week_start',r.week_start,'attendance_locked',v_locked));
  RETURN jsonb_build_object('id',_timesheet_id,'status',v_new,'attendance_locked',v_locked);
END; $function$;
REVOKE ALL ON FUNCTION public.review_timesheet(uuid,boolean,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.review_timesheet(uuid,boolean,text) TO authenticated;

-- The nightly auto-approval (rule TS-01): its current definition, locking the span the timesheet counted.
CREATE OR REPLACE FUNCTION public.run_timesheet_automation()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_week date := (date_trunc('week', current_date) - interval '7 days')::date;
  v_chased int := 0; v_approved int := 0; v_flagged int := 0;
  rec record; mgr record;
  v_rostered numeric; v_tol_hours numeric; v_rule public.ops_policy_rules;
  v_delta numeric; v_rev numeric; v_cost numeric; v_est_total numeric; v_charge numeric;
begin
  -- ── PART A: chase unsubmitted timesheets for the last completed week ──
  for rec in
    select distinct cs.tenant_id, cs.employee_id, e.user_id, e.full_name
    from public.client_shifts cs
    join public.employees e on e.id = cs.employee_id
    where cs.status = 'completed'
      and cs.shift_date >= v_week and cs.shift_date < v_week + 7
      and not exists (
        select 1 from public.worker_timesheets wt
        where wt.employee_id = cs.employee_id and wt.week_start = v_week
          and wt.status in ('submitted','approved')
      )
  loop
    if exists (select 1 from public.timesheet_automation_log
               where employee_id = rec.employee_id and week_start = v_week and kind = 'chase') then
      continue;
    end if;
    if rec.user_id is not null then
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (rec.tenant_id, rec.user_id, 'Timesheet due',
        'Your timesheet for the week of '||to_char(v_week,'DD Mon')||' hasn''t been submitted yet. Please review your shifts and submit it for approval.',
        'timesheet', false, '/worker');
      v_chased := v_chased + 1;
    end if;
    for mgr in
      select distinct ur.user_id from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
      where pr.tenant_id = rec.tenant_id and ur.role in ('manager'::app_role,'company_admin'::app_role)
    loop
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (rec.tenant_id, mgr.user_id, 'Timesheet outstanding',
        coalesce(rec.full_name,'A worker')||' hasn''t submitted their timesheet for the week of '||to_char(v_week,'DD Mon')||'.',
        'timesheet', false, '/timesheets');
    end loop;
    insert into public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
      values (rec.tenant_id, rec.employee_id, v_week, 'chase');
  end loop;

  -- ── PART B: rule TS-01 tolerance auto-approval / typed variance exception ──
  for rec in
    select wt.id, wt.tenant_id, wt.employee_id, wt.week_start, wt.total_hours, e.full_name
    from public.worker_timesheets wt
    join public.employees e on e.id = wt.employee_id
    where wt.status = 'submitted'
  loop
    v_rule := public.ops_policy_rule_for(rec.tenant_id, 'TS-01');
    if not v_rule.enabled then continue; end if;
    v_tol_hours := coalesce((v_rule.params->>'tolerance_minutes')::numeric, 15) / 60.0;

    select coalesce(sum(
      case when cs.end_time >= cs.start_time
           then extract(epoch from (cs.end_time - cs.start_time))/3600.0
           else extract(epoch from (cs.end_time - cs.start_time + interval '24 hours'))/3600.0 end
    ),0),
    coalesce(sum(case when coalesce(cs.unit_price, 0) > 0 then
      (case when cs.end_time >= cs.start_time
            then extract(epoch from (cs.end_time - cs.start_time))/3600.0
            else extract(epoch from (cs.end_time - cs.start_time + interval '24 hours'))/3600.0 end)
      * cs.unit_price else 0 end), 0)
    into v_rostered, v_charge
      from public.client_shifts cs
      where cs.tenant_id = rec.tenant_id and cs.employee_id = rec.employee_id and cs.status = 'completed'
        and cs.shift_date >= rec.week_start and cs.shift_date < rec.week_start + 7;

    if v_rostered > 0 and abs(coalesce(rec.total_hours,0) - v_rostered) <= greatest(v_tol_hours, v_rostered*0.02) then
      update public.worker_timesheets
        set status='approved', reviewed_at=now(),
            review_note=format('Auto-approved by rule TS-01 v%s: attendance matched roster within %s min',
                               v_rule.version, coalesce(v_rule.params->>'tolerance_minutes','15')),
            updated_at=now()
        where id=rec.id and status='submitted';
      update public.client_attendance
        set is_locked=true, locked_at=now()
        where tenant_id=rec.tenant_id and employee_id=rec.employee_id
          and public._timesheet_counted_range(rec.id) @> check_in
          and is_locked=false;
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (rec.tenant_id, null, 'timesheet_approved', 'worker_timesheet', rec.id,
          jsonb_build_object('auto',true,'rule_id','TS-01','rule_version',v_rule.version,
                             'employee_id',rec.employee_id,'week_start',rec.week_start,
                             'submitted_hours',rec.total_hours,'rostered_hours',v_rostered));
      insert into public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
        values (rec.tenant_id, rec.employee_id, rec.week_start, 'auto_approved') on conflict do nothing;
      v_approved := v_approved + 1;
    else
      -- Variance → a TYPED exception with both sides of the money COMPUTED:
      -- revenue at the week's actual charge rates, cost from roster-time
      -- award estimates where they exist (null where they don't — never guess).
      v_delta := coalesce(rec.total_hours,0) - v_rostered;
      v_rev := case when v_rostered > 0 then round(v_delta * (v_charge / v_rostered), 2) end;
      select sum(sce.est_wage) into v_est_total
        from public.shift_cost_estimates sce
        join public.client_shifts cs on cs.id = sce.shift_id
       where cs.tenant_id = rec.tenant_id and cs.employee_id = rec.employee_id
         and cs.shift_date >= rec.week_start and cs.shift_date < rec.week_start + 7;
      v_cost := case when v_est_total is not null and v_rostered > 0
                     then round(v_delta * (v_est_total / v_rostered), 2) end;
      perform public.emit_ops_exception(
        rec.tenant_id, 'timesheet_delta', 'money',
        format('%s: %sh submitted vs %sh rostered for the week of %s (rule TS-01 v%s, tolerance %s min)',
               coalesce(rec.full_name, 'Worker'), round(coalesce(rec.total_hours,0),2), round(v_rostered,2),
               to_char(rec.week_start, 'DD Mon'), v_rule.version,
               coalesce(v_rule.params->>'tolerance_minutes','15')),
        'worker_timesheets', rec.id::text,
        jsonb_build_array(jsonb_build_object('kind','employee','id',rec.employee_id,'label',rec.full_name),
                          jsonb_build_object('kind','timesheet','id',rec.id)),
        jsonb_strip_nulls(jsonb_build_object('revenue', v_rev, 'cost', v_cost,
          'net', case when v_rev is not null then round(v_rev - coalesce(v_cost, 0), 2) end)),
        null, null,
        jsonb_build_array(
          jsonb_build_object('key','approve','label','Approve the submitted hours','suggested', v_delta > 0),
          jsonb_build_object('key','trim','label','Trim to the rostered hours','suggested', v_delta < 0),
          jsonb_build_object('key','reject','label','Reject back to the worker','suggested', false)),
        'TS-01', v_rule.version);
      insert into public.timesheet_automation_log (tenant_id, employee_id, week_start, kind)
        values (rec.tenant_id, rec.employee_id, rec.week_start, 'variance_flag') on conflict do nothing;
      v_flagged := v_flagged + 1;
    end if;
  end loop;

  return jsonb_build_object('chased',v_chased,'auto_approved',v_approved,'flagged',v_flagged,
                            'week',v_week,'run_at',now());
end $function$;

-- The Ops Inbox approve / trim action: its current definition, locking the span the timesheet counted.
CREATE OR REPLACE FUNCTION public.tg_ops_exception_apply_action()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_mode text := coalesce(current_setting('app.ops_resolution', true), '');
  wt public.worker_timesheets;
  ca public.clinical_appointments;
  v_rostered numeric;
  v_emp record;
  v_tz text;
  v_start timestamptz; v_end timestamptz;
  v_shift uuid;
begin
  if not (old.status = 'open' and new.status = 'resolved' and v_mode in ('single','group')) then
    return new;
  end if;

  -- ---- timesheet_delta: approve / trim / reject act on the timesheet -----
  if new.type = 'timesheet_delta' and new.source_table = 'worker_timesheets'
     and new.resolution_action in ('approve','trim','reject') then
    select * into wt from public.worker_timesheets
     where id = new.source_id::uuid and tenant_id = new.tenant_id;
    -- A stale card (timesheet re-opened, deleted, or already reviewed) may
    -- still be resolved as cleanup — but never mutates anything.
    if wt.id is not null and wt.status = 'submitted' then
      if new.resolution_action = 'approve' then
        update public.worker_timesheets
           set status = 'approved', reviewed_by = new.resolved_by, reviewed_at = now(),
               review_note = 'Approved from the Ops Inbox — submitted hours accepted despite roster variance',
               updated_at = now()
         where id = wt.id;
      elsif new.resolution_action = 'trim' then
        select coalesce(sum(
          case when cs.end_time >= cs.start_time
               then extract(epoch from (cs.end_time - cs.start_time))/3600.0
               else extract(epoch from (cs.end_time - cs.start_time + interval '24 hours'))/3600.0 end
        ),0) into v_rostered
          from public.client_shifts cs
         where cs.tenant_id = wt.tenant_id and cs.employee_id = wt.employee_id
           and cs.status = 'completed'
           and cs.shift_date >= wt.week_start and cs.shift_date < wt.week_start + 7;
        if v_rostered <= 0 then
          raise exception 'cannot trim to the roster — no completed rostered hours found for the week of %', wt.week_start;
        end if;
        update public.worker_timesheets
           set total_hours = round(v_rostered, 2), status = 'approved',
               reviewed_by = new.resolved_by, reviewed_at = now(),
               review_note = format('Trimmed from %sh to the rostered %sh and approved from the Ops Inbox',
                                    round(coalesce(wt.total_hours,0),2), round(v_rostered,2)),
               updated_at = now()
         where id = wt.id;
      else -- reject
        update public.worker_timesheets
           set status = 'rejected', reviewed_by = new.resolved_by, reviewed_at = now(),
               review_note = 'Rejected from the Ops Inbox — the hours don''t match the roster; please correct and resubmit',
               updated_at = now()
         where id = wt.id;
        -- Tell the worker, if they have a portal account.
        insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
        select wt.tenant_id, e.user_id, 'Timesheet returned',
               'Your timesheet for the week of '||to_char(wt.week_start,'DD Mon')||' was returned: the hours don''t match the roster. Please correct and resubmit.',
               'timesheet', false, '/worker'
          from public.employees e
         where e.id = wt.employee_id and e.user_id is not null;
      end if;
      -- Approval locks that week's attendance, exactly like auto-approval.
      if new.resolution_action in ('approve','trim') then
        update public.client_attendance
           set is_locked = true, locked_at = now()
         where tenant_id = wt.tenant_id and employee_id = wt.employee_id
           and public._timesheet_counted_range(wt.id) @> check_in
           and is_locked = false;
      end if;
    end if;
  end if;

  -- ---- handoff_expiring: mark_booked really confirms the appointment ------
  if new.type = 'handoff_expiring' and new.source_table = 'clinical_appointments'
     and new.resolution_action = 'mark_booked' then
    select * into ca from public.clinical_appointments
     where id = new.source_id::uuid and tenant_id = new.tenant_id;
    if ca.id is null or ca.state in ('cancelled_by_clinic','completed') then
      raise exception 'this booking can no longer be confirmed (state: %) — dismiss the card instead',
        coalesce(ca.state, 'deleted');
    end if;
    if ca.state in ('handed_off','expired') then
      -- The UI''s confirm path creates the escort shift; confirming from the
      -- inbox must too, or an escorted appointment confirms with no worker.
      if ca.escort_requested and ca.escort_shift_id is null then
        v_tz := public.tenant_tz(ca.tenant_id);
        v_start := ca.appointment_start - make_interval(mins => ca.travel_lead_minutes);
        v_end   := ca.appointment_end + make_interval(mins => ca.return_travel_minutes);
        insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment, notes)
        values (ca.tenant_id, ca.client_id,
                (v_start at time zone v_tz)::date,
                (v_start at time zone v_tz)::time,
                (v_end at time zone v_tz)::time,
                'scheduled', 'ndis',
                format('ESCORT: %s%s. Appointment %s–%s inside the shift window (travel %s+%s min).',
                       ca.clinic_name, coalesce(' ('||ca.practitioner||')',''),
                       to_char(ca.appointment_start at time zone v_tz, 'HH24:MI'),
                       to_char(ca.appointment_end at time zone v_tz, 'HH24:MI'),
                       ca.travel_lead_minutes, ca.return_travel_minutes))
        returning id into v_shift;
      end if;
      update public.clinical_appointments
         set state = 'confirmed', confirmation_source = 'manual',
             escort_shift_id = coalesce(v_shift, escort_shift_id)
       where id = ca.id;
    end if; -- already confirmed → resolving the stale card is fine, no-op
  end if;

  -- ---- unfunded_booking: confirm_private records the answer ---------------
  if new.type = 'unfunded_booking' and new.source_table = 'clinical_appointments'
     and new.resolution_action = 'confirm_private' then
    update public.clinical_appointments
       set privately_funded = true, updated_at = now()
     where id = new.source_id::uuid and tenant_id = new.tenant_id;
  end if;

  -- ---- screening_block: notify_worker really notifies ---------------------
  if new.type = 'screening_block' and new.source_table = 'screening_records'
     and new.resolution_action = 'notify_worker' then
    select e.id, e.user_id, e.email, e.full_name, sr.expiry_date into v_emp
      from public.screening_records sr
      join public.employees e on e.id = sr.employee_id
     where sr.id = new.source_id::uuid and sr.tenant_id = new.tenant_id;
    if v_emp.id is null then
      null; -- record gone: stale-card cleanup
    elsif v_emp.user_id is null then
      raise exception '% has no portal account — contact them directly%',
        coalesce(v_emp.full_name, 'This worker'),
        coalesce(' (email on file: '||v_emp.email||')', '');
    else
      insert into public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      values (new.tenant_id, v_emp.user_id, 'Screening clearance renewal',
              'Your worker screening clearance '||
              coalesce('expires '||to_char(v_emp.expiry_date,'DD Mon YYYY'), 'needs attention')||
              '. Please start the renewal now — an expired clearance blocks rostering.',
              'compliance', false, '/worker');
    end if;
  end if;

  return new;
end $function$;
