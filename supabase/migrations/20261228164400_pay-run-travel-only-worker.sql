-- Q66: a worker whose only money a period owes is a travel claim now appears in the run, so the travel is paid.
--
-- _payroll_run_compute (20261225152700/20261225195500, SEC7) gives an entry only to a worker with attendance, paid
-- leave or pending cancellation pay in the period, and Q52's _payroll_with_travel (20261226151900) adds travel only
-- onto those entries. So a worker whose only payable item was a travel claim appeared in no preview and no run: the
-- claim stayed unpaid forever. That is a worker whose shift fell in an earlier, already-paid period and who filed the
-- claim late, or one who has left.
--
-- Now the computed run's worker list also takes in the workers whose travel claims the run works out (every claim not
-- yet paid, or held by a draft of this same period, as _payroll_travel_claims already lists them — and only claims
-- with an amount: a zero claim creates no entry and is not marked paid):
--   - such a worker gets an entry with no hours and no gross; Q52's _payroll_with_travel then does what it does for
--     every entry, so travel is the entry's net, untaxed and not supered (the entry's PAYG and super amounts are 0,
--     and generate's super record for it is a zero row);
--   - the claim is marked with the run, the digest covers the entry (its km_travel and km_claim_ids), and approval
--     works the run out again with the claims the run holds, as Q52 made it do for the other workers;
--   - a run with only travel entries no longer raises 'Nothing payable this period' (that raise needs a period with
--     nothing at all: no attendance, no paid leave, no cancellation pay, and no claims);
--   - a casual whose only other item is unpaid leave still gets no pay for the leave, but now gets an entry so the
--     travel is paid (their leave stays listed in leave_not_paid, as before).
--
-- The approval passes opts.travel_run (its run id), which narrows the travel-only worker list to the claims that run
-- holds. Preview and generate list every unpaid claim (whatever its date), as Q52 documented; the approval must not:
-- a claim filed after the run was generated is the next run's, and listing it would add a worker the saved digest has
-- no entry for, failing the approval as stale. With the narrowing, the approval-time worker list can only shrink to
-- workers already in the digest, never grow.
--
-- Inactive and left workers: still paid, not listed for a manager. That is how the pay run treats them everywhere
-- else: the worker list has no is_active filter, so an inactive worker's attendance, leave and cancellation pay are
-- paid exactly as an active worker's, and withholding/super are worked out the same. A travel claim owes the same
-- money whoever the worker's status is; leaving it for a manager decision would strand the claim the same way.
--
-- Patched in place on the live definitions (LF-normalised first: production stores many function bodies with CRLF;
-- each anchor must occur exactly once, a patch already applied is skipped): _payroll_run_compute, and
-- approve_payroll_run (20261226151900) to pass opts.travel_run. preview_payroll_run and generate_payroll_run are
-- unchanged and keep Q52's listing of every unpaid claim.
--
-- A draft generated before this migration whose organisation has travel-only claims no longer matches its digest
-- (the recomputed run has entries the saved one lacks): approving it says to generate it again, and that run then
-- pays the travel. Pre-check of such drafts (and of Q52's pre-migration drafts):
--   select r.tenant_id, r.run_number from payroll_runs r
--    where r.status = 'draft' and exists (select 1 from km_reimbursements k where k.payroll_run_id = r.id);
--
-- The suite pay_run_travel_only_regression.sql pins it (including the approval-time narrowing and the zero-amount
-- claim), and Q52's suite is updated where it pinned the old behaviour (a worker with a claim and nothing else
-- payable got no entry).

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      -- 1. holding variables for that list and the run it is narrowed to
      (1, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o1$  v_bj jsonb; v_entry jsonb; v_entries jsonb := '[]'::jsonb;
$o1$,
$n1$  v_bj jsonb; v_entry jsonb; v_entries jsonb := '[]'::jsonb;
  v_travel_emp jsonb := '[]'::jsonb; v_travel_run uuid;
$n1$),
      -- 2. the workers whose claims the run works out (with an amount; opts.travel_run narrows, at approval)
      (2, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o2$  -- 3.5 and 3.6: the workers, in the order they first appear; then those on leave only, then those owed cancellation pay
  -- only; less those paid by their subcontractor. Their classification: a confirmed mapping, else the employee record.
  FOR w IN
$o2$,
$n2$  -- Q66: the workers whose travel claims this run works out (those with an amount: every claim not yet paid, or
  -- held by a draft of this same period, as _payroll_travel_claims lists them). opts.travel_run narrows the list to
  -- one run's claims: the approval works the run out again, and a claim filed after the run was generated must not add
  -- a worker the saved digest has no entry for (that claim is the next run's).
  v_travel_run := CASE WHEN v_opts ? 'travel_run' THEN nullif(v_opts->>'travel_run', '')::uuid END;
  SELECT coalesce(jsonb_agg(employee_id), '[]'::jsonb) INTO v_travel_emp
    FROM public._payroll_travel_claims(_tenant, _period_start, _period_end, v_travel_run) t
   WHERE t.total_amount > 0;

  -- 3.5 and 3.6: the workers, in the order they first appear; then those on leave only, then those owed cancellation pay
  -- only; then those owed travel only; less those paid by their subcontractor. Their classification: a confirmed
  -- mapping, else the employee record.
  FOR w IN
$n2$),
      -- 3. the worker list takes in those owed travel only (after attendance, leave and cancellation)
      (3, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o3$    ), who AS (
      SELECT employee_id, 0 AS grp, ord::numeric AS o, NULL::date AS d FROM att
      UNION ALL SELECT employee_id, 1, NULL, first_day FROM lv WHERE employee_id NOT IN (SELECT employee_id FROM att)
      UNION ALL SELECT employee_id, 2, NULL, first_day FROM cx
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
    )
$o3$,
$n3$    ), tv AS (
      -- Q66: workers owed travel only (the claims a run works out, with an amount; opts.travel_run narrows it, at approval)
      SELECT t.employee_id
        FROM public._payroll_travel_claims(_tenant, _period_start, _period_end, v_travel_run) t
       WHERE t.total_amount > 0
       GROUP BY 1
    ), who AS (
      SELECT employee_id, 0 AS grp, ord::numeric AS o, NULL::date AS d FROM att
      UNION ALL SELECT employee_id, 1, NULL, first_day FROM lv WHERE employee_id NOT IN (SELECT employee_id FROM att)
      UNION ALL SELECT employee_id, 2, NULL, first_day FROM cx
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
      UNION ALL SELECT employee_id, 3, NULL, NULL FROM tv
       WHERE employee_id NOT IN (SELECT employee_id FROM att) AND employee_id NOT IN (SELECT employee_id FROM lv)
         AND employee_id NOT IN (SELECT employee_id FROM cx)
    )
$n3$),
      -- 4. a casual with nothing but leave still skips an entry, but not when the run works out their travel
      (4, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o4$    -- a casual with nothing but leave this period: no entry (no $0 payslip); the leave is listed on the run instead
    IF w.grp = 1 AND w.emp_type = 'casual' AND NOT w.owed_cancellation THEN
$o4$,
$n4$    -- a casual with nothing but leave this period: no entry (no $0 payslip); the leave is listed on the run instead.
    -- Q66: but one whose travel the run works out gets an entry, so the travel is paid
    IF w.grp = 1 AND w.emp_type = 'casual' AND NOT w.owed_cancellation AND NOT (v_travel_emp ? w.id::text) THEN
$n4$),
      -- 5. the approval works the run out again narrowed to the claims this run holds
      (5, 'public.approve_payroll_run(uuid,numeric)',
$o5$  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, v_run.period_start, v_run.period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', v_run.payment_date))), v_tenant, v_run.period_start, v_run.period_end, _run_id);
$o5$,
$n5$  -- Q66: worked out again for this run only: travel_run narrows the run's travel-only workers to the claims this
  -- run holds, so a claim filed after the run was generated (for a worker the run pays nothing else) is left for the
  -- next run instead of failing the approval as a worker the digest has no entry for
  v_c := public._payroll_with_travel(public._payroll_run_compute(v_tenant, v_run.period_start, v_run.period_end,
           jsonb_strip_nulls(jsonb_build_object('payment_date', v_run.payment_date, 'travel_run', _run_id))),
           v_tenant, v_run.period_start, v_run.period_end, _run_id);
$n5$)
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
      raise exception 'Q66: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- The patches are in: the compute narrows its travel-only workers to one run's claims when opts.travel_run is set,
-- filters zero-amount claims out of that list, and the approval passes its run id.
do $$
declare d text;
begin
  d := replace(pg_get_functiondef('public._payroll_run_compute(uuid,date,date,jsonb)'::regprocedure), E'\r\n', E'\n');
  if position('v_travel_run' in d) = 0
     or position('WHERE t.total_amount > 0' in d) = 0
     or position('UNION ALL SELECT employee_id, 3, NULL, NULL FROM tv' in d) = 0 then
    raise exception 'Q66: _payroll_run_compute does not carry the travel-only worker changes';
  end if;
  d := replace(pg_get_functiondef('public.approve_payroll_run(uuid,numeric)'::regprocedure), E'\r\n', E'\n');
  if position('''travel_run'', _run_id' in d) = 0 then
    raise exception 'Q66: approve_payroll_run does not narrow the recompute to the run';
  end if;
end $$;
