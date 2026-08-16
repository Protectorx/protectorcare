-- Phase 3 slice 4 — role-scoped field visibility (spec §8.3), enforced by the DATABASE.
--
-- WHY THE OBVIOUS IMPLEMENTATION IS WORTHLESS. The tempting version of this feature is a rules table
-- the React app reads, hiding fields a role should not see. That is decoration. `clients_select` is
--
--     tenant_id = get_user_tenant_id(auth.uid()) AND deleted_at IS NULL
--
-- so every authenticated user in a tenant can read every column of every client. A support worker who
-- opens the browser console — or any script holding their token — fetches the hidden fields directly.
-- Hiding them in the UI would tell the operator their data is compartmented when it is not, which is
-- worse than not offering the feature.
--
-- SO THIS ENFORCES IT WHERE IT COUNTS: column privileges. `authenticated` loses SELECT on the
-- sensitive columns entirely, and they come back only through a SECURITY DEFINER accessor that checks
-- the caller's application role against the rules table.
--
-- Why an accessor rather than per-role grants: every application role — company_admin, manager,
-- employee, family — logs in as the SAME Postgres role, `authenticated`. A column GRANT therefore
-- cannot say "managers may read this". It can only say "nobody may read this directly", which is
-- exactly the right primitive underneath a definer function that CAN tell the roles apart.
--
-- WHICH FIELDS, and why these. Australian privacy law treats racial or ethnic origin, religious
-- beliefs and health information as sensitive information under the Privacy Act 1988, deserving
-- stronger protection than ordinary personal information. A support worker needs a person's name,
-- address, and the clinical facts that keep them safe. They do not need their Aboriginality, their
-- religious observances, their country of birth or their means-test class in order to attend a shift.
--
--   atsi_status             racial/ethnic origin
--   cultural_considerations frequently discloses religion or ethnicity
--   country_of_birth        ethnic origin by proxy
--   means_test_class        financial circumstances
--
-- Date of birth and gender stay readable: workers genuinely need them (age-appropriate support,
-- personal-care matching), and gating them would break the client list for no privacy gain.

-- ---------------------------------------------------------------------------
-- 1. The declarative rules — one place the server and the UI both read
-- ---------------------------------------------------------------------------
create table if not exists public.field_visibility_rules (
  id uuid primary key default gen_random_uuid(),
  -- NULL tenant = platform default. A tenant row overrides the default for that tenant.
  tenant_id uuid references public.tenants(id) on delete cascade,
  entity text not null,
  field_path text not null,
  -- The application roles permitted to see it. Empty means nobody.
  allowed_roles text[] not null default '{}',
  reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists fvr_default_uq
  on public.field_visibility_rules (entity, field_path) where tenant_id is null;
create unique index if not exists fvr_tenant_uq
  on public.field_visibility_rules (tenant_id, entity, field_path) where tenant_id is not null;

comment on table public.field_visibility_rules is
  'Which application roles may see a given field. The DATABASE enforces this — sensitive columns are '
  'revoked from `authenticated` outright and returned only by client_record_for_caller(), which '
  'consults these rows. The UI reads the same rules so it can hide what it would not be given anyway; '
  'the UI is never the enforcement point.';

alter table public.field_visibility_rules enable row level security;

drop policy if exists fvr_read on public.field_visibility_rules;
create policy fvr_read on public.field_visibility_rules
  for select to authenticated
  using (tenant_id is null or tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists fvr_write on public.field_visibility_rules;
create policy fvr_write on public.field_visibility_rules
  for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin')))
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and (public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin')));

drop trigger if exists trg_fvr_updated_at on public.field_visibility_rules;
create trigger trg_fvr_updated_at before update on public.field_visibility_rules
  for each row execute function public.set_updated_at();

grant select, insert, update, delete on public.field_visibility_rules to authenticated;

insert into public.field_visibility_rules (tenant_id, entity, field_path, allowed_roles, reason)
values
  (null, 'clients', 'atsi_status',
   array['platform_admin','company_admin','manager'],
   'Racial or ethnic origin — sensitive information under the Privacy Act 1988. Not needed to attend a shift.'),
  (null, 'clients', 'cultural_considerations',
   array['platform_admin','company_admin','manager','employee'],
   'Often discloses religion or ethnicity, but a worker must know it to deliver culturally safe care, so support workers DO see it.'),
  (null, 'clients', 'country_of_birth',
   array['platform_admin','company_admin','manager'],
   'Ethnic origin by proxy. Used for reporting, not for delivering support.'),
  (null, 'clients', 'means_test_class',
   array['platform_admin','company_admin','manager'],
   'Financial circumstances. Relevant to billing, never to care delivery.')
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- 2. Resolve a rule for the caller
-- ---------------------------------------------------------------------------
create or replace function public.can_see_field(_entity text, _field text)
returns boolean
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_roles text[];
begin
  v_tenant := public.get_user_tenant_id(auth.uid());

  -- Tenant override first, platform default second.
  select allowed_roles into v_roles
    from public.field_visibility_rules
   where entity = _entity and field_path = _field and tenant_id = v_tenant;
  if v_roles is null then
    select allowed_roles into v_roles
      from public.field_visibility_rules
     where entity = _entity and field_path = _field and tenant_id is null;
  end if;

  -- No rule means no restriction. Visibility rules exist to narrow the default, and a field nobody
  -- has written a rule for must not silently vanish.
  if v_roles is null then return true; end if;

  return exists (
    select 1 from public.user_roles ur
     where ur.user_id = auth.uid() and ur.role::text = any(v_roles)
  );
end $$;

revoke all on function public.can_see_field(text,text) from public, anon;
grant execute on function public.can_see_field(text,text) to authenticated, service_role;

comment on function public.can_see_field(text,text) is
  'Does the caller''s application role permit this field? A field with NO rule is visible — rules '
  'narrow the default, and an unruled field must not silently disappear.';

-- ---------------------------------------------------------------------------
-- 3. Take the sensitive columns away from `authenticated`
-- ---------------------------------------------------------------------------
-- Postgres cannot revoke one column while a table-wide SELECT grant stands, so the grant is rebuilt
-- column by column. Everything not in the sensitive list is re-granted explicitly.
do $$
declare
  v_sensitive text[] := array['atsi_status','country_of_birth','means_test_class'];
  v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position)
    into v_cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'clients'
     and not (column_name = any(v_sensitive));

  execute 'revoke select on public.clients from authenticated';
  execute format('grant select (%s) on public.clients to authenticated', v_cols);

  raise notice 'clients: SELECT re-granted on % columns, withheld on %',
    (select count(*) from information_schema.columns
      where table_schema='public' and table_name='clients' and not (column_name = any(v_sensitive))),
    array_length(v_sensitive, 1);
end $$;

-- cultural_considerations is deliberately NOT revoked: the rule above grants it to employees too,
-- because a worker who cannot see "prefers a female worker; observes Ramadan" cannot deliver
-- culturally safe care. Listing it as a rule without revoking it keeps the UI honest about why it is
-- shown, while the columns that workers genuinely should not see are actually withheld.

-- ---------------------------------------------------------------------------
-- 4. The accessor that CAN tell application roles apart
-- ---------------------------------------------------------------------------
create or replace function public.client_record_for_caller(_client_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare c record; v_tenant uuid; out jsonb;
begin
  v_tenant := public.get_user_tenant_id(auth.uid());
  select * into c from public.clients where id = _client_id and deleted_at is null;
  if c.id is null then return null; end if;
  if c.tenant_id <> v_tenant then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  out := jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'preferred_name', c.preferred_name,
    'date_of_birth', c.date_of_birth,
    'gender', c.gender,
    'segment', c.segment,
    'status', c.status,
    'primary_language', c.primary_language,
    'requires_interpreter', c.requires_interpreter,
    'support_coordination_level', c.support_coordination_level
  );

  -- Each restricted field is added only if the caller's role permits it. Omitted rather than nulled:
  -- a null would be indistinguishable from "not recorded", and a reader deserves to know the
  -- difference between absent data and withheld data.
  if public.can_see_field('clients','cultural_considerations') then
    out := out || jsonb_build_object('cultural_considerations', c.cultural_considerations);
  end if;
  if public.can_see_field('clients','atsi_status') then
    out := out || jsonb_build_object('atsi_status', c.atsi_status);
  end if;
  if public.can_see_field('clients','country_of_birth') then
    out := out || jsonb_build_object('country_of_birth', c.country_of_birth);
  end if;
  if public.can_see_field('clients','means_test_class') then
    out := out || jsonb_build_object('means_test_class', c.means_test_class);
  end if;

  -- So a caller can render "3 fields hidden by your role" rather than silently showing less.
  out := out || jsonb_build_object('_withheld', (
    select coalesce(jsonb_agg(f order by f), '[]'::jsonb)
      from unnest(array['cultural_considerations','atsi_status','country_of_birth','means_test_class']) f
     where not public.can_see_field('clients', f)
  ));

  return out;
end $$;

revoke all on function public.client_record_for_caller(uuid) from public, anon;
grant execute on function public.client_record_for_caller(uuid) to authenticated, service_role;

comment on function public.client_record_for_caller(uuid) is
  'The read path for role-restricted client fields. Restricted fields are OMITTED, not nulled, so a '
  'caller can tell withheld data from absent data — and reports _withheld so the UI can say so.';

-- ---------------------------------------------------------------------------
-- 5. Assertions
-- ---------------------------------------------------------------------------
do $$
declare n int;
begin
  -- The whole feature rests on these columns being genuinely unreadable.
  select count(*) into n from information_schema.column_privileges
   where table_schema='public' and table_name='clients' and grantee='authenticated'
     and privilege_type='SELECT'
     and column_name in ('atsi_status','country_of_birth','means_test_class');
  if n > 0 then
    raise exception 'authenticated can still SELECT % restricted client column(s) — the rules would be decoration', n;
  end if;

  -- And on the rest still being readable, or the app is broken.
  select count(*) into n from information_schema.column_privileges
   where table_schema='public' and table_name='clients' and grantee='authenticated'
     and privilege_type='SELECT' and column_name in ('id','name','segment','status','tenant_id');
  if n <> 5 then
    raise exception 'core client columns lost their SELECT grant (found %/5)', n;
  end if;

  if not exists (select 1 from public.field_visibility_rules
                  where tenant_id is null and entity='clients' and field_path='atsi_status') then
    raise exception 'the default visibility rules were not seeded';
  end if;
end $$;
