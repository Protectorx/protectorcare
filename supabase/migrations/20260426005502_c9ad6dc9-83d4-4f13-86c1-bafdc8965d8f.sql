
ALTER TABLE public.referrals ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.care_plans ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.care_plan_goals ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.care_plan_supports ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.funding_buckets ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.budget_ledger ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.client_intake_progress ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.client_documents ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.client_consents ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.client_contacts ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.client_attendance ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.shift_completion_steps ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.payroll_runs ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.payroll_entries ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.proda_claim_queue ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;
ALTER TABLE public.invoice_line_items ADD COLUMN IF NOT EXISTS is_demo_data boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_referrals_is_demo_data ON public.referrals (is_demo_data) WHERE is_demo_data = true;
CREATE INDEX IF NOT EXISTS idx_care_plans_is_demo_data ON public.care_plans (is_demo_data) WHERE is_demo_data = true;
CREATE INDEX IF NOT EXISTS idx_funding_buckets_is_demo_data ON public.funding_buckets (is_demo_data) WHERE is_demo_data = true;
CREATE INDEX IF NOT EXISTS idx_budget_ledger_is_demo_data ON public.budget_ledger (is_demo_data) WHERE is_demo_data = true;
CREATE INDEX IF NOT EXISTS idx_client_intake_progress_is_demo_data ON public.client_intake_progress (is_demo_data) WHERE is_demo_data = true;
CREATE INDEX IF NOT EXISTS idx_payroll_runs_is_demo_data ON public.payroll_runs (is_demo_data) WHERE is_demo_data = true;
CREATE INDEX IF NOT EXISTS idx_invoice_line_items_is_demo_data ON public.invoice_line_items (is_demo_data) WHERE is_demo_data = true;
