-- TOTP enrolment and verification for the Rust auth service.
--
-- Only security-definer functions are granted to supabase_auth_admin. In particular it still cannot
-- select auth.mfa_factors.secret directly, and browser roles receive no privileges on these tables.
-- Every mutation binds the caller-supplied user/session ids to a live auth.sessions row. The API takes
-- those ids only from its verified JWT; no request body can choose another account.

alter table auth.sessions
  add column factor_id uuid references auth.mfa_factors (id) on delete set null,
  add column amr jsonb not null default '[]'::jsonb
    check (jsonb_typeof(amr) = 'array');
create index sessions_factor_id_idx on auth.sessions (factor_id);

-- A challenge is usable only by the same user, session and factor that created it. used_at is retained
-- until housekeeping so a replay is distinguishable from a wrong code and cannot upgrade a session twice.
create table auth.mfa_challenges (
  id uuid primary key,
  factor_id uuid not null references auth.mfa_factors (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  session_id uuid not null references auth.sessions (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index mfa_challenges_factor_idx on auth.mfa_challenges (factor_id, created_at);
create index mfa_challenges_expiry_idx on auth.mfa_challenges (expires_at);
alter table auth.mfa_challenges enable row level security;

-- Failed codes are counted per factor, not per challenge: making a fresh challenge must not reset the
-- lockout. No code or secret is stored here.
create table auth.mfa_failures (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  factor_id uuid not null references auth.mfa_factors (id) on delete cascade,
  challenge_id uuid not null references auth.mfa_challenges (id) on delete cascade,
  failed_at timestamptz not null default now()
);
create index mfa_failures_factor_idx on auth.mfa_failures (factor_id, failed_at);
alter table auth.mfa_failures enable row level security;

-- User.factors, as auth-js expects it. Only public metadata crosses this boundary, never secret/phone.
create or replace function auth.mfa_factors_json(_user_id uuid, _session_id uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
begin
  if not auth.session_active(_session_id, _user_id) then
    return null;
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', f.id,
             'friendly_name', f.friendly_name,
             'factor_type', f.factor_type,
             'status', f.status,
             'created_at', f.created_at,
             'updated_at', f.updated_at
           ) order by f.created_at, f.id)
      from auth.mfa_factors f
     where f.user_id = _user_id
  ), '[]'::jsonb);
end $$;

create or replace function auth.mfa_enroll(
  _user_id uuid, _session_id uuid, _factor_id uuid, _friendly_name text, _secret text
) returns text language plpgsql security definer set search_path = pg_catalog as $$
begin
  -- Account first, then session: the same lock order as password change and sign-out.
  perform 1 from auth.users u where u.id = _user_id for no key update;
  if not found then return 'session_ended'; end if;
  perform 1 from auth.sessions s
   where s.id = _session_id and s.user_id = _user_id for update;
  if not found or not auth.session_active(_session_id, _user_id) then
    return 'session_ended';
  end if;
  if _friendly_name is not null and exists (
    select 1 from auth.mfa_factors f
     where f.user_id = _user_id and lower(f.friendly_name) = lower(_friendly_name)
  ) then
    return 'name_conflict';
  end if;
  insert into auth.mfa_factors (
    id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret
  ) values (
    _factor_id, _user_id, _friendly_name, 'totp', 'unverified', now(), now(), _secret
  );
  return 'ok';
end $$;

create or replace function auth.mfa_challenge(
  _user_id uuid, _session_id uuid, _factor_id uuid, _challenge_id uuid,
  _lifetime interval, _max_challenges integer
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_expires timestamptz;
begin
  perform 1 from auth.users u where u.id = _user_id for no key update;
  if not found then return jsonb_build_object('status', 'session_ended'); end if;
  perform 1 from auth.sessions s
   where s.id = _session_id and s.user_id = _user_id for update;
  if not found or not auth.session_active(_session_id, _user_id) then
    return jsonb_build_object('status', 'session_ended');
  end if;
  perform 1 from auth.mfa_factors f
   where f.id = _factor_id and f.user_id = _user_id and f.factor_type = 'totp' for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if (select count(*) from auth.mfa_challenges c
       where c.factor_id = _factor_id and c.created_at > now() - interval '15 minutes') >= _max_challenges then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  v_expires := now() + _lifetime;
  insert into auth.mfa_challenges (id, factor_id, user_id, session_id, expires_at)
  values (_challenge_id, _factor_id, _user_id, _session_id, v_expires);
  update auth.mfa_factors f set last_challenged_at = now(), updated_at = now() where f.id = _factor_id;
  return jsonb_build_object(
    'status', 'ok', 'id', _challenge_id,
    'expires_at', floor(extract(epoch from v_expires))::bigint
  );
end $$;

-- First half of verification: lock the challenge and return its factor secret only inside this
-- transaction. The caller checks the TOTP and immediately calls mfa_finish_verification on the same
-- transaction. A refused attempt returns no secret.
create or replace function auth.mfa_begin_verification(
  _user_id uuid, _session_id uuid, _factor_id uuid, _challenge_id uuid,
  _max_failures integer, _window interval
) returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_secret text;
  v_used timestamptz;
  v_expires timestamptz;
begin
  perform 1 from auth.users u where u.id = _user_id for no key update;
  if not found then return jsonb_build_object('status', 'session_ended'); end if;
  perform 1 from auth.sessions s
   where s.id = _session_id and s.user_id = _user_id for update;
  if not found or not auth.session_active(_session_id, _user_id) then
    return jsonb_build_object('status', 'session_ended');
  end if;
  select f.secret into v_secret from auth.mfa_factors f
   where f.id = _factor_id and f.user_id = _user_id and f.factor_type = 'totp'
   for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  select c.used_at, c.expires_at into v_used, v_expires from auth.mfa_challenges c
   where c.id = _challenge_id and c.factor_id = _factor_id
     and c.user_id = _user_id and c.session_id = _session_id
   for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if v_used is not null then return jsonb_build_object('status', 'replayed'); end if;
  if v_expires <= now() then return jsonb_build_object('status', 'expired'); end if;
  if (select count(*) from auth.mfa_failures f
       where f.factor_id = _factor_id and f.user_id = _user_id
         and f.failed_at > now() - _window) >= _max_failures then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  return jsonb_build_object('status', 'ok', 'secret', v_secret);
end $$;

create or replace function auth.mfa_finish_verification(
  _user_id uuid, _session_id uuid, _factor_id uuid, _challenge_id uuid,
  _matched boolean, _amr_entry jsonb
) returns text language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not _matched then
    insert into auth.mfa_failures (user_id, factor_id, challenge_id)
    values (_user_id, _factor_id, _challenge_id);
    return 'invalid';
  end if;

  update auth.mfa_challenges c set used_at = now()
   where c.id = _challenge_id and c.factor_id = _factor_id
     and c.user_id = _user_id and c.session_id = _session_id
     and c.used_at is null and c.expires_at > now();
  if not found then return 'invalid'; end if;

  update auth.mfa_factors f
     set status = 'verified', updated_at = now()
   where f.id = _factor_id and f.user_id = _user_id and f.factor_type = 'totp';
  if not found then return 'invalid'; end if;

  -- The existing session is upgraded, not replaced. AMR is append-only here: password/recovery and
  -- every later proof remain visible, and refresh uses this stored array rather than inventing one.
  update auth.sessions s
     set aal = 'aal2', factor_id = _factor_id, amr = s.amr || _amr_entry
   where s.id = _session_id and s.user_id = _user_id and s.ended_at is null;
  if not found then return 'invalid'; end if;

  -- Supabase removes abandoned unverified enrolments after a successful proof of the same type.
  delete from auth.mfa_factors f
   where f.user_id = _user_id and f.factor_type = 'totp'
     and f.status = 'unverified' and f.id <> _factor_id;

  -- Other password-only sessions end. Other sessions already at AAL2 are independent and remain.
  with ended as (
    update auth.sessions s set ended_at = now()
     where s.user_id = _user_id and s.id <> _session_id
       and s.ended_at is null and s.aal = 'aal1'
    returning s.id
  )
  delete from auth.refresh_tokens r using ended where r.session_id = ended.id;

  -- Rotate this session's refresh credential as part of the same transaction. The API inserts the
  -- successor before committing. Therefore an AAL1 refresh token can never mint the AAL2 session.
  delete from auth.refresh_tokens r where r.session_id = _session_id;
  return 'verified';
end $$;

create or replace function auth.mfa_unenroll(
  _user_id uuid, _session_id uuid, _factor_id uuid
) returns text language plpgsql security definer set search_path = pg_catalog as $$
declare
  v_aal text;
  v_status auth.factor_status;
begin
  perform 1 from auth.users u where u.id = _user_id for no key update;
  if not found then return 'session_ended'; end if;
  select s.aal into v_aal from auth.sessions s
   where s.id = _session_id and s.user_id = _user_id for update;
  if not found or not auth.session_active(_session_id, _user_id) then
    return 'session_ended';
  end if;
  select f.status into v_status from auth.mfa_factors f
   where f.id = _factor_id and f.user_id = _user_id and f.factor_type = 'totp'
   for update;
  if not found then return 'not_found'; end if;
  if v_status = 'verified' and v_aal <> 'aal2' then
    return 'aal2_required';
  end if;

  -- Match Supabase: sessions associated with the removed factor are DOWNGRADED, not revoked. Other
  -- sessions (including AAL2 sessions that proved a different factor) are untouched. Removing the
  -- final factor therefore does not, by itself, sign every device out.
  if v_status = 'verified' then
    update auth.sessions s
       set aal = 'aal1',
           factor_id = null,
           amr = coalesce((
             select jsonb_agg(entry.value)
               from jsonb_array_elements(s.amr) as entry(value)
              where entry.value ->> 'method' <> 'totp'
           ), '[]'::jsonb)
     where s.user_id = _user_id and s.factor_id = _factor_id;
  end if;
  delete from auth.mfa_factors f where f.id = _factor_id and f.user_id = _user_id;
  return 'ok';
end $$;

create or replace function auth.mfa_housekeeping()
returns void language sql volatile security definer set search_path = pg_catalog as $$
  delete from auth.mfa_failures where failed_at < now() - interval '25 hours';
  delete from auth.mfa_challenges where expires_at < now() - interval '1 day';
$$;

revoke all on function auth.mfa_factors_json(uuid, uuid) from public;
revoke all on function auth.mfa_enroll(uuid, uuid, uuid, text, text) from public;
revoke all on function auth.mfa_challenge(uuid, uuid, uuid, uuid, interval, integer) from public;
revoke all on function auth.mfa_begin_verification(uuid, uuid, uuid, uuid, integer, interval) from public;
revoke all on function auth.mfa_finish_verification(uuid, uuid, uuid, uuid, boolean, jsonb) from public;
revoke all on function auth.mfa_unenroll(uuid, uuid, uuid) from public;
revoke all on function auth.mfa_housekeeping() from public;
grant execute on function auth.mfa_factors_json(uuid, uuid) to supabase_auth_admin;
grant execute on function auth.mfa_enroll(uuid, uuid, uuid, text, text) to supabase_auth_admin;
grant execute on function auth.mfa_challenge(uuid, uuid, uuid, uuid, interval, integer) to supabase_auth_admin;
grant execute on function auth.mfa_begin_verification(uuid, uuid, uuid, uuid, integer, interval) to supabase_auth_admin;
grant execute on function auth.mfa_finish_verification(uuid, uuid, uuid, uuid, boolean, jsonb) to supabase_auth_admin;
grant execute on function auth.mfa_unenroll(uuid, uuid, uuid) to supabase_auth_admin;
grant execute on function auth.mfa_housekeeping() to supabase_auth_admin;
