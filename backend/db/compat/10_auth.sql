-- The auth schema: who the caller is, and the account tables the schema's foreign keys and triggers point at.
-- The API sets request.jwt.claims for each request's transaction; auth.uid() / auth.role() / auth.jwt() read it.
create schema if not exists auth;
grant usage on schema auth to anon, authenticated, service_role;

create or replace function auth.uid() returns uuid language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.sub', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')
  )::uuid
$$;
create or replace function auth.role() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.role', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role')
  )::text
$$;
create or replace function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim', true), ''),
    nullif(current_setting('request.jwt.claims', true), '')
  )::jsonb
$$;
create or replace function auth.email() returns text language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claim.email', true), ''),
    (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email')
  )::text
$$;

create type auth.factor_type as enum ('totp', 'webauthn', 'phone', 'recovery_code');
create type auth.factor_status as enum ('unverified', 'verified');

create table auth.users (
  instance_id uuid,
  id uuid primary key,
  aud varchar(255),
  role varchar(255),
  email varchar(255),
  encrypted_password varchar(255),
  email_confirmed_at timestamptz,
  invited_at timestamptz,
  confirmation_token varchar(255),
  confirmation_sent_at timestamptz,
  recovery_token varchar(255),
  recovery_sent_at timestamptz,
  email_change_token_new varchar(255),
  email_change varchar(255),
  email_change_sent_at timestamptz,
  last_sign_in_at timestamptz,
  raw_app_meta_data jsonb,
  raw_user_meta_data jsonb,
  is_super_admin boolean,
  created_at timestamptz,
  updated_at timestamptz,
  phone text default null,
  phone_confirmed_at timestamptz,
  phone_change text default '',
  phone_change_token varchar(255) default '',
  phone_change_sent_at timestamptz,
  confirmed_at timestamptz generated always as (least(email_confirmed_at, phone_confirmed_at)) stored,
  email_change_token_current varchar(255) default '',
  email_change_confirm_status smallint default 0,
  banned_until timestamptz,
  reauthentication_token varchar(255) default '',
  reauthentication_sent_at timestamptz,
  is_sso_user boolean not null default false,
  deleted_at timestamptz,
  is_anonymous boolean not null default false
);
create unique index users_email_partial_key on auth.users (email) where is_sso_user = false;
create unique index users_phone_key on auth.users (phone);
alter table auth.users enable row level security;

create table auth.identities (
  provider_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  identity_data jsonb not null,
  provider text not null,
  last_sign_in_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  email text generated always as (lower(identity_data ->> 'email')) stored,
  id uuid primary key default gen_random_uuid(),
  constraint identities_provider_id_provider_unique unique (provider_id, provider)
);
alter table auth.identities enable row level security;

create table auth.mfa_factors (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  friendly_name text,
  factor_type auth.factor_type not null,
  status auth.factor_status not null,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  secret text,
  phone text,
  last_challenged_at timestamptz,
  web_authn_credential jsonb,
  web_authn_aaguid uuid,
  last_webauthn_challenge_data jsonb
);
alter table auth.mfa_factors enable row level security;

-- ---- the sign-in service -------------------------------------------------------------------------------------------
-- It connects as its own login, supabase_auth_admin (created in 00_roles.sql). The schema reads that session user
-- to tell an account change made by the sign-in service from any other write (public._write_path()).
-- The login holds only what sign-in needs: it reads accounts, stamps last_sign_in_at, and owns the rows of the
-- three tables below. It cannot create, delete or re-password an account, and it does not bypass row-level security.
-- (roles outlive a rebuilt database, so the attributes are stated in full, not assumed)
alter role supabase_auth_admin login nosuperuser nobypassrls nocreaterole nocreatedb;
alter role supabase_auth_admin set statement_timeout = '5s';
alter role supabase_auth_admin set lock_timeout = '3s';
grant usage on schema auth to supabase_auth_admin;
-- only the columns sign-in reads: not the confirmation, recovery or email-change tokens
grant select (id, email, encrypted_password, email_confirmed_at, banned_until, phone, last_sign_in_at,
              raw_app_meta_data, raw_user_meta_data, created_at, updated_at, is_anonymous, is_sso_user, deleted_at)
  on auth.users to supabase_auth_admin;
grant update (last_sign_in_at) on auth.users to supabase_auth_admin;
create policy sign_in_service on auth.users for all to supabase_auth_admin using (true) with check (true);
create index users_lower_email_idx on auth.users (lower(email));

-- One row per signed-in device. It ends when the user signs out, when a used refresh token is presented again,
-- when it has not been refreshed by idle_expires_at, or at expires_at whatever happens.
create table auth.sessions (
  id uuid primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  refreshed_at timestamptz,
  idle_expires_at timestamptz not null,
  expires_at timestamptz not null,
  ended_at timestamptz,
  aal text not null default 'aal1' check (aal in ('aal1', 'aal2')),
  user_agent text
);
create index sessions_user_id_idx on auth.sessions (user_id);

-- Refresh tokens are single use. Only the SHA-256 of a token is stored, so a copy of this table signs nobody in.
create table auth.refresh_tokens (
  id bigint generated always as identity primary key,
  token_hash bytea not null unique,
  session_id uuid not null references auth.sessions (id) on delete cascade,
  parent_id bigint references auth.refresh_tokens (id) on delete set null,
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index refresh_tokens_session_id_idx on auth.refresh_tokens (session_id);

-- Password attempts that failed (a row is written before the check and removed if the password was right), keyed by a hash of the email typed (whether or not such an account exists).
create table auth.sign_in_failures (
  id bigint generated always as identity primary key,
  key bytea not null,
  failed_at timestamptz not null default now()
);
create index sign_in_failures_key_idx on auth.sign_in_failures (key, failed_at);

alter table auth.sessions enable row level security;
alter table auth.refresh_tokens enable row level security;
alter table auth.sign_in_failures enable row level security;
create policy sign_in_service on auth.sessions for all to supabase_auth_admin using (true) with check (true);
create policy sign_in_service on auth.refresh_tokens for all to supabase_auth_admin using (true) with check (true);
create policy sign_in_service on auth.sign_in_failures for all to supabase_auth_admin using (true) with check (true);
grant select, insert, delete on auth.sessions to supabase_auth_admin;
grant update (refreshed_at, idle_expires_at, ended_at) on auth.sessions to supabase_auth_admin;
grant select, insert, update, delete on auth.refresh_tokens to supabase_auth_admin;
grant select, insert, delete on auth.sign_in_failures to supabase_auth_admin;

-- Asked by the API at the start of every signed-in request: is this session still good for this user. A session
-- that was signed out, expired, or whose account was banned or deleted stops working at once, not when its access
-- token runs out. Only the API's login may ask.
create or replace function auth.session_active(_session_id uuid, _user_id uuid) returns boolean
language sql stable security definer set search_path = pg_catalog as $$
  select exists (
    select 1
      from auth.sessions s join auth.users u on u.id = s.user_id
     where s.id = _session_id and s.user_id = _user_id
       and s.ended_at is null and now() < s.expires_at and now() < s.idle_expires_at
       and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
  );
$$;
revoke all on function auth.session_active(uuid, uuid) from public;
grant execute on function auth.session_active(uuid, uuid) to authenticator, supabase_auth_admin;
grant usage on schema auth to authenticator;

-- Run by the data API before every request, as the request's role. A signed-in request must carry a live session:
-- so a token is refused there too once its session ends, even if something reaches the data API without passing
-- the bridge. It also gives each role its statement time limit on that path.
-- It judges the role the request is actually running as (the data API has already switched to it), not the one a
-- token claims, so the two can never disagree.
create or replace function auth.rest_pre_request() returns void
language plpgsql security definer set search_path = pg_catalog as $$
declare
  running_as text := current_setting('role', true);
  claims jsonb;
begin
  begin
    claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
    if running_as = 'authenticated' then
      if coalesce(auth.session_active((claims ->> 'session_id')::uuid, (claims ->> 'sub')::uuid), false) then
        perform set_config('statement_timeout', '8s', true);
        return;
      end if;
      raise sqlstate 'PT403' using message = 'Session not found', detail = 'session_not_found';
    elsif running_as = 'anon' and claims ->> 'sub' is null then
      perform set_config('statement_timeout', '3s', true);
      return;
    end if;
  exception
    -- claims that are not JSON, or ids that are not uuids
    when invalid_text_representation then null;
  end;
  -- any other role, an anonymous request that names a user, or claims that could not be read
  raise sqlstate 'PT401' using message = 'Invalid or expired token', detail = 'bad_jwt';
end $$;
revoke all on function auth.rest_pre_request() from public;
grant execute on function auth.rest_pre_request() to anon, authenticated;
