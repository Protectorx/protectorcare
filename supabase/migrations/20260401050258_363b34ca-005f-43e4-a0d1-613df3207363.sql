
-- NDIS Price Guide
CREATE TABLE public.ndis_price_guide (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  support_item_number text NOT NULL,
  support_item_name text NOT NULL,
  registration_group text,
  unit text DEFAULT 'Hour',
  price_national numeric DEFAULT 0,
  price_remote numeric DEFAULT 0,
  price_very_remote numeric DEFAULT 0,
  effective_from date,
  effective_to date,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE public.ndis_price_guide ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for ndis_price_guide" ON public.ndis_price_guide
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- NDIS Service Bookings
CREATE TABLE public.ndis_service_bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  client_id uuid NOT NULL REFERENCES public.clients(id),
  care_plan_id uuid REFERENCES public.care_plans(id),
  support_item_number text NOT NULL,
  provider_id uuid REFERENCES public.partners(id),
  start_date date NOT NULL,
  end_date date NOT NULL,
  allocated_hours numeric DEFAULT 0,
  allocated_amount numeric DEFAULT 0,
  used_hours numeric DEFAULT 0,
  used_amount numeric DEFAULT 0,
  status text DEFAULT 'active',
  notes text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE public.ndis_service_bookings ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for ndis_service_bookings" ON public.ndis_service_bookings
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- NDIS Claims
CREATE TABLE public.ndis_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  client_id uuid NOT NULL REFERENCES public.clients(id),
  claim_reference text,
  service_booking_id uuid REFERENCES public.ndis_service_bookings(id),
  support_item_number text NOT NULL,
  quantity numeric DEFAULT 0,
  unit_price numeric DEFAULT 0,
  total numeric DEFAULT 0,
  claim_date date DEFAULT CURRENT_DATE,
  status text DEFAULT 'draft',
  proda_response jsonb,
  submitted_at timestamptz,
  invoice_id uuid REFERENCES public.invoices(id),
  shift_id uuid REFERENCES public.client_shifts(id),
  notes text,
  created_at timestamptz DEFAULT now(),
  updated_at timestamptz DEFAULT now()
);

ALTER TABLE public.ndis_claims ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for ndis_claims" ON public.ndis_claims
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
