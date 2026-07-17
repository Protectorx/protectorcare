-- Read-only introspection helpers for the CI RLS gate (extends the SECURITY DEFINER
-- guard). Service-role only. Support the website plan's P0 checks:
--   * no public base table with RLS disabled
--   * no PERMISSIVE write policy (INSERT/UPDATE/DELETE/ALL) with a `true` predicate
--     (SELECT USING(true) is intentionally NOT flagged — public read is a valid pattern,
--     per the advisor's own rls_policy_always_true rule).

BEGIN;

CREATE OR REPLACE FUNCTION public._rls_disabled_public_tables()
 RETURNS TABLE(tablename text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $function$
  SELECT c.relname::text
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT c.relrowsecurity
  ORDER BY 1;
$function$;
REVOKE EXECUTE ON FUNCTION public._rls_disabled_public_tables() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public._rls_disabled_public_tables() TO service_role;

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
  ORDER BY 1, 2;
$function$;
REVOKE EXECUTE ON FUNCTION public._permissive_true_write_policies() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public._permissive_true_write_policies() TO service_role;

COMMIT;
