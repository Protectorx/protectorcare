-- _pii_mask(text) is a pure string helper in the PII trigger chain (invoker-rights).
-- Pin its search_path so it can't be influenced by a caller's search_path. Body unchanged.
-- Clears the sole `function_search_path_mutable` Supabase advisor WARN.
ALTER FUNCTION public._pii_mask(text) SET search_path = pg_catalog, public;
