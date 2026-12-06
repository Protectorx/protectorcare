-- Roles and default privileges the schema was written against (formerly provided by the Supabase platform).
--   anon           a caller with no session
--   authenticated  a signed-in caller; row-level security applies
--   service_role   the backend's own work; bypasses row-level security
--   authenticator  the login the API connects as; it switches to one of the three above per request
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin noinherit bypassrls; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then create role authenticator login noinherit; end if;
  -- named in two migrations' grants; owns nothing here
  if not exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then create role supabase_auth_admin nologin noinherit; end if;
end $$;

grant anon, authenticated, service_role to authenticator;

-- The data API (PostgREST, behind the bridge) has its own login. It can become anon or authenticated and nothing
-- else: whatever a token says, a request through it can never run as a role that bypasses row-level security.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'rest_authenticator') then
    create role rest_authenticator login noinherit;
  end if;
end $$;
alter role rest_authenticator login noinherit nosuperuser nobypassrls nocreaterole nocreatedb;
grant anon, authenticated to rest_authenticator;
alter role rest_authenticator set statement_timeout = '8s';
alter role rest_authenticator set lock_timeout = '8s';
alter role anon set statement_timeout = '3s';
alter role authenticated set statement_timeout = '8s';
alter role authenticator set statement_timeout = '8s';
-- No just-in-time compilation for the API's sessions. The schema's access policies are very large expressions;
-- once a table has enough rows for a query's estimated cost to pass jit_above_cost, Postgres compiles them for
-- every such query, which was measured at about five seconds for a one-row lookup on storage.objects that takes
-- a millisecond without it. These are short lookups: compiling can never pay for itself.
alter role authenticator set jit = off;
alter role rest_authenticator set jit = off;
-- And for the database as a whole: the scheduled jobs and the SQL regression suites run as other logins and meet
-- the same policies (a suite that takes seconds ran for over twenty minutes with it on).
do $$ begin execute format('alter database %I set jit = off', current_database()); end $$;
alter role authenticator set lock_timeout = '8s';

create schema if not exists extensions;
grant usage on schema extensions to anon, authenticated, service_role;
grant usage on schema public to anon, authenticated, service_role;
alter database postgres set search_path = "$user", public, extensions;

-- what a new table, function or sequence in public is granted before any migration narrows it
alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role;

create extension if not exists "uuid-ossp" with schema extensions;
