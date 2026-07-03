-- L4 (pentest 2026-07-03): pin search_path on the 4 pgmq wrapper functions.
-- enqueue_email / read_email_batch / delete_email / move_to_dlq are SECURITY
-- DEFINER but were defined without SET search_path (20260318065909_email_infra).
-- Their bodies only call schema-qualified pgmq.* and EXECUTE is service_role-only,
-- so exposure was contained — this is defense-in-depth against search-path hijack.
ALTER FUNCTION public.enqueue_email(TEXT, JSONB)            SET search_path = pg_catalog, public;
ALTER FUNCTION public.read_email_batch(TEXT, INT, INT)      SET search_path = pg_catalog, public;
ALTER FUNCTION public.delete_email(TEXT, BIGINT)            SET search_path = pg_catalog, public;
ALTER FUNCTION public.move_to_dlq(TEXT, TEXT, BIGINT, JSONB) SET search_path = pg_catalog, public;

-- Fail the migration if any of the four is still SECURITY DEFINER without a
-- pinned search_path (mirrors the repo's assertion-guarded hardening style).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN ('enqueue_email', 'read_email_batch', 'delete_email', 'move_to_dlq')
      AND p.prosecdef
      AND NOT EXISTS (
        SELECT 1 FROM unnest(coalesce(p.proconfig, ARRAY[]::text[])) AS c
        WHERE c LIKE 'search_path=%'
      )
  ) THEN
    RAISE EXCEPTION 'pgmq wrapper function still missing SET search_path';
  END IF;
END $$;
