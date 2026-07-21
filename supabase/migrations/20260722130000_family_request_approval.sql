-- Subcontractor access model, Phase 1b: family portal requests are approved by the engaged
-- subcontractor (their ONLY approval power), and family visibility follows engagement.
--
-- Today family-verify AUTO-ISSUES access on a knowledge-based match (no review). For NDIS/aged-care
-- participants (who have provider/PM/SC subcontractors) this changes to: the request lands PENDING
-- (is_active=false, so claim_family_access won't grant access) and the subcontractor engaged to that
-- participant approves it. Umbrella staff keep an owner override. Childcare (guardian model, no
-- subcontractors) is unchanged — it stays auto-issued. Existing family rows default to 'approved' so
-- there is no regression for already-granted access.

ALTER TABLE public.family_portal_users
  ADD COLUMN IF NOT EXISTS approval_status text NOT NULL DEFAULT 'approved',
  ADD COLUMN IF NOT EXISTS approved_by uuid,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz;

-- Approve/deny a pending family request. Authorised = a member of an entity ACTIVELY engaged to the
-- participant (PM/SC engagement or provider allocation), a provider user with an active allocation, or
-- umbrella staff (owner override). Approving flips is_active so claim_family_access starts granting.
CREATE OR REPLACE FUNCTION public.approve_family_request(_request_id uuid, _approve boolean, _note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); r public.family_portal_users; v_ok boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.family_portal_users WHERE id = _request_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'request_not_found'; END IF;
  IF r.client_id IS NULL THEN RAISE EXCEPTION 'not_a_participant_request'; END IF;

  v_ok :=
    EXISTS (SELECT 1 FROM public.business_entity_members m
            JOIN public.business_entities b ON b.id = m.entity_id
            WHERE m.user_id = v_uid AND m.active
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
END; $$;
REVOKE ALL ON FUNCTION public.approve_family_request(uuid, boolean, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.approve_family_request(uuid, boolean, text) TO authenticated;

-- Pending family requests for participants the caller is ACTIVELY engaged to (subcontractor portal).
-- Scoped on active engagement, so disengagement removes the request from view automatically.
CREATE OR REPLACE FUNCTION public.get_entity_family_requests()
RETURNS TABLE(id uuid, client_id uuid, participant_name text, family_name text, relationship text, requested_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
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
              WHERE m.user_id=v_uid AND m.active
                AND ( EXISTS (SELECT 1 FROM public.participant_engagements pe WHERE pe.entity_id=b.id AND pe.participant_id=f.client_id AND pe.status='active')
                   OR (b.provider_id IS NOT NULL AND EXISTS (SELECT 1 FROM ndis.provider_allocations a WHERE a.provider_id=b.provider_id AND a.participant_id=f.client_id AND a.status='active')) ))
      OR EXISTS (SELECT 1 FROM ndis.provider_users pu JOIN ndis.provider_allocations a ON a.provider_id=pu.provider_id
                 WHERE pu.user_id=v_uid AND a.participant_id=f.client_id AND a.status='active')
    );
END; $$;
REVOKE ALL ON FUNCTION public.get_entity_family_requests() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_entity_family_requests() TO authenticated;
