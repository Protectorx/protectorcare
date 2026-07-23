-- SECURITY FIX: the `files` bucket's read + delete policies were `bucket_id='files'` with NO tenant
-- scoping — any authenticated user could read or delete ANY file (care plans, participant reports,
-- receipts) cross-tenant. Scope all three (read/insert/delete) to the caller's tenant, tolerant of the
-- bucket's mixed path shapes: {tenant}/… , {category}/{tenant}/… , and agreements/{entityId}-… .

CREATE OR REPLACE FUNCTION public.file_belongs_to_my_tenant(_name text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','storage','pg_catalog' AS $$
DECLARE v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_segs text[];
BEGIN
  IF v_tenant IS NULL OR _name IS NULL THEN RETURN false; END IF;
  v_segs := storage.foldername(_name);
  IF v_segs[1] = v_tenant::text OR v_segs[2] = v_tenant::text THEN RETURN true; END IF;
  -- agreements/{entityId}-{timestamp}.pdf → allow if that business entity belongs to my tenant
  IF v_segs[1] = 'agreements' AND EXISTS (
       SELECT 1 FROM public.business_entities be
        WHERE be.tenant_id = v_tenant AND _name LIKE 'agreements/' || be.id::text || '%'
     ) THEN RETURN true; END IF;
  RETURN false;
END; $$;
REVOKE ALL ON FUNCTION public.file_belongs_to_my_tenant(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.file_belongs_to_my_tenant(text) TO authenticated;

DROP POLICY IF EXISTS "Authenticated users can read own tenant files" ON storage.objects;
CREATE POLICY "files_read_own_tenant" ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'files' AND public.file_belongs_to_my_tenant(name));

DROP POLICY IF EXISTS "Authenticated users can delete own files" ON storage.objects;
CREATE POLICY "files_delete_own_tenant" ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'files' AND public.file_belongs_to_my_tenant(name));

DROP POLICY IF EXISTS "Authenticated users can upload files" ON storage.objects;
CREATE POLICY "files_insert_own_tenant" ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'files' AND public.file_belongs_to_my_tenant(name));
