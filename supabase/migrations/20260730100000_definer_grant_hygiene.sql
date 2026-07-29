-- Definer grant hygiene (care-sentinel 2026-07-30).
--
-- 1) Anon-definer surface drift: CREATE FUNCTION grants EXECUTE to PUBLIC by
--    default; `GRANT ... TO authenticated` alone does NOT remove that default.
--    feedback_submission_resolve (20260726140000) and accounting_connection_status
--    (20260726130000) shipped without the REVOKE and surfaced as anon-executable
--    SECURITY DEFINER functions — live 15 vs ANON_ALLOWLIST 13, which fails the
--    anon-definer CI gate. Both internally gate on auth.uid() (anon gets
--    'forbidden'/empty), so this is gate parity + hygiene, not an exploit closure.
REVOKE ALL ON FUNCTION public.feedback_submission_resolve(uuid, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.accounting_connection_status() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.feedback_submission_resolve(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.accounting_connection_status() TO authenticated;

-- 2) Sole function_search_path_mutable advisor hit: the audit_logs append-only
--    trigger fn (20260726170000) shipped without a pinned search_path.
ALTER FUNCTION public.audit_logs_immutable() SET search_path = pg_catalog, public;
