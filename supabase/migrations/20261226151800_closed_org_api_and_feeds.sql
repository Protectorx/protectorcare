-- Q57: a closed organisation's public API and its workers' calendar feeds stop serving its records; its
-- participants' and family members' feeds keep working until the purge, and their owners are told.
--
-- WHY. SEC6 (20261226060300) says that once an expired organisation's 30-day read-only window has ended ("closed"), all
-- access stops until it renews or its data is purged. Its signed-in logins are held to that by the policies and
-- triggers (caller_read_open), but two paths that run as the service role, with no signed-in login, kept serving the
-- organisation's records in every state: an integration's token for the public API (/functions/v1/public-api/v1/*)
-- still read participants, shifts and claims, and a subscribed calendar (/functions/v1/calendar-feed/<token>) still
-- received the worker's shifts or the participant's visits.
--
-- WHAT.
--   1. issue_api_token gives no new token to a closed organisation's API client: {"error": "organisation_closed"},
--      and only after the client's secret is checked, so the answer tells nobody without the secret anything about
--      the organisation. The read-only window still gets tokens (reads stay open then). The API itself (the Rust
--      route and the edge function) refuses a closed organisation's live tokens on every route, 403
--      organisation_closed, and a booking while the organisation is not open, 403 organisation_read_only.
--   2. A worker's feed of a closed organisation (calendar_feed_ics) is a calendar with no shifts, only one all-day
--      notice on the day of the fetch ("ProtectorCare calendar stopped", _calendar_feed_closed_body; not as the
--      calendar's description, which a calendar app could keep showing after a renewal). Not an error: a calendar app
--      keeps showing the last events it fetched after a failed fetch, so an error would leave the organisation's
--      records on the worker's phone; an empty calendar would clear them with no word why. The feed is not stopped:
--      if the organisation renews before its data is purged, the next fetch shows the shifts again.
--   3. A participant's or family member's feed (kind client) keeps working once the organisation has closed (owner
--      decision, 26 Dec 2026: "they chose to keep it or delete it with an in app notification"). Its owner is told
--      once, in the app, with the administrators' 7-day notice (SEC6's hourly lapse job, run_tenant_lapse_notices,
--      through _calendar_feed_closure_notices), so there is a week to choose before the window closes and the purge
--      may run: the provider's account closes after its last day; the link keeps working until the provider's records
--      are deleted (its feeds go with them), which can happen from the next day; keep it (nothing to do) or delete it
--      now (the care app's Settings, Stop this link: revoke_calendar_feed, as before). A link made after that notice
--      is told at the next run. Not told: workers; a feed its maker may no longer keep (its next fetch stops it); a
--      new link for a calendar its maker was already told about; an organisation whose purge has run (a purge turned
--      on late, or a run before the job). An organisation that renews: told again if it lapses again later. The notice
--      is the organisation's (notifications.tenant_id), so it goes with the purge too, as the feed does. A failure in
--      these notices is a warning and leaves the administrators' notices of the same run in place.
--   Everything else in a fetch (the token lookup, the maker check that stops a feed for good, the rate limits) is
--   unchanged, so an unknown token is still not_found. The read-only window serves every feed's events (reads stay
--   open then).
--
-- HOW. The three functions are patched in place, as 20261225220100 patches _calendar_feed_body, so the patch composes
-- with any other change to them: line endings are made LF first (production stores many function bodies with CRLF),
-- the text each patch replaces must occur exactly once or nothing is changed, the result is read back, and running
-- the migration again changes nothing. The functions keep their owner, grants and settings. The calendar-feed edge
-- function and the Rust route only call calendar_feed_ics, so the feeds need no deploy; the public API's checks on
-- live tokens and bookings are in its Rust route and in the public-api edge function, which needs its deploy.
-- calendar_feeds gains one nullable column (no default: no rewrite).

alter table public.calendar_feeds add column if not exists closure_notice_at timestamptz;
comment on column public.calendar_feeds.closure_notice_at is
  'Q57: when the feed''s owner (a participant or family member) was told, in the app, that the organisation''s account closes. Cleared once the organisation is open again.';

-- The body of a closed organisation's worker feed: no events of its records, only the notice.
create or replace function public._calendar_feed_closed_body(_feed_id uuid)
returns text
language plpgsql stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  f record;
  v_today date;
  v_notice constant text :=
    'This organisation''s access to ProtectorCare has ended, so this calendar no longer shows its shifts or visits. '
    || 'They show again if the organisation renews.';
begin
  select cf.id, cf.kind, cf.tenant_id into f from public.calendar_feeds cf where cf.id = _feed_id;
  v_today := (now() at time zone public.tenant_tz(f.tenant_id))::date;
  return public._ics_line('BEGIN', 'VCALENDAR') || public._ics_line('VERSION', '2.0')
      || public._ics_line('PRODID', '-//ProtectorCare//Calendar feed//EN') || public._ics_line('CALSCALE', 'GREGORIAN')
      || public._ics_line('METHOD', 'PUBLISH')
      || public._ics_line('X-WR-CALNAME', case f.kind when 'worker' then 'My shifts (ProtectorCare)' else 'Visits and appointments (ProtectorCare)' end)
      || public._ics_line('REFRESH-INTERVAL;VALUE=DURATION', 'PT1H') || public._ics_line('X-PUBLISHED-TTL', 'PT1H')
      || public._ics_line('BEGIN', 'VEVENT')
      -- stable for the feed (one notice, moved to the day of each fetch), different in every other feed
      || public._ics_line('UID', public._calendar_feed_uid(f.id, '00000000-0000-0000-0000-000000000000'::uuid))
      || public._ics_line('DTSTAMP', public._ics_utc(now()))
      || public._ics_line('DTSTART;VALUE=DATE', to_char(v_today, 'YYYYMMDD'))
      || public._ics_line('DTEND;VALUE=DATE', to_char(v_today + 1, 'YYYYMMDD'))
      || public._ics_line('SUMMARY', 'ProtectorCare calendar stopped')
      || public._ics_line('DESCRIPTION', public._ics_text(v_notice))
      || public._ics_line('TRANSP', 'TRANSPARENT')
      || public._ics_line('END', 'VEVENT')
      || public._ics_line('END', 'VCALENDAR');
end $$;
revoke all on function public._calendar_feed_closed_body(uuid) from public, anon, authenticated;
grant execute on function public._calendar_feed_closed_body(uuid) to service_role;
comment on function public._calendar_feed_closed_body(uuid) is
  'Q57: the calendar a closed organisation''s worker feed serves: no events, only a notice that it has stopped. Called by calendar_feed_ics; for the server only.';

-- Tell each participant and family member with a live feed of a lapsing organisation, once, that the provider's
-- account closes, what they may do, and when the feed ends. Run by run_tenant_lapse_notices, after the administrators'
-- notices; returns how many were told.
create or replace function public._calendar_feed_closure_notices()
returns integer
language plpgsql volatile
set search_path to 'public', 'pg_catalog'
as $$
declare
  r record;
  v_n integer := 0;
  v_provider text;
  v_last text;
begin
  -- an organisation that renewed: told again if it lapses again later
  update public.calendar_feeds cf set closure_notice_at = null
   where cf.closure_notice_at is not null and public.tenant_access_open(cf.tenant_id);
  for r in
    select cf.id, cf.tenant_id, cf.created_by, t.name as provider, w.closes_at, public.tenant_tz(cf.tenant_id) as tz,
           public._calendar_feed_is_participant(cf.client_id, cf.created_by) as own,
           public._first_name(c.preferred_name, c.name) as who,
           -- a new link for a calendar its maker was already told about (they stopped one and made another)
           exists (select 1 from public.calendar_feeds o
                    where o.tenant_id = cf.tenant_id and o.client_id = cf.client_id and o.created_by = cf.created_by
                      and o.closure_notice_at is not null) as told
      from public.calendar_feeds cf
      join public.tenants t on t.id = cf.tenant_id
      -- the organisation's administrators have had the 7-day notice of its window
      join public.tenant_lapse_windows w on w.tenant_id = cf.tenant_id and w.notice_7d_at is not null
      join public.clients c on c.id = cf.client_id
     where cf.kind = 'client' and cf.revoked_at is null and cf.closure_notice_at is null
       and not public.tenant_access_open(cf.tenant_id)
       -- never about an organisation whose records are being or have been deleted
       and not exists (select 1 from public.tenant_data_purges dp
                        where dp.purged_tenant_id = cf.tenant_id and dp.status in ('files_pending', 'purged'))
       -- only a feed its maker may still keep (one that is not is stopped at its next fetch)
       and public._calendar_feed_maker_tenant('client', cf.client_id, cf.created_by) is not distinct from cf.tenant_id
     order by cf.created_at, cf.id
     for update of cf skip locked
  loop
    if not r.told then
      v_provider := coalesce(nullif(btrim(r.provider), ''), 'Your provider');
      v_last := to_char(((r.closes_at at time zone coalesce(r.tz, 'Australia/Sydney')) - interval '1 second')::date, 'FMDD Mon YYYY');
      insert into public.notifications (tenant_id, user_id, title, message, type, link)
      values (r.tenant_id, r.created_by,
              format('%s''s ProtectorCare account %s after %s', v_provider,
                     case when r.closes_at <= now() then 'closed' else 'closes' end, v_last),
              format('%s''s ProtectorCare account %s after %s. The calendar link you made for %s visits and appointments '
                     || 'keeps working until %s''s records are deleted, which can happen from %s. To keep it, there is '
                     || 'nothing to do. To delete it now, open Settings, then Visits and appointments in your calendar, '
                     || 'and choose Stop this link.',
                     v_provider, case when r.closes_at <= now() then 'closed' else 'closes' end, v_last,
                     case when r.own then 'your' else coalesce(r.who || '''s', 'your participant''s') end,
                     v_provider,
                     -- the day after the read-only window's last day: the purge runs only once it has closed
                     to_char((r.closes_at at time zone coalesce(r.tz, 'Australia/Sydney'))::date, 'FMDD Mon YYYY')),
              'warning', null);
      v_n := v_n + 1;
    end if;
    update public.calendar_feeds set closure_notice_at = now() where id = r.id;
  end loop;
  return v_n;
exception when others then
  -- the administrators' notices of the same run stay; these are tried again next hour
  raise warning 'Q57: calendar feed closure notices were not sent this run: %', sqlerrm;
  return 0;
end $$;
revoke all on function public._calendar_feed_closure_notices() from public, anon, authenticated;
grant execute on function public._calendar_feed_closure_notices() to service_role;
comment on function public._calendar_feed_closure_notices() is
  'Q57: tells each participant and family member with a live calendar feed of a lapsing organisation, once and with its administrators'' 7-day notice, that the link keeps working until the organisation''s records are purged, and how to delete it. Run by run_tenant_lapse_notices; for the server only.';

do $$
declare
  p record;
  v_def text;
  v_n int;
begin
  for p in
    select * from (values
      (1, 'public.issue_api_token(text, text)'::regprocedure,
          E'  if not v_ok then\n    return jsonb_build_object(\'error\', \'invalid_client\');\n  end if;\n',
          E'  if not v_ok then\n    return jsonb_build_object(\'error\', \'invalid_client\');\n  end if;\n'
       || E'  -- Q57 (SEC6): no new token for a closed organisation (its read-only window has ended). Asked only after the\n'
       || E'  -- secret is checked, so the answer says nothing about an organisation to anyone without it.\n'
       || E'  if not public.tenant_read_open(c.tenant_id) then\n'
       || E'    return jsonb_build_object(\'error\', \'organisation_closed\');\n'
       || E'  end if;\n'),
      (2, 'public.calendar_feed_ics(text, text)'::regprocedure,
          E'  return jsonb_build_object(\'status\', \'ok\', \'body\', public._calendar_feed_body(f.id));\n',
          E'  -- Q57 (SEC6): once the organisation\'s read-only window has ended (closed), a worker\'s feed shows no shifts,\n'
       || E'  -- only a notice that it has stopped (they show again if the organisation renews). A participant\'s or family\n'
       || E'  -- member\'s feed keeps working until the purge (owner decision, 26 Dec 2026; _calendar_feed_closure_notices)\n'
       || E'  if f.kind = \'worker\' and not public.tenant_read_open(f.tenant_id) then\n'
       || E'    return jsonb_build_object(\'status\', \'ok\', \'body\', public._calendar_feed_closed_body(f.id));\n'
       || E'  end if;\n'
       || E'  return jsonb_build_object(\'status\', \'ok\', \'body\', public._calendar_feed_body(f.id));\n'),
      (3, 'public.run_tenant_lapse_notices()'::regprocedure,
          E'  return jsonb_build_object(\'renewed\', v_renewed, \'opened\', v_opened, \'notices\', v_notices, \'run_at\', now());\n',
          E'  -- Q57: participants and family members with a calendar feed of a lapsing organisation are told, once\n'
       || E'  return jsonb_build_object(\'renewed\', v_renewed, \'opened\', v_opened, \'notices\', v_notices, \'run_at\', now(),\n'
       || E'                            \'calendar_feed_notices\', public._calendar_feed_closure_notices());\n')
    ) v(ord, fn, old_text, new_text)
    order by ord
  loop
    v_def := replace(pg_get_functiondef(p.fn), E'\r\n', E'\n');
    if position(p.new_text in v_def) > 0 then
      continue;  -- already applied
    end if;
    v_n := (length(v_def) - length(replace(v_def, p.old_text, ''))) / length(p.old_text);
    if v_n <> 1 then
      raise exception 'Q57: % holds the text it patches % time(s), expected 1; nothing was changed', p.fn, v_n;
    end if;
    execute replace(v_def, p.old_text, p.new_text);
    v_def := replace(pg_get_functiondef(p.fn), E'\r\n', E'\n');
    if position(p.new_text in v_def) = 0 then
      raise exception 'Q57: % did not read back as patched; nothing was changed', p.fn;
    end if;
  end loop;
  -- run the new body once, so one that doesn't plan fails here rather than on a feed fetch (an unknown feed is fine)
  perform public._calendar_feed_closed_body(gen_random_uuid());
end $$;
