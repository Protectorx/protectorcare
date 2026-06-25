
-- Compliance document catalog
CREATE TABLE public.compliance_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  description text,
  module text NOT NULL DEFAULT 'core', -- core, sda, both
  category text NOT NULL DEFAULT 'policy', -- policy, procedure, template, checklist, form
  price_aud numeric NOT NULL DEFAULT 0,
  file_path text, -- storage path for the document
  preview_text text, -- short preview/excerpt
  is_active boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Purchase tracking
CREATE TABLE public.compliance_doc_purchases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES public.compliance_documents(id),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  purchased_by uuid,
  payment_status text NOT NULL DEFAULT 'pending', -- pending, completed, refunded
  payment_reference text,
  amount_paid numeric NOT NULL DEFAULT 0,
  purchased_at timestamptz NOT NULL DEFAULT now()
);

-- RLS
ALTER TABLE public.compliance_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.compliance_doc_purchases ENABLE ROW LEVEL SECURITY;

-- Documents catalog is publicly readable (storefront)
CREATE POLICY "Anyone can view active compliance documents"
  ON public.compliance_documents FOR SELECT
  USING (is_active = true);

-- Purchases scoped to tenant
CREATE POLICY "Users can view own tenant purchases"
  ON public.compliance_doc_purchases FOR SELECT
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Users can create purchases for own tenant"
  ON public.compliance_doc_purchases FOR INSERT
  TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
