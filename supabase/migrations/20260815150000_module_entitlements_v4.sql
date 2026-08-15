-- The entitlement state for the five modules built on 2026-08-15 — 14 / 23 / 35 / 52.
--
-- WHY THIS FILE EXISTS. Each of the five modules had its entitlement applied straight to production
-- and never written to a migration, so production said 14/23/35/52 while a database built from this
-- repo still said 12/20/30/47. The build-from-migrations gate failed on exactly that gap:
--
--   [E6 starter should grant 14 billable modules, got 12]
--   [E7 growth should grant 23 billable modules, got 20]
--   [E8 business should grant 35 billable modules, got 30]
--   [E9 enterprise should grant 52 billable modules, got 47]
--
-- This is the same prod<->repo drift class that produced the grant problem and the plan-management
-- problem, and I created five fresh instances of it inside a few hours by reaching for apply_migration
-- without also writing the file. The lesson is not subtle: applying to production is not the same as
-- recording the change, and only the gate can tell the difference.
--
-- Written as ONE consolidated final state rather than five replays, because the intermediate steps
-- have no independent meaning — each simply added a module to the same two functions.
--
-- TIER PLACEMENT, still an open commercial decision:
--   mcp + ai-forms      -> Starter and up (free, and the differentiators)
--   funding-periods     -> Growth and up (per the pricing proposal)
--   locations+franchise -> Business and up. The proposal puts BOTH in Starter; a solo provider paying
--                          per worker has neither a second site nor a franchise, so they sit higher
--                          until that pricing question is settled.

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
    -- Growth (23): + workforce, reporting, e-signature and NDIS funding periods.
    WHEN 'professional' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss','mcp','ai-forms',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'funding-periods','usign'
    ]
    -- Business (35): + commercial surface, multi-site and group reporting.
    WHEN 'business' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss','mcp','ai-forms',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'funding-periods','usign',
      'crm','contacts','sales','projects','helpdesk','appointments','knowledge',
      'elearning','live-chat','workflows','locations','franchise'
    ]
    -- Enterprise (52): Business + the 17 premium add-ons.
    WHEN 'enterprise' THEN ARRAY[
      'dashboard','settings','app-store','admin','install',
      'client-management','worker-portal','manager-dashboard','family-portal',
      'compliance-docs','planning','timesheets','attendances','time-off',
      'finance','documents','discuss','mcp','ai-forms',
      'hr','recruitment','onboarding-approvals','fleet','expenses','reporting','communications',
      'funding-periods','usign',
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
    WHEN 'professional' THEN 23
    WHEN 'business'     THEN -1
    WHEN 'enterprise'   THEN -1
    ELSE 4
  END;
$$;

alter function public.plan_default_modules(text) set search_path = public;
alter function public.plan_max_modules(text) set search_path = public;

-- Backfill: the plan-sync trigger only fires on a plan CHANGE, so existing tenants would never
-- receive a module added to a tier they are already on.
insert into public.tenant_modules (tenant_id, module_id, is_enabled)
select t.id, m.module_id, true
  from public.tenants t
  cross join lateral unnest(public.plan_default_modules(t.plan::text)) as m(module_id)
 where m.module_id in ('mcp','ai-forms','funding-periods','locations','franchise')
on conflict (tenant_id, module_id) do nothing;

update public.tenants
   set max_modules = public.plan_max_modules(plan::text)
 where max_modules is distinct from public.plan_max_modules(plan::text);

do $$
declare a int; b int; c int; d int;
begin
  a := cardinality(public.plan_default_modules('starter'))-5;
  b := cardinality(public.plan_default_modules('professional'))-5;
  c := cardinality(public.plan_default_modules('business'))-5;
  d := cardinality(public.plan_default_modules('enterprise'))-5;
  if (a,b,c,d) <> (14,23,35,52) then
    raise exception 'expected 14/23/35/52 billable modules, got %/%/%/%', a,b,c,d;
  end if;
  -- Each tier must remain a strict superset of the one below, or "Everything in X" stops being true.
  if exists (select unnest(public.plan_default_modules('starter')) except
             select unnest(public.plan_default_modules('professional')))
     or exists (select unnest(public.plan_default_modules('professional')) except
                select unnest(public.plan_default_modules('business')))
     or exists (select unnest(public.plan_default_modules('business')) except
                select unnest(public.plan_default_modules('enterprise'))) then
    raise exception 'the tier ladder is no longer strictly nested';
  end if;
end $$;
