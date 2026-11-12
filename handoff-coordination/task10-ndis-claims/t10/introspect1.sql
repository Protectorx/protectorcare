\pset pager off
\echo ===== COLUMNS =====
select ordinal_position, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema='public' and table_name='ndis_claims' order by ordinal_position;
\echo ===== TRIGGERS =====
select pg_get_triggerdef(t.oid)
from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname='ndis_claims' and not t.tgisinternal order by t.tgname;
\echo ===== POLICIES =====
select polname, polcmd,
  case polpermissive when true then 'PERMISSIVE' else 'RESTRICTIVE' end as kind,
  pg_get_expr(polqual, polrelid) as using_expr,
  pg_get_expr(polwithcheck, polrelid) as check_expr,
  (select array_agg(rolname) from pg_roles where oid = any(polroles)) as roles
from pg_policy where polrelid='public.ndis_claims'::regclass order by polname;
\echo ===== GRANTS =====
select grantee, privilege_type from information_schema.role_table_grants
where table_schema='public' and table_name='ndis_claims' order by grantee, privilege_type;
\echo ===== RLS ENABLED =====
select relrowsecurity, relforcerowsecurity from pg_class where oid='public.ndis_claims'::regclass;
