-- Operator loader for the Support at Home classification budgets (the national dollar amounts from
-- health.gov.au). Admin-only; the table itself is service-role-write, so the UI loads through this RPC.
CREATE OR REPLACE FUNCTION public.load_sah_classification_budget(
  _classification int, _effective_from date, _quarterly_budget numeric, _care_management_pct numeric DEFAULT 10)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT (public.has_role(v_uid,'platform_admin'::app_role) OR public.has_role(v_uid,'company_admin'::app_role)) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  IF _classification NOT BETWEEN 1 AND 8 THEN RAISE EXCEPTION 'classification must be 1..8'; END IF;
  IF _quarterly_budget IS NULL OR _quarterly_budget <= 0 THEN RAISE EXCEPTION 'quarterly_budget must be > 0'; END IF;
  INSERT INTO public.sah_classification_budgets (classification, effective_from, quarterly_budget, care_management_pct, source, verified_at, verified_source)
  VALUES (_classification, _effective_from, _quarterly_budget, COALESCE(_care_management_pct,10), 'operator', now(), 'operator-loaded (verify vs health.gov.au)')
  ON CONFLICT (classification, effective_from)
  DO UPDATE SET quarterly_budget = EXCLUDED.quarterly_budget, care_management_pct = EXCLUDED.care_management_pct, verified_at = now();
END;
$function$;
REVOKE ALL ON FUNCTION public.load_sah_classification_budget(int, date, numeric, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.load_sah_classification_budget(int, date, numeric, numeric) TO authenticated;
