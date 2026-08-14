-- Codify the table-privilege surface, so a database built from these migrations is a WORKING app.
--
-- THE DRIFT THIS CLOSES
-- The db-regression gate caught it: on a fresh migration-built database, `authenticated` holds no
-- privileges on public tables at all, so every UI write fails with "permission denied for table ...".
-- Production works only because a Supabase-era `GRANT ALL ON ALL TABLES ... TO anon, authenticated`
-- was run out of band and no migration records it. The schema was replayable; the *app* was not.
--
-- WHAT PRODUCTION LOOKED LIKE BEFORE THIS (measured 2026-08-14, 343 public tables):
--   * every table has RLS enabled AND at least one policy — so rows were protected
--   * `authenticated` had DELETE/ALL policies on 340 tables → broad DML is genuinely intended,
--     though the grants themselves were ragged (SELECT on 342, INSERT 340, UPDATE/DELETE only 338)
--   * `anon` held SELECT on 342 tables and INSERT on 2, with no UPDATE or DELETE anywhere — while
--     only 22 tables carry an anon-read policy and 24 an anon-write policy
--   * TRUNCATE was granted to anon on 340 tables and to authenticated on 340 — and TRUNCATE
--     BYPASSES RLS entirely, so it is the one privilege here that was genuinely dangerous rather
--     than merely untidy. TRIGGER and REFERENCES were similarly granted on ~341 each.
--
-- THE PRINCIPLE USED HERE
-- A GRANT opens a table; RLS decides the rows. Where no permissive policy admits a role, RLS already
-- denies it, so REVOKING that role's grant is functionally inert — it only changes which error is
-- raised. That is what makes the tightening below safe rather than a gamble: anon keeps exactly the
-- privileges some policy actually contemplates, and loses the ones RLS was already refusing.
--
-- NOT DONE HERE: auditing the 24 anon-write policies themselves. Several look questionable
-- (activities/partners/childcare_* carry FOR ALL policies naming anon), but narrowing a policy
-- changes behaviour, unlike narrowing a redundant grant. That needs its own review.

-- ---------------------------------------------------------------------------
-- 0. FAIL CLOSED. Never grant broadly on a table whose rows are unprotected.
-- ---------------------------------------------------------------------------
do $$
declare v_bad text;
begin
  select string_agg(c.relname, ', ' order by c.relname) into v_bad
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity;
  if v_bad is not null then
    raise exception
      'refusing to grant table privileges: these public tables have RLS DISABLED, so a grant would expose them outright: %',
      v_bad;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 1. Schema + sequence usage
-- ---------------------------------------------------------------------------
grant usage on schema public to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. authenticated: full DML, RLS gates the rows
-- ---------------------------------------------------------------------------
-- Matches intent (340 of 343 tables carry an authenticated policy) and matches what production
-- already had, so this is a no-op there and the actual fix on a fresh build.
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;

-- ---------------------------------------------------------------------------
-- 3. service_role: unrestricted (edge functions; bypasses RLS by design)
-- ---------------------------------------------------------------------------
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
-- Deliberately NO blanket routine grant: function privileges are set per-function by the migration
-- that creates each one (revoke from public/anon, then grant execute to the roles that need it), and
-- a blanket grant here would quietly re-open definer functions that were restricted on purpose.

-- ---------------------------------------------------------------------------
-- 4. Strip privileges no API client should ever hold
-- ---------------------------------------------------------------------------
-- TRUNCATE is the important one: it is NOT row-filtered, so a TRUNCATE grant defeats RLS completely.
-- It is not reachable through PostgREST today, which is the only reason ~300 tables being truncatable
-- by `anon` has not already been catastrophic. TRIGGER and REFERENCES are schema-shaping rights that
-- belong to the owner, not to a client role.
revoke truncate, trigger, references on all tables in schema public from anon, authenticated;

-- ---------------------------------------------------------------------------
-- 5. anon: reads limited to what a policy admits; writes limited to two forms
-- ---------------------------------------------------------------------------
-- IMPORTANT — do NOT derive anon's WRITE grants from its policies. That looks symmetrical with the
-- revoke logic above but is not: revoking a grant RLS already denies is inert, whereas granting
-- wherever a policy exists ACTIVATES policies that were dead for want of a grant. There are 24 tables
-- carrying anon-write policies (activities / partners / childcare_* / print_jobs / record_messages /
-- subcontractor_shift_claims and friends, several of them FOR ALL) which have no business being
-- anon-writable. 20260718120000_least_privilege_hardening.sql had already revoked anon DML schema-wide
-- and stated the intent plainly: "The only intentional anon writers are demo_requests +
-- family_verification_attempts." Deriving from policies would silently reverse that decision.
revoke select, insert, update, delete on all tables in schema public from anon;

-- Reads: re-grant only where a permissive policy actually admits anon (or `public`). This tightens
-- SELECT from every table to ~22 with no behaviour change, because RLS was already refusing the rest.
-- It also closes anon's read access to public views, which have no RLS at all — v_system_health was
-- readable by anonymous callers purely on the strength of a blanket grant.
do $$
declare r record; v_granted int := 0;
begin
  for r in
    select distinct p.tablename
      from pg_policies p
     where p.schemaname = 'public'
       -- RESTRICTIVE policies only ever subtract access, so they must not imply a grant.
       and p.permissive = 'PERMISSIVE'
       and p.cmd in ('SELECT','ALL')
       -- a policy naming `public` applies to every role, anon included
       and ('anon' = any(p.roles) or 'public' = any(p.roles))
  loop
    if not exists (
      select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relname = r.tablename and c.relkind in ('r','v','p')
    ) then continue; end if;
    execute format('grant select on public.%I to anon', r.tablename);
    v_granted := v_granted + 1;
  end loop;
  raise notice 'anon SELECT re-granted from policies on % relation(s)', v_granted;
end $$;

-- Writes: exactly the two deliberate anonymous-insert flows, re-asserted from
-- 20260718120000_least_privilege_hardening.sql so a fresh build reproduces that decision.
grant insert on public.demo_requests                to anon;
grant insert on public.family_verification_attempts to anon;

-- And keep that migration's default-privilege lock in force for future tables.
alter default privileges in schema public revoke insert, update, delete on tables from anon;

-- anon needs NO sequence privileges. Verified 2026-08-14: only two columns in the whole schema are
-- sequence-backed (rate_update_check_log, worker_mobile_pin_ip_attempts) and neither is in anon's
-- policy-backed write set — every other table keys on a uuid default. SELECT on a sequence also
-- discloses last_value, i.e. a row-count signal, so there is no reason to leave it open.
revoke usage, select, update on all sequences in schema public from anon;

-- ---------------------------------------------------------------------------
-- 6. Stop the drift recurring
-- ---------------------------------------------------------------------------
-- Without this, every future table created by a migration starts with no client privileges and the
-- fresh-build gap reappears one table at a time. Deliberately omits TRUNCATE for the client role.
alter default privileges in schema public
  grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public
  grant usage, select on sequences to authenticated;
alter default privileges in schema public
  grant all on tables to service_role;
alter default privileges in schema public
  grant all on sequences to service_role;
-- anon gets NO default privileges: a new table is private to clients until a policy says otherwise,
-- and section 5 re-derives anon's surface from policies.

comment on schema public is
  'Client privilege model: authenticated holds SELECT/INSERT/UPDATE/DELETE on all tables and RLS decides the rows; anon holds only what a permissive policy names it for; service_role is unrestricted (edge functions); TRUNCATE/TRIGGER/REFERENCES are never granted to a client role because TRUNCATE bypasses RLS. Codified in 20260814180000_codify_table_grants.sql — previously these grants existed only in production, so a database rebuilt from migrations produced a non-functional app.';
