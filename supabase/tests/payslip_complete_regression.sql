-- Payslips complete (20260926160000): employer ABN, income statement with salary sacrifice,
-- web extra-super choice, mobile payslip kinds.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_u uuid; v_emp uuid; v_run uuid; v_entry uuid; v_tok text; v_j jsonb; v_n int; v_s text;
  v_fy int := case when extract(month from current_date) >= 7 then extract(year from current_date)::int else extract(year from current_date)::int - 1 end;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('PSC Co', 'psc-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  v_u := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_u, 'psc-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_u, v_t, 'PSC Worker') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_u, 'employee') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, is_active, user_id) values (v_t, 'PSC Worker', true, v_u) returning id into v_emp;

  -- A1: the tenant ABN must pass the ATO checksum
  begin
    update public.tenants set abn = '12345678901' where id = v_t;
    fails := fails || coalesce('[A1a bad ABN accepted] ', '[payslip_complete_regression.sql:23 failure (message had a NULL part)]');
  exception when check_violation then null; end;
  update public.tenants set abn = '51824753556', legal_name = 'PSC Pty Ltd' where id = v_t;

  -- an approved pay run with salary sacrifice and a km reimbursement
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, approved_at)
  values (v_t, 'PAY-T1', make_date(v_fy, 7, 1), make_date(v_fy, 7, 14), 'draft', now())
  returning id into v_run;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, total_hours, shifts, hourly_rate, gross_pay, tax_amount, super_amount, net_pay, breakdown_json)
  values (v_t, v_run, v_emp, 60, 10, 0, 2000, 300, 440, 1525.34,
          '{"salarySacrificePct":10,"salarySacrificeSuper":200,"reimbursements":{"km_travel":25.34}}'::jsonb)
  returning id into v_entry;
  update public.payroll_runs set status = 'approved' where id = v_run;  -- runs are created draft, then approved (payroll lock)
  insert into public.payslips (tenant_id, employee_id, period_start, period_end, gross_salary, deductions, net_salary, status)
  values (v_t, v_emp, current_date - 60, current_date - 46, 500, 50, 450, 'paid');

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_u, 'role', 'authenticated')::text, true);

  -- I1: income statement separates the sacrifice and the reimbursement
  -- the run is dated inside the fiscal year this probe queries: the I-block used the current calendar year, which
  -- sits in the NEXT July-June fiscal year from 1 Jan to 30 Jun, so the statement found nothing for half of every year
  v_j := public.get_income_statement(v_fy);
  if (v_j->>'salary_sacrifice')::numeric is distinct from 200 or (v_j->>'taxable_gross')::numeric is distinct from 1800 or (v_j->>'reimbursements')::numeric is distinct from 25.34 then
    fails := fails || coalesce('[I1 income ' || v_j::text || '] ', '[payslip_complete_regression.sql:45 failure (message had a NULL part)]');
  end if;

  -- S1: web extra-super choice
  begin
    perform public.set_my_voluntary_super(3);
    fails := fails || coalesce('[S1a odd pct accepted] ', '[payslip_complete_regression.sql:51 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_super_pct' then fails := fails || coalesce('[S1a unexpected: ' || sqlerrm || '] ', '[payslip_complete_regression.sql:52 failure (message had a NULL part)]'); end if; end;
  perform public.set_my_voluntary_super(5);
  if (public.get_my_voluntary_super()->>'pct')::int is distinct from 5 then fails := fails || coalesce('[S1b pct not saved] ', '[payslip_complete_regression.sql:54 failure (message had a NULL part)]'); end if;
  -- the guard still refuses the same change made directly, bypassing the audited path
  begin
    update public.employees set voluntary_super_pct = 20 where id = v_emp;
    get diagnostics v_n = row_count;
    if v_n > 0 then fails := fails || coalesce('[S1c direct update allowed] ', '[payslip_complete_regression.sql:59 failure (message had a NULL part)]'); end if;
  exception when others then null; end;

  perform set_config('role', 'postgres', true); reset role;

  -- M1: mobile list labels pay-run payslips vs manual records
  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);
  select string_agg(kind, ',' order by kind) into v_s from public.worker_mobile_get_payslips(v_tok);
  if v_s is distinct from 'entry,manual' then fails := fails || coalesce('[M1 kinds ' || coalesce(v_s, 'null') || '] ', '[payslip_complete_regression.sql:67 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'PAYSLIP COMPLETE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'payslip complete regression: all checks passed';
end $$;

rollback;
