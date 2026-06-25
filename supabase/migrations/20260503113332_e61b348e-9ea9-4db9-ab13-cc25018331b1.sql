-- Update all compliance docs to $65.99
UPDATE public.compliance_documents SET price_aud = 65.99 WHERE is_active = true;

-- New entitlements table (email-keyed, supports guest purchases)
CREATE TABLE public.compliance_doc_entitlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL,
  -- entitlement scope: 'document' | 'bundle_core' | 'bundle_sda' | 'bundle_both'
  scope TEXT NOT NULL CHECK (scope IN ('document','bundle_core','bundle_sda','bundle_both')),
  document_id UUID REFERENCES public.compliance_documents(id) ON DELETE SET NULL,
  -- buyer info
  user_id UUID,
  tenant_id UUID REFERENCES public.tenants(id) ON DELETE SET NULL,
  -- payment metadata
  payment_provider TEXT NOT NULL DEFAULT 'paddle',
  paddle_transaction_id TEXT,
  paddle_customer_id TEXT,
  amount_paid NUMERIC NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'AUD',
  environment TEXT NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox','live')),
  -- access token for guest downloads (emailed to buyer)
  access_token TEXT NOT NULL DEFAULT encode(gen_random_bytes(24), 'hex'),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','refunded','revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT entitlement_doc_required CHECK (
    (scope = 'document' AND document_id IS NOT NULL) OR
    (scope <> 'document')
  )
);

CREATE INDEX idx_doc_entitlements_email ON public.compliance_doc_entitlements (lower(email));
CREATE INDEX idx_doc_entitlements_token ON public.compliance_doc_entitlements (access_token);
CREATE INDEX idx_doc_entitlements_txn ON public.compliance_doc_entitlements (paddle_transaction_id);
CREATE UNIQUE INDEX uq_doc_entitlement_txn_scope_doc ON public.compliance_doc_entitlements (
  paddle_transaction_id, scope, COALESCE(document_id::text, '')
) WHERE paddle_transaction_id IS NOT NULL;

ALTER TABLE public.compliance_doc_entitlements ENABLE ROW LEVEL SECURITY;

-- Authenticated users see their own (by user_id or by their email)
CREATE POLICY "Users see their own entitlements"
  ON public.compliance_doc_entitlements FOR SELECT
  TO authenticated
  USING (
    user_id = auth.uid()
    OR lower(email) = lower((auth.jwt() ->> 'email'))
  );

-- Service role only writes (webhook + download function)
CREATE POLICY "Service role manages entitlements"
  ON public.compliance_doc_entitlements FOR ALL
  TO service_role
  USING (true) WITH CHECK (true);

-- Helper: check entitlement for an email + document
CREATE OR REPLACE FUNCTION public.has_compliance_doc_access(_email TEXT, _doc_id UUID)
RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.compliance_doc_entitlements e
    JOIN public.compliance_documents d ON d.id = _doc_id
    WHERE e.status = 'active'
      AND lower(e.email) = lower(_email)
      AND (
        (e.scope = 'document' AND e.document_id = _doc_id)
        OR e.scope = 'bundle_both'
        OR (e.scope = 'bundle_core' AND d.module IN ('core','both'))
        OR (e.scope = 'bundle_sda'  AND d.module IN ('sda','both'))
      )
  );
$$;