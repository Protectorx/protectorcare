-- Portal access hardening (20260925150000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_worker uuid; v_mgr uuid; v_fam uuid; v_c1 uuid; v_c2 uuid; v_fu uuid; v_n int; v_s text;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('Portal hardening', 'ph-' || substr(md5(random()::text),1,8)) returning id into v_t;
  v_worker := gen_random_uuid(); v_mgr := gen_random_uuid(); v_fam := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'ph-' || substr(md5(random()::text),1,12) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_worker, v_mgr, v_fam]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_worker, v_t, 'Worker'), (v_mgr, v_t, 'Manager'), (v_fam, null, 'Family')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_worker, 'employee'), (v_mgr, 'manager') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PH Client 1', 'ndis', 'active') returning id into v_c1;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PH Client 2', 'ndis', 'active') returning id into v_c2;

  -- F1: a plaintext token is hashed and discarded on write; the resolver still finds it
  insert into public.family_portal_users (tenant_id, client_id, name, email, access_token, user_id, is_active)
  values (v_t, v_c1, 'Fam', 'fam@example.test', 'tok-ph-1', v_fam, true) returning id into v_fu;
  select count(*) into v_n from public.family_portal_users where id = v_fu and access_token is null and access_token_hash is not null and expires_at is not null;
  if v_n <> 1 then fails := fails || coalesce('[F1a token stored in plaintext] ', '[portal_access_regression.sql:26 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.family_portal_user_from_token('tok-ph-1') where user_id = v_fu;  -- returns the row id as user_id
  if v_n <> 1 then fails := fails || coalesce('[F1b resolver lost the hashed token] ', '[portal_access_regression.sql:28 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);

  -- F2: a worker can read family rows (shift notifications) but not tokens, and cannot write
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.family_portal_users where id = v_fu;
  if v_n <> 1 then fails := fails || coalesce('[F2a worker cannot see family row] ', '[portal_access_regression.sql:35 failure (message had a NULL part)]'); end if;
  begin
    execute 'select access_token_hash from public.family_portal_users limit 1';
    fails := fails || coalesce('[F2b worker read token hash] ', '[portal_access_regression.sql:38 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.family_portal_users (tenant_id, client_id, name, email, is_active) values (v_t, v_c2, 'Rogue', 'rogue@example.test', true);
    fails := fails || coalesce('[F2c worker created family access] ', '[portal_access_regression.sql:42 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; when others then if sqlstate <> '42501' then fails := fails || coalesce('[F2c unexpected: ' || sqlerrm || '] ', '[portal_access_regression.sql:43 failure (message had a NULL part)]'); end if; end;
  update public.family_portal_users set email = 'rogue@example.test' where id = v_fu;
  get diagnostics v_n = row_count;
  if v_n <> 0 then fails := fails || coalesce('[F2d worker edited family access] ', '[portal_access_regression.sql:46 failure (message had a NULL part)]'); end if;

  -- F3: a manager can grant access
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    insert into public.family_portal_users (tenant_id, client_id, name, email, is_active) values (v_t, v_c2, 'Aunt', 'aunt@example.test', true);
  exception when others then fails := fails || coalesce('[F3 manager blocked: ' || sqlerrm || '] ', '[portal_access_regression.sql:52 failure (message had a NULL part)]'); end;

  -- P1: a family user files a pending request for their own client only. Since 20260930020000 a
  -- direct insert needs the participant's full-access consent and is limited to detail / extra-hours
  -- changes (service requests go through mportal_request_service so they are plan-funded and dated).
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  begin
    insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, status)
    values (v_t, v_c1, v_fam, 'family', 'update_details', 'pending');
    fails := fails || coalesce('[P1e care-only family filed a change] ', '[portal_access_regression.sql:61 failure (message had a NULL part)]');
  exception when others then null; end;
  reset role;
  perform set_config('app.mportal_scope', 'on', true);
  update public.family_portal_users set access_scope = 'full', access_scope_set_at = now() where id = v_fu;
  perform set_config('app.mportal_scope', 'off', true);
  perform set_config('role', 'authenticated', true);
  begin
    insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, status)
    values (v_t, v_c1, v_fam, 'family', 'update_details', 'pending');
  exception when others then fails := fails || coalesce('[P1a own-client request blocked: ' || sqlerrm || '] ', '[portal_access_regression.sql:71 failure (message had a NULL part)]'); end;
  begin
    insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, status)
    values (v_t, v_c1, v_fam, 'family', 'service', 'pending');
    fails := fails || coalesce('[P1d undated service request inserted directly] ', '[portal_access_regression.sql:75 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, status)
    values (v_t, v_c2, v_fam, 'family', 'update_details', 'pending');
    fails := fails || coalesce('[P1b request for another client accepted] ', '[portal_access_regression.sql:80 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, status)
    values (v_t, v_c1, v_fam, 'family', 'update_details', 'approved');
    fails := fails || coalesce('[P1c pre-approved request accepted] ', '[portal_access_regression.sql:85 failure (message had a NULL part)]');
  exception when others then null; end;

  perform set_config('role', 'postgres', true);
  reset role;
  if fails is distinct from '' then
    raise exception 'PORTAL ACCESS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'portal access regression: all checks passed';
end $$;

rollback;
