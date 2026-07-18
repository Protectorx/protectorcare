-- NDIS-relevant expense categories + a tiered-approval marker.
ALTER TYPE public.expense_category ADD VALUE IF NOT EXISTS 'km_reimbursement';
ALTER TYPE public.expense_category ADD VALUE IF NOT EXISTS 'participant_activity';
ALTER TYPE public.expense_category ADD VALUE IF NOT EXISTS 'phone_data';

-- Which approval tier a submitted expense needs: auto (<$50, auto-approved) |
-- coordinator ($50-500) | finance (>$500). Set at submit time.
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS approval_tier text;
