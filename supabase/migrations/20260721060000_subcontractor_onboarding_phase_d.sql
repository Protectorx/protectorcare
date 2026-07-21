-- Subcontractor onboarding — PHASE D (delegated worker management). Approved subcontractors manage
-- their own team in-portal, invite-only, no PRTCAS approval. Provider workers are employees linked to
-- the provider's ndis.providers row; PM/SC workers are scoped business_entity_members.

-- ── On approval, a provider entity gets a real ndis.providers row (for allocations/remittance) ──────
CREATE OR REPLACE FUNCTION public.record_onboarding_review(_entity_id uuid, _decision text, _notes text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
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

  -- Provider → ensure a linked ndis.providers row (subcontractor) so its workers + allocations attach.
  IF _decision = 'approve' AND v_type = 'provider' THEN
    IF v_pid IS NULL THEN
      INSERT INTO ndis.providers (entity_name, abn, supplier_type, kind, status)
      VALUES (v_name, v_abn, 'organisation', 'subcontractor', 'active') RETURNING id INTO v_pid;
      UPDATE public.business_entities SET provider_id = v_pid WHERE id = _entity_id;
    ELSE
      UPDATE ndis.providers SET status = 'active', updated_at = now() WHERE id = v_pid;
    END IF;
  END IF;

  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
  SELECT v_tenant, m.user_id,
    CASE _decision WHEN 'approve' THEN 'Application approved' WHEN 'request_changes' THEN 'Changes requested' ELSE 'Application declined' END,
    CASE _decision
      WHEN 'approve' THEN 'Your ProtectorCare application is approved — you can now operate under the umbrella and add your team.'
      WHEN 'request_changes' THEN COALESCE(_notes, 'Please review and update your application.')
      ELSE COALESCE(_notes, 'Your application was declined.') END,
    'onboarding_review', '/entity'
  FROM public.business_entity_members m WHERE m.entity_id = _entity_id AND m.active;
END; $$;
REVOKE ALL ON FUNCTION public.record_onboarding_review(uuid, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_onboarding_review(uuid, text, text) TO authenticated;

-- ── The caller's team (across entities they own) ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_my_team()
RETURNS TABLE (worker_kind text, ref_id uuid, entity_id uuid, entity_type text, name text, email text, role text, active boolean, onboarding text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT 'member', m2.id, b.id, b.entity_type, COALESCE(p.full_name,'—'), u.email, m2.role, m2.active, NULL::text
  FROM public.business_entity_members o
  JOIN public.business_entities b ON b.id = o.entity_id AND b.entity_type IN ('plan_management','support_coordination')
  JOIN public.business_entity_members m2 ON m2.entity_id = o.entity_id
  JOIN auth.users u ON u.id = m2.user_id
  LEFT JOIN public.profiles p ON p.id = m2.user_id
  WHERE o.user_id = auth.uid() AND o.active AND o.role IN ('owner','admin')
  UNION ALL
  SELECT 'employee', e.id, b.id, b.entity_type, e.full_name, e.email, COALESCE(NULLIF(e.department,''),'Support worker'), e.is_active, e.onboarding_status::text
  FROM public.business_entity_members o
  JOIN public.business_entities b ON b.id = o.entity_id AND b.entity_type = 'provider' AND b.provider_id IS NOT NULL
  JOIN public.employees e ON e.provider_id = b.provider_id AND e.deleted_at IS NULL
  WHERE o.user_id = auth.uid() AND o.active AND o.role IN ('owner','admin');
$$;
REVOKE ALL ON FUNCTION public.get_my_team() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_my_team() TO authenticated;

-- ── Owner deactivates / reactivates a worker ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_my_worker_active(_worker_kind text, _ref_id uuid, _active boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_ok boolean;
BEGIN
  IF _worker_kind = 'member' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.business_entity_members target
      JOIN public.business_entity_members o ON o.entity_id = target.entity_id AND o.user_id = auth.uid() AND o.active AND o.role IN ('owner','admin')
      WHERE target.id = _ref_id AND target.role NOT IN ('owner')) INTO v_ok;
    IF NOT v_ok THEN RAISE EXCEPTION 'not authorised'; END IF;
    UPDATE public.business_entity_members SET active = _active WHERE id = _ref_id;
  ELSIF _worker_kind = 'employee' THEN
    SELECT EXISTS (
      SELECT 1 FROM public.employees e
      JOIN public.business_entities b ON b.provider_id = e.provider_id
      JOIN public.business_entity_members o ON o.entity_id = b.id AND o.user_id = auth.uid() AND o.active AND o.role IN ('owner','admin')
      WHERE e.id = _ref_id) INTO v_ok;
    IF NOT v_ok THEN RAISE EXCEPTION 'not authorised'; END IF;
    UPDATE public.employees SET is_active = _active WHERE id = _ref_id;
  ELSE RAISE EXCEPTION 'invalid worker kind'; END IF;
END; $$;
REVOKE ALL ON FUNCTION public.set_my_worker_active(text, uuid, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_my_worker_active(text, uuid, boolean) TO authenticated;