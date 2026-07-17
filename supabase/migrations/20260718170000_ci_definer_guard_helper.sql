-- Read-only introspection helper for the CI SECURITY DEFINER exposure gate
-- (src/test/security-definer-guard.test.ts). Returns the non-trigger SECURITY
-- DEFINER functions in `public` that are currently executable by the anon role.
-- Locked to service_role only — itself not anon/authenticated-executable, so it
-- never appears in its own output.

BEGIN;

CREATE OR REPLACE FUNCTION public._anon_definer_functions()
 RETURNS TABLE(proname text)
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT p.proname::text
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prosecdef
    AND has_function_privilege('anon', p.oid, 'EXECUTE')
    AND pg_get_function_result(p.oid) NOT IN ('trigger', 'event_trigger')
  ORDER BY 1;
$function$;

REVOKE EXECUTE ON FUNCTION public._anon_definer_functions() FROM PUBLIC, anon, authenticated;
GRANT  EXECUTE ON FUNCTION public._anon_definer_functions() TO service_role;

COMMIT;
