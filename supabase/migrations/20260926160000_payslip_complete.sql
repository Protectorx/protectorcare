-- PAYSLIPS — complete and correct.
--
-- * Employer legal name + ABN on the tenant: a payslip must show the employer's name and ABN
--   (Fair Work Regulations 3.46) and the tenant record had neither.
-- * super_records carry the SG / salary-sacrifice split. A clearing house needs the two as
--   separate contribution types (employer SG vs salary sacrifice), and the total alone loses it.
-- * The income summary reports salary-sacrificed super separately: it is a reportable employer
--   super contribution (RESC) on the worker's income statement, and gross before sacrifice is not
--   the taxable figure.
-- * Web workers can choose extra super too (the mobile app already could).
-- * The mobile payslip list says which rows are pay-run payslips (viewable as a full payslip) and
--   which are manual records.

alter table public.tenants
  add column if not exists legal_name text,
  add column if not exists abn text;
do $$ begin
  alter table public.tenants add constraint tenants_abn_ck check (abn is null or public.is_valid_abn(abn));
exception when duplicate_object then null; end $$;

alter table public.super_records
  add column if not exists sg_amount numeric(12,2),
  add column if not exists salary_sacrifice_amount numeric(12,2) not null default 0;

create or replace function public.get_income_statement(_fy_year integer)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id();
        v_from date := make_date(_fy_year, 7, 1); v_to date := make_date(_fy_year + 1, 6, 30);
        v_gross numeric; v_tax numeric; v_super numeric; v_net numeric; v_runs int; v_sacrifice numeric; v_reimb numeric;
begin
  if v_emp is null then
    return jsonb_build_object('fy_year',_fy_year,'gross',0,'tax_withheld',0,'super',0,'net',0,'run_count',0,
                              'salary_sacrifice',0,'taxable_gross',0,'reimbursements',0);
  end if;
  select coalesce(sum(pe.gross_pay),0), coalesce(sum(pe.tax_amount),0), coalesce(sum(pe.super_amount),0),
         coalesce(sum(pe.net_pay),0), count(*),
         coalesce(sum(nullif(pe.breakdown_json->>'salarySacrificeSuper','')::numeric),0),
         coalesce(sum(nullif(pe.breakdown_json->'reimbursements'->>'km_travel','')::numeric),0)
    into v_gross, v_tax, v_super, v_net, v_runs, v_sacrifice, v_reimb
    from public.payroll_entries pe join public.payroll_runs pr on pr.id = pe.payroll_run_id
   where pe.employee_id = v_emp and pr.approved_at is not null
     and pr.period_end between v_from and v_to;
  return jsonb_build_object('fy_year',_fy_year,'from',v_from,'to',v_to,
    'gross',round(v_gross,2),'tax_withheld',round(v_tax,2),'super',round(v_super,2),'net',round(v_net,2),'run_count',v_runs,
    'salary_sacrifice',round(v_sacrifice,2),'taxable_gross',round(v_gross - v_sacrifice,2),'reimbursements',round(v_reimb,2));
end; $$;

-- The worker field guard stops workers editing their own bank/super/employment fields directly.
-- Extra super is the worker's own election, so it is allowed — but ONLY through
-- set_my_voluntary_super (validated, audit-logged), which marks the transaction; a direct UPDATE
-- of the same columns is still refused.
create or replace function public.employees_worker_field_guard()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id();
        safe text[] := array['phone','email','address','emergency_contact_name','emergency_contact_phone','emergency_contact_relationship','updated_at'];
begin
  if v_emp is null or v_emp <> new.id or public.is_tenant_staff(auth.uid()) then return new; end if;
  if current_setting('app.voluntary_super_rpc', true) = 'on' then
    safe := safe || array['voluntary_super_pct', 'voluntary_super_changed_at'];
  end if;
  if (to_jsonb(old) - safe) is distinct from (to_jsonb(new) - safe) then
    raise exception 'workers can self-edit only contact details; bank, super and employment changes need a manager or a change request';
  end if;
  return new;
end; $$;

-- Web portal: the signed-in worker's own extra-super choice.
create or replace function public.set_my_voluntary_super(_pct integer)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_emp uuid := public.my_employee_id(); v_old integer; v_tenant uuid;
begin
  if v_emp is null then raise exception 'not_a_worker'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if _pct is null or _pct not in (0, 5, 10, 20) then raise exception 'invalid_super_pct'; end if;
  select voluntary_super_pct, tenant_id into v_old, v_tenant from public.employees where id = v_emp for update;
  if v_old is distinct from _pct then
    perform set_config('app.voluntary_super_rpc', 'on', true);
    update public.employees set voluntary_super_pct = _pct, voluntary_super_changed_at = now() where id = v_emp;
    perform set_config('app.voluntary_super_rpc', 'off', true);
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (v_tenant, auth.uid(), 'voluntary_super_changed', 'employee', v_emp,
            jsonb_build_object('pct', v_old), jsonb_build_object('pct', _pct, 'via', 'worker_portal'));
  end if;
  return jsonb_build_object('pct', _pct);
end; $$;
revoke all on function public.set_my_voluntary_super(integer) from public, anon;
grant execute on function public.set_my_voluntary_super(integer) to authenticated;

create or replace function public.get_my_voluntary_super()
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select jsonb_build_object('pct', coalesce(e.voluntary_super_pct, 0), 'changed_at', e.voluntary_super_changed_at, 'fund', e.super_fund_name)
    from public.employees e where e.id = public.my_employee_id();
$$;
revoke all on function public.get_my_voluntary_super() from public, anon;
grant execute on function public.get_my_voluntary_super() to authenticated;

-- Mobile payslip list: say which rows are pay-run payslips (a full payslip can be opened) and which
-- are manual records (figures only). Return type changes, so drop and recreate.
drop function if exists public.worker_mobile_get_payslips(text);
create function public.worker_mobile_get_payslips(_session_token text)
returns table(id uuid, period_start date, period_end date, gross_salary numeric, deductions numeric, net_salary numeric,
              status text, paid_at timestamptz, kind text)
language plpgsql stable security definer set search_path to 'public' as $$
declare _session record;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  return query
  select * from (
    select pe.id, pr.period_start, pr.period_end,
           pe.gross_pay as gross_salary,
           (coalesce(pe.gross_pay,0) - coalesce(pe.net_pay,0)) as deductions,
           pe.net_pay as net_salary,
           pr.status::text as status,
           pr.approved_at as paid_at,
           'entry'::text as kind
      from public.payroll_entries pe
      join public.payroll_runs pr on pr.id = pe.payroll_run_id
     where pe.employee_id = _session.employee_id
       and pr.tenant_id = _session.tenant_id
       and pr.approved_at is not null
    union all
    select p.id, p.period_start, p.period_end, p.gross_salary, p.deductions, p.net_salary, p.status::text, p.paid_at, 'manual'::text
      from public.payslips p
     where p.tenant_id = _session.tenant_id and p.employee_id = _session.employee_id
  ) rows
  order by period_end desc
  limit 24;
end; $$;
revoke all on function public.worker_mobile_get_payslips(text) from public;
grant execute on function public.worker_mobile_get_payslips(text) to anon, authenticated;
