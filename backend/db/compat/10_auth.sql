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
-- session tables below. It has no insert, delete or password privilege on accounts, and cannot write an emailed
-- link directly: an account is created, a link issued or spent, and a password set only through the functions at
-- the end of this file, each of which does one of those things under its own conditions. It does not bypass
-- row-level security.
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

-- ---- accounts: sign-up, email confirmation, password reset ---------------------------------------------------------
-- A link sent by email, good once: it confirms a new account ('signup') or lets its holder set a new password
-- ('recovery'). Only the SHA-256 of the token in the link is stored.
-- A sign-up link carries what was typed with that sign-up: the password (as a hash) and the name, company and
-- terms acceptance. It also carries the hash of a value left in the browser that signed up. The password takes
-- effect only when the link is used in that same browser. Used anywhere else, the link still confirms the
-- address, but the account is left with no password and none of what was typed, and its holder is asked to
-- choose a password. So nothing typed by someone who cannot read the inbox stays on the account, whichever email
-- is used.
-- A recovery link carries the challenge its requesting browser made (PKCE). Using the link produces a short-lived
-- 'code', and only the browser holding the matching verifier can turn that code into a session.
create table auth.one_time_tokens (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  purpose text not null check (purpose in ('signup', 'recovery', 'code')),
  token_hash bytea not null unique check (octet_length(token_hash) = 32),
  pending_password_hash text,
  pending_meta jsonb,
  browser_hash bytea check (browser_hash is null or octet_length(browser_hash) = 32),
  code_challenge text check (code_challenge is null or code_challenge ~ '^[A-Za-z0-9_-]{43}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  check (purpose = 'signup' or (pending_password_hash is null and pending_meta is null and browser_hash is null)),
  check ((purpose = 'signup') = (code_challenge is null))
);
create index one_time_tokens_user_idx on auth.one_time_tokens (user_id, purpose);
alter table auth.one_time_tokens enable row level security;
create policy sign_in_service on auth.one_time_tokens for all to supabase_auth_admin using (true) with check (true);
-- it reads and clears links; one is written only by auth.issue_one_time_token and spent only by
-- auth.redeem_one_time_token and auth.exchange_code
grant select, delete on auth.one_time_tokens to supabase_auth_admin;

-- The shape of an address this service will create an account for or write to: a narrow, plain form, so that
-- nothing in an address can be read as a second recipient or a display name by whatever sends the email.
create or replace function auth.plain_email(_email text) returns boolean
language sql immutable set search_path = pg_catalog as $$
  select _email is not null and length(_email) <= 255
     and _email ~ '^[a-z0-9._%+''-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$'
$$;

create or replace function auth.bcrypt_hash(_hash text) returns boolean
language sql immutable set search_path = pg_catalog as $$
  select _hash is not null and _hash ~ '^\$2[aby]\$[0-9]{2}\$[./A-Za-z0-9]{53}$'
$$;

-- A new, unconfirmed account for an address that has none. For an address that already has one, nothing changes
-- and the answer says which kind: 'confirmed', 'pending' (never confirmed) or 'blocked' (banned or deleted).
create or replace function auth.register_account(_email text, _password_hash text, _meta jsonb)
returns table (account_id uuid, state text)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_id uuid;
  v_confirmed timestamptz;
  v_blocked boolean;
begin
  if not auth.plain_email(_email) then
    raise exception 'register_account: not an email address' using errcode = '22023';
  end if;
  if not auth.bcrypt_hash(_password_hash) then
    raise exception 'register_account: not a password hash' using errcode = '22023';
  end if;
  if _meta is not null and jsonb_typeof(_meta) <> 'object' then
    raise exception 'register_account: metadata must be an object' using errcode = '22023';
  end if;
  -- two sign-ups for one address are decided one after the other
  perform pg_advisory_xact_lock(hashtextextended('auth.register_account|' || _email, 0));
  select u.id, u.email_confirmed_at, (u.deleted_at is not null or coalesce(u.banned_until > now(), false))
    into v_id, v_confirmed, v_blocked
    from auth.users u
   where lower(u.email) = _email and u.is_sso_user = false
   order by u.created_at
   limit 1;
  if v_id is not null then
    return query select v_id,
      case when v_blocked then 'blocked' when v_confirmed is not null then 'confirmed' else 'pending' end;
    return;
  end if;
  v_id := gen_random_uuid();
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, raw_app_meta_data,
                          raw_user_meta_data, created_at, updated_at, confirmation_sent_at)
  values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', _email, _password_hash,
          '{"provider": "email", "providers": ["email"]}', coalesce(_meta, '{}'), now(), now(), now());
  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  values (v_id::text, v_id, jsonb_build_object('sub', v_id::text, 'email', _email), 'email', now(), now());
  return query select v_id, 'created'::text;
end $$;

-- Write a link for an account that is neither banned nor deleted. A sign-up link must carry its password hash
-- and may only be written for an account nobody has confirmed. A recovery link must carry the requesting
-- browser's challenge. A link lasts at most a day. (A 'code' is never written here: only by using a recovery
-- link.)
create or replace function auth.issue_one_time_token(
  _user_id uuid, _purpose text, _token_hash bytea, _lifetime interval,
  _pending_password_hash text, _pending_meta jsonb, _browser_hash bytea, _code_challenge text
) returns void
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if _lifetime is null or _lifetime <= interval '0' or _lifetime > interval '1 day' then
    raise exception 'issue_one_time_token: lifetime out of range' using errcode = '22023';
  end if;
  if _purpose = 'signup' then
    if not auth.bcrypt_hash(_pending_password_hash) then
      raise exception 'issue_one_time_token: a sign-up link carries a password hash' using errcode = '22023';
    end if;
    if _pending_meta is not null and jsonb_typeof(_pending_meta) <> 'object' then
      raise exception 'issue_one_time_token: metadata must be an object' using errcode = '22023';
    end if;
    if _code_challenge is not null then
      raise exception 'issue_one_time_token: a sign-up link carries no challenge' using errcode = '22023';
    end if;
  elsif _purpose = 'recovery' then
    if _pending_password_hash is not null or _pending_meta is not null or _browser_hash is not null then
      raise exception 'issue_one_time_token: a recovery link carries no sign-up data' using errcode = '22023';
    end if;
    if _code_challenge is null then
      raise exception 'issue_one_time_token: a recovery link carries a challenge' using errcode = '22023';
    end if;
  else
    raise exception 'issue_one_time_token: unknown purpose' using errcode = '22023';
  end if;
  perform 1 from auth.users u
    where u.id = _user_id and u.deleted_at is null and u.is_sso_user = false
      and not coalesce(u.banned_until > now(), false)
      and (_purpose <> 'signup' or u.email_confirmed_at is null);
  if not found then
    raise exception 'issue_one_time_token: no such account for this kind of link' using errcode = '22023';
  end if;
  insert into auth.one_time_tokens (user_id, purpose, token_hash, pending_password_hash, pending_meta,
                                    browser_hash, code_challenge, expires_at)
  values (_user_id, _purpose, _token_hash, _pending_password_hash, _pending_meta, _browser_hash,
          _code_challenge, now() + _lifetime);
end $$;

-- Spend a link ('signup' or 'recovery'). No row comes back when the link is unknown, used, expired, of the other
-- kind, or its account is banned, deleted or (for a sign-up link) already confirmed. Otherwise: the account, and
-- whether it now has a password. Nobody is signed in by this.
-- A sign-up link confirms the address. What was typed with it (password, name, company, terms) is put in place
-- only when _browser_hash matches the one stored with the link; otherwise the account is left with no password
-- and none of what anyone typed.
-- A recovery link also confirms the address (using it proves the inbox is theirs); if the account had never been
-- confirmed, its password and what was typed at sign-up are removed. It then leaves a 'code' (_code_hash, good
-- for five minutes) that only the browser which asked for the reset can exchange for a session.
-- Either way every other outstanding link for the account stops working.
-- The account row is locked before the link is touched, the same order as auth.set_password, so two links for
-- one account, or a link and a password change, are decided one after the other.
create or replace function auth.redeem_one_time_token(
  _token_hash bytea, _purpose text, _browser_hash bytea, _code_hash bytea
) returns table (account_id uuid, has_password boolean)
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_user uuid;
  v_pending text;
  v_meta jsonb;
  v_browser bytea;
  v_challenge text;
  v_same_browser boolean;
  v_was_confirmed boolean;
  v_has_password boolean;
begin
  if _purpose is null or _purpose not in ('signup', 'recovery') or (_purpose = 'recovery' and _code_hash is null) then
    return;
  end if;
  select t.user_id into v_user from auth.one_time_tokens t
   where t.token_hash = _token_hash and t.purpose = _purpose and t.used_at is null and t.expires_at > now();
  if v_user is null then
    return;
  end if;
  select u.email_confirmed_at is not null into v_was_confirmed from auth.users u
    where u.id = v_user and u.deleted_at is null and not coalesce(u.banned_until > now(), false)
      for no key update;
  if not found then
    return;
  end if;
  update auth.one_time_tokens t set used_at = now()
   where t.token_hash = _token_hash and t.purpose = _purpose and t.used_at is null and t.expires_at > now()
   returning t.pending_password_hash, t.pending_meta, t.browser_hash, t.code_challenge
        into v_pending, v_meta, v_browser, v_challenge;
  if not found then
    return;
  end if;
  if _purpose = 'signup' then
    if v_was_confirmed then
      return;
    end if;
    v_same_browser := v_browser is not null and _browser_hash is not null and v_browser = _browser_hash;
  else
    v_same_browser := false;
  end if;
  if not v_was_confirmed then
    update auth.users u
       set email_confirmed_at = now(),
           encrypted_password = case when v_same_browser then v_pending else null end,
           raw_user_meta_data = case when v_same_browser then coalesce(v_meta, '{}') else '{}' end,
           updated_at = now()
     where u.id = v_user;
    update public.profiles p
       set full_name = case when v_same_browser then v_meta ->> 'full_name' else null end
     where p.id = v_user;
  end if;
  select u.encrypted_password is not null into v_has_password from auth.users u where u.id = v_user;
  delete from auth.one_time_tokens t where t.user_id = v_user and t.token_hash <> _token_hash;
  if _purpose = 'recovery' then
    insert into auth.one_time_tokens (user_id, purpose, token_hash, code_challenge, expires_at)
    values (v_user, 'code', _code_hash, v_challenge, now() + interval '5 minutes');
  end if;
  return query select v_user, v_has_password;
end $$;

-- Exchange the code a recovery link left for the right to open a session. Returns the account, or null when the
-- code is unknown, used or expired, the account is banned or deleted, or _verifier is not the one whose
-- challenge the requesting browser sent with the reset request. A code is spent by any attempt, right or wrong.
create or replace function auth.exchange_code(_code_hash bytea, _verifier text) returns uuid
language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_user uuid;
  v_challenge text;
begin
  select t.user_id into v_user from auth.one_time_tokens t
   where t.token_hash = _code_hash and t.purpose = 'code' and t.used_at is null and t.expires_at > now();
  if v_user is null then
    return null;
  end if;
  perform 1 from auth.users u
    where u.id = v_user and u.deleted_at is null and not coalesce(u.banned_until > now(), false)
      for no key update;
  if not found then
    return null;
  end if;
  update auth.one_time_tokens t set used_at = now()
   where t.token_hash = _code_hash and t.purpose = 'code' and t.used_at is null and t.expires_at > now()
   returning t.code_challenge into v_challenge;
  if not found or _verifier is null or length(_verifier) not between 43 and 128
     or v_challenge is distinct from
        rtrim(translate(encode(sha256(convert_to(_verifier, 'UTF8')), 'base64'), '+/', '-_'), '=') then
    return null;
  end if;
  return v_user;
end $$;

-- A new password for the account that holds this live session. Every other session of the account ends and every
-- outstanding link stops working. Returns false, changing nothing, when the session is not live for that account.
create or replace function auth.set_password(_user_id uuid, _session_id uuid, _password_hash text) returns boolean
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not auth.bcrypt_hash(_password_hash) then
    raise exception 'set_password: not a password hash' using errcode = '22023';
  end if;
  -- the account row first: sign-in, sign-out, a link and a password change are decided one after the other
  perform 1 from auth.users u where u.id = _user_id for no key update;
  if not found or not coalesce(auth.session_active(_session_id, _user_id), false) then
    return false;
  end if;
  update auth.users u set encrypted_password = _password_hash, updated_at = now() where u.id = _user_id;
  with ended as (
    update auth.sessions s set ended_at = now()
     where s.user_id = _user_id and s.id <> _session_id and s.ended_at is null
     returning s.id
  )
  delete from auth.refresh_tokens r using ended where r.session_id = ended.id;
  delete from auth.one_time_tokens t where t.user_id = _user_id;
  return true;
end $$;

revoke all on function auth.plain_email(text) from public;
revoke all on function auth.bcrypt_hash(text) from public;
revoke all on function auth.register_account(text, text, jsonb) from public;
revoke all on function auth.issue_one_time_token(uuid, text, bytea, interval, text, jsonb, bytea, text) from public;
revoke all on function auth.redeem_one_time_token(bytea, text, bytea, bytea) from public;
revoke all on function auth.exchange_code(bytea, text) from public;
revoke all on function auth.set_password(uuid, uuid, text) from public;
grant execute on function auth.plain_email(text) to supabase_auth_admin;
grant execute on function auth.register_account(text, text, jsonb) to supabase_auth_admin;
grant execute on function auth.issue_one_time_token(uuid, text, bytea, interval, text, jsonb, bytea, text) to supabase_auth_admin;
grant execute on function auth.redeem_one_time_token(bytea, text, bytea, bytea) to supabase_auth_admin;
grant execute on function auth.exchange_code(bytea, text) to supabase_auth_admin;
grant execute on function auth.set_password(uuid, uuid, text) to supabase_auth_admin;
