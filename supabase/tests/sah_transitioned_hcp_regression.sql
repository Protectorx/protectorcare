-- Support at Home for people who were on a Home Care Package (20261225195800_sah_transitioned_hcp.sql).
--
-- T  the transition record: level, dates, grandfathered by the 12 Sep 2024 approval date (both sides of the line)
-- L  HCP level budgets: national reference data, platform admin only
-- P  provisioning a transitioned client's quarter from the level, pro-rated from a mid-quarter transition; a quarter
--    provisioned late never retires the current one (also the classification provisioning)
-- U  the unspent funds ledger: openings once, signed movements, no portion below nil, the returned/received pair
-- D  a quarter's expected draw-down in claiming order: provider-held, then the home care account, then not covered
-- E  exit obligations: 60 days to return, 70 days to refund
-- G  grandfathered contributions: at most 25%, nil without an income-tested care fee before, never the class table
-- S  the monthly statement shows the three portions
-- A  access: staff of the organisation only, the helpers internal, the actions server-only audit rows
-- H  billing: a transitioned client's shifts billed before the quarter was provisioned, or before the transition was
--    recorded, are debited at the subsidy when it is; recording the transition re-prices billed shifts
-- R  removing a transition recorded in error; the statement says nothing is held when nothing is recorded
-- X  recording a transition never re-prices a billed shift's frozen pricing beyond the contribution it changes
-- K  the quarter key: provisioning and carry-over take quarters' first days (the old page's day before is read as the
--    quarter); buckets made with the old key move to their quarters' dates (a July re-priced from July's amount),
--    re-routing the shifts on the changed days (held, with an alert, where their quarter has no budget yet)

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_mgr uuid; v_admin uuid; v_worker uuid;
  c_g uuid; c_z uuid; c_tr uuid; c_n uuid; c_x uuid; c_o uuid; c_y uuid; c_g2 uuid; c_cls uuid;
  c_d uuid; c_h uuid; c_i uuid; c_j uuid; c_k uuid; c_l uuid; c_m uuid; c_p uuid;
  b_t_q4 uuid; b_d_q3 uuid; b_d_q4 uuid; b_h_care uuid; v_plan uuid;
  s_h1 uuid; s_h2 uuid; s_i1 uuid; s_j1 uuid; s_l1 uuid; s_m1 uuid; s_n1 uuid; b_l_care uuid;
  c_q uuid; c_r uuid; c_c uuid; c_hp uuid; c_u uuid; c_ts uuid; c_v uuid; b_hp uuid; b_ts uuid; b_c_care uuid; s_hp uuid; s_ts uuid;
  j jsonb; v_txt text; v_err text; v_n int; v_id uuid; r record; q record;
  fails text := '';
begin
  -- ---- fixtures ------------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('HCP Transition', 'hcpt-' || substr(md5(random()::text),1,8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('HCP Other', 'hcpo-' || substr(md5(random()::text),1,8)) returning id into v_t2;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_t, 'aged_care', 'registered', now())
  on conflict (tenant_id, program) do update set status = 'registered', verified_at = now();
  for r in select * from (values ('mgr', 'manager'), ('admin', 'platform_admin'), ('worker', 'employee')) v(k, role) loop
    v_id := gen_random_uuid();
    insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
    values (v_id, 'hcpt-' || r.k || '-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
    insert into public.profiles (id, tenant_id, full_name) values (v_id, v_t, 'HCPT ' || r.k)
      on conflict (id) do update set tenant_id = excluded.tenant_id;
    insert into public.user_roles (user_id, role) values (v_id, r.role::app_role) on conflict do nothing;
    if r.k = 'mgr' then v_mgr := v_id; elsif r.k = 'admin' then v_admin := v_id; else v_worker := v_id; end if;
  end loop;

  -- G: grandfathered, paid an income-tested care fee. Z: grandfathered on the line (12 Sep 2024), paid no fee.
  -- TR: transitioned, first approved the day after the line (not grandfathered). N: off the National Priority System
  -- on 15 Feb 2026. Y and G2: grandfathered with no rate of their own (no fee / a fee). CLS: Support at Home by
  -- classification. X: NDIS. O: another organisation.
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Gail', 'aged_care', 'active', 'self_funded') returning id into c_g;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Zed', 'aged_care', 'active', 'full_pensioner') returning id into c_z;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Tran', 'aged_care', 'active', 'self_funded') returning id into c_tr;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Nora', 'aged_care', 'active', 'full_pensioner') returning id into c_n;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Yuri', 'aged_care', 'active', 'self_funded') returning id into c_y;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Gwen', 'aged_care', 'active', 'self_funded') returning id into c_g2;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Cleo', 'aged_care', 'active', 'full_pensioner') returning id into c_cls;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'HCPT Xan', 'ndis', 'ndia_managed') returning id into c_x;
  -- D: draw-downs (first approved in 2020, so a provider-held portion). H, I: shifts billed before provisioning / before
  -- the transition was recorded (Hana had a legacy aged-care bucket, Ivy none). J: priced from the class table, then
  -- recorded as grandfathered with no fee. K: a transition recorded in error.
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Dora', 'aged_care', 'active', 'full_pensioner') returning id into c_d;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Hana', 'aged_care', 'active', 'self_funded') returning id into c_h;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Ivy', 'aged_care', 'active', 'self_funded') returning id into c_i;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Jack', 'aged_care', 'active', 'self_funded') returning id into c_j;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Kim', 'aged_care', 'active', 'full_pensioner') returning id into c_k;
  -- L: self-funded (80%) with a legacy aged-care bucket. M: funded by classification, billed, then transitioned.
  -- P: first approved on 1 Sep 2021 exactly (may hold a provider-held portion).
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Lou', 'aged_care', 'active', 'self_funded') returning id into c_l;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Mia', 'aged_care', 'active', 'self_funded') returning id into c_m;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Pat', 'aged_care', 'active', 'full_pensioner') returning id into c_p;
  -- care plans and engagement classifications, so their shifts can be billed
  for r in select unnest(array[c_h, c_i, c_j, c_l, c_m, c_n]) as c loop
    insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
    values (v_t, r.c, 'aged_care', 'aged_care', 'active', date '2025-10-01', date '2027-12-31', 100000) returning id into v_plan;
    insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
    values (v_t, v_plan, r.c, 1, 'aged_care.sah', 'aged_care', null, 'active', date '2025-10-01', 'regression fixture');
  end loop;
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, c_h, 'aged_care', 'Care Services', 'care', 20000, true) returning id into b_h_care;
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, c_l, 'aged_care', 'Care Services', 'care', 20000, true) returning id into b_l_care;
  insert into public.clients (tenant_id, name, segment, status) values (v_t2, 'HCPT Olga', 'aged_care', 'active') returning id into c_o;
  -- Q: funded by classification. R: buckets made with the old quarter key. C: an old-key bucket beside a new one.
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Quinn', 'aged_care', 'active', 'full_pensioner') returning id into c_q;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Rhea', 'aged_care', 'active', 'self_funded') returning id into c_r;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Cora', 'aged_care', 'active', 'full_pensioner') returning id into c_c;
  -- HP: an old-key October only, so a 30 Sep debit has no quarter to go to. U: a July provisioned on the old key.
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Hope', 'aged_care', 'active', 'self_funded') returning id into c_hp;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Ula', 'aged_care', 'active', 'self_funded') returning id into c_u;
  -- V: an April provisioned on the old key at an amount corrected since. TS: transitioned (level 2, not
  -- grandfathered), with an old-key October only.
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Vic', 'aged_care', 'active', 'self_funded') returning id into c_v;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'HCPT Tess', 'aged_care', 'active', 'self_funded') returning id into c_ts;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, c_r, 'aged_care', 'aged_care', 'active', date '2025-10-01', date '2027-12-31', 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, c_r, 1, 'aged_care.sah', 'aged_care', null, 'active', date '2025-10-01', 'regression fixture');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, c_hp, 'aged_care', 'aged_care', 'active', date '2025-10-01', date '2027-12-31', 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, c_hp, 1, 'aged_care.sah', 'aged_care', null, 'active', date '2025-10-01', 'regression fixture');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, c_ts, 'aged_care', 'aged_care', 'active', date '2025-10-01', date '2027-12-31', 100000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan, c_ts, 1, 'aged_care.sah', 'aged_care', null, 'active', date '2025-10-01', 'regression fixture');

  insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, service_type, unit, price_cap, effective_from) values
    (v_t, 'SAH-DA', 'General house cleaning', 'everyday_living', 'domestic_assistance', 'Hour', 80, date '2025-11-01');
  insert into public.sah_contribution_rates (tenant_id, service_category, means_test_class, contribution_percent, effective_from) values
    (v_t, 'everyday_living', 'self_funded', 80, date '2025-11-01');

  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- ---- T: the transition record -------------------------------------------------------------------------
  j := public.sah_set_hcp_transition(c_g, 3, date '2025-11-01', date '2021-03-01', true, 'Level 3 since 2021');
  if (j->>'grandfathered') is distinct from 'true' or (j->>'hcp_level') is distinct from '3' then
    fails := fails || coalesce(format('[T1 a 2021 approval is grandfathered: %s] ', j), '[sah_transitioned_hcp_regression.sql:123 failure (message had a NULL part)]');
  end if;
  j := public.sah_set_hcp_transition(c_z, 2, date '2025-11-01', date '2024-09-12', false);
  if (j->>'grandfathered') is distinct from 'true' then
    fails := fails || coalesce(format('[T2 approved on 12 Sep 2024 is grandfathered: %s] ', j), '[sah_transitioned_hcp_regression.sql:127 failure (message had a NULL part)]');
  end if;
  j := public.sah_set_hcp_transition(c_tr, 4, date '2025-11-01', date '2024-09-13', true);
  if (j->>'grandfathered') is distinct from 'false' then
    fails := fails || coalesce(format('[T3 approved on 13 Sep 2024 is not grandfathered: %s] ', j), '[sah_transitioned_hcp_regression.sql:131 failure (message had a NULL part)]');
  end if;
  j := public.sah_set_hcp_transition(c_n, 1, date '2026-02-15', date '2025-06-01', true);
  j := public.sah_set_hcp_transition(c_y, 2, date '2025-11-01', date '2022-01-01', false);
  j := public.sah_set_hcp_transition(c_g2, 2, date '2025-11-01', date '2022-01-01', true);
  for q in select * from (values
      ('T4 an NDIS client', c_x, 2, date '2025-11-01', 'not_aged_care'),
      ('T5 level 5', c_g, 5, date '2025-11-01', 'hcp_level_invalid'),
      ('T6 another organisation''s client', c_o, 2, date '2025-11-01', 'client not in your organisation'),
      ('T7 a transition before Support at Home', c_g, 3, date '2025-10-31', 'sah_hcpt_dates_ck')
    ) v(label, client, lvl, d, want) loop
    begin
      perform public.sah_set_hcp_transition(q.client, q.lvl, q.d);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:148 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- L: level budgets ---------------------------------------------------------------------------------
  begin
    perform public.load_sah_hcp_level_budget(3, date '2025-11-01', 8000);
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('platform admin only' in v_err) = 0 then
    fails := fails || coalesce(format('[L1 a manager loads national level budgets: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:159 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform public.load_sah_hcp_level_budget(1, date '2025-11-01', 2500);
  perform public.load_sah_hcp_level_budget(2, date '2025-11-01', 4400);
  perform public.load_sah_hcp_level_budget(3, date '2025-11-01', 8000);
  perform public.load_sah_hcp_level_budget(3, date '2026-07-01', 8100);
  perform public.load_sah_hcp_level_budget(4, date '2025-11-01', 15000);
  insert into public.sah_classification_budgets (classification, effective_from, quarterly_budget, care_management_pct)
  values (4, date '2025-11-01', 5000, 10)
  on conflict (classification, effective_from) do update set quarterly_budget = excluded.quarterly_budget, care_management_pct = excluded.care_management_pct;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);

  -- ---- P: provisioning ----------------------------------------------------------------------------------
  -- P1: Gail, level 3 from July 2026 (8,100.00): 810.00 care management, 7,290.00 services, active.
  j := public.provision_sah_transitioned_quarter_budget(c_g, date '2026-10-01');
  select string_agg(b.category_code || '=' || round(b.allocated_amount, 2) || ':' || b.is_active || ':' || b.effective_from || '..' || b.effective_until, ',' order by b.category_code)
    into v_txt from public.funding_buckets b where b.client_id = c_g;
  if v_txt is distinct from 'sah_care_management=810.00:true:2026-10-01..2026-12-31,sah_service=7290.00:true:2026-10-01..2026-12-31' then
    fails := fails || coalesce(format('[P1 Gail''s October quarter: %s (%s)] ', v_txt, j), '[sah_transitioned_hcp_regression.sql:178 failure (message had a NULL part)]');
  end if;
  if (select category_name from public.funding_buckets where client_id = c_g and category_code = 'sah_service') is distinct from 'Support at Home — Services (HCP Level 3)' then
    fails := fails || coalesce('[P1 the services bucket names the HCP level] ', '[sah_transitioned_hcp_regression.sql:181 failure (message had a NULL part)]');
  end if;
  -- P2: provisioning July late keeps October the active quarter; July's amount is the July level budget too.
  j := public.provision_sah_transitioned_quarter_budget(c_g, date '2026-07-01');
  select string_agg(b.effective_from || ':' || b.category_code || '=' || round(b.allocated_amount, 2) || ':' || b.is_active, ',' order by b.effective_from, b.category_code)
    into v_txt from public.funding_buckets b where b.client_id = c_g;
  if v_txt is distinct from '2026-07-01:sah_care_management=810.00:false,2026-07-01:sah_service=7290.00:false,2026-10-01:sah_care_management=810.00:true,2026-10-01:sah_service=7290.00:true' then
    fails := fails || coalesce(format('[P2 a past quarter provisioned late: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:188 failure (message had a NULL part)]');
  end if;
  -- P3: Nora transitioned on 15 Feb 2026, level 1 (2,500.00 a quarter): 45 of the quarter's 90 days, 1,250.00.
  j := public.provision_sah_transitioned_quarter_budget(c_n, date '2026-01-01');
  if (j->>'quarterly_budget')::numeric is distinct from 1250.00 or (j->>'care_management')::numeric is distinct from 125.00
     or (j->>'service_budget')::numeric is distinct from 1125.00 or (j->>'funded_from') is distinct from '2026-02-15' then
    fails := fails || coalesce(format('[P3 a mid-quarter transition is pro-rated: %s] ', j), '[sah_transitioned_hcp_regression.sql:194 failure (message had a NULL part)]');
  end if;
  -- P4: again: already provisioned, nothing new.
  j := public.provision_sah_transitioned_quarter_budget(c_g, date '2026-10-01');
  select count(*) into v_n from public.funding_buckets where client_id = c_g;
  if (j->>'already_provisioned') is distinct from 'true' or v_n <> 4 then
    fails := fails || coalesce(format('[P4 provisioning twice: %s, %s buckets] ', j, v_n), '[sah_transitioned_hcp_regression.sql:200 failure (message had a NULL part)]');
  end if;
  for q in select * from (values
      ('P5 not the first day of a quarter', c_g, date '2026-11-01', 'first day of a calendar quarter'),
      ('P6 a quarter before the transition', c_n, date '2025-10-01', 'before_transition'),
      ('P7 a client with no transition record', c_cls, date '2026-10-01', 'not_transitioned'),
      ('P8 another organisation''s client', c_o, date '2026-10-01', 'client not in your organisation')
    ) v(label, client, qs, want) loop
    begin
      perform public.provision_sah_transitioned_quarter_budget(q.client, q.qs);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:214 failure (message had a NULL part)]');
    end if;
  end loop;
  -- T8: Gail's quarters are provisioned from level 3: her level and transition date cannot change now.
  for q in select * from (values ('T8 a new level', 2, date '2025-11-01'), ('T8b a new transition date', 3, date '2025-12-01')) v(label, lvl, d) loop
    begin
      perform public.sah_set_hcp_transition(c_g, q.lvl, q.d, date '2021-03-01', true);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('hcp_quarters_provisioned' in v_err) = 0 then
      fails := fails || coalesce(format('[%s after provisioning: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:225 failure (message had a NULL part)]');
    end if;
  end loop;
  -- P9: the classification provisioning keeps the later quarter active as well.
  j := public.provision_sah_quarter_budget(c_cls, 4, date '2026-10-01');
  j := public.provision_sah_quarter_budget(c_cls, 4, date '2026-07-01');
  select string_agg(b.effective_from || ':' || b.category_code || ':' || b.is_active, ',' order by b.effective_from, b.category_code)
    into v_txt from public.funding_buckets b where b.client_id = c_cls;
  if v_txt is distinct from '2026-07-01:sah_care_management:false,2026-07-01:sah_service:false,2026-10-01:sah_care_management:true,2026-10-01:sah_service:true' then
    fails := fails || coalesce(format('[P9 classification provisioning of a past quarter: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:234 failure (message had a NULL part)]');
  end if;

  -- ---- U: the unspent funds ledger ------------------------------------------------------------------------
  perform public.sah_record_hcp_unspent(c_g, 'commonwealth_held', 'opening', 5000, date '2025-10-31', 'Services Australia home care account');
  perform public.sah_record_hcp_unspent(c_g, 'provider_held_commonwealth', 'opening', 1200, date '2025-10-31');
  perform public.sah_record_hcp_unspent(c_g, 'participant', 'opening', 800, date '2025-10-31');
  perform public.sah_record_hcp_unspent(c_g, 'participant', 'contribution_paid', 100, date '2026-11-30', 'November statement');
  perform public.sah_record_hcp_unspent(c_g, 'provider_held_commonwealth', 'returned', 1200, date '2026-12-01', 'Returned at the participant''s request');
  perform public.sah_record_hcp_unspent(c_g, 'participant', 'refunded', 50, date '2026-12-02', 'Refund of an overpaid month');
  perform public.sah_record_hcp_unspent(c_g, 'commonwealth_held', 'adjustment', -25, date '2026-12-03', 'Services Australia correction');
  j := public._sah_hcp_unspent_balances(c_g, null);
  if (j->>'commonwealth_held')::numeric is distinct from 6175.00 or (j->>'provider_held_commonwealth')::numeric is distinct from 0
     or (j->>'participant')::numeric is distinct from 650.00 or (j->>'total')::numeric is distinct from 6825.00 then
    fails := fails || coalesce(format('[U1 balances after the movements: %s] ', j), '[sah_transitioned_hcp_regression.sql:248 failure (message had a NULL part)]');
  end if;
  j := public._sah_hcp_unspent_balances(c_g, date '2025-10-31');
  if (j->>'total')::numeric is distinct from 7000.00 then
    fails := fails || coalesce(format('[U2 balances on 31 Oct 2025: %s] ', j), '[sah_transitioned_hcp_regression.sql:252 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.sah_hcp_unspent_movements m
   where m.client_id = c_g and m.pair_id is not null
     and ((m.portion = 'provider_held_commonwealth' and m.kind = 'returned' and m.amount = -1200)
          or (m.portion = 'commonwealth_held' and m.kind = 'received' and m.amount = 1200));
  if v_n <> 2 then
    fails := fails || coalesce(format('[U3 the return is a pair (out of the provider, into the home care account): %s rows] ', v_n), '[sah_transitioned_hcp_regression.sql:259 failure (message had a NULL part)]');
  end if;
  if (select count(distinct m.pair_id) from public.sah_hcp_unspent_movements m where m.client_id = c_g and m.pair_id is not null) <> 1 then
    fails := fails || coalesce('[U3 the return and the receipt share one pair] ', '[sah_transitioned_hcp_regression.sql:262 failure (message had a NULL part)]');
  end if;
  for q in select * from (values
      ('U4 a second opening', 'participant', 'opening', 10::numeric, 'x', 'opening_exists'),
      ('U12 a movement dated before the opening', 'participant', 'adjustment', 5, 'Correction', 'before_opening'),
      ('U5 more than the participant portion holds', 'participant', 'refunded', 651, 'Refund', 'insufficient_balance'),
      ('U6 a contribution paid from a Commonwealth portion', 'commonwealth_held', 'contribution_paid', 10, 'Statement', 'sah_hcpu_kind_portion_ck'),
      ('U7 a negative amount for a draw-down', 'commonwealth_held', 'drawdown', -10, 'x', 'positive figure'),
      ('U8 an adjustment that says nothing', 'commonwealth_held', 'adjustment', 5, null, 'reference_required'),
      ('U9 half a cent', 'commonwealth_held', 'drawdown', 1.005, 'x', 'amount_invalid'),
      ('U10 a movement the ledger does not take', 'participant', 'received', 5, 'x', 'kind_invalid'),
      ('U13 an outflow backdated below nil', 'provider_held_commonwealth', 'adjustment', -10, 'Correction', 'insufficient_balance')
    ) v(label, portion, kind, amt, ref, want) loop
    begin
      perform public.sah_record_hcp_unspent(c_g, q.portion, q.kind, q.amt,
        case when q.label like 'U12%' then date '2025-10-01' when q.label like 'U13%' then date '2026-11-15' else date '2026-12-10' end, q.ref);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:282 failure (message had a NULL part)]');
    end if;
  end loop;
  -- U14: nobody first approved after 1 Sep 2021 has a provider-held portion (Nora: 2025); U15: no opening, no
  -- movement; U16: a nil opening is a real balance.
  for q in select * from (values
      ('U14 a provider-held portion for a 2025 approval', 'provider_held_commonwealth', 'opening', 100::numeric, 'no_provider_held_portion'),
      ('U15 an adjustment before any opening', 'commonwealth_held', 'adjustment', 5, 'no_opening')
    ) v(label, portion, kind, amt, want) loop
    begin
      perform public.sah_record_hcp_unspent(c_n, q.portion, q.kind, q.amt, date '2026-03-01', 'reference');
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:297 failure (message had a NULL part)]');
    end if;
  end loop;
  perform public.sah_record_hcp_unspent(c_n, 'participant', 'opening', 0, date '2026-02-15', 'Services Australia notice: nil');
  if (public._sah_hcp_unspent_balances(c_n, null)->>'participant')::numeric is distinct from 0 then
    fails := fails || coalesce('[U16 a nil opening] ', '[sah_transitioned_hcp_regression.sql:302 failure (message had a NULL part)]');
  end if;
  -- U18: no portion below nil on any day, even when it ends above nil: +50 on 1 Jun, then 30 paid on 1 Apr.
  perform public.sah_record_hcp_unspent(c_n, 'participant', 'adjustment', 50, date '2026-06-01', 'Services Australia correction');
  begin
    perform public.sah_record_hcp_unspent(c_n, 'participant', 'contribution_paid', 30, date '2026-04-01', 'April statement');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('insufficient_balance' in v_err) = 0 then
    fails := fails || coalesce(format('[U18 an outflow before the money came in: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:312 failure (message had a NULL part)]');
  end if;
  -- U19: Nora (first approved 2025) may record a nil provider-held portion, but nothing into it.
  perform public.sah_record_hcp_unspent(c_n, 'provider_held_commonwealth', 'opening', 0, date '2026-02-15');
  begin
    perform public.sah_record_hcp_unspent(c_n, 'provider_held_commonwealth', 'adjustment', 100, date '2026-03-01', 'Correction');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('no_provider_held_portion' in v_err) = 0 then
    fails := fails || coalesce(format('[U19 a provider-held adjustment for a 2025 approval: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:322 failure (message had a NULL part)]');
  end if;
  -- U20: Pat, first approved on 1 Sep 2021, may hold one; a return needs the home care account opened first; and
  -- the approval date cannot then move past 1 Sep 2021.
  j := public.sah_set_hcp_transition(c_p, 2, date '2025-11-01', date '2021-09-01', true);
  perform public.sah_record_hcp_unspent(c_p, 'provider_held_commonwealth', 'opening', 500, date '2025-10-31');
  for q in select * from (values ('U20 a return before the home care account is opened', 'return', 'no_opening'),
                                 ('U21 a later approval date with a provider-held portion', 'approval', 'provider_held_conflict')) v(label, what, want) loop
    begin
      if q.what = 'return' then
        perform public.sah_record_hcp_unspent(c_p, 'provider_held_commonwealth', 'returned', 100, date '2026-01-10', 'Returned');
      else
        perform public.sah_set_hcp_transition(c_p, 2, date '2025-11-01', date '2022-01-01', true);
      end if;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:340 failure (message had a NULL part)]');
    end if;
  end loop;
  begin
    perform public.sah_record_hcp_unspent(c_o, 'participant', 'opening', 100, date '2025-10-31');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('client not in your organisation' in v_err) = 0 then
    fails := fails || coalesce(format('[U17 another organisation''s client: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:349 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_record_hcp_unspent(c_cls, 'participant', 'opening', 100, date '2025-10-31');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('not_transitioned' in v_err) = 0 then
    fails := fails || coalesce(format('[U11 unspent funds for a client never on a package: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:357 failure (message had a NULL part)]');
  end if;

  -- ---- D: the expected draw-down, quarter by quarter ----------------------------------------------------
  -- Dora, level 4 (15,000.00: 13,500.00 services a quarter), first approved 2020: 300.00 held by us, 1,000.00 in the
  -- home care account. July and October each 300.00 over.
  j := public.sah_set_hcp_transition(c_d, 4, date '2025-11-01', date '2020-05-01', true);
  j := public.provision_sah_transitioned_quarter_budget(c_d, date '2026-07-01');
  j := public.provision_sah_transitioned_quarter_budget(c_d, date '2026-10-01');
  select id into b_d_q3 from public.funding_buckets where client_id = c_d and category_code = 'sah_service' and effective_from = date '2026-07-01';
  select id into b_d_q4 from public.funding_buckets where client_id = c_d and category_code = 'sah_service' and effective_from = date '2026-10-01';
  perform public.sah_record_hcp_unspent(c_d, 'provider_held_commonwealth', 'opening', 300, date '2025-10-31');
  perform public.sah_record_hcp_unspent(c_d, 'commonwealth_held', 'opening', 1000, date '2025-10-31');
  insert into public.budget_ledger (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, description)
  values (v_t, c_d, b_d_q3, 'debit', 13800, 'manual', 'regression: July quarter, 300.00 over'),
         (v_t, c_d, b_d_q4, 'debit', 13800, 'manual', 'regression: October quarter, 300.00 over');
  -- D1: July draws the 300.00 we hold; October, what is left: 300.00 from the home care account.
  j := public._sah_hcp_quarter_drawdown(c_d, date '2026-07-01');
  if (j->>'over_budget')::numeric is distinct from 300 or (j->>'expected_provider_held_commonwealth')::numeric is distinct from 300
     or (j->>'expected_commonwealth_held')::numeric is distinct from 0 then
    fails := fails || coalesce(format('[D1 July 300.00 over: from the portion we hold: %s] ', j), '[sah_transitioned_hcp_regression.sql:377 failure (message had a NULL part)]');
  end if;
  j := public._sah_hcp_quarter_drawdown(c_d, date '2026-10-01');
  if (j->>'expected_provider_held_commonwealth')::numeric is distinct from 0 or (j->>'expected_commonwealth_held')::numeric is distinct from 300
     or (j->>'not_covered')::numeric is distinct from 0 then
    fails := fails || coalesce(format('[D1 October 300.00 over: the portion we held is gone, so the home care account: %s] ', j), '[sah_transitioned_hcp_regression.sql:382 failure (message had a NULL part)]');
  end if;
  -- D2: the July draw-down, seen on a payment statement dated in October, counts for July's claims.
  perform public.sah_record_hcp_unspent(c_d, 'provider_held_commonwealth', 'drawdown', 300, date '2026-10-20', 'Claim payment statement', null, date '2026-07-01');
  j := public._sah_hcp_quarter_drawdown(c_d, date '2026-07-01');
  if (j->>'recorded_provider_held_commonwealth')::numeric is distinct from 300 or (j->>'expected_provider_held_commonwealth')::numeric is distinct from 300 then
    fails := fails || coalesce(format('[D2 July''s recorded draw-down: %s] ', j), '[sah_transitioned_hcp_regression.sql:388 failure (message had a NULL part)]');
  end if;
  j := public._sah_hcp_quarter_drawdown(c_d, date '2026-10-01');
  if (j->>'recorded_provider_held_commonwealth')::numeric is distinct from 0 or (j->>'expected_commonwealth_held')::numeric is distinct from 300 then
    fails := fails || coalesce(format('[D2 October is not given July''s draw-down: %s] ', j), '[sah_transitioned_hcp_regression.sql:392 failure (message had a NULL part)]');
  end if;
  -- D3: October 1,300.00 over: 1,000.00 from the home care account, 300.00 not covered.
  insert into public.budget_ledger (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, description)
  values (v_t, c_d, b_d_q4, 'debit', 1000, 'manual', 'regression: further over the budget');
  j := public._sah_hcp_quarter_drawdown(c_d, date '2026-10-01');
  if (j->>'over_budget')::numeric is distinct from 1300 or (j->>'expected_commonwealth_held')::numeric is distinct from 1000
     or (j->>'not_covered')::numeric is distinct from 300 then
    fails := fails || coalesce(format('[D3 more over than the unspent funds hold: %s] ', j), '[sah_transitioned_hcp_regression.sql:400 failure (message had a NULL part)]');
  end if;
  -- D4: a draw-down needs its claims' quarter.
  begin
    perform public.sah_record_hcp_unspent(c_d, 'commonwealth_held', 'drawdown', 10, date '2026-12-20', 'statement');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_quarter_required' in v_err) = 0 then
    fails := fails || coalesce(format('[D4 a draw-down with no quarter: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:409 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_record_hcp_unspent(c_d, 'commonwealth_held', 'drawdown', 10, date '2026-12-20', 'statement', null, date '2027-01-01');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('claim_quarter_after_date' in v_err) = 0 then
    fails := fails || coalesce(format('[D5 a draw-down for a quarter not yet started: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:417 failure (message had a NULL part)]');
  end if;
  -- D6: a draw-down recorded for the claims of a quarter with no bucket here (April) is spent too: October's
  -- 1,300.00 over now gets 900.00 from the home care account, and 400.00 is not covered.
  perform public.sah_record_hcp_unspent(c_d, 'commonwealth_held', 'drawdown', 100, date '2026-06-30', 'Claim payment statement', null, date '2026-04-01');
  j := public._sah_hcp_quarter_drawdown(c_d, date '2026-10-01');
  if (j->>'expected_commonwealth_held')::numeric is distinct from 900 or (j->>'not_covered')::numeric is distinct from 400 then
    fails := fails || coalesce(format('[D6 a draw-down for a quarter with no bucket: %s] ', j), '[sah_transitioned_hcp_regression.sql:424 failure (message had a NULL part)]');
  end if;

  -- ---- E: exit obligations -----------------------------------------------------------------------------------
  j := public.sah_hcp_exit_obligations(c_d, date '2026-12-31');
  if (j->>'return_to_services_australia')::numeric is distinct from 0 or (j->>'return_by') is distinct from '2027-03-01'
     or (j->>'refund_by') is distinct from '2027-03-11' or (j->>'notify_services_australia_by') is distinct from '2027-01-28'
     or (j->>'finalise_claims_by') is distinct from '2027-03-01' then
    fails := fails || coalesce(format('[E1 Dora''s exit on 31 Dec 2026: %s] ', j), '[sah_transitioned_hcp_regression.sql:432 failure (message had a NULL part)]');
  end if;
  j := public.sah_hcp_exit_obligations(c_g, date '2026-12-31');
  if (j->>'refund_to_participant')::numeric is distinct from 650.00 then
    fails := fails || coalesce(format('[E2 Gail''s participant portion to refund: %s] ', j), '[sah_transitioned_hcp_regression.sql:436 failure (message had a NULL part)]');
  end if;

  -- ---- G: grandfathered contributions --------------------------------------------------------------------------
  v_id := public.sah_set_participant_contribution_rate(c_g, date '2025-11-01', 20, 25, 'grandfathered', 'SA notice 1');
  for q in select * from (values
      ('G1 a grandfathered rate above 25%', c_g, date '2026-01-01', 20::numeric, 30::numeric, 'grandfathered', 'grandfathered_above_25'),
      ('G2 a notice above 25% for a grandfathered person', c_g, date '2026-02-01', 30, 10, 'notice', 'grandfathered_above_25'),
      ('G3 any rate when no income-tested care fee was paid', c_z, date '2025-11-01', 5, 5, 'grandfathered', 'grandfathered_nil'),
      ('G4 the grandfathered basis for someone who is not', c_tr, date '2025-11-01', 10, 10, 'grandfathered', 'grandfathered_basis_needs_transition')
    ) v(label, client, d, ind, el, basis, want) loop
    begin
      perform public.sah_set_participant_contribution_rate(q.client, q.d, q.ind, q.el, q.basis, 'SA notice');
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:453 failure (message had a NULL part)]');
    end if;
  end loop;
  v_id := public.sah_set_participant_contribution_rate(c_z, date '2025-11-01', 0, 0, 'grandfathered', 'SA notice nil');
  v_id := public.sah_set_participant_contribution_rate(c_tr, date '2025-11-01', 50, 80, 'notice', 'SA notice self-funded');
  -- G5: a grandfathered person with no rate of their own is never priced from the class table (80% for self-funded):
  -- nil when they paid no fee (Yuri), no contribution yet when they did (Gwen).
  select * into q from public._sah_line_quote(v_t, c_y, 'SAH-DA', date '2026-10-05', 2, 70);
  if q.participant_contribution is distinct from 0.00 or q.problem is not null then
    fails := fails || coalesce(format('[G5 Yuri (grandfathered, no fee before): contribution %s, problem %s] ', q.participant_contribution, q.problem), '[sah_transitioned_hcp_regression.sql:462 failure (message had a NULL part)]');
  end if;
  select * into q from public._sah_line_quote(v_t, c_g2, 'SAH-DA', date '2026-10-05', 2, 70);
  if q.participant_contribution is not null or q.problem is distinct from 'no_contribution_rate' then
    fails := fails || coalesce(format('[G6 Gwen (grandfathered, fee before, no notice): contribution %s, problem %s] ', q.participant_contribution, q.problem), '[sah_transitioned_hcp_regression.sql:466 failure (message had a NULL part)]');
  end if;
  -- G7: Gail's own grandfathered rate prices her services: 2h x 70 everyday living at 25% = 35.00.
  select * into q from public._sah_line_quote(v_t, c_g, 'SAH-DA', date '2026-10-05', 2, 70);
  if q.participant_contribution is distinct from 35.00 then
    fails := fails || coalesce(format('[G7 Gail''s grandfathered rate: contribution %s] ', q.participant_contribution), '[sah_transitioned_hcp_regression.sql:471 failure (message had a NULL part)]');
  end if;
  -- G8: Tran cannot be made grandfathered while a 50/80 rate is recorded.
  begin
    perform public.sah_set_hcp_transition(c_tr, 4, date '2025-11-01', date '2024-01-01', true);
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('grandfathered_rates_conflict' in v_err) = 0 then
    fails := fails || coalesce(format('[G8 a transition that conflicts with recorded rates: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:480 failure (message had a NULL part)]');
  end if;

  -- G9: Gail has a grandfathered 20/25 rate: she cannot become not-grandfathered, nor nil (no fee) while it stands.
  for q in select * from (values
      ('G9 not grandfathered while a grandfathered rate stands', date '2025-01-01', true, 'grandfathered_basis_in_use'),
      ('G10 no fee before while a 20/25 rate stands', date '2021-03-01', false, 'grandfathered_rates_conflict')
    ) v(label, approval, paid, want) loop
    begin
      perform public.sah_set_hcp_transition(c_g, 3, date '2025-11-01', q.approval, q.paid);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:494 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- H: billing ------------------------------------------------------------------------------------------
  -- H1: Hana is recorded as transitioned (level 2, grandfathered, no fee: nil contributions) and a November shift is
  -- billed before any quarter is provisioned: no debit, and the alert. H2: an earlier shift billed before the
  -- transition was recorded went to her legacy bucket at the full price. Provisioning October debits the first and
  -- moves the second: each 2h x 70 = 140.00 subsidy (nil contribution) on the October services bucket.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, c_h, (select id from public.care_plans where client_id = c_h), date '2026-11-04', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_h2;
  j := public.bill_completed_shift(s_h2, null);
  if (select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') from public.budget_ledger l where l.shift_id = s_h2 and l.entry_type = 'debit')
     is distinct from b_h_care || '=140.00' then
    fails := fails || coalesce(format('[H0 fixture: before the transition, the legacy bucket at the full price (%s)] ', j), '[sah_transitioned_hcp_regression.sql:508 failure (message had a NULL part)]');
  end if;
  j := public.sah_set_hcp_transition(c_h, 2, date '2025-11-01', date '2022-01-01', false);
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, c_h, (select id from public.care_plans where client_id = c_h), date '2026-11-03', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_h1;
  j := public.bill_completed_shift(s_h1, null);
  if exists (select 1 from public.budget_ledger l where l.shift_id = s_h1 and l.entry_type = 'debit')
     or not exists (select 1 from public.shift_alerts a where a.shift_id = s_h1 and a.alert_type = 'budget_not_provisioned' and a.status = 'open') then
    fails := fails || coalesce(format('[H1 billed before the quarter was provisioned: %s] ', j), '[sah_transitioned_hcp_regression.sql:516 failure (message had a NULL part)]');
  end if;
  j := public.provision_sah_transitioned_quarter_budget(c_h, date '2026-10-01');
  select string_agg(x.k || '=' || x.v, ',' order by x.k) into v_txt
    from (select l.shift_id = s_h1 as first, case when l.shift_id = s_h1 then 'H1' else 'H2' end || '@'
                 || case b.category_code when 'sah_service' then 'services' else b.category_code end as k,
                 round(sum(l.amount), 2) as v
            from public.budget_ledger l join public.funding_buckets b on b.id = l.funding_bucket_id
           where l.shift_id in (s_h1, s_h2) and l.entry_type = 'debit' group by 1, 2 having round(sum(l.amount), 2) <> 0) x;
  if v_txt is distinct from 'H1@services=140.00,H2@services=140.00' then
    fails := fails || coalesce(format('[H2 provisioning debits and moves the billed shifts: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:526 failure (message had a NULL part)]');
  end if;
  -- H3: Ivy had no bucket at all: her shift billed before the transition was recorded is debited when October is
  -- provisioned (not grandfathered, self-funded at 80%: a 28.00 subsidy on 140.00).
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, c_i, (select id from public.care_plans where client_id = c_i), date '2026-11-05', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_i1;
  j := public.bill_completed_shift(s_i1, null);
  j := public.sah_set_hcp_transition(c_i, 2, date '2025-11-01', date '2025-02-01', true);
  j := public.provision_sah_transitioned_quarter_budget(c_i, date '2026-10-01');
  select string_agg(b.category_code || '=' || round(l.amount, 2), ',') into v_txt
    from public.budget_ledger l join public.funding_buckets b on b.id = l.funding_bucket_id
   where l.shift_id = s_i1 and l.entry_type = 'debit';
  if v_txt is distinct from 'sah_service=28.00' then
    fails := fails || coalesce(format('[H3 a shift with no budget before the transition: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:539 failure (message had a NULL part)]');
  end if;
  -- H4: Jack was funded by classification and priced from the class table (80%: a 28.00 subsidy on 140.00); recording
  -- him as grandfathered with no fee re-prices the billed shift to the full 140.00.
  j := public.provision_sah_quarter_budget(c_j, 4, date '2026-10-01');
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, c_j, (select id from public.care_plans where client_id = c_j), date '2026-11-06', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_j1;
  j := public.bill_completed_shift(s_j1, null);
  select round(sum(l.amount), 2)::text into v_txt from public.budget_ledger l where l.shift_id = s_j1 and l.entry_type = 'debit';
  if v_txt is distinct from '28.00' then
    fails := fails || coalesce(format('[H4 fixture: Jack''s shift at the class rate: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:549 failure (message had a NULL part)]');
  end if;
  j := public.sah_set_hcp_transition(c_j, 3, date '2025-11-01', date '2022-06-01', false);
  select round(sum(l.amount), 2)::text into v_txt from public.budget_ledger l where l.shift_id = s_j1 and l.entry_type = 'debit';
  if v_txt is distinct from '140.00' or (j->>'shifts_repriced')::int is distinct from 1 then
    fails := fails || coalesce(format('[H4 recording the transition re-prices the billed shift: %s (%s)] ', v_txt, j), '[sah_transitioned_hcp_regression.sql:554 failure (message had a NULL part)]');
  end if;

  -- H5: Lou (self-funded, 80%) had a shift billed at the full 140.00 on her legacy bucket before the transition was
  -- recorded. Recording it (not grandfathered) changes nothing; a reconcile before her quarter is provisioned leaves
  -- the debit where it is (no bucket to move it to); provisioning by classification brings it onto the quarter at the
  -- 28.00 subsidy.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, c_l, (select id from public.care_plans where client_id = c_l), date '2026-11-07', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_l1;
  j := public.bill_completed_shift(s_l1, null);
  j := public.sah_set_hcp_transition(c_l, 2, date '2025-11-01', date '2025-03-01', true);
  j := public._reconcile_shift_charges(s_l1, 'regression', null);
  select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') into v_txt
    from public.budget_ledger l where l.shift_id = s_l1 and l.entry_type = 'debit';
  if v_txt is distinct from b_l_care || '=140.00' then
    fails := fails || coalesce(format('[H5 before provisioning, the legacy debit is left as it is: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:569 failure (message had a NULL part)]');
  end if;
  j := public.provision_sah_quarter_budget(c_l, 4, date '2026-10-01');
  select string_agg(x.k || '=' || x.v, ',' order by x.k) into v_txt
    from (select b.category_code as k, round(sum(l.amount), 2) as v
            from public.budget_ledger l join public.funding_buckets b on b.id = l.funding_bucket_id
           where l.shift_id = s_l1 and l.entry_type = 'debit' group by 1) x;
  if v_txt is distinct from 'care=0.00,sah_service=28.00' then
    fails := fails || coalesce(format('[H5 classification provisioning moves it at the subsidy: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:577 failure (message had a NULL part)]');
  end if;

  -- H6: Nora transitioned on 15 Feb 2026 (her January quarter is provisioned from her level): a shift on 2 Feb, before
  -- she transitioned, is not a Support at Home shift and is not drawn from that quarter.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, c_n, (select id from public.care_plans where client_id = c_n), date '2026-02-02', '09:00', '10:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_n1;
  j := public.bill_completed_shift(s_n1, null);
  if (j->>'billed') is distinct from 'true'
     or exists (select 1 from public.budget_ledger l join public.funding_buckets b on b.id = l.funding_bucket_id
                 where l.shift_id = s_n1 and b.category_code like 'sah_%') then
    fails := fails || coalesce(format('[H6 a shift before the transition date: %s] ', j), '[sah_transitioned_hcp_regression.sql:588 failure (message had a NULL part)]');
  end if;

  -- ---- R: removing a transition, and nothing recorded -------------------------------------------------------
  j := public.sah_set_hcp_transition(c_k, 1, date '2025-11-01', null, null);
  if (select count(*) from public.sah_hcp_transitions where client_id = c_k) <> 1 then
    fails := fails || coalesce('[R0 fixture: Kim''s transition] ', '[sah_transitioned_hcp_regression.sql:594 failure (message had a NULL part)]');
  end if;
  -- R1: Kim is transitioned with nothing recorded: the statement still says the unspent funds are not held.
  v_txt := public._sah_statement_html(public._sah_statement_payload(c_k, date '2026-11-01', false, false));
  if position('and Home Care Package unspent funds.' in v_txt) = 0 then
    fails := fails || coalesce('[R1 a transition with nothing recorded shows no 0.00 balances] ', '[sah_transitioned_hcp_regression.sql:599 failure (message had a NULL part)]');
  end if;
  perform public.sah_delete_hcp_transition(c_k);
  if exists (select 1 from public.sah_hcp_transitions where client_id = c_k)
     or not exists (select 1 from public.audit_logs where tenant_id = v_t and action = 'sah_hcp_transition_deleted' and entity_id = c_k) then
    fails := fails || coalesce('[R2 a transition recorded in error is removed, and audited] ', '[sah_transitioned_hcp_regression.sql:604 failure (message had a NULL part)]');
  end if;
  perform public.sah_delete_hcp_transition(c_j);
  select round(sum(l.amount), 2)::text into v_txt from public.budget_ledger l where l.shift_id = s_j1 and l.entry_type = 'debit';
  if v_txt is distinct from '28.00' then
    fails := fails || coalesce(format('[R5 removing Jack''s transition re-prices his shift back: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:609 failure (message had a NULL part)]');
  end if;
  for q in select * from (values ('R3 with unspent funds recorded', c_g, 'has_movements'), ('R4 with quarters provisioned from the level', c_h, 'hcp_quarters_provisioned')) v(label, client, want) loop
    begin
      perform public.sah_delete_hcp_transition(q.client);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position(q.want in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:618 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- S: the monthly statement ------------------------------------------------------------------------------
  j := public._sah_statement_payload(c_g, date '2026-11-01', false, false);
  if (j->'hcp_unspent_funds'->>'participant')::numeric is distinct from 700.00 or (j->'hcp_unspent_funds'->>'commonwealth_held')::numeric is distinct from 5000.00
     or (j->'hcp_unspent_funds'->>'provider_held_commonwealth')::numeric is distinct from 1200.00 or (j->'hcp_unspent_funds'->>'as_at') is distinct from '2026-11-30' then
    fails := fails || coalesce(format('[S1 November''s statement: the portions at 30 Nov 2026: %s] ', j->'hcp_unspent_funds'), '[sah_transitioned_hcp_regression.sql:626 failure (message had a NULL part)]');
  end if;
  v_txt := public._sah_statement_html(j);
  if position('Home Care Package unspent funds</h3>' in v_txt) = 0 or position(public._pm_money(700.00) in v_txt) = 0
     or position(public._pm_money(6900.00) in v_txt) = 0 or position('and Home Care Package unspent funds.' in v_txt) > 0 then
    fails := fails || coalesce('[S2 the statement shows the unspent funds and no longer says they are not held] ', '[sah_transitioned_hcp_regression.sql:631 failure (message had a NULL part)]');
  end if;
  v_txt := public._sah_statement_html(public._sah_statement_payload(c_cls, date '2026-11-01', false, false));
  if position('and Home Care Package unspent funds.' in v_txt) = 0 or position('Home Care Package unspent funds</h3>' in v_txt) > 0 then
    fails := fails || coalesce('[S3 someone never on a package: the statement still says they are not held] ', '[sah_transitioned_hcp_regression.sql:635 failure (message had a NULL part)]');
  end if;

  j := public._sah_statement_payload(c_n, date '2026-03-01', false, false);
  v_txt := public._sah_statement_html(j);
  if (j->'hcp_unspent_funds'->>'participant')::numeric is distinct from 0 or (j->'hcp_unspent_funds'->>'commonwealth_held') is not null
     or position('Not recorded' in v_txt) = 0 then
    fails := fails || coalesce(format('[S4 a portion never recorded is not shown as nil: %s] ', j->'hcp_unspent_funds'), '[sah_transitioned_hcp_regression.sql:642 failure (message had a NULL part)]');
  end if;

  -- ---- A: access ---------------------------------------------------------------------------------------------
  j := public.sah_hcp_overview(c_d);
  if (j->'transition'->>'hcp_level') is distinct from '4' or jsonb_array_length(j->'movements') <> 4
     or jsonb_array_length(j->'quarters') <> 2 or (j->'quarters'->1->>'over_budget')::numeric is distinct from 1300.00 then
    fails := fails || coalesce(format('[A1 the staff overview: %s] ', j), '[sah_transitioned_hcp_regression.sql:649 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  for q in select * from (values ('A2 overview'), ('A3 transition'), ('A4 movement'), ('A4b removal'), ('A5 provisioning'), ('A6 exit')) v(label) loop
    begin
      case q.label
        when 'A2 overview' then perform public.sah_hcp_overview(c_g);
        when 'A3 transition' then perform public.sah_set_hcp_transition(c_g, 1);
        when 'A4 movement' then perform public.sah_record_hcp_unspent(c_g, 'participant', 'adjustment', 1, current_date, 'worker');
        when 'A4b removal' then perform public.sah_delete_hcp_transition(c_g);
        when 'A5 provisioning' then perform public.provision_sah_transitioned_quarter_budget(c_g, date '2027-01-01');
        else perform public.sah_hcp_exit_obligations(c_g, current_date);
      end case;
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('not authorised' in v_err) = 0 then
      fails := fails || coalesce(format('[%s by a support worker: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:666 failure (message had a NULL part)]');
    end if;
  end loop;
  -- A7: row access as the signed-in roles: the worker sees no rows, the manager sees the organisation's.
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.sah_hcp_unspent_movements;
  if v_n <> 0 or (select count(*) from public.sah_hcp_transitions) <> 0 then
    fails := fails || coalesce(format('[A7 a support worker reads the unspent funds: %s rows] ', v_n), '[sah_transitioned_hcp_regression.sql:673 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.sah_hcp_unspent_movements;
  perform set_config('role', 'postgres', true);
  if v_n <> (select count(*) from public.sah_hcp_unspent_movements where tenant_id = v_t) or v_n = 0 then
    fails := fails || coalesce(format('[A7 the manager reads the organisation''s movements: %s rows] ', v_n), '[sah_transitioned_hcp_regression.sql:681 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_hcp_exit_obligations(c_o, date '2026-12-31');
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('client not in your organisation' in v_err) = 0 then
    fails := fails || coalesce(format('[A8b exit obligations for another organisation''s client: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:689 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_hcp_overview(c_o);
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('client not in your organisation' in v_err) = 0 then
    fails := fails || coalesce(format('[A8 another organisation''s client: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:697 failure (message had a NULL part)]');
  end if;
  -- A9: the helpers are internal and the tables closed to client writes.
  for v_txt in select unnest(array['public._sah_hcp_unspent_balances(uuid, date)', 'public._sah_hcp_quarter_drawdown(uuid, date)',
                                   'public._sah_hcp_drawdowns(uuid)', 'public._sah_hcp_adopt_billed_shifts(uuid, date, date, uuid)',
                                   'public._sah_hcp_reprice_contributions(uuid, date, uuid)',
                                   'public._sah_hcp_exit_obligations(uuid, date)', 'public.tg_sah_rate_grandfathered()']) loop
    if has_function_privilege('authenticated', v_txt, 'execute') or has_function_privilege('anon', v_txt, 'execute') then
      fails := fails || coalesce(format('[A9 %s is callable by clients] ', v_txt), '[sah_transitioned_hcp_regression.sql:705 failure (message had a NULL part)]');
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.sah_hcp_unspent_movements', 'insert')
     or has_table_privilege('authenticated', 'public.sah_hcp_transitions', 'update')
     or has_table_privilege('authenticated', 'public.sah_hcp_level_budgets', 'insert')
     or has_table_privilege('anon', 'public.sah_hcp_unspent_movements', 'select') then
    fails := fails || coalesce('[A9 the tables are open to client writes or to anon] ', '[sah_transitioned_hcp_regression.sql:712 failure (message had a NULL part)]');
  end if;
  -- A10: the actions are server-only audit rows, and they were written.
  if not (array['sah_hcp_transition_set', 'sah_hcp_unspent_recorded', 'sah_hcp_transition_deleted'] <@ public.audit_server_only_actions())
     or (select count(*) from public.audit_logs where tenant_id = v_t and action = 'sah_hcp_unspent_recorded') < 10
     or not exists (select 1 from public.audit_logs where tenant_id = v_t and action = 'sah_hcp_transition_set' and entity_id = c_g) then
    fails := fails || coalesce('[A10 the audit rows] ', '[sah_transitioned_hcp_regression.sql:718 failure (message had a NULL part)]');
  end if;
  -- ---- X: frozen pricing survives a transition that does not change the contribution (last: retires a row) ------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.provision_sah_quarter_budget(c_m, 4, date '2026-10-01');
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, c_m, (select id from public.care_plans where client_id = c_m), date '2026-11-10', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_m1;
  j := public.bill_completed_shift(s_m1, null);
  -- X1: after billing, Mia's means-test class changes (to one at 50%), then she is recorded as transitioned, not
  -- grandfathered: her shift keeps its 28.00 (frozen at 80%) and its frozen pricing.
  insert into public.sah_contribution_rates (tenant_id, service_category, means_test_class, contribution_percent, effective_from)
  values (v_t, 'everyday_living', 'part_pensioner', 50, date '2025-11-01');
  update public.clients set means_test_class = 'part_pensioner' where id = c_m;
  j := public.sah_set_hcp_transition(c_m, 2, date '2025-11-01', date '2025-03-01', true);
  select round(sum(l.amount), 2)::text || '/' || (select count(*) from public.budget_ledger_pricing p join public.budget_ledger b on b.id = p.ledger_id where b.shift_id = s_m1)
    into v_txt from public.budget_ledger l where l.shift_id = s_m1 and l.entry_type = 'debit';
  if v_txt is distinct from '28.00/1' or (j->>'shifts_repriced')::int is distinct from 0 then
    fails := fails || coalesce(format('[X1 a transition that changes nothing leaves the frozen debit alone: %s (%s)] ', v_txt, j), '[sah_transitioned_hcp_regression.sql:735 failure (message had a NULL part)]');
  end if;
  -- X2: the price row is retired, and she is found to be grandfathered with a fee but no notified rate yet: nothing
  -- the rules can price now, so still 28.00.
  update public.sah_price_guide set is_active = false, effective_to = current_date where tenant_id = v_t and service_code = 'SAH-DA';
  j := public.sah_set_hcp_transition(c_m, 2, date '2025-11-01', date '2023-03-01', true);
  select round(sum(l.amount), 2)::text into v_txt from public.budget_ledger l where l.shift_id = s_m1 and l.entry_type = 'debit';
  if v_txt is distinct from '28.00' then
    fails := fails || coalesce(format('[X2 grandfathered with no rate yet keeps the frozen debit: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:743 failure (message had a NULL part)]');
  end if;
  -- ---- K: the quarter key ---------------------------------------------------------------------------------
  -- Quinn is funded by classification 4 (5,000.00 a quarter: 4,500.00 services, 500.00 care management).
  -- K1: the old page's key for July (30 Jun, a UTC date in Australia) provisions July on its own dates.
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.provision_sah_quarter_budget(c_q, 4, date '2026-06-30');
  select string_agg(b.category_code || ' ' || b.effective_from || '..' || b.effective_until || ' ' || round(b.allocated_amount, 2), ','
                    order by b.category_code)
    into v_txt from public.funding_buckets b where b.client_id = c_q;
  if (j->>'quarter_start') is distinct from '2026-07-01'
     or v_txt is distinct from 'sah_care_management 2026-07-01..2026-09-30 500.00,sah_service 2026-07-01..2026-09-30 4500.00' then
    fails := fails || coalesce(format('[K1 the day before July provisions July: %s / %s] ', j, v_txt), '[sah_transitioned_hcp_regression.sql:755 failure (message had a NULL part)]');
  end if;
  -- K2: July's first day finds it provisioned; a day inside a quarter, or none, is refused.
  j := public.provision_sah_quarter_budget(c_q, 4, date '2026-07-01');
  if (j->>'already_provisioned') is distinct from 'true' then
    fails := fails || coalesce(format('[K2 1 Jul is the same quarter: %s] ', j), '[sah_transitioned_hcp_regression.sql:760 failure (message had a NULL part)]');
  end if;
  for q in select * from (values ('K2 a day inside the quarter', date '2026-08-15'), ('K2 no quarter', null::date)) v(label, d) loop
    begin
      perform public.provision_sah_quarter_budget(c_q, 4, q.d);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('quarter_start must be the first day of a calendar quarter' in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:769 failure (message had a NULL part)]');
    end if;
  end loop;
  -- K3: carry-over with the old keys (30 Jun to 30 Sep) moves July's unspent into October: 4,500.00 unspent, capped
  -- at 1,000.00. A day inside a quarter is refused.
  j := public.provision_sah_quarter_budget(c_q, 4, date '2026-10-01');
  j := public.sah_carryover(c_q, date '2026-06-30', date '2026-09-30');
  select round(b.allocated_amount, 2)::text into v_txt from public.funding_buckets b
   where b.client_id = c_q and b.category_code = 'sah_service' and b.effective_from = date '2026-10-01';
  if round((j->>'carried_over')::numeric, 2) is distinct from 1000.00 or v_txt is distinct from '5500.00' then
    fails := fails || coalesce(format('[K3 carry-over with the old keys: %s / %s] ', j, v_txt), '[sah_transitioned_hcp_regression.sql:779 failure (message had a NULL part)]');
  end if;
  for q in select * from (values ('K3 carry-over from a day inside a quarter', date '2026-07-15', date '2026-10-01'),
                                 ('K3 carry-over to a day inside a quarter', date '2026-07-01', date '2026-11-01'),
                                 ('K3 carry-over to no quarter', date '2026-07-01', null::date)) v(label, f, t) loop
    begin
      perform public.sah_carryover(c_q, q.f, q.t);
      v_err := null;
    exception when others then v_err := sqlerrm;
    end;
    if v_err is null or position('quarter_start must be the first day of a calendar quarter' in v_err) = 0 then
      fails := fails || coalesce(format('[%s: %s] ', q.label, coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:790 failure (message had a NULL part)]');
    end if;
  end loop;

  -- Rhea (self-funded, 80%: a 28.00 subsidy on 2h x 70 domestic assistance; care management carries no contribution,
  -- so 140.00) has four quarters of buckets made with the old key, as the owner would find them: October 2025
  -- 30 Sep..29 Dec, January 31 Dec..30 Mar, April 31 Mar..29 Jun, July 30 Jun..29 Sep (active). Shifts billed on them:
  --   R1 30 Jun (debited from July), R2 30 Sep (no bucket: not debited), R3 10 Aug (July, stays),
  --   R4 30 Dec 2025 (no bucket: not debited), R5 31 Dec 2025 (debited from January, across the year end),
  --   R6 30 Jun care management (debited from July's care management).
  perform set_config('request.jwt.claims', null, true);
  update public.sah_price_guide set is_active = true, effective_to = null where tenant_id = v_t and service_code = 'SAH-DA';  -- X2 retired it
  insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, service_type, unit, price_cap, effective_from) values
    (v_t, 'SAH-CM', 'Home support care management', 'clinical', 'care_management', 'Hour', 100, date '2025-11-01');
  for q in select * from (values (date '2025-09-30', date '2025-12-29', false), (date '2025-12-31', date '2026-03-30', false),
                                 (date '2026-03-31', date '2026-06-29', false), (date '2026-06-30', date '2026-09-29', true)) v(f, u, act) loop
    insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
    values (v_t, c_r, 'aged_care', 'Support at Home — Services', 'sah_service', 4500, 0, 0, q.f, q.u, q.act);
    insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
    values (v_t, c_r, 'aged_care', 'Care Management', 'sah_care_management', 500, 0, 0, q.f, q.u, q.act);
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  for q in select * from (values ('R1', date '2026-06-30', 'SAH-DA'), ('R2', date '2026-09-30', 'SAH-DA'), ('R3', date '2026-08-10', 'SAH-DA'),
                                 ('R4', date '2025-12-30', 'SAH-DA'), ('R5', date '2025-12-31', 'SAH-DA'), ('R6', date '2026-06-30', 'SAH-CM')) v(k, d, svc) loop
    insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type, notes)
    values (v_t, c_r, (select id from public.care_plans where client_id = c_r), q.d,
            case when q.svc = 'SAH-CM' then time '13:00' else time '09:00' end, case when q.svc = 'SAH-CM' then time '15:00' else time '11:00' end,
            'completed', 70, 'aged_care', q.svc, 'K ' || q.k) returning id into v_id;
    j := public.bill_completed_shift(v_id, null);
  end loop;
  v_txt := (select string_agg(x.k || '=' || x.v, ',' order by x.k)
              from (select cs.notes || '@' || b.effective_from || '/' || b.category_code as k, round(sum(l.amount), 2) as v
                      from public.budget_ledger l join public.client_shifts cs on cs.id = l.shift_id
                      join public.funding_buckets b on b.id = l.funding_bucket_id
                     where cs.client_id = c_r and l.entry_type = 'debit' group by 1 having round(sum(l.amount), 2) <> 0) x);
  if v_txt is distinct from 'K R1@2026-06-30/sah_service=28.00,K R3@2026-06-30/sah_service=28.00,K R5@2025-12-31/sah_service=28.00,K R6@2026-06-30/sah_care_management=140.00'
     or (select count(*) from public.shift_alerts a join public.client_shifts cs on cs.id = a.shift_id
          where cs.client_id = c_r and a.alert_type = 'budget_not_provisioned' and a.status = 'open') <> 2 then
    fails := fails || coalesce(format('[K4 fixture: debits on the old-key buckets: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:828 failure (message had a NULL part)]');
  end if;

  -- Hope has only an old-key October bucket (30 Sep..29 Dec), and a shift on 30 Sep debited from it. Ula's July was
  -- provisioned on the old key (30 Jun) at classification 4's 2025 amount (5,000.00), and 300.00 carried over into it;
  -- classification 4 is indexed to 5,200.00 from 1 Jul 2026.
  perform set_config('request.jwt.claims', null, true);
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_hp, 'aged_care', 'Support at Home — Services', 'sah_service', 4500, 0, 0, date '2026-09-30', date '2026-12-29', true) returning id into b_hp;
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_hp, 'aged_care', 'Care Management', 'sah_care_management', 500, 0, 0, date '2026-09-30', date '2026-12-29', true);
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_ts, 'aged_care', 'Support at Home — Services', 'sah_service', 3960, 0, 0, date '2026-09-30', date '2026-12-29', true) returning id into b_ts;
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_ts, 'aged_care', 'Care Management', 'sah_care_management', 440, 0, 0, date '2026-09-30', date '2026-12-29', true);
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_u, 'aged_care', 'Support at Home — Services', 'sah_service', 4800, 0, 0, date '2026-06-30', date '2026-09-29', true);
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_u, 'aged_care', 'Care Management', 'sah_care_management', 500, 0, 0, date '2026-06-30', date '2026-09-29', true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_t, v_mgr, 'sah_quarter_provisioned', 'clients', c_u,
          jsonb_build_object('classification', 4, 'quarter_start', date '2026-06-30', 'quarter_end', date '2026-09-29',
                             'quarterly_budget', 5000, 'care_management', 500, 'service_budget', 4500));
  -- Vic's April was provisioned on the old key (31 Mar) at 4,800.00, a figure the 2025 row had then and was corrected
  -- from since (to 5,000.00): the row in force is the same on 31 Mar and 1 Apr, so April is not re-priced.
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_v, 'aged_care', 'Support at Home — Services', 'sah_service', 4320, 0, 0, date '2026-03-31', date '2026-06-29', true);
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_v, 'aged_care', 'Care Management', 'sah_care_management', 480, 0, 0, date '2026-03-31', date '2026-06-29', true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_t, v_mgr, 'sah_quarter_provisioned', 'clients', c_v,
          jsonb_build_object('classification', 4, 'quarter_start', date '2026-03-31', 'quarter_end', date '2026-06-29',
                             'quarterly_budget', 4800, 'care_management', 480, 'service_budget', 4320));
  insert into public.sah_classification_budgets (classification, effective_from, quarterly_budget, care_management_pct)
  values (4, date '2026-07-01', 5200, 10)
  on conflict (classification, effective_from) do update set quarterly_budget = excluded.quarterly_budget, care_management_pct = excluded.care_management_pct;
  -- a bucket of another kind starting on 30 Jun is not a quarter key
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_c, 'aged_care', 'Care Services', 'care', 900, 0, 0, date '2026-06-30', date '2026-09-29', true) returning id into b_c_care;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, c_hp, (select id from public.care_plans where client_id = c_hp), date '2026-09-30', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_hp;
  j := public.bill_completed_shift(s_hp, null);
  j := public.sah_set_hcp_transition(c_ts, 2, date '2025-11-01', date '2025-02-01', true);
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, c_ts, (select id from public.care_plans where client_id = c_ts), date '2026-09-30', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_ts;
  j := public.bill_completed_shift(s_ts, null);
  if (select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') from public.budget_ledger l where l.shift_id = s_ts and l.entry_type = 'debit')
     is distinct from b_ts || '=28.00' then
    fails := fails || coalesce(format('[K4 fixture: Tess''s 30 Sep shift on her old-key October bucket: %s] ', j), '[sah_transitioned_hcp_regression.sql:877 failure (message had a NULL part)]');
  end if;
  if (select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') from public.budget_ledger l where l.shift_id = s_hp and l.entry_type = 'debit')
     is distinct from b_hp || '=28.00' then
    fails := fails || coalesce(format('[K4 fixture: Hope''s 30 Sep shift on her old-key October bucket: %s] ', j), '[sah_transitioned_hcp_regression.sql:881 failure (message had a NULL part)]');
  end if;

  -- K5: Cora has an old-key October bucket and one on 1 Oct as well: the correction refuses, naming her.
  perform set_config('request.jwt.claims', null, true);
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_c, 'aged_care', 'Support at Home — Services', 'sah_service', 4500, 0, 0, date '2026-09-30', date '2026-12-29', false) returning id into v_id;
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  values (v_t, c_c, 'aged_care', 'Support at Home — Services', 'sah_service', 4500, 0, 0, date '2026-10-01', date '2026-12-31', true);
  begin
    perform public._sah_fix_quarter_keys();
    v_err := null;
  exception when others then v_err := sqlerrm;
  end;
  if v_err is null or position('quarter_key_conflict' in v_err) = 0 or position(c_c::text in v_err) = 0 then
    fails := fails || coalesce(format('[K5 an old-key bucket beside one on the quarter''s first day is refused: %s] ', coalesce(v_err, 'accepted')), '[sah_transitioned_hcp_regression.sql:896 failure (message had a NULL part)]');
  end if;
  delete from public.funding_buckets where id = v_id;

  -- K6: the correction moves every old-key Support at Home bucket (Rhea's eight, Hope's two, Ula's two) to its
  -- quarter's own dates; allocations and the active flag are kept; Cora's care bucket is not touched.
  select count(*) into v_n from public.funding_buckets b
   where b.category_code in ('sah_service', 'sah_care_management') and b.effective_from + 1 = date_trunc('quarter', b.effective_from + 1)::date;
  j := public._sah_fix_quarter_keys();
  select string_agg(b.category_code || ' ' || b.effective_from || '..' || b.effective_until || ' ' || round(b.allocated_amount, 2) || case when b.is_active then ' active' else '' end,
                    ',' order by b.effective_from, b.category_code)
    into v_txt from public.funding_buckets b where b.client_id = c_r;
  if v_n < 16 or (j->>'moved')::int is distinct from v_n
     or v_txt is distinct from 'sah_care_management 2025-10-01..2025-12-31 500.00,sah_service 2025-10-01..2025-12-31 4500.00,'
                               'sah_care_management 2026-01-01..2026-03-31 500.00,sah_service 2026-01-01..2026-03-31 4500.00,'
                               'sah_care_management 2026-04-01..2026-06-30 500.00,sah_service 2026-04-01..2026-06-30 4500.00,'
                               'sah_care_management 2026-07-01..2026-09-30 500.00 active,sah_service 2026-07-01..2026-09-30 4500.00 active'
     or (select b.effective_from::text || '..' || b.effective_until || ' ' || round(b.allocated_amount, 2) from public.funding_buckets b where b.id = b_c_care)
        is distinct from '2026-06-30..2026-09-29 900.00' then
    fails := fails || coalesce(format('[K6 the old-key buckets move to their quarters (%s of %s): %s] ', j, v_n, v_txt), '[sah_transitioned_hcp_regression.sql:915 failure (message had a NULL part)]');
  end if;
  -- K6b: the shifts on the changed days are re-routed: R1 to April, R2 and R4 debited (July, October 2025), R5 to
  -- October 2025 across the year end, R6 to April's care management; R3 stays as it was; no not-provisioned alert open.
  v_txt := (select string_agg(x.k || '=' || x.v, ',' order by x.k)
              from (select cs.notes || '@' || b.effective_from || '/' || b.category_code as k, round(sum(l.amount), 2) as v
                      from public.budget_ledger l join public.client_shifts cs on cs.id = l.shift_id
                      join public.funding_buckets b on b.id = l.funding_bucket_id
                     where cs.client_id = c_r and l.entry_type = 'debit' group by 1 having round(sum(l.amount), 2) <> 0) x);
  if v_txt is distinct from 'K R1@2026-04-01/sah_service=28.00,K R2@2026-07-01/sah_service=28.00,K R3@2026-07-01/sah_service=28.00,'
                            'K R4@2025-10-01/sah_service=28.00,K R5@2025-10-01/sah_service=28.00,K R6@2026-04-01/sah_care_management=140.00'
     or (select count(*) from public.budget_ledger l join public.client_shifts cs on cs.id = l.shift_id
          where cs.client_id = c_r and cs.notes = 'K R3' and l.entry_type = 'debit') <> 1
     or exists (select 1 from public.shift_alerts a join public.client_shifts cs on cs.id = a.shift_id
                 where cs.client_id = c_r and a.alert_type in ('budget_not_provisioned', 'budget_debit_held') and a.status = 'open') then
    fails := fails || coalesce(format('[K6b the shifts on the changed days are re-routed: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:930 failure (message had a NULL part)]');
  end if;
  select string_agg(round(b.spent_amount, 2)::text, ',' order by b.effective_from, b.category_code) into v_txt
    from public.funding_buckets b where b.client_id = c_r;
  if v_txt is distinct from '0.00,56.00,0.00,0.00,140.00,28.00,0.00,56.00' then
    fails := fails || coalesce(format('[K6c the buckets'' spending follows: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:935 failure (message had a NULL part)]');
  end if;
  -- K6d: Ula's July is re-priced from the July 2026 amount (5,200.00: 4,680.00 services, 520.00 care management),
  -- keeping the 300.00 carried over, with an audit row; Rhea's quarters had no provisioning record and keep theirs;
  -- Vic's April keeps the amount it was provisioned at.
  select string_agg(b.category_code || ' ' || b.effective_from || ' ' || round(b.allocated_amount, 2), ',' order by b.category_code) into v_txt
    from public.funding_buckets b where b.client_id = c_u;
  if v_txt is distinct from 'sah_care_management 2026-07-01 520.00,sah_service 2026-07-01 4980.00'
     or (j->>'repriced')::int < 1
     or not exists (select 1 from public.audit_logs l where l.action = 'sah_quarter_key_corrected' and l.entity_id = c_u
                     and l.new_data->>'old_quarter_start' = '2026-06-30' and l.new_data->>'quarter_start' = '2026-07-01'
                     and (l.new_data->>'quarterly_budget')::numeric = 5200 and (l.new_data->>'service_change')::numeric = 180
                     and (l.new_data->>'care_management_change')::numeric = 20)
     or (select count(*) from public.audit_logs l where l.action = 'sah_quarter_key_corrected' and l.entity_id = c_r) <> 4
     or (select string_agg(b.category_code || ' ' || b.effective_from || ' ' || round(b.allocated_amount, 2), ',' order by b.category_code)
           from public.funding_buckets b where b.client_id = c_v)
        is distinct from 'sah_care_management 2026-04-01 480.00,sah_service 2026-04-01 4320.00'
     or not exists (select 1 from public.audit_logs l where l.action = 'sah_quarter_key_corrected' and l.entity_id = c_v
                     and l.new_data->>'quarterly_budget' is null and (l.new_data->>'service_change')::numeric = 0) then
    fails := fails || coalesce(format('[K6d a July quarter provisioned on 30 Jun is funded from July''s amount: %s / %s] ', v_txt, j), '[sah_transitioned_hcp_regression.sql:954 failure (message had a NULL part)]');
  end if;
  -- K6e: Hope's 30 Sep debit has no July budget to go to: it is held on October, with an alert; provisioning July
  -- moves it there and resolves the alert.
  if (select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') from public.budget_ledger l where l.shift_id = s_hp and l.entry_type = 'debit')
       is distinct from b_hp || '=28.00'
     or not exists (select 1 from public.shift_alerts a where a.shift_id = s_hp and a.alert_type = 'budget_debit_held' and a.status = 'open')
     or (j->>'held')::int < 1 then
    fails := fails || coalesce(format('[K6e a debit with no quarter to go to is held, with an alert: %s] ', j), '[sah_transitioned_hcp_regression.sql:962 failure (message had a NULL part)]');
  end if;
  select string_agg(l.id::text, ',' order by l.id) into v_err from public.budget_ledger l where l.client_id = c_r;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.provision_sah_quarter_budget(c_hp, 4, date '2026-07-01');
  if (select string_agg(l.id::text, ',' order by l.id) from public.budget_ledger l where l.client_id = c_r) is distinct from v_err then
    fails := fails || coalesce('[K6e provisioning Hope''s July moves nothing of Rhea''s] ', '[sah_transitioned_hcp_regression.sql:968 failure (message had a NULL part)]');
  end if;
  select string_agg(b.effective_from || '/' || b.category_code || '=' || round(x.v, 2), ',') into v_txt
    from (select l.funding_bucket_id, sum(l.amount) v from public.budget_ledger l where l.shift_id = s_hp and l.entry_type = 'debit'
           group by 1 having sum(l.amount) <> 0) x join public.funding_buckets b on b.id = x.funding_bucket_id;
  if v_txt is distinct from '2026-07-01/sah_service=28.00'
     or exists (select 1 from public.shift_alerts a where a.shift_id = s_hp and a.alert_type = 'budget_debit_held' and a.status = 'open') then
    fails := fails || coalesce(format('[K6e provisioning July moves the held debit onto it: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:975 failure (message had a NULL part)]');
  end if;
  -- K6f: the same for Tess, who was on a Home Care Package: held, then moved when July is provisioned from her level.
  if not exists (select 1 from public.shift_alerts a where a.shift_id = s_ts and a.alert_type = 'budget_debit_held' and a.status = 'open') then
    fails := fails || coalesce('[K6f Tess''s 30 Sep debit is held, with an alert] ', '[sah_transitioned_hcp_regression.sql:979 failure (message had a NULL part)]');
  end if;
  perform public.provision_sah_transitioned_quarter_budget(c_ts, date '2026-07-01');
  select string_agg(b.effective_from || '/' || b.category_code || '=' || round(x.v, 2), ',') into v_txt
    from (select l.funding_bucket_id, sum(l.amount) v from public.budget_ledger l where l.shift_id = s_ts and l.entry_type = 'debit'
           group by 1 having sum(l.amount) <> 0) x join public.funding_buckets b on b.id = x.funding_bucket_id;
  if v_txt is distinct from '2026-07-01/sah_service=28.00'
     or exists (select 1 from public.shift_alerts a where a.shift_id = s_ts and a.alert_type = 'budget_debit_held' and a.status = 'open') then
    fails := fails || coalesce(format('[K6f provisioning July from the HCP level moves the held debit and resolves the alert: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:987 failure (message had a NULL part)]');
  end if;
  -- K7: run again, nothing moves.
  perform set_config('request.jwt.claims', null, true);
  j := public._sah_fix_quarter_keys();
  if j is distinct from '{"moved": 0, "repriced": 0, "reconciled": 0, "held": 0, "debited": 0}'::jsonb then
    fails := fails || coalesce(format('[K7 the correction runs once: %s] ', j), '[sah_transitioned_hcp_regression.sql:993 failure (message had a NULL part)]');
  end if;
  -- K8: Rhea's August statement finds the quarter's budget, and counts a carry-over recorded with the old key
  -- (to 30 Jun) as July's.
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_t, v_mgr, 'sah_carryover', 'clients', c_r,
          jsonb_build_object('from_quarter', '2026-03-31', 'to_quarter', '2026-06-30', 'carried_over', 100));
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public._sah_statement_payload(c_r, date '2026-08-01', false, false);
  if round((j->'funding'->>'carryover')::numeric, 2) is distinct from 100.00 then
    fails := fails || coalesce(format('[K8 the statement finds the quarter and its old-key carry-over: %s] ', j->'funding'), '[sah_transitioned_hcp_regression.sql:1003 failure (message had a NULL part)]');
  end if;
  -- K9: the correction and the re-homing are internal.
  select string_agg(f, ',') into v_txt
    from unnest(array['public._sah_fix_quarter_keys()', 'public._sah_rehome_debits(uuid,date,date,uuid)']) f
   where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute');
  if v_txt is not null then
    fails := fails || coalesce(format('[K9 callable by users: %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:1010 failure (message had a NULL part)]');
  end if;
  -- K10: where SEC6's expiry gate is in, the two tenant tables have its restrictive policy.
  if to_regprocedure('public.caller_access_open()') is not null then
    select string_agg(t, ',' order by t) into v_txt
      from unnest(array['sah_hcp_transitions', 'sah_hcp_unspent_movements']) t
     where not exists (select 1 from pg_policy p where p.polrelid = to_regclass('public.' || t)
                         and p.polname = 'entitlement_access_open' and not p.polpermissive);
    if v_txt is not null then
      fails := fails || coalesce(format('[K10 no entitlement_access_open policy on %s] ', v_txt), '[sah_transitioned_hcp_regression.sql:1019 failure (message had a NULL part)]');
    end if;
  end if;
  perform set_config('request.jwt.claims', '{}', true);

  if fails is distinct from '' then
    raise exception 'SAH TRANSITIONED HCP REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'sah transitioned hcp regression: all checks passed';
end $$;

rollback;
