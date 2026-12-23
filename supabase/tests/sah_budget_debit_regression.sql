-- Support at Home budget debits (20261224003700_sah_budget_debit_subsidy.sql).
--
-- A Support at Home participant's quarterly budget is drawn down by the government subsidy (price less their
-- contribution), from the bucket for the quarter the shift falls in: care management from the care-management
-- reserve, everything else from the services bucket. Before, billing and the roster commit took the full price from
-- whichever of the two buckets came first.
--
-- D  billing (bill_completed_shift): the bucket and the amount, to the cent, for each kind of shift
-- C  the roster commit (tg_shift_funding_commit) is the same amount on the same bucket, and billing releases it
-- O  everyone else is unchanged: legacy aged care without Support at Home buckets, NDIS, and legacy per-shift links
-- R  the shift charge reconciliation (run by billing and by every later attendance, invoice or shift change) keeps the
--    budget at the subsidy of what attendance supports, on the right bucket; NDIS still follows the gross

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_emp uuid; v_emp_user uuid;
  v_p uuid; v_n uuid; v_l uuid; v_x uuid; v_q uuid; v_plan_p uuid; v_plan_n uuid; v_plan_l uuid; v_plan_x uuid; v_plan_q uuid;
  b_svc_q4 uuid; b_cm_q4 uuid; b_svc_q3 uuid; b_cm_q3 uuid; b_legacy uuid; b_ndis uuid; b_q_svc uuid; b_q_cm uuid;
  s_da uuid; s_cm uuid; s_pc uuid; s_sep uuid; s_unpriced uuid; s_noq uuid; s_roster uuid; s_legacy uuid; s_ndis uuid;
  s_r1 uuid; s_r4 uuid; s_rx uuid; s_re uuid; v_att uuid;
  v_item text := '01_011_0107_1_1';
  j jsonb; r record; v_txt text; v_n_int int;
  fails text := '';
begin
  -- ---- fixtures ------------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('SaH Debit', 'sahd-' || substr(md5(random()::text),1,8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_t, 'ndis', 'registered', now()), (v_t, 'aged_care', 'registered', now())
  on conflict (tenant_id, program) do update set status = 'registered', verified_at = now();
  v_emp_user := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_emp_user, 'sahd-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_emp_user, v_t, 'SaHD Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_emp_user, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_emp_user, 'SaHD Worker', true) returning id into v_emp;

  -- P: a Support at Home full pensioner. N: Support at Home, no means-test class (cannot be priced). L: legacy aged
  -- care with a plain aged-care bucket and no Support at Home buckets. X: NDIS.
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'SaHD Pat', 'aged_care', 'active', 'full_pensioner') returning id into v_p;
  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'SaHD Nell', 'aged_care', 'active') returning id into v_n;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'SaHD Lee', 'aged_care', 'active', 'full_pensioner') returning id into v_l;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'SaHD Xan', 'ndis', 'ndia_managed') returning id into v_x;
  -- Q: Support at Home, buckets with nothing billed yet (the roster commit is judged on them alone).
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_t, 'SaHD Quin', 'aged_care', 'active', 'full_pensioner') returning id into v_q;
  for r in select * from (values (v_p, 'aged_care.sah', 'aged_care'), (v_n, 'aged_care.sah', 'aged_care'), (v_l, 'aged_care.sah', 'aged_care'),
                                 (v_x, 'ndis.ndia_managed', 'ndis'), (v_q, 'aged_care.sah', 'aged_care')) v(c, cfg, prog) loop
    insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
    values (v_t, r.c, r.prog, r.prog, 'active', date '2026-06-01', date '2027-12-31', 100000) returning id into v_plan_x;
    insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
    values (v_t, v_plan_x, r.c, 1, r.cfg, r.prog, case when r.prog = 'ndis' then 'ndia_managed' end, 'active', date '2026-06-01', 'regression fixture');
    if r.c = v_p then v_plan_p := v_plan_x; elsif r.c = v_n then v_plan_n := v_plan_x; elsif r.c = v_l then v_plan_l := v_plan_x;
    elsif r.c = v_q then v_plan_q := v_plan_x; end if;
  end loop;
  select id into v_plan_x from public.care_plans where client_id = v_x;

  insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, service_type, unit, price_cap, effective_from) values
    (v_t, 'SAH-DA', 'General house cleaning', 'everyday_living', null, 'Hour', 80, date '2025-11-01'),
    (v_t, 'SAH-PC', 'Assistance with self-care', 'clinical', 'personal_care', 'Hour', 90, date '2025-11-01'),
    (v_t, 'SAH-CM', 'Home support care management', 'clinical', 'care_management', 'Hour', 100, date '2025-11-01');
  insert into public.sah_contribution_rates (tenant_id, service_category, means_test_class, contribution_percent, effective_from) values
    (v_t, 'everyday_living', 'full_pensioner', 17.5, date '2025-11-01');

  -- P's buckets: Jul-Sep 2026 (retired by the October provisioning) and Oct-Dec 2026; the care-management reserve is
  -- created FIRST in each quarter, so "oldest first" would pick it for every shift.
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, effective_from, effective_until, is_active, created_at)
  values (v_t, v_p, v_plan_p, 'aged_care', 'Care Management', 'sah_care_management', 900, date '2026-07-01', date '2026-09-30', false, now() - interval '9 days')
  returning id into b_cm_q3;
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, effective_from, effective_until, is_active, created_at)
  values (v_t, v_p, v_plan_p, 'aged_care', 'Support at Home - Services', 'sah_service', 8100, date '2026-07-01', date '2026-09-30', false, now() - interval '8 days')
  returning id into b_svc_q3;
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, effective_from, effective_until, is_active, created_at)
  values (v_t, v_p, v_plan_p, 'aged_care', 'Care Management', 'sah_care_management', 1000, date '2026-10-01', date '2026-12-31', true, now() - interval '7 days')
  returning id into b_cm_q4;
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, effective_from, effective_until, is_active, created_at)
  values (v_t, v_p, v_plan_p, 'aged_care', 'Support at Home - Services', 'sah_service', 9000, date '2026-10-01', date '2026-12-31', true, now() - interval '6 days')
  returning id into b_svc_q4;
  -- N: Oct-Dec, and June (no class: its shifts cannot be priced). L: a plain aged-care bucket. X: NDIS core.
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, effective_from, effective_until, is_active)
  values (v_t, v_n, v_plan_n, 'aged_care', 'Support at Home - Services', 'sah_service', 5000, date '2026-10-01', date '2026-12-31', true);
  -- and a June bucket that ended before N's September shift (D6: an ended bucket is not used)
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, effective_from, effective_until, is_active)
  values (v_t, v_n, v_plan_n, 'aged_care', 'Support at Home - Services', 'sah_service', 1000, date '2026-06-01', date '2026-06-30', false);
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_l, v_plan_l, 'aged_care', 'Home care package', 'hcp_package', 20000, true) returning id into b_legacy;
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_x, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true) returning id into b_ndis;
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, effective_from, effective_until, is_active, created_at)
  values (v_t, v_q, v_plan_q, 'aged_care', 'Care Management', 'sah_care_management', 1000, date '2026-10-01', date '2026-12-31', true, now() - interval '2 days')
  returning id into b_q_cm;
  insert into public.funding_buckets (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, effective_from, effective_until, is_active, created_at)
  values (v_t, v_q, v_plan_q, 'aged_care', 'Support at Home - Services', 'sah_service', 9000, date '2026-10-01', date '2026-12-31', true, now() - interval '1 day')
  returning id into b_q_svc;

  -- Completed shifts to bill.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_p, v_plan_p, date '2026-10-05', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_da;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_p, v_plan_p, date '2026-10-06', '09:00', '10:00', 'completed', 100, 'aged_care', 'SAH-CM') returning id into s_cm;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_p, v_plan_p, date '2026-10-07', '09:00', '10:30', 'completed', 90, 'aged_care', 'SAH-PC') returning id into s_pc;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_p, v_plan_p, date '2026-09-20', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_sep;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_n, v_plan_n, date '2026-10-08', '09:00', '10:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_unpriced;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_n, v_plan_n, date '2026-09-08', '09:00', '10:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_noq;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_l, v_plan_l, date '2026-10-09', '09:00', '10:00', 'completed', 60, 'aged_care', 'SAH-DA') returning id into s_legacy;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_x, v_plan_x, date '2026-10-09', '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s_ndis;

  -- ---- D: billing ------------------------------------------------------------------------------------
  for r in select * from (values
      ('D1 domestic assistance 2h x 70: subsidy 140 - 17.5% = 115.50 from the October services bucket', s_da, b_svc_q4, 115.50::numeric),
      ('D2 care management 1h x 100: clinical, 100.00 from the October care-management reserve',          s_cm, b_cm_q4, 100.00),
      ('D3 personal care 1.5h x 90 from 1 Oct 2026: clinical, 135.00 from the services bucket',          s_pc, b_svc_q4, 135.00),
      ('D4 a September shift billed late: 115.50 from September''s services bucket (retired)',           s_sep, b_svc_q3, 115.50)
    ) v(label, shift, bucket, amount)
  loop
    j := public.bill_completed_shift(r.shift, null);
    select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') into v_txt
      from public.budget_ledger l where l.shift_id = r.shift and l.entry_type = 'debit';
    if v_txt is distinct from r.bucket::text || '=' || round(r.amount, 2) then
      fails := fails || coalesce(format('[%s: debited %s (billing: %s)] ', r.label, v_txt, j), '[sah_budget_debit_regression.sql:129 failure (message had a NULL part)]');
    end if;
    if exists (select 1 from public.shift_alerts a where a.shift_id = r.shift and a.alert_type = 'budget_debit_estimated') then
      fails := fails || coalesce(format('[%s: priced, yet flagged budget_debit_estimated] ', r.label), '[sah_budget_debit_regression.sql:132 failure (message had a NULL part)]');
    end if;
  end loop;
  -- D5: a shift that cannot be priced (N has no means-test class): the full price, never less, and an alert.
  j := public.bill_completed_shift(s_unpriced, null);
  select round(sum(l.amount), 2) into v_txt from public.budget_ledger l where l.shift_id = s_unpriced and l.entry_type = 'debit';
  if v_txt is distinct from '70.00'
     or not exists (select 1 from public.shift_alerts a where a.shift_id = s_unpriced and a.alert_type = 'budget_debit_estimated') then
    fails := fails || coalesce(format('[D5 an unpriced shift: debited %s, alert %s] ', v_txt,
      exists (select 1 from public.shift_alerts a where a.shift_id = s_unpriced and a.alert_type = 'budget_debit_estimated')), '[sah_budget_debit_regression.sql:141 failure (message had a NULL part)]');
  end if;
  -- D6: a shift whose quarter has no Support at Home budget: nothing debited, and an alert.
  j := public.bill_completed_shift(s_noq, null);
  if exists (select 1 from public.budget_ledger l where l.shift_id = s_noq and l.entry_type = 'debit')
     or not exists (select 1 from public.shift_alerts a where a.shift_id = s_noq and a.alert_type = 'budget_not_provisioned') then
    fails := fails || coalesce(format('[D6 a shift with no budget for its quarter: %s] ', j), '[sah_budget_debit_regression.sql:147 failure (message had a NULL part)]');
  end if;
  -- D7: the buckets' spent amounts follow (recompute_funding_bucket_balance).
  select string_agg(category_code || '@' || effective_from || '=' || round(spent_amount, 2), ',' order by effective_from, category_code) into v_txt
    from public.funding_buckets where client_id = v_p;
  if v_txt is distinct from 'sah_care_management@2026-07-01=0.00,sah_service@2026-07-01=115.50,sah_care_management@2026-10-01=100.00,sah_service@2026-10-01=250.50' then
    fails := fails || coalesce(format('[D7 P''s buckets spent: %s] ', v_txt), '[sah_budget_debit_regression.sql:153 failure (message had a NULL part)]');
  end if;

  -- ---- C: the roster commit is what billing will debit, and billing releases it -----------------------
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_q, v_plan_q, v_emp, date '2026-11-02', '09:00', '12:00', 'scheduled', 70, 'aged_care', 'SAH-DA') returning id into s_roster;
  select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') into v_txt
    from public.budget_ledger l where l.shift_id = s_roster and l.entry_type = 'commit';
  -- 3h x 70 = 210; less 17.5% = 173.25, on the services bucket (not the older care-management reserve).
  if v_txt is distinct from b_q_svc::text || '=173.25' then
    fails := fails || coalesce(format('[C1 the roster commit: %s] ', v_txt), '[sah_budget_debit_regression.sql:163 failure (message had a NULL part)]');
  end if;
  select round(committed_amount, 2)::text || '/' || (select round(committed_amount, 2)::text from public.funding_buckets where id = b_q_cm) into v_txt
    from public.funding_buckets where id = b_q_svc;
  if v_txt is distinct from '173.25/0.00' then
    fails := fails || coalesce(format('[C2 committed on services / care management: %s] ', v_txt), '[sah_budget_debit_regression.sql:168 failure (message had a NULL part)]');
  end if;
  update public.client_shifts set status = 'completed' where id = s_roster;
  j := public.bill_completed_shift(s_roster, null);
  -- the shift's debit is its commit, so the bucket's commit is released exactly (not left over, not overdrawn)
  select string_agg(l.entry_type || ':' || l.funding_bucket_id::text || '=' || round(l.amount, 2), ',' order by l.entry_type) into v_txt
    from public.budget_ledger l where l.shift_id = s_roster;
  if v_txt is distinct from 'commit:' || b_q_svc::text || '=173.25,debit:' || b_q_svc::text || '=173.25' then
    fails := fails || coalesce(format('[C3 the shift''s commit and debit: %s] ', v_txt), '[sah_budget_debit_regression.sql:176 failure (message had a NULL part)]');
  end if;
  select round(committed_amount, 2)::text || '/' || round(spent_amount, 2)::text into v_txt from public.funding_buckets where id = b_q_svc;
  if v_txt is distinct from '0.00/173.25' then
    fails := fails || coalesce(format('[C4 billing released the commit in full (committed/spent): %s] ', v_txt), '[sah_budget_debit_regression.sql:180 failure (message had a NULL part)]');
  end if;

  -- ---- O: everyone else unchanged --------------------------------------------------------------------
  j := public.bill_completed_shift(s_legacy, null);
  select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') into v_txt
    from public.budget_ledger l where l.shift_id = s_legacy and l.entry_type = 'debit';
  if v_txt is distinct from b_legacy::text || '=60.00' then
    fails := fails || coalesce(format('[O1 legacy aged care (no Support at Home buckets): the full price from its bucket: %s] ', v_txt), '[sah_budget_debit_regression.sql:188 failure (message had a NULL part)]');
  end if;
  j := public.bill_completed_shift(s_ndis, null);
  select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') into v_txt
    from public.budget_ledger l where l.shift_id = s_ndis and l.entry_type = 'debit';
  if v_txt is distinct from b_ndis::text || '=100.00' then
    fails := fails || coalesce(format('[O2 NDIS: the full price from the item''s bucket: %s] ', v_txt), '[sah_budget_debit_regression.sql:194 failure (message had a NULL part)]');
  end if;
  -- O4: a legacy per-shift invoice link (no line, the invoice total is the charge): the budget stays at 100.
  update public.invoice_shift_links set line_item_id = null where shift_id = s_ndis;
  j := public._reconcile_shift_charges(s_ndis, 'regression', null);
  select round(sum(l.amount), 2)::text into v_txt from public.budget_ledger l where l.shift_id = s_ndis and l.entry_type = 'debit';
  if v_txt is distinct from '100.00' then
    fails := fails || coalesce(format('[O4 a legacy per-shift link: net debit %s (%s)] ', v_txt, j), '[sah_budget_debit_regression.sql:201 failure (message had a NULL part)]');
  end if;
  -- O3: the helper is internal.
  if has_function_privilege('authenticated', 'public._shift_budget_target(uuid, uuid, text, text, text, date, numeric, numeric, numeric)', 'execute')
     or has_function_privilege('anon', 'public._shift_budget_target(uuid, uuid, text, text, text, date, numeric, numeric, numeric)', 'execute') then
    fails := fails || coalesce('[O3 _shift_budget_target is callable by clients] ', '[sah_budget_debit_regression.sql:206 failure (message had a NULL part)]');
  end if;

  -- ---- R: the reconciliation (20260929090200) keeps the budget at the subsidy -----------------------
  -- bill_completed_shift ends by reconciling the shift's charges, and every later attendance, invoice or shift change
  -- reconciles them again. The budget must follow the subsidy of what attendance supports, not the gross.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_p, v_plan_p, v_emp, date '2026-10-12', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_r1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, service_type)
  values (v_t, v_p, v_plan_p, v_emp, date '2026-10-14', '09:00', '11:00', 'completed', 70, 'aged_care', 'SAH-DA') returning id into s_r4;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_x, v_plan_x, v_emp, date '2026-10-12', '13:00', '15:00', 'completed', 100, 'ndis', v_item) returning id into s_rx;

  -- R1: billed 2h (115.50), then attendance shows 1h: the budget is re-posted at 1h's subsidy, 70 - 12.25 = 57.75,
  -- on the same services bucket.
  j := public.bill_completed_shift(s_r1, null);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_p, v_emp, s_r1, timestamptz '2026-10-12 09:00+00', timestamptz '2026-10-12 10:00+00', 1) returning id into v_att;
  select string_agg(l.source_type || ':' || l.funding_bucket_id::text || '=' || round(l.amount, 2), ',' order by l.source_type) into v_txt
    from public.budget_ledger l where l.shift_id = s_r1 and l.entry_type = 'debit';
  if v_txt is distinct from 'shift:' || b_svc_q4 || '=115.50,shift_rebill:' || b_svc_q4 || '=57.75,shift_reversal:' || b_svc_q4 || '=-115.50' then
    fails := fails || coalesce(format('[R1 attendance cut to 1h: the budget rows %s] ', v_txt), '[sah_budget_debit_regression.sql:227 failure (message had a NULL part)]');
  end if;
  -- R2: the target the reconciliation works from: the gross (for the remittance), the subsidy and the bucket.
  j := public._shift_charge_target(s_r1);
  if (j->>'target') is distinct from '70.00' or (j->>'budget_target') is distinct from '57.75'
     or (j->>'budget_bucket_id') is distinct from b_svc_q4::text then
    fails := fails || coalesce(format('[R2 the charge target: %s] ', j), '[sah_budget_debit_regression.sql:233 failure (message had a NULL part)]');
  end if;
  -- R3: a second run posts nothing.
  select count(*) into v_n_int from public.budget_ledger l where l.shift_id = s_r1;
  j := public._reconcile_shift_charges(s_r1, 'regression', null);
  if (j->>'changed') is distinct from 'false' or (select count(*) from public.budget_ledger l where l.shift_id = s_r1) <> v_n_int then
    fails := fails || coalesce(format('[R3 a second reconciliation changed something: %s] ', j), '[sah_budget_debit_regression.sql:239 failure (message had a NULL part)]');
  end if;
  -- R4: attendance removed: back to the rostered 2h, 115.50 net.
  delete from public.client_attendance where id = v_att;
  select round(sum(l.amount), 2)::text into v_txt from public.budget_ledger l where l.shift_id = s_r1 and l.entry_type = 'debit';
  if v_txt is distinct from '115.50' then
    fails := fails || coalesce(format('[R4 attendance removed: net debit %s] ', v_txt), '[sah_budget_debit_regression.sql:245 failure (message had a NULL part)]');
  end if;

  -- R5: a shift debited before this fix (the full 140 from the care-management reserve) is put right the next time
  -- it is reconciled: reversed on the reserve, re-posted at 115.50 on the services bucket.
  j := public.bill_completed_shift(s_r4, null);
  update public.budget_ledger set amount = 140, funding_bucket_id = b_cm_q4
   where shift_id = s_r4 and entry_type = 'debit' and source_type = 'shift';
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_p, v_emp, s_r4, timestamptz '2026-10-14 09:00+00', timestamptz '2026-10-14 11:00+00', 2);
  select string_agg(x.b || '=' || x.net, ',' order by x.b) into v_txt
    from (select case l.funding_bucket_id when b_cm_q4 then 'care_management' when b_svc_q4 then 'services' else 'other' end as b,
                 round(sum(l.amount), 2) as net
            from public.budget_ledger l where l.shift_id = s_r4 and l.entry_type = 'debit' group by 1) x;
  if v_txt is distinct from 'care_management=0.00,services=115.50' then
    fails := fails || coalesce(format('[R5 an old full-price debit on the wrong bucket, reconciled: net per bucket %s] ', v_txt), '[sah_budget_debit_regression.sql:260 failure (message had a NULL part)]');
  end if;

  -- R6: NDIS is unchanged: the budget follows the gross (2h x 100 billed, 1h attended: 100), on the item's bucket.
  j := public.bill_completed_shift(s_rx, null);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_x, v_emp, s_rx, timestamptz '2026-10-12 13:00+00', timestamptz '2026-10-12 14:00+00', 1);
  select string_agg(l.source_type || ':' || l.funding_bucket_id::text || '=' || round(l.amount, 2), ',' order by l.source_type) into v_txt
    from public.budget_ledger l where l.shift_id = s_rx and l.entry_type = 'debit';
  j := public._shift_charge_target(s_rx);
  if v_txt is distinct from 'shift:' || b_ndis || '=200.00,shift_rebill:' || b_ndis || '=100.00,shift_reversal:' || b_ndis || '=-200.00'
     or (j->>'budget_target') is distinct from '100.00' or (j->>'budget_bucket_id') is not null then
    fails := fails || coalesce(format('[R6 NDIS: budget rows %s, target %s] ', v_txt, j), '[sah_budget_debit_regression.sql:272 failure (message had a NULL part)]');
  end if;

  -- R7: an NDIS item billed per occurrence (unit E: one of 50, whatever the hours) keeps its gross budget debit when
  -- attendance is recorded: a non-hourly line counts in full in the budget target too.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_x, v_plan_x, v_emp, date '2026-10-13', '13:00', '14:00', 'completed', 50, 'ndis', '01_021_0120_1_1') returning id into s_re;
  j := public.bill_completed_shift(s_re, null);
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours)
  values (v_t, v_x, v_emp, s_re, timestamptz '2026-10-13 13:00+00', timestamptz '2026-10-13 13:30+00', 0.5);
  select string_agg(l.funding_bucket_id::text || '=' || round(l.amount, 2), ',') into v_txt
    from public.budget_ledger l where l.shift_id = s_re and l.entry_type = 'debit';
  if v_txt is distinct from b_ndis || '=50.00' or (j->>'unit') is distinct from 'E' then
    fails := fails || coalesce(format('[R7 NDIS per-occurrence item: budget rows %s (billing %s)] ', v_txt, j), '[sah_budget_debit_regression.sql:285 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'SAH BUDGET DEBIT REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'sah budget debit regression: all checks passed';
end $$;

rollback;
