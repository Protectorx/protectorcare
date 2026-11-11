-- NDIS decrypt audit + linking (20260925170000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_other uuid; v_mgr uuid; v_worker uuid; v_c uuid; v_c2 uuid; v_id uuid; v_n int; v_before int;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('NDIS lookup', 'nl-' || substr(md5(random()::text),1,8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('NDIS other', 'no-' || substr(md5(random()::text),1,8)) returning id into v_other;
  v_mgr := gen_random_uuid(); v_worker := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'nl-' || substr(md5(random()::text),1,12) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_worker]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'Mgr'), (v_worker, v_t, 'Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_worker, 'employee') on conflict do nothing;
  -- Written with spaces: the encrypt trigger strips them before encrypting.
  insert into public.clients (tenant_id, name, segment, status, ndis_number) values (v_t, 'NL One', 'ndis', 'active', '43 987 6541') returning id into v_c;
  insert into public.clients (tenant_id, name, segment, status, ndis_number) values (v_other, 'NL Other', 'ndis', 'active', '439876542') returning id into v_c2;

  -- N1: normaliser
  if public.normalize_ndis('43 987-6541') is distinct from '439876541' then fails := fails || coalesce('[N1a normalise] ', '[ndis_lookup_regression.sql:25 failure (message had a NULL part)]'); end if;
  if public.normalize_ndis('4398765410') is not null then fails := fails || coalesce('[N1b 10 digits accepted] ', '[ndis_lookup_regression.sql:26 failure (message had a NULL part)]'); end if;

  -- N2: the public intake link now works (service role, explicit tenant), matches spaced input,
  -- never crosses tenants, and is logged
  select count(*) into v_before from public.audit_logs where entity_id = v_c and action = 'client_ndis_lookup';
  v_id := public.svc_resolve_client_by_ndis(v_t, '43 987 6541');
  if v_id is distinct from v_c then fails := fails || coalesce('[N2a intake link failed] ', '[ndis_lookup_regression.sql:32 failure (message had a NULL part)]'); end if;
  if public.svc_resolve_client_by_ndis(v_t, '439876542') is not null then fails := fails || coalesce('[N2b crossed tenants] ', '[ndis_lookup_regression.sql:33 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where entity_id = v_c and action = 'client_ndis_lookup';
  if v_n <> v_before + 1 then fails := fails || coalesce('[N2c lookup not logged] ', '[ndis_lookup_regression.sql:35 failure (message had a NULL part)]'); end if;

  -- N3: service decrypts are logged
  select count(*) into v_before from public.audit_logs where entity_id = v_c and action in ('client_pii_decrypt', 'client_pii_match');
  perform * from public.svc_client_pii(v_c);
  perform * from public.match_clients_by_pii('439876541', null);
  select count(*) into v_n from public.audit_logs where entity_id = v_c and action in ('client_pii_decrypt', 'client_pii_match');
  if v_n < v_before + 2 then fails := fails || coalesce('[N3 service decrypts not logged] ', '[ndis_lookup_regression.sql:42 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  -- N4: staff lookup is manager+; a worker gets nothing
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  if public.resolve_client_by_ndis('439876541') is not null then fails := fails || coalesce('[N4a worker resolved a participant] ', '[ndis_lookup_regression.sql:47 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.decrypt_clients_ndis(array[v_c]);
  if v_n <> 0 then fails := fails || coalesce('[N4b worker decrypted] ', '[ndis_lookup_regression.sql:49 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  if public.resolve_client_by_ndis('43 987 6541') is distinct from v_c then fails := fails || coalesce('[N4c manager lookup failed] ', '[ndis_lookup_regression.sql:51 failure (message had a NULL part)]'); end if;

  -- N5: batched export decrypt — own tenant only, real value back
  select count(*) into v_n from public.decrypt_clients_ndis(array[v_c, v_c2]) d where d.ndis_number = '439876541' and d.client_id = v_c;
  if v_n <> 1 then fails := fails || coalesce('[N5a batch decrypt missing own client] ', '[ndis_lookup_regression.sql:55 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.decrypt_clients_ndis(array[v_c2]);
  if v_n <> 0 then fails := fails || coalesce('[N5b batch decrypt crossed tenants] ', '[ndis_lookup_regression.sql:57 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'postgres', true);
  reset role;
  if fails is distinct from '' then
    raise exception 'NDIS LOOKUP REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'ndis lookup regression: all checks passed';
end $$;

rollback;
