-- Q76: the sleepover period edge cases Q65B's reviewer left (severity low; board task Q76).
--
-- Q65B (20261226201900) bounded a manager's record_sleepover_period_end by the shift and by the other periods on it,
-- and taught the pay run to skip an open period a closed one already covers. Four rare data states still had no
-- manager path:
--   1. two open periods with the same start on one shift (only a direct staff/owner write can make them: SEC2's guard
--      refuses a worker's overlapping insert) block each other — no end fits either, and both hold up the pay run;
--   2. a shift's times edited so a period's start is at or after the shift's end can never be closed (no end is after
--      the start and within the shift), and it holds up the run;
--   3. the overlap refusal's "end it no later than" looked only at later periods: clashing with an earlier open one,
--      or the period itself being covered, the suggested time was refused again;
--   4. a covered open period is not listed by the pay run, so real activity past the closed period's end was never
--      prompted for a correction row.
--
-- Now:
--   * void_sleepover_period (staff, not for their own worker's period, audited, with a reason) deletes an OPEN period:
--     the close-only lifecycle (20260906120000) allows a delete in a service context (auth.uid() null), and this
--     audited function is that context — the period is open, so no run has paid it or listed it as paid. Cases 1, 2
--     and 4 resolve by voiding (case 4: then log a correction period for any time past the closed one's end).
--   * record_sleepover_period_end refuses a period whose start is at or after the shift's end with what to do
--     (fix the shift's times, or void the period), and its overlap refusal says what actually blocks the end: an
--     open period from the same start (void one of the two), an earlier open one (end that first, no later than this
--     one's start — or void one), a covered start (void it; that time is already logged), or, as before, the nearest
--     later period — and that suggestion is now always one the end is accepted at.
--   * the pay run lists a covered open period for review as sleepover_period_covered (Q65B skipped it silently):
--     its real time may run past the closed one's end, and the run is not approved until a manager voids it (and logs
--     a correction period for the extra time, if there was any). tg_payroll_run_lock names it.
--
-- Patched in place (LF-normalised, each text once, skipped when applied): record_sleepover_period_end,
-- _payroll_run_compute, tg_payroll_run_lock. The _payroll_run_compute patch anchors on Q65B's sleepover review block,
-- which Q66 (20261228164400, not yet merged) does not touch, so the two migrations compose in version order.
-- 'sleepover_period_voided' is registered as a server-only audit action, as 20261226182900 does.
-- The suite sleepover_period_edges_regression.sql pins it.

-- A manager's void of an open sleepover period (audited): cases 1 (duplicate open periods), 2 (off-shift after an
-- edit) and 4 (covered) resolve this way. A closed period is immutable: corrections are new rows, and a run that has
-- worked out its time is corrected with correct_payroll_entry.
create or replace function public.void_sleepover_period(_period_id uuid, _reason text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_reason text := btrim(coalesce(_reason, '')); p public.sleepover_periods;
  v_claims text;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  if public.current_user_is_auditor() then
    raise exception 'auditor_read_only: an auditor reads attendance but never changes it' using errcode = '42501';
  end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'forbidden: only a manager, company admin or platform admin voids a sleepover period' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if length(v_reason) < 5 then
    raise exception 'attendance_fix_reason_required: say why (at least 5 characters)' using errcode = 'check_violation';
  end if;
  select * into p from public.sleepover_periods where id = _period_id and tenant_id = v_tenant for update;
  if p.id is null then raise exception 'sleepover period not found'; end if;
  if p.end_ts is not null then
    raise exception 'sleepover_period_closed: a closed period is immutable (its time is paid or skipped by a run): corrections are new rows, and a run''s entry is corrected' using errcode = 'check_violation';
  end if;
  if exists (select 1 from public.employees e
              where e.user_id = v_uid and e.id in (p.employee_id, (select s.employee_id from public.client_shifts s where s.id = p.shift_id))) then
    raise exception 'attendance_own_record: another manager fixes your own attendance' using errcode = '42501';
  end if;
  -- the close-only lifecycle allows a delete only in a service context (auth.uid() null); this audited void is that
  -- context. The claims are restored so the audit row below still names the manager.
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', '', true);
  delete from public.sleepover_periods where id = _period_id;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, v_uid, 'sleepover_period_voided', 'sleepover_period', _period_id, to_jsonb(p),
          jsonb_build_object('reason', v_reason));
  return jsonb_build_object('id', _period_id, 'action', 'void');
end $$;
revoke all on function public.void_sleepover_period(uuid, text) from public, anon;
grant execute on function public.void_sleepover_period(uuid, text) to authenticated;

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      -- 1. a period whose start is at or after the shift's end (the shift's times were edited): no end fits; say so
      (1, 'public.record_sleepover_period_end(uuid,timestamptz,text)',
$o1$  v_end := least(_end_ts, v_hi);
  if _end_ts is null or v_end <= p.start_ts or _end_ts > now() then
$o1$,
$n1$  -- Q76: the shift's times may have been edited since, leaving the period's start at or after the shift's end:
  -- no end can put it right; a manager fixes the shift's times, or voids the period (void_sleepover_period)
  if v_hi <= p.start_ts then
    raise exception 'sleepover_period_off_shift: the shift now ends at %, at or before this period''s start (%): fix the shift''s times, or void the period', v_hi, p.start_ts
      using errcode = 'check_violation';
  end if;
  v_end := least(_end_ts, v_hi);
  if _end_ts is null or v_end <= p.start_ts or _end_ts > now() then
$n1$),
      -- 2. the overlap refusal says what blocks the end, and only suggests an end that is accepted
      (2, 'public.record_sleepover_period_end(uuid,timestamptz,text)',
$o2$  -- nor over another period on the shift, open or closed, whoever logged it (SEC2's rule, under its lock): no time is
  -- paid twice
  v_closed := p;
  v_closed.end_ts := v_end;
  if public._sleepover_period_overlaps(v_closed) then
    raise exception 'sleepover_period_overlaps: this active time overlaps another period on the shift (or one still open)%',
      coalesce(': end it no later than ' || to_char((select min(q.start_ts) from public.sleepover_periods q
                 where q.id <> p.id and q.shift_id is not distinct from p.shift_id and q.coverage_shift_id is not distinct from p.coverage_shift_id
                   and q.start_ts > p.start_ts) at time zone public.tenant_tz(p.tenant_id), 'DD Mon HH24:MI'), '')
      using errcode = 'check_violation';
  end if;
$o2$,
$n2$  -- nor over another period on the shift, open or closed, whoever logged it (SEC2's rule, under its lock): no time is
  -- paid twice. Q76: the refusal says what blocks it — two open from the same start block each other (no end fits
  -- either), an earlier open one blocks any end (end it first, no later than this one's start), a start inside a
  -- closed one is already logged (void it) — and only a later period bounds the end, with a bound the end is
  -- accepted at
  v_closed := p;
  v_closed.end_ts := v_end;
  if public._sleepover_period_overlaps(v_closed) then
    if exists (select 1 from public.sleepover_periods q
               where q.id <> p.id and q.shift_id is not distinct from p.shift_id
                 and q.coverage_shift_id is not distinct from p.coverage_shift_id
                 and q.end_ts is null and q.start_ts = p.start_ts) then
      raise exception 'sleepover_period_overlaps: another open period on the shift starts at the same time: the two block each other (no end fits either); void one of them (void_sleepover_period)'
        using errcode = 'check_violation';
    elsif exists (select 1 from public.sleepover_periods q
               where q.id <> p.id and q.shift_id is not distinct from p.shift_id
                 and q.coverage_shift_id is not distinct from p.coverage_shift_id
                 and q.end_ts is null and q.start_ts < p.start_ts) then
      raise exception 'sleepover_period_overlaps: another period on the shift is still open from %, before this one''s start: end that one first, no later than this one''s start, or void one of the two (void_sleepover_period)',
        (select min(q.start_ts) from public.sleepover_periods q
          where q.id <> p.id and q.shift_id is not distinct from p.shift_id
            and q.coverage_shift_id is not distinct from p.coverage_shift_id
            and q.end_ts is null and q.start_ts < p.start_ts) at time zone public.tenant_tz(p.tenant_id)
        using errcode = 'check_violation';
    elsif public._sleepover_period_covered(p) then
      raise exception 'sleepover_period_overlaps: this period''s start lies inside a closed period on the shift, so that time is already logged: void it (void_sleepover_period), and log a correction period for any time past the closed one''s end'
        using errcode = 'check_violation';
    else
      raise exception 'sleepover_period_overlaps: this active time overlaps another period on the shift (or one still open)%',
        coalesce(': end it no later than ' || to_char((select min(q.start_ts) from public.sleepover_periods q
                   where q.id <> p.id and q.shift_id is not distinct from p.shift_id and q.coverage_shift_id is not distinct from p.coverage_shift_id
                     and q.start_ts > p.start_ts) at time zone public.tenant_tz(p.tenant_id), 'DD Mon HH24:MI'), '')
        using errcode = 'check_violation';
    end if;
  end if;
$n2$),
      -- 3. the pay run lists a covered open period for review (Q65B skipped it silently), naming it
      (3, 'public._payroll_run_compute(uuid,date,date,jsonb)',
$o3$      -- c2. an active period of the night with no end (Q65): its time is not known, so the night is listed for review
      -- (the rest of the night is still worked out, as before; the run is not approved until the period has its end)
      IF r.sleepover AND r.shift_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.sleepover_periods sp
           WHERE sp.tenant_id = _tenant AND sp.shift_id = r.shift_id AND sp.end_ts IS NULL
             AND NOT public._sleepover_period_covered(sp)) THEN
        v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'),
          'hours', v_hours, 'reason', 'sleepover_period_open', 'shift_id', r.shift_id,
          'sleepover_period_id', (SELECT sp.id FROM public.sleepover_periods sp
                                   WHERE sp.tenant_id = _tenant AND sp.shift_id = r.shift_id AND sp.end_ts IS NULL
                                     AND NOT public._sleepover_period_covered(sp)
                                   ORDER BY sp.start_ts, sp.id LIMIT 1)));
      END IF;
$o3$,
$n3$      -- c2. an active period of the night with no end (Q65): its time is not known, so the night is listed for review
      -- (the rest of the night is still worked out, as before; the run is not approved until the period has its end).
      -- Q76: one whose start a closed period already covers is listed too, as sleepover_period_covered: its real time
      -- may run past the closed one's end, and only a manager can say — void it, or void it and log a correction row
      IF r.sleepover AND r.shift_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.sleepover_periods sp
           WHERE sp.tenant_id = _tenant AND sp.shift_id = r.shift_id AND sp.end_ts IS NULL) THEN
        IF EXISTS (SELECT 1 FROM public.sleepover_periods sp
                    WHERE sp.tenant_id = _tenant AND sp.shift_id = r.shift_id AND sp.end_ts IS NULL
                      AND NOT public._sleepover_period_covered(sp)) THEN
          v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'),
            'hours', v_hours, 'reason', 'sleepover_period_open', 'shift_id', r.shift_id,
            'sleepover_period_id', (SELECT sp.id FROM public.sleepover_periods sp
                                     WHERE sp.tenant_id = _tenant AND sp.shift_id = r.shift_id AND sp.end_ts IS NULL
                                       AND NOT public._sleepover_period_covered(sp)
                                     ORDER BY sp.start_ts, sp.id LIMIT 1)));
        ELSE
          v_review := v_review || jsonb_build_array(jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'),
            'hours', v_hours, 'reason', 'sleepover_period_covered', 'shift_id', r.shift_id,
            'sleepover_period_id', (SELECT sp.id FROM public.sleepover_periods sp
                                     WHERE sp.tenant_id = _tenant AND sp.shift_id = r.shift_id AND sp.end_ts IS NULL
                                     ORDER BY sp.start_ts, sp.id LIMIT 1)));
        END IF;
      END IF;
$n3$),
      -- 4. the approval refusal names a covered period and what to do
      (4, 'public.tg_payroll_run_lock()',
$o4$               WHEN 'sleepover_period_open' THEN 'a sleepover active period with no end recorded'
$o4$,
$n4$               WHEN 'sleepover_period_open' THEN 'a sleepover active period with no end recorded'
               WHEN 'sleepover_period_covered' THEN 'a sleepover active period whose start a closed one already covers: void it, or void it and log a correction period for any time past the closed one''s end'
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
      raise exception 'Q76: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- 'sleepover_period_voided' is the server's: a client cannot write one (appended by anchor, as 20261226182900 does).
DO $$
DECLARE v_def text; v_new text; a text;
BEGIN
  FOREACH a IN ARRAY ARRAY['sleepover_period_voided'] LOOP
    v_def := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
    IF position(quote_literal(a) in v_def) = 0 THEN
      v_new := replace(v_def, '''claim_outside_funding_periods'',', '''claim_outside_funding_periods'', ' || quote_literal(a) || ',');
      IF v_new = v_def THEN RAISE EXCEPTION 'audit_server_only_actions(): anchor claim_outside_funding_periods not found'; END IF;
      EXECUTE v_new;
    END IF;
    IF NOT (a = any (public.audit_server_only_actions())) THEN RAISE EXCEPTION '% is not a server-only audit action', a; END IF;
  END LOOP;
END $$;

-- the patches are in
do $$
declare d text;
begin
  d := replace(pg_get_functiondef('public.record_sleepover_period_end(uuid,timestamptz,text)'::regprocedure), E'\r\n', E'\n');
  if position('sleepover_period_off_shift' in d) = 0
     or position('void one of them' in d) = 0
     or position('end that one first, no later than this one''''s start' in d) = 0
     or position('void it (void_sleepover_period), and log a correction period' in d) = 0 then
    raise exception 'Q76: record_sleepover_period_end does not carry the edge-case refusals';
  end if;
  d := replace(pg_get_functiondef('public._payroll_run_compute(uuid,date,date,jsonb)'::regprocedure), E'\r\n', E'\n');
  if position('sleepover_period_covered' in d) = 0 or position('''sleepover_period_open''' in d) = 0 then
    raise exception 'Q76: _payroll_run_compute does not carry the covered-period review item';
  end if;
  d := replace(pg_get_functiondef('public.tg_payroll_run_lock()'::regprocedure), E'\r\n', E'\n');
  if position('WHEN ''sleepover_period_covered''' in d) = 0 then
    raise exception 'Q76: tg_payroll_run_lock does not name the covered-period review item';
  end if;
  if not (select has_function_privilege('authenticated', 'public.void_sleepover_period(uuid, text)', 'execute')) then
    raise exception 'Q76: void_sleepover_period is not granted to authenticated';
  end if;
end $$;
