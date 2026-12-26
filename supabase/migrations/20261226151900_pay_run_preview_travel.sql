-- The pay-run preview, its digest and the approval include the travel claims the run pays (board task Q52).
--
-- generate_payroll_run (20261225195500_server_pay_run_writes, SEC7 part d) adds every travel claim not yet paid
-- (km_reimbursements.total_amount, untaxed, not supered) to the worker's net. But the run was worked out without them:
-- preview_payroll_run showed a net without travel, and the digest saved with the run (md5 of each worker's computed
-- entry), which approval checks against the run worked out again, did not cover them. A manager reviewed one net and
-- the run paid another.
--
-- Now the travel is part of the run as worked out, by one helper the three functions share:
--   - _payroll_travel_claims: the claims a run pays. Worked out now: every claim not yet paid (whatever its date, as
--     before), and those a draft of the same period holds (generating again replaces that draft, which releases
--     them). For a saved run: the claims it holds.
--   - _payroll_with_travel: the computed run with each worker's claims added to their net, as generate paid them; the
--     entry names the amount (km_travel) and the claims (km_claim_ids), so the digest covers them. Only a worker the
--     run pays (attendance, leave or cancellation pay in the period) is given travel; another worker's claim waits for
--     a run that pays them, as before.
--   - preview_payroll_run lists each worker's travel in the entry and its net, and the totals' net includes it.
--   - generate_payroll_run saves the entries with that net and marks exactly the claims it worked out (the unpaid ones
--     are held while it runs; one recorded meanwhile is left for the next run), so the run pays what the preview
--     showed for the same inputs. What it stores for an entry is what it stored before.
--   - approve_payroll_run works the run out again with the claims it holds: the digest covers them. A claim recorded
--     after the run was generated is not in it and does not hold up the approval; the next run pays it.
--
-- A draft generated before this migration whose workers have travel no longer matches its digest: approving it says
-- to generate it again (that run then pays the same). Pre-check of such drafts:
--   select r.tenant_id, r.run_number from payroll_runs r
--    where r.status = 'draft' and exists (select 1 from km_reimbursements k where k.payroll_run_id = r.id);

-- ── the claims a run pays ───────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._payroll_travel_claims(_tenant uuid, _period_start date, _period_end date, _run uuid DEFAULT NULL)
RETURNS TABLE (id uuid, employee_id uuid, total_amount numeric)
LANGUAGE sql STABLE SET search_path TO 'public', 'pg_catalog' AS $$
  SELECT k.id, k.employee_id, k.total_amount
    FROM public.km_reimbursements k
   WHERE k.tenant_id = _tenant
     AND CASE WHEN _run IS NOT NULL THEN k.payroll_run_id = _run
              ELSE k.added_to_payroll = false
                   OR k.payroll_run_id IN (SELECT pr.id FROM public.payroll_runs pr
                                            WHERE pr.tenant_id = _tenant AND pr.status = 'draft'
                                              AND pr.period_start = _period_start AND pr.period_end = _period_end) END
$$;

-- ── the computed run with each worker's travel in their net ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._payroll_with_travel(_c jsonb, _tenant uuid, _period_start date, _period_end date, _run uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE
  e jsonb; v_entries jsonb := '[]'::jsonb; v_n int; v_sum numeric; v_ids jsonb; v_km numeric; v_total numeric := 0;
BEGIN
  IF _c IS NULL OR jsonb_typeof(_c->'entries') IS DISTINCT FROM 'array' THEN
    RETURN _c;
  END IF;
  FOR e IN SELECT x.v FROM jsonb_array_elements(_c->'entries') WITH ORDINALITY x(v, ord) ORDER BY x.ord LOOP
    SELECT count(*), coalesce(sum(t.total_amount), 0), coalesce(jsonb_agg(t.id ORDER BY t.id), '[]'::jsonb)
      INTO v_n, v_sum, v_ids
      FROM public._payroll_travel_claims(_tenant, _period_start, _period_end, _run) t
     WHERE t.employee_id = (e->>'employee_id')::uuid;
    IF v_n > 0 THEN
      -- as generate added them: the claims' sum to the net, when there is something to pay
      v_km := CASE WHEN v_sum > 0 THEN round(v_sum, 2) ELSE 0 END;
      e := e || jsonb_build_object('km_travel', v_km, 'km_claim_ids', v_ids);
      IF v_km > 0 THEN
        e := e || jsonb_build_object('net_pay', round((e->>'net_pay')::numeric + v_sum, 2),
                                     'breakdown_json', coalesce(e->'breakdown_json', '{}'::jsonb)
                                       || jsonb_build_object('reimbursements', jsonb_build_object('km_travel', v_km)));
        v_total := v_total + v_km;
      END IF;
    END IF;
    v_entries := v_entries || jsonb_build_array(e);
  END LOOP;
  RETURN _c || jsonb_build_object('entries', v_entries,
    'totals', coalesce(_c->'totals', '{}'::jsonb)
              || jsonb_build_object('net', coalesce((_c->'totals'->>'net')::numeric, 0) + v_total, 'km_travel', v_total));
END $$;

REVOKE ALL ON FUNCTION public._payroll_travel_claims(uuid, date, date, uuid) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public._payroll_with_travel(jsonb, uuid, date, date, uuid) FROM public, anon, authenticated;

-- ── the preview: the run worked out, travel included ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.preview_payroll_run(_period_start date, _period_end date, _payment_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_tenant uuid := public._payroll_caller_tenant(); v_out jsonb;
BEGIN
  v_out := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
             jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);
  RETURN v_out || jsonb_build_object('overlapping_runs', coalesce((SELECT jsonb_agg(to_jsonb(o)) FROM
           public._payroll_overlapping_runs(v_tenant, _period_start, _period_end, NULL) o), '[]'::jsonb));
END $$;

-- ── generate: the entries' net already holds the travel; it marks exactly the claims it worked out ─────────────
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

  -- the travel claims not yet paid are held until the run is saved, so the ones it works out are the ones it pays (a
  -- claim recorded meanwhile is left for the next run)
  PERFORM 1 FROM public.km_reimbursements WHERE tenant_id = v_tenant AND added_to_payroll = false FOR UPDATE;
  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, _period_start, _period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', _payment_date))), v_tenant, _period_start, _period_end, NULL);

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
    -- the travel claims the run worked out for this worker, already in the entry's net (not taxed, not supered): the
    -- same ones the preview lists (Q52)
    IF jsonb_array_length(coalesce(v_e->'km_claim_ids', '[]'::jsonb)) > 0 THEN
      WITH k AS (
        UPDATE public.km_reimbursements SET added_to_payroll = true, payroll_run_id = v_run
         WHERE tenant_id = v_tenant AND employee_id = (v_e->>'employee_id')::uuid AND added_to_payroll = false
           AND id IN (SELECT (x #>> '{}')::uuid FROM jsonb_array_elements(v_e->'km_claim_ids') x)
        RETURNING total_amount)
      SELECT count(*), coalesce(sum(total_amount), 0) INTO v_n, v_km FROM k;
      IF v_n <> jsonb_array_length(v_e->'km_claim_ids')
         OR (CASE WHEN v_km > 0 THEN round(v_km, 2) ELSE 0 END) IS DISTINCT FROM (v_e->>'km_travel')::numeric THEN
        RAISE EXCEPTION 'payroll_run_changed: a travel claim changed while run % was being generated: generate it again', v_number
          USING errcode = 'check_violation';
      END IF;
      v_km_total := v_km_total + (v_e->>'km_travel')::numeric;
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

-- ── approve: the run worked out again with the travel it holds ───────────────────────────────────────────────────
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
  -- worked out again: attendance, leave, rates, cancellations, its travel claims or an earlier run may have changed
  -- since it was generated
  SELECT d.digest INTO v_saved FROM public.payroll_run_digests d WHERE d.payroll_run_id = _run_id;
  IF v_saved IS NULL THEN
    RAISE EXCEPTION 'payroll_run_stale: run % was not generated by the server: generate it again before approving', v_run.run_number
      USING errcode = 'check_violation';
  END IF;
  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, v_run.period_start, v_run.period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', v_run.payment_date))), v_tenant, v_run.period_start, v_run.period_end, _run_id);
  v_digest := public._payroll_compute_digest(v_c);
  IF v_digest IS DISTINCT FROM v_saved THEN
    SELECT string_agg(coalesce(e.full_name, 'a worker'), ', ' ORDER BY e.full_name) INTO v_changed
      FROM (SELECT key FROM jsonb_each_text(v_digest) d WHERE v_saved->>d.key IS DISTINCT FROM d.value
            UNION SELECT key FROM jsonb_each_text(v_saved) d WHERE NOT v_digest ? d.key) k
      LEFT JOIN public.employees e ON e.id = k.key::uuid;
    RAISE EXCEPTION 'payroll_run_stale: run % no longer matches its attendance, leave, rates, cancellations or travel claims (%): generate it again before approving',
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
