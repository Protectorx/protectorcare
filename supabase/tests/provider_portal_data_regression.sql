-- The provider portal's data (public.ndis_provider_portal_data, called by the provider-portal edge function; board
-- task EDGE1). Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   R1  a provider login gets its own provider, its active allocations (not ended ones) and its remittances: every
--       one of its own (from each umbrella organisation that pays it), newest first, and none of another provider's
--   R2  a remittance carries exactly its statement fields (no client_id, shift_id or any other participant or
--       invoice reference; the participants come in their own list)
--   R3  a login that is no provider's gets nothing
--   R5  a provider's active field worker (employees.provider_id) gets that provider's data; one who has left
--       (inactive) or was removed (deleted) gets nothing
--   R4  only the service role may call it: not anon, not a browser login

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_p1 uuid; v_p2 uuid; v_u1 uuid; v_u3 uuid; v_w_on uuid; v_w_off uuid; v_w_gone uuid;
  v_c1 uuid; v_c2 uuid;
  v_r_new uuid; v_r_old uuid; v_r_b uuid; v_r_other uuid;
  v_res jsonb; v_ids uuid[];
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('PP Umbrella A', 'ppa-' || substr(md5(random()::text), 1, 8), 'enterprise') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('PP Umbrella B', 'ppb-' || substr(md5(random()::text), 1, 8), 'enterprise') returning id into v_b;
  insert into ndis.providers (entity_name, status) values ('PP Provider One', 'active') returning id into v_p1;
  insert into ndis.providers (entity_name, status) values ('PP Provider Two', 'active') returning id into v_p2;
  v_u1 := gen_random_uuid(); v_u3 := gen_random_uuid(); v_w_on := gen_random_uuid(); v_w_off := gen_random_uuid(); v_w_gone := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pp-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_u1, v_u3, v_w_on, v_w_off, v_w_gone]) u;
  insert into ndis.provider_users (user_id, provider_id) values (v_u1, v_p1);
  -- Provider Two's field workers, through employees.provider_id: one active, one who left, one removed.
  insert into public.employees (tenant_id, full_name, user_id, is_active, provider_id) values
    (v_a, 'PP Worker On', v_w_on, true, v_p2), (v_a, 'PP Worker Left', v_w_off, false, v_p2);
  insert into public.employees (tenant_id, full_name, user_id, is_active, provider_id, deleted_at) values
    (v_a, 'PP Worker Removed', v_w_gone, true, v_p2, now());
  -- Provider One's allocations: one active, one ended.
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'PP Allocated Participant', 'ndis', 'active') returning id into v_c1;
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'PP Ended Participant', 'ndis', 'active') returning id into v_c2;
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_p1, v_c1, 'active'), (v_p1, v_c2, 'ended');

  insert into public.provider_remittances (tenant_id, provider_id, gross_amount, platform_fee_pct, platform_fee_amount, remittance_amount, status, created_at)
  values (v_a, v_p1, 100, 18, 18, 82, 'pending', now() - interval '1 day') returning id into v_r_new;
  insert into public.provider_remittances (tenant_id, provider_id, gross_amount, platform_fee_pct, platform_fee_amount, remittance_amount, status, created_at)
  values (v_a, v_p1, 50, 18, 9, 41, 'paid', now() - interval '20 days') returning id into v_r_old;
  insert into public.provider_remittances (tenant_id, provider_id, gross_amount, platform_fee_pct, platform_fee_amount, remittance_amount, status, created_at)
  values (v_b, v_p1, 200, 18, 36, 164, 'pending', now() - interval '5 days') returning id into v_r_b;
  insert into public.provider_remittances (tenant_id, provider_id, gross_amount, platform_fee_pct, platform_fee_amount, remittance_amount, status, created_at)
  values (v_a, v_p2, 999, 18, 179.82, 819.18, 'pending', now()) returning id into v_r_other;

  -- ---- R1 / R2 ----------------------------------------------------------------------------------------------------
  v_res := public.ndis_provider_portal_data(v_u1);
  select array_agg((e ->> 'id')::uuid order by o) into v_ids from jsonb_array_elements(v_res -> 'remittances') with ordinality as x(e, o);
  if (v_res -> 'provider' ->> 'id')::uuid is distinct from v_p1
     or (select array_agg((e ->> 'participant_id')::uuid) from jsonb_array_elements(v_res -> 'participants') e) is distinct from array[v_c1] then
    fails := fails || coalesce('[R1a not the login''s own provider: ' || coalesce(v_res::text, '(null)') || '] ', '[R1a failure (message had a NULL part)]');
  end if;
  if v_ids is distinct from array[v_r_new, v_r_b, v_r_old] then
    fails := fails || coalesce('[R1b the remittances are not exactly the provider''s own, newest first: ' || coalesce(v_ids::text, '(none)') || '] ', '[R1b failure (message had a NULL part)]');
  end if;
  if exists (select 1 from jsonb_array_elements(v_res -> 'remittances') e
              where (select array_agg(k order by k) from jsonb_object_keys(e) k)
                    is distinct from array['created_at', 'fee_tier', 'gross_amount', 'id', 'platform_fee_amount', 'platform_fee_pct', 'remittance_amount', 'status'])
     or (select (e ->> 'remittance_amount')::numeric from jsonb_array_elements(v_res -> 'remittances') e where (e ->> 'id')::uuid = v_r_b) is distinct from 164 then
    fails := fails || coalesce('[R2 a remittance names a participant or shift, or lost its amount] ', '[R2 failure (message had a NULL part)]');
  end if;

  -- ---- R3 ---------------------------------------------------------------------------------------------------------
  if public.ndis_provider_portal_data(v_u3) is not null or public.ndis_provider_portal_data(null) is not null then
    fails := fails || coalesce('[R3 a login that is no provider''s got data] ', '[R3 failure (message had a NULL part)]');
  end if;

  -- ---- R5 ---------------------------------------------------------------------------------------------------------
  v_res := public.ndis_provider_portal_data(v_w_on);
  if (v_res -> 'provider' ->> 'id')::uuid is distinct from v_p2
     or (select array_agg((e ->> 'id')::uuid) from jsonb_array_elements(v_res -> 'remittances') e) is distinct from array[v_r_other] then
    fails := fails || coalesce('[R5a an active field worker does not get their provider''s data: ' || coalesce(v_res::text, '(null)') || '] ', '[R5a failure (message had a NULL part)]');
  end if;
  if public.ndis_provider_portal_data(v_w_off) is not null or public.ndis_provider_portal_data(v_w_gone) is not null then
    fails := fails || coalesce('[R5b a field worker who left or was removed still gets the provider''s data] ', '[R5b failure (message had a NULL part)]');
  end if;

  -- ---- R4 ---------------------------------------------------------------------------------------------------------
  if has_function_privilege('anon', 'public.ndis_provider_portal_data(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public.ndis_provider_portal_data(uuid)', 'execute')
     or not has_function_privilege('service_role', 'public.ndis_provider_portal_data(uuid)', 'execute') then
    fails := fails || coalesce('[R4 ndis_provider_portal_data is callable by a browser login, or not by the service role] ', '[R4 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'provider_portal_data_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'provider_portal_data_regression PASS';
end $$;

rollback;
