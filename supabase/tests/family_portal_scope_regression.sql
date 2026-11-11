-- E2E #10: staff can see each family contact's real sharing scope (20261019140000).
-- Portals → Family portal reads family_portal_users.access_scope / access_scope_set_at as the signed-in
-- user. Those columns (and the nomination columns) were added after 20260925150000 switched the table
-- to column-level SELECT grants, so they were never readable through the API.
-- Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_ta uuid; v_tb uuid; v_mgr_a uuid; v_mgr_b uuid; v_karen_u uuid; v_client uuid;
  v_karen uuid; v_ben uuid; v_ann uuid; v_n int; v_col text; v_scope text; v_decided boolean;
  fails text := '';
begin
  -- S1: every column but the token material is readable by signed-in users; the token never is; anon gets nothing.
  for v_col in
    select column_name from information_schema.columns
     where table_schema = 'public' and table_name = 'family_portal_users'
  loop
    if v_col in ('access_token', 'access_token_hash') then
      if has_column_privilege('authenticated', 'public.family_portal_users', v_col, 'SELECT') then
        fails := fails || coalesce('[S1a token column ' || v_col || ' readable] ', '[family_portal_scope_regression.sql:23 failure (message had a NULL part)]');
      end if;
    elsif not has_column_privilege('authenticated', 'public.family_portal_users', v_col, 'SELECT') then
      fails := fails || coalesce('[S1b ' || v_col || ' not readable] ', '[family_portal_scope_regression.sql:26 failure (message had a NULL part)]');
    end if;
    if has_column_privilege('anon', 'public.family_portal_users', v_col, 'SELECT') then
      fails := fails || coalesce('[S1c anon reads ' || v_col || '] ', '[family_portal_scope_regression.sql:29 failure (message had a NULL part)]');
    end if;
  end loop;

  -- Fixtures: two tenants, a manager in each, one participant with three family contacts.
  insert into public.tenants (name, slug) values ('Family scope A', 'fsa-' || substr(md5(random()::text),1,8)) returning id into v_ta;
  insert into public.tenants (name, slug) values ('Family scope B', 'fsb-' || substr(md5(random()::text),1,8)) returning id into v_tb;
  v_mgr_a := gen_random_uuid(); v_mgr_b := gen_random_uuid(); v_karen_u := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'fs-' || substr(md5(random()::text),1,12) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr_a, v_mgr_b, v_karen_u]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr_a, v_ta, 'Manager A'), (v_mgr_b, v_tb, 'Manager B'), (v_karen_u, null, 'Karen')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr_a, 'manager'), (v_mgr_b, 'manager') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, status) values (v_ta, 'FS Pat', 'ndis', 'active') returning id into v_client;

  -- The participant's choices (what mportal_set_family_access records): Karen full, Ben care only, Ann not chosen yet.
  perform set_config('app.mportal_scope', 'on', true);
  insert into public.family_portal_users (tenant_id, client_id, name, email, relationship, user_id, is_active, access_scope, access_scope_set_at)
  values (v_ta, v_client, 'FS Karen', 'fs-karen@example.test', 'Mother', v_karen_u, true, 'full', now()) returning id into v_karen;
  insert into public.family_portal_users (tenant_id, client_id, name, email, relationship, is_active, access_scope, access_scope_set_at)
  values (v_ta, v_client, 'FS Ben', 'fs-ben@example.test', 'Brother', true, 'care', now()) returning id into v_ben;
  insert into public.family_portal_users (tenant_id, client_id, name, email, relationship, is_active, access_scope, access_scope_set_at)
  values (v_ta, v_client, 'FS Ann', 'fs-ann@example.test', 'Aunt', true, 'care', null) returning id into v_ann;
  perform set_config('app.mportal_scope', 'off', true);

  perform set_config('role', 'authenticated', true);

  -- S2: the tenant's manager reads the Portals page's columns, with the real scope of each contact.
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_a, 'role', 'authenticated')::text, true);
  begin
    select count(*) into v_n from (
      select id, client_id, name, relationship, user_id, is_active, approval_status, revoked_at, verified_at, access_scope, access_scope_set_at
        from public.family_portal_users where tenant_id = v_ta) x;
    if v_n <> 3 then fails := fails || coalesce('[S2a manager sees ' || v_n || ' contacts, expected 3] ', '[family_portal_scope_regression.sql:63 failure (message had a NULL part)]'); end if;
    select access_scope, access_scope_set_at is not null into v_scope, v_decided from public.family_portal_users where id = v_karen;
    if v_scope is distinct from 'full' or not v_decided then fails := fails || coalesce('[S2b Karen not read as full] ', '[family_portal_scope_regression.sql:65 failure (message had a NULL part)]'); end if;
    select access_scope, access_scope_set_at is not null into v_scope, v_decided from public.family_portal_users where id = v_ben;
    if v_scope is distinct from 'care' or not v_decided then fails := fails || coalesce('[S2c Ben not read as care] ', '[family_portal_scope_regression.sql:67 failure (message had a NULL part)]'); end if;
    select access_scope, access_scope_set_at is not null into v_scope, v_decided from public.family_portal_users where id = v_ann;
    if v_scope is distinct from 'care' or v_decided then fails := fails || coalesce('[S2d Ann read as decided] ', '[family_portal_scope_regression.sql:69 failure (message had a NULL part)]'); end if;
  exception when insufficient_privilege then
    fails := fails || coalesce('[S2 manager cannot read the scope columns: ' || sqlerrm || '] ', '[family_portal_scope_regression.sql:71 failure (message had a NULL part)]');
  end;

  -- S3: Client Management → Family Portal's read (scope + nomination columns) works too.
  begin
    execute format('select count(*) from (select id, tenant_id, client_id, user_id, name, email, relationship, is_active, last_login, approval_status, '
                   'verified_at, revoked_at, expires_at, created_at, access_scope, access_scope_set_at, nominated_by, nominated_at, nomination_note '
                   'from public.family_portal_users where client_id = %L) x', v_client) into v_n;
    if v_n <> 3 then fails := fails || coalesce('[S3a family tab read ' || v_n || ' rows] ', '[family_portal_scope_regression.sql:79 failure (message had a NULL part)]'); end if;
  exception when insufficient_privilege then
    fails := fails || coalesce('[S3 family tab read refused: ' || sqlerrm || '] ', '[family_portal_scope_regression.sql:81 failure (message had a NULL part)]');
  end;

  -- S4: the token material stays unreadable.
  begin
    execute 'select access_token_hash from public.family_portal_users limit 1';
    fails := fails || coalesce('[S4 token hash readable] ', '[family_portal_scope_regression.sql:87 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- S5: another tenant's manager sees none of these contacts (RLS unchanged).
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.family_portal_users where tenant_id = v_ta;
  if v_n <> 0 then fails := fails || coalesce('[S5 other tenant sees ' || v_n || ' contacts] ', '[family_portal_scope_regression.sql:93 failure (message had a NULL part)]'); end if;

  -- S6: a family member reads their own sharing scope.
  perform set_config('request.jwt.claims', json_build_object('sub', v_karen_u, 'role', 'authenticated')::text, true);
  begin
    select access_scope into v_scope from public.family_portal_users where id = v_karen;
    if v_scope is distinct from 'full' then fails := fails || coalesce('[S6 own scope read as ' || coalesce(v_scope, 'null') || '] ', '[family_portal_scope_regression.sql:99 failure (message had a NULL part)]'); end if;
    select count(*) into v_n from public.family_portal_users where id in (v_ben, v_ann);
    if v_n <> 0 then fails := fails || coalesce('[S6b family sees other contacts] ', '[family_portal_scope_regression.sql:101 failure (message had a NULL part)]'); end if;
  exception when insufficient_privilege then
    fails := fails || coalesce('[S6 family cannot read own scope: ' || sqlerrm || '] ', '[family_portal_scope_regression.sql:103 failure (message had a NULL part)]');
  end;

  perform set_config('role', 'postgres', true);
  reset role;
  if fails is distinct from '' then
    raise exception 'FAMILY PORTAL SCOPE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'family portal scope regression: all checks passed';
end $$;

rollback;
