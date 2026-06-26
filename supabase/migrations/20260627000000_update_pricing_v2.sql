-- =====================================================
-- Pricing v2: new price points, new tier names, new caps
-- =====================================================
-- Starter:       $149  -> $199 monthly  ($1,699/yr annual = $141.58/mo)
-- Professional -> Growth: $399 -> $549 monthly  ($4,666/yr annual = $388.83/mo)
-- Multi-Segment: $649  -> $999 monthly  ($8,491/yr annual = $707.58/mo)
-- Enterprise:    custom -> "from $1,999/mo" anchor
--
-- Annual discount unified to 15% (was 17%).
-- Active limits relaxed: 25 -> 30, 100 -> 120, 100/cap -> 150/cap.
-- Plan codes unchanged ("professional" stays as the code; only display_name flips to "Growth").

UPDATE public.subscription_plans SET
  display_name = 'Starter',
  monthly_price_cents = 19900,
  annual_price_cents  = 169915,
  max_capabilities = 1,
  max_active_clients_per_capability = 30,
  features = '[
    "1 capability",
    "Up to 30 active clients",
    "Unlimited staff seats",
    "Core operations",
    "Compliance docs",
    "In-platform claiming",
    "Family Portal",
    "Email support"
  ]'::jsonb,
  updated_at = now()
WHERE code = 'starter';

UPDATE public.subscription_plans SET
  display_name = 'Growth',
  monthly_price_cents = 54900,
  annual_price_cents  = 466650,
  max_capabilities = 1,
  max_active_clients_per_capability = 120,
  features = '[
    "Everything in Starter",
    "Up to 120 active clients",
    "AI assistant (notes, summaries)",
    "Advanced reporting",
    "Compliance dashboard",
    "Audit trail exports",
    "Daily reports",
    "Priority email + chat"
  ]'::jsonb,
  updated_at = now()
WHERE code = 'professional';

UPDATE public.subscription_plans SET
  display_name = 'Multi-Segment',
  monthly_price_cents = 99900,
  annual_price_cents  = 849150,
  max_capabilities = 3,
  max_active_clients_per_capability = 150,
  features = '[
    "Everything in Growth",
    "2 or 3 capabilities",
    "150 active per capability",
    "Per-segment dashboards",
    "Cross-segment unified reporting",
    "Multi-segment family portal",
    "Bundle pricing"
  ]'::jsonb,
  updated_at = now()
WHERE code = 'multi_segment';

UPDATE public.subscription_plans SET
  display_name = 'Enterprise',
  monthly_price_cents = 199900,
  annual_price_cents  = NULL,
  max_capabilities = NULL,
  max_active_clients_per_capability = NULL,
  features = '[
    "Everything in Multi-Segment",
    "Unlimited active clients per capability",
    "Multi-site governance",
    "SSO & SAML",
    "Custom integrations",
    "99.9% SLA",
    "Dedicated CSM",
    "Migration assistance included",
    "Phone support",
    "Quarterly business reviews"
  ]'::jsonb,
  is_public = true,
  updated_at = now()
WHERE code = 'enterprise';