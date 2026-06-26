-- ─────────────────────────────────────────────────────────────────────
-- Revoke EXECUTE on trigger-only SECURITY DEFINER functions
-- ─────────────────────────────────────────────────────────────────────
-- Postgres triggers don't need an EXECUTE grant to fire — the
-- trigger context runs as the function owner. But the Supabase
-- security linter checks anon/authenticated grants on every SECDEF
-- function and flags ours even though no caller can actually invoke
-- them directly. Revoke explicitly to clear the lint noise and
-- harden against the day someone tries to call them as RPCs.
-- ─────────────────────────────────────────────────────────────────────

REVOKE EXECUTE ON FUNCTION public.tg_audit_row()                FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.tg_clients_encrypt_pii()      FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_demo_requests_rate_limit() FROM PUBLIC, anon, authenticated;
