-- Staff invitations: an organisation's admin invites someone to join it with a role (board task Q05).
--
-- There was no way to add staff to an organisation. Settings > Team > Invite only showed a toast and sent nothing;
-- a colleague who signed up got the new-workspace wizard and would create a separate organisation. Roles can only
-- be given (grant_user_role) to someone already in the organisation, so nobody new could be brought in.
--
-- Now a company admin (or a platform admin, for their own organisation) creates an invitation for an email and a
-- role: company admin, manager, office viewer or employee. The invitation carries a secret token, shown once as a
-- link the admin shares (no email is sent: there is no email service for it); only its hash is stored. The invitee
-- opens the link, signs up or signs in with that email address, and accepts: they join the organisation with the
-- role, before the new-workspace wizard. An employee's worker record is linked to the login the way it always is,
-- by email at sign-in (link_my_employee_record).
--
-- Accepting requires all of: the token; a signed-in login whose email is confirmed and is the invited address; a
-- login that belongs to no organisation yet and holds no role or business-entity membership (the same rule as
-- atomic-onboard and svc_platform_claim), checked under a lock on the login's profile, which the Rust onboarding
-- (backend/src/functions/onboard.rs) takes too, so that onboarding there, or a second acceptance, running at the same
-- moment cannot both pass (the older atomic-onboard edge function takes no lock; there, a race ends with the login in
-- the organisation it created, never with more in the inviting one); an invitation still pending and not expired (14
-- days); and the admin who made it still a company admin or platform admin of the organisation (an invitation does
-- not outlive its maker's authority). Who may invite follows grant_user_role's rule: a company admin or platform
-- admin, never for platform_admin or auditor. The invitee's view of an invitation names the organisation, role and address only to the invited
-- address.
--
-- The table is reachable only through these functions (row level security on, no policies, no client grants).
-- accept_staff_invitation is added to the reviewed writers of profiles.tenant_id (two_person_identity).

create table if not exists public.tenant_staff_invitations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  email text not null,
  role public.app_role not null,
  token_hash text not null unique,
  invited_by uuid not null,
  status text not null default 'pending',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '14 days'),
  accepted_at timestamptz,
  accepted_by uuid,
  revoked_at timestamptz,
  constraint tenant_staff_invitations_status_check check (status in ('pending', 'accepted', 'revoked', 'expired')),
  constraint tenant_staff_invitations_role_check
    check (role in ('company_admin'::public.app_role, 'manager'::public.app_role, 'viewer'::public.app_role, 'employee'::public.app_role)),
  constraint tenant_staff_invitations_email_lower check (email = lower(btrim(email)))
);
create unique index if not exists tenant_staff_invitations_one_pending
  on public.tenant_staff_invitations (tenant_id, email) where status = 'pending';
alter table public.tenant_staff_invitations enable row level security;
revoke all on public.tenant_staff_invitations from public, anon, authenticated;
comment on table public.tenant_staff_invitations is
  'Invitations to join an organisation with a role (Q05). Reached only through create/list/revoke/get/accept '
  'staff invitation functions; the token itself is never stored, only its sha256.';

-- ---- create (company admin or platform admin) -------------------------------------------------------------------
create or replace function public.create_staff_invitation(_email text, _role text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_email text := lower(btrim(coalesce(_email, '')));
  v_role public.app_role;
  v_token text;
  v_id uuid;
  v_expires timestamptz;
begin
  if v_uid is null or v_tenant is null then
    raise exception 'not_authorised' using errcode = '42501', detail = 'Sign in to invite staff.';
  end if;
  if public._is_auditor_account(v_uid)
     or not (public.has_role(v_uid, 'company_admin'::public.app_role) or public.has_role(v_uid, 'platform_admin'::public.app_role)) then
    raise exception 'not_authorised' using errcode = '42501', detail = 'Only a company admin can invite staff.';
  end if;
  if _role is null or _role not in ('company_admin', 'manager', 'viewer', 'employee') then
    raise exception 'invalid_role' using errcode = '22023',
      detail = 'Staff can be invited as company admin, manager, office viewer or employee.';
  end if;
  v_role := _role::public.app_role;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'invalid_email' using errcode = '22023', detail = 'Enter the email address they will sign in with.';
  end if;
  if exists (select 1 from public.profiles p join auth.users u on u.id = p.id
              where p.tenant_id = v_tenant and lower(btrim(u.email)) = v_email) then
    raise exception 'already_member' using errcode = '23505',
      detail = 'Someone with that email is already in your organisation: give them a role under Admin, Users & Roles.';
  end if;
  -- a new invitation for the same email replaces the one still pending
  update public.tenant_staff_invitations
     set status = 'revoked', revoked_at = now()
   where tenant_id = v_tenant and email = v_email and status = 'pending';

  v_token := encode(gen_random_bytes(24), 'hex');
  begin
    insert into public.tenant_staff_invitations (tenant_id, email, role, token_hash, invited_by)
    values (v_tenant, v_email, v_role, encode(digest(v_token, 'sha256'), 'hex'), v_uid)
    returning id, expires_at into v_id, v_expires;
  exception when unique_violation then
    raise exception 'invitation_in_progress' using errcode = '23505',
      detail = 'Another invitation for that email was made at the same moment: refresh the list and try again.';
  end;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'staff_invitation_created', 'tenant_staff_invitations', v_id,
          jsonb_build_object('email', v_email, 'role', v_role));
  return jsonb_build_object('id', v_id, 'token', v_token, 'email', v_email, 'role', v_role, 'expires_at', v_expires);
end $$;
revoke all on function public.create_staff_invitation(text, text) from public, anon;
grant execute on function public.create_staff_invitation(text, text) to authenticated;
comment on function public.create_staff_invitation(text, text) is
  'A company admin (or platform admin) invites an email to join their organisation as company admin, manager, '
  'viewer or employee. Returns the secret token once (Q05).';

-- ---- list and revoke (company admin or platform admin) ----------------------------------------------------------
create or replace function public.list_staff_invitations()
returns table (id uuid, email text, role text, status text, created_at timestamptz,
               expires_at timestamptz, invited_by_name text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
begin
  if v_uid is null or v_tenant is null
     or not (public.has_role(v_uid, 'company_admin'::public.app_role) or public.has_role(v_uid, 'platform_admin'::public.app_role)) then
    raise exception 'not_authorised' using errcode = '42501', detail = 'Only a company admin can see staff invitations.';
  end if;
  return query
    select i.id, i.email, i.role::text,
           case when i.status = 'pending' and i.expires_at <= now() then 'expired' else i.status end,
           i.created_at, i.expires_at, p.full_name
      from public.tenant_staff_invitations i
      left join public.profiles p on p.id = i.invited_by
     where i.tenant_id = v_tenant
     order by i.created_at desc
     limit 200;
end $$;
revoke all on function public.list_staff_invitations() from public, anon;
grant execute on function public.list_staff_invitations() to authenticated;

create or replace function public.revoke_staff_invitation(_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_n int;
begin
  if v_uid is null or v_tenant is null or public._is_auditor_account(v_uid)
     or not (public.has_role(v_uid, 'company_admin'::public.app_role) or public.has_role(v_uid, 'platform_admin'::public.app_role)) then
    raise exception 'not_authorised' using errcode = '42501', detail = 'Only a company admin can withdraw a staff invitation.';
  end if;
  update public.tenant_staff_invitations
     set status = 'revoked', revoked_at = now()
   where id = _id and tenant_id = v_tenant and status = 'pending';
  get diagnostics v_n = row_count;
  if v_n = 0 then
    raise exception 'not_found' using errcode = '42704', detail = 'No pending invitation of your organisation has that id.';
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'staff_invitation_revoked', 'tenant_staff_invitations', _id, '{}'::jsonb);
end $$;
revoke all on function public.revoke_staff_invitation(uuid) from public, anon;
grant execute on function public.revoke_staff_invitation(uuid) to authenticated;

-- ---- what the invitee sees, and accepting -----------------------------------------------------------------------
-- The invitation a token names, for the signed-in invitee's page: whether this login can accept it, and, only for
-- the invited address, the organisation, the role and the address. A login with another address (a forwarded link)
-- learns only that the invitation is for someone else.
create or replace function public.get_staff_invitation(_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_inv public.tenant_staff_invitations;
  v_email text;
  v_confirmed timestamptz;
  v_name text;
  v_state text;
begin
  if v_uid is null then
    raise exception 'not_authorised' using errcode = '42501', detail = 'Sign in to open an invitation.';
  end if;
  select * into v_inv from public.tenant_staff_invitations i
   where i.token_hash = encode(digest(coalesce(_token, ''), 'sha256'), 'hex');
  if v_inv.id is null then
    return jsonb_build_object('state', 'not_found');
  end if;
  select lower(btrim(u.email)), u.email_confirmed_at into v_email, v_confirmed from auth.users u where u.id = v_uid;
  select t.name into v_name from public.tenants t where t.id = v_inv.tenant_id;
  v_state := case
    when v_inv.status = 'accepted' then 'accepted'
    when v_inv.status = 'revoked' then 'revoked'
    when v_inv.status = 'expired' or v_inv.expires_at <= now() then 'expired'
    when not exists (select 1 from public.profiles p where p.id = v_inv.invited_by and p.tenant_id = v_inv.tenant_id)
      or public._is_auditor_account(v_inv.invited_by)
      or not (public.has_role(v_inv.invited_by, 'company_admin'::public.app_role)
              or public.has_role(v_inv.invited_by, 'platform_admin'::public.app_role)) then 'revoked'
    when v_email is distinct from v_inv.email then 'wrong_email'
    when v_confirmed is null then 'email_not_confirmed'
    when public._is_auditor_account(v_uid)
      or exists (select 1 from public.profiles p where p.id = v_uid and p.tenant_id is not null)
      or exists (select 1 from public.user_roles r where r.user_id = v_uid)
      or exists (select 1 from public.business_entity_members m where m.user_id = v_uid) then 'already_member'
    else 'ready' end;
  if v_email is distinct from v_inv.email then
    return jsonb_build_object('state', case when v_state in ('accepted', 'revoked', 'expired') then v_state else 'wrong_email' end);
  end if;
  return jsonb_build_object('state', v_state, 'organisation', v_name, 'role', v_inv.role, 'email', v_inv.email,
                            'expires_at', v_inv.expires_at);
end $$;
revoke all on function public.get_staff_invitation(text) from public, anon;
grant execute on function public.get_staff_invitation(text) to authenticated;

create or replace function public.accept_staff_invitation(_token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_inv public.tenant_staff_invitations;
  v_email text;
  v_confirmed timestamptz;
  v_name text;
  v_n int;
  v_admin uuid;
begin
  if v_uid is null then
    raise exception 'not_authorised' using errcode = '42501', detail = 'Sign in to accept an invitation.';
  end if;
  select * into v_inv from public.tenant_staff_invitations i
   where i.token_hash = encode(digest(coalesce(_token, ''), 'sha256'), 'hex')
     for update;
  if v_inv.id is null then
    raise exception 'invitation_not_found' using errcode = '42704', detail = 'That invitation link is not valid.';
  end if;
  if v_inv.status <> 'pending' then
    raise exception 'invitation_not_pending' using errcode = '22023',
      detail = format('That invitation was %s.', case v_inv.status when 'accepted' then 'already used' when 'revoked' then 'withdrawn' else v_inv.status end);
  end if;
  select lower(btrim(u.email)), u.email_confirmed_at into v_email, v_confirmed from auth.users u where u.id = v_uid;
  if v_email is distinct from v_inv.email then
    raise exception 'wrong_email' using errcode = '42501',
      detail = 'This invitation is for a different email address: sign in with the address it was sent to.';
  end if;
  if v_confirmed is null then
    raise exception 'email_not_confirmed' using errcode = '42501', detail = 'Confirm your email address first, then open the link again.';
  end if;
  if public._is_auditor_account(v_uid) then   -- (before any write: an auditor session may write nothing)
    raise exception 'already_member' using errcode = '42501',
      detail = 'This is an auditor login, which stays a read-only auditor account: sign up with the invited address as a new login.';
  end if;
  if v_inv.expires_at <= now() then
    update public.tenant_staff_invitations set status = 'expired' where id = v_inv.id;
    return jsonb_build_object('accepted', false, 'reason', 'expired');
  end if;
  -- the admin who made the invitation must still be one of the organisation's admins
  if not exists (select 1 from public.profiles p where p.id = v_inv.invited_by and p.tenant_id = v_inv.tenant_id)
     or public._is_auditor_account(v_inv.invited_by)
     or not (public.has_role(v_inv.invited_by, 'company_admin'::public.app_role)
             or public.has_role(v_inv.invited_by, 'platform_admin'::public.app_role)) then
    update public.tenant_staff_invitations set status = 'revoked', revoked_at = now() where id = v_inv.id;
    return jsonb_build_object('accepted', false, 'reason', 'inviter_no_longer_admin');
  end if;
  -- Lock the login's profile (making it if the login has none yet) before checking that it belongs nowhere: onboarding
  -- (backend/src/functions/onboard.rs) locks it too, so the two, or two acceptances, cannot both pass the checks.
  insert into public.profiles (id) values (v_uid) on conflict (id) do nothing;
  perform 1 from public.profiles p where p.id = v_uid for update;
  if exists (select 1 from public.profiles p where p.id = v_uid and p.tenant_id is not null)
     or exists (select 1 from public.user_roles r where r.user_id = v_uid)
     or exists (select 1 from public.business_entity_members m where m.user_id = v_uid) then
    raise exception 'already_member' using errcode = '42501',
      detail = 'This login already belongs to an organisation: sign up with the invited address as a new login, or ask for an invitation to another address.';
  end if;

  update public.profiles p set tenant_id = v_inv.tenant_id where p.id = v_uid and p.tenant_id is null;
  get diagnostics v_n = row_count;
  if v_n <> 1 then
    raise exception 'already_member' using errcode = '42501', detail = 'This login already belongs to an organisation.';
  end if;
  insert into public.user_roles (user_id, role) values (v_uid, v_inv.role) on conflict (user_id, role) do nothing;
  update public.tenant_staff_invitations
     set status = 'accepted', accepted_at = now(), accepted_by = v_uid
   where id = v_inv.id;

  select t.name into v_name from public.tenants t where t.id = v_inv.tenant_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_inv.tenant_id, v_uid, 'staff_invitation_accepted', 'tenant_staff_invitations', v_inv.id,
          jsonb_build_object('email', v_email, 'role', v_inv.role));
  for v_admin in select r.user_id from public.user_roles r join public.profiles p on p.id = r.user_id
                  where r.role = 'company_admin'::public.app_role and p.tenant_id = v_inv.tenant_id and r.user_id <> v_uid loop
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (v_inv.tenant_id, v_admin, 'Invitation accepted', format('%s joined as %s.', v_email, replace(v_inv.role::text, '_', ' ')),
            'info', '/admin?tab=users');
  end loop;
  return jsonb_build_object('accepted', true, 'tenant_id', v_inv.tenant_id, 'organisation', v_name, 'role', v_inv.role);
end $$;
revoke all on function public.accept_staff_invitation(text) from public, anon;
grant execute on function public.accept_staff_invitation(text) to authenticated;
comment on function public.accept_staff_invitation(text) is
  'The invitee (signed in, email confirmed and the invited address, in no organisation yet, checked under a lock on '
  'their profile) joins the organisation with the invited role (Q05).';

-- accept_staff_invitation sets profiles.tenant_id: it joins the reviewed writers (two_person_identity)
create or replace function public._reviewed_profile_tenant_writers()
returns text[]
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $function$
  select array['_provision_entity_worker(uuid,uuid,text,text,text)', 'accept_staff_invitation(text)',
               'auditor_begin_session()', 'claim_auditor_access()',
               'complete_due_subcontractor_transitions()', 'provision_subcontractor_workspace(uuid)',
               'prtcas_confirm_audit_result(uuid)', 'prtcas_revoke_auditor(uuid)', 'svc_platform_claim(uuid,text,text)',
               'tg_tenant_modules_auditor_unstamp()']::text[];
$function$;


-- The three audit actions above are written only by these functions: they join the server-only actions, so a client
-- cannot log one itself (audit_logs_client_own_row; external_ids_audit_ties A8). They are added to the list in force
-- (the function is rewritten from its own definition, as 20261223100000 does), so other migrations' additions stay.
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text;
  a text;
begin
  if position('''staff_invitation_accepted''' in v_def) = 0 then
    v_new := replace(v_def, 'select array[',
                     'select array[''staff_invitation_accepted'', ''staff_invitation_created'', ''staff_invitation_revoked'', ');
    if v_new = v_def then
      raise exception 'audit_server_only_actions(): anchor "select array[" not found';
    end if;
    execute v_new;
  end if;
  foreach a in array array['staff_invitation_accepted', 'staff_invitation_created', 'staff_invitation_revoked'] loop
    if not (a = any (public.audit_server_only_actions())) then
      raise exception '% is not a server-only audit action', a;
    end if;
  end loop;
end $$;

select public._attach_auditor_write_block();
