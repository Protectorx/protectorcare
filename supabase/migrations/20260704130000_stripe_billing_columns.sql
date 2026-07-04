-- Stripe billing: add the columns the checkout + webhook need, and store the
-- recurring Price IDs created in Stripe (test mode) per plan tier.
-- Replaces the Paddle integration (one-off compliance-doc purchases + SaaS subs).

ALTER TABLE public.subscription_plans
  ADD COLUMN IF NOT EXISTS stripe_price_monthly_id text,
  ADD COLUMN IF NOT EXISTS stripe_price_annual_id  text;

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS stripe_customer_id     text,
  ADD COLUMN IF NOT EXISTS stripe_subscription_id text,
  ADD COLUMN IF NOT EXISTS current_period_end     timestamptz;

-- One local subscription row per Stripe subscription.
CREATE UNIQUE INDEX IF NOT EXISTS uq_subscriptions_stripe_sub
  ON public.subscriptions (stripe_subscription_id)
  WHERE stripe_subscription_id IS NOT NULL;

-- Store the created Price IDs (Stripe test mode).
UPDATE public.subscription_plans SET
  stripe_price_monthly_id = 'price_1TpRg82Wzp6FojuTgRVq6Tex',
  stripe_price_annual_id  = 'price_1TpRg92Wzp6FojuTEHY51ToZ'
WHERE code = 'starter';

UPDATE public.subscription_plans SET
  stripe_price_monthly_id = 'price_1TpRg92Wzp6FojuT1UVRStbY',
  stripe_price_annual_id  = 'price_1TpRgA2Wzp6FojuTow11cMvg'
WHERE code = 'professional';

UPDATE public.subscription_plans SET
  stripe_price_monthly_id = 'price_1TpRgA2Wzp6FojuT4CUnk00f',
  stripe_price_annual_id  = 'price_1TpRgB2Wzp6FojuTaevBiYYp'
WHERE code = 'multi_segment';

UPDATE public.subscription_plans SET
  stripe_price_monthly_id = 'price_1TpRgB2Wzp6FojuTUlGVBdbL',
  stripe_price_annual_id  = NULL
WHERE code = 'enterprise';
