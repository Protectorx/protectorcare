-- BR-1 space rework, step 3: a space books and changes shifts for its allocated clients with its own workers.
--
--   sub_book_shift    — a visit for one of the space's allocated clients, within an approved service scope, with one
--                       of its own workers (the existing screening gate still refuses an uncleared worker).
--   sub_change_shift  — reschedule, reassign or cancel an upcoming, not-yet-completed visit in its own partition.
-- Legacy own-tenant workspaces keep booking directly in their tenant (unchanged).
--
-- Two guards that the space model needs on PRTCAS's side:
--   * a space's worker can't be rostered onto a PRTCAS shift outside that space's partition;
--   * a space's workers are never paid through PRTCAS payroll (they are paid by their subcontractor) — the payroll
--     engine leaves them out and payroll_entries refuses them.

-- ── 1. partition guard: also refuse a space worker on a non-space (PRTCAS) shift ─────────────────
create or replace function public.tg_subcontractor_space_rows()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare e public.business_entities;
begin
  if new.subcontractor_entity_id is null then
    if tg_table_name = 'client_shifts' then   -- (nested: an employees row has no employee_id field)
      if new.employee_id is not null
         and exists (select 1 from public.employees w where w.id = new.employee_id and w.subcontractor_entity_id is not null) then
        raise exception 'subcontractor_space_partition: that worker belongs to a PRTCAS subcontractor and can only work its own visits'
          using errcode = 'check_violation';
      end if;
    end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.subcontractor_entity_id is not null and new.subcontractor_entity_id <> old.subcontractor_entity_id then
    raise exception 'subcontractor_space_partition: a row can''t be moved from one subcontractor''s space to another''s' using errcode = 'check_violation';
  end if;
  select * into e from public.business_entities where id = new.subcontractor_entity_id;
  if e.id is null or e.entity_type <> 'provider' or e.exited_at is not null then
    raise exception 'subcontractor_space_partition: not an operating PRTCAS care-provider subcontractor' using errcode = 'check_violation';
  end if;
  if new.tenant_id is distinct from public._prtcas_tenant_id() or e.tenant_id is distinct from new.tenant_id then
    raise exception 'subcontractor_space_partition: a subcontractor''s space lives in the PRTCAS tenant' using errcode = 'check_violation';
  end if;
  if tg_table_name = 'client_shifts' then
    if not public._subcontractor_may_deliver(e.provider_id) or e.provider_id is null then
      raise exception 'subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it'
        using errcode = 'check_violation';
    end if;
    if not exists (select 1 from ndis.provider_allocations pa where pa.provider_id = e.provider_id and pa.participant_id = new.client_id and pa.status = 'active') then
      raise exception 'subcontractor_space_partition: that client is not allocated to this subcontractor' using errcode = 'check_violation';
    end if;
    if new.employee_id is not null and not exists (
         select 1 from public.employees w where w.id = new.employee_id and w.subcontractor_entity_id = new.subcontractor_entity_id) then
      raise exception 'subcontractor_space_partition: the worker is not one of this subcontractor''s workers' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end; $$;

-- ── 2. a space's workers are not PRTCAS payroll ───────────────────────────────────────────────────
create or replace function public.tg_payroll_entries_no_space_workers()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if exists (select 1 from public.employees w where w.id = new.employee_id and w.subcontractor_entity_id is not null) then
    raise exception 'subcontractor_space_worker_not_prtcas_payroll: this worker is paid by their subcontractor, not through PRTCAS payroll'
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;
revoke all on function public.tg_payroll_entries_no_space_workers() from public, anon, authenticated;
drop trigger if exists payroll_entries_no_space_workers on public.payroll_entries;
create trigger payroll_entries_no_space_workers before insert or update of employee_id on public.payroll_entries
  for each row execute function public.tg_payroll_entries_no_space_workers();

-- ── 3. booking and changing visits from the space ────────────────────────────────────────────────
create or replace function public._my_space_entity_for_writes()
returns public.business_entities language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare e public.business_entities;
begin
  select * into e from public.business_entities where id = public._my_subcontractor_entity();
  if e.id is null then raise exception 'not_authorised'; end if;
  if e.own_tenant_id is not null then raise exception 'legacy_workspace_books_in_its_tenant'; end if;
  if e.status <> 'active' or e.exited_at is not null then raise exception 'subcontractor_not_active'; end if;
  return e;
end; $$;
revoke all on function public._my_space_entity_for_writes() from public, anon, authenticated;

create or replace function public.sub_book_shift(_client_id uuid, _employee_id uuid, _shift_date date, _start time, _end time,
                                                 _service_type text, _support_item text default null, _recurrence text default null)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); e public.business_entities; v_seg text; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  e := public._my_space_entity_for_writes();
  if not exists (select 1 from public._sub_client_pairs(e.id) p where p.client_id = _client_id) then raise exception 'client_not_yours'; end if;
  if not exists (select 1 from public.get_my_subcontractor_client_scopes() sc where sc.client_id = _client_id) then
    raise exception 'no_approved_scope';
  end if;
  if _shift_date is null or _shift_date < current_date then raise exception 'date_in_past'; end if;
  if _start is null or _end is null or _end <= _start then raise exception 'invalid_times'; end if;
  if coalesce(btrim(_service_type), '') = '' and coalesce(btrim(_support_item), '') = '' then raise exception 'service_required'; end if;
  if _recurrence is not null and _recurrence not in ('weekly', 'fortnightly', 'monthly') then raise exception 'invalid_recurrence'; end if;
  if not exists (select 1 from public.employees w where w.id = _employee_id and w.subcontractor_entity_id = e.id and w.is_active and w.deleted_at is null) then
    raise exception 'worker_not_yours';
  end if;
  select coalesce(c.segment::text, 'ndis') into v_seg from public.clients c where c.id = _client_id;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment,
                                    service_type, ndis_support_item_number, is_recurring, recurrence_pattern, subcontractor_entity_id)
  values (e.tenant_id, _client_id, _employee_id, _shift_date, _start, _end, 'scheduled', v_seg,
          nullif(btrim(_service_type), ''), nullif(btrim(_support_item), ''), _recurrence is not null, _recurrence, e.id)
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (e.tenant_id, v_uid, 'sub_space_shift_booked', 'client_shifts', v_id,
          jsonb_build_object('entity_id', e.id, 'client_id', _client_id, 'employee_id', _employee_id, 'shift_date', _shift_date));
  return v_id;
end; $$;
revoke all on function public.sub_book_shift(uuid, uuid, date, time, time, text, text, text) from public, anon;
grant execute on function public.sub_book_shift(uuid, uuid, date, time, time, text, text, text) to authenticated;

create or replace function public.sub_change_shift(_shift_id uuid, _shift_date date default null, _start time default null, _end time default null,
                                                   _employee_id uuid default null, _cancel boolean default false, _reason text default null)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); e public.business_entities; s public.client_shifts;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  e := public._my_space_entity_for_writes();
  select * into s from public.client_shifts where id = _shift_id and subcontractor_entity_id = e.id for update;
  if s.id is null then raise exception 'shift_not_yours'; end if;
  if s.status in ('completed', 'cancelled') or s.shift_date < current_date then raise exception 'shift_not_changeable'; end if;
  if exists (select 1 from public.client_attendance a where a.shift_id = s.id and a.check_in is not null) then raise exception 'visit_already_started'; end if;
  if _cancel then
    if coalesce(length(btrim(_reason)), 0) < 3 then raise exception 'reason_required'; end if;
    update public.client_shifts set status = 'cancelled',
           notes = left(coalesce(notes || E'\n', '') || 'Cancelled by subcontractor: ' || btrim(_reason), 4000), updated_at = now()
     where id = s.id;
  else
    if coalesce(_shift_date, s.shift_date) < current_date then raise exception 'date_in_past'; end if;
    if coalesce(_end, s.end_time::time) <= coalesce(_start, s.start_time::time) then raise exception 'invalid_times'; end if;
    if _employee_id is not null and not exists (select 1 from public.employees w where w.id = _employee_id and w.subcontractor_entity_id = e.id
                                                  and w.is_active and w.deleted_at is null) then
      raise exception 'worker_not_yours';
    end if;
    update public.client_shifts set shift_date = coalesce(_shift_date, shift_date), start_time = coalesce(_start, start_time),
           end_time = coalesce(_end, end_time), employee_id = coalesce(_employee_id, employee_id), updated_at = now()
     where id = s.id;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (e.tenant_id, v_uid, case when _cancel then 'sub_space_shift_cancelled' else 'sub_space_shift_changed' end, 'client_shifts', s.id,
          jsonb_build_object('shift_date', s.shift_date, 'start', s.start_time, 'end', s.end_time, 'employee_id', s.employee_id),
          jsonb_build_object('shift_date', _shift_date, 'start', _start, 'end', _end, 'employee_id', _employee_id, 'cancel', _cancel, 'reason', _reason));
end; $$;
revoke all on function public.sub_change_shift(uuid, date, time, time, uuid, boolean, text) from public, anon;
grant execute on function public.sub_change_shift(uuid, date, time, time, uuid, boolean, text) to authenticated;
