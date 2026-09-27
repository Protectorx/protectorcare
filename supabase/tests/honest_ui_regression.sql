-- Audit batch 4 (honest UI) regression. CI, rolled back.
--
-- Invariants:
--   * AI billing / usage / health are reachable by signed-in staff ONLY through caller-scoped
--     wrappers that take the tenant from the session: a manager sees their own tenant's numbers,
--     never another tenant's; an employee is refused; only an org admin can lock a snapshot, and
--     only for a period that has ended. The _tenant_id originals stay service-role only.
--   * Wrappers: SECURITY DEFINER with pinned search_path; writers VOLATILE.
--   * integration_status lists email, SMS, accounting and bank feeds, and no longer claims Stripe
--     has "no automated charges" or that trials "don't auto-disable".
--   * The Business plan no longer advertises the placeholder Helpdesk / Knowledge base modules.
--   * No outbound email is recorded as 'sent' without a template (nothing could have sent it).
--   * ai_form_generation (captured from prod): surveys carries the FormBuilder columns and an
--     AI-generated form cannot be published unreviewed.

\set ON_ERROR_STOP on
begin;
-- Snapshots must be whole UTC months; make date_trunc('month', now()) below mean the UTC month.
set local timezone = 'UTC';

do $$
declare
  fails text := '';
  v_a uuid; v_b uuid;
  v_mgr uuid; v_emp uuid; v_admin uuid; v_mgr_b uuid;
  v_agent_a uuid; v_agent_b uuid;
  v_j jsonb; v_n int; v_total numeric; v_raised boolean; v_t text;
  v_survey uuid;
begin
  -- ─── fixtures ───
  insert into public.tenants (name, slug, plan) values ('Honest A', 'hon-a-' || substr(md5(random()::text),1,8), 'business') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('Honest B', 'hon-b-' || substr(md5(random()::text),1,8), 'starter') returning id into v_b;
  v_mgr := gen_random_uuid(); v_emp := gen_random_uuid(); v_admin := gen_random_uuid(); v_mgr_b := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'hon-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp, v_admin, v_mgr_b]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_a, 'Hon Manager'), (v_emp, v_a, 'Hon Worker'), (v_admin, v_a, 'Hon Admin'), (v_mgr_b, v_b, 'Hon Manager B')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_emp, 'employee'), (v_admin, 'company_admin'), (v_mgr_b, 'manager')
  on conflict do nothing;

  insert into public.tenant_ai_usage (tenant_id, monthly_limit, current_usage, billing_cycle_start)
  values (v_a, 100, 12.5, date_trunc('month', now())), (v_b, 100, 77, date_trunc('month', now()))
  on conflict (tenant_id) do update set monthly_limit = excluded.monthly_limit, current_usage = excluded.current_usage,
    billing_cycle_start = excluded.billing_cycle_start;
  insert into public.agents (tenant_id, name) values (v_a, 'Agent A') returning id into v_agent_a;
  insert into public.agents (tenant_id, name) values (v_b, 'Agent B') returning id into v_agent_b;
  insert into public.agent_usage_logs (tenant_id, agent_id, action_type, cost, created_at)
  values (v_a, v_agent_a, 'reason', 1.25, date_trunc('month', now()) - interval '10 days'),
         (v_a, v_agent_a, 'act', 0.75, date_trunc('month', now()) - interval '5 days'),
         (v_b, v_agent_b, 'reason', 9.00, date_trunc('month', now()) - interval '5 days');

  -- ─── manager of A: own tenant only ───
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_j := public.my_ai_billing_status();
  if (v_j->>'current_usage')::numeric <> 12.5 then fails := fails || format('[B1 manager A should see A usage 12.5, got %s] ', v_j->>'current_usage'); end if;
  if v_j->>'plan' <> 'business' then fails := fails || format('[B2 plan should be business, got %s] ', v_j->>'plan'); end if;
  select count(*), coalesce(sum(total_cost), 0) into v_n, v_total from public.my_ai_usage_summary();
  if v_n <> 1 or v_total <> 2.00 then fails := fails || format('[B3 usage summary should be A only (1 agent, 2.00), got %s / %s] ', v_n, v_total); end if;
  v_j := public.my_ai_billing_breakdown();
  if (v_j->>'tenant_id')::uuid <> v_a or (v_j->>'total_cost')::numeric <> 2.00 then
    fails := fails || format('[B4 breakdown should be tenant A total 2.00, got %s] ', v_j);
  end if;
  v_j := public.evaluate_my_system_health();
  if not (v_j ? 'alerts_created') then fails := fails || '[B5 health evaluation did not run] '; end if;
  -- A manager cannot lock a billing snapshot.
  begin
    perform public.generate_my_billing_snapshot(date_trunc('month', now()) - interval '1 month', date_trunc('month', now()));
    fails := fails || '[B6 manager locked a billing snapshot] ';
  exception when insufficient_privilege then null;
  end;

  -- ─── manager of B sees B, not A ───
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  v_j := public.my_ai_billing_status();
  if (v_j->>'current_usage')::numeric <> 77 then fails := fails || format('[B7 manager B should see B usage 77, got %s] ', v_j->>'current_usage'); end if;

  -- ─── employee refused ───
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp, 'role', 'authenticated')::text, true);
  v_raised := false;
  begin
    perform public.my_ai_billing_status();
  exception when insufficient_privilege then v_raised := true;
  end;
  if not v_raised then fails := fails || '[B8 employee read AI billing status] '; end if;

  -- ─── admin locks last month; cannot lock an unfinished period ───
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_j := public.generate_my_billing_snapshot(date_trunc('month', now()) - interval '1 month', date_trunc('month', now()));
  if (v_j->>'locked')::boolean is not true then fails := fails || format('[B9 admin snapshot not locked: %s] ', v_j); end if;
  if not exists (select 1 from public.billing_snapshots where tenant_id = v_a and locked) then
    fails := fails || '[B10 snapshot not written for tenant A] ';
  end if;
  if exists (select 1 from public.billing_snapshots where tenant_id = v_b) then
    fails := fails || '[B11 snapshot written for another tenant] ';
  end if;
  v_raised := false;
  begin
    perform public.generate_my_billing_snapshot(date_trunc('month', now()), now() + interval '1 day');
  exception when invalid_parameter_value then v_raised := true;
  end;
  if not v_raised then fails := fails || '[B12 snapshot of an unfinished period accepted] '; end if;
  -- Overlapping / partial-month periods would bill the same usage twice.
  v_raised := false;
  begin
    perform public.generate_my_billing_snapshot(date_trunc('month', now()) - interval '1 month' + interval '1 day', date_trunc('month', now()));
  exception when invalid_parameter_value then v_raised := true;
  end;
  if not v_raised then fails := fails || '[B12b partial-month snapshot accepted] '; end if;
  v_j := public.generate_my_billing_snapshot(date_trunc('month', now()) - interval '1 month', date_trunc('month', now()));
  if v_j->>'error' is distinct from 'snapshot_already_locked' then fails := fails || format('[B12c second snapshot of the same month not refused: %s] ', v_j); end if;
  select count(*) into v_n from public.billing_snapshots where tenant_id = v_a;
  if v_n <> 1 then fails := fails || format('[B12d expected 1 snapshot for A, got %s] ', v_n); end if;

  -- ─── signed out ───
  perform set_config('request.jwt.claims', '', true);
  v_raised := false;
  begin
    perform public.my_ai_billing_status();
  exception when insufficient_privilege then v_raised := true;
  end;
  if not v_raised then fails := fails || '[B13 anonymous call returned billing data] '; end if;

  -- ─── grants / definitions ───
  if not has_function_privilege('authenticated', 'public.my_ai_billing_status()', 'execute')
     or not has_function_privilege('authenticated', 'public.my_ai_usage_summary()', 'execute')
     or not has_function_privilege('authenticated', 'public.my_ai_billing_breakdown()', 'execute')
     or not has_function_privilege('authenticated', 'public.generate_my_billing_snapshot(timestamptz, timestamptz)', 'execute')
     or not has_function_privilege('authenticated', 'public.evaluate_my_system_health()', 'execute') then
    fails := fails || '[G1 wrappers not executable by authenticated] ';
  end if;
  if has_function_privilege('anon', 'public.my_ai_billing_status()', 'execute') then fails := fails || '[G2 anon can execute wrapper] '; end if;
  if has_function_privilege('authenticated', 'public._ai_billing_caller_tenant(boolean)', 'execute') then fails := fails || '[G3 helper exposed] '; end if;
  select string_agg(f, ', ') into v_t from unnest(array[
    'public.get_usage_summary(uuid)', 'public.check_billing_limit(uuid)', 'public.calculate_tenant_billing(uuid)',
    'public.generate_billing_snapshot(uuid, timestamptz, timestamptz)', 'public.evaluate_system_health(uuid)']) f
   where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute');
  if v_t is not null then fails := fails || '[G4 tenant-argument originals exposed: ' || v_t || '] '; end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_t from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('my_ai_usage_summary','my_ai_billing_status','my_ai_billing_breakdown','generate_my_billing_snapshot','evaluate_my_system_health','_ai_billing_caller_tenant')
     and (not p.prosecdef or not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%'));
  if v_t is not null then fails := fails || '[G5 wrappers not definer with pinned search_path: ' || v_t || '] '; end if;
  select string_agg(p.proname, ', ') into v_t from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('my_ai_billing_status','generate_my_billing_snapshot','evaluate_my_system_health') and p.provolatile <> 'v';
  if v_t is not null then fails := fails || '[G6 writing wrappers not VOLATILE: ' || v_t || '] '; end if;

  -- ─── integration_status ───
  select string_agg(k, ', ') into v_t from unnest(array['email','sms','accounting','bank_feeds']) k
   where not exists (select 1 from public.integration_status s where s.integration_key = k);
  if v_t is not null then fails := fails || '[I1 missing integration rows: ' || v_t || '] '; end if;
  if exists (select 1 from public.integration_status where integration_key = 'stripe' and status_message ilike '%no automated charges%') then
    fails := fails || '[I2 stale Stripe status] ';
  end if;
  if exists (select 1 from public.integration_status where integration_key = 'trial_expiry' and status_message ilike '%don''t auto-disable%') then
    fails := fails || '[I3 stale trial-expiry status] ';
  end if;

  -- ─── plan features ───
  if exists (select 1 from public.subscription_plans
              where features::text ilike '%helpdesk%' or features::text ilike '%knowledge base%' or features::text ilike '%team chat%') then
    fails := fails || '[P1 plan advertises a placeholder module] ';
  end if;

  -- ─── communications ───
  if exists (select 1 from public.communications
              where direction = 'outbound' and channel = 'email' and status = 'sent' and template_name is null) then
    fails := fails || '[C1 a template-less email is recorded as sent] ';
  end if;

  -- ─── ai_form_generation captured from prod ───
  select string_agg(c, ', ') into v_t from unnest(array['form_kind','generated_by_ai','ai_prompt','ai_model','ai_source',
    'generated_at','schema_version','reviewed_by','reviewed_at']) c
   where not exists (select 1 from information_schema.columns
                      where table_schema = 'public' and table_name = 'surveys' and column_name = c);
  if v_t is not null then fails := fails || '[F1 surveys missing columns: ' || v_t || '] '; end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.surveys'::regclass and conname = 'surveys_form_kind_check')
     or not exists (select 1 from pg_constraint where conrelid = 'public.surveys'::regclass and conname = 'surveys_questions_is_array') then
    fails := fails || '[F2 surveys constraints missing] ';
  end if;
  insert into public.surveys (tenant_id, title, questions, generated_by_ai, form_kind)
  values (v_a, 'AI intake', '[]'::jsonb, true, 'intake') returning id into v_survey;
  v_raised := false;
  begin
    update public.surveys set is_published = true where id = v_survey;
  exception when insufficient_privilege then v_raised := true;
  end;
  if not v_raised then fails := fails || '[F3 unreviewed AI form was published] '; end if;
  update public.surveys set reviewed_at = now(), is_published = true where id = v_survey;
  if not (select is_published from public.surveys where id = v_survey) then fails := fails || '[F4 reviewed AI form could not be published] '; end if;

  if fails <> '' then raise exception 'honest_ui_regression FAIL: %', fails; end if;
  raise notice 'honest_ui_regression PASS';
end $$;

rollback;
