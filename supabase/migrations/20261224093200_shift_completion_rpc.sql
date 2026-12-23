-- SEC9: a shift is completed only through a checked server function.
--
-- Before this, a worker could set their own shift to completed (or its compliance_status to completed) with a direct
-- write: worker_self_scope lets them update their shift, and tg_client_shift_worker_pay_guard checks times, price and
-- approval but not status. The hourly sweep (bill_unbilled_completed_shifts) then billed it, and with no attendance
-- _shift_billable_amount bills the rostered span. So a modified browser could bill a shift nobody attended.
--
-- Now:
--   1. tg_client_shift_completion_guard refuses a signed-in non-staff login that sets or clears completed, sets
--      compliance_status to completed, or writes completed_at or completion_evidence, on insert or update. Server
--      functions (running as their owner: the mobile app's clock-out, the billing sweep, the new RPC) and staff are
--      not affected. Staff keep completing shifts directly: that is the office's own decision, recorded as such.
--   2. complete_shift(shift, compliance record) is how a worker completes a shift (staff may use it too). It needs
--      evidence of the visit:
--        - a closed attendance record on the shift (or the worker's own unlinked one for that client inside the shift's
--          window, which it links to the shift so billing uses the hours worked), or
--        - the worker's own completed shift_compliance_records row for the shift (the signed completion form).
--      An open attendance (checked in, not out) is refused: clock out first. It records which evidence it used,
--      alerts the office when only the completion form backs it (billed at the rostered times, as before), and bills
--      the shift through bill_completed_shift. A billing failure never undoes the completion; it raises an alert.
--   3. client_shifts.completion_evidence says what each completion rested on: 'attendance', 'compliance_record', or
--      'none' (a staff or server completion with no attendance on the shift). The trigger fills it in for every
--      completion that does not set it, and clears it when a shift is moved back out of completed.
--   4. Attendance counts by one rule, _shift_attended_hours, for the evidence and for billing: closed records of the
--      shift's own worker at the shift's client, linked to the shift, checked in inside its window (2 hours either
--      side, as attendance_roster_guard), with a real span; records without a manager-approved overrun are capped
--      together at the roster (+30 minutes held at the roster), as _compute_shift_pay does for pay. _shift_billable_amount
--      now bills those hours (before: every record linked to the shift, of anyone, uncapped).
--   5. A worker's login cannot add, move, change or delete attendance on a shift that is already completed, so the
--      evidence a completion and its invoice rested on stays as it was.
--
-- What this cannot stop: a plausible attendance a worker writes for their own shift. The browser still writes check-in
-- and check-out times itself (the Attendance tab, the worker portal); only the mobile app's are stamped by the server.
-- Server-stamped check-in and check-out belong with SEC7 (worked hours from the browser clock).

-- ===================================================================================================================
-- 1. What a completion rested on
-- ===================================================================================================================
alter table public.client_shifts add column if not exists completion_evidence text;
alter table public.client_shifts drop constraint if exists client_shifts_completion_evidence_check;
alter table public.client_shifts add constraint client_shifts_completion_evidence_check
  check (completion_evidence is null or completion_evidence in ('attendance', 'compliance_record', 'none'));
comment on column public.client_shifts.completion_evidence is
  'SEC9: what the completion rested on: attendance (a closed clock-in and clock-out), compliance_record (the worker''s '
  'signed completion form only; billed at the rostered times), or none (completed by staff or the server with no '
  'attendance on the shift). Set by the server; null while the shift is not completed.';

-- ===================================================================================================================
-- 2. Attended hours: one rule for the evidence and for billing
-- ===================================================================================================================
create or replace function public._shift_attended_hours(_shift_id uuid)
returns numeric
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  with s as (
    select cs.id, cs.tenant_id, cs.employee_id, cs.client_id, b.starts_at, b.ends_at, b.rostered_hours
      from public.client_shifts cs cross join lateral public._shift_bounds(cs.id) b
     where cs.id = _shift_id
  ), a as (
    select a.overrun_approved_at is not null as approved,
           case when a.worked_hours > 0 then a.worked_hours
                else greatest(0.5, round((extract(epoch from (a.check_out - a.check_in)) / 3600.0)::numeric, 2)) end as h
      from public.client_attendance a, s
     where a.shift_id = s.id and a.tenant_id = s.tenant_id
       and a.employee_id = s.employee_id and a.client_id = s.client_id
       and a.check_out is not null and a.check_out > a.check_in
       and a.check_in >= s.starts_at - interval '2 hours' and a.check_in <= s.ends_at + interval '2 hours'
  )
  select case when count(*) = 0 then null else round(
           (case when coalesce((select rostered_hours from s), 0) > 0
                      and coalesce(sum(h) filter (where not approved), 0) > (select rostered_hours from s) + 0.5
                 then (select rostered_hours from s)
                 else coalesce(sum(h) filter (where not approved), 0) end)
           + coalesce(sum(h) filter (where approved), 0), 2) end
    from a;
$$;
revoke all on function public._shift_attended_hours(uuid) from public, anon, authenticated;
grant execute on function public._shift_attended_hours(uuid) to service_role;
comment on function public._shift_attended_hours(uuid) is
  'SEC9: hours attended on a shift, by the rule pay uses (the shift''s own worker, linked, closed, capped together at the '
  'roster unless a manager approved the overrun), and only records at the shift''s client checked in inside its window '
  'with a real span. Null when none count. Used by complete_shift as evidence and by _shift_billable_amount for billing.';

-- Billing hours by the same rule (SEC9): the attended hours above, else the rostered span (unchanged below).
CREATE OR REPLACE FUNCTION public._shift_billable_amount(_shift_id uuid)
 RETURNS TABLE(hours numeric, quantity numeric, unit text, total numeric, item text, item_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  s record; v_hours numeric; v_unit text; v_qty numeric; v_name text; v_item text;
begin
  select cs.tenant_id, cs.shift_date, cs.start_time, cs.end_time, cs.unit_price, cs.ndis_support_item_number
    into s
  from public.client_shifts cs where cs.id = _shift_id;
  if not found then return; end if;
  v_item := public._support_item_code(s.ndis_support_item_number);

  v_hours := public._shift_attended_hours(_shift_id);
  if v_hours is null or v_hours <= 0 then
    v_hours := round((extract(epoch from (
      (s.shift_date + s.end_time + case when s.end_time < s.start_time then interval '24 hours' else interval '0' end)
      - (s.shift_date + s.start_time)
    )) / 3600.0)::numeric, 2);
  end if;

  -- ---- UNIT OF MEASURE (phase A2): 'H' bills worked hours, anything else one occurrence ----
  if v_item is not null then
    select pc.unit, pc.item_name into v_unit, v_name
      from ndis.papl_catalogue pc
     where pc.item_number = v_item
       and pc.effective_from <= s.shift_date
       and (pc.effective_to is null or pc.effective_to >= s.shift_date)
     order by pc.effective_from desc
     limit 1;
    if v_unit is null then
      select case g.unit when 'Hour' then 'H' when 'Each' then 'E' when 'Day' then 'D'
                         when 'Week' then 'WK' when 'Month' then 'MON' when 'Year' then 'YR'
                         else g.unit end
        into v_unit
        from public.ndis_price_guide g
       where g.tenant_id = s.tenant_id and public._support_item_code(g.support_item_number) = v_item
       order by g.effective_from desc nulls last
       limit 1;
    end if;
    -- round 6 (D17): the item's name, for the card (the PAPL item's, else the tenant price guide's)
    if public._support_item_code(v_name) is null then
      select g.support_item_name into v_name
        from public.ndis_price_guide g
       where g.tenant_id = s.tenant_id and public._support_item_code(g.support_item_number) = v_item
       order by g.effective_from desc nulls last
       limit 1;
    end if;
  end if;
  if coalesce(v_unit, 'H') in ('H', 'Hour') then
    v_qty := v_hours;
  else
    v_qty := 1;
  end if;

  return query select v_hours, v_qty, coalesce(v_unit, 'H'), round(v_qty * s.unit_price, 2),
                      v_item, public._support_item_code(v_name);
end $function$;


-- ===================================================================================================================
-- 3. The guard
-- ===================================================================================================================
-- SECURITY INVOKER on purpose, like tg_client_shift_worker_pay_guard: current_user is then the role doing the write.
-- A client request (the browser, or the Rust API acting as the user) writes as authenticated or anon; a server
-- function (the mobile clock-out, the billing sweep, complete_shift) writes as its owner and passes.
create or replace function public.tg_client_shift_completion_guard()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if current_user in ('authenticated', 'anon') and not coalesce(public.is_tenant_staff(auth.uid()), false) then
    if tg_op = 'INSERT' then
      if new.status = 'completed' or new.compliance_status = 'completed' or new.completed_at is not null
         or new.completion_evidence is not null then
        raise exception 'shift_completion_rpc_only: a shift is completed from the shift itself (clock out, or the completion form), not written as completed'
          using errcode = '42501';
      end if;
    elsif (new.status = 'completed') is distinct from (old.status = 'completed')
       or (new.compliance_status = 'completed' and old.compliance_status is distinct from 'completed')
       or new.completed_at is distinct from old.completed_at
       or new.completion_evidence is distinct from old.completion_evidence then
      raise exception 'shift_completion_rpc_only: a shift is completed from the shift itself (clock out, or the completion form), not written as completed'
        using errcode = '42501';
    end if;
  end if;

  -- Record what each completion rested on, when the writer did not say (staff, the mobile clock-out, the sweep).
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    if new.completion_evidence is null then
      -- The same records _shift_attended_hours counts (this trigger runs as the writer, so it reads them itself).
      new.completion_evidence := case
        when tg_op = 'UPDATE' and exists (
               select 1 from public.client_attendance a
                where a.shift_id = new.id and a.tenant_id = new.tenant_id
                  and a.employee_id = new.employee_id and a.client_id = new.client_id
                  and a.check_out is not null and a.check_out > a.check_in
                  and a.check_in >= (new.shift_date + new.start_time) at time zone public.tenant_tz(new.tenant_id) - interval '2 hours'
                  and a.check_in <= (new.shift_date + new.end_time
                                     + case when new.end_time <= new.start_time then interval '1 day' else interval '0' end)
                                    at time zone public.tenant_tz(new.tenant_id) + interval '2 hours')
          then 'attendance'
        else 'none' end;
    end if;
  elsif new.status is distinct from 'completed' then
    new.completion_evidence := null;
  end if;
  return new;
end $$;
revoke all on function public.tg_client_shift_completion_guard() from public, anon, authenticated;

drop trigger if exists trg_client_shift_completion_guard on public.client_shifts;
create trigger trg_client_shift_completion_guard
  before insert or update on public.client_shifts
  for each row execute function public.tg_client_shift_completion_guard();

-- A worker's login cannot add, move, change or delete attendance on a completed shift: the evidence a completion and
-- its invoice rested on stays as it was (staff and server functions still can).
create or replace function public.tg_attendance_completed_shift_lock()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
begin
  if current_user not in ('authenticated', 'anon') or coalesce(public.is_tenant_staff(auth.uid()), false) then
    return coalesce(new, old);
  end if;
  if (tg_op in ('UPDATE', 'DELETE') and old.shift_id is not null
      and exists (select 1 from public.client_shifts cs where cs.id = old.shift_id and cs.status = 'completed')
      and (tg_op = 'DELETE'
           or new.shift_id is distinct from old.shift_id or new.check_in is distinct from old.check_in
           or new.check_out is distinct from old.check_out or new.worked_hours is distinct from old.worked_hours
           or new.employee_id is distinct from old.employee_id or new.client_id is distinct from old.client_id))
     or (tg_op in ('INSERT', 'UPDATE') and new.shift_id is not null
         and (tg_op = 'INSERT' or new.shift_id is distinct from old.shift_id)
         and exists (select 1 from public.client_shifts cs where cs.id = new.shift_id and cs.status = 'completed')) then
    raise exception 'attendance_shift_completed: this shift is completed; ask the office to change its attendance'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
revoke all on function public.tg_attendance_completed_shift_lock() from public, anon, authenticated;
drop trigger if exists trg_attendance_completed_shift_lock on public.client_attendance;
create trigger trg_attendance_completed_shift_lock
  before insert or update or delete on public.client_attendance
  for each row execute function public.tg_attendance_completed_shift_lock();

-- ===================================================================================================================
-- 4. Completing a shift
-- ===================================================================================================================
-- True when a check-in at _at is nearer the start of shift _shift than the start of any other live shift of the same
-- worker with the same client (so back-to-back visits each keep their own attendance).
create or replace function public._attendance_nearest_shift(_at timestamptz, _shift uuid, _employee uuid, _client uuid,
                                                       _starts timestamptz)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select not exists (
    select 1
      from public.client_shifts o cross join lateral public._shift_bounds(o.id) ob
     where o.employee_id = _employee and o.client_id = _client and o.id <> _shift
       and o.status not in ('cancelled', 'sick', 'missed', 'no_show')
       and abs(extract(epoch from (_at - ob.starts_at))) < abs(extract(epoch from (_at - _starts))));
$$;
revoke all on function public._attendance_nearest_shift(timestamptz, uuid, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public._attendance_nearest_shift(timestamptz, uuid, uuid, uuid, timestamptz) to service_role;

create or replace function public.complete_shift(p_shift_id uuid, p_compliance_record_id uuid default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_emp uuid := public.my_employee_id();
  v_staff boolean;
  s record;
  v_client text;
  v_starts timestamptz;
  v_ends timestamptz;
  v_linked int := 0;
  v_attended numeric;
  v_rec uuid;
  v_evidence text;
  v_bill jsonb;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'shift_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  v_staff := public.is_tenant_staff(v_uid);
  select cs.id, cs.employee_id into s
    from public.client_shifts cs where cs.id = p_shift_id and cs.tenant_id = v_tenant;
  if not found then
    raise exception 'shift_not_found: shift not found' using errcode = 'P0002';
  end if;
  if not v_staff and (v_emp is null or s.employee_id is distinct from v_emp) then
    raise exception 'shift_not_yours: you can only complete your own shift' using errcode = '42501';
  end if;
  select cs.id, cs.tenant_id, cs.client_id, cs.employee_id, cs.status, cs.shift_date, cs.completion_evidence
    into s
    from public.client_shifts cs
   where cs.id = p_shift_id and cs.tenant_id = v_tenant
     for update;
  if not v_staff and s.employee_id is distinct from v_emp then
    raise exception 'shift_not_yours: you can only complete your own shift' using errcode = '42501';
  end if;
  if s.status = 'completed' then
    return jsonb_build_object('completed', true, 'already', true, 'evidence', s.completion_evidence);
  end if;
  if s.status in ('cancelled', 'sick', 'missed', 'no_show') then
    raise exception 'shift_not_open: this shift is %', s.status using errcode = '22023';
  end if;
  if s.employee_id is null then
    raise exception 'shift_unassigned: the shift has no worker' using errcode = '22023';
  end if;
  select b.starts_at, b.ends_at into v_starts, v_ends from public._shift_bounds(s.id) b;
  if v_starts is null then
    raise exception 'shift_no_times: the shift has no start or end time' using errcode = '22023';
  end if;

  -- The worker's attendance for this shift that is still open: on the shift, or theirs at this client checked in inside
  -- the shift's window (2 hours either side, as attendance_roster_guard) and nearer this shift's start than any other
  -- shift of theirs with this client.
  if exists (select 1 from public.client_attendance a
              where a.tenant_id = s.tenant_id and a.check_out is null and a.employee_id = s.employee_id
                and (a.shift_id = s.id
                     or (a.shift_id is null and a.client_id = s.client_id
                         and a.check_in >= v_starts - interval '2 hours' and a.check_in <= v_ends + interval '2 hours'
                         and public._attendance_nearest_shift(a.check_in, s.id, s.employee_id, s.client_id, v_starts)))) then
    raise exception 'attendance_open: clock out before completing the shift' using errcode = '22023';
  end if;

  -- The worker's closed attendance at this client in the shift's window, not linked to any shift and nearer this
  -- shift's start than any other of their shifts with this client (the Attendance tab, and a check-in made without
  -- picking the shift, write it that way): link it, so billing and pay use the hours worked. worked_hours is set to
  -- itself so attendance_roster_guard runs and holds hours over the roster at the roster.
  update public.client_attendance a
     set shift_id = s.id, worked_hours = a.worked_hours
   where a.tenant_id = s.tenant_id and a.shift_id is null and a.check_out is not null
     and a.employee_id = s.employee_id and a.client_id = s.client_id
     and a.check_in >= v_starts - interval '2 hours' and a.check_in <= v_ends + interval '2 hours'
     and public._attendance_nearest_shift(a.check_in, s.id, s.employee_id, s.client_id, v_starts);
  get diagnostics v_linked = row_count;

  v_attended := public._shift_attended_hours(s.id);

  -- The worker's own signed completion form for this shift.
  select r.id into v_rec
    from public.shift_compliance_records r
   where r.shift_id = s.id and r.tenant_id = s.tenant_id and r.employee_id = s.employee_id
     and r.status = 'completed' and nullif(btrim(coalesce(r.worker_signature, '')), '') is not null
     and (p_compliance_record_id is null or r.id = p_compliance_record_id)
   order by r.completed_at desc nulls last, r.created_at desc
   limit 1;
  if p_compliance_record_id is not null and v_rec is null then
    raise exception 'compliance_record_not_found: that completion record is not this shift''s' using errcode = '22023';
  end if;

  if coalesce(v_attended, 0) > 0 then
    v_evidence := 'attendance';
  elsif v_rec is not null then
    v_evidence := 'compliance_record';
  else
    raise exception 'completion_needs_evidence: clock in and out, or fill in the completion form, before completing the shift'
      using errcode = '22023';
  end if;

  update public.client_shifts
     set status = 'completed',
         completed_at = now(),
         compliance_status = case when v_rec is not null then 'completed' else compliance_status end,
         completion_evidence = v_evidence,
         updated_at = now()
   where id = s.id;

  select c.name into v_client from public.clients c where c.id = s.client_id;
  if v_evidence = 'compliance_record' then
    perform public._raise_shift_alert(s.tenant_id, s.id, s.client_id, s.employee_id,
      'completed_without_attendance', 'medium', 'Shift completed without attendance',
      format('%s on %s was completed from the worker''s completion form with no clock-in or clock-out. It is billed at the rostered times: check them.',
             coalesce(v_client, 'A shift'), to_char(s.shift_date, 'DD Mon YYYY')));
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (s.tenant_id, v_uid, 'shift_completion_recorded', 'client_shift', s.id,
          jsonb_build_object('evidence', v_evidence, 'attendance_linked', v_linked, 'attended_hours', v_attended,
                             'compliance_record_id', v_rec, 'by_staff', v_staff));

  -- Bill it through the one billing chain. A failure never undoes the completion: the office is told instead. Only staff
  -- are passed as the actor: an actor tells billing a person is deliberately billing it again (it then ignores a line
  -- staff removed), which a worker's completion is not.
  begin
    v_bill := public.bill_completed_shift(s.id, case when v_staff then v_uid end);
  exception when others then
    perform public._raise_shift_alert(s.tenant_id, s.id, s.client_id, s.employee_id,
      'billing_failed', 'high', 'Shift completed but billing failed', left(sqlerrm, 500));
    v_bill := jsonb_build_object('billed', false, 'reason', 'billing_failed');
  end;

  return jsonb_build_object('completed', true, 'already', false, 'evidence', v_evidence,
                            'attendance_linked', v_linked, 'attended_hours', v_attended, 'compliance_record_id', v_rec,
                            'bill', v_bill);
end $$;
revoke all on function public.complete_shift(uuid, uuid) from public, anon;
grant execute on function public.complete_shift(uuid, uuid) to authenticated, service_role;

-- ===================================================================================================================
-- 5. The audit row is written only by complete_shift: a signed-in user cannot insert a look-alike. Appended in place.
-- ===================================================================================================================
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text;
begin
  if position('''shift_completion_recorded''' in v_def) = 0 then
    v_new := replace(v_def, '''claim_outside_funding_periods'',',
                     '''claim_outside_funding_periods'', ''shift_completion_recorded'',');
    if v_new = v_def then
      raise exception 'audit_server_only_actions(): anchor claim_outside_funding_periods not found';
    end if;
    execute v_new;
  end if;
  if not ('shift_completion_recorded' = any (public.audit_server_only_actions())) then
    raise exception 'shift_completion_recorded is not a server-only audit action';
  end if;
end $$;
