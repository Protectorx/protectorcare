-- #3: SCHADS payslip proof + worker-portal payslips + AI verification.
--   verify_payroll_schads(_run_id): manager+ only. For each payroll entry in the run,
--     compares actual gross_pay against the SCHADS-correct sum of shift_pay over the run
--     period. Records a schads_underpayment fault (dedup per run+worker) for any underpaid
--     subcontractor — feeding the two-strike remittance hold. Returns a per-worker table.
--   worker_mobile_get_payslips(_session_token): worker-mobile token surface (anon key),
--     session-validated, returns the worker's own payslips.

CREATE OR REPLACE FUNCTION public.verify_payroll_schads(_run_id uuid)
 RETURNS TABLE(employee_id uuid, employee_name text, expected numeric, actual numeric, shortfall numeric, compliant boolean, is_subcontractor boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_run record; r record; v_expected numeric; v_provider uuid; v_name text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF NOT (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  SELECT * INTO v_run FROM public.payroll_runs WHERE id = _run_id;
  IF v_run.id IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF NOT public.has_role(v_uid,'platform_admin'::app_role) AND v_run.tenant_id <> public.get_user_tenant_id(v_uid) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  FOR r IN SELECT pe.employee_id AS eid, pe.gross_pay AS gp FROM public.payroll_entries pe WHERE pe.payroll_run_id = _run_id LOOP
    SELECT COALESCE(SUM(sp.pay_amount),0) INTO v_expected
      FROM public.shift_pay sp JOIN public.client_shifts cs ON cs.id = sp.shift_id
      WHERE sp.employee_id = r.eid AND cs.shift_date BETWEEN v_run.period_start AND v_run.period_end;
    SELECT e.provider_id, e.full_name INTO v_provider, v_name FROM public.employees e WHERE e.id = r.eid;

    employee_id := r.eid;
    employee_name := v_name;
    expected := round(v_expected,2);
    actual := round(COALESCE(r.gp,0),2);
    shortfall := round(GREATEST(0, v_expected - COALESCE(r.gp,0)),2);
    compliant := COALESCE(r.gp,0) >= v_expected - 0.50;
    is_subcontractor := v_provider IS NOT NULL;

    IF NOT compliant AND v_provider IS NOT NULL AND v_expected > 0 THEN
      INSERT INTO public.contractor_compliance_faults (tenant_id, provider_id, fault_type, detail, employee_id)
      SELECT v_run.tenant_id, v_provider, 'schads_underpayment',
             'Run '||v_run.run_number||': paid '||round(COALESCE(r.gp,0),2)||' vs SCHADS min '||round(v_expected,2), r.eid
      WHERE NOT EXISTS (
        SELECT 1 FROM public.contractor_compliance_faults f
        WHERE f.provider_id = v_provider AND f.fault_type='schads_underpayment' AND f.resolved_at IS NULL
          AND f.employee_id = r.eid AND f.detail LIKE 'Run '||v_run.run_number||'%');
    END IF;
    RETURN NEXT;
  END LOOP;
END; $function$;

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
  SELECT p.id, p.period_start, p.period_end, p.gross_salary, p.deductions, p.net_salary, p.status::text, p.paid_at
  FROM public.payslips p
  WHERE p.tenant_id = _session.tenant_id AND p.employee_id = _session.employee_id
  ORDER BY p.period_end DESC LIMIT 24;
END; $function$;

-- verify_payroll_schads: manager+ only (never anon).
REVOKE ALL ON FUNCTION public.verify_payroll_schads(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.verify_payroll_schads(uuid) TO authenticated;

-- worker_mobile_get_payslips: worker-mobile token surface — called with the anon key,
-- secured by the custom session token (in ANON_ALLOWLIST of the CI definer gate).
REVOKE ALL ON FUNCTION public.worker_mobile_get_payslips(text) FROM public;
GRANT EXECUTE ON FUNCTION public.worker_mobile_get_payslips(text) TO anon, authenticated;
