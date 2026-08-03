-- Capture mark_remittance_paid() in a migration. It exists in the live DB (backs the
-- "Mark paid" buttons in SubcontractorClaims + BillingOps) but was created out-of-band and
-- was only REFERENCED as "(existing)" in 20260722240000_pending_remittances.sql — so a fresh
-- rebuild from migrations would be missing it. This CREATE OR REPLACE is idempotent and
-- reconciles repo↔prod (definition captured verbatim from the live function). Also pins the
-- grants (definer; internal-role only — never anon).

CREATE OR REPLACE FUNCTION public.mark_remittance_paid(_remittance_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_tenant uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF NOT (public.has_role(v_uid,'manager'::app_role)
       OR public.has_role(v_uid,'company_admin'::app_role)
       OR public.has_role(v_uid,'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  SELECT tenant_id INTO v_tenant FROM public.provider_remittances WHERE id = _remittance_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF NOT public.has_role(v_uid,'platform_admin'::app_role)
     AND v_tenant <> public.get_user_tenant_id(v_uid) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.provider_remittances
     SET status = 'paid', updated_at = now()
   WHERE id = _remittance_id;
  RETURN 'paid';
END $function$;
REVOKE ALL ON FUNCTION public.mark_remittance_paid(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.mark_remittance_paid(uuid) TO authenticated;
