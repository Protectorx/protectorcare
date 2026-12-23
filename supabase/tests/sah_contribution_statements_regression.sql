-- Support at Home contribution invoices and monthly statements (20261223203300_sah_contribution_invoices_statements.sql).
--
-- R  participant contribution rates: dated periods, bounded by their neighbours, lifetime cap forced to nil
-- Q  _sah_line_quote uses the participant's own rate on the service date before the means-test-class table
-- S  the statement for a month: funding, services, care management, contributions, adjustments, blockers
-- I  issuing: the contribution invoice (lines not yet invoiced plus open adjustments), once per month, email
-- A  who may call what; other organisations' rows are invisible; the audit actions cannot be forged
-- P  the portal: a participant sees their own statements only

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_admin uuid; v_worker uuid; v_admin_b uuid; v_puser uuid; v_emp uuid;
  v_p uuid; v_n uuid; v_q uuid; v_r uuid; v_cb uuid;
  s_da_oct uuid; s_da_oct2 uuid; s_pc_oct uuid; s_da_nov uuid; s_cm_nov uuid; s_n_oct uuid; s_q_sep uuid;
  c1 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid; c8 uuid; c_n uuid; c_r uuid;
  v_adj uuid; v_sh uuid; v_n_int int; v_j jsonb; v_txt text; r record; q record;
  v_nov jsonb; v_st uuid; v_st_n uuid; v_inv uuid;
  fails text := '';
begin
  -- ---- fixtures -----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('SaH Statements A', 'sahs-a-'||substr(md5(random()::text),1,8), 'starter') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('SaH Statements B', 'sahs-b-'||substr(md5(random()::text),1,8), 'starter') returning id into v_b;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_a, 'aged_care', 'registered', now()), (v_b, 'aged_care', 'registered', now())
  on conflict (tenant_id, program) do update set status = 'registered', verified_at = now();

  v_admin := gen_random_uuid(); v_worker := gen_random_uuid(); v_admin_b := gen_random_uuid(); v_puser := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'sahs-'||substr(md5(random()::text),1,10)||'@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_admin, v_worker, v_admin_b, v_puser]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_a, 'SaHS Admin'), (v_worker, v_a, 'SaHS Worker'), (v_admin_b, v_b, 'SaHS Admin B')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin'), (v_worker, 'employee'), (v_admin_b, 'company_admin')
    on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_worker, 'SaHS Worker', true) returning id into v_emp;

  -- P: full pensioner class, an email, a portal login, and a name that must be escaped in the HTML (& and ").
  insert into public.clients (tenant_id, name, segment, status, means_test_class, email, user_id)
  values (v_a, 'Pat "P" Brown & Sons', 'aged_care', 'active', 'full_pensioner', 'pat@example.test', v_puser) returning id into v_p;
  -- N: no means-test class and no email (participant rates only).
  insert into public.clients (tenant_id, name, segment, status) values (v_a, 'Nell NoEmail', 'aged_care', 'active') returning id into v_n;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_a, 'Quin Unclaimed', 'aged_care', 'active', 'full_pensioner') returning id into v_q;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_a, 'Rae Unpriced', 'aged_care', 'active', 'full_pensioner') returning id into v_r;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_b, 'Bea B', 'aged_care', 'active', 'full_pensioner') returning id into v_cb;

  insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, service_type, unit, price_cap, effective_from) values
    (v_a, 'SAH-DA', 'General house cleaning', 'everyday_living', null, 'Hour', 80, date '2025-11-01'),
    (v_a, 'SAH-PC', 'Assistance with self-care', 'clinical', 'personal_care', 'Hour', 90, date '2025-11-01'),
    (v_a, 'SAH-CM', 'Home support care management', 'clinical', 'care_management', 'Hour', 100, date '2025-11-01');
  insert into public.sah_contribution_rates (tenant_id, service_category, means_test_class, contribution_percent, effective_from) values
    (v_a, 'independence', 'full_pensioner', 5, date '2025-11-01'),
    (v_a, 'everyday_living', 'full_pensioner', 17.5, date '2025-11-01');

  -- The Oct-Dec 2026 quarter for P: services 9,500 (including a 500 carryover) and care management 1,000.
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, spent_amount,
                                      committed_amount, effective_from, effective_until, is_active)
  values (v_a, v_p, 'aged_care', 'Support at Home - Services', 'sah_service', 9500, 0, 0, date '2026-10-01', date '2026-12-31', true),
         (v_a, v_p, 'aged_care', 'Care Management', 'sah_care_management', 1000, 0, 0, date '2026-10-01', date '2026-12-31', true);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_a, v_admin, 'sah_carryover', 'clients', v_p,
          jsonb_build_object('from_quarter', date '2026-07-01', 'to_quarter', date '2026-10-01', 'carried_over', 500));

  -- Delivered services (fixture rows: triggers off while they are written, one hour each).
  set local session_replication_role = replica;
  v_n_int := 0;
  for r in select * from (values
      ('da_oct',  v_p, 'SAH-DA', date '2026-10-10', 2::numeric, 70::numeric),
      ('da_oct2', v_p, 'SAH-DA', date '2026-10-20', 1, 70),
      ('pc_oct',  v_p, 'SAH-PC', date '2026-10-20', 2, 90),
      ('da_nov',  v_p, 'SAH-DA', date '2026-11-03', 1, 70),
      ('cm_nov',  v_p, 'SAH-CM', date '2026-11-05', 2, 100),
      ('n_oct',   v_n, 'SAH-DA', date '2026-10-20', 1, 70),
      ('q_sep',   v_q, 'SAH-DA', date '2026-09-10', 1, 70)
    ) v(k, client, svc, d, hrs, rate)
  loop
    v_n_int := v_n_int + 1;
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, service_type)
    values (v_a, r.client, v_emp, r.d, make_time(v_n_int, 0, 0), make_time(v_n_int, 50, 0), 'completed', 'aged_care', r.svc) returning id into v_sh;
    insert into public.service_records (tenant_id, client_id, shift_id, employee_id, service_date, service_type, hours, rate, total, status)
    values (v_a, r.client, v_sh, v_emp, r.d, r.svc, r.hrs, r.rate, r.hrs * r.rate, 'approved') returning id into v_sh;
    case r.k
      when 'da_oct' then s_da_oct := v_sh; when 'da_oct2' then s_da_oct2 := v_sh; when 'pc_oct' then s_pc_oct := v_sh;
      when 'da_nov' then s_da_nov := v_sh; when 'cm_nov' then s_cm_nov := v_sh; when 'n_oct' then s_n_oct := v_sh;
      when 'q_sep' then s_q_sep := v_sh;
    end case;
  end loop;
  set local session_replication_role = origin;

  -- ---- R: participant rates (as A's administrator) -----------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.sah_set_participant_contribution_rate(v_p, date '2026-10-15', 10, 25, 'notice', 'SA notice 1');
  perform public.sah_set_participant_contribution_rate(v_p, date '2026-12-01', 99, 99, 'lifetime_cap_reached', 'SA cap letter');
  perform public.sah_set_participant_contribution_rate(v_n, date '2025-11-01', 5, 17.5, 'notice');
  perform public.sah_set_participant_contribution_rate(v_n, date '2026-06-01', 8, 20, 'interim');
  perform public.sah_set_participant_contribution_rate(v_n, date '2026-03-01', 6, 18, 'notice');
  perform set_config('role', 'postgres', true);
  reset role;

  select string_agg(effective_from || '..' || coalesce(effective_to::text, '') || '=' || independence_percent || '/' || everyday_living_percent || '/' || basis,
                    ',' order by effective_from) into v_txt
    from public.sah_participant_contribution_rates where client_id = v_p;
  if v_txt is distinct from '2026-10-15..2026-11-30=10/25/notice,2026-12-01..=0/0/lifetime_cap_reached' then
    fails := fails || coalesce(format('[R1 P''s periods (the cap is forced to nil, the earlier period ends the day before): %s] ', v_txt), '[sah_contribution_statements_regression.sql:107 failure (message had a NULL part)]');
  end if;
  select string_agg(effective_from || '..' || coalesce(effective_to::text, '') || '=' || independence_percent || '/' || everyday_living_percent,
                    ',' order by effective_from) into v_txt
    from public.sah_participant_contribution_rates where client_id = v_n;
  if v_txt is distinct from '2025-11-01..2026-02-28=5/17.5,2026-03-01..2026-05-31=6/18,2026-06-01..=8/20' then
    fails := fails || coalesce(format('[R2 a period inserted between two is bounded by both: %s] ', v_txt), '[sah_contribution_statements_regression.sql:113 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n_int from public.audit_logs where action = 'sah_contribution_rate_set' and entity_id in (v_p, v_n) and user_id = v_admin;
  if v_n_int is distinct from 5 then
    fails := fails || coalesce(format('[R3 expected 5 audited rate changes, got %s] ', v_n_int), '[sah_contribution_statements_regression.sql:117 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.sah_set_participant_contribution_rate(v_n, date '2026-06-01', 9, 21, 'notice');
    fails := fails || coalesce('[R4 two periods were allowed to start on the same date] ', '[sah_contribution_statements_regression.sql:123 failure (message had a NULL part)]');
  exception when unique_violation then null;
  end;
  begin
    perform public.sah_set_participant_contribution_rate(v_n, date '2026-07-01', 101, 20, 'notice');
    fails := fails || coalesce('[R5 a rate above 100% was accepted] ', '[sah_contribution_statements_regression.sql:128 failure (message had a NULL part)]');
  exception when check_violation then null;
  end;

  -- ---- Q: quotes use the participant's rate on the service date ----------------------------------
  for r in select * from (values
      ('Q1 before P''s own rate starts: the class table (17.5%)', 'da_oct', 24.50::numeric, null::text),
      ('Q2 once P''s own rate applies (25%)',                  'da_oct2', 17.50, null),
      ('Q3 clinical stays nil whatever P''s rate',             'pc_oct', 0, null),
      ('Q4 N has no class: its own rate (20%) and no problem',  'n_oct', 14.00, null)
    ) v(label, k, want, want_problem)
  loop
    select * into q from public.sah_quote_service_records(array[
      case r.k when 'da_oct' then s_da_oct when 'da_oct2' then s_da_oct2 when 'pc_oct' then s_pc_oct else s_n_oct end]);
    if q.participant_contribution is distinct from r.want or q.problem is distinct from r.want_problem then
      fails := fails || coalesce(format('[%s: got %s] ', r.label, to_jsonb(q)), '[sah_contribution_statements_regression.sql:143 failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('role', 'postgres', true);
  reset role;
  select * into q from public._sah_line_quote(v_a, v_p, 'SAH-DA', date '2026-12-02', 1, 70);
  if q.participant_contribution is distinct from 0::numeric or q.contribution_percent is distinct from 0::numeric or q.problem is not null then
    fails := fails || coalesce(format('[Q5 after the lifetime cap no contribution: %s] ', to_jsonb(q)), '[sah_contribution_statements_regression.sql:150 failure (message had a NULL part)]');
  end if;

  -- ---- claims (as the claims screen would have built them) -----------------------------------------
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-1', s_da_oct, 'SAH-DA', 'everyday_living', null, 17.5, date '2026-10-10', date '2026-10-10', 2, 'Hour', 70, 24.50, 115.50, 140, 'submitted')
  returning id into c1;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-2', s_da_oct2, 'SAH-DA', 'everyday_living', null, 25, date '2026-10-20', date '2026-10-20', 1, 'Hour', 70, 17.50, 52.50, 70, 'submitted'),
         (v_a, v_p, 'SAHS-3', s_pc_oct, 'SAH-PC', 'clinical', 'personal_care', 0, date '2026-10-20', date '2026-10-20', 2, 'Hour', 90, 0, 180, 180, 'submitted');
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-CMO', 'SAH-CM', 'clinical', 'care_management', 0, date '2026-10-05', date '2026-10-05', 1.5, 'Hour', 100, 0, 150, 150, 'submitted')
  returning id into c3;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-4', s_da_nov, 'SAH-DA', 'everyday_living', null, 25, date '2026-11-03', date '2026-11-03', 1, 'Hour', 70, 17.50, 52.50, 70, 'draft')
  returning id into c4;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-5', 'SAH-PC', 'clinical', 'personal_care', 0, date '2026-11-04', date '2026-11-04', 1, 'Hour', 90, 0, 90, 90, 'validated')
  returning id into c5;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-CMN', s_cm_nov, 'SAH-CM', 'clinical', 'care_management', 0, date '2026-11-05', date '2026-11-05', 2, 'Hour', 100, 0, 200, 200, 'submitted')
  returning id into c6;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, contribution_percent,
                                       service_date_from, service_date_to, quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-7', 'SAH-DA', 'everyday_living', 25, date '2026-11-06', date '2026-11-06', 1, 'Hour', 70, 17.50, 52.50, 70, 'cancelled')
  returning id into c7;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, contribution_percent,
                                       service_date_from, service_date_to, quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-8', 'SAH-DA', 'everyday_living', 25, date '2026-11-07', date '2026-11-07', 1, 'Hour', 70, 17.50, 52.50, 70, 'rejected')
  returning id into c8;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, contribution_percent,
                                       service_date_from, service_date_to, quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_n, 'SAHS-N', s_n_oct, 'SAH-DA', 'everyday_living', 20, date '2026-10-20', date '2026-10-20', 1, 'Hour', 70, 14.00, 56.00, 70, 'submitted')
  returning id into c_n;
  -- R's September line has no contribution worked out.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_r, 'SAHS-R', 'SAH-DA', 'everyday_living', date '2026-09-12', date '2026-09-12', 1, 'Hour', 70, null, null, 70, 'draft')
  returning id into c_r;

  -- ---- S: the November statement for P ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_adj := public.sah_record_contribution_adjustment(c1, -5.00, 'Refund: personal care charged in error');
  v_nov := public.sah_statement_preview(v_p, date '2026-11-15');
  if jsonb_array_length(v_nov->'services') is distinct from 2
     or (v_nov->'totals'->>'contribution')::numeric is distinct from 17.50
     or (v_nov->'totals'->>'subsidy')::numeric is distinct from 142.50
     or (v_nov->'totals'->>'adjustments')::numeric is distinct from -5.00
     or (v_nov->'totals'->>'to_invoice')::numeric is distinct from 12.50 then
    fails := fails || coalesce(format('[S1 November services and totals: %s] ', jsonb_build_object('services', v_nov->'services', 'totals', v_nov->'totals')), '[sah_contribution_statements_regression.sql:212 failure (message had a NULL part)]');
  end if;
  if (v_nov->'care_management'->>'quantity')::numeric is distinct from 2 or (v_nov->'care_management'->>'subsidy')::numeric is distinct from 200 then
    fails := fails || coalesce(format('[S2 care management as a total: %s] ', v_nov->'care_management'), '[sah_contribution_statements_regression.sql:215 failure (message had a NULL part)]');
  end if;
  -- Funding: 10,500 for the quarter; October used 115.50 + 52.50 + 180 + 150 = 498.00; November 52.50 + 90 + 200 = 342.50.
  if (v_nov->'funding'->>'quarterly_funding')::numeric is distinct from 10500
     or (v_nov->'funding'->>'carryover')::numeric is distinct from 500
     or (v_nov->'funding'->>'available_at_start')::numeric is distinct from 10002.00
     or (v_nov->'funding'->>'used_in_month')::numeric is distinct from 342.50
     or (v_nov->'funding'->>'remaining_at_end')::numeric is distinct from 9659.50 then
    fails := fails || coalesce(format('[S3 November funding: %s] ', v_nov->'funding'), '[sah_contribution_statements_regression.sql:223 failure (message had a NULL part)]');
  end if;
  if (v_nov->'blockers'->>'unclaimed_services')::int is distinct from 0 or (v_nov->'blockers'->>'unpriced_lines')::int is distinct from 0
     or (v_nov->'warnings'->>'rejected_lines')::int is distinct from 1
     or (v_nov->'period'->>'issue_by')::date is distinct from date '2026-12-31' then
    fails := fails || coalesce(format('[S4 November blockers, warnings and due date: %s] ', jsonb_build_object('b', v_nov->'blockers', 'w', v_nov->'warnings', 'p', v_nov->'period')), '[sah_contribution_statements_regression.sql:228 failure (message had a NULL part)]');
  end if;
  if position('Pat &quot;P&quot; Brown &amp; Sons' in v_nov->>'html') = 0 or position('Brown & Sons' in v_nov->>'html') > 0
     or position('Assistance with self-care' in v_nov->>'html') = 0 or position('Refund: personal care charged in error' in v_nov->>'html') = 0 then
    fails := fails || coalesce('[S5 the statement HTML escapes the name and lists the services and the adjustment] ', '[sah_contribution_statements_regression.sql:232 failure (message had a NULL part)]');
  end if;

  -- ---- I: issuing November ----------------------------------------------------------------------------
  v_j := public.sah_issue_monthly_statement(v_p, date '2026-11-01');
  v_st := (v_j->>'statement_id')::uuid;
  v_inv := (v_j->>'invoice_id')::uuid;
  if v_j->>'invoice_number' is distinct from 'SAHC-0001' or (v_j->>'invoice_total')::numeric is distinct from 12.50
     or (v_j->>'invoice_lines')::int is distinct from 2 or v_j->>'emailed_to' is distinct from 'pat@example.test' then
    fails := fails || coalesce(format('[I1 issuing November: %s] ', v_j), '[sah_contribution_statements_regression.sql:241 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_issue_monthly_statement(v_p, date '2026-11-20');
    fails := fails || coalesce('[I2 November was issued twice] ', '[sah_contribution_statements_regression.sql:245 failure (message had a NULL part)]');
  exception when unique_violation then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;

  select * into r from public.invoices where id = v_inv;
  if r.status::text is distinct from 'sent' or r.total is distinct from 12.50 or r.source_type is distinct from 'sah_contribution'
     or r.source_id is distinct from v_st or r.billing_client_id is distinct from v_p or r.due_date is distinct from current_date + 14 then
    fails := fails || coalesce(format('[I3 the contribution invoice: %s] ', to_jsonb(r)), '[sah_contribution_statements_regression.sql:254 failure (message had a NULL part)]');
  end if;
  select string_agg(round(unit_price, 2)::text, ',' order by sort_order) into v_txt from public.invoice_line_items where invoice_id = v_inv;
  if v_txt is distinct from '17.50,-5.00' then
    fails := fails || coalesce(format('[I4 invoice lines (the uninvoiced contribution, then the adjustment): %s] ', v_txt), '[sah_contribution_statements_regression.sql:258 failure (message had a NULL part)]');
  end if;
  if (select contribution_invoice_id from public.aged_care_claims where id = c4) is distinct from v_inv
     or (select contribution_invoice_id from public.aged_care_claims where id = c5) is not null
     or (select contribution_invoice_id from public.aged_care_claims where id = c7) is not null
     or (select contribution_invoice_id from public.aged_care_claims where id = c8) is not null then
    fails := fails || coalesce('[I5 only the charged line records the invoice (not nil, cancelled or rejected lines)] ', '[sah_contribution_statements_regression.sql:264 failure (message had a NULL part)]');
  end if;
  select * into r from public.sah_contribution_adjustments where id = v_adj;
  if r.statement_id is distinct from v_st or r.invoice_id is distinct from v_inv then
    fails := fails || coalesce(format('[I6 the adjustment is settled on the statement and invoice: %s] ', to_jsonb(r)), '[sah_contribution_statements_regression.sql:268 failure (message had a NULL part)]');
  end if;
  select * into r from public.sah_monthly_statements where id = v_st;
  if r.contribution_total is distinct from 17.50 or r.subsidy_total is distinct from 142.50 or r.adjustments_total is distinct from -5.00
     or r.invoice_id is distinct from v_inv or r.email_message_id is distinct from 'sah-statement-' || v_st or r.email_skipped_reason is not null
     or r.html is null or r.period_month is distinct from date '2026-11-01' then
    fails := fails || coalesce(format('[I7 the stored statement: %s] ', to_jsonb(r) - 'html' - 'payload'), '[sah_contribution_statements_regression.sql:274 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs where action = 'sah_statement_issued' and entity_id = v_p and user_id = v_admin
                   and (new_data->>'statement_id')::uuid = v_st) then
    fails := fails || coalesce('[I8 the issue is audited] ', '[sah_contribution_statements_regression.sql:278 failure (message had a NULL part)]');
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- I9: a final statement for November charges nothing again (everything is invoiced, the adjustment settled).
  v_j := public.sah_issue_monthly_statement(v_p, date '2026-11-01', true, false);
  if v_j->>'invoice_id' is not null or (v_j->>'invoice_total')::numeric is distinct from 0 or v_j->>'email_skipped_reason' is distinct from 'not_requested' then
    fails := fails || coalesce(format('[I9 a final statement re-charged November or emailed when not asked: %s] ', v_j), '[sah_contribution_statements_regression.sql:286 failure (message had a NULL part)]');
  end if;
  -- I10: October for P: its contribution lines, no adjustment left.
  v_j := public.sah_issue_monthly_statement(v_p, date '2026-10-01');
  if v_j->>'invoice_number' is distinct from 'SAHC-0002' or (v_j->>'invoice_total')::numeric is distinct from 42.00 then
    fails := fails || coalesce(format('[I10 October for P (24.50 + 17.50): %s] ', v_j), '[sah_contribution_statements_regression.sql:291 failure (message had a NULL part)]');
  end if;
  -- I11: N has no email: the statement is issued, the email skipped and said why.
  v_j := public.sah_issue_monthly_statement(v_n, date '2026-10-01');
  v_st_n := (v_j->>'statement_id')::uuid;
  if v_j->>'email_skipped_reason' is distinct from 'no_email_on_file' or (v_j->>'invoice_total')::numeric is distinct from 14.00 then
    fails := fails || coalesce(format('[I11 a participant with no email: %s] ', v_j), '[sah_contribution_statements_regression.sql:297 failure (message had a NULL part)]');
  end if;
  -- I12-I14: what cannot be issued.
  begin
    perform public.sah_issue_monthly_statement(v_q, date '2026-09-01');
    fails := fails || coalesce('[I12 a month with a delivered service not claimed was issued] ', '[sah_contribution_statements_regression.sql:302 failure (message had a NULL part)]');
  exception when check_violation then null;
  end;
  begin
    perform public.sah_issue_monthly_statement(v_r, date '2026-09-01');
    fails := fails || coalesce('[I13 a month with a line whose contribution is not worked out was issued] ', '[sah_contribution_statements_regression.sql:307 failure (message had a NULL part)]');
  exception when check_violation then null;
  end;
  begin
    perform public.sah_issue_monthly_statement(v_p, current_date);
    fails := fails || coalesce('[I14 the current month was issued before it ended] ', '[sah_contribution_statements_regression.sql:312 failure (message had a NULL part)]');
  exception when invalid_parameter_value then null;
  end;
  -- I15: the overview lists A's participants for November, with P's issued statement.
  select * into r from public.sah_statement_overview(date '2026-11-01') o where o.client_id = v_p;
  if r.statement_id is distinct from v_st or r.invoice_number is distinct from 'SAHC-0001' or r.services is distinct from 2
     or r.to_invoice is distinct from 0::numeric then
    fails := fails || coalesce(format('[I15 the overview for P: %s] ', to_jsonb(r)), '[sah_contribution_statements_regression.sql:319 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.sah_statement_overview(date '2026-11-01') o where o.client_id = v_cb) then
    fails := fails || coalesce('[I16 the overview lists another organisation''s participant] ', '[sah_contribution_statements_regression.sql:322 failure (message had a NULL part)]');
  end if;

  -- ---- A: who may call what ------------------------------------------------------------------------
  -- A1: the tables are read by staff and written by nobody directly.
  begin
    insert into public.sah_monthly_statements (tenant_id, client_id, period_month, payload, html, contribution_total, subsidy_total, adjustments_total)
    values (v_a, v_n, date '2026-08-01', '{}', 'x', 0, 0, 0);
    fails := fails || coalesce('[A1a an administrator wrote a statement directly] ', '[sah_contribution_statements_regression.sql:330 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    update public.sah_participant_contribution_rates set independence_percent = 0 where client_id = v_n;
    fails := fails || coalesce('[A1b an administrator changed a rate directly] ', '[sah_contribution_statements_regression.sql:335 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_a, v_admin, 'sah_statement_issued', 'clients', v_n, '{}');
    fails := fails || coalesce('[A1c a user wrote a sah_statement_issued audit row] ', '[sah_contribution_statements_regression.sql:341 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  select count(*) into v_n_int from public.sah_monthly_statements where tenant_id = v_a;
  if v_n_int is distinct from 4 then
    fails := fails || coalesce(format('[A1d the administrator reads the organisation''s statements (got %s)] ', v_n_int), '[sah_contribution_statements_regression.sql:346 failure (message had a NULL part)]');
  end if;
  if public.sah_monthly_statement_html(v_st) is null then
    fails := fails || coalesce('[A1e the administrator cannot open an issued statement] ', '[sah_contribution_statements_regression.sql:349 failure (message had a NULL part)]');
  end if;

  -- A2: a worker of the same organisation: none of it.
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  select count(*) into v_n_int from public.sah_monthly_statements;
  if v_n_int is distinct from 0 then
    fails := fails || coalesce(format('[A2a a worker reads statements (%s)] ', v_n_int), '[sah_contribution_statements_regression.sql:356 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_statement_preview(v_p, date '2026-11-01');
    fails := fails || coalesce('[A2b a worker previewed a statement] ', '[sah_contribution_statements_regression.sql:360 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_issue_monthly_statement(v_n, date '2026-11-01');
    fails := fails || coalesce('[A2c a worker issued a statement] ', '[sah_contribution_statements_regression.sql:365 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_set_participant_contribution_rate(v_n, date '2027-01-01', 1, 1, 'notice');
    fails := fails || coalesce('[A2d a worker set a rate] ', '[sah_contribution_statements_regression.sql:370 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_record_contribution_adjustment(c_n, -1, 'worker refund attempt');
    fails := fails || coalesce('[A2e a worker recorded an adjustment] ', '[sah_contribution_statements_regression.sql:375 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;

  -- A3: another organisation's administrator: A's rows are out of reach.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  begin
    perform public.sah_statement_preview(v_p, date '2026-11-01');
    fails := fails || coalesce('[A3a B previewed A''s participant] ', '[sah_contribution_statements_regression.sql:383 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_issue_monthly_statement(v_n, date '2026-11-01');
    fails := fails || coalesce('[A3b B issued A''s participant''s statement] ', '[sah_contribution_statements_regression.sql:388 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_set_participant_contribution_rate(v_n, date '2027-01-01', 1, 1, 'notice');
    fails := fails || coalesce('[A3c B set A''s participant''s rate] ', '[sah_contribution_statements_regression.sql:393 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_record_contribution_adjustment(c_n, -1, 'cross tenant refund');
    fails := fails || coalesce('[A3d B recorded an adjustment on A''s claim] ', '[sah_contribution_statements_regression.sql:398 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_monthly_statement_html(v_st);
    fails := fails || coalesce('[A3e B opened A''s statement] ', '[sah_contribution_statements_regression.sql:403 failure (message had a NULL part)]');
  exception when no_data_found then null;
  end;
  select count(*) into v_n_int from public.sah_monthly_statements;
  if v_n_int is distinct from 0 then
    fails := fails || coalesce(format('[A3f B reads A''s statements (%s)] ', v_n_int), '[sah_contribution_statements_regression.sql:408 failure (message had a NULL part)]');
  end if;

  -- ---- P: the portal ---------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_puser, 'role', 'authenticated')::text, true);
  select string_agg(to_char(period_month, 'YYYY-MM') || case when is_final then 'F' else '' end || '=' || coalesce(invoice_number, '-'), ',' order by period_month, is_final)
    into v_txt from public.mportal_sah_statements();
  if v_txt is distinct from '2026-10=SAHC-0002,2026-11=SAHC-0001,2026-11F=-' then
    fails := fails || coalesce(format('[P1 the participant''s statements: %s] ', v_txt), '[sah_contribution_statements_regression.sql:416 failure (message had a NULL part)]');
  end if;
  if position('monthly statement' in public.mportal_sah_statement_html(v_st)) = 0 then
    fails := fails || coalesce('[P2 the participant cannot open their statement] ', '[sah_contribution_statements_regression.sql:419 failure (message had a NULL part)]');
  end if;
  begin
    perform public.mportal_sah_statement_html(v_st_n);
    fails := fails || coalesce('[P3 a participant opened another participant''s statement] ', '[sah_contribution_statements_regression.sql:423 failure (message had a NULL part)]');
  exception when no_data_found then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);

  -- A4: anon may execute none of it; the internal functions are not callable by clients.
  if has_function_privilege('anon', 'public.sah_issue_monthly_statement(uuid, date, boolean, boolean)', 'execute')
     or has_function_privilege('anon', 'public.sah_statement_preview(uuid, date, boolean)', 'execute')
     or has_function_privilege('anon', 'public.sah_statement_overview(date)', 'execute')
     or has_function_privilege('anon', 'public.sah_set_participant_contribution_rate(uuid, date, numeric, numeric, text, text, text)', 'execute')
     or has_function_privilege('anon', 'public.sah_record_contribution_adjustment(uuid, numeric, text, uuid)', 'execute')
     or has_function_privilege('anon', 'public.mportal_sah_statements()', 'execute')
     or has_function_privilege('authenticated', 'public._sah_statement_payload(uuid, date, boolean)', 'execute')
     or has_function_privilege('authenticated', 'public._sah_statement_html(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public._sah_staff_tenant()', 'execute') then
    fails := fails || coalesce('[A4 a statement function is executable by anon, or an internal one by clients] ', '[sah_contribution_statements_regression.sql:440 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'SAH CONTRIBUTION STATEMENTS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'sah contribution statements regression: all checks passed';
end $$;

rollback;
