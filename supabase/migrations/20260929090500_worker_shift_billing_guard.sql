-- Owner decision C (2026-09-27): "Workers cannot edit their own shift's date, times, client,
-- classification or price." Verifying it found that trg_client_shift_worker_pay_guard
-- (20260929050000) covered date, times, client, classification, sleepover/broken flags and
-- unit_price, but a worker signed in to the web app could still change, on their OWN shift:
--   * ndis_support_item_number and service_type: these pick the catalogue price and the umbrella
--     fee tier that bill_completed_shift charges, so they ARE the price when unit_price is null;
--   * segment and care_plan_id: which funding the shift debits;
--   * status -> 'approved' and approved_by: self-approval of their own timesheet;
--   * authorization_status / coordinator_authorized_* / provider_authorized_*: self-authorisation;
--   * is_locked / locked_at / shift_pay_locked(_at): lock flags set by billing and payroll;
--   * subcontractor_liability, delivered_by_entity_id, regulatory_override, day_type,
--     allowances_json, mileage_verified.
-- A worker could also INSERT a shift for themselves already carrying a price, support item,
-- approval or lock.
--
-- This replaces the guard function in place (same trigger). Rules for a web-signed-in worker
-- (my_employee_id() is set and the caller is not manager / company admin / platform admin):
--   INSERT: may not create a shift that is completed/approved (as before) or that carries any of
--           the fields above, unit_price or approved_by.
--   UPDATE of their own shift: none of the roster fields (as before) nor the fields above may
--           change, and status may not move into or out of 'approved'.
-- Writes made by server code are not checked: bill_my_completed_shift / bill_completed_shift set
-- is_locked and subcontractor_liability while auth.uid() is still the worker. The guard is therefore
-- SECURITY INVOKER and only checks statements executed as the API roles (current_user
-- 'authenticated' / 'anon'): a worker's own PostgREST write always runs as 'authenticated', while an
-- UPDATE issued inside a SECURITY DEFINER function runs as that function's owner. Writes nested in
-- another trigger (pg_trigger_depth() > 1) are also server writes. Worker-mobile PIN sessions have no auth.uid() (my_employee_id()
-- is null) and write only through their RPCs, as before. Everything a worker legitimately does
-- (start, complete, notes, mileage, compliance/sync status, check-in times on client_attendance)
-- is untouched.

create or replace function public.tg_client_shift_worker_pay_guard()
returns trigger
language plpgsql
volatile
security invoker
set search_path = public, pg_catalog
as $$
declare v_emp uuid;
begin
  if current_user not in ('authenticated', 'anon') or pg_trigger_depth() > 1 then return new; end if;
  v_emp := public.my_employee_id();
  if v_emp is null or public.is_tenant_staff(auth.uid()) then return new; end if;
  if tg_op = 'INSERT' then
    if new.status in ('completed', 'approved') then
      raise exception 'workers cannot record a shift as already completed — complete it from the shift itself'
        using errcode = '42501';
    end if;
    if new.unit_price is not null or new.ndis_support_item_number is not null or new.approved_by is not null
       or coalesce(new.is_locked, false) or coalesce(new.shift_pay_locked, false)
       or new.coordinator_authorized_by is not null or new.provider_authorized_by is not null
       or coalesce(new.subcontractor_liability, false) or new.delivered_by_entity_id is not null
       or coalesce(new.regulatory_override, false) or coalesce(new.mileage_verified, false)
       or new.authorization_status is distinct from 'pending' and new.authorization_status is not null then
      raise exception 'workers cannot set the price, support item, approval, authorisation or lock of a shift — the office sets these'
        using errcode = '42501';
    end if;
    return new;
  end if;
  if old.employee_id is distinct from v_emp then return new; end if;
  if new.shift_date is distinct from old.shift_date or new.start_time is distinct from old.start_time
     or new.end_time is distinct from old.end_time or new.schads_level is distinct from old.schads_level
     or new.is_sleepover is distinct from old.is_sleepover or new.is_broken_shift is distinct from old.is_broken_shift
     or new.unit_price is distinct from old.unit_price or new.client_id is distinct from old.client_id then
    raise exception 'workers cannot change the date, times, client, classification, sleepover/broken-shift flags or price of their shift — ask the office to change the roster'
      using errcode = '42501';
  end if;
  if new.ndis_support_item_number is distinct from old.ndis_support_item_number
     or new.service_type is distinct from old.service_type
     or new.segment is distinct from old.segment
     or new.care_plan_id is distinct from old.care_plan_id
     or new.delivered_by_entity_id is distinct from old.delivered_by_entity_id
     or new.subcontractor_liability is distinct from old.subcontractor_liability
     or new.regulatory_override is distinct from old.regulatory_override
     or new.day_type is distinct from old.day_type
     or new.allowances_json is distinct from old.allowances_json
     or new.mileage_verified is distinct from old.mileage_verified then
    raise exception 'workers cannot change the support item, service type, funding, provider or allowances of their shift — ask the office'
      using errcode = '42501';
  end if;
  if new.approved_by is distinct from old.approved_by
     or (new.status = 'approved') is distinct from (old.status = 'approved')
     or new.is_locked is distinct from old.is_locked or new.locked_at is distinct from old.locked_at
     or new.shift_pay_locked is distinct from old.shift_pay_locked or new.shift_pay_locked_at is distinct from old.shift_pay_locked_at
     or new.authorization_status is distinct from old.authorization_status
     or new.coordinator_authorized_by is distinct from old.coordinator_authorized_by
     or new.coordinator_authorized_at is distinct from old.coordinator_authorized_at
     or new.provider_authorized_by is distinct from old.provider_authorized_by
     or new.provider_authorized_at is distinct from old.provider_authorized_at then
    raise exception 'workers cannot approve, authorise or lock their own shift'
      using errcode = '42501';
  end if;
  return new;
end $$;

revoke execute on function public.tg_client_shift_worker_pay_guard() from public, anon, authenticated;
