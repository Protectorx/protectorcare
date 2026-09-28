-- Drop the unused public.api_keys table (owner decision H, 2026-09-27; prod had 0 rows when checked).
--
-- Nothing reads or writes it: public-api authenticates with OAuth client credentials (api_clients), and
-- the /api-keys page that issued keys nothing accepted was retired in 20260929080000_honest_ui (the route
-- now redirects to /api-integrations). No function, view or foreign key references it. It only carries
-- its own policies (tenant isolation, auditor_no_*, staff_write_*) and the auditor write-block trigger,
-- which go with the table.
--
-- Safety: the migration ABORTS if the table holds any row, so a key created since the check is never
-- destroyed silently. It also aborts if anything else has come to depend on the table.
do $$
declare v_rows bigint; v_deps text;
begin
  if to_regclass('public.api_keys') is null then
    raise notice 'api_keys already dropped';
    return;
  end if;
  execute 'select count(*) from public.api_keys' into v_rows;
  if v_rows > 0 then
    raise exception 'api_keys has % row(s); refusing to drop it. Export or migrate those keys first.', v_rows;
  end if;

  select string_agg(distinct x, ', ') into v_deps from (
    select 'function ' || p.oid::regprocedure::text as x
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('pg_catalog', 'information_schema') and p.prokind = 'f'
       and p.prosrc ~* '\mapi_keys\M'
    union all
    select 'view ' || schemaname || '.' || viewname from pg_views where definition ~* '\mapi_keys\M'
    union all
    select 'fk ' || conrelid::regclass::text || '.' || conname from pg_constraint where confrelid = 'public.api_keys'::regclass
  ) d;
  if v_deps is not null then
    raise exception 'api_keys is still referenced (%); refusing to drop it', v_deps;
  end if;

  drop policy if exists "Tenant isolation" on public.api_keys;
  drop policy if exists auditor_no_insert on public.api_keys;
  drop policy if exists auditor_no_update on public.api_keys;
  drop policy if exists auditor_no_delete on public.api_keys;
  drop policy if exists staff_write_insert on public.api_keys;
  drop policy if exists staff_write_update on public.api_keys;
  drop policy if exists staff_write_delete on public.api_keys;
  drop trigger if exists trg_auditor_read_only on public.api_keys;
  -- RESTRICT (the default): fails loudly if some other object still depends on it.
  drop table public.api_keys;
end $$;
