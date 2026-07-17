-- Post-apply refinements found during batch validation on vdvjthiuabourrnhmgjr.
BEGIN;

-- has_compliance_doc_access is called ONLY via the service-role compliance-doc-download
-- edge function → edge-wrap it (revoke anon/authenticated). Closes the last
-- non-allowlisted anon-executable SECURITY DEFINER function (9 → 8 = the KEEP-ANON set).
REVOKE EXECUTE ON FUNCTION public.has_compliance_doc_access(_email text, _doc_id uuid)
  FROM PUBLIC, anon, authenticated;

-- Refine the CI RLS gate helper: a PERMISSIVE `true` policy scoped ONLY to service_role
-- is not a leak vector (service_role bypasses RLS regardless). Exclude such policies so
-- the gate flags only anon/authenticated-reachable `true` write policies.
CREATE OR REPLACE FUNCTION public._permissive_true_write_policies()
 RETURNS TABLE(tablename text, policyname text, cmd text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $function$
  SELECT p.tablename::text, p.policyname::text, p.cmd::text
  FROM pg_policies p
  WHERE p.schemaname = 'public'
    AND p.permissive = 'PERMISSIVE'
    AND p.cmd IN ('INSERT','UPDATE','DELETE','ALL')
    AND (COALESCE(p.qual,'') = 'true' OR COALESCE(p.with_check,'') = 'true')
    AND p.roles::text <> '{service_role}'
  ORDER BY 1, 2;
$function$;
REVOKE EXECUTE ON FUNCTION public._permissive_true_write_policies() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public._permissive_true_write_policies() TO service_role;

COMMIT;