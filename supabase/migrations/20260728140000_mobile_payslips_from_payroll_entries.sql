-- Fix: worker_mobile_get_payslips read the legacy `payslips` table, which the SCHADS payroll run
-- (payroll_runs/payroll_entries) never populates — so a worker paid via a real run saw NOTHING in the
-- mobile app. Now it returns finalised payroll-run entries (like the desktop get_my_payslips) UNIONed
-- with any legacy/manual payslips, so both surface. Same RETURNS signature → no frontend change.
CREATE OR REPLACE FUNCTION public.worker_mobile_get_payslips(_session_token text)
 RETURNS TABLE(id uuid, period_start date, period_end date, gross_salary numeric, deductions numeric, net_salary numeric, status text, paid_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _session record;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;
  RETURN QUERY
  SELECT * FROM (
    SELECT pe.id, pr.period_start, pr.period_end,
           pe.gross_pay AS gross_salary,
           (COALESCE(pe.gross_pay,0) - COALESCE(pe.net_pay,0)) AS deductions,
           pe.net_pay AS net_salary,
           pr.status::text AS status,
           pr.approved_at AS paid_at
    FROM public.payroll_entries pe
    JOIN public.payroll_runs pr ON pr.id = pe.payroll_run_id
    WHERE pe.employee_id = _session.employee_id
      AND pr.tenant_id = _session.tenant_id
      AND pr.approved_at IS NOT NULL
    UNION ALL
    SELECT p.id, p.period_start, p.period_end, p.gross_salary, p.deductions, p.net_salary, p.status::text, p.paid_at
    FROM public.payslips p
    WHERE p.tenant_id = _session.tenant_id AND p.employee_id = _session.employee_id
  ) rows
  ORDER BY period_end DESC
  LIMIT 24;
END; $function$;
