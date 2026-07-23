-- Module 6 Part C — worker "Other documents". Employee documents live at
--   {tenant}/employee-docs/{employee_id}/{file}
-- in the private `files` bucket. The bucket's read/insert/delete policies are tenant-scoped via
-- file_belongs_to_my_tenant(), which would let ANY tenant member touch another employee's documents
-- if they knew the path. Employee documents must be worker-scoped: a worker sees only their own,
-- staff see all. Fold that rule into the helper for the employee-docs subtree only; every other path
-- keeps its existing tenant scoping. Because read/insert/delete all call this helper, a worker can
-- neither read, upload into, nor delete another employee's employee-docs folder.

CREATE OR REPLACE FUNCTION public.file_belongs_to_my_tenant(_name text)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','storage','pg_catalog' AS $$
DECLARE v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_segs text[];
BEGIN
  IF v_tenant IS NULL OR _name IS NULL THEN RETURN false; END IF;
  v_segs := storage.foldername(_name);

  -- employee-docs subtree is worker-scoped: {tenant}/employee-docs/{employee_id}/...
  IF v_segs[2] = 'employee-docs' THEN
    RETURN v_segs[1] = v_tenant::text
       AND (public.is_tenant_staff(auth.uid()) OR v_segs[3] = public.my_employee_id()::text);
  END IF;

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
