-- Trigger-function EXECUTE hygiene (recurring drift, found during phase D3).
--
-- The A4 default-privileges revoke does not bite for functions created through
-- the hosted migration path: every trigger function created since (B2 sleepover
-- close-only through D3 recon freeze — 12 of them) landed with a PUBLIC
-- EXECUTE entry ('=X/postgres') in its ACL. Postgres refuses direct calls to
-- trigger-returning functions regardless ("can only be called as trigger"),
-- and the anon definer CI gate deliberately excludes them for that reason —
-- so this is hygiene, not exposure. But the A4 posture is that client roles
-- hold NOTHING on trigger functions, so sweep the whole class rather than the
-- one that surfaced. The sweep is generic and idempotent; future phases can
-- re-run it after adding trigger functions.

do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prorettype = 'pg_catalog.trigger'::regtype
       and (has_function_privilege('anon', p.oid, 'EXECUTE')
            or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

do $$
declare n int;
begin
  select count(*) into n
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public'
     and p.prorettype = 'pg_catalog.trigger'::regtype
     and (has_function_privilege('anon', p.oid, 'EXECUTE')
          or has_function_privilege('authenticated', p.oid, 'EXECUTE'));
  if n <> 0 then
    raise exception '% trigger function(s) still executable by client roles', n;
  end if;
end $$;
