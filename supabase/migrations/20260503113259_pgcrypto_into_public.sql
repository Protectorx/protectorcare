-- Fresh-replay fix (surfaced by the db-regression CI gate): make pgcrypto's functions resolvable
-- from a `public`-only search_path, matching production.
--
-- Production has pgcrypto installed in `public`, so bare `digest()` etc. resolve everywhere. A fresh
-- Supabase stack (the CI gate, `supabase db reset`, any new project) PRE-PROVISIONS pgcrypto in the
-- `extensions` schema, so the later `CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public`
-- (20260503113300) no-ops and the functions stay in `extensions`. That breaks the FIRST object that
-- pins `SET search_path TO 'public'` and calls a pgcrypto function — e.g. the SQL-language
-- family_portal_user_from_token (20260703000100), whose body is resolved at CREATE time:
--     ERROR: function digest(text, unknown) does not exist (SQLSTATE 42883)
--
-- Relocating pgcrypto into `public` here — before the first crypto call — makes local match prod and
-- fixes the whole class in one place. Idempotent and a no-op in prod / any DB where it is already in
-- public. Runs 1s before 20260503113300_enable_pgcrypto (the earliest pgcrypto usage).

do $$
begin
  if exists (
    select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgcrypto' and n.nspname <> 'public'
  ) then
    -- Pre-provisioned in another schema (fresh Supabase → 'extensions'): move it to public.
    alter extension pgcrypto set schema public;
  elsif not exists (select 1 from pg_extension where extname = 'pgcrypto') then
    -- Not installed at all: create it directly in public.
    create extension pgcrypto with schema public;
  end if;
  -- Already in public (production): nothing to do.
end $$;
