-- SC recommendation create path (portal + staff), AI reasoning-quality learning hook, and scoped
-- budget breakdown for the entity portal.
--
-- sc_recommendations RLS is staff-only, so SC partner members (tenant-less) cannot INSERT directly.
-- create_sc_recommendation() is the definer seam that lets an engaged SC member OR tenant staff
-- create one — the enforce_sc_three_option_rule trigger still applies (>=3 distinct providers,
-- disclosure if any affiliated, reasoning >=40 chars) and set_sc_recommendation_entity stamps the
-- engaged SC entity.

-- AI reasoning-quality assessment, persisted by the score-sc-reasoning edge function.
ALTER TABLE public.sc_recommendations ADD COLUMN IF NOT EXISTS ai_quality_score numeric;
ALTER TABLE public.sc_recommendations ADD COLUMN IF NOT EXISTS ai_quality_verdict text;   -- specific | generic | templated
ALTER TABLE public.sc_recommendations ADD COLUMN IF NOT EXISTS ai_quality_notes text;
ALTER TABLE public.sc_recommendations ADD COLUMN IF NOT EXISTS ai_scored_at timestamptz;

-- Provider options picker — affiliation-labelled so the SC (and the disclosure guard) can see which
-- options are related parties. Available to any authenticated user (staff or partner member).
CREATE OR REPLACE FUNCTION public.list_selectable_providers()
RETURNS TABLE (provider_id uuid, entity_name text, affiliated boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT p.id, p.entity_name, public.is_provider_affiliated(p.id)
  FROM ndis.providers p
  WHERE p.entity_name IS NOT NULL
  ORDER BY p.entity_name;
$$;
REVOKE ALL ON FUNCTION public.list_selectable_providers() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_selectable_providers() TO authenticated;

-- Create a recommendation. Authorised for tenant staff OR the active SC member engaged with the
-- participant. Trigger enforces the fairness rules; returns the new id (or raises the trigger error).
CREATE OR REPLACE FUNCTION public.create_sc_recommendation(
  _participant_id uuid, _service_type text, _service_category text,
  _options jsonb, _options_reasoning text, _excluded_options_note text DEFAULT NULL,
  _disclosure_shown boolean DEFAULT false
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_is_staff boolean; v_is_member boolean; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _participant_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'participant not found'; END IF;

  v_is_staff := (public.get_user_tenant_id(v_uid) = v_tenant
    AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)));
  v_is_member := EXISTS (
    SELECT 1 FROM public.business_entity_members m
    JOIN public.participant_engagements pe ON pe.entity_id = m.entity_id
    WHERE m.user_id = v_uid AND m.active AND pe.participant_id = _participant_id
      AND pe.service_kind = 'sc' AND pe.status = 'active');
  IF NOT (v_is_staff OR v_is_member) THEN RAISE EXCEPTION 'not authorised for this participant'; END IF;

  INSERT INTO public.sc_recommendations (
    tenant_id, coordinator_id, participant_id, service_type, service_category,
    options, options_reasoning, excluded_options_note, disclosure_shown, disclosure_shown_at)
  VALUES (
    v_tenant, v_uid, _participant_id, _service_type, _service_category,
    _options, _options_reasoning, _excluded_options_note, _disclosure_shown,
    CASE WHEN _disclosure_shown THEN now() ELSE NULL END)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.create_sc_recommendation(uuid,text,text,jsonb,text,text,boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_sc_recommendation(uuid,text,text,jsonb,text,text,boolean) TO authenticated;

-- Learning-loop verdict capture with the recommendation's tenant (works for tenant-less partners,
-- who cannot use record_ai_extraction_feedback because it derives tenant from auth.uid()).
-- 'approved' = the SC acted on the AI critique (revised); 'rejected' = the SC overrode it (the
-- reasoning text becomes a correction example future scoring prompts learn NOT to flag).
CREATE OR REPLACE FUNCTION public.record_sc_reasoning_feedback(_recommendation_id uuid, _action text, _notes text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_coordinator uuid; v_entity uuid; v_ok boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _action NOT IN ('approved','rejected','auto_approved','corrected') THEN RAISE EXCEPTION 'invalid action'; END IF;
  SELECT tenant_id, coordinator_id, entity_id INTO v_tenant, v_coordinator, v_entity
  FROM public.sc_recommendations WHERE id = _recommendation_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'recommendation not found'; END IF;

  v_ok := (v_uid = v_coordinator)
    OR (public.get_user_tenant_id(v_uid) = v_tenant
        AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)))
    OR EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = v_entity AND m.user_id = v_uid AND m.active);
  IF NOT v_ok THEN RAISE EXCEPTION 'not authorised'; END IF;

  INSERT INTO public.ai_extraction_feedback (tenant_id, flow, action, notes, care_plan_id, created_by)
  VALUES (v_tenant, 'sc_reasoning_quality', _action, _notes, _recommendation_id, v_uid);
END; $$;
REVOKE ALL ON FUNCTION public.record_sc_reasoning_feedback(uuid,text,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_sc_reasoning_feedback(uuid,text,text) TO authenticated;

-- Scoped budget breakdown for the entity portal — per-category allocated / spent / committed /
-- remaining for a participant engaged with an entity the caller is an active member of.
CREATE OR REPLACE FUNCTION public.get_entity_participant_budget(_participant_id uuid)
RETURNS TABLE (category_name text, category_code text, allocated numeric, spent numeric, committed numeric, remaining numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT b.category_name, b.category_code,
         b.allocated_amount, COALESCE(b.spent_amount,0), COALESCE(b.committed_amount,0),
         b.allocated_amount - COALESCE(b.spent_amount,0) - COALESCE(b.committed_amount,0)
  FROM public.funding_buckets b
  WHERE b.client_id = _participant_id AND COALESCE(b.is_active, true)
    AND EXISTS (
      SELECT 1 FROM public.business_entity_members m
      JOIN public.participant_engagements pe ON pe.entity_id = m.entity_id AND pe.status = 'active'
      WHERE m.user_id = auth.uid() AND m.active AND pe.participant_id = _participant_id)
  ORDER BY b.category_name;
$$;
REVOKE ALL ON FUNCTION public.get_entity_participant_budget(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_entity_participant_budget(uuid) TO authenticated;
