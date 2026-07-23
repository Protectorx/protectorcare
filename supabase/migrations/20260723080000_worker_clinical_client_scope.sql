-- Clinical continuity: a worker sees/writes clinical records only for clients they have a
-- RELATIONSHIP with (assigned via client_assignments, or rostered via client_shifts) — not their
-- own entries only, and not tenant-wide. Staff and non-workers are unaffected. Delete blocked.

-- Helper: does the caller (as a worker) have a care relationship to this client?
CREATE OR REPLACE FUNCTION public.is_my_client(_client_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
  SELECT _client_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM public.client_assignments ca
             WHERE ca.client_id = _client_id AND ca.employee_id = public.my_employee_id() AND ca.is_active)
    OR EXISTS (SELECT 1 FROM public.client_shifts cs
             WHERE cs.client_id = _client_id AND cs.employee_id = public.my_employee_id())
  )
$$;
REVOKE ALL ON FUNCTION public.is_my_client(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_my_client(uuid) TO authenticated;

DO $$
DECLARE t text; tbls text[] := ARRAY['emar_records','service_records','incidents'];
BEGIN
  FOREACH t IN ARRAY tbls LOOP
    EXECUTE format('DROP POLICY IF EXISTS worker_client_scope ON public.%I', t);
    EXECUTE format($f$CREATE POLICY worker_client_scope ON public.%I AS RESTRICTIVE FOR ALL TO authenticated
      USING      (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR public.is_my_client(client_id))
      WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR public.is_my_client(client_id))$f$, t);
    EXECUTE format('DROP POLICY IF EXISTS worker_no_delete ON public.%I', t);
    EXECUTE format($f$CREATE POLICY worker_no_delete ON public.%I AS RESTRICTIVE FOR DELETE TO authenticated
      USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL)$f$, t);
  END LOOP;
END $$;
