-- Billing runs by funding type (20260927150000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_emp uuid; v_ndia uuid; v_pm uuid; v_sm uuid; v_aged uuid; v_pm2 uuid;
  v_s1 uuid; v_s2 uuid; v_s3 uuid; v_d date := current_date - 3; v_ov jsonb; v_j jsonb; v_run uuid; v_n int;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('BR Co', 'br-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_mgr := gen_random_uuid(); v_emp := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'br-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'BR Manager'), (v_emp, v_t, 'BR Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_emp, 'employee') on conflict do nothing;
  -- claims are only accepted from verified registered providers
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_t, 'ndis', 'registered', now()), (v_t, 'aged_care', 'registered', now());

  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_t, 'BR NDIA', 'ndis', 'active', 'ndia_managed') returning id into v_ndia;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_t, 'BR PM', 'ndis', 'active', 'plan_managed') returning id into v_pm;
  insert into public.clients (tenant_id, name, segment, status, plan_management_type) values (v_t, 'BR SM', 'ndis', 'active', 'self_managed') returning id into v_sm;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'BR Aged', 'aged_care', 'active') returning id into v_aged;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'BR PM Two', 'ndis', 'active') returning id into v_pm2;  -- plan_managed by default

  -- NDIA: a draft claim (and one for the plan-managed client, which an NDIA run must not take)
  -- (a draft's total is quantity x unit price, set by the server: 20261224094900_ndis_claim_money_server_side)
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status)
  values (v_t, v_ndia, '01_011_0107_1_1', 1, 100, 100, v_d, 'draft'), (v_t, v_pm, '01_011_0107_1_1', 1, 999, 999, v_d, 'draft');
  -- plan-managed: draft invoice from a shift; self-managed: one draft + one overdue
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status) values (v_t, v_pm, v_d, '09:00', '11:00', 'completed') returning id into v_s1;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status) values (v_t, v_sm, v_d, '09:00', '10:00', 'completed') returning id into v_s2;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status) values (v_t, v_sm, current_date - 40, '09:00', '10:00', 'completed') returning id into v_s3;
  insert into public.invoices (tenant_id, invoice_number, status, total, issued_date, source_type, source_id)
  values (v_t, 'BR-1', 'draft', 200, v_d, 'client_shift', v_s1),
         (v_t, 'BR-2', 'draft', 50, v_d, 'client_shift', v_s2),
         (v_t, 'BR-3', 'sent', 70, current_date - 40, 'client_shift', v_s3);
  update public.invoices set due_date = current_date - 14 where tenant_id = v_t and invoice_number = 'BR-3';
  -- aged care: a draft statement line
  insert into public.aged_care_claims (tenant_id, client_id, total, service_date_from, service_date_to, status)
  values (v_t, v_aged, 300, v_d, v_d, 'draft');
  -- delivered but not yet billed (plan-managed; the other plan-managed shift has its invoice)
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status) values (v_t, v_pm2, v_d, '13:00', '16:00', 'completed');

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_ov := public.billing_ops_overview();
  if (v_ov->'ready'->'ndia_claim'->>'value')::numeric is distinct from 100 then fails := fails || coalesce('[O1 ndia ' || coalesce((v_ov->'ready'->'ndia_claim')::text, 'null') || '] ', '[billing_runs_regression.sql:51 failure (message had a NULL part)]'); end if;
  if (v_ov->'ready'->'plan_managed_invoices'->>'value')::numeric is distinct from 200 then fails := fails || coalesce('[O2 pm ' || coalesce((v_ov->'ready'->'plan_managed_invoices')::text, 'null') || '] ', '[billing_runs_regression.sql:52 failure (message had a NULL part)]'); end if;
  if (v_ov->'ready'->'self_managed_invoices'->>'value')::numeric is distinct from 50 then fails := fails || coalesce('[O3 sm ' || coalesce((v_ov->'ready'->'self_managed_invoices')::text, 'null') || '] ', '[billing_runs_regression.sql:53 failure (message had a NULL part)]'); end if;
  if (v_ov->'ready'->'aged_care_statements'->>'value')::numeric is distinct from 300 then fails := fails || coalesce('[O4 aged ' || coalesce((v_ov->'ready'->'aged_care_statements')::text, 'null') || '] ', '[billing_runs_regression.sql:54 failure (message had a NULL part)]'); end if;
  if (v_ov->'self_managed_overdue'->>'count')::int is distinct from 1 then fails := fails || coalesce('[O5 overdue ' || coalesce((v_ov->'self_managed_overdue')::text, 'null') || '] ', '[billing_runs_regression.sql:55 failure (message had a NULL part)]'); end if;
  if (v_ov->'unbilled'->'plan_managed'->>'hours')::numeric is distinct from 3.0 or (v_ov->'unbilled') ? 'self_managed' then
    fails := fails || coalesce('[O6 unbilled ' || coalesce((v_ov->'unbilled')::text, 'null') || '] ', '[billing_runs_regression.sql:57 failure (message had a NULL part)]');
  end if;

  -- runs: NDIA takes only NDIA-managed claims; the same items can't be batched twice
  v_j := public.create_billing_run('ndia_claim', v_d - 7, current_date);
  v_run := (v_j->>'id')::uuid;
  if (v_j->>'items')::int is distinct from 1 or (v_j->>'value')::numeric is distinct from 100 then fails := fails || coalesce('[R1 ndia run ' || coalesce(v_j::text, 'null') || '] ', '[billing_runs_regression.sql:63 failure (message had a NULL part)]'); end if;
  begin
    perform public.create_billing_run('ndia_claim', v_d - 7, current_date);
    fails := fails || coalesce('[R2 double batch] ', '[billing_runs_regression.sql:66 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'nothing_to_bill' then fails := fails || coalesce('[R2 unexpected: ' || sqlerrm || '] ', '[billing_runs_regression.sql:67 failure (message had a NULL part)]'); end if; end;
  v_j := public.create_billing_run('plan_managed_invoices', v_d - 7, current_date);
  if (v_j->>'value')::numeric is distinct from 200 then fails := fails || coalesce('[R3 pm run ' || coalesce(v_j::text, 'null') || '] ', '[billing_runs_regression.sql:69 failure (message had a NULL part)]'); end if;
  v_j := public.create_billing_run('aged_care_statements', v_d - 7, current_date);
  if (v_j->>'value')::numeric is distinct from 300 then fails := fails || coalesce('[R4 aged run ' || coalesce(v_j::text, 'null') || '] ', '[billing_runs_regression.sql:71 failure (message had a NULL part)]'); end if;
  begin
    perform public.create_billing_run('self_managed_invoices', v_d, (now() at time zone public.tenant_tz(v_t))::date + 1);  -- tomorrow where the organisation is (Q09)
    fails := fails || coalesce('[R5 future period] ', '[billing_runs_regression.sql:74 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'period_in_future' then fails := fails || coalesce('[R5 unexpected: ' || sqlerrm || '] ', '[billing_runs_regression.sql:75 failure (message had a NULL part)]'); end if; end;

  -- status flow; cancelling a queued run releases its items
  begin
    perform public.set_billing_run_status(v_run, 'completed');
    fails := fails || coalesce('[S1 skipped sent] ', '[billing_runs_regression.sql:80 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_transition' then fails := fails || coalesce('[S1 unexpected: ' || sqlerrm || '] ', '[billing_runs_regression.sql:81 failure (message had a NULL part)]'); end if; end;
  perform public.set_billing_run_status(v_run, 'cancelled');
  v_j := public.create_billing_run('ndia_claim', v_d - 7, current_date);
  if (v_j->>'items')::int is distinct from 1 then fails := fails || coalesce('[S2 not released ' || coalesce(v_j::text, 'null') || '] ', '[billing_runs_regression.sql:84 failure (message had a NULL part)]'); end if;
  v_run := (v_j->>'id')::uuid;
  perform public.set_billing_run_status(v_run, 'sent');
  perform public.set_billing_run_status(v_run, 'completed');
  begin
    perform public.set_billing_run_status(v_run, 'sent');
    fails := fails || coalesce('[S3 closed run moved] ', '[billing_runs_regression.sql:90 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'run_closed' then fails := fails || coalesce('[S3 unexpected: ' || sqlerrm || '] ', '[billing_runs_regression.sql:91 failure (message had a NULL part)]'); end if; end;

  -- workers can't see or run billing; direct writes refused
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  if public.billing_ops_overview() is not null then fails := fails || coalesce('[X1 worker sees overview] ', '[billing_runs_regression.sql:95 failure (message had a NULL part)]'); end if;
  begin
    perform public.create_billing_run('self_managed_invoices', v_d - 7, current_date);
    fails := fails || coalesce('[X2 worker ran billing] ', '[billing_runs_regression.sql:98 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[X2 unexpected: ' || sqlerrm || '] ', '[billing_runs_regression.sql:99 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.billing_runs;
  if v_n <> 0 then fails := fails || coalesce('[X3 worker reads runs ' || v_n || '] ', '[billing_runs_regression.sql:101 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    update public.billing_runs set value = 1 where id = v_run;
    fails := fails || coalesce('[X4 direct update] ', '[billing_runs_regression.sql:105 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then raise exception 'billing runs regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'billing runs regression: all checks passed';
end $$;

rollback;
