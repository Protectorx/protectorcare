-- Billing row guard, AI metering split, and downgrade module removal. Runs in CI against a database
-- built from migrations (20260925130000, 20260925140000).

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_worker uuid; v_admin uuid; v_bill uuid; v_contract uuid; v_n int; v_s text; v_j jsonb;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Billing guard', 'bg-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_worker := gen_random_uuid(); v_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role) values
    (v_worker, 'bgw-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'),
    (v_admin,  'bga-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_worker, v_t, 'Worker'), (v_admin, v_t, 'Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_worker, 'employee'), (v_admin, 'company_admin') on conflict do nothing;

  -- The billing row, as the webhook (service role / postgres) writes it: flagged automatically.
  insert into public.subscriptions (tenant_id, plan_code, status, stripe_subscription_id)
  values (v_t, 'business', 'active', 'sub_bg_' || substr(md5(random()::text),1,10)) returning id into v_bill;
  select count(*) into v_n from public.subscriptions where id = v_bill and is_platform_billing;
  if v_n <> 1 then fails := fails || coalesce('[B0 billing row not auto-flagged] ', '[billing_row_guard_regression.sql:25 failure (message had a NULL part)]'); end if;
  -- A customer contract.
  insert into public.subscriptions (tenant_id, name, status, recurring_amount) values (v_t, 'Weekly cleaning', 'cancelled', 120) returning id into v_contract;

  perform set_config('role', 'authenticated', true);

  -- B1: a worker cannot forge a paid subscription
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  begin
    insert into public.subscriptions (tenant_id, status, stripe_subscription_id) values (v_t, 'active', 'sub_forged');
    fails := fails || coalesce('[B1 forged billing row inserted] ', '[billing_row_guard_regression.sql:35 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'billing_row_forbidden' then fails := fails || coalesce('[B1 unexpected: ' || sqlerrm || '] ', '[billing_row_guard_regression.sql:36 failure (message had a NULL part)]'); end if; end;

  -- B2: an admin cannot edit or delete the billing row either
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    update public.subscriptions set status = 'active', plan_code = 'enterprise' where id = v_bill;
    get diagnostics v_n = row_count;
    if v_n > 0 then fails := fails || coalesce('[B2 billing row edited by tenant] ', '[billing_row_guard_regression.sql:43 failure (message had a NULL part)]'); end if;
  exception when others then if sqlerrm <> 'billing_row_forbidden' then fails := fails || coalesce('[B2 unexpected: ' || sqlerrm || '] ', '[billing_row_guard_regression.sql:44 failure (message had a NULL part)]'); end if; end;
  begin
    delete from public.subscriptions where id = v_bill;
    get diagnostics v_n = row_count;
    if v_n > 0 then fails := fails || coalesce('[B2b billing row deleted by tenant] ', '[billing_row_guard_regression.sql:48 failure (message had a NULL part)]'); end if;
  exception when others then if sqlerrm <> 'billing_row_forbidden' then fails := fails || coalesce('[B2b unexpected: ' || sqlerrm || '] ', '[billing_row_guard_regression.sql:49 failure (message had a NULL part)]'); end if; end;

  -- B3: customer contracts stay editable
  begin
    update public.subscriptions set recurring_amount = 130 where id = v_contract;
    insert into public.subscriptions (tenant_id, name, status) values (v_t, 'Garden care', 'draft');
  exception when others then fails := fails || coalesce('[B3 contract write blocked: ' || sqlerrm || '] ', '[billing_row_guard_regression.sql:55 failure (message had a NULL part)]'); end;

  perform set_config('role', 'postgres', true);
  reset role;

  -- B4: the monthly AI-meter reset no longer touches subscription status
  update public.tenant_ai_usage set billing_cycle_start = now() - interval '2 months' where tenant_id = v_t;
  perform public.check_billing_limit(v_t);
  update public.tenant_ai_usage set billing_cycle_start = now() - interval '2 months' where tenant_id = v_t;
  perform public.check_billing_limit(v_t);
  select status into v_s from public.subscriptions where id = v_contract;
  if v_s is distinct from 'cancelled' then fails := fails || coalesce('[B4 cancelled contract reactivated: ' || v_s || '] ', '[billing_row_guard_regression.sql:66 failure (message had a NULL part)]'); end if;

  -- B5: hitting the AI limit blocks AI, not billing
  v_j := public.increment_usage(v_t, 1000);
  if (v_j->>'blocked')::boolean is not true then fails := fails || coalesce('[B5a usage not blocked] ', '[billing_row_guard_regression.sql:70 failure (message had a NULL part)]'); end if;
  select status into v_s from public.subscriptions where id = v_bill;
  if v_s is distinct from 'active' then fails := fails || coalesce('[B5b billing status overwritten: ' || v_s || '] ', '[billing_row_guard_regression.sql:72 failure (message had a NULL part)]'); end if;
  if coalesce((public.check_billing_limit(v_t)->>'allowed')::boolean, true) then fails := fails || coalesce('[B5c AI still allowed] ', '[billing_row_guard_regression.sql:73 failure (message had a NULL part)]'); end if;

  -- B6: a downgrade switches off modules the new plan doesn't include; upgrading restores them
  select count(*) into v_n from public.tenant_modules where tenant_id = v_t and module_id = 'crm' and is_enabled;
  if v_n <> 1 then fails := fails || coalesce('[B6a business tenant lacks crm] ', '[billing_row_guard_regression.sql:77 failure (message had a NULL part)]'); end if;
  update public.tenants set plan = 'starter' where id = v_t;
  select count(*) into v_n from public.tenant_modules where tenant_id = v_t and module_id in ('crm', 'hr', 'helpdesk') and is_enabled;
  if v_n <> 0 then fails := fails || coalesce('[B6b downgrade kept ' || v_n || ' higher-tier modules] ', '[billing_row_guard_regression.sql:80 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.tenant_modules where tenant_id = v_t and module_id in ('planning', 'client-management', 'dashboard') and is_enabled;
  if v_n <> 3 then fails := fails || coalesce('[B6c downgrade removed starter modules] ', '[billing_row_guard_regression.sql:82 failure (message had a NULL part)]'); end if;
  update public.tenants set plan = 'business' where id = v_t;
  select count(*) into v_n from public.tenant_modules where tenant_id = v_t and module_id = 'crm' and is_enabled;
  if v_n <> 1 then fails := fails || coalesce('[B6d upgrade did not restore crm] ', '[billing_row_guard_regression.sql:85 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'BILLING ROW GUARD REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'billing row guard regression: all checks passed';
end $$;

rollback;
