-- Add 'starter' to the entitlement enum.
--
-- MUST stay alone in its own migration file. Postgres allows ALTER TYPE ... ADD VALUE inside a
-- transaction block (PG12+), but the new label cannot be USED until that transaction commits
-- ("unsafe use of new value of enum type"). The Supabase CLI runs one transaction per migration
-- file, so the next file may reference 'starter' freely — this one may not.
--
-- Why the enum needs a fourth value: subscription_plans sells four tiers
-- (starter / professional / multi_segment / enterprise) but tenants.plan only had three
-- (free / professional / enterprise), so the billing→entitlement bridge collapsed the paid
-- Starter tier onto 'free'. That made 'free' mean two different things — "hasn't paid" and
-- "pays A$199/mo" — and the free module set is what won.

alter type public.subscription_plan add value if not exists 'starter' after 'free';
