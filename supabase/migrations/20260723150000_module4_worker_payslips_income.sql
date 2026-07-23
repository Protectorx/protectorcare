-- Module 4 — surface the REAL payslips (payroll_entries for finalised runs) to workers, plus a
-- financial-year income statement. Worker-scoped by my_employee_id(); the legacy `payslips` table
-- is left untouched. A run is "finalised" when approved_at is set.

CREATE OR REPLACE FUNCTION public.get_my_payslips()
RETURNS TABLE(id uuid, period_start date, period_end date, gross_pay numeric, tax_amount numeric,
              super_amount numeric, net_pay numeric, total_hours numeric, run_status text, approved_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_emp uuid := public.my_employee_id();
BEGIN
  IF v_emp IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT pe.id, pr.period_start, pr.period_end, pe.gross_pay, pe.tax_amount, pe.super_amount,
         pe.net_pay, pe.total_hours, pr.status, pr.approved_at
  FROM public.payroll_entries pe JOIN public.payroll_runs pr ON pr.id = pe.payroll_run_id
  WHERE pe.employee_id = v_emp AND pr.approved_at IS NOT NULL
  ORDER BY pr.period_end DESC;
END; $$;
REVOKE ALL ON FUNCTION public.get_my_payslips() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_my_payslips() TO authenticated;

-- FY (Jul–Jun) year-to-date totals from the worker's finalised payroll entries. DISPLAY ONLY —
-- not an ATO STP lodgement / official income statement.
CREATE OR REPLACE FUNCTION public.get_income_statement(_fy_year int)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_emp uuid := public.my_employee_id();
        v_from date := make_date(_fy_year, 7, 1); v_to date := make_date(_fy_year + 1, 6, 30);
        v_gross numeric; v_tax numeric; v_super numeric; v_net numeric; v_runs int;
BEGIN
  IF v_emp IS NULL THEN
    RETURN jsonb_build_object('fy_year',_fy_year,'gross',0,'tax_withheld',0,'super',0,'net',0,'run_count',0);
  END IF;
  SELECT COALESCE(sum(pe.gross_pay),0), COALESCE(sum(pe.tax_amount),0), COALESCE(sum(pe.super_amount),0),
         COALESCE(sum(pe.net_pay),0), count(*)
    INTO v_gross, v_tax, v_super, v_net, v_runs
    FROM public.payroll_entries pe JOIN public.payroll_runs pr ON pr.id = pe.payroll_run_id
   WHERE pe.employee_id = v_emp AND pr.approved_at IS NOT NULL
     AND pr.period_end BETWEEN v_from AND v_to;
  RETURN jsonb_build_object('fy_year',_fy_year,'from',v_from,'to',v_to,
    'gross',round(v_gross,2),'tax_withheld',round(v_tax,2),'super',round(v_super,2),'net',round(v_net,2),'run_count',v_runs);
END; $$;
REVOKE ALL ON FUNCTION public.get_income_statement(int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_income_statement(int) TO authenticated;
