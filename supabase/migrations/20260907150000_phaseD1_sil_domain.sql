-- Phase D1 — the SIL domain (houses, residencies, the versioned Roster of
-- Care, house-owned coverage, handover). First slice of the SIL suite the
-- handoff calls the highest-priority gap (0138 registration mandatory since
-- 1 Jul 2026; applications for existing providers due 1 Oct 2026).
--
-- Design decisions, from the specs:
--   * THE SHIFT BELONGS TO THE HOUSE. client_shifts requires exactly one
--     participant, so SIL coverage is its own entity (sil_coverage_shifts)
--     rather than a nullable-client hack — billing correctly ignores it,
--     because SIL claims generate from COVERAGE RECONCILED AGAINST THE ROC,
--     never from the roster (reconciliation lands in the next slice).
--   * THE ROC VERSION EFFECTIVE ON THE SERVICE DATE GOVERNS CLAIMING.
--     Versions are IMMUTABLE once active — corrections are new versions;
--     activation supersedes the predecessor and closes its effective range.
--     roc_version_for(house, date) is the one resolver.
--   * Shares support ASYMMETRY: each block carries {participant: fraction}
--     summing to 1 (resident A at 1:1 in the same hour B and C share 1:2 is
--     two blocks). Activation validates every share key is a CURRENT resident.
--   * Four-eyes-lite on activation: the activator must not be the version's
--     author (hard gate 3 — the author of a record is never its sole
--     approver).
--   * Coverage passes the SAME screening gate as every other assignment path
--     (worker_compliance_gap), and sleepover active periods reuse the
--     device-logged sleepover_periods machinery from phase B2.
--   * Tenancy is held SEPARATELY from the service agreement (Module 5A cl.5):
--     the residency carries the tenancy reference + related-party declaration.

-- ---------------------------------------------------------------------------
-- Houses
-- ---------------------------------------------------------------------------
create table if not exists public.sil_houses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  address text,
  capacity integer not null default 1 check (capacity >= 1),
  sda_enrolled boolean not null default false,
  sda_reference text,
  access_notes text,
  emergency_plan_ref text,
  is_active boolean not null default true,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists sil_houses_tenant_idx on public.sil_houses (tenant_id) where is_active;

-- ---------------------------------------------------------------------------
-- Residencies (participant ↔ house; tenancy separate from service agreement)
-- ---------------------------------------------------------------------------
create table if not exists public.sil_residencies (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  house_id uuid not null references public.sil_houses(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  room text,
  move_in_date date not null default current_date,
  move_out_date date,
  tenancy_reference text,
  related_party_declared boolean not null default false,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (move_out_date is null or move_out_date >= move_in_date)
);

-- A participant lives in one SIL house at a time.
create unique index if not exists sil_residency_one_current
  on public.sil_residencies (client_id) where move_out_date is null;
create index if not exists sil_residencies_house_idx on public.sil_residencies (house_id) where move_out_date is null;

-- A house never takes more current residents than its capacity.
create or replace function public.tg_sil_residency_capacity()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
declare v_cap int; v_occ int;
begin
  if new.move_out_date is not null then return new; end if;
  select capacity into v_cap from public.sil_houses where id = new.house_id;
  select count(*) into v_occ from public.sil_residencies r
   where r.house_id = new.house_id and r.move_out_date is null and r.id <> new.id;
  if v_occ + 1 > coalesce(v_cap, 1) then
    raise exception 'the house is at capacity (% of % rooms occupied)', v_occ, v_cap
      using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists trg_sil_residency_capacity on public.sil_residencies;
create trigger trg_sil_residency_capacity
  before insert or update of house_id, move_out_date on public.sil_residencies
  for each row execute function public.tg_sil_residency_capacity();

-- ---------------------------------------------------------------------------
-- The Roster of Care: versioned, immutable once active
-- ---------------------------------------------------------------------------
create table if not exists public.sil_roc_versions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  house_id uuid not null references public.sil_houses(id) on delete cascade,
  version_no integer not null,
  status text not null default 'draft',
  effective_from date not null,
  effective_to date,
  ndia_submitted boolean not null default false,
  notes text,
  created_by uuid,
  activated_by uuid,
  activated_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (house_id, version_no),
  check (status in ('draft', 'active', 'superseded')),
  check (effective_to is null or effective_to >= effective_from)
);

create index if not exists sil_roc_house_idx on public.sil_roc_versions (house_id, effective_from desc);

create table if not exists public.sil_roc_blocks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  roc_version_id uuid not null references public.sil_roc_versions(id) on delete cascade,
  day_of_week smallint not null check (day_of_week between 0 and 6),
  start_time time not null,
  end_time time not null,
  coverage_type text not null default 'active_day'
    check (coverage_type in ('active_day', 'evening', 'sleepover', 'active_night')),
  worker_count integer not null default 1 check (worker_count >= 1),
  ratio_label text,
  -- {client_id: fraction} — the split of this block across residents.
  -- Asymmetric shares are two blocks, not exotic fractions in one.
  shares jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists sil_roc_blocks_version_idx on public.sil_roc_blocks (roc_version_id);

-- Immutability below the app layer: content of a non-draft version never
-- changes. Activation/supersession runs only through activate_roc_version()
-- (transaction-local flag), so "the version effective on the service date"
-- is a fact that cannot drift after the event.
create or replace function public.tg_roc_immutable()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
declare v_status text;
begin
  if tg_table_name = 'sil_roc_versions' then
    if tg_op = 'DELETE' then
      if old.status <> 'draft' and auth.uid() is not null then
        raise exception 'an activated RoC version is claiming history — it is never deleted' using errcode = '42501';
      end if;
      return old;
    end if;
    if old.status <> 'draft'
       and coalesce(current_setting('app.roc_activation', true), '') <> 'on' then
      raise exception 'RoC version % is % — corrections are a NEW version', old.version_no, old.status
        using errcode = '42501';
    end if;
    new.updated_at := now();
    return new;
  else
    -- blocks: writable only while their version is draft
    select status into v_status from public.sil_roc_versions
     where id = coalesce(new.roc_version_id, old.roc_version_id);
    if v_status is distinct from 'draft' then
      raise exception 'the RoC version is % — blocks are frozen; corrections are a NEW version', v_status
        using errcode = '42501';
    end if;
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
end $$;

drop trigger if exists trg_roc_immutable on public.sil_roc_versions;
create trigger trg_roc_immutable
  before update or delete on public.sil_roc_versions
  for each row execute function public.tg_roc_immutable();

drop trigger if exists trg_roc_blocks_immutable on public.sil_roc_blocks;
create trigger trg_roc_blocks_immutable
  before insert or update or delete on public.sil_roc_blocks
  for each row execute function public.tg_roc_immutable();

-- ---------------------------------------------------------------------------
-- Activation: validates shares, enforces four-eyes-lite, supersedes cleanly
-- ---------------------------------------------------------------------------
create or replace function public.activate_roc_version(_version uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v public.sil_roc_versions;
  b record; v_sum numeric; v_bad text;
  v_blocks int; v_superseded int := 0;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'only tenant staff may activate a roster of care' using errcode = '42501';
  end if;
  select * into v from public.sil_roc_versions where id = _version for update;
  if v.id is null then raise exception 'RoC version not found'; end if;
  if v.tenant_id <> public.get_user_tenant_id(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if v.status <> 'draft' then
    raise exception 'only a draft can be activated (this version is %)', v.status;
  end if;
  -- Hard gate 3: the author of a record is never its sole approver.
  if v.created_by is not null and v.created_by = v_uid then
    raise exception 'the RoC author cannot activate their own version — a second staff member must review and activate'
      using errcode = '42501';
  end if;

  select count(*) into v_blocks from public.sil_roc_blocks where roc_version_id = _version;
  if v_blocks = 0 then
    raise exception 'the version has no coverage blocks — nothing to activate';
  end if;

  -- Every block's shares must sum to 1 and name only CURRENT residents of the
  -- house as at the effective date.
  for b in select id, day_of_week, start_time, shares from public.sil_roc_blocks
            where roc_version_id = _version
  loop
    select coalesce(sum(value::numeric), 0) into v_sum from jsonb_each_text(b.shares);
    if abs(v_sum - 1.0) > 0.001 then
      raise exception 'block dow=% %: resident shares sum to % — they must sum to 1',
        b.day_of_week, b.start_time, v_sum using errcode = '23514';
    end if;
    select key into v_bad from jsonb_each_text(b.shares) je(key, value)
     where not exists (
       select 1 from public.sil_residencies r
        where r.house_id = v.house_id and r.client_id = je.key::uuid
          and r.move_in_date <= v.effective_from
          and (r.move_out_date is null or r.move_out_date >= v.effective_from)
     ) limit 1;
    if v_bad is not null then
      raise exception 'block dow=% %: share participant % is not a resident of the house on %',
        b.day_of_week, b.start_time, v_bad, v.effective_from using errcode = '23514';
    end if;
  end loop;

  perform set_config('app.roc_activation', 'on', true);

  -- Close the incumbent: its effective range ends the day before ours starts.
  update public.sil_roc_versions
     set status = 'superseded',
         effective_to = v.effective_from - 1,
         updated_at = now()
   where house_id = v.house_id and status = 'active' and id <> _version;
  get diagnostics v_superseded = row_count;

  update public.sil_roc_versions
     set status = 'active', activated_by = v_uid, activated_at = now(), updated_at = now()
   where id = _version;

  perform set_config('app.roc_activation', 'off', true);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.tenant_id, v_uid, 'roc_version_activated', 'sil_roc_versions', _version,
          jsonb_build_object('house_id', v.house_id, 'version_no', v.version_no,
                             'effective_from', v.effective_from, 'superseded', v_superseded,
                             'author', v.created_by));

  return jsonb_build_object('activated', true, 'version_no', v.version_no, 'superseded', v_superseded);
end $$;
revoke all on function public.activate_roc_version(uuid) from public, anon;
grant execute on function public.activate_roc_version(uuid) to authenticated;

-- THE resolver: which version governs a service date.
create or replace function public.roc_version_for(_house uuid, _on date)
returns uuid
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select id from public.sil_roc_versions
   where house_id = _house
     and status in ('active', 'superseded')
     and effective_from <= _on
     and (effective_to is null or effective_to >= _on)
   order by version_no desc
   limit 1;
$$;
revoke all on function public.roc_version_for(uuid, date) from public, anon;
grant execute on function public.roc_version_for(uuid, date) to authenticated, service_role;
comment on function public.roc_version_for(uuid, date) is
  'The RoC version effective on the service date — THE claiming source of truth. Claims reconcile '
  'coverage against this version, never against the roster.';

-- ---------------------------------------------------------------------------
-- Coverage: the house owns the shift
-- ---------------------------------------------------------------------------
create table if not exists public.sil_coverage_shifts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  house_id uuid not null references public.sil_houses(id) on delete cascade,
  employee_id uuid references public.employees(id) on delete set null,
  shift_date date not null,
  start_time time not null,
  end_time time not null,
  coverage_type text not null default 'active_day'
    check (coverage_type in ('active_day', 'evening', 'sleepover', 'active_night')),
  status text not null default 'scheduled'
    check (status in ('scheduled', 'completed', 'cancelled')),
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists sil_coverage_house_date_idx on public.sil_coverage_shifts (house_id, shift_date);

-- The SAME screening gate as every other assignment path.
create or replace function public.tg_sil_coverage_screening_gate()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
declare v_reason text;
begin
  if new.employee_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.employee_id is not distinct from old.employee_id then return new; end if;
  if new.status in ('cancelled', 'completed') then return new; end if;
  v_reason := public.worker_compliance_gap(new.employee_id, coalesce(new.shift_date, current_date));
  if v_reason is not null then
    raise exception 'Cannot roster this worker on the house: % (screening gate — no role may override)',
      v_reason using errcode = '23514';
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_sil_coverage_screening_gate on public.sil_coverage_shifts;
create trigger trg_sil_coverage_screening_gate
  before insert or update of employee_id on public.sil_coverage_shifts
  for each row execute function public.tg_sil_coverage_screening_gate();

-- Sleepover active periods reuse the phase-B2 device-logged machinery.
alter table public.sleepover_periods
  alter column shift_id drop not null;
alter table public.sleepover_periods
  add column if not exists coverage_shift_id uuid references public.sil_coverage_shifts(id) on delete cascade;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'sleepover_owner_ck') then
    alter table public.sleepover_periods
      add constraint sleepover_owner_ck check (num_nonnulls(shift_id, coverage_shift_id) = 1);
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Handover: structured end-of-shift record; the incoming worker acknowledges
-- ---------------------------------------------------------------------------
create table if not exists public.sil_handovers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  house_id uuid not null references public.sil_houses(id) on delete cascade,
  from_coverage_shift_id uuid references public.sil_coverage_shifts(id) on delete set null,
  to_coverage_shift_id uuid references public.sil_coverage_shifts(id) on delete set null,
  content jsonb not null default '{}'::jsonb,
  created_by uuid,
  created_at timestamptz not null default now(),
  acknowledged_by uuid,
  acknowledged_at timestamptz
);

create index if not exists sil_handover_house_idx on public.sil_handovers (house_id, created_at desc);

comment on table public.sil_handovers is
  'Structured end-of-shift handover per house. A coverage gap in SIL is an incident, not an '
  'inconvenience; the incoming worker acknowledges before their shift record opens (ack is '
  'recorded now, hard-gated when the worker-app coverage flow lands).';

-- ---------------------------------------------------------------------------
-- RLS + grants (tenant-scoped staff surfaces; auditor read-only everywhere)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['sil_houses','sil_residencies','sil_roc_versions','sil_roc_blocks',
                           'sil_coverage_shifts','sil_handovers']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I_read on public.%I', t, t);
    execute format('create policy %I_read on public.%I for select to authenticated
                    using (tenant_id = public.get_user_tenant_id(auth.uid()))', t, t);
    execute format('drop policy if exists %I_write on public.%I', t, t);
    execute format('create policy %I_write on public.%I for all to authenticated
                    using (tenant_id = public.get_user_tenant_id(auth.uid())
                           and public.is_tenant_staff(auth.uid()))
                    with check (tenant_id = public.get_user_tenant_id(auth.uid())
                                and public.is_tenant_staff(auth.uid()))', t, t);
    execute format('create policy auditor_no_insert on public.%I as restrictive for insert to authenticated
                    with check (not public.current_user_is_auditor())', t);
    execute format('create policy auditor_no_update on public.%I as restrictive for update to authenticated
                    using (not public.current_user_is_auditor())', t);
    execute format('create policy auditor_no_delete on public.%I as restrictive for delete to authenticated
                    using (not public.current_user_is_auditor())', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to service_role', t);
  end loop;
end $$;

-- Workers read their own house context (coverage + handovers they're part of)
-- via the tenant read policies above; need-to-know narrowing lands with the
-- worker-app coverage flow.

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'sil_roc_blocks' and t.tgname = 'trg_roc_blocks_immutable') then
    raise exception 'RoC block immutability trigger is missing';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'sil_coverage_shifts' and t.tgname = 'trg_sil_coverage_screening_gate') then
    raise exception 'the coverage screening gate is missing';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sleepover_owner_ck') then
    raise exception 'sleepover periods are not bridged to coverage shifts';
  end if;
end $$;
