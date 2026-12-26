-- 20261226151800_closed_org_api_and_feeds (Q57): an organisation whose access has closed (SEC6: its subscription
-- ended and its 30-day read-only window is over) gets no new public API token; its workers' calendar feeds serve no
-- shifts, only a notice; its participants' and family members' feeds keep working until the purge (owner decision,
-- 26 Dec 2026), and each of their owners is told once in the app, with the choice to keep or delete the link. Runs in
-- CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   O  open: every feed shows its events; a client gets a token; the lapse job tells nobody about a feed
--   R  read-only: the same (reads go on in the window)
--   C  closed: the worker's feed is a calendar with one notice event and nothing of the organisation's records, its
--      UID stable for the feed; the participant's and family member's feeds still show their visits; no feed is
--      stopped or audited; an unknown token is still not_found; another organisation's feed is untouched; the right
--      secret gets organisation_closed and no token row, a wrong secret the same invalid_client as ever; the maker
--      check still comes first (a deactivated worker's feed is stopped)
--   J  with the administrators' 7-day notice (still read-only), the lapse job tells each participant and family
--      member with a feed their maker may keep, once, in a notice of the organisation naming the provider, its last
--      day, the choices and the day the purge may start; not workers, not a feed its maker may no longer keep (told
--      once they may again), not before the 7-day notice, not again on the next run, not about an organisation whose
--      purge has run, not for a new link to a calendar its maker was told about; a failure in it is a warning and the
--      job's own work stands; delete is the revoke path (as the family member, while closed: the link stops), keep is
--      nothing (the participant's link still works)
--   U  the purge takes the organisation's feeds with its records (its dry run's counts)
--   N  renewed before the purge: the notice marks are cleared, and lapsing again tells them again
--   K  the new functions are the server's only (no anon or authenticated execute; security invoker); the patched
--      functions keep their grants
--   P  the migration's patches: already applied here; on a CRLF copy of each function as it was they apply once and
--      end exactly as the migration left them, and again change nothing

\set ON_ERROR_STOP on
begin;

create temp table q_ids (k text primary key, v uuid) on commit drop;
create temp table q_tok (k text primary key, v text) on commit drop;
create function pg_temp.q(k text) returns uuid language sql stable as $f$ select v from q_ids where q_ids.k = $1 $f$;
create function pg_temp.qt(k text) returns text language sql stable as $f$ select v from q_tok where q_tok.k = $1 $f$;

create function pg_temp.q_eq(p_label text, p_got text, p_expected text) returns text
language sql immutable as $f$
  select case when p_got is not distinct from p_expected then ''
              else format('[%s: got %s, expected %s] ', p_label, coalesce(p_got, '<null>'), coalesce(p_expected, '<null>')) end
$f$;

-- as the service role, as the Rust route and the edge function call them
create function pg_temp.q_serve(p_token text) returns jsonb
language plpgsql as $f$
declare v jsonb;
begin
  perform set_config('role', 'service_role', true);
  v := public.calendar_feed_ics(p_token, 'net-q57');
  perform set_config('role', 'postgres', true);
  reset role;
  return v;
end $f$;
create function pg_temp.q_issue(p_secret text) returns jsonb
language plpgsql as $f$
declare v jsonb; v_client text := (select client_id from public.api_clients where id = pg_temp.q('api'));
begin
  perform set_config('role', 'service_role', true);
  v := public.issue_api_token(v_client, p_secret);
  perform set_config('role', 'postgres', true);
  reset role;
  return v;
end $f$;
-- runs p_sql as a signed-in login: 'ok' or 'err:<message>'
create function pg_temp.q_as(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text := 'ok';
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
  exception when others then
    v := 'err:' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return v;
end $f$;
-- a feed's body, by its fixture key
create function pg_temp.q_body(k text) returns text language sql as $f$ select pg_temp.q_serve(pg_temp.qt(k)) ->> 'body' $f$;
-- the UID lines of a body
create function pg_temp.q_uids(p_body text) returns text language sql immutable as $f$
  select string_agg(m[1], ',' order by ord) from regexp_matches(coalesce(p_body, ''), E'\r\nUID:([^\r]*)\r\n', 'g') with ordinality t(m, ord)
$f$;
-- a participant's calendar feed made now by a login, as create_calendar_feed writes one
create function pg_temp.q_feed(k text, u text) returns void language sql as $f$
  insert into public.calendar_feeds (id, tenant_id, kind, client_id, token_hash, token_hint, created_by)
  values (pg_temp.q(k), pg_temp.q('tA'), 'client', pg_temp.q('cA'), encode(digest(pg_temp.qt(k), 'sha256'), 'hex'), right(pg_temp.qt(k), 4), pg_temp.q(u));
$f$;
-- (E) a notice that fails to be written
create function pg_temp.q_refuse_notice() returns trigger language plpgsql as $f$
begin
  if new.title like '%''s ProtectorCare account clos% after %' then raise exception 'q57 probe: notice refused'; end if;
  return new;
end $f$;
-- the closing notices a login holds
create function pg_temp.q_told(k text) returns bigint language sql as $f$
  select count(*) from public.notifications where user_id = pg_temp.q(k) and title like '%''s ProtectorCare account clos% after %'
$f$;

-- SEC6 states, set as the owner. Closed: the window ended 9 days ago with every notice sent (so the lapse job sends
-- none, and moves no date) and an administrator emailed the last one (so the purge would run).
create function pg_temp.q_read_only(t uuid) returns void language sql as $f$
  update public.tenants set plan = 'professional', trial_ends_at = now() - interval '40 days' where id = t;
$f$;
create function pg_temp.q_closed(t uuid) returns void language sql as $f$
  insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at, notice_opened_at, notice_7d_at, notice_1d_at)
  values (t, 'trial_ended', now() - interval '39 days', now() - interval '9 days',
          now() - interval '39 days', now() - interval '16 days', now() - interval '10 days')
  on conflict (tenant_id) do update set opened_at = excluded.opened_at, closes_at = excluded.closes_at,
    notice_opened_at = excluded.notice_opened_at, notice_7d_at = excluded.notice_7d_at, notice_1d_at = excluded.notice_1d_at;
  insert into public.tenant_lapse_notices (tenant_id, window_opened_at, stage, channel, recipient_user_id, status)
  select t, w.opened_at, '1_day', 'email', pg_temp.q('uW'), 'queued' from public.tenant_lapse_windows w where w.tenant_id = t
  on conflict do nothing;
$f$;
create function pg_temp.q_renew(t uuid) returns void language sql as $f$
  delete from public.tenant_lapse_windows where tenant_id = t;
  update public.tenants set trial_ends_at = now() + interval '30 days' where id = t;
$f$;

-- (P) 20261226151800's patches, as that migration lists them (a change there is made here too)
create function pg_temp.q57_patches() returns table (ord int, fn regprocedure, old_text text, new_text text)
language sql as $f$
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
$f$;
-- as the migration applies them: one word per patch, 'applied' or 'already'
create function pg_temp.q57_patch() returns text
language plpgsql as $f$
declare
  p record;
  v_def text;
  v_n int;
  v_out text[] := '{}';
begin
  for p in select * from pg_temp.q57_patches() order by ord loop
    v_def := replace(pg_get_functiondef(p.fn), E'\r\n', E'\n');
    if position(p.new_text in v_def) > 0 then
      v_out := v_out || 'already'::text;
      continue;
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
    v_out := v_out || 'applied'::text;
  end loop;
  perform public._calendar_feed_closed_body(gen_random_uuid());
  return array_to_string(v_out, ',');
end $f$;

-- fixtures: two organisations, open (a trial running); in A a worker with a feed of their shifts, a participant and
-- two full-access family members each with a feed of the participant's visits, one shift tomorrow; in B a worker's
-- feed; an API client of A
do $$
declare
  tA uuid := gen_random_uuid(); tB uuid := gen_random_uuid(); k text; v_today date;
begin
  insert into q_ids values ('tA', tA), ('tB', tB);
  insert into public.tenants (id, name, slug, plan, trial_ends_at) values
    (tA, 'QC Care', 'qc-a-' || substr(md5(random()::text), 1, 10), 'professional', now() + interval '30 days'),
    (tB, 'QC West', 'qc-b-' || substr(md5(random()::text), 1, 10), 'professional', now() + interval '30 days');
  foreach k in array array['uW', 'uP', 'uF', 'uF2', 'uF3', 'uWB'] loop
    insert into q_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.q(k), 'authenticated', 'authenticated', k || '-' || pg_temp.q(k) || '@q57.test', now(), now());
    -- portal logins (participant, family) are tenant-less, as portal set-up leaves them
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.q(k), case k when 'uW' then tA when 'uWB' then tB end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into q_ids values ('eA', gen_random_uuid()), ('eB', gen_random_uuid()), ('cA', gen_random_uuid()), ('cB', gen_random_uuid()),
                           ('fW', gen_random_uuid()), ('fC', gen_random_uuid()), ('fF', gen_random_uuid()), ('fF2', gen_random_uuid()),
                           ('fF3', gen_random_uuid()), ('fC2', gen_random_uuid()), ('fB', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, is_active, user_id) values
    (pg_temp.q('eA'), tA, 'Wendy Worker', true, pg_temp.q('uW')),
    (pg_temp.q('eB'), tB, 'Wes West', true, pg_temp.q('uWB'));
  insert into public.clients (id, tenant_id, name, city, segment, user_id) values
    (pg_temp.q('cA'), tA, 'Robin Example', 'Newtown', 'ndis', pg_temp.q('uP')),
    (pg_temp.q('cB'), tB, 'Carla West', 'Perth', 'ndis', null);
  v_today := (now() at time zone public.tenant_tz(tA))::date;
  set local session_replication_role = replica;
  insert into public.family_portal_users (tenant_id, client_id, email, name, user_id, is_active, approval_status, access_scope) values
    (tA, pg_temp.q('cA'), 'fam-1-' || tA || '@q57.test', 'Fay Family', pg_temp.q('uF'), true, 'approved', 'full'),
    (tA, pg_temp.q('cA'), 'fam-2-' || tA || '@q57.test', 'Finn Family', pg_temp.q('uF2'), true, 'approved', 'full'),
    (tA, pg_temp.q('cA'), 'fam-3-' || tA || '@q57.test', 'Flo Family', pg_temp.q('uF3'), true, 'approved', 'full');
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (tA, pg_temp.q('cA'), pg_temp.q('eA'), v_today + 1, '09:00', '11:00', 'scheduled'),
    (tB, pg_temp.q('cB'), pg_temp.q('eB'), v_today + 1, '09:00', '11:00', 'scheduled');
  set local session_replication_role = origin;
  foreach k in array array['fW', 'fC', 'fF', 'fF2', 'fF3', 'fC2', 'fB'] loop
    insert into q_tok values (k, 'pcf_' || left(md5(random()::text) || md5(random()::text), 43));
  end loop;
  insert into public.calendar_feeds (id, tenant_id, kind, employee_id, client_id, token_hash, token_hint, created_by)
  select pg_temp.q(x.k), x.t, x.kind, x.e, x.c, encode(digest(pg_temp.qt(x.k), 'sha256'), 'hex'), right(pg_temp.qt(x.k), 4), x.u
    from (values ('fW', tA, 'worker', pg_temp.q('eA'), null::uuid, pg_temp.q('uW')),
                 ('fC', tA, 'client', null::uuid, pg_temp.q('cA'), pg_temp.q('uP')),
                 ('fF', tA, 'client', null::uuid, pg_temp.q('cA'), pg_temp.q('uF')),
                 ('fF2', tA, 'client', null::uuid, pg_temp.q('cA'), pg_temp.q('uF2')),
                 ('fB', tB, 'worker', pg_temp.q('eB'), null::uuid, pg_temp.q('uWB'))) x(k, t, kind, e, c, u);
  insert into q_ids values ('api', gen_random_uuid());
  insert into public.api_clients (id, tenant_id, name, client_id, secret_hash, scopes, is_sandbox)
  values (pg_temp.q('api'), tA, 'Q57 probe', 'pc_q57_' || replace(gen_random_uuid()::text, '-', ''),
          crypt('q57-secret', gen_salt('bf', 4)), array['roster:read'], false);
end $$;

do $$
declare
  fails text := '';
  tA uuid := pg_temp.q('tA');
  v_body text; v_c text; v_n int; v_tokens int; v_today text; v_from text; v_last text; v jsonb; v_msg text;
  v_d text[] := '{}';
  p record;
  p_shift constant text := E'\r\nSUMMARY:Shift with Robin\r\n';
  p_visit constant text := E'\r\nSUMMARY:Support visit with Wendy\r\n';
  p_notice constant text := E'\r\nSUMMARY:ProtectorCare calendar stopped\r\n';
begin
  -- ============================================================ O: open
  fails := fails || coalesce(pg_temp.q_eq('O1 open: the worker''s feed has the shift, no notice',
    concat_ws(',', pg_temp.q_serve(pg_temp.qt('fW')) ->> 'status', position(p_shift in pg_temp.q_body('fW')) > 0, position(p_notice in pg_temp.q_body('fW')) > 0),
    'ok,t,f'), '[closed_org_api_and_feeds_regression.sql O1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('O2 open: the participant''s and the family member''s feeds have the visit',
    concat_ws(',', position(p_visit in pg_temp.q_body('fC')) > 0, position(p_visit in pg_temp.q_body('fF')) > 0),
    't,t'), '[closed_org_api_and_feeds_regression.sql O2 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('O3 open: a client gets a token',
    (pg_temp.q_issue('q57-secret') ? 'access_token')::text,
    'true'), '[closed_org_api_and_feeds_regression.sql O3 failure (message had a NULL part)]');
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('O4 open: the lapse job tells nobody about a feed',
    concat_ws(',', pg_temp.q_told('uP'), pg_temp.q_told('uF')),
    '0,0'), '[closed_org_api_and_feeds_regression.sql O4 failure (message had a NULL part)]');

  -- ============================================================ R: read-only (the window opens: its first notice)
  perform pg_temp.q_read_only(tA);
  fails := fails || coalesce(pg_temp.q_eq('R0 the organisation is read-only',
    public.tenant_access_state(tA),
    'read_only'), '[closed_org_api_and_feeds_regression.sql R0 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('R1 read-only: every feed still shows its events, with no notice',
    concat_ws(',', position(p_shift in pg_temp.q_body('fW')) > 0, position(p_visit in pg_temp.q_body('fC')) > 0,
                   position(p_notice in pg_temp.q_body('fW') || pg_temp.q_body('fC')) > 0),
    't,t,f'), '[closed_org_api_and_feeds_regression.sql R1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('R2 read-only: a client still gets a token',
    (pg_temp.q_issue('q57-secret') ? 'access_token')::text,
    'true'), '[closed_org_api_and_feeds_regression.sql R2 failure (message had a NULL part)]');
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('R3 the window''s first notice: nobody is told about a feed yet',
    concat_ws(',', (select notice_opened_at is not null and notice_7d_at is null from public.tenant_lapse_windows where tenant_id = tA), pg_temp.q_told('uP'), pg_temp.q_told('uF')),
    't,0,0'), '[closed_org_api_and_feeds_regression.sql R3 failure (message had a NULL part)]');

  -- ============================================================ J: told with the administrators' 7-day notice
  -- the window now closes in 6 days (its 7-day notice is due); the second family member has care updates only, so
  -- may not keep a feed (with triggers off, as the fixtures are written: the app changes it only through
  -- mportal_set_family_access)
  update public.tenant_lapse_windows set closes_at = now() + interval '6 days' where tenant_id = tA;
  perform set_config('session_replication_role', 'replica', true);
  update public.family_portal_users set access_scope = 'care' where user_id = pg_temp.q('uF2');
  perform set_config('session_replication_role', 'origin', true);
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('J1 with the 7-day notice the participant and the family member are told once; not the worker, not one who may not keep the feed',
    concat_ws(',', (select notice_7d_at is not null from public.tenant_lapse_windows where tenant_id = tA),
                   pg_temp.q_told('uP'), pg_temp.q_told('uF'), pg_temp.q_told('uW'), pg_temp.q_told('uF2'),
                   (select count(*) from public.notifications where user_id in (pg_temp.q('uP'), pg_temp.q('uF'))
                       and title like '%''s ProtectorCare account closes after %' and tenant_id = tA and type = 'warning')),
    't,1,1,0,0,2'), '[closed_org_api_and_feeds_regression.sql J1 failure (message had a NULL part)]');
  select to_char(((w.closes_at at time zone public.tenant_tz(tA)) - interval '1 second')::date, 'FMDD Mon YYYY'),
         to_char((w.closes_at at time zone public.tenant_tz(tA))::date, 'FMDD Mon YYYY')
    into v_last, v_from from public.tenant_lapse_windows w where w.tenant_id = tA;
  select message into v_msg from public.notifications where user_id = pg_temp.q('uP') and title = 'QC Care''s ProtectorCare account closes after ' || v_last;
  fails := fails || coalesce(pg_temp.q_eq('J2 the participant''s notice: the provider''s last day, the link kept until the purge and its first day, keep or delete',
    concat_ws(',', v_msg is not null, position('QC Care''s ProtectorCare account closes after ' || v_last || '.' in v_msg) > 0,
                   position('The calendar link you made for your visits and appointments keeps working until QC Care''s records are deleted, which can happen from ' || v_from || '.' in v_msg) > 0,
                   position('To keep it, there is nothing to do.' in v_msg) > 0,
                   position('Visits and appointments in your calendar, and choose Stop this link.' in v_msg) > 0),
    't,t,t,t,t'), '[closed_org_api_and_feeds_regression.sql J2 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('J3 the family member''s notice names whose visits',
    (select (position('you made for Robin''s visits and appointments' in message) > 0)::text from public.notifications
      where user_id = pg_temp.q('uF') and title like 'QC Care''s ProtectorCare account closes after %'),
    'true'), '[closed_org_api_and_feeds_regression.sql J3 failure (message had a NULL part)]');
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('J4 the next run tells nobody again; the told feeds are marked, the others not',
    concat_ws(',', pg_temp.q_told('uP'), pg_temp.q_told('uF'),
                   (select string_agg(k || ':' || (closure_notice_at is not null), ' ' order by k)
                      from public.calendar_feeds cf join q_ids on q_ids.v = cf.id where q_ids.k in ('fW', 'fC', 'fF', 'fF2'))),
    '1,1,fC:true fF:true fF2:false fW:false'), '[closed_org_api_and_feeds_regression.sql J4 failure (message had a NULL part)]');
  -- full access again: told at the next run
  perform set_config('session_replication_role', 'replica', true);
  update public.family_portal_users set access_scope = 'full' where user_id = pg_temp.q('uF2');
  perform set_config('session_replication_role', 'origin', true);
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('J5 one who may keep the feed again is told at the next run',
    pg_temp.q_told('uF2')::text,
    '1'), '[closed_org_api_and_feeds_regression.sql J5 failure (message had a NULL part)]');
  -- a link made after the 7-day notice, while the organisation's purge has (as if) run: never told about it
  perform pg_temp.q_feed('fF3', 'uF3');
  insert into public.tenant_data_purges (purged_tenant_id, dry_run, status) values (tA, false, 'files_pending');
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('J6 nobody is told about an organisation whose purge has run',
    pg_temp.q_told('uF3')::text,
    '0'), '[closed_org_api_and_feeds_regression.sql J6 failure (message had a NULL part)]');
  delete from public.tenant_data_purges where purged_tenant_id = tA;
  -- (E) a failure in the notices: a warning, and the job's own work stands
  create trigger q57_refuse_notice before insert on public.notifications for each row execute function pg_temp.q_refuse_notice();
  v := public.run_tenant_lapse_notices();
  drop trigger q57_refuse_notice on public.notifications;
  fails := fails || coalesce(pg_temp.q_eq('J9 a notice that fails is a warning: the job ends with its own results, nothing is marked, and the next run tells them',
    concat_ws(',', v ? 'renewed', v ->> 'calendar_feed_notices', (select closure_notice_at is null from public.calendar_feeds where id = pg_temp.q('fF3')),
                   pg_temp.q_told('uF3')),
    't,0,t,0'), '[closed_org_api_and_feeds_regression.sql J9 failure (message had a NULL part)]');
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('J10 the link made after the 7-day notice is told at the next run',
    pg_temp.q_told('uF3')::text,
    '1'), '[closed_org_api_and_feeds_regression.sql J10 failure (message had a NULL part)]');

  -- ============================================================ C: closed
  perform pg_temp.q_closed(tA);
  fails := fails || coalesce(pg_temp.q_eq('C0 the organisation is closed',
    public.tenant_access_state(tA),
    'closed'), '[closed_org_api_and_feeds_regression.sql C0 failure (message had a NULL part)]');
  v_today := to_char((now() at time zone public.tenant_tz(tA))::date, 'YYYYMMDD');
  v_body := pg_temp.q_body('fW');
  select count(*) into v_n from regexp_matches(v_body, 'BEGIN:VEVENT', 'g');
  fails := fails || coalesce(pg_temp.q_eq('C1 closed: the worker''s feed is a calendar with one event, the notice, on today',
    concat_ws(',', pg_temp.q_serve(pg_temp.qt('fW')) ->> 'status',
                   v_body ~ E'^BEGIN:VCALENDAR\r\nVERSION:2.0\r\n.*END:VCALENDAR\r\n$', v_n,
                   position(p_notice in v_body) > 0,
                   position(E'\r\nDTSTART;VALUE=DATE:' || v_today || E'\r\n' in v_body) > 0,
                   position(E'\r\nX-WR-CALNAME:My shifts (ProtectorCare)\r\n' in v_body) > 0,
                   -- the notice is the event's, not the calendar's description (which could outlast a renewal)
                   position(E'\r\nDESCRIPTION:This organisation''s access to ProtectorCare has ended' in v_body) > 0,
                   position('X-WR-CALDESC' in v_body) > 0),
    'ok,t,1,t,t,t,t,f'), '[closed_org_api_and_feeds_regression.sql C1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('C2 and nothing of the organisation''s records: no shift, name or suburb',
    concat_ws(',', position(p_shift in v_body) > 0, position('Robin' in v_body) > 0, position('Newtown' in v_body) > 0,
                   position('Wendy' in v_body) > 0),
    'f,f,f,f'), '[closed_org_api_and_feeds_regression.sql C2 failure (message had a NULL part)]');
  v_c := pg_temp.q_body('fC');
  fails := fails || coalesce(pg_temp.q_eq('C3 the participant''s and the family member''s feeds keep their visits (owner decision), no notice',
    concat_ws(',', position(p_visit in v_c) > 0, position(p_notice in v_c) > 0,
                   position(p_visit in pg_temp.q_body('fF')) > 0, position(p_notice in pg_temp.q_body('fF')) > 0),
    't,f,t,f'), '[closed_org_api_and_feeds_regression.sql C3 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('C4 the worker notice''s UID is stable for the feed and not a record''s',
    concat_ws(',', pg_temp.q_uids(v_body) = pg_temp.q_uids(pg_temp.q_body('fW')),
                   pg_temp.q_uids(v_body) = public._calendar_feed_uid(pg_temp.q('fW'), '00000000-0000-0000-0000-000000000000'::uuid)),
    't,t'), '[closed_org_api_and_feeds_regression.sql C4 failure (message had a NULL part)]');
  select count(*) into v_n from public.calendar_feeds where tenant_id = tA and revoked_at is not null;
  fails := fails || coalesce(pg_temp.q_eq('C5 no feed is stopped, and nothing is audited as stopped',
    concat_ws(',', v_n, (select count(*) from public.audit_logs where tenant_id = tA and action = 'calendar_feed_revoked')),
    '0,0'), '[closed_org_api_and_feeds_regression.sql C5 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('C6 a token that opens no feed is still not_found',
    pg_temp.q_serve('pcf_' || repeat('Z', 43)) ->> 'status',
    'not_found'), '[closed_org_api_and_feeds_regression.sql C6 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('C7 another organisation''s feed is untouched',
    concat_ws(',', position(E'\r\nSUMMARY:Shift with Carla\r\n' in pg_temp.q_body('fB')) > 0, position(p_notice in pg_temp.q_body('fB')) > 0),
    't,f'), '[closed_org_api_and_feeds_regression.sql C7 failure (message had a NULL part)]');
  select count(*) into v_tokens from public.api_access_tokens where api_client_id = pg_temp.q('api');
  -- each call its own statement, so the count after them sees what they did
  v_body := pg_temp.q_issue('q57-secret')::text;
  v_c := pg_temp.q_issue('not-the-secret')::text;
  fails := fails || coalesce(pg_temp.q_eq('C8 the right secret gets organisation_closed and no token; a wrong one the same invalid_client',
    concat_ws(',', v_body, v_c, (select count(*) from public.api_access_tokens where api_client_id = pg_temp.q('api')) = v_tokens),
    '{"error": "organisation_closed"},{"error": "invalid_client"},t'), '[closed_org_api_and_feeds_regression.sql C8 failure (message had a NULL part)]');
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('J7 closed: the next run tells nobody again',
    concat_ws(',', pg_temp.q_told('uP'), pg_temp.q_told('uF'), pg_temp.q_told('uF2'), pg_temp.q_told('uF3')),
    '1,1,1,1'), '[closed_org_api_and_feeds_regression.sql J7 failure (message had a NULL part)]');
  -- the participant stops their link and makes a new one for the same calendar
  fails := fails || coalesce(pg_temp.q_eq('J8 a new link for a calendar its maker was told about: not told again, and marked',
    pg_temp.q_as(pg_temp.q('uP'), format('select public.revoke_calendar_feed(%L)', pg_temp.q('fC'))),
    'ok'), '[closed_org_api_and_feeds_regression.sql J8 failure (message had a NULL part)]');
  perform pg_temp.q_feed('fC2', 'uP');
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('J8b the new link is not told again, and is marked',
    concat_ws(',', pg_temp.q_told('uP'), (select closure_notice_at is not null from public.calendar_feeds where id = pg_temp.q('fC2'))),
    '1,t'), '[closed_org_api_and_feeds_regression.sql J8b failure (message had a NULL part)]');
  -- delete: the family member stops their link (the care app's Stop this link), while the organisation is closed
  fails := fails || coalesce(pg_temp.q_eq('J11 delete is the revoke path, and works while closed',
    pg_temp.q_as(pg_temp.q('uF'), format('select public.revoke_calendar_feed(%L)', pg_temp.q('fF'))),
    'ok'), '[closed_org_api_and_feeds_regression.sql J11 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('J12 the deleted link stops; the kept one (the participant''s new link) still shows the visit',
    concat_ws(',', (select revoked_at is not null from public.calendar_feeds where id = pg_temp.q('fF')),
                   pg_temp.q_serve(pg_temp.qt('fF')) ->> 'status', position(p_visit in pg_temp.q_body('fC2')) > 0),
    't,not_found,t'), '[closed_org_api_and_feeds_regression.sql J12 failure (message had a NULL part)]');

  -- the maker check comes first: a worker who may no longer keep the feed has it stopped, closed or not
  update public.employees set is_active = false where id = pg_temp.q('eA');
  v_body := pg_temp.q_serve(pg_temp.qt('fW')) ->> 'status';  -- its own statement, so the next one sees what it did
  fails := fails || coalesce(pg_temp.q_eq('C9 a deactivated worker''s feed is stopped for good, as before',
    concat_ws(',', v_body, (select revoked_at is not null from public.calendar_feeds where id = pg_temp.q('fW'))),
    'not_found,t'), '[closed_org_api_and_feeds_regression.sql C9 failure (message had a NULL part)]');

  -- ============================================================ U: the purge ends the feeds
  v := public.purge_lapsed_tenant(tA);  -- a dry run: what a real run deletes, undone
  fails := fails || coalesce(pg_temp.q_eq('U1 the purge deletes every feed of the organisation with its records',
    concat_ws(',', v ->> 'status', (v -> 'row_counts' ->> 'public.calendar_feeds')::int = (select count(*) from public.calendar_feeds where tenant_id = tA),
                   (select count(*) from public.calendar_feeds where tenant_id = tA) >= 6),
    'dry_run,t,t'), '[closed_org_api_and_feeds_regression.sql U1 failure (message had a NULL part)]');

  -- ============================================================ N: renewed, then lapsing again
  perform pg_temp.q_renew(tA);
  perform public.run_tenant_lapse_notices();
  fails := fails || coalesce(pg_temp.q_eq('N1 renewed: the notice marks are cleared, the feed shows the visit, tokens are given',
    concat_ws(',', public.tenant_access_state(tA), (select count(*) from public.calendar_feeds where tenant_id = tA and closure_notice_at is not null),
                   position(p_visit in pg_temp.q_body('fC2')) > 0, pg_temp.q_issue('q57-secret') ? 'access_token'),
    'open,0,t,t'), '[closed_org_api_and_feeds_regression.sql N1 failure (message had a NULL part)]');
  perform pg_temp.q_read_only(tA);
  perform public.run_tenant_lapse_notices();  -- a new window, its first notice
  update public.tenant_lapse_windows set closes_at = now() + interval '6 days' where tenant_id = tA;
  perform public.run_tenant_lapse_notices();  -- its 7-day notice
  fails := fails || coalesce(pg_temp.q_eq('N2 lapsing again tells them again, once',
    concat_ws(',', pg_temp.q_told('uP'), pg_temp.q_told('uF2'), pg_temp.q_told('uF3')),
    '2,2,2'), '[closed_org_api_and_feeds_regression.sql N2 failure (message had a NULL part)]');

  -- ============================================================ K: the server's only
  fails := fails || coalesce(pg_temp.q_eq('K1 the new functions: no anon or authenticated execute, the service role''s; security invoker',
    (select string_agg(concat_ws(':', has_function_privilege('anon', f, 'execute'), has_function_privilege('authenticated', f, 'execute'),
                                      has_function_privilege('service_role', f, 'execute'), (select prosecdef from pg_proc where oid = f::regprocedure)), ' ')
       from unnest(array['public._calendar_feed_closed_body(uuid)', 'public._calendar_feed_closure_notices()']) f),
    'f:f:t:f f:f:t:f'), '[closed_org_api_and_feeds_regression.sql K1 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('K2 the patched functions keep their grants: the service role''s only',
    concat_ws(',', has_function_privilege('authenticated', 'public.issue_api_token(text, text)', 'execute'),
                   has_function_privilege('authenticated', 'public.calendar_feed_ics(text, text)', 'execute'),
                   has_function_privilege('anon', 'public.calendar_feed_ics(text, text)', 'execute'),
                   has_function_privilege('authenticated', 'public.run_tenant_lapse_notices()', 'execute'),
                   has_function_privilege('service_role', 'public.issue_api_token(text, text)', 'execute'),
                   has_function_privilege('service_role', 'public.calendar_feed_ics(text, text)', 'execute')),
    'f,f,f,f,t,t'), '[closed_org_api_and_feeds_regression.sql K2 failure (message had a NULL part)]');

  -- ============================================================ P: the patches
  for p in select * from pg_temp.q57_patches() order by ord loop
    v_d := v_d || pg_get_functiondef(p.fn);
  end loop;
  fails := fails || coalesce(pg_temp.q_eq('P1 the migration''s patches are already applied here', pg_temp.q57_patch(), 'already,already,already'), '[closed_org_api_and_feeds_regression.sql P1 failure (message had a NULL part)]');
  -- each function as it was before the migration, stored with CRLF (as production stores many bodies)
  for p in select * from pg_temp.q57_patches() order by ord loop
    execute replace(replace(replace(pg_get_functiondef(p.fn), E'\r\n', E'\n'), p.new_text, p.old_text), E'\n', E'\r\n');
  end loop;
  fails := fails || coalesce(pg_temp.q_eq('P2 the probe stored each as it was, with CRLF',
    (select string_agg(concat_ws(':', position(E'\r\n' in pg_get_functiondef(fn)) > 0, position('Q57' in pg_get_functiondef(fn)) > 0), ' ' order by ord)
       from pg_temp.q57_patches()),
    't:f t:f t:f'), '[closed_org_api_and_feeds_regression.sql P2 failure (message had a NULL part)]');
  update public.employees set is_active = true where id = pg_temp.q('eA');
  update public.calendar_feeds set revoked_at = null where id = pg_temp.q('fW');
  perform pg_temp.q_read_only(tA);
  perform pg_temp.q_closed(tA);
  fails := fails || coalesce(pg_temp.q_eq('P3 as they were, a closed organisation gets a token and its worker''s feed the shifts (the gap)',
    concat_ws(',', public.tenant_access_state(tA), pg_temp.q_issue('q57-secret') ? 'access_token', position(p_shift in pg_temp.q_body('fW')) > 0),
    'closed,t,t'), '[closed_org_api_and_feeds_regression.sql P3 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('P4 the patches apply to them once, and close the gap again',
    concat_ws(',', pg_temp.q57_patch(), pg_temp.q_issue('q57-secret') ->> 'error', position(p_notice in pg_temp.q_body('fW')) > 0),
    'applied,applied,applied,organisation_closed,t'), '[closed_org_api_and_feeds_regression.sql P4 failure (message had a NULL part)]');
  fails := fails || coalesce(pg_temp.q_eq('P5 they end exactly as the migration left them, and again change nothing',
    concat_ws(',', (select bool_and(md5(pg_get_functiondef(fn)) = md5(v_d[ord])) from pg_temp.q57_patches()), pg_temp.q57_patch()),
    't,already,already,already'), '[closed_org_api_and_feeds_regression.sql P5 failure (message had a NULL part)]');

  if fails is distinct from '' then
    raise exception 'closed org api and feeds regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'closed org api and feeds regression: all checks passed';
end $$;

rollback;
