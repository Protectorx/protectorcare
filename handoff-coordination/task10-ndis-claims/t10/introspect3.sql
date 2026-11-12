\pset pager off
\echo ===== tg_enforce_claim_gates =====
select pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure);
\echo ===== enforce_claim_registration =====
select pg_get_functiondef('public.enforce_claim_registration()'::regprocedure);
\echo ===== tg_claims_retention_delete =====
select pg_get_functiondef('public.tg_claims_retention_delete()'::regprocedure);
