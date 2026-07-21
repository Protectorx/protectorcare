-- Subcontractor access model, Phase 1 (part 1/…): standalone disengagement + close the PM-invoice leak.
--
-- Requirement: when a participant stops working with a subcontractor (provider / PM / SC), that
-- subcontractor must lose ALL visibility of the participant and their details. Today the participant
-- reads (get_entity_participants / _detail / _budget, ndis_provider_portal_data) are already gated on
-- an ACTIVE engagement/allocation, so ending the link cuts those off automatically. The two things
-- missing: (a) a standalone "end engagement" that doesn't require picking a replacement and is callable
-- by the participant themselves or umbrella staff; (b) the PM invoice-review read/decision path is gated
-- on membership only, not current engagement — an ex-PM keeps seeing a departed participant's reviews.

-- ── 1. Standalone disengagement (participant- or umbrella-staff-initiated) ──────────────────────────
-- Ends BOTH engagement models for one (participant, subcontractor-entity) pair: the PM/SC
-- participant_engagement, and — if the entity is a delivery provider — the ndis provider_allocation.
CREATE OR REPLACE FUNCTION public.disengage_subcontractor(_participant_id uuid, _entity_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_client public.clients;
  v_provider_id uuid;
  v_ended text[] := ARRAY[]::text[];
  v_is_participant boolean;
  v_is_staff boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;

  SELECT * INTO v_client FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
  IF v_client.id IS NULL THEN RAISE EXCEPTION 'participant_not_found'; END IF;

  SELECT provider_id INTO v_provider_id FROM public.business_entities WHERE id = _entity_id;
  -- (v_provider_id may be NULL for a PM/SC entity; that's fine.)

  -- Authorised = the participant themselves, or umbrella staff in the participant's tenant.
  v_is_participant := (v_client.user_id = v_uid);
  v_is_staff := (public.get_user_tenant_id(v_uid) = v_client.tenant_id
    AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role)
         OR public.has_role(v_uid,'platform_admin'::app_role)));
  IF NOT (v_is_participant OR v_is_staff) THEN RAISE EXCEPTION 'not_authorised'; END IF;

  -- Model B — PM/SC engagement.
  UPDATE public.participant_engagements
     SET status = 'ended', ended_at = now()
   WHERE participant_id = _participant_id AND entity_id = _entity_id AND status = 'active';
  IF FOUND THEN v_ended := array_append(v_ended, 'engagement'); END IF;

  -- Model A — provider allocation (only if this entity is a delivery provider).
  IF v_provider_id IS NOT NULL THEN
    UPDATE ndis.provider_allocations
       SET status = 'ended', ended_at = now()
     WHERE participant_id = _participant_id AND provider_id = v_provider_id AND status = 'active';
    IF FOUND THEN v_ended := array_append(v_ended, 'allocation'); END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_client.tenant_id, v_uid, 'subcontractor_disengaged', 'clients',
    jsonb_build_object('participant_id', _participant_id, 'entity_id', _entity_id,
                       'ended', v_ended, 'by_participant', v_is_participant));

  RETURN jsonb_build_object('ended', v_ended);
END; $$;
REVOKE ALL ON FUNCTION public.disengage_subcontractor(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.disengage_subcontractor(uuid, uuid) TO authenticated;

-- ── 2. Close the PM invoice-review leak — gate on CURRENT engagement, not just membership ───────────
-- A PM whose participant_engagement has ended must no longer see or act on that participant's reviews.
DROP POLICY IF EXISTS pmr_member_read ON public.pm_invoice_reviews;
CREATE POLICY pmr_member_read ON public.pm_invoice_reviews FOR SELECT
USING (
  EXISTS (SELECT 1 FROM public.business_entity_members m
          WHERE m.entity_id = pm_invoice_reviews.entity_id AND m.user_id = auth.uid() AND m.active)
  AND EXISTS (SELECT 1 FROM public.participant_engagements pe
              WHERE pe.entity_id = pm_invoice_reviews.entity_id
                AND pe.participant_id = pm_invoice_reviews.participant_id
                AND pe.status = 'active')
);

CREATE OR REPLACE FUNCTION public.record_pm_invoice_decision(_invoice_id uuid, _decision text, _reasoning text DEFAULT NULL::text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_uid uuid := auth.uid(); v_rev public.pm_invoice_reviews; v_is_member boolean; v_is_staff boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _decision NOT IN ('approved','rejected','queried','pending') THEN RAISE EXCEPTION 'invalid decision'; END IF;
  PERFORM public.ensure_pm_invoice_review(_invoice_id);
  SELECT * INTO v_rev FROM public.pm_invoice_reviews WHERE invoice_id = _invoice_id;
  IF v_rev.id IS NULL THEN RAISE EXCEPTION 'no PM review for this invoice'; END IF;

  -- Member acts only while the participant engagement is still ACTIVE (disengagement cuts this off).
  v_is_member := EXISTS (SELECT 1 FROM public.business_entity_members m
                         WHERE m.entity_id = v_rev.entity_id AND m.user_id = v_uid AND m.active)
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
END; $$;
