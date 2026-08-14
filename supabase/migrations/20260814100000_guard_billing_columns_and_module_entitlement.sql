-- Close the self-service plan/module escalation hole.
--
-- VERIFIED IN PROD (2026-08-14) before this migration:
--   * `authenticated` holds UPDATE on tenants.plan AND tenants.max_modules.
--   * RLS "Company admins can update their tenant" is USING (own tenant AND company_admin) with
--     NO column restriction and no WITH CHECK — Postgres RLS cannot restrict columns.
--   * NO trigger guarded the plan column; the only plan triggers (trg_tenant_plan_set_cap,
--     trg_tenant_plan_sync_modules) actively HELP an escalation by stamping the new cap and
--     enabling every module the new plan grants.
--   * tenant_modules RLS "Company admins can manage modules" is FOR ALL with only a
--     tenant_id + company_admin check, and AppStore.tsx upserts arbitrary rows with
--     is_enabled = true.
--
-- So a company_admin could either flip their own tenant to 'enterprise' (unlocking ~50 modules
-- including payroll / ai / agents / auditor-portal, an A$1,999/mo tier) or skip the plan column
-- entirely and upsert the premium module rows directly. Admin.tsx did exactly the former on an
-- "Upgrade" click. Both paths are closed here.
--
-- Two independent layers, because either alone is bypassable:
--   1. tenants.plan / tenants.max_modules become billing state — writable only by service_role
--      (the Stripe webhook) or platform staff.
--   2. tenant_modules may only ENABLE a module the tenant's plan actually entitles them to.
--      Disabling is always allowed, so nobody is ever trapped with a module they want gone.

-- ---------------------------------------------------------------------------
-- 1. tenants.plan + max_modules are billing state, not tenant-editable settings
-- ---------------------------------------------------------------------------
create or replace function public.tg_tenants_guard_billing_columns()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_role text := current_setting('role', true);
begin
  -- Nothing billing-related changed → ordinary settings update, let it through.
  if NEW.plan is not distinct from OLD.plan
     and NEW.max_modules is not distinct from OLD.max_modules then
    return NEW;
  end if;

  -- The Stripe webhook (payments-webhook) runs as service_role; migrations run as postgres.
  if v_role in ('service_role', 'postgres') then
    return NEW;
  end if;

  -- Platform staff administer plans on a tenant's behalf (support / sales-assisted upgrades).
  if public.has_role(auth.uid(), 'platform_admin') then
    return NEW;
  end if;

  raise exception
    'plan_change_forbidden: subscription plan and module cap are set by the billing system, not by the client'
    using errcode = '42501';
end;
$$;

comment on function public.tg_tenants_guard_billing_columns() is
  'Blocks client-side writes to tenants.plan / tenants.max_modules. Without this a company_admin could self-grant the enterprise tier (and the ~50 modules its sync trigger enables) for free, because RLS cannot restrict columns. Only service_role (Stripe webhook) and platform_admin may change billing state.';

-- Deliberately a plain BEFORE UPDATE, NOT `BEFORE UPDATE OF plan, max_modules`. `UPDATE OF col`
-- matches the columns named in the UPDATE *statement*, not the columns whose values actually
-- changed — so a client sending only {max_modules: 999} would never fire an `UPDATE OF plan`
-- trigger. A guard that can be skipped by choosing your column list is not a guard.
drop trigger if exists trg_tenants_guard_billing_columns on public.tenants;
create trigger trg_tenants_guard_billing_columns
  before update on public.tenants
  for each row execute function public.tg_tenants_guard_billing_columns();

-- ---------------------------------------------------------------------------
-- 2. A module may only be ENABLED if the tenant's plan entitles them to it
-- ---------------------------------------------------------------------------
-- SECURITY DEFINER so the lookup reads tenants.plan without recursing through the tenants RLS
-- policy (which would otherwise be evaluated inside a tenant_modules policy).
create or replace function public.module_entitled_for_tenant(_tenant_id uuid, _module_id text)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select _module_id = any(
    public.plan_default_modules(
      (select t.plan::text from public.tenants t where t.id = _tenant_id)
    )
  );
$$;

comment on function public.module_entitled_for_tenant(uuid, text) is
  'True when the tenant''s current plan grants this module. Used by tenant_modules RLS so the app store cannot install a module the plan does not include.';

revoke all on function public.module_entitled_for_tenant(uuid, text) from public, anon;
grant execute on function public.module_entitled_for_tenant(uuid, text) to authenticated, service_role;

-- Replace the blanket FOR ALL policy with per-command policies that gate ENABLING on entitlement.
-- The existing auditor_no_insert / auditor_no_update / auditor_no_delete policies are RESTRICTIVE
-- (verified), so they AND with these rather than OR-ing the constraint away.
drop policy if exists "Company admins can manage modules" on public.tenant_modules;

create policy tenant_modules_admin_insert on public.tenant_modules
  for insert to authenticated
  with check (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and public.has_role(auth.uid(), 'company_admin')
    -- Inserting a disabled row is harmless; enabling one requires entitlement.
    and (is_enabled is not true or public.module_entitled_for_tenant(tenant_id, module_id))
  );

create policy tenant_modules_admin_update on public.tenant_modules
  for update to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and public.has_role(auth.uid(), 'company_admin')
  )
  with check (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and public.has_role(auth.uid(), 'company_admin')
    -- Turning a module OFF is always permitted — including legacy rows for modules no longer
    -- (or never) in the plan, so a tenant is never stuck unable to uninstall something.
    and (is_enabled is not true or public.module_entitled_for_tenant(tenant_id, module_id))
  );

create policy tenant_modules_admin_delete on public.tenant_modules
  for delete to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and public.has_role(auth.uid(), 'company_admin')
  );
