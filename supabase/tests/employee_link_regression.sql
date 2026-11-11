-- Recruitment → HR auto-link (20260925180000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare v_t uuid; v_mgr uuid; v_w uuid; v_e uuid; v_e2 uuid; v_r uuid; v_email text := 'lk-' || substr(md5(random()::text),1,10) || '@example.test'; fails text := '';
begin
  insert into public.tenants (name, slug) values ('Link', 'lk-' || substr(md5(random()::text),1,8)) returning id into v_t;
  v_mgr := gen_random_uuid(); v_w := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role) values
    (v_mgr, 'lkm-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated'),
    (v_w, v_email, crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'Mgr'), (v_w, v_t, 'New Hire') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_w, 'employee') on conflict do nothing;
  -- Email case differs from the login's: still a match.
  insert into public.employees (tenant_id, full_name, email) values (v_t, 'New Hire', upper(v_email)) returning id into v_e;
  insert into public.employees (tenant_id, full_name, email) values (v_t, 'Dup', v_email) returning id into v_e2;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  if public.link_employee_to_user(v_e) is not null then fails := fails || coalesce('[L1 worker could link] ', '[employee_link_regression.sql:22 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_r := public.link_employee_to_user(v_e);
  if v_r is distinct from v_w then fails := fails || coalesce('[L2 manager link failed] ', '[employee_link_regression.sql:25 failure (message had a NULL part)]'); end if;
  if public.link_employee_to_user(v_e2) is not null then fails := fails || coalesce('[L3 login linked twice] ', '[employee_link_regression.sql:26 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  reset role;
  if (select user_id from public.employees where id = v_e) is distinct from v_w then fails := fails || coalesce('[L4 not persisted] ', '[employee_link_regression.sql:29 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'EMPLOYEE LINK REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'employee link regression: all checks passed';
end $$;

rollback;
