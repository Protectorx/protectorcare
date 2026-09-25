-- Billing runs by funding type (20260927150000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_emp uuid; v_ndia uuid; v_pm uuid; v_sm uuid; v_aged uuid; v_unset uuid;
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
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'BR Unset', 'ndis', 'active') returning id into v_unset;

  -- NDIA: a draft claim (and one for the plan-managed client, which an NDIA run must not take)
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, total, claim_date, status)
  values (v_t, v_ndia, '01_011_0107_1_1', 100, v_d, 'draft'), (v_t, v_pm, '01_011_0107_1_1', 999, v_d, 'draft');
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
  -- delivered but unbilled, for a client with no funding type
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status) values (v_t, v_unset, v_d, '13:00', '16:00', 'completed');

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_ov := public.billing_ops_overview();
  if (v_ov->'ready'->'ndia_claim'->>'value')::numeric <> 100 then fails := fails || '[O1 ndia ' || (v_ov->'ready'->'ndia_claim')::text || '] '; end if;
  if (v_ov->'ready'->'plan_managed_invoices'->>'value')::numeric <> 200 then fails := fails || '[O2 pm ' || (v_ov->'ready'->'plan_managed_invoices')::text || '] '; end if;
  if (v_ov->'ready'->'self_managed_invoices'->>'value')::numeric <> 50 then fails := fails || '[O3 sm ' || (v_ov->'ready'->'self_managed_invoices')::text || '] '; end if;
  if (v_ov->'ready'->'aged_care_statements'->>'value')::numeric <> 300 then fails := fails || '[O4 aged ' || (v_ov->'ready'->'aged_care_statements')::text || '] '; end if;
  if (v_ov->'self_managed_overdue'->>'count')::int <> 1 then fails := fails || '[O5 overdue ' || (v_ov->'self_managed_overdue')::text || '] '; end if;
  if (v_ov->'unbilled'->'unset'->>'hours')::numeric <> 3.0 then fails := fails || '[O6 unbilled ' || (v_ov->'unbilled')::text || '] '; end if;
  if (v_ov->'exceptions'->>'clients_without_funding_type')::int <> 1 then fails := fails || '[O7 unset clients] '; end if;

  -- runs: NDIA takes only NDIA-managed claims; the same items can't be batched twice
  v_j := public.create_billing_run('ndia_claim', v_d - 7, current_date);
  v_run := (v_j->>'id')::uuid;
  if (v_j->>'items')::int <> 1 or (v_j->>'value')::numeric <> 100 then fails := fails || '[R1 ndia run ' || v_j::text || '] '; end if;
  begin
    perform public.create_billing_run('ndia_claim', v_d - 7, current_date);
    fails := fails || '[R2 double batch] ';
  exception when others then if sqlerrm <> 'nothing_to_bill' then fails := fails || '[R2 unexpected: ' || sqlerrm || '] '; end if; end;
  v_j := public.create_billing_run('plan_managed_invoices', v_d - 7, current_date);
  if (v_j->>'value')::numeric <> 200 then fails := fails || '[R3 pm run ' || v_j::text || '] '; end if;
  v_j := public.create_billing_run('aged_care_statements', v_d - 7, current_date);
  if (v_j->>'value')::numeric <> 300 then fails := fails || '[R4 aged run ' || v_j::text || '] '; end if;
  begin
    perform public.create_billing_run('self_managed_invoices', v_d, current_date + 1);
    fails := fails || '[R5 future period] ';
  exception when others then if sqlerrm <> 'period_in_future' then fails := fails || '[R5 unexpected: ' || sqlerrm || '] '; end if; end;

  -- status flow; cancelling a queued run releases its items
  begin
    perform public.set_billing_run_status(v_run, 'completed');
    fails := fails || '[S1 skipped sent] ';
  exception when others then if sqlerrm <> 'invalid_transition' then fails := fails || '[S1 unexpected: ' || sqlerrm || '] '; end if; end;
  perform public.set_billing_run_status(v_run, 'cancelled');
  v_j := public.create_billing_run('ndia_claim', v_d - 7, current_date);
  if (v_j->>'items')::int <> 1 then fails := fails || '[S2 not released ' || v_j::text || '] '; end if;
  v_run := (v_j->>'id')::uuid;
  perform public.set_billing_run_status(v_run, 'sent');
  perform public.set_billing_run_status(v_run, 'completed');
  begin
    perform public.set_billing_run_status(v_run, 'sent');
    fails := fails || '[S3 closed run moved] ';
  exception when others then if sqlerrm <> 'run_closed' then fails := fails || '[S3 unexpected: ' || sqlerrm || '] '; end if; end;

  -- workers can't see or run billing; direct writes refused
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  if public.billing_ops_overview() is not null then fails := fails || '[X1 worker sees overview] '; end if;
  begin
    perform public.create_billing_run('self_managed_invoices', v_d - 7, current_date);
    fails := fails || '[X2 worker ran billing] ';
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || '[X2 unexpected: ' || sqlerrm || '] '; end if; end;
  select count(*) into v_n from public.billing_runs;
  if v_n <> 0 then fails := fails || '[X3 worker reads runs ' || v_n || '] '; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    update public.billing_runs set value = 1 where id = v_run;
    fails := fails || '[X4 direct update] ';
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails <> '' then raise exception 'billing runs regression failed: %', fails; end if;
  raise notice 'billing runs regression: all checks passed';
end $$;

rollback;
