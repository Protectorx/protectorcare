-- Q35: the banning order gate judges a past support on its own day, and "now" is the organisation's today.
--
-- _banning_order_gap(worker, day) (20261224112800) treated any day on or after current_date as "today", judged as at
-- least the organisation's today. current_date is the database's date, which is UTC: until 10 or 11 am in Australia it
-- is still yesterday. So a banning order recorded this morning also applied to yesterday's supports (a late check-in
-- or check-out, an attendance entry, a start) until about 11 am, and stopped applying after that. The greatest() was
-- there because several callers pass current_date to mean "now"; without it they would miss a ban recorded this
-- morning until UTC midnight.
--
-- Now:
--   _employee_today(worker): the date where the worker's organisation is (tenant_tz).
--   _banning_order_gap(worker, day): a day is judged on that day; no day means the organisation's today.
--   worker_compliance_gap(worker, day): no day (the default, now null instead of current_date) means the
--     organisation's today, for the expiry checks too.
--   The seven callers that passed current_date for "now" pass no day, or the organisation's today, instead:
--     worker_mobile_check_in, worker_mobile_get_alerts (the worker app's check-in and alerts: no day);
--     worker_capacity_week (this week from the organisation's today);
--     tg_shift_screening_gate, tg_sil_coverage_screening_gate, tg_shift_offers_banning_order (their fallback when a
--     row has no date: no day).
--   A live action is judged on today, a record made afterwards on its own day:
--     tg_shift_start_banning_order: a start (in_progress) on the later of the shift's day and today; a shift recorded
--       as delivered without being started, on the shift's day;
--     tg_attendance_banning_order: a record still open (no check-out) is judged as now, whatever time it carries (a
--       worker's own check-in carries the device's time until a later trigger stamps the server's); a closed record,
--       entered afterwards, on the later of the shift's day and its check-in's day where the organisation is; a
--       check-out alone is never refused. Its trigger now also fires when the check-in or check-out time changes, so
--       a record reopened or given another time is judged again.
--   Each is patched in place on its live definition, normalised to LF first (production stores many functions with
--   CRLF); each replacement must apply exactly once, and a patch already applied is skipped. Nothing else in them
--   changes.

create or replace function public._employee_today(_employee uuid)
returns date
language sql stable set search_path to 'public', 'pg_catalog' as $$
  select (now() at time zone public.tenant_tz((select e.tenant_id from public.employees e where e.id = _employee)))::date;
$$;
revoke all on function public._employee_today(uuid) from public, anon, authenticated;
grant execute on function public._employee_today(uuid) to service_role;

-- The reason when, for any of the three registers, the latest uncorrected check of the worker made on or before the
-- day records a banning order in force. No day means today where the worker's organisation is.
create or replace function public._banning_order_gap(_employee uuid, _on date default null)
returns text
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  with latest as (
    select distinct on (r.register) r.register, r.checked_on, r.banning_order_in_force
      from public.register_checks r
     where r.employee_id = _employee and r.checked_on <= coalesce(_on, public._employee_today(_employee))
       and not exists (select 1 from public.register_checks x where x.supersedes = r.id)
     order by r.register, r.checked_on desc, r.recorded_at desc)
  select 'a banning order is in force against the worker (' || public._register_label(l.register) || ', checked '
         || to_char(l.checked_on, 'DD Mon YYYY') || ')'
    from latest l
   where l.banning_order_in_force is true
   order by l.checked_on desc
   limit 1;
$$;
revoke all on function public._banning_order_gap(uuid, date) from public, anon, authenticated;
grant execute on function public._banning_order_gap(uuid, date) to service_role;

-- worker_compliance_gap: the 20261224112800 body, with "no day" meaning the organisation's today throughout.
create or replace function public.worker_compliance_gap(_employee uuid, _on date default null)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(public._banning_order_gap(_employee, o.day), case
    -- A blocking STATE bites immediately — a mid-term suspension must never
    -- wait for a recorded expiry date to pass.
    when exists (
      select 1 from public.screening_records s
       where s.employee_id = _employee
         and (s.state in ('interim_bar', 'suspended', 'excluded', 'expired')
              or (s.state = 'cleared' and s.expiry_date is not null and s.expiry_date < o.day))
    ) then 'the worker''s NDIS screening clearance is barred, suspended, excluded or expired'
    when exists (
      select 1 from public.document_compliance d
       where d.employee_id = _employee
         and d.blocks_shifts = true
         and (d.status is null
              or d.status not in ('valid', 'verified', 'approved')
              or (d.expiry_date is not null and d.expiry_date < o.day))
    ) then 'a required screening/compliance document is missing, invalid or expired'
    -- Presence becomes mandatory per tenant, when the tenant is ready.
    when exists (
      select 1 from public.employees e
       join public.tenant_settings ts on ts.tenant_id = e.tenant_id
       where e.id = _employee
         and coalesce(ts.settings->>'screening_record_required', '') in ('true', 'on', '1')
         and not exists (select 1 from public.screening_records s2 where s2.employee_id = _employee)
    ) then 'no verified NDIS worker-screening record on file (this organisation requires one before rostering)'
  end)
  from (select coalesce(_on, public._employee_today(_employee)) as day) o;
$$;
revoke all on function public.worker_compliance_gap(uuid, date) from public, anon, authenticated;
grant execute on function public.worker_compliance_gap(uuid, date) to service_role;

-- The callers, patched in place.
do $$
declare r record; d text; n int; m int;
begin
  for r in
    select * from (values
      (1, 'public.worker_mobile_check_in(text,uuid,double precision,double precision)',
          'public.worker_compliance_gap(_session.employee_id, current_date)',
          'public.worker_compliance_gap(_session.employee_id, null)'),
      (2, 'public.worker_mobile_get_alerts(text)',
          'public.worker_compliance_gap(_session.employee_id, current_date)',
          'public.worker_compliance_gap(_session.employee_id, null)'),
      (3, 'public.worker_capacity_week(date)',
          'public.worker_compliance_gap(e.id, greatest(v_mon, current_date))',
          'public.worker_compliance_gap(e.id, greatest(v_mon, (now() at time zone public.tenant_tz(v_tenant))::date))'),
      (4, 'public.tg_shift_screening_gate()',
          'public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date))',
          'public.worker_compliance_gap(new.employee_id, new.shift_date)'),
      (5, 'public.tg_sil_coverage_screening_gate()',
          'public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date))',
          'public.worker_compliance_gap(new.employee_id, new.shift_date)'),
      (6, 'public.tg_shift_offers_banning_order()',
          'public._banning_order_gap(new.offered_to_employee_id, coalesce(v_day, current_date))',
          'public._banning_order_gap(new.offered_to_employee_id, v_day)'),
      (7, 'public.tg_shift_start_banning_order()',
          'public._banning_order_gap(new.employee_id, coalesce(new.shift_date, current_date))',
          E'public._banning_order_gap(new.employee_id, case when new.status = ''in_progress'' then greatest(new.shift_date, (now() at time zone public.tenant_tz(new.tenant_id))::date) else new.shift_date end)'),
      (8, 'public.tg_attendance_banning_order()',
          E'  if new.employee_id is null then return new; end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  v_day := coalesce(v_day, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);',
          E'  if new.employee_id is null then return new; end if;\n  -- a check-out alone is never refused: a worker banned mid-visit can still leave (Q35)\n  if tg_op = ''UPDATE'' and new.check_out is not null and new.employee_id is not distinct from old.employee_id\n     and new.shift_id is not distinct from old.shift_id and new.check_in is not distinct from old.check_in then\n    return new;\n  end if;\n  select s.shift_date into v_day from public.client_shifts s where s.id = new.shift_id;\n  -- an open record is judged as now, whatever time it carries (a worker''s own check-in is stamped with the server''s\n  -- time only after this trigger); a closed one, entered afterwards, on the later of the shift''s day and its\n  -- check-in''s day where the organisation is (Q35)\n  v_day := greatest(v_day, ((case when new.check_out is null then now() else coalesce(new.check_in, now()) end)\n                            at time zone public.tenant_tz(new.tenant_id))::date);')
    ) as t(ord, sig, old, new)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');
    r.old := replace(r.old, E'\r\n', E'\n');
    r.new := replace(r.new, E'\r\n', E'\n');
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    m := (length(d) - length(replace(d, r.new, ''))) / length(r.new);
    continue when n = 0 and m = 1;   -- already applied
    if n <> 1 then
      raise exception 'Q35: patch % of % expected 1 match, found %', r.ord, r.sig, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- The attendance gate is judged again when a record's check-in or check-out time changes (tg_attendance_banning_order
-- lets a check-out alone through).
drop trigger if exists attendance_banning_order on public.client_attendance;
create trigger attendance_banning_order
  before insert or update of employee_id, shift_id, check_in, check_out on public.client_attendance
  for each row execute function public.tg_attendance_banning_order();
