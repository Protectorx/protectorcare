-- SCHADS award cutover — activate a tenant's award rates. Atomic, staff-only, and only once every
-- active worker's classification is confirmed. Effect: the tenant's dormant award rows go active, its
-- invented legacy rows are retired (is_active=false + superseded_at, KEPT for the "what was paid" trail),
-- and from then on the resolver (which now receives stream from the confirmed mapping) resolves award
-- rates and the payroll guard unblocks this tenant.

CREATE OR REPLACE FUNCTION public.cutover_tenant_to_award(p_tenant uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_unconfirmed int; v_award int; v_legacy int;
BEGIN
  IF NOT (public.is_tenant_staff(v_uid) AND p_tenant = public.get_user_tenant_id(v_uid)) THEN
    RAISE EXCEPTION 'only tenant staff may cut this organisation over to award rates';
  END IF;

  -- Precondition: every active worker has a CONFIRMED classification.
  SELECT count(*) INTO v_unconfirmed
    FROM public.employees e
   WHERE e.tenant_id = p_tenant AND e.is_active = true
     AND NOT EXISTS (SELECT 1 FROM public.schads_worker_mapping m
                      WHERE m.employee_id = e.id AND m.status = 'confirmed');
  IF v_unconfirmed > 0 THEN
    RAISE EXCEPTION '% active worker(s) have no confirmed classification — confirm all before cutover', v_unconfirmed;
  END IF;

  -- Belt-and-suspenders: every confirmed mapping must resolve to an award rate.
  IF EXISTS (
    SELECT 1 FROM public.schads_worker_mapping m
     WHERE m.tenant_id = p_tenant AND m.status = 'confirmed'
       AND NOT EXISTS (SELECT 1 FROM public.schads_pay_rates r
         WHERE r.tenant_id = p_tenant AND r.source = 'award_default'
           AND r.stream = m.stream AND r.employment_type = m.employment_type
           AND r.classification_level = m.classification_level AND r.pay_point = m.pay_point)
  ) THEN
    RAISE EXCEPTION 'a confirmed classification has no matching award rate — re-check before cutover';
  END IF;

  -- Activate the award set; retire the invented legacy rows (kept, not deleted).
  UPDATE public.schads_pay_rates SET is_active = true, updated_at = now()
   WHERE tenant_id = p_tenant AND source = 'award_default' AND is_active = false;
  GET DIAGNOSTICS v_award = ROW_COUNT;

  UPDATE public.schads_pay_rates SET is_active = false, superseded_at = now(), updated_at = now()
   WHERE tenant_id = p_tenant AND source = 'legacy' AND is_active = true;
  GET DIAGNOSTICS v_legacy = ROW_COUNT;

  IF v_award = 0 THEN
    RAISE EXCEPTION 'no dormant award rates to activate for this organisation — is it already cut over?';
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (p_tenant, v_uid, 'schads_award_cutover', 'tenant', p_tenant,
            jsonb_build_object('award_activated', v_award, 'legacy_retired', v_legacy));
  RETURN jsonb_build_object('award_activated', v_award, 'legacy_retired', v_legacy);
END; $$;
REVOKE ALL ON FUNCTION public.cutover_tenant_to_award(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.cutover_tenant_to_award(uuid) TO authenticated;
