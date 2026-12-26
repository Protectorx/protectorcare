-- Q58: a pay run and its organisation-wide totals are read only by the organisation's owner and managers.
--
-- Owner decision (2026-12-26): "yes" to "only the owner and managers see a pay run's organisation-wide totals, and
-- workers see just their own payslips".
--
-- payroll_runs holds each run's total_gross, total_tax, total_net and total_super: the organisation's whole wage
-- bill, PAYG and super for the period. Its only read rule was "Tenant isolation for payroll_runs" (any member of the
-- organisation), with SEC6's module and lapse gates on top, so a support worker or a viewer read every run's totals.
-- The same totals are also copied to:
--   - invoices: approving a run writes its wage, PAYG and super vendor bills (source_type payroll, payroll_tax,
--     payroll_super) with the run's totals;
--   - super_batches and payroll_payment_batches: a run's super and net pay, as batches (total_amount);
--   - qfr_reports: a quarter's labour cost, summed from the runs' total_gross.
-- Each now has a restrictive read rule: company_admin or manager of the row's organisation, or platform_admin. On
-- invoices the rule holds only for the payroll bills; every other invoice reads as before. has_role reads the roles
-- of the login's active organisation (MPW1), and each table's tenant rule keeps rows to that organisation, so an
-- admin or manager elsewhere reads nothing here. Every other rule on these tables (tenant isolation, SEC6's module
-- and access gates, SEC7d's server-only pay-run writes) is unchanged.
--
-- Workers keep their own pay: payroll_entries stays limited to the worker's own rows (worker_self_scope), and the
-- payslip readers (get_my_payslips, get_income_statement, the worker_mobile_get_payslip* family, generate-payslip
-- and the Rust payslip handler) are definer functions or server code that read the run's number, dates and status
-- for the worker's own entry, never another worker's pay or the run's totals.

create or replace function public.can_read_payroll_totals()
returns boolean
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  select public.has_role(auth.uid(), 'company_admin'::public.app_role)
      or public.has_role(auth.uid(), 'manager'::public.app_role)
      or public.has_role(auth.uid(), 'platform_admin'::public.app_role);
$$;
revoke all on function public.can_read_payroll_totals() from public, anon;
grant execute on function public.can_read_payroll_totals() to authenticated, service_role;
comment on function public.can_read_payroll_totals() is
  'Q58 (owner, 2026-12-26): the signed-in login is company_admin or manager of its active organisation, or platform_admin: who reads pay runs and their organisation-wide totals.';

create policy payroll_runs_owner_manager_read on public.payroll_runs
  as restrictive for select to authenticated
  using ((select public.can_read_payroll_totals()));
create policy payroll_bills_owner_manager_read on public.invoices
  as restrictive for select to authenticated
  using (coalesce(source_type, '') not in ('payroll', 'payroll_tax', 'payroll_super')
         or (select public.can_read_payroll_totals()));
create policy super_batches_owner_manager_read on public.super_batches
  as restrictive for select to authenticated
  using ((select public.can_read_payroll_totals()));
create policy payroll_payment_batches_owner_manager_read on public.payroll_payment_batches
  as restrictive for select to authenticated
  using ((select public.can_read_payroll_totals()));
create policy qfr_reports_owner_manager_read on public.qfr_reports
  as restrictive for select to authenticated
  using ((select public.can_read_payroll_totals()));

comment on policy payroll_runs_owner_manager_read on public.payroll_runs is
  'Q58 (owner, 2026-12-26): a pay run and its organisation-wide totals are read only by the organisation''s company_admin and managers, and platform_admin.';
comment on policy payroll_bills_owner_manager_read on public.invoices is
  'Q58: a pay run''s wage, PAYG and super bills carry its totals: read only by the organisation''s company_admin and managers, and platform_admin. Other invoices are unchanged.';
comment on policy super_batches_owner_manager_read on public.super_batches is
  'Q58: a super batch carries a run''s super total: read only by the organisation''s company_admin and managers, and platform_admin.';
comment on policy payroll_payment_batches_owner_manager_read on public.payroll_payment_batches is
  'Q58: a payment batch carries a run''s net pay total: read only by the organisation''s company_admin and managers, and platform_admin.';
comment on policy qfr_reports_owner_manager_read on public.qfr_reports is
  'Q58: a QFR report carries the quarter''s labour cost from the pay runs: read only by the organisation''s company_admin and managers, and platform_admin.';

-- The same bills elsewhere (review round 2): a payment of one shows the bill's amount, and the dashboard's invoice
-- figures (revenue, invoice count, invoices by status) summed them in. A signed-in login that is not the owner or
-- a manager now sees neither: payments of a payroll bill are hidden, and dashboard_stats leaves the payroll bills out
-- (server code with no signed-in login still counts them). dashboard_stats is otherwise as before (latest:
-- 20260427092724 and its successors), redefined whole rather than patched in place.
create or replace function public._payroll_bill_visible(_source_type text)
returns boolean
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(_source_type, '') not in ('payroll', 'payroll_tax', 'payroll_super')
      or auth.uid() is null or public.can_read_payroll_totals();
$$;
revoke all on function public._payroll_bill_visible(text) from public, anon;
grant execute on function public._payroll_bill_visible(text) to authenticated, service_role;

create or replace function public._invoice_is_payroll_bill(_invoice_id uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.invoices i
                  where i.id = _invoice_id and i.source_type in ('payroll', 'payroll_tax', 'payroll_super'));
$$;
revoke all on function public._invoice_is_payroll_bill(uuid) from public, anon;
grant execute on function public._invoice_is_payroll_bill(uuid) to authenticated, service_role;
comment on function public._invoice_is_payroll_bill(uuid) is
  'Q58: whether an invoice is a pay run''s wage, PAYG or super bill (for the payments read rule, which cannot see those bills itself).';

create policy payroll_bill_payments_owner_manager_read on public.payments
  as restrictive for select to authenticated
  using (invoice_id is null or not public._invoice_is_payroll_bill(invoice_id) or (select public.can_read_payroll_totals()));
comment on policy payroll_bill_payments_owner_manager_read on public.payments is
  'Q58: a payment of a pay run''s wage, PAYG or super bill shows its amount: read only by the organisation''s company_admin and managers, and platform_admin.';

CREATE OR REPLACE FUNCTION public.dashboard_stats(_tenant_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result json;
  caller_tenant uuid;
BEGIN
  -- Tenant guard: block cross-tenant probing
  caller_tenant := public.get_user_tenant_id(auth.uid());
  IF caller_tenant IS NULL OR caller_tenant <> _tenant_id THEN
    RETURN '{}'::json;
  END IF;

  SELECT json_build_object(
    'pipeline_value', COALESCE((SELECT SUM(value) FROM crm_deals WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND stage IN ('new','qualified','proposal','negotiation','won')), 0),
    'revenue', COALESCE((SELECT SUM(total) FROM invoices WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND public._payroll_bill_visible(source_type) AND status = 'paid'), 0),
    'order_count', (SELECT COUNT(*) FROM sales_orders WHERE tenant_id = _tenant_id AND deleted_at IS NULL),
    'inventory_value', COALESCE((SELECT SUM(price * stock_qty) FROM products WHERE tenant_id = _tenant_id AND deleted_at IS NULL), 0),
    'project_count', (SELECT COUNT(*) FROM projects WHERE tenant_id = _tenant_id AND deleted_at IS NULL),
    'active_projects', (SELECT COUNT(*) FROM projects WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND status = 'active'),
    'task_count', (SELECT COUNT(*) FROM tasks WHERE tenant_id = _tenant_id),
    'completed_tasks', (SELECT COUNT(*) FROM tasks WHERE tenant_id = _tenant_id AND status = 'done'),
    'employee_count', (SELECT COUNT(*) FROM employees WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND is_active = true),
    'invoice_count', (SELECT COUNT(*) FROM invoices WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND public._payroll_bill_visible(source_type)),
    'overdue_invoices', (SELECT COUNT(*) FROM invoices WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND public._payroll_bill_visible(source_type) AND status = 'overdue'),
    'pipeline_by_stage', COALESCE((SELECT json_object_agg(stage, stage_total) FROM (SELECT stage::text, SUM(value) as stage_total FROM crm_deals WHERE tenant_id = _tenant_id AND deleted_at IS NULL GROUP BY stage) s), '{}'),
    'tasks_by_priority', COALESCE((SELECT json_object_agg(priority, cnt) FROM (SELECT priority::text, COUNT(*) as cnt FROM tasks WHERE tenant_id = _tenant_id GROUP BY priority) t), '{}'),
    'invoices_by_status', COALESCE((SELECT json_object_agg(status, total_amt) FROM (SELECT status::text, SUM(total) as total_amt FROM invoices WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND public._payroll_bill_visible(source_type) GROUP BY status) i), '{}'),
    'categories_by_value', COALESCE((SELECT json_object_agg(cat, val) FROM (SELECT COALESCE(category, 'Uncategorized') as cat, SUM(price * stock_qty) as val FROM products WHERE tenant_id = _tenant_id AND deleted_at IS NULL GROUP BY category ORDER BY SUM(price * stock_qty) DESC LIMIT 5) c), '{}')
  ) INTO result;
  RETURN result;
END;
$function$;
