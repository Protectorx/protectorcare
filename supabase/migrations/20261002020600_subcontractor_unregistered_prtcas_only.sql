-- OWNER BUSINESS RULE (2026-10-02), verbatim: "subcontractors can only signup and operate under prtcas
-- as non registered NDIS or Agedcare provider, no acception". No exceptions.
--
-- A subcontractor (every business_entities row: provider, plan_management, support_coordination) is a
-- business that is NOT registered with the NDIS Quality and Safeguards Commission and is NOT an approved
-- aged-care provider, and it operates only under PRTCAS — the platform tenant (tenants.is_platform),
-- the registered provider of record. Recorded in docs/business-rules.md (BR-1).
--
-- What the audit of this branch found and what this migration closes (server-side):
--   * business_entities could be created by the company_admin of ANY tenant (be_admin_write RLS) —
--     now only the PRTCAS platform tenant can hold a subcontractor (trigger + data fix).
--   * a subcontractor could hold an NDIS registration id — the public signup stored one, the onboarding
--     completeness gate REQUIRED one for providers, and the PM NDIA export claimed under it. Now a
--     subcontractor never holds one (CHECK), the gate no longer asks, and PM claims carry PRTCAS's
--     registration number.
--   * own_tenant_id (the subcontractor's workspace) was a plain column: it could be pointed at any
--     existing tenant, re-pointed, shared between entities, or be a registered provider's tenancy. Now
--     it is set once, to a workspace created in the same transaction (provision_subcontractor_workspace),
--     never moved, never shared, never the platform tenant, never a registered tenant.
--   * a subcontractor workspace's company_admin could call set_tenant_registration('ndis','registered',…)
--     and, once auto-verified against the register, claim directly — i.e. operate independently. Now a
--     subcontractor workspace's tenant_registrations rows are pinned to 'unregistered' under PRTCAS.
--   * the linked ndis.providers row (kind subcontractor) could say it was registered — now refused.
--   * a login belonging to a registered provider's tenancy could be made an owner/admin of a
--     subcontractor — now refused.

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

-- ── 1. existing data (this branch is not in production; fix anything a new constraint would refuse) ──
do $$
declare v_platform uuid := public._prtcas_tenant_id(); r record;
begin
  -- 1a. a subcontractor held by a tenant other than PRTCAS → re-homed to PRTCAS (audit-logged).
  if exists (select 1 from public.business_entities where tenant_id is distinct from v_platform) then
    if v_platform is null then
      raise exception 'BR-1: business_entities rows exist but no PRTCAS platform tenant (tenants.is_platform) is configured';
    end if;
    for r in select id, tenant_id from public.business_entities where tenant_id is distinct from v_platform loop
      insert into public.audit_logs (tenant_id, action, entity_type, entity_id, old_data, new_data)
      values (v_platform, 'br1_subcontractor_rehomed_to_prtcas', 'business_entities', r.id,
              jsonb_build_object('tenant_id', r.tenant_id), jsonb_build_object('tenant_id', v_platform));
    end loop;
    update public.business_entity_documents d set tenant_id = v_platform
      from public.business_entities b where b.id = d.entity_id and b.tenant_id is distinct from v_platform;
    update public.business_entities set tenant_id = v_platform where tenant_id is distinct from v_platform;
  end if;

  -- 1b. a subcontractor recorded with an NDIS registration id → cleared (old value kept in audit_logs).
  for r in select id, ndis_registration_id from public.business_entities where ndis_registration_id is not null loop
    if btrim(r.ndis_registration_id) <> '' then
      insert into public.audit_logs (tenant_id, action, entity_type, entity_id, old_data, new_data)
      values (v_platform, 'br1_subcontractor_registration_cleared', 'business_entities', r.id,
              jsonb_build_object('ndis_registration_id', r.ndis_registration_id), jsonb_build_object('ndis_registration_id', null));
    end if;
  end loop;
  update public.business_entities set ndis_registration_id = null where ndis_registration_id is not null;

  -- 1c. workspace wiring that can't be repaired automatically: refuse loudly rather than guess.
  if exists (select 1 from public.business_entities where own_tenant_id is not null and own_tenant_id = v_platform) then
    raise exception 'BR-1: a subcontractor''s own workspace is the PRTCAS platform tenant — fix own_tenant_id before migrating';
  end if;
  if exists (select own_tenant_id from public.business_entities where own_tenant_id is not null
             group by own_tenant_id having count(*) > 1) then
    raise exception 'BR-1: two subcontractors share one workspace tenant — fix own_tenant_id before migrating';
  end if;

  -- 1d. a subcontractor workspace declared registered → back under PRTCAS, both programs declared.
  for r in select tr.tenant_id, tr.program, tr.status, tr.registration_number
             from public.tenant_registrations tr
             join public.business_entities b on b.own_tenant_id = tr.tenant_id
            where tr.status = 'registered' loop
    insert into public.audit_logs (tenant_id, action, entity_type, entity_id, old_data, new_data)
    values (r.tenant_id, 'br1_subcontractor_registration_revoked', 'tenant_registrations', r.tenant_id,
            jsonb_build_object('program', r.program, 'status', r.status, 'registration_number', r.registration_number),
            jsonb_build_object('program', r.program, 'status', 'unregistered', 'umbrella_tenant_id', v_platform));
  end loop;
  if v_platform is not null then
    insert into public.tenant_registrations (tenant_id, program, status, umbrella_tenant_id)
    select distinct b.own_tenant_id, p.prog, 'unregistered', v_platform
      from public.business_entities b cross join (values ('ndis'), ('aged_care')) p(prog)
     where b.own_tenant_id is not null
    on conflict (tenant_id, program) do update
      set status = 'unregistered', registration_number = null, umbrella_tenant_id = excluded.umbrella_tenant_id,
          verified_at = null, verified_by = null, verification_method = null, updated_at = now();
  end if;

  -- 1e. the subcontractor's ndis.providers row claiming registration → unregistered (audit-logged).
  for r in select p.id, p.ndis_registration_status from ndis.providers p
            where public._claims_registration(p.ndis_registration_status)
              and exists (select 1 from public.business_entities b where b.provider_id = p.id) loop
    insert into public.audit_logs (tenant_id, action, entity_type, entity_id, old_data, new_data)
    values (v_platform, 'br1_subcontractor_provider_unregistered', 'ndis.providers', r.id,
            jsonb_build_object('ndis_registration_status', r.ndis_registration_status),
            jsonb_build_object('ndis_registration_status', 'unregistered'));
    update ndis.providers set ndis_registration_status = 'unregistered', updated_at = now() where id = r.id;
  end loop;
end $$;

-- ── 2. constraints on the subcontractor record ────────────────────────────────────────────────────
alter table public.business_entities drop constraint if exists business_entities_never_registered;
alter table public.business_entities add constraint business_entities_never_registered
  check (ndis_registration_id is null);
comment on column public.business_entities.ndis_registration_id is
  'Always NULL (BR-1, docs/business-rules.md): a subcontractor is never NDIS/aged-care registered; it operates under PRTCAS''s registration.';

create unique index if not exists business_entities_own_tenant_uidx
  on public.business_entities (own_tenant_id) where own_tenant_id is not null;

create or replace function public.tg_business_entities_prtcas_only()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare v_platform uuid := public._prtcas_tenant_id(); v_created timestamptz;
begin
  if v_platform is null then
    raise exception 'subcontractor_prtcas_only: PRTCAS (the platform tenant) is not configured, so no subcontractor can be recorded'
      using errcode = 'check_violation';
  end if;

  -- Held by PRTCAS and nobody else, for its whole life.
  if new.tenant_id is distinct from v_platform then
    raise exception 'subcontractor_prtcas_only: subcontractors operate only under PRTCAS — this record must belong to the PRTCAS platform tenant'
      using errcode = 'check_violation';
  end if;

  -- Never registered.
  if new.ndis_registration_id is not null and btrim(new.ndis_registration_id) <> '' then
    raise exception 'subcontractor_registered_provider: a subcontractor cannot hold an NDIS or aged-care registration. Registered providers sign up for their own tenancy instead.'
      using errcode = 'check_violation';
  end if;
  if new.ndis_registration_id is not null then new.ndis_registration_id := null; end if;   -- blank → null

  if new.provider_id is not null and exists (
       select 1 from ndis.providers p where p.id = new.provider_id and public._claims_registration(p.ndis_registration_status)) then
    raise exception 'subcontractor_registered_provider: that NDIS provider record is registered, so it cannot be a PRTCAS subcontractor'
      using errcode = 'check_violation';
  end if;

  -- The workspace: set once, never moved or detached.
  if tg_op = 'UPDATE' and old.own_tenant_id is not null and new.own_tenant_id is distinct from old.own_tenant_id then
    raise exception 'subcontractor_workspace_locked: a subcontractor''s workspace cannot be moved, detached or attached to another tenant'
      using errcode = 'check_violation';
  end if;
  if new.own_tenant_id is not null and (tg_op = 'INSERT' or old.own_tenant_id is null) then
    if new.own_tenant_id = v_platform then
      raise exception 'subcontractor_workspace_locked: PRTCAS''s own tenant cannot be a subcontractor workspace'
        using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.tenant_registrations tr where tr.tenant_id = new.own_tenant_id and tr.status = 'registered') then
      raise exception 'subcontractor_registered_provider: that tenant is a registered provider, and a registered provider cannot be made a subcontractor'
        using errcode = 'check_violation';
    end if;
    -- Only a workspace minted in this same transaction (provision_subcontractor_workspace) — an existing
    -- tenancy (anyone's independent business) can never be converted into a subcontractor.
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

-- A new workspace is declared unregistered-under-PRTCAS for both programs the moment it is attached.
create or replace function public.tg_business_entities_workspace_unregistered()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_platform uuid := public._prtcas_tenant_id();
begin
  if new.own_tenant_id is not null and (tg_op = 'INSERT' or old.own_tenant_id is distinct from new.own_tenant_id) then
    insert into public.tenant_registrations (tenant_id, program, status, umbrella_tenant_id)
    select new.own_tenant_id, p.prog, 'unregistered', v_platform from (values ('ndis'), ('aged_care')) p(prog)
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

-- ── 3. a subcontractor workspace can never become (or be declared) a registered provider ──────────
create or replace function public.tg_tenant_registrations_subcontractor_unregistered()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if exists (select 1 from public.business_entities b where b.own_tenant_id = new.tenant_id) then
    if new.status is distinct from 'unregistered' then
      raise exception 'subcontractor_cannot_register: this workspace belongs to a PRTCAS subcontractor. Subcontractors operate only under PRTCAS as non-registered providers and cannot declare an NDIS or aged-care registration.'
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

-- ── 4. the subcontractor's NDIS provider record can't claim registration either ───────────────────
create or replace function public.tg_ndis_providers_subcontractor_unregistered()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
begin
  if public._claims_registration(new.ndis_registration_status)
     and exists (select 1 from public.business_entities b where b.provider_id = new.id) then
    raise exception 'subcontractor_registered_provider: this provider is a PRTCAS subcontractor and cannot be recorded as registered'
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;
revoke all on function public.tg_ndis_providers_subcontractor_unregistered() from public, anon, authenticated;
drop trigger if exists ndis_providers_subcontractor_unregistered on ndis.providers;
create trigger ndis_providers_subcontractor_unregistered before update of ndis_registration_status on ndis.providers
  for each row execute function public.tg_ndis_providers_subcontractor_unregistered();

-- ── 5. a registered provider's people can't run a subcontractor ───────────────────────────────────
create or replace function public.tg_business_entity_members_not_registered()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if new.active and new.role in ('owner', 'admin') and exists (
       select 1 from public.profiles pr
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

-- ── 6. onboarding no longer asks a subcontractor for a registration (it required one for providers) ─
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
  -- BR-1: no registration field — a subcontractor is never registered.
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
declare v_status text;
begin
  if not exists (select 1 from public.business_entity_members m where m.entity_id = _entity_id and m.user_id = auth.uid() and m.active) then
    raise exception 'not a member of this entity';
  end if;
  select onboarding_status into v_status from public.business_entities where id = _entity_id;
  if v_status in ('active','suspended','rejected') then raise exception 'onboarding is closed for this entity'; end if;
  if coalesce(btrim(_fields->>'ndis_registration_id'), '') <> '' then
    raise exception 'subcontractor_registered_provider: a subcontractor cannot hold an NDIS or aged-care registration. Registered providers sign up for their own tenancy instead.';
  end if;

  update public.business_entities set
    legal_name           = coalesce(nullif(_fields->>'legal_name',''),           legal_name),
    trading_name         = coalesce(_fields->>'trading_name',                     trading_name),
    abn                  = coalesce(nullif(_fields->>'abn',''),                   abn),
    contact_email        = coalesce(nullif(_fields->>'contact_email',''),         contact_email),
    registered_address   = coalesce(nullif(_fields->>'registered_address',''),    registered_address),
    bank_account_name    = coalesce(nullif(_fields->>'bank_account_name',''),     bank_account_name),
    bank_bsb             = coalesce(nullif(_fields->>'bank_bsb',''),              bank_bsb),
    bank_account_number  = coalesce(nullif(_fields->>'bank_account_number',''),   bank_account_number),
    onboarding_status    = case when onboarding_status = 'invited' then 'onboarding' else onboarding_status end,
    updated_at = now()
  where id = _entity_id;

  perform public.recompute_entity_onboarding(_entity_id);
end; $$;

-- ── 7. plan-management NDIA claims go under PRTCAS's registration, not the firm's ─────────────────
-- The firm is a PRTCAS subcontractor and holds no registration of its own (BR-1), so the bulk-file
-- registration number is PRTCAS's NDIS registration (tenant_registrations for the platform tenant).
create or replace function public._prtcas_ndis_registration_number()
returns text language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select nullif(btrim(tr.registration_number), '')
    from public.tenant_registrations tr
   where tr.tenant_id = public._prtcas_tenant_id() and tr.program = 'ndis' and tr.status = 'registered';
$$;
revoke all on function public._prtcas_ndis_registration_number() from public, anon, authenticated;

create or replace function public.pm_export_ndia_claims(_entity_id uuid, _claim_ids uuid[])
returns table(batch_number text, claim_id uuid, registration_number text, ndis_number text, delivered_from date,
              delivered_to date, support_item_number text, claim_reference text, quantity numeric, hours numeric,
              unit_price numeric, gst_code text, claim_type text, cancellation_reason text, provider_abn text)
language plpgsql volatile security definer set search_path to 'public','pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_reg text; v_batch uuid; v_num text; v_count integer; v_total numeric; v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_pm_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  select be.tenant_id into v_tenant from public.business_entities be where be.id = _entity_id;
  v_reg := public._prtcas_ndis_registration_number();
  if v_reg is null then raise exception 'registration_number_missing'; end if;
  if _claim_ids is null or cardinality(_claim_ids) = 0 then raise exception 'no_claims'; end if;

  perform 1 from public.pm_ndia_claims where id = any(_claim_ids) for update;
  if exists (select 1 from unnest(_claim_ids) x(id)
              where not exists (select 1 from public.pm_ndia_claims c where c.id = x.id and c.entity_id = _entity_id and c.status = 'draft')) then
    raise exception 'claims_not_exportable';
  end if;
  if exists (select 1 from public.pm_ndia_claims c join public.clients p on p.id = c.participant_id
              where c.id = any(_claim_ids) and p.ndis_number_enc is null) then
    raise exception 'participant_ndis_number_missing';
  end if;

  select count(*), sum(total) into v_count, v_total from public.pm_ndia_claims where id = any(_claim_ids);
  v_num := 'PMC-' || to_char(now() at time zone 'Australia/Sydney', 'YYYYMMDD') || '-'
           || lpad(((select count(*) from public.pm_ndia_claim_batches where entity_id = _entity_id) + 1)::text, 4, '0');
  insert into public.pm_ndia_claim_batches (entity_id, batch_number, line_count, total, exported_by)
  values (_entity_id, v_num, v_count, v_total, v_uid) returning id into v_batch;
  update public.pm_ndia_claims set status = 'exported', batch_id = v_batch where id = any(_claim_ids);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  values (v_tenant, v_uid, 'pm_ndia_claim_export', 'pm_ndia_claims',
          jsonb_build_object('entity_id', _entity_id, 'batch', v_num, 'lines', v_count, 'ndis_numbers_decrypted', true,
                             'registration', 'prtcas'));

  return query
  select v_num, c.id, v_reg, pgp_sym_decrypt(p.ndis_number_enc, public._pii_key()), c.delivered_from, c.delivered_to,
         c.support_item_number, c.claim_reference, c.quantity, c.hours, c.unit_price, c.gst_code, c.claim_type,
         c.cancellation_reason, c.provider_abn
    from public.pm_ndia_claims c join public.clients p on p.id = c.participant_id
   where c.id = any(_claim_ids)
   order by c.claim_reference;
end; $$;

create or replace function public.pm_reexport_ndia_batch(_entity_id uuid, _batch_number text)
returns table(batch_number text, claim_id uuid, registration_number text, ndis_number text, delivered_from date,
              delivered_to date, support_item_number text, claim_reference text, quantity numeric, hours numeric,
              unit_price numeric, gst_code text, claim_type text, cancellation_reason text, provider_abn text)
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_reg text; v_tenant uuid; v_batch uuid; v_n int;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_pm_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  select be.tenant_id into v_tenant from public.business_entities be where be.id = _entity_id;
  v_reg := public._prtcas_ndis_registration_number();
  if v_reg is null then raise exception 'registration_number_missing'; end if;
  select b.id into v_batch from public.pm_ndia_claim_batches b where b.entity_id = _entity_id and b.batch_number = _batch_number;
  if v_batch is null then raise exception 'batch_not_found'; end if;
  select count(*) into v_n from public.pm_ndia_claims c where c.batch_id = v_batch and c.status = 'exported';
  if v_n = 0 then raise exception 'nothing_awaiting'; end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  values (v_tenant, v_uid, 'pm_ndia_claim_reexport', 'pm_ndia_claims',
          jsonb_build_object('entity_id', _entity_id, 'batch', _batch_number, 'lines', v_n, 'ndis_numbers_decrypted', true,
                             'registration', 'prtcas'));

  return query
  select _batch_number, c.id, v_reg, pgp_sym_decrypt(p.ndis_number_enc, public._pii_key()), c.delivered_from, c.delivered_to,
         c.support_item_number, c.claim_reference, c.quantity, c.hours, c.unit_price, c.gst_code, c.claim_type,
         c.cancellation_reason, c.provider_abn
    from public.pm_ndia_claims c join public.clients p on p.id = c.participant_id
   where c.batch_id = v_batch and c.status = 'exported'
   order by c.claim_reference;
end; $$;

comment on table public.pm_ndia_claims is
  'NDIA claims drafted by a plan-management subcontractor and lodged under PRTCAS''s NDIS registration (BR-1). Written only via pm_draft_ndia_claims / pm_export_ndia_claims / pm_record_ndia_outcomes / pm_cancel_ndia_claim.';
