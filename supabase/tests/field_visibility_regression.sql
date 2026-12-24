-- Role-scoped field visibility (Phase 3 slice 4). Runs in CI against a database built from migrations.
--
-- The TypeScript test pins the UI's restricted list to the migration's revoke list. This one proves
-- the thing that actually matters: that a support worker CANNOT read the restricted columns by going
-- around the UI. If this suite ever passes while a plain `select atsi_status` succeeds, the feature
-- is decoration and the operator has been misled about their compartmentation.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_tenant uuid; v_client uuid; v_worker uuid; v_manager uuid;
  v_txt text; v_json jsonb; fails text := ''; ok boolean;
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('FV Test Co', 'fv-test-' || substr(md5(random()::text),1,8), 'starter')
  returning id into v_tenant;

  v_worker := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_worker, 'fv-worker-' || substr(md5(random()::text),1,8) || '@example.test',
          crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_worker, v_tenant, 'FV Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_worker, 'employee') on conflict do nothing;

  v_manager := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_manager, 'fv-mgr-' || substr(md5(random()::text),1,8) || '@example.test',
          crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_manager, v_tenant, 'FV Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_manager, 'company_admin') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status,
                              atsi_status, country_of_birth, means_test_class, cultural_considerations)
  values (v_tenant, 'FV Participant', 'ndis', 'active',
          'aboriginal', 'Australia', 'full_pension', 'Observes Ramadan')
  returning id into v_client;
  -- since 20261224204700 a worker reads only a client they care for: the support worker is assigned to this one
  insert into public.employees (tenant_id, full_name, user_id, is_active) values (v_tenant, 'FV Worker', v_worker, true);
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active)
  select v_tenant, v_client, e.id, true from public.employees e where e.user_id = v_worker;

  -- ---- F1: the column grant is genuinely gone ----------------------------
  if exists (select 1 from information_schema.column_privileges
              where table_schema='public' and table_name='clients' and grantee='authenticated'
                and privilege_type='SELECT'
                and column_name in ('atsi_status','country_of_birth','means_test_class')) then
    fails := fails || coalesce('[F1 authenticated still holds a SELECT grant on a restricted column] ', '[field_visibility_regression.sql:50 failure (message had a NULL part)]');
  end if;

  -- ---- F2: a worker cannot read them, at all -----------------------------
  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims',
                     json_build_object('sub', v_worker, 'role','authenticated')::text, true);

  begin
    execute 'select atsi_status from public.clients where id=$1' into v_txt using v_client;
    fails := fails || coalesce('[F2a a support worker read atsi_status directly — this feature is theatre] ', '[field_visibility_regression.sql:60 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
            when others then fails := fails || coalesce('[F2a unexpected: ' || SQLERRM || '] ', '[field_visibility_regression.sql:62 failure (message had a NULL part)]');
  end;

  begin
    execute 'select to_jsonb(c) from public.clients c where c.id=$1' into v_json using v_client;
    fails := fails || coalesce('[F2b select * succeeded for a support worker — the revoke is bypassable] ', '[field_visibility_regression.sql:67 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
            when others then fails := fails || coalesce('[F2b unexpected: ' || SQLERRM || '] ', '[field_visibility_regression.sql:69 failure (message had a NULL part)]');
  end;

  -- ---- F3: but they can still do their job -------------------------------
  begin
    execute 'select name from public.clients where id=$1' into v_txt using v_client;
    if v_txt is null then fails := fails || coalesce('[F3 worker cannot read a client name] ', '[field_visibility_regression.sql:75 failure (message had a NULL part)]'); end if;
  exception when others then
    fails := fails || coalesce('[F3 worker lost ordinary client access: ' || SQLERRM || '] ', '[field_visibility_regression.sql:77 failure (message had a NULL part)]');
  end;

  -- ---- F4: the accessor omits rather than nulls --------------------------
  v_json := public.client_record_for_caller(v_client);
  if v_json ? 'atsi_status' then
    fails := fails || coalesce('[F4a the accessor returned atsi_status to a support worker] ', '[field_visibility_regression.sql:83 failure (message had a NULL part)]');
  end if;
  if not coalesce(v_json->'_withheld' @> '["atsi_status"]'::jsonb, false) then
    fails := fails || coalesce('[F4b _withheld does not report atsi_status, so the UI cannot say it is hidden] ', '[field_visibility_regression.sql:86 failure (message had a NULL part)]');
  end if;
  -- Culturally safe care depends on this one being visible.
  if not coalesce(v_json ? 'cultural_considerations', false) then
    fails := fails || coalesce('[F4c cultural_considerations was withheld from a support worker] ', '[field_visibility_regression.sql:90 failure (message had a NULL part)]');
  end if;

  -- ---- F5: a manager sees the restricted fields --------------------------
  reset role;
  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims',
                     json_build_object('sub', v_manager, 'role','authenticated')::text, true);

  v_json := public.client_record_for_caller(v_client);
  if coalesce(v_json->>'atsi_status','') <> 'aboriginal' then
    fails := fails || coalesce('[F5a a company_admin cannot see atsi_status — the rule is too tight] ', '[field_visibility_regression.sql:101 failure (message had a NULL part)]');
  end if;
  if coalesce(v_json->>'means_test_class','') <> 'full_pension' then
    fails := fails || coalesce('[F5b a company_admin cannot see means_test_class] ', '[field_visibility_regression.sql:104 failure (message had a NULL part)]');
  end if;
  if jsonb_array_length(v_json->'_withheld') <> 0 then
    fails := fails || coalesce('[F5c a company_admin was told fields are withheld when none are] ', '[field_visibility_regression.sql:107 failure (message had a NULL part)]');
  end if;

  -- ---- F6: an unruled field stays visible --------------------------------
  -- Rules narrow the default. A field nobody has written a rule for must not silently vanish.
  ok := public.can_see_field('clients', 'a_field_with_no_rule');
  if not coalesce(ok, false) then
    fails := fails || coalesce('[F6 a field with no rule was treated as forbidden] ', '[field_visibility_regression.sql:114 failure (message had a NULL part)]');
  end if;

  reset role;

  if fails is distinct from '' then
    raise exception 'FIELD VISIBILITY REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'field visibility regression: all checks passed';
end $$;

rollback;
