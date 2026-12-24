-- Q33: what a completion rested on (client_shifts.completion_evidence, 20261224093200, SEC9) is the server's record,
-- never the caller's. SEC9's guard refused it from non-staff logins only, and kept any value it was given: a manager
-- could complete a shift with no attendance and record it as 'attendance' (billing was unaffected; it reads the
-- attendance itself, but the record an auditor or the office relies on was wrong).
-- Now, from a login (staff included):
--   * completing a shift: the value given is ignored and read from the records, as before when none was given:
--     'attendance' (closed attendance of the shift's worker at its client inside its window), else 'compliance_record'
--     (the worker's own signed completion form for the shift, as complete_shift reads it), else 'none';
--   * a shift already completed: the value cannot be set; it is read again when the write moves the shift to another
--     worker, client, organisation, date or time (review round 1).
-- The reading is _completion_evidence_for, on the row as it is being written.
-- A server function writing as its owner (complete_shift, which works out its own evidence) is still taken at its word.
-- The rest of the guard is unchanged.

-- What a completion rests on, read from the records for a shift as it is being written (the new row's worker, client,
-- organisation and times): 'attendance' (closed attendance of the shift's worker at its client, linked to it, checked in
-- inside its window, with a real span; the records _shift_attended_hours counts), else 'compliance_record' (the worker's
-- own signed completion form for the shift, as complete_shift reads it), else 'none'. SECURITY INVOKER: it runs as the
-- writer, as the guard does, and reads what the writer can read.
create or replace function public._completion_evidence_for(
  _shift uuid, _tenant uuid, _employee uuid, _client uuid, _date date, _start time, _end time)
returns text
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when exists (
           select 1 from public.client_attendance a
            where a.shift_id = _shift and a.tenant_id = _tenant
              and a.employee_id = _employee and a.client_id = _client
              and a.check_out is not null and a.check_out > a.check_in
              and a.check_in >= (_date + _start) at time zone public.tenant_tz(_tenant) - interval '2 hours'
              and a.check_in <= (_date + _end + case when _end <= _start then interval '1 day' else interval '0' end)
                                at time zone public.tenant_tz(_tenant) + interval '2 hours')
      then 'attendance'
    when exists (
           select 1 from public.shift_compliance_records r
            where r.shift_id = _shift and r.tenant_id = _tenant and r.employee_id = _employee
              and r.status = 'completed' and nullif(btrim(coalesce(r.worker_signature, '')), '') is not null)
      then 'compliance_record'
    else 'none' end;
$$;
revoke all on function public._completion_evidence_for(uuid, uuid, uuid, uuid, date, time, time) from public, anon;
grant execute on function public._completion_evidence_for(uuid, uuid, uuid, uuid, date, time, time) to authenticated, service_role;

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

  -- Record what each completion rested on. A server function that says (complete_shift) is taken at its word; from a
  -- login, staff included, the value is never taken from the caller but read from the records here (Q33).
  if new.status = 'completed' and (tg_op = 'INSERT' or old.status is distinct from 'completed') then
    if new.completion_evidence is null or current_user in ('authenticated', 'anon') then
      new.completion_evidence := case when tg_op = 'INSERT' then 'none'
        else public._completion_evidence_for(new.id, new.tenant_id, new.employee_id, new.client_id,
                                             new.shift_date, new.start_time, new.end_time) end;
    end if;
  elsif new.status = 'completed' then
    -- a completed shift's evidence is not a login's to set: it stays, unless the write moves the shift to another
    -- worker, client, organisation or time, when it is read again for the shift as it now is (review round 1)
    if current_user in ('authenticated', 'anon') then
      if (new.employee_id, new.client_id, new.tenant_id, new.shift_date, new.start_time, new.end_time)
         is distinct from (old.employee_id, old.client_id, old.tenant_id, old.shift_date, old.start_time, old.end_time) then
        new.completion_evidence := public._completion_evidence_for(new.id, new.tenant_id, new.employee_id, new.client_id,
                                                                   new.shift_date, new.start_time, new.end_time);
      else
        new.completion_evidence := old.completion_evidence;
      end if;
    end if;
  elsif new.status is distinct from 'completed' then
    new.completion_evidence := null;
  end if;
  return new;
end $$;
revoke all on function public.tg_client_shift_completion_guard() from public, anon, authenticated;
