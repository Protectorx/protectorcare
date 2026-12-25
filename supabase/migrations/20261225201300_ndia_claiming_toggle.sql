-- PRODA1: sending claims to the NDIA from the app is a per-organisation choice, off by default.
--
-- The owner wants the edge function submit-proda-claims deployed, but only for an organisation whose
-- admins have turned it on. This migration adds the setting and every server-side check:
--
-- 1. tenants.ndia_claiming_enabled (boolean, default false).
--    - It changes only through set_tenant_ndia_claiming(), which a company admin of that organisation
--      calls (an auditor never can).
--    - A trigger refuses any other change from an app login: the generic "Company admins can update
--      their tenant" policy cannot restrict columns, and a new tenant row cannot start with it on.
--    - Every change is written to audit_logs by a trigger, whatever the path (the setter, an edge
--      function on the service role, the SQL editor).
-- 2. svc_proda_submit_gate(user): the one decision submit-proda-claims asks before it reads a PRODA
--    credential, decrypts an NDIS number or calls PRODA. Service role only. It allows a company admin,
--    manager or platform admin of an organisation that has the setting on and is verified as
--    registered for NDIS (tenant_can_claim_directly), unless the login is an auditor account (an
--    auditor role or a marked auditor login, _is_auditor_account); anyone else gets a named reason.
-- 3. proda_claim_queue: while the organisation's setting is off, no row may be written waiting to be
--    sent, whoever writes it. Only a record of a claim that is finished or not going anywhere
--    (submitted, failed, error, rejected, paid, cancelled) may be written; 'pending', and any other
--    spelling or new status, is refused. Nothing in the app queues claims yet; this holds any later
--    hourly or bulk path to the same rule.
--
-- Deploying submit-proda-claims still sends no claim to the NDIA, decrypts no NDIS number and calls
-- no PRODA endpoint: straight after the gate it answers vendor_registration_required, because live
-- B2B lodgement needs Services Australia software-vendor registration and the NDIA bulk payment
-- request (task X07).

-- 1. the setting ------------------------------------------------------------------------------------
alter table public.tenants add column if not exists ndia_claiming_enabled boolean not null default false;
comment on column public.tenants.ndia_claiming_enabled is
  'Send claims to the NDIA from the app (PRODA B2B). Off by default. Changed only via set_tenant_ndia_claiming() by a company admin; every change is audited (PRODA1).';

create or replace function public.tg_tenants_guard_ndia_claiming()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_role text := coalesce(current_setting('role', true), '');
begin
  if TG_OP = 'UPDATE' and NEW.ndia_claiming_enabled is not distinct from OLD.ndia_claiming_enabled then
    return NEW;
  end if;
  if TG_OP = 'INSERT' and NEW.ndia_claiming_enabled is not true then
    return NEW;
  end if;
  -- The service role (edge functions) and direct database sessions with no SET ROLE (migrations,
  -- the SQL editor) may write it; the audit trigger records them too. PostgREST always switches to
  -- anon or authenticated first, so an app login never reaches this line with one of these roles.
  if v_role in ('service_role', 'postgres', 'supabase_admin', 'none', '') then
    return NEW;
  end if;
  if TG_OP = 'UPDATE' and coalesce(current_setting('protectorcare.ndia_claiming_write', true), '') = 'on' then
    return NEW;
  end if;
  raise exception 'ndia_claiming_change_forbidden: use set_tenant_ndia_claiming()' using errcode = '42501';
end;
$$;
revoke all on function public.tg_tenants_guard_ndia_claiming() from public, anon, authenticated;

drop trigger if exists trg_tenants_guard_ndia_claiming on public.tenants;
create trigger trg_tenants_guard_ndia_claiming
  before insert or update on public.tenants
  for each row execute function public.tg_tenants_guard_ndia_claiming();

create or replace function public.tg_tenants_audit_ndia_claiming()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  if TG_OP = 'UPDATE' and NEW.ndia_claiming_enabled is not distinct from OLD.ndia_claiming_enabled then
    return null;
  end if;
  if TG_OP = 'INSERT' and NEW.ndia_claiming_enabled is not true then
    return null;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (NEW.id, auth.uid(), 'tenant_ndia_claiming_changed', 'tenant', NEW.id,
          case when TG_OP = 'UPDATE' then jsonb_build_object('ndia_claiming_enabled', OLD.ndia_claiming_enabled) end,
          jsonb_build_object('ndia_claiming_enabled', NEW.ndia_claiming_enabled,
                             'via', case when coalesce(current_setting('protectorcare.ndia_claiming_write', true), '') = 'on'
                                         then 'set_tenant_ndia_claiming'
                                         else coalesce(nullif(current_setting('role', true), ''), 'none') end));
  return null;
end;
$$;
revoke all on function public.tg_tenants_audit_ndia_claiming() from public, anon, authenticated;

drop trigger if exists trg_tenants_audit_ndia_claiming on public.tenants;
create trigger trg_tenants_audit_ndia_claiming
  after insert or update of ndia_claiming_enabled on public.tenants
  for each row execute function public.tg_tenants_audit_ndia_claiming();

create or replace function public.set_tenant_ndia_claiming(_enabled boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_old boolean;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if _enabled is null then raise exception 'invalid_value: _enabled must be true or false' using errcode = '22023'; end if;
  if public.current_user_is_auditor() then raise exception 'auditor_read_only' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.has_role(v_uid, 'company_admin'::public.app_role) then
    raise exception 'forbidden: only a company admin of the organisation can change this' using errcode = '42501';
  end if;

  select ndia_claiming_enabled into v_old from public.tenants where id = v_tenant for update;
  if not found then raise exception 'forbidden: organisation not found' using errcode = '42501'; end if;
  if v_old is not distinct from _enabled then
    return jsonb_build_object('tenant_id', v_tenant, 'ndia_claiming_enabled', _enabled, 'changed', false);
  end if;

  perform set_config('protectorcare.ndia_claiming_write', 'on', true);
  update public.tenants set ndia_claiming_enabled = _enabled, updated_at = now() where id = v_tenant;
  perform set_config('protectorcare.ndia_claiming_write', 'off', true);

  return jsonb_build_object('tenant_id', v_tenant, 'ndia_claiming_enabled', _enabled, 'changed', true);
end;
$$;
revoke all on function public.set_tenant_ndia_claiming(boolean) from public, anon;
grant execute on function public.set_tenant_ndia_claiming(boolean) to authenticated;

-- 2. the submit gate ---------------------------------------------------------------------------------
create or replace function public.svc_proda_submit_gate(_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid;
  v_on boolean;
begin
  if _user_id is null then
    return jsonb_build_object('allowed', false, 'reason', 'unauthenticated');
  end if;
  v_tenant := public.get_user_tenant_id(_user_id);
  if v_tenant is null then
    return jsonb_build_object('allowed', false, 'reason', 'no_tenant');
  end if;
  if public._is_auditor_account(_user_id) then
    return jsonb_build_object('allowed', false, 'reason', 'auditor_read_only', 'tenant_id', v_tenant);
  end if;
  if not (public.has_role(_user_id, 'company_admin'::public.app_role)
          or public.has_role(_user_id, 'manager'::public.app_role)
          or public.has_role(_user_id, 'platform_admin'::public.app_role)) then
    return jsonb_build_object('allowed', false, 'reason', 'not_permitted', 'tenant_id', v_tenant);
  end if;
  select ndia_claiming_enabled into v_on from public.tenants where id = v_tenant;
  if v_on is not true then
    return jsonb_build_object('allowed', false, 'reason', 'ndia_claiming_off', 'tenant_id', v_tenant);
  end if;
  if not public.tenant_can_claim_directly(v_tenant, 'ndis') then
    return jsonb_build_object('allowed', false, 'reason', 'not_registered', 'tenant_id', v_tenant);
  end if;
  return jsonb_build_object('allowed', true, 'reason', null, 'tenant_id', v_tenant);
end;
$$;
revoke all on function public.svc_proda_submit_gate(uuid) from public, anon, authenticated;
grant execute on function public.svc_proda_submit_gate(uuid) to service_role;

-- 3. no claim is queued for PRODA while the setting is off -------------------------------------------
create or replace function public.tg_proda_claim_queue_requires_claiming()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
begin
  -- a row whose status and organisation stay as they were (its other details change)
  if TG_OP = 'UPDATE' and NEW.status is not distinct from OLD.status and NEW.tenant_id = OLD.tenant_id then
    return NEW;
  end if;
  -- a record of a claim that is not waiting to be sent; anything else (pending, any other spelling or
  -- a status added later) counts as waiting, so the rule fails closed
  if NEW.status in ('submitted', 'failed', 'error', 'rejected', 'paid', 'cancelled') then
    return NEW;
  end if;
  if not exists (select 1 from public.tenants t where t.id = NEW.tenant_id and t.ndia_claiming_enabled) then
    raise exception 'ndia_claiming_off: sending claims to the NDIA from the app is turned off for this organisation'
      using errcode = '42501';
  end if;
  return NEW;
end;
$$;
revoke all on function public.tg_proda_claim_queue_requires_claiming() from public, anon, authenticated;

drop trigger if exists trg_proda_claim_queue_requires_claiming on public.proda_claim_queue;
create trigger trg_proda_claim_queue_requires_claiming
  before insert or update of status, tenant_id on public.proda_claim_queue
  for each row execute function public.tg_proda_claim_queue_requires_claiming();

-- self-check -----------------------------------------------------------------------------------------
do $$
declare
  v_default text;
begin
  select column_default into v_default from information_schema.columns
   where table_schema = 'public' and table_name = 'tenants' and column_name = 'ndia_claiming_enabled';
  if v_default is distinct from 'false' then
    raise exception 'PRODA1 self-check: tenants.ndia_claiming_enabled must default to false (found %)', v_default;
  end if;
  if has_function_privilege('authenticated', 'public.svc_proda_submit_gate(uuid)', 'execute')
     or has_function_privilege('anon', 'public.svc_proda_submit_gate(uuid)', 'execute') then
    raise exception 'PRODA1 self-check: svc_proda_submit_gate must be service role only';
  end if;
  if has_function_privilege('anon', 'public.set_tenant_ndia_claiming(boolean)', 'execute') then
    raise exception 'PRODA1 self-check: set_tenant_ndia_claiming must not be callable by anon';
  end if;
  if (select count(*) from pg_trigger
       where not tgisinternal and tgname in ('trg_tenants_guard_ndia_claiming', 'trg_tenants_audit_ndia_claiming',
                                             'trg_proda_claim_queue_requires_claiming')) <> 3 then
    raise exception 'PRODA1 self-check: a guard or audit trigger is missing';
  end if;
end $$;
