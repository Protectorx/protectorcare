-- Staff invitations (20261224235500_staff_invitations, board task Q05). Runs in CI against a database built from
-- migrations; everything is rolled back.
--
-- Pins (every refusal is checked by its reason):
--   V1  a company admin invites an email with a role; the token is returned once and only its hash is stored; a new
--       invitation for the same email replaces the pending one; a platform admin may invite into their organisation
--   V2  nobody else may invite (manager, employee, a login with no organisation); only company admin, manager, viewer
--       or employee roles; a valid email; not someone already in the organisation
--   V3  accepting needs the token, the invited and confirmed email (matched without regard to case), and a login
--       that belongs nowhere: each of an organisation, a role, a business-entity membership and an auditor account
--       refuses it on its own; a pending invitation not expired (only the invitee's own attempt marks it expired); and
--       its maker still an admin of the organisation (else it is withdrawn). Then the login joins the organisation with the
--       role (its profile made if it had none), the invitation is used up, the organisation's other admins are told,
--       and a worker's record is linked by email at sign-in as it always is
--   V4  the invitee's view (get_staff_invitation) says what stands in the way, and names the organisation, role and
--       address only to the invited address; list and withdraw are the admin's, for their own organisation only
--   V5  hygiene: the table is reachable only through the functions; the functions are security definer with a pinned
--       search_path and not callable by anon; accept is a reviewed writer of profiles.tenant_id; the three audit
--       actions are server-only

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_tb uuid; v_admin uuid; v_admin_b uuid; v_mgr uuid; v_emp uuid; v_plat uuid;
  v_new uuid; v_worker uuid; v_third uuid; v_other uuid; v_unconf uuid; v_late uuid; v_tonly uuid; v_ronly uuid;
  v_case uuid; v_ent uuid; v_aud uuid; v_entity uuid; v_admin2 uuid; v_lost uuid; v_noprof uuid;
  e_w uuid;
  inv jsonb; inv2 jsonb; inv_w jsonb; inv_u jsonb; inv_late jsonb; inv_o jsonb; inv_tonly jsonb; inv_ronly jsonb;
  inv_case jsonb; inv_ent jsonb; inv_aud jsonb; inv_third jsonb; inv_b jsonb; inv_lost jsonb; inv_noprof jsonb; res jsonb; v_view jsonb;
  r record; v_err text; v_txt text; n int; v_own int;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('SI Care', 'si-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('SI Other', 'sio-' || substr(md5(random()::text), 1, 8)) returning id into v_tb;
  v_admin := gen_random_uuid(); v_admin_b := gen_random_uuid(); v_mgr := gen_random_uuid(); v_emp := gen_random_uuid();
  v_plat := gen_random_uuid(); v_new := gen_random_uuid(); v_worker := gen_random_uuid(); v_third := gen_random_uuid();
  v_other := gen_random_uuid(); v_unconf := gen_random_uuid(); v_late := gen_random_uuid(); v_tonly := gen_random_uuid();
  v_ronly := gen_random_uuid(); v_case := gen_random_uuid(); v_ent := gen_random_uuid(); v_aud := gen_random_uuid();
  v_admin2 := gen_random_uuid(); v_lost := gen_random_uuid(); v_noprof := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u.id, u.email, crypt('x',gen_salt('bf')), case when u.confirmed then now() end, '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from (values (v_admin, 'si-admin@example.test', true), (v_admin_b, 'si-admin-b@example.test', true),
                 (v_mgr, 'si-mgr@example.test', true), (v_emp, 'si-emp@example.test', true), (v_plat, 'si-plat@example.test', true),
                 (v_new, 'si-new@example.test', true), (v_worker, 'si-worker@example.test', true),
                 (v_third, 'si-third@example.test', true), (v_other, 'si-otherorg@example.test', true),
                 (v_unconf, 'si-unconfirmed@example.test', false), (v_late, 'si-late@example.test', true),
                 (v_tonly, 'si-tenantonly@example.test', true), (v_ronly, 'si-roleonly@example.test', true),
                 (v_case, 'SI-Case@Example.TEST', true), (v_ent, 'si-entity@example.test', true),
                 (v_aud, 'si-auditor@example.test', true), (v_admin2, 'si-admin-2@example.test', true),
                 (v_lost, 'si-lost@example.test', true), (v_noprof, 'si-noprofile@example.test', true)) as u(id, email, confirmed);
  insert into public.profiles (id, tenant_id, full_name)
  values (v_admin, v_t, 'SI Admin'), (v_admin2, v_t, 'SI Admin Two'), (v_admin_b, v_tb, 'SI Admin B'), (v_mgr, v_t, 'SI Manager'), (v_emp, v_t, 'SI Worker'),
         (v_plat, v_t, 'SI Platform'), (v_other, v_tb, 'SI Elsewhere'), (v_tonly, v_tb, 'SI In Another Organisation')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_admin, 'company_admin'), (v_admin2, 'company_admin'), (v_admin_b, 'company_admin'), (v_mgr, 'manager'), (v_emp, 'employee'),
         (v_plat, 'platform_admin'), (v_other, 'manager'),
         (v_ronly, 'partner')   -- a portal role with no organisation
  on conflict do nothing;
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_tb, 'support_coordination', 'SI Entity') returning id into v_entity;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_entity, v_ent, 'owner', true);
  insert into public.auditor_accounts (user_id, source) values (v_aud, 'auditor_assignment');
  -- a worker record whose email is the invitee's: it is linked at sign-in (link_my_employee_record)
  insert into public.employees (tenant_id, full_name, email, is_active) values (v_t, 'SI New Worker', 'si-worker@example.test', true) returning id into e_w;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- ---- V1 a company admin invites --------------------------------------------------------------------------------
  inv := public.create_staff_invitation('  SI-New@Example.test ', 'manager');
  if inv->>'email' is distinct from 'si-new@example.test' or length(coalesce(inv->>'token', '')) <> 48 or inv->>'role' is distinct from 'manager' then
    fails := fails || coalesce('[V1a the invitation: ' || inv::text || '] ', '[V1a failure (message had a NULL part)]');
  end if;
  inv2 := public.create_staff_invitation('si-new@example.test', 'viewer');   -- replaces the pending one
  inv_w := public.create_staff_invitation('si-worker@example.test', 'employee');
  inv_u := public.create_staff_invitation('si-unconfirmed@example.test', 'employee');
  inv_late := public.create_staff_invitation('si-late@example.test', 'manager');
  inv_o := public.create_staff_invitation('si-otherorg@example.test', 'manager');
  inv_tonly := public.create_staff_invitation('si-tenantonly@example.test', 'viewer');
  inv_ronly := public.create_staff_invitation('si-roleonly@example.test', 'viewer');
  inv_case := public.create_staff_invitation('si-case@example.test', 'manager');
  inv_ent := public.create_staff_invitation('si-entity@example.test', 'viewer');
  inv_aud := public.create_staff_invitation('si-auditor@example.test', 'viewer');
  inv_noprof := public.create_staff_invitation('si-noprofile@example.test', 'viewer');
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin2, 'role', 'authenticated')::text, true);
  inv_lost := public.create_staff_invitation('si-lost@example.test', 'company_admin');   -- its maker is demoted below
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  inv_b := public.create_staff_invitation('si-elsewhere@example.test', 'manager');   -- another organisation's
  perform set_config('role', 'postgres', true); reset role;
  if exists (select 1 from public.tenant_staff_invitations where token_hash in (inv->>'token', inv2->>'token')) then
    fails := fails || coalesce('[V1b a token is stored in the clear] ', '[V1b failure (message had a NULL part)]');
  end if;
  select string_agg(status || ':' || role, ',' order by status) into v_txt
    from public.tenant_staff_invitations where tenant_id = v_t and email = 'si-new@example.test';
  if v_txt is distinct from 'pending:viewer,revoked:manager' then
    fails := fails || coalesce('[V1c a new invitation did not replace the pending one: ' || coalesce(v_txt, '(none)') || '] ', '[V1c failure (message had a NULL part)]');
  end if;
  update public.tenant_staff_invitations set expires_at = now() - interval '1 minute' where id = (inv_late->>'id')::uuid;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_plat, 'role', 'authenticated')::text, true);
  v_err := null;
  begin inv_third := public.create_staff_invitation('si-third@example.test', 'company_admin'); exception when others then v_err := sqlerrm; end;
  if v_err is not null then fails := fails || coalesce('[V1d a platform admin could not invite into their organisation: ' || v_err || '] ', '[V1d failure (message had a NULL part)]'); end if;

  -- ---- V2 who may invite, and what -------------------------------------------------------------------------------
  for r in
    select * from (values
      ('a manager', v_mgr, 'si-x1@example.test', 'employee', 'not_authorised'),
      ('an employee', v_emp, 'si-x2@example.test', 'employee', 'not_authorised'),
      ('a login in no organisation', v_new, 'si-x3@example.test', 'employee', 'not_authorised'),
      ('the platform_admin role', v_admin, 'si-x4@example.test', 'platform_admin', 'invalid_role'),
      ('the auditor role', v_admin, 'si-x5@example.test', 'auditor', 'invalid_role'),
      ('the family role', v_admin, 'si-x6@example.test', 'family', 'invalid_role'),
      ('an invalid email', v_admin, 'not-an-email', 'employee', 'invalid_email'),
      ('someone already in the organisation', v_admin, 'SI-MGR@example.test', 'viewer', 'already_member')
    ) as t(what, caller, email, role, expect)
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.caller, 'role', 'authenticated')::text, true);
    v_err := null;
    begin perform public.create_staff_invitation(r.email, r.role); exception when others then v_err := sqlerrm; end;
    if v_err is distinct from r.expect then
      fails := fails || coalesce('[V2 invited ' || r.what || ': ' || coalesce(v_err, 'accepted') || '] ', '[V2 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- V3 accepting --------------------------------------------------------------------------------------------
  for r in
    select * from (values
      ('a wrong token', v_new, 'nope', 'invitation_not_found'),
      ('the replaced invitation', v_new, inv->>'token', 'invitation_not_pending'),
      ('another address''s invitation', v_new, inv_w->>'token', 'wrong_email'),
      ('an unconfirmed email', v_unconf, inv_u->>'token', 'email_not_confirmed'),
      ('a login already in an organisation', v_other, inv_o->>'token', 'already_member'),
      ('a login in another organisation with no role', v_tonly, inv_tonly->>'token', 'already_member'),
      ('a login with a role but no organisation', v_ronly, inv_ronly->>'token', 'already_member'),
      ('a business entity member', v_ent, inv_ent->>'token', 'already_member'),
      ('an auditor login', v_aud, inv_aud->>'token', 'already_member')
    ) as t(what, caller, token, expect)
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.caller, 'role', 'authenticated')::text, true);
    v_err := null;
    begin perform public.accept_staff_invitation(r.token); exception when others then v_err := sqlerrm; end;
    if v_err is distinct from r.expect then
      fails := fails || coalesce('[V3 accepted with ' || r.what || ': ' || coalesce(v_err, 'accepted') || '] ', '[V3 failure (message had a NULL part)]');
    end if;
  end loop;
  -- a forwarded expired link: someone else's attempt is refused for the address and changes nothing
  perform set_config('request.jwt.claims', json_build_object('sub', v_ronly, 'role', 'authenticated')::text, true);
  v_err := null;
  begin perform public.accept_staff_invitation(inv_late->>'token'); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is distinct from 'wrong_email'
     or (select status from public.tenant_staff_invitations where id = (inv_late->>'id')::uuid) is distinct from 'pending' then
    fails := fails || coalesce('[V3i another address changed an expired invitation: ' || coalesce(v_err, 'accepted') || '] ', '[V3i failure (message had a NULL part)]');
  end if;
  -- an invitation whose maker is no longer an admin is withdrawn when it is used
  delete from public.user_roles where user_id = v_admin2 and role = 'company_admin';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_lost, 'role', 'authenticated')::text, true);
  if (public.get_staff_invitation(inv_lost->>'token'))->>'state' is distinct from 'revoked' then
    fails := fails || coalesce('[V4f the view of an invitation whose maker lost their role: ' || (public.get_staff_invitation(inv_lost->>'token'))::text || '] ', '[V4f failure (message had a NULL part)]');
  end if;
  res := public.accept_staff_invitation(inv_lost->>'token');
  perform set_config('role', 'postgres', true); reset role;
  if res is distinct from jsonb_build_object('accepted', false, 'reason', 'inviter_no_longer_admin')
     or (select status from public.tenant_staff_invitations where id = (inv_lost->>'id')::uuid) is distinct from 'revoked'
     or (select tenant_id from public.profiles where id = v_lost) is not null then
    fails := fails || coalesce('[V3j accepted an invitation whose maker is no longer an admin: ' || coalesce(res::text, '(none)') || '] ', '[V3j failure (message had a NULL part)]');
  end if;
  -- a login with no profile row yet: accepting makes it
  delete from public.profiles where id = v_noprof;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_noprof, 'role', 'authenticated')::text, true);
  perform public.accept_staff_invitation(inv_noprof->>'token');
  perform set_config('role', 'postgres', true); reset role;
  if (select tenant_id from public.profiles where id = v_noprof) is distinct from v_t then
    fails := fails || coalesce('[V3k a login with no profile did not join] ', '[V3k failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_late, 'role', 'authenticated')::text, true);
  res := public.accept_staff_invitation(inv_late->>'token');
  if res is distinct from jsonb_build_object('accepted', false, 'reason', 'expired') then
    fails := fails || coalesce('[V3b an expired invitation: ' || coalesce(res::text, '(none)') || '] ', '[V3b failure (message had a NULL part)]');
  end if;
  -- the invitees accept
  perform set_config('request.jwt.claims', json_build_object('sub', v_new, 'role', 'authenticated')::text, true);
  v_view := public.get_staff_invitation(inv2->>'token');
  if v_view->>'state' is distinct from 'ready' or v_view->>'organisation' is distinct from 'SI Care'
     or v_view->>'role' is distinct from 'viewer' or v_view->>'email' is distinct from 'si-new@example.test' then
    fails := fails || coalesce('[V4a the invitee''s view before accepting: ' || coalesce(v_view::text, '(none)') || '] ', '[V4a failure (message had a NULL part)]');
  end if;
  res := public.accept_staff_invitation(inv2->>'token');
  v_err := null;
  begin perform public.accept_staff_invitation(inv2->>'token'); exception when others then v_err := sqlerrm; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  perform public.accept_staff_invitation(inv_w->>'token');
  perform public.link_my_employee_record();   -- what every sign-in runs
  perform set_config('request.jwt.claims', json_build_object('sub', v_case, 'role', 'authenticated')::text, true);
  perform public.accept_staff_invitation(inv_case->>'token');
  perform set_config('request.jwt.claims', json_build_object('sub', v_third, 'role', 'authenticated')::text, true);
  perform public.accept_staff_invitation(inv_third->>'token');
  perform set_config('role', 'postgres', true); reset role;
  if res->>'accepted' is distinct from 'true' or res->>'role' is distinct from 'viewer'
     or (select tenant_id from public.profiles where id = v_new) is distinct from v_t
     or not exists (select 1 from public.user_roles where user_id = v_new and role = 'viewer') then
    fails := fails || coalesce('[V3c the invitee did not join with the role: ' || coalesce(res::text, '(none)') || '] ', '[V3c failure (message had a NULL part)]');
  end if;
  if v_err is distinct from 'invitation_not_pending' then
    fails := fails || coalesce('[V3d an invitation was used twice: ' || coalesce(v_err, 'accepted') || '] ', '[V3d failure (message had a NULL part)]');
  end if;
  if (select (status, accepted_by) from public.tenant_staff_invitations where id = (inv2->>'id')::uuid) is distinct from ('accepted'::text, v_new) then
    fails := fails || coalesce('[V3e the invitation was not marked used] ', '[V3e failure (message had a NULL part)]');
  end if;
  if (select user_id from public.employees where id = e_w) is distinct from v_worker
     or (select tenant_id from public.profiles where id = v_worker) is distinct from v_t
     or not exists (select 1 from public.user_roles where user_id = v_worker and role = 'employee') then
    fails := fails || coalesce('[V3f the worker did not join, or their record was not linked at sign-in] ', '[V3f failure (message had a NULL part)]');
  end if;
  if (select tenant_id from public.profiles where id = v_case) is distinct from v_t
     or (select tenant_id from public.profiles where id = v_third) is distinct from v_t
     or not exists (select 1 from public.user_roles where user_id = v_third and role = 'company_admin') then
    fails := fails || coalesce('[V3h a mixed-case login or the invited company admin did not join] ', '[V3h failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.notifications where tenant_id = v_t and user_id = v_admin and title = 'Invitation accepted';
  if n <> 5 or exists (select 1 from public.notifications where user_id = v_third and title = 'Invitation accepted')
     or not exists (select 1 from public.audit_logs where entity_id = (inv2->>'id')::uuid and action = 'staff_invitation_accepted') then
    fails := fails || coalesce(format('[V3g the other admins were not told each time, or the new admin was told about themselves, or nothing was logged (notifications %s)] ', n), '[V3g failure (message had a NULL part)]');
  end if;

  -- ---- V4 the invitee's view; list and withdraw -------------------------------------------------------------------
  select count(*) into v_own from public.tenant_staff_invitations where tenant_id = v_t;   -- (read as the owner)
  perform set_config('role', 'authenticated', true);
  for r in
    select * from (values
      ('used', v_new, inv2->>'token', 'accepted'),
      ('replaced', v_ronly, inv->>'token', 'revoked'),
      ('expired', v_late, inv_late->>'token', 'expired'),
      ('for another address', v_ronly, inv_u->>'token', 'wrong_email'),
      ('unconfirmed', v_unconf, inv_u->>'token', 'email_not_confirmed'),
      ('a member elsewhere', v_other, inv_o->>'token', 'already_member'),
      ('an auditor login', v_aud, inv_aud->>'token', 'already_member'),
      ('an unknown token', v_ronly, 'nope', 'not_found')
    ) as t(what, caller, token, expect)
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', r.caller, 'role', 'authenticated')::text, true);
    if (public.get_staff_invitation(r.token))->>'state' is distinct from r.expect then
      fails := fails || coalesce('[V4b the view of an invitation ' || r.what || ': ' || (public.get_staff_invitation(r.token))::text || '] ', '[V4b failure (message had a NULL part)]');
    end if;
  end loop;
  -- a forwarded link: another address learns only that it is for someone else
  perform set_config('request.jwt.claims', json_build_object('sub', v_ronly, 'role', 'authenticated')::text, true);
  v_view := public.get_staff_invitation(inv_u->>'token');
  if v_view is distinct from jsonb_build_object('state', 'wrong_email') then
    fails := fails || coalesce('[V4e another address saw the invitation''s details: ' || coalesce(v_view::text, '(none)') || '] ', '[V4e failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select count(*) into n from public.list_staff_invitations();
  v_err := null;
  begin perform public.revoke_staff_invitation((inv_b->>'id')::uuid); exception when others then v_err := sqlerrm; end;
  perform public.revoke_staff_invitation((inv_u->>'id')::uuid);
  if n is distinct from v_own
     or exists (select 1 from public.list_staff_invitations() where id = (inv_b->>'id')::uuid)
     or v_err is distinct from 'not_found'
     or (select status from public.list_staff_invitations() where id = (inv_u->>'id')::uuid) is distinct from 'revoked' then
    fails := fails || coalesce(format('[V4c list (%s) or withdraw reach beyond the organisation, or withdraw failed: %s] ', n, coalesce(v_err, 'withdrew another''s')), '[V4c failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  for r in select * from (values ('list', 'select count(*) from public.list_staff_invitations()'),
                                 ('withdraw', format('select public.revoke_staff_invitation(%L)', inv_o->>'id'))) as t(what, stmt) loop
    v_err := null;
    begin execute r.stmt; exception when others then v_err := sqlerrm; end;
    if v_err is distinct from 'not_authorised' then
      fails := fails || coalesce('[V4d a manager could ' || r.what || ': ' || coalesce(v_err, 'allowed') || '] ', '[V4d failure (message had a NULL part)]');
    end if;
  end loop;
  -- the table itself is out of reach
  v_err := null;
  begin perform count(*) from public.tenant_staff_invitations; exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_err is null or v_err not like 'permission denied%' then
    fails := fails || coalesce('[V5a a client read the invitations table: ' || coalesce(v_err, 'allowed') || '] ', '[V5a failure (message had a NULL part)]');
  end if;

  -- ---- V5 hygiene -------------------------------------------------------------------------------------------------
  select string_agg(p.oid::regprocedure::text, ', ') into v_txt
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('create_staff_invitation', 'list_staff_invitations', 'revoke_staff_invitation', 'get_staff_invitation', 'accept_staff_invitation')
     and (not p.prosecdef or has_function_privilege('anon', p.oid, 'execute') or not has_function_privilege('authenticated', p.oid, 'execute')
          or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'));
  if v_txt is not null or (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
                             and p.proname in ('create_staff_invitation', 'list_staff_invitations', 'revoke_staff_invitation', 'get_staff_invitation', 'accept_staff_invitation')) <> 5 then
    fails := fails || coalesce('[V5b function hygiene: ' || coalesce(v_txt, 'a function is missing or doubled') || '] ', '[V5b failure (message had a NULL part)]');
  end if;
  if not coalesce('accept_staff_invitation(text)' = any (public._reviewed_profile_tenant_writers()), false)
     or exists (select 1 from public._unreviewed_profile_tenant_writers()) then
    fails := fails || coalesce('[V5c accept is not a reviewed tenant writer, or an unreviewed one exists] ', '[V5c failure (message had a NULL part)]');
  end if;
  if has_table_privilege('authenticated', 'public.tenant_staff_invitations', 'select')
     or has_table_privilege('anon', 'public.tenant_staff_invitations', 'select')
     or not coalesce((select relrowsecurity from pg_class where oid = 'public.tenant_staff_invitations'::regclass), false) then
    fails := fails || coalesce('[V5d the invitations table is reachable by clients] ', '[V5d failure (message had a NULL part)]');
  end if;
  if not coalesce(array['staff_invitation_accepted', 'staff_invitation_created', 'staff_invitation_revoked'] <@ public.audit_server_only_actions(), false) then
    fails := fails || coalesce('[V5e the invitation audit actions are not server-only] ', '[V5e failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'staff_invitations_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'staff_invitations_regression PASS';
end $$;

rollback;
