-- PRTCAS support operators by sign-up: Protector & Care Advocacy Services signs up, gives its ABN, and the
-- support login joins the existing PRTCAS (platform) organisation instead of creating a second one.
--
-- An ABN is public (anyone can look it up on the ABN register), so on its own it proves nothing and must
-- never hand out operator access. What proves it is the confirmed email (owner decision 2026-10-29): sign-up
-- makes the person click a link sent to that inbox, and only the addresses listed in
-- platform_operator_emails (support@prtcas.com.au) become operators. So, when onboarding is given the
-- platform organisation's ABN:
--   a listed email, confirmed, with no organisation or role yet → joins PRTCAS as company_admin, which is
--     what is_prtcas_operator() reads: the support inbox, sales enquiries and PRTCAS approvals;
--   another address at the same domain → refused (invite_required): PRTCAS also holds participant data,
--     so other staff are added by the PRTCAS admin from Team with the role they need;
--   any other email, or an unconfirmed one → refused; never a second organisation with PRTCAS's ABN.
-- Any other ABN is not a claim: atomic-onboard creates the new organisation as before and stores the ABN.
-- svc_platform_claim is service-role only (atomic-onboard, after it has verified the caller's JWT).

-- PRTCAS's ABN, as published on its website (Protector & Care Advocacy Services Pty Ltd, ABN 67 679 017 488).
update public.tenants set abn = '67679017488' where is_platform is true and abn is null;

create table if not exists public.platform_operator_emails (
  email text primary key,
  created_at timestamptz not null default now(),
  constraint platform_operator_emails_shape check (email = lower(btrim(email)) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);
alter table public.platform_operator_emails enable row level security;
-- No policies and no client grants: only the claim below reads it.
revoke all on public.platform_operator_emails from anon, authenticated;
insert into public.platform_operator_emails (email) values ('support@prtcas.com.au') on conflict do nothing;

create or replace function public.svc_platform_claim(_uid uuid, _abn text, _full_name text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_abn text := regexp_replace(coalesce(_abn, ''), '[^0-9]', '', 'g');
  v_plat public.tenants;
  v_email text;
  v_confirmed timestamptz;
  v_tenant uuid;
  v_op uuid;
begin
  select * into v_plat from public.tenants where is_platform is true limit 1;
  if v_plat.id is null or v_plat.abn is null or length(v_abn) <> 11 or v_abn <> v_plat.abn then
    return jsonb_build_object('claim', 'not_platform');
  end if;

  select lower(btrim(u.email)), u.email_confirmed_at into v_email, v_confirmed from auth.users u where u.id = _uid;
  if v_email is null then raise exception 'not_found' using errcode = '42704'; end if;
  if v_confirmed is null then
    return jsonb_build_object('claim', 'refused', 'reason', 'email_not_confirmed');
  end if;
  if not exists (select 1 from public.platform_operator_emails e where split_part(e.email, '@', 2) = split_part(v_email, '@', 2)) then
    return jsonb_build_object('claim', 'refused', 'reason', 'not_prtcas_email');
  end if;
  if not exists (select 1 from public.platform_operator_emails e where e.email = v_email) then
    return jsonb_build_object('claim', 'refused', 'reason', 'invite_required');
  end if;
  -- The same guard as atomic-onboard: a login that already belongs somewhere (an organisation, any role,
  -- a business entity) is never re-homed by a claim.
  select p.tenant_id into v_tenant from public.profiles p where p.id = _uid;
  if v_tenant is not null
     or exists (select 1 from public.user_roles where user_id = _uid)
     or exists (select 1 from public.business_entity_members where user_id = _uid) then
    return jsonb_build_object('claim', 'refused', 'reason', 'already_member');
  end if;

  insert into public.profiles (id, tenant_id, full_name)
  values (_uid, v_plat.id, nullif(btrim(coalesce(_full_name, '')), ''))
  on conflict (id) do update
    set tenant_id = excluded.tenant_id,
        full_name = coalesce(excluded.full_name, public.profiles.full_name);
  insert into public.user_roles (user_id, role) values (_uid, 'company_admin');

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_plat.id, _uid, 'platform_operator_claimed', 'tenants', v_plat.id,
          jsonb_build_object('email', v_email, 'abn', v_abn, 'role', 'company_admin'));
  for v_op in select u from public._prtcas_operator_ids() u where u <> _uid loop
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (v_plat.id, v_op, 'New PRTCAS support operator', v_email || ' joined Protector & Care Advocacy Services as an admin.', 'info', '/admin/access');
  end loop;

  return jsonb_build_object('claim', 'joined', 'tenant_id', v_plat.id, 'tenant_name', v_plat.name, 'role', 'company_admin');
end;
$$;
revoke all on function public.svc_platform_claim(uuid, text, text) from public, anon, authenticated;
grant execute on function public.svc_platform_claim(uuid, text, text) to service_role;

select public._attach_auditor_write_block();
