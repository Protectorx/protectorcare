-- H1 — Auditor read-only enforcement: re-sweep the RESTRICTIVE write-block and add a CI gate.
--
-- BACKGROUND. Migration 20260630000400 added `auditor_no_insert/update/delete` RESTRICTIVE
-- policies to every RLS-enabled table in `public`. That was a ONE-TIME sweep: it enumerated the
-- tables that existed on 2026-06-30 and stopped there. Every table created since shipped WITHOUT
-- the block, so an auditor holding the audited tenant's stamp could write them directly via
-- PostgREST with their raw JWT — including tables that drive money and regulator submissions
-- (resident_details → AN-ACC subsidy class, care_minute_entries, aged_care_claim_events,
-- qfr_report_events, dex_report_events, subcontractor_shift_claims, provider_remittances,
-- tenant_registrations, ...). An auditor who can alter the data they audit is a governance
-- failure, not just a least-privilege gap.
--
-- Measured drift at the time of writing: 334 RLS tables, 268 blocked, 66 unblocked (62 of which
-- are genuine gaps; 4 are the intentional exemptions below).
--
-- THIS MIGRATION.
--   1. Back-fills the block on every currently-RLS-enabled table that is missing it. Additive and
--      idempotent: it CREATEs only the policies that don't already exist, so it never drops and
--      re-takes an ACCESS EXCLUSIVE lock on the 268 tables that are already correct.
--   2. Adds `_tables_missing_auditor_block()` — a service-role-only helper that the CI gate in
--      src/test/security-definer-guard.test.ts asserts is empty (minus a reviewed allowlist), so
--      the next new table cannot silently repeat this drift.
--
-- Why this is safe for everyone else (unchanged from the original sweep): RESTRICTIVE policies are
-- AND-ed with the permissive ones, and for a non-auditor `current_user_is_auditor()` is false, so
-- the added predicate is `NOT false = true` — a no-op. SELECT is never touched; auditors keep full
-- read access. SECURITY DEFINER functions and the service_role key bypass RLS, so edge functions,
-- cron jobs and the auditor's own definer RPCs (auditor_upsert_note, auditor_submit_result, ...)
-- are unaffected.

-- ---------------------------------------------------------------------------
-- 1. Back-fill the block.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  -- Tables the auditor workflow legitimately writes, or that every user writes. Kept verbatim
  -- from 20260630000400. Mirrored in _tables_missing_auditor_block() and in the CI test's
  -- AUDITOR_WRITABLE_ALLOWLIST — all three must agree.
  --   audit_logs            : app-wide view/action logging (logAudit runs for every user)
  --   audit_results         : auditor records their audit outcome (auditors_insert_results policy)
  --   audit_section_reviews : auditor's per-section findings (AuditorShiftReview.tsx writes it)
  --   auditor_assignments   : assignment lifecycle (admin-managed; no permissive auditor write)
  exempt text[] := array[
    'audit_logs',
    'audit_results',
    'audit_section_reviews',
    'auditor_assignments'
  ];
  added int := 0;
begin
  for t in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relkind = 'r'
      and c.relrowsecurity = true
      and c.relname <> all(exempt)
    order by c.relname
  loop
    if not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = t and policyname = 'auditor_no_insert'
    ) then
      execute format(
        'create policy auditor_no_insert on public.%I as restrictive for insert to authenticated '
        'with check (not public.current_user_is_auditor())', t);
      added := added + 1;
    end if;

    if not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = t and policyname = 'auditor_no_update'
    ) then
      execute format(
        'create policy auditor_no_update on public.%I as restrictive for update to authenticated '
        'using (not public.current_user_is_auditor())', t);
      added := added + 1;
    end if;

    if not exists (
      select 1 from pg_policies
      where schemaname = 'public' and tablename = t and policyname = 'auditor_no_delete'
    ) then
      execute format(
        'create policy auditor_no_delete on public.%I as restrictive for delete to authenticated '
        'using (not public.current_user_is_auditor())', t);
      added := added + 1;
    end if;
  end loop;

  raise notice 'auditor write-block re-sweep: % policies added', added;
end $$;

-- ---------------------------------------------------------------------------
-- 2. CI gate helper.
-- ---------------------------------------------------------------------------
-- Returns every RLS-enabled public table that does NOT carry all three auditor_no_* RESTRICTIVE
-- policies. Deliberately returns the RAW list including the exempt tables: the reviewed allowlist
-- lives in the test file, so exempting a new table requires a code change someone has to approve —
-- same design as ANON_ALLOWLIST in the SECURITY DEFINER gate.
create or replace function public._tables_missing_auditor_block()
returns table(tablename text)
language sql
stable
security definer
set search_path = public
as $$
  select c.relname::text
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind = 'r'
    and c.relrowsecurity = true
    and (
      select count(*)
      from pg_policies p
      where p.schemaname = 'public'
        and p.tablename = c.relname
        and p.permissive = 'RESTRICTIVE'
        and p.policyname in ('auditor_no_insert', 'auditor_no_update', 'auditor_no_delete')
    ) < 3
  order by 1;
$$;

comment on function public._tables_missing_auditor_block() is
  'CI gate helper: RLS-enabled public tables missing the auditor_no_insert/update/delete RESTRICTIVE write-block. Asserted empty (minus the reviewed allowlist) by src/test/security-definer-guard.test.ts. Service-role only.';

-- Service-role only — this enumerates the RLS topology and must not be readable by app callers.
-- CREATE FUNCTION grants EXECUTE to PUBLIC by default; revoking is what keeps the anon-definer
-- surface at its allowlisted size (recurring lesson: GRANT alone does not undo the default).
revoke all on function public._tables_missing_auditor_block() from public;
revoke all on function public._tables_missing_auditor_block() from anon;
revoke all on function public._tables_missing_auditor_block() from authenticated;
grant execute on function public._tables_missing_auditor_block() to service_role;
