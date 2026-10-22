-- E2E #16 (cluster b-plan-manager) — 20261019110000_pm_onboarding_upload_policy.sql.
-- An approved plan manager whose profile tenant is their own provisioned workspace (not the tenant the
-- firm's business_entities row lives in) can attach the NDIS plan to an onboarding request and send it.
-- The storage INSERT policy no longer depends on business_entities RLS, and firm isolation still holds.
-- Runs in CI against a database built from migrations; everything is rolled back.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_ws uuid; v_ws2 uuid;
  v_e uuid; v_e2 uuid; v_sc uuid; v_e_off uuid;
  v_owner uuid; v_member uuid; v_other uuid; v_sc_owner uuid; v_off_owner uuid; v_mgr uuid; v_gone uuid; v_aud uuid;
  v_req uuid; v_path text; v_n int; v_ok boolean; v_s text; v_id uuid;
  fails text := '';
begin
  -- ── fixtures ────────────────────────────────────────────────────────────────────────────────────
  -- v_t is the provider (PRTCAS-like) tenant the firms' entity rows live in. Plan-manager owners have
  -- their OWN workspace tenant on their profile (v_ws), exactly like an approved PM in production
  -- (record_onboarding_review → provision_subcontractor_workspace).
  insert into public.tenants (name, slug, plan) values ('PMO provider', 'pmo-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('PMO firm workspace', 'pmow-' || substr(md5(random()::text),1,8), 'business') returning id into v_ws;
  insert into public.tenants (name, slug, plan) values ('PMO other workspace', 'pmow2-' || substr(md5(random()::text),1,8), 'business') returning id into v_ws2;
  v_owner := gen_random_uuid(); v_member := gen_random_uuid(); v_other := gen_random_uuid(); v_sc_owner := gen_random_uuid();
  v_off_owner := gen_random_uuid(); v_mgr := gen_random_uuid(); v_gone := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pmo-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_owner, v_member, v_other, v_sc_owner, v_off_owner, v_mgr, v_gone]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_owner, v_ws, 'PMO Owner'), (v_member, v_ws, 'PMO Member'), (v_other, v_ws2, 'Other firm owner'),
    (v_sc_owner, v_ws2, 'SC owner'), (v_off_owner, v_ws2, 'Inactive firm owner'), (v_mgr, v_t, 'Provider manager'), (v_gone, v_ws, 'Former admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'PMO Plans', 'active') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'PMO Other Plans', 'active') returning id into v_e2;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'support_coordination', 'PMO Coordination', 'active') returning id into v_sc;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'PMO Suspended Plans', 'suspended') returning id into v_e_off;
  insert into public.business_entity_members (entity_id, user_id, role, active) values
    (v_e, v_owner, 'owner', true), (v_e, v_member, 'member', true), (v_e, v_gone, 'admin', false),
    (v_e2, v_other, 'owner', true), (v_sc, v_sc_owner, 'owner', true), (v_e_off, v_off_owner, 'owner', true);

  v_req := gen_random_uuid();
  v_path := v_e || '/' || v_req || '/erin-ndis-plan.pdf';

  -- S0: the scenario is the real one — the owner cannot see their firm's entity row through RLS
  --     (be_tenant_read), which is what made the old policy refuse every upload.
  perform set_config('request.jwt.claims', json_build_object('sub', v_owner, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from public.business_entities where id = v_e;
  execute 'reset role';
  if v_n <> 0 then fails := fails || '[S0 fixture: owner can read the entity row, so the bug scenario is not reproduced] '; end if;

  -- S1: the owner uploads the plan into {entity}/{request}/{file}
  execute 'set local role authenticated';
  begin
    insert into storage.objects (bucket_id, name) values ('pm-onboarding', v_path);
    v_ok := true;
  exception when others then v_ok := false; v_s := sqlerrm; end;
  execute 'reset role';
  if not v_ok then fails := fails || '[S1 owner upload refused: ' || coalesce(v_s, '?') || '] '; end if;

  -- S2: and reads it back (storage's upload reads the row it wrote)
  execute 'set local role authenticated';
  select count(*) into v_n from storage.objects where bucket_id = 'pm-onboarding' and name = v_path;
  execute 'reset role';
  if v_n <> 1 then fails := fails || '[S2 owner cannot read own upload] '; end if;

  -- S3: the request is sent with the plan attached, and the provider's manager can open the plan
  execute 'set local role authenticated';
  begin
    v_id := public.submit_pm_onboarding(_entity_id => v_e, _participant_name => 'Erin Extracted', _plan_file_path => v_path, _request_id => v_req);
    if v_id is distinct from v_req then fails := fails || '[S3a wrong request id] '; end if;
  exception when others then fails := fails || '[S3a submit refused: ' || sqlerrm || '] '; end;
  execute 'reset role';
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  select count(*) into v_n from storage.objects where bucket_id = 'pm-onboarding' and name = v_path;
  execute 'reset role';
  if v_n <> 1 then fails := fails || '[S3b provider manager cannot open the attached plan] '; end if;

  -- S4: isolation — who must NOT be able to upload, and which keys are refused
  for v_s, v_id, v_path in
    select x.label, x.uid, x.path from (values
      ('member (not admin)', v_member, v_e || '/' || gen_random_uuid() || '/p.pdf'),
      ('inactive admin',     v_gone,   v_e || '/' || gen_random_uuid() || '/p.pdf'),
      ('other firm owner into this firm', v_other, v_e || '/' || gen_random_uuid() || '/p.pdf'),
      ('SC owner into own SC entity', v_sc_owner, v_sc || '/' || gen_random_uuid() || '/p.pdf'),
      ('owner of a suspended firm', v_off_owner, v_e_off || '/' || gen_random_uuid() || '/p.pdf'),
      ('owner, no request folder', v_owner, v_e || '/p.pdf'),
      ('owner, request folder not a uuid', v_owner, v_e || '/not-a-request/p.pdf'),
      ('owner, provider tenant folder', v_owner, v_t || '/' || gen_random_uuid() || '/p.pdf'),
      ('provider manager', v_mgr, v_e || '/' || gen_random_uuid() || '/p.pdf')
    ) as x(label, uid, path)
  loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_id, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    begin
      insert into storage.objects (bucket_id, name) values ('pm-onboarding', v_path);
      v_ok := true;
    exception when insufficient_privilege then v_ok := false;
              when others then v_ok := false; fails := fails || '[S4 ' || v_s || ' unexpected: ' || sqlerrm || '] ';
    end;
    execute 'reset role';
    if v_ok then fails := fails || '[S4 upload allowed: ' || v_s || '] '; end if;
  end loop;

  -- S5: the other firm's owner can upload into THEIR firm (isolation is per firm, not a blanket block)
  perform set_config('request.jwt.claims', json_build_object('sub', v_other, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    insert into storage.objects (bucket_id, name) values ('pm-onboarding', v_e2 || '/' || gen_random_uuid() || '/plan.pdf');
    v_ok := true;
  exception when others then v_ok := false; v_s := sqlerrm; end;
  execute 'reset role';
  if not v_ok then fails := fails || '[S5 other firm refused in own folder: ' || coalesce(v_s, '?') || '] '; end if;

  -- S6: an auditor (read-only) cannot upload, even holding an owner membership of the firm
  v_aud := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_aud, 'pmo-aud-' || substr(md5(random()::text),1,8) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_aud, v_ws, 'PMO Auditor')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_aud, 'auditor') on conflict do nothing;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_aud, 'owner', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
  begin
    insert into storage.objects (bucket_id, name) values ('pm-onboarding', v_e || '/' || gen_random_uuid() || '/p.pdf');
    v_ok := true;
  exception when insufficient_privilege then v_ok := false;
            when others then v_ok := false; fails := fails || '[S6 auditor unexpected: ' || sqlerrm || '] ';
  end;
  execute 'reset role';
  if v_ok then fails := fails || '[S6 auditor upload allowed] '; end if;

  -- S7: the helper is callable by signed-in users only, is definer with a pinned search_path, and
  --     answers for the caller only (no caller → false)
  perform set_config('request.jwt.claims', '', true);
  if to_regprocedure('public.pm_onboarding_upload_allowed(text)') is null then
    fails := fails || '[S7 helper pm_onboarding_upload_allowed(text) missing] ';
  else
    if has_function_privilege('anon', 'public.pm_onboarding_upload_allowed(text)', 'execute') then fails := fails || '[S7a anon can execute helper] '; end if;
    if not has_function_privilege('authenticated', 'public.pm_onboarding_upload_allowed(text)', 'execute') then fails := fails || '[S7b authenticated cannot execute helper] '; end if;
    if (select prosecdef from pg_proc where oid = 'public.pm_onboarding_upload_allowed(text)'::regprocedure) is not true
       or not exists (select 1 from pg_proc where oid = 'public.pm_onboarding_upload_allowed(text)'::regprocedure
                       and array_to_string(proconfig, ',') like '%search_path=%') then
      fails := fails || '[S7c helper not SECURITY DEFINER with pinned search_path] ';
    end if;
    execute 'select public.pm_onboarding_upload_allowed($1)' into v_ok using v_e || '/' || gen_random_uuid() || '/p.pdf';
    if v_ok then fails := fails || '[S7d no caller but allowed] '; end if;
  end if;

  -- S8: the policy now calls the helper (and no longer joins business_entities under the caller's RLS)
  select pg_get_expr(p.polwithcheck, p.polrelid) into v_s from pg_policy p
   where p.polname = 'pm_onboarding_entity_write' and p.polrelid = 'storage.objects'::regclass;
  if v_s is null or v_s not like '%pm_onboarding_upload_allowed%' or v_s like '%business_entities%' then
    fails := fails || '[S8 policy check: ' || coalesce(v_s, 'missing') || '] ';
  end if;

  if fails <> '' then
    raise exception 'PM ONBOARDING UPLOAD REGRESSION FAILED: %', fails;
  end if;
  raise notice 'pm onboarding upload regression: all checks passed';
end $$;

rollback;
