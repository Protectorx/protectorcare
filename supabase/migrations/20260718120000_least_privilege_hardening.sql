-- Least-privilege hardening for AQA Stage 2 (NDIS 0137 Core Module, Div 2 Governance).
-- Covers roadmap items 1, 3, 4. Items 2 (anon SECURITY DEFINER fn sweep) and 6 (pgcrypto
-- relocation) are handled separately — each needs per-object review before it is safe.
--
-- Verified against live project vdvjthiuabourrnhmgjr on 2026-07-18:
--   * RLS is enabled on all public tables; this migration does NOT weaken any row filter.
--   * The only intentional anon writers are demo_requests + family_verification_attempts.
--   * ndis_claim_events was the one sensitive table missing the auditor write-block.
--   * usign_audit_events already enforces immutability via trigger usign_audit_no_mutate;
--     the grant revoke below is defense-in-depth only (no functional change).

BEGIN;

-- ─────────────────────────────────────────────────────────────────────────────
-- Item 1 — Remove the blanket `anon` DML surface (Lovable default grants).
-- RLS already blocks anon writes everywhere except the two public-form tables,
-- but holding INSERT/UPDATE/DELETE on ~281 tables (payments, medications, api_keys,
-- proda_token_cache, ndis_claims …) is a least-privilege non-conformity an auditor
-- will flag, and is one careless `USING (true)` policy away from a real breach.
-- ─────────────────────────────────────────────────────────────────────────────
REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public FROM anon;

-- Stop future tables (created by the migration role) from re-acquiring anon DML.
-- Scoped to objects created by the current role; re-run per creating role if needed.
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE INSERT, UPDATE, DELETE ON TABLES FROM anon;

-- Re-grant ONLY the two deliberate anonymous-insert flows (public demo form +
-- family verification attempts, which is rate-limited by a BEFORE INSERT trigger).
-- Row-level WITH CHECK on each policy still applies.
GRANT INSERT ON public.demo_requests               TO anon;
GRANT INSERT ON public.family_verification_attempts TO anon;

-- ─────────────────────────────────────────────────────────────────────────────
-- Item 3 — Close the auditor write gap on ndis_claim_events.
-- Every other sensitive table carries auditor_no_insert/update/delete RESTRICTIVE
-- policies; this one was missed. It has a permissive `authenticated` INSERT and no
-- UPDATE/DELETE policy, so today a user who has claimed the `auditor` role (and thus
-- a profile tenant_id) can INSERT claim events. Block all three writes for auditors,
-- matching the pattern used across the platform (qual = NOT current_user_is_auditor()).
-- ─────────────────────────────────────────────────────────────────────────────
CREATE POLICY auditor_no_insert ON public.ndis_claim_events
  AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (NOT current_user_is_auditor());

CREATE POLICY auditor_no_update ON public.ndis_claim_events
  AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (NOT current_user_is_auditor());

CREATE POLICY auditor_no_delete ON public.ndis_claim_events
  AS RESTRICTIVE FOR DELETE TO authenticated
  USING (NOT current_user_is_auditor());

-- ─────────────────────────────────────────────────────────────────────────────
-- Item 4 — Grant hygiene on the append-only USIGN audit trail.
-- usign_audit_no_mutate already blocks UPDATE/DELETE unconditionally and no policy
-- permits mutation, so revoking these grants changes no behaviour — it just removes
-- redundant privileges so an auditor doesn't have to reason about why they're inert.
-- TRUNCATE is not RLS-governed and not reachable via PostgREST, but is revoked too.
-- ─────────────────────────────────────────────────────────────────────────────
REVOKE UPDATE, DELETE, TRUNCATE ON public.usign_audit_events FROM anon, authenticated;

COMMIT;

-- ─────────────────────────────────────────────────────────────────────────────
-- Post-apply verification (run manually; expect zero rows / expected counts):
--
--   -- 1. anon should retain DML on exactly the two public-form tables:
--   select table_name from information_schema.role_table_grants
--   where table_schema='public' and grantee='anon'
--     and privilege_type in ('INSERT','UPDATE','DELETE');
--
--   -- 3. ndis_claim_events should now show three auditor_no_* restrictive policies:
--   select policyname, cmd from pg_policies
--   where schemaname='public' and tablename='ndis_claim_events'
--     and policyname like 'auditor_no_%';
--
--   -- 4. usign_audit_events should retain only INSERT/SELECT for authenticated:
--   select grantee, privilege_type from information_schema.role_table_grants
--   where table_schema='public' and table_name='usign_audit_events'
--     and grantee in ('anon','authenticated');
-- ─────────────────────────────────────────────────────────────────────────────
