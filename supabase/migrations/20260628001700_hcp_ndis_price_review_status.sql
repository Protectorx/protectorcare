-- ─────────────────────────────────────────────────────────────────────
-- Extend the pending_review pattern to price tables
-- ─────────────────────────────────────────────────────────────────────
-- HCP prices are set by each provider; NDIS prices come from NDIA's
-- published catalogue. Both need an admin-approval gate before claims
-- start pricing against them, so an AI-extracted row never silently
-- bills a customer at the wrong rate.
-- ─────────────────────────────────────────────────────────────────────

ALTER TABLE public.hcp_price_guide
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'active'
  CHECK (review_status IN ('pending_review','active','dismissed')),
  ADD COLUMN IF NOT EXISTS source text,
  ADD COLUMN IF NOT EXISTS source_document_path text,
  ADD COLUMN IF NOT EXISTS extraction_confidence numeric;

ALTER TABLE public.ndis_price_guide
  ADD COLUMN IF NOT EXISTS review_status text NOT NULL DEFAULT 'active'
  CHECK (review_status IN ('pending_review','active','dismissed')),
  ADD COLUMN IF NOT EXISTS source text,
  ADD COLUMN IF NOT EXISTS source_document_path text;

COMMENT ON COLUMN public.hcp_price_guide.review_status IS
  'pending_review = AI-extracted, awaiting admin approval. active = approved (or manually entered). dismissed = rejected.';

CREATE INDEX IF NOT EXISTS idx_hcp_prices_pending_review
  ON public.hcp_price_guide (tenant_id, created_at DESC)
  WHERE review_status = 'pending_review';

CREATE INDEX IF NOT EXISTS idx_ndis_prices_pending_review
  ON public.ndis_price_guide (tenant_id, created_at DESC)
  WHERE review_status = 'pending_review';

CREATE OR REPLACE FUNCTION public.approve_pending_hcp_prices(_ids uuid[])
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
  _updated int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'auth_required' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND role IN ('company_admin','platform_admin')
  ) THEN
    RAISE EXCEPTION 'admin_role_required' USING ERRCODE='42501';
  END IF;
  IF _caller_tenant IS NULL THEN RAISE EXCEPTION 'no_tenant' USING ERRCODE='42501'; END IF;

  UPDATE public.hcp_price_guide
  SET review_status = 'active', updated_at = now()
  WHERE id = ANY(_ids)
    AND tenant_id = _caller_tenant
    AND review_status = 'pending_review';
  GET DIAGNOSTICS _updated = ROW_COUNT;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  SELECT _caller_tenant, auth.uid(), 'hcp_prices_approved', 'hcp_price_guide', id,
         jsonb_build_object('review_status', 'active')
  FROM public.hcp_price_guide WHERE id = ANY(_ids) AND tenant_id = _caller_tenant;

  RETURN _updated;
END;
$$;
GRANT EXECUTE ON FUNCTION public.approve_pending_hcp_prices(uuid[]) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.approve_pending_hcp_prices(uuid[]) FROM anon, PUBLIC;

CREATE OR REPLACE FUNCTION public.reject_pending_hcp_prices(_ids uuid[], _notes text)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_catalog
AS $$
DECLARE
  _caller_tenant uuid := public.get_user_tenant_id(auth.uid());
  _updated int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'auth_required' USING ERRCODE='42501'; END IF;
  IF _notes IS NULL OR length(trim(_notes)) < 3 THEN
    RAISE EXCEPTION 'rejection_notes_required' USING ERRCODE='22000';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.user_roles
    WHERE user_id = auth.uid() AND role IN ('company_admin','platform_admin')
  ) THEN
    RAISE EXCEPTION 'admin_role_required' USING ERRCODE='42501';
  END IF;
  IF _caller_tenant IS NULL THEN RAISE EXCEPTION 'no_tenant' USING ERRCODE='42501'; END IF;

  UPDATE public.hcp_price_guide
  SET review_status = 'dismissed', is_active = false, updated_at = now()
  WHERE id = ANY(_ids)
    AND tenant_id = _caller_tenant
    AND review_status = 'pending_review';
  GET DIAGNOSTICS _updated = ROW_COUNT;

  INSERT INTO public.agent_memory (
    tenant_id, agent_id, memory_type, content, category, confidence
  )
  SELECT _caller_tenant, a.id, 'outcome',
         jsonb_build_object('flow','hcp_price_extraction','admin_action','rejected','notes', _notes, 'count', _updated),
         'extraction_quality', 0.1
  FROM public.agents a
  WHERE a.tenant_id = _caller_tenant AND a.type = 'buyer' AND a.status='active'
  LIMIT 1;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  SELECT _caller_tenant, auth.uid(), 'hcp_prices_rejected', 'hcp_price_guide', id,
         jsonb_build_object('review_status', 'dismissed', 'notes', _notes)
  FROM public.hcp_price_guide WHERE id = ANY(_ids) AND tenant_id = _caller_tenant;

  RETURN _updated;
END;
$$;
GRANT EXECUTE ON FUNCTION public.reject_pending_hcp_prices(uuid[], text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.reject_pending_hcp_prices(uuid[], text) FROM anon, PUBLIC;
