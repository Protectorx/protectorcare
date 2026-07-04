-- Fix: tenants were not getting the full module set their plan advertises.
--
-- Root cause: the 20260628040000 backfill used ON CONFLICT DO NOTHING, so any
-- tenant whose tenant_modules rows already existed as is_enabled=false kept them
-- disabled — enterprise/professional tenants that were seeded (by earlier
-- onboarding) with a partial/disabled set never received their advertised
-- modules. The plan-sync trigger only fired on plan UPDATE and (correctly) only
-- ever ENABLES, so it never repaired an already-present disabled row for a tenant
-- whose plan hadn't changed since.
--
-- This migration:
--   1. Re-allocates every tenant's modules to its plan's canonical set
--      (plan_default_modules) with ON CONFLICT DO UPDATE SET is_enabled=true, so
--      each plan level gets exactly the modules it advertises. This RE-ENABLES
--      plan-default modules that were previously disabled — intended: the plan
--      includes them. (It does not touch non-default modules.)
--   2. Corrects max_modules to the plan cap.
--   3. Makes the sync trigger also fire on INSERT, so a tenant created directly
--      with a plan (e.g. via atomic-onboard) gets its modules without waiting for
--      a later plan UPDATE.

-- 1. Re-allocate modules per plan for all existing tenants.
INSERT INTO public.tenant_modules (tenant_id, module_id, is_enabled)
SELECT t.id, d.m, true
FROM public.tenants t
CROSS JOIN LATERAL (
  SELECT DISTINCT unnest(public.plan_default_modules(t.plan::text)) AS m
) d
ON CONFLICT (tenant_id, module_id) DO UPDATE SET is_enabled = true;

-- 2. Correct module caps to match plan.
UPDATE public.tenants
SET max_modules = public.plan_max_modules(plan::text)
WHERE max_modules IS DISTINCT FROM public.plan_max_modules(plan::text);

-- 3. Sync on INSERT as well as plan change.
CREATE OR REPLACE FUNCTION public.tenant_plan_sync_modules()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF TG_OP = 'INSERT' OR NEW.plan IS DISTINCT FROM OLD.plan THEN
    INSERT INTO public.tenant_modules (tenant_id, module_id, is_enabled)
    SELECT NEW.id, d.m, true
    FROM (SELECT DISTINCT unnest(public.plan_default_modules(NEW.plan::text)) AS m) d
    ON CONFLICT (tenant_id, module_id) DO UPDATE SET is_enabled = true;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_tenant_plan_sync_modules ON public.tenants;
CREATE TRIGGER trg_tenant_plan_sync_modules
  AFTER INSERT OR UPDATE OF plan ON public.tenants
  FOR EACH ROW EXECUTE FUNCTION public.tenant_plan_sync_modules();

-- Assert the reference tenant (and thus all enterprise tenants) now has its full
-- enterprise module set enabled.
DO $$
DECLARE missing int;
BEGIN
  SELECT count(*) INTO missing
  FROM public.tenants t
  CROSS JOIN LATERAL (SELECT DISTINCT unnest(public.plan_default_modules(t.plan::text)) AS m) d
  LEFT JOIN public.tenant_modules tm
    ON tm.tenant_id = t.id AND tm.module_id = d.m AND tm.is_enabled
  WHERE tm.module_id IS NULL;
  IF missing > 0 THEN
    RAISE EXCEPTION 'plan module reallocation incomplete: % tenant/module gaps remain', missing;
  END IF;
END $$;
