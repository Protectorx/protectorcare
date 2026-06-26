-- ─────────────────────────────────────────────────────────────────────
-- AI-extraction review queue: adds review_status to care_plans + children
-- ─────────────────────────────────────────────────────────────────────
-- Foundation for the "AI drafts, admin approves, agent learns from
-- outcome" pattern documented in docs/AI_AUTOMATION_PLAN.md.
--
-- Distinct from the existing `status` columns, which represent
-- LIFECYCLE (draft/active/archived). review_status represents the
-- HUMAN-REVIEW GATE: AI writes pending_review, admin flips to active
-- or dismissed. Approved rows then emit a downstream event so the
-- next agent in the chain (buyer-agent on care_plan_created, billing
-- on shift completed) picks up.
--
-- We use a CHECK constraint instead of a Postgres enum so the
-- vocabulary can grow without an ALTER TYPE round-trip.
-- ─────────────────────────────────────────────────────────────────────

ALTER TABLE public.care_plans
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'active'
  CHECK (review_status IN ('pending_review','active','dismissed'));

ALTER TABLE public.care_plan_goals
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'active'
  CHECK (review_status IN ('pending_review','active','dismissed'));

ALTER TABLE public.care_plan_supports
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'active'
  CHECK (review_status IN ('pending_review','active','dismissed'));

ALTER TABLE public.funding_buckets
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'active'
  CHECK (review_status IN ('pending_review','active','dismissed'));

COMMENT ON COLUMN public.care_plans.review_status IS
  'pending_review = AI-extracted, awaiting admin approval. active = approved (or pre-AI legacy). dismissed = admin rejected.';

CREATE INDEX IF NOT EXISTS idx_care_plans_pending_review
  ON public.care_plans (tenant_id, created_at DESC)
  WHERE review_status = 'pending_review';
CREATE INDEX IF NOT EXISTS idx_care_plan_goals_pending_review
  ON public.care_plan_goals (tenant_id, care_plan_id)
  WHERE review_status = 'pending_review';
CREATE INDEX IF NOT EXISTS idx_care_plan_supports_pending_review
  ON public.care_plan_supports (tenant_id, care_plan_id)
  WHERE review_status = 'pending_review';
CREATE INDEX IF NOT EXISTS idx_funding_buckets_pending_review
  ON public.funding_buckets (tenant_id, care_plan_id)
  WHERE review_status = 'pending_review';

-- ─── Approve RPC ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.approve_pending_care_plan(_care_plan_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  _tenant_id     uuid;
  _client_id     uuid;
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
  _has_role      bool;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'auth required' USING ERRCODE = '42501';
  END IF;

  SELECT tenant_id, client_id INTO _tenant_id, _client_id
  FROM public.care_plans WHERE id = _care_plan_id;
  IF _tenant_id IS NULL THEN
    RAISE EXCEPTION 'care_plan_not_found' USING ERRCODE = '02000';
  END IF;
  IF _tenant_id IS DISTINCT FROM _caller_tenant THEN
    RAISE EXCEPTION 'cross_tenant_denied' USING ERRCODE = '42501';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND role IN ('company_admin','platform_admin')
  ) INTO _has_role;
  IF NOT _has_role THEN
    RAISE EXCEPTION 'admin_role_required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.care_plans          SET review_status = 'active' WHERE id = _care_plan_id AND review_status = 'pending_review';
  UPDATE public.care_plan_goals     SET review_status = 'active' WHERE care_plan_id = _care_plan_id AND review_status = 'pending_review';
  UPDATE public.care_plan_supports  SET review_status = 'active' WHERE care_plan_id = _care_plan_id AND review_status = 'pending_review';
  UPDATE public.funding_buckets     SET review_status = 'active' WHERE care_plan_id = _care_plan_id AND review_status = 'pending_review';

  INSERT INTO public.system_events (tenant_id, event_name, payload, source_module)
  VALUES (
    _tenant_id,
    'care_plan_created',
    jsonb_build_object(
      'care_plan_id', _care_plan_id,
      'client_id',    _client_id,
      'approved_by',  auth.uid(),
      'approved_at',  now()
    ),
    'approve_pending_care_plan'
  );

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (
    _tenant_id, auth.uid(),
    'care_plan_approved', 'care_plan', _care_plan_id,
    jsonb_build_object('review_status', 'active')
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.approve_pending_care_plan(uuid) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.approve_pending_care_plan(uuid) FROM anon, PUBLIC;

-- ─── Reject RPC ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.reject_pending_care_plan(_care_plan_id uuid, _notes text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  _tenant_id     uuid;
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
  _has_role      bool;
  _extracted     jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'auth required' USING ERRCODE = '42501';
  END IF;
  IF _notes IS NULL OR length(trim(_notes)) < 3 THEN
    RAISE EXCEPTION 'rejection_notes_required' USING ERRCODE = '22000';
  END IF;

  SELECT tenant_id, ai_extracted_data INTO _tenant_id, _extracted
  FROM public.care_plans WHERE id = _care_plan_id;
  IF _tenant_id IS NULL THEN
    RAISE EXCEPTION 'care_plan_not_found' USING ERRCODE = '02000';
  END IF;
  IF _tenant_id IS DISTINCT FROM _caller_tenant THEN
    RAISE EXCEPTION 'cross_tenant_denied' USING ERRCODE = '42501';
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND role IN ('company_admin','platform_admin')
  ) INTO _has_role;
  IF NOT _has_role THEN
    RAISE EXCEPTION 'admin_role_required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.care_plans          SET review_status = 'dismissed' WHERE id = _care_plan_id AND review_status = 'pending_review';
  UPDATE public.care_plan_goals     SET review_status = 'dismissed' WHERE care_plan_id = _care_plan_id AND review_status = 'pending_review';
  UPDATE public.care_plan_supports  SET review_status = 'dismissed' WHERE care_plan_id = _care_plan_id AND review_status = 'pending_review';
  UPDATE public.funding_buckets     SET review_status = 'dismissed' WHERE care_plan_id = _care_plan_id AND review_status = 'pending_review';

  INSERT INTO public.agent_memory (
    tenant_id, agent_id, memory_type, content, category, confidence
  )
  SELECT
    _tenant_id,
    a.id,
    'outcome',
    jsonb_build_object(
      'flow',           'care_plan_extraction',
      'admin_action',   'rejected',
      'admin_notes',    _notes,
      'extracted_keys', (SELECT jsonb_agg(k) FROM jsonb_object_keys(COALESCE(_extracted, '{}'::jsonb)) k)
    ),
    'extraction_quality',
    0.1
  FROM public.agents a
  WHERE a.tenant_id = _tenant_id AND a.type = 'buyer' AND a.status = 'active'
  LIMIT 1;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (
    _tenant_id, auth.uid(),
    'care_plan_rejected', 'care_plan', _care_plan_id,
    jsonb_build_object('review_status', 'dismissed', 'notes', _notes)
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.reject_pending_care_plan(uuid, text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.reject_pending_care_plan(uuid, text) FROM anon, PUBLIC;
