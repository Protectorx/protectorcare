-- Q66: a worker whose only money a period owes is a travel claim now appears in the run, so the travel is paid.
--
-- _payroll_run_compute (20261225152700/20261225195500, SEC7) gives an entry only to a worker with attendance, paid
-- leave or pending cancellation pay in the period, and Q52's _payroll_with_travel (20261226151900) adds travel only
-- onto those entries. So a worker whose only payable item was a travel claim appeared in no preview and no run: the
-- claim stayed unpaid forever. That is a worker whose shift fell in an earlier, already-paid period and who filed the
-- claim late, or one who has left.
--
-- Now the computed run's worker list also takes in the workers whose travel claims the run works out (every claim not
-- yet paid, or held by a draft of this same period, as _payroll_travel_claims already lists them):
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
-- Inactive and left workers: still paid, not listed for a manager. That is how the pay run treats them everywhere
-- else: the worker list has no is_active filter, so an inactive worker's attendance, leave and cancellation pay are
-- paid exactly as an active worker's, and withholding/super are worked out the same. A travel claim owes the same
-- money whoever the worker's status is; leaving it for a manager decision would strand the claim the same way.
--
-- Patched in place on the live definition (LF-normalised first: production stores many function bodies with CRLF;
-- each anchor must occur exactly once, a patch already applied is skipped). preview_payroll_run, generate_payroll_run
-- and approve_payroll_run all call this one function, so all three paths pick the fix up at once; Q52's helpers
-- (_payroll_travel_claims, _payroll_with_travel) are unchanged.
--
-- A draft generated before this migration whose organisation has travel-only claims no longer matches its digest
-- (the recomputed run has entries the saved one lacks): approving it says to generate it again, and that run then
-- pays the travel. Pre-check of such drafts (and of Q52's pre-migration drafts):
--   select r.tenant_id, r.run_number from payroll_runs r
--    where r.status = 'draft' and exists (select 1 from km_reimbursements k where k.payroll_run_id = r.id);
--
-- The suite pay_run_travel_only_regression.sql pins it, and Q52's suite is updated where it pinned the old behaviour
-- (a worker with a claim and nothing else payable got no entry).

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      -- 1. a holding variable for that list
      (1, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o1$  v_bj jsonb; v_entry jsonb; v_entries jsonb := '[]'::jsonb;
$o1$,
$n1$  v_bj jsonb; v_entry jsonb; v_entries jsonb := '[]'::jsonb;
  v_travel_emp jsonb := '[]'::jsonb;
$n1$),
      -- 2. the workers whose claims the run works out
      (2, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o2$  -- 3.5 and 3.6: the workers, in the order they first appear; then those on leave only, then those owed cancellation pay
  -- only; less those paid by their subcontractor. Their classification: a confirmed mapping, else the employee record.
  FOR w IN
$o2$,
$n2$  -- Q66: the workers whose travel claims this run works out (every claim not yet paid, or held by a draft of this same
  -- period, as _payroll_travel_claims lists them). A worker whose only money this period is such a claim still gets an
  -- entry: left out, they were in no run at all and the travel was never paid.
  SELECT coalesce(jsonb_agg(employee_id), '[]'::jsonb) INTO v_travel_emp
    FROM public._payroll_travel_claims(_tenant, _period_start, _period_end, NULL);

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
      -- Q66: workers owed travel only (the claims a run pays)
      SELECT t.employee_id
        FROM public._payroll_travel_claims(_tenant, _period_start, _period_end, NULL) t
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
$n4$)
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

-- The patches are in: the function lists the travel-only workers and gates the casual skip on them.
do $$
declare d text;
begin
  d := replace(pg_get_functiondef('public._payroll_run_compute(uuid,date,date,jsonb)'::regprocedure), E'\r\n', E'\n');
  if (length(d) - length(replace(d, 'v_travel_emp', ''))) / length('v_travel_emp') < 3
     or position('_payroll_travel_claims(_tenant, _period_start, _period_end, NULL) t' in d) = 0
     or position('UNION ALL SELECT employee_id, 3, NULL, NULL FROM tv' in d) = 0 then
    raise exception 'Q66: _payroll_run_compute does not carry the travel-only worker changes';
  end if;
end $$;
