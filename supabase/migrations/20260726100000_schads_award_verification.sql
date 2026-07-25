-- SCHADS award rates: correct the afternoon-shift loading, stamp source provenance on the reconciled
-- rates, and gate cutover on verification.
--
-- Reconciled 2026-07-26 against the Fair Work MA000100 pay guide G01003146 (effective 01/07/2026,
-- published 24/06/2026): every SACS + home-care (disability & aged) base rate — active AND dormant,
-- across all 37 tenants — matched the pay guide exactly (0 mismatches). The single defect found was
-- the afternoon-shift loading stored as 0.13; the award afternoon-shift loading is 12.5% (0.125).

-- 1. Provenance / verification columns.
ALTER TABLE public.schads_pay_rates
  ADD COLUMN IF NOT EXISTS verified_at    timestamptz,
  ADD COLUMN IF NOT EXISTS verified_source text;

-- 2. Correct the afternoon-shift loading (award = 12.5%) on FT/PT award rows for the reconciled streams.
UPDATE public.schads_pay_rates
   SET evening_loading = 0.125, updated_at = now()
 WHERE source = 'award_default'
   AND employment_type = 'full_time_part_time'
   AND stream IN ('sacs','home_care_disability','home_care_aged')
   AND evening_loading = 0.13;

-- 3. Stamp provenance on the reconciled, verified rates (active + dormant, all tenants).
UPDATE public.schads_pay_rates
   SET verified_at = now(),
       verified_source = 'Fair Work MA000100 pay guide G01003146 — effective 2026-07-01 (reconciled 2026-07-26: 0 mismatches)',
       updated_at = now()
 WHERE source = 'award_default'
   AND stream IN ('sacs','home_care_disability','home_care_aged')
   AND effective_from = '2026-07-01';

-- 4. Cutover verification gate. A tenant cannot cut over to award rates unless EVERY confirmed
--    worker's matching award rate is verified against the source. This protects the streams NOT yet
--    reconciled (crisis_accommodation, family_day_care) and every future annual pay-guide update:
--    new/unverified rates can be loaded but never activated for payroll until verified.
CREATE OR REPLACE FUNCTION public.cutover_tenant_to_award(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_unconfirmed int; v_award int; v_legacy int; v_unverified text;
BEGIN
  IF NOT (public.is_tenant_staff(v_uid) AND p_tenant = public.get_user_tenant_id(v_uid)) THEN
    RAISE EXCEPTION 'only tenant staff may cut this organisation over to award rates';
  END IF;

  SELECT count(*) INTO v_unconfirmed
    FROM public.employees e
   WHERE e.tenant_id = p_tenant AND e.is_active = true
     AND NOT EXISTS (SELECT 1 FROM public.schads_worker_mapping m
                      WHERE m.employee_id = e.id AND m.status = 'confirmed');
  IF v_unconfirmed > 0 THEN
    RAISE EXCEPTION '% active worker(s) have no confirmed classification — confirm all before cutover', v_unconfirmed;
  END IF;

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

  -- Verification gate: every confirmed worker's award rate must be verified against the pay guide.
  SELECT string_agg(DISTINCT m.stream, ', ') INTO v_unverified
    FROM public.schads_worker_mapping m
   WHERE m.tenant_id = p_tenant AND m.status = 'confirmed'
     AND NOT EXISTS (SELECT 1 FROM public.schads_pay_rates r
       WHERE r.tenant_id = p_tenant AND r.source = 'award_default'
         AND r.stream = m.stream AND r.employment_type = m.employment_type
         AND r.classification_level = m.classification_level AND r.pay_point = m.pay_point
         AND r.verified_at IS NOT NULL);
  IF v_unverified IS NOT NULL THEN
    RAISE EXCEPTION 'award rates for stream(s) [%] are not verified against the current Fair Work pay guide — verify before cutover', v_unverified;
  END IF;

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
END; $function$;
