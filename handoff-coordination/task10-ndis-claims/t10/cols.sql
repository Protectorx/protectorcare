\pset pager off
select 'invoices' t, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name='invoices' and (is_nullable='NO' or column_default is null) order by ordinal_position;
\echo ---- shift table candidates ----
select table_name from information_schema.tables where table_schema='public' and table_name in ('shifts','client_shifts') order by table_name;
\echo ---- shifts NOT NULL cols ----
select 'shifts' t, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name='shifts' and is_nullable='NO' order by ordinal_position;
\echo ---- client_shifts NOT NULL cols ----
select 'client_shifts' t, column_name, data_type, is_nullable, column_default from information_schema.columns where table_schema='public' and table_name='client_shifts' and is_nullable='NO' order by ordinal_position;
\echo ---- FK on ndis_claims ----
select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid='public.ndis_claims'::regclass and contype='f' order by conname;
\echo ---- unique/pk constraints on ndis_claims ----
select conname, pg_get_constraintdef(oid) from pg_constraint where conrelid='public.ndis_claims'::regclass and contype in ('u','p') order by conname;
