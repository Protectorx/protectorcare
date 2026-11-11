-- Job board flow (20260926130000): portal requests become listings, and the people involved are
-- notified at each step. Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t1 uuid; v_p uuid; v_sc uuid; v_u1 uuid; v_mgr uuid; v_fam uuid; v_x uuid;
  v_pr1 uuid; v_e1 uuid; v_req uuid; v_upd uuid; v_l uuid; v_o uuid; v_n int; v_s text;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('JBF Umbrella', 'jbf-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  -- BR-1 (20261002020600): only the PRTCAS platform tenant may hold subcontractors — this scratch
  -- umbrella plays PRTCAS for the length of the (rolled-back) transaction.
  update public.tenants set is_platform = false where is_platform and id <> v_t;
  update public.tenants set is_platform = true where id = v_t;
  insert into public.tenants (name, slug, plan) values ('JBF Sub', 'jbfs-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t1;
  v_sc := gen_random_uuid(); v_u1 := gen_random_uuid(); v_mgr := gen_random_uuid(); v_fam := gen_random_uuid(); v_x := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'jbf-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_sc, v_u1, v_mgr, v_fam, v_x]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_sc, v_t, 'JBF Coordinator'), (v_u1, v_t1, 'JBF Sub Owner'), (v_mgr, v_t, 'JBF Manager'), (v_x, v_t1, 'JBF Outsider')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, city) values (v_t, 'JBF Participant', 'ndis', 'active', 'Northmead') returning id into v_p;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v_t, v_sc, v_p, true);
  insert into ndis.providers (entity_name) values ('JBF Sub') returning id into v_pr1;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'JBF Sub Pty Ltd', 'active', v_pr1, v_t1) returning id into v_e1;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e1, v_u1, 'owner', true);

  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload, message)
  values (v_t, v_p, v_fam, 'family', 'service', '{"service":"Community access"}'::jsonb, 'Saturday afternoons if possible') returning id into v_req;
  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload)
  values (v_t, v_p, v_fam, 'family', 'update_details', '{"fields":{"phone":"1"}}'::jsonb) returning id into v_upd;

  perform set_config('role', 'authenticated', true);

  -- F1: someone outside the tenant cannot convert
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.convert_portal_request_to_listing(v_req, 'Community access · Sat 2 h');
    fails := fails || coalesce('[F1 outsider converted] ', '[job_board_flow_regression.sql:46 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[F1 unexpected: ' || sqlerrm || '] ', '[job_board_flow_regression.sql:47 failure (message had a NULL part)]'); end if; end;

  -- F2: staff convert a service request; a details update is refused; converting twice is refused
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.convert_portal_request_to_listing(v_upd, 'Not a service');
    fails := fails || coalesce('[F2a details update listed] ', '[job_board_flow_regression.sql:53 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_service_request' then fails := fails || coalesce('[F2a unexpected: ' || sqlerrm || '] ', '[job_board_flow_regression.sql:54 failure (message had a NULL part)]'); end if; end;
  v_l := public.convert_portal_request_to_listing(v_req, 'Community access · Sat 2 h', 'weekly', 2);
  begin
    perform public.convert_portal_request_to_listing(v_req, 'Again');
    fails := fails || coalesce('[F2b converted twice] ', '[job_board_flow_regression.sql:58 failure (message had a NULL part)]');
  exception when others then if sqlerrm not in ('request_closed', 'already_listed') then fails := fails || coalesce('[F2b unexpected: ' || sqlerrm || '] ', '[job_board_flow_regression.sql:59 failure (message had a NULL part)]'); end if; end;

  perform set_config('role', 'postgres', true); reset role;
  select source || '|' || status || '|' || coalesce(details, '') into v_s from public.job_board_listings where id = v_l;
  if v_s is distinct from 'family_request|pending_approval|Saturday afternoons if possible' then fails := fails || coalesce('[F2c listing ' || coalesce(v_s, 'missing') || '] ', '[job_board_flow_regression.sql:63 failure (message had a NULL part)]'); end if;
  select status into v_s from public.portal_requests where id = v_req;
  if v_s is distinct from 'actioned' then fails := fails || coalesce('[F2d request left ' || v_s || '] ', '[job_board_flow_regression.sql:65 failure (message had a NULL part)]'); end if;

  -- N1: the coordinator is asked to approve; no subcontractor hears anything yet
  select count(*) into v_n from public.notifications where user_id = v_sc and title = 'Job board approval needed';
  if v_n <> 1 then fails := fails || coalesce('[N1a coordinator notifications ' || v_n || '] ', '[job_board_flow_regression.sql:69 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_u1;
  if v_n <> 0 then fails := fails || coalesce('[N1b subcontractor told before approval] ', '[job_board_flow_regression.sql:71 failure (message had a NULL part)]'); end if;

  -- N2: approval offers it; the subcontractor, the raiser and the family requester are told
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_sc, 'role', 'authenticated')::text, true);
  perform public.decide_job_listing(v_l, true, true);
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where user_id = v_u1 and title = 'New job offer' and link = '/provider-portal/jobs';
  if v_n <> 1 then fails := fails || coalesce('[N2a subcontractor offer notifications ' || v_n || '] ', '[job_board_flow_regression.sql:79 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Listed on the job board';
  if v_n <> 1 then fails := fails || coalesce('[N2b raiser not told] ', '[job_board_flow_regression.sql:81 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_fam and title = 'Your request was approved';
  if v_n <> 1 then fails := fails || coalesce('[N2c requester not told] ', '[job_board_flow_regression.sql:83 failure (message had a NULL part)]'); end if;

  -- N3: the subcontractor accepts; the family hears a provider was found
  select id into v_o from public.job_board_offers where listing_id = v_l and entity_id = v_e1;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_u1, 'role', 'authenticated')::text, true);
  perform public.respond_job_offer(v_o, true);
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into v_n from public.notifications where user_id = v_fam and title = 'A provider was found';
  if v_n <> 1 then fails := fails || coalesce('[N3 requester not told of placement] ', '[job_board_flow_regression.sql:92 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'JOB BOARD FLOW REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'job board flow regression: all checks passed';
end $$;

rollback;
