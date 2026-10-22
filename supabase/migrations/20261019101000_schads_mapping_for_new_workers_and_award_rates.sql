-- E2E bug #15 (HIGH): payroll could never run for a tenant created after 24 Jul 2026.
--
-- Two gaps, both fixed here; nothing about a worker's pay level is invented.
--
-- A. schads_worker_mapping (the award classification a tenant admin confirms in Payroll → Award
--    Cutover) was only ever filled by the one-off backfill in 20260724080000. Every worker added or
--    reactivated after it had no row, so the Cutover screen read "0/0 confirmed" with 8 active
--    workers, nothing could be confirmed, and the cutover button stayed disabled.
--    Now:
--      * a DEFERRED constraint trigger on employees creates a PROVISIONAL row for every active worker
--        that has none (new hire, reactivation, or a worker moved out of a subcontractor space). It
--        runs at commit, so a transaction that writes the worker's mapping itself is left alone;
--      * level, pay point and employment type are copied from the employee record ONLY where it has
--        them. The award stream is never on the employee record, so it is left empty — and so is a
--        level or employment type the record does not hold. The old backfill defaulted the stream to
--        'sacs' and a missing level to 1; new rows do neither: an incomplete row reads "set …" in the
--        Cutover screen and cannot be confirmed until a tenant admin fills it in;
--      * while a row is still provisional, a level / employment type later set on the employee record
--        fills the row's EMPTY fields (a confirmed row is never touched by employee edits);
--      * stream / classification_level / employment_type become nullable for provisional rows; a
--        CHECK keeps every CONFIRMED row complete (every consumer — payroll, shift pay, the worker
--        app — reads confirmed rows only);
--      * confirm_worker_mapping names the missing fields instead of failing on a NULL lookup;
--      * ensure_schads_worker_mappings() (tenant staff) creates any missing rows on demand — the
--        Cutover screen offers it when its worker count and the active workforce disagree;
--      * backfill: every active worker without a row gets a provisional one now.
--    Workers in a PRTCAS subcontractor space (employees.subcontractor_entity_id, BR-1) are paid by
--    their subcontractor, never through the tenant's payroll, so they get no row. Neither does a
--    soft-deleted worker (deleted_at set; restoring one creates the row).
--
-- B. New tenants copy their SCHADS award rates from the award_default rows other tenants hold
--    (seed_default_rates, phase A3). Where no tenant holds any (every database built from migrations:
--    local, CI, the E2E stack, a fresh environment), a new tenant got NO award rates, and every pay
--    run was refused "no active SCHADS award rates". Now a deferred trigger on tenants provisions the
--    award schedule for a tenant that still has none at commit: first from the award rows other tenants
--    hold (the most common value per cell, so one tenant's edited copy can't seed another tenant),
--    else from the verified FY2026-27 baseline below. The baseline is the Fair Work MA000100 pay guide
--    G01003146 (effective 2026-07-01) rows loaded by 20260724070000, ONLY for the three streams that
--    were reconciled against it on 2026-07-26 (SACS, home care — disability, home care — aged; 0
--    mismatches, 20260726100000), with the 12.5% afternoon loading (20260726110000) and the two-break
--    broken-shift tier (20260906150000). Streams never reconciled are not provisioned. Rows are
--    ACTIVE, as phase A3 decided for every new tenant (a new tenant has no legacy rates to cut over
--    from), unless the tenant still has active legacy rates (then dormant, for the cutover flow).
--    Provisioning never blocks a tenant create: a failure is a WARNING and the payroll screen says
--    plainly that no award rates are loaded, with a "Load award rates" action for tenant staff
--    (provision_my_award_rates(), the same provisioning on demand). Tenants that already have award
--    rows are not touched.
--
-- seed_default_rates and cutover_tenant_to_award are NOT redefined.

-- ---------------------------------------------------------------------------------------------
-- A1. Provisional rows may be incomplete; a confirmed row never is
-- ---------------------------------------------------------------------------------------------
alter table public.schads_worker_mapping
  alter column stream drop not null,
  alter column classification_level drop not null,
  alter column employment_type drop not null;

alter table public.schads_worker_mapping drop constraint if exists swm_confirmed_complete;
alter table public.schads_worker_mapping add constraint swm_confirmed_complete check (
  status <> 'confirmed'
  or (stream is not null and classification_level is not null and pay_point is not null and employment_type is not null));

comment on column public.schads_worker_mapping.stream is
  'SCHADS award stream. NULL on a provisional row = not set yet (the employee record holds no stream); a confirmed row always has one (swm_confirmed_complete).';
comment on column public.schads_worker_mapping.classification_level is
  'SCHADS level. NULL on a provisional row = not set yet (never defaulted); a confirmed row always has one.';

-- ---------------------------------------------------------------------------------------------
-- A2. Create a worker's provisional row from what the employee record actually holds
-- ---------------------------------------------------------------------------------------------
create or replace function public._schads_mapping_employment_type(_employee_type text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case lower(btrim(coalesce(_employee_type, '')))
           when 'casual' then 'casual'
           when 'full_time' then 'full_time_part_time'
           when 'part_time' then 'full_time_part_time'
           when 'full_time_part_time' then 'full_time_part_time'
           else null end;
$$;
revoke all on function public._schads_mapping_employment_type(text) from public, anon, authenticated;

create or replace function public._ensure_schads_worker_mapping(_employee_id uuid, _context text)
returns boolean
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare e record; v_level int; v_type text; v_missing text[] := array['award stream']; v_id uuid;
begin
  select id, tenant_id, is_active, deleted_at, schads_level, schads_pay_point, schads_employment_type, subcontractor_entity_id
    into e from public.employees where id = _employee_id;
  if e.id is null or not coalesce(e.is_active, false) or e.deleted_at is not null or e.subcontractor_entity_id is not null then
    return false;
  end if;
  if exists (select 1 from public.schads_worker_mapping where employee_id = e.id) then
    return false;
  end if;

  v_level := case when e.schads_level between 1 and 8 then e.schads_level end;
  v_type := public._schads_mapping_employment_type(e.schads_employment_type);
  if v_level is null then v_missing := v_missing || 'level'::text; end if;
  if v_type is null then v_missing := v_missing || 'employment type'::text; end if;

  insert into public.schads_worker_mapping
    (tenant_id, employee_id, stream, classification_level, pay_point, employment_type, status, basis)
  values
    (e.tenant_id, e.id, null, v_level, coalesce(nullif(e.schads_pay_point, 0), 1), v_type, 'provisional',
     format('Provisional (%s worker): level, pay point and employment type are copied from the employee record where it has them. Still to set: %s. Not confirmed — a tenant admin confirms the classification.',
            _context, array_to_string(v_missing, ', ')))
  on conflict (employee_id) do nothing
  returning id into v_id;
  return v_id is not null;
end;
$$;
revoke all on function public._ensure_schads_worker_mapping(uuid, text) from public, anon, authenticated;

-- A provisional row's EMPTY level / employment type follow the employee record once it holds them.
create or replace function public._fill_schads_mapping_gaps(_employee_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  update public.schads_worker_mapping m
     set classification_level = coalesce(m.classification_level,
                                         case when e.schads_level between 1 and 8 then e.schads_level end),
         employment_type = coalesce(m.employment_type, public._schads_mapping_employment_type(e.schads_employment_type)),
         updated_at = now()
    from public.employees e
   where m.employee_id = _employee_id and e.id = m.employee_id and m.status = 'provisional'
     and ((m.classification_level is null and e.schads_level between 1 and 8)
          or (m.employment_type is null and public._schads_mapping_employment_type(e.schads_employment_type) is not null));
end;
$$;
revoke all on function public._fill_schads_mapping_gaps(uuid) from public, anon, authenticated;

create or replace function public.tg_employee_schads_mapping()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  perform public._ensure_schads_worker_mapping(new.id,
    case when tg_op = 'INSERT' then 'new'
         when coalesce(old.is_active, false) = false and coalesce(new.is_active, false) then 'reactivated'
         when old.deleted_at is not null and new.deleted_at is null then 'restored'
         else 'existing' end);
  perform public._fill_schads_mapping_gaps(new.id);
  return null;
end;
$$;
revoke all on function public.tg_employee_schads_mapping() from public, anon, authenticated;

drop trigger if exists trg_employee_schads_mapping on public.employees;
create constraint trigger trg_employee_schads_mapping
  after insert or update of is_active, deleted_at, schads_level, schads_pay_point, schads_employment_type, subcontractor_entity_id
  on public.employees
  deferrable initially deferred
  for each row execute function public.tg_employee_schads_mapping();

-- Tenant staff: create any missing rows for the caller's tenant (the Cutover screen's repair action).
create or replace function public.ensure_schads_worker_mappings()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; r record; v_created int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'Only managers and admins can set up worker classifications' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  for r in
    select e.id from public.employees e
     where e.tenant_id = v_tenant and e.is_active and e.deleted_at is null and e.subcontractor_entity_id is null
       and not exists (select 1 from public.schads_worker_mapping m where m.employee_id = e.id)
  loop
    if public._ensure_schads_worker_mapping(r.id, 'existing') then v_created := v_created + 1; end if;
  end loop;
  if v_created > 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_uid, 'schads_mappings_created', 'tenant', v_tenant, jsonb_build_object('created', v_created));
  end if;
  return jsonb_build_object('created', v_created);
end;
$$;
revoke all on function public.ensure_schads_worker_mappings() from public, anon;
grant execute on function public.ensure_schads_worker_mappings() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- A3. confirm_worker_mapping: restated from 20260724090000 (its only definition). Additions: a row
--     with an empty stream / level / pay point / employment type is refused with the missing
--     fields named, and VOLATILE is explicit.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.confirm_worker_mapping(p_id uuid, p_confirm boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); m public.schads_worker_mapping; v_missing text[] := '{}';
BEGIN
  SELECT * INTO m FROM public.schads_worker_mapping WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'mapping not found'; END IF;
  IF NOT (public.is_tenant_staff(v_uid) AND m.tenant_id = public.get_user_tenant_id(v_uid)) THEN
    RAISE EXCEPTION 'only tenant staff may confirm classifications';
  END IF;

  IF p_confirm THEN
    IF m.stream IS NULL THEN v_missing := v_missing || 'award stream'::text; END IF;
    IF m.classification_level IS NULL THEN v_missing := v_missing || 'level'::text; END IF;
    IF m.pay_point IS NULL THEN v_missing := v_missing || 'pay point'::text; END IF;
    IF m.employment_type IS NULL THEN v_missing := v_missing || 'employment type'::text; END IF;
    IF cardinality(v_missing) > 0 THEN
      RAISE EXCEPTION 'Set the worker''s % before confirming the classification', array_to_string(v_missing, ', ');
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.schads_pay_rates r
       WHERE r.tenant_id = m.tenant_id AND r.source = 'award_default'
         AND r.stream = m.stream AND r.employment_type = m.employment_type
         AND r.classification_level = m.classification_level AND r.pay_point = m.pay_point
    ) THEN
      RAISE EXCEPTION 'no award rate exists for % · L% pay point % · % — correct the mapping before confirming',
        m.stream, m.classification_level, m.pay_point, m.employment_type;
    END IF;
    UPDATE public.schads_worker_mapping
       SET status='confirmed', confirmed_by=v_uid, confirmed_at=now(), updated_at=now()
     WHERE id=p_id;
  ELSE
    UPDATE public.schads_worker_mapping
       SET status='provisional', confirmed_by=NULL, confirmed_at=NULL, updated_at=now()
     WHERE id=p_id;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (m.tenant_id, v_uid,
            CASE WHEN p_confirm THEN 'schads_mapping_confirmed' ELSE 'schads_mapping_unconfirmed' END,
            'schads_worker_mapping', p_id,
            jsonb_build_object('stream', m.stream, 'level', m.classification_level,
                               'pay_point', m.pay_point, 'employment_type', m.employment_type));
  RETURN jsonb_build_object('status', CASE WHEN p_confirm THEN 'confirmed' ELSE 'provisional' END);
END; $$;
REVOKE ALL ON FUNCTION public.confirm_worker_mapping(uuid,boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.confirm_worker_mapping(uuid,boolean) TO authenticated;

-- ---------------------------------------------------------------------------------------------
-- B1. The award schedule a tenant with none is given
-- ---------------------------------------------------------------------------------------------
-- The verified FY2026-27 baseline (see header): rates verbatim from 20260724070000, the three
-- reconciled streams only.
create or replace function public._schads_award_baseline()
returns table (stream text, employment_type text, classification_level int, pay_point int, description text,
               base_hourly_rate numeric)
language sql
immutable
set search_path = public, pg_catalog
as $$
  select v.stream, v.employment_type, v.level, v.pay_point, v.description, v.rate::numeric
    from (values
      ('sacs','full_time_part_time',1,1,'Level 1 - pay point 1',27.55),
      ('sacs','full_time_part_time',1,2,'Level 1 - pay point 2',28.44),
      ('sacs','full_time_part_time',1,3,'Level 1 - pay point 3',29.45),
      ('sacs','full_time_part_time',2,1,'Level 2 - pay point 1',36.22),
      ('sacs','full_time_part_time',2,2,'Level 2 - pay point 2',37.36),
      ('sacs','full_time_part_time',2,3,'Level 2 - pay point 3',38.5),
      ('sacs','full_time_part_time',2,4,'Level 2 - pay point 4',39.53),
      ('sacs','full_time_part_time',3,1,'Level 3 - pay point 1',40.49),
      ('sacs','full_time_part_time',3,2,'Level 3 - pay point 2',41.66),
      ('sacs','full_time_part_time',3,3,'Level 3 - pay point 3',42.55),
      ('sacs','full_time_part_time',3,4,'Level 3 - pay point 4',43.42),
      ('sacs','full_time_part_time',4,1,'Level 4 - pay point 1',46.7),
      ('sacs','full_time_part_time',4,2,'Level 4 - pay point 2',47.92),
      ('sacs','full_time_part_time',4,3,'Level 4 - pay point 3',49.16),
      ('sacs','full_time_part_time',4,4,'Level 4 - pay point 4',50.25),
      ('sacs','full_time_part_time',5,1,'Level 5 - pay point 1',53.43),
      ('sacs','full_time_part_time',5,2,'Level 5 - pay point 2',54.58),
      ('sacs','full_time_part_time',5,3,'Level 5 - pay point 3',55.85),
      ('sacs','full_time_part_time',6,1,'Level 6 - pay point 1',58.37),
      ('sacs','full_time_part_time',6,2,'Level 6 - pay point 2',59.66),
      ('sacs','full_time_part_time',6,3,'Level 6 - pay point 3',60.95),
      ('sacs','full_time_part_time',7,1,'Level 7 - pay point 1',63.13),
      ('sacs','full_time_part_time',7,2,'Level 7 - pay point 2',64.46),
      ('sacs','full_time_part_time',7,3,'Level 7 - pay point 3',65.77),
      ('sacs','full_time_part_time',8,1,'Level 8 - pay point 1',68.49),
      ('sacs','full_time_part_time',8,2,'Level 8 - pay point 2',69.84),
      ('sacs','full_time_part_time',8,3,'Level 8 - pay point 3',71.19),
      ('sacs','casual',1,1,'Level 1 - pay point 1',34.44),
      ('sacs','casual',1,2,'Level 1 - pay point 2',35.55),
      ('sacs','casual',1,3,'Level 1 - pay point 3',36.81),
      ('sacs','casual',2,1,'Level 2 - pay point 1',45.28),
      ('sacs','casual',2,2,'Level 2 - pay point 2',46.7),
      ('sacs','casual',2,3,'Level 2 - pay point 3',48.13),
      ('sacs','casual',2,4,'Level 2 - pay point 4',49.41),
      ('sacs','casual',3,1,'Level 3 - pay point 1',50.61),
      ('sacs','casual',3,2,'Level 3 - pay point 2',52.08),
      ('sacs','casual',3,3,'Level 3 - pay point 3',53.19),
      ('sacs','casual',3,4,'Level 3 - pay point 4',54.28),
      ('sacs','casual',4,1,'Level 4 - pay point 1',58.38),
      ('sacs','casual',4,2,'Level 4 - pay point 2',59.9),
      ('sacs','casual',4,3,'Level 4 - pay point 3',61.45),
      ('sacs','casual',4,4,'Level 4 - pay point 4',62.81),
      ('sacs','casual',5,1,'Level 5 - pay point 1',66.79),
      ('sacs','casual',5,2,'Level 5 - pay point 2',68.23),
      ('sacs','casual',5,3,'Level 5 - pay point 3',69.81),
      ('sacs','casual',6,1,'Level 6 - pay point 1',72.96),
      ('sacs','casual',6,2,'Level 6 - pay point 2',74.58),
      ('sacs','casual',6,3,'Level 6 - pay point 3',76.19),
      ('sacs','casual',7,1,'Level 7 - pay point 1',78.91),
      ('sacs','casual',7,2,'Level 7 - pay point 2',80.58),
      ('sacs','casual',7,3,'Level 7 - pay point 3',82.21),
      ('sacs','casual',8,1,'Level 8 - pay point 1',85.61),
      ('sacs','casual',8,2,'Level 8 - pay point 2',87.3),
      ('sacs','casual',8,3,'Level 8 - pay point 3',88.99),
      ('home_care_disability','full_time_part_time',1,1,'Disability care - Level 1 - pay point 1',27.28),
      ('home_care_disability','full_time_part_time',2,1,'Disability care - Level 2 - pay point 1',28.86),
      ('home_care_disability','full_time_part_time',2,2,'Disability care - Level 2 - pay point 2',29.06),
      ('home_care_disability','full_time_part_time',3,1,'Disability care - Level 3 - pay point 1',29.45),
      ('home_care_disability','full_time_part_time',3,2,'Disability care - Level 3 - pay point 2',30.36),
      ('home_care_disability','full_time_part_time',4,1,'Disability care - Level 4 - pay point 1',32.13),
      ('home_care_disability','full_time_part_time',4,2,'Disability care - Level 4 - pay point 2',32.77),
      ('home_care_disability','full_time_part_time',5,1,'Disability care - Level 5 - pay point 1',34.45),
      ('home_care_disability','full_time_part_time',5,2,'Disability care - Level 5 - pay point 2',35.81),
      ('home_care_aged','full_time_part_time',1,1,'Aged care - Level 1 - Introductory',32.61),
      ('home_care_aged','full_time_part_time',2,1,'Aged care - Level 2 - Home carer',34.42),
      ('home_care_aged','full_time_part_time',3,1,'Aged care - Level 3 - Qualified',36.23),
      ('home_care_aged','full_time_part_time',4,1,'Aged care - Level 4 - Senior',37.68),
      ('home_care_aged','full_time_part_time',5,1,'Aged care - Level 5 - Specialist',39.13),
      ('home_care_aged','full_time_part_time',6,1,'Aged care - Level 6 - Team leader',40.58),
      ('home_care_disability','casual',1,1,'Disability care - Level 1 - pay point 1',34.1),
      ('home_care_disability','casual',2,1,'Disability care - Level 2 - pay point 1',36.08),
      ('home_care_disability','casual',2,2,'Disability care - Level 2 - pay point 2',36.33),
      ('home_care_disability','casual',3,1,'Disability care - Level 3 - pay point 1',36.81),
      ('home_care_disability','casual',3,2,'Disability care - Level 3 - pay point 2',37.95),
      ('home_care_disability','casual',4,1,'Disability care - Level 4 - pay point 1',40.16),
      ('home_care_disability','casual',4,2,'Disability care - Level 4 - pay point 2',40.96),
      ('home_care_disability','casual',5,1,'Disability care - Level 5 - pay point 1',43.06),
      ('home_care_disability','casual',5,2,'Disability care - Level 5 - pay point 2',44.76),
      ('home_care_aged','casual',1,1,'Aged care - Level 1 - Introductory',40.76),
      ('home_care_aged','casual',2,1,'Aged care - Level 2 - Home carer',43.03),
      ('home_care_aged','casual',3,1,'Aged care - Level 3 - Qualified',45.29),
      ('home_care_aged','casual',4,1,'Aged care - Level 4 - Senior',47.1),
      ('home_care_aged','casual',5,1,'Aged care - Level 5 - Specialist',48.91),
      ('home_care_aged','casual',6,1,'Aged care - Level 6 - Team leader',50.73)
    ) as v(stream, employment_type, level, pay_point, description, rate);
$$;
revoke all on function public._schads_award_baseline() from public, anon, authenticated;

-- Returns how many award rows were provisioned (0 when the tenant already has award rates).
create or replace function public._provision_award_rates(_tenant_id uuid)
returns int
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_active boolean; n int := 0;
begin
  if _tenant_id is null or not exists (select 1 from public.tenants where id = _tenant_id) then
    return 0;
  end if;
  if exists (select 1 from public.schads_pay_rates where tenant_id = _tenant_id and source = 'award_default') then
    return 0;
  end if;
  -- A tenant still pricing on active legacy rates goes through the cutover flow: dormant.
  v_active := not exists (select 1 from public.schads_pay_rates
                           where tenant_id = _tenant_id and source = 'legacy' and is_active);

  -- 1. The award rows other tenants hold: per cell, the most common value set (ties: oldest row).
  insert into public.schads_pay_rates (
    tenant_id, classification_level, pay_point, description, base_hourly_rate,
    saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
    overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
    broken_shift_allowance_2br, is_active, effective_from, effective_to, stream, employment_type, source,
    verified_at, verified_source)
  select _tenant_id, c.classification_level, c.pay_point, c.description, c.base_hourly_rate,
         c.saturday_multiplier, c.sunday_multiplier, c.public_holiday_multiplier, c.evening_loading, c.night_loading,
         c.overtime_first_2h_multiplier, c.overtime_after_2h_multiplier, c.sleepover_allowance, c.broken_shift_allowance,
         c.broken_shift_allowance_2br, v_active, c.effective_from, c.effective_to, c.stream, c.employment_type,
         'award_default', c.verified_at, c.verified_source
    from (
      select distinct on (g.stream, g.employment_type, g.classification_level, g.pay_point, g.effective_from) g.*
        from (
          select r.stream, r.employment_type, r.classification_level, r.pay_point, r.effective_from, r.effective_to,
                 r.description, r.base_hourly_rate, r.saturday_multiplier, r.sunday_multiplier,
                 r.public_holiday_multiplier, r.evening_loading, r.night_loading, r.overtime_first_2h_multiplier,
                 r.overtime_after_2h_multiplier, r.sleepover_allowance, r.broken_shift_allowance,
                 r.broken_shift_allowance_2br, max(r.verified_at) as verified_at, max(r.verified_source) as verified_source,
                 count(*) as copies, min(r.created_at) as first_seen
            from public.schads_pay_rates r
           where r.source = 'award_default' and r.tenant_id <> _tenant_id
           group by r.stream, r.employment_type, r.classification_level, r.pay_point, r.effective_from, r.effective_to,
                    r.description, r.base_hourly_rate, r.saturday_multiplier, r.sunday_multiplier,
                    r.public_holiday_multiplier, r.evening_loading, r.night_loading, r.overtime_first_2h_multiplier,
                    r.overtime_after_2h_multiplier, r.sleepover_allowance, r.broken_shift_allowance,
                    r.broken_shift_allowance_2br
        ) g
       order by g.stream, g.employment_type, g.classification_level, g.pay_point, g.effective_from,
                g.copies desc, g.first_seen
    ) c
  on conflict do nothing;
  get diagnostics n = row_count;

  -- 2. No tenant holds any: the verified FY2026-27 baseline.
  if n = 0 then
    insert into public.schads_pay_rates (
      tenant_id, classification_level, pay_point, description, base_hourly_rate,
      saturday_multiplier, sunday_multiplier, public_holiday_multiplier, evening_loading, night_loading,
      overtime_first_2h_multiplier, overtime_after_2h_multiplier, sleepover_allowance, broken_shift_allowance,
      broken_shift_allowance_2br, is_active, effective_from, effective_to, stream, employment_type, source,
      verified_at, verified_source)
    select _tenant_id, b.classification_level, b.pay_point, b.description, b.base_hourly_rate,
           case b.employment_type when 'casual' then 1.40 else 1.50 end,
           case b.employment_type when 'casual' then 1.80 else 2.00 end,
           case b.employment_type when 'casual' then 2.20 else 2.50 end,
           case b.employment_type when 'casual' then 0.10 else 0.125 end,
           case b.employment_type when 'casual' then 0.12 else 0.15 end,
           case b.employment_type when 'casual' then 1.40 else 1.50 end,
           case b.employment_type when 'casual' then 1.80 else 2.00 end,
           62.87, 21.81, 28.87, v_active, date '2026-07-01', date '2027-06-30', b.stream, b.employment_type,
           'award_default', timestamptz '2026-07-26 00:00:00+10',
           'Fair Work MA000100 pay guide G01003146 — effective 2026-07-01 (reconciled 2026-07-26: 0 mismatches)'
      from public._schads_award_baseline() b
    on conflict do nothing;
    get diagnostics n = row_count;
  end if;

  if n > 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (_tenant_id, null, 'schads_award_rates_provisioned', 'tenant', _tenant_id,
            jsonb_build_object('rows', n, 'active', v_active,
                               'by', 'trg_tenants_award_rates / 20261019101000'));
  end if;
  return n;
end;
$$;
revoke all on function public._provision_award_rates(uuid) from public, anon, authenticated;

-- B2. At the commit of a tenant create (after seed_default_rates has run), a tenant with no award
--     rows gets them. Never blocks the tenant create.
create or replace function public.tg_tenants_award_rates()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  begin
    perform public._provision_award_rates(new.id);
  exception when others then
    raise warning 'award rate provisioning skipped for tenant %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function public.tg_tenants_award_rates() from public, anon, authenticated;

drop trigger if exists trg_tenants_award_rates on public.tenants;
create constraint trigger trg_tenants_award_rates
  after insert on public.tenants
  deferrable initially deferred
  for each row execute function public.tg_tenants_award_rates();

-- B3. Tenant staff: load the award schedule for the caller's organisation when it has none (the
--     payroll screens' "Load award rates" action). Never touches a tenant that already has award rows.
create or replace function public.provision_my_award_rates()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; n int;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'Only managers and admins can load award rates' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'No organisation for this account' using errcode = '42501'; end if;
  n := public._provision_award_rates(v_tenant);
  return jsonb_build_object(
    'provisioned', n,
    'already_loaded', n = 0 and exists (select 1 from public.schads_pay_rates
                                         where tenant_id = v_tenant and source = 'award_default'),
    'active', exists (select 1 from public.schads_pay_rates
                       where tenant_id = v_tenant and source = 'award_default' and is_active));
end;
$$;
revoke all on function public.provision_my_award_rates() from public, anon;
grant execute on function public.provision_my_award_rates() to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Backfills
-- ---------------------------------------------------------------------------------------------
do $$
declare r record; v_rates int := 0; v_tenants int := 0; v_maps int := 0; n int;
begin
  -- B: every tenant without award rows.
  for r in
    select t.id from public.tenants t
     where not exists (select 1 from public.schads_pay_rates x where x.tenant_id = t.id and x.source = 'award_default')
     order by t.created_at
  loop
    n := public._provision_award_rates(r.id);
    if n > 0 then v_tenants := v_tenants + 1; v_rates := v_rates + n; end if;
  end loop;

  -- A: every active worker (not deleted, outside a subcontractor space) without a classification row.
  for r in
    select e.id from public.employees e
     where e.is_active and e.deleted_at is null and e.subcontractor_entity_id is null
       and not exists (select 1 from public.schads_worker_mapping m where m.employee_id = e.id)
  loop
    if public._ensure_schads_worker_mapping(r.id, 'existing') then v_maps := v_maps + 1; end if;
  end loop;

  raise notice 'schads backfill: award rates provisioned for % tenant(s) (% rows); % provisional worker classification row(s) created',
    v_tenants, v_rates, v_maps;
end $$;
