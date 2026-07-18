-- AI learning loop for care-plan (and future) extraction. Captures every human verdict on an
-- AI extraction (approved / rejected / auto_approved) + correction notes, so the platform can
-- (1) feed recent corrections back into the next extraction prompt (in-context learning), and
-- (2) measure rolling accuracy and, once a function is proven, auto-approve high-confidence
-- extractions ("reads, learns, then automates"). This is a metrics/feedback ledger, not model
-- weights — improvement is via in-context few-shot + a measured auto-approval gate.
CREATE TABLE IF NOT EXISTS public.ai_extraction_feedback (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  flow          text NOT NULL,            -- e.g. 'care_plan_extraction'
  action        text NOT NULL,            -- approved | rejected | auto_approved | corrected
  confidence    numeric,                  -- the extraction's self-reported confidence at the time
  notes         text,                     -- correction notes (on reject) — the learning signal
  care_plan_id  uuid,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.ai_extraction_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_extraction_feedback FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS aief_staff_read ON public.ai_extraction_feedback;
CREATE POLICY aief_staff_read ON public.ai_extraction_feedback FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS aief_flow_idx ON public.ai_extraction_feedback (tenant_id, flow, created_at DESC);

-- Record a verdict on an AI extraction (tenant-scoped, authenticated).
CREATE OR REPLACE FUNCTION public.record_ai_extraction_feedback(
  _flow text, _action text, _confidence numeric DEFAULT NULL, _notes text DEFAULT NULL, _care_plan_id uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'no tenant'; END IF;
  IF _action NOT IN ('approved','rejected','auto_approved','corrected') THEN
    RAISE EXCEPTION 'invalid action %', _action;
  END IF;
  INSERT INTO public.ai_extraction_feedback (tenant_id, flow, action, confidence, notes, care_plan_id, created_by)
  VALUES (v_tenant, _flow, _action, _confidence, NULLIF(trim(COALESCE(_notes,'')),''), _care_plan_id, v_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;

-- Rolling accuracy + recent corrections for a flow. is_trained gates auto-approval.
CREATE OR REPLACE FUNCTION public.ai_extraction_stats(_flow text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid(); v_tenant uuid;
  v_approved int; v_rejected int; v_auto int; v_total int; v_rate numeric; v_corr text[];
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  SELECT
    count(*) FILTER (WHERE action = 'approved'),
    count(*) FILTER (WHERE action = 'rejected'),
    count(*) FILTER (WHERE action = 'auto_approved')
  INTO v_approved, v_rejected, v_auto
  FROM public.ai_extraction_feedback
  WHERE tenant_id = v_tenant AND flow = _flow;
  v_total := COALESCE(v_approved,0) + COALESCE(v_rejected,0) + COALESCE(v_auto,0);
  v_rate := CASE WHEN v_total > 0
    THEN round((COALESCE(v_approved,0) + COALESCE(v_auto,0))::numeric / v_total, 4) ELSE NULL END;
  SELECT array_agg(notes ORDER BY created_at DESC)
  INTO v_corr
  FROM (
    SELECT notes, created_at FROM public.ai_extraction_feedback
    WHERE tenant_id = v_tenant AND flow = _flow AND action = 'rejected' AND notes IS NOT NULL
    ORDER BY created_at DESC LIMIT 5
  ) s;
  RETURN jsonb_build_object(
    'flow', _flow,
    'samples', v_total,
    'approved', COALESCE(v_approved,0),
    'rejected', COALESCE(v_rejected,0),
    'auto_approved', COALESCE(v_auto,0),
    'approval_rate', v_rate,
    -- proven once >=20 human verdicts and >=90% accepted → high-confidence extractions auto-approve
    'is_trained', (v_total >= 20 AND COALESCE(v_rate,0) >= 0.90),
    'recent_corrections', COALESCE(to_jsonb(v_corr), '[]'::jsonb)
  );
END; $$;

REVOKE ALL ON FUNCTION public.record_ai_extraction_feedback(text,text,numeric,text,uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.ai_extraction_stats(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_ai_extraction_feedback(text,text,numeric,text,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.ai_extraction_stats(text) TO authenticated;
