
DO $$ BEGIN
  CREATE TYPE public.onboarding_status AS ENUM ('not_started','in_progress','submitted','approved','rejected');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE public.employees
  ADD COLUMN IF NOT EXISTS onboarding_status public.onboarding_status NOT NULL DEFAULT 'not_started',
  ADD COLUMN IF NOT EXISTS onboarding_submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS onboarding_approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS onboarding_approved_by uuid,
  ADD COLUMN IF NOT EXISTS onboarding_rejection_reason text;

CREATE INDEX IF NOT EXISTS idx_employees_onboarding_status
  ON public.employees(tenant_id, onboarding_status)
  WHERE deleted_at IS NULL;
