-- Add 'business' to the entitlement enum for the new four-tier lineup
-- (Starter → Growth → Business → Enterprise).
--
-- MUST stay alone in its own migration file. Postgres permits ALTER TYPE ... ADD VALUE inside a
-- transaction block (PG12+), but the new label cannot be USED until that transaction commits
-- ("unsafe use of new value of enum type"). The Supabase CLI runs one transaction per migration
-- file, so the next file may reference 'business' freely — this one may not.

alter type public.subscription_plan add value if not exists 'business' after 'professional';
