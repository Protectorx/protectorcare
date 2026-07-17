-- Phase 0.5 (NEW tables) — form-engine intake pipeline + reimbursements.
-- The genuinely-new tables the website plan needs (form_submissions/attachments/events,
-- feedback_submissions, reimbursements). Public schema, tenant-scoped, P0-compliant:
-- ENABLE + FORCE RLS, default-deny, no USING(true), append-only events via trigger.
--
-- Public (anonymous) submission goes through a service-role EDGE FUNCTION that resolves
-- the PRTCAS tenant (the codebase-consistent pattern — family-verify/demo already do
-- this), NOT an anon INSERT policy. So there is deliberately NO anon/authenticated
-- INSERT policy here; staff read within their tenant.
--
-- The `ndis`-schema `providers`/allocation entity (provider portal) is a separate
-- build and is NOT in this migration.

BEGIN;

-- ── Enums ────────────────────────────────────────────────────────────────────
DO $$ BEGIN CREATE TYPE public.form_type AS ENUM (
  'enquiry','reimbursement','provider_invoice','provider_registration','feedback',
  'privacy_complaint','incident','plan_review','whistleblower');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.feedback_submission_type AS ENUM
  ('compliment','feedback','complaint');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.feedback_involvement AS ENUM
  ('participant','family_or_carer','provider','worker','member_of_public','other');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN CREATE TYPE public.attachment_scan_status AS ENUM
  ('pending','clean','infected','error');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ── form_submissions ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.form_submissions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL,
  form_type        public.form_type NOT NULL,
  participant_id   uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  submitted_by_email text,
  payload          jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'received',
  idempotency_key  text,
  ip               inet,
  user_agent       text,
  submitted_at     timestamptz NOT NULL DEFAULT now(),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid
);
CREATE UNIQUE INDEX IF NOT EXISTS form_submissions_idempotency_uidx
  ON public.form_submissions (idempotency_key) WHERE idempotency_key IS NOT NULL;
ALTER TABLE public.form_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.form_submissions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS form_submissions_staff_read ON public.form_submissions;
CREATE POLICY form_submissions_staff_read ON public.form_submissions
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
         AND (public.has_role(auth.uid(),'manager'::app_role)
           OR public.has_role(auth.uid(),'company_admin'::app_role)
           OR public.has_role(auth.uid(),'platform_admin'::app_role)));

-- ── form_attachments ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.form_attachments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  submission_id uuid NOT NULL REFERENCES public.form_submissions(id) ON DELETE CASCADE,
  storage_path  text NOT NULL,
  mime_type     text,
  size_bytes    bigint,
  scan_status   public.attachment_scan_status NOT NULL DEFAULT 'pending',
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.form_attachments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.form_attachments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS form_attachments_staff_read ON public.form_attachments;
CREATE POLICY form_attachments_staff_read ON public.form_attachments
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
         AND (public.has_role(auth.uid(),'manager'::app_role)
           OR public.has_role(auth.uid(),'company_admin'::app_role)
           OR public.has_role(auth.uid(),'platform_admin'::app_role)));

-- ── submission_events (APPEND-ONLY) ──────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.submission_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  submission_id uuid NOT NULL REFERENCES public.form_submissions(id) ON DELETE CASCADE,
  event_type    text NOT NULL,
  actor         text,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE public.submission_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.submission_events FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS submission_events_staff_read ON public.submission_events;
CREATE POLICY submission_events_staff_read ON public.submission_events
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
         AND (public.has_role(auth.uid(),'manager'::app_role)
           OR public.has_role(auth.uid(),'company_admin'::app_role)
           OR public.has_role(auth.uid(),'platform_admin'::app_role)));
-- Immutability: no UPDATE/DELETE policy + reuse the generic immutability trigger.
DROP TRIGGER IF EXISTS submission_events_no_mutate ON public.submission_events;
CREATE TRIGGER submission_events_no_mutate
  BEFORE UPDATE OR DELETE ON public.submission_events
  FOR EACH ROW EXECUTE FUNCTION public.usign_audit_immutable();

-- ── feedback_submissions (confidential gated in RLS, not the UI) ─────────────
CREATE TABLE IF NOT EXISTS public.feedback_submissions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  submission_type public.feedback_submission_type NOT NULL,
  name            text,
  email           text,
  phone           text,
  involvement     public.feedback_involvement,
  is_confidential boolean NOT NULL DEFAULT false,
  body            text NOT NULL,
  status          text NOT NULL DEFAULT 'received',
  resolved_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.feedback_submissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feedback_submissions FORCE ROW LEVEL SECURITY;
-- Confidential rows are visible only to company/platform admins; other staff see
-- non-confidential rows only. Gating lives in RLS, per the plan.
-- NOTE: the Phase-1 auth model adds a dedicated `compliance_officer` role — when that
-- enum value lands, add it to this policy.
DROP POLICY IF EXISTS feedback_submissions_read ON public.feedback_submissions;
CREATE POLICY feedback_submissions_read ON public.feedback_submissions
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      is_confidential = false
      OR public.has_role(auth.uid(),'company_admin'::app_role)
      OR public.has_role(auth.uid(),'platform_admin'::app_role)
    )
  );

-- ── reimbursements (integer cents — new money path) ──────────────────────────
CREATE TABLE IF NOT EXISTS public.reimbursements (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL,
  participant_id       uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  plan_id              uuid REFERENCES public.care_plans(id) ON DELETE SET NULL,
  claimable_amount_cents bigint NOT NULL CHECK (claimable_amount_cents >= 0),
  receipt_number       text,
  payment_date         date,
  support_category     public.ndis_support_category,
  reason               text,
  status               text NOT NULL DEFAULT 'submitted',
  evidence_ref         text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid
);
ALTER TABLE public.reimbursements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reimbursements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS reimbursements_staff_read ON public.reimbursements;
CREATE POLICY reimbursements_staff_read ON public.reimbursements
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
         AND (public.has_role(auth.uid(),'manager'::app_role)
           OR public.has_role(auth.uid(),'company_admin'::app_role)
           OR public.has_role(auth.uid(),'platform_admin'::app_role)));

COMMIT;
