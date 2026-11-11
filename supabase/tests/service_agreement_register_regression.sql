-- Service-agreement register, variations and the 80% threshold (20260927130000). Runs in CI.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_admin uuid; v_mgr uuid; v_p uuid; v_b uuid; v_sa uuid; v_var uuid;
  v_j jsonb; v_n int; v_s text; v_v numeric;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('SA Co', 'sa-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_admin := gen_random_uuid(); v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'sa-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_mgr]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_t, 'SA Admin'), (v_mgr, v_t, 'SA Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin'), (v_mgr, 'manager') on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'SA Client', 'ndis', 'active') returning id into v_c;
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_c, 'ndis', 'ndis', current_date, current_date + 365, 10000, 'active') returning id into v_p;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, item_code, description, allocated_amount)
  values (v_t, v_p, 'Core', '01_011_0107_1_1', 'Assistance with self-care', 10000);
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, category_name, allocated_amount, spent_amount, committed_amount)
  values (v_t, v_c, v_p, 'Core', 10000, 0, 0) returning id into v_b;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_sa := public.draft_service_agreement_for_plan(v_p);

  -- a draft can't be varied; edit recomputes the total
  begin
    perform public.create_service_agreement_variation(v_sa, 'x');
    fails := fails || coalesce('[D1 draft varied] ', '[service_agreement_register_regression.sql:35 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'only_signed_can_be_varied' then fails := fails || coalesce('[D1 unexpected: ' || sqlerrm || '] ', '[service_agreement_register_regression.sql:36 failure (message had a NULL part)]'); end if; end;
  v_j := public.update_service_agreement_draft(v_sa,
    '[{"description":"Self-care","hours":100,"unit_price":70},{"description":"Transport","amount":3000}]'::jsonb,
    current_date, current_date + 365, 'first');
  if (v_j->>'total_value')::numeric is distinct from 10000 then fails := fails || coalesce('[D2 total ' || coalesce(v_j::text, 'null') || '] ', '[service_agreement_register_regression.sql:40 failure (message had a NULL part)]'); end if;
  begin
    perform public.update_service_agreement_draft(v_sa, '[]'::jsonb, current_date, current_date - 1, null);
    fails := fails || coalesce('[D3 end before start accepted] ', '[service_agreement_register_regression.sql:43 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'end_before_start' then fails := fails || coalesce('[D3 unexpected: ' || sqlerrm || '] ', '[service_agreement_register_regression.sql:44 failure (message had a NULL part)]'); end if; end;

  perform public.record_service_agreement_signed(v_sa, 'client-docs/' || v_t || '/' || v_c || '/signed.pdf', 'signed.pdf');
  begin
    perform public.update_service_agreement_draft(v_sa, '[]'::jsonb, null, null, null);
    fails := fails || coalesce('[D4 signed edited] ', '[service_agreement_register_regression.sql:49 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_draft' then fails := fails || coalesce('[D4 unexpected: ' || sqlerrm || '] ', '[service_agreement_register_regression.sql:50 failure (message had a NULL part)]'); end if; end;

  -- spend 70% → no alert; 85% → 80% alert once; 110% → 100% alert
  perform set_config('role', 'postgres', true); reset role;
  update public.funding_buckets set spent_amount = 7000 where id = v_b;
  if exists (select 1 from public.service_agreements where id = v_sa and alert_80_at is not null) then fails := fails || coalesce('[T1 early alert] ', '[service_agreement_register_regression.sql:55 failure (message had a NULL part)]'); end if;
  update public.funding_buckets set spent_amount = 8000, committed_amount = 500 where id = v_b;
  update public.funding_buckets set committed_amount = 600 where id = v_b;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Service agreement 80% used';
  if v_n <> 1 then fails := fails || coalesce('[T2 80% alerts ' || v_n || '] ', '[service_agreement_register_regression.sql:59 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select threshold, pct_used into v_s, v_v from public.service_agreement_register() where id = v_sa;
  if v_s is distinct from 'over_80' or v_v is distinct from 86.0 then fails := fails || coalesce('[R1 register ' || coalesce(v_s, 'null') || '/' || coalesce(v_v::text, 'null') || '] ', '[service_agreement_register_regression.sql:64 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'postgres', true); reset role;
  update public.funding_buckets set spent_amount = 11000, committed_amount = 0 where id = v_b;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Service agreement fully used';
  if v_n <> 1 then fails := fails || coalesce('[T3 100% alerts ' || v_n || '] ', '[service_agreement_register_regression.sql:69 failure (message had a NULL part)]'); end if;

  -- vary: one open variation at a time; signing it supersedes the parent and restarts the count
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_var := public.create_service_agreement_variation(v_sa, 'More hours');
  begin
    perform public.create_service_agreement_variation(v_sa, 'again');
    fails := fails || coalesce('[V1 second variation] ', '[service_agreement_register_regression.sql:77 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'variation_already_open' then fails := fails || coalesce('[V1 unexpected: ' || sqlerrm || '] ', '[service_agreement_register_regression.sql:78 failure (message had a NULL part)]'); end if; end;
  select open_variation_id into v_s from public.service_agreement_register() where id = v_sa;
  if v_s is distinct from v_var::text then fails := fails || coalesce('[V2 open variation not shown] ', '[service_agreement_register_regression.sql:80 failure (message had a NULL part)]'); end if;
  perform public.update_service_agreement_draft(v_var, '[{"description":"Self-care","amount":20000}]'::jsonb, current_date, current_date + 365, 'v2');
  perform public.record_service_agreement_signed(v_var, 'client-docs/' || v_t || '/' || v_c || '/v2.pdf', 'v2.pdf');
  perform set_config('role', 'postgres', true); reset role;
  select string_agg(version || ':' || status, ',' order by version) into v_s from public.service_agreements where client_id = v_c;
  if v_s is distinct from '1:superseded,2:signed' then fails := fails || coalesce('[V3 chain ' || coalesce(v_s, 'null') || '] ', '[service_agreement_register_regression.sql:85 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.service_agreements where id = v_var and (alert_80_at is not null or alert_100_at is not null)) then
    fails := fails || coalesce('[V4 55% should not alert] ', '[service_agreement_register_regression.sql:87 failure (message had a NULL part)]');
  end if;

  -- cancel only drafts/sent; register hidden from non-staff
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.cancel_service_agreement_draft(v_var);
    fails := fails || coalesce('[C1 signed cancelled] ', '[service_agreement_register_regression.sql:95 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_cancellable' then fails := fails || coalesce('[C1 unexpected: ' || sqlerrm || '] ', '[service_agreement_register_regression.sql:96 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.service_agreement_register();
  if v_n <> 0 then fails := fails || coalesce('[C2 register leaked ' || v_n || '] ', '[service_agreement_register_regression.sql:99 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then raise exception 'service agreement register regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'service agreement register regression: all checks passed';
end $$;

rollback;
