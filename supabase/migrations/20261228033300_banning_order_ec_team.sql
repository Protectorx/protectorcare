-- Q41: a banning order in force also bars the two paths that link a worker to a client without rostering: the NDIS
-- early childhood team (set_ec_team_member, R06) and client_assignments (the Assign Workers dialog, Q26). C18
-- (20261224112800) already bars offers, rostering, starts and check-ins; this is the same rule on the remaining links,
-- per the owner's decision of 24 December 2026: "block banned workers everywhere".
--
-- WHAT (this file: the early childhood team, and the office notification).
--   set_ec_team_member refuses to add a worker with a banning order in force to a child's early childhood team, and
--   refuses to name them key worker, with the reason. Taking them off the team or clearing the key worker role stays
--   possible, as it does for an inactive employee, so the office can always remove someone.
--   record_register_check's "blocked from now" notice to managers also counts the worker's active client assignments
--   and early childhood team rows, the way it already counts rostered shifts to reassign (the client_assignments
--   guard lands in 20261228033400).
--
-- Both functions are patched in place on their live definitions (LF-normalised; production stores many functions with
-- CRLF); each replacement must apply exactly once, and a patch already applied is skipped. Nothing else in them
-- changes.

-- ── 1. set_ec_team_member: the banning order guard ─────────────────────────────────────────────────────────────────
do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      (1, 'public.set_ec_team_member(uuid,uuid,text,text,boolean)',
          '  v_emp_active boolean;',
          '  v_emp_active boolean; v_ban text;', 1),
      (2, 'public.set_ec_team_member(uuid,uuid,text,text,boolean)',
          E'  if p_discipline is not null and not (p_discipline = any (public._ec_disciplines())) then\n',
          E'  -- C18/Q41: a banning order in force bars the worker from a child''s early childhood team, as it bars\n'
          || E'  -- rostering. Adding them, or naming them key worker, is refused; taking them off the team or\n'
          || E'  -- clearing the role stays possible, as it does for an inactive employee, so the office can always\n'
          || E'  -- remove someone.\n'
          || E'  v_ban := public._banning_order_gap(p_employee_id);\n'
          || E'  if v_ban is not null and (p_discipline is not null or v_kw) then\n'
          || E'    raise exception ''ec_banning_order_in_force: this worker cannot join the child''''s early childhood team or be named key worker: % (no role may override)'', v_ban using errcode = ''22023'';\n'
          || E'  end if;\n'
          || E'  if p_discipline is not null and not (p_discipline = any (public._ec_disciplines())) then\n', 1)
    ) as t(ord, sig, old, new, want)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');
    r.old := replace(r.old, E'\r\n', E'\n');
    r.new := replace(r.new, E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    m := (length(d) - length(replace(d, r.new, ''))) / length(r.new);
    -- already applied: the new text once, and the old text only where the new text itself holds it
    continue when m = r.want and n = (length(r.new) - length(replace(r.new, r.old, ''))) / length(r.old);
    if n <> r.want then
      raise exception 'Q41: patch % of % expected % match(es), found %', r.ord, r.sig, r.want, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- ── 2. record_register_check: the notice also counts assignments and early childhood team rows ─────────────────────
do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      (1, 'public.record_register_check(text,uuid,text,date,text,date,text[],boolean,text,uuid,text,boolean)',
          'v_gap_before text; v_gap_after text; v_upcoming int := 0;',
          'v_gap_before text; v_gap_after text; v_upcoming int := 0; v_assign int := 0; v_team int := 0;', 1),
      (2, 'public.record_register_check(text,uuid,text,date,text,date,text[],boolean,text,uuid,text,boolean)',
          E'    select count(*) into v_upcoming from public.client_shifts cs\n'
          || E'     where cs.employee_id = _subject_id and cs.shift_date >= v_today and coalesce(cs.status, \'\') not in (\'cancelled\', \'completed\');\n',
          E'    select count(*) into v_upcoming from public.client_shifts cs\n'
          || E'     where cs.employee_id = _subject_id and cs.shift_date >= v_today and coalesce(cs.status, \'\') not in (\'cancelled\', \'completed\');\n'
          || E'    -- Q41: the office also reassigns their active client assignments and early childhood team rows\n'
          || E'    select count(*) into v_assign from public.client_assignments ca\n'
          || E'     where ca.employee_id = _subject_id and ca.is_active;\n'
          || E'    select count(*) into v_team from public.client_assignments ca\n'
          || E'     where ca.employee_id = _subject_id and ca.is_active and ca.discipline is not null;\n', 1),
      (3, 'public.record_register_check(text,uuid,text,date,text,date,text[],boolean,text,uuid,text,boolean)',
          E'                || case when v_upcoming > 0 then \' \' || v_upcoming || \' upcoming shift\' || case when v_upcoming = 1 then \' is\' else \'s are\' end\n'
          || E'                        || \' rostered to them: reassign \' || case when v_upcoming = 1 then \'it\' else \'them\' end || \'.\' else \'\' end,\n',
          E'                || case when v_upcoming > 0 then \' \' || v_upcoming || \' upcoming shift\' || case when v_upcoming = 1 then \' is\' else \'s are\' end\n'
          || E'                        || \' rostered to them: reassign \' || case when v_upcoming = 1 then \'it\' else \'them\' end || \'.\' else \'\' end\n'
          || E'        || case when v_assign > 0 then \' They have \' || v_assign || \' active client assignment\' || case when v_assign = 1 then \'\' else \'s\' end\n'
          || E'                || case when v_team > 0 then \' (\' || v_team || \' on a child\'\'s early childhood team)\' else \'\' end\n'
          || E'                || \': reassign \' || case when v_assign = 1 then \'it\' else \'them\' end || \'.\' else \'\' end,\n', 1)
    ) as t(ord, sig, old, new, want)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');
    r.old := replace(r.old, E'\r\n', E'\n');
    r.new := replace(r.new, E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    m := (length(d) - length(replace(d, r.new, ''))) / length(r.new);
    continue when m = r.want and n = (length(r.new) - length(replace(r.new, r.old, ''))) / length(r.old);
    if n <> r.want then
      raise exception 'Q41: patch % of % expected % match(es), found %', r.ord, r.sig, r.want, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- ── 3. self-check: both guards are in the live definitions ─────────────────────────────────────────────────────────
do $$
declare d text;
begin
  d := replace(pg_get_functiondef('public.set_ec_team_member(uuid,uuid,text,text,boolean)'::regprocedure), E'\r\n', E'\n');
  if position('ec_banning_order_in_force' in d) = 0
     or position('public._banning_order_gap(p_employee_id)' in d) = 0 then
    raise exception 'Q41: the banning order guard is missing from set_ec_team_member';
  end if;
  -- the clearing paths stay open: the guard only fires when a discipline is set or the key worker role is named
  if position('(p_discipline is not null or v_kw)' in d) = 0 then
    raise exception 'Q41: the set_ec_team_member guard no longer spares the clearing paths';
  end if;
  d := replace(pg_get_functiondef('public.record_register_check(text,uuid,text,date,text,date,text[],boolean,text,uuid,text,boolean)'::regprocedure), E'\r\n', E'\n');
  if position('into v_assign from public.client_assignments' in d) = 0
     or position('into v_team from public.client_assignments' in d) = 0 then
    raise exception 'Q41: the assignment/team counts are missing from record_register_check';
  end if;
end $$;
