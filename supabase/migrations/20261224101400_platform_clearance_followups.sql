-- C17B: three follow-ups to the platform clearance rule (20261223235300), from C17's final review. The rule itself is
-- unchanged: from 1 January 2027 a worker providing NDIS supports through the Protector & Care platform needs a current
-- NDIS worker screening clearance (Provider Registration Rules 2018 s 13D(2)-(4), s 32(5)).
--
-- 1. A support recorded after the fact is judged by the clearance in force on its day, not only by today's record.
--    Each worker has one screening record, overwritten on each recording. A worker cleared when they delivered a
--    support, whose record later reads suspended, or "in process" for a renewal, must still have that support
--    completed, claimed and paid. So:
--      * completing a shift that has a check-in record for the same worker is not checked again (the check-in was);
--      * completing one with no check-in evidence, and a check-in row written already checked out (manual timesheet
--        approval, back-entry), pass when either today's record or the screening history
--        (screening_record_events, the state and expiry as recorded by the end of that day) shows a clearance in
--        force on the day.
-- 2. An organisation under the platform's umbrella counts unless its own NDIS registration is verified. Before, an
--    organisation that declared itself 'registered' (which its own admin can do, unverified) dropped out of the rule
--    while still claiming through Protector & Care.
-- 3. The client's segment alone decides whether a support is NDIS. A shift's own segment is editable by staff, so
--    setting it to aged care got an NDIS participant's shift past the rule.

-- ── 2. umbrella organisations ─────────────────────────────────────────────────────────────────────────────────────
-- The 20261223235300 body; only the umbrella clause changes.
create or replace function public._works_through_platform(_employee uuid)
returns boolean
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (
    select 1 from public.employees e
     where e.id = _employee
       and ((e.tenant_id = public._prtcas_tenant_id()
             and (e.subcontractor_entity_id is not null or e.platform_worker
                  or (e.provider_id is not null
                      and not exists (select 1 from public.business_entities xb
                                       where xb.provider_id = e.provider_id and xb.tenant_id = e.tenant_id
                                         and xb.exited_at is not null))))
            or exists (select 1 from public.business_entities b
                        where b.own_tenant_id = e.tenant_id and b.entity_type = 'provider'
                          and b.tenant_id = public._prtcas_tenant_id() and b.exited_at is null)
            or exists (select 1 from public.tenant_registrations r
                        where r.tenant_id = e.tenant_id and r.program = 'ndis'
                          and r.umbrella_tenant_id = public._prtcas_tenant_id()
                          and not (r.status = 'registered' and r.verified_at is not null))));
$$;

-- ── 3. the client's segment decides ───────────────────────────────────────────────────────────────────────────────
-- _segment is kept so the callers (20261223235300) are unchanged, and is ignored.
create or replace function public._support_is_ndis(_client uuid, _segment text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select not exists (
    select 1 from public.clients c
     where c.id = _client
       and lower(btrim(c.segment)) in ('aged_care', 'agedcare', 'aged-care', 'aged care', 'hcp', 'sah',
                                       'support_at_home', 'support-at-home', 'support at home'));
$$;
revoke all on function public._support_is_ndis(uuid, text) from public, anon, authenticated;
comment on function public._support_is_ndis(uuid, text) is
  'True unless the client''s segment is an aged care spelling. The shift''s own segment (second argument) is ignored: '
  'staff can edit it, so it must not take a support out of the platform clearance rule.';

-- ── 1. supports recorded after the fact ───────────────────────────────────────────────────────────────────────────
-- The platform rule for a support already delivered on _on: no reason when today's record, or the screening history
-- as recorded by the end of that day (in the organisation's time zone), shows a clearance in force on the day.
create or replace function public._platform_clearance_gap_on_day(_employee uuid, _on date)
returns text
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select case
    when public._platform_clearance_gap(_employee, _on) is null then null
    when exists (
      select 1
        from (select ev.to_state, ev.expiry_date
                from public.screening_record_events ev
               where ev.employee_id = _employee
                 and ev.recorded_at < ((coalesce(_on, current_date) + 1)::timestamp at time zone public.tenant_tz(ev.tenant_id))
               order by ev.recorded_at desc
               limit 1) last
       where last.to_state = 'cleared' and (last.expiry_date is null or last.expiry_date >= coalesce(_on, current_date)))
    then null
    else public._platform_clearance_gap(_employee, _on)
  end;
$$;
revoke all on function public._platform_clearance_gap_on_day(uuid, date) from public, anon, authenticated;
grant execute on function public._platform_clearance_gap_on_day(uuid, date) to service_role;

-- client_shifts: the 20261223235300 body; only the completion block changes (a check-in record exempts it, and the
-- day's clearance is what counts).
create or replace function public.tg_shift_screening_gate()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare v_reason text;
begin
  if new.employee_id is null then return new; end if;
  -- The platform rule on an NDIS support recorded as delivered without being started here: inserted as completed,
  -- marked completed straight from a booking (or from cancelled), or given another worker once completed. A visit
  -- that went through in_progress was checked when it started, and one with a check-in record for this worker was
  -- checked at check-in. What counts is the clearance in force on the shift's day.
  if coalesce(new.status, '') = 'completed' and public._support_is_ndis(new.client_id, new.segment)
     and (tg_op = 'INSERT' or coalesce(old.status, '') not in ('in_progress', 'completed')
          or new.employee_id is distinct from old.employee_id)
     and not exists (select 1 from public.client_attendance a
                      where a.shift_id = new.id and a.employee_id = new.employee_id and a.check_in is not null) then
    v_reason := public._platform_clearance_gap_on_day(new.employee_id, coalesce(new.shift_date, current_date));
    if v_reason is not null then
      raise exception 'Cannot record this shift as delivered: % (screening gate — no role may override)', v_reason
        using errcode = '23514';
    end if;
  end if;
  -- Historical/administrative edits of dead shifts are not assignments.
  if coalesce(new.status, '') in ('cancelled', 'completed') then return new; end if;
  if tg_op = 'UPDATE' and new.employee_id is not distinct from old.employee_id then
    -- Starting the visit (check-in): the platform rule on the shift's own day. A January shift rostered before the
    -- condition started cannot be started by a worker it now holds back.
    if new.status = 'in_progress' and old.status is distinct from 'in_progress' and public._support_is_ndis(new.client_id, new.segment) then
      v_reason := public._platform_clearance_gap(new.employee_id, coalesce(new.shift_date, current_date));
      if v_reason is not null then
        raise exception 'Cannot start this shift: % (screening gate — no role may override)', v_reason using errcode = '23514';
      end if;
    end if;
    -- A visit already under way was screened at check-in on its real day; re-dating it fixes the record.
    if old.status = 'in_progress' and new.status = 'in_progress' then return new; end if;
    -- Same worker, same day, on a shift that was already a live booking: not an assignment (notes,
    -- status, billing edits). A shift coming back from cancelled or completed, or from an in-progress
    -- visit, is a booking again and is screened — otherwise cancel → move → reinstate gets around it.
    if new.shift_date is not distinct from old.shift_date
       and coalesce(old.status, '') not in ('cancelled', 'completed', 'in_progress') then
      return new;
    end if;
  end if;

  v_reason := public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date));
  if v_reason is null and public._support_is_ndis(new.client_id, new.segment) then
    v_reason := public._platform_clearance_gap(new.employee_id, coalesce(new.shift_date, current_date));
  end if;
  if v_reason is not null then
    raise exception 'Cannot roster this worker: % (screening gate — no role may override; renew the document or choose another worker)',
      v_reason using errcode = '23514';
  end if;
  return new;
end $$;

-- client_attendance: the 20261223235300 body; a row written already checked out (a record after the fact) is judged
-- by the clearance in force on its day. A live check-in (no check-out yet) is judged by today's record, as before.
create or replace function public.tg_attendance_platform_clearance()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_on date; v_client uuid; v_segment text; v_reason text;
begin
  if new.employee_id is null then return new; end if;
  select s.shift_date, s.client_id, s.segment into v_on, v_client, v_segment from public.client_shifts s where s.id = new.shift_id;
  v_client := coalesce(v_client, new.client_id);
  v_on := coalesce(v_on, (coalesce(new.check_in, now()) at time zone public.tenant_tz(new.tenant_id))::date);
  if not public._support_is_ndis(v_client, v_segment) then return new; end if;
  if new.check_out is not null then
    v_reason := public._platform_clearance_gap_on_day(new.employee_id, v_on);
  else
    v_reason := public._platform_clearance_gap(new.employee_id, v_on);
  end if;
  if v_reason is not null then
    raise exception 'Cannot check in: % (screening gate — no role may override)', v_reason using errcode = '23514';
  end if;
  return new;
end; $$;
