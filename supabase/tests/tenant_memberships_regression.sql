-- One login, several organisations (MPW1, 20261226124000_tenant_memberships.sql). Runs in CI against a database
-- built from migrations; everything is rolled back.
--
-- The cast: organisations A and B; W is a worker in both; ADMA is A's company admin and ADMB is B's only one; ONE is a
-- worker in A only; AUD is an auditor assigned to A; CLI is a client portal login (no organisation); SP owns a
-- business entity whose workspace is provisioned; NEW accepts a staff invitation.
--
--   R  the resolver: the profile's organisation while that membership is active; none once it ends; an auditor's
--      stamped organisation, with no membership
--   I  isolation, as W through the API: A's rows only while A is active (clients, shifts, employees, notifications,
--      profiles, roles, the qualification bucket); after switching to B, B's only
--   M  workers only (owner, 2026-12-26): a login with a staff or admin role cannot hold a second membership, a login
--      with several cannot get such a role, and a second membership is a worker membership
--   X  an admin in A has no admin rights in B (ADMA moved to B by server code): has_role, is_tenant_staff, the
--      user_roles view the ~90 definer functions read, a role-holder list, granting roles; B's last-admin rule counts
--      the logins with B's admin role and an active membership there
--   L  the user_role_grants table itself shows no other organisation's roles to B's admin; a profile in another
--      organisation is not readable
--   U  calls about another login (a uid other than auth.uid()) resolve that login's organisation and roles
--   W  writers: a role inserted without tenant_id takes the active organisation; an organisation role for a login in
--      none is kept with none and never applies inside one; a portal role with an organisation is refused;
--      grant_user_role and revoke_user_role act in the caller's organisation; staff invitations, space provisioning,
--      a subcontractor's move out of PRTCAS and profile moves keep memberships and roles in step
--   Y  writes stay in the active organisation: A's admin cannot write B's rows or roles
--   E  an ended membership loses access, including to the login's own rows there, its roles there and its worker-app
--      session there; a portal login is unchanged
--   D  memberships are ended, never deleted or moved; a login with none (loaded with triggers off) behaves as before;
--      a restore loads as it is; a login put back in an organisation starts with no roles
--   K  keys: one live employee record per login per organisation; the profile survives its organisation
--   P  SEC6's purge of a lapsed organisation: a worker in it and in another keeps the login, moved to the other with
--      its role there; a login in it only is deleted; an ended membership elsewhere keeps a login; the purge removes
--      the organisation's roles by their organisation, with its triggers off on user_role_grants
--   G  catalogue: no function still targets ON CONFLICT (user_id, role); clients cannot write memberships;
--      user_roles is a security_invoker view; no policy outside user_role_grants reads the table directly; every
--      own-row policy MPW1 changed checks the row's organisation

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_ta uuid; v_tb uuid; v_tc uuid; v_ent uuid; v_ws uuid;
  v_w uuid := gen_random_uuid(); v_adma uuid := gen_random_uuid(); v_admb uuid := gen_random_uuid();
  v_one uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid(); v_cli uuid := gen_random_uuid();
  v_sp uuid := gen_random_uuid(); v_new uuid := gen_random_uuid(); v_c uuid := gen_random_uuid();
  v_adm2 uuid := gen_random_uuid(); v_leg uuid := gen_random_uuid(); v_rst uuid := gen_random_uuid();
  v_wk9 uuid := gen_random_uuid(); v_tp uuid; v_ent9 uuid; v_ws9 uuid; v_k3 uuid := gen_random_uuid(); v_td uuid; v_fam uuid;
  e_wa uuid; e_wb uuid; e_one uuid; e_ob uuid; c_a uuid; c_b uuid; c_cli uuid; s_a uuid; s_b uuid;
  n_a uuid; n_b uuid; n_one uuid; n_cli uuid; v_asg uuid;
  inv jsonb; res jsonb;
  v_n int; v_txt text; v_err text;
  fails text := '';
begin
  -- ---- fixtures (as the migration owner) ----------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('MPW A', 'mpw-a-' || substr(md5(random()::text), 1, 8)) returning id into v_ta;
  insert into public.tenants (name, slug) values ('MPW B', 'mpw-b-' || substr(md5(random()::text), 1, 8)) returning id into v_tb;
  insert into public.tenants (name, slug) values ('MPW C', 'mpw-c-' || substr(md5(random()::text), 1, 8)) returning id into v_tc;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'mpw-' || substr(md5(u::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_w, v_adma, v_admb, v_one, v_aud, v_cli, v_sp, v_c, v_adm2, v_leg, v_rst, v_wk9, v_k3]) u;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_new, 'mpw-new@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');

  -- Logins are put in their organisations as server code does: by setting profiles.tenant_id.
  insert into public.profiles (id, tenant_id, full_name) values (v_w, v_ta, 'MPW Both'), (v_adma, v_ta, 'MPW Admin A'),
    (v_admb, v_tb, 'MPW Admin B'), (v_one, v_ta, 'MPW One'), (v_cli, null, 'MPW Client'), (v_sp, null, 'MPW Space'),
    (v_c, v_ta, 'MPW C'), (v_adm2, v_tb, 'MPW Admin Two')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  -- W's second membership, as the T3 join will write it (no join path exists in T1): a worker membership.
  insert into public.tenant_memberships (user_id, tenant_id, kind, created_via) values (v_w, v_tb, 'worker', 'test');
  insert into public.user_roles (user_id, role, tenant_id) values (v_w, 'employee', v_ta), (v_w, 'employee', v_tb);
  insert into public.user_roles (user_id, role) values (v_adma, 'company_admin'), (v_admb, 'company_admin'),
    (v_one, 'employee'), (v_cli, 'client');
  -- AUD: an assignment in A stamps the profile (as auditor_begin_session does), and the auditor role. (The
  -- assignment is written without its module gate: A has no Auditor Portal module in this fixture.)
  set local session_replication_role = replica;
  insert into public.auditor_assignments (tenant_id, auditor_user_id, status, expires_at)
  values (v_ta, v_aud, 'active', now() + interval '7 days') returning id into v_asg;
  set local session_replication_role = origin;
  insert into public.profiles (id, tenant_id, full_name) values (v_aud, v_ta, 'MPW Auditor')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_aud, 'auditor');

  set local session_replication_role = replica;
  insert into public.employees (tenant_id, full_name, user_id, is_active) values (v_ta, 'MPW Both (A)', v_w, true) returning id into e_wa;
  insert into public.employees (tenant_id, full_name, user_id, is_active) values (v_tb, 'MPW Both (B)', v_w, true) returning id into e_wb;
  insert into public.employees (tenant_id, full_name, user_id, is_active) values (v_ta, 'MPW One', v_one, true) returning id into e_one;
  insert into public.employees (tenant_id, full_name, is_active) values (v_tb, 'MPW Other in B', true) returning id into e_ob;
  insert into public.clients (tenant_id, name, status) values (v_ta, 'MPW Client A', 'active') returning id into c_a;
  insert into public.clients (tenant_id, name, status) values (v_tb, 'MPW Client B', 'active') returning id into c_b;
  insert into public.clients (tenant_id, name, status, user_id) values (v_ta, 'MPW Portal Client', 'active', v_cli) returning id into c_cli;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_ta, c_a, e_wa, current_date + 1, '09:00', '10:00', 'scheduled') returning id into s_a;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_tb, c_b, e_wb, current_date + 1, '11:00', '12:00', 'scheduled') returning id into s_b;
  insert into public.notifications (tenant_id, user_id, title) values (v_ta, v_w, 'MPW for W in A') returning id into n_a;
  insert into public.notifications (tenant_id, user_id, title) values (v_tb, v_w, 'MPW for W in B') returning id into n_b;
  insert into public.notifications (tenant_id, user_id, title) values (v_ta, v_one, 'MPW for ONE in A') returning id into n_one;
  insert into public.notifications (tenant_id, user_id, title) values (v_ta, v_cli, 'MPW for the client in A') returning id into n_cli;
  -- (ONE is also a participant's family member in A)
  insert into public.family_portal_users (tenant_id, client_id, email, name, user_id, is_active)
  values (v_ta, c_a, 'mpw-one-family@example.test', 'MPW One (family)', v_one, true) returning id into v_fam;
  insert into storage.objects (bucket_id, name, owner) values
    ('qualification-documents', v_ta || '/' || e_wa || '/mpw-a.pdf', v_w),
    ('qualification-documents', v_tb || '/' || e_wb || '/mpw-b.pdf', v_w),
    ('qualification-documents', v_tb || '/' || e_ob || '/mpw-b-other.pdf', null);
  set local session_replication_role = origin;

  -- ---- R: the resolver -------------------------------------------------------------------------------------------
  if public.get_user_tenant_id(v_w) is distinct from v_ta or public.get_user_tenant_id(v_admb) is distinct from v_tb
     or public.get_user_tenant_id(v_one) is distinct from v_ta or public.get_user_tenant_id(v_cli) is not null then
    fails := fails || coalesce(format('[R1 resolver: W %s, ADMB %s, ONE %s, CLI %s] ', public.get_user_tenant_id(v_w),
      public.get_user_tenant_id(v_admb), public.get_user_tenant_id(v_one), public.get_user_tenant_id(v_cli)), '[tenant_memberships_regression.sql:114 failure (message had a NULL part)]');
  end if;
  select string_agg(m.tenant_id::text || ':' || m.status || ':' || m.kind, ',' order by m.tenant_id = v_ta desc) into v_txt
    from public.tenant_memberships m where m.user_id = v_w;
  if v_txt is distinct from v_ta || ':active:worker,' || v_tb || ':active:worker' then
    fails := fails || coalesce(format('[R2 W''s memberships: %s] ', v_txt), '[tenant_memberships_regression.sql:119 failure (message had a NULL part)]');
  end if;
  -- R3: the auditor resolves to the stamped organisation, with no membership.
  if public.get_user_tenant_id(v_aud) is distinct from v_ta
     or exists (select 1 from public.tenant_memberships m where m.user_id = v_aud) then
    fails := fails || coalesce(format('[R3 the auditor: %s, memberships %s] ', public.get_user_tenant_id(v_aud),
      (select count(*) from public.tenant_memberships m where m.user_id = v_aud)), '[tenant_memberships_regression.sql:125 failure (message had a NULL part)]');
  end if;
  -- R4: a profile that points at an organisation whose membership has ended resolves to none.
  set local session_replication_role = replica;
  update public.tenant_memberships set status = 'ended', ended_at = now() where user_id = v_one and tenant_id = v_ta;
  set local session_replication_role = origin;
  if public.get_user_tenant_id(v_one) is not null
     or (select p.tenant_id from public.profiles p where p.id = v_one) is distinct from v_ta then
    fails := fails || coalesce(format('[R4 an ended membership with the profile still on it resolves to %s] ', public.get_user_tenant_id(v_one)), '[tenant_memberships_regression.sql:133 failure (message had a NULL part)]');
  end if;
  set local session_replication_role = replica;
  update public.tenant_memberships set status = 'active', ended_at = null where user_id = v_one and tenant_id = v_ta;
  set local session_replication_role = origin;

  -- ---- I: isolation, as W in A ------------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select concat_ws(',',
    (select count(*) from public.clients where id = c_b),
    (select count(*) from public.client_shifts where id = s_a), (select count(*) from public.client_shifts where id = s_b),
    (select count(*) from public.employees where id = e_wa), (select count(*) from public.employees where id = e_wb),
    (select count(*) from public.notifications where id = n_a), (select count(*) from public.notifications where id = n_b),
    (select count(*) from public.profiles where id = v_admb),
    (select string_agg(role::text || '@' || (tenant_id = v_ta)::text, ',') from public.user_roles where user_id = v_w),
    (select count(*) from storage.objects where bucket_id = 'qualification-documents' and name like v_ta || '/%'),
    (select count(*) from storage.objects where bucket_id = 'qualification-documents' and name like v_tb || '/%'),
    (public.my_employee_id() = e_wa)::text, public.is_tenant_staff(v_w)::text) into v_txt;
  if v_txt is distinct from '0,1,0,1,0,1,0,0,employee@true,1,0,true,false' then
    fails := fails || coalesce('[I1 W in A sees (B client, A shift, B shift, A employee, B employee, A note, B note, B''s admin profile, roles, A files, B files, own A record, staff) '
      || v_txt || '; expected 0,1,0,1,0,1,0,0,employee@true,1,0,true,false] ', '[tenant_memberships_regression.sql:154 failure (message had a NULL part)]');
  end if;
  -- (W's own memberships are readable to W: the switcher's list)
  select count(*) into v_n from public.tenant_memberships where user_id = v_w;
  if v_n <> 2 or exists (select 1 from public.tenant_memberships where user_id <> v_w) then
    fails := fails || coalesce(format('[I2 W reads %s own memberships, or someone else''s] ', v_n), '[tenant_memberships_regression.sql:159 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;

  -- W switches to B. T2's switch will do this; T1 has none, so the profile is moved as the switch will move it,
  -- with protectorcare.tenant_switch set (a switch leaves both memberships active).
  perform set_config('protectorcare.tenant_switch', 'on', true);
  update public.profiles set tenant_id = v_tb where id = v_w;
  perform set_config('protectorcare.tenant_switch', '', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select concat_ws(',',
    (select count(*) from public.client_shifts where id = s_a), (select count(*) from public.client_shifts where id = s_b),
    (select count(*) from public.employees where id = e_wa), (select count(*) from public.employees where id = e_wb),
    (select count(*) from public.notifications where id = n_a), (select count(*) from public.notifications where id = n_b),
    (select count(*) from public.clients where id = c_a),
    (select string_agg(role::text || '@' || (tenant_id = v_tb)::text, ',') from public.user_roles where user_id = v_w),
    (select count(*) from storage.objects where bucket_id = 'qualification-documents' and name like v_ta || '/%'),
    (select count(*) from storage.objects where bucket_id = 'qualification-documents' and name like v_tb || '/%'),
    (public.my_employee_id() = e_wb)::text) into v_txt;
  if v_txt is distinct from '0,1,0,1,0,1,0,employee@true,0,1,true' then
    fails := fails || coalesce('[I3 W in B sees (A shift, B shift, A employee, B employee, A note, B note, A client, roles, A files, B files, own B record) '
      || v_txt || '; expected 0,1,0,1,0,1,0,employee@true,0,1,true] ', '[tenant_memberships_regression.sql:181 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- M: workers only ---------------------------------------------------------------------------------------------
  -- M1: A's company admin cannot hold a second membership, even a worker one.
  v_err := null;
  begin
    insert into public.tenant_memberships (user_id, tenant_id, kind, created_via) values (v_adma, v_tb, 'worker', 'test');
  exception when others then v_err := sqlerrm;
  end;
  if v_err is distinct from 'multi_membership_workers_only' then
    fails := fails || coalesce(format('[M1 an admin got a second membership: %s] ', coalesce(v_err, 'accepted')), '[tenant_memberships_regression.sql:193 failure (message had a NULL part)]');
  end if;
  -- M2: a login with two memberships cannot be given a staff or admin role (through the view or grant_user_role).
  v_err := null;
  begin insert into public.user_roles (user_id, role, tenant_id) values (v_w, 'manager', v_tb); exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'multi_membership_workers_only' then
    fails := fails || coalesce(format('[M2 a two-organisation worker became a manager: %s] ', coalesce(v_err, 'accepted')), '[tenant_memberships_regression.sql:199 failure (message had a NULL part)]');
  end if;
  v_err := null;
  begin insert into public.user_roles (user_id, role) values (v_w, 'platform_admin'); exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'multi_membership_workers_only' then
    fails := fails || coalesce(format('[M2b a two-organisation worker became a platform admin: %s] ', coalesce(v_err, 'accepted')), '[tenant_memberships_regression.sql:204 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admb, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_err := null;
  begin perform public.grant_user_role(v_w, 'viewer', 'mpw test'); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is distinct from 'multi_membership_workers_only' then
    fails := fails || coalesce(format('[M2c B''s admin made the two-organisation worker a viewer: %s] ', coalesce(v_err, 'granted')), '[tenant_memberships_regression.sql:212 failure (message had a NULL part)]');
  end if;
  -- M2d: nor a staff role in an organisation it is not a member of.
  v_err := null;
  begin insert into public.user_roles (user_id, role, tenant_id) values (v_w, 'viewer', v_tc); exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'multi_membership_workers_only' then
    fails := fails || coalesce(format('[M2d a two-organisation worker got a staff role elsewhere: %s] ', coalesce(v_err, 'accepted')), '[tenant_memberships_regression.sql:218 failure (message had a NULL part)]');
  end if;
  -- M3: a worker's second membership is a worker membership; a staff one is refused.
  v_err := null;
  begin insert into public.tenant_memberships (user_id, tenant_id, kind, created_via) values (v_one, v_tb, 'staff', 'test'); exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'multi_membership_workers_only' then
    fails := fails || coalesce(format('[M3 a worker got a second, staff membership: %s] ', coalesce(v_err, 'accepted')), '[tenant_memberships_regression.sql:224 failure (message had a NULL part)]');
  end if;
  begin
    insert into public.tenant_memberships (user_id, tenant_id, kind, created_via) values (v_one, v_tb, 'worker', 'test');
    v_err := 'joined';
    raise exception 'mpw_undo_m3';
  exception when others then
    if sqlerrm <> 'mpw_undo_m3' then v_err := sqlerrm; end if;
  end;
  if v_err is distinct from 'joined' then
    fails := fails || coalesce(format('[M3b a worker''s second, worker membership was refused: %s] ', v_err), '[tenant_memberships_regression.sql:234 failure (message had a NULL part)]');
  end if;

  -- M4: a switch is only to an organisation the login is an active member of (ONE has no membership in B).
  v_err := null;
  begin
    perform set_config('protectorcare.tenant_switch', 'on', true);
    update public.profiles set tenant_id = v_tb where id = v_one;
  exception when others then v_err := sqlerrm;
  end;
  perform set_config('protectorcare.tenant_switch', '', true);
  if v_err is distinct from 'not_a_member' or public.get_user_tenant_id(v_one) is distinct from v_ta then
    fails := fails || coalesce(format('[M4 a login switched into an organisation it is not a member of: %s] ', coalesce(v_err, 'switched')), '[tenant_memberships_regression.sql:246 failure (message had a NULL part)]');
  end if;

  -- ---- X: an admin in A has no admin rights in B ----------------------------------------------------------------------
  -- ADMA is moved from A to B by server code (a legacy move): A's membership ends, and ADMA's roles there go with it.
  update public.profiles set tenant_id = v_tb where id = v_adma;
  if public.has_role(v_adma, 'company_admin') or public.is_tenant_staff(v_adma)
     or exists (select 1 from public.user_roles where user_id = v_adma and role = 'company_admin')
     or v_adma = any (array(select public._tenant_users_with_roles(v_tb, array['company_admin'], null)))
     or not (v_admb = any (array(select public._tenant_users_with_roles(v_tb, array['company_admin'], null))))
     or exists (select 1 from public.user_role_grants where user_id = v_adma and tenant_id = v_ta)
     or (select h.tenant_id from public.user_role_history h where h.user_id = v_adma and h.role = 'company_admin' and h.op = 'revoke'
          order by h.id desc limit 1) is distinct from v_ta then
    fails := fails || coalesce(format('[X1 A''s admin moved to B: company_admin %s, staff %s (has_role, the view, the role-holder list), or A''s role kept] ',
      public.has_role(v_adma, 'company_admin'), public.is_tenant_staff(v_adma)), '[tenant_memberships_regression.sql:260 failure (message had a NULL part)]');
  end if;
  -- X1b: even with A's admin role still there (planted with triggers off, as a restore of old data could leave it),
  -- ADMA in B is no admin: has_role, is_tenant_staff, the view, the role-holder list.
  set local session_replication_role = replica;
  insert into public.user_role_grants (user_id, role, tenant_id) values (v_adma, 'company_admin', v_ta);
  set local session_replication_role = origin;
  if public.has_role(v_adma, 'company_admin') or public.is_tenant_staff(v_adma)
     or exists (select 1 from public.user_roles where user_id = v_adma and role = 'company_admin')
     or v_adma = any (array(select public._tenant_users_with_roles(v_tb, array['company_admin'], null))) then
    fails := fails || coalesce('[X1b A''s admin role applies to ADMA in B] ', '[tenant_memberships_regression.sql:270 failure (message had a NULL part)]');
  end if;
  -- X2: granting a role in B is refused (ADMA is no company admin there).
  perform set_config('request.jwt.claims', json_build_object('sub', v_adma, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_err := null;
  begin perform public.grant_user_role(v_admb, 'manager', 'mpw test'); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is distinct from 'not_authorised' then
    fails := fails || coalesce(format('[X2 A''s admin granted a role in B: %s] ', coalesce(v_err, 'granted')), '[tenant_memberships_regression.sql:279 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', '', true);
  set local session_replication_role = replica;
  delete from public.user_role_grants where user_id = v_adma and role = 'company_admin' and tenant_id = v_ta;
  set local session_replication_role = origin;
  -- X3: put back in A (A's membership is active again), ADMA is not A's admin either: the roles went with the
  -- membership that stopped, and a membership that starts again starts with none.
  update public.profiles set tenant_id = v_ta where id = v_adma;
  if public.has_role(v_adma, 'company_admin')
     or (select m.status from public.tenant_memberships m where m.user_id = v_adma and m.tenant_id = v_ta) is distinct from 'active' then
    fails := fails || coalesce('[X3 a membership started again brought its old roles back] ', '[tenant_memberships_regression.sql:290 failure (message had a NULL part)]');
  end if;
  -- (A's admin role again, for what follows)
  insert into public.user_roles (user_id, role) values (v_adma, 'company_admin');
  -- X4: B's only company admin stays: ADMB cannot remove their own admin role.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admb, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_err := null;
  begin perform public.revoke_user_role(v_admb, 'company_admin', 'mpw test'); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  if v_err is null or v_err not like 'LAST_COMPANY_ADMIN%' then
    fails := fails || coalesce(format('[X4 B''s last company admin was removed: %s] ', coalesce(v_err, 'removed')), '[tenant_memberships_regression.sql:301 failure (message had a NULL part)]');
  end if;
  -- X5: a second admin of B with an active membership counts, so ADMB's role can go; once that membership has ended
  -- (the profile still on B), it no longer counts.
  insert into public.user_roles (user_id, role) values (v_adm2, 'company_admin');
  perform set_config('request.jwt.claims', json_build_object('sub', v_admb, 'role', 'authenticated')::text, true);
  v_err := null;
  begin
    delete from public.user_role_grants where user_id = v_admb and role = 'company_admin' and tenant_id = v_tb;
    v_err := 'removed';
    raise exception 'mpw_undo_x5';
  exception when others then
    if sqlerrm <> 'mpw_undo_x5' then v_err := sqlerrm; end if;
  end;
  if v_err is distinct from 'removed' then
    fails := fails || coalesce(format('[X5 B''s second admin did not count: %s] ', coalesce(v_err, 'nothing')), '[tenant_memberships_regression.sql:316 failure (message had a NULL part)]');
  end if;
  set local session_replication_role = replica;
  update public.tenant_memberships set status = 'ended', ended_at = now() where user_id = v_adm2 and tenant_id = v_tb;
  set local session_replication_role = origin;
  v_err := null;
  begin
    delete from public.user_role_grants where user_id = v_admb and role = 'company_admin' and tenant_id = v_tb;
    v_err := 'removed';
    raise exception 'mpw_undo_x5b';
  exception when others then
    if sqlerrm <> 'mpw_undo_x5b' then v_err := sqlerrm; end if;
  end;
  if v_err is null or v_err not like 'LAST_COMPANY_ADMIN%' then
    fails := fails || coalesce(format('[X5b an ended member''s admin role kept B''s last-admin rule satisfied: %s] ', coalesce(v_err, 'nothing')), '[tenant_memberships_regression.sql:330 failure (message had a NULL part)]');
  end if;
  -- X6: ending a membership takes the login's roles there even when it is B's only admin (the last-admin rule guards
  -- role changes, not a membership's end).
  v_err := null;
  begin
    update public.tenant_memberships set status = 'ended', ended_at = now(), ended_reason = 'offboarded' where user_id = v_admb and tenant_id = v_tb;
    v_err := case when exists (select 1 from public.user_role_grants where user_id = v_admb and tenant_id = v_tb) then 'role kept' else 'ended' end;
    raise exception 'mpw_undo_x6';
  exception when others then
    if sqlerrm <> 'mpw_undo_x6' then v_err := sqlerrm; end if;
  end;
  if v_err is distinct from 'ended' then
    fails := fails || coalesce(format('[X6 ending B''s only admin''s membership: %s] ', coalesce(v_err, 'nothing')), '[tenant_memberships_regression.sql:343 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', '', true);

  -- ---- Y: writes stay in the active organisation ---------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_adma, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_err := null;
  begin insert into public.clients (tenant_id, name, status) values (v_tb, 'MPW Planted', 'active'); exception when others then v_err := sqlstate; end;
  if v_err is distinct from '42501' then
    fails := fails || coalesce(format('[Y1 A''s admin wrote a client into B: %s] ', coalesce(v_err, 'written')), '[tenant_memberships_regression.sql:353 failure (message had a NULL part)]');
  end if;
  update public.clients set name = 'MPW Renamed' where id = c_b;
  get diagnostics v_n = row_count;
  delete from public.notifications where id = n_b;
  v_err := null;
  begin perform public.grant_user_role(v_admb, 'manager', 'mpw test'); exception when others then v_err := sqlerrm; end;
  perform set_config('role', 'postgres', true); reset role;
  perform set_config('request.jwt.claims', '', true);
  if v_n <> 0 or v_err is distinct from 'not_authorised'
     or (select name from public.clients where id = c_b) is distinct from 'MPW Client B'
     or not exists (select 1 from public.notifications where id = n_b) then
    fails := fails || coalesce(format('[Y2 A''s admin changed B''s rows or B''s roles: updated %s, grant %s] ', v_n, coalesce(v_err, 'granted')), '[tenant_memberships_regression.sql:365 failure (message had a NULL part)]');
  end if;

  -- ---- L: what B's admin can read about W -----------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admb, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- L1: the grants table itself: W's role in B, never W's role in A.
  select string_agg(g.tenant_id::text, ',') into v_txt from public.user_role_grants g where g.user_id = v_w;
  if v_txt is distinct from v_tb::text then
    fails := fails || coalesce(format('[L1 B''s admin reads W''s role rows in: %s] ', v_txt), '[tenant_memberships_regression.sql:374 failure (message had a NULL part)]');
  end if;
  -- L2: B's admin reads W's profile (in B now) and no membership of W's.
  if (select p.tenant_id from public.profiles p where p.id = v_w) is distinct from v_tb
     or exists (select 1 from public.tenant_memberships where user_id = v_w) then
    fails := fails || coalesce('[L2 B''s admin reads W''s profile wrongly or W''s memberships] ', '[tenant_memberships_regression.sql:379 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;
  -- L3: with W back in A, B's admin cannot read W's profile (which would name A) or W's roles.
  perform set_config('protectorcare.tenant_switch', 'on', true);
  update public.profiles set tenant_id = v_ta where id = v_w;
  perform set_config('protectorcare.tenant_switch', '', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admb, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  if exists (select 1 from public.profiles where id = v_w) or exists (select 1 from public.user_roles where user_id = v_w) then
    fails := fails || coalesce('[L3 B''s admin reads the profile or roles of W while W is in A] ', '[tenant_memberships_regression.sql:389 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- U: calls about another login resolve that login ------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  if public.get_user_tenant_id(v_admb) is distinct from v_tb or not public.has_role(v_admb, 'company_admin')
     or not public.has_role(v_adma, 'company_admin') or public.has_role(v_one, 'company_admin') or public.has_role(v_w, 'company_admin') then
    fails := fails || coalesce('[U1 another login''s organisation or roles resolved from the caller''s] ', '[tenant_memberships_regression.sql:398 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- W: writers ---------------------------------------------------------------------------------------------------
  -- W1, W2: A's admin grants and revokes a role in A.
  perform set_config('request.jwt.claims', json_build_object('sub', v_adma, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  res := public.grant_user_role(v_one, 'manager', 'mpw test');
  perform set_config('role', 'postgres', true); reset role;
  if not coalesce((res->>'granted')::boolean, false)
     or not exists (select 1 from public.user_role_grants where user_id = v_one and role = 'manager' and tenant_id = v_ta) then
    fails := fails || coalesce(format('[W1 grant_user_role in A: %s] ', res), '[tenant_memberships_regression.sql:410 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_adma, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  res := public.revoke_user_role(v_one, 'manager', 'mpw test');
  perform set_config('role', 'postgres', true); reset role;
  if not coalesce((res->>'revoked')::boolean, false) or exists (select 1 from public.user_role_grants where user_id = v_one and role = 'manager') then
    fails := fails || coalesce(format('[W2 revoke_user_role in A: %s] ', res), '[tenant_memberships_regression.sql:417 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', '', true);
  -- W3: a role inserted without tenant_id takes the active organisation; the history names it.
  insert into public.user_roles (user_id, role) values (v_one, 'viewer');
  if not exists (select 1 from public.user_role_grants where user_id = v_one and role = 'viewer' and tenant_id = v_ta)
     or (select h.tenant_id from public.user_role_history h where h.user_id = v_one and h.role = 'viewer' order by h.id desc limit 1) is distinct from v_ta then
    fails := fails || coalesce('[W3 a role without tenant_id did not take the active organisation, or its history did not] ', '[tenant_memberships_regression.sql:424 failure (message had a NULL part)]');
  end if;
  -- W4: an organisation role for a login in no organisation is kept with none (it applies only while the login is in
  -- none: W7 checks it does not apply once SP is in the workspace); a portal role with an organisation is refused.
  insert into public.user_roles (user_id, role) values (v_sp, 'manager');
  if (select count(*) from public.user_role_grants where user_id = v_sp and role = 'manager' and tenant_id is null) <> 1
     or not public.has_role(v_sp, 'manager') then
    fails := fails || coalesce('[W4 an organisation role for a login in no organisation was not kept with none] ', '[tenant_memberships_regression.sql:431 failure (message had a NULL part)]');
  end if;
  v_err := null;
  begin insert into public.user_roles (user_id, role, tenant_id) values (v_cli, 'family', v_ta); exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'role_has_no_tenant' then
    fails := fails || coalesce(format('[W4b a portal role with an organisation: %s] ', coalesce(v_err, 'accepted')), '[tenant_memberships_regression.sql:436 failure (message had a NULL part)]');
  end if;
  -- W5: the same role in two organisations is two rows; the same role twice in one is one (upsert through the view).
  insert into public.user_roles (user_id, role, tenant_id) values (v_w, 'employee', v_ta) on conflict (user_id, role, tenant_id) do nothing;
  insert into public.user_roles (user_id, role) values (v_cli, 'client') on conflict (user_id, role, tenant_id) do nothing;
  if (select count(*) from public.user_role_grants where user_id = v_w and role = 'employee') <> 2
     or (select count(*) from public.user_role_grants where user_id = v_cli and role = 'client') <> 1 then
    fails := fails || coalesce('[W5 role rows per organisation are wrong] ', '[tenant_memberships_regression.sql:443 failure (message had a NULL part)]');
  end if;
  -- W6: a staff invitation puts the new login in the organisation: an active membership and the role there.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admb, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  inv := public.create_staff_invitation('mpw-new@example.test', 'manager');
  perform set_config('request.jwt.claims', json_build_object('sub', v_new, 'role', 'authenticated')::text, true);
  res := public.accept_staff_invitation(inv->>'token');
  perform set_config('role', 'postgres', true); reset role;
  if not coalesce((res->>'accepted')::boolean, false) or public.get_user_tenant_id(v_new) is distinct from v_tb
     or not exists (select 1 from public.tenant_memberships where user_id = v_new and tenant_id = v_tb and status = 'active')
     or not exists (select 1 from public.user_role_grants where user_id = v_new and role = 'manager' and tenant_id = v_tb)
     or not public.has_role(v_new, 'manager')
     or (select m.kind from public.tenant_memberships m where m.user_id = v_new and m.tenant_id = v_tb) is distinct from 'staff' then
    fails := fails || coalesce(format('[W6 an accepted staff invitation: %s] ', res), '[tenant_memberships_regression.sql:457 failure (message had a NULL part)]');
  end if;
  -- W7: space provisioning: the owner with no organisation moves into the workspace (membership, admin role there,
  -- and its role from before, given in no organisation, does not apply there); an admin who is already in A gets the
  -- workspace role, which is not an admin role in A, and its history names the workspace.
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_ta, 'support_coordination', 'MPW Space') returning id into v_ent;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_ent, v_sp, 'owner', true), (v_ent, v_one, 'admin', true);
  v_ws := public.provision_subcontractor_workspace(v_ent);
  if public.get_user_tenant_id(v_sp) is distinct from v_ws or not public.has_role(v_sp, 'company_admin') or public.has_role(v_sp, 'manager')
     or (select kind from public.tenant_memberships where user_id = v_sp and tenant_id = v_ws and status = 'active') is distinct from 'space'
     or not exists (select 1 from public.user_role_grants where user_id = v_one and role = 'company_admin' and tenant_id = v_ws)
     or public.get_user_tenant_id(v_one) is distinct from v_ta or public.has_role(v_one, 'company_admin')
     or (select h.tenant_id from public.user_role_history h where h.user_id = v_one and h.role = 'company_admin' and h.op = 'grant'
          order by h.id desc limit 1) is distinct from v_ws then
    fails := fails || coalesce(format('[W7 space provisioning: owner in %s (ws %s), admin %s, ONE in %s, ONE admin %s] ', public.get_user_tenant_id(v_sp), v_ws,
      public.has_role(v_sp, 'company_admin'), public.get_user_tenant_id(v_one), public.has_role(v_one, 'company_admin')), '[tenant_memberships_regression.sql:472 failure (message had a NULL part)]');
  end if;
  -- W8: a profile moved by server code ends the membership it left and makes the new one active.
  update public.profiles set tenant_id = v_tb where id = v_c;
  select string_agg(m.tenant_id::text || ':' || m.status, ',' order by m.tenant_id = v_ta desc) into v_txt
    from public.tenant_memberships m where m.user_id = v_c;
  if v_txt is distinct from v_ta || ':ended,' || v_tb || ':active' or public.get_user_tenant_id(v_c) is distinct from v_tb then
    fails := fails || coalesce(format('[W8 a profile moved from A to B: %s] ', v_txt), '[tenant_memberships_regression.sql:479 failure (message had a NULL part)]');
  end if;

  -- W9: a subcontractor leaves PRTCAS: its worker, a member of PRTCAS's organisation, moves to the new workspace with a
  -- worker's role there, and its PRTCAS membership and roles end.
  insert into public.tenants (name, slug, plan) values ('MPW PRTCAS', 'mpw-p-' || substr(md5(random()::text), 1, 8), 'business') returning id into v_tp;
  update public.tenants set is_platform = false where is_platform and id <> v_tp;
  update public.tenants set is_platform = true where id = v_tp;
  update public.profiles set tenant_id = v_tp where id = v_wk9;
  insert into public.user_roles (user_id, role) values (v_wk9, 'employee');
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_tp, 'provider', 'MPW Subcontractor') returning id into v_ent9;
  set local session_replication_role = replica;
  insert into public.employees (tenant_id, full_name, user_id, subcontractor_entity_id, is_active) values (v_tp, 'MPW Sub Worker', v_wk9, v_ent9, true);
  insert into public.subcontractor_transitions (entity_id, program, registration_number, status, plan_code, declared_by, notice_started_at, notice_ends_at)
  values (v_ent9, 'ndis', '4050099999', 'notice', 'professional', v_adma, now() - interval '31 days', now() - interval '1 day');
  set local session_replication_role = origin;
  perform public.complete_due_subcontractor_transitions();
  select own_tenant_id into v_ws9 from public.business_entities where id = v_ent9;
  if v_ws9 is null or public.get_user_tenant_id(v_wk9) is distinct from v_ws9 or not public.has_role(v_wk9, 'employee')
     or not exists (select 1 from public.user_role_grants g where g.user_id = v_wk9 and g.role = 'employee' and g.tenant_id = v_ws9)
     or exists (select 1 from public.user_role_grants g where g.user_id = v_wk9 and g.tenant_id = v_tp)
     or (select m.status from public.tenant_memberships m where m.user_id = v_wk9 and m.tenant_id = v_tp) is distinct from 'ended' then
    fails := fails || coalesce(format('[W9 a subcontractor''s worker moved out of PRTCAS: workspace %s, in %s, employee %s] ', v_ws9,
      public.get_user_tenant_id(v_wk9), public.has_role(v_wk9, 'employee')), '[tenant_memberships_regression.sql:502 failure (message had a NULL part)]');
  end if;

  -- ---- E: an ended membership loses access ----------------------------------------------------------------------
  -- (W has a worker-app session in A)
  perform public.worker_mobile_issue_session(e_wa, '{}'::jsonb);
  -- E1: W's membership in A ends while A is active: the profile moves to B, and A's rows (W's own included) are gone.
  update public.tenant_memberships set status = 'ended', ended_at = now(), ended_reason = 'offboarded' where user_id = v_w and tenant_id = v_ta;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select concat_ws(',', (public.get_user_tenant_id(v_w) = v_tb)::text,
    (select count(*) from public.client_shifts where id = s_a), (select count(*) from public.notifications where id = n_a),
    (select count(*) from public.employees where id = e_wa),
    (select count(*) from storage.objects where bucket_id = 'qualification-documents' and name like v_ta || '/%'),
    (select count(*) from public.user_roles where user_id = v_w and tenant_id = v_ta), (select count(*) from public.notifications where id = n_b)) into v_txt;
  perform set_config('role', 'postgres', true); reset role;
  if v_txt is distinct from 'true,0,0,0,0,0,1' then
    fails := fails || coalesce('[E1 after W''s membership in A ended (in B, A shift, A note, A record, A files, A roles, B note) ' || v_txt
      || '; expected true,0,0,0,0,0,1] ', '[tenant_memberships_regression.sql:520 failure (message had a NULL part)]');
  end if;
  -- E1b: W's roles in A went with it, and W's worker-app session in A was revoked; signing in to the worker app now
  -- gives B's record.
  if exists (select 1 from public.user_role_grants where user_id = v_w and tenant_id = v_ta)
     or exists (select 1 from public.worker_mobile_sessions s where s.employee_id = e_wa and s.revoked_at is null) then
    fails := fails || coalesce('[E1b W kept a role or a worker-app session in A] ', '[tenant_memberships_regression.sql:526 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  select t.employee_id::text into v_txt from public.worker_mobile_session_from_login('{}'::jsonb) t;
  perform set_config('request.jwt.claims', '', true);
  if v_txt is distinct from e_wb::text then
    fails := fails || coalesce(format('[E1c the worker app signed W in to record %s, not B''s] ', v_txt), '[tenant_memberships_regression.sql:532 failure (message had a NULL part)]');
  end if;
  -- E1d: no new worker-app session either, for the record in A (as a PIN sign-in would ask for).
  v_err := null;
  begin perform public.worker_mobile_issue_session(e_wa, '{}'::jsonb); exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'Employee not found' then
    fails := fails || coalesce(format('[E1d a worker-app session was issued for a record whose membership ended: %s] ', coalesce(v_err, 'issued')), '[tenant_memberships_regression.sql:538 failure (message had a NULL part)]');
  end if;
  -- E2: ONE's only membership ends: no organisation, and nothing of A's, not even ONE's own notification there.
  update public.tenant_memberships set status = 'ended', ended_at = now(), ended_reason = 'offboarded' where user_id = v_one and tenant_id = v_ta;
  perform set_config('request.jwt.claims', json_build_object('sub', v_one, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select concat_ws(',', coalesce(public.get_user_tenant_id(v_one)::text, 'none'), (select count(*) from public.notifications where id = n_one),
    (select count(*) from public.employees where id = e_one), (select count(*) from public.clients where id = c_a), public.has_role(v_one, 'employee')::text) into v_txt;
  perform set_config('role', 'postgres', true); reset role;
  if v_txt is distinct from 'none,0,0,0,false' or (select p.tenant_id from public.profiles p where p.id = v_one) is not null then
    fails := fails || coalesce('[E2 after ONE''s only membership ended (organisation, own note, own record, client, employee role) ' || v_txt
      || '; expected none,0,0,0,false, and no profile organisation] ', '[tenant_memberships_regression.sql:549 failure (message had a NULL part)]');
  end if;
  -- E2b: ONE keeps its family record in A: portal access comes from the portal link, not the ended membership.
  perform set_config('request.jwt.claims', json_build_object('sub', v_one, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.family_portal_users where id = v_fam;
  perform set_config('role', 'postgres', true); reset role;
  if v_n <> 1 then
    fails := fails || coalesce('[E2b a former worker who is also family lost its family record] ', '[tenant_memberships_regression.sql:557 failure (message had a NULL part)]');
  end if;
  -- E3: the client portal login (no memberships) still reads its own record and notification.
  perform set_config('request.jwt.claims', json_build_object('sub', v_cli, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select concat_ws(',', (select count(*) from public.clients where id = c_cli), (select count(*) from public.notifications where id = n_cli)) into v_txt;
  perform set_config('role', 'postgres', true); reset role;
  if v_txt is distinct from '1,1' then
    fails := fails || coalesce(format('[E3 the portal login reads its own record and notification: %s] ', v_txt), '[tenant_memberships_regression.sql:565 failure (message had a NULL part)]');
  end if;

  -- R5: an auditor login that once held a membership (ended) resolves by its assignment stamp, as auditors do.
  set local session_replication_role = replica;
  insert into public.auditor_assignments (tenant_id, auditor_user_id, status, expires_at) values (v_ta, v_one, 'active', now() + interval '7 days');
  update public.profiles set tenant_id = v_ta where id = v_one;
  set local session_replication_role = origin;
  if public.get_user_tenant_id(v_one) is distinct from v_ta then
    fails := fails || coalesce(format('[R5 an auditor with an earlier membership resolves to %s] ', public.get_user_tenant_id(v_one)), '[tenant_memberships_regression.sql:574 failure (message had a NULL part)]');
  end if;

  -- ---- D: memberships are ended, never deleted or moved; logins with none behave as before -----------------------
  v_err := null;
  begin delete from public.tenant_memberships where user_id = v_c; exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'membership_delete_refused' then
    fails := fails || coalesce(format('[D1 a membership was deleted directly: %s] ', coalesce(v_err, 'deleted')), '[tenant_memberships_regression.sql:581 failure (message had a NULL part)]');
  end if;
  v_err := null;
  begin update public.tenant_memberships set tenant_id = v_ta where user_id = v_c and tenant_id = v_tb; exception when others then v_err := sqlerrm; end;
  if v_err is distinct from 'membership_is_fixed' then
    fails := fails || coalesce(format('[D1b a membership was moved to another organisation: %s] ', coalesce(v_err, 'moved')), '[tenant_memberships_regression.sql:586 failure (message had a NULL part)]');
  end if;
  -- D2: a login loaded with triggers off (a profile and a role, no membership, as a restore of old data or a fixture
  -- loads it) resolves as before MPW1: its profile's organisation, and its role with no organisation applies.
  set local session_replication_role = replica;
  insert into public.profiles (id, tenant_id, full_name) values (v_leg, v_ta, 'MPW Legacy')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_leg, 'manager');
  set local session_replication_role = origin;
  if public.get_user_tenant_id(v_leg) is distinct from v_ta or not public.has_role(v_leg, 'manager')
     or exists (select 1 from public.tenant_memberships where user_id = v_leg)
     or (select g.tenant_id from public.user_role_grants g where g.user_id = v_leg) is not null then
    fails := fails || coalesce(format('[D2 a login with no memberships: organisation %s, manager %s] ', public.get_user_tenant_id(v_leg), public.has_role(v_leg, 'manager')), '[tenant_memberships_regression.sql:598 failure (message had a NULL part)]');
  end if;
  -- D3: a restore: a profile, its membership and roles loaded with triggers off go in as they are (no second
  -- membership is made, and a role with no organisation keeps none).
  set local session_replication_role = replica;
  insert into public.profiles (id, tenant_id, full_name) values (v_rst, v_tb, 'MPW Restored')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.tenant_memberships (user_id, tenant_id, kind, status, created_via, joined_at)
  values (v_rst, v_tb, 'worker', 'active', 'restore', now() - interval '30 days');
  insert into public.user_roles (user_id, role, tenant_id) values (v_rst, 'employee', v_tb), (v_rst, 'viewer', null);
  set local session_replication_role = origin;
  if (select count(*) from public.tenant_memberships where user_id = v_rst) <> 1
     or (select g.tenant_id from public.user_role_grants g where g.user_id = v_rst and g.role = 'viewer') is not null
     or public.get_user_tenant_id(v_rst) is distinct from v_tb or not public.has_role(v_rst, 'employee') or public.has_role(v_rst, 'viewer') then
    fails := fails || coalesce('[D3 a restored login was changed by the load, or resolves wrongly] ', '[tenant_memberships_regression.sql:612 failure (message had a NULL part)]');
  end if;
  -- D4: an ended membership written for a login that had none ends its old standing: its profile's organisation is no
  -- longer resolved, and the profile moves to none.
  insert into public.tenant_memberships (user_id, tenant_id, kind, status, ended_at, created_via) values (v_leg, v_ta, 'worker', 'ended', now(), 'test');
  if public.get_user_tenant_id(v_leg) is not null or (select p.tenant_id from public.profiles p where p.id = v_leg) is not null then
    fails := fails || coalesce('[D4 an ended membership left the login in its organisation] ', '[tenant_memberships_regression.sql:618 failure (message had a NULL part)]');
  end if;
  -- D5: a login put back in an organisation it left (server code) is a member again, with none of its old roles (E1b
  -- took them): W's A membership.
  update public.profiles set tenant_id = v_ta where id = v_w;
  if (select m.status from public.tenant_memberships m where m.user_id = v_w and m.tenant_id = v_ta) is distinct from 'active'
     or public.has_role(v_w, 'employee') then
    fails := fails || coalesce('[D5 a login put back in A got its old roles back] ', '[tenant_memberships_regression.sql:625 failure (message had a NULL part)]');
  end if;

  -- ---- K: keys ----------------------------------------------------------------------------------------------------
  v_err := null;
  begin
    insert into public.employees (tenant_id, full_name, user_id, is_active) values (v_tb, 'MPW Both again', v_w, true);
  exception when unique_violation then v_err := 'unique';
  end;
  if v_err is distinct from 'unique' then
    fails := fails || coalesce('[K1 a second live employee record for one login in one organisation was accepted] ', '[tenant_memberships_regression.sql:635 failure (message had a NULL part)]');
  end if;
  -- K2: deleting an organisation keeps the profile of a login that was in it (it may be in others): the profile's
  -- organisation is set to none, and the organisation's memberships and roles go with it.
  if (select c.confdeltype from pg_constraint c where c.conname = 'profiles_tenant_id_fkey' and c.conrelid = 'public.profiles'::regclass) <> 'n'
     or (select c.confdeltype from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
          where c.conrelid = 'public.tenant_memberships'::regclass and c.contype = 'f' and a.attname = 'tenant_id') <> 'c'
     or (select c.confdeltype from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
          where c.conrelid = 'public.user_role_grants'::regclass and c.contype = 'f' and a.attname = 'tenant_id') <> 'c' then
    fails := fails || coalesce('[K2 deleting an organisation would delete profiles, or keep its memberships or roles] ', '[tenant_memberships_regression.sql:644 failure (message had a NULL part)]');
  end if;

  -- K1b: a subcontractor's worker rows are apart: one login works for two subcontractors, one PRTCAS-held row each.
  begin
    -- (written with triggers off: the key is what is checked here, not the space rules)
    set local session_replication_role = replica;
    insert into public.employees (tenant_id, full_name, user_id, subcontractor_entity_id, is_active) values
      (v_tp, 'MPW Sub Worker (second space)', v_wk9, v_ent, true), (v_tp, 'MPW Sub Worker (third space)', v_wk9, v_ent9, true);
    set local session_replication_role = origin;
    v_err := 'kept';
    raise exception 'mpw_undo_k1b';
  exception when others then
    if sqlerrm <> 'mpw_undo_k1b' then v_err := sqlerrm; end if;
  end;
  if v_err is distinct from 'kept' then
    fails := fails || coalesce(format('[K1b a login''s rows for two subcontractors were refused: %s] ', v_err), '[tenant_memberships_regression.sql:660 failure (message had a NULL part)]');
  end if;
  -- K3: an organisation deleted: its members' memberships and roles go, a member in another organisation moves there,
  -- and its profile stays.
  insert into public.tenants (name, slug) values ('MPW D', 'mpw-d-' || substr(md5(random()::text), 1, 8)) returning id into v_td;
  update public.profiles set tenant_id = v_td where id = v_k3;
  -- (the role is written with triggers off, so it leaves no audit entry: audit_logs is append-only and would stop the
  -- organisation's delete, as it does on main)
  set local session_replication_role = replica;
  insert into public.user_role_grants (user_id, role, tenant_id) values (v_k3, 'employee', v_td);
  set local session_replication_role = origin;
  insert into public.tenant_memberships (user_id, tenant_id, kind, created_via) values (v_k3, v_tb, 'worker', 'test');
  delete from public.ndis_price_guide where tenant_id = v_td;
  delete from public.schads_pay_rates where tenant_id = v_td;
  begin
    delete from public.tenants where id = v_td;
  exception when others then
    fails := fails || coalesce(format('[K3 deleting an organisation failed: %s] ', sqlerrm), '[tenant_memberships_regression.sql:677 failure (message had a NULL part)]');
  end;
  if (select p.tenant_id from public.profiles p where p.id = v_k3) is distinct from v_tb
     or exists (select 1 from public.tenant_memberships m where m.user_id = v_k3 and m.tenant_id = v_td)
     or exists (select 1 from public.user_role_grants g where g.user_id = v_k3 and g.tenant_id = v_td)
     or public.get_user_tenant_id(v_k3) is distinct from v_tb then
    fails := fails || coalesce(format('[K3 after its organisation was deleted the member is in %s] ', (select p.tenant_id from public.profiles p where p.id = v_k3)), '[tenant_memberships_regression.sql:683 failure (message had a NULL part)]');
  end if;
  -- K4: a login deleted takes its memberships with it.
  begin
    delete from auth.users where id = v_k3;
  exception when others then
    fails := fails || coalesce(format('[K4 deleting a login failed: %s] ', sqlerrm), '[tenant_memberships_regression.sql:689 failure (message had a NULL part)]');
  end;
  if exists (select 1 from public.tenant_memberships m where m.user_id = v_k3) then
    fails := fails || coalesce('[K4 a deleted login left memberships] ', '[tenant_memberships_regression.sql:692 failure (message had a NULL part)]');
  end if;

  -- ---- G: catalogue -----------------------------------------------------------------------------------------------
  select string_agg(p.oid::regprocedure::text, ', ') into v_txt from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.prosrc ~* 'on\s+conflict\s*\(\s*user_id\s*,\s*role\s*\)';
  if v_txt is not null then
    fails := fails || coalesce(format('[G1 functions still use ON CONFLICT (user_id, role): %s] ', v_txt), '[tenant_memberships_regression.sql:699 failure (message had a NULL part)]');
  end if;
  if has_table_privilege('authenticated', 'public.tenant_memberships', 'insert')
     or has_table_privilege('authenticated', 'public.tenant_memberships', 'update')
     or has_table_privilege('authenticated', 'public.tenant_memberships', 'delete')
     or has_table_privilege('anon', 'public.tenant_memberships', 'select')
     or not (select c.relrowsecurity from pg_class c where c.oid = 'public.tenant_memberships'::regclass) then
    fails := fails || coalesce('[G2 clients can write memberships, anon can read them, or RLS is off] ', '[tenant_memberships_regression.sql:706 failure (message had a NULL part)]');
  end if;
  if (select c.relkind from pg_class c where c.oid = 'public.user_roles'::regclass) <> 'v'
     or not coalesce((select 'security_invoker=true' = any (c.reloptions) from pg_class c where c.oid = 'public.user_roles'::regclass), false)
     or has_table_privilege('anon', 'public.user_roles', 'select') then
    fails := fails || coalesce('[G3 user_roles is not a security_invoker view, or anon can read it] ', '[tenant_memberships_regression.sql:711 failure (message had a NULL part)]');
  end if;
  select string_agg(c.relname || '.' || p.polname, ', ') into v_txt
    from pg_depend d join pg_policy p on p.oid = d.objid join pg_class c on c.oid = p.polrelid
   where d.classid = 'pg_policy'::regclass and d.refobjid = 'public.user_role_grants'::regclass
     and p.polrelid <> 'public.user_role_grants'::regclass;
  if v_txt is not null then
    fails := fails || coalesce(format('[G4 policies read user_role_grants instead of the user_roles view: %s] ', v_txt), '[tenant_memberships_regression.sql:718 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public._own_row_tenant_ok(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.tg_profiles_tenant_membership()', 'execute')
     or has_function_privilege('authenticated', 'public._membership_kind(uuid,uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.tg_tenant_memberships_workers_only()', 'execute') then
    fails := fails || coalesce('[G5 a membership helper is callable by clients] ', '[tenant_memberships_regression.sql:724 failure (message had a NULL part)]');
  end if;
  -- G7: no MPW1 trigger fires when rows are loaded with triggers off (a restore copies them as they are), and no
  -- policy reads the caller's organisation straight from profiles (it reads the resolver).
  select string_agg(t.tgname, ', ') into v_txt from pg_trigger t
   where t.tgrelid in ('public.profiles'::regclass, 'public.user_role_grants'::regclass, 'public.tenant_memberships'::regclass)
     and t.tgenabled = 'A';
  if v_txt is not null then
    fails := fails || coalesce(format('[G7 triggers that also fire in replica mode: %s] ', v_txt), '[tenant_memberships_regression.sql:732 failure (message had a NULL part)]');
  end if;
  select string_agg(c.relname || '.' || p.polname, ', ') into v_txt from pg_policy p join pg_class c on c.oid = p.polrelid
   where coalesce(pg_get_expr(p.polqual, p.polrelid), '') || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '')
         ~* '\(\s*SELECT\s+(profiles|p)\.tenant_id\s+FROM\s+profiles(\s+p)?\s+WHERE\s+\(\s*(profiles|p)\.id\s*=\s*auth\.uid\(\)';
  if v_txt is not null then
    fails := fails || coalesce(format('[G7b policies read the caller''s organisation from profiles: %s] ', v_txt), '[tenant_memberships_regression.sql:738 failure (message had a NULL part)]');
  end if;
  -- G6: every own-row policy MPW1 changed still checks the row's organisation.
  select string_agg(x.tbl || '.' || x.pol, ', ') into v_txt
    from (values ('notifications', 'Users can view own notifications'), ('notifications', 'Users can update own notifications'),
                 ('notifications', 'Users can delete own notifications'), ('channel_members', 'chat_members_read'),
                 ('kb_acknowledgements', 'kb_ack_read'), ('user_presence', 'presence_rw'), ('user_role_history', 'user_role_history_read'),
                 ('clients', 'Client reads own record'), ('care_plans', 'Client reads own care plans'), ('client_shifts', 'Client reads own shifts'),
                 ('family_portal_users', 'Family reads own portal user row'), ('helpdesk_tickets', 'helpdesk_tickets_read'),
                 ('helpdesk_ticket_messages', 'helpdesk_messages_read'), ('worker_referrals', 'Workers see own referrals'),
                 ('profile_change_requests', 'Workers see own requests'), ('portal_requests', 'Requesters see own portal requests')) as x(tbl, pol)
   where not exists (select 1 from pg_policy p where p.polrelid = ('public.' || x.tbl)::regclass and p.polname = x.pol
                        and pg_get_expr(p.polqual, p.polrelid) ~ '_own_(row_tenant|portal_row)_ok\(');
  if v_txt is not null then
    fails := fails || coalesce(format('[G6 own-row policies without the organisation check: %s] ', v_txt), '[tenant_memberships_regression.sql:752 failure (message had a NULL part)]');
  end if;

  -- G8: every own-row policy on a table with an organisation either checks the organisation or is one of these,
  -- reviewed: auditor logins (scoped by their assignment, no memberships), space members (scoped by their business
  -- entity; spaces are later work), compliance entitlements (bought per login or email, platform-wide), and a login's
  -- own profile, memberships and role rows (its own, in every organisation).
  select string_agg(c.relname || '.' || p.polname, ', ' order by 1) into v_txt
    from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and p.polpermissive and p.polcmd in ('r', '*', 'w', 'd') and p.polqual is not null
     and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
     and pg_get_expr(p.polqual, p.polrelid) ~ '\m\w+ = auth\.uid\(\)'
     and pg_get_expr(p.polqual, p.polrelid) !~ '(get_user_tenant_id|_own_row_tenant_ok|_own_portal_row_ok|my_employee_id|is_tenant_staff|_auditor_active_tenant_ids|_chat_is_team_self|_helpdesk_is_agent)'
     and c.relname || '.' || p.polname <> all (array[
       'audit_notes.audit_notes_auditor_read', 'auditor_assignments.auditors_view_own_assignments',
       'business_entity_documents.bed_member_rw', 'pm_invoice_reviews.pmr_member_read', 'pm_ndia_claims.pnc_member_read',
       'compliance_doc_entitlements.Users see their own entitlements', 'profiles.Users can update own profile',
       'profiles.Users can view their own profile', 'tenant_memberships.tenant_memberships_own_read',
       'user_role_grants.users_read_own_roles']);
  if v_txt is not null then
    fails := fails || coalesce(format('[G8 own-row policies that do not check the row''s organisation: %s (add _own_row_tenant_ok, or review and list it here)] ', v_txt), '[tenant_memberships_regression.sql:772 failure (message had a NULL part)]');
  end if;
  -- G9 (Q63): the coordinator eligibility check runs on every change of a role row, tenant_id included (a role's
  -- organisation decides where it applies). 20261226123900 narrows it for MPW1's backfill on a database that still
  -- held its role rows; 20261226152000 puts it back.
  select string_agg(regexp_replace(pg_get_triggerdef(t.oid), 'EXECUTE FUNCTION (public\.)?', 'EXECUTE FUNCTION '), ' | ') into v_txt from pg_trigger t
   where t.tgrelid = 'public.user_role_grants'::regclass and t.tgname = 'trg_coordinator_eligibility_roles' and t.tgenabled = 'O';
  if v_txt is distinct from 'CREATE CONSTRAINT TRIGGER trg_coordinator_eligibility_roles AFTER INSERT OR DELETE OR UPDATE ON public.user_role_grants DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION tg_coordinator_eligibility_changed()' then
    fails := fails || coalesce(format('[G9 the coordinator eligibility trigger on role rows is %s] ', v_txt), '[tenant_memberships_regression.sql:780 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'TENANT MEMBERSHIPS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'tenant memberships regression: all checks passed';
end $$;

-- ---- P: SEC6's purge of a lapsed organisation (20261226060400), with memberships ------------------------------------
-- The organisations are purged by _tenant_purge_apply itself: purge_lapsed_tenant's checks of the window, its notices
-- and the live switch are tenant_lapse_purge_regression.sql's.
--   PW  a worker in P and Q, in P now: kept, and moved to Q with its membership and role there; P's go
--   PV  a worker in P and Q, in Q now: stays in Q with its role there; its P membership and P role go
--   PS  P's company admin, in P only, with a portal role too: deleted (its own roles are not a row that names it)
--   PE  in P only, with an ended membership of Q: kept (deleting it would delete Q's record of that membership)
--   PL  a login whose only organisation role was granted while it was in none (so the role has none), then put in
--       P2, and with a worker record in Q: P2's purge removes that role too, records no role change (the purge's
--       triggers are off on user_role_grants), and the login stays for its record in Q
--   PM  an active membership of another organisation is access elsewhere; an ended one is not
--   PA  an auditor stamped in P that also holds an active membership of Q: kept, its stamp cleared as before (an
--       auditor's organisation is its assignment's, never a membership's)
--   Q   then Q is purged too: the former member of Q that P's purge kept for Q's record of it is deleted now that the
--       record has gone; so is a worker left in Q only; the auditor stays
do $$
declare
  v_tp uuid; v_tq uuid; v_tp2 uuid; v_pid uuid; v_res jsonb; v_txt text; v_want text;
  v_pw uuid := gen_random_uuid(); v_pv uuid := gen_random_uuid(); v_ps uuid := gen_random_uuid();
  v_pe uuid := gen_random_uuid(); v_pl uuid := gen_random_uuid(); v_pm uuid := gen_random_uuid();
  v_pa uuid := gen_random_uuid();
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('MPW P', 'mpw-p-' || substr(md5(random()::text), 1, 8)) returning id into v_tp;
  insert into public.tenants (name, slug) values ('MPW Q', 'mpw-q-' || substr(md5(random()::text), 1, 8)) returning id into v_tq;
  insert into public.tenants (name, slug) values ('MPW P2', 'mpw-p2-' || substr(md5(random()::text), 1, 8)) returning id into v_tp2;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'mpw-' || substr(md5(u::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_pw, v_pv, v_ps, v_pe, v_pl, v_pm, v_pa]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_pw, v_tp, 'MPW P Worker'), (v_pv, v_tp, 'MPW PQ Worker'),
    (v_ps, v_tp, 'MPW P Admin'), (v_pe, v_tq, 'MPW Former Q'), (v_pl, null, 'MPW Late Joiner'), (v_pm, null, 'MPW Member Only'),
    (v_pa, null, 'MPW P Auditor')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.tenant_memberships (user_id, tenant_id, kind, created_via) values (v_pw, v_tq, 'worker', 'test'), (v_pv, v_tq, 'worker', 'test');
  -- (P is the newer of the worker's two memberships: the purge must not move it back to P)
  update public.tenant_memberships set joined_at = now() + interval '1 minute' where user_id = v_pw and tenant_id = v_tp;
  -- PA: the auditor role, then the stamp (as auditor_begin_session writes it: no membership), and a membership of Q
  -- loaded with triggers off
  insert into public.user_roles (user_id, role) values (v_pa, 'auditor');
  update public.profiles set tenant_id = v_tp where id = v_pa;
  perform set_config('protectorcare.tenant_switch', 'on', true);
  update public.profiles set tenant_id = v_tq where id = v_pv;
  perform set_config('protectorcare.tenant_switch', '', true);
  update public.profiles set tenant_id = v_tp where id = v_pe;   -- leaves Q for P: its Q membership ends
  insert into public.user_roles (user_id, role, tenant_id) values (v_pw, 'employee', v_tp), (v_pw, 'employee', v_tq),
    (v_pv, 'employee', v_tp), (v_pv, 'employee', v_tq);
  insert into public.user_roles (user_id, role) values (v_ps, 'company_admin'), (v_ps, 'family'), (v_pe, 'employee'), (v_pl, 'employee');
  update public.profiles set tenant_id = v_tp2 where id = v_pl;
  set local session_replication_role = replica;
  insert into public.employees (tenant_id, full_name, user_id, is_active) values
    (v_tp, 'MPW P Worker (P)', v_pw, true), (v_tq, 'MPW P Worker (Q)', v_pw, true),
    (v_tp, 'MPW PQ Worker (P)', v_pv, true), (v_tq, 'MPW PQ Worker (Q)', v_pv, true), (v_tq, 'MPW Late Joiner (Q)', v_pl, true);
  -- (PM's membership is loaded with triggers off, so its profile stays in none)
  insert into public.tenant_memberships (user_id, tenant_id, kind, created_via) values (v_pm, v_tq, 'worker', 'test'),
    (v_pa, v_tq, 'worker', 'test');
  set local session_replication_role = origin;

  -- P0: the fixture is what the cases above say
  select concat_ws('|',
    (select string_agg(case m.tenant_id when v_tp then 'P' when v_tq then 'Q' else 'other' end || ':' || m.status, ',' order by m.tenant_id = v_tq)
       from public.tenant_memberships m where m.user_id = v_pw),
    public.get_user_tenant_id(v_pv) = v_tq,
    (select string_agg(case m.tenant_id when v_tp then 'P' when v_tq then 'Q' else 'other' end || ':' || m.status, ',' order by m.tenant_id = v_tq)
       from public.tenant_memberships m where m.user_id = v_pe),
    (select string_agg(g.role::text || '@' || case when g.tenant_id is null then 'none' when g.tenant_id = v_tp2 then 'P2' else 'other' end, ',')
       from public.user_role_grants g where g.user_id = v_pl),
    (select string_agg(case m.tenant_id when v_tp2 then 'P2' else 'other' end || ':' || m.status, ',') from public.tenant_memberships m where m.user_id = v_pl),
    (select coalesce(p.tenant_id::text, 'none') from public.profiles p where p.id = v_pm),
    (select p.tenant_id = v_tp from public.profiles p where p.id = v_pa),
    (select string_agg(case m.tenant_id when v_tq then 'Q' else 'other' end || ':' || m.status, ',') from public.tenant_memberships m where m.user_id = v_pa)) into v_txt;
  if v_txt is distinct from 'P:active,Q:active|t|P:active,Q:ended|employee@none|P2:active|none|t|Q:active' then
    fails := fails || coalesce(format('[P0 the fixture is not as described: %s] ', v_txt), '[tenant_memberships_regression.sql:861 failure (message had a NULL part)]');
  end if;

  -- P1: _login_has_other_access counts an active membership of another organisation, not an ended one.
  if not public._login_has_other_access(v_pm) then
    fails := fails || coalesce('[P1 an active membership of another organisation is not access elsewhere] ', '[tenant_memberships_regression.sql:866 failure (message had a NULL part)]');
  end if;
  set local session_replication_role = replica;
  update public.tenant_memberships set status = 'ended', ended_at = now() where user_id = v_pm;
  set local session_replication_role = origin;
  if public._login_has_other_access(v_pm) then
    fails := fails || coalesce('[P1b an ended membership counts as access elsewhere] ', '[tenant_memberships_regression.sql:872 failure (message had a NULL part)]');
  end if;

  -- P2: purging P.
  v_pid := gen_random_uuid();
  insert into public.tenant_data_purges (id, purged_tenant_id, dry_run, status) values (v_pid, v_tp, false, 'files_pending');
  begin
    v_res := public._tenant_purge_apply(v_tp, v_pid);
  exception when others then
    fails := fails || coalesce(format('[P2 purging P failed: %s] ', sqlerrm), '[tenant_memberships_regression.sql:881 failure (message had a NULL part)]');
  end;
  if exists (select 1 from public.tenants where id = v_tp)
     or (v_res ->> 'logins_detached') || '/' || (v_res ->> 'logins_deleted') || '/' || (v_res ->> 'logins_kept') is distinct from '4/1/4' then
    fails := fails || coalesce(format('[P2 P was not purged as expected (detached/deleted/kept %s)] ',
      (v_res ->> 'logins_detached') || '/' || (v_res ->> 'logins_deleted') || '/' || (v_res ->> 'logins_kept')), '[tenant_memberships_regression.sql:886 failure (message had a NULL part)]');
  end if;
  -- P3: the workers in P and Q keep their login, their Q membership and their Q role, in Q.
  v_want := 'kept|t|t|Q:active|employee@Q|t';
  foreach v_pid in array array[v_pw, v_pv] loop
    select concat_ws('|',
      case when exists (select 1 from auth.users u where u.id = v_pid) then 'kept' else 'deleted' end,
      (select p.tenant_id = v_tq from public.profiles p where p.id = v_pid),
      public.get_user_tenant_id(v_pid) = v_tq,
      (select string_agg(case m.tenant_id when v_tq then 'Q' else 'other' end || ':' || m.status, ',') from public.tenant_memberships m where m.user_id = v_pid),
      (select string_agg(g.role::text || '@' || case when g.tenant_id is null then 'none' when g.tenant_id = v_tq then 'Q' else 'other' end, ',' order by g.role)
         from public.user_role_grants g where g.user_id = v_pid),
      public.has_role(v_pid, 'employee')) into v_txt;
    if v_txt is distinct from v_want then
      fails := fails || coalesce(format('[P3 %s after P''s purge: %s, wanted %s] ', case v_pid when v_pw then 'the worker in P' else 'the worker in Q' end,
        v_txt, v_want), '[tenant_memberships_regression.sql:901 failure (message had a NULL part)]');
    end if;
  end loop;
  -- P4: a login in P only is deleted, its memberships and roles with it.
  select concat_ws('|', (select count(*) from auth.users u where u.id = v_ps), (select count(*) from public.tenant_memberships m where m.user_id = v_ps),
                   (select count(*) from public.user_role_grants g where g.user_id = v_ps)) into v_txt;
  if v_txt is distinct from '0|0|0' then
    fails := fails || coalesce(format('[P4 P''s admin (in P only) after the purge: login|memberships|roles %s] ', v_txt), '[tenant_memberships_regression.sql:908 failure (message had a NULL part)]');
  end if;
  -- P5: a login with an ended membership of Q is kept: Q's record of that membership names it.
  select concat_ws('|', (select count(*) from auth.users u where u.id = v_pe),
    (select string_agg(case m.tenant_id when v_tq then 'Q' else 'other' end || ':' || m.status, ',') from public.tenant_memberships m where m.user_id = v_pe),
    (select coalesce(p.tenant_id::text, 'none') from public.profiles p where p.id = v_pe),
    (select count(*) from public.user_role_grants g where g.user_id = v_pe)) into v_txt;
  if v_txt is distinct from '1|Q:ended|none|0' then
    fails := fails || coalesce(format('[P5 a former member of Q after P''s purge: %s] ', v_txt), '[tenant_memberships_regression.sql:916 failure (message had a NULL part)]');
  end if;

  -- P5b: the auditor is kept, its stamp cleared, not moved to its membership.
  select concat_ws('|', (select count(*) from auth.users u where u.id = v_pa), (select coalesce(p.tenant_id::text, 'none') from public.profiles p where p.id = v_pa)) into v_txt;
  if v_txt is distinct from '1|none' then
    fails := fails || coalesce(format('[P5b the auditor stamped in P after the purge: login|profile %s] ', v_txt), '[tenant_memberships_regression.sql:922 failure (message had a NULL part)]');
  end if;

  -- P6: purging P2, which holds no role of its own: the late joiner's role with no organisation goes too, with no
  -- role change recorded, and the login stays for its worker record in Q.
  v_pid := gen_random_uuid();
  insert into public.tenant_data_purges (id, purged_tenant_id, dry_run, status) values (v_pid, v_tp2, false, 'files_pending');
  begin
    v_res := public._tenant_purge_apply(v_tp2, v_pid);
  exception when others then
    fails := fails || coalesce(format('[P6 purging P2 failed: %s] ', sqlerrm), '[tenant_memberships_regression.sql:932 failure (message had a NULL part)]');
  end;
  select concat_ws('|', exists (select 1 from public.tenants where id = v_tp2), (select count(*) from auth.users u where u.id = v_pl),
    (select coalesce(p.tenant_id::text, 'none') from public.profiles p where p.id = v_pl),
    (select count(*) from public.user_role_grants g where g.user_id = v_pl),
    (select count(*) from public.tenant_memberships m where m.user_id = v_pl),
    (select count(*) from public.user_role_history h where h.user_id = v_pl and h.op = 'revoke')) into v_txt;
  if v_txt is distinct from 'f|1|none|0|0|0' then
    fails := fails || coalesce(format('[P6 the late joiner after P2''s purge: organisation left|login|profile|roles|memberships|role revokes recorded %s] ', v_txt), '[tenant_memberships_regression.sql:940 failure (message had a NULL part)]');
  end if;

  -- P7: purging Q as well.
  v_pid := gen_random_uuid();
  insert into public.tenant_data_purges (id, purged_tenant_id, dry_run, status) values (v_pid, v_tq, false, 'files_pending');
  begin
    v_res := public._tenant_purge_apply(v_tq, v_pid);
  exception when others then
    fails := fails || coalesce(format('[P7 purging Q failed: %s] ', sqlerrm), '[tenant_memberships_regression.sql:949 failure (message had a NULL part)]');
  end;
  select concat_ws('|', exists (select 1 from public.tenants where id = v_tq), (select count(*) from auth.users u where u.id = v_pe),
    (select count(*) from public.tenant_memberships m where m.user_id = v_pe), (select count(*) from auth.users u where u.id = v_pw),
    (select count(*) from auth.users u where u.id = v_pa), (select coalesce(p.tenant_id::text, 'none') from public.profiles p where p.id = v_pa)) into v_txt;
  if v_txt is distinct from 'f|0|0|0|1|none' then
    fails := fails || coalesce(format('[P7 after Q''s purge: Q left|former member|its memberships|worker left in Q only|auditor|auditor''s profile %s] ', v_txt), '[tenant_memberships_regression.sql:955 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'TENANT MEMBERSHIPS REGRESSION FAILED (purge): %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'tenant memberships regression: purge checks passed';
end $$;

rollback;
