-- BR-1 — CARE-PROVIDER SUBCONTRACTORS ARE NON-REGISTERED AND OPERATE UNDER PRTCAS (docs/business-rules.md)
--
-- Owner rule (2026-10-02): "subcontractors can only signup and operate under prtcas as non registered NDIS
-- or Agedcare provider, no acception". Refined by the owner the same day:
--   1. Any organisation's admin may ADD a subcontractor. It is onboarded and allocated to PRTCAS, and it
--      cannot provide care services until onboarding is complete and PRTCAS has approved it.
--   2. A registration number is not asked for. An applicant who gives one is not a subcontractor — they
--      go to the registered-provider path (choose a plan).
--   3. A subcontractor that becomes registered must choose a plan and is moved out from under PRTCAS
--      after 30 days' notice; until then it keeps operating under PRTCAS and cannot claim on its own.
--   4. Hard stop: check against the NDIS and aged-care provider registers; a registered business can't be
--      a subcontractor.
--
-- SCOPE: care-provider subcontractors only (business_entities.entity_type = 'provider').
--   * Plan-management firms are NOT bound by BR-1 (owner, answered: "Plan manager has their dedicated
--     portal and UI they get their own") — they keep their own registration and claim under it.
--   * Support-coordination firms are NOT bound by BR-1 either (owner, answered: "Support coordinator is the
--     same") — own portal, own registration.
--   * In-house coordination (a tenant's own employees as coordinators: coordinator_assignments, /coordination)
--     is a client choice, separate from external SC firms, and is not touched here.
-- Nothing below reads, writes or constrains a plan_management or support_coordination row, or any
-- coordinator_assignments / employee-coordinator data.

-- ── 0. helpers ────────────────────────────────────────────────────────────────────────────────────
create or replace function public._prtcas_tenant_id()
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select id from public.tenants where is_platform is true limit 1;   -- tenants_one_platform_uidx: at most one
$$;
revoke all on function public._prtcas_tenant_id() from public, anon, authenticated;

-- Does a free-text registration status claim registration? NULL / blank / an "unregistered" spelling = no.
create or replace function public._claims_registration(_status text)
returns boolean language sql immutable set search_path to 'pg_catalog' as $$
  select coalesce(lower(regexp_replace(btrim(_status), '[\s_-]+', ' ', 'g')), '')
         not in ('', 'unregistered', 'not registered', 'non registered', 'none', 'n/a', 'na', 'no');
$$;
revoke all on function public._claims_registration(text) from public, anon, authenticated;

-- Business-name key for register matching: lower-case alphanumerics with company-form words dropped,
-- so "Sunrise Supports Pty. Ltd." and "SUNRISE SUPPORTS" compare equal.
create or replace function public._norm_business_name(_name text)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select nullif(regexp_replace(
           regexp_replace(lower(coalesce(_name, '')), '\m(pty|ltd|limited|proprietary|inc|incorporated|co|the|trust|trustee|for|as)\M', ' ', 'g'),
           '[^a-z0-9]', '', 'g'), '');
$$;
revoke all on function public._norm_business_name(text) from public, anon, authenticated;

-- ── 1. the register hard stop ─────────────────────────────────────────────────────────────────────
-- Screens a business against public.provider_register (both programs: the NDIS Commission register and the
-- aged-care provider register, loaded by refresh-provider-register from provider_register_sources). Matches
-- on registration number, ABN, or normalised legal name, against rows currently 'registered' and in force.
-- A program whose register holds no rows cannot be checked: it is reported register_loaded=false, never as
-- a pass that looks like a real check (fail closed only where data exists).
create or replace function public.provider_register_screen(_abn text, _legal_name text, _registration_number text default null)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_abn text := nullif(regexp_replace(coalesce(_abn, ''), '[^0-9]', '', 'g'), '');
        v_name text := public._norm_business_name(_legal_name);
        v_num text := nullif(upper(regexp_replace(coalesce(_registration_number, ''), '[^A-Za-z0-9]', '', 'g')), '');
        v_prog text; v_loaded boolean; v_rn text; v_ln text; v_src text; v_ver text; v_on text;
        v_out jsonb := '{}'::jsonb; v_registered boolean := false;
begin
  foreach v_prog in array array['ndis', 'aged_care'] loop
    v_loaded := exists (select 1 from public.provider_register where program = v_prog);
    select pr.registration_number, pr.legal_name, pr.source, pr.source_version,
           case when v_num is not null and pr.registration_number_norm = v_num then 'registration_number'
                when v_abn is not null and regexp_replace(coalesce(pr.abn, ''), '[^0-9]', '', 'g') = v_abn then 'abn'
                else 'legal_name' end
      into v_rn, v_ln, v_src, v_ver, v_on
      from public.provider_register pr
     where pr.program = v_prog and pr.status = 'registered'
       and (pr.effective_to is null or pr.effective_to >= current_date)
       and ((v_num is not null and pr.registration_number_norm = v_num)
         or (v_abn is not null and regexp_replace(coalesce(pr.abn, ''), '[^0-9]', '', 'g') = v_abn)
         or (v_name is not null and public._norm_business_name(pr.legal_name) = v_name))
     order by pr.registration_number limit 1;
    v_out := v_out || jsonb_build_object(v_prog, jsonb_build_object(
      'register_loaded', v_loaded, 'registered', v_rn is not null, 'matched_on', v_on,
      'registration_number', v_rn, 'legal_name', v_ln, 'source', v_src, 'source_version', v_ver));
    v_registered := v_registered or v_rn is not null;
  end loop;
  return jsonb_build_object('registered', v_registered, 'checked_at', now()) || v_out;
end; $$;
revoke all on function public.provider_register_screen(text, text, text) from public, anon, authenticated;
grant execute on function public.provider_register_screen(text, text, text) to service_role;
comment on function public.provider_register_screen(text, text, text) is
  'BR-1 hard stop: is this business on the NDIS or aged-care provider register (registration number, ABN or legal name)? Service role only (the public signup edge function); the business_entities trigger calls it internally.';

create or replace function public._is_prtcas_staff(_uid uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select public.has_role(_uid, 'platform_admin'::app_role)
      or (public.get_user_tenant_id(_uid) = public._prtcas_tenant_id()
          and (public.has_role(_uid, 'company_admin'::app_role) or public.has_role(_uid, 'manager'::app_role)));
$$;
revoke all on function public._is_prtcas_staff(uuid) from public, anon, authenticated;

-- ── 2. the subcontractor record ───────────────────────────────────────────────────────────────────
alter table public.business_entities
  add column if not exists referred_by_tenant_id uuid references public.tenants(id),
  add column if not exists referred_by uuid,
  add column if not exists referred_at timestamptz,
  add column if not exists exited_at timestamptz;
comment on column public.business_entities.referred_by_tenant_id is
  'BR-1: the organisation that added (referred) this care-provider subcontractor. Its holder (tenant_id) is always PRTCAS.';
comment on column public.business_entities.exited_at is
  'BR-1: set when a care-provider subcontractor that became registered completes its 30-day notice and leaves PRTCAS for its own tenancy.';

-- Existing data (this branch is not in production): bring care-provider rows into line, audit-logged.
do $$
declare v_platform uuid := public._prtcas_tenant_id(); r record;
begin
  if exists (select 1 from public.business_entities where entity_type = 'provider' and tenant_id is distinct from v_platform) then
    if v_platform is null then
      raise exception 'BR-1: care-provider subcontractors exist but no PRTCAS platform tenant (tenants.is_platform) is configured';
    end if;
    for r in select id, tenant_id from public.business_entities where entity_type = 'provider' and tenant_id is distinct from v_platform loop
      insert into public.audit_logs (tenant_id, action, entity_type, entity_id, old_data, new_data)
      values (v_platform, 'br1_subcontractor_allocated_to_prtcas', 'business_entities', r.id,
              jsonb_build_object('tenant_id', r.tenant_id), jsonb_build_object('tenant_id', v_platform, 'referred_by_tenant_id', r.tenant_id));
    end loop;
    update public.business_entity_documents d set tenant_id = v_platform
      from public.business_entities b where b.id = d.entity_id and b.entity_type = 'provider' and b.tenant_id is distinct from v_platform;
    update public.business_entities set referred_by_tenant_id = coalesce(referred_by_tenant_id, tenant_id), tenant_id = v_platform
     where entity_type = 'provider' and tenant_id is distinct from v_platform;
  end if;

  for r in select id, ndis_registration_id from public.business_entities
            where entity_type = 'provider' and ndis_registration_id is not null and btrim(ndis_registration_id) <> '' loop
    insert into public.audit_logs (tenant_id, action, entity_type, entity_id, old_data, new_data)
    values (v_platform, 'br1_subcontractor_registration_cleared', 'business_entities', r.id,
            jsonb_build_object('ndis_registration_id', r.ndis_registration_id), jsonb_build_object('ndis_registration_id', null));
  end loop;
  update public.business_entities set ndis_registration_id = null where entity_type = 'provider' and ndis_registration_id is not null;

  if exists (select 1 from public.business_entities where entity_type = 'provider' and own_tenant_id = v_platform) then
    raise exception 'BR-1: a care-provider subcontractor''s workspace is the PRTCAS platform tenant — fix own_tenant_id before migrating';
  end if;
  if exists (select own_tenant_id from public.business_entities where entity_type = 'provider' and own_tenant_id is not null
             group by own_tenant_id having count(*) > 1) then
    raise exception 'BR-1: two care-provider subcontractors share one workspace tenant — fix own_tenant_id before migrating';
  end if;

  for r in select tr.tenant_id, tr.program, tr.status, tr.registration_number
             from public.tenant_registrations tr
             join public.business_entities b on b.own_tenant_id = tr.tenant_id and b.entity_type = 'provider'
            where tr.status = 'registered' loop
    insert into public.audit_logs (tenant_id, action, entity_type, entity_id, old_data, new_data)
    values (r.tenant_id, 'br1_subcontractor_registration_revoked', 'tenant_registrations', r.tenant_id,
            jsonb_build_object('program', r.program, 'status', r.status, 'registration_number', r.registration_number),
            jsonb_build_object('program', r.program, 'status', 'unregistered', 'umbrella_tenant_id', v_platform,
                               'note', 'a registered subcontractor leaves through subcontractor_declare_registration (30-day notice)'));
  end loop;
  if v_platform is not null then
    insert into public.tenant_registrations (tenant_id, program, status, umbrella_tenant_id)
    select distinct b.own_tenant_id, p.prog, 'unregistered', v_platform
      from public.business_entities b cross join (values ('ndis'), ('aged_care')) p(prog)
     where b.entity_type = 'provider' and b.own_tenant_id is not null
    on conflict (tenant_id, program) do update
      set status = 'unregistered', registration_number = null, umbrella_tenant_id = excluded.umbrella_tenant_id,
          verified_at = null, verified_by = null, verification_method = null, updated_at = now();
  end if;

  for r in select p.id, p.ndis_registration_status from ndis.providers p
            where public._claims_registration(p.ndis_registration_status)
              and exists (select 1 from public.business_entities b where b.provider_id = p.id and b.entity_type = 'provider') loop
    insert into public.audit_logs (tenant_id, action, entity_type, entity_id, old_data, new_data)
    values (v_platform, 'br1_subcontractor_provider_unregistered', 'ndis.providers', r.id,
            jsonb_build_object('ndis_registration_status', r.ndis_registration_status),
            jsonb_build_object('ndis_registration_status', 'unregistered'));
    update ndis.providers set ndis_registration_status = 'unregistered', updated_at = now() where id = r.id;
  end loop;
end $$;

alter table public.business_entities drop constraint if exists business_entities_provider_never_registered;
alter table public.business_entities add constraint business_entities_provider_never_registered
  check (entity_type <> 'provider' or ndis_registration_id is null);

create unique index if not exists business_entities_provider_own_tenant_uidx
  on public.business_entities (own_tenant_id) where own_tenant_id is not null and entity_type = 'provider';

create or replace function public.tg_business_entities_prtcas_only()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare v_platform uuid; v_created timestamptz; v_screen jsonb; v_prog text;
begin
  if new.entity_type is distinct from 'provider' then
    if tg_op = 'UPDATE' and old.entity_type = 'provider' then
      raise exception 'subcontractor_prtcas_only: a care-provider subcontractor cannot be re-typed' using errcode = 'check_violation';
    end if;
    return new;   -- plan management / support coordination firms: own portal, own registration — out of BR-1
  end if;
  v_platform := public._prtcas_tenant_id();
  if v_platform is null then
    raise exception 'subcontractor_prtcas_only: PRTCAS (the platform tenant) is not configured, so no subcontractor can be recorded'
      using errcode = 'check_violation';
  end if;

  -- Any organisation may add a subcontractor, but it is allocated to PRTCAS: the adder is kept as the referrer.
  if tg_op = 'INSERT' and new.tenant_id is distinct from v_platform then
    new.referred_by_tenant_id := coalesce(new.referred_by_tenant_id, new.tenant_id);
    new.referred_at := coalesce(new.referred_at, now());
    new.tenant_id := v_platform;
  elsif tg_op = 'UPDATE' and new.tenant_id is distinct from old.tenant_id then
    raise exception 'subcontractor_prtcas_only: a subcontractor operates only under PRTCAS and cannot be moved to another organisation'
      using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and new.referred_by_tenant_id is distinct from old.referred_by_tenant_id and old.referred_by_tenant_id is not null then
    raise exception 'subcontractor_prtcas_only: the referring organisation is a historical fact and cannot be changed' using errcode = 'check_violation';
  end if;

  -- Never registered while a subcontractor.
  if new.ndis_registration_id is not null and btrim(new.ndis_registration_id) <> '' then
    raise exception 'subcontractor_registered_provider: a subcontractor is not NDIS or aged-care registered. A registered provider chooses a plan and signs up for its own tenancy instead.'
      using errcode = 'check_violation';
  end if;
  new.ndis_registration_id := null;
  if new.provider_id is not null and exists (
       select 1 from ndis.providers p where p.id = new.provider_id and public._claims_registration(p.ndis_registration_status)) then
    raise exception 'subcontractor_registered_provider: that NDIS provider record is registered, so it cannot be a PRTCAS subcontractor'
      using errcode = 'check_violation';
  end if;

  -- Register hard stop: on creation, when identity changes, and at the moment it is approved to operate.
  if tg_op = 'INSERT' or new.abn is distinct from old.abn or new.legal_name is distinct from old.legal_name
     or (new.status = 'active' and old.status is distinct from 'active') then
    v_screen := public.provider_register_screen(new.abn, new.legal_name, null);
    if (v_screen->>'registered')::boolean then
      v_prog := case when (v_screen->'ndis'->>'registered')::boolean then 'NDIS' else 'aged care' end;
      raise exception 'subcontractor_registered_provider: the % provider register lists this business (matched on %), so it cannot be a PRTCAS subcontractor. A registered provider chooses a plan and signs up for its own tenancy.',
        v_prog, coalesce(v_screen->'ndis'->>'matched_on', v_screen->'aged_care'->>'matched_on')
        using errcode = 'check_violation';
    end if;
  end if;

  -- Exit is one-way.
  if tg_op = 'UPDATE' and old.exited_at is not null and (new.exited_at is distinct from old.exited_at or new.status is distinct from 'exited') then
    raise exception 'subcontractor_exited: this business has left PRTCAS for its own tenancy and cannot be reinstated as a subcontractor'
      using errcode = 'check_violation';
  end if;

  -- The workspace: set once, never moved or detached.
  if tg_op = 'UPDATE' and old.own_tenant_id is not null and new.own_tenant_id is distinct from old.own_tenant_id then
    raise exception 'subcontractor_workspace_locked: a subcontractor''s workspace cannot be moved, detached or attached to another tenant'
      using errcode = 'check_violation';
  end if;
  if new.own_tenant_id is not null and (tg_op = 'INSERT' or old.own_tenant_id is null) then
    if new.own_tenant_id = v_platform then
      raise exception 'subcontractor_workspace_locked: PRTCAS''s own tenant cannot be a subcontractor workspace' using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.tenant_registrations tr where tr.tenant_id = new.own_tenant_id and tr.status = 'registered') then
      raise exception 'subcontractor_registered_provider: that tenant is a registered provider, and a registered provider cannot be made a subcontractor'
        using errcode = 'check_violation';
    end if;
    -- Only a workspace minted in this same transaction (provision_subcontractor_workspace): an existing
    -- organisation's tenancy can never be converted into a subcontractor.
    select created_at into v_created from public.tenants where id = new.own_tenant_id;
    if v_created is null or v_created < now() then
      raise exception 'subcontractor_workspace_locked: an existing tenant cannot be converted into a subcontractor workspace'
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end; $$;
revoke all on function public.tg_business_entities_prtcas_only() from public, anon, authenticated;
drop trigger if exists business_entities_prtcas_only on public.business_entities;
create trigger business_entities_prtcas_only before insert or update on public.business_entities
  for each row execute function public.tg_business_entities_prtcas_only();

-- A newly attached workspace is declared unregistered-under-PRTCAS for both programs.
create or replace function public.tg_business_entities_workspace_unregistered()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.entity_type = 'provider' and new.own_tenant_id is not null
     and (tg_op = 'INSERT' or old.own_tenant_id is distinct from new.own_tenant_id) then
    insert into public.tenant_registrations (tenant_id, program, status, umbrella_tenant_id)
    select new.own_tenant_id, p.prog, 'unregistered', public._prtcas_tenant_id() from (values ('ndis'), ('aged_care')) p(prog)
    on conflict (tenant_id, program) do update
      set status = 'unregistered', registration_number = null, umbrella_tenant_id = excluded.umbrella_tenant_id,
          verified_at = null, verified_by = null, verification_method = null, updated_at = now();
  end if;
  return null;
end; $$;
revoke all on function public.tg_business_entities_workspace_unregistered() from public, anon, authenticated;
drop trigger if exists business_entities_workspace_unregistered on public.business_entities;
create trigger business_entities_workspace_unregistered after insert or update of own_tenant_id on public.business_entities
  for each row execute function public.tg_business_entities_workspace_unregistered();

-- The organisation that added a subcontractor hears the outcome of its onboarding — nothing more.
create or replace function public.tg_business_entities_notify_referrer()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.entity_type = 'provider' and new.referred_by_tenant_id is not null
     and new.referred_by_tenant_id is distinct from new.tenant_id
     and new.onboarding_status is distinct from old.onboarding_status
     and new.onboarding_status in ('active', 'rejected') then
    perform public._notify_tenant_managers(new.referred_by_tenant_id,
      case new.onboarding_status when 'active' then 'Subcontractor approved by PRTCAS' else 'Subcontractor not approved by PRTCAS' end,
      coalesce(new.trading_name, new.legal_name) || case new.onboarding_status
        when 'active' then ' completed onboarding and is now a PRTCAS subcontractor.'
        else ' was not approved as a PRTCAS subcontractor.' end,
      'subcontractor_referral', '/dashboard');
  end if;
  return null;
end; $$;
revoke all on function public.tg_business_entities_notify_referrer() from public, anon, authenticated;
drop trigger if exists business_entities_notify_referrer on public.business_entities;
create trigger business_entities_notify_referrer after update of onboarding_status on public.business_entities
  for each row execute function public.tg_business_entities_notify_referrer();

-- ── 3. a subcontractor workspace can't declare itself registered or claim on its own ──────────────
create or replace function public.tg_tenant_registrations_subcontractor_unregistered()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if exists (select 1 from public.business_entities b
              where b.own_tenant_id = new.tenant_id and b.entity_type = 'provider' and b.exited_at is null) then
    if new.status is distinct from 'unregistered' then
      raise exception 'subcontractor_cannot_register: this workspace belongs to a PRTCAS subcontractor, which operates under PRTCAS and cannot claim on its own. If your business is now registered, use "Leave PRTCAS" on this page: once verified you choose a plan and move to your own tenancy after 30 days'' notice.'
        using errcode = 'check_violation';
    end if;
    new.registration_number := null;
    new.umbrella_tenant_id := public._prtcas_tenant_id();
    new.verified_at := null; new.verified_by := null;
  end if;
  return new;
end; $$;
revoke all on function public.tg_tenant_registrations_subcontractor_unregistered() from public, anon, authenticated;
drop trigger if exists tenant_registrations_subcontractor_unregistered on public.tenant_registrations;
create trigger tenant_registrations_subcontractor_unregistered before insert or update on public.tenant_registrations
  for each row execute function public.tg_tenant_registrations_subcontractor_unregistered();

create or replace function public.tg_ndis_providers_subcontractor_unregistered()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
begin
  if public._claims_registration(new.ndis_registration_status)
     and exists (select 1 from public.business_entities b where b.provider_id = new.id and b.entity_type = 'provider' and b.exited_at is null) then
    raise exception 'subcontractor_registered_provider: this provider is a PRTCAS subcontractor and cannot be recorded as registered'
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;
revoke all on function public.tg_ndis_providers_subcontractor_unregistered() from public, anon, authenticated;
drop trigger if exists ndis_providers_subcontractor_unregistered on ndis.providers;
create trigger ndis_providers_subcontractor_unregistered before update of ndis_registration_status on ndis.providers
  for each row execute function public.tg_ndis_providers_subcontractor_unregistered();

-- A registered provider's people can't run a care-provider subcontractor.
create or replace function public.tg_business_entity_members_not_registered()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.active and new.role in ('owner', 'admin')
     and exists (select 1 from public.business_entities b where b.id = new.entity_id and b.entity_type = 'provider')
     and exists (select 1 from public.profiles pr
                   join public.tenant_registrations tr on tr.tenant_id = pr.tenant_id and tr.status = 'registered'
                  where pr.id = new.user_id and pr.tenant_id is distinct from public._prtcas_tenant_id()) then
    raise exception 'subcontractor_registered_provider: this login belongs to a registered provider''s tenancy, and a registered provider cannot run a PRTCAS subcontractor'
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;
revoke all on function public.tg_business_entity_members_not_registered() from public, anon, authenticated;
drop trigger if exists business_entity_members_not_registered on public.business_entity_members;
create trigger business_entity_members_not_registered before insert or update of active, role, user_id on public.business_entity_members
  for each row execute function public.tg_business_entity_members_not_registered();

-- ── 4. no care services until onboarded and approved under PRTCAS ─────────────────────────────────
-- Care reaches a subcontractor only through a PRTCAS allocation (ndis.provider_allocations → mirror client in
-- its workspace) and is paid only through a staged claim. Both are refused unless the business is APPROVED
-- (status 'active', set by record_onboarding_review when PRTCAS approves the completed pack), held by PRTCAS
-- and has not left. A provider with no subcontractor record (marketplace/external) is not affected.
create or replace function public._subcontractor_may_deliver(_provider_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select not exists (select 1 from public.business_entities b where b.provider_id = _provider_id and b.entity_type = 'provider')
      or exists (select 1 from public.business_entities b
                  where b.provider_id = _provider_id and b.entity_type = 'provider'
                    and b.status = 'active' and b.exited_at is null
                    and coalesce(b.onboarding_status, 'active') not in ('rejected', 'suspended')
                    and b.tenant_id = public._prtcas_tenant_id());
$$;
revoke all on function public._subcontractor_may_deliver(uuid) from public, anon, authenticated;

create or replace function public.tg_provider_allocations_onboarded()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
begin
  if new.status = 'active' and (tg_op = 'INSERT' or old.status is distinct from 'active')
     and not public._subcontractor_may_deliver(new.provider_id) then
    raise exception 'subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it'
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;
revoke all on function public.tg_provider_allocations_onboarded() from public, anon, authenticated;
drop trigger if exists provider_allocations_onboarded on ndis.provider_allocations;
create trigger provider_allocations_onboarded before insert or update of status on ndis.provider_allocations
  for each row execute function public.tg_provider_allocations_onboarded();

create or replace function public.tg_subcontractor_claims_onboarded()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if not public._subcontractor_may_deliver(new.provider_id) then
    raise exception 'subcontractor_not_onboarded: this subcontractor cannot claim for care until it has completed onboarding and PRTCAS has approved it'
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;
revoke all on function public.tg_subcontractor_claims_onboarded() from public, anon, authenticated;
drop trigger if exists subcontractor_claims_onboarded on public.subcontractor_shift_claims;
create trigger subcontractor_claims_onboarded before insert on public.subcontractor_shift_claims
  for each row execute function public.tg_subcontractor_claims_onboarded();

-- ── 5. onboarding: no registration for a care provider (PM/SC unchanged) ──────────────────────────
create or replace function public.recompute_entity_onboarding(_entity_id uuid)
returns void language plpgsql volatile security definer set search_path to 'public' as $$
declare v_type text; v_status text; v_docs_ok boolean; v_fields_ok boolean;
begin
  select entity_type, onboarding_status into v_type, v_status from public.business_entities where id = _entity_id;
  if v_type is null then return; end if;
  if v_status not in ('invited','onboarding','submitted','changes_requested') then return; end if;
  select not exists (
    select 1 from public.subcontractor_requirements r
    where r.entity_type = v_type and r.is_required
      and not exists (select 1 from public.business_entity_documents d
        where d.entity_id = _entity_id and d.doc_type = r.doc_type
          and (d.expires_at is null or d.expires_at >= current_date))
  ) into v_docs_ok;
  -- BR-1: a care-provider subcontractor is never registered, so the old "provider needs an NDIS
  -- registration id" condition is gone (it made provider onboarding impossible to complete). PM/SC never
  -- had a registration condition here.
  select (legal_name is not null and abn is not null and registered_address is not null and contact_email is not null
          and bank_account_name is not null and bank_bsb is not null and bank_account_number_enc is not null)
    into v_fields_ok from public.business_entities where id = _entity_id;
  if v_docs_ok and v_fields_ok then
    update public.business_entities set onboarding_status='submitted', submitted_at=coalesce(submitted_at,now()), updated_at=now()
      where id=_entity_id and onboarding_status <> 'submitted';
  else
    update public.business_entities set onboarding_status='onboarding', submitted_at=null, updated_at=now()
      where id=_entity_id and onboarding_status='submitted';
  end if;
end; $$;
-- (CREATE OR REPLACE keeps the existing grants: service_role only, per 20260903130000.)

create or replace function public.update_my_onboarding(_entity_id uuid, _fields jsonb)
returns void language plpgsql volatile security definer set search_path to 'public' as $$
declare v_status text; v_type text;
begin
  if not exists (select 1 from public.business_entity_members m where m.entity_id = _entity_id and m.user_id = auth.uid() and m.active) then
    raise exception 'not a member of this entity';
  end if;
  select onboarding_status, entity_type into v_status, v_type from public.business_entities where id = _entity_id;
  if v_status in ('active','suspended','rejected') then raise exception 'onboarding is closed for this entity'; end if;
  if v_type = 'provider' and coalesce(btrim(_fields->>'ndis_registration_id'), '') <> '' then
    raise exception 'subcontractor_registered_provider: a subcontractor is not NDIS or aged-care registered. A registered provider chooses a plan and signs up for its own tenancy instead.';
  end if;

  update public.business_entities set
    legal_name           = coalesce(nullif(_fields->>'legal_name',''),           legal_name),
    trading_name         = coalesce(_fields->>'trading_name',                     trading_name),
    abn                  = coalesce(nullif(_fields->>'abn',''),                   abn),
    contact_email        = coalesce(nullif(_fields->>'contact_email',''),         contact_email),
    ndis_registration_id = case when v_type = 'provider' then null
                                else coalesce(_fields->>'ndis_registration_id', ndis_registration_id) end,
    registered_address   = coalesce(nullif(_fields->>'registered_address',''),    registered_address),
    bank_account_name    = coalesce(nullif(_fields->>'bank_account_name',''),     bank_account_name),
    bank_bsb             = coalesce(nullif(_fields->>'bank_bsb',''),              bank_bsb),
    bank_account_number  = coalesce(nullif(_fields->>'bank_account_number',''),   bank_account_number),
    onboarding_status    = case when onboarding_status = 'invited' then 'onboarding' else onboarding_status end,
    updated_at = now()
  where id = _entity_id;

  perform public.recompute_entity_onboarding(_entity_id);
end; $$;

-- ── 6. any organisation can add (refer) a care-provider subcontractor; PRTCAS holds and onboards it ─
create or replace function public.refer_provider_subcontractor(_legal_name text, _abn text, _contact_email text, _trading_name text default null)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_platform uuid := public._prtcas_tenant_id(); v_id uuid; v_abn text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'manager'::app_role)
                              or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  if v_platform is null then raise exception 'platform_not_configured'; end if;
  if coalesce(length(btrim(_legal_name)), 0) < 2 then raise exception 'legal_name_required'; end if;
  if coalesce(btrim(_contact_email), '') !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'contact_email_required'; end if;
  v_abn := nullif(regexp_replace(coalesce(_abn, ''), '[^0-9]', '', 'g'), '');

  insert into public.business_entities (tenant_id, entity_type, legal_name, trading_name, abn, contact_email, status, onboarding_status,
                                        invited_by, referred_by_tenant_id, referred_by, referred_at)
  values (v_platform, 'provider', btrim(_legal_name), nullif(btrim(coalesce(_trading_name, '')), ''), v_abn, lower(btrim(_contact_email)),
          'invited', 'invited', v_uid, case when v_tenant = v_platform then null else v_tenant end, v_uid, now())
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_platform, v_uid, 'br1_subcontractor_referred', 'business_entities', v_id,
          jsonb_build_object('referred_by_tenant_id', v_tenant, 'legal_name', btrim(_legal_name)));
  if v_tenant <> v_platform then
    perform public._notify_tenant_managers(v_platform, 'New subcontractor referral',
      btrim(_legal_name) || ' was added by ' || coalesce((select name from public.tenants where id = v_tenant), 'another organisation')
      || '. They have been sent onboarding; review their pack when it is submitted.', 'subcontractor_referral', '/admin');
  end if;
  return v_id;
end; $$;
revoke all on function public.refer_provider_subcontractor(text, text, text, text) from public, anon;
grant execute on function public.refer_provider_subcontractor(text, text, text, text) to authenticated;

-- ── 7. a subcontractor that becomes registered: verify → choose a plan → 30 days' notice → own tenancy ──
create table if not exists public.subcontractor_transitions (
  id                  uuid primary key default gen_random_uuid(),
  entity_id           uuid not null references public.business_entities(id) on delete cascade,
  workspace_tenant_id uuid not null references public.tenants(id),
  program             text not null check (program in ('ndis', 'aged_care')),
  registration_number text not null,
  status              text not null default 'declared' check (status in ('declared', 'verified', 'notice', 'completed', 'cancelled')),
  register_match      jsonb,
  verification_method text check (verification_method in ('register_auto', 'manual')),
  plan_code           text,
  declared_by         uuid not null,
  declared_at         timestamptz not null default now(),
  verified_by         uuid,
  verified_at         timestamptz,
  plan_chosen_by      uuid,
  notice_started_at   timestamptz,
  notice_ends_at      timestamptz,
  completed_at        timestamptz,
  cancelled_by        uuid,
  cancelled_at        timestamptz,
  cancel_reason       text check (cancel_reason is null or length(cancel_reason) <= 2000),
  constraint st_notice_window check (status <> 'notice' or (notice_started_at is not null and notice_ends_at = notice_started_at + interval '30 days' and plan_code is not null))
);
create unique index if not exists subcontractor_transitions_open_uidx
  on public.subcontractor_transitions (entity_id) where status in ('declared', 'verified', 'notice');
create index if not exists subcontractor_transitions_due_idx on public.subcontractor_transitions (notice_ends_at) where status = 'notice';
alter table public.subcontractor_transitions enable row level security;
drop policy if exists st_read on public.subcontractor_transitions;
create policy st_read on public.subcontractor_transitions for select to authenticated
  using (public._is_prtcas_staff(auth.uid())
         or exists (select 1 from public.business_entity_members m
                     where m.entity_id = subcontractor_transitions.entity_id and m.user_id = auth.uid() and m.active));
comment on table public.subcontractor_transitions is
  'BR-1: a care-provider subcontractor that becomes registered leaves PRTCAS — declared → verified (register or PRTCAS) → plan chosen and 30-day notice → completed (own tenancy); cancel at any open step. Written only by the subcontractor_* / *_subcontractor_transition RPCs; every step is audit-logged.';
select public._attach_auditor_write_block();

-- Who hears about a transition step: PRTCAS managers, the subcontractor's owners/admins, and the referring
-- organisation's managers. Participants served under PRTCAS are told separately (portal logins).
create or replace function public._notify_subcontractor_transition(_t public.subcontractor_transitions, _title text, _msg text)
returns void language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare e public.business_entities; v_platform uuid := public._prtcas_tenant_id();
begin
  select * into e from public.business_entities where id = _t.entity_id;
  perform public._notify_tenant_managers(v_platform, _title, coalesce(e.trading_name, e.legal_name) || ': ' || _msg, 'subcontractor_transition', '/admin');
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select coalesce(_t.workspace_tenant_id, v_platform), m.user_id, _title, _msg, 'subcontractor_transition', '/admin'
    from public.business_entity_members m where m.entity_id = e.id and m.active and m.role in ('owner', 'admin');
  if e.referred_by_tenant_id is not null and e.referred_by_tenant_id <> v_platform then
    perform public._notify_tenant_managers(e.referred_by_tenant_id, _title, coalesce(e.trading_name, e.legal_name) || ': ' || _msg,
                                           'subcontractor_transition', '/dashboard');
  end if;
end; $$;
revoke all on function public._notify_subcontractor_transition(public.subcontractor_transitions, text, text) from public, anon, authenticated;

create or replace function public._notify_subcontractor_clients(_entity_id uuid, _title text, _msg text)
returns integer language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare v_n int;
begin
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select distinct c.tenant_id, c.user_id, _title, _msg, 'subcontractor_transition', '/client'
    from public.business_entities b
    join ndis.provider_allocations pa on pa.provider_id = b.provider_id and pa.status = 'active'
    join public.clients c on c.id = pa.participant_id
   where b.id = _entity_id and c.user_id is not null;
  get diagnostics v_n = row_count;
  return v_n;
end; $$;
revoke all on function public._notify_subcontractor_clients(uuid, text, text) from public, anon, authenticated;

create or replace function public._is_subcontractor_admin(_entity_id uuid, _uid uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.business_entity_members m
                  where m.entity_id = _entity_id and m.user_id = _uid and m.active and m.role in ('owner', 'admin'));
$$;
revoke all on function public._is_subcontractor_admin(uuid, uuid) from public, anon, authenticated;

-- Step 1 (subcontractor): "we are now registered". Auto-verified on an in-force register match for that
-- number (_register_match); otherwise PRTCAS verifies by hand.
create or replace function public.subcontractor_declare_registration(_entity_id uuid, _program text, _registration_number text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); e public.business_entities; t public.subcontractor_transitions; v_match jsonb; v_auto boolean;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_subcontractor_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if _program not in ('ndis', 'aged_care') then raise exception 'invalid_program'; end if;
  if coalesce(btrim(_registration_number), '') = '' then raise exception 'registration_number_required'; end if;
  select * into e from public.business_entities where id = _entity_id for update;
  if e.entity_type is distinct from 'provider' or e.exited_at is not null or e.status <> 'active' or e.own_tenant_id is null then
    raise exception 'not_an_operating_subcontractor';
  end if;
  if exists (select 1 from public.subcontractor_transitions x where x.entity_id = _entity_id and x.status in ('declared', 'verified', 'notice')) then
    raise exception 'transition_already_open';
  end if;

  v_match := public._register_match(_program, _registration_number);
  v_auto := coalesce((v_match->>'found')::boolean, false) and v_match->>'status' = 'registered';
  insert into public.subcontractor_transitions (entity_id, workspace_tenant_id, program, registration_number, status, register_match,
                                                verification_method, declared_by, verified_at)
  values (_entity_id, e.own_tenant_id, _program, btrim(_registration_number), case when v_auto then 'verified' else 'declared' end, v_match,
          case when v_auto then 'register_auto' end, v_uid, case when v_auto then now() end)
  returning * into t;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (e.tenant_id, v_uid, 'br1_transition_declared', 'subcontractor_transitions', t.id,
          jsonb_build_object('entity_id', _entity_id, 'program', _program, 'registration_number', t.registration_number,
                             'auto_verified', v_auto, 'register_match', v_match));
  perform public._notify_subcontractor_transition(t, 'Subcontractor declared a registration',
    case when v_auto then 'Registration ' || t.registration_number || ' matched the register. Choose a plan to start the 30-day notice to leave PRTCAS.'
         else 'Registration ' || t.registration_number || ' was declared and is awaiting PRTCAS verification.' end);
  return jsonb_build_object('transition_id', t.id, 'status', t.status, 'register_match', v_match);
end; $$;
revoke all on function public.subcontractor_declare_registration(uuid, text, text) from public, anon;
grant execute on function public.subcontractor_declare_registration(uuid, text, text) to authenticated;

-- Step 2 (PRTCAS): verify against the regulator, or reject (closes the transition).
create or replace function public.verify_subcontractor_transition(_transition_id uuid, _approve boolean, _note text default null)
returns text language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); t public.subcontractor_transitions;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_prtcas_staff(v_uid) then raise exception 'not_authorised'; end if;
  select * into t from public.subcontractor_transitions where id = _transition_id for update;
  if t.id is null then raise exception 'transition_not_found'; end if;
  if t.status <> 'declared' then raise exception 'transition_not_awaiting_verification'; end if;
  if not _approve and coalesce(length(btrim(_note)), 0) < 5 then raise exception 'a note is required when rejecting'; end if;
  if _approve then
    update public.subcontractor_transitions set status = 'verified', verification_method = 'manual', verified_by = v_uid, verified_at = now()
     where id = t.id returning * into t;
  else
    update public.subcontractor_transitions set status = 'cancelled', cancelled_by = v_uid, cancelled_at = now(), cancel_reason = btrim(_note)
     where id = t.id returning * into t;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (public._prtcas_tenant_id(), v_uid, case when _approve then 'br1_transition_verified' else 'br1_transition_rejected' end,
          'subcontractor_transitions', t.id, jsonb_build_object('entity_id', t.entity_id, 'note', nullif(btrim(coalesce(_note, '')), '')));
  perform public._notify_subcontractor_transition(t,
    case when _approve then 'Registration verified' else 'Registration not verified' end,
    case when _approve then 'PRTCAS verified registration ' || t.registration_number || '. Choose a plan to start the 30-day notice to leave PRTCAS.'
         else 'PRTCAS could not verify registration ' || t.registration_number || ': ' || btrim(_note) || '. You continue as a PRTCAS subcontractor.' end);
  return t.status;
end; $$;
revoke all on function public.verify_subcontractor_transition(uuid, boolean, text) from public, anon;
grant execute on function public.verify_subcontractor_transition(uuid, boolean, text) to authenticated;

-- Step 3 (subcontractor): choose a plan → the 30-day notice starts. Still operating under PRTCAS meanwhile.
create or replace function public.subcontractor_choose_plan(_transition_id uuid, _plan_code text)
returns timestamptz language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); t public.subcontractor_transitions; v_ends timestamptz;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into t from public.subcontractor_transitions where id = _transition_id for update;
  if t.id is null then raise exception 'transition_not_found'; end if;
  if not public._is_subcontractor_admin(t.entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if t.status <> 'verified' then raise exception 'registration_not_verified'; end if;
  if coalesce(_plan_code, '') not in ('starter', 'professional', 'business', 'enterprise')
     or not exists (select 1 from public.subscription_plans sp where sp.code = _plan_code) then
    raise exception 'invalid_plan';
  end if;
  v_ends := now() + interval '30 days';
  update public.subcontractor_transitions
     set status = 'notice', plan_code = _plan_code, plan_chosen_by = v_uid, notice_started_at = now(), notice_ends_at = v_ends
   where id = t.id returning * into t;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (public._prtcas_tenant_id(), v_uid, 'br1_transition_notice_started', 'subcontractor_transitions', t.id,
          jsonb_build_object('entity_id', t.entity_id, 'plan_code', _plan_code, 'notice_ends_at', v_ends));
  perform public._notify_subcontractor_transition(t, '30-day notice to leave PRTCAS',
    'Notice started: on ' || to_char(v_ends at time zone 'Australia/Sydney', 'DD Mon YYYY') || ' this business leaves PRTCAS for its own tenancy on the '
    || initcap(_plan_code) || ' plan. Until then it keeps operating under PRTCAS and cannot claim on its own.');
  perform public._notify_subcontractor_clients(t.entity_id, 'Your provider is changing',
    'A provider that supports you through PRTCAS is leaving PRTCAS on ' || to_char(v_ends at time zone 'Australia/Sydney', 'DD Mon YYYY')
    || '. Your supports continue through PRTCAS until then. PRTCAS will contact you about your options.');
  return v_ends;
end; $$;
revoke all on function public.subcontractor_choose_plan(uuid, text) from public, anon;
grant execute on function public.subcontractor_choose_plan(uuid, text) to authenticated;

-- Withdraw (subcontractor) or stop (PRTCAS) at any open step.
create or replace function public.cancel_subcontractor_transition(_transition_id uuid, _reason text)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); t public.subcontractor_transitions; v_was text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into t from public.subcontractor_transitions where id = _transition_id for update;
  if t.id is null then raise exception 'transition_not_found'; end if;
  if not (public._is_subcontractor_admin(t.entity_id, v_uid) or public._is_prtcas_staff(v_uid)) then raise exception 'not_authorised'; end if;
  if t.status not in ('declared', 'verified', 'notice') then raise exception 'transition_closed'; end if;
  if coalesce(length(btrim(_reason)), 0) < 5 then raise exception 'a reason is required'; end if;
  v_was := t.status;
  update public.subcontractor_transitions set status = 'cancelled', cancelled_by = v_uid, cancelled_at = now(), cancel_reason = btrim(_reason)
   where id = t.id returning * into t;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (public._prtcas_tenant_id(), v_uid, 'br1_transition_cancelled', 'subcontractor_transitions', t.id,
          jsonb_build_object('status', v_was), jsonb_build_object('entity_id', t.entity_id, 'reason', btrim(_reason)));
  perform public._notify_subcontractor_transition(t, 'Leaving PRTCAS cancelled',
    'The move to its own tenancy was cancelled (' || btrim(_reason) || '). It continues as a PRTCAS subcontractor.');
  if v_was = 'notice' then
    perform public._notify_subcontractor_clients(t.entity_id, 'Your provider is staying with PRTCAS',
      'The provider change announced earlier will not go ahead. Your supports continue through PRTCAS as before.');
  end if;
end; $$;
revoke all on function public.cancel_subcontractor_transition(uuid, text) from public, anon;
grant execute on function public.cancel_subcontractor_transition(uuid, text) to authenticated;

-- Step 4 (daily, service role): notice over → the workspace becomes the business's own registered tenancy on
-- its chosen plan; the subcontractor record is closed; PRTCAS allocations to it end.
create or replace function public.complete_due_subcontractor_transitions()
returns integer language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare t public.subcontractor_transitions; e public.business_entities; v_n int := 0; v_platform uuid := public._prtcas_tenant_id();
begin
  for t in select * from public.subcontractor_transitions where status = 'notice' and notice_ends_at <= now() for update skip locked loop
    select * into e from public.business_entities where id = t.entity_id for update;
    -- Close the subcontractor first: the workspace pin (tenant_registrations trigger) then no longer applies.
    update public.business_entities set status = 'exited', exited_at = now(), updated_at = now() where id = e.id;
    update public.tenant_registrations
       set status = case when program = t.program then 'registered' else 'unregistered' end,
           registration_number = case when program = t.program then t.registration_number end,
           umbrella_tenant_id = null,
           verified_at = case when program = t.program then coalesce(t.verified_at, now()) end,
           verified_by = case when program = t.program then t.verified_by end,
           verification_method = case when program = t.program then t.verification_method end,
           register_match = case when program = t.program then t.register_match else register_match end,
           updated_at = now()
     where tenant_id = t.workspace_tenant_id;
    update public.tenants set plan = t.plan_code::public.subscription_plan, updated_at = now() where id = t.workspace_tenant_id;
    perform public._notify_subcontractor_clients(e.id, 'Your provider has left PRTCAS',
      'A provider that supported you through PRTCAS has now left PRTCAS. PRTCAS will arrange your ongoing supports.');
    if e.provider_id is not null then
      update ndis.provider_allocations set status = 'ended', ended_at = now(),
             notes = left(coalesce(notes || ' · ', '') || 'Ended: provider left PRTCAS (BR-1 transition)', 2000)
       where provider_id = e.provider_id and status = 'active';
      update ndis.providers set status = 'offboarded', updated_at = now() where id = e.provider_id;
    end if;
    update public.subcontractor_transitions set status = 'completed', completed_at = now() where id = t.id returning * into t;
    insert into public.audit_logs (tenant_id, action, entity_type, entity_id, new_data)
    values (v_platform, 'br1_transition_completed', 'subcontractor_transitions', t.id,
            jsonb_build_object('entity_id', e.id, 'workspace_tenant_id', t.workspace_tenant_id, 'plan_code', t.plan_code,
                               'program', t.program, 'registration_number', t.registration_number));
    perform public._notify_subcontractor_transition(t, 'Moved to your own tenancy',
      'The 30-day notice has ended. This business now operates on its own tenancy and registration, on the ' || initcap(t.plan_code) || ' plan, and is no longer a PRTCAS subcontractor.');
    v_n := v_n + 1;
  end loop;
  return v_n;
end; $$;
revoke all on function public.complete_due_subcontractor_transitions() from public, anon, authenticated;
grant execute on function public.complete_due_subcontractor_transitions() to service_role;

do $$ begin perform cron.unschedule('subcontractor-transitions-complete'); exception when others then null; end $$;
select cron.schedule('subcontractor-transitions-complete', '17 1 * * *', $cron$ select public.complete_due_subcontractor_transitions(); $cron$);

-- Read side: the subcontractor's own transition state, and PRTCAS's queue.
create or replace function public.get_my_subcontractor_transition()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); e public.business_entities; t public.subcontractor_transitions;
begin
  if v_uid is null then return null; end if;
  select b.* into e from public.business_entities b
    join public.business_entity_members m on m.entity_id = b.id and m.user_id = v_uid and m.active and m.role in ('owner', 'admin')
   where b.entity_type = 'provider' and b.own_tenant_id = public.get_user_tenant_id(v_uid)
   limit 1;
  if e.id is null then return null; end if;
  select * into t from public.subcontractor_transitions where entity_id = e.id order by declared_at desc limit 1;
  return jsonb_build_object('entity_id', e.id, 'entity_status', e.status, 'exited_at', e.exited_at,
                            'transition', case when t.id is null then null else to_jsonb(t) end);
end; $$;
revoke all on function public.get_my_subcontractor_transition() from public, anon;
grant execute on function public.get_my_subcontractor_transition() to authenticated;

create or replace function public.list_subcontractor_transitions()
returns table(id uuid, entity_id uuid, business_name text, program text, registration_number text, status text,
              register_match jsonb, plan_code text, declared_at timestamptz, notice_ends_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if not public._is_prtcas_staff(auth.uid()) then raise exception 'not_authorised'; end if;
  return query
  select t.id, t.entity_id, coalesce(b.trading_name, b.legal_name), t.program, t.registration_number, t.status,
         t.register_match, t.plan_code, t.declared_at, t.notice_ends_at
    from public.subcontractor_transitions t join public.business_entities b on b.id = t.entity_id
   where t.status in ('declared', 'verified', 'notice')
   order by t.declared_at;
end; $$;
revoke all on function public.list_subcontractor_transitions() from public, anon;
grant execute on function public.list_subcontractor_transitions() to authenticated;

-- ── 8. in-house coordination for a subcontractor's clients unlocks at 5 onboarded clients ─────────
-- Owner: subcontractors under PRTCAS can offer in-house coordination to their clients "after 5 clients been
-- onboarding by them". In-house coordination = the tenant's own staff coordinating (coordinator_designations,
-- coordinator_assignments, /coordination) — a client choice, separate from external SC firms.
--
-- "Onboarded by them" = a client the subcontractor brought through Onboard client
-- (sub_client_onboarding_requests) that PRTCAS has ACTIVATED (status 'activated': funding verified and the
-- PRTCAS client created), counted once per client, and only while that client is still active. Submitted,
-- declined or withdrawn requests don't count, nor do clients PRTCAS allocated to the subcontractor itself.
--
-- Below 5 (including if the count later drops back under 5): no NEW coordinator designation and no NEW or
-- re-opened coordination assignment in the subcontractor's workspace. Existing assignments keep running —
-- ending someone's coordination mid-plan because an unrelated client left would hurt the client.
-- Ordinary tenants (not a subcontractor workspace) are not affected at all.
create or replace function public._subcontractor_for_workspace(_tenant uuid)
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select b.id from public.business_entities b
   where b.own_tenant_id = _tenant and b.entity_type = 'provider' and b.exited_at is null limit 1;
$$;
revoke all on function public._subcontractor_for_workspace(uuid) from public, anon, authenticated;

create or replace function public._subcontractor_onboarded_client_count(_entity_id uuid)
returns integer language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select count(distinct r.client_id)::int
    from public.sub_client_onboarding_requests r
    join public.clients c on c.id = r.client_id
   where r.entity_id = _entity_id and r.status = 'activated' and c.status = 'active';
$$;
revoke all on function public._subcontractor_onboarded_client_count(uuid) from public, anon, authenticated;

create or replace function public.subcontractor_coordination_status(_entity_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_n int; v_required constant int := 5;
begin
  if not (public._is_prtcas_staff(auth.uid())
          or exists (select 1 from public.business_entity_members m where m.entity_id = _entity_id and m.user_id = auth.uid() and m.active)
          or exists (select 1 from public.business_entities b where b.id = _entity_id and b.own_tenant_id = public.get_user_tenant_id(auth.uid()))) then
    raise exception 'not_authorised';
  end if;
  v_n := public._subcontractor_onboarded_client_count(_entity_id);
  return jsonb_build_object('entity_id', _entity_id, 'onboarded_clients', v_n, 'required', v_required, 'unlocked', v_n >= v_required);
end; $$;
revoke all on function public.subcontractor_coordination_status(uuid) from public, anon;
grant execute on function public.subcontractor_coordination_status(uuid) to authenticated;

create or replace function public.tg_subcontractor_coordination_unlock()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid; v_n int;
begin
  if tg_table_name = 'coordinator_assignments' then
    if tg_op = 'UPDATE' and not (old.ended_at is not null and new.ended_at is null) then return new; end if;
  else  -- coordinator_designations: a new designation, or a revoked one restored
    if tg_op = 'UPDATE' and not (old.revoked_at is not null and new.revoked_at is null) then return new; end if;
  end if;
  v_entity := public._subcontractor_for_workspace(new.tenant_id);
  if v_entity is null then return new; end if;   -- not a subcontractor workspace: in-house coordination as before
  v_n := public._subcontractor_onboarded_client_count(v_entity);
  if v_n < 5 then
    raise exception 'subcontractor_coordination_locked: in-house coordination unlocks once 5 clients you onboarded are active under PRTCAS (you have %).', v_n
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;
revoke all on function public.tg_subcontractor_coordination_unlock() from public, anon, authenticated;
-- Named to fire AFTER trg_coordinator_assignment_window (BEFORE triggers run in name order), so a legacy
-- "reactivate" (is_active flipped on, which that trigger turns into ended_at := null) is caught too.
drop trigger if exists trg_zz_subcontractor_coordination_unlock on public.coordinator_assignments;
create trigger trg_zz_subcontractor_coordination_unlock before insert or update on public.coordinator_assignments
  for each row execute function public.tg_subcontractor_coordination_unlock();
drop trigger if exists subcontractor_coordination_unlock on public.coordinator_designations;
create trigger subcontractor_coordination_unlock before insert or update of revoked_at on public.coordinator_designations
  for each row execute function public.tg_subcontractor_coordination_unlock();
