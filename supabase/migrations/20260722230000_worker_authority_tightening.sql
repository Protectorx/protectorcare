-- Worker-authority refinement. Provider field workers become first-class business_entity members (in
-- invite-entity-worker), unifying them with PM/SC workers. To keep that safe, the sensitive
-- member-gated AUTHORITIES are restricted to owner/admin members: approving family portal requests
-- (a privacy/access decision) and PM invoice decisions (a financial decision). Workers (any role) still
-- SEE their engaged participants and log care delivery — they just don't hold those business decisions.
-- Provider owners keep family approval via provider_users (owner-scoped) + umbrella staff override.

CREATE OR REPLACE FUNCTION public.approve_family_request(_request_id uuid, _approve boolean, _note text DEFAULT NULL::text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $function$
DECLARE v_uid uuid := auth.uid(); r public.family_portal_users; v_ok boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.family_portal_users WHERE id = _request_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'request_not_found'; END IF;
  IF r.client_id IS NULL THEN RAISE EXCEPTION 'not_a_participant_request'; END IF;

  v_ok :=
    EXISTS (SELECT 1 FROM public.business_entity_members m
            JOIN public.business_entities b ON b.id = m.entity_id
            WHERE m.user_id = v_uid AND m.active AND m.role IN ('owner','admin')
              AND ( EXISTS (SELECT 1 FROM public.participant_engagements pe
                            WHERE pe.entity_id = b.id AND pe.participant_id = r.client_id AND pe.status='active')
                 OR (b.provider_id IS NOT NULL AND EXISTS (SELECT 1 FROM ndis.provider_allocations a
                            WHERE a.provider_id = b.provider_id AND a.participant_id = r.client_id AND a.status='active')) ))
    OR EXISTS (SELECT 1 FROM ndis.provider_users pu
               JOIN ndis.provider_allocations a ON a.provider_id = pu.provider_id
               WHERE pu.user_id = v_uid AND a.participant_id = r.client_id AND a.status='active')
    OR (public.get_user_tenant_id(v_uid) = r.tenant_id
        AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)));

  IF NOT v_ok THEN RAISE EXCEPTION 'not_authorised'; END IF;

  IF _approve THEN
    UPDATE public.family_portal_users
      SET approval_status='approved', is_active=true, approved_by=v_uid, approved_at=now(), revoked_at=NULL, updated_at=now()
      WHERE id=_request_id;
  ELSE
    UPDATE public.family_portal_users
      SET approval_status='denied', is_active=false, approved_by=v_uid, approved_at=now(), revoked_at=now(), updated_at=now()
      WHERE id=_request_id;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (r.tenant_id, v_uid, CASE WHEN _approve THEN 'family_request_approved' ELSE 'family_request_denied' END,
          'family_portal_users', jsonb_build_object('request_id', _request_id, 'client_id', r.client_id, 'note', _note));

  RETURN jsonb_build_object('approval_status', CASE WHEN _approve THEN 'approved' ELSE 'denied' END);
END; $function$;

CREATE OR REPLACE FUNCTION public.get_entity_family_requests()
RETURNS TABLE(id uuid, client_id uuid, participant_name text, family_name text, relationship text, requested_at timestamp with time zone)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $function$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT f.id, f.client_id, c.name, f.name, f.relationship, f.created_at
  FROM public.family_portal_users f
  JOIN public.clients c ON c.id = f.client_id
  WHERE f.approval_status='pending' AND f.revoked_at IS NULL AND f.client_id IS NOT NULL
    AND (
      EXISTS (SELECT 1 FROM public.business_entity_members m
              JOIN public.business_entities b ON b.id = m.entity_id
              WHERE m.user_id=v_uid AND m.active AND m.role IN ('owner','admin')
                AND ( EXISTS (SELECT 1 FROM public.participant_engagements pe WHERE pe.entity_id=b.id AND pe.participant_id=f.client_id AND pe.status='active')
                   OR (b.provider_id IS NOT NULL AND EXISTS (SELECT 1 FROM ndis.provider_allocations a WHERE a.provider_id=b.provider_id AND a.participant_id=f.client_id AND a.status='active')) ))
      OR EXISTS (SELECT 1 FROM ndis.provider_users pu JOIN ndis.provider_allocations a ON a.provider_id=pu.provider_id
                 WHERE pu.user_id=v_uid AND a.participant_id=f.client_id AND a.status='active')
    );
END; $function$;

CREATE OR REPLACE FUNCTION public.record_pm_invoice_decision(_invoice_id uuid, _decision text, _reasoning text DEFAULT NULL::text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_uid uuid := auth.uid(); v_rev public.pm_invoice_reviews; v_is_member boolean; v_is_staff boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _decision NOT IN ('approved','rejected','queried','pending') THEN RAISE EXCEPTION 'invalid decision'; END IF;
  PERFORM public.ensure_pm_invoice_review(_invoice_id);
  SELECT * INTO v_rev FROM public.pm_invoice_reviews WHERE invoice_id = _invoice_id;
  IF v_rev.id IS NULL THEN RAISE EXCEPTION 'no PM review for this invoice'; END IF;

  v_is_member := EXISTS (SELECT 1 FROM public.business_entity_members m
                         WHERE m.entity_id = v_rev.entity_id AND m.user_id = v_uid AND m.active AND m.role IN ('owner','admin'))
    AND EXISTS (SELECT 1 FROM public.participant_engagements pe
                WHERE pe.entity_id = v_rev.entity_id AND pe.participant_id = v_rev.participant_id
                  AND pe.status = 'active');
  v_is_staff := (public.get_user_tenant_id(v_uid) = v_rev.tenant_id
    AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)));
  IF NOT (v_is_member OR v_is_staff) THEN RAISE EXCEPTION 'not authorised for this invoice'; END IF;

  IF _decision = 'approved' AND v_rev.provider_affiliated AND COALESCE(length(btrim(_reasoning)), 0) < 20 THEN
    RAISE EXCEPTION 'approving an affiliated provider invoice requires a written disclosure (min 20 chars)';
  END IF;

  UPDATE public.pm_invoice_reviews
  SET decision = _decision, reasoning = _reasoning, reviewer_id = v_uid, decided_at = now()
  WHERE id = v_rev.id;
END; $function$;
