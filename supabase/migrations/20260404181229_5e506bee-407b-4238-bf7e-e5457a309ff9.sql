
-- SCHADS Award Pay Classification Table
CREATE TABLE public.schads_pay_rates (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID REFERENCES public.tenants(id) NOT NULL,
  classification_level INTEGER NOT NULL, -- 1-8
  pay_point INTEGER NOT NULL DEFAULT 1, -- pay point within level
  description TEXT NOT NULL, -- e.g. "Level 2 Pay Point 1 - Home Care Worker"
  base_hourly_rate NUMERIC(10,2) NOT NULL,
  saturday_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1.50,
  sunday_multiplier NUMERIC(4,2) NOT NULL DEFAULT 2.00,
  public_holiday_multiplier NUMERIC(4,2) NOT NULL DEFAULT 2.50,
  evening_loading NUMERIC(4,2) NOT NULL DEFAULT 0.15, -- 15% loading
  night_loading NUMERIC(4,2) NOT NULL DEFAULT 0.15,
  overtime_first_2h_multiplier NUMERIC(4,2) NOT NULL DEFAULT 1.50,
  overtime_after_2h_multiplier NUMERIC(4,2) NOT NULL DEFAULT 2.00,
  sleepover_allowance NUMERIC(10,2) NOT NULL DEFAULT 51.69,
  broken_shift_allowance NUMERIC(10,2) NOT NULL DEFAULT 18.50,
  is_active BOOLEAN NOT NULL DEFAULT true,
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  effective_to DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(tenant_id, classification_level, pay_point, effective_from)
);

ALTER TABLE public.schads_pay_rates ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant members can view SCHADS rates"
  ON public.schads_pay_rates FOR SELECT
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant members can manage SCHADS rates"
  ON public.schads_pay_rates FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Add SCHADS classification to employees
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS schads_level INTEGER;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS schads_pay_point INTEGER DEFAULT 1;

-- Add SCHADS fields to shift_pay for breakdown tracking
ALTER TABLE public.shift_pay ADD COLUMN IF NOT EXISTS schads_level INTEGER;
ALTER TABLE public.shift_pay ADD COLUMN IF NOT EXISTS base_rate NUMERIC(10,2);
ALTER TABLE public.shift_pay ADD COLUMN IF NOT EXISTS penalty_multiplier NUMERIC(4,2) DEFAULT 1.00;
ALTER TABLE public.shift_pay ADD COLUMN IF NOT EXISTS penalty_type TEXT DEFAULT 'normal';
ALTER TABLE public.shift_pay ADD COLUMN IF NOT EXISTS loading_amount NUMERIC(10,2) DEFAULT 0;
ALTER TABLE public.shift_pay ADD COLUMN IF NOT EXISTS allowance_amount NUMERIC(10,2) DEFAULT 0;
ALTER TABLE public.shift_pay ADD COLUMN IF NOT EXISTS overtime_hours NUMERIC(6,2) DEFAULT 0;
ALTER TABLE public.shift_pay ADD COLUMN IF NOT EXISTS overtime_amount NUMERIC(10,2) DEFAULT 0;

-- Add SCHADS level to client_shifts for rate lookup
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS schads_level INTEGER;
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS day_type TEXT DEFAULT 'weekday';
