-- Surface a participant's own claims + reassessment applications to their provider, per-individual
-- (operator directive 2026-08-02). Reimbursement claims live in public.reimbursements; plan-review
-- reassessments live in public.form_submissions(form_type='plan_review'). Both carry participant_id
-- (set by submit-form when a logged-in participant submits, or on an NDIS-number match). This RPC joins
-- the AV quarantine status so the provider only ever opens a CLEARED document (scan_status='clean').
CREATE OR REPLACE FUNCTION public.get_participant_submissions(_client_id uuid)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE v_tenant uuid; v_result jsonb;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _client_id;
  IF v_tenant IS NULL THEN RETURN '[]'::jsonb; END IF;
  -- Provider staff of the participant's tenant (or PRTCAS platform_admin) may view.
  IF NOT ( public.has_role(auth.uid(),'platform_admin'::app_role)
        OR ( public.get_user_tenant_id(auth.uid()) = v_tenant
             AND ( public.has_role(auth.uid(),'manager'::app_role)
                OR public.has_role(auth.uid(),'company_admin'::app_role) ) ) ) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;

  SELECT COALESCE(jsonb_agg(x ORDER BY created_at DESC), '[]'::jsonb) INTO v_result FROM (
    SELECT r.created_at,
      jsonb_build_object('kind','reimbursement','id',r.id,'status',r.status,
        'amount_cents',r.claimable_amount_cents,'created_at',r.created_at,
        'doc_path',r.evidence_ref, 'doc_name',NULL,
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u WHERE u.bucket='intake-uploads' AND u.path=r.evidence_ref),
        'submitted_by',COALESCE(r.submitted_by_name,r.submitted_by_email)) AS x
    FROM public.reimbursements r WHERE r.participant_id = _client_id
    UNION ALL
    SELECT fs.created_at,
      jsonb_build_object('kind','plan_review','id',fs.id,'status',fs.status,
        'amount_cents',NULL,'created_at',fs.created_at,
        'doc_path',fs.payload->>'claim_file', 'doc_name',fs.payload->>'claim_file_name',
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u WHERE u.bucket='intake-uploads' AND u.path=fs.payload->>'claim_file'),
        'submitted_by',fs.submitted_by_email) AS x
    FROM public.form_submissions fs WHERE fs.form_type='plan_review' AND fs.participant_id = _client_id
  ) sub;
  RETURN v_result;
END; $$;
REVOKE ALL ON FUNCTION public.get_participant_submissions(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_participant_submissions(uuid) TO authenticated;
