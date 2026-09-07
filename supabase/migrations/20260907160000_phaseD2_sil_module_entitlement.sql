-- Phase D2 — entitle the SIL Homes & Roster of Care module (Growth and up).
--
-- The three plan-default lists must move together: src/lib/module-tiers.ts,
-- supabase/functions/atomic-onboard, and this DB function. Growth grows
-- 23 → 24 billable modules (the 0138 registration-group module from the
-- Sep 2026 handoff program); Business 35 → 36; Enterprise 52 → 53.

create or replace function public.plan_default_modules(_plan text)
returns text[] language sql immutable as $$
  SELECT CASE _plan
    WHEN 'free' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','discuss','documents'
    ]
    -- Starter (14): deliver care, comply, get paid — plus the two free AI modules.
    WHEN 'starter' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss','mcp','ai-forms'
    ]
    -- Growth (24): + workforce, reporting, e-signature, NDIS funding periods, SIL homes.
    WHEN 'professional' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss','mcp','ai-forms',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'funding-periods','usign','sil-homes'
    ]
    -- Business (36): + commercial surface, multi-site and group reporting.
    WHEN 'business' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss','mcp','ai-forms',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'funding-periods','usign','sil-homes',
      'crm','contacts','sales','projects','helpdesk','appointments','knowledge',
      'elearning','live-chat','workflows','locations','franchise'
    ]
    -- Enterprise (53): Business + the 17 premium add-ons.
    WHEN 'enterprise' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss','mcp','ai-forms',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'funding-periods','usign','sil-homes',
      'crm','contacts','sales','projects','helpdesk','appointments','knowledge',
      'elearning','live-chat','workflows','locations','franchise',
      'payroll','auditor-portal','field-service',
      'ai','agents','sales-agent',
      'subscriptions','appraisals','referrals','purchase','inventory',
      'approvals','marketing-automation','sms-marketing','social-marketing',
      'enterprise','data-migration'
    ]
    ELSE ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','discuss','documents'
    ]
  END;
$$;

create or replace function public.plan_max_modules(_plan text)
returns integer language sql immutable as $$
  SELECT CASE _plan
    WHEN 'starter'      THEN 14
    WHEN 'professional' THEN 24
    WHEN 'business'     THEN -1
    WHEN 'enterprise'   THEN -1
    ELSE 4
  END;
$$;

alter function public.plan_default_modules(text) set search_path = public;
alter function public.plan_max_modules(text) set search_path = public;

-- Backfill: the plan-sync trigger only fires on a plan CHANGE, so tenants
-- already on Growth+ receive the new module here.
insert into public.tenant_modules (tenant_id, module_id, is_enabled)
select t.id, 'sil-homes', true
  from public.tenants t
 where 'sil-homes' = any(public.plan_default_modules(t.plan::text))
on conflict (tenant_id, module_id) do nothing;

update public.tenants
   set max_modules = public.plan_max_modules(plan::text)
 where max_modules is distinct from public.plan_max_modules(plan::text);

do $$
begin
  if not ('sil-homes' = any(public.plan_default_modules('professional'))) then
    raise exception 'sil-homes missing from the Growth default set';
  end if;
  if public.plan_max_modules('professional') <> 24 then
    raise exception 'Growth max_modules should be 24';
  end if;
end $$;
