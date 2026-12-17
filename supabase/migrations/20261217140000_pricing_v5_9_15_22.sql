-- Pricing v5 (owner decision 2026-12-17): Starter A$9, Growth A$15, Business A$22 per worker per
-- month, ex GST. Minimum 5 workers and annual = 10 x monthly (two months free) are unchanged.
-- Enterprise stays quote-only. Only the price columns move; features, seats and Stripe price ids
-- (still unset on these tiers) are left as they are.
update public.subscription_plans set monthly_price_cents =  900, annual_price_cents =  9000, updated_at = now() where code = 'starter';
update public.subscription_plans set monthly_price_cents = 1500, annual_price_cents = 15000, updated_at = now() where code = 'professional';
update public.subscription_plans set monthly_price_cents = 2200, annual_price_cents = 22000, updated_at = now() where code = 'business';
