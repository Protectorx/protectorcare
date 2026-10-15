-- MFA is the user's explicit choice (owner decisions, 1 Oct 2026, PR #47).
--
-- Until now the app challenged every sign-in that had a verified TOTP factor (Supabase reports
-- nextLevel = 'aal2' as soon as one exists). People who were FORCED to enrol earlier — every
-- company_admin who signed an organisation up, and platform admins — would therefore keep being
-- challenged although they never chose MFA. So the choice is now recorded explicitly:
--
--   user_mfa_settings (user_id pk, enabled, enabled_at, disabled_at, source)
--
--   * The sign-in step-up (AAL2 challenge) happens only when enabled = true (and a verified factor
--     exists), OR the organisation's policy (tenants.mfa_policy) covers the user. The org policy
--     applies regardless of the opt-in.
--   * A verified factor with NO row (or enabled = false) is "an authenticator is set up but MFA is
--     off": no challenge. Nothing is backfilled — every existing factor starts as "off".
--   * Platform admins are no longer forced (src/lib/mfa.ts MFA_REQUIRED_ROLES = []). There was no
--     database-side platform_admin forcing to remove; the AAL2 checks that remain protect specific
--     sensitive actions (payment release / approval, turning the dual-factor safeguard off, changing
--     the organisation MFA policy, and turning your own MFA on/off below).
--
-- Writes go only through set_my_mfa_enabled(), which needs an AAL2 session (a code entered just now):
-- turning MFA on proves the authenticator works; turning it off proves it is really you. The user can
-- read only their own row. my_mfa_status() is the server's view of the same rule, used by the app.

create table if not exists public.user_mfa_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  enabled_at timestamptz,
  disabled_at timestamptz,
  source text not null default 'settings_card',
  updated_at timestamptz not null default now(),
  constraint user_mfa_settings_source_chk check (source in ('settings_card', 'support'))
);
comment on table public.user_mfa_settings is
  'Per-user MFA opt-in. enabled = the user chose MFA (Settings → Security): their sign-ins are challenged for a code. No row = MFA off, even if an authenticator is enrolled. Written only via set_my_mfa_enabled().';

alter table public.user_mfa_settings enable row level security;
revoke all on public.user_mfa_settings from anon, authenticated;
grant select on public.user_mfa_settings to authenticated;
drop policy if exists user_mfa_settings_own_read on public.user_mfa_settings;
create policy user_mfa_settings_own_read on public.user_mfa_settings
  for select to authenticated using (user_id = auth.uid());

-- Does the organisation's MFA policy cover this user? Mirrors tenantPolicyCovers() in src/lib/mfa.ts:
-- 'admins' → company admins; 'everyone' → every staff role. Auditors / portal roles never.
create or replace function public._mfa_org_requires(_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce((
    select case t.mfa_policy
             when 'admins' then exists (select 1 from public.user_roles r where r.user_id = _uid and r.role = 'company_admin'::app_role)
             when 'everyone' then exists (select 1 from public.user_roles r where r.user_id = _uid
                                           and r.role in ('company_admin'::app_role, 'manager'::app_role, 'employee'::app_role, 'viewer'::app_role))
             else false
           end
      from public.tenants t
     where t.id = public.get_user_tenant_id(_uid)), false);
$$;
revoke all on function public._mfa_org_requires(uuid) from public, anon, authenticated;

create or replace function public._mfa_has_verified_factor(_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from auth.mfa_factors f where f.user_id = _uid and f.status = 'verified');
$$;
revoke all on function public._mfa_has_verified_factor(uuid) from public, anon, authenticated;

-- The caller's MFA state and whether THIS session must step up. The app gate (ProtectedRoute /
-- PortalMfaGate) reads this; it never returns anyone else's state.
create or replace function public.my_mfa_status()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_enabled boolean;
  v_enabled_at timestamptz;
  v_factor boolean;
  v_org boolean;
  v_policy text;
  v_aal text := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'aal', '');
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  select s.enabled, s.enabled_at into v_enabled, v_enabled_at from public.user_mfa_settings s where s.user_id = v_uid;
  v_enabled := coalesce(v_enabled, false);
  v_factor := public._mfa_has_verified_factor(v_uid);
  v_org := public._mfa_org_requires(v_uid);
  select t.mfa_policy into v_policy from public.tenants t where t.id = public.get_user_tenant_id(v_uid);
  return jsonb_build_object(
    'enabled', v_enabled,
    'enabled_at', v_enabled_at,
    'has_verified_factor', v_factor,
    'org_policy', coalesce(v_policy, 'off'),
    'org_requires', v_org,
    'session_aal', nullif(v_aal, ''),
    -- Org policy: always (enrol if no factor, else enter a code). Own choice: only with a factor.
    'step_up_required', v_aal <> 'aal2' and (v_org or (v_enabled and v_factor))
  );
end;
$$;
revoke all on function public.my_mfa_status() from public, anon;
grant execute on function public.my_mfa_status() to authenticated;

create or replace function public.set_my_mfa_enabled(_enabled boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_old boolean;
  v_tenant uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '42501'; end if;
  if _enabled is null then raise exception 'invalid' using errcode = '22023'; end if;
  -- Both directions need a code entered on this session: on = the authenticator works, off = it's you.
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if _enabled and not public._mfa_has_verified_factor(v_uid) then
    raise exception 'no_verified_factor' using errcode = '22023';
  end if;
  if not _enabled and public._mfa_org_requires(v_uid) then
    raise exception 'mfa_required_by_organisation' using errcode = '42501';
  end if;

  select s.enabled into v_old from public.user_mfa_settings s where s.user_id = v_uid for update;
  v_old := coalesce(v_old, false);   -- no row = off
  insert into public.user_mfa_settings as s (user_id, enabled, enabled_at, disabled_at, source, updated_at)
  values (v_uid, _enabled, case when _enabled then now() end, case when not _enabled then now() end, 'settings_card', now())
  on conflict (user_id) do update
    set enabled = excluded.enabled,
        enabled_at = case when excluded.enabled and not s.enabled then now() else s.enabled_at end,
        disabled_at = case when not excluded.enabled and s.enabled then now() else s.disabled_at end,
        source = 'settings_card',
        updated_at = now();

  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is not null and v_old is distinct from _enabled then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (v_tenant, v_uid, case when _enabled then 'user_mfa_enabled' else 'user_mfa_disabled' end, 'user', v_uid,
            jsonb_build_object('enabled', v_old), jsonb_build_object('enabled', _enabled));
  end if;

  return jsonb_build_object('enabled', _enabled, 'changed', v_old is distinct from _enabled);
end;
$$;
revoke all on function public.set_my_mfa_enabled(boolean) from public, anon;
grant execute on function public.set_my_mfa_enabled(boolean) to authenticated;

select public._attach_auditor_write_block();
