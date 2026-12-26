-- Q59: "not found" is HTTP 404, not a server crash.
--
-- WHY: 50 functions in public raised their "not found" errors with SQLSTATE P0002 (no_data_found); 41 of them app
-- logins may execute, and one more (_email_campaign_dispatch) is reached through email_campaign_send_now. PostgREST
-- answers class P0 other than P0001 with HTTP 500, so a stale id, a double click on a removed row, or an
-- integration's bad id reached the user ("something went wrong") and the logs as a server crash, and monitoring
-- counted it as one.
-- WHAT: each of them now raises its not-found case with SQLSTATE PT404, which PostgREST answers with HTTP 404, as Q51
-- (20261226060900) did with PT409. The messages are unchanged: callers match on them (for example shift_not_found,
-- calendar_feed_not_found). The two callers that matched on the code P0002 (backend/src/functions/print_document.rs
-- and supabase/functions/tenant-email-domain) accept PT404 as well, and the SQL suites that caught no_data_found from
-- these functions catch PT404. supabase/tests/not_found_is_404_regression.sql keeps any function in public from
-- raising P0002 again.
-- HOW: patched in place on the live definitions: only the errcode of a RAISE ... USING (`errcode = 'P0002'`, also
-- written `:=` or with the condition name no_data_found) becomes 'PT404' (LF-normalised first), so owner, grants,
-- SECURITY DEFINER and settings stay as they are. No function in the database catches no_data_found, so no handler
-- stops catching them. A second run changes nothing.

do $$
declare r record; d text; n int := 0;
begin
  for r in
    select p.oid, p.oid::regprocedure::text sig
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.prokind = 'f'
       and replace(pg_get_functiondef(p.oid), E'\r\n', E'\n') ~* '\merrcode\s*:?=\s*''(P0002|no_data_found)'''
     order by 2
  loop
    d := replace(pg_get_functiondef(r.oid), E'\r\n', E'\n');
    execute regexp_replace(d, '(\merrcode\s*:?=\s*)''(P0002|no_data_found)''', '\1''PT404''', 'gi');
    n := n + 1;
  end loop;
  if exists (select 1 from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
              where ns.nspname = 'public' and p.prokind = 'f'
                and replace(pg_get_functiondef(p.oid), E'\r\n', E'\n') ~* '\merrcode\s*:?=\s*''(P0002|no_data_found)''') then
    raise exception 'Q59: a function in public still raises P0002 after the patch';
  end if;
  raise notice 'Q59: % function(s) now raise not-found as PT404', n;
end $$;
