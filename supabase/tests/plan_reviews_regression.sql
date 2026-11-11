-- Plan reviews: 60-day trigger, burn-rate suggestion, evidence pack (20260927140000). Runs in CI.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_ca uuid; v_cb uuid; v_cc uuid; v_pa uuid; v_pb uuid; v_pc uuid; v_goal uuid; v_r uuid;
  v_j jsonb; v_ev jsonb; v_n int; v_s text; v_reason text;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('PR Co', 'pr-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr, 'pr-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'PR Manager') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PR Due', 'ndis', 'active') returning id into v_ca;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PR Fast', 'ndis', 'active') returning id into v_cb;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PR Calm', 'ndis', 'active') returning id into v_cc;
  -- A: ends in 30 days → due
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_ca, 'ndis', 'ndis', current_date - 200, current_date + 30, 5000, 'active') returning id into v_pa;
  -- B: 100 of 365 days elapsed, half the funds used → pace ≈ 1.8 → early review
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_cb, 'ndis', 'ndis', current_date - 100, current_date + 265, 10000, 'active') returning id into v_pb;
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, category_name, allocated_amount, spent_amount, committed_amount)
  values (v_t, v_cb, v_pb, 'Core', 10000, 5000, 0);
  -- C: same period, 10% used → watching
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_t, v_cc, 'ndis', 'ndis', current_date - 100, current_date + 265, 10000, 'active') returning id into v_pc;
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, category_name, allocated_amount, spent_amount, committed_amount)
  values (v_t, v_cc, v_pc, 'Core', 10000, 1000, 0);

  -- evidence for A: one delivered 2 h shift, one cancelled, a goal with a linked note, an incident
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status)
  values (v_t, v_ca, v_pa, current_date - 10, '09:00', '11:00', 'completed');
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status)
  values (v_t, v_ca, v_pa, current_date - 9, '09:00', '11:00', 'cancelled');
  insert into public.care_plan_goals (tenant_id, care_plan_id, goal_text, status) values (v_t, v_pa, 'Catch the bus alone', 'in_progress') returning id into v_goal;
  insert into public.client_notes (tenant_id, client_id, note_type, content, author_id, related_goal_id)
  values (v_t, v_ca, 'progress', 'Caught the 9:10 with prompting', v_mgr::text, v_goal);
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, occurred_at)
  values (v_t, v_ca, 'injury', 'low', 'Minor graze', now() - interval '20 days');

  v_j := public.run_plan_review_triggers();
  select status, reason, evidence into v_s, v_reason, v_ev from public.plan_reviews where care_plan_id = v_pa;
  if v_s is distinct from 'preparing' or v_reason is distinct from 'due_60' then fails := fails || coalesce('[T1 due review ' || coalesce(v_s, 'null') || '] ', '[plan_reviews_regression.sql:49 failure (message had a NULL part)]'); end if;
  if (v_ev->'delivery'->>'shifts')::int is distinct from 1 or (v_ev->'delivery'->>'hours')::numeric is distinct from 2.0 or (v_ev->'delivery'->>'cancelled')::int is distinct from 1 then
    fails := fails || coalesce('[E1 delivery ' || coalesce((v_ev->'delivery')::text, 'null') || '] ', '[plan_reviews_regression.sql:51 failure (message had a NULL part)]');
  end if;
  if (v_ev->'goals'->0->>'linked_notes')::int is distinct from 1 then fails := fails || coalesce('[E2 goals ' || coalesce((v_ev->'goals')::text, 'null') || '] ', '[plan_reviews_regression.sql:53 failure (message had a NULL part)]'); end if;
  if (v_ev->'incidents'->>'total')::int is distinct from 1 or (v_ev->'incidents'->'by_severity'->>'low')::int is distinct from 1 then
    fails := fails || coalesce('[E3 incidents ' || coalesce((v_ev->'incidents')::text, 'null') || '] ', '[plan_reviews_regression.sql:55 failure (message had a NULL part)]');
  end if;
  select status into v_s from public.plan_reviews where care_plan_id = v_pb;
  if v_s is distinct from 'suggested' then fails := fails || coalesce('[T2 early ' || coalesce(v_s, 'null') || '] ', '[plan_reviews_regression.sql:58 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.plan_reviews where care_plan_id = v_pc) then fails := fails || coalesce('[T3 calm plan flagged] ', '[plan_reviews_regression.sql:59 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title in ('Plan review due', 'Early plan review suggested');
  if v_n <> 2 then fails := fails || coalesce('[T4 notifications ' || v_n || '] ', '[plan_reviews_regression.sql:61 failure (message had a NULL part)]'); end if;

  -- idempotent
  perform public.run_plan_review_triggers();
  select count(*) into v_n from public.plan_reviews where tenant_id = v_t;
  if v_n <> 2 then fails := fails || coalesce('[T5 duplicate reviews ' || v_n || '] ', '[plan_reviews_regression.sql:66 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select string_agg(client_name || ':' || stage, ',' order by client_name) into v_s from public.plan_review_board();
  if v_s is distinct from 'PR Calm:watching,PR Due:due,PR Fast:early_review' then fails := fails || coalesce('[B1 board ' || coalesce(v_s, 'null') || '] ', '[plan_reviews_regression.sql:71 failure (message had a NULL part)]'); end if;

  -- starting the suggested review builds its evidence; status flow; closed can't be reopened
  v_r := public.start_plan_review(v_pb);
  select status into v_s from public.plan_reviews where id = v_r;
  if v_s is distinct from 'preparing' then fails := fails || coalesce('[S1 start ' || coalesce(v_s, 'null') || '] ', '[plan_reviews_regression.sql:76 failure (message had a NULL part)]'); end if;
  perform public.set_plan_review_status(v_r, 'ready');
  perform public.set_plan_review_status(v_r, 'submitted');
  perform public.set_plan_review_status(v_r, 'closed');
  begin
    perform public.set_plan_review_status(v_r, 'ready');
    fails := fails || coalesce('[S2 closed reopened] ', '[plan_reviews_regression.sql:82 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'review_closed' then fails := fails || coalesce('[S2 unexpected: ' || sqlerrm || '] ', '[plan_reviews_regression.sql:83 failure (message had a NULL part)]'); end if; end;
  -- a closed review isn't re-suggested straight away
  perform set_config('role', 'postgres', true); reset role;
  perform public.run_plan_review_triggers();
  select count(*) into v_n from public.plan_reviews where care_plan_id = v_pb;
  if v_n <> 1 then fails := fails || coalesce('[S3 re-suggested ' || v_n || '] ', '[plan_reviews_regression.sql:88 failure (message had a NULL part)]'); end if;
  -- closing the due review doesn't reopen it the next day
  update public.plan_reviews set status = 'closed', closed_at = now() where care_plan_id = v_pa;
  perform public.run_plan_review_triggers();
  select count(*) into v_n from public.plan_reviews where care_plan_id = v_pa;
  if v_n <> 1 then fails := fails || coalesce('[S4 due reopened ' || v_n || '] ', '[plan_reviews_regression.sql:93 failure (message had a NULL part)]'); end if;

  -- other tenants and non-staff see nothing; the cron function isn't callable by users
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.plan_review_board();
  if v_n <> 0 then fails := fails || coalesce('[X1 board leaked ' || v_n || '] ', '[plan_reviews_regression.sql:99 failure (message had a NULL part)]'); end if;
  begin
    perform public.run_plan_review_triggers();
    fails := fails || coalesce('[X2 cron callable] ', '[plan_reviews_regression.sql:102 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  if fails is distinct from '' then raise exception 'plan reviews regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'plan reviews regression: all checks passed';
end $$;

rollback;
