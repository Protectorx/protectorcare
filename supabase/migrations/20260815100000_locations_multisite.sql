-- Locations & Multi-site: a real site entity, and the ability to attribute people and shifts to one.
--
-- Verified absent before building: no `location_id`, `site_id` or `branch_id` anywhere in the schema,
-- and nothing location-like to reuse (`warehouses` does not exist; `childcare_centres` is a
-- segment-specific table, not a general site). So this is a new concept rather than a rename.
--
-- SCOPE. A location is an operating site within one tenant: a branch, office or service hub. It is
-- deliberately NOT a tenant boundary — cross-organisation grouping is the separate Franchise & Group
-- concern, which builds on this. Attribution columns are nullable everywhere, so nothing breaks for a
-- single-site provider and no backfill is required.
--
-- WHAT IS DELIBERATELY NOT HERE
--   * No per-location timezone. tenants.timezone feeds tenant_tz(), which every naive-timestamp →
--     absolute-instant conversion in the money path depends on. A location column that looked
--     authoritative but was not wired into that resolver would be a trap, so it is omitted rather
--     than half-built. `state` IS included, because public_holidays.jurisdiction already works that
--     way and a provider operating across state lines genuinely needs it.
--   * No hierarchy. Parent/child sites belong with Franchise & Group.

create table if not exists public.locations (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  name         text not null,
  code         text,                    -- short operator-facing reference, e.g. "SYD-N"
  address_line text,
  suburb       text,
  state        text,                    -- AU state/territory; drives public-holiday jurisdiction
  postcode     text,
  phone        text,
  email        text,
  notes        text,
  is_active    boolean not null default true,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  -- A code is optional, but must be unique within the tenant when given, so it can be used as a
  -- stable operator reference in exports and rosters.
  constraint locations_code_unique_per_tenant unique (tenant_id, code)
);

comment on table public.locations is
  'Operating sites within a tenant (branch / office / service hub). NOT a tenant boundary — cross-organisation grouping is Franchise & Group. Attribution from clients, employees and shifts is nullable, so single-site providers are unaffected.';
comment on column public.locations.state is
  'AU state or territory. Used for public-holiday jurisdiction; deliberately NOT a timezone override, because tenant_tz() is what the money path resolves against.';

create index if not exists locations_tenant_idx on public.locations (tenant_id) where is_active;

alter table public.locations enable row level security;

-- Read: any authenticated member of the tenant. Manage: managers and admins, matching how other
-- operational reference data behaves. `TO authenticated` explicitly — a permissive policy must never
-- be declared TO public (invariant P4).
drop policy if exists locations_tenant_read on public.locations;
create policy locations_tenant_read on public.locations
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists locations_manage on public.locations;
create policy locations_manage on public.locations
  for all to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::public.app_role)
      or public.has_role(auth.uid(), 'company_admin'::public.app_role)
      or public.has_role(auth.uid(), 'platform_admin'::public.app_role))
  )
  with check (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::public.app_role)
      or public.has_role(auth.uid(), 'company_admin'::public.app_role)
      or public.has_role(auth.uid(), 'platform_admin'::public.app_role))
  );

-- Auditors observe, never mutate — same restrictive pattern as every other operational table.
drop policy if exists auditor_no_insert on public.locations;
create policy auditor_no_insert on public.locations
  as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.locations;
create policy auditor_no_update on public.locations
  as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.locations;
create policy auditor_no_delete on public.locations
  as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

drop trigger if exists trg_locations_updated_at on public.locations;
create trigger trg_locations_updated_at
  before update on public.locations
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Attribution — all nullable, so a single-site tenant is unaffected
-- ---------------------------------------------------------------------------
alter table public.clients       add column if not exists location_id uuid references public.locations(id) on delete set null;
alter table public.employees     add column if not exists location_id uuid references public.locations(id) on delete set null;
alter table public.client_shifts add column if not exists location_id uuid references public.locations(id) on delete set null;

create index if not exists clients_location_idx       on public.clients (location_id)       where location_id is not null;
create index if not exists employees_location_idx     on public.employees (location_id)     where location_id is not null;
create index if not exists client_shifts_location_idx on public.client_shifts (location_id) where location_id is not null;

comment on column public.client_shifts.location_id is
  'Operating site this shift belongs to. Nullable — an unattributed shift is valid and simply does not appear in per-location breakdowns.';

-- ON DELETE SET NULL rather than CASCADE, deliberately: closing a site must never delete the shifts,
-- clients or staff records that were attributed to it. History outlives the site.

-- ---------------------------------------------------------------------------
-- Cross-site rollup, honest about what it can and cannot attribute
-- ---------------------------------------------------------------------------
create or replace function public.location_rollup(_from date default null, _to date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_out jsonb;
begin
  v_tenant := public.get_user_tenant_id(auth.uid());
  if v_tenant is null then return '[]'::jsonb; end if;

  select coalesce(jsonb_agg(x order by x->>'name'), '[]'::jsonb) into v_out
  from (
    select jsonb_build_object(
      'location_id', l.id,
      'name', l.name,
      'code', l.code,
      'state', l.state,
      'is_active', l.is_active,
      'clients',  (select count(*) from public.clients c
                    where c.tenant_id = v_tenant and c.location_id = l.id and c.deleted_at is null),
      'staff',    (select count(*) from public.employees e
                    where e.tenant_id = v_tenant and e.location_id = l.id and e.deleted_at is null and e.is_active),
      'shifts',   (select count(*) from public.client_shifts s
                    where s.tenant_id = v_tenant and s.location_id = l.id
                      and (_from is null or s.shift_date >= _from)
                      and (_to   is null or s.shift_date <= _to))
    ) as x
    from public.locations l
    where l.tenant_id = v_tenant
  ) t;

  -- Unattributed rows are reported as their own bucket rather than silently dropped: a rollup that
  -- hides 200 unassigned shifts reads as "we have no gaps" when the opposite is true.
  return jsonb_build_object(
    'locations', v_out,
    'unattributed', jsonb_build_object(
      'clients', (select count(*) from public.clients c
                   where c.tenant_id = v_tenant and c.location_id is null and c.deleted_at is null),
      'staff',   (select count(*) from public.employees e
                   where e.tenant_id = v_tenant and e.location_id is null and e.deleted_at is null and e.is_active),
      'shifts',  (select count(*) from public.client_shifts s
                   where s.tenant_id = v_tenant and s.location_id is null
                     and (_from is null or s.shift_date >= _from)
                     and (_to   is null or s.shift_date <= _to))
    )
  );
end;
$$;

revoke all on function public.location_rollup(date, date) from public, anon;
grant execute on function public.location_rollup(date, date) to authenticated;

comment on function public.location_rollup(date, date) is
  'Per-location counts of clients, active staff and shifts for the caller''s tenant, plus an explicit unattributed bucket so unassigned records are visible rather than hidden.';
