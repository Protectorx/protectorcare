-- Guard: any function that validates a phone session writes (last_seen_at), so it must be VOLATILE —
-- PostgREST runs STABLE functions read-only and they fail with 405. Keep this test last-ish in the
-- list so it sees every migration's functions.

\set ON_ERROR_STOP on
do $$
declare v text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into v
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.provolatile <> 'v'
     and (p.prosrc like '%worker_mobile_validate_session%' or p.prosrc like '%_worker_mobile_user%');
  if v is not null then
    raise exception 'worker mobile volatility guard failed — make these VOLATILE (they validate a session, which writes): %', v;
  end if;
  raise notice 'worker mobile volatility guard: all session-validating functions are volatile';
end $$;
