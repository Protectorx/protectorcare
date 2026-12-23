-- From 1 January 2027, people who provide NDIS supports through a digital platform need a valid NDIS worker screening
-- clearance before they offer supports on it; they cannot work on application.
--
-- Source (read 23 December 2026): NDIS Commission, "Mandatory registration and transition pathways for NDIS digital
-- platforms", https://www.ndiscommission.gov.au/about-us/ndis-commission-reform-hub/mandatory-registration/mandatory-registration-digital
-- (last updated 8 September 2026), and its transition pathway pages .../mandatory-registration-digital/digital-1, -2,
-- -3 (digital-1 last updated 1 September 2026): new conditions of registration for group 0137 (providing an NDIS
-- digital platform service) from 1 January 2027. "People providing supports via a digital platform" are those who use
-- it to provide NDIS supports that can be provided under participants' plans. The owner confirmed (23 December 2026)
-- that ProtectorCare, operated by Protector & Care (the platform organisation, tenants.is_platform), is one.
--
-- Until now worker_compliance_gap blocked only the barred, suspended, excluded and expired states and a lapsed
-- clearance: an application in process ('in_process_s14') passed, and so did a worker with no screening record unless
-- the organisation had turned on screening_record_required.
--
-- WHO IS A PLATFORM WORKER (_works_through_platform):
--   * a worker of a Protector & Care subcontractor's space (employees.subcontractor_entity_id, held in the platform
--     organisation);
--   * a worker of a subcontractor that still runs its own organisation under the platform (a provider business entity
--     of the platform organisation, with own_tenant_id, not exited);
--   * any other worker of the platform organisation that platform staff mark (employees.platform_worker), for example
--     an independent worker engaged directly. Only platform staff (or the service role) can set or clear the mark.
-- The derived cases cannot be switched off by anyone: a subcontractor's own admin cannot take their workers out.
--
-- THE RULE: for a support on or after 1 January 2027 (the shift's own date), a platform worker needs a screening
-- record in state 'cleared' whose expiry has not passed. Anything else (no record, in process, any other state)
-- refuses. worker_compliance_gap is the one predicate every assignment path calls (the client_shifts and
-- sil_coverage_shifts triggers, offers and their acceptance, swaps, capacity, roster flags, the worker app's board
-- and clock-in), so this covers all of them, and its reason is what the roster and offer screens show.
--
-- Shifts already rostered for January are not cancelled: the roster flags show them, and clock-in refuses on the day.

-- ── 1. the mark ────────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.employees add column if not exists platform_worker boolean not null default false;
comment on column public.employees.platform_worker is
  'Marked by Protector & Care staff: this worker of the platform organisation provides NDIS supports through the '
  'platform (e.g. an independent worker). Subcontractor workers count without it. Platform workers need a current '
  'NDIS worker screening clearance from 1 Jan 2027 (worker_compliance_gap).';

create or replace function public.tg_employees_platform_worker_guard()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_platform uuid := public._prtcas_tenant_id();
begin
  if tg_op = 'UPDATE' and new.platform_worker is not distinct from old.platform_worker then return new; end if;
  if tg_op = 'INSERT' and not new.platform_worker then return new; end if;
  if new.platform_worker and new.tenant_id is distinct from v_platform then
    raise exception 'only a worker of the Protector & Care platform organisation can be marked as a platform worker'
      using errcode = '22023';
  end if;
  -- No session: the service role or a migration. Otherwise platform staff only.
  if v_uid is not null and not (
       public.has_role(v_uid, 'platform_admin'::public.app_role)
       or (public.is_tenant_staff(v_uid) and public.get_user_tenant_id(v_uid) is not distinct from v_platform
           and not public.current_user_is_auditor())) then
    raise exception 'only Protector & Care staff can mark or unmark a platform worker' using errcode = '42501';
  end if;
  return new;
end; $$;
revoke all on function public.tg_employees_platform_worker_guard() from public, anon, authenticated;
drop trigger if exists employees_platform_worker_guard on public.employees;
create trigger employees_platform_worker_guard
  before insert or update of platform_worker on public.employees
  for each row execute function public.tg_employees_platform_worker_guard();

-- ── 2. who is a platform worker ────────────────────────────────────────────────────────────────────────────────────
create or replace function public._works_through_platform(_employee uuid)
returns boolean
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (
    select 1 from public.employees e
     where e.id = _employee
       and ((e.tenant_id = public._prtcas_tenant_id() and (e.subcontractor_entity_id is not null or e.platform_worker))
            or exists (select 1 from public.business_entities b
                        where b.own_tenant_id = e.tenant_id and b.entity_type = 'provider'
                          and b.tenant_id = public._prtcas_tenant_id() and b.exited_at is null)));
$$;
revoke all on function public._works_through_platform(uuid) from public, anon, authenticated;
grant execute on function public._works_through_platform(uuid) to service_role;
comment on function public._works_through_platform(uuid) is
  'True for a worker who provides NDIS supports through the Protector & Care digital platform: a subcontractor''s worker '
  '(space or own organisation, not exited) or a worker platform staff marked (employees.platform_worker).';

-- The date the condition starts (NDIS Commission, group 0137 conditions of registration).
create or replace function public._platform_clearance_from()
returns date language sql immutable set search_path to 'pg_catalog' as $$ select date '2027-01-01' $$;
revoke all on function public._platform_clearance_from() from public, anon;
grant execute on function public._platform_clearance_from() to authenticated, service_role;

-- ── 3. the one predicate, with the platform rule ───────────────────────────────────────────────────────────────────
-- Body as defined in 20260907120000_phaseC4_screening_state_machine.sql, plus the platform case; grants as set by
-- 20261028130000_cross_tenant_function_guards.sql (SECURITY DEFINER callers and the service role only).
create or replace function public.worker_compliance_gap(_employee uuid, _on date default current_date)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select case
    -- A blocking STATE bites immediately — a mid-term suspension must never
    -- wait for a recorded expiry date to pass.
    when exists (
      select 1 from public.screening_records s
       where s.employee_id = _employee
         and (s.state in ('interim_bar', 'suspended', 'excluded', 'expired')
              or (s.state = 'cleared' and s.expiry_date is not null and s.expiry_date < _on))
    ) then 'the worker''s NDIS screening clearance is barred, suspended, excluded or expired'
    -- Platform workers from 1 January 2027: a current clearance, never an application in process or no record.
    when coalesce(_on, current_date) >= public._platform_clearance_from()
     and public._works_through_platform(_employee)
     and not exists (
      select 1 from public.screening_records s
       where s.employee_id = _employee and s.state = 'cleared'
         and (s.expiry_date is null or s.expiry_date >= coalesce(_on, current_date))
    ) then 'from 1 January 2027 a worker providing NDIS supports through the Protector & Care platform needs a current NDIS worker screening clearance; an application in process is not enough'
    when exists (
      select 1 from public.document_compliance d
       where d.employee_id = _employee
         and d.blocks_shifts = true
         and (d.status is null
              or d.status not in ('valid', 'verified', 'approved')
              or (d.expiry_date is not null and d.expiry_date < _on))
    ) then 'a required screening/compliance document is missing, invalid or expired'
    -- Presence becomes mandatory per tenant, when the tenant is ready.
    when exists (
      select 1 from public.employees e
       join public.tenant_settings ts on ts.tenant_id = e.tenant_id
       where e.id = _employee
         and coalesce(ts.settings->>'screening_record_required', '') in ('true', 'on', '1')
         and not exists (select 1 from public.screening_records s2 where s2.employee_id = _employee)
    ) then 'no verified NDIS worker-screening record on file (this organisation requires one before rostering)'
  end;
$$;
revoke execute on function public.worker_compliance_gap(uuid, date) from public, anon, authenticated;
grant  execute on function public.worker_compliance_gap(uuid, date) to service_role;

-- ── 4. who is affected, for the organisation's staff ───────────────────────────────────────────────────────────────
-- Each active worker of the caller's organisation who works through the platform, their screening state, and whether
-- they can be rostered for a support on the given day (default: 1 January 2027).
create or replace function public.platform_worker_clearance(_on date default null)
returns table (employee_id uuid, full_name text, platform_worker boolean, marked boolean, screening_state text,
               expiry_date date, ready boolean, reason text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_on date := coalesce(_on, public._platform_clearance_from());
begin
  if v_uid is null or public.current_user_is_auditor() or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised: office staff only' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  return query
    select e.id, e.full_name, true, e.platform_worker, s.state, s.expiry_date,
           public.worker_compliance_gap(e.id, v_on) is null, public.worker_compliance_gap(e.id, v_on)
      from public.employees e
      left join public.screening_records s on s.employee_id = e.id
     where e.tenant_id = v_tenant and e.deleted_at is null and coalesce(e.is_active, true)
       and public._works_through_platform(e.id)
     order by (public.worker_compliance_gap(e.id, v_on) is null), e.full_name;
end; $$;
revoke all on function public.platform_worker_clearance(date) from public, anon;
grant execute on function public.platform_worker_clearance(date) to authenticated;
comment on function public.platform_worker_clearance(date) is
  'Office staff: the organisation''s platform workers, their NDIS screening state, and whether they can be rostered on '
  'the day (default 1 Jan 2027, when the platform clearance condition starts). Not-ready workers first.';
