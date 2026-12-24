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
--   * a worker of the platform organisation linked to a subcontractor or umbrella provider (employees.provider_id;
--     NULL means in-house staff), unless that provider's subcontractor has exited;
--   * a worker of a subcontractor that still runs its own organisation under the platform (a provider business entity
--     of the platform organisation, with own_tenant_id, not exited);
--   * a worker of an organisation declared unregistered for NDIS under the platform's umbrella (tenant_registrations:
--     it claims through Protector & Care);
--   * any other worker of the platform organisation that platform staff mark (employees.platform_worker), for example
--     an independent worker engaged directly. Only platform staff (or the service role) can set or clear the mark.
-- A subcontractor's own admin cannot take their workers out. Platform staff can (they manage subcontractor spaces and
-- exits), as they always could.
--
-- THE RULE (_platform_clearance_gap): for an NDIS support on or after 1 January 2027 (the support's own date), a
-- platform worker needs a screening record in state 'cleared' whose expiry has not passed. Anything else (no record,
-- in process, any other state) refuses. Aged care supports are not covered: the condition is about NDIS supports
-- (_support_is_ndis: neither the shift nor its client carries an aged care segment).
--
-- Rules 2018 (F2018L00631, compilation of 1 July 2026, read 24 December 2026), s 13D(2)-(4): the platform provider
-- must not let a person represent via the platform that they can provide supports unless the person has given it
-- evidence that they, and each individual they employ or engage to provide those supports, hold a clearance: a
-- decision under an NDIS worker screening law, on their application, that clears them, and that is in force. Under
-- s 32(5) the amendments of item 9 of Schedule 1 of the 2026 amending Rules (F2026L00802) apply to providing a
-- digital platform service on or after 1 January 2027.
-- worker_compliance_gap (worker-level, no client) is NOT changed; the rule is applied where the support is known:
--   * client_shifts (tg_shift_screening_gate): rostering, offers and their acceptance, swaps, the subcontractor space
--     and own-organisation rosters, the shift import all write here; and a shift being started (status to
--     in_progress, as check-in does) is checked again, so a January shift rostered earlier cannot be started;
--   * sil_coverage_shifts (tg_sil_coverage_screening_gate; SIL is NDIS);
--   * client_attendance inserts (web check-in writes here directly);
--   * the roster flags (_roster_flags), so a January shift already rostered shows why it can't go ahead.
-- The refusal's reason is what the roster and offer screens show.

-- ── 1. the mark ────────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.employees add column if not exists platform_worker boolean not null default false;
comment on column public.employees.platform_worker is
  'Marked by Protector & Care staff: this worker of the platform organisation provides NDIS supports through the '
  'platform (e.g. an independent worker). Subcontractor workers count without it. Platform workers need a current '
  'NDIS worker screening clearance for NDIS supports from 1 Jan 2027 (_platform_clearance_gap).';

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
                        where r.tenant_id = e.tenant_id and r.program = 'ndis' and r.status = 'unregistered'
                          and r.umbrella_tenant_id = public._prtcas_tenant_id())));
$$;
revoke all on function public._works_through_platform(uuid) from public, anon, authenticated;
grant execute on function public._works_through_platform(uuid) to service_role;
comment on function public._works_through_platform(uuid) is
  'True for a worker who provides NDIS supports through the Protector & Care digital platform: a subcontractor''s worker '
  '(space, provider-linked, or own organisation; not exited), a worker of an organisation unregistered for NDIS under '
  'the platform''s umbrella, or a worker platform staff marked (employees.platform_worker).';

-- The date the condition starts (NDIS Commission, group 0137 conditions of registration).
create or replace function public._platform_clearance_from()
returns date language sql immutable set search_path to 'pg_catalog' as $$ select date '2027-01-01' $$;
revoke all on function public._platform_clearance_from() from public, anon;
grant execute on function public._platform_clearance_from() to authenticated, service_role;

-- ── 3. the rule, where the support is known ────────────────────────────────────────────────────────────────────────
-- The reason when a platform worker may not provide an NDIS support on the day; NULL when they may (or it is not a
-- platform worker, or the day is before the condition starts).
create or replace function public._platform_clearance_gap(_employee uuid, _on date)
returns text
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select case
    when coalesce(_on, current_date) >= public._platform_clearance_from()
     and public._works_through_platform(_employee)
     and not exists (
      select 1 from public.screening_records s
       where s.employee_id = _employee and s.state = 'cleared'
         and (s.expiry_date is null or s.expiry_date >= coalesce(_on, current_date)))
    then 'from 1 January 2027 a worker providing NDIS supports through the Protector & Care platform needs a current NDIS worker screening clearance; an application in process is not enough'
  end;
$$;
revoke all on function public._platform_clearance_gap(uuid, date) from public, anon, authenticated;
grant execute on function public._platform_clearance_gap(uuid, date) to service_role;

-- NDIS supports only: a support is aged care when the shift or its client carries any aged care spelling (the same
-- list as src/lib/segment-config.ts and 20260811110000); anything else is NDIS, the app's default segment.
create or replace function public._support_is_ndis(_client uuid, _segment text)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select not exists (
    select 1 from (select lower(btrim(_segment)) as v
                   union all
                   select lower(btrim(c.segment)) from public.clients c where c.id = _client) x
     where x.v in ('aged_care', 'agedcare', 'aged-care', 'aged care', 'hcp', 'sah',
                   'support_at_home', 'support-at-home', 'support at home'));
$$;
revoke all on function public._support_is_ndis(uuid, text) from public, anon, authenticated;

-- The platform rule for one rostered shift (the roster flags' view of it).
create or replace function public._platform_shift_gap(_shift uuid)
returns text
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select case when s.employee_id is not null and public._support_is_ndis(s.client_id, s.segment)
              then public._platform_clearance_gap(s.employee_id, s.shift_date) end
    from public.client_shifts s where s.id = _shift;
$$;
revoke all on function public._platform_shift_gap(uuid) from public, anon, authenticated;

-- client_shifts: the 20261028120000 body, plus the platform rule on every booking of an NDIS support, and again when a
-- shift is started (to in_progress), which the "same worker, same day" shortcut used to wave through.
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
  -- that went through in_progress was checked when it started.
  if coalesce(new.status, '') = 'completed' and public._support_is_ndis(new.client_id, new.segment)
     and (tg_op = 'INSERT' or coalesce(old.status, '') not in ('in_progress', 'completed')
          or new.employee_id is distinct from old.employee_id) then
    v_reason := public._platform_clearance_gap(new.employee_id, coalesce(new.shift_date, current_date));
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

-- sil_coverage_shifts: the 20261028120000 body, plus the platform rule (SIL is an NDIS support).
create or replace function public.tg_sil_coverage_screening_gate()
returns trigger
language plpgsql
security definer
set search_path = public, pg_catalog
as $$
declare v_reason text;
begin
  if new.employee_id is null then return new; end if;
  if new.status in ('cancelled', 'completed') then return new; end if;
  -- Same worker, same day, already a live booking: not an assignment. Coming back from cancelled or
  -- completed is a booking again.
  if tg_op = 'UPDATE' and new.employee_id is not distinct from old.employee_id
     and new.shift_date is not distinct from old.shift_date
     and coalesce(old.status, '') not in ('cancelled', 'completed') then
    return new;
  end if;
  v_reason := coalesce(public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date)),
                       public._platform_clearance_gap(new.employee_id, coalesce(new.shift_date, current_date)));
  if v_reason is not null then
    raise exception 'Cannot roster this worker on the house: % (screening gate — no role may override)',
      v_reason using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end $$;

-- client_attendance: web check-in inserts here directly. The day is the shift's, or the check-in's in the
-- organisation's time zone. Also when a row is given another worker, client or shift.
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
  v_reason := public._platform_clearance_gap(new.employee_id, v_on);
  if v_reason is not null then
    raise exception 'Cannot check in: % (screening gate — no role may override)', v_reason using errcode = '23514';
  end if;
  return new;
end; $$;
revoke all on function public.tg_attendance_platform_clearance() from public, anon, authenticated;
drop trigger if exists attendance_platform_clearance on public.client_attendance;
create trigger attendance_platform_clearance
  before insert or update of employee_id, client_id, shift_id on public.client_attendance
  for each row execute function public.tg_attendance_platform_clearance();

-- The roster flags (20261028120000): the compliance flag also shows the platform rule, so a January shift already
-- rostered says why it cannot go ahead. Patched in place; each replacement must apply exactly once. Production's
-- copies of many functions are stored with CRLF line endings and the anchors are written with LF, so the fetched
-- definition is normalised to LF first (the patched function then has LF, as built from the files).
do $$
declare d text; n int;
begin
  d := replace(pg_get_functiondef('public._roster_flags(uuid,date)'::regprocedure), E'\r\n', E'\n');
  select count(*) into n from regexp_matches(d, 'public\.worker_compliance_gap\(w\.employee_id, w\.shift_date\)', 'g');
  if n <> 2 then raise exception 'C17: _roster_flags compliance patch expected 2 matches, found %', n; end if;
  d := replace(d, 'public.worker_compliance_gap(w.employee_id, w.shift_date)',
                  'coalesce(public.worker_compliance_gap(w.employee_id, w.shift_date), public._platform_shift_gap(w.id))');
  execute d;
end $$;

-- ── 3b. offers: a worker the rule holds back is not offered the shift ─────────────────────────────────────────────
-- The condition is about who may hold themselves out on the platform as able to provide supports, so a worker it
-- holds back must not see or be sent an offer for an NDIS shift, not only be refused when accepting one.

-- The rule for one worker on one shift: the shift's day and client, any worker (not only the one rostered).
create or replace function public._platform_offer_gap(_employee uuid, _shift uuid)
returns text
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select case when _employee is not null and public._support_is_ndis(s.client_id, s.segment)
              then public._platform_clearance_gap(_employee, s.shift_date) end
    from public.client_shifts s where s.id = _shift;
$$;
revoke all on function public._platform_offer_gap(uuid, uuid) from public, anon, authenticated;
grant execute on function public._platform_offer_gap(uuid, uuid) to service_role;

-- No pending offer to such a worker, whoever writes it (staff broadcast, the client portal's re-offer, a direct write).
create or replace function public.tg_shift_offers_platform_clearance()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_reason text;
begin
  if new.status is distinct from 'pending' then return new; end if;
  v_reason := public._platform_offer_gap(new.offered_to_employee_id, new.shift_id);
  if v_reason is not null then
    raise exception 'Cannot offer this shift: % (screening gate — no role may override)', v_reason using errcode = '23514';
  end if;
  return new;
end; $$;
revoke all on function public.tg_shift_offers_platform_clearance() from public, anon, authenticated;
drop trigger if exists shift_offers_platform_clearance on public.shift_offers;
create trigger shift_offers_platform_clearance
  before insert or update of status on public.shift_offers
  for each row execute function public.tg_shift_offers_platform_clearance();

-- The paths that choose whom to offer or suggest a shift to, patched in place on their live definitions; each
-- replacement must apply exactly as often as stated, or the migration stops.
--   broadcast_shift_offer (20260809120000): skips such a worker and says how many it held back ('held_back');
--   expire_stale_shift_offers (20260807104000, hourly cron): also expires a pending offer the rule now holds back
--     (offered before the condition, or before the clearance lapsed), so it leaves the worker's offer lists and the
--     client portal can re-offer the shift;
--   _mportal_offer_next (20260928150000, the client portal's re-offer) and suggest_roster_fills (20260927160000):
--     never pick such a worker;
--   _swap_blocker (20261028120000): a swap onto such a worker gives the reason.
do $$
declare r record; d text; n int;
begin
  for r in
    select * from (values
      (1, 'public.broadcast_shift_offer(uuid,uuid[],text,timestamp with time zone)',
          'v_expires timestamptz;',
          'v_expires timestamptz; v_held int := 0;', 1),
      (2, 'public.broadcast_shift_offer(uuid,uuid[],text,timestamp with time zone)',
          E'and o.offered_to_employee_id = e and o.status = ''pending'');\n',
          E'and o.offered_to_employee_id = e and o.status = ''pending'');\n'
          || E'    -- the platform clearance rule (20261223235300): a worker it holds back is not offered the shift\n'
          || E'    if public._platform_offer_gap(e, p_shift_id) is not null then v_held := v_held + 1; continue; end if;\n', 1),
      (3, 'public.broadcast_shift_offer(uuid,uuid[],text,timestamp with time zone)',
          'jsonb_build_object(''offered'', v_n, ''expires_at'', v_expires)',
          'jsonb_build_object(''offered'', v_n, ''expires_at'', v_expires, ''held_back'', v_held)', 2),
      (4, 'public.expire_stale_shift_offers()',
          E'and (expires_at <= now() or (expires_at is null and offered_at < now() - interval ''7 days''))\n',
          E'and (expires_at <= now() or (expires_at is null and offered_at < now() - interval ''7 days'')\n'
          || E'           or public._platform_offer_gap(offered_to_employee_id, shift_id) is not null)\n', 1),
      (5, 'public._mportal_offer_next(uuid,uuid)',
          'and public.worker_compliance_gap(e.id, s.shift_date) is null',
          'and coalesce(public.worker_compliance_gap(e.id, s.shift_date), public._platform_offer_gap(e.id, s.id)) is null', 1),
      (6, 'public.suggest_roster_fills()',
          'and public.worker_compliance_gap(e.id, rec.shift_date) is null',
          'and coalesce(public.worker_compliance_gap(e.id, rec.shift_date), public._platform_offer_gap(e.id, rec.id)) is null', 1),
      (7, 'public._swap_blocker(uuid,uuid,uuid)',
          E'    return v_name || '': '' || public.worker_compliance_gap(_emp, s.shift_date);\n  end if;\n',
          E'    return v_name || '': '' || public.worker_compliance_gap(_emp, s.shift_date);\n  end if;\n'
          || E'  if public._platform_offer_gap(_emp, s.id) is not null then\n'
          || E'    return v_name || '': '' || public._platform_offer_gap(_emp, s.id);\n  end if;\n', 1)
    ) as t(ord, sig, old, new, want)
    order by ord
  loop
    d := replace(pg_get_functiondef(r.sig::regprocedure), E'\r\n', E'\n');   -- CRLF in production: see _roster_flags above
    n := (length(d) - length(replace(d, r.old, ''))) / length(r.old);
    if n <> r.want then
      raise exception 'C17: patch % of % expected % match(es), found %', r.ord, r.sig, r.want, n;
    end if;
    execute replace(d, r.old, r.new);
  end loop;
end $$;

-- ── 4. who is affected, for the organisation's staff ───────────────────────────────────────────────────────────────
-- Each active worker of the caller's organisation who works through the platform, their screening state, and whether
-- they can be rostered for a support on the given day (default: 1 January 2027).
create or replace function public.platform_worker_clearance(_on date default null)
returns table (employee_id uuid, full_name text, platform_worker boolean, marked boolean, screening_state text,
               expiry_date date, ready boolean, reason text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
        v_on date;
begin
  if v_uid is null or public.current_user_is_auditor() or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised: office staff only' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  v_on := coalesce(_on, greatest((now() at time zone public.tenant_tz(v_tenant))::date, public._platform_clearance_from()));
  return query
    select e.id, e.full_name, true, e.platform_worker, s.state, s.expiry_date,
           coalesce(public.worker_compliance_gap(e.id, v_on), public._platform_clearance_gap(e.id, v_on)) is null,
           coalesce(public.worker_compliance_gap(e.id, v_on), public._platform_clearance_gap(e.id, v_on))
      from public.employees e
      left join public.screening_records s on s.employee_id = e.id
     where e.tenant_id = v_tenant and e.deleted_at is null and coalesce(e.is_active, true)
       and public._works_through_platform(e.id)
     order by (coalesce(public.worker_compliance_gap(e.id, v_on), public._platform_clearance_gap(e.id, v_on)) is null), e.full_name;
end; $$;
revoke all on function public.platform_worker_clearance(date) from public, anon;
grant execute on function public.platform_worker_clearance(date) to authenticated;
comment on function public.platform_worker_clearance(date) is
  'Office staff: the organisation''s platform workers, their NDIS screening state, and whether they can be rostered for '
  'an NDIS support on the day (default: today, or 1 Jan 2027 while that is later). Not-ready workers first.';
