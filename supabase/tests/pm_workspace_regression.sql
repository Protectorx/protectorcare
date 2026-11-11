-- Plan manager workspace (20260926120000): price-limit validation, onboarding requests to the
-- provider, and partner notifications. Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_p uuid; v_e uuid; v_sc uuid; v_admin uuid; v_x uuid; v_mgr uuid; v_scm uuid; v_inv uuid; v_req uuid; v_req2 uuid;
  v_client uuid; v_n int; v_s text; v_rfs uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('PMW tenant', 'pmw-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_admin := gen_random_uuid(); v_x := gen_random_uuid(); v_mgr := gen_random_uuid(); v_scm := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pmw-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_x, v_mgr, v_scm]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, null, 'PM Admin'), (v_x, null, 'Other'), (v_mgr, v_t, 'Manager'), (v_scm, null, 'SC')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PMW Participant', 'ndis', 'active') returning id into v_p;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'Precision PM', 'active') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'support_coordination', 'Clear Path SC', 'active') returning id into v_sc;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_admin, 'owner', true), (v_sc, v_scm, 'owner', true);
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_t, v_p, v_e, 'pm', 'active');

  insert into ndis.papl_catalogue (item_number, item_name, unit, price_national, price_remote, effective_from)
  values ('99_PMW_TEST_1', 'PMW regression item', 'H', 67.56, 94.58, '2020-07-01');
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'INV-PMW-1', 300, 300, 'payable') returning id into v_inv;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, decision)
  values (v_t, v_inv, v_p, v_e, 'pending') on conflict (invoice_id) do update set decision = 'pending', entity_id = excluded.entity_id, participant_id = excluded.participant_id;
  insert into public.invoice_line_items (invoice_id, tenant_id, description, quantity, unit_price, support_item_number, service_date) values
    (v_inv, v_t, 'Within cap', 1, 67.56, '99_PMW_TEST_1', current_date),
    (v_inv, v_t, 'Over cap',   1, 80.00, '99_PMW_TEST_1', current_date),
    (v_inv, v_t, 'Unknown',    1, 50.00, '99_PMW_NOPE_9', current_date),
    (v_inv, v_t, 'No item',    1, 10.00, null, current_date);

  -- N1: the firm's admin was told about the invoice to review
  select count(*) into v_n from public.notifications where user_id = v_admin and link = '/entity?s=claims';
  if v_n < 1 then fails := fails || coalesce('[N1 no invoice notification] ', '[pm_workspace_regression.sql:41 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);

  -- V1: validation classifies each line
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select string_agg(description || '=' || result, ',' order by description) into v_s from public.get_pm_validation(v_e) where invoice_id = v_inv;
  if v_s is distinct from 'No item=no_item,Over cap=over_cap,Unknown=unknown_item,Within cap=pass' then fails := fails || coalesce('[V1 ' || coalesce(v_s, 'null') || '] ', '[pm_workspace_regression.sql:48 failure (message had a NULL part)]'); end if;
  -- V2: an outsider sees nothing
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_pm_validation(v_e);
  if v_n <> 0 then fails := fails || coalesce('[V2 outsider sees validation] ', '[pm_workspace_regression.sql:52 failure (message had a NULL part)]'); end if;

  -- O1: an outsider cannot submit for the firm; the admin can, and the file must be in the request's folder
  begin
    perform public.submit_pm_onboarding(v_e, 'Outsider Pick');
    fails := fails || coalesce('[O1a outsider submitted] ', '[pm_workspace_regression.sql:57 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[O1a unexpected: ' || sqlerrm || '] ', '[pm_workspace_regression.sql:58 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.submit_pm_onboarding(v_e, 'Bad Path', _plan_file_path => 'someone-else/plan.pdf');
    fails := fails || coalesce('[O1b foreign file path accepted] ', '[pm_workspace_regression.sql:62 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_file_path' then fails := fails || coalesce('[O1b unexpected: ' || sqlerrm || '] ', '[pm_workspace_regression.sql:63 failure (message had a NULL part)]'); end if; end;
  v_req := gen_random_uuid();
  perform public.submit_pm_onboarding(v_e, 'Nina New', 'NINA@example.test', null, '1990-02-01', current_date, current_date + 365,
                                      v_e::text || '/' || v_req::text || '/plan.pdf', 'Plan attached', v_req);
  v_req2 := public.submit_pm_onboarding(v_e, 'Dora Decline');
  -- the firm cannot decide its own request
  begin
    perform public.decide_pm_onboarding(v_req, true);
    fails := fails || coalesce('[O1c firm confirmed its own request] ', '[pm_workspace_regression.sql:71 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[O1c unexpected: ' || sqlerrm || '] ', '[pm_workspace_regression.sql:72 failure (message had a NULL part)]'); end if; end;

  -- O2: the provider manager was notified, and confirms: client created + PM engagement active
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where user_id = v_mgr and link = '/portals?tab=pm';
  if v_n <> 2 then fails := fails || coalesce('[O2a manager notifications ' || v_n || '] ', '[pm_workspace_regression.sql:78 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  v_client := public.decide_pm_onboarding(v_req, true);
  select email || '|' || plan_management_type::text into v_s from public.clients where id = v_client and tenant_id = v_t;
  if v_s is distinct from 'nina@example.test|plan_managed' then fails := fails || coalesce('[O2b client ' || coalesce(v_s, 'missing') || '] ', '[pm_workspace_regression.sql:82 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.participant_engagements where participant_id = v_client and entity_id = v_e and service_kind = 'pm' and status = 'active';
  if v_n <> 1 then fails := fails || coalesce('[O2c engagement missing] ', '[pm_workspace_regression.sql:84 failure (message had a NULL part)]'); end if;
  begin
    perform public.decide_pm_onboarding(v_req2, false, null, ' ');
    fails := fails || coalesce('[O2d decline without reason] ', '[pm_workspace_regression.sql:87 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'reason_required' then fails := fails || coalesce('[O2d unexpected: ' || sqlerrm || '] ', '[pm_workspace_regression.sql:88 failure (message had a NULL part)]'); end if; end;
  perform public.decide_pm_onboarding(v_req2, false, null, 'Already plan-managed elsewhere');

  -- O3: the firm hears both decisions
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where user_id = v_admin and link = '/entity?s=pmonboard';
  if v_n <> 2 then fails := fails || coalesce('[O3 firm decision notifications ' || v_n || '] ', '[pm_workspace_regression.sql:94 failure (message had a NULL part)]'); end if;

  -- S1: SC referral notifies the firm; the decision notifies the provider managers
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_rfs := public.refer_participant_to_sc(v_p, v_sc, null);
  perform set_config('request.jwt.claims', json_build_object('sub', v_scm, 'role', 'authenticated')::text, true);
  perform public.decide_sc_request(v_rfs, true, null);
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where user_id = v_scm and link = '/entity?s=rfs';
  if v_n <> 1 then fails := fails || coalesce('[S1a SC not notified] ', '[pm_workspace_regression.sql:104 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Referral accepted';
  if v_n <> 1 then fails := fails || coalesce('[S1b provider not told of acceptance] ', '[pm_workspace_regression.sql:106 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'PM WORKSPACE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'pm workspace regression: all checks passed';
end $$;

rollback;
