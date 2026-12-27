-- Who reads a pay run and its organisation-wide totals (Q58, 20261226175400_pay_run_totals_owner_managers.sql).
-- Owner decision (2026-12-26): only the owner and managers see a pay run's organisation-wide totals, and workers see
-- just their own payslips. Runs in CI against a database built from migrations; everything is rolled back.
--
--   R  through the API (RLS), for the run and every copy of its totals (its wage, PAYG and super bills in invoices,
--      its super batch, its payment batch, a QFR report): A's company admin, A's manager and a platform admin read
--      them; A's viewer, A's worker, an auditor assigned to A, B's manager, and a worker of A holding a manager role
--      in B read none; an ordinary invoice of A reads as before
--   W  the worker still reads its own pay: its own payroll entry only, and its payslip (get_my_payslips) with the
--      run's period and status
--      payments of a payroll bill follow the same rule; dashboard_stats leaves the payroll bills out for others
--   G  the rules: one restrictive SELECT rule for authenticated on each of the six tables, on the same check

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_ta uuid; v_tb uuid; v_run uuid; e_wrk uuid; e_oth uuid;
  v_adm uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid(); v_plat uuid := gen_random_uuid();
  v_view uuid := gen_random_uuid(); v_wrk uuid := gen_random_uuid(); v_mgrb uuid := gen_random_uuid();
  v_aud uuid := gen_random_uuid(); v_wmb uuid := gen_random_uuid();
  v_who uuid; v_txt text; v_want text;
  fails text := '';
begin
  -- ---- fixtures (as the owner) ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('Q58 A', 'q58-a-' || substr(md5(random()::text), 1, 8)) returning id into v_ta;
  insert into public.tenants (name, slug) values ('Q58 B', 'q58-b-' || substr(md5(random()::text), 1, 8)) returning id into v_tb;
  -- payroll's data needs the module switched on and in the plan (SEC6, SEC7E)
  update public.tenants set plan = 'enterprise' where id in (v_ta, v_tb);
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  select x.tid, y.mid, true from unnest(array[v_ta, v_tb]) as x(tid), unnest(public.plan_default_modules('enterprise')) as y(mid)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'q58-' || substr(md5(u::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_adm, v_mgr, v_plat, v_view, v_wrk, v_mgrb, v_aud, v_wmb]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_adm, v_ta, 'Q58 Owner'), (v_mgr, v_ta, 'Q58 Manager'),
    (v_plat, v_ta, 'Q58 Platform'), (v_view, v_ta, 'Q58 Viewer'), (v_wrk, v_ta, 'Q58 Worker'), (v_mgrb, v_tb, 'Q58 Manager B'),
    (v_wmb, v_ta, 'Q58 Worker, manager in B')
  on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_adm, 'company_admin'), (v_mgr, 'manager'), (v_plat, 'platform_admin'),
    (v_view, 'viewer'), (v_wrk, 'employee'), (v_mgrb, 'manager'), (v_wmb, 'employee');
  -- the auditor: an assignment in A stamps its profile, and the auditor role
  set local session_replication_role = replica;
  insert into public.auditor_assignments (tenant_id, auditor_user_id, status, expires_at) values (v_ta, v_aud, 'active', now() + interval '7 days');
  set local session_replication_role = origin;
  insert into public.profiles (id, tenant_id, full_name) values (v_aud, v_ta, 'Q58 Auditor') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_aud, 'auditor');
  -- an approved run of A with its totals, the worker's entry and another worker's, and the copies of its totals
  -- (written as the server writes them); a manager role in B planted for a worker of A
  set local session_replication_role = replica;
  insert into public.user_role_grants (user_id, role, tenant_id) values (v_wmb, 'manager', v_tb);
  insert into public.employees (tenant_id, full_name, user_id, is_active) values (v_ta, 'Q58 Worker', v_wrk, true) returning id into e_wrk;
  insert into public.employees (tenant_id, full_name, is_active) values (v_ta, 'Q58 Other Worker', true) returning id into e_oth;
  insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status, approved_at,
                                   total_gross, total_tax, total_net, total_super)
  values (v_ta, 'Q58-0001', '2026-11-30', '2026-12-13', 'approved', now(), 3000, 600, 2400, 360) returning id into v_run;
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id, gross_pay, tax_amount, super_amount, net_pay, total_hours)
  values (v_ta, v_run, e_wrk, 1000, 200, 120, 800, 30), (v_ta, v_run, e_oth, 2000, 400, 240, 1600, 60);
  insert into public.invoices (tenant_id, invoice_number, source_type, source_id, total) values
    (v_ta, 'WAGE-Q58', 'payroll', v_run, 2400), (v_ta, 'TAX-Q58', 'payroll_tax', v_run, 600),
    (v_ta, 'SUPER-Q58', 'payroll_super', v_run, 360), (v_ta, 'INV-Q58', null, null, 99);
  insert into public.payments (tenant_id, invoice_id, amount)
  select v_ta, i.id, i.total from public.invoices i where i.tenant_id = v_ta and i.invoice_number in ('WAGE-Q58', 'INV-Q58');
  insert into public.super_batches (tenant_id, payroll_run_id, total_amount) values (v_ta, v_run, 360);
  insert into public.payroll_payment_batches (tenant_id, batch_reference, total_amount) values (v_ta, 'Q58-BATCH', 2400);
  insert into public.qfr_reports (tenant_id, quarter_label, period_start, period_end) values (v_ta, 'Q58 Q2', '2026-10-01', '2026-12-31');
  set local session_replication_role = origin;

  -- ---- R: who reads the run and the copies of its totals, through the API ---------------------------------------
  foreach v_who in array array[v_adm, v_mgr, v_plat, v_view, v_wrk, v_mgrb, v_aud, v_wmb] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated', 'aal', 'aal2')::text, true);
    perform set_config('role', 'authenticated', true);
    select concat_ws('|',
      (select count(*) || ':' || coalesce(sum(r.total_gross), 0)::int from public.payroll_runs r where r.id = v_run),
      (select count(*) from public.invoices i where i.tenant_id = v_ta and i.source_type like 'payroll%'),
      (select count(*) from public.invoices i where i.tenant_id = v_ta and i.invoice_number = 'INV-Q58'),
      (select count(*) from public.super_batches b where b.tenant_id = v_ta),
      (select count(*) from public.payroll_payment_batches b where b.tenant_id = v_ta),
      (select count(*) from public.qfr_reports q where q.tenant_id = v_ta),
      (select count(*) from public.payments y where y.tenant_id = v_ta and y.amount = 2400),
      (select count(*) from public.payments y where y.tenant_id = v_ta and y.amount = 99)) into v_txt;
    perform set_config('role', 'postgres', true);
    perform set_config('request.jwt.claims', '', true);
    -- Q38 scoped invoices to office staff and office readers: viewers and the assigned auditor still read the
    -- ordinary invoice; workers (A's, and the one with a manager role in B) read none. payments are as Q58 left them.
    v_want := case when v_who in (v_adm, v_mgr, v_plat) then '1:3000|3|1|1|1|1|1|1'
                   when v_who = v_mgrb then '0:0|0|0|0|0|0|0|0'
                   when v_who in (v_view, v_aud) then '0:0|0|1|0|0|0|0|1'
                   else '0:0|0|0|0|0|0|0|1' end;
    if v_txt is distinct from v_want then
      fails := fails || coalesce(format('[R1 %s reads run:gross|payroll bills|other invoice|super batch|payment batch|QFR|payroll bill payment|other payment as %s, wanted %s] ',
        case v_who when v_adm then 'A''s company admin' when v_mgr then 'A''s manager' when v_plat then 'the platform admin'
                   when v_view then 'A''s viewer' when v_wrk then 'A''s worker' when v_mgrb then 'B''s manager'
                   when v_aud then 'the auditor assigned to A' else 'A''s worker with a manager role in B' end, v_txt, v_want),
        '[pay_run_totals_scope_regression.sql:94 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- W: the worker's own pay ----------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_wrk, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform set_config('role', 'authenticated', true);
  select concat_ws('|',
    (select string_agg(pe.gross_pay::int::text, ',') from public.payroll_entries pe where pe.payroll_run_id = v_run),
    (select string_agg(concat_ws(':', p.period_start, p.period_end, p.gross_pay::int, p.net_pay::int, p.run_status), ',') from public.get_my_payslips() p))
    into v_txt;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  if v_txt is distinct from '1000|2026-11-30:2026-12-13:1000:800:approved' then
    fails := fails || coalesce(format('[W1 the worker''s own entry and payslip: %s] ', v_txt), '[pay_run_totals_scope_regression.sql:108 failure (message had a NULL part)]');
  end if;

  -- W2: the dashboard's invoice figures leave the payroll bills out for anyone but the owner and managers
  foreach v_who in array array[v_adm, v_view, v_wrk] loop
    perform set_config('request.jwt.claims', json_build_object('sub', v_who, 'role', 'authenticated', 'aal', 'aal2')::text, true);
    perform set_config('role', 'authenticated', true);
    select coalesce(sum(x.value::text::numeric), 0)::int::text into v_txt
      from json_each(public.dashboard_stats(v_ta) -> 'invoices_by_status') x;
    perform set_config('role', 'postgres', true);
    perform set_config('request.jwt.claims', '', true);
    v_want := case when v_who = v_adm then '3459' else '99' end;
    if v_txt is distinct from v_want then
      fails := fails || coalesce(format('[W2 the dashboard''s invoices by status for %s add up to %s, wanted %s] ',
        case v_who when v_adm then 'A''s company admin' when v_view then 'A''s viewer' else 'A''s worker' end, v_txt, v_want),
        '[pay_run_totals_scope_regression.sql:123 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- G: the rules ---------------------------------------------------------------------------------------------
  select string_agg(p.tablename, ',' order by p.tablename) into v_txt
    from pg_policies p
   where p.schemaname = 'public' and p.policyname like '%_owner_manager_read' and p.permissive = 'RESTRICTIVE' and p.cmd = 'SELECT'
     and p.roles = '{authenticated}' and p.qual like '%( SELECT can_read_payroll_totals() AS can_read_payroll_totals)%';
  if v_txt is distinct from 'invoices,payments,payroll_payment_batches,payroll_runs,qfr_reports,super_batches' then
    fails := fails || coalesce(format('[G1 the tables with the owner-and-managers read rule: %s] ', v_txt), '[pay_run_totals_scope_regression.sql:133 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.can_read_payroll_totals()', 'execute') then
    fails := fails || coalesce('[G2 anon may call can_read_payroll_totals] ', '[pay_run_totals_scope_regression.sql:136 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'PAY RUN TOTALS SCOPE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'pay run totals scope regression: all checks passed';
end $$;

rollback;
