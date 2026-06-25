
-- Extend payroll_entries with breakdown_json
ALTER TABLE public.payroll_entries
  ADD COLUMN IF NOT EXISTS breakdown_json jsonb DEFAULT '{}';

-- Extend payroll_runs with approval tracking
ALTER TABLE public.payroll_runs
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid;

-- Create super_records table
CREATE TABLE public.super_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  employee_id uuid NOT NULL REFERENCES public.employees(id),
  payroll_entry_id uuid REFERENCES public.payroll_entries(id),
  payroll_run_id uuid REFERENCES public.payroll_runs(id),
  super_amount numeric NOT NULL DEFAULT 0,
  fund_name text NOT NULL DEFAULT 'Default Super Fund',
  fund_abn text,
  member_number text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'overdue')),
  due_date date,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.super_records ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant users can view super_records"
  ON public.super_records FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant users can create super_records"
  ON public.super_records FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant users can update super_records"
  ON public.super_records FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
