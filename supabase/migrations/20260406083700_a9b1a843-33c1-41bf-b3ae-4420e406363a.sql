
-- 1. Create private storage bucket for compliance doc files
INSERT INTO storage.buckets (id, name, public)
VALUES ('compliance-docs', 'compliance-docs', false)
ON CONFLICT (id) DO NOTHING;

-- 2. Storage RLS: only purchasers can download (SELECT) their purchased docs
CREATE POLICY "Purchasers can download compliance docs"
ON storage.objects FOR SELECT
TO authenticated
USING (
  bucket_id = 'compliance-docs'
  AND EXISTS (
    SELECT 1 FROM public.compliance_doc_purchases cdp
    JOIN public.compliance_documents cd ON cd.id = cdp.document_id
    WHERE cdp.tenant_id = public.get_user_tenant_id(auth.uid())
      AND cdp.payment_status = 'completed'
      AND cd.file_path = name
  )
);

-- 3. Only platform admins can upload compliance docs
CREATE POLICY "Admins can upload compliance docs"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (
  bucket_id = 'compliance-docs'
  AND public.has_role(auth.uid(), 'platform_admin')
);

CREATE POLICY "Admins can delete compliance docs"
ON storage.objects FOR DELETE
TO authenticated
USING (
  bucket_id = 'compliance-docs'
  AND public.has_role(auth.uid(), 'platform_admin')
);

-- 4. Prevent duplicate purchases per tenant
ALTER TABLE public.compliance_doc_purchases
  ADD CONSTRAINT uq_tenant_document UNIQUE (tenant_id, document_id);

-- 5. Admin-only management of the catalog itself
CREATE POLICY "Admins can insert compliance documents"
  ON public.compliance_documents FOR INSERT
  TO authenticated
  WITH CHECK (public.has_role(auth.uid(), 'platform_admin'));

CREATE POLICY "Admins can update compliance documents"
  ON public.compliance_documents FOR UPDATE
  TO authenticated
  USING (public.has_role(auth.uid(), 'platform_admin'))
  WITH CHECK (public.has_role(auth.uid(), 'platform_admin'));

CREATE POLICY "Admins can delete compliance documents"
  ON public.compliance_documents FOR DELETE
  TO authenticated
  USING (public.has_role(auth.uid(), 'platform_admin'));
