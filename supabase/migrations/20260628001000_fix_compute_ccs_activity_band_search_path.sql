-- ─────────────────────────────────────────────────────────────────────
-- Lock down compute_ccs_activity_band search_path
-- ─────────────────────────────────────────────────────────────────────
-- Supabase advisor 0011 flagged this function with a mutable search
-- path. Functions used in CCS calculations should never be vulnerable
-- to a search-path hijack — fix by pinning the path explicitly. The
-- function body is pure SQL so this is a no-op at runtime, but the
-- linter will be happy and the function is robust against future
-- changes that promote it to SECURITY DEFINER.
-- ─────────────────────────────────────────────────────────────────────

ALTER FUNCTION public.compute_ccs_activity_band(numeric)
  SET search_path = public, pg_catalog;
