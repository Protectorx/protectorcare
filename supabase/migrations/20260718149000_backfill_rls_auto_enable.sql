-- Drift backfill (surfaced by the db-regression gate, same class as provider_remittances):
-- public.rls_auto_enable() and its event trigger `ensure_rls` exist in PRODUCTION but are created
-- by NO migration on any branch (created out-of-band). 20260718150000_definer_grant_sweep then does
--   REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
-- which works in prod but fails a fresh replay ("function public.rls_auto_enable() does not exist").
--
-- rls_auto_enable is the security backstop that auto-enables RLS on any newly created public table
-- (ddl_command_end event trigger). Backfilling both here — before the REVOKE — makes a fresh build
-- match prod: the migration chain replays, and new public tables get RLS enabled automatically.
-- Idempotent; a no-op against prod, which already has both.
--
-- A repo-wide scan (functions REVOKE/GRANT/ALTER/COMMENT-ed but never CREATE-d) confirms this is the
-- only such function on main; provider_remittances (the one prod-only table) is backfilled at
-- 20260719180000.

create or replace function public.rls_auto_enable()
returns event_trigger
language plpgsql
security definer
set search_path to 'pg_catalog'
as $function$
DECLARE
  cmd record;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        EXECUTE format('alter table if exists %s enable row level security', cmd.object_identity);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$function$;

do $$
begin
  if not exists (select 1 from pg_event_trigger where evtname = 'ensure_rls') then
    create event trigger ensure_rls
      on ddl_command_end
      when tag in ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      execute function public.rls_auto_enable();
  end if;
end $$;
