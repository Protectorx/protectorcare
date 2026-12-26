-- Q35C: the last follow-ups to Q35 (20261226034800) and Q35B (20261226045400), from Q35B's final review. Lands with both.
--
-- The attendance rule (tg_attendance_banning_order). The days a record covers run from its own day (the later of its
-- shift's day and its check-in's day where the organisation is) to its check-out's day, or are just its own day while it
-- is open. A check-out of an open record that leaves its check-in alone and is not in the future always goes through. An
-- insert, a reopen, or a change of worker or shift is refused if the worker is barred on any day the record covers or,
-- while it is open, today. A correction or extension is refused if it adds to the days the record covers any day on which
-- the worker is barred; removing barred days, or keeping the same days, is allowed.
--   So a correction cannot move or stretch a record onto a barred day it did not already cover, in either direction
--   (Q35B refused only clear-to-barred moves); a check-out moved into later barred days is judged; a record moved from one
--   barred day to an earlier one is refused too (staff void it and record it again instead).
-- tg_shift_start_banning_order: a re-date alone (status and worker unchanged) is judged on the new start day only, so a
--   running shift dated wrongly can be put back on its clear day; a re-date with a start or a new worker is judged as a
--   start and on the new day.
-- The attendance trigger is renamed attendance_clocked_banning_order so it fires after attendance_clock_server_stamp
-- and attendance_clock_stamp_hold, which can restore a record's times; it judges the times that are kept.
--
-- Patched in place on the live definitions as Q35 and Q35B are (LF-normalised, exactly once, skipped when applied).

-- The latest day from _from to _to on which a banning order covers the worker (null if none). A day's state changes
-- only on a day a check is made, so it is _to or the day before one of the worker's checks within the span: one look per
-- check, however long the span (an infinite or mistyped check-out included).
create or replace function public._banning_order_last_barred_day(_employee uuid, _from date, _to date)
returns date
language sql stable set search_path to 'public', 'pg_catalog' as $$
  select max(c.d) from (
    select _to as d
    union
    select r.checked_on - 1 from public.register_checks r
     where r.employee_id = _employee and r.checked_on > _from and r.checked_on <= _to
  ) c
  where c.d >= _from and public._banning_order_gap(_employee, c.d) is not null;
$$;
revoke all on function public._banning_order_last_barred_day(uuid, date, date) from public, anon, authenticated;
grant execute on function public._banning_order_last_barred_day(uuid, date, date) to service_role;

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      (1, 'public.tg_attendance_banning_order()',
          E'declare v_day date; v_old_day date; v_reason text;',
          E'declare v_day date; v_old_day date; v_end date; v_old_end date; v_barred date; v_reason text;'),
      (2, 'public.tg_attendance_banning_order()',
          E'  if new.employee_id is null then return new; end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  -- the support''s own day: the later of the shift''s day and the check-in''s day where the organisation is (Q35)\n  v_day := greatest(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id then\n    -- a check-out goes through: a worker banned mid-visit can still leave, whatever the register says now (Q35B)\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in then\n      return new;\n    end if;\n    -- a correction of the times is refused only when it moves the record from a day no banning order covered onto one\n    -- an order covers, both days being the support''s own (Q35B); a reopened record is judged below as a check-in now\n    if not (old.check_out is not null and new.check_out is null) then\n      select s.shift_date into v_old_day from public.client_shifts s where s.id = old.shift_id;\n      v_old_day := greatest(v_old_day, (coalesce(old.check_in, now()) at time zone public.tenant_tz(old.tenant_id))::date);\n      v_reason := public._banning_order_gap(new.employee_id, v_day);\n      if v_reason is null or public._banning_order_gap(old.employee_id, v_old_day) is not null then\n        return new;\n      end if;\n      raise exception ''Cannot record this attendance: % (no role may override)'', v_reason using errcode = ''23514'';\n    end if;\n  end if;\n  -- a record still open is a check-in now: judged on today and on its own day (a worker''s own check-in carries the\n  -- device''s time until a later trigger stamps the server''s; an open record entered with a past time is judged on that\n  -- day too); a closed one, entered afterwards, on its own day (Q35, Q35B)\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         public._banning_order_gap(new.employee_id, v_day));\n  else\n    v_reason := public._banning_order_gap(new.employee_id, v_day);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n',
          E'  if new.employee_id is null then return new; end if;\n  -- The days a record covers run from its own day (the later of its shift''s day and its check-in''s day where the\n  -- organisation is) to its check-out''s day, or are just its own day while it is open. A check-out of an open record\n  -- that leaves its check-in alone and is not in the future always goes through. An insert, a reopen, or a change of\n  -- worker or shift is refused if the worker is barred on any day the record covers or, while it is open, today. A\n  -- correction or extension is refused if it adds to the days the record covers any day on which the worker is barred\n  -- (Q35C).\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  v_day := greatest(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);\n  v_end := case when new.check_out is null then v_day\n                else greatest(v_day, (new.check_out at time zone public.tenant_tz(new.tenant_id))::date) end;\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id\n     and not (old.check_out is not null and new.check_out is null) then\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in\n       and new.check_out <= now() + interval ''5 minutes'' then\n      return new;\n    end if;\n    select s.shift_date into v_old_day from public.client_shifts s where s.id = old.shift_id;\n    v_old_day := greatest(v_old_day, (coalesce(old.check_in, now()) at time zone public.tenant_tz(old.tenant_id))::date);\n    v_old_end := case when old.check_out is null then v_old_day\n                      else greatest(v_old_day, (old.check_out at time zone public.tenant_tz(old.tenant_id))::date) end;\n    -- the days it adds: those before the old own day, and those after the old last day\n    v_barred := coalesce(case when v_day < v_old_day\n                              then public._banning_order_last_barred_day(new.employee_id, v_day, least(v_end, v_old_day - 1)) end,\n                         case when v_end > v_old_end\n                              then public._banning_order_last_barred_day(new.employee_id, greatest(v_day, v_old_end + 1), v_end) end);\n    if v_barred is null then\n      return new;\n    end if;\n    raise exception ''Cannot record this attendance: % (no role may override)'', public._banning_order_gap(new.employee_id, v_barred)\n      using errcode = ''23514'';\n  end if;\n  v_barred := public._banning_order_last_barred_day(new.employee_id, v_day, v_end);\n  v_reason := case when v_barred is not null then public._banning_order_gap(new.employee_id, v_barred) end;\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         v_reason);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n'),
      (3, 'public.tg_shift_start_banning_order()',
          E'coalesce(public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end),\n                                 case when tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date\n                                      then public._banning_order_gap(new.employee_id, new.shift_date) end)',
          E'case when tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date\n                     and new.status is not distinct from old.status and new.employee_id is not distinct from old.employee_id\n                then public._banning_order_gap(new.employee_id, new.shift_date)\n                else coalesce(public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end),\n                                 case when tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date\n                                      then public._banning_order_gap(new.employee_id, new.shift_date) end) end')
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
      raise exception 'Q35C: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- After the clock triggers, which can put a record's times back (BEFORE triggers fire in name order).
set lock_timeout = '10s';
do $$
begin
  if exists (select 1 from pg_trigger where tgrelid = 'public.client_attendance'::regclass and tgname = 'attendance_banning_order') then
    alter trigger attendance_banning_order on public.client_attendance rename to attendance_clocked_banning_order;
  elsif not exists (select 1 from pg_trigger where tgrelid = 'public.client_attendance'::regclass
                      and tgname = 'attendance_clocked_banning_order') then
    raise exception 'Q35C: the attendance banning order trigger is missing';
  end if;
end $$;
reset lock_timeout;
