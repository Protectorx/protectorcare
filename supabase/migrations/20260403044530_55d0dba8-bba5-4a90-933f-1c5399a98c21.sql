
-- HCP Price Guide for Aged Care
CREATE TABLE public.hcp_price_guide (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  service_code TEXT NOT NULL,
  service_name TEXT NOT NULL,
  service_category TEXT NOT NULL DEFAULT 'care_services',
  hcp_level INTEGER NOT NULL DEFAULT 1 CHECK (hcp_level BETWEEN 1 AND 4),
  unit TEXT NOT NULL DEFAULT 'Hour',
  price_per_unit NUMERIC NOT NULL DEFAULT 0,
  government_subsidy_rate NUMERIC NOT NULL DEFAULT 0,
  client_contribution NUMERIC NOT NULL DEFAULT 0,
  effective_from DATE,
  effective_to DATE,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.hcp_price_guide ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for hcp_price_guide"
  ON public.hcp_price_guide
  FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Add segment column to care_plans to distinguish NDIS vs Aged Care
ALTER TABLE public.care_plans ADD COLUMN IF NOT EXISTS segment TEXT NOT NULL DEFAULT 'ndis';
ALTER TABLE public.care_plans ADD COLUMN IF NOT EXISTS hcp_level INTEGER;
ALTER TABLE public.care_plans ADD COLUMN IF NOT EXISTS uploaded_document_path TEXT;
ALTER TABLE public.care_plans ADD COLUMN IF NOT EXISTS ai_extracted_data JSONB;

-- Add segment to client_shifts for filtering
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS segment TEXT NOT NULL DEFAULT 'ndis';
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS care_plan_id UUID REFERENCES public.care_plans(id);
