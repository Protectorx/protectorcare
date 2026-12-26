-- Q53: a pay run is generated and approved only once its period has ended, and a shift with no check-out in it is
-- listed for review instead of being dropped.
--
-- A run's window ends at midnight after the period's last day where the organisation is (covered_to), and the next
-- run starts where it stops. A run generated or approved before then left out the work done later in its period:
-- that attendance was in no run, the next run's window started after it, and a run over those days was refused as
-- overlapping. A shift still open when the run was worked out was dropped the same way. Either way the worker was
-- never paid for it unless someone corrected the approved run by hand (Fair Work Act s 323: the full amount, at least
-- monthly).
--
-- Now:
--   generate_payroll_run and approve_payroll_run refuse a period that has not ended where the organisation is
--     (payroll_period_not_ended). preview_payroll_run still works it out, and says whether the period has ended
--     (period_ended), for the Payroll page.
--   _payroll_run_compute keeps an open attendance record (no check-out) in the window: it pays nothing and is listed
--     on the worker's entry for review (reason no_check_out). A run with one cannot be approved
--     (tg_payroll_run_lock: PAYROLL_NEEDS_REVIEW) until the check-out is recorded and the run generated again; a
--     check-out recorded after the run was generated also makes approval refuse it as stale (its digest changes).
--   A manual time entry still waiting for a manager's decision (timesheet_manual_entries, pending), whose time falls in
--     the window, is listed the same way (reason manual_entry_pending): approved after the run, it would become
--     attendance in a window already paid. Once it is approved or declined, the run is generated again.
--
-- Patched in place on the live definitions (20261225195500, SEC7d; 20261226070700, SEC7E left these four alone):
-- LF-normalised, each text found exactly once, skipped when already applied. SEC7d's server-side writes and SEC7E's
-- payroll module gate (_payroll_caller_tenant) are unchanged.
--
-- Runs already approved or paid may have left work unpaid. This lists the attendance to check (in a run's window, and
-- not closed by the time the run was generated), so a manager can correct those runs:
--   select r.tenant_id, r.run_number, r.status, a.src, a.id, a.employee_id, a.check_in, a.check_out
--     from public.payroll_runs r
--     join (select 'care' as src, id, tenant_id, employee_id, check_in, check_out from public.client_attendance
--            where is_demo_data is not true
--           union all
--           select 'hr', id, tenant_id, employee_id, check_in, check_out from public.attendances) a
--       on a.tenant_id = r.tenant_id and a.check_in >= r.covered_from and a.check_in < r.covered_to
--      and (a.check_out is null or a.check_out > r.created_at)
--    where r.status <> 'draft' and r.covered_from is not null and r.covered_to is not null
--    order by r.tenant_id, r.run_number, a.check_in;

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      -- 1. the window keeps open records (care and HR)
      (1, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o1$     WHERE c.tenant_id = _tenant AND c.check_in >= v_from AND c.check_in < v_to AND c.check_out IS NOT NULL
       AND c.is_demo_data IS NOT TRUE$o1$,
$n1$     WHERE c.tenant_id = _tenant AND c.check_in >= v_from AND c.check_in < v_to
       AND c.is_demo_data IS NOT TRUE$n1$),
      (2, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o2$     WHERE a.tenant_id = _tenant AND a.check_in >= v_from AND a.check_in < v_to AND a.check_out IS NOT NULL
$o2$,
$n2$     WHERE a.tenant_id = _tenant AND a.check_in >= v_from AND a.check_in < v_to
$n2$),
      -- 2. an open record pays nothing and is listed for review
      (3, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o3$      v_date := (r.check_in AT TIME ZONE v_tz)::date;
      -- a. held for its clock times (SEC7A2): not paid until a manager decides them
$o3$,
$n3$      v_date := (r.check_in AT TIME ZONE v_tz)::date;
      -- a00. a manual time entry still to be decided (Q53): approved, it becomes attendance in this window; listed for
      -- review until a manager approves or declines it
      IF r.manual THEN
        v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'),
          'hours', coalesce(r.worked_hours, 0), 'reason', 'manual_entry_pending', 'shift_id', r.shift_id));
        CONTINUE;
      END IF;
      -- a0. no check-out yet (Q53): its hours are not known. It is listed for review, so the run is not approved
      -- until the check-out is recorded and the run generated again; dropped, it would never be paid (the next run
      -- starts where this one stops)
      IF r.check_out IS NULL THEN
        v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'),
          'hours', 0, 'reason', 'no_check_out', 'shift_id', r.shift_id, 'check_in', to_jsonb(r.check_in)));
        CONTINUE;
      END IF;
      -- a. held for its clock times (SEC7A2): not paid until a manager decides them
$n3$),
      -- 3. the preview says whether the period has ended
      (4, 'public.preview_payroll_run(date,date,date)',
$o4$  RETURN v_out || jsonb_build_object('overlapping_runs', $o4$,
$n4$  RETURN v_out || jsonb_build_object('period_ended', now() >= (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant))
                || jsonb_build_object('overlapping_runs', $n4$),
      -- 4. generate refuses a period that has not ended
      (5, 'public.generate_payroll_run(date,date,date,uuid)',
$o5$  PERFORM pg_advisory_xact_lock(hashtext('payroll_run:' || v_tenant::text));

  -- Q27: no attendance is in two runs
$o5$,
$n5$  -- Q53: only once the period has ended where the organisation is; before then, work later in the period would be in
  -- no run (the next run starts where this one stops)
  IF now() < (_period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant) THEN
    RAISE EXCEPTION 'payroll_period_not_ended: the period % to % has not ended yet (it ends at midnight after %, the organisation''s time): generate the run once it has, so every shift in it is paid',
      _period_start, _period_end, _period_end USING errcode = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('payroll_run:' || v_tenant::text));

  -- Q27: no attendance is in two runs
$n5$),
      -- 5. so does approve (a draft generated before this migration), before it works the run out again
      (6, 'public.approve_payroll_run(uuid,numeric)',
$o6$  -- worked out again: attendance, leave, rates, cancellations or an earlier run may have changed since it was generated
$o6$,
$n6$  -- Q53: only once its period has ended where the organisation is
  IF now() < (v_run.period_end + 1)::timestamp AT TIME ZONE public.tenant_tz(v_tenant) THEN
    RAISE EXCEPTION 'payroll_period_not_ended: run %''s period (% to %) has not ended yet (it ends at midnight after %, the organisation''s time): generate it again once it has, so every shift in it is paid',
      v_run.run_number, v_run.period_start, v_run.period_end, v_run.period_end USING errcode = 'check_violation';
  END IF;
  -- worked out again: attendance, leave, rates, cancellations or an earlier run may have changed since it was generated
$n6$),
      -- 6. the approval refusal names the open shift
      (7, 'public.tg_payroll_run_lock()',
$o7$               WHEN 'leave_dates_invalid' THEN 'a leave request that ends before it starts'
$o7$,
$n7$               WHEN 'leave_dates_invalid' THEN 'a leave request that ends before it starts'
               WHEN 'no_check_out' THEN 'a shift with no check-out recorded'
               WHEN 'manual_entry_pending' THEN 'a manual time entry waiting for a manager''s decision'
$n7$),
      -- 7. pending manual time entries in the window, as records of their own (src 2)
      (8, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o8$  ), recs AS (
    SELECT 0 AS src, * FROM hr UNION ALL SELECT 1, * FROM care
  )$o8$,
$n8$  ), man AS (
    -- Q53: a manual time entry still to be decided, at the time it would be checked in once approved
    SELECT m.id, m.employee_id, m.shift_id, (m.work_date + m.start_time) AT TIME ZONE v_tz AS check_in, NULL::timestamptz AS check_out,
           m.hours AS worked_hours, NULL::numeric AS recorded_hours, false AS held, false AS sleepover, false AS broken
      FROM public.timesheet_manual_entries m
     WHERE m.tenant_id = _tenant AND m.status = 'pending'
       AND (m.work_date + m.start_time) AT TIME ZONE v_tz >= v_from AND (m.work_date + m.start_time) AT TIME ZONE v_tz < v_to
  ), recs AS (
    SELECT 0 AS src, * FROM hr UNION ALL SELECT 1, * FROM care UNION ALL SELECT 2, * FROM man
  )$n8$),
      (9, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o9$'broken', o.broken, 'care', o.src = 1) ORDER BY o.ord)$o9$,
$n9$'broken', o.broken, 'care', o.src = 1, 'manual', o.src = 2) ORDER BY o.ord)$n9$),
      (10, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o10$             (x->>'care')::boolean AS care
        FROM jsonb_array_elements(v_recs) x$o10$,
$n10$             (x->>'care')::boolean AS care, coalesce((x->>'manual')::boolean, false) AS manual
        FROM jsonb_array_elements(v_recs) x$n10$)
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
      raise exception 'Q53: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- How many attendance records the query above lists (the owner's check after applying this).
do $$
declare v_n int;
begin
  select count(*) into v_n
    from public.payroll_runs r
    join (select tenant_id, check_in, check_out from public.client_attendance where is_demo_data is not true
          union all
          select tenant_id, check_in, check_out from public.attendances) a
      on a.tenant_id = r.tenant_id and a.check_in >= r.covered_from and a.check_in < r.covered_to
     and (a.check_out is null or a.check_out > r.created_at)
   where r.status <> 'draft' and r.covered_from is not null and r.covered_to is not null;
  if v_n > 0 then
    raise notice 'Q53: % attendance record(s) in approved or paid runs'' windows were not closed when their run was generated, and may be unpaid: run the query in this migration''s header and correct those runs', v_n;
  end if;
end $$;
