\pset pager off
\echo ===== auth.uid =====
select pg_get_functiondef('auth.uid()'::regprocedure);
\echo ===== app_role enum values =====
select enumlabel from pg_enum e join pg_type t on t.oid=e.enumtypid where t.typname='app_role' order by e.enumsortorder;
\echo ===== any generic audit trigger on ndis_claims? (already listed 6) =====
\echo ===== statutory_claim_window_days =====
select pg_get_functiondef('public.statutory_claim_window_days(date)'::regprocedure);
\echo ===== ndis_price_cap signature =====
select pg_get_functiondef('public.ndis_price_cap(text,text,date)'::regprocedure);
