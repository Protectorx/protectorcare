
-- Create partner_type enum
CREATE TYPE public.partner_type AS ENUM ('customer', 'vendor', 'both');

-- Create unified partners table
CREATE TABLE public.partners (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  company TEXT,
  partner_type public.partner_type NOT NULL DEFAULT 'customer',
  vat TEXT,
  website TEXT,
  street TEXT,
  city TEXT,
  state TEXT,
  zip TEXT,
  country TEXT,
  notes TEXT,
  is_customer BOOLEAN NOT NULL DEFAULT true,
  is_vendor BOOLEAN NOT NULL DEFAULT false,
  created_by UUID,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Create activities table (shared scheduler across all modules)
CREATE TABLE public.activities (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  activity_type TEXT NOT NULL DEFAULT 'note',
  summary TEXT NOT NULL,
  detail TEXT,
  due_date TIMESTAMPTZ,
  done BOOLEAN NOT NULL DEFAULT false,
  assigned_to UUID,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Create record_messages table (chatter/internal messaging on any record)
CREATE TABLE public.record_messages (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  entity_type TEXT NOT NULL,
  entity_id UUID NOT NULL,
  body TEXT NOT NULL,
  author_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enable RLS on all new tables
ALTER TABLE public.partners ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.record_messages ENABLE ROW LEVEL SECURITY;

-- Partners RLS
CREATE POLICY "Tenant isolation" ON public.partners FOR ALL
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Activities RLS
CREATE POLICY "Tenant isolation" ON public.activities FOR ALL
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Record messages RLS
CREATE POLICY "Tenant isolation" ON public.record_messages FOR ALL
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Migrate crm_contacts data into partners
INSERT INTO public.partners (id, tenant_id, name, email, phone, company, partner_type, is_customer, is_vendor, created_by, deleted_at, created_at, updated_at)
SELECT id, tenant_id, name, email, phone, company, 'customer'::partner_type, true, false, created_by, deleted_at, created_at, updated_at
FROM public.crm_contacts;

-- Add partner_id column to crm_deals (keeping contact_id temporarily)
ALTER TABLE public.crm_deals ADD COLUMN partner_id UUID REFERENCES public.partners(id);
UPDATE public.crm_deals SET partner_id = contact_id;

-- Add partner_id column to invoices
ALTER TABLE public.invoices ADD COLUMN partner_id UUID REFERENCES public.partners(id);
UPDATE public.invoices SET partner_id = contact_id;

-- Add partner_id column to sales_orders
ALTER TABLE public.sales_orders ADD COLUMN partner_id UUID REFERENCES public.partners(id);
UPDATE public.sales_orders SET partner_id = contact_id;

-- Enable realtime for activities and record_messages
ALTER PUBLICATION supabase_realtime ADD TABLE public.activities;
ALTER PUBLICATION supabase_realtime ADD TABLE public.record_messages;
