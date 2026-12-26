-- Q35B: follow-ups to 20261226034800_banning_gap_organisation_day (Q35), found by its final review. Lands with Q35.
--
-- S1. Attendance (tg_attendance_banning_order). Q35 judged every change of a record's times, so the times of a worker
--     banned mid-visit could not be decided (accept_device_clock_times, office corrections, a whole-row save). Now, for
--     a change to a record of the same worker and shift:
--       - a check-out (the record closed, its check-in unchanged) goes through;
--       - a correction of its times is refused only when it moves the record from a day no banning order covered onto
--         one an order covers (both days being the support's own: the later of the shift's day and the check-in's), in
--         either direction, so a correction cannot move a record onto a day a since-lifted order covered;
--       - reopening it (the check-out cleared) is judged as a check-in now.
--     A record still open is a check-in now: judged on today and, if earlier, on its own day, so an open record entered
--     with a past time cannot be closed onto a barred day afterwards. Inserts, and changes of the worker or the shift,
--     are judged as before.
--     A started or delivered shift is judged again when its date changes (tg_shift_start_banning_order now fires on
--     shift_date too), on its new date as well, so a record cannot follow its shift onto a barred day.
-- S2. An offer is always live. Offers are judged on both the shift's day and the organisation's today (barred on
--     either: not offered): the offer trigger, broadcast_shift_offer's skip (the broadcast holds the worker back) and
--     _mportal_offer_next's choice of worker (the client portal's re-offer picks someone else). The offer trigger also
--     fires when a pending offer is pointed at another worker or shift.
--
-- Patched in place on the live definitions, normalised to LF first (body and patch texts); each replacement must
-- apply exactly once, and a patch already applied (its new text once, its old text only inside the new text) is
-- skipped. The two triggers are recreated in place (CREATE OR REPLACE TRIGGER, PostgreSQL 14 or later), keeping their
-- names and so their firing order.

do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      (1, 'public.tg_attendance_banning_order()',
          E'declare v_day date; v_reason text;',
          E'declare v_day date; v_old_day date; v_reason text;'),
      (2, 'public.tg_attendance_banning_order()',
          E'  if new.employee_id is null then return new; end if;\n  -- a check-out alone is never refused: a worker banned mid-visit can still leave (Q35)\n  if tg_op = ''UPDATE'' and new.check_out is not null and new.employee_id is not distinct from old.employee_id\n     and new.shift_id is not distinct from old.shift_id and new.check_in is not distinct from old.check_in then\n    return new;\n  end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  -- an open record is judged as now, whatever time it carries (a worker''s own check-in is stamped with the server''s\n  -- time only after this trigger); a closed one, entered afterwards, on the later of the shift''s day and its\n  -- check-in''s day where the organisation is (Q35)\n  v_day := greatest(v_day, ((case when new.check_out is null then now() else coalesce(new.check_in, now()) end)\n                            at time zone public.tenant_tz(new.tenant_id))::date);\n  v_reason := public._banning_order_gap(new.employee_id, v_day);\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n',
          E'  if new.employee_id is null then return new; end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  -- the support''s own day: the later of the shift''s day and the check-in''s day where the organisation is (Q35)\n  v_day := greatest(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);\n  if tg_op = ''UPDATE'' and new.employee_id is not distinct from old.employee_id and new.shift_id is not distinct from old.shift_id then\n    -- a check-out goes through: a worker banned mid-visit can still leave, whatever the register says now (Q35B)\n    if old.check_out is null and new.check_out is not null and new.check_in is not distinct from old.check_in then\n      return new;\n    end if;\n    -- a correction of the times is refused only when it moves the record from a day no banning order covered onto one\n    -- an order covers, both days being the support''s own (Q35B); a reopened record is judged below as a check-in now\n    if not (old.check_out is not null and new.check_out is null) then\n      select s.shift_date into v_old_day from public.client_shifts s where s.id = old.shift_id;\n      v_old_day := greatest(v_old_day, (coalesce(old.check_in, now()) at time zone public.tenant_tz(old.tenant_id))::date);\n      v_reason := public._banning_order_gap(new.employee_id, v_day);\n      if v_reason is null or public._banning_order_gap(old.employee_id, v_old_day) is not null then\n        return new;\n      end if;\n      raise exception ''Cannot record this attendance: % (no role may override)'', v_reason using errcode = ''23514'';\n    end if;\n  end if;\n  -- a record still open is a check-in now: judged on today and on its own day (a worker''s own check-in carries the\n  -- device''s time until a later trigger stamps the server''s; an open record entered with a past time is judged on that\n  -- day too); a closed one, entered afterwards, on its own day (Q35, Q35B)\n  if new.check_out is null then\n    v_reason := coalesce(public._banning_order_gap(new.employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date),\n                         public._banning_order_gap(new.employee_id, v_day));\n  else\n    v_reason := public._banning_order_gap(new.employee_id, v_day);\n  end if;\n  if v_reason is not null then\n    raise exception ''Cannot check in: % (no role may override)'', v_reason using errcode = ''23514'';\n  end if;\n'),
      (3, 'public.tg_shift_offers_banning_order()',
          E'public._banning_order_gap(new.offered_to_employee_id, v_day)',
          E'coalesce(public._banning_order_gap(new.offered_to_employee_id, v_day), public._banning_order_gap(new.offered_to_employee_id, (now() at time zone public.tenant_tz(new.tenant_id))::date))'),
      (4, 'public.broadcast_shift_offer(uuid,uuid[],text,timestamp with time zone)',
          E'if public._banning_order_gap(e, s.shift_date) is not null then v_banned := v_banned + 1; continue; end if;',
          E'if coalesce(public._banning_order_gap(e, s.shift_date), public._banning_order_gap(e, (now() at time zone public.tenant_tz(v_tenant))::date)) is not null then v_banned := v_banned + 1; continue; end if;'),
      (5, 'public._mportal_offer_next(uuid,uuid)',
          E'coalesce(public.worker_compliance_gap(e.id, s.shift_date), public._platform_offer_gap(e.id, s.id)) is null',
          E'coalesce(public.worker_compliance_gap(e.id, s.shift_date), public.worker_compliance_gap(e.id, greatest(s.shift_date, (now() at time zone public.tenant_tz(s.tenant_id))::date)), public._platform_offer_gap(e.id, s.id)) is null'),
      (6, 'public.tg_shift_start_banning_order()',
          E'          or (new.status = ''completed'' and coalesce(old.status, '''') not in (''in_progress'', ''completed''))) then\n',
          E'          or (new.status = ''completed'' and coalesce(old.status, '''') not in (''in_progress'', ''completed''))\n          or new.shift_date is distinct from old.shift_date) then\n'),
      (7, 'public.tg_shift_start_banning_order()',
          E'public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end)',
          E'coalesce(public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end),\n                                 case when tg_op = ''UPDATE'' and new.shift_date is distinct from old.shift_date\n                                      then public._banning_order_gap(new.employee_id, new.shift_date) end)')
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
      raise exception 'Q35B: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

set lock_timeout = '10s';
-- A started or delivered shift is judged again when its date changes.
create or replace trigger shift_start_banning_order
  before insert or update of status, employee_id, shift_date on public.client_shifts
  for each row execute function public.tg_shift_start_banning_order();
-- A pending offer is judged again when it is pointed at another worker or shift.
create or replace trigger shift_offers_banning_order
  before insert or update of status, offered_to_employee_id, shift_id on public.shift_offers
  for each row execute function public.tg_shift_offers_banning_order();
reset lock_timeout;
