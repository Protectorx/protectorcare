-- E2E #1 (20261019120000): reading tenant_groups / tenant_group_members as a signed-in user raised
-- 42P17 "infinite recursion detected in policy". Runs in CI against a database built from
-- migrations; everything is rolled back.
--
-- Pins:
--   G1 the group owner can read its group and every membership row of it (no recursion error)
--   G2 an INVITED tenant sees the group (so it can answer) and only its own membership row
--   G3 an outsider tenant sees neither the group nor any membership row
--   G4 consent still gates the rollup: invited = forbidden, accepted = own line only, owner = all
--   G5 the helpers are not callable by anon / public

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_ta uuid; v_tb uuid; v_tc uuid;
  v_ua uuid := gen_random_uuid(); v_ub uuid := gen_random_uuid(); v_uc uuid := gen_random_uuid();
  v_slug_b text := 'tgb-' || substr(md5(random()::text), 1, 8);
  v_group uuid;
  n int; j jsonb;
  fails text := '';
begin
  insert into public.tenants (name, slug) values ('TG Owner', 'tga-' || substr(md5(random()::text), 1, 8)) returning id into v_ta;
  insert into public.tenants (name, slug) values ('TG Invited', v_slug_b) returning id into v_tb;
  insert into public.tenants (name, slug) values ('TG Outsider', 'tgc-' || substr(md5(random()::text), 1, 8)) returning id into v_tc;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'tg-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_ua, v_ub, v_uc]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_ua, v_ta, 'TG Admin A'), (v_ub, v_tb, 'TG Admin B'), (v_uc, v_tc, 'TG Admin C')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_ua, 'company_admin'), (v_ub, 'company_admin'), (v_uc, 'company_admin') on conflict do nothing;

  -- ---- owner creates a group and invites B ---------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ua, 'role', 'authenticated')::text, true);
  v_group := public.create_tenant_group('TG Regression Group');
  perform public.invite_tenant_to_group(v_group, v_slug_b);

  -- ---- G1 owner reads both tables ------------------------------------------------------------------
  begin
    select count(*) into n from public.tenant_groups where id = v_group;
    if n <> 1 then fails := fails || '[G1a owner sees ' || n || ' groups (want 1)] '; end if;
    select count(*) into n from public.tenant_group_members where group_id = v_group;
    if n <> 2 then fails := fails || '[G1b owner sees ' || n || ' membership rows (want 2)] '; end if;
    -- The query the page actually sends: every visible group, then the caller's own memberships.
    select count(*) into n from public.tenant_groups;
    if n <> 1 then fails := fails || '[G1c owner sees ' || n || ' groups in an unfiltered read (want 1)] '; end if;
  exception when others then
    fails := fails || '[G1 owner read failed: ' || sqlstate || ' ' || sqlerrm || '] ';
  end;

  -- ---- G2 invited tenant ---------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_ub, 'role', 'authenticated')::text, true);
  begin
    select count(*) into n from public.tenant_groups where id = v_group;
    if n <> 1 then fails := fails || '[G2a invited tenant sees ' || n || ' groups (want 1)] '; end if;
    select count(*) into n from public.tenant_group_members where group_id = v_group;
    if n <> 1 then fails := fails || '[G2b invited tenant sees ' || n || ' membership rows (want only its own)] '; end if;
    select count(*) into n from public.tenant_group_members where group_id = v_group and tenant_id = v_ta;
    if n <> 0 then fails := fails || '[G2c invited tenant can read the owner''s membership row] '; end if;
  exception when others then
    fails := fails || '[G2 invited read failed: ' || sqlstate || ' ' || sqlerrm || '] ';
  end;

  -- ---- G4a invited (not yet accepted) => no rollup -------------------------------------------------
  begin
    perform public.group_rollup(v_group, null, null);
    fails := fails || '[G4a an invited tenant got a rollup before consenting] ';
  exception when others then
    if sqlerrm not like 'forbidden%' then fails := fails || '[G4a unexpected: ' || sqlerrm || '] '; end if;
  end;

  -- ---- G3 outsider ---------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_uc, 'role', 'authenticated')::text, true);
  begin
    select count(*) into n from public.tenant_groups where id = v_group;
    if n <> 0 then fails := fails || '[G3a outsider sees the group] '; end if;
    select count(*) into n from public.tenant_group_members where group_id = v_group;
    if n <> 0 then fails := fails || '[G3b outsider sees ' || n || ' membership rows] '; end if;
    if public._tenant_group_owned_by_my_tenant(v_group) or public._tenant_group_has_my_tenant(v_group) then
      fails := fails || '[G3c helper says the outsider belongs to the group] ';
    end if;
  exception when others then
    fails := fails || '[G3 outsider read failed: ' || sqlstate || ' ' || sqlerrm || '] ';
  end;

  -- ---- G4b accepted member sees only its own line; G4c owner sees both ------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_ub, 'role', 'authenticated')::text, true);
  perform public.respond_to_group_invite(v_group, true);
  j := public.group_rollup(v_group, null, null);
  if jsonb_array_length(j->'members') <> 1 or (j->'members'->0->>'tenant_id')::uuid <> v_tb then
    fails := fails || '[G4b member rollup is not just its own line: ' || (j->'members')::text || '] ';
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ua, 'role', 'authenticated')::text, true);
  j := public.group_rollup(v_group, null, null);
  if jsonb_array_length(j->'members') <> 2 then
    fails := fails || '[G4c owner rollup has ' || jsonb_array_length(j->'members') || ' lines (want 2)] ';
  end if;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- G5 grants -----------------------------------------------------------------------------------
  if has_function_privilege('anon', 'public._tenant_group_owned_by_my_tenant(uuid)', 'execute')
     or has_function_privilege('anon', 'public._tenant_group_has_my_tenant(uuid)', 'execute') then
    fails := fails || '[G5 anon can execute a tenant-group RLS helper] ';
  end if;

  if fails <> '' then raise exception 'tenant_groups RLS regression FAILED: %', fails; end if;
  raise notice 'tenant_groups RLS regression: PASS (G1-G5)';
end $$;

rollback;
