
-- ════════════════════════════════════════════════════════════════════
-- MIGRATION A — CareOps Spine Foundational Schema
-- Roles: platform_admin, company_admin, manager, employee, viewer
-- ════════════════════════════════════════════════════════════════════

-- Shared updated_at helper (idempotent)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ── 1. IDEMPOTENCY KEYS ─────────────────────────────────────────────
CREATE TABLE public.idempotency_keys (
  key text NOT NULL,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id uuid,
  action text NOT NULL,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours'),
  PRIMARY KEY (key, tenant_id)
);
CREATE INDEX idx_idempotency_keys_expires ON public.idempotency_keys(expires_at);
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;

CREATE POLICY "idempotency_tenant_isolation" ON public.idempotency_keys
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- ── 2. CLIENT INTAKE PROGRESS ───────────────────────────────────────
CREATE TABLE public.client_intake_progress (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  step text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  completed_at timestamptz,
  completed_by uuid,
  data jsonb DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (client_id, step)
);
CREATE INDEX idx_intake_progress_tenant_client ON public.client_intake_progress(tenant_id, client_id);
CREATE INDEX idx_intake_progress_status ON public.client_intake_progress(tenant_id, status) WHERE status != 'completed';
ALTER TABLE public.client_intake_progress ENABLE ROW LEVEL SECURITY;

CREATE POLICY "intake_progress_tenant_select" ON public.client_intake_progress
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "intake_progress_tenant_write" ON public.client_intake_progress
  FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'manager')
      OR public.has_role(auth.uid(), 'platform_admin')
    )
  )
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- ── 3. CARE PLAN SUPPORTS ───────────────────────────────────────────
CREATE TABLE public.care_plan_supports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  care_plan_id uuid NOT NULL,
  support_category text NOT NULL,
  item_code text,
  description text,
  allocated_amount numeric(12,2) NOT NULL DEFAULT 0,
  allocated_hours numeric(10,2),
  unit_price numeric(12,2),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_care_plan_supports_plan ON public.care_plan_supports(care_plan_id);
CREATE INDEX idx_care_plan_supports_tenant ON public.care_plan_supports(tenant_id);
ALTER TABLE public.care_plan_supports ENABLE ROW LEVEL SECURITY;

CREATE POLICY "care_plan_supports_tenant_isolation" ON public.care_plan_supports
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- ── 4. BUDGET LEDGER ────────────────────────────────────────────────
CREATE TABLE public.budget_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_id uuid NOT NULL,
  funding_bucket_id uuid,
  entry_type text NOT NULL,
  amount numeric(12,2) NOT NULL,
  balance_after numeric(12,2),
  source_type text,
  source_id uuid,
  shift_id uuid,
  invoice_id uuid,
  description text,
  execution_trace_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid
);
CREATE INDEX idx_budget_ledger_client ON public.budget_ledger(tenant_id, client_id, created_at DESC);
CREATE INDEX idx_budget_ledger_bucket ON public.budget_ledger(funding_bucket_id);
CREATE INDEX idx_budget_ledger_shift ON public.budget_ledger(shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX idx_budget_ledger_invoice ON public.budget_ledger(invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX idx_budget_ledger_trace ON public.budget_ledger(execution_trace_id) WHERE execution_trace_id IS NOT NULL;
ALTER TABLE public.budget_ledger ENABLE ROW LEVEL SECURITY;

CREATE POLICY "budget_ledger_tenant_select" ON public.budget_ledger
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "budget_ledger_tenant_insert" ON public.budget_ledger
  FOR INSERT TO authenticated
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'manager')
      OR public.has_role(auth.uid(), 'platform_admin')
    )
  );

-- ── 5. SHIFT COMPLETION STEPS ───────────────────────────────────────
CREATE TABLE public.shift_completion_steps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  shift_id uuid NOT NULL,
  step_number int NOT NULL CHECK (step_number BETWEEN 1 AND 7),
  step_name text NOT NULL,
  completed boolean NOT NULL DEFAULT false,
  data jsonb DEFAULT '{}'::jsonb,
  completed_at timestamptz,
  completed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (shift_id, step_number)
);
CREATE INDEX idx_shift_completion_shift ON public.shift_completion_steps(shift_id);
CREATE INDEX idx_shift_completion_tenant ON public.shift_completion_steps(tenant_id);
ALTER TABLE public.shift_completion_steps ENABLE ROW LEVEL SECURITY;

CREATE POLICY "shift_steps_tenant_select" ON public.shift_completion_steps
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "shift_steps_write_assigned_or_manager" ON public.shift_completion_steps
  FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'manager')
      OR public.has_role(auth.uid(), 'platform_admin')
      OR EXISTS (
        SELECT 1
        FROM public.client_shifts cs
        JOIN public.employees e ON e.id = cs.employee_id
        WHERE cs.id = shift_completion_steps.shift_id
          AND e.user_id = auth.uid()
      )
    )
  )
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- ── 6. PRODA CLAIM QUEUE ────────────────────────────────────────────
CREATE TABLE public.proda_claim_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL,
  claim_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  ndis_number text,
  claim_reference text,
  line_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  submitted_at timestamptz,
  response jsonb,
  error_message text,
  retry_count int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_proda_queue_tenant_status ON public.proda_claim_queue(tenant_id, status);
CREATE INDEX idx_proda_queue_invoice ON public.proda_claim_queue(invoice_id);
ALTER TABLE public.proda_claim_queue ENABLE ROW LEVEL SECURITY;

CREATE POLICY "proda_queue_tenant_select" ON public.proda_claim_queue
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "proda_queue_finance_write" ON public.proda_claim_queue
  FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'manager')
      OR public.has_role(auth.uid(), 'platform_admin')
    )
  )
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- ── 7. EXTEND REFERRALS ─────────────────────────────────────────────
ALTER TABLE public.referrals
  ADD COLUMN IF NOT EXISTS referral_type text NOT NULL DEFAULT 'worker',
  ADD COLUMN IF NOT EXISTS funding_type text,
  ADD COLUMN IF NOT EXISTS urgency text DEFAULT 'routine',
  ADD COLUMN IF NOT EXISTS requested_start_date date,
  ADD COLUMN IF NOT EXISTS presenting_needs text,
  ADD COLUMN IF NOT EXISTS ndis_number text,
  ADD COLUMN IF NOT EXISTS client_id uuid,
  ADD COLUMN IF NOT EXISTS sla_due_at timestamptz,
  ADD COLUMN IF NOT EXISTS pipeline_stage text DEFAULT 'new';

CREATE INDEX IF NOT EXISTS idx_referrals_type ON public.referrals(tenant_id, referral_type);
CREATE INDEX IF NOT EXISTS idx_referrals_pipeline ON public.referrals(tenant_id, pipeline_stage);
CREATE INDEX IF NOT EXISTS idx_referrals_client ON public.referrals(client_id) WHERE client_id IS NOT NULL;

-- ── 8. EXTEND CARE_PLANS ────────────────────────────────────────────
ALTER TABLE public.care_plans
  ADD COLUMN IF NOT EXISTS extraction_confidence numeric(3,2),
  ADD COLUMN IF NOT EXISTS extraction_status text DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS extracted_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_care_plans_extraction_status ON public.care_plans(tenant_id, extraction_status);

-- ── 9. EXTEND INVOICES ──────────────────────────────────────────────
ALTER TABLE public.invoices
  ADD COLUMN IF NOT EXISTS funding_source text,
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid;

CREATE INDEX IF NOT EXISTS idx_invoices_funding_source ON public.invoices(tenant_id, funding_source) WHERE funding_source IS NOT NULL;

-- ── 10. UPDATED_AT TRIGGERS ─────────────────────────────────────────
CREATE TRIGGER update_intake_progress_updated_at
  BEFORE UPDATE ON public.client_intake_progress
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER update_care_plan_supports_updated_at
  BEFORE UPDATE ON public.care_plan_supports
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER update_shift_completion_steps_updated_at
  BEFORE UPDATE ON public.shift_completion_steps
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TRIGGER update_proda_claim_queue_updated_at
  BEFORE UPDATE ON public.proda_claim_queue
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
