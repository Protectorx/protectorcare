-- An auditor login no longer reads a compliance-template buyer's business profile, nor their purchases, through the
-- data API.
--
-- compliance_business_profiles has one client read policy, "Users view their own business profile"
-- (20260503121923): lower(email) = lower(auth.jwt() ->> 'email'). compliance_doc_entitlements has one too, "Users
-- see their own entitlements" (20260503113332): user_id = auth.uid() or lower(email) = lower(auth.jwt() ->> 'email').
-- create-auditor makes auditor logins already confirmed, for any address a company administrator types (and with a
-- password the administrator chooses), so the email on such a login proves nothing about who holds the mailbox: an
-- auditor login made for a buyer's address read that buyer's profile (business name, ABN, ACN, address, phone,
-- contact person) with GET /rest/v1/compliance_business_profiles, and their purchases (scope, document, amount paid,
-- currency, Paddle transaction and customer ids, invoice email, prefill, tenant and the guest download token
-- access_token) with GET /rest/v1/compliance_doc_entitlements; ComplianceDocs.tsx, which reads the same table, showed
-- that login the buyer's documents as owned. Its writes were already refused (auditor_no_insert / auditor_no_update /
-- auditor_no_delete, trg_auditor_read_only), and the Rust service's compliance-business-profile refuses auditor
-- logins (backend/src/functions/compliance_identity.rs).
--
-- This adds a RESTRICTIVE SELECT policy for authenticated on each table that refuses an auditor login, by the same
-- rule the Rust service applies; on compliance_doc_entitlements it keeps the user_id arm, so an auditor login still
-- reads the purchases made under its own login (user_id = auth.uid()), never one it reaches only by the email:
--   * public._is_auditor_login(uid): the auditor role, any auditor_assignments row, or the lasting mark in
--     auditor_accounts (20261029130000);
--   * and the arm _is_auditor_login does not have: raw_user_meta_data ->> 'account_type' = 'external_auditor' on the
--     login (what create-auditor writes on every login it makes). It matters for a login create-auditor made whose
--     role and assignment inserts failed and whose clean-up delete failed too (the edge function ignores both
--     failures), so it carries no role, assignment or mark. A user can write their own metadata (auth.updateUser,
--     while sign-in is Supabase's GoTrue; the Rust service's PUT /auth/v1/user takes only a password), and this
--     arm only ever refuses: setting it locks only the user who sets it out of their own row, and removing it frees
--     nobody the other three arms catch. But that one login, which only this arm catches, can remove it with
--     auth.updateUser and is then read as a buyer of the address it was made for (by these policies, by the Rust
--     service and by the edge resolver). It is listed with the create-auditor owner question
--     (backend/src/functions/compliance_business_profile.rs, backend/README.md): closing it means the lasting mark
--     for every login with that metadata (a backfill into auditor_accounts, and create-auditor writing the mark), or
--     porting create-auditor so that a login is never made without its role.
-- _is_auditor_login is server-side only (EXECUTE revoked from anon and authenticated), and a policy's expression runs
-- with the caller's rights, so the policy calls a new SECURITY DEFINER wrapper, public._caller_is_auditor_login(),
-- which takes no argument and answers only about the caller (auth.uid()), so it is no oracle on other logins. Its
-- search_path is empty and every name in it is schema-qualified. It is wrapped in (select ...) so it is evaluated
-- once per query (an InitPlan), not once per row.
--
-- The Rust service's auditor check (compliance_identity.rs) and the edge resolver (compliance-buyer-claims.ts) call
-- public._is_auditor_login as service_role. No migration granted it that: it worked only through the platform's
-- default privileges. This grants it explicitly (to service_role only; anon and authenticated stay refused).
--
-- What a screen still reads: the frontend's only direct read of compliance_business_profiles (loadProviderProfile,
-- src/lib/ndis-claim-repo.ts) filters on tenant_id, a column the table does not have, so it fails as it is;
-- ComplianceDocs.tsx's read of compliance_doc_entitlements now shows an auditor login no purchase of the address it
-- was made for (an auditor who bought templates downloads them with the emailed code, as a guest does). A non-auditor
-- login still reads its own rows through the permissive policies, unchanged. compliance-business-profile and
-- compliance-doc-download read both tables as the service, which bypasses row level security, so each applies the
-- rule itself: the Rust service's compliance_identity, and the edge function's resolver
-- (supabase/functions/_shared/compliance-identity.ts, compliance-buyer-claims.ts), which refuses a signed-in auditor
-- login too, so compliance-doc-download no longer stamps a buyer's profile and logo into a PDF it returns to one.
--
-- Re-runnable: CREATE OR REPLACE for the function, DROP POLICY IF EXISTS before each policy.

create or replace function public._caller_is_auditor_login()
returns boolean
language sql
stable
security definer
set search_path to ''
as $$
  select auth.uid() is not null and (
    public._is_auditor_login(auth.uid())
    or exists (select 1 from auth.users u
                where u.id = auth.uid()
                  and coalesce(u.raw_user_meta_data ->> 'account_type', '') = 'external_auditor'));
$$;

comment on function public._caller_is_auditor_login() is
  'True when the calling login (auth.uid()) is an auditor login: public._is_auditor_login (the auditor role, any auditor_assignments row, or the auditor_accounts mark) or a login create-auditor made (raw_user_meta_data account_type external_auditor). The rule backend/src/functions/compliance_identity.rs applies. No argument: it answers only about the caller. For row-level policies (auditor_logins_no_read on compliance_business_profiles and compliance_doc_entitlements, 20261217130000).';

revoke all on function public._caller_is_auditor_login() from public, anon;
grant execute on function public._caller_is_auditor_login() to authenticated, service_role;

-- The server-side callers' own right to ask (they run as service_role), not left to default privileges.
grant execute on function public._is_auditor_login(uuid) to service_role;

drop policy if exists auditor_logins_no_read on public.compliance_business_profiles;
create policy auditor_logins_no_read on public.compliance_business_profiles
  as restrictive for select to authenticated
  using (not (select public._caller_is_auditor_login()));

-- A purchase made under the auditor login's own id stays its own; one it reaches only by the email does not.
drop policy if exists auditor_logins_no_read on public.compliance_doc_entitlements;
create policy auditor_logins_no_read on public.compliance_doc_entitlements
  as restrictive for select to authenticated
  using (user_id = (select auth.uid()) or not (select public._caller_is_auditor_login()));

-- ---- checks ------------------------------------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_policies p
     where p.schemaname = 'public' and p.tablename = 'compliance_business_profiles'
       and p.policyname = 'auditor_logins_no_read' and p.permissive = 'RESTRICTIVE' and p.cmd = 'SELECT'
       and p.roles = '{authenticated}'::name[] and p.with_check is null
       and regexp_replace(p.qual, '\s+', ' ', 'g') ~* '^\(NOT \( ?SELECT (public\.)?_caller_is_auditor_login\(\)')
  then
    raise exception 'compliance_business_profiles: the RESTRICTIVE auditor_logins_no_read policy is not in place';
  end if;
  if not exists (select 1 from pg_policies p
                  where p.schemaname = 'public' and p.tablename = 'compliance_business_profiles'
                    and p.policyname = 'Users view their own business profile' and p.permissive = 'PERMISSIVE') then
    raise exception 'compliance_business_profiles: the buyers'' own read policy is missing';
  end if;
  if not exists (
    select 1 from pg_policies p
     where p.schemaname = 'public' and p.tablename = 'compliance_doc_entitlements'
       and p.policyname = 'auditor_logins_no_read' and p.permissive = 'RESTRICTIVE' and p.cmd = 'SELECT'
       and p.roles = '{authenticated}'::name[] and p.with_check is null
       and regexp_replace(p.qual, '\s+', ' ', 'g')
           ~* '^\(\(user_id = \( ?SELECT auth\.uid\(\) AS uid\)\) OR \(NOT \( ?SELECT (public\.)?_caller_is_auditor_login\(\)')
  then
    raise exception 'compliance_doc_entitlements: the RESTRICTIVE auditor_logins_no_read policy is not in place';
  end if;
  if not exists (select 1 from pg_policies p
                  where p.schemaname = 'public' and p.tablename = 'compliance_doc_entitlements'
                    and p.policyname = 'Users see their own entitlements' and p.permissive = 'PERMISSIVE') then
    raise exception 'compliance_doc_entitlements: the buyers'' own read policy is missing';
  end if;
  if has_function_privilege('anon', 'public._caller_is_auditor_login()', 'EXECUTE')
     or not has_function_privilege('authenticated', 'public._caller_is_auditor_login()', 'EXECUTE')
     or has_function_privilege('authenticated', 'public._is_auditor_login(uuid)', 'EXECUTE')
     or has_function_privilege('anon', 'public._is_auditor_login(uuid)', 'EXECUTE') then
    raise exception '_caller_is_auditor_login / _is_auditor_login grants are not as intended';
  end if;
  -- service_role itself holds EXECUTE in the function's ACL (the grant above; where default privileges already give
  -- service_role every function, as on Supabase and the plain-Postgres dev database, the same entry, which this
  -- cannot tell apart from the grant)
  if not exists (select 1 from pg_proc p, aclexplode(p.proacl) a
                  where p.oid = 'public._is_auditor_login(uuid)'::regprocedure
                    and a.grantee = 'service_role'::regrole and a.privilege_type = 'EXECUTE') then
    raise exception '_is_auditor_login is not granted to service_role';
  end if;
  if (select p.proconfig from pg_proc p where p.oid = 'public._caller_is_auditor_login()'::regprocedure)
     is distinct from array['search_path=""'] then
    raise exception '_caller_is_auditor_login does not run with an empty search_path';
  end if;
end $$;
