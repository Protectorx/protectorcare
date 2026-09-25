-- A scheduled downgrade: the plan a tenant moves to at the end of the current billing cycle.
-- Set by stripe-change-plan when it schedules the change in Stripe (subscription schedule), cleared
-- by payments-webhook when the subscription arrives on that plan or the schedule is released.
-- Display only — entitlement still follows tenants.plan, which only the webhook changes.
alter table public.subscriptions
  add column if not exists pending_plan_code text references public.subscription_plans(code),
  add column if not exists pending_plan_effective_at timestamptz;

-- A DOWNGRADE MUST REMOVE ACCESS. tenant_plan_sync_modules only ever ENABLED modules, so a tenant
-- moving Business → Starter (or a cancelled subscription → free) kept every higher-tier module
-- switched on: tenant_modules RLS gates enabling, not what is already enabled, and the client only
-- re-checks the Enterprise add-ons. On a plan change, modules the new plan doesn't include are now
-- switched off. Rows are kept (is_enabled=false) and module data is untouched, so upgrading again
-- restores them. The PRTCAS platform tenant is exempt (its modules are not plan-bound).
-- No backfill: tenants whose plan isn't changing keep their current rows.
CREATE OR REPLACE FUNCTION public.tenant_plan_sync_modules()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.plan IS DISTINCT FROM OLD.plan THEN
    INSERT INTO public.tenant_modules (tenant_id, module_id, is_enabled)
    SELECT NEW.id, d.m, true
    FROM (SELECT DISTINCT unnest(public.plan_default_modules(NEW.plan::text)) AS m) d
    ON CONFLICT (tenant_id, module_id) DO UPDATE SET is_enabled = true;

    IF TG_OP = 'UPDATE' AND NOT coalesce(NEW.is_platform, false) THEN
      UPDATE public.tenant_modules tm
         SET is_enabled = false
       WHERE tm.tenant_id = NEW.id
         AND tm.is_enabled
         AND NOT (tm.module_id = ANY (public.plan_default_modules(NEW.plan::text)));
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.tenant_plan_sync_modules() FROM public, anon, authenticated;
