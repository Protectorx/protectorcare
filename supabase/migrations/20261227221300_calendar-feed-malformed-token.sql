-- Q45: calendar_feed_ics answers 404 (not_found, counted as a miss) for a malformed token, even in a fresh session
--
-- calendar_feed_ics declared `f record` and assigned it only when the token matched ^pcf_[A-Za-z0-9_-]{43}$. For any
-- other token the record stayed unassigned, and the maker-tenant check's reference to f's fields raised
-- 'record "f" is not assigned yet' the first time the statement was planned in a session — the edge route then
-- answered 503 'calendar-feed: lookup failed', and the error rolled the miss count back. PL/pgSQL plans a record
-- field reference when the statement first runs, so a warm session (one that has already served a live token) does
-- not see the error — which is why the pinning suite's later malformed-token probe passed while a fresh caller got
-- 503. Initialising f closes it on every path. Body otherwise byte-faithful to 20261224152500 (P11).

set lock_timeout = '10s';

create or replace function public.calendar_feed_ics(p_token text, p_network text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  f record;
  v_live boolean := false;
  v_net text := left(coalesce(nullif(btrim(p_network), ''), 'unknown'), 64);
begin
  -- Q45: an assigned record, so the maker-tenant check below never raises 'record "f" is not assigned yet'
  -- when the token's format kept the lookup from running
  f := null;
  if p_token is not null and p_token ~ '^pcf_[A-Za-z0-9_-]{43}$' then
    select cf.* into f
      from public.calendar_feeds cf
     where cf.token_hash = encode(digest(p_token, 'sha256'), 'hex') and cf.revoked_at is null;
    v_live := found;
  end if;
  -- the feed lives only while its maker may still keep it: if not, it is stopped for good now
  if v_live and public._calendar_feed_maker_tenant(f.kind, coalesce(f.employee_id, f.client_id), f.created_by)
                  is distinct from f.tenant_id then
    update public.calendar_feeds set revoked_at = now() where id = f.id and revoked_at is null;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (f.tenant_id, null, 'calendar_feed_revoked', 'calendar_feed', f.id,
            jsonb_build_object('kind', f.kind, 'reason', 'access_ended'));
    v_live := false;
  end if;
  if not v_live then
    if (select count(*) from public.rate_limit_log
         where identifier = v_net and endpoint = 'calendar_feed_miss' and hit_at > now() - interval '1 hour') >= 120 then
      return jsonb_build_object('status', 'rate_limited');
    end if;
    insert into public.rate_limit_log (identifier, endpoint) values (v_net, 'calendar_feed_miss');
    return jsonb_build_object('status', 'not_found');
  end if;
  if not public.check_rate_limit_window(f.id::text, 'calendar_feed_token', 60, 3600) then
    return jsonb_build_object('status', 'rate_limited');
  end if;
  -- old rate-limit rows go on a sample of live fetches (never on misses, which anyone can send)
  if random() < 0.01 then
    perform public._calendar_feed_prune();
  end if;
  if f.last_used_at is null or f.last_used_at < now() - interval '5 minutes' then
    update public.calendar_feeds set last_used_at = now() where id = f.id;
  end if;
  return jsonb_build_object('status', 'ok', 'body', public._calendar_feed_body(f.id));
end $$;

-- structural self-check: the record is initialised (LF-normalised first)
do $$
declare d text := replace(pg_get_functiondef('public.calendar_feed_ics(text,text)'::regprocedure), E'\r\n', E'\n');
begin
  if d not like '%Q45: an assigned record%' or d not like '%f := null;%' then
    raise exception 'Q45: calendar_feed_ics does not initialise the feed record';
  end if;
end $$;
