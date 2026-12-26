-- Support at Home contribution invoices and monthly statements (20261223203300_sah_contribution_invoices_statements.sql).
--
-- R  participant contribution rates: dated periods, bounded by their neighbours, lifetime cap forced to nil
-- Q  _sah_line_quote uses the participant's own rate on the service date before the means-test-class table
-- S  the statement for a month: funding, services, care management, contributions, adjustments, blockers
-- I  issuing: the contribution invoice (lines not yet charged plus open adjustments), once per month, email
-- C  the charges ledger: a late line, a repriced line and a cancelled line settle on the next statement (here a
--    final one, as a credit note); a net nil raises no invoice; a charged line cannot be deleted; a rate can be deleted
-- G  the charging start (set once, nothing before it charged), a regular statement after a final one, the figures the
--    issuer saw, a line moved to another participant, a refund recorded against a line not given twice, and the
--    contribution invoice locked to clients except its status
-- A  who may call what; other organisations' rows are invisible; the audit actions cannot be forged
-- P  the portal: a participant sees their own statements only
-- F  the fixture: a line with a service record is built through the server's steps (draft, validated, exported,
--    submitted); a line with none, or a correction no user can make, is written as the owner, signed out

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_admin uuid; v_worker uuid; v_admin_b uuid; v_puser uuid; v_emp uuid;
  v_p uuid; v_n uuid; v_q uuid; v_r uuid; v_cb uuid;
  s_da_oct uuid; s_da_oct2 uuid; s_pc_oct uuid; s_da_nov uuid; s_cm_nov uuid; s_n_oct uuid; s_q_sep uuid; s_da_nov20 uuid; s_da_sep uuid;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid; c5 uuid; c6 uuid; c7 uuid; c8 uuid; c9 uuid; c_n uuid; c_r uuid; c_pc uuid; v_fam uuid;
  v_adj uuid; v_sh uuid; v_n_int int; v_j jsonb; v_txt text; r record; q record; v_f uuid; v_e uuid; c0 uuid; v_inv1 uuid;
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
  -- F and E: no services (a final statement, and the access checks, on months nothing else issues).
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_a, 'Fay Final', 'aged_care', 'active', 'full_pensioner') returning id into v_f;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_a, 'Eve Empty', 'aged_care', 'active', 'full_pensioner') returning id into v_e;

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
      ('q_sep',   v_q, 'SAH-DA', date '2026-10-08', 1, 70)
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
    fails := fails || coalesce(format('[R1 P''s periods (the cap is forced to nil, the earlier period ends the day before): %s] ', v_txt), '[sah_contribution_statements_regression.sql:117 failure (message had a NULL part)]');
  end if;
  select string_agg(effective_from || '..' || coalesce(effective_to::text, '') || '=' || independence_percent || '/' || everyday_living_percent,
                    ',' order by effective_from) into v_txt
    from public.sah_participant_contribution_rates where client_id = v_n;
  if v_txt is distinct from '2025-11-01..2026-02-28=5/17.5,2026-03-01..2026-05-31=6/18,2026-06-01..=8/20' then
    fails := fails || coalesce(format('[R2 a period inserted between two is bounded by both: %s] ', v_txt), '[sah_contribution_statements_regression.sql:123 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n_int from public.audit_logs where action = 'sah_contribution_rate_set' and entity_id in (v_p, v_n) and user_id = v_admin;
  if v_n_int is distinct from 5 then
    fails := fails || coalesce(format('[R3 expected 5 audited rate changes, got %s] ', v_n_int), '[sah_contribution_statements_regression.sql:127 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform public.sah_set_participant_contribution_rate(v_n, date '2026-06-01', 9, 21, 'notice');
    fails := fails || coalesce('[R4 two periods were allowed to start on the same date] ', '[sah_contribution_statements_regression.sql:133 failure (message had a NULL part)]');
  exception when unique_violation then null;
  end;
  begin
    perform public.sah_set_participant_contribution_rate(v_n, date '2026-07-01', 101, 20, 'notice');
    fails := fails || coalesce('[R5 a rate above 100% was accepted] ', '[sah_contribution_statements_regression.sql:138 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[%s: got %s] ', r.label, to_jsonb(q)), '[sah_contribution_statements_regression.sql:153 failure (message had a NULL part)]');
    end if;
  end loop;
  perform set_config('role', 'postgres', true);
  reset role;
  select * into q from public._sah_line_quote(v_a, v_p, 'SAH-DA', date '2026-12-02', 1, 70);
  if q.participant_contribution is distinct from 0::numeric or q.contribution_percent is distinct from 0::numeric or q.problem is not null then
    fails := fails || coalesce(format('[Q5 after the lifetime cap no contribution: %s] ', to_jsonb(q)), '[sah_contribution_statements_regression.sql:160 failure (message had a NULL part)]');
  end if;

  -- ---- claims ----------------------------------------------------------------------------------------
  -- A line with a service record is built the way the claims screen builds one now that the server prices claims (SEC12):
  -- A's administrator saves a draft from the service record (the server sets its figures from the record; F0b checks
  -- them), validates it, exports it with sah_export_validated_claims and marks it submitted. SAHS-4 stays a draft.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status, created_by)
  values (v_a, v_p, 'SAHS-1', s_da_oct, 'SAH-DA', 'everyday_living', null, 17.5, date '2026-10-10', date '2026-10-10', 2, 'Hour', 70, 24.50, 115.50, 140, 'draft', v_admin)
  returning id into c1;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status, created_by)
  values (v_a, v_p, 'SAHS-2', s_da_oct2, 'SAH-DA', 'everyday_living', null, 25, date '2026-10-20', date '2026-10-20', 1, 'Hour', 70, 17.50, 52.50, 70, 'draft', v_admin)
  returning id into c2;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status, created_by)
  values (v_a, v_p, 'SAHS-3', s_pc_oct, 'SAH-PC', 'clinical', 'personal_care', 0, date '2026-10-20', date '2026-10-20', 2, 'Hour', 90, 0, 180, 180, 'draft', v_admin)
  returning id into c_pc;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status, created_by)
  values (v_a, v_p, 'SAHS-4', s_da_nov, 'SAH-DA', 'everyday_living', null, 25, date '2026-11-03', date '2026-11-03', 1, 'Hour', 70, 17.50, 52.50, 70, 'draft', v_admin)
  returning id into c4;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status, created_by)
  values (v_a, v_p, 'SAHS-CMN', s_cm_nov, 'SAH-CM', 'clinical', 'care_management', 0, date '2026-11-05', date '2026-11-05', 2, 'Hour', 100, 0, 200, 200, 'draft', v_admin)
  returning id into c6;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, contribution_percent,
                                       service_date_from, service_date_to, quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status, created_by)
  values (v_a, v_n, 'SAHS-N', s_n_oct, 'SAH-DA', 'everyday_living', 20, date '2026-10-20', date '2026-10-20', 1, 'Hour', 70, 14.00, 56.00, 70, 'draft', v_admin)
  returning id into c_n;
  update public.aged_care_claims set status = 'validated' where id in (c1, c2, c_pc, c6, c_n);
  select string_agg(e.outcome || coalesce(':' || e.reason, ''), ',') into v_txt
    from public.sah_export_validated_claims(array[c1, c2, c_pc, c6, c_n]) e where e.outcome is distinct from 'exported';
  if v_txt is not null then  -- (stop here: the next step would be refused and hide the reason)
    raise exception '%', coalesce(format('[F0a a fixture claim was not exported: %s] ', v_txt), '[sah_contribution_statements_regression.sql:202 failure (message had a NULL part)]');
  end if;
  update public.aged_care_claims set status = 'submitted' where id in (c1, c2, c_pc, c6, c_n);
  perform set_config('role', 'postgres', true);
  reset role;
  select string_agg(format('%s=%s/%s/%s/%s', v.k, a.status, round(a.participant_contribution, 2), round(a.subsidy_amount, 2), round(a.total, 2)),
                    ',' order by v.k) into v_txt
    from (values ('1', c1), ('2', c2), ('3', c_pc), ('4', c4), ('CMN', c6), ('N', c_n)) v(k, id)
    left join public.aged_care_claims a on a.id = v.id;
  if v_txt is distinct from '1=submitted/24.50/115.50/140.00,2=submitted/17.50/52.50/70.00,3=submitted/0.00/180.00/180.00,'
                            '4=draft/17.50/52.50/70.00,CMN=submitted/0.00/200.00/200.00,N=submitted/14.00/56.00/70.00' then
    fails := fails || coalesce(format('[F0b the server''s figures for the fixture claims (status/contribution/subsidy/total): %s] ', v_txt), '[sah_contribution_statements_regression.sql:213 failure (message had a NULL part)]');
  end if;
  -- Lines on file from before the server priced claims, with no service record (no one can save such a line now): written
  -- as the owner, signed out, with the figures they were lodged with. (SAHS-9 and SAHS-0, later, are built from records.)
  perform set_config('request.jwt.claims', null, true);
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-CMO', 'SAH-CM', 'clinical', 'care_management', 0, date '2026-10-05', date '2026-10-05', 1.5, 'Hour', 100, 0, 150, 150, 'submitted')
  returning id into c3;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to, quantity, unit, unit_price,
                                       participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-5', 'SAH-PC', 'clinical', 'personal_care', 0, date '2026-11-04', date '2026-11-04', 1, 'Hour', 90, 0, 90, 90, 'validated')
  returning id into c5;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, contribution_percent,
                                       service_date_from, service_date_to, quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-7', 'SAH-DA', 'everyday_living', 25, date '2026-11-06', date '2026-11-06', 1, 'Hour', 70, 17.50, 52.50, 70, 'cancelled')
  returning id into c7;
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, contribution_percent,
                                       service_date_from, service_date_to, quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_p, 'SAHS-8', 'SAH-DA', 'everyday_living', 25, date '2026-11-07', date '2026-11-07', 1, 'Hour', 70, 17.50, 52.50, 70, 'rejected')
  returning id into c8;
  -- R's October line has no contribution worked out.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_r, 'SAHS-R', 'SAH-DA', 'everyday_living', date '2026-10-12', date '2026-10-12', 1, 'Hour', 70, null, null, 70, 'draft')
  returning id into c_r;

  -- ---- S: the November statement for P ---------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_adj := public.sah_record_contribution_adjustment(null, -5.00, 'Refund: personal care charged in error', v_p);
  v_nov := public.sah_statement_preview(v_p, date '2026-11-15');
  if jsonb_array_length(v_nov->'services') is distinct from 2
     or (v_nov->'totals'->>'contribution')::numeric is distinct from 17.50
     or (v_nov->'totals'->>'subsidy')::numeric is distinct from 142.50
     or (v_nov->'totals'->>'adjustments')::numeric is distinct from -5.00
     or (v_nov->'totals'->>'to_invoice')::numeric is distinct from 12.50 then
    fails := fails || coalesce(format('[S1 November services and totals: %s] ', jsonb_build_object('services', v_nov->'services', 'totals', v_nov->'totals')), '[sah_contribution_statements_regression.sql:252 failure (message had a NULL part)]');
  end if;
  if (v_nov->'care_management'->>'quantity')::numeric is distinct from 2 or (v_nov->'care_management'->>'subsidy')::numeric is distinct from 200 then
    fails := fails || coalesce(format('[S2 care management as a total: %s] ', v_nov->'care_management'), '[sah_contribution_statements_regression.sql:255 failure (message had a NULL part)]');
  end if;
  -- Funding: 10,500 for the quarter; October used 115.50 + 52.50 + 180 + 150 = 498.00; November 52.50 + 90 + 200 = 342.50.
  if (v_nov->'funding'->>'quarterly_funding')::numeric is distinct from 10500
     or (v_nov->'funding'->>'carryover')::numeric is distinct from 500
     or (v_nov->'funding'->>'available_at_start')::numeric is distinct from 10002.00
     or (v_nov->'funding'->>'used_in_month')::numeric is distinct from 342.50
     or (v_nov->'funding'->>'remaining_at_end')::numeric is distinct from 9659.50 then
    fails := fails || coalesce(format('[S3 November funding: %s] ', v_nov->'funding'), '[sah_contribution_statements_regression.sql:263 failure (message had a NULL part)]');
  end if;
  if (v_nov->'blockers'->>'unclaimed_services')::int is distinct from 0 or (v_nov->'blockers'->>'unpriced_lines')::int is distinct from 0
     or (v_nov->'warnings'->>'rejected_lines')::int is distinct from 1
     or (v_nov->'period'->>'issue_by')::date is distinct from date '2026-12-31' then
    fails := fails || coalesce(format('[S4 November blockers, warnings and due date: %s] ', jsonb_build_object('b', v_nov->'blockers', 'w', v_nov->'warnings', 'p', v_nov->'period')), '[sah_contribution_statements_regression.sql:268 failure (message had a NULL part)]');
  end if;
  if position('Pat &quot;P&quot; Brown &amp; Sons' in v_nov->>'html') = 0 or position('Brown & Sons' in v_nov->>'html') > 0
     or position('Assistance with self-care' in v_nov->>'html') = 0 or position('Refund: personal care charged in error' in v_nov->>'html') = 0 then
    fails := fails || coalesce('[S5 the statement HTML escapes the name and lists the services and the adjustment] ', '[sah_contribution_statements_regression.sql:272 failure (message had a NULL part)]');
  end if;

  -- ---- G0: nothing is issued before the organisation chooses its charging start --------------------------
  if (v_nov->'blockers'->>'charging_start_not_set')::boolean is distinct from true then
    fails := fails || coalesce(format('[G0a the preview does not say the charging start is missing: %s] ', v_nov->'blockers'), '[sah_contribution_statements_regression.sql:277 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_issue_monthly_statement(v_p, date '2026-11-01');
    fails := fails || coalesce('[G0b a statement was issued with no charging start] ', '[sah_contribution_statements_regression.sql:281 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'charging_start_not_set%' then
      fails := fails || coalesce(format('[G0b unexpected refusal: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:284 failure (message had a NULL part)]');
    end if;
  end;
  if public.sah_set_contribution_charging_start(date '2026-10-15') is distinct from date '2026-10-01' then
    fails := fails || coalesce('[G0c the charging start is the first of the month] ', '[sah_contribution_statements_regression.sql:288 failure (message had a NULL part)]');
  end if;

  -- ---- I: issuing November ----------------------------------------------------------------------------
  v_j := public.sah_issue_monthly_statement(v_p, date '2026-11-01');
  v_st := (v_j->>'statement_id')::uuid;
  v_inv := (v_j->>'invoice_id')::uuid;
  -- November is issued before October: from the October charging start, it settles everything outstanding: October's
  -- two lines as late charges (24.50 + 17.50), November's 17.50, and the -5.00 refund: 54.50.
  if v_j->>'invoice_number' is distinct from 'SAHC-0001' or (v_j->>'invoice_total')::numeric is distinct from 54.50
     or (v_j->>'invoice_lines')::int is distinct from 4 or v_j->>'emailed_to' is distinct from 'pat@example.test' then
    fails := fails || coalesce(format('[I1 issuing November: %s] ', v_j), '[sah_contribution_statements_regression.sql:299 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_issue_monthly_statement(v_p, date '2026-11-20');
    fails := fails || coalesce('[I2 November was issued twice] ', '[sah_contribution_statements_regression.sql:303 failure (message had a NULL part)]');
  exception when unique_violation then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;

  select * into r from public.invoices where id = v_inv;
  if r.status::text is distinct from 'sent' or r.total is distinct from 54.50 or r.source_type is distinct from 'sah_contribution'
     or r.source_id is distinct from v_st or r.billing_client_id is distinct from v_p or r.due_date is distinct from (now() at time zone 'Australia/Sydney')::date + 14 then
    fails := fails || coalesce(format('[I3 the contribution invoice: %s] ', to_jsonb(r)), '[sah_contribution_statements_regression.sql:312 failure (message had a NULL part)]');
  end if;
  select string_agg(round(unit_price, 2)::text, ',' order by sort_order) into v_txt from public.invoice_line_items where invoice_id = v_inv;
  if v_txt is distinct from '24.50,17.50,17.50,-5.00' then
    fails := fails || coalesce(format('[I4 invoice lines (the uninvoiced contribution, then the adjustment): %s] ', v_txt), '[sah_contribution_statements_regression.sql:316 failure (message had a NULL part)]');
  end if;
  select string_agg(kind || ':' || round(amount, 2), ',' order by kind, amount) into v_txt from public.sah_contribution_charges where client_id = v_p and statement_id = v_st;
  if v_txt is distinct from 'charge:17.50,correction:17.50,correction:24.50' then
    fails := fails || coalesce(format('[I5 the ledger holds only the charged line (not nil, cancelled or rejected lines): %s] ', v_txt), '[sah_contribution_statements_regression.sql:320 failure (message had a NULL part)]');
  end if;
  select * into r from public.sah_contribution_adjustments where id = v_adj;
  if r.statement_id is distinct from v_st or r.invoice_id is distinct from v_inv then
    fails := fails || coalesce(format('[I6 the adjustment is settled on the statement and invoice: %s] ', to_jsonb(r)), '[sah_contribution_statements_regression.sql:324 failure (message had a NULL part)]');
  end if;
  select * into r from public.sah_monthly_statements where id = v_st;
  if r.contribution_total is distinct from 17.50 or r.subsidy_total is distinct from 142.50 or r.adjustments_total is distinct from -5.00
     or r.invoice_id is distinct from v_inv or r.email_message_id is distinct from 'sah-statement-' || v_st or r.email_skipped_reason is not null
     or r.html is null or r.period_month is distinct from date '2026-11-01' then
    fails := fails || coalesce(format('[I7 the stored statement: %s] ', to_jsonb(r) - 'html' - 'payload'), '[sah_contribution_statements_regression.sql:330 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs where action = 'sah_statement_issued' and entity_id = v_p and user_id = v_admin
                   and (new_data->>'statement_id')::uuid = v_st) then
    fails := fails || coalesce('[I8 the issue is audited] ', '[sah_contribution_statements_regression.sql:334 failure (message had a NULL part)]');
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- I10: October for P: its contribution lines, no adjustment left.
  v_j := public.sah_issue_monthly_statement(v_p, date '2026-10-01');
  -- October's own statement then charges nothing again (both lines were settled on November's).
  if v_j->>'invoice_id' is not null or (v_j->>'invoice_total')::numeric is distinct from 0 then
    fails := fails || coalesce(format('[I10 October for P charges nothing left: %s] ', v_j), '[sah_contribution_statements_regression.sql:343 failure (message had a NULL part)]');
  end if;
  -- I11: N has no email: the statement is issued, the email skipped and said why.
  v_j := public.sah_issue_monthly_statement(v_n, date '2026-10-01');
  v_st_n := (v_j->>'statement_id')::uuid;
  if v_j->>'email_skipped_reason' is distinct from 'no_email_on_file' or (v_j->>'invoice_total')::numeric is distinct from 14.00 then
    fails := fails || coalesce(format('[I11 a participant with no email: %s] ', v_j), '[sah_contribution_statements_regression.sql:349 failure (message had a NULL part)]');
  end if;
  -- I12-I14: what cannot be issued.
  begin
    perform public.sah_issue_monthly_statement(v_q, date '2026-10-01');
    fails := fails || coalesce('[I12 a month with a delivered service not claimed was issued] ', '[sah_contribution_statements_regression.sql:354 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'services_not_claimed%' then fails := fails || coalesce(format('[I12 unexpected refusal: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:356 failure (message had a NULL part)]'); end if;
  end;
  begin
    perform public.sah_issue_monthly_statement(v_r, date '2026-10-01');
    fails := fails || coalesce('[I13 a month with a line whose contribution is not worked out was issued] ', '[sah_contribution_statements_regression.sql:360 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'contributions_not_worked_out%' then fails := fails || coalesce(format('[I13 unexpected refusal: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:362 failure (message had a NULL part)]'); end if;
  end;
  begin
    perform public.sah_issue_monthly_statement(v_p, (now() at time zone 'Australia/Sydney')::date);
    fails := fails || coalesce('[I14 the current month was issued before it ended] ', '[sah_contribution_statements_regression.sql:366 failure (message had a NULL part)]');
  exception when invalid_parameter_value then null;
  end;
  -- I15: the overview lists A's participants for November, with P's issued statement.
  select * into r from public.sah_statement_overview(date '2026-11-01') o where o.client_id = v_p;
  if r.statement_id is distinct from v_st or r.invoice_number is distinct from 'SAHC-0001' or r.services is distinct from 2
     or r.to_invoice is distinct from 0::numeric then
    fails := fails || coalesce(format('[I15 the overview for P: %s] ', to_jsonb(r)), '[sah_contribution_statements_regression.sql:373 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.sah_statement_overview(date '2026-11-01') o where o.client_id = v_cb) then
    fails := fails || coalesce('[I16 the overview lists another organisation''s participant] ', '[sah_contribution_statements_regression.sql:376 failure (message had a NULL part)]');
  end if;

  -- ---- C: the charges ledger ---------------------------------------------------------------------------
  -- A hardship rate of 10% from 1 Nov; a late November line priced at it; October's 17.50 line cancelled.
  perform public.sah_set_participant_contribution_rate(v_p, date '2026-11-01', 10, 10, 'hardship', 'SA hardship letter');
  -- The lodged October 17.50 line is cancelled the way the server allows a lodged claim to be: rejected, then cancelled.
  update public.aged_care_claims set status = 'rejected', reject_reason = 'The service did not go ahead' where id = c2;
  update public.aged_care_claims set status = 'cancelled' where id = c2;
  perform set_config('role', 'postgres', true);
  reset role;
  -- The late line: a service delivered on 20 Nov (a fixture row, triggers off, as above), which the administrator then
  -- saves as a draft from its record; the server prices it at the hardship rate.
  set local session_replication_role = replica;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, service_type)
  values (v_a, v_p, v_emp, date '2026-11-20', make_time(20, 0, 0), make_time(20, 50, 0), 'completed', 'aged_care', 'SAH-DA') returning id into v_sh;
  insert into public.service_records (tenant_id, client_id, shift_id, employee_id, service_date, service_type, hours, rate, total, status)
  values (v_a, v_p, v_sh, v_emp, date '2026-11-20', 'SAH-DA', 1, 70, 70, 'approved') returning id into s_da_nov20;
  set local session_replication_role = origin;
  update public.service_records set status = 'cancelled' where id = s_da_oct2;  -- the service is not going ahead
  insert into public.suppressed_emails (email, reason) values ('pat@example.test', 'bounce') on conflict (email) do nothing;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, contribution_percent,
                                       service_date_from, service_date_to, quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status, created_by)
  values (v_a, v_p, 'SAHS-9', s_da_nov20, 'SAH-DA', 'everyday_living', 10, date '2026-11-20', date '2026-11-20', 1, 'Hour', 70, 7.00, 63.00, 70, 'draft', v_admin)
  returning id into c9;
  -- C1: the November draft still at 25% no longer matches its service date: the statement waits for the reprice.
  begin
    perform public.sah_issue_monthly_statement(v_p, date '2026-11-01', true);
    fails := fails || coalesce('[C1 a statement was issued with a draft line at a stale rate] ', '[sah_contribution_statements_regression.sql:406 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'lines_need_reprice%' then fails := fails || coalesce(format('[C1 unexpected refusal: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:408 failure (message had a NULL part)]'); end if;
  end;
  perform public.sah_reprice_draft_claims(array[c4]);
  -- C2: the final November statement settles the late line (+7.00), the repriced line (17.50 -> 7.00: -10.50) and the
  -- cancelled October line (-17.50): a credit of 21.00, as a credit note; the address is suppressed, so no email.
  v_j := public.sah_issue_monthly_statement(v_p, date '2026-11-01', true);
  if v_j->>'invoice_number' is distinct from 'SAHCR-0001' or v_j->>'invoice_type' is distinct from 'credit_note'
     or (v_j->>'invoice_total')::numeric is distinct from -21.00 or v_j->>'email_skipped_reason' is distinct from 'email_suppressed' then
    fails := fails || coalesce(format('[C2 the final November statement: %s] ', v_j), '[sah_contribution_statements_regression.sql:416 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true);
  reset role;
  select * into r from public.invoices where id = (v_j->>'invoice_id')::uuid;
  if r.total is distinct from -21.00 or r.due_date is not null or r.status::text is distinct from 'sent' then
    fails := fails || coalesce(format('[C3 the credit note: %s] ', to_jsonb(r)), '[sah_contribution_statements_regression.sql:422 failure (message had a NULL part)]');
  end if;
  select string_agg(round(unit_price, 2)::text, ',' order by sort_order) into v_txt from public.invoice_line_items where invoice_id = (v_j->>'invoice_id')::uuid;
  if v_txt is distinct from '-17.50,-10.50,7.00' then
    fails := fails || coalesce(format('[C4 credit note lines (cancelled, repriced, late): %s] ', v_txt), '[sah_contribution_statements_regression.sql:426 failure (message had a NULL part)]');
  end if;
  select string_agg(x.k || '=' || x.t, ',' order by x.k) into v_txt from (
    -- (the server gives a claim built from a service record its own reference, so the lines are named here)
    select case a.id when c1 then 'SAHS-1' when c2 then 'SAHS-2' when c4 then 'SAHS-4' when c9 then 'SAHS-9' else a.claim_reference end k,
           round(sum(ch.amount), 2)::text t from public.sah_contribution_charges ch
      join public.aged_care_claims a on a.id = ch.claim_id where ch.client_id = v_p group by 1) x;
  if v_txt is distinct from 'SAHS-1=24.50,SAHS-2=0.00,SAHS-4=7.00,SAHS-9=7.00' then
    fails := fails || coalesce(format('[C5 what each line has been charged in all: %s] ', v_txt), '[sah_contribution_statements_regression.sql:434 failure (message had a NULL part)]');
  end if;
  if position('Credit due to you' in (select html from public.sah_monthly_statements where id = (v_j->>'statement_id')::uuid)) = 0
     or position('Charged $17.50 before, now $0.00' in (select html from public.sah_monthly_statements where id = (v_j->>'statement_id')::uuid)) = 0 then
    fails := fails || coalesce('[C6 the statement shows the credit and the corrections] ', '[sah_contribution_statements_regression.sql:438 failure (message had a NULL part)]');
  end if;
  -- C7: a charged line cannot be deleted (its charges would be lost).
  begin
    delete from public.aged_care_claims where id = c4;
    fails := fails || coalesce('[C7 a charged claim line was deleted] ', '[sah_contribution_statements_regression.sql:443 failure (message had a NULL part)]');
  exception when foreign_key_violation then null;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- C8: N: a +5 and a -5 adjustment net to nil: the November statement settles both and raises no invoice.
  perform public.sah_record_contribution_adjustment(null, 5.00, 'Under-charged in error', v_n);
  perform public.sah_record_contribution_adjustment(null, -5.00, 'Refund of the same amount', v_n);
  v_j := public.sah_issue_monthly_statement(v_n, date '2026-11-01');
  if v_j->>'invoice_id' is not null or (v_j->>'invoice_total')::numeric is distinct from 0
     or (select count(*) from public.sah_contribution_adjustments where client_id = v_n and statement_id = (v_j->>'statement_id')::uuid and invoice_id is null) is distinct from 2 then
    fails := fails || coalesce(format('[C8 a net nil statement: %s] ', v_j), '[sah_contribution_statements_regression.sql:454 failure (message had a NULL part)]');
  end if;
  -- C9: a rate recorded in error is deleted and the period it closed is reopened.
  select id into v_sh from public.sah_participant_contribution_rates where client_id = v_n and effective_from = date '2026-03-01';
  perform public.sah_delete_participant_contribution_rate(v_sh, 'typed the wrong notice');
  perform set_config('role', 'postgres', true);
  reset role;
  select string_agg(effective_from || '..' || coalesce(effective_to::text, ''), ',' order by effective_from) into v_txt
    from public.sah_participant_contribution_rates where client_id = v_n;
  if v_txt is distinct from '2025-11-01..2026-05-31,2026-06-01..'
     or not exists (select 1 from public.audit_logs where action = 'sah_contribution_rate_deleted' and entity_id = v_n and user_id = v_admin) then
    fails := fails || coalesce(format('[C9 deleting a rate reopens the period before it: %s] ', v_txt), '[sah_contribution_statements_regression.sql:465 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  -- ---- G: charging start, finals, figures, moved lines, line refunds, locked invoices ----------------------
  -- G1: the charging start is fixed once statements exist.
  begin
    perform public.sah_set_contribution_charging_start(date '2026-09-01');
    fails := fails || coalesce('[G1 the charging start was moved after statements were issued] ', '[sah_contribution_statements_regression.sql:474 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'charging_start_locked%' then fails := fails || coalesce(format('[G1 unexpected refusal: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:476 failure (message had a NULL part)]'); end if;
  end;
  -- G2: a month before the charging start is not issued, and a line before it is never charged.
  -- (a service delivered on 25 Sep, a fixture row with triggers off; the administrator builds and lodges its claim)
  perform set_config('role', 'postgres', true);
  reset role;
  set local session_replication_role = replica;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, service_type)
  values (v_a, v_p, v_emp, date '2026-09-25', make_time(21, 0, 0), make_time(21, 50, 0), 'completed', 'aged_care', 'SAH-DA') returning id into v_sh;
  insert into public.service_records (tenant_id, client_id, shift_id, employee_id, service_date, service_type, hours, rate, total, status)
  values (v_a, v_p, v_sh, v_emp, date '2026-09-25', 'SAH-DA', 1, 70, 70, 'approved') returning id into s_da_sep;
  set local session_replication_role = origin;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, contribution_percent,
                                       service_date_from, service_date_to, quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status, created_by)
  values (v_a, v_p, 'SAHS-0', s_da_sep, 'SAH-DA', 'everyday_living', 17.5, date '2026-09-25', date '2026-09-25', 1, 'Hour', 70, 12.25, 57.75, 70, 'draft', v_admin)
  returning id into c0;
  update public.aged_care_claims set status = 'validated' where id = c0;
  select string_agg(e.outcome || coalesce(':' || e.reason, ''), ',') into v_txt
    from public.sah_export_validated_claims(array[c0]) e where e.outcome is distinct from 'exported';
  if v_txt is not null then  -- (stop here: the next step would be refused and hide the reason)
    raise exception '%', coalesce(format('[G2 the September claim was not exported: %s] ', v_txt), '[sah_contribution_statements_regression.sql:498 failure (message had a NULL part)]');
  end if;
  update public.aged_care_claims set status = 'submitted' where id = c0;
  select * into r from public.aged_care_claims where id = c0;
  if r.status is distinct from 'submitted' or r.participant_contribution is distinct from 12.25 or r.subsidy_amount is distinct from 57.75 then
    fails := fails || coalesce(format('[G2 the server''s figures for the September claim: %s] ', to_jsonb(r)), '[sah_contribution_statements_regression.sql:503 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_issue_monthly_statement(v_p, date '2026-09-01');
    fails := fails || coalesce('[G2a a month before the charging start was issued] ', '[sah_contribution_statements_regression.sql:507 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'before_charging_start%' then fails := fails || coalesce(format('[G2a unexpected refusal: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:509 failure (message had a NULL part)]'); end if;
  end;
  -- G3: a final statement, then no regular one for the same month.
  perform public.sah_issue_monthly_statement(v_f, date '2026-10-01', true, false);
  begin
    perform public.sah_issue_monthly_statement(v_f, date '2026-10-01');
    fails := fails || coalesce('[G3 a regular statement after a final one] ', '[sah_contribution_statements_regression.sql:515 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'final_issued%' then fails := fails || coalesce(format('[G3 unexpected refusal: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:517 failure (message had a NULL part)]'); end if;
  end;
  -- G4: the total the issuer was shown must still be the total.
  begin
    perform public.sah_issue_monthly_statement(v_e, date '2026-10-01', false, false, 5.00);
    fails := fails || coalesce('[G4 a statement was issued at a total the issuer was not shown] ', '[sah_contribution_statements_regression.sql:522 failure (message had a NULL part)]');
  exception when serialization_failure then
    if sqlerrm not like 'figures_changed%' then fails := fails || coalesce(format('[G4 unexpected refusal: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:524 failure (message had a NULL part)]'); end if;
  end;
  -- G5/G6: October's 2h line c1 (charged 24.50 to P) moves to N; N's rate is now 10% from 1 Oct, so N's own sent line
  -- c_n (lodged at 14.00) should be 7.00, and a 7.00 refund is recorded against it by hand. The server keeps a lodged
  -- claim's participant fixed, so the move is a correction by the owner, signed out.
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  update public.aged_care_claims set client_id = v_n where id = c1;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.sah_set_participant_contribution_rate(v_n, date '2026-10-01', 10, 10, 'notice', 'SA notice 2');
  perform public.sah_record_contribution_adjustment(c_n, -7.00, 'Refund: charged at the old rate');
  -- N's final October: c1 charged at N's rate (14.00); c_n already right after the hand refund (14.00 - 7.00 = 7.00),
  -- so the ledger gives nothing more; the refund itself -7.00. Total 7.00, not 0.00 (a second refund).
  v_j := public.sah_issue_monthly_statement(v_n, date '2026-10-01', true, false);
  if (v_j->>'invoice_total')::numeric is distinct from 7.00 then
    fails := fails || coalesce(format('[G5 N''s final October (moved line at N''s rate, line refund not given twice): %s] ', v_j), '[sah_contribution_statements_regression.sql:541 failure (message had a NULL part)]');
  end if;
  select string_agg(round(unit_price, 2)::text, ',' order by sort_order) into v_txt from public.invoice_line_items where invoice_id = (v_j->>'invoice_id')::uuid;
  if v_txt is distinct from '14.00,-7.00' then
    fails := fails || coalesce(format('[G5b N''s final October lines: %s] ', v_txt), '[sah_contribution_statements_regression.sql:545 failure (message had a NULL part)]');
  end if;
  -- P's final October refunds the moved line.
  v_j := public.sah_issue_monthly_statement(v_p, date '2026-10-01', true, false);
  if (v_j->>'invoice_total')::numeric is distinct from -24.50 or v_j->>'invoice_type' is distinct from 'credit_note' then
    fails := fails || coalesce(format('[G6 P''s final October refunds the line moved to N: %s] ', v_j), '[sah_contribution_statements_regression.sql:550 failure (message had a NULL part)]');
  end if;
  -- G7: the contribution invoice is locked to clients; it is paid by a recorded payment (record_payment,
  -- 20261224220400: an invoice is paid only when payments cover it).
  select id into v_inv1 from public.invoices where tenant_id = v_a and invoice_number = 'SAHC-0001';
  begin
    update public.invoices set total = 1 where id = v_inv1;
    fails := fails || coalesce('[G7a an administrator changed a contribution invoice''s total] ', '[sah_contribution_statements_regression.sql:556 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    delete from public.invoices where id = v_inv1;
    fails := fails || coalesce('[G7b an administrator deleted a contribution invoice] ', '[sah_contribution_statements_regression.sql:561 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.invoice_line_items (invoice_id, tenant_id, description, quantity, unit_price, tax_rate, sort_order)
    values (v_inv1, v_a, 'extra', 1, 1, 0, 99);
    fails := fails || coalesce('[G7c an administrator added a line to a contribution invoice] ', '[sah_contribution_statements_regression.sql:567 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.record_payment(v_inv1, public.invoice_outstanding(v_inv1), 'bank_transfer');
  exception when others then
    fails := fails || coalesce(format('[G7d recording the payment of a contribution invoice was refused: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:573 failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  if (select status::text from public.invoices where id = v_inv1) is distinct from 'paid' then
    fails := fails || coalesce('[G7e the contribution invoice is not paid] ', '[sah_contribution_statements_regression.sql:578 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.sah_contribution_charges where claim_id = c0) then
    fails := fails || coalesce('[G2b a line before the charging start was charged] ', '[sah_contribution_statements_regression.sql:581 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  -- ---- A: who may call what ------------------------------------------------------------------------
  -- A1: the tables are read by staff and written by nobody directly.
  begin
    insert into public.sah_monthly_statements (tenant_id, client_id, period_month, payload, html, contribution_total, subsidy_total, adjustments_total)
    values (v_a, v_n, date '2026-08-01', '{}', 'x', 0, 0, 0);
    fails := fails || coalesce('[A1a an administrator wrote a statement directly] ', '[sah_contribution_statements_regression.sql:591 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    update public.sah_participant_contribution_rates set independence_percent = 0 where client_id = v_n;
    fails := fails || coalesce('[A1b an administrator changed a rate directly] ', '[sah_contribution_statements_regression.sql:596 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_a, v_admin, 'sah_statement_issued', 'clients', v_n, '{}');
    fails := fails || coalesce('[A1c a user wrote a sah_statement_issued audit row] ', '[sah_contribution_statements_regression.sql:602 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  select count(*) into v_n_int from public.sah_monthly_statements where tenant_id = v_a;
  if v_n_int is distinct from 8 then
    fails := fails || coalesce(format('[A1d the administrator reads the organisation''s statements (got %s)] ', v_n_int), '[sah_contribution_statements_regression.sql:607 failure (message had a NULL part)]');
  end if;
  begin
    insert into public.sah_contribution_charges (tenant_id, client_id, claim_id, statement_id, amount, expected_after, kind)
    values (v_a, v_p, c5, v_st, 1, 1, 'charge');
    fails := fails || coalesce('[A1f an administrator wrote the charges ledger directly] ', '[sah_contribution_statements_regression.sql:612 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  if public.sah_monthly_statement_html(v_st) is null then
    fails := fails || coalesce('[A1e the administrator cannot open an issued statement] ', '[sah_contribution_statements_regression.sql:616 failure (message had a NULL part)]');
  end if;

  -- A2: a worker of the same organisation: none of it.
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  select count(*) into v_n_int from public.sah_monthly_statements;
  if v_n_int is distinct from 0 then
    fails := fails || coalesce(format('[A2a a worker reads statements (%s)] ', v_n_int), '[sah_contribution_statements_regression.sql:623 failure (message had a NULL part)]');
  end if;
  begin
    perform public.sah_statement_preview(v_p, date '2026-11-01');
    fails := fails || coalesce('[A2b a worker previewed a statement] ', '[sah_contribution_statements_regression.sql:627 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_issue_monthly_statement(v_e, date '2026-10-01');
    fails := fails || coalesce('[A2c a worker issued a statement] ', '[sah_contribution_statements_regression.sql:632 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_set_participant_contribution_rate(v_n, date '2027-01-01', 1, 1, 'notice');
    fails := fails || coalesce('[A2d a worker set a rate] ', '[sah_contribution_statements_regression.sql:637 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_record_contribution_adjustment(c_n, -1, 'worker refund attempt');
    fails := fails || coalesce('[A2e a worker recorded an adjustment] ', '[sah_contribution_statements_regression.sql:642 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;

  -- A3: another organisation's administrator: A's rows are out of reach.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  begin
    perform public.sah_statement_preview(v_p, date '2026-11-01');
    fails := fails || coalesce('[A3a B previewed A''s participant] ', '[sah_contribution_statements_regression.sql:650 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_issue_monthly_statement(v_e, date '2026-10-01');
    fails := fails || coalesce('[A3b B issued A''s participant''s statement] ', '[sah_contribution_statements_regression.sql:655 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_set_participant_contribution_rate(v_n, date '2027-01-01', 1, 1, 'notice');
    fails := fails || coalesce('[A3c B set A''s participant''s rate] ', '[sah_contribution_statements_regression.sql:660 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_record_contribution_adjustment(c_n, -1, 'cross tenant refund');
    fails := fails || coalesce('[A3d B recorded an adjustment on A''s claim] ', '[sah_contribution_statements_regression.sql:665 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_monthly_statement_html(v_st);
    fails := fails || coalesce('[A3e B opened A''s statement] ', '[sah_contribution_statements_regression.sql:670 failure (message had a NULL part)]');
  exception when sqlstate 'PT404' then null;
  end;
  select count(*) into v_n_int from public.sah_monthly_statements;
  if v_n_int is distinct from 0 then
    fails := fails || coalesce(format('[A3f B reads A''s statements (%s)] ', v_n_int), '[sah_contribution_statements_regression.sql:675 failure (message had a NULL part)]');
  end if;

  -- ---- P: the portal ---------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_puser, 'role', 'authenticated')::text, true);
  select string_agg(to_char(period_month, 'YYYY-MM') || case when is_final then 'F' else '' end || '=' || coalesce(invoice_number, '-'), ',' order by period_month, is_final)
    into v_txt from public.mportal_sah_statements();
  if v_txt is distinct from '2026-10=-,2026-10F=SAHCR-0002,2026-11=SAHC-0001,2026-11F=SAHCR-0001' then
    fails := fails || coalesce(format('[P1 the participant''s statements: %s] ', v_txt), '[sah_contribution_statements_regression.sql:683 failure (message had a NULL part)]');
  end if;
  if position('monthly statement' in public.mportal_sah_statement_html(v_st)) = 0 then
    fails := fails || coalesce('[P2 the participant cannot open their statement] ', '[sah_contribution_statements_regression.sql:686 failure (message had a NULL part)]');
  end if;
  begin
    perform public.mportal_sah_statement_html(v_st_n);
    fails := fails || coalesce('[P3 a participant opened another participant''s statement] ', '[sah_contribution_statements_regression.sql:690 failure (message had a NULL part)]');
  exception when sqlstate 'PT404' then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  -- P4: a family contact with care updates only does not see money.
  v_fam := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_fam, 'sahs-fam-'||substr(md5(random()::text),1,8)||'@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.family_portal_users (tenant_id, client_id, user_id, email, name, access_scope)
  values (v_a, v_p, v_fam, 'fam@example.test', 'Fam Care', 'care');
  perform set_config('request.jwt.claims', json_build_object('sub', v_fam, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform * from public.mportal_sah_statements();
    fails := fails || coalesce('[P4 a care-only family contact listed the statements] ', '[sah_contribution_statements_regression.sql:705 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%family_access_care_only%' then
      fails := fails || coalesce(format('[P4 unexpected refusal: %s] ', sqlerrm), '[sah_contribution_statements_regression.sql:708 failure (message had a NULL part)]');
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);

  -- A4: anon may execute none of it; the internal functions are not callable by clients.
  if has_function_privilege('anon', 'public.sah_issue_monthly_statement(uuid, date, boolean, boolean, numeric)', 'execute')
     or has_function_privilege('anon', 'public.sah_statement_preview(uuid, date, boolean)', 'execute')
     or has_function_privilege('anon', 'public.sah_statement_overview(date)', 'execute')
     or has_function_privilege('anon', 'public.sah_set_participant_contribution_rate(uuid, date, numeric, numeric, text, text, text)', 'execute')
     or has_function_privilege('anon', 'public.sah_record_contribution_adjustment(uuid, numeric, text, uuid)', 'execute')
     or has_function_privilege('anon', 'public.mportal_sah_statements()', 'execute')
     or has_function_privilege('anon', 'public.mportal_sah_statement_html(uuid)', 'execute')
     or has_function_privilege('anon', 'public.sah_monthly_statement_html(uuid)', 'execute')
     or has_function_privilege('anon', 'public.sah_delete_participant_contribution_rate(uuid, text)', 'execute')
     or has_function_privilege('anon', 'public.sah_set_contribution_charging_start(date)', 'execute')
     or has_function_privilege('authenticated', 'public._sah_service_name(uuid, text, text, date)', 'execute')
     or has_function_privilege('authenticated', 'public._sah_statement_payload(uuid, date, boolean, boolean)', 'execute')
     or has_function_privilege('authenticated', 'public._sah_statement_html(jsonb)', 'execute')
     or has_function_privilege('authenticated', 'public._sah_staff_tenant()', 'execute') then
    fails := fails || coalesce('[A4 a statement function is executable by anon, or an internal one by clients] ', '[sah_contribution_statements_regression.sql:730 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'SAH CONTRIBUTION STATEMENTS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'sah contribution statements regression: all checks passed';
end $$;

rollback;
