-- WORKER APP to the Worker design, part A2: invitation, onboarding and sign-in.
--
-- * worker_mobile_invite_preview: what the "You're invited" screen shows for a valid invite link —
--   the provider (brand only once verified), who invited the worker and when, and the details the
--   onboarding pre-fills. Token-gated like worker_mobile_validate_invite.
-- * Mobile verification codes for onboarding step 1 (hash stored on the invite; the setup edge
--   function texts the code when SMS is configured).
-- * worker_mobile_save_onboarding: "Confirm your details" — name, date of birth, email and mobile,
--   written straight to the worker's record (the same fields a worker edits on the web portal),
--   only during onboarding and audited.
-- * employees.date_of_birth: collected at onboarding (the design's field; needed for super / STP).
-- * worker_mobile_session_from_login: the design's email + password sign-in — a worker with a login
--   gets a phone session, then creates this phone's PIN (worker_mobile_set_pin via the edge function,
--   which hashes it).
-- * Bank / super from onboarding: change requests no longer need a web login (requested_by is null
--   for workers who only use the phone app); managers still approve them.

alter table public.employees add column if not exists date_of_birth date;

alter table public.worker_mobile_invites
  add column if not exists verify_code_hash text,
  add column if not exists verify_code_expires_at timestamptz,
  add column if not exists verify_code_attempts integer not null default 0,
  add column if not exists mobile_verified_at timestamptz;

alter table public.profile_change_requests alter column requested_by drop not null;

-- ── invite preview ───────────────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_invite_preview(_token text)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare i record; e record; v_name text; v_logo text; v_color text; v_verified boolean; v_inviter text; v_role text; v_phone text;
begin
  select * into i from public.worker_mobile_invites
   where invite_token = _token and used_at is null and expires_at > now() limit 1;
  if i.id is null then raise exception 'invalid_or_expired'; end if;
  select * into e from public.employees where id = i.employee_id;
  select coalesce(nullif(btrim(t.name), ''), 'ProtectorCare') into v_name from public.tenants t where t.id = i.tenant_id;
  select nullif(btrim(logo_url), ''), nullif(btrim(brand_color), '') into v_logo, v_color
    from public.invoice_settings where tenant_id = i.tenant_id;
  v_verified := exists (select 1 from public.tenant_registrations r
                         where r.tenant_id = i.tenant_id and r.status = 'registered' and r.verified_at is not null);
  select nullif(btrim(p.full_name), '') into v_inviter from public.profiles p where p.id = i.created_by;
  select case r.role::text
           when 'platform_admin' then 'Platform Admin' when 'company_admin' then 'Provider Admin'
           when 'manager' then 'Provider Manager' when 'coordinator' then 'Coordinator'
           else initcap(replace(r.role::text, '_', ' ')) end
    into v_role from public.user_roles r where r.user_id = i.created_by
   order by case r.role::text when 'company_admin' then 1 when 'manager' then 2 when 'platform_admin' then 3 else 4 end limit 1;
  v_phone := regexp_replace(coalesce(e.phone, ''), '\D', '', 'g');
  return jsonb_build_object(
    'provider_name', case when v_verified then v_name else 'ProtectorCare' end,
    'logo_url', case when v_verified then v_logo end,
    'brand_color', case when v_verified and v_color ~ '^#[0-9a-fA-F]{6}$' then v_color end,
    'first_name', nullif(split_part(btrim(coalesce(e.full_name, '')), ' ', 1), ''),
    'full_name', e.full_name, 'email', e.email, 'date_of_birth', e.date_of_birth,
    'phone_mask', case when length(v_phone) >= 6 then substr(v_phone, 1, 4) || ' ··· ' || right(v_phone, 3) end,
    'has_phone', length(v_phone) >= 8,
    'mobile_verified', i.mobile_verified_at is not null,
    'inviter_name', v_inviter, 'inviter_role', v_role,
    'sent_at', i.created_at, 'expires_at', i.expires_at,
    'needs_payroll', coalesce(nullif(btrim(e.bank_bsb), ''), nullif(btrim(e.bank_account_number_mask), '')) is null
                      or nullif(btrim(e.super_fund_name), '') is null);
end; $$;
revoke all on function public.worker_mobile_invite_preview(text) from public;
grant execute on function public.worker_mobile_invite_preview(text) to anon, authenticated;

-- ── mobile verification code (called by the setup edge function with the service role) ──────────
create or replace function public.worker_mobile_invite_code_issue(_token text, _code_hash text)
returns text language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare i record; v_phone text;
begin
  select * into i from public.worker_mobile_invites
   where invite_token = _token and used_at is null and expires_at > now() limit 1;
  if i.id is null then raise exception 'invalid_or_expired'; end if;
  -- One code a minute at most.
  if i.verify_code_expires_at is not null and i.verify_code_expires_at > now() + interval '9 minutes' then
    raise exception 'code_recently_sent';
  end if;
  select nullif(btrim(phone), '') into v_phone from public.employees where id = i.employee_id;
  if v_phone is null then raise exception 'no_phone'; end if;
  update public.worker_mobile_invites
     set verify_code_hash = _code_hash, verify_code_expires_at = now() + interval '10 minutes', verify_code_attempts = 0
   where id = i.id;
  return v_phone;
end; $$;
revoke all on function public.worker_mobile_invite_code_issue(text, text) from public;
grant execute on function public.worker_mobile_invite_code_issue(text, text) to service_role;

create or replace function public.worker_mobile_invite_code_verify(_token text, _code_hash text)
returns boolean language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare i record;
begin
  select * into i from public.worker_mobile_invites
   where invite_token = _token and used_at is null and expires_at > now() limit 1;
  if i.id is null then raise exception 'invalid_or_expired'; end if;
  if i.verify_code_hash is null or i.verify_code_expires_at < now() then raise exception 'code_expired'; end if;
  if i.verify_code_attempts >= 5 then raise exception 'too_many_attempts'; end if;
  if i.verify_code_hash <> _code_hash then
    update public.worker_mobile_invites set verify_code_attempts = verify_code_attempts + 1 where id = i.id;
    return false;
  end if;
  update public.worker_mobile_invites
     set mobile_verified_at = now(), verify_code_hash = null, verify_code_expires_at = null where id = i.id;
  return true;
end; $$;
revoke all on function public.worker_mobile_invite_code_verify(text, text) from public;
grant execute on function public.worker_mobile_invite_code_verify(text, text) to service_role;

-- ── onboarding step 2: confirm your details ──────────────────────────────────────────────────────
create or replace function public.worker_mobile_save_onboarding(
  _session_token text, _full_name text, _date_of_birth date, _email text, _phone text default null
) returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; e record; v_changes jsonb;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  -- Only straight after accepting an invite; later edits go through Profile.
  if not exists (select 1 from public.worker_mobile_invites
                  where employee_id = _session.employee_id and used_at > now() - interval '1 day') then
    raise exception 'onboarding_closed';
  end if;
  if length(btrim(coalesce(_full_name, ''))) < 2 then raise exception 'invalid_name'; end if;
  if coalesce(_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'invalid_email'; end if;
  if _date_of_birth is not null and (_date_of_birth > current_date - interval '15 years' or _date_of_birth < date '1900-01-01') then
    raise exception 'invalid_dob';
  end if;
  if nullif(btrim(_phone), '') is not null and regexp_replace(_phone, '\D', '', 'g') !~ '^(0|61)?4\d{8}$' then
    raise exception 'invalid_phone';
  end if;
  select * into e from public.employees where id = _session.employee_id;
  if exists (select 1 from public.employees x where lower(x.email) = lower(btrim(_email)) and x.id <> e.id and x.tenant_id = e.tenant_id) then
    raise exception 'email_in_use';
  end if;
  v_changes := jsonb_strip_nulls(jsonb_build_object(
    'full_name', case when btrim(_full_name) is distinct from e.full_name then btrim(_full_name) end,
    'date_of_birth', case when _date_of_birth is distinct from e.date_of_birth then _date_of_birth end,
    'email', case when lower(btrim(_email)) is distinct from lower(e.email) then btrim(_email) end,
    'phone', case when nullif(btrim(_phone), '') is not null and btrim(_phone) is distinct from e.phone then btrim(_phone) end));
  update public.employees
     set full_name = btrim(_full_name), date_of_birth = coalesce(_date_of_birth, date_of_birth), email = btrim(_email),
         phone = coalesce(nullif(btrim(_phone), ''), phone), updated_at = now()
   where id = e.id;
  if v_changes <> '{}'::jsonb then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (_session.tenant_id, e.user_id, 'worker_onboarding_details', 'employee', e.id,
            jsonb_build_object('full_name', e.full_name, 'date_of_birth', e.date_of_birth, 'email', e.email, 'phone', e.phone),
            v_changes || jsonb_build_object('via', 'worker_mobile'));
  end if;
end; $$;
revoke all on function public.worker_mobile_save_onboarding(text, text, date, text, text) from public;
grant execute on function public.worker_mobile_save_onboarding(text, text, date, text, text) to anon, authenticated;

-- ── email + password sign-in → phone session ─────────────────────────────────────────────────────
create or replace function public.worker_mobile_session_from_login(_device_info jsonb default '{}'::jsonb)
returns table(session_token text, employee_id uuid, expires_at timestamptz, has_pin boolean)
language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid; s record;
begin
  if auth.uid() is null then raise exception 'not_signed_in'; end if;
  select e.id into v_emp from public.employees e
   where e.user_id = auth.uid() and coalesce(e.is_active, true)
   order by e.created_at limit 1;
  if v_emp is null then raise exception 'not_a_worker'; end if;
  select t.session_token as tok, t.expires_at as exp into s
    from public.worker_mobile_issue_session(v_emp, coalesce(_device_info, '{}'::jsonb) || jsonb_build_object('via', 'password')) t limit 1;
  return query select s.tok, v_emp, s.exp,
    exists (select 1 from public.worker_mobile_credentials c where c.employee_id = v_emp);
end; $$;
revoke all on function public.worker_mobile_session_from_login(jsonb) from public;
grant execute on function public.worker_mobile_session_from_login(jsonb) to authenticated;

-- PIN for this phone after a password sign-in (hash made by the edge function).
create or replace function public.worker_mobile_set_pin(_session_token text, _pin_hash text)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if coalesce(_pin_hash, '') !~ '^pbkdf2\$' then raise exception 'invalid_hash'; end if;
  insert into public.worker_mobile_credentials (tenant_id, employee_id, pin_hash)
  values (_session.tenant_id, _session.employee_id, _pin_hash)
  on conflict (employee_id) do update
    set pin_hash = excluded.pin_hash, pin_set_at = now(), failed_attempts = 0, locked_until = null, updated_at = now();
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_session.tenant_id, (select user_id from public.employees where id = _session.employee_id),
          'worker_mobile_pin_set', 'employees', _session.employee_id, jsonb_build_object('via', 'password_sign_in'));
end; $$;
revoke all on function public.worker_mobile_set_pin(text, text) from public;
grant execute on function public.worker_mobile_set_pin(text, text) to service_role;

-- ── bank / super change requests without a web login ────────────────────────────────────────────
create or replace function public.worker_mobile_request_profile_change(_session_token text, _section text, _changes jsonb)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_uid uuid; v_allowed text[]; k text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  v_allowed := case _section
    when 'bank' then array['bank_bsb', 'bank_account_number', 'bank_account_name']
    when 'super' then array['super_fund_name', 'super_member_number', 'super_usi']
    else null end;
  if v_allowed is null then raise exception 'invalid_section'; end if;
  if _changes is null or jsonb_typeof(_changes) <> 'object' or _changes = '{}'::jsonb then raise exception 'no_changes'; end if;
  for k in select jsonb_object_keys(_changes) loop
    if not (k = any(v_allowed)) then raise exception 'invalid_field:%', k; end if;
  end loop;
  if _section = 'bank' then
    if coalesce(_changes->>'bank_bsb', '') !~ '^\d{3}-?\d{3}$' then raise exception 'invalid_bsb'; end if;
    if coalesce(_changes->>'bank_account_number', '') !~ '^\d{5,10}$' then raise exception 'invalid_account_number'; end if;
  end if;
  select user_id into v_uid from public.employees where id = _session.employee_id;   -- null for phone-only workers
  -- pcr_notify_admins tells the managers.
  insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
  values (_session.tenant_id, _session.employee_id, v_uid, _section, _changes, 'pending')
  returning id into v_id;
  return v_id;
end; $$;
revoke all on function public.worker_mobile_request_profile_change(text, text, jsonb) from public;
grant execute on function public.worker_mobile_request_profile_change(text, text, jsonb) to anon, authenticated;

-- ── fix: invite-link setup never worked ──────────────────────────────────────────────────────────
-- worker_mobile_complete_setup returned a column named expires_at and also filtered on the invite's
-- unqualified expires_at, so every call failed with "column reference expires_at is ambiguous" —
-- no worker could finish setting up a PIN from an invite link. Same behaviour, columns qualified.
create or replace function public.worker_mobile_complete_setup(_token text, _pin_hash text, _device_info jsonb default null)
returns table(session_token text, employee_id uuid, expires_at timestamptz)
language plpgsql security definer set search_path to 'public' as $$
declare
  _invite record;
  _session_token text;
  _session_token_hash text;
  _expires_at timestamptz := now() + interval '30 days';
begin
  select * into _invite from public.worker_mobile_invites wmi
   where wmi.invite_token = _token and wmi.used_at is null and wmi.expires_at > now()
   limit 1;
  if _invite is null then raise exception 'Invalid or expired invite'; end if;

  update public.worker_mobile_invites wmi
     set used_at = now(), used_ip = nullif(_device_info->>'ip', '')
   where wmi.id = _invite.id;

  insert into public.worker_mobile_credentials as c (tenant_id, employee_id, pin_hash)
  values (_invite.tenant_id, _invite.employee_id, _pin_hash)
  on conflict on constraint worker_mobile_credentials_employee_id_key do update
    set pin_hash = excluded.pin_hash, pin_set_at = now(), failed_attempts = 0, locked_until = null, updated_at = now();

  _session_token := encode(gen_random_bytes(32), 'base64');
  _session_token := replace(replace(replace(_session_token, '+', '-'), '/', '_'), '=', '');
  _session_token_hash := encode(digest(_session_token, 'sha256'), 'hex');

  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, device_info, expires_at)
  values (_invite.tenant_id, _invite.employee_id, _session_token_hash, _device_info, _expires_at);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data, ip_address)
  values (_invite.tenant_id, null, 'worker_mobile_setup_completed', 'employees', _invite.employee_id,
          jsonb_build_object('invite_id', _invite.id), nullif(_device_info->>'ip', ''));

  return query select _session_token, _invite.employee_id, _expires_at;
end; $$;
