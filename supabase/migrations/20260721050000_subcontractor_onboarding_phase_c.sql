-- Subcontractor onboarding — PHASE C (PRTCAS review side). Staff read the submitted entities +
-- documents via RLS and view uploads via signed URLs (Phase A/B policies); the only new seam is the
-- decision, which transitions onboarding_status (managers can't via the admin-only write policy) and
-- notifies the subcontractor.

CREATE OR REPLACE FUNCTION public.record_onboarding_review(_entity_id uuid, _decision text, _notes text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _decision NOT IN ('approve','request_changes','reject') THEN RAISE EXCEPTION 'invalid decision'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.business_entities WHERE id = _entity_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'entity not found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) = v_tenant
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  IF _decision IN ('request_changes','reject') AND COALESCE(length(btrim(_notes)),0) < 5 THEN
    RAISE EXCEPTION 'a note is required when requesting changes or rejecting';
  END IF;

  UPDATE public.business_entities SET
    onboarding_status = CASE _decision WHEN 'approve' THEN 'active' WHEN 'request_changes' THEN 'changes_requested' ELSE 'rejected' END,
    status            = CASE _decision WHEN 'approve' THEN 'active' WHEN 'reject' THEN 'suspended' ELSE status END,
    review_notes = _notes, reviewed_by = v_uid, reviewed_at = now(), updated_at = now()
  WHERE id = _entity_id;

  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
  SELECT v_tenant, m.user_id,
    CASE _decision WHEN 'approve' THEN 'Application approved' WHEN 'request_changes' THEN 'Changes requested' ELSE 'Application declined' END,
    CASE _decision
      WHEN 'approve' THEN 'Your ProtectorCare application is approved — you can now operate under the umbrella.'
      WHEN 'request_changes' THEN COALESCE(_notes, 'Please review and update your application.')
      ELSE COALESCE(_notes, 'Your application was declined.') END,
    'onboarding_review', '/entity'
  FROM public.business_entity_members m WHERE m.entity_id = _entity_id AND m.active;
END; $$;
REVOKE ALL ON FUNCTION public.record_onboarding_review(uuid, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_onboarding_review(uuid, text, text) TO authenticated;
