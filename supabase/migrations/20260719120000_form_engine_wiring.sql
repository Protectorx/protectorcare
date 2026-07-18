-- P1 form-engine wiring: designate the canonical PRTCAS platform tenant for public
-- marketing-site submissions, link reimbursement financial records back to their intake
-- submission, and add a manager-gated status-transition RPC (append-only event trail).
-- Public submission itself goes through the service-role `submit-form` edge function
-- (no anon INSERT), consistent with 20260718190000_ndis_form_engine_tables.

BEGIN;

-- ── Canonical PRTCAS platform tenant (one row only) ──────────────────────────
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS is_platform boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS tenants_one_platform_uidx ON public.tenants (is_platform) WHERE is_platform;

-- Designate the earliest-created PRTCAS tenant (idempotent; no-op if one is already
-- flagged; no generated ID hardcoded).
UPDATE public.tenants SET is_platform = true
WHERE id = (
  SELECT id FROM public.tenants
  WHERE name = 'Protector & Care Advocacy Services'
  ORDER BY created_at ASC
  LIMIT 1
)
AND NOT EXISTS (SELECT 1 FROM public.tenants WHERE is_platform = true);

-- ── Reimbursement ← intake submission linkage + public submitter contact ─────
-- Public reimbursement requests have no participant_id yet; keep the submitter's
-- contact on the financial record and a pointer back to the intake submission.
ALTER TABLE public.reimbursements ADD COLUMN IF NOT EXISTS submission_id uuid
  REFERENCES public.form_submissions(id) ON DELETE SET NULL;
ALTER TABLE public.reimbursements ADD COLUMN IF NOT EXISTS submitted_by_email text;
ALTER TABLE public.reimbursements ADD COLUMN IF NOT EXISTS submitted_by_name text;

-- ── Inbox query index ────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS form_submissions_tenant_status_idx
  ON public.form_submissions (tenant_id, status, submitted_at DESC);

-- ── Staff status transition (manager+; append-only event trail) ──────────────
-- The intake tables have no UPDATE policy by design; staff advance a submission's
-- lifecycle through this SECURITY DEFINER RPC only. Reimbursement approvals keep the
-- linked financial record in step. platform_admin is cross-tenant; others tenant-bound.
CREATE OR REPLACE FUNCTION public.form_submission_transition(
  _submission_id uuid, _new_status text, _note text DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid       uuid := auth.uid();
  v_tenant    uuid;
  v_form_type public.form_type;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF NOT (public.has_role(v_uid,'manager'::app_role)
       OR public.has_role(v_uid,'company_admin'::app_role)
       OR public.has_role(v_uid,'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _new_status NOT IN
     ('received','in_review','approved','queued_for_payment','paid','rejected','closed') THEN
    RAISE EXCEPTION 'invalid status';
  END IF;

  SELECT tenant_id, form_type INTO v_tenant, v_form_type
  FROM public.form_submissions WHERE id = _submission_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'not found'; END IF;

  IF NOT public.has_role(v_uid,'platform_admin'::app_role)
     AND v_tenant <> public.get_user_tenant_id(v_uid) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  UPDATE public.form_submissions
     SET status = _new_status, updated_at = now()
   WHERE id = _submission_id;

  IF v_form_type = 'reimbursement' THEN
    UPDATE public.reimbursements
       SET status = _new_status, updated_at = now()
     WHERE submission_id = _submission_id;
  END IF;

  INSERT INTO public.submission_events (tenant_id, submission_id, event_type, actor, detail)
  VALUES (v_tenant, _submission_id, 'status_changed', v_uid::text,
          jsonb_build_object('to', _new_status, 'note', _note));
END $$;

REVOKE ALL ON FUNCTION public.form_submission_transition(uuid, text, text) FROM public;
REVOKE ALL ON FUNCTION public.form_submission_transition(uuid, text, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.form_submission_transition(uuid, text, text) TO authenticated;

COMMIT;
