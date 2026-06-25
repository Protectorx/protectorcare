-- Bucket
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'qualification-documents','qualification-documents', false, 10485760,
  ARRAY['application/pdf','image/jpeg','image/png','image/heic','image/heif']
)
ON CONFLICT (id) DO UPDATE SET
  public = EXCLUDED.public,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Read policy
DROP POLICY IF EXISTS "qualification_docs_read" ON storage.objects;
CREATE POLICY "qualification_docs_read"
  ON storage.objects FOR SELECT TO authenticated
  USING (
    bucket_id = 'qualification-documents'
    AND (
      (
        (storage.foldername(name))[1]::uuid = public.get_user_tenant_id(auth.uid())
        AND EXISTS (
          SELECT 1 FROM public.user_roles ur
          WHERE ur.user_id = auth.uid()
            AND ur.role IN ('company_admin','manager','platform_admin')
        )
      )
      OR (
        (storage.foldername(name))[2]::uuid IN (
          SELECT id FROM public.employees WHERE user_id = auth.uid()
        )
      )
      OR (
        EXISTS (
          SELECT 1 FROM public.auditor_assignments aa
          WHERE aa.auditor_user_id = auth.uid()
            AND aa.tenant_id = (storage.foldername(name))[1]::uuid
            AND aa.status = 'active'
        )
      )
    )
  );

-- Write policy
DROP POLICY IF EXISTS "qualification_docs_write" ON storage.objects;
CREATE POLICY "qualification_docs_write"
  ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'qualification-documents'
    AND (
      (
        (storage.foldername(name))[1]::uuid = public.get_user_tenant_id(auth.uid())
        AND EXISTS (
          SELECT 1 FROM public.user_roles ur
          WHERE ur.user_id = auth.uid()
            AND ur.role IN ('company_admin','manager')
        )
      )
      OR (
        (storage.foldername(name))[2]::uuid IN (
          SELECT id FROM public.employees WHERE user_id = auth.uid()
        )
      )
    )
  );

-- Delete policy (admins only)
DROP POLICY IF EXISTS "qualification_docs_delete" ON storage.objects;
CREATE POLICY "qualification_docs_delete"
  ON storage.objects FOR DELETE TO authenticated
  USING (
    bucket_id = 'qualification-documents'
    AND (storage.foldername(name))[1]::uuid = public.get_user_tenant_id(auth.uid())
    AND EXISTS (
      SELECT 1 FROM public.user_roles ur
      WHERE ur.user_id = auth.uid()
        AND ur.role IN ('company_admin','manager','platform_admin')
    )
  );

-- Helper RPC: returns storage path so client can generate a 15-min signed URL
CREATE OR REPLACE FUNCTION public.get_qualification_document_path(_qualification_id uuid)
RETURNS TABLE (document_url text, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
AS $$
DECLARE _doc text; _tenant uuid; _employee uuid;
BEGIN
  SELECT eq.document_url, e.tenant_id, eq.employee_id
    INTO _doc, _tenant, _employee
  FROM public.employee_qualifications eq
  JOIN public.employees e ON e.id = eq.employee_id
  WHERE eq.id = _qualification_id AND eq.deleted_at IS NULL
  LIMIT 1;

  IF _doc IS NULL THEN
    RAISE EXCEPTION 'Qualification or document not found';
  END IF;

  -- Authorisation: same tenant admin OR the worker themselves OR active auditor assignment
  IF NOT (
    (_tenant = public.get_user_tenant_id(auth.uid())
      AND EXISTS (SELECT 1 FROM public.user_roles ur
                  WHERE ur.user_id = auth.uid()
                    AND ur.role IN ('company_admin','manager','platform_admin')))
    OR EXISTS (SELECT 1 FROM public.employees e
               WHERE e.id = _employee AND e.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.auditor_assignments aa
               WHERE aa.auditor_user_id = auth.uid()
                 AND aa.tenant_id = _tenant
                 AND aa.status = 'active')
  ) THEN
    RAISE EXCEPTION 'Not authorised to view this document';
  END IF;

  RETURN QUERY SELECT _doc, (now() + interval '15 minutes');
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_qualification_document_path(uuid) TO authenticated;