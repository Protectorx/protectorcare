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
-- 2. The guard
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
      new.completion_evidence := case
        when tg_op = 'UPDATE' and exists (select 1 from public.client_attendance a
                                           where a.shift_id = new.id and a.check_out is not null) then 'attendance'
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

-- ===================================================================================================================
-- 3. Completing a shift
-- ===================================================================================================================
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
  v_closed int;
  v_rec uuid;
  v_evidence text;
  v_bill jsonb;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'shift_not_found: not signed in to an organisation' using errcode = '42501';
  end if;
  select cs.id, cs.tenant_id, cs.client_id, cs.employee_id, cs.status, cs.shift_date, cs.completion_evidence
    into s
    from public.client_shifts cs
   where cs.id = p_shift_id and cs.tenant_id = v_tenant
     for update;
  if not found then
    raise exception 'shift_not_found: shift not found' using errcode = 'P0002';
  end if;
  v_staff := public.is_tenant_staff(v_uid);
  if not v_staff and (v_emp is null or s.employee_id is distinct from v_emp) then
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

  -- An attendance on the shift (or the worker's unlinked one for this client inside its window) that is still open.
  if exists (select 1 from public.client_attendance a
              where a.tenant_id = s.tenant_id and a.check_out is null
                and (a.shift_id = s.id
                     or (a.shift_id is null and a.employee_id = s.employee_id and a.client_id = s.client_id
                         and a.check_in >= v_starts - interval '2 hours' and a.check_in < v_ends))) then
    raise exception 'attendance_open: clock out before completing the shift' using errcode = '22023';
  end if;

  -- The worker's closed attendance for this client inside the shift's window, not yet linked to any shift (the
  -- Attendance tab and a check-in made without picking the shift write it that way): link it, so billing and pay
  -- use the hours worked.
  update public.client_attendance a
     set shift_id = s.id
   where a.tenant_id = s.tenant_id and a.shift_id is null and a.check_out is not null
     and a.employee_id = s.employee_id and a.client_id = s.client_id
     and a.check_in >= v_starts - interval '2 hours' and a.check_in < v_ends;
  get diagnostics v_linked = row_count;

  select count(*) into v_closed from public.client_attendance a
   where a.shift_id = s.id and a.tenant_id = s.tenant_id and a.check_out is not null;

  -- The worker's own signed completion form for this shift.
  select r.id into v_rec
    from public.shift_compliance_records r
   where r.shift_id = s.id and r.tenant_id = s.tenant_id and r.employee_id = s.employee_id
     and r.status = 'completed'
     and (p_compliance_record_id is null or r.id = p_compliance_record_id)
   order by r.completed_at desc nulls last, r.created_at desc
   limit 1;
  if p_compliance_record_id is not null and v_rec is null then
    raise exception 'compliance_record_not_found: that completion record is not this shift''s' using errcode = '22023';
  end if;

  if v_closed > 0 then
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
          jsonb_build_object('evidence', v_evidence, 'attendance_linked', v_linked, 'compliance_record_id', v_rec,
                             'by_staff', v_staff));

  -- Bill it through the one billing chain. A failure never undoes the completion: the office is told instead.
  begin
    v_bill := public.bill_completed_shift(s.id, v_uid);
  exception when others then
    perform public._raise_shift_alert(s.tenant_id, s.id, s.client_id, s.employee_id,
      'billing_failed', 'high', 'Shift completed but billing failed', left(sqlerrm, 500));
    v_bill := jsonb_build_object('billed', false, 'reason', 'billing_failed');
  end;

  return jsonb_build_object('completed', true, 'already', false, 'evidence', v_evidence,
                            'attendance_linked', v_linked, 'compliance_record_id', v_rec, 'bill', v_bill);
end $$;
revoke all on function public.complete_shift(uuid, uuid) from public, anon;
grant execute on function public.complete_shift(uuid, uuid) to authenticated, service_role;

-- ===================================================================================================================
-- 4. The audit row is written only by complete_shift: a signed-in user cannot insert a look-alike. Appended in place.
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
