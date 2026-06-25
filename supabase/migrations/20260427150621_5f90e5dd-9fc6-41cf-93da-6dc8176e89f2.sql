-- =====================================================
-- 1. subscription_plans reference table
-- =====================================================
CREATE TABLE IF NOT EXISTS public.subscription_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE CHECK (code IN ('starter','professional','multi_segment','enterprise')),
  display_name text NOT NULL,
  monthly_price_cents int,
  annual_price_cents int,
  max_capabilities int,
  max_active_clients_per_capability int,
  features jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_public boolean NOT NULL DEFAULT true,
  display_order int NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.subscription_plans ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "subscription_plans_read_all" ON public.subscription_plans;
CREATE POLICY "subscription_plans_read_all" ON public.subscription_plans
  FOR SELECT TO anon, authenticated USING (true);

DROP TRIGGER IF EXISTS update_subscription_plans_updated_at ON public.subscription_plans;
CREATE TRIGGER update_subscription_plans_updated_at
  BEFORE UPDATE ON public.subscription_plans
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Seed the 4 tiers (idempotent — re-applies prices/features on rerun).
INSERT INTO public.subscription_plans
  (code, display_name, monthly_price_cents, annual_price_cents, max_capabilities, max_active_clients_per_capability, features, is_public, display_order)
VALUES
  ('starter',       'Starter',       14900,  149000,  1, 25,
   '["1 capability","Up to 25 active clients","Unlimited staff seats","Core operations","Compliance docs","In-platform claiming","Family Portal","Email support"]'::jsonb,
   true, 1),
  ('professional',  'Professional',  39900,  399000,  1, 100,
   '["Everything in Starter","Up to 100 active clients","AI assistant","Advanced reporting","Compliance dashboard","Audit trail exports","Daily reports","Priority email + chat"]'::jsonb,
   true, 2),
  ('multi_segment', 'Multi-Segment', 64900,  649000,  3, 100,
   '["Everything in Professional","2 or 3 capabilities","100 active per capability","Per-segment dashboards","Unified cross-segment reporting","Multi-segment family portal","Bundle pricing"]'::jsonb,
   true, 3),
  ('enterprise',    'Enterprise',    NULL,   NULL,    NULL, NULL,
   '["Everything in Multi-Segment","Unlimited active clients","Multi-site governance","SSO","Custom integrations","99.9% SLA","Dedicated CSM","Migration assistance","Phone support","Quarterly business reviews"]'::jsonb,
   false, 4)
ON CONFLICT (code) DO UPDATE SET
  display_name = EXCLUDED.display_name,
  monthly_price_cents = EXCLUDED.monthly_price_cents,
  annual_price_cents = EXCLUDED.annual_price_cents,
  max_capabilities = EXCLUDED.max_capabilities,
  max_active_clients_per_capability = EXCLUDED.max_active_clients_per_capability,
  features = EXCLUDED.features,
  is_public = EXCLUDED.is_public,
  display_order = EXCLUDED.display_order,
  updated_at = now();

-- =====================================================
-- 2. Extend the existing subscriptions table
--    (it already exists with a different schema — we only ADD nullable columns)
-- =====================================================
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS plan_code text REFERENCES public.subscription_plans(code),
  ADD COLUMN IF NOT EXISTS billing_cycle text DEFAULT 'monthly',
  ADD COLUMN IF NOT EXISTS trial_ends_at timestamptz;

-- Add CHECK on billing_cycle (only if not already present).
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'subscriptions_billing_cycle_check'
  ) THEN
    ALTER TABLE public.subscriptions
      ADD CONSTRAINT subscriptions_billing_cycle_check
      CHECK (billing_cycle IN ('monthly','annual'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_subscriptions_plan ON public.subscriptions(plan_code);

-- =====================================================
-- 3. Helper RPC
-- =====================================================
CREATE OR REPLACE FUNCTION public.get_tenant_plan(_tenant_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT jsonb_build_object(
    'plan_code', s.plan_code,
    'plan_name', p.display_name,
    'billing_cycle', s.billing_cycle,
    'status', s.status,
    'trial_ends_at', s.trial_ends_at,
    'monthly_price_cents', p.monthly_price_cents,
    'annual_price_cents', p.annual_price_cents,
    'max_capabilities', p.max_capabilities,
    'max_active_clients_per_capability', p.max_active_clients_per_capability
  )
  FROM public.subscriptions s
  JOIN public.subscription_plans p ON p.code = s.plan_code
  WHERE s.tenant_id = _tenant_id
  ORDER BY s.created_at DESC
  LIMIT 1;
$$;
GRANT EXECUTE ON FUNCTION public.get_tenant_plan(uuid) TO authenticated;