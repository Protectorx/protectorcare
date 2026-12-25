-- SEC7 part d: the server is the only writer of the pay run.
--
-- Part c (20261225152700) computes the run in SQL without writing. This part makes the server write it, and nothing
-- else: the browser previews, generates, approves and pays through SECURITY DEFINER functions that take the
-- organisation from the login and accept no option that changes the money.
--
-- This migration, in steps:
--   1. The owner's answer on the three settings (2026-12-25: "whatever is the rules by ATO and Fair Work Ombudsman"):
--      the legal rules become the defaults of _payroll_settings(); _payroll_run_compute takes the run's payment date
--      and, until it is set, falls back to the period's last day and says so.

-- The owner's three questions, one line each; the defaults are the legal rules (the other answers stay as options).
--   leave_day_rule: 'weekdays_capacity' (default). A leave day is paid for the ordinary hours the employee would have
--                   worked: each weekday at the worker's weekly capacity hours / 5, at most 7.6 (weekly_capacity_hours
--                   is the hours a worker is available for, not contracted hours, so it is capped at a full-time day);
--                   a worker with no capacity set is flagged for review. A public holiday inside the leave is not
--                   leave: it is paid at the base rate for the ordinary hours of that day.
--                   Sources: Fair Work Ombudsman, "Annual leave" fact sheet (leave is paid at the base rate for the
--                   ordinary hours the employee would have worked); Fair Work Ombudsman, "Not working on public
--                   holidays" (a public holiday during paid leave is paid at the base rate for the ordinary hours and
--                   is not taken as leave); Fair Work Act 2009 ss 89, 98, 116.
--                   'calendar_days_8h': 8 hours for every calendar day of leave, weekends included (the browser's old
--                   rule; not the law).
--   pay_date_rule:  'payment_date' (default). The withholding schedules are those in force on the date the payment is
--                   made: the run's payment date; until it is set, the period's last day (flagged). Sources: ATO,
--                   "Weekly tax table" (2026-27: applies to payments made on or after 1 July 2026); ATO, "About tax
--                   tables" (wages earned before 30 June and paid on or after 1 July are taxed at the new year's
--                   rates); STP reports each payment by its payment date.
--                   'period_end': always the period's last day at noon AEST (the browser's old rule).
--   super_base:     'ordinary_time_earnings' (default). The super guarantee is on ordinary time earnings: the gross
--                   less overtime pay, that is daily overtime and the hours over 38 a week in full (overtime under
--                   SCHADS cl. 28.1: their premium and the ordinary rate they were first paid at, taken as the
--                   weekday base). Sources: ATO, "List of payments that are ordinary time earnings" (overtime is not
--                   OTE); SGR 2009/2; from 1 July 2026, ATO "What payments are qualifying earnings" (Payday Super:
--                   OTE plus sacrificed amounts that would have been OTE; the base here is before the sacrifice).
--                   'gross': all of the gross, overtime included (the browser's old rule; more than the minimum).
CREATE OR REPLACE FUNCTION public._payroll_settings()
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT jsonb_build_object(
    'leave_day_rule', 'weekdays_capacity',
    'pay_date_rule', 'payment_date',
    'super_base', 'ordinary_time_earnings')
$$;

-- _payroll_run_compute, as in 20261225152700, with the run's payment date: under the payment_date rule a run with no
-- payment date yet is worked out for its period's last day, and the result says so (pay_date_is_period_end).
CREATE OR REPLACE FUNCTION public._payroll_run_compute(_tenant uuid, _period_start date, _period_end date, _opts jsonb DEFAULT '{}'::jsonb)
RETURNS jsonb LANGUAGE plpgsql STABLE
SET search_path TO 'public', 'pg_catalog'
SET timezone TO 'UTC'
AS $$
DECLARE
  v_set jsonb := public._payroll_settings();
  v_opts jsonb := coalesce(_opts, '{}'::jsonb);
  v_tz text; v_ppy int; v_pay_date timestamptz; v_super_rate numeric; v_msg text;
  v_day_after date; v_covered timestamptz; v_from timestamptz; v_to timestamptz; v_holidays date[];
  v_recs jsonb; v_fy_start date;
  w record; r record; lv record; d date; k text;
  v_gross numeric; v_normal numeric; v_ot numeric; v_ot_amt numeric; v_count int; v_leave_h numeric;
  v_shifts jsonb; v_review jsonb; v_dups jsonb; v_not_paid jsonb; v_leave_days jsonb; v_cancel_ids jsonb;
  v_days jsonb; v_day_ord int; v_weeks jsonb; v_otw jsonb; v_paid_sleep text[];
  v_rate jsonb; v_res jsonb; v_date date; v_bands jsonb; v_sleep_h numeric; v_first timestamptz; v_hours numeric;
  v_tier int; v_allow numeric; v_top jsonb; v_wk record; v_lrates jsonb; v_lrate jsonb; v_lh numeric; v_annual boolean;
  v_cancel_h numeric; v_cancel_amt numeric; v_wlast jsonb; v_hol boolean; v_fy_ref date; v_run_not_paid jsonb := '[]'::jsonb;
  v_cc numeric; v_bk text; v_pd_fallback boolean := false;
  v_pct numeric; v_decl jsonb; v_ytd numeric; v_draft_note boolean; v_pay jsonb; v_sg numeric; v_ote numeric;
  v_bj jsonb; v_entry jsonb; v_entries jsonb := '[]'::jsonb;
  t_gross numeric := 0; t_tax numeric := 0; t_super numeric := 0; t_net numeric := 0;
BEGIN
  IF _tenant IS NULL OR _period_start IS NULL OR _period_end IS NULL THEN
    RAISE EXCEPTION 'payroll_input_missing' USING hint = 'A pay run needs the organisation and the period.';
  END IF;

  -- 3.1 the pay frequency (refused when the schedules do not cover it), the pay date, the super rate
  v_ppy := coalesce((v_opts->>'periods_per_year')::int, public._payroll_periods_per_year(_period_start, _period_end));
  -- the date the payment is made (the run's payment date, at noon AEST); until it is set, the period's last day, and
  -- the result says so (pay_date_is_period_end) for the Payroll page to show
  IF v_set->>'pay_date_rule' = 'payment_date' AND v_opts->>'payment_date' IS NOT NULL THEN
    v_pay_date := (to_char((v_opts->>'payment_date')::date::timestamp, 'YYYY-MM-DD') || 'T12:00:00+10:00')::timestamptz;
  ELSE
    v_pay_date := (to_char(_period_end::timestamp, 'YYYY-MM-DD') || 'T12:00:00+10:00')::timestamptz;
    v_pd_fallback := v_set->>'pay_date_rule' = 'payment_date';
  END IF;
  v_super_rate := coalesce((v_opts->>'super_rate')::numeric, 0.12);

  -- 3.2 the award-cutover guard
  IF NOT coalesce((v_opts->>'allow_legacy_rates')::boolean, false) THEN
    v_msg := public._payroll_rate_readiness_message(_tenant);
    IF v_msg IS NOT NULL THEN RAISE EXCEPTION '%', v_msg; END IF;
  END IF;

  -- R2 the organisation's zone
  PERFORM 1 FROM public.tenants WHERE id = _tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll_tenant_not_found'; END IF;
  v_tz := public.tenant_tz(_tenant);

  -- 3.1 the covered window: from local midnight on the first day, or where an earlier run stopped if later
  v_day_after := _period_end + 1;
  SELECT max(coalesce(pr.covered_to, (pr.period_end + 1)::timestamp AT TIME ZONE 'UTC')) INTO v_covered
    FROM public.payroll_runs pr
   WHERE pr.tenant_id = _tenant AND pr.period_end < _period_start AND pr.period_end >= _period_start - 7;
  v_from := greatest(_period_start::timestamp AT TIME ZONE v_tz, v_covered);
  v_to := v_day_after::timestamp AT TIME ZONE v_tz;

  -- R8 the organisation's public holidays, to the day after the period (the last night's sleepover)
  v_holidays := public.tenant_holiday_dates(_tenant, _period_start, v_day_after);

  -- R4, R5 and 3.3: the HR rows (less those a care row duplicates: same worker, same check-in to the millisecond),
  -- then the care rows, each by check-in; demo care rows never pay
  WITH care AS (
    SELECT c.id, c.employee_id, c.shift_id, c.check_in, c.check_out, c.worked_hours, c.recorded_hours,
           c.clock_times_held AS held, coalesce(s.is_sleepover, false) AS sleepover, coalesce(s.is_broken_shift, false) AS broken
      FROM public.client_attendance c LEFT JOIN public.client_shifts s ON s.id = c.shift_id
     WHERE c.tenant_id = _tenant AND c.check_in >= v_from AND c.check_in < v_to AND c.check_out IS NOT NULL
       AND c.is_demo_data IS NOT TRUE
  ), hr AS (
    SELECT a.id, a.employee_id, NULL::uuid AS shift_id, a.check_in, a.check_out, a.worked_hours, NULL::numeric AS recorded_hours,
           false AS held, false AS sleepover, false AS broken
      FROM public.attendances a
     WHERE a.tenant_id = _tenant AND a.check_in >= v_from AND a.check_in < v_to AND a.check_out IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM care c WHERE c.employee_id = a.employee_id
                                              AND date_trunc('milliseconds', c.check_in) = date_trunc('milliseconds', a.check_in))
  ), recs AS (
    SELECT 0 AS src, * FROM hr UNION ALL SELECT 1, * FROM care
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
           'ord', o.ord, 'employee_id', o.employee_id, 'shift_id', o.shift_id, 'check_in', o.check_in, 'check_out', o.check_out,
           'worked_hours', o.worked_hours, 'recorded_hours', o.recorded_hours, 'held', o.held, 'sleepover', o.sleepover,
           'broken', o.broken, 'care', o.src = 1) ORDER BY o.ord), '[]'::jsonb)
    INTO v_recs
    FROM (SELECT row_number() OVER (ORDER BY src, check_in, id) AS ord, * FROM recs) o;

  -- the income year of the date the schedules go by: the period's end, or the payment date under that rule
  v_fy_ref := CASE WHEN v_set->>'pay_date_rule' = 'payment_date' THEN (v_pay_date AT TIME ZONE v_tz)::date ELSE _period_end END;
  v_fy_start := make_date(CASE WHEN extract(month FROM v_fy_ref) >= 7 THEN extract(year FROM v_fy_ref)::int
                               ELSE extract(year FROM v_fy_ref)::int - 1 END, 7, 1);

  -- 3.5 and 3.6: the workers, in the order they first appear; then those on leave only, then those owed cancellation pay
  -- only; less those paid by their subcontractor. Their classification: a confirmed mapping, else the employee record.
  FOR w IN
    WITH att AS (
      SELECT (x->>'employee_id')::uuid AS employee_id, min((x->>'ord')::int) AS ord
        FROM jsonb_array_elements(v_recs) x GROUP BY 1
    ), lv AS (
      -- workers with a leave day in the period still to deal with (not paid by a run that is not a draft)
      SELECT x.employee_id, min(x.leave_date) AS first_day
        FROM public._payroll_leave_days_due(_tenant, NULL, _period_start, _period_end, v_set->>'leave_day_rule') x
       GROUP BY 1
    ), cx AS (
      SELECT ci.employee_id, min(ci.shift_date) AS first_day
        FROM public.cancellation_pay_items ci
       WHERE ci.tenant_id = _tenant AND ci.shift_date <= _period_end AND ci.amount_estimate > 0
         AND (ci.status = 'pending'
              OR (ci.status = 'paid' AND ci.payroll_run_id IN (SELECT pr.id FROM public.payroll_runs pr
                                                                 WHERE pr.tenant_id = _tenant AND pr.status = 'draft'
                                                                   AND pr.period_start = _period_start AND pr.period_end = _period_end)))
       GROUP BY 1
    ), who AS (
      SELECT employee_id, 0 AS grp, ord::numeric AS o, NULL::date AS d FROM att
      UNION ALL SELECT employee_id, 1, NULL, first_day FROM lv WHERE employee_id NOT IN (SELECT employee_id FROM att)
      UNION ALL SELECT employee_id, 2, NULL, first_day FROM cx
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
    )
    -- (an attendance record whose worker is not this organisation's employee is kept, as 'Unknown' at no SCHADS level,
    -- so its hours go to review rather than vanish)
    SELECT who.employee_id AS id, who.grp, coalesce(nullif(e.full_name, ''), 'Unknown') AS name, e.voluntary_super_pct, e.weekly_capacity_hours,
           coalesce(m.employment_type, CASE WHEN lower(coalesce(e.schads_employment_type, '')) = 'casual' THEN 'casual' ELSE 'full_time_part_time' END) AS emp_type,
           coalesce(m.classification_level, e.schads_level, 0) AS level,
           coalesce(m.pay_point, e.schads_pay_point, 1) AS pay_point,
           m.stream, who.employee_id IN (SELECT employee_id FROM cx) AS owed_cancellation
      FROM who
      LEFT JOIN public.employees e ON e.id = who.employee_id AND e.tenant_id = _tenant
      LEFT JOIN public.schads_worker_mapping m ON m.employee_id = who.employee_id AND m.tenant_id = _tenant AND m.status = 'confirmed'
     WHERE e.subcontractor_entity_id IS NULL
     ORDER BY who.grp, who.o, who.d, who.employee_id
  LOOP
    -- a casual with nothing but leave this period: no entry (no $0 payslip); the leave is listed on the run instead
    IF w.grp = 1 AND w.emp_type = 'casual' AND NOT w.owed_cancellation THEN
      v_run_not_paid := v_run_not_paid || coalesce((SELECT jsonb_agg(jsonb_build_object('employee_id', w.id, 'employee_name', w.name,
          'date', to_char(x.leave_date, 'YYYY-MM-DD'), 'type', x.leave_type, 'leave_request_id', x.leave_request_id,
          'reason', CASE x.state WHEN 'invalid_dates' THEN 'leave_dates_invalid' WHEN 'duplicate' THEN 'overlapping_leave' ELSE 'casual' END)
          ORDER BY x.leave_date, x.leave_request_id)
        FROM public._payroll_leave_days_due(_tenant, w.id, _period_start, _period_end, v_set->>'leave_day_rule') x), '[]'::jsonb);
      CONTINUE;
    END IF;
    v_gross := 0; v_normal := 0; v_ot := 0; v_ot_amt := 0; v_count := 0; v_leave_h := 0;
    v_shifts := '[]'; v_review := '[]'; v_dups := '[]'; v_not_paid := '[]'; v_leave_days := '[]'; v_cancel_ids := '[]';
    v_days := '{}'; v_day_ord := 0; v_weeks := '{}'; v_otw := '{}'; v_paid_sleep := '{}'; v_wlast := '{}';

    -- 3.7 the record loop
    FOR r IN
      SELECT (x->>'shift_id')::uuid AS shift_id, (x->>'check_in')::timestamptz AS check_in, (x->>'check_out')::timestamptz AS check_out,
             (x->>'worked_hours')::numeric AS worked_hours, (x->>'recorded_hours')::numeric AS recorded_hours,
             (x->>'held')::boolean AS held, (x->>'sleepover')::boolean AS sleepover, (x->>'broken')::boolean AS broken,
             (x->>'care')::boolean AS care
        FROM jsonb_array_elements(v_recs) x
       WHERE (x->>'employee_id')::uuid = w.id
       ORDER BY (x->>'ord')::int
    LOOP
      v_date := (r.check_in AT TIME ZONE v_tz)::date;
      -- a. held for its clock times (SEC7A2): not paid until a manager decides them
      IF r.held THEN
        v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'),
          'hours', coalesce(r.recorded_hours, 0), 'reason', 'clock_times_undecided', 'shift_id', r.shift_id));
        CONTINUE;
      END IF;
      -- b. no worked hours: nothing to pay
      v_hours := coalesce(r.worked_hours, 0);
      IF v_hours <= 0 THEN CONTINUE; END IF;
      -- c. a sleepover is paid once per night: only the shift's earliest payable record pays it
      IF r.sleepover AND r.shift_id IS NOT NULL THEN
        SELECT min(ca.check_in) INTO v_first FROM public.client_attendance ca
         WHERE ca.tenant_id = _tenant AND ca.shift_id = r.shift_id AND ca.check_out IS NOT NULL AND ca.worked_hours > 0
           AND ca.is_demo_data IS NOT TRUE;
        IF (v_first IS NOT NULL AND date_trunc('milliseconds', r.check_in) <> date_trunc('milliseconds', v_first))
           OR r.shift_id::text = ANY (v_paid_sleep) THEN
          v_dups := v_dups || jsonb_build_array(jsonb_build_object('shift_id', r.shift_id, 'check_in', to_jsonb(r.check_in), 'hours', v_hours));
          CONTINUE;
        END IF;
        v_paid_sleep := v_paid_sleep || r.shift_id::text;
      END IF;
      -- d. counted
      v_count := v_count + 1;
      -- a sleepover's active time, banded per date
      v_bands := NULL; v_sleep_h := 0;
      IF r.sleepover AND r.shift_id IS NOT NULL THEN
        v_bands := public._schads_sleepover_bands_by_date(
          (SELECT coalesce(jsonb_agg(jsonb_build_object('start_ts', sp.start_ts, 'end_ts', sp.end_ts)), '[]'::jsonb)
             FROM public.sleepover_periods sp
            WHERE sp.tenant_id = _tenant AND sp.shift_id = r.shift_id AND sp.end_ts IS NOT NULL), v_tz);
        SELECT coalesce(sum((value->>'totalHours')::numeric), 0) INTO v_sleep_h FROM jsonb_each(v_bands);
      END IF;
      -- g. the day's engagements, for the broken-shift allowance (a sleepover adds the day but no engagement)
      k := to_char(v_date, 'YYYY-MM-DD');
      IF NOT v_days ? k THEN
        v_day_ord := v_day_ord + 1;
        v_days := v_days || jsonb_build_object(k, jsonb_build_object('ord', v_day_ord, 'eng', '[]'::jsonb, 'flagged', false, 'rate', NULL));
      END IF;
      IF NOT r.sleepover THEN
        IF r.check_out > r.check_in THEN
          v_days := jsonb_set(v_days, ARRAY[k, 'eng'], (v_days->k->'eng') || jsonb_build_array(jsonb_build_object(
            'start_ms', floor(extract(epoch FROM r.check_in) * 1000), 'end_ms', floor(extract(epoch FROM r.check_out) * 1000))));
        END IF;
        IF r.care AND r.broken THEN v_days := jsonb_set(v_days, ARRAY[k, 'flagged'], 'true'); END IF;
      END IF;
      -- h. priced at the rate in force on the shift's date (no rate, or no SCHADS level: flagged for review, never paid
      -- at an invented rate)
      v_rate := CASE WHEN w.level > 0 THEN public._schads_get_rate(_tenant, w.level, w.pay_point, w.stream, w.emp_type, v_date) END;
      IF v_rate IS NULL THEN
        v_review := v_review || jsonb_build_array(jsonb_build_object('date', k, 'hours', v_hours,
          'reason', CASE WHEN w.level > 0 THEN 'no_award_rate' ELSE 'no_schads_level' END, 'shift_id', r.shift_id));
        CONTINUE;
      END IF;
      IF v_days->k->'rate' = 'null'::jsonb THEN v_days := jsonb_set(v_days, ARRAY[k, 'rate'], v_rate); END IF;
      IF v_bands IS NOT NULL THEN
        v_res := public._schads_calc_sleepover_by_date(v_rate, v_bands, v_holidays, w.emp_type = 'casual', 0.25);
      ELSE
        v_res := public._schads_calc_pay(v_rate, v_hours, public._schads_day_type(v_date, v_holidays),
          to_char(r.check_in AT TIME ZONE v_tz, 'HH24:MI'), to_char(r.check_out AT TIME ZONE v_tz, 'HH24:MI'),
          7.6, false, false, w.emp_type = 'casual', 0.25, 2);
      END IF;
      -- f. weekly hours, of priced records only (hours never paid at their base are not topped up): a sleepover's
      -- active hours, each date to its own week; any other record its worked hours. And each week's last priced date.
      IF v_bands IS NOT NULL THEN
        FOR v_bk, v_top IN SELECT key, value FROM jsonb_each(v_bands) LOOP
          v_weeks := jsonb_set(v_weeks, ARRAY[public._payroll_iso_week(v_bk::date)],
            to_jsonb(coalesce((v_weeks->>public._payroll_iso_week(v_bk::date))::numeric, 0) + (v_top->>'totalHours')::numeric));
          -- (the night was priced at its check-in date's rate: that date, not the band's, is the week's priced day)
          v_wlast := jsonb_set(v_wlast, ARRAY[public._payroll_iso_week(v_bk::date)],
            to_jsonb(greatest(coalesce(v_wlast->>public._payroll_iso_week(v_bk::date), k), k)));
        END LOOP;
      ELSE
        v_weeks := jsonb_set(v_weeks, ARRAY[public._payroll_iso_week(v_date)],
          to_jsonb(coalesce((v_weeks->>public._payroll_iso_week(v_date))::numeric, 0) + v_hours));
        v_wlast := jsonb_set(v_wlast, ARRAY[public._payroll_iso_week(v_date)],
          to_jsonb(greatest(coalesce(v_wlast->>public._payroll_iso_week(v_date), k), k)));
      END IF;
      v_gross := v_gross + (v_res->>'totalPay')::numeric;
      v_normal := v_normal + (v_res->>'normalHours')::numeric;
      v_ot := v_ot + (v_res->>'overtimeHours')::numeric;
      v_ot_amt := v_ot_amt + (v_res->>'overtimeAmount')::numeric;
      IF v_bands IS NULL AND (v_res->>'overtimeHours')::numeric > 0 THEN
        v_otw := jsonb_set(v_otw, ARRAY[public._payroll_iso_week(v_date)], jsonb_build_object(
          'first', coalesce((v_otw->public._payroll_iso_week(v_date)->>'first')::numeric, 0) + least((v_res->>'overtimeHours')::numeric, 2),
          'after', coalesce((v_otw->public._payroll_iso_week(v_date)->>'after')::numeric, 0) + greatest(0, (v_res->>'overtimeHours')::numeric - 2)));
      END IF;
      v_shifts := v_shifts || jsonb_build_array(jsonb_build_object(
        'date', k, 'hours', CASE WHEN v_bands IS NOT NULL THEN round(v_sleep_h, 2) ELSE v_hours END,
        'dayType', public._schads_day_type(v_date, v_holidays), 'level', w.level,
        'baseRate', v_res->'baseRate', 'effectiveRate', v_res->'effectiveRate', 'penalty', v_res->'penaltyMultiplier',
        'loading', v_res->'loadingAmount', 'overtime', v_res->'overtimeAmount', 'total', v_res->'totalPay',
        'breakdown', v_res->'breakdown'));
    END LOOP;

    -- 3.8 the broken-shift allowance, one per worker-day, in the order the days were first seen
    FOR k, v_res IN SELECT key, value FROM jsonb_each(v_days) ORDER BY (value->>'ord')::int LOOP
      v_tier := public._schads_broken_shift_tier(v_res->'eng');
      IF v_tier = 0 AND (v_res->>'flagged')::boolean THEN v_tier := 1; END IF;
      IF v_tier > 0 AND v_res->'rate' <> 'null'::jsonb THEN
        v_allow := round(public._schads_broken_shift_allowance(v_res->'rate', v_tier), 2);
        v_gross := v_gross + v_allow;
        v_shifts := v_shifts || jsonb_build_array(jsonb_build_object('date', k, 'hours', 0, 'brokenShiftTier', v_tier, 'total', v_allow,
          'breakdown', 'broken shift (' || v_tier || ' break' || CASE WHEN v_tier > 1 THEN 's' ELSE '' END || ') +$' || to_char(v_allow, 'FM999999990.00')));
      END IF;
    END LOOP;

    -- 3.9 the weekly 38-hour overtime top-up, week by week, at the rate in force on the week's last priced day (the
    -- hours over 38 are the week's last); its hours move from ordinary hours to overtime (counted once)
    IF w.level > 0 AND EXISTS (SELECT 1 FROM jsonb_each_text(v_weeks) x WHERE x.value::numeric > 38) THEN
      FOR v_wk IN SELECT key AS week, value FROM jsonb_each(v_weeks) ORDER BY key COLLATE "C" LOOP
        v_rate := public._schads_get_rate(_tenant, w.level, w.pay_point, w.stream, w.emp_type, (v_wlast->>v_wk.week)::date);
        IF v_rate IS NULL THEN CONTINUE; END IF;
        v_cc := CASE WHEN w.emp_type = 'casual' AND v_rate->>'employment_type' IS DISTINCT FROM 'casual' THEN 0.25 ELSE 0 END;
        FOR v_top IN SELECT x FROM jsonb_array_elements(public._schads_weekly_ot_topup(jsonb_build_object(v_wk.week, v_wk.value),
                       CASE WHEN v_otw ? v_wk.week THEN jsonb_build_object(v_wk.week, v_otw->v_wk.week) ELSE '{}'::jsonb END,
                       v_rate, w.emp_type = 'casual')) x LOOP
          v_gross := v_gross + (v_top->>'amount')::numeric;
          -- overtime pay, for ordinary-time earnings: the premium, and the ordinary rate the hours were first paid at
          v_ot_amt := v_ot_amt + (v_top->>'amount')::numeric
                      + (v_top->>'missing')::numeric * (v_rate->>'base_hourly_rate')::numeric * (1 + v_cc);
          v_ot := v_ot + (v_top->>'missing')::numeric;
          v_normal := v_normal - (v_top->>'missing')::numeric;
          v_shifts := v_shifts || jsonb_build_array(jsonb_build_object('adjustment', 'weekly_38h_ot_topup', 'week', v_top->'week',
            'missing_ot_hours', v_top->'missing', 'topup_amount', v_top->'amount')
            || CASE WHEN (v_top->>'retiered')::numeric > 0 THEN jsonb_build_object('retiered_ot_hours', v_top->'retiered') ELSE '{}'::jsonb END);
        END LOOP;
      END LOOP;
    END IF;

    -- 3.10 paid leave: each approved day of the period still due (see _payroll_leave_days_due), at the rate in force
    -- that day; annual leave with the 17.5% loading. One day per worker and date; days another period's draft holds,
    -- and requests with impossible dates, are flagged; a casual's leave is listed, not paid.
    v_lrates := '{}';
    FOR lv IN
      SELECT x.leave_request_id AS id, x.leave_type AS type, x.leave_date AS day, x.state, x.held_by
        FROM public._payroll_leave_days_due(_tenant, w.id, _period_start, _period_end, v_set->>'leave_day_rule') x
       ORDER BY x.leave_date, x.state = 'due' DESC, x.leave_request_id
    LOOP
      d := lv.day;
      v_hol := v_set->>'leave_day_rule' = 'weekdays_capacity' AND d = ANY (v_holidays);
      IF v_set->>'leave_day_rule' = 'weekdays_capacity' THEN
        v_lh := CASE WHEN w.weekly_capacity_hours > 0 THEN least(round(w.weekly_capacity_hours / 5, 2), 7.6) END;
      ELSE
        v_lh := 8;
      END IF;
      -- a casual's leave is never paid: listed, whatever else is wrong with it
      IF w.emp_type = 'casual' THEN
        v_not_paid := v_not_paid || jsonb_build_array(jsonb_build_object('date', to_char(d, 'YYYY-MM-DD'), 'type', lv.type,
          'leave_request_id', lv.id,
          'reason', CASE lv.state WHEN 'invalid_dates' THEN 'leave_dates_invalid' WHEN 'duplicate' THEN 'overlapping_leave' ELSE 'casual' END));
        CONTINUE;
      END IF;
      IF lv.state IN ('duplicate', 'held_by_other_draft', 'invalid_dates') THEN
        v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(d, 'YYYY-MM-DD'),
          'hours', CASE WHEN lv.state = 'duplicate' THEN 0 ELSE coalesce(v_lh, 0) END,
          'reason', CASE lv.state WHEN 'invalid_dates' THEN 'leave_dates_invalid' WHEN 'duplicate' THEN 'leave_overlapping'
                                  ELSE 'leave_held_by_other_draft' END,
          'shift_id', NULL, 'leave_request_id', lv.id)
          || CASE WHEN lv.held_by IS NOT NULL THEN jsonb_build_object('payroll_run_id', lv.held_by) ELSE '{}'::jsonb END);
        CONTINUE;
      END IF;
      v_lrate := CASE WHEN w.level > 0 THEN public._schads_get_rate(_tenant, w.level, w.pay_point, w.stream, w.emp_type, d) END;
      IF v_lrate IS NULL OR v_lh IS NULL THEN
        v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(d, 'YYYY-MM-DD'), 'hours', coalesce(v_lh, 0),
          'reason', CASE WHEN w.level <= 0 THEN 'leave_no_schads_level' WHEN v_lrate IS NULL THEN 'leave_no_award_rate'
                         ELSE 'leave_no_ordinary_hours' END,
          'shift_id', NULL, 'leave_request_id', lv.id));
        CONTINUE;
      END IF;
      v_annual := lv.type ILIKE '%annual%';
      k := (v_lrate->>'base_hourly_rate');
      v_lrates := jsonb_set(v_lrates, ARRAY[k], jsonb_build_object(
        'ord', coalesce((v_lrates->k->>'ord')::int, (SELECT count(*) FROM jsonb_object_keys(v_lrates)) + 1),
        'annual', coalesce((v_lrates->k->>'annual')::numeric, 0) + CASE WHEN v_annual AND NOT v_hol THEN v_lh ELSE 0 END,
        'other', coalesce((v_lrates->k->>'other')::numeric, 0) + CASE WHEN NOT v_annual AND NOT v_hol THEN v_lh ELSE 0 END,
        'holiday', coalesce((v_lrates->k->>'holiday')::numeric, 0) + CASE WHEN v_hol THEN v_lh ELSE 0 END));
      v_leave_days := v_leave_days || jsonb_build_array(jsonb_build_object('leave_request_id', lv.id, 'leave_date', to_char(d, 'YYYY-MM-DD'),
        'hours', v_lh, 'kind', CASE WHEN v_hol THEN 'public_holiday' ELSE 'leave' END));
    END LOOP;
    -- one line per rate in force; each line rounded to the cent and added to the gross as shown
    FOR k, v_res IN SELECT key, value FROM jsonb_each(v_lrates) ORDER BY (value->>'ord')::int LOOP
      v_allow := round((v_res->>'annual')::numeric * k::numeric * 1.175 + ((v_res->>'other')::numeric + (v_res->>'holiday')::numeric) * k::numeric, 2);
      v_gross := v_gross + v_allow;
      v_leave_h := v_leave_h + (v_res->>'annual')::numeric + (v_res->>'other')::numeric + (v_res->>'holiday')::numeric;
      v_shifts := v_shifts || jsonb_build_array(jsonb_build_object('leave', true, 'annual_leave_hours', v_res->'annual',
        'other_paid_leave_hours', v_res->'other', 'annual_leave_loading_pct', 17.5, 'base_rate', k::numeric, 'leave_pay', v_allow)
        || CASE WHEN (v_res->>'holiday')::numeric > 0 THEN jsonb_build_object('public_holiday_hours', v_res->'holiday') ELSE '{}'::jsonb END);
    END LOOP;

    -- 3.11 and 3.12 cancellation pay: pending items to the period's end, and those a draft of this same period holds
    -- (it is being replaced); never those another draft holds. Items with no amount are left for review.
    SELECT coalesce(sum(ci.hours), 0), coalesce(sum(ci.amount_estimate), 0),
           coalesce(jsonb_agg(ci.id ORDER BY ci.shift_date, ci.id), '[]'::jsonb)
      INTO v_cancel_h, v_cancel_amt, v_cancel_ids
      FROM public.cancellation_pay_items ci
     WHERE ci.tenant_id = _tenant AND ci.employee_id = w.id AND ci.shift_date <= _period_end AND ci.amount_estimate > 0
       AND (ci.status = 'pending'
            OR (ci.status = 'paid' AND ci.payroll_run_id IN (SELECT pr.id FROM public.payroll_runs pr
                                                               WHERE pr.tenant_id = _tenant AND pr.status = 'draft'
                                                                 AND pr.period_start = _period_start AND pr.period_end = _period_end)));
    IF v_cancel_amt > 0 THEN
      v_gross := v_gross + v_cancel_amt;
      v_normal := v_normal + v_cancel_h;
      v_shifts := v_shifts || jsonb_build_array(jsonb_build_object('cancelled_shift_pay', true, 'hours', v_cancel_h,
        'amount', round(v_cancel_amt, 2), 'pay_item_ids', v_cancel_ids,
        'breakdown', 'cancelled-shift pay (' || trim_scale(v_cancel_h)::text || 'h at the cancellation-time SCHADS interpretation)'));
    END IF;

    -- 3.13 and 3.14: gross, salary sacrifice, super and PAYG; a working holiday maker's earlier pay this income year
    v_gross := round(v_gross, 2);
    v_pct := CASE WHEN w.voluntary_super_pct IN (0, 5, 10, 20) THEN w.voluntary_super_pct ELSE 0 END;
    SELECT jsonb_build_object('tfn_status', td.tfn_status, 'residency', td.residency,
             'claims_tax_free_threshold', td.claims_tax_free_threshold, 'has_study_loan', td.has_study_loan,
             'declared_at', td.declared_at, 'tfn_applied_at', td.tfn_applied_at)
      INTO v_decl
      FROM public.employee_tax_declarations td WHERE td.employee_id = w.id AND td.tenant_id = _tenant AND td.superseded_at IS NULL;
    v_ytd := 0; v_draft_note := false;
    IF v_decl->>'residency' = 'working_holiday' THEN
      SELECT coalesce(sum(pe.gross_pay) FILTER (WHERE pr.status <> 'draft'), 0),
             coalesce(bool_or(pr.status = 'draft' AND NOT EXISTS (
               SELECT 1 FROM public.payroll_entries pe2 JOIN public.payroll_runs pr2 ON pr2.id = pe2.payroll_run_id
                WHERE pe2.tenant_id = _tenant AND pe2.employee_id = w.id AND pr2.status IN ('approved', 'processed', 'paid')
                  AND pr2.period_end >= v_fy_start AND pr2.period_end < _period_start
                  AND pr2.period_start <= pr.period_end AND pr.period_start <= pr2.period_end)), false)
        INTO v_ytd, v_draft_note
        FROM public.payroll_entries pe JOIN public.payroll_runs pr ON pr.id = pe.payroll_run_id
       WHERE pe.tenant_id = _tenant AND pe.employee_id = w.id AND pr.status IN ('draft', 'approved', 'processed', 'paid')
         AND pr.period_end >= v_fy_start AND pr.period_end < _period_start;
    END IF;
    v_pay := public._pay_salary_sacrifice(v_gross, v_pct, v_super_rate, v_ppy, v_decl, v_ytd, v_pay_date);
    IF v_set->>'super_base' = 'ordinary_time_earnings' THEN
      -- the super guarantee on ordinary-time earnings: the gross less overtime pay (daily overtime, and the weekly
      -- top-up's hours in full)
      v_ote := round(greatest(0, v_gross - v_ot_amt), 2);
      v_sg := round(floor(v_ote * 100 * (v_super_rate * 10000) / 10000 + 0.5) / 100, 2);
      v_pay := v_pay || jsonb_build_object('sg', v_sg, 'super_total', round(v_sg + (v_pay->>'sacrifice')::numeric, 2));
    END IF;

    v_bj := jsonb_build_object(
      'schadsLevel', w.level, 'payPoint', w.pay_point, 'taxMethod', v_pay->'tax_method', 'taxBasis', v_pay->'tax_basis',
      'periodsPerYear', v_ppy, 'superRate', v_super_rate, 'salarySacrificePct', v_pay->'sacrifice_pct',
      'salarySacrificeSuper', v_pay->'sacrifice', 'taxableGross', v_pay->'taxable',
      'taxRate', CASE WHEN (v_pay->>'taxable')::numeric > 0 THEN round((v_pay->>'tax')::numeric / (v_pay->>'taxable')::numeric, 4) ELSE 0 END,
      'shifts', v_shifts)
      || CASE WHEN coalesce(v_pay->>'tax_warning', '') <> '' THEN jsonb_build_object('tax_warning', v_pay->'tax_warning') ELSE '{}'::jsonb END
      || CASE WHEN coalesce(v_pay->>'tax_tables_notice', '') <> '' THEN jsonb_build_object('tax_tables_notice', v_pay->'tax_tables_notice') ELSE '{}'::jsonb END
      || CASE WHEN v_draft_note THEN jsonb_build_object('tax_ytd_note', 'an earlier pay run this year is still a draft: its pay is not counted toward this working holiday maker''s rate') ELSE '{}'::jsonb END
      || CASE WHEN jsonb_array_length(v_review) > 0 THEN jsonb_build_object('pay_needs_review', v_review) ELSE '{}'::jsonb END
      || CASE WHEN jsonb_array_length(v_dups) > 0 THEN jsonb_build_object('duplicate_sleepover_records', v_dups) ELSE '{}'::jsonb END
      || CASE WHEN jsonb_array_length(v_not_paid) > 0 THEN jsonb_build_object('leave_not_paid', v_not_paid) ELSE '{}'::jsonb END
      || CASE WHEN v_set->>'super_base' = 'ordinary_time_earnings' THEN jsonb_build_object('superBase', 'ordinary_time_earnings', 'ordinaryTimeEarnings', v_ote) ELSE '{}'::jsonb END;

    v_entry := jsonb_build_object(
      'employee_id', w.id, 'employee_name', w.name,
      'total_hours', v_normal + v_ot, 'normal_hours', v_normal, 'overtime_hours', v_ot, 'shifts', v_count,
      'gross_pay', v_gross, 'tax_amount', v_pay->'tax', 'super_amount', v_pay->'super_total', 'net_pay', v_pay->'net',
      'leave_hours', v_leave_h, 'breakdown_json', v_bj, 'pay_needs_review', v_review,
      'leave_days', v_leave_days, 'cancellation_item_ids', CASE WHEN v_cancel_amt > 0 THEN v_cancel_ids ELSE '[]'::jsonb END);
    v_entries := v_entries || jsonb_build_array(v_entry);
    t_gross := t_gross + v_gross; t_tax := t_tax + (v_pay->>'tax')::numeric;
    t_super := t_super + (v_pay->>'super_total')::numeric; t_net := t_net + (v_pay->>'net')::numeric;
  END LOOP;

  IF jsonb_array_length(v_entries) = 0 THEN
    RAISE EXCEPTION 'Nothing payable this period — no attendance, no paid leave, and no pending cancellation pay';
  END IF;

  RETURN jsonb_build_object(
    'tenant_id', _tenant, 'period_start', _period_start, 'period_end', _period_end,
    'covered_from', v_from, 'covered_to', v_to, 'periods_per_year', v_ppy, 'pay_date', v_pay_date, 'pay_date_is_period_end', v_pd_fallback,
    'super_rate', v_super_rate, 'settings', v_set, 'entries', v_entries,
    'totals', jsonb_build_object('gross', t_gross, 'tax', t_tax, 'super', t_super, 'net', t_net),
    'leave_not_paid', v_run_not_paid);
END $$;

REVOKE ALL ON FUNCTION public._payroll_settings() FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public._payroll_run_compute(uuid, date, date, jsonb) FROM public, anon, authenticated;

-- ==================================================================================================================
-- 2. The run's new columns, and helpers
-- ==================================================================================================================

-- The date the run's pay is made (STP reports it; the withholding schedules go by it). NULL until it is set: on a
-- draft, or when the run is marked paid.
ALTER TABLE public.payroll_runs ADD COLUMN IF NOT EXISTS payment_date date;
-- The digest of what the server computed for each worker, kept apart from the run: every member of the organisation
-- reads payroll_runs, and the digest names who was paid. Only the server's functions read and write it.
CREATE TABLE IF NOT EXISTS public.payroll_run_digests (
  payroll_run_id uuid PRIMARY KEY REFERENCES public.payroll_runs(id) ON DELETE CASCADE,
  digest jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.payroll_run_digests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payroll_run_digests FROM public, anon, authenticated;
-- Run numbers never repeat in an organisation (they used to: the browser numbered by count, so a discarded draft's
-- number was given again). Where earlier duplicates exist, the index covers the runs made from now on (their numbers
-- come from the counter, above every number used) and the duplicates are reported; otherwise it covers every run.
-- Pre-check: select tenant_id, run_number, count(*) from payroll_runs group by 1, 2 having count(*) > 1;
DO $runnum$
DECLARE v_dups int;
BEGIN
  SELECT count(*) INTO v_dups FROM (SELECT 1 FROM public.payroll_runs GROUP BY tenant_id, run_number HAVING count(*) > 1) d;
  IF v_dups = 0 THEN
    EXECUTE 'CREATE UNIQUE INDEX IF NOT EXISTS payroll_runs_tenant_run_number_uq ON public.payroll_runs (tenant_id, run_number)';
  ELSE
    RAISE NOTICE 'payroll_runs: % run number(s) are already used twice; the unique index covers runs made from now on', v_dups;
    EXECUTE format('CREATE UNIQUE INDEX IF NOT EXISTS payroll_runs_tenant_run_number_uq ON public.payroll_runs (tenant_id, run_number) WHERE created_at >= %L::timestamptz', now());
  END IF;
END $runnum$;

-- Run numbers come from a counter per organisation, so a number is never given twice (counting the rows did, after a
-- discarded draft's row was deleted). The counter starts above the highest number already used.
CREATE TABLE IF NOT EXISTS public.payroll_run_counters (
  tenant_id uuid PRIMARY KEY REFERENCES public.tenants(id) ON DELETE CASCADE,
  last_value int NOT NULL
);
ALTER TABLE public.payroll_run_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payroll_run_counters FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public._payroll_next_run_number(_tenant uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v int;
BEGIN
  INSERT INTO public.payroll_run_counters (tenant_id, last_value)
  SELECT _tenant, coalesce(max((regexp_match(r.run_number, '^PAY-(\d+)$'))[1]::int), 0) + 1
    FROM public.payroll_runs r WHERE r.tenant_id = _tenant
  ON CONFLICT (tenant_id) DO UPDATE SET last_value = payroll_run_counters.last_value + 1
  RETURNING last_value INTO v;
  RETURN 'PAY-' || CASE WHEN v < 10000 THEN lpad(v::text, 4, '0') ELSE v::text END;
END $$;

-- Whether a pay run must be approved by someone other than the person who generated it. Many small providers have
-- one person who runs payroll, so it is the organisation's setting: NULL means the default, on when the organisation
-- has two or more staff admins (managers and company admins), off otherwise. Only an admin changes it
-- (set_payroll_second_approver), and every change is audited. Whatever it says, nobody approves a run they are paid in.
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS payroll_requires_second_approver boolean;
COMMENT ON COLUMN public.tenants.payroll_requires_second_approver IS
  'A pay run must be approved by someone other than the person who generated it. NULL: on when the organisation has two or more staff admins. Changed only via set_payroll_second_approver().';

CREATE OR REPLACE FUNCTION public.tg_tenants_guard_payroll_second_approver()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_catalog' AS $$
BEGIN
  IF new.payroll_requires_second_approver IS NOT DISTINCT FROM old.payroll_requires_second_approver THEN RETURN new; END IF;
  IF current_user NOT IN ('authenticated', 'anon') THEN RETURN new; END IF;
  RAISE EXCEPTION 'payroll_second_approver_change_forbidden: use set_payroll_second_approver()' USING errcode = '42501';
END $$;
DROP TRIGGER IF EXISTS trg_tenants_guard_payroll_second_approver ON public.tenants;
CREATE TRIGGER trg_tenants_guard_payroll_second_approver BEFORE UPDATE ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.tg_tenants_guard_payroll_second_approver();

-- The organisation's staff admins: logins of the organisation holding the manager or company admin role.
CREATE OR REPLACE FUNCTION public._payroll_staff_admin_count(_tenant uuid)
RETURNS int LANGUAGE sql STABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT count(DISTINCT p.id)::int FROM public.profiles p JOIN public.user_roles ur ON ur.user_id = p.id
   WHERE p.tenant_id = _tenant AND ur.role IN ('manager'::public.app_role, 'company_admin'::public.app_role)
$$;
CREATE OR REPLACE FUNCTION public._payroll_requires_second_approver(_tenant uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT coalesce((SELECT t.payroll_requires_second_approver FROM public.tenants t WHERE t.id = _tenant),
                  public._payroll_staff_admin_count(_tenant) >= 2)
$$;

-- The n-th business day after _d (day 0), skipping weekends and the organisation's public holidays.
CREATE OR REPLACE FUNCTION public._payroll_business_day_after(_tenant uuid, _d date, _n int)
RETURNS date LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_d date := _d; v_left int := _n; v_hol date[] := public.tenant_holiday_dates(_tenant, _d, _d + (_n * 2 + 14));
BEGIN
  WHILE v_left > 0 LOOP
    v_d := v_d + 1;
    IF extract(isodow FROM v_d) <= 5 AND NOT v_d = ANY (v_hol) THEN v_left := v_left - 1; END IF;
  END LOOP;
  RETURN v_d;
END $$;

-- A super guarantee contribution is due 7 business days after the day the pay is made (payday is day 0). Source: ATO,
-- "About Payday Super" (from 1 July 2026; a new employee's first contribution has 20 business days, not modelled).
CREATE OR REPLACE FUNCTION public._payroll_super_due_date(_tenant uuid, _pay_day date)
RETURNS date LANGUAGE sql STABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT public._payroll_business_day_after(_tenant, _pay_day, 7)
$$;

-- What the server computed for each worker, as a digest: the entry less nothing (amounts, hours, words, review list,
-- leave days and cancellation items).
CREATE OR REPLACE FUNCTION public._payroll_compute_digest(_computed jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT coalesce(jsonb_object_agg(e->>'employee_id', md5(e::text)), '{}'::jsonb)
    FROM jsonb_array_elements(coalesce(_computed->'entries', '[]'::jsonb)) e
$$;

-- The withholding schedules a payment on _d is worked out under (the name _payg_withholding gives), and the income
-- year it falls in: a payment date that changes either changes the tax.
CREATE OR REPLACE FUNCTION public._payroll_schedules_for(_d date)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT public._payg_withholding(0, 52, NULL, (to_char(_d::timestamp, 'YYYY-MM-DD') || 'T12:00:00+10:00')::timestamptz, 0)->>'method'
$$;
CREATE OR REPLACE FUNCTION public._payroll_income_year(_d date)
RETURNS int LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT CASE WHEN extract(month FROM _d) >= 7 THEN extract(year FROM _d)::int ELSE extract(year FROM _d)::int - 1 END
$$;

-- An admin turns the second-approver rule on or off (NULL: back to the default). Audited.
CREATE OR REPLACE FUNCTION public.set_payroll_second_approver(_required boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_old boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING errcode = '28000'; END IF;
  IF public.current_user_is_auditor()
     OR NOT (public.has_role(v_uid, 'company_admin'::public.app_role) OR public.has_role(v_uid, 'platform_admin'::public.app_role)) THEN
    RAISE EXCEPTION 'forbidden: only an admin changes who approves pay runs' USING errcode = '42501';
  END IF;
  IF public._dual_factor_on() AND NOT public._is_aal2() THEN
    RAISE EXCEPTION 'mfa_required: changing who approves pay runs needs your second sign-in factor' USING errcode = '42501';
  END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  SELECT payroll_requires_second_approver INTO v_old FROM public.tenants WHERE id = v_tenant FOR UPDATE;
  UPDATE public.tenants SET payroll_requires_second_approver = _required WHERE id = v_tenant;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  VALUES (v_tenant, v_uid, 'payroll_second_approver_set', 'tenant', v_tenant, jsonb_build_object('payroll_requires_second_approver', v_old),
          jsonb_build_object('payroll_requires_second_approver', _required, 'in_effect', public._payroll_requires_second_approver(v_tenant)));
  RETURN public.payroll_approval_policy();
END $$;

-- What the Payroll page shows about approval: whether a second person must approve, and why.
CREATE OR REPLACE FUNCTION public.payroll_approval_policy()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_tenant uuid := public._payroll_caller_tenant();
BEGIN
  RETURN jsonb_build_object(
    'requires_second_approver', public._payroll_requires_second_approver(v_tenant),
    'setting', (SELECT t.payroll_requires_second_approver FROM public.tenants t WHERE t.id = v_tenant),
    'staff_admins', public._payroll_staff_admin_count(v_tenant),
    'can_change', public.has_role(auth.uid(), 'company_admin'::public.app_role) OR public.has_role(auth.uid(), 'platform_admin'::public.app_role));
END $$;

-- The caller, for the pay run's functions: signed in, staff of their own organisation, not an auditor.
CREATE OR REPLACE FUNCTION public._payroll_caller_tenant()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING errcode = '28000'; END IF;
  IF public.current_user_is_auditor() THEN
    RAISE EXCEPTION 'auditor_read_only: an auditor reads pay runs but never writes them' USING errcode = '42501';
  END IF;
  IF NOT public.is_tenant_staff(v_uid) THEN
    RAISE EXCEPTION 'forbidden: only a manager, company admin or platform admin runs payroll' USING errcode = '42501';
  END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'forbidden: no organisation' USING errcode = '42501'; END IF;
  RETURN v_tenant;
END $$;

-- The runs of an organisation whose period overlaps _start.._end (inclusive), less _except (Q27: one attendance is
-- never in two runs).
CREATE OR REPLACE FUNCTION public._payroll_overlapping_runs(_tenant uuid, _start date, _end date, _except uuid)
RETURNS TABLE (id uuid, run_number text, status text, period_start date, period_end date)
LANGUAGE sql STABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT r.id, r.run_number, r.status, r.period_start, r.period_end FROM public.payroll_runs r
   WHERE r.tenant_id = _tenant AND r.period_start <= _end AND r.period_end >= _start
     AND r.id IS DISTINCT FROM _except
   ORDER BY r.period_start, r.run_number
$$;

-- The super batch (the Rust service, which runs as the caller) locks the run it batches so a correction or a second
-- batch waits. Since clients hold no UPDATE on payroll_runs they cannot lock its rows themselves: this does it for a
-- run of the caller's own organisation, and says its status (NULL: not found).
CREATE OR REPLACE FUNCTION public.payroll_run_status_for_super_batch(_run_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_status text;
BEGIN
  -- staff only (the super batch checks this too): anyone else gets no status and takes no lock
  IF auth.uid() IS NULL OR NOT public.is_tenant_staff(auth.uid()) THEN RETURN NULL; END IF;
  SELECT status INTO v_status FROM public.payroll_runs
   WHERE id = _run_id AND tenant_id = public.get_user_tenant_id(auth.uid()) FOR NO KEY UPDATE;
  RETURN v_status;
END $$;

-- ==================================================================================================================
-- 3. The pay run's functions: preview, generate, approve, mark paid, notes
-- ==================================================================================================================

-- A preview: the run worked out, nothing written. Also says which runs overlap the period (a draft of exactly this
-- period can be replaced by generating with its id).
CREATE OR REPLACE FUNCTION public.preview_payroll_run(_period_start date, _period_end date, _payment_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_tenant uuid := public._payroll_caller_tenant(); v_out jsonb;
BEGIN
  v_out := public._payroll_run_compute(v_tenant, _period_start, _period_end,
             jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date)));
  RETURN v_out || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));
END $$;

-- Generate and save a draft run: in one transaction, under the organisation's lock. A period overlapping another run
-- is refused; a draft of exactly the same period is replaced only when its id is given.
CREATE OR REPLACE FUNCTION public.generate_payroll_run(_period_start date, _period_end date, _payment_date date DEFAULT NULL,
                                                       _replace_draft_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE
  v_uid uuid := auth.uid(); v_tenant uuid := public._payroll_caller_tenant();
  v_over record; v_n int; v_c jsonb; v_e jsonb; v_run uuid; v_number text; v_entry uuid; v_km numeric; v_km_total numeric := 0;
  v_adj jsonb; v_due date; v_ld jsonb; v_entries int := 0; v_msg text;
BEGIN
  IF _period_start IS NULL OR _period_end IS NULL OR _period_end < _period_start THEN
    RAISE EXCEPTION 'payroll_period_invalid: a pay run needs a period whose end is on or after its start';
  END IF;
  -- the payment date chooses the withholding schedules: a day the pay could be made for this period
  IF _payment_date IS NOT NULL AND (_payment_date < _period_start OR _payment_date > _period_end + 90) THEN
    RAISE EXCEPTION 'payroll_payment_date_invalid: the payment date (%) is the day this period''s pay will be made: not before the period starts, nor more than 90 days after it ends', _payment_date
      USING errcode = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('payroll_run:' || v_tenant::text));

  -- Q27: no attendance is in two runs
  SELECT count(*) INTO v_n FROM public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL);
  IF v_n > 0 THEN
    SELECT * INTO v_over FROM public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) LIMIT 1;
    IF v_n = 1 AND v_over.status = 'draft' AND v_over.period_start = _period_start AND v_over.period_end = _period_end
       AND v_over.id = _replace_draft_id THEN
      PERFORM public.discard_payroll_run_draft(v_over.id, 'replaced by a run generated again for the same period');
    ELSE
      v_msg := 'payroll_period_overlaps: '
        || (SELECT string_agg(o.run_number || ' (' || o.status || ', ' || o.period_start || ' to ' || o.period_end || ')', ', ')
              FROM public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o)
        || CASE WHEN v_n = 1 THEN ' already covers' ELSE ' already cover' END || ' part of ' || _period_start || ' to ' || _period_end
        || CASE WHEN v_n = 1 AND v_over.status = 'draft' AND v_over.period_start = _period_start AND v_over.period_end = _period_end
                THEN ': replace that draft, or discard it first' ELSE '' END;
      RAISE EXCEPTION '%', v_msg USING errcode = 'check_violation';
    END IF;
  ELSIF _replace_draft_id IS NOT NULL THEN
    RAISE EXCEPTION 'payroll_replace_not_found: that draft no longer covers this period';
  END IF;

  v_c := public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date)));

  v_number := public._payroll_next_run_number(v_tenant);
  INSERT INTO public.payroll_runs (tenant_id, run_number, period_start, period_end, covered_from, covered_to, status,
                                   total_gross, total_tax, total_super, total_net, created_by, payment_date)
  VALUES (v_tenant, v_number, _period_start, _period_end, (v_c->>'covered_from')::timestamptz, (v_c->>'covered_to')::timestamptz,
          'draft', (v_c->'totals'->>'gross')::numeric, (v_c->'totals'->>'tax')::numeric, (v_c->'totals'->>'super')::numeric,
          (v_c->'totals'->>'net')::numeric, v_uid, _payment_date)
  RETURNING id INTO v_run;
  INSERT INTO public.payroll_run_digests (payroll_run_id, digest) VALUES (v_run, public._payroll_compute_digest(v_c));

  v_due := public._payroll_super_due_date(v_tenant, coalesce(_payment_date, _period_end));
  FOR v_e IN SELECT x FROM jsonb_array_elements(v_c->'entries') x LOOP
    v_entries := v_entries + 1;
    INSERT INTO public.payroll_entries (tenant_id, payroll_run_id, employee_id, total_hours, shifts, hourly_rate, gross_pay,
                                        tax_amount, super_amount, net_pay, leave_hours, overtime_hours, breakdown_json)
    VALUES (v_tenant, v_run, (v_e->>'employee_id')::uuid, (v_e->>'total_hours')::numeric, (v_e->>'shifts')::int, 0,
            (v_e->>'gross_pay')::numeric, (v_e->>'tax_amount')::numeric, (v_e->>'super_amount')::numeric,
            (v_e->>'net_pay')::numeric, (v_e->>'leave_hours')::numeric, (v_e->>'overtime_hours')::numeric, v_e->'breakdown_json')
    RETURNING id INTO v_entry;
    -- the cancellation pay it folds is paid by this run (a fill shift may have superseded an item meanwhile)
    UPDATE public.cancellation_pay_items SET status = 'paid', payroll_run_id = v_run, updated_at = now()
     WHERE tenant_id = v_tenant AND status = 'pending'
       AND id IN (SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(v_e->'cancellation_item_ids') x);
    -- the leave days it pays, so no other run pays them
    FOR v_ld IN SELECT x FROM jsonb_array_elements(v_e->'leave_days') x LOOP
      INSERT INTO public.payroll_leave_days (tenant_id, payroll_run_id, payroll_entry_id, employee_id, leave_request_id, leave_date, kind, hours)
      VALUES (v_tenant, v_run, v_entry, (v_e->>'employee_id')::uuid, (v_ld->>'leave_request_id')::uuid, (v_ld->>'leave_date')::date,
              coalesce(v_ld->>'kind', 'leave'), (v_ld->>'hours')::numeric);
    END LOOP;
    -- travel claims not yet paid: added to the net (not taxed, not supered)
    WITH k AS (
      UPDATE public.km_reimbursements SET added_to_payroll = true, payroll_run_id = v_run
       WHERE tenant_id = v_tenant AND employee_id = (v_e->>'employee_id')::uuid AND added_to_payroll = false
      RETURNING total_amount)
    SELECT coalesce(sum(total_amount), 0) INTO v_km FROM k;
    IF v_km > 0 THEN
      UPDATE public.payroll_entries SET net_pay = round(net_pay + v_km, 2),
             breakdown_json = breakdown_json || jsonb_build_object('reimbursements', jsonb_build_object('km_travel', round(v_km, 2)))
       WHERE id = v_entry;
      v_km_total := v_km_total + v_km;
    END IF;
    INSERT INTO public.super_records (tenant_id, employee_id, payroll_entry_id, payroll_run_id, super_amount,
                                      salary_sacrifice_amount, sg_amount, due_date)
    VALUES (v_tenant, (v_e->>'employee_id')::uuid, v_entry, v_run, (v_e->>'super_amount')::numeric,
            coalesce((v_e->'breakdown_json'->>'salarySacrificeSuper')::numeric, 0),
            round((v_e->>'super_amount')::numeric - coalesce((v_e->'breakdown_json'->>'salarySacrificeSuper')::numeric, 0), 2), v_due);
  END LOOP;

  -- corrections owed from paid runs; it also recomputes the run's totals from its entries, rounded
  v_adj := public.apply_payroll_adjustments(v_run);
  -- (the super records it adds for corrections are due on the same day as the others)
  UPDATE public.super_records SET due_date = v_due WHERE payroll_run_id = v_run AND due_date IS DISTINCT FROM v_due;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'created', 'payroll_run', v_run, jsonb_build_object('source', 'server_pay_run',
          'period', _period_start || ' to ' || _period_end, 'employees', v_entries, 'total_gross', v_c->'totals'->'gross',
          'total_super', v_c->'totals'->'super', 'km_travel', round(v_km_total, 2), 'replaced_draft', _replace_draft_id));

  RETURN jsonb_build_object('run_id', v_run, 'run_number', v_number, 'entries', v_entries, 'adjustments', v_adj,
    'pay_date_is_period_end', v_c->'pay_date_is_period_end', 'leave_not_paid', v_c->'leave_not_paid',
    'needs_review', (SELECT count(*) FROM jsonb_array_elements(v_c->'entries') x WHERE jsonb_array_length(x->'pay_needs_review') > 0));
END $$;

-- Approve a draft run. The approver is never paid in it. A different person than the one who generated it approves
-- it unless the organisation has turned that off (payroll_requires_second_approver: a one-person payroll); a run
-- approved by its own generator is logged as payroll_self_approved. MFA when the platform asks for it. Refused while
-- another run overlaps its period, while it has corrections the approver made, when it no longer matches what was
-- saved (worked out again), when the totals the approver saw are no longer the run's, and when it has no payment date
-- and paying it today would fall under other withholding schedules than its period's end. Books the wage, PAYG and
-- super bills in the same transaction.
CREATE OR REPLACE FUNCTION public.approve_payroll_run(_run_id uuid, _expected_total_net numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE
  v_uid uuid := auth.uid(); v_tenant uuid := public._payroll_caller_tenant(); v_run public.payroll_runs;
  v_c jsonb; v_digest jsonb; v_saved jsonb; v_changed text; v_bills jsonb := '[]'::jsonb; v_num text; v_inv uuid; v_super_due date;
  v_self boolean; v_second boolean; v_corrected boolean; v_today date;
BEGIN
  -- the organisation's lock first (as generate takes it), then the run
  PERFORM pg_advisory_xact_lock(hashtext('payroll_run:' || v_tenant::text));
  SELECT * INTO v_run FROM public.payroll_runs WHERE id = _run_id FOR UPDATE;
  IF v_run.id IS NULL OR v_run.tenant_id IS DISTINCT FROM v_tenant THEN RAISE EXCEPTION 'payroll run not found'; END IF;
  IF v_run.status <> 'draft' THEN RAISE EXCEPTION 'PAYROLL_LOCKED: run % is already %', v_run.run_number, v_run.status; END IF;
  -- nobody approves a run they are paid in (any employee record of their login, archived ones included)
  IF EXISTS (SELECT 1 FROM public.payroll_entries pe JOIN public.employees e ON e.id = pe.employee_id
              WHERE pe.payroll_run_id = _run_id AND e.user_id = v_uid) THEN
    RAISE EXCEPTION 'approver_paid_in_run: you are paid in run %; another manager or admin approves it', v_run.run_number
      USING errcode = '42501';
  END IF;
  v_self := v_run.created_by = v_uid;
  v_second := public._payroll_requires_second_approver(v_tenant);
  v_corrected := EXISTS (SELECT 1 FROM public.payroll_entry_corrections pc WHERE pc.applied_run_id = _run_id AND pc.corrected_by = v_uid);
  IF v_self AND v_second THEN
    RAISE EXCEPTION 'second_approver_required: run % was generated by you; another manager or admin approves it (an admin can allow a one-person payroll in the payroll settings)', v_run.run_number
      USING errcode = '42501';
  END IF;
  -- nor a run carrying a correction they made (the second pair of eyes must not be the corrector's); in a one-person
  -- payroll there is no second pair, and that approval is recorded as a self-approval naming the correction
  IF v_corrected AND v_second THEN
    RAISE EXCEPTION 'approver_corrected_run: run % includes a correction you made; another manager or admin approves it', v_run.run_number
      USING errcode = '42501';
  END IF;
  IF public._dual_factor_on() AND NOT public._is_aal2() THEN
    RAISE EXCEPTION 'mfa_required: approving a pay run needs your second sign-in factor' USING errcode = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public._payroll_overlapping_runs(v_tenant, v_run.period_start, v_run.period_end, _run_id)) THEN
    RAISE EXCEPTION 'payroll_period_overlaps: % overlaps %; only one run may pay a period', v_run.run_number,
      (SELECT string_agg(o.run_number || ' (' || o.status || ')', ', ') FROM public._payroll_overlapping_runs(v_tenant, v_run.period_start, v_run.period_end, _run_id) o)
      USING errcode = 'check_violation';
  END IF;
  IF _expected_total_net IS NOT NULL AND _expected_total_net IS DISTINCT FROM v_run.total_net THEN
    RAISE EXCEPTION 'payroll_run_changed: run %''s net total is now %, not the % you reviewed: look at it again before approving',
      v_run.run_number, v_run.total_net, _expected_total_net USING errcode = 'check_violation';
  END IF;
  -- no payment date yet, and the pay could be made under other withholding schedules or in another income year than
  -- its period's end: today already is, or the period ends within two weeks of 30 June. The date decides the tax, so it
  -- is set first (generate the run again with it), and mark paid then pays it on that date's terms
  v_today := (now() AT TIME ZONE public.tenant_tz(v_tenant))::date;
  IF v_run.payment_date IS NULL
     AND (public._payroll_schedules_for(v_run.period_end) IS DISTINCT FROM public._payroll_schedules_for(greatest(v_today, v_run.period_end + 14))
          OR public._payroll_income_year(v_run.period_end) IS DISTINCT FROM public._payroll_income_year(greatest(v_today, v_run.period_end + 14))) THEN
    RAISE EXCEPTION 'payroll_payment_date_needed: run % has no payment date, and its pay could be made in another income year than its period''s end (%): generate it again with the date it will be paid',
      v_run.run_number, v_run.period_end USING errcode = 'check_violation';
  END IF;
  -- worked out again: attendance, leave, rates, cancellations or an earlier run may have changed since it was generated
  SELECT d.digest INTO v_saved FROM public.payroll_run_digests d WHERE d.payroll_run_id = _run_id;
  IF v_saved IS NULL THEN
    RAISE EXCEPTION 'payroll_run_stale: run % was not generated by the server: generate it again before approving', v_run.run_number
      USING errcode = 'check_violation';
  END IF;
  v_c := public._payroll_run_compute(v_tenant, v_run.period_start, v_run.period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', v_run.payment_date)));
  v_digest := public._payroll_compute_digest(v_c);
  IF v_digest IS DISTINCT FROM v_saved THEN
    SELECT string_agg(coalesce(e.full_name, 'a worker'), ', ' ORDER BY e.full_name) INTO v_changed
      FROM (SELECT key FROM jsonb_each_text(v_digest) d WHERE v_saved->>d.key IS DISTINCT FROM d.value
            UNION SELECT key FROM jsonb_each_text(v_saved) d WHERE NOT v_digest ? d.key) k
      LEFT JOIN public.employees e ON e.id = k.key::uuid;
    RAISE EXCEPTION 'payroll_run_stale: run % no longer matches its attendance, leave, rates or cancellations (%): generate it again before approving',
      v_run.run_number, coalesce(v_changed, 'a worker') USING errcode = 'check_violation';
  END IF;

  -- the review check and the lock are in the run's trigger
  UPDATE public.payroll_runs SET status = 'approved', approved_at = now(), approved_by = v_uid, updated_at = now() WHERE id = _run_id;
  SELECT * INTO v_run FROM public.payroll_runs WHERE id = _run_id;

  IF NOT EXISTS (SELECT 1 FROM public.invoices WHERE tenant_id = v_tenant AND source_id = _run_id
                   AND source_type IN ('payroll', 'payroll_tax', 'payroll_super') AND deleted_at IS NULL) THEN
    v_num := public.next_invoice_number(v_tenant, 'WAGE');
    INSERT INTO public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, status, invoice_type, due_date, created_by, source_type, source_id, notes)
    VALUES (v_tenant, v_num, v_run.total_gross, 0, v_run.total_gross, 'draft', 'vendor_bill', coalesce(v_run.payment_date, v_run.period_end), v_uid, 'payroll', _run_id,
            'Wages: ' || v_run.run_number || ' (' || v_run.period_start || ' – ' || v_run.period_end || ')')
    RETURNING id INTO v_inv;
    v_bills := v_bills || jsonb_build_array(jsonb_build_object('id', v_inv, 'invoice_number', v_num));
    IF v_run.total_tax > 0 THEN
      v_num := public.next_invoice_number(v_tenant, 'TAX');
      INSERT INTO public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, status, invoice_type, due_date, created_by, source_type, source_id, notes)
      VALUES (v_tenant, v_num, v_run.total_tax, 0, v_run.total_tax, 'draft', 'vendor_bill', v_run.period_end + 28, v_uid, 'payroll_tax', _run_id,
              'PAYG Tax: ' || v_run.run_number)
      RETURNING id INTO v_inv;
      v_bills := v_bills || jsonb_build_array(jsonb_build_object('id', v_inv, 'invoice_number', v_num));
    END IF;
    IF v_run.total_super > 0 THEN
      v_super_due := public._payroll_super_due_date(v_tenant, coalesce(v_run.payment_date, v_run.period_end));
      v_num := public.next_invoice_number(v_tenant, 'SUPER');
      INSERT INTO public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, status, invoice_type, due_date, created_by, source_type, source_id, notes)
      VALUES (v_tenant, v_num, v_run.total_super, 0, v_run.total_super, 'draft', 'vendor_bill', v_super_due, v_uid, 'payroll_super', _run_id,
              'Superannuation: ' || v_run.run_number)
      RETURNING id INTO v_inv;
      v_bills := v_bills || jsonb_build_array(jsonb_build_object('id', v_inv, 'invoice_number', v_num));
    END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, CASE WHEN v_self OR v_corrected THEN 'payroll_self_approved' ELSE 'payroll_run_approved' END, 'payroll_run', _run_id,
          jsonb_build_object('run_number', v_run.run_number, 'total_gross', v_run.total_gross, 'total_tax', v_run.total_tax,
                             'total_super', v_run.total_super, 'total_net', v_run.total_net, 'bills', v_bills, 'generated_by', v_run.created_by,
                             'approved_by_generator', v_self, 'approved_by_corrector', v_corrected,
                             'corrections', (SELECT jsonb_agg(pc.id ORDER BY pc.id) FROM public.payroll_entry_corrections pc
                                              WHERE pc.applied_run_id = _run_id AND pc.corrected_by = v_uid)));
  RETURN jsonb_build_object('run_id', _run_id, 'run_number', v_run.run_number, 'bills', v_bills, 'self_approved', v_self OR v_corrected);
END $$;

-- Mark an approved run paid, on the day the pay is made (today in the organisation's time unless given; not a future
-- day, nor before the run was approved). Refused when a payment on that day would be withheld under other schedules
-- than the run was worked out for, or (for a working holiday maker, whose rate depends on the year to date) in another
-- income year. The super contributions, the super bill and the wage bill are then due on that day's terms: super 7
-- business days after it (Payday Super).
CREATE OR REPLACE FUNCTION public.mark_payroll_run_paid(_run_id uuid, _payment_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE
  v_uid uuid := auth.uid(); v_tenant uuid := public._payroll_caller_tenant(); v_run public.payroll_runs; v_pd date;
  v_used date; v_due date; v_today date;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('payroll_run:' || v_tenant::text));
  SELECT * INTO v_run FROM public.payroll_runs WHERE id = _run_id FOR UPDATE;
  IF v_run.id IS NULL OR v_run.tenant_id IS DISTINCT FROM v_tenant THEN RAISE EXCEPTION 'payroll run not found'; END IF;
  IF v_run.status NOT IN ('approved', 'processed') THEN
    RAISE EXCEPTION 'PAYROLL_LOCKED: run % is % and cannot be marked paid', v_run.run_number, v_run.status;
  END IF;
  v_today := (now() AT TIME ZONE public.tenant_tz(v_tenant))::date;
  v_pd := coalesce(_payment_date, v_today);
  IF v_pd > v_today OR v_pd < (v_run.approved_at AT TIME ZONE public.tenant_tz(v_tenant))::date THEN
    RAISE EXCEPTION 'payroll_payment_date_invalid: the payment date is the day the pay was made: not after today (%), nor before the run was approved', v_today
      USING errcode = 'check_violation';
  END IF;
  v_used := coalesce(v_run.payment_date, v_run.period_end);
  -- (the income year counts for every run: a working holiday maker's withholding follows the year to date, whatever
  -- their tax basis reads, and the year a payment is reported in is the year it is made)
  IF public._payroll_schedules_for(v_pd) IS DISTINCT FROM public._payroll_schedules_for(v_used)
     OR public._payroll_income_year(v_pd) IS DISTINCT FROM public._payroll_income_year(v_used) THEN
    RAISE EXCEPTION 'payroll_payment_date_other_schedules: run % was worked out for a payment on %; a payment on % falls under other withholding schedules or in another income year, so its tax would be wrong. This is not recorded: if the pay has not been made yet, make it on a day in the same income year as %; if it has, ask support to reopen the run (an approved run is not worked out again in the app, and the payment date recorded must be the real one)',
      v_run.run_number, v_used, v_pd, v_used USING errcode = 'check_violation';
  END IF;
  UPDATE public.payroll_runs SET status = 'paid', payment_date = v_pd, updated_at = now() WHERE id = _run_id;
  v_due := public._payroll_super_due_date(v_tenant, v_pd);
  UPDATE public.super_records SET due_date = v_due WHERE payroll_run_id = _run_id AND batch_id IS NULL AND status <> 'paid';
  UPDATE public.invoices SET due_date = CASE source_type WHEN 'payroll_super' THEN v_due ELSE v_pd END, updated_at = now()
   WHERE tenant_id = v_tenant AND source_id = _run_id AND source_type IN ('payroll', 'payroll_super') AND status = 'draft' AND deleted_at IS NULL;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'payroll_run_paid', 'payroll_run', _run_id, jsonb_build_object('run_number', v_run.run_number,
          'payment_date', v_pd, 'super_due', v_due));
  RETURN jsonb_build_object('run_id', _run_id, 'run_number', v_run.run_number, 'payment_date', v_pd, 'super_due', v_due);
END $$;

-- A run's notes (the only thing that changes on a locked run, besides its status).
CREATE OR REPLACE FUNCTION public.set_payroll_run_notes(_run_id uuid, _notes text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_tenant uuid := public._payroll_caller_tenant();
BEGIN
  UPDATE public.payroll_runs SET notes = nullif(btrim(coalesce(_notes, '')), ''), updated_at = now()
   WHERE id = _run_id AND tenant_id = v_tenant;
  IF NOT FOUND THEN RAISE EXCEPTION 'payroll run not found'; END IF;
END $$;

-- ==================================================================================================================
-- 4. The locks: the run's trigger, the pay run's inputs, and the client's grants
-- ==================================================================================================================

-- tg_payroll_run_lock, as in 20260929050000, with two changes:
--   * the payment date is filled in when the run is marked paid (the day the pay is made);
--   * the refusal to approve a run that needs review names what needs it (held clock times, leave, unpriced hours),
--     not only "no SCHADS rate".
CREATE OR REPLACE FUNCTION public.tg_payroll_run_lock()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_why text;
BEGIN
  IF public._payroll_correction_active() THEN
    IF tg_op = 'DELETE' THEN RETURN old; END IF;
    RETURN new;
  END IF;
  IF tg_op = 'INSERT' THEN
    IF coalesce(new.status, 'draft') <> 'draft' THEN
      RAISE EXCEPTION 'PAYROLL_LOCKED: a payroll run is created as a draft and approved afterwards (got %)', new.status
        USING errcode = 'check_violation';
    END IF;
    RETURN new;
  END IF;
  IF tg_op = 'DELETE' THEN
    IF old.status <> 'draft' THEN
      RAISE EXCEPTION 'PAYROLL_LOCKED: payroll run % is % and cannot be deleted', old.run_number, old.status
        USING errcode = 'check_violation';
    END IF;
    RETURN old;
  END IF;
  -- UPDATE
  IF old.status = 'draft' THEN
    IF new.status IS DISTINCT FROM 'draft' THEN
      IF new.status <> 'approved' THEN
        RAISE EXCEPTION 'PAYROLL_LOCKED: a draft payroll run must be approved before it is % ', new.status
          USING errcode = 'check_violation';
      END IF;
      SELECT string_agg(DISTINCT CASE x->>'reason'
               WHEN 'no_award_rate' THEN 'worked hours with no SCHADS award rate for the worker''s classification'
               WHEN 'no_schads_level' THEN 'worked hours of a worker with no SCHADS classification'
               WHEN 'clock_times_undecided' THEN 'hours held until a manager decides their clock times'
               WHEN 'leave_no_schads_level' THEN 'leave of a worker with no SCHADS classification'
               WHEN 'leave_no_award_rate' THEN 'leave with no SCHADS award rate for the worker''s classification'
               WHEN 'leave_no_ordinary_hours' THEN 'leave of a worker with no weekly hours set'
               WHEN 'leave_held_by_other_draft' THEN 'leave days another draft run holds'
               WHEN 'leave_overlapping' THEN 'two approved leave requests on the same day'
               WHEN 'leave_dates_invalid' THEN 'a leave request that ends before it starts'
               ELSE x->>'reason' END, '; ')
        INTO v_why
        FROM public.payroll_entries pe CROSS JOIN LATERAL jsonb_array_elements(
               CASE WHEN jsonb_typeof(pe.breakdown_json->'pay_needs_review') = 'array' THEN pe.breakdown_json->'pay_needs_review' ELSE '[]'::jsonb END) x
       WHERE pe.payroll_run_id = new.id;
      IF v_why IS NOT NULL OR EXISTS (SELECT 1 FROM public.payroll_entries pe WHERE pe.payroll_run_id = new.id
                                         AND jsonb_typeof(pe.breakdown_json->'pay_needs_review') = 'array'
                                         AND jsonb_array_length(pe.breakdown_json->'pay_needs_review') > 0) THEN
        v_why := coalesce(v_why, 'items needing review');
        RAISE EXCEPTION 'PAYROLL_NEEDS_REVIEW: run % needs review before it is approved: %. Fix them and generate the run again', new.run_number, v_why
          USING errcode = 'check_violation';
      END IF;
    END IF;
    RETURN new;
  END IF;
  IF (to_jsonb(new) - array['status', 'updated_at', 'notes', 'payment_date'])
       IS DISTINCT FROM (to_jsonb(old) - array['status', 'updated_at', 'notes', 'payment_date'])
     -- the payment date is filled in as the run is marked paid, and not changed afterwards
     OR (new.payment_date IS DISTINCT FROM old.payment_date AND NOT (new.status = 'paid' AND old.status <> 'paid')) THEN
    RAISE EXCEPTION 'PAYROLL_LOCKED: payroll run % is %; its totals, period and approval are locked — a manager or admin corrects entries with correct_payroll_entry', old.run_number, old.status
      USING errcode = 'check_violation';
  END IF;
  IF public._payroll_status_rank(new.status) IS NULL OR public._payroll_status_rank(new.status) < public._payroll_status_rank(old.status) THEN
    RAISE EXCEPTION 'PAYROLL_LOCKED: payroll run % cannot move from % to %', old.run_number, old.status, new.status
      USING errcode = 'check_violation';
  END IF;
  RETURN new;
END $$;

-- The pay run's inputs that the run itself sets (a travel claim's link to a run, a cancellation item's status and
-- run) are the server's: a client cannot set or change them, nor change or delete what a run has paid. (A worker could
-- otherwise clear added_to_payroll on a claim already paid, and the next run would pay it again.) Functions that
-- run as their owner (the pay run's, the fill-shift supersede, which is SECURITY DEFINER) pass. It runs AFTER the row is written, so the
-- row-level security policies answer first (a write they refuse is refused as before); it only stops a write they let
-- through.
CREATE OR REPLACE FUNCTION public.tg_pay_run_inputs_lock()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_catalog' AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN CASE WHEN tg_op = 'DELETE' THEN old ELSE new END;
  END IF;
  IF tg_table_name = 'km_reimbursements' THEN
    IF (tg_op = 'INSERT' AND (coalesce(new.added_to_payroll, false) OR new.payroll_run_id IS NOT NULL))
       OR (tg_op = 'UPDATE' AND (new.added_to_payroll IS DISTINCT FROM old.added_to_payroll OR new.payroll_run_id IS DISTINCT FROM old.payroll_run_id
                                 OR (coalesce(old.added_to_payroll, false) AND to_jsonb(new) IS DISTINCT FROM to_jsonb(old))))
       OR (tg_op = 'DELETE' AND coalesce(old.added_to_payroll, false)) THEN
      RAISE EXCEPTION 'pay_run_inputs_locked: a travel claim''s payroll link is set by the pay run, and a claim a run has paid is not changed'
        USING errcode = '42501';
    END IF;
  ELSE
    IF (tg_op = 'INSERT' AND (new.status IS DISTINCT FROM 'pending' OR new.payroll_run_id IS NOT NULL))
       OR (tg_op = 'UPDATE' AND (new.payroll_run_id IS DISTINCT FROM old.payroll_run_id
                                 OR new.status IS DISTINCT FROM old.status
                                 OR (old.status = 'paid' AND to_jsonb(new) IS DISTINCT FROM to_jsonb(old))))
       OR (tg_op = 'DELETE' AND old.status = 'paid') THEN
      RAISE EXCEPTION 'pay_run_inputs_locked: cancellation pay is marked paid by the pay run, and what a run has paid is not changed'
        USING errcode = '42501';
    END IF;
  END IF;
  RETURN CASE WHEN tg_op = 'DELETE' THEN old ELSE new END;
END $$;
DROP TRIGGER IF EXISTS km_reimbursements_pay_run_lock ON public.km_reimbursements;
CREATE TRIGGER km_reimbursements_pay_run_lock AFTER INSERT OR UPDATE OR DELETE ON public.km_reimbursements
  FOR EACH ROW EXECUTE FUNCTION public.tg_pay_run_inputs_lock();
DROP TRIGGER IF EXISTS cancellation_pay_items_pay_run_lock ON public.cancellation_pay_items;
CREATE TRIGGER cancellation_pay_items_pay_run_lock AFTER INSERT OR UPDATE OR DELETE ON public.cancellation_pay_items
  FOR EACH ROW EXECUTE FUNCTION public.tg_pay_run_inputs_lock();

-- The approval and the payment are recorded under names only the server writes (a client cannot log them): added to
-- audit_server_only_actions() in place, as 20261224151000 did (its whole text is redefined elsewhere; a later
-- replacement must keep these). The anchor holds no line break, so a copy stored with CRLF line ends is patched the
-- same way (the text is normalised first anyway).
DO $$
DECLARE
  v_def text; v_new text; a text;
BEGIN
  FOREACH a IN ARRAY ARRAY['payroll_run_approved', 'payroll_run_paid', 'payroll_self_approved', 'payroll_second_approver_set'] LOOP
    v_def := replace(pg_get_functiondef('public.audit_server_only_actions()'::regprocedure), E'\r\n', E'\n');
    IF position('''' || a || '''' in v_def) = 0 THEN
      v_new := replace(v_def, '''claim_outside_funding_periods'',', '''claim_outside_funding_periods'', ''' || a || ''',');
      IF v_new = v_def THEN
        RAISE EXCEPTION 'audit_server_only_actions(): anchor claim_outside_funding_periods not found';
      END IF;
      EXECUTE v_new;
    END IF;
    IF NOT (a = any (public.audit_server_only_actions())) THEN
      RAISE EXCEPTION '% is not a server-only audit action', a;
    END IF;
  END LOOP;
END $$;

-- A payslip shows the date the pay was made (Fair Work Regulations reg 3.46): the run's payment date, else (older
-- runs) the day it was approved. The worker app's two payslip functions read it in place (single-line anchors, the
-- text normalised for CRLF first; each patch must land).
DO $$
DECLARE v_def text; v_new text; f text; a text; b text; c text; d text;
BEGIN
  FOR f, a, b, c, d IN SELECT * FROM (VALUES
      ('public.worker_mobile_get_work_board(text)',
       'select pr.id, pr.period_start, pr.period_end, pr.approved_at, pe.net_pay, pe.shifts',
       'select pr.id, pr.period_start, pr.period_end, pr.approved_at, pr.payment_date, pe.net_pay, pe.shifts',
       '''paid_on'', coalesce(p.approved_at::date, p.period_end)',
       '''paid_on'', coalesce(p.payment_date, p.approved_at::date, p.period_end)'),
      ('public.worker_mobile_get_payslip_detail__pre_br1(text,uuid)',
       'pr.period_start, pr.period_end, pr.approved_at',
       'pr.period_start, pr.period_end, pr.approved_at, pr.payment_date',
       '''paid_on'', r.approved_at::date)',
       '''paid_on'', coalesce(r.payment_date, r.approved_at::date))')) t LOOP
    v_def := replace(pg_get_functiondef(f::regprocedure), E'\r\n', E'\n');
    IF position(d in v_def) = 0 THEN
      IF position(a in v_def) = 0 OR position(c in v_def) = 0 THEN
        RAISE EXCEPTION '%: the payment date anchors were not found', f;
      END IF;
      v_new := replace(replace(v_def, a, b), c, d);
      EXECUTE v_new;
    END IF;
    IF position(d in replace(pg_get_functiondef(f::regprocedure), E'\r\n', E'\n')) = 0 THEN
      RAISE EXCEPTION '%: the payslip does not show the payment date', f;
    END IF;
  END LOOP;
END $$;

-- The run, its entries and its super records are written by the server only (the functions above, the discard,
-- correction and adjustment functions). The super batch still links records to a batch as the caller (the browser's
-- adapter and the Rust service): that one column stays writable.
REVOKE INSERT, UPDATE, DELETE ON public.payroll_runs, public.payroll_entries, public.super_records FROM authenticated, anon;
GRANT UPDATE (batch_id) ON public.super_records TO authenticated;
-- that column, from a client: only from no batch to a batch of the record's own organisation and run (never cleared,
-- which would let the super be batched twice, nor moved to another run's batch)
CREATE OR REPLACE FUNCTION public.tg_super_records_batch_link()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_catalog' AS $$
BEGIN
  IF current_user NOT IN ('authenticated', 'anon') OR new.batch_id IS NOT DISTINCT FROM old.batch_id THEN RETURN new; END IF;
  IF old.batch_id IS NOT NULL OR new.batch_id IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.super_batches b WHERE b.id = new.batch_id AND b.tenant_id = new.tenant_id
                      AND b.payroll_run_id = new.payroll_run_id) THEN
    RAISE EXCEPTION 'super_batch_link_invalid: a super record is linked once, to a batch of its own pay run' USING errcode = '42501';
  END IF;
  RETURN new;
END $$;
DROP TRIGGER IF EXISTS super_records_batch_link ON public.super_records;
CREATE TRIGGER super_records_batch_link AFTER UPDATE OF batch_id ON public.super_records
  FOR EACH ROW EXECUTE FUNCTION public.tg_super_records_batch_link();
-- (the corrections owed from paid runs are folded by generate only: a client calling it on a draft could add a
-- correction after the run was generated, past the second approver)
REVOKE EXECUTE ON FUNCTION public.apply_payroll_adjustments(uuid) FROM public, anon, authenticated;

DO $grants$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['public._payroll_next_run_number(uuid)', 'public._payroll_staff_admin_count(uuid)',
                           'public._payroll_requires_second_approver(uuid)', 'public.tg_tenants_guard_payroll_second_approver()',
                           'public._payroll_schedules_for(date)', 'public._payroll_income_year(date)', 'public.tg_super_records_batch_link()',
                           'public._payroll_business_day_after(uuid,date,integer)', 'public._payroll_super_due_date(uuid,date)',
                           'public._payroll_compute_digest(jsonb)', 'public._payroll_caller_tenant()',
                           'public._payroll_overlapping_runs(uuid,date,date,uuid)', 'public.tg_pay_run_inputs_lock()']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, authenticated', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY['public.preview_payroll_run(date,date,date)', 'public.generate_payroll_run(date,date,date,uuid)',
                           'public.approve_payroll_run(uuid,numeric)', 'public.mark_payroll_run_paid(uuid,date)',
                           'public.set_payroll_run_notes(uuid,text)', 'public.payroll_run_status_for_super_batch(uuid)',
                           'public.set_payroll_second_approver(boolean)', 'public.payroll_approval_policy()']
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END $grants$;

-- an auditor reads but never writes: the write block on the new table
select public._attach_auditor_write_block();
