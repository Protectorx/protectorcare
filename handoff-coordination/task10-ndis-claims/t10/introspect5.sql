\pset pager off
select pg_get_functiondef('public.has_role(uuid,app_role)'::regprocedure);
select pg_get_functiondef('public.tenant_can_claim_directly(uuid,text)'::regprocedure);
