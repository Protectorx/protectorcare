-- Fix tg_tenants_guard_billing_columns: it blocked migrations and psql, not just clients.
--
-- The guard shipped in 20260814100000 allowed `current_setting('role', true) in ('service_role',
-- 'postgres')`. That allowlist never matches a trusted direct connection: Postgres only populates
-- the `role` GUC when someone issues SET ROLE, and a migration connecting as `postgres` issues none,
-- so `current_setting('role', true)` returns the string 'none'. Verified against production:
--
--     role_guc | current_user | session_user | member_of_postgres
--     none     | postgres     | postgres     | t
--
-- The result was that any migration touching tenants.plan or tenants.max_modules aborted with
-- 'plan_change_forbidden' — which is exactly what happened when the U-Sign module raised the Growth
-- cap from 19 to 20. It would also have broken the build-from-migrations CI gate, since that replays
-- every migration against a fresh database over a direct connection.
--
-- Widening this does NOT weaken the control. PostgREST always issues SET ROLE from the JWT —
-- `authenticated` for a logged-in user, `anon` for a public request, `service_role` for the service
-- key — so a request arriving through the API can never present role='none'. Reaching that state
-- requires direct database credentials, which is already total trust.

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

  -- Trusted, non-API callers. 'none'/NULL means no SET ROLE was issued, i.e. a direct connection
  -- (migration, psql, cron) rather than a PostgREST request — which always sets a role from the JWT.
  if v_role is null or v_role in ('none', 'postgres', 'supabase_admin', 'service_role') then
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
  'Blocks client-side writes to tenants.plan / tenants.max_modules — a company_admin could otherwise self-grant the enterprise tier (and the modules its sync trigger enables) for free, because Postgres RLS cannot restrict columns. Permits platform_admin, and permits trusted direct connections (role GUC null/none/postgres/supabase_admin/service_role) so migrations, psql and cron are not blocked. PostgREST always SET ROLEs from the JWT, so an API request can never present role=none.';
