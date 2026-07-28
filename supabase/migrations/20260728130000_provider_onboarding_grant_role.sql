-- Provider onboarding fix (backend half). The entry + routing halves are code (register-business-entity
-- now accepts 'provider'; JoinPortal opens the registration dialog). This closes the last downstream
-- gap: on APPROVE of a provider entity, link the entity's owner(s) into ndis.provider_users so the
-- grant_provider_role AFTER-INSERT trigger grants them the `provider` role — otherwise the /provider-portal
-- subcontractor dashboard never resolves. Idempotent; only adds the INSERT to the existing provider branch.

CREATE OR REPLACE FUNCTION public.record_onboarding_review(_entity_id uuid, _decision text, _notes text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_type text; v_pid uuid; v_name text; v_abn text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _decision NOT IN ('approve','request_changes','reject') THEN RAISE EXCEPTION 'invalid decision'; END IF;
  SELECT tenant_id, entity_type, provider_id, legal_name, abn INTO v_tenant, v_type, v_pid, v_name, v_abn
    FROM public.business_entities WHERE id = _entity_id;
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
  IF _decision = 'approve' AND v_type = 'provider' THEN
    IF v_pid IS NULL THEN
      INSERT INTO ndis.providers (entity_name, abn, supplier_type, kind, status)
      VALUES (v_name, v_abn, 'organisation', 'subcontractor', 'active') RETURNING id INTO v_pid;
      UPDATE public.business_entities SET provider_id = v_pid WHERE id = _entity_id;
    ELSE
      UPDATE ndis.providers SET status = 'active', updated_at = now() WHERE id = v_pid;
    END IF;
    -- Grant the provider role to the entity's owner(s) via the ndis.provider_users insert trigger.
    INSERT INTO ndis.provider_users (user_id, provider_id, role)
    SELECT m.user_id, v_pid, 'owner'
    FROM public.business_entity_members m
    WHERE m.entity_id = _entity_id AND m.active AND m.role IN ('owner','admin')
      AND NOT EXISTS (SELECT 1 FROM ndis.provider_users pu WHERE pu.user_id = m.user_id AND pu.provider_id = v_pid);
  END IF;
  IF _decision = 'approve' THEN
    PERFORM public.provision_subcontractor_workspace(_entity_id);
  END IF;
  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
  SELECT v_tenant, m.user_id,
    CASE _decision WHEN 'approve' THEN 'Application approved' WHEN 'request_changes' THEN 'Changes requested' ELSE 'Application declined' END,
    CASE _decision
      WHEN 'approve' THEN 'Your ProtectorCare application is approved — your business workspace is ready. Sign in to manage your team, finances and operations.'
      WHEN 'request_changes' THEN COALESCE(_notes, 'Please review and update your application.')
      ELSE COALESCE(_notes, 'Your application was declined.') END,
    'onboarding_review', CASE _decision WHEN 'approve' THEN '/dashboard' ELSE '/entity' END
  FROM public.business_entity_members m WHERE m.entity_id = _entity_id AND m.active;
END; $function$;
