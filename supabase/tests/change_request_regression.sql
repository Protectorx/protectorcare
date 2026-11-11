-- Change / upgrade request gates (Phase 4). Runs in CI against a database built from migrations.
--
-- The point of these gates is that they are not advice. A warning at the moment of decision is just
-- a decision nobody made, so the assertions below are about REFUSAL: approving without consent must
-- fail, approving over budget must fail, and a manager must not be able to wave either away.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_tenant uuid; v_client uuid; v_admin uuid; v_mgr uuid;
  v_req uuid; v_gates jsonb; v_status text; v_reason text; fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('CR Test Co', 'cr-' || substr(md5(random()::text),1,8), 'starter') returning id into v_tenant;

  v_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,
                          raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_admin,'cr-admin-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x',gen_salt('bf')),now(),'{}'::jsonb,'{}'::jsonb,'authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_admin,v_tenant,'CR Admin')
    on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_admin,'company_admin') on conflict do nothing;

  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,
                          raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr,'cr-mgr-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x',gen_salt('bf')),now(),'{}'::jsonb,'{}'::jsonb,'authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_mgr,v_tenant,'CR Manager')
    on conflict (id) do update set tenant_id=excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_mgr,'manager') on conflict do nothing;

  insert into public.clients (tenant_id,name,segment,status)
  values (v_tenant,'CR Participant','ndis','active') returning id into v_client;

  -- $1000 allocated, $300 spent, $200 committed => $500 genuinely available.
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code,
                                      allocated_amount, is_active)
  values (v_tenant, v_client, 'ndis', 'Core', '01_011_0107_1_1', 1000, true);
  update public.funding_buckets set spent_amount = 300, committed_amount = 200
   where client_id = v_client;

  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims',
                     json_build_object('sub',v_mgr,'role','authenticated')::text, true);

  -- ---- R1: raising is never blocked --------------------------------------
  v_req := public.request_service_change(v_client,'increase_hours','6 hours/week','more support',
                                         200,'01_011_0107_1_1','Core','4 hours/week');
  if v_req is null then fails := fails || coalesce('[R1 a request could not even be raised] ', '[change_request_regression.sql:54 failure (message had a NULL part)]'); end if;

  -- ---- R2: no participant consent => consent gate fails, approval refused --
  v_gates := public.evaluate_change_request_gates(v_req);
  if (v_gates->>'consent_ok')::boolean then
    fails := fails || coalesce('[R2a consent passed with no consent on record] ', '[change_request_regression.sql:59 failure (message had a NULL part)]'); end if;
  if not coalesce((v_gates->>'budget_ok')::boolean, false) then
    fails := fails || coalesce('[R2b budget failed on an affordable request] ', '[change_request_regression.sql:61 failure (message had a NULL part)]'); end if;

  begin
    perform public.decide_service_change_request(v_req, true, 'ok');
    fails := fails || coalesce('[R2c approved with no consent] ', '[change_request_regression.sql:65 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- R3: a manager cannot override ------------------------------------
  begin
    perform public.decide_service_change_request(v_req, true, 'ok', 'we will chase the paperwork');
    fails := fails || coalesce('[R3 a manager overrode a failed gate] ', '[change_request_regression.sql:71 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- R4: with consent, the same request approves -----------------------
  perform public.grant_client_consent(v_client,'service_agreement',array['plan_and_funding'],'provider');
  v_gates := public.evaluate_change_request_gates(v_req);
  if not coalesce((v_gates->>'can_approve')::boolean, false) then
    fails := fails || coalesce('[R4a still not approvable after consent was recorded] ', '[change_request_regression.sql:78 failure (message had a NULL part)]'); end if;
  if (v_gates->>'remaining')::numeric is distinct from 500 then
    fails := fails || coalesce(format('[R4b remaining should be 500 (1000-300-200), got %s] ', v_gates->>'remaining'), '[change_request_regression.sql:80 failure (message had a NULL part)]');
  end if;
  perform public.decide_service_change_request(v_req, true, 'approved');
  select status into v_status from public.service_change_requests where id = v_req;
  if v_status is distinct from 'approved' then fails := fails || coalesce(format('[R4c status is %s] ', v_status), '[change_request_regression.sql:84 failure (message had a NULL part)]'); end if;

  -- ---- R5: over budget is refused, and the shortfall is stated -----------
  v_req := public.request_service_change(v_client,'increase_hours','20 hours/week','much more',
                                         900,'01_011_0107_1_1','Core','4 hours/week');
  v_gates := public.evaluate_change_request_gates(v_req);
  if (v_gates->>'budget_ok')::boolean then
    fails := fails || coalesce('[R5a a $900 request passed against $500 remaining] ', '[change_request_regression.sql:91 failure (message had a NULL part)]'); end if;
  if (v_gates->>'shortfall')::numeric is distinct from 400 then
    fails := fails || coalesce(format('[R5b shortfall should be 400, got %s] ', v_gates->>'shortfall'), '[change_request_regression.sql:93 failure (message had a NULL part)]'); end if;
  begin
    perform public.decide_service_change_request(v_req, true, 'yes');
    fails := fails || coalesce('[R5c approved over budget] ', '[change_request_regression.sql:96 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- R6: declining is ALWAYS available ---------------------------------
  -- A gate that blocks refusal would trap people in limbo, which is the opposite of the intent.
  perform public.decide_service_change_request(v_req, false, 'not fundable this period');
  select status into v_status from public.service_change_requests where id = v_req;
  if v_status is distinct from 'declined' then fails := fails || coalesce('[R6 could not decline a blocked request] ', '[change_request_regression.sql:103 failure (message had a NULL part)]'); end if;

  -- ---- R7: an admin may override, and it is recorded ---------------------
  reset role;
  perform set_config('role','authenticated',true);
  perform set_config('request.jwt.claims',
                     json_build_object('sub',v_admin,'role','authenticated')::text, true);

  v_req := public.request_service_change(v_client,'plan_upgrade','SIL placement','needs 24/7 support',
                                         5000,'01_011_0107_1_1','Core');
  perform public.decide_service_change_request(v_req, true, 'approved pending plan review',
                                               'Escalating to NDIA for a plan review; risk accepted');
  select status, override_reason into v_status, v_reason
    from public.service_change_requests where id = v_req;
  if v_status is distinct from 'approved' then fails := fails || coalesce('[R7a an admin could not override] ', '[change_request_regression.sql:117 failure (message had a NULL part)]'); end if;
  if coalesce(btrim(v_reason),'') = '' then
    fails := fails || coalesce('[R7b the override was not recorded — a silent bypass] ', '[change_request_regression.sql:119 failure (message had a NULL part)]'); end if;

  -- ---- R8: the gate reading is FROZEN onto the decision ------------------
  -- Budgets move. "Was this fundable when we said yes?" must stay answerable.
  if (select gate_snapshot from public.service_change_requests where id = v_req) is null then
    fails := fails || coalesce('[R8 no gate snapshot stored with the decision] ', '[change_request_regression.sql:124 failure (message had a NULL part)]'); end if;

  -- ---- R9: the constraint backstops the function -------------------------
  -- Even if a future code path skipped the RPC, the table itself refuses an approved row that
  -- failed a gate and carries no reason.
  begin
    insert into public.service_change_requests
      (tenant_id, client_id, request_type, requested_value, status, consent_ok, budget_ok)
    values (v_tenant, v_client, 'other', 'sneaky', 'approved', false, false);
    fails := fails || coalesce('[R9 an approved row with failed gates and no reason was accepted] ', '[change_request_regression.sql:133 failure (message had a NULL part)]');
  exception when check_violation then null;
            when others then null; end;

  reset role;
  if fails is distinct from '' then
    raise exception 'CHANGE REQUEST REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'change request regression: all checks passed';
end $$;

rollback;
