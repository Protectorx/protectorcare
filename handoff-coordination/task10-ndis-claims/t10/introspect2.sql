\pset pager off
\x off
\echo ===== is_tenant_staff =====
select pg_get_functiondef('public.is_tenant_staff(uuid)'::regprocedure);
\echo ===== current_user_is_auditor =====
select pg_get_functiondef('public.current_user_is_auditor()'::regprocedure);
\echo ===== get_user_tenant_id =====
select pg_get_functiondef('public.get_user_tenant_id(uuid)'::regprocedure);
