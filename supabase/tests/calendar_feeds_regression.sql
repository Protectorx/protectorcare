-- 20261224152500_calendar_feeds_telehealth: private calendar feeds (ICS) opened by a token, and telehealth links.
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   F  who may make a feed: the worker for their own shifts; the participant, or a family member with full access, for
--      the participant's calendar. Nobody else: not staff, another worker, another organisation, a care-only family
--      member, a viewer, anon. The token is long and random, shown once, and only its hash is kept; no client role
--      reads the table. Who lists links: staff see all of a calendar's, a maker their own
--   I  what a feed holds: only its calendar's events, in the window, as RFC 5545 (CRLF, escaped, folded to 75 octets
--      with multibyte text); a first name and the suburb, never a full name or a street address; times in UTC from the
--      organisation's timezone (Sydney and Perth); UIDs per feed, never record ids; cancelled visits as CANCELLED and
--      "Cancelled:"; no meeting link and no clinic details; a client's feed has its visits and confirmed appointments
--   R  revocation and not-found: a replaced, revoked, unknown or malformed token all answer exactly not_found; who may
--      stop a feed; the server function is the service role's only
--   R0 (Q45) the first call of the session with a malformed token answers not_found and counts as a miss (in a fresh
--      session the old unassigned-record error answered 503 and rolled the miss back)
--   L  rate limits: a live feed per feed; misses per network, after the lookup (a busy network still gets live feeds);
--      making links per person
--   M  a feed lives only while its maker may keep it: a family member withdrawn, inactive, unapproved, expired, moved to
--      care-only or of another organisation; a participant unlinked or suspended; a worker deactivated, deleted,
--      suspended from the worker app or moved to another organisation; a deleted client: not_found, and stopped for
--      good (audited); staff can stop a feed whatever state its worker is in; the participant sees and stops every
--      link of their calendar, a family member only their own
--   T  telehealth links: https only; a worker cannot set one; an appointment's link is in its own table, which no
--      client role reads (only staff, through two functions); the worker app gives the session worker their own current
--      shift's link only; the portal lists the coming video calls for the participant and full-access family only
--   H  (P11B) a staff login with no organisation is refused on every staff path (no fail-open on a null tenant); the
--      ICS helpers are the server's only (anon and authenticated cannot run them)
--   S  (CAL1, 20261225220100) where the support happens: a shift held at a service location (#182) names that place
--      (suburb and postcode) in both feeds, as the phone does, and nothing of the participant's address; a postcode
--      alone; escaped text; a video call still says so; the reason is never sent; a home shift keeps the suburb; a
--      place the office clears goes back to the suburb; the migration's patch applies once to a CRLF copy of the
--      function as it was, ends exactly as the migration left it, and again is a no-op
--   A  the audit actions are server-only

\set ON_ERROR_STOP on
begin;

create temp table cf_ids (k text primary key, v uuid) on commit drop;
create temp table cf_tok (k text primary key, v text) on commit drop;
create function pg_temp.cf(k text) returns uuid language sql stable as $f$ select v from cf_ids where cf_ids.k = $1 $f$;
create function pg_temp.ct(k text) returns text language sql stable as $f$ select v from cf_tok where cf_tok.k = $1 $f$;

-- runs p_sql as a signed-in user (as anon when p_uid is null): 'ok:<first column>' or 'err:<message>'
create function pg_temp.cf_as(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text;
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql into v;
    v := 'ok:' || coalesce(v, '');
  exception when others then
    v := 'err:' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- serves a feed as the service role, as the wrappers do
create function pg_temp.cf_serve(p_token text, p_net text default 'net-1') returns jsonb
language plpgsql as $f$
declare v jsonb;
begin
  perform set_config('role', 'service_role', true);
  v := public.calendar_feed_ics(p_token, p_net);
  perform set_config('role', 'postgres', true);
  reset role;
  return v;
end $f$;

-- whether a feed (by its token) holds an event (by fixture key), by the event's per-feed UID
create function pg_temp.cf_in(p_body text, p_token text, p_key text) returns boolean
language sql stable as $f$
  select position('UID:' || public._calendar_feed_uid(
           (select id from public.calendar_feeds where token_hash = encode(digest(p_token, 'sha256'), 'hex')), pg_temp.cf(p_key))
         in p_body) > 0
$f$;
-- one event's lines, by its per-feed UID
create function pg_temp.cf_event(p_body text, p_token text, p_key text) returns text
language sql stable as $f$
  select string_agg(e, '') from regexp_split_to_table(p_body, 'BEGIN:VEVENT') e
   where position('UID:' || public._calendar_feed_uid(
           (select id from public.calendar_feeds where token_hash = encode(digest(p_token, 'sha256'), 'hex')), pg_temp.cf(p_key))
         in e) > 0
$f$;

-- (S) 20261225220100's patch of _calendar_feed_body, as that migration runs it (a change there is made here too).
-- Returns 'applied' or 'already'.
create function pg_temp.cf_cal1_patch() returns text
language plpgsql as $f$
declare
  v_fn constant regprocedure := 'public._calendar_feed_body(uuid)'::regprocedure;
  v_old constant text := E'           nullif(btrim(c.city), \'\') as suburb\n';
  v_new constant text :=
       E'           -- where the support happens, as the phone shows it (20261225094200): the shift\'s service location\n'
    || E'           -- (suburb and postcode) when it has one, otherwise the participant\'s suburb\n'
    || E'           coalesce(case when s.service_postcode is not null\n'
    || E'                         then nullif(concat_ws(\' \', nullif(btrim(s.service_locality), \'\'), s.service_postcode), \'\') end,\n'
    || E'                    nullif(btrim(c.city), \'\')) as suburb\n';
  v_def text;
  v_n int;
begin
  v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
  if position(v_new in v_def) > 0 then
    return 'already';
  end if;
  v_n := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
  if v_n <> 1 then
    raise exception 'CAL1: _calendar_feed_body holds the participant''s-suburb line % time(s), expected 1; nothing was changed', v_n;
  end if;
  execute replace(v_def, v_old, v_new);
  v_def := replace(pg_get_functiondef(v_fn), E'\r\n', E'\n');
  if position(v_new in v_def) = 0 or position(v_old in v_def) > 0 then
    raise exception 'CAL1: _calendar_feed_body did not read back as patched; nothing was changed';
  end if;
  perform public._calendar_feed_body(gen_random_uuid());
  return 'applied';
end $f$;

-- a fixture change, written as the owner with triggers off (as the fixtures are)
create function pg_temp.cf_fixture(p_sql text) returns void
language plpgsql as $f$
begin
  perform set_config('session_replication_role', 'replica', true);
  execute p_sql;
  perform set_config('session_replication_role', 'origin', true);
end $f$;

create function pg_temp.cf_eq(p_label text, p_got text, p_expected text) returns text
language sql immutable as $f$
  select case when p_got is not distinct from p_expected then ''
              else format('[%s: got %s, expected %s] ', p_label, coalesce(p_got, '<null>'), coalesce(p_expected, '<null>')) end
$f$;

create function pg_temp.cf_re(p_label text, p_got text, p_re text) returns text
language sql immutable as $f$
  select case when coalesce(p_got, '') ~ p_re then ''
              else format('[%s: got %s, expected to match %s] ', p_label, coalesce(left(p_got, 300), '<null>'), p_re) end
$f$;

-- Q45: the FIRST call of this session is a malformed token ('pcf_' with the wrong length). It must answer not_found
-- and count as a miss — the unassigned-record error only surfaced in a fresh session (PL/pgSQL plans the record's
-- fields when the statement first runs), so this probe must sit before any live feed is served below.
do $$
declare v jsonb;
begin
  v := pg_temp.cf_serve('pcf_notarealtoken', 'net-q45');
  if v is distinct from '{"status": "not_found"}'::jsonb then
    raise exception 'Q45: a malformed token answered %, expected not_found', coalesce(v::text, '<null>');
  end if;
  if not exists (select 1 from public.rate_limit_log where identifier = 'net-q45' and endpoint = 'calendar_feed_miss') then
    raise exception 'Q45: the malformed token was not counted as a miss';
  end if;
end $$;

-- fixtures, written as the owner with triggers off
do $$
declare
  tA uuid := gen_random_uuid(); tB uuid := gen_random_uuid(); k text; v_today date; v_tok text;
begin
  set local session_replication_role = replica;
  insert into cf_ids values ('tA', tA), ('tB', tB);
  insert into public.tenants (id, name, slug, timezone) values
    (tA, 'CF Care', 'cf-a-' || substr(md5(random()::text), 1, 10), 'Australia/Sydney'),
    (tB, 'CF West', 'cf-b-' || substr(md5(random()::text), 1, 10), 'Australia/Perth');
  foreach k in array array['mgrA', 'mgrB', 'viewA', 'w1', 'w2', 'wB', 'pA', 'famFull', 'famCare', 'famX', 'mgrNone'] loop
    insert into cf_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.cf(k), 'authenticated', 'authenticated', k || '-' || pg_temp.cf(k) || '@cf.test', now(), now());
    -- portal logins (participant, family) are tenant-less, as portal set-up leaves them
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.cf(k), case when k in ('pA', 'famFull', 'famCare', 'famX', 'mgrNone') then null when k in ('mgrB', 'wB') then tB else tA end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.cf('mgrA'), 'manager'), (pg_temp.cf('mgrB'), 'manager'), (pg_temp.cf('viewA'), 'viewer'),
    (pg_temp.cf('w1'), 'employee'), (pg_temp.cf('w2'), 'employee'), (pg_temp.cf('wB'), 'employee'),
    (pg_temp.cf('pA'), 'client'), (pg_temp.cf('famFull'), 'family'), (pg_temp.cf('famCare'), 'family'), (pg_temp.cf('famX'), 'family'),
    -- (P11B) a manager whose profile has no organisation
    (pg_temp.cf('mgrNone'), 'manager');
  foreach k in array array['e1', 'e2', 'eB'] loop
    insert into cf_ids values (k, gen_random_uuid());
    insert into public.employees (id, tenant_id, full_name, is_active, user_id)
    values (pg_temp.cf(k), case when k = 'eB' then tB else tA end,
            case k when 'e1' then 'Wendy Worker' when 'e2' then 'Walter Second' else 'Wes West' end, true,
            case k when 'e1' then pg_temp.cf('w1') when 'e2' then pg_temp.cf('w2') else pg_temp.cf('wB') end);
  end loop;
  insert into cf_ids values ('cA', gen_random_uuid()), ('cA2', gen_random_uuid()), ('cB', gen_random_uuid());
  insert into public.clients (id, tenant_id, name, preferred_name, address, city, segment, user_id) values
    (pg_temp.cf('cA'), tA, 'Alice Smithers', null, '12 Secret Street', 'Newtown', 'ndis', pg_temp.cf('pA')),
    (pg_temp.cf('cA2'), tA, 'Bruno Otherclient', repeat('É', 40), '9 Hidden Road', 'Glebe; Point, West', 'ndis', null),
    (pg_temp.cf('cB'), tB, 'Carla West', null, '1 West Way', 'Perth', 'ndis', null);
  insert into public.family_portal_users (tenant_id, client_id, email, name, user_id, is_active, approval_status, access_scope)
  values (tA, pg_temp.cf('cA'), 'fam-full@cf.test', 'Fay Family', pg_temp.cf('famFull'), true, 'approved', 'full'),
         (tA, pg_temp.cf('cA'), 'fam-care@cf.test', 'Cal Care', pg_temp.cf('famCare'), true, 'approved', 'care'),
         -- a family row for cA under another organisation (as only bad data could): no feed of cA from it
         (tB, pg_temp.cf('cA'), 'fam-x@cf.test', 'Xan Other', pg_temp.cf('famX'), true, 'approved', 'full');

  v_today := (now() at time zone 'Australia/Sydney')::date;
  insert into cf_ids select x, gen_random_uuid() from unnest(array['s_tomorrow', 's_past', 's_cancel', 's_far', 's_other',
    's_e2', 's_tele', 's_b', 's_cross', 's_draft', 's_cxl_noted', 'appt_ok', 'appt_draft', 'appt_cross',
    's_away', 's_away_pc', 's_away_esc', 's_away_tele']) x;
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, telehealth_url) values
    (pg_temp.cf('s_tomorrow'), tA, pg_temp.cf('cA'), pg_temp.cf('e1'), v_today + 1, '09:00', '11:00', 'scheduled', null),
    (pg_temp.cf('s_past'), tA, pg_temp.cf('cA'), pg_temp.cf('e1'), v_today - 5, '13:00', '15:00', 'completed', null),
    (pg_temp.cf('s_cancel'), tA, pg_temp.cf('cA'), pg_temp.cf('e1'), v_today + 2, '09:00', '10:00', 'cancelled', null),
    (pg_temp.cf('s_far'), tA, pg_temp.cf('cA'), pg_temp.cf('e1'), v_today + 200, '09:00', '10:00', 'scheduled', null),
    (pg_temp.cf('s_other'), tA, pg_temp.cf('cA2'), pg_temp.cf('e1'), v_today + 3, '09:00', '10:00', 'scheduled', null),
    (pg_temp.cf('s_e2'), tA, pg_temp.cf('cA'), pg_temp.cf('e2'), v_today + 4, '09:00', '10:00', 'scheduled', null),
    (pg_temp.cf('s_tele'), tA, pg_temp.cf('cA'), pg_temp.cf('e1'), v_today + 1, '14:00', '15:00', 'scheduled', 'https://meet.example.com/room-1'),
    (pg_temp.cf('s_b'), tB, pg_temp.cf('cB'), pg_temp.cf('eB'), v_today + 1, '09:00', '10:00', 'scheduled', null),
    -- a row that names e1 in another organisation (as only bad data could): never in e1's feed
    (pg_temp.cf('s_cross'), tB, pg_temp.cf('cB'), pg_temp.cf('e1'), v_today + 1, '11:00', '12:00', 'scheduled', null),
    (pg_temp.cf('s_draft'), tA, pg_temp.cf('cA'), pg_temp.cf('e1'), v_today + 5, '09:00', '10:00', 'draft', 'https://meet.example.com/draft'),
    (pg_temp.cf('s_cxl_noted'), tA, pg_temp.cf('cA'), pg_temp.cf('e1'), v_today + 6, '09:00', '10:00', 'cancelled', null);
  -- (S) shifts held at a service location (#182)
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, telehealth_url,
                                    service_postcode, service_locality, service_location_reason) values
    (pg_temp.cf('s_away'), tA, pg_temp.cf('cA'), pg_temp.cf('e1'), v_today + 7, '09:00', '10:00', 'scheduled', null,
     '4825', 'Mount Isa', 'Participant is on a family visit in Mount Isa this week'),
    (pg_temp.cf('s_away_pc'), tA, pg_temp.cf('cA'), pg_temp.cf('e1'), v_today + 8, '09:00', '10:00', 'scheduled', null, '2000', '  ', null),
    (pg_temp.cf('s_away_esc'), tA, pg_temp.cf('cA2'), pg_temp.cf('e1'), v_today + 9, '09:00', '10:00', 'scheduled', null,
     '4825', 'Isa; North, East', null),
    -- (another participant's, so the T checks' list of cA's video calls is unchanged)
    (pg_temp.cf('s_away_tele'), tA, pg_temp.cf('cA2'), pg_temp.cf('e1'), v_today + 10, '09:00', '10:00', 'scheduled',
     'https://meet.example.com/room-2', '4825', 'Mount Isa', 'Video call with family in Mount Isa');
  -- the portal shows a cancelled visit when its cancellation is recorded
  insert into public.shift_cancellations (tenant_id, shift_id, worker_pay_outcome, worker_pay_window_hours, claim_outcome)
  values (tA, pg_temp.cf('s_cxl_noted'), 'not_payable', 0, 'not_claimable');
  insert into public.clinical_appointments (id, tenant_id, client_id, clinic_name, discipline, clinic_address, appointment_start,
                                            appointment_end, state) values
    (pg_temp.cf('appt_ok'), tA, pg_temp.cf('cA'), 'Clinic, Inc; East', 'physio', '5 Clinic Lane, Newtown',
     now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed'),
    (pg_temp.cf('appt_draft'), tA, pg_temp.cf('cA'), 'Draft Clinic', 'physio', '7 Draft St',
     now() + interval '4 days', now() + interval '4 days 1 hour', 'draft'),
    -- an appointment naming cA in another organisation (bad data): never in cA's feed
    (pg_temp.cf('appt_cross'), tB, pg_temp.cf('cA'), 'Cross Clinic', 'physio', '8 Cross St',
     now() + interval '3 days', now() + interval '3 days 1 hour', 'confirmed');

  set local session_replication_role = origin;
  select session_token into v_tok from public.worker_mobile_issue_session(pg_temp.cf('e1'), '{}'::jsonb);
  insert into cf_tok values ('m_e1', v_tok);
end $$;

do $$
declare
  fails text := '';
  v text; v_j jsonb; v_n int; v_tok text; v_tok2 text; v_body text; v_id uuid; v_ev text;
  tA uuid := pg_temp.cf('tA');
  mgrA uuid := pg_temp.cf('mgrA'); mgrB uuid := pg_temp.cf('mgrB'); viewA uuid := pg_temp.cf('viewA');
  w1 uuid := pg_temp.cf('w1'); w2 uuid := pg_temp.cf('w2'); wB uuid := pg_temp.cf('wB');
  pA uuid := pg_temp.cf('pA'); famFull uuid := pg_temp.cf('famFull'); famCare uuid := pg_temp.cf('famCare');
  e1 uuid := pg_temp.cf('e1'); e2 uuid := pg_temp.cf('e2'); eB uuid := pg_temp.cf('eB'); cA uuid := pg_temp.cf('cA');
begin
  -- ===================================================================== F: who may make a feed
  v := pg_temp.cf_as(w1, format('select (public.create_calendar_feed(%L, %L))->>%L', 'worker', e1, 'token'));
  fails := fails || coalesce(pg_temp.cf_re('F1 the worker makes their own feed; the token is long and random', v, '^ok:pcf_[A-Za-z0-9_-]{43}$'), '[calendar_feeds_regression.sql F1 failure (message had a NULL part)]');
  v_tok := substr(v, 4);
  select count(*) into v_n from public.calendar_feeds where token_hash = encode(digest(v_tok, 'sha256'), 'hex') and employee_id = e1;
  fails := fails || coalesce(pg_temp.cf_eq('F2 only its hash is kept', v_n::text, '1'), '[calendar_feeds_regression.sql F2 failure (message had a NULL part)]');
  select count(*) into v_n from public.calendar_feeds f where to_jsonb(f)::text like '%' || v_tok || '%';
  fails := fails || coalesce(pg_temp.cf_eq('F2b the token itself is nowhere in the table', v_n::text, '0'), '[calendar_feeds_regression.sql F2b failure (message had a NULL part)]');
  v := pg_temp.cf_as(w1, format('select public.create_calendar_feed(%L, %L)::text', 'worker', e2));
  fails := fails || coalesce(pg_temp.cf_re('F3 not for another worker', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F3 failure (message had a NULL part)]');
  v := pg_temp.cf_as(w1, format('select public.create_calendar_feed(%L, %L)::text', 'client', cA));
  fails := fails || coalesce(pg_temp.cf_re('F3b nor a client''s, as a worker', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F3b failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('select public.create_calendar_feed(%L, %L)::text', 'worker', e2));
  fails := fails || coalesce(pg_temp.cf_re('F4 staff do not make links, for a worker', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F4 failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('select public.create_calendar_feed(%L, %L)::text', 'client', cA));
  fails := fails || coalesce(pg_temp.cf_re('F4b nor for a client', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F4b failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrB, format('select public.create_calendar_feed(%L, %L)::text', 'worker', e1));
  fails := fails || coalesce(pg_temp.cf_re('F4c nor another organisation''s staff', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F4c failure (message had a NULL part)]');
  v := pg_temp.cf_as(pA, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'token'));
  fails := fails || coalesce(pg_temp.cf_re('F5 the participant makes one for their calendar', v, '^ok:pcf_'), '[calendar_feeds_regression.sql F5 failure (message had a NULL part)]');
  insert into cf_tok values ('pA', substr(v, 4));
  v := pg_temp.cf_as(famFull, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'token'));
  fails := fails || coalesce(pg_temp.cf_re('F5b so does a family member with full access', v, '^ok:pcf_'), '[calendar_feeds_regression.sql F5b failure (message had a NULL part)]');
  insert into cf_tok values ('fam', substr(v, 4));
  fails := fails || coalesce(pg_temp.cf_eq('F5c and the participant''s own link still works', pg_temp.cf_serve(pg_temp.ct('pA'))->>'status', 'ok'), '[calendar_feeds_regression.sql F5c failure (message had a NULL part)]');
  v := pg_temp.cf_as(famCare, format('select public.create_calendar_feed(%L, %L)::text', 'client', cA));
  fails := fails || coalesce(pg_temp.cf_re('F6 not a care-only family member', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F6 failure (message had a NULL part)]');
  v := pg_temp.cf_as(famFull, format('select public.create_calendar_feed(%L, %L)::text', 'client', pg_temp.cf('cA2')));
  fails := fails || coalesce(pg_temp.cf_re('F6b nor a family member for another client', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F6b failure (message had a NULL part)]');
  v := pg_temp.cf_as(pg_temp.cf('famX'), format('select public.create_calendar_feed(%L, %L)::text', 'client', cA));
  fails := fails || coalesce(pg_temp.cf_re('F6c nor a family row of another organisation', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F6c failure (message had a NULL part)]');
  v := pg_temp.cf_as(viewA, format('select public.create_calendar_feed(%L, %L)::text', 'worker', e1));
  fails := fails || coalesce(pg_temp.cf_re('F7 not a viewer', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F7 failure (message had a NULL part)]');
  v := pg_temp.cf_as(null, format('select public.create_calendar_feed(%L, %L)::text', 'worker', e1));
  fails := fails || coalesce(pg_temp.cf_re('F8 not anon', v, '^err:permission denied'), '[calendar_feeds_regression.sql F8 failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, 'select count(*)::text from public.calendar_feeds');
  fails := fails || coalesce(pg_temp.cf_re('F9 no client role reads the table, staff included', v, '^err:permission denied'), '[calendar_feeds_regression.sql F9 failure (message had a NULL part)]');
  v := pg_temp.cf_as(w1, format('select public.calendar_feeds_for(%L, %L)::text', 'worker', e1));
  fails := fails || coalesce(pg_temp.cf_re('F10 the list shows a hint, never the token', v, '^ok:\[\{.*"hint": "' || right(v_tok, 4) || '"'), '[calendar_feeds_regression.sql F10 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('F10b', (position(v_tok in v) = 0)::text, 'true'), '[calendar_feeds_regression.sql F10b failure (message had a NULL part)]');
  v := pg_temp.cf_as(pA, format('select string_agg((x->>%L), %L) from jsonb_array_elements(public.calendar_feeds_for(%L, %L)) x', 'mine', ',', 'client', cA));
  fails := fails || coalesce(pg_temp.cf_eq('F10c the participant sees every link of their calendar, theirs first', v, 'ok:true,false'), '[calendar_feeds_regression.sql F10c failure (message had a NULL part)]');
  v := pg_temp.cf_as(famFull, format('select string_agg((x->>%L), %L) from jsonb_array_elements(public.calendar_feeds_for(%L, %L)) x', 'mine', ',', 'client', cA));
  fails := fails || coalesce(pg_temp.cf_eq('F10h a family member sees their own only', v, 'ok:true'), '[calendar_feeds_regression.sql F10h failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('select jsonb_array_length(public.calendar_feeds_for(%L, %L))::text', 'client', cA));
  fails := fails || coalesce(pg_temp.cf_eq('F10d staff see every link of the calendar', v, 'ok:2'), '[calendar_feeds_regression.sql F10d failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('select jsonb_array_length(public.calendar_feeds_for(%L, %L))::text', 'worker', e1));
  fails := fails || coalesce(pg_temp.cf_eq('F10e and a worker''s', v, 'ok:1'), '[calendar_feeds_regression.sql F10e failure (message had a NULL part)]');
  v := pg_temp.cf_as(w2, format('select public.calendar_feeds_for(%L, %L)::text', 'worker', e1));
  fails := fails || coalesce(pg_temp.cf_re('F10f another worker sees none of them', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F10f failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrB, format('select public.calendar_feeds_for(%L, %L)::text', 'client', cA));
  fails := fails || coalesce(pg_temp.cf_re('F10g nor another organisation', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql F10g failure (message had a NULL part)]');

  -- ===================================================================== I: what a feed holds
  v_j := pg_temp.cf_serve(v_tok);
  v_body := v_j->>'body';
  fails := fails || coalesce(pg_temp.cf_eq('I1 the worker''s feed is served', v_j->>'status', 'ok'), '[calendar_feeds_regression.sql I1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_re('I1b as an iCalendar with CRLF lines', v_body, '^BEGIN:VCALENDAR\r\nVERSION:2.0\r\n.*END:VCALENDAR\r\n$'), '[calendar_feeds_regression.sql I1b failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('I1c its own shifts in the window, not others''',
    concat_ws(',', pg_temp.cf_in(v_body, v_tok, 's_tomorrow'), pg_temp.cf_in(v_body, v_tok, 's_past'), pg_temp.cf_in(v_body, v_tok, 's_other'),
                   pg_temp.cf_in(v_body, v_tok, 's_e2'), pg_temp.cf_in(v_body, v_tok, 's_far'), pg_temp.cf_in(v_body, v_tok, 's_b'),
                   pg_temp.cf_in(v_body, v_tok, 's_cross'), pg_temp.cf_in(v_body, v_tok, 's_draft')),
    't,t,t,f,f,f,f,f'), '[calendar_feeds_regression.sql I1c failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('I1d UIDs are the feed''s own, never a record id',
    (position(pg_temp.cf('s_tomorrow')::text in v_body) = 0 and position(pg_temp.cf('s_tele')::text in v_body) = 0)::text, 'true'), '[calendar_feeds_regression.sql I1d failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('I2 a first name and the suburb, never the full name or the street',
    concat_ws(',', (position('Shift with Alice' in v_body) > 0), (position('LOCATION:Newtown' in v_body) > 0),
                   (position('Smithers' in v_body) > 0), (position('Secret Street' in v_body) > 0),
                   (position('Otherclient' in v_body) > 0), (position('Hidden Road' in v_body) > 0)),
    't,t,f,f,f,f'), '[calendar_feeds_regression.sql I2 failure (message had a NULL part)]');
  v_ev := pg_temp.cf_event(v_body, v_tok, 's_tele');
  fails := fails || coalesce(pg_temp.cf_eq('I3 a video call says so, without its link',
    concat_ws(',', (position('LOCATION:Video call' in v_ev) > 0), (position('DESCRIPTION:Video call: open ProtectorCare to join.' in v_ev) > 0),
                   (position('meet.example.com' in v_body) > 0), (position(E'\r\nURL' in v_body) > 0)),
    't,t,f,f'), '[calendar_feeds_regression.sql I3 failure (message had a NULL part)]');
  v_ev := pg_temp.cf_event(v_body, v_tok, 's_cancel');
  fails := fails || coalesce(pg_temp.cf_eq('I3b a cancelled shift is CANCELLED and says so',
    concat_ws(',', (position('STATUS:CANCELLED' in v_ev) > 0), (position('SUMMARY:Cancelled: Shift with Alice' in v_ev) > 0),
                   (position('STATUS:CANCELLED' in coalesce(pg_temp.cf_event(v_body, v_tok, 's_tomorrow'), '')) > 0)),
    't,t,f'), '[calendar_feeds_regression.sql I3b failure (message had a NULL part)]');
  -- computed here, not with _ics_utc, so a wrong conversion there cannot hide
  select to_char(((s.shift_date + s.start_time) at time zone 'Australia/Sydney') at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"') into v from public.client_shifts s where s.id = pg_temp.cf('s_tomorrow');
  fails := fails || coalesce(pg_temp.cf_eq('I6 a Sydney shift starts at its UTC time',
    (position('DTSTART:' || v || E'\r\n' in coalesce(pg_temp.cf_event(v_body, v_tok, 's_tomorrow'), '')) > 0)::text, 'true'), '[calendar_feeds_regression.sql I6 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('I5b text is escaped (a comma and a semicolon in a suburb)',
    (position('LOCATION:Glebe\; Point\, West' in v_body) > 0)::text, 'true'), '[calendar_feeds_regression.sql I5b failure (message had a NULL part)]');
  select max(octet_length(l)) into v_n from regexp_split_to_table(v_body, E'\r\n') l;
  fails := fails || coalesce(pg_temp.cf_eq('I5 no line is longer than 75 octets, multibyte text included',
    ((v_n <= 75) and position(E'\r\n ' in pg_temp.cf_event(v_body, v_tok, 's_other')) > 0)::text, 'true'), '[calendar_feeds_regression.sql I5 failure (message had a NULL part)]');
  v := pg_temp.cf_as(wB, format('select (public.create_calendar_feed(%L, %L))->>%L', 'worker', eB, 'token'));
  v_tok2 := substr(v, 4);
  -- computed here, not with _ics_utc, so a wrong conversion there cannot hide
  select to_char(((s.shift_date + s.start_time) at time zone 'Australia/Perth') at time zone 'UTC', 'YYYYMMDD"T"HH24MISS"Z"') into v from public.client_shifts s where s.id = pg_temp.cf('s_b');
  fails := fails || coalesce(pg_temp.cf_eq('I6b a Perth shift starts at its UTC time, in its own organisation''s feed',
    (position('DTSTART:' || v || E'\r\n' in coalesce(pg_temp.cf_event(pg_temp.cf_serve(v_tok2)->>'body', v_tok2, 's_b'), '')) > 0)::text, 'true'), '[calendar_feeds_regression.sql I6b failure (message had a NULL part)]');
  v_j := pg_temp.cf_serve(pg_temp.ct('pA'));
  v_body := v_j->>'body';
  fails := fails || coalesce(pg_temp.cf_eq('I4 the client''s feed: its visits and confirmed appointments, worker by first name',
    concat_ws(',', pg_temp.cf_in(v_body, pg_temp.ct('pA'), 's_tomorrow'), pg_temp.cf_in(v_body, pg_temp.ct('pA'), 's_e2'),
                   pg_temp.cf_in(v_body, pg_temp.ct('pA'), 's_other'), pg_temp.cf_in(v_body, pg_temp.ct('pA'), 'appt_ok'),
                   pg_temp.cf_in(v_body, pg_temp.ct('pA'), 'appt_draft'), (position('Support visit with Wendy' in v_body) > 0),
                   (position('Worker' in v_body) > 0), pg_temp.cf_in(v_body, pg_temp.ct('pA'), 'appt_cross'),
                   pg_temp.cf_in(v_body, pg_temp.ct('pA'), 's_draft')),
    't,t,f,t,f,t,f,f,f'), '[calendar_feeds_regression.sql I4 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('I4b an appointment shows no clinic, discipline or address',
    concat_ws(',', (position('SUMMARY:Clinic appointment' in pg_temp.cf_event(v_body, pg_temp.ct('pA'), 'appt_ok')) > 0),
                   (position('Inc' in v_body) > 0), (position('Clinic Lane' in v_body) > 0), (position('hysio' in v_body) > 0)),
    't,f,f,f'), '[calendar_feeds_regression.sql I4b failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('I4d a participant sees a cancellation the portal shows, not one it does not',
    concat_ws(',', pg_temp.cf_in(v_body, pg_temp.ct('pA'), 's_cxl_noted'), pg_temp.cf_in(v_body, pg_temp.ct('pA'), 's_cancel'),
                   (position('STATUS:CANCELLED' in coalesce(pg_temp.cf_event(v_body, pg_temp.ct('pA'), 's_cxl_noted'), '')) > 0)),
    't,f,t'), '[calendar_feeds_regression.sql I4d failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('I7 first names, "Surname, Given" included',
    concat_ws(',', public._first_name(null, 'Smithers, Alice'), public._first_name('Ally', 'Alice Smithers'), public._first_name(null, 'Alice Smithers')),
    'Alice,Ally,Alice'), '[calendar_feeds_regression.sql I7 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('I4c the same visit has a different UID in each feed',
    (pg_temp.cf_event(v_body, pg_temp.ct('pA'), 's_tomorrow') is not null
     and not pg_temp.cf_in(v_body, v_tok, 's_tomorrow'))::text, 'true'), '[calendar_feeds_regression.sql I4c failure (message had a NULL part)]');

  -- ===================================================================== S: (CAL1) where the support happens
  v_body := pg_temp.cf_serve(v_tok)->>'body';
  v_ev := pg_temp.cf_event(v_body, v_tok, 's_away');
  fails := fails || coalesce(pg_temp.cf_eq('S1 a shift held at a service location names that place, not the participant''s suburb',
    concat_ws(',', (position(E'\r\nLOCATION:Mount Isa 4825\r\n' in coalesce(v_ev, '')) > 0), (position('Newtown' in coalesce(v_ev, '')) > 0),
                   (position('Secret Street' in coalesce(v_ev, '')) > 0)),
    't,f,f'), '[calendar_feeds_regression.sql S1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('S2 a postcode alone; text escaped; a video call still says so',
    concat_ws(',', (position(E'\r\nLOCATION:2000\r\n' in coalesce(pg_temp.cf_event(v_body, v_tok, 's_away_pc'), '')) > 0),
                   (position(E'\r\nLOCATION:Isa\\; North\\, East 4825\r\n' in coalesce(pg_temp.cf_event(v_body, v_tok, 's_away_esc'), '')) > 0),
                   (position(E'\r\nLOCATION:Video call\r\n' in coalesce(pg_temp.cf_event(v_body, v_tok, 's_away_tele'), '')) > 0),
                   (position('Mount Isa' in coalesce(pg_temp.cf_event(v_body, v_tok, 's_away_tele'), '')) > 0)),
    't,t,t,f'), '[calendar_feeds_regression.sql S2 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('S3 a home shift keeps the participant''s suburb',
    (position(E'\r\nLOCATION:Newtown\r\n' in coalesce(pg_temp.cf_event(v_body, v_tok, 's_tomorrow'), '')) > 0)::text, 'true'), '[calendar_feeds_regression.sql S3 failure (message had a NULL part)]');
  v := pg_temp.cf_serve(pg_temp.ct('pA'))->>'body';
  v_ev := pg_temp.cf_event(v, pg_temp.ct('pA'), 's_away');
  fails := fails || coalesce(pg_temp.cf_eq('S4 the participant''s feed names the place too',
    concat_ws(',', (position(E'\r\nLOCATION:Mount Isa 4825\r\n' in coalesce(v_ev, '')) > 0), (position('Newtown' in coalesce(v_ev, '')) > 0),
                   (position('Secret Street' in v) > 0)),
    't,f,f'), '[calendar_feeds_regression.sql S4 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('S5 the reason for the place is never sent',
    concat_ws(',', (position('family visit' in v_body) > 0), (position('family visit' in v) > 0),
                   (position('Video call with family' in v_body) > 0), (position('Video call with family' in v) > 0)),
    'f,f,f,f'), '[calendar_feeds_regression.sql S5 failure (message had a NULL part)]');
  -- S6: the migration's patch on a CRLF copy of the function as it was before it (production stores many bodies with CRLF)
  declare
    v_def text := replace(pg_get_functiondef('public._calendar_feed_body(uuid)'::regprocedure), E'\r\n', E'\n');
    v_old text := E'           nullif(btrim(c.city), \'\') as suburb\n';
    v_anchor text := E'           -- where the support happens, as the phone shows it (20261225094200)';
    v_md5 text;
    v_d0 text := pg_get_functiondef('public._calendar_feed_body(uuid)'::regprocedure);  -- as the migration left it
  begin
    fails := fails || coalesce(pg_temp.cf_eq('S6a the patch finds the migration''s result already applied',
      pg_temp.cf_cal1_patch(), 'already'), '[calendar_feeds_regression.sql S6a failure (message had a NULL part)]');
    v_def := regexp_replace(v_def, E'           -- where the support happens, as the phone shows it \\(20261225094200\\).*?\\) as suburb\n', v_old);
    execute replace(v_def, E'\n', E'\r\n');
    v_def := pg_get_functiondef('public._calendar_feed_body(uuid)'::regprocedure);
    fails := fails || coalesce(pg_temp.cf_eq('S6 the probe stored the function as it was, with CRLF',
      concat_ws(',', (position(E'\r\n' in v_def) > 0), (position(v_anchor in v_def) > 0),
                     (position(E'\r\nLOCATION:Newtown\r\n' in coalesce(pg_temp.cf_event(pg_temp.cf_serve(v_tok)->>'body', v_tok, 's_away'), '')) > 0)),
      't,f,t'), '[calendar_feeds_regression.sql S6 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.cf_eq('S6b the patch applies to it once, and the feed names the place again',
      concat_ws(',', pg_temp.cf_cal1_patch(),
                     (position(E'\r\nLOCATION:Mount Isa 4825\r\n' in coalesce(pg_temp.cf_event(pg_temp.cf_serve(v_tok)->>'body', v_tok, 's_away'), '')) > 0)),
      'applied,t'), '[calendar_feeds_regression.sql S6b failure (message had a NULL part)]');
    -- the CRLF copy, patched, is exactly what the migration left (so the copy here is the migration's patch)
    select md5(pg_get_functiondef('public._calendar_feed_body(uuid)'::regprocedure)) into v_md5;
    fails := fails || coalesce(pg_temp.cf_eq('S6c it ends exactly as the migration left it, and again changes nothing',
      concat_ws(',', (v_md5 = md5(v_d0)), pg_temp.cf_cal1_patch()), 't,already'), '[calendar_feeds_regression.sql S6c failure (message had a NULL part)]');
  end;
  perform pg_temp.cf_fixture(format('update public.client_shifts set service_postcode = null, service_locality = null, service_location_reason = null where id = %L', pg_temp.cf('s_away')));
  fails := fails || coalesce(pg_temp.cf_eq('S7 a place the office clears goes back to the participant''s suburb',
    (position(E'\r\nLOCATION:Newtown\r\n' in coalesce(pg_temp.cf_event(pg_temp.cf_serve(v_tok)->>'body', v_tok, 's_away'), '')) > 0)::text, 'true'), '[calendar_feeds_regression.sql S7 failure (message had a NULL part)]');

  -- ===================================================================== P: the participant owns their calendar's links
  select id into v_id from public.calendar_feeds where token_hash = encode(digest(pg_temp.ct('pA'), 'sha256'), 'hex');
  v := pg_temp.cf_as(famFull, format('select public.revoke_calendar_feed(%L)::text', v_id));
  fails := fails || coalesce(pg_temp.cf_re('P1 a family member cannot stop the participant''s link', v, '^err:calendar_feed_not_found'), '[calendar_feeds_regression.sql P1 failure (message had a NULL part)]');
  select id into v_id from public.calendar_feeds where token_hash = encode(digest(pg_temp.ct('fam'), 'sha256'), 'hex');
  v := pg_temp.cf_as(pA, format('select public.revoke_calendar_feed(%L)::text', v_id));
  fails := fails || coalesce(pg_temp.cf_eq('P2 the participant can stop a family member''s link', v || '/' || (pg_temp.cf_serve(pg_temp.ct('fam'))->>'status'), 'ok:/not_found'), '[calendar_feeds_regression.sql P2 failure (message had a NULL part)]');

  -- ===================================================================== R: revocation and not-found
  v := pg_temp.cf_as(w1, format('select (public.create_calendar_feed(%L, %L))->>%L', 'worker', e1, 'token'));
  v_tok2 := substr(v, 4);
  fails := fails || coalesce(pg_temp.cf_eq('R1 a new link replaces the worker''s old one',
    (pg_temp.cf_serve(v_tok)->>'status') || '/' || (pg_temp.cf_serve(v_tok2)->>'status'), 'not_found/ok'), '[calendar_feeds_regression.sql R1 failure (message had a NULL part)]');
  select id into v_id from public.calendar_feeds where token_hash = encode(digest(v_tok2, 'sha256'), 'hex');
  v := pg_temp.cf_as(w2, format('select public.revoke_calendar_feed(%L)::text', v_id));
  fails := fails || coalesce(pg_temp.cf_re('R5 another worker cannot stop it', v, '^err:calendar_feed_not_found'), '[calendar_feeds_regression.sql R5 failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrB, format('select public.revoke_calendar_feed(%L)::text', v_id));
  fails := fails || coalesce(pg_temp.cf_re('R5b nor another organisation', v, '^err:calendar_feed_not_found'), '[calendar_feeds_regression.sql R5b failure (message had a NULL part)]');
  v := pg_temp.cf_as(w1, format('select public.revoke_calendar_feed(%L)::text', v_id));
  fails := fails || coalesce(pg_temp.cf_eq('R2 the worker stops it, and it is gone', v || '/' || (pg_temp.cf_serve(v_tok2)->>'status'), 'ok:/not_found'), '[calendar_feeds_regression.sql R2 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('R3 an unknown token and a malformed one answer the same as a revoked one',
    concat_ws('|', pg_temp.cf_serve('pcf_' || repeat('A', 43))::text, pg_temp.cf_serve('nonsense')::text, pg_temp.cf_serve(v_tok2)::text),
    '{"status": "not_found"}|{"status": "not_found"}|{"status": "not_found"}'), '[calendar_feeds_regression.sql R3 failure (message had a NULL part)]');
  v := pg_temp.cf_as(w1, format('select public.calendar_feed_ics(%L, %L)::text', pg_temp.ct('pA'), 'n'));
  fails := fails || coalesce(pg_temp.cf_re('R6 the server function is the service role''s only', v, '^err:permission denied'), '[calendar_feeds_regression.sql R6 failure (message had a NULL part)]');
  v := pg_temp.cf_as(null, format('select public.calendar_feed_ics(%L, %L)::text', pg_temp.ct('pA'), 'n'));
  fails := fails || coalesce(pg_temp.cf_re('R6b not anon either', v, '^err:permission denied'), '[calendar_feeds_regression.sql R6b failure (message had a NULL part)]');

  -- ===================================================================== L: rate limits
  insert into public.rate_limit_log (identifier, endpoint) select 'net-busy', 'calendar_feed_miss' from generate_series(1, 120);
  fails := fails || coalesce(pg_temp.cf_eq('L1 a network past its misses is held, for misses',
    pg_temp.cf_serve('pcf_' || repeat('B', 43), 'net-busy')->>'status', 'rate_limited'), '[calendar_feeds_regression.sql L1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('L1b but still gets a live feed (looked up first)',
    pg_temp.cf_serve(pg_temp.ct('pA'), 'net-busy')->>'status', 'ok'), '[calendar_feeds_regression.sql L1b failure (message had a NULL part)]');
  insert into public.rate_limit_log (identifier, endpoint) select 'net-edge', 'calendar_feed_miss' from generate_series(1, 119);
  fails := fails || coalesce(pg_temp.cf_eq('L1d the 120th miss of the hour is still answered, the 121st is held',
    (pg_temp.cf_serve('pcf_' || repeat('D', 43), 'net-edge')->>'status') || '/' || (pg_temp.cf_serve('pcf_' || repeat('D', 43), 'net-edge')->>'status'),
    'not_found/rate_limited'), '[calendar_feeds_regression.sql L1d failure (message had a NULL part)]');
  insert into public.rate_limit_log (identifier, endpoint, hit_at) values ('net-old', 'calendar_feed_miss', now() - interval '2 days'),
                                                                         ('net-old', 'calendar_feed_miss', now() - interval '1 hour');
  perform set_config('role', 'service_role', true);
  perform public._calendar_feed_prune();
  perform set_config('role', 'postgres', true);
  reset role;
  select count(*) into v_n from public.rate_limit_log where identifier = 'net-old';
  fails := fails || coalesce(pg_temp.cf_eq('L4 pruning clears rows older than a day only', v_n::text, '1'), '[calendar_feeds_regression.sql L4 failure (message had a NULL part)]');
  perform pg_temp.cf_serve('pcf_' || repeat('C', 43), 'net-count');
  select count(*) into v_n from public.rate_limit_log where identifier = 'net-count' and endpoint = 'calendar_feed_miss';
  fails := fails || coalesce(pg_temp.cf_eq('L1c a miss is counted against its network', v_n::text, '1'), '[calendar_feeds_regression.sql L1c failure (message had a NULL part)]');
  select id into v_id from public.calendar_feeds where token_hash = encode(digest(pg_temp.ct('pA'), 'sha256'), 'hex');
  insert into public.rate_limit_log (identifier, endpoint) select v_id::text, 'calendar_feed_token' from generate_series(1, 60);
  fails := fails || coalesce(pg_temp.cf_eq('L2 a feed read past its hourly allowance is held', pg_temp.cf_serve(pg_temp.ct('pA'), 'net-3')->>'status', 'rate_limited'), '[calendar_feeds_regression.sql L2 failure (message had a NULL part)]');
  delete from public.rate_limit_log where identifier = v_id::text and endpoint = 'calendar_feed_token';
  insert into public.rate_limit_log (identifier, endpoint) select w1::text, 'calendar_feed_create' from generate_series(1, 20);
  v := pg_temp.cf_as(w1, format('select public.create_calendar_feed(%L, %L)::text', 'worker', e1));
  fails := fails || coalesce(pg_temp.cf_re('L3 making links is limited per person', v, '^err:calendar_feed_rate_limited'), '[calendar_feeds_regression.sql L3 failure (message had a NULL part)]');
  delete from public.rate_limit_log where identifier = w1::text and endpoint = 'calendar_feed_create';

  -- ===================================================================== M: a feed lives only while its maker may keep it
  v := pg_temp.cf_as(famFull, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'token'));
  perform pg_temp.cf_fixture(format($q$update public.family_portal_users set access_scope = 'care' where user_id = %L$q$, famFull));
  fails := fails || coalesce(pg_temp.cf_eq('M2 nor one moved to care-only', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M2 failure (message had a NULL part)]');
  perform pg_temp.cf_fixture(format($q$update public.family_portal_users set access_scope = 'full' where user_id = %L$q$, famFull));
  v := pg_temp.cf_as(famFull, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'token'));
  perform pg_temp.cf_fixture(format($q$update public.family_portal_users set expires_at = now() - interval '1 minute' where user_id = %L$q$, famFull));
  fails := fails || coalesce(pg_temp.cf_eq('M2b nor one whose access expired', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M2b failure (message had a NULL part)]');
  perform pg_temp.cf_fixture(format($q$update public.family_portal_users set expires_at = null where user_id = %L$q$, famFull));
  insert into public.portal_access_suspensions (tenant_id, kind, client_id, user_id) values (tA, 'client_portal', cA, pA);
  fails := fails || coalesce(pg_temp.cf_eq('M3 a suspended participant''s feed is not found', pg_temp.cf_serve(pg_temp.ct('pA'))->>'status', 'not_found'), '[calendar_feeds_regression.sql M3 failure (message had a NULL part)]');
  delete from public.portal_access_suspensions where user_id = pA;
  v := pg_temp.cf_as(pA, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'token'));
  update public.clients set user_id = null where id = cA;
  fails := fails || coalesce(pg_temp.cf_eq('M3b nor an unlinked participant''s', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M3b failure (message had a NULL part)]');
  update public.clients set user_id = pA where id = cA;
  v := pg_temp.cf_as(pA, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'token'));
  update public.clients set deleted_at = now() where id = cA;
  fails := fails || coalesce(pg_temp.cf_eq('M4 a deleted client''s feed is not found', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M4 failure (message had a NULL part)]');
  update public.clients set deleted_at = null where id = cA;
  v := pg_temp.cf_as(w2, format('select (public.create_calendar_feed(%L, %L))->>%L', 'worker', e2, 'token'));
  v_tok2 := substr(v, 4);
  update public.employees set is_active = false where id = e2;
  select id into v_id from public.calendar_feeds where token_hash = encode(digest(v_tok2, 'sha256'), 'hex');
  v := pg_temp.cf_as(mgrA, format('select public.revoke_calendar_feed(%L)::text', v_id));
  fails := fails || coalesce(pg_temp.cf_eq('M5 staff stop a feed whatever state its worker is in', v, 'ok:'), '[calendar_feeds_regression.sql M5 failure (message had a NULL part)]');
  v := pg_temp.cf_as(w2, format('select (public.create_calendar_feed(%L, %L))->>%L', 'worker', e2, 'token'));
  fails := fails || coalesce(pg_temp.cf_re('M5b an inactive worker cannot make one', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql M5b failure (message had a NULL part)]');
  update public.employees set is_active = true where id = e2;
  v := pg_temp.cf_as(w2, format('select (public.create_calendar_feed(%L, %L))->>%L', 'worker', e2, 'token'));
  update public.employees set is_active = false where id = e2;
  fails := fails || coalesce(pg_temp.cf_eq('M6 a deactivated worker''s feed is not found', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M6 failure (message had a NULL part)]');
  update public.employees set is_active = true where id = e2;
  fails := fails || coalesce(pg_temp.cf_eq('M6b and stays stopped when the worker comes back', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M6b failure (message had a NULL part)]');

  v := pg_temp.cf_as(w1, format('select (public.create_calendar_feed(%L, %L))->>%L', 'worker', e1, 'token'));
  insert into public.portal_access_suspensions (tenant_id, kind, employee_id) values (tA, 'worker_app', e1);
  fails := fails || coalesce(pg_temp.cf_eq('M7 a worker suspended from the worker app loses their feed', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M7 failure (message had a NULL part)]');
  delete from public.portal_access_suspensions where employee_id = e1;
  v := pg_temp.cf_as(w1, format('select (public.create_calendar_feed(%L, %L))->>%L', 'worker', e1, 'token'));
  perform pg_temp.cf_fixture(format($q$update public.profiles set tenant_id = %L where id = %L$q$, pg_temp.cf('tB'), w1));
  fails := fails || coalesce(pg_temp.cf_eq('M8 so does a worker whose login moved to another organisation', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M8 failure (message had a NULL part)]');
  perform pg_temp.cf_fixture(format($q$update public.profiles set tenant_id = %L where id = %L$q$, tA, w1));
  v := pg_temp.cf_as(w2, format('select (public.create_calendar_feed(%L, %L))->>%L', 'worker', e2, 'token'));
  perform pg_temp.cf_fixture(format($q$update public.employees set deleted_at = now() where id = %L$q$, e2));
  fails := fails || coalesce(pg_temp.cf_eq('M9 and a deleted worker''s', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M9 failure (message had a NULL part)]');
  perform pg_temp.cf_fixture(format($q$update public.employees set deleted_at = null where id = %L$q$, e2));
  v := pg_temp.cf_as(famFull, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'token'));
  perform pg_temp.cf_fixture(format($q$update public.family_portal_users set is_active = false where user_id = %L$q$, famFull));
  fails := fails || coalesce(pg_temp.cf_eq('M10 an inactive family member''s feed is not found', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M10 failure (message had a NULL part)]');
  perform pg_temp.cf_fixture(format($q$update public.family_portal_users set is_active = true where user_id = %L$q$, famFull));
  v := pg_temp.cf_as(famFull, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'token'));
  perform pg_temp.cf_fixture(format($q$update public.family_portal_users set approval_status = 'pending' where user_id = %L$q$, famFull));
  fails := fails || coalesce(pg_temp.cf_eq('M10b nor an unapproved one''s', pg_temp.cf_serve(substr(v, 4))->>'status', 'not_found'), '[calendar_feeds_regression.sql M10b failure (message had a NULL part)]');
  perform pg_temp.cf_fixture(format($q$update public.family_portal_users set approval_status = 'approved' where user_id = %L$q$, famFull));

  -- ===================================================================== T: telehealth links
  v := pg_temp.cf_as(mgrA, format('update public.client_shifts set telehealth_url = %L where id = %L returning telehealth_url', 'https://video.example.org/abc?x=1', pg_temp.cf('s_tomorrow')));
  fails := fails || coalesce(pg_temp.cf_eq('T1 staff set an https link', v, 'ok:https://video.example.org/abc?x=1'), '[calendar_feeds_regression.sql T1 failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('update public.client_shifts set telehealth_url = %L where id = %L returning id', 'javascript:alert(1)', pg_temp.cf('s_tomorrow')));
  fails := fails || coalesce(pg_temp.cf_re('T1b not a script link', v, '^err:.*telehealth_url_check'), '[calendar_feeds_regression.sql T1b failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('update public.client_shifts set telehealth_url = %L where id = %L returning id', 'http://video.example.org/abc', pg_temp.cf('s_tomorrow')));
  fails := fails || coalesce(pg_temp.cf_re('T1c nor plain http', v, '^err:.*telehealth_url_check'), '[calendar_feeds_regression.sql T1c failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('T1d nor control characters or broken host names',
    concat_ws(',', public._is_telehealth_url('https://video.example.org/a' || chr(1)), public._is_telehealth_url('https://a..com/'),
                   public._is_telehealth_url('https://-.co/'), public._is_telehealth_url('https://meet.example.com/r?pwd=1#x')),
    'f,f,f,t'), '[calendar_feeds_regression.sql T1d failure (message had a NULL part)]');
  v := pg_temp.cf_as(w1, format('update public.client_shifts set telehealth_url = %L where id = %L returning id', 'https://evil.example.net/x', pg_temp.cf('s_tomorrow')));
  fails := fails || coalesce(pg_temp.cf_re('T2 a worker cannot set or change one', v, '^err:telehealth_link_staff_only'), '[calendar_feeds_regression.sql T2 failure (message had a NULL part)]');
  v := pg_temp.cf_as(null, format('select public.worker_mobile_get_telehealth(%L, %L)', pg_temp.ct('m_e1'), pg_temp.cf('s_tele')));
  fails := fails || coalesce(pg_temp.cf_eq('T3 the worker app gives the worker their shift''s link', v, 'ok:https://meet.example.com/room-1'), '[calendar_feeds_regression.sql T3 failure (message had a NULL part)]');
  update public.client_shifts set telehealth_url = 'https://meet.example.com/room-2' where id = pg_temp.cf('s_e2');
  v := pg_temp.cf_as(null, format('select coalesce(public.worker_mobile_get_telehealth(%L, %L), %L)', pg_temp.ct('m_e1'), pg_temp.cf('s_e2'), '-'));
  fails := fails || coalesce(pg_temp.cf_eq('T3b but not another worker''s', v, 'ok:-'), '[calendar_feeds_regression.sql T3b failure (message had a NULL part)]');
  update public.client_shifts set telehealth_url = 'https://meet.example.com/old' where id = pg_temp.cf('s_past');
  v := pg_temp.cf_as(null, format('select coalesce(public.worker_mobile_get_telehealth(%L, %L), %L) || %L || coalesce(public.worker_mobile_get_telehealth(%L, %L), %L)',
    pg_temp.ct('m_e1'), pg_temp.cf('s_past'), '-', '/', pg_temp.ct('m_e1'), pg_temp.cf('s_draft'), '-'));
  fails := fails || coalesce(pg_temp.cf_eq('T3d nor a past or draft shift''s', v, 'ok:-/-'), '[calendar_feeds_regression.sql T3d failure (message had a NULL part)]');
  v := pg_temp.cf_as(null, format('select public.worker_mobile_get_telehealth(%L, %L)', 'bad-token', pg_temp.cf('s_tele')));
  fails := fails || coalesce(pg_temp.cf_re('T3c nor without a session', v, '^err:Invalid or expired session'), '[calendar_feeds_regression.sql T3c failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('select public.set_clinical_appointment_telehealth(%L, %L)::text', pg_temp.cf('appt_ok'), 'https://clinic.example.com/call?pwd=9'));
  fails := fails || coalesce(pg_temp.cf_eq('T5 staff set an appointment''s link', v, 'ok:'), '[calendar_feeds_regression.sql T5 failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('select public.set_clinical_appointment_telehealth(%L, %L)::text', pg_temp.cf('appt_ok'), 'https://clinic.example.com/call'));
  fails := fails || coalesce(pg_temp.cf_eq('T5a and change it', v || '/' || (select telehealth_url from public.clinical_appointment_telehealth where appointment_id = pg_temp.cf('appt_ok')),
    'ok:/https://clinic.example.com/call'), '[calendar_feeds_regression.sql T5a failure (message had a NULL part)]');
  v := pg_temp.cf_as(w1, format('select public.set_clinical_appointment_telehealth(%L, %L)::text', pg_temp.cf('appt_ok'), 'https://evil.example.net/x'));
  fails := fails || coalesce(pg_temp.cf_re('T5b a worker cannot', v, '^err:telehealth_link_staff_only'), '[calendar_feeds_regression.sql T5b failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrB, format('select public.set_clinical_appointment_telehealth(%L, %L)::text', pg_temp.cf('appt_ok'), 'https://evil.example.net/x'));
  fails := fails || coalesce(pg_temp.cf_re('T5c nor another organisation''s staff', v, '^err:telehealth_link_staff_only'), '[calendar_feeds_regression.sql T5c failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('select public.set_clinical_appointment_telehealth(%L, %L)::text', pg_temp.cf('appt_ok'), 'http://clinic.example.com/x'));
  fails := fails || coalesce(pg_temp.cf_re('T5d nor a link that is not https', v, '^err:telehealth_link_invalid'), '[calendar_feeds_regression.sql T5d failure (message had a NULL part)]');
  v := pg_temp.cf_as(w2, 'select count(*)::text from public.clinical_appointment_telehealth');
  fails := fails || coalesce(pg_temp.cf_re('T6 no worker reads appointment links', v, '^err:permission denied'), '[calendar_feeds_regression.sql T6 failure (message had a NULL part)]');
  v := pg_temp.cf_as(w2, format('select public.clinical_appointment_telehealth_for(array[%L]::uuid[])::text', pg_temp.cf('appt_ok')));
  fails := fails || coalesce(pg_temp.cf_re('T6b not through the staff function either', v, '^err:telehealth_link_staff_only'), '[calendar_feeds_regression.sql T6b failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrB, format('select public.clinical_appointment_telehealth_for(array[%L]::uuid[])::text', pg_temp.cf('appt_ok')));
  fails := fails || coalesce(pg_temp.cf_eq('T6c another organisation''s staff get nothing of it', v, 'ok:{}'), '[calendar_feeds_regression.sql T6c failure (message had a NULL part)]');
  v := pg_temp.cf_as(mgrA, format('select (public.clinical_appointment_telehealth_for(array[%L]::uuid[]))->>%L', pg_temp.cf('appt_ok'), pg_temp.cf('appt_ok')));
  fails := fails || coalesce(pg_temp.cf_eq('T6d staff read it', v, 'ok:https://clinic.example.com/call'), '[calendar_feeds_regression.sql T6d failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('T6e and the appointment table has no link column',
    (select count(*)::text from information_schema.columns where table_schema = 'public' and table_name = 'clinical_appointments' and column_name = 'telehealth_url'), '0'), '[calendar_feeds_regression.sql T6e failure (message had a NULL part)]');
  update public.client_shifts set telehealth_url = 'https://meet.example.com/cancelled' where id = pg_temp.cf('s_cancel');
  v := pg_temp.cf_as(pA, 'select string_agg(x->>''url'', '','' order by x->>''url'') from jsonb_array_elements(public.mportal_telehealth_links()) x');
  fails := fails || coalesce(pg_temp.cf_eq('T4 the participant sees the coming video calls, not cancelled or draft ones', v,
    'ok:https://clinic.example.com/call,https://meet.example.com/room-1,https://meet.example.com/room-2,https://video.example.org/abc?x=1'), '[calendar_feeds_regression.sql T4 failure (message had a NULL part)]');
  v := pg_temp.cf_as(w1, 'select public.mportal_telehealth_links()::text');
  fails := fails || coalesce(pg_temp.cf_eq('T4b a worker gets none of a client''s', v, 'ok:[]'), '[calendar_feeds_regression.sql T4b failure (message had a NULL part)]');
  v := pg_temp.cf_as(famCare, 'select public.mportal_telehealth_links()::text');
  fails := fails || coalesce(pg_temp.cf_eq('T4c nor a care-only family member', v, 'ok:[]'), '[calendar_feeds_regression.sql T4c failure (message had a NULL part)]');
  v := pg_temp.cf_as(famFull, 'select jsonb_array_length(public.mportal_telehealth_links())::text');
  fails := fails || coalesce(pg_temp.cf_eq('T4d a full-access family member sees them', v, 'ok:4'), '[calendar_feeds_regression.sql T4d failure (message had a NULL part)]');

  -- (M1, last: withdrawing a family contact is final)
  v := pg_temp.cf_as(famFull, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'token'));
  v_tok2 := substr(v, 4);
  select id into v_id from public.calendar_feeds where token_hash = encode(digest(v_tok2, 'sha256'), 'hex');
  update public.family_portal_users set revoked_at = now() where user_id = famFull;
  v := pg_temp.cf_serve(v_tok2)->>'status';
  -- (read after the fetch, in a statement of its own, so it sees the fetch's stop)
  select v || '/' || (revoked_at is not null)::text into v from public.calendar_feeds where id = v_id;
  fails := fails || coalesce(pg_temp.cf_eq('M1 a withdrawn family member''s feed is not found, and stopped', v, 'not_found/true'), '[calendar_feeds_regression.sql M1 failure (message had a NULL part)]');
  select count(*) into v_n from public.audit_logs where entity_id = v_id and action = 'calendar_feed_revoked' and new_data->>'reason' = 'access_ended';
  fails := fails || coalesce(pg_temp.cf_eq('M1c the stop is audited', v_n::text, '1'), '[calendar_feeds_regression.sql M1c failure (message had a NULL part)]');

  -- ===================================================================== H: (P11B) no fail-open on a null tenant
  v := pg_temp.cf_as(pg_temp.cf('mgrNone'), format('select public.set_clinical_appointment_telehealth(%L, %L)::text', pg_temp.cf('appt_ok'), 'https://evil.example.com/j/1'));
  fails := fails || coalesce(pg_temp.cf_re('H1 a staff login with no organisation cannot set an appointment link', v, '^err:telehealth_link_staff_only'), '[calendar_feeds_regression.sql H1 failure (message had a NULL part)]');
  v := pg_temp.cf_as(pg_temp.cf('mgrNone'), format('select public.set_clinical_appointment_telehealth(%L, %L)::text', pg_temp.cf('appt_ok'), ''));
  fails := fails || coalesce(pg_temp.cf_re('H1b nor clear one', v, '^err:telehealth_link_staff_only'), '[calendar_feeds_regression.sql H1b failure (message had a NULL part)]');
  v := pg_temp.cf_as(pg_temp.cf('mgrNone'), format('select public.clinical_appointment_telehealth_for(array[%L]::uuid[])::text', pg_temp.cf('appt_ok')));
  fails := fails || coalesce(pg_temp.cf_re('H2 nor read appointment links', v, '^err:telehealth_link_staff_only'), '[calendar_feeds_regression.sql H2 failure (message had a NULL part)]');
  v := pg_temp.cf_as(pA, format('select (public.create_calendar_feed(%L, %L))->>%L', 'client', cA, 'id'));
  v_id := substr(v, 4)::uuid;
  v := pg_temp.cf_as(pg_temp.cf('mgrNone'), format('select public.revoke_calendar_feed(%L)::text', v_id));
  fails := fails || coalesce(pg_temp.cf_re('H3 nor stop another organisation''s feed', v || '/' || (select (revoked_at is null)::text from public.calendar_feeds where id = v_id),
    '^err:calendar_feed_not_found.*/true$'), '[calendar_feeds_regression.sql H3 failure (message had a NULL part)]');
  v := pg_temp.cf_as(pg_temp.cf('mgrNone'), format('select public.calendar_feeds_for(%L, %L)::text', 'client', cA));
  fails := fails || coalesce(pg_temp.cf_re('H4 nor list a calendar''s links', v, '^err:calendar_feed_not_allowed'), '[calendar_feeds_regression.sql H4 failure (message had a NULL part)]');
  select string_agg(f || ':' || r, ',' order by f, r) into v
    from unnest(array['public._ics_text(text)', 'public._ics_line(text, text)', 'public._ics_utc(timestamptz)',
                      'public._first_name(text, text)', 'public._calendar_feed_uid(uuid, uuid)']) f,
         unnest(array['anon', 'authenticated']) r
   where has_function_privilege(r, f, 'execute');
  fails := fails || coalesce(pg_temp.cf_eq('H5 no client role can run the ICS helpers', coalesce(v, '-'), '-'), '[calendar_feeds_regression.sql H5 failure (message had a NULL part)]');
  v := pg_temp.cf_as(null, format('select public._ics_line(%L, %L)', 'X', repeat('a', 100)));
  fails := fails || coalesce(pg_temp.cf_re('H5b anon calling one is refused', v, '^err:permission denied'), '[calendar_feeds_regression.sql H5b failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('H5c the server still can',
    (has_function_privilege('service_role', 'public._ics_line(text, text)', 'execute')
     and has_function_privilege('authenticated', 'public._is_telehealth_url(text)', 'execute'))::text, 'true'), '[calendar_feeds_regression.sql H5c failure (message had a NULL part)]');

  declare
    t0 timestamptz := clock_timestamp();
    v_long text := repeat('a' || chr(233) || chr(8364) || chr(128512), 10000);  -- 40,000 characters of 1 to 4 octets
    v_folded text := public._ics_line('LOCATION', v_long);
    v_ms numeric := extract(epoch from clock_timestamp() - t0) * 1000;
  begin
    select max(octet_length(l)) into v_n from regexp_split_to_table(left(v_folded, -2), E'\r\n') l;
    fails := fails || coalesce(pg_temp.cf_eq('H6 a long multibyte line folds whole: at most 75 octets a line, unfolding gives it back',
      ((v_n <= 75) and replace(left(v_folded, -2), E'\r\n ', '') = 'LOCATION:' || v_long and right(v_folded, 2) = E'\r\n')::text, 'true'), '[calendar_feeds_regression.sql H6 failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.cf_eq('H6b and in one pass (well under a second; the old fold took seconds)', (v_ms < 1500)::text, 'true'), '[calendar_feeds_regression.sql H6b failure (message had a NULL part)]');
    select string_agg(octet_length(l)::text, ',' order by ord) into v
      from regexp_split_to_table(left(public._ics_line('X', repeat('a', 200)), -2), E'\r\n') with ordinality t(l, ord);
    fails := fails || coalesce(pg_temp.cf_eq('H6c a plain line fills each physical line: 75 octets, then a space and 74', v, '75,75,54'), '[calendar_feeds_regression.sql H6c failure (message had a NULL part)]');
    fails := fails || coalesce(pg_temp.cf_eq('H6d an empty value and a null name', coalesce(public._ics_line('X', null), '<null>') || '|' || coalesce(public._ics_line(null, 'v'), '<null>'),
      E'X:\r\n|<null>'), '[calendar_feeds_regression.sql H6d failure (message had a NULL part)]');
  end;

  -- ===================================================================== A: audit
  select count(*) into v_n from public.audit_logs where tenant_id = tA and action in ('calendar_feed_created', 'calendar_feed_revoked');
  fails := fails || coalesce(pg_temp.cf_eq('A1 making and stopping links is audited', (v_n >= 12)::text, 'true'), '[calendar_feeds_regression.sql A1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.cf_eq('A2 as server-only actions',
    (array['calendar_feed_created', 'calendar_feed_revoked'] <@ public.audit_server_only_actions())::text, 'true'), '[calendar_feeds_regression.sql A2 failure (message had a NULL part)]');

  if fails is distinct from '' then
    raise exception 'calendar feeds regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'calendar feeds regression: all checks passed';
end $$;

rollback;
