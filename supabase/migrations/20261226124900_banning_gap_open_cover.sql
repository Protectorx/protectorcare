-- Q35D: the last link of Q35 (20261226034800), Q35B (20261226045400) and Q35C (20261226060100), from Q35C's final
-- review; it lands with all three. The owner chose this fix (2026-12-26).
--
-- The attendance rule (tg_attendance_banning_order). The days a record covers run from its own day (the later of its
-- shift's day and its check-in's day where the organisation is) to its check-out's day, or, while it is open, from its
-- own day through today. A check-out of an open record that leaves its check-in alone and is not in the future always
-- goes through. An insert, a reopen, or a change of worker or shift is refused if the worker is barred on any day the
-- record covers or, while it is open, today. A correction or extension is refused if it adds to the days the record
-- covers any day on which the worker is barred; removing barred days, or keeping the same days, is allowed.
--   Q35C took an open record to cover its own day only, so one entered with an old check-in was never judged on the
--   days since; once checked out (which always goes through) it covered them, and a correction could then move it onto
--   one of them. Now those days are judged when such a record is entered, reopened or moved back.
-- tg_shift_start_banning_order: a re-dated shift is judged for every worker with attendance on it, not only its rostered
--   worker (Q35C judged the rostered worker only): refused if that worker is barred on the new day, or if the move adds
--   to the days their record covers a day on which they are barred. The rostered worker is judged as before: on the new
--   day once the shift is started or delivered, by the screening gate while it is a booking; pending offers expire on any
--   re-date (tg_client_shift_expire_offers).
--
-- Two helpers (not SECURITY DEFINER, service_role only) state the rule once for both triggers. Patched in place on the
-- live definitions as Q35, Q35B and Q35C are (LF-normalised, exactly once, skipped when applied).

-- The days an attendance record covers: from its own day (the later of its shift's day and its check-in's day where the
-- organisation is) to its check-out's day, or, while it is open, through today. A record not yet checked in counts as
-- checked in now.
create or replace function public._attendance_covered_days(_shift_day date, _check_in timestamptz, _check_out timestamptz,
                                                           _tenant uuid, out first_day date, out last_day date)
language sql stable set search_path to 'public', 'pg_catalog' as $$
  select d.f, greatest(d.f, (coalesce(_check_out, now()) at time zone public.tenant_tz(_tenant))::date)
    from (select greatest(_shift_day, (coalesce(_check_in, now()) at time zone public.tenant_tz(_tenant))::date) as f) d;
$$;
revoke all on function public._attendance_covered_days(date, timestamptz, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public._attendance_covered_days(date, timestamptz, timestamptz, uuid) to service_role;

-- A day on which a banning order covers the worker that a change of a record's days, from _old_first.._old_last to
-- _first.._last, adds (null if it adds none): the latest such day before the old first day, else after the old last day.
create or replace function public._banning_order_added_barred_day(_employee uuid, _first date, _last date,
                                                                  _old_first date, _old_last date)
returns date
language sql stable set search_path to 'public', 'pg_catalog' as $$
  select coalesce(
    case when _first < _old_first
         then public._banning_order_last_barred_day(_employee, _first, least(_last, _old_first - 1)) end,
    case when _last > _old_last
         then public._banning_order_last_barred_day(_employee, greatest(_first, _old_last + 1), _last) end);
$$;
revoke all on function public._banning_order_added_barred_day(uuid, date, date, date, date) from public, anon, authenticated;
grant execute on function public._banning_order_added_barred_day(uuid, date, date, date, date) to service_role;

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      (1, 'public.tg_attendance_banning_order()',
          E'  if new.employee_id is null then return new; end if;\n  -- The days a record covers run from its own day (the later of its shift''s day and its check-in''s day where the\n  -- organisation is) to its check-out''s day, or are just its own day while it is open. A check-out of an open record\n  -- that leaves its check-in alone and is not in the future always goes through. An insert, a reopen, or a change of\n  -- worker or shift is refused if the worker is barred on any day the record covers or, while it is open, today. A\n  -- correction or extension is refused if it adds to the days the record covers any day on which the worker is barred\n  -- (Q35C).\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  v_day := greatest(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);\n  v_end := case when new.check_out is null then v_day\n                else greatest(v_day, (new.check_out at time zone public.tenant_tz(new.tenant_id))::date) end;\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id\n     and not (old.check_out is not null and new.check_out is null) then\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in\n       and new.check_out <= now() + interval ''5 minutes'' then\n      return new;\n    end if;\n    select s.shift_date into v_old_day from public.client_shifts s where s.id = old.shift_id;\n    v_old_day := greatest(v_old_day, (coalesce(old.check_in, now()) at time zone public.tenant_tz(old.tenant_id))::date);\n    v_old_end := case when old.check_out is null then v_old_day\n                      else greatest(v_old_day, (old.check_out at time zone public.tenant_tz(old.tenant_id))::date) end;\n    -- the days it adds: those before the old own day, and those after the old last day\n    v_barred := coalesce(case when v_day < v_old_day\n                              then public._banning_order_last_barred_day(new.employee_id, v_day, least(v_end, v_old_day - 1)) end,\n                         case when v_end > v_old_end\n                              then public._banning_order_last_barred_day(new.employee_id, greatest(v_day, v_old_end + 1), v_end) end);\n    if v_barred is null then\n      return new;\n    end if;\n    raise exception ''Cannot record this attendance: % (no role may override)'', public._banning_order_gap(new.employee_id, v_barred)\n      using errcode = ''23514'';\n  end if;\n  v_barred := public._banning_order_last_barred_day(new.employee_id, v_day, v_end);\n  v_reason := case when v_barred is not null then public._banning_order_gap(new.employee_id, v_barred) end;\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         v_reason);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n',
          E'  if new.employee_id is null then return new; end if;\n  -- The days a record covers run from its own day (the later of its shift''s day and its check-in''s day where the\n  -- organisation is) to its check-out''s day, or, while it is open, from its own day through today\n  -- (_attendance_covered_days). A check-out of an open record that leaves its check-in alone and is not in the future\n  -- always goes through. An insert, a reopen, or a change of worker or shift is refused if the worker is barred on any\n  -- day the record covers or, while it is open, today. A correction or extension is refused if it adds to the days the\n  -- record covers any day on which the worker is barred (Q35C, Q35D).\n  select c.first_day, c.last_day into v_day, v_end\n    from public._attendance_covered_days((select s.shift_date from public.client_shifts s where s.id = new.shift_id),\n                                         new.check_in, new.check_out, new.tenant_id) c;\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id\n     and not (old.check_out is not null and new.check_out is null) then\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in\n       and new.check_out <= now() + interval ''5 minutes'' then\n      return new;\n    end if;\n    select c.first_day, c.last_day into v_old_day, v_old_end\n      from public._attendance_covered_days((select s.shift_date from public.client_shifts s where s.id = old.shift_id),\n                                           old.check_in, old.check_out, old.tenant_id) c;\n    v_barred := public._banning_order_added_barred_day(new.employee_id, v_day, v_end, v_old_day, v_old_end);\n    if v_barred is null then\n      return new;\n    end if;\n    raise exception ''Cannot record this attendance: % (no role may override)'', public._banning_order_gap(new.employee_id, v_barred)\n      using errcode = ''23514'';\n  end if;\n  v_barred := public._banning_order_last_barred_day(new.employee_id, v_day, v_end);\n  v_reason := case when v_barred is not null then public._banning_order_gap(new.employee_id, v_barred) end;\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         v_reason);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n'),
      (2, 'public.tg_shift_start_banning_order()',
          E'declare v_reason text;\nbegin\n  if new.employee_id is null then return new; end if;\n',
          E'declare v_reason text; v_worker uuid; v_barred date;\nbegin\n  -- A re-dated shift is judged for every worker with attendance on it, not only its rostered worker: refused if that\n  -- worker is barred on the new day, as the rostered worker is, or if the move adds to the days their record covers a\n  -- day on which they are barred (Q35D).\n  if tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date then\n    select x.employee_id, x.barred into v_worker, v_barred\n      from (select a.employee_id,\n                   coalesce(case when public._banning_order_gap(a.employee_id, new.shift_date) is not null then new.shift_date end,\n                            public._banning_order_added_barred_day(a.employee_id, n.first_day, n.last_day, o.first_day, o.last_day)) as barred\n              from public.client_attendance a\n             cross join lateral public._attendance_covered_days(new.shift_date, a.check_in, a.check_out, a.tenant_id) n\n             cross join lateral public._attendance_covered_days(old.shift_date, a.check_in, a.check_out, a.tenant_id) o\n             where a.shift_id = new.id and a.employee_id is not null) x\n     where x.barred is not null\n     order by x.employee_id\n     limit 1;\n    if v_barred is not null then\n      raise exception ''Cannot move this shift: % (no role may override)'', public._banning_order_gap(v_worker, v_barred)\n        using errcode = ''23514'';\n    end if;\n  end if;\n  if new.employee_id is null then return new; end if;\n')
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
      raise exception 'Q35D: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;
