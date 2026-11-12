-- Cross-organisation function guards (20261028130000_cross_tenant_function_guards). Runs in CI against a
-- database built from migrations; everything is rolled back.
--
-- Pins (A and B are two organisations; mA / mB their managers):
--   F1 client_safety_flags, resolve_shift_engagement, upload_scan_coverage and worker_compliance_gap are not
--      executable by authenticated or anon
--   F2 anon cannot execute has_role / get_user_tenant_id; authenticated still can
--   F3 roster_compliance_gap: mA gets A's worker's gap; mB is refused ('worker not found')
--   F4 roster_compliance_gap: a worker may check themselves even when their profile names another organisation
--   F5 a SECURITY DEFINER caller still reaches worker_compliance_gap as authenticated (worker_capacity_week)
--   F6 evaluate_change_request_gates: mA evaluates A's request; mB gets 'request not found'
--   F7 the storage buckets that exist here carry a size limit

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_ma uuid; v_mb uuid; v_wk uuid; v_client uuid; v_bad uuid; v_self uuid; v_req uuid;
  v_txt text; v_gates jsonb; f text;
  fails text := '';
begin
  -- ---- fixtures ------------------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('XTG A', 'xtg-a-' || substr(md5(random()::text), 1, 8), 'starter')
    returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('XTG B', 'xtg-b-' || substr(md5(random()::text), 1, 8), 'starter')
    returning id into v_b;

  v_ma := gen_random_uuid(); v_mb := gen_random_uuid(); v_wk := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'xtg-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_ma, v_mb, v_wk]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_ma, v_a, 'XTG Manager A'), (v_mb, v_b, 'XTG Manager B'),
                                                                (v_wk, v_b, 'XTG Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_ma, 'manager'), (v_mb, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'XTG Participant', 'ndis', 'active')
    returning id into v_client;
  insert into public.employees (tenant_id, full_name, is_active) values (v_a, 'XTG Expired Worker', true)
    returning id into v_bad;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_a, v_bad, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date - 1, true);
  -- A worker rostered in A whose own profile names B (a subcontractor-held worker, for instance).
  insert into public.employees (tenant_id, full_name, is_active, user_id) values (v_a, 'XTG Self Worker', true, v_wk)
    returning id into v_self;

  -- ---- F1 / F2: grants -------------------------------------------------------------------------------------
  foreach f in array array['public.client_safety_flags(uuid)', 'public.resolve_shift_engagement(uuid)',
                           'public.upload_scan_coverage()', 'public.worker_compliance_gap(uuid,date)'] loop
    if has_function_privilege('authenticated', f, 'execute') then fails := fails || '[F1 authenticated can run ' || f || '] '; end if;
    if has_function_privilege('anon', f, 'execute') then fails := fails || '[F1 anon can run ' || f || '] '; end if;
  end loop;
  foreach f in array array['public.has_role(uuid,public.app_role)', 'public.get_user_tenant_id(uuid)'] loop
    if has_function_privilege('anon', f, 'execute') then fails := fails || '[F2 anon can run ' || f || '] '; end if;
    if not has_function_privilege('authenticated', f, 'execute') then fails := fails || '[F2 authenticated lost ' || f || '] '; end if;
  end loop;

  -- ---- as manager A ----------------------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_ma, 'role', 'authenticated')::text, true);

  -- F3a
  begin
    v_txt := public.roster_compliance_gap(v_bad, current_date);
    if v_txt is null then fails := fails || '[F3a roster_compliance_gap cleared an expired worker for their own manager] '; end if;
  exception when others then
    fails := fails || '[F3a roster_compliance_gap refused the worker''s own manager: ' || sqlerrm || '] ';
  end;

  -- F5: worker_capacity_week (SECURITY DEFINER) still calls worker_compliance_gap for an authenticated caller.
  begin
    select blocked_reason into v_txt from public.worker_capacity_week(current_date) where employee_id = v_bad;
    if v_txt is null or v_txt not like 'Compliance:%' then
      fails := fails || '[F5 worker_capacity_week lost the compliance block: ' || coalesce(v_txt, 'null') || '] ';
    end if;
  exception when others then
    fails := fails || '[F5 worker_capacity_week failed: ' || sqlerrm || '] ';
  end;

  -- F6a: raise a request in A and evaluate it as A's manager.
  v_req := public.request_service_change(v_client, 'increase_hours', '6 hours/week', 'more support',
                                         200, '01_011_0107_1_1', 'Core', '4 hours/week');
  begin
    v_gates := public.evaluate_change_request_gates(v_req);
    if v_gates is null or not (v_gates ? 'can_approve') then fails := fails || '[F6a no gate result for A''s own manager] '; end if;
  exception when others then
    fails := fails || '[F6a evaluate_change_request_gates refused A''s own manager: ' || sqlerrm || '] ';
  end;

  -- ---- as manager B ----------------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mb, 'role', 'authenticated')::text, true);

  -- F3b
  begin
    v_txt := public.roster_compliance_gap(v_bad, current_date);
    fails := fails || '[F3b another organisation''s manager read A''s worker''s compliance gap] ';
  exception when others then
    if sqlerrm <> 'worker not found' then fails := fails || '[F3b unexpected refusal: ' || sqlerrm || '] '; end if;
  end;

  -- F6b
  begin
    v_gates := public.evaluate_change_request_gates(v_req);
    fails := fails || '[F6b another organisation''s manager read A''s change-request gates (funding, consent)] ';
  exception when others then
    if sqlerrm <> 'request not found' then fails := fails || '[F6b unexpected refusal: ' || sqlerrm || '] '; end if;
  end;

  -- F1 in practice: the revoked function refuses a direct call.
  begin
    perform public.client_safety_flags(v_client);
    fails := fails || '[F1b a signed-in user called client_safety_flags directly] ';
  exception when insufficient_privilege then null;
  end;

  -- ---- as the worker (profile names B, employee row in A) --------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_wk, 'role', 'authenticated')::text, true);

  -- F4
  begin
    v_txt := public.roster_compliance_gap(v_self, current_date);
  exception when others then
    fails := fails || '[F4 a worker could not check their own compliance: ' || sqlerrm || '] ';
  end;

  reset role;

  -- ---- F7: storage limits ----------------------------------------------------------------------------------
  select string_agg(id, ', ') into v_txt from storage.buckets
   where id in ('avatars', 'compliance-docs', 'compliance-logos', 'files', 'pm-invoices', 'pm-onboarding',
                'sub-onboarding', 'subcontractor-docs')
     and file_size_limit is null;
  if v_txt is not null then fails := fails || '[F7 buckets without a size limit: ' || v_txt || '] '; end if;

  if fails <> '' then raise exception 'cross-tenant function guards regression FAILED: %', fails; end if;
  raise notice 'cross-tenant function guards regression: PASS (F1-F7)';
end $$;

rollback;
