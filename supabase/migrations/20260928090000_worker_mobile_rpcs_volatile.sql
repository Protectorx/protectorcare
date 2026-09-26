-- WORKER APP loading fix.
--
-- worker_mobile_validate_session writes (it stamps last_seen_at). PostgREST runs STABLE / IMMUTABLE
-- functions in a read-only transaction, so every worker_mobile_* read declared STABLE failed with
-- HTTP 405 ("cannot execute UPDATE in a read-only transaction") — the phone showed spinners, then
-- empty screens. Every function that validates a phone session is now VOLATILE (read-write
-- transaction), and the last-seen stamp is throttled to once a minute so a screen's parallel calls
-- don't all queue on the same session row.

create or replace function public.worker_mobile_validate_session(_session_token text)
returns table(session_id uuid, tenant_id uuid, employee_id uuid)
language plpgsql security definer set search_path to 'public' as $$
declare _hash text;
begin
  _hash := encode(digest(_session_token, 'sha256'), 'hex');
  update public.worker_mobile_sessions wms
     set last_seen_at = now()
   where wms.session_token_hash = _hash and wms.revoked_at is null
     and (wms.last_seen_at is null or wms.last_seen_at < now() - interval '1 minute');
  return query
  select wms.id, wms.tenant_id, wms.employee_id
    from public.worker_mobile_sessions wms
   where wms.session_token_hash = _hash and wms.revoked_at is null and wms.expires_at > now()
   limit 1;
end; $$;

do $$
declare r record;
begin
  for r in
    select p.oid::regprocedure as sig
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.provolatile in ('s', 'i')
       and (p.prosrc like '%worker_mobile_validate_session%' or p.prosrc like '%_worker_mobile_user%')
  loop
    execute format('alter function %s volatile', r.sig);
  end loop;
end $$;
