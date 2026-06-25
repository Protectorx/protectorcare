
-- Phase 1: New tables + alterations

-- 1. service_records (Aged Care intermediate billing)
CREATE TABLE public.service_records (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  client_id UUID NOT NULL REFERENCES public.clients(id),
  shift_id UUID NOT NULL REFERENCES public.client_shifts(id),
  employee_id UUID NOT NULL REFERENCES public.employees(id),
  service_date DATE NOT NULL,
  service_type TEXT NOT NULL DEFAULT 'personal_care',
  hours NUMERIC NOT NULL DEFAULT 0,
  rate NUMERIC NOT NULL DEFAULT 0,
  total NUMERIC NOT NULL DEFAULT 0,
  package_level INTEGER,
  budget_before NUMERIC,
  budget_after NUMERIC,
  status TEXT NOT NULL DEFAULT 'draft',
  is_locked BOOLEAN NOT NULL DEFAULT false,
  locked_at TIMESTAMPTZ,
  locked_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.service_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for service_records" ON public.service_records
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- 2. coordinator_assignments (ID-based coordinator-to-client linking)
CREATE TABLE public.coordinator_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  client_id UUID NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  program_type TEXT NOT NULL DEFAULT 'ndis',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, client_id, program_type)
);

ALTER TABLE public.coordinator_assignments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users see own assignments" ON public.coordinator_assignments
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Admins manage assignments" ON public.coordinator_assignments
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- 3. shift_pay (Per-shift pay calculation)
CREATE TABLE public.shift_pay (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  shift_id UUID NOT NULL REFERENCES public.client_shifts(id),
  employee_id UUID NOT NULL REFERENCES public.employees(id),
  hours_worked NUMERIC NOT NULL DEFAULT 0,
  hourly_rate NUMERIC NOT NULL DEFAULT 0,
  billable_rate NUMERIC NOT NULL DEFAULT 0,
  pay_amount NUMERIC NOT NULL DEFAULT 0,
  billable_amount NUMERIC NOT NULL DEFAULT 0,
  cost_amount NUMERIC NOT NULL DEFAULT 0,
  margin_amount NUMERIC NOT NULL DEFAULT 0,
  pay_type TEXT NOT NULL DEFAULT 'normal',
  is_locked BOOLEAN NOT NULL DEFAULT false,
  locked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.shift_pay ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for shift_pay" ON public.shift_pay
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- 4. family_portal_feedback
CREATE TABLE public.family_portal_feedback (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  client_id UUID NOT NULL REFERENCES public.clients(id),
  shift_id UUID NOT NULL REFERENCES public.client_shifts(id),
  portal_user_id UUID,
  rating TEXT NOT NULL DEFAULT 'yes',
  comments TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.family_portal_feedback ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for family_portal_feedback" ON public.family_portal_feedback
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- 5. Alter client_shifts
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS is_locked BOOLEAN DEFAULT false;
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS sla_notes_submitted_at TIMESTAMPTZ;
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS sla_breach BOOLEAN DEFAULT false;

-- 6. Alter invoices
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS is_locked BOOLEAN DEFAULT false;
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;

-- 7. Alter payslips
ALTER TABLE public.payslips ADD COLUMN IF NOT EXISTS is_locked BOOLEAN DEFAULT false;
ALTER TABLE public.payslips ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
