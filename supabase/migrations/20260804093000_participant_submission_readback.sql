-- Portal persona audit LOW — the participant portal was SUBMIT-ONLY.
--
-- A participant can lodge a reimbursement claim (/reimbursement) and a plan-review/reassessment
-- request (/request-plan-review), and both are linked to their client record by submit-form. But
-- /client had no way to see any of it afterwards: no list, no status, no confirmation the upload
-- even arrived. The provider side got get_participant_submissions() on 2026-08-02; the participant —
-- the person whose money and plan it is — got nothing. They had to phone the provider to ask "did
-- you get my receipt?".
--
-- This is the self-scoped mirror of get_participant_submissions(). It takes NO client_id: the
-- subject is resolved from clients.user_id = auth.uid(), so there is no parameter to tamper with
-- and no IDOR surface. Same payload shape as the staff RPC so the UI reads the same fields.
--
-- Deliberately NOT included: a download link. intake-uploads is a private bucket with staff-only
-- signed-URL reads, and minting a participant-facing signed URL needs an edge function that
-- re-verifies ownership. The participant uploaded the file, so they hold the original; what they
-- lacked was visibility of STATUS. doc_name + scan_status give them that honestly ("received",
-- "still being scanned", "couldn't be scanned") without widening storage access.
create or replace function public.get_my_participant_submissions()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
DECLARE v_client_id uuid; v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;

  -- The caller's OWN participant record. Not a parameter — nothing to tamper with.
  SELECT id INTO v_client_id
  FROM public.clients
  WHERE user_id = auth.uid() AND deleted_at IS NULL
  LIMIT 1;

  IF v_client_id IS NULL THEN RETURN '[]'::jsonb; END IF;

  SELECT COALESCE(jsonb_agg(x ORDER BY created_at DESC), '[]'::jsonb) INTO v_result FROM (
    SELECT r.created_at,
      jsonb_build_object('kind','reimbursement','id',r.id,'status',r.status,
        'amount_cents',r.claimable_amount_cents,'created_at',r.created_at,
        'doc_name',NULL,
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u
                       WHERE u.bucket='intake-uploads' AND u.path=r.evidence_ref)) AS x
    FROM public.reimbursements r WHERE r.participant_id = v_client_id
    UNION ALL
    SELECT fs.created_at,
      jsonb_build_object('kind','plan_review','id',fs.id,'status',fs.status,
        'amount_cents',NULL,'created_at',fs.created_at,
        'doc_name',fs.payload->>'claim_file_name',
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u
                       WHERE u.bucket='intake-uploads' AND u.path=fs.payload->>'claim_file')) AS x
    FROM public.form_submissions fs
    WHERE fs.form_type='plan_review' AND fs.participant_id = v_client_id
  ) sub;

  RETURN v_result;
END;
$$;

comment on function public.get_my_participant_submissions() is
  'Participant self-service read-back of their own reimbursement claims and plan-review requests (status + upload scan state). Subject resolved from clients.user_id = auth.uid() — takes no client_id, so there is no IDOR surface. Storage paths are deliberately NOT returned.';

-- Authenticated participants only. Never anon: this is JWT-scoped, not token-scoped, so it must
-- stay off the anon SECURITY DEFINER surface the CI gate polices.
revoke all on function public.get_my_participant_submissions() from public;
revoke all on function public.get_my_participant_submissions() from anon;
grant execute on function public.get_my_participant_submissions() to authenticated;
