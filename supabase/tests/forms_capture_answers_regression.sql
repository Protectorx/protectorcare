-- 20261223120500_forms_capture_answers (board task P01): published forms are filled in on the web, in the worker app
-- and in the phone portal; answers are stored under tenant- and client-scoped RLS and checked against the form in the
-- database. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   R  form_responses reads: staff and office readers (viewer, auditor) of the organisation read all of its
--      responses; a worker reads only staff/worker responses about a client they have a care relationship with
--      (never a participant's or family's answers, never another client's); an unlinked worker login, a
--      participant, a family login (also ones stamped into the organisation) and another organisation's manager read
--      none; anon holds no grant
--   Q  form_requests reads: staff and office readers of the organisation only
--   W  no client role writes either table directly (insert, update, delete), staff included
--   S  form_submit: staff fill any published form about any client of the organisation, on any of its shifts; a
--      worker only about a client they have a care relationship with, on their own shift; refused: another
--      organisation's client or form, an unpublished or deleted form, a shift of another client, a viewer, an
--      auditor (also one holding a staff role), a portal login, anon (no execute)
--   V  answers are checked in the database: unknown keys, missing required answers, wrong types, out-of-range
--      numbers and ratings, unknown options, repeated options, impossible dates, bad email, over-long text, a
--      non-object; what is stored is trimmed and typed; the form's response count goes up; a broken definition is
--      refused
--   P  the portal: staff send a form to the participant or to one family contact (not another client's, not a
--      revoked one, not one whose login opens a different record in the portal, as _mportal_viewer picks it); the recipient's login is notified; one open request per form and recipient; each recipient
--      lists and answers only their own requests, once, against the copy that was sent (a later edit of the form
--      does not change it); cancelled requests cannot be answered; the sender is told; a worker, a viewer and
--      another organisation's staff cannot send or cancel
--   M  the worker app: a live session lists answerable published forms for the worker's own current shift and files a
--      response about that shift's client; another worker's shift, an old, cancelled or deleted client's shift, another
--      organisation's or a deleted form, and a bad, expired or revoked token are refused; works as anon (the PIN
--      session); the response count goes up on every path
--   G  surveys: a worker and a viewer can no longer insert, update or delete form definitions; staff still can; a
--      form whose definition could not be answered cannot be published (drafts can be saved)
--   D  the definition check itself: every rule (keys, types, labels, options, min/max, rating scale, size)
--   T  "blank" is any whitespace, as in the browser: tabs, line breaks and Unicode spaces
--   X  catalogue: client roles hold only SELECT on the new tables; the internal helpers are not executable by
--      client roles; only the two worker_mobile_* functions are executable by anon

begin;

create temp table fc_fail (msg text) on commit drop;
create temp table fc_res (probe text) on commit drop;
create temp table fc_ids (k text primary key, v uuid) on commit drop;
grant insert, select on fc_fail, fc_res, fc_ids to authenticated, anon;

create function pg_temp.fc(k text) returns uuid language sql stable as $f$ select v from fc_ids where fc_ids.k = $1 $f$;

-- record one probe; a failure when `got` is not `want`
create function pg_temp.fc_expect(p_probe text, p_got text, p_want text) returns void
language plpgsql as $f$
begin
  insert into fc_res values (p_probe);
  if p_got is distinct from p_want then
    insert into fc_fail values (coalesce(format('[%s got %s, want %s]', p_probe, coalesce(p_got, '<null>'), p_want),
                                         '[forms_capture_answers_regression.sql: a failure message had a NULL part]'));
  end if;
end $f$;

-- record one probe whose `got` must start with `p_prefix`
create function pg_temp.fc_prefix(p_probe text, p_got text, p_prefix text) returns void
language plpgsql as $f$
begin
  insert into fc_res values (p_probe);
  if p_got is null or left(p_got, length(p_prefix)) is distinct from p_prefix then
    insert into fc_fail values (coalesce(format('[%s got %s, want %s...]', p_probe, coalesce(p_got, '<null>'), p_prefix),
                                         '[forms_capture_answers_regression.sql: a failure message had a NULL part]'));
  end if;
end $f$;

-- run `p_sql` (one value) as login `p_uid` in role `p_role`: 'ok:<value>' or 'err:<message>'. Not undone.
create function pg_temp.fc_run(p_uid uuid, p_role text, p_sql text) returns text
language plpgsql as $f$
declare v text; v_out text;
begin
  perform set_config('request.jwt.claims',
                     case when p_uid is null then null else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql into v;
    v_out := 'ok:' || coalesce(v, '');
  exception when others then
    v_out := 'err:' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return v_out;
end $f$;

-- rows a count returns as `p_uid` (authenticated), or -1 on an error
create function pg_temp.fc_count(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text;
begin
  v := pg_temp.fc_run(p_uid, 'authenticated', p_sql);
  return case when v like 'ok:%' then substr(v, 4) else '-1' end;
end $f$;

-- a write as `p_uid` in `p_role`, undone: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.fc_try(p_uid uuid, p_role text, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  perform set_config('request.jwt.claims',
                     case when p_uid is null then null else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'fc_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'fc_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- ── fixtures, written as the owner with triggers off ──────────────────────────────────────────────────────────────
do $$
declare
  t uuid := gen_random_uuid(); o uuid := gen_random_uuid(); k text;
  v_today date;
  v_fields jsonb := '[
    {"key":"visit_summary","label":"Visit summary","type":"short_text","required":true,"clinical":false},
    {"key":"details","label":"Details","type":"long_text","required":false,"clinical":false},
    {"key":"hazards","label":"Hazards found","type":"multi_choice","required":false,"options":["Trip","Fire","Pets"],"clinical":false},
    {"key":"overall","label":"Overall","type":"single_choice","required":false,"options":["Safe","Unsafe"],"clinical":false},
    {"key":"score","label":"Score","type":"number","required":false,"min":0,"max":10,"clinical":false},
    {"key":"stars","label":"Stars","type":"rating","required":false,"clinical":false},
    {"key":"checked_on","label":"Checked on","type":"date","required":false,"clinical":false},
    {"key":"smoke_alarm","label":"Smoke alarm works","type":"yes_no","required":false,"clinical":false},
    {"key":"contact_email","label":"Email","type":"email","required":false,"clinical":false},
    {"key":"contact_phone","label":"Phone","type":"phone","required":false,"clinical":false}
  ]';
begin
  set local session_replication_role = replica;
  insert into fc_ids values ('t', t), ('o', o);
  insert into public.tenants (id, name, slug, plan) values
    (t, 'FC Care', 'fc-' || substr(md5(random()::text), 1, 10), 'business'),
    (o, 'FC Other', 'fco-' || substr(md5(random()::text), 1, 10), 'business');
  v_today := (now() at time zone public.tenant_tz(t))::date;

  foreach k in array array['mgr', 'w1', 'w2', 'unlinked', 'viewer', 'auditor', 'mgr_aud', 'part', 'fam', 'fam2', 'fam_rev',
                            'outsider', 'part2', 'fam_multi', 'fam_multi2']
  loop
    insert into fc_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.fc(k), 'authenticated', 'authenticated', k || '-' || pg_temp.fc(k) || '@fc.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.fc(k), null, k)
    on conflict (id) do update set tenant_id = null;
  end loop;
  update public.profiles set tenant_id = t
   where id in (pg_temp.fc('mgr'), pg_temp.fc('w1'), pg_temp.fc('w2'), pg_temp.fc('unlinked'), pg_temp.fc('viewer'),
                pg_temp.fc('auditor'), pg_temp.fc('mgr_aud'),
                -- portal logins stamped into the organisation by mistake: still portal logins, never staff
                pg_temp.fc('part2'), pg_temp.fc('fam2'));
  update public.profiles set tenant_id = o where id = pg_temp.fc('outsider');
  insert into public.user_roles (user_id, role) values
    (pg_temp.fc('mgr'), 'manager'), (pg_temp.fc('w1'), 'employee'), (pg_temp.fc('w2'), 'employee'),
    (pg_temp.fc('unlinked'), 'employee'), (pg_temp.fc('viewer'), 'viewer'), (pg_temp.fc('auditor'), 'auditor'),
    (pg_temp.fc('mgr_aud'), 'manager'), (pg_temp.fc('mgr_aud'), 'auditor'), (pg_temp.fc('part'), 'client'),
    (pg_temp.fc('fam'), 'family'), (pg_temp.fc('fam2'), 'family'), (pg_temp.fc('outsider'), 'manager'),
    (pg_temp.fc('part2'), 'client'), (pg_temp.fc('fam_multi'), 'family'), (pg_temp.fc('fam_multi2'), 'family');

  insert into fc_ids values ('e1', gen_random_uuid()), ('e2', gen_random_uuid()), ('eo', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values
    (pg_temp.fc('e1'), t, 'FC Worker One', pg_temp.fc('w1'), true),
    (pg_temp.fc('e2'), t, 'FC Worker Two', pg_temp.fc('w2'), true),
    (pg_temp.fc('eo'), o, 'FC Other Worker', null, true);

  -- c1: the participant w1 visits (and who has a portal login); c2: nobody w1 visits; co: another organisation's
  insert into fc_ids values ('c1', gen_random_uuid()), ('c2', gen_random_uuid()), ('co', gen_random_uuid()),
                            ('c_del', gen_random_uuid()), ('c4', gen_random_uuid());
  insert into public.clients (id, tenant_id, name, segment, status, user_id, deleted_at, created_at) values
    (pg_temp.fc('c1'), t, 'FC Dana', 'ndis', 'active', pg_temp.fc('part'), null, now() - interval '3 days'),
    (pg_temp.fc('c2'), t, 'FC Eli', 'ndis', 'active', pg_temp.fc('part2'), null, now() - interval '2 days'),
    (pg_temp.fc('co'), o, 'FC Fay', 'ndis', 'active', null, null, now()),
    (pg_temp.fc('c_del'), t, 'FC Gone', 'ndis', 'inactive', null, now(), now()),
    -- the same login on a newer record: the portal opens the oldest (c2), so c4's participant forms would go unseen
    (pg_temp.fc('c4'), t, 'FC Eli (second record)', 'ndis', 'active', pg_temp.fc('part2'), null, now() - interval '1 day');

  insert into fc_ids values ('fu', gen_random_uuid()), ('fu2', gen_random_uuid()), ('fu_rev', gen_random_uuid());
  insert into public.family_portal_users (id, tenant_id, client_id, email, name, relationship, is_active, user_id, revoked_at)
  values (pg_temp.fc('fu'), t, pg_temp.fc('c1'), 'fam@fc.test', 'FC Karen', 'Mother', true, pg_temp.fc('fam'), null),
         (pg_temp.fc('fu2'), t, pg_temp.fc('c2'), 'fam2@fc.test', 'FC Ken', 'Brother', true, pg_temp.fc('fam2'), null),
         (pg_temp.fc('fu_rev'), t, pg_temp.fc('c1'), 'famrev@fc.test', 'FC Rae', 'Aunt', true, pg_temp.fc('fam_rev'), now());
  -- one login, two contact rows: the portal opens the newer one (c1), so the older (c2) cannot be reached; and a c2
  -- contact row whose login is c1's participant (the participant record wins)
  insert into fc_ids values ('fu_m_old', gen_random_uuid()), ('fu_m_new', gen_random_uuid()), ('fu_p', gen_random_uuid());
  insert into public.family_portal_users (id, tenant_id, client_id, email, name, relationship, is_active, user_id, created_at)
  values (pg_temp.fc('fu_m_old'), t, pg_temp.fc('c2'), 'multi-a@fc.test', 'FC Mo', 'Father', true, pg_temp.fc('fam_multi'), now() - interval '2 days'),
         (pg_temp.fc('fu_m_new'), t, pg_temp.fc('c1'), 'multi-b@fc.test', 'FC Mo', 'Father', true, pg_temp.fc('fam_multi'), now() - interval '1 day'),
         (pg_temp.fc('fu_p'), t, pg_temp.fc('c2'), 'dana@fc.test', 'FC Dana', 'Sister', true, pg_temp.fc('part'), now());
  -- a login whose newer contact row was revoked: the portal opens the older, valid one
  insert into fc_ids values ('fu_m2_old', gen_random_uuid()), ('fu_m2_new', gen_random_uuid());
  insert into public.family_portal_users (id, tenant_id, client_id, email, name, relationship, is_active, user_id, created_at, revoked_at)
  values (pg_temp.fc('fu_m2_old'), t, pg_temp.fc('c2'), 'multi2-a@fc.test', 'FC Lee', 'Aunt', true, pg_temp.fc('fam_multi2'), now() - interval '2 days', null),
         (pg_temp.fc('fu_m2_new'), t, pg_temp.fc('c1'), 'multi2-b@fc.test', 'FC Lee', 'Aunt', true, pg_temp.fc('fam_multi2'), now() - interval '1 day', now());

  -- shifts: s1 w1 with c1; s2 w2 with c1; s3 nobody... with c2; so another organisation's
  insert into fc_ids values ('s1', gen_random_uuid()), ('s2', gen_random_uuid()), ('s3', gen_random_uuid()),
                            ('so', gen_random_uuid()), ('s_old', gen_random_uuid()), ('s_canc', gen_random_uuid()),
                            ('s_del', gen_random_uuid()), ('s_m7', gen_random_uuid()), ('s_m8', gen_random_uuid()),
                            ('s_p1', gen_random_uuid()), ('s_p2', gen_random_uuid()), ('s_sick', gen_random_uuid());
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type) values
    (pg_temp.fc('s1'), t, pg_temp.fc('c1'), pg_temp.fc('e1'), v_today, '09:00', '11:00', 'scheduled', 'Community access'),
    (pg_temp.fc('s2'), t, pg_temp.fc('c1'), pg_temp.fc('e2'), v_today + 1, '09:00', '11:00', 'scheduled', 'Community access'),
    (pg_temp.fc('s3'), t, pg_temp.fc('c2'), pg_temp.fc('e2'), v_today + 2, '09:00', '11:00', 'scheduled', 'Community access'),
    (pg_temp.fc('so'), o, pg_temp.fc('co'), pg_temp.fc('eo'), v_today, '09:00', '11:00', 'scheduled', 'Community access'),
    -- w1's shifts that are not current: a month ago, cancelled today, and one with a deleted client
    (pg_temp.fc('s_old'), t, pg_temp.fc('c1'), pg_temp.fc('e1'), v_today - 30, '09:00', '11:00', 'completed', 'Community access'),
    (pg_temp.fc('s_canc'), t, pg_temp.fc('c1'), pg_temp.fc('e1'), v_today, '13:00', '14:00', 'cancelled', 'Community access'),
    (pg_temp.fc('s_del'), t, pg_temp.fc('c_del'), pg_temp.fc('e1'), v_today, '15:00', '16:00', 'scheduled', 'Community access'),
    -- the window's edges (a week ago and tomorrow are in; a day further either way is out), and a sick call today
    (pg_temp.fc('s_m7'), t, pg_temp.fc('c1'), pg_temp.fc('e1'), v_today - 7, '09:00', '10:00', 'completed', 'Community access'),
    (pg_temp.fc('s_m8'), t, pg_temp.fc('c1'), pg_temp.fc('e1'), v_today - 8, '09:00', '10:00', 'completed', 'Community access'),
    (pg_temp.fc('s_p1'), t, pg_temp.fc('c1'), pg_temp.fc('e1'), v_today + 1, '16:00', '17:00', 'scheduled', 'Community access'),
    (pg_temp.fc('s_p2'), t, pg_temp.fc('c1'), pg_temp.fc('e1'), v_today + 2, '16:00', '17:00', 'scheduled', 'Community access'),
    (pg_temp.fc('s_sick'), t, pg_temp.fc('c1'), pg_temp.fc('e1'), v_today, '18:00', '19:00', 'sick', 'Community access');

  -- forms: f1 published; f_draft unpublished; f_del published but deleted; f_o another organisation's; f_bad broken
  insert into fc_ids values ('f1', gen_random_uuid()), ('f_draft', gen_random_uuid()), ('f_del', gen_random_uuid()),
                            ('f_o', gen_random_uuid()), ('f_bad', gen_random_uuid()), ('f2', gen_random_uuid());
  insert into public.surveys (id, tenant_id, title, description, questions, is_published, status, form_kind, deleted_at) values
    (pg_temp.fc('f1'), t, 'FC Home safety check', 'Before the first visit', v_fields, true, 'published', 'checklist', null),
    (pg_temp.fc('f_draft'), t, 'FC Draft', null, v_fields, false, 'draft', 'checklist', null),
    (pg_temp.fc('f_del'), t, 'FC Deleted', null, v_fields, true, 'published', 'checklist', now()),
    (pg_temp.fc('f_o'), o, 'FC Other form', null, v_fields, true, 'published', 'checklist', null),
    (pg_temp.fc('f_bad'), t, 'FC Broken', null, '[{"key":"Bad Key","label":"x","type":"short_text"}]', true, 'published', 'survey', null),
    (pg_temp.fc('f2'), t, 'FC Consent check', null,
     '[{"key":"agree","label":"Agree","type":"yes_no","required":true},{"key":"count","label":"Count","type":"number"}]',
     true, 'published', 'assessment', null);

  -- a worker-app session for w1
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, expires_at)
  values (t, pg_temp.fc('e1'), encode(digest('fc-token-w1', 'sha256'), 'hex'), now() + interval '1 day');
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, expires_at, revoked_at)
  values (t, pg_temp.fc('e1'), encode(digest('fc-token-old', 'sha256'), 'hex'), now() - interval '1 hour', null),
         (t, pg_temp.fc('e1'), encode(digest('fc-token-rev', 'sha256'), 'hex'), now() + interval '1 day', now());
  set local session_replication_role = origin;
end $$;

-- ── S: form_submit ────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare v text; v_id uuid; r record;
begin
  -- staff: any client and its shift; answers trimmed and typed
  v := pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"  All clear  ","score":"7","hazards":["Trip"],"smoke_alarm":false}'::jsonb, %L)$q$,
    pg_temp.fc('f1'), pg_temp.fc('c2'), pg_temp.fc('s3')));
  perform pg_temp.fc_prefix('S1 staff fills a form about c2 on its shift', v, 'ok:');
  if v like 'ok:%' then
    insert into fc_ids values ('r_staff', substr(v, 4)::uuid);
    select * into r from public.form_responses where id = pg_temp.fc('r_staff');
    perform pg_temp.fc_expect('S1 stored kind/client/shift/by',
      concat_ws('|', r.respondent_kind, r.client_id = pg_temp.fc('c2'), r.shift_id = pg_temp.fc('s3'), r.submitted_by = pg_temp.fc('mgr'), r.tenant_id = pg_temp.fc('t')),
      'staff|t|t|t|t');
    perform pg_temp.fc_expect('S1 stored answers are trimmed and typed', r.answers::text,
      '{"score": 7, "hazards": ["Trip"], "smoke_alarm": false, "visit_summary": "All clear"}');
    perform pg_temp.fc_expect('S1 snapshot is the form', r.form_snapshot ->> 'title', 'FC Home safety check');
  end if;
  -- staff with no shift
  v := pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"Office follow-up"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c1')));
  perform pg_temp.fc_prefix('S2 staff fills a form about c1 with no shift', v, 'ok:');
  -- worker: own client, own shift
  v := pg_temp.fc_run(pg_temp.fc('w1'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"Visit went well"}'::jsonb, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('s1')));
  perform pg_temp.fc_prefix('S3 worker fills a form about their client on their shift', v, 'ok:');
  if v like 'ok:%' then
    insert into fc_ids values ('r_worker', substr(v, 4)::uuid);
    select * into r from public.form_responses where id = pg_temp.fc('r_worker');
    perform pg_temp.fc_expect('S3 stored as worker with the employee', concat_ws('|', r.respondent_kind, r.employee_id = pg_temp.fc('e1')), 'worker|t');
  end if;
  -- worker: refused cases
  perform pg_temp.fc_expect('S4 worker, client with no care relationship', pg_temp.fc_run(pg_temp.fc('w1'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'))), 'err:client_not_found');
  perform pg_temp.fc_expect('S5 worker, another worker''s shift', pg_temp.fc_run(pg_temp.fc('w1'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('s2'))), 'err:shift_not_found');
  perform pg_temp.fc_expect('S6 unlinked worker login', pg_temp.fc_run(pg_temp.fc('unlinked'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:not_permitted');
  -- staff: refused cases
  perform pg_temp.fc_expect('S7 staff, a shift of another client', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'), pg_temp.fc('s1'))), 'err:shift_not_found');
  perform pg_temp.fc_expect('S8 staff, another organisation''s client', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('co'))), 'err:client_not_found');
  perform pg_temp.fc_expect('S9 staff, another organisation''s form', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f_o'), pg_temp.fc('c1'))), 'err:form_not_found');
  perform pg_temp.fc_expect('S10 staff, an unpublished form', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f_draft'), pg_temp.fc('c1'))), 'err:form_not_found');
  perform pg_temp.fc_expect('S11 staff, a deleted form', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f_del'), pg_temp.fc('c1'))), 'err:form_not_found');
  perform pg_temp.fc_expect('S12 another organisation''s manager', pg_temp.fc_run(pg_temp.fc('outsider'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:form_not_found');
  perform pg_temp.fc_expect('S13 viewer', pg_temp.fc_run(pg_temp.fc('viewer'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:not_permitted');
  perform pg_temp.fc_expect('S14 auditor', pg_temp.fc_run(pg_temp.fc('auditor'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:not_permitted');
  perform pg_temp.fc_expect('S15 manager who is also an auditor', pg_temp.fc_run(pg_temp.fc('mgr_aud'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:not_permitted');
  perform pg_temp.fc_expect('S16 participant portal login', pg_temp.fc_run(pg_temp.fc('part'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:not_permitted');
  perform pg_temp.fc_prefix('S17 anon cannot execute', pg_temp.fc_run(null, 'anon', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:permission denied');
  -- a worker files only on a current shift: not a month-old one, not a cancelled one; staff are not held to it
  perform pg_temp.fc_expect('S18 worker, a month-old shift', pg_temp.fc_run(pg_temp.fc('w1'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('s_old'))), 'err:shift_not_found');
  perform pg_temp.fc_expect('S19 worker, a cancelled shift', pg_temp.fc_run(pg_temp.fc('w1'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('s_canc'))), 'err:shift_not_found');
  perform pg_temp.fc_prefix('S20 staff, a month-old shift', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"Late entry"}'::jsonb, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('s_old'))), 'ok:');
  perform pg_temp.fc_expect('S21 staff, a deleted client', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c_del'))), 'err:client_not_found');
  perform pg_temp.fc_expect('S22 a participant login stamped into the organisation', pg_temp.fc_run(pg_temp.fc('part2'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'))), 'err:not_permitted');
  perform pg_temp.fc_expect('S23 a family login stamped into the organisation', pg_temp.fc_run(pg_temp.fc('fam2'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'))), 'err:not_permitted');
end $$;

-- ── V: the answer check ───────────────────────────────────────────────────────────────────────────────────────────
do $$
declare v text; v_before int; v_after int;
  v_q text := $q$select public.form_submit(%L, %L, %L::jsonb)$q$;
  probe record;
begin
  for probe in select * from (values
    ('V1 a required answer missing',  '{"details":"no summary"}',                        'err:answer_required'),
    ('V2 blank text is no answer',    '{"visit_summary":"   "}',                         'err:answer_required'),
    ('V3 an unknown key',             '{"visit_summary":"x","extra":"y"}',               'err:answer_unknown_field'),
    ('V4 a number above max',         '{"visit_summary":"x","score":11}',                'err:answer_out_of_range'),
    ('V5 a number below min',         '{"visit_summary":"x","score":-1}',                'err:answer_out_of_range'),
    ('V6 a number as words',          '{"visit_summary":"x","score":"seven"}',           'err:answer_invalid'),
    ('V7 a rating out of 1-5',        '{"visit_summary":"x","stars":6}',                 'err:answer_out_of_range'),
    ('V8 a rating that is not whole', '{"visit_summary":"x","stars":2.5}',               'err:answer_invalid'),
    ('V9 an option not offered',      '{"visit_summary":"x","overall":"Maybe"}',         'err:answer_not_an_option'),
    ('V10 a multi option not offered','{"visit_summary":"x","hazards":["Trip","Flood"]}','err:answer_not_an_option'),
    ('V11 a multi option twice',      '{"visit_summary":"x","hazards":["Trip","Trip"]}', 'err:answer_not_an_option'),
    ('V12 a single choice as a list', '{"visit_summary":"x","overall":["Safe"]}',        'err:answer_not_an_option'),
    ('V13 an impossible date',        '{"visit_summary":"x","checked_on":"2026-02-30"}', 'err:answer_invalid'),
    ('V14 a date in another format',  '{"visit_summary":"x","checked_on":"30/01/2026"}', 'err:answer_invalid'),
    ('V15 yes/no as text',            '{"visit_summary":"x","smoke_alarm":"yes"}',       'err:answer_invalid'),
    ('V16 a bad email',               '{"visit_summary":"x","contact_email":"a@b"}',     'err:answer_invalid'),
    ('V17 a phone with letters',      '{"visit_summary":"x","contact_phone":"call me"}', 'err:answer_invalid'),
    ('V18 text as a number',          '{"visit_summary":5}',                             'err:answer_invalid'),
    ('V19 answers not an object',     '["visit_summary"]',                               'err:answers_not_an_object'),
    ('V20 short text over 1000',      '{"visit_summary":"' || repeat('a', 1001) || '"}', 'err:answer_too_long'),
    ('V25 long text over 10000',      '{"visit_summary":"x","details":"' || repeat('a', 10001) || '"}', 'err:answer_too_long'),
    ('V26 email over 320',            '{"visit_summary":"x","contact_email":"' || repeat('a', 310) || '@example.test"}', 'err:answer_too_long'),
    ('V27 phone over 50',             '{"visit_summary":"x","contact_phone":"' || repeat('1', 51) || '"}', 'err:answer_too_long'),
    ('V28 a date before 1900',        '{"visit_summary":"x","checked_on":"1899-12-31"}', 'err:answer_invalid'),
    ('V29 a date after 2200',         '{"visit_summary":"x","checked_on":"2201-01-01"}', 'err:answer_invalid'),
    ('V30 multi choice as text',      '{"visit_summary":"x","hazards":"Trip"}',          'err:answer_not_an_option'),
    ('V31 a number of 13 digits',     '{"visit_summary":"x","score":"1234567890123"}',   'err:answer_invalid'),
    ('T1 a line break is no answer',  '{"visit_summary":"\n"}',                         'err:answer_required'),
    ('T2 a tab is no answer',         '{"visit_summary":"\t"}',                         'err:answer_required'),
    ('T3 a no-break space is no answer', '{"visit_summary":"\u00a0\u3000"}',           'err:answer_required')
  ) p(name, answers, want) loop
    perform pg_temp.fc_expect(probe.name,
      pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(v_q, pg_temp.fc('f1'), pg_temp.fc('c1'), probe.answers)), probe.want);
  end loop;

  select response_count into v_before from public.surveys where id = pg_temp.fc('f1');
  v := pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(v_q, pg_temp.fc('f1'), pg_temp.fc('c1'),
    '{"visit_summary":"Full","details":"' || repeat('b', 10000) || '","overall":"Safe","score":0,"stars":5,"checked_on":"2026-02-28","smoke_alarm":true,"contact_email":"kim@example.test","contact_phone":"+61 2 9999 0000","hazards":[]}'));
  perform pg_temp.fc_prefix('V21 every type answered correctly', v, 'ok:');
  select response_count into v_after from public.surveys where id = pg_temp.fc('f1');
  perform pg_temp.fc_expect('V22 the response count went up by one', (v_after - v_before)::text, '1');
  if v like 'ok:%' then
    perform pg_temp.fc_expect('V23 an empty list is no answer and is not stored',
      (select (answers ? 'hazards')::text from public.form_responses where id = substr(v, 4)::uuid), 'false');
  end if;
  perform pg_temp.fc_expect('V24 a broken form definition', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated',
    format(v_q, pg_temp.fc('f_bad'), pg_temp.fc('c1'), '{}')), 'err:form_definition_invalid');
  perform pg_temp.fc_expect('V32 a required yes/no sent as null', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated',
    format(v_q, pg_temp.fc('f2'), pg_temp.fc('c1'), '{"agree":null}')), 'err:answer_required');
  perform pg_temp.fc_prefix('V33 a required yes/no answered No', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated',
    format(v_q, pg_temp.fc('f2'), pg_temp.fc('c1'), '{"agree":false}')), 'ok:');
  perform pg_temp.fc_expect('V34 a number of 1e12 with no range on the field', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated',
    format(v_q, pg_temp.fc('f2'), pg_temp.fc('c1'), '{"agree":true,"count":1000000000000}')), 'err:answer_out_of_range');
  v := pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(v_q, pg_temp.fc('f1'), pg_temp.fc('c1'),
    '{"visit_summary":"\n\t Kept \u00a0","details":"\nLine one\nLine two\t"}'));
  perform pg_temp.fc_prefix('T4 text with line breaks and tabs around it is saved', v, 'ok:');
  if v like 'ok:%' then
    perform pg_temp.fc_expect('T4 stored without the whitespace around it, inner line breaks kept',
      (select concat_ws('|', answers ->> 'visit_summary', answers ->> 'details') from public.form_responses where id = substr(v, 4)::uuid),
      E'Kept|Line one\nLine two');
  end if;
end $$;

-- ── D: the definition check ───────────────────────────────────────────────────────────────────────────────────────
do $$
declare probe record; v text;
begin
  for probe in select * from (values
    ('D1 an empty list',                 '[]'),
    ('D2 not a list',                    '{"key":"a","label":"A","type":"short_text"}'),
    ('D3 an unknown type',               '[{"key":"a","label":"A","type":"signature"}]'),
    ('D4 no type',                       '[{"key":"a","label":"A"}]'),
    ('D5 a key with capitals',           '[{"key":"Bad","label":"A","type":"short_text"}]'),
    ('D6 a key of 61 characters',        '[{"key":"a' || repeat('b', 60) || '","label":"A","type":"short_text"}]'),
    ('D7 a repeated key',                '[{"key":"a","label":"A","type":"short_text"},{"key":"a","label":"B","type":"short_text"}]'),
    ('D8 no label',                      '[{"key":"a","type":"short_text"}]'),
    ('D9 a blank label',                 '[{"key":"a","label":" \t","type":"short_text"}]'),
    ('D10 required as text',             '[{"key":"a","label":"A","type":"short_text","required":"yes"}]'),
    ('D11 a choice with one option',     '[{"key":"a","label":"A","type":"single_choice","options":["Only"]}]'),
    ('D12 a choice with a blank option', '[{"key":"a","label":"A","type":"multi_choice","options":["One"," "]}]'),
    ('D13 a choice with a number option','[{"key":"a","label":"A","type":"single_choice","options":["One",2]}]'),
    ('D14 min as text',                  '[{"key":"a","label":"A","type":"number","min":"1"}]'),
    ('D15 a number max below min',       '[{"key":"a","label":"A","type":"number","min":5,"max":1}]'),
    ('D16 a rating 0 to 100',            '[{"key":"a","label":"A","type":"rating","min":0,"max":100}]'),
    ('D17 a rating of halves',           '[{"key":"a","label":"A","type":"rating","min":1.5,"max":5}]'),
    ('D18 a rating 5 to 5',              '[{"key":"a","label":"A","type":"rating","min":5,"max":5}]'),
    ('D28 an empty option',             '[{"key":"a","label":"A","type":"single_choice","options":["One",""]}]'),
    ('D22 a key that is not text',      '[{"key":true,"label":"A","type":"short_text"}]'),
    ('D23 a type that is not text',     '[{"key":"a","label":"A","type":["short_text"]}]'),
    ('D24 an option with spaces around it', '[{"key":"a","label":"A","type":"single_choice","options":[" One","Two"]}]'),
    ('D25 a repeated option',           '[{"key":"a","label":"A","type":"multi_choice","options":["One","One"]}]'),
    ('D26 a bound of 1e12',             '[{"key":"a","label":"A","type":"number","max":1000000000000}]'),
    ('D27 a bound beyond any number',   '[{"key":"a","label":"A","type":"number","min":-1e400}]'),
    ('D19 101 fields',                   (select jsonb_agg(jsonb_build_object('key', 'f' || g, 'label', 'F' || g, 'type', 'short_text'))::text
                                            from generate_series(1, 101) g))
  ) p(name, fields) loop
    begin
      perform public._form_definition_check(probe.fields::jsonb);
      v := 'ok';
    exception when others then v := sqlerrm;
    end;
    perform pg_temp.fc_expect(probe.name, v, 'form_definition_invalid');
    perform pg_temp.fc_expect(probe.name || ' (as a yes/no)', public._form_definition_ok(probe.fields::jsonb)::text, 'false');
  end loop;
  perform pg_temp.fc_expect('D20 a sound definition with every type passes', array_length(public._form_definition_check(
    (select questions from public.surveys where id = pg_temp.fc('f1'))), 1)::text, '10');
  perform pg_temp.fc_expect('D21 a rating 0 to 10 and a number with equal bounds pass', public._form_definition_ok(
    '[{"key":"a","label":"A","type":"rating","min":0,"max":10},{"key":"b","label":"B","type":"number","min":3,"max":3},{"key":"c","label":"C","type":"short_text","required":null}]')::text, 'true');
end $$;

-- ── P: sending to the portal and answering there ──────────────────────────────────────────────────────────────────
do $$
declare v text; v_j jsonb; v_n int; r record;
begin
  -- staff send to the participant and to Karen (c1's family contact)
  v := pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, null, 'Please fill this in before Friday', null)$q$, pg_temp.fc('f1'), pg_temp.fc('c1')));
  perform pg_temp.fc_prefix('P1 staff send a form to the participant', v, 'ok:');
  if v like 'ok:%' then insert into fc_ids values ('q_part', substr(v, 4)::uuid); end if;
  v := pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('fu')));
  perform pg_temp.fc_prefix('P2 staff send a form to a family contact', v, 'ok:');
  if v like 'ok:%' then insert into fc_ids values ('q_fam', substr(v, 4)::uuid); end if;
  select count(*) into v_n from public.notifications
   where user_id = pg_temp.fc('part') and link = '/m/p/forms' and tenant_id = pg_temp.fc('t');
  perform pg_temp.fc_expect('P3 the participant''s login is notified', v_n::text, '1');
  select count(*) into v_n from public.notifications
   where user_id = pg_temp.fc('fam') and link = '/m/f/forms' and tenant_id = pg_temp.fc('t');
  perform pg_temp.fc_expect('P4 the family login is notified', v_n::text, '1');

  perform pg_temp.fc_expect('P5 the same form to the same recipient while open', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:already_sent');
  perform pg_temp.fc_expect('P6 a family contact of another client', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('fu2'))), 'err:family_contact_not_found');
  perform pg_temp.fc_expect('P7 a revoked family contact', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('fu_rev'))), 'err:family_contact_not_found');
  perform pg_temp.fc_expect('P8 a worker cannot send', pg_temp.fc_run(pg_temp.fc('w1'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'))), 'err:not_permitted');
  perform pg_temp.fc_expect('P9 a viewer cannot send', pg_temp.fc_run(pg_temp.fc('viewer'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'))), 'err:not_permitted');
  perform pg_temp.fc_expect('P10 another organisation''s manager cannot send', pg_temp.fc_run(pg_temp.fc('outsider'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:form_not_found');
  perform pg_temp.fc_expect('P11 a broken form is not sent', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L)$q$, pg_temp.fc('f_bad'), pg_temp.fc('c1'))), 'err:form_definition_invalid');
  perform pg_temp.fc_expect('P12 a due date in the past', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, null, null, current_date - 30)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'))), 'err:invalid_due_date');

  -- a later edit of the form does not change what was sent
  update public.surveys set questions = '[{"key":"renamed","label":"Renamed","type":"short_text","required":true}]'::jsonb
   where id = pg_temp.fc('f1');

  -- each recipient lists only their own
  v := pg_temp.fc_run(pg_temp.fc('part'), 'authenticated', 'select public.mportal_forms()::text');
  perform pg_temp.fc_prefix('P13 the participant lists their forms', v, 'ok:');
  if v like 'ok:%' then
    v_j := substr(v, 4)::jsonb;
    perform pg_temp.fc_expect('P13 the participant sees only their request, with the sent fields',
      concat_ws('|', jsonb_array_length(v_j -> 'open'), v_j -> 'open' -> 0 ->> 'id', v_j -> 'open' -> 0 -> 'fields' -> 0 ->> 'key',
                v_j -> 'open' -> 0 ->> 'message'),
      concat_ws('|', 1, pg_temp.fc('q_part'), 'visit_summary', 'Please fill this in before Friday'));
  end if;
  v := pg_temp.fc_run(pg_temp.fc('fam'), 'authenticated', 'select public.mportal_forms()::text');
  if v like 'ok:%' then v_j := substr(v, 4)::jsonb; end if;
  perform pg_temp.fc_expect('P14 the family contact sees only theirs',
    case when v like 'ok:%' then concat_ws('|', jsonb_array_length(v_j -> 'open'), v_j -> 'open' -> 0 ->> 'id') else v end,
    concat_ws('|', 1, pg_temp.fc('q_fam')));
  v := pg_temp.fc_run(pg_temp.fc('fam2'), 'authenticated', 'select jsonb_array_length(public.mportal_forms() -> ''open'')::text');
  perform pg_temp.fc_expect('P15 another client''s family contact sees none', v, 'ok:0');
  perform pg_temp.fc_expect('P16 a staff login is not a portal user', pg_temp.fc_run(pg_temp.fc('w1'), 'authenticated',
    'select public.mportal_forms()::text'), 'err:not_a_portal_user');

  -- answering someone else's request
  perform pg_temp.fc_expect('P17 the participant answers the family''s request', pg_temp.fc_run(pg_temp.fc('part'), 'authenticated', format(
    $q$select public.mportal_form_answer(%L, '{"visit_summary":"x"}')::text$q$, pg_temp.fc('q_fam'))), 'err:form_request_not_found');
  perform pg_temp.fc_expect('P18 the family answers the participant''s request', pg_temp.fc_run(pg_temp.fc('fam'), 'authenticated', format(
    $q$select public.mportal_form_answer(%L, '{"visit_summary":"x"}')::text$q$, pg_temp.fc('q_part'))), 'err:form_request_not_found');
  perform pg_temp.fc_expect('P19 another client''s family answers', pg_temp.fc_run(pg_temp.fc('fam2'), 'authenticated', format(
    $q$select public.mportal_form_answer(%L, '{"visit_summary":"x"}')::text$q$, pg_temp.fc('q_fam'))), 'err:form_request_not_found');

  -- the copy that was sent decides: the new key is unknown, the old one is required
  perform pg_temp.fc_expect('P20 answers are checked against the copy that was sent', pg_temp.fc_run(pg_temp.fc('part'), 'authenticated', format(
    $q$select public.mportal_form_answer(%L, '{"renamed":"x"}')::text$q$, pg_temp.fc('q_part'))), 'err:answer_unknown_field');
  select response_count into v_n from public.surveys where id = pg_temp.fc('f1');
  v := pg_temp.fc_run(pg_temp.fc('part'), 'authenticated', format(
    $q$select public.mportal_form_answer(%L, '{"visit_summary":"I feel safe at home","stars":4}') ->> 'id'$q$, pg_temp.fc('q_part')));
  perform pg_temp.fc_prefix('P21 the participant answers their form', v, 'ok:');
  perform pg_temp.fc_expect('P21 the response count went up by one',
    ((select response_count from public.surveys where id = pg_temp.fc('f1')) - v_n)::text, '1');
  if v like 'ok:%' then
    insert into fc_ids values ('r_part', substr(v, 4)::uuid);
    select * into r from public.form_responses where id = pg_temp.fc('r_part');
    perform pg_temp.fc_expect('P21 stored as the participant, about c1, for the request',
      concat_ws('|', r.respondent_kind, r.client_id = pg_temp.fc('c1'), r.request_id = pg_temp.fc('q_part'), r.submitted_by = pg_temp.fc('part'),
                r.form_snapshot -> 'fields' -> 0 ->> 'key'),
      'participant|t|t|t|visit_summary');
    select * into r from public.form_requests where id = pg_temp.fc('q_part');
    perform pg_temp.fc_expect('P22 the request is answered', concat_ws('|', r.status, r.response_id = pg_temp.fc('r_part')), 'answered|t');
  end if;
  perform pg_temp.fc_expect('P23 a second answer', pg_temp.fc_run(pg_temp.fc('part'), 'authenticated', format(
    $q$select public.mportal_form_answer(%L, '{"visit_summary":"again"}')::text$q$, pg_temp.fc('q_part'))), 'err:form_already_answered');
  select count(*) into v_n from public.notifications
   where user_id = pg_temp.fc('mgr') and title = 'Form answered' and tenant_id = pg_temp.fc('t');
  perform pg_temp.fc_expect('P24 the sender is told', v_n::text, '1');
  -- only the sender: not every manager of the organisation (mgr_aud is one too)
  select count(*) into v_n from public.notifications where title = 'Form answered' and tenant_id = pg_temp.fc('t');
  perform pg_temp.fc_expect('P24 and only the sender', v_n::text, '1');
  v := pg_temp.fc_run(pg_temp.fc('part'), 'authenticated', 'select public.mportal_forms()::text');
  if v like 'ok:%' then v_j := substr(v, 4)::jsonb; end if;
  perform pg_temp.fc_expect('P25 the answered form is listed with its answers',
    case when v like 'ok:%' then concat_ws('|', jsonb_array_length(v_j -> 'open'), jsonb_array_length(v_j -> 'answered'),
                                           v_j -> 'answered' -> 0 -> 'answers' ->> 'visit_summary') else v end,
    '0|1|I feel safe at home');

  -- cancelling
  perform pg_temp.fc_expect('P26 a worker cannot cancel', pg_temp.fc_run(pg_temp.fc('w1'), 'authenticated', format(
    $q$select public.form_cancel_request(%L)::text$q$, pg_temp.fc('q_fam'))), 'err:not_permitted');
  perform pg_temp.fc_expect('P27 another organisation''s manager cannot cancel', pg_temp.fc_run(pg_temp.fc('outsider'), 'authenticated', format(
    $q$select public.form_cancel_request(%L)::text$q$, pg_temp.fc('q_fam'))), 'err:form_request_not_open');
  perform pg_temp.fc_expect('P28 an answered request cannot be cancelled', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_cancel_request(%L)::text$q$, pg_temp.fc('q_part'))), 'err:form_request_not_open');
  perform pg_temp.fc_expect('P29 staff cancel the family request', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_cancel_request(%L)::text$q$, pg_temp.fc('q_fam'))), 'ok:');
  perform pg_temp.fc_expect('P30 a cancelled request cannot be answered', pg_temp.fc_run(pg_temp.fc('fam'), 'authenticated', format(
    $q$select public.mportal_form_answer(%L, '{"visit_summary":"late"}')::text$q$, pg_temp.fc('q_fam'))), 'err:form_request_cancelled');
  v := pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('fu')));
  perform pg_temp.fc_prefix('P31 once cancelled, the form can be sent again', v, 'ok:');
  if v like 'ok:%' then insert into fc_ids values ('q_fam2', substr(v, 4)::uuid); end if;
  v := pg_temp.fc_run(pg_temp.fc('fam'), 'authenticated', format(
    $q$select public.mportal_form_answer(%L, '{"renamed":"Karen says fine"}') ->> 'id'$q$, pg_temp.fc('q_fam2')));
  perform pg_temp.fc_prefix('P32 the family answers the new copy', v, 'ok:');
  if v like 'ok:%' then
    insert into fc_ids values ('r_fam', substr(v, 4)::uuid);
    perform pg_temp.fc_expect('P32 stored as family with the contact',
      (select concat_ws('|', respondent_kind, family_portal_user_id = pg_temp.fc('fu')) from public.form_responses where id = pg_temp.fc('r_fam')),
      'family|t');
  end if;
  update public.surveys set questions = (select questions from public.surveys where id = pg_temp.fc('f_draft')) where id = pg_temp.fc('f1');

  -- a contact whose login opens a different record in the portal would never see the form
  perform pg_temp.fc_expect('P33 a contact row the login does not open (it opens a newer one)', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'), pg_temp.fc('fu_m_old'))), 'err:recipient_sees_another_record');
  perform pg_temp.fc_prefix('P34 the contact row the login opens', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('fu_m_new'))), 'ok:');
  v := pg_temp.fc_run(pg_temp.fc('fam_multi'), 'authenticated', 'select jsonb_array_length(public.mportal_forms() -> ''open'')::text');
  perform pg_temp.fc_expect('P34 and that login sees it', v, 'ok:1');
  v := pg_temp.fc_run(pg_temp.fc('fam'), 'authenticated', 'select jsonb_array_length(public.mportal_forms() -> ''open'')::text');
  perform pg_temp.fc_expect('P34 but another family contact of the same participant does not', v, 'ok:0');
  perform pg_temp.fc_expect('P35 a contact row whose login is a participant''s', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'), pg_temp.fc('fu_p'))), 'err:recipient_sees_another_record');
  perform pg_temp.fc_prefix('P36 staff send a form to a participant stamped into the organisation', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L)$q$, pg_temp.fc('f2'), pg_temp.fc('c2'))), 'ok:');
  v := pg_temp.fc_run(pg_temp.fc('part2'), 'authenticated', 'select (public.mportal_forms() -> ''open'' -> 0 ->> ''title'') || ''|'' || jsonb_array_length(public.mportal_forms() -> ''open'')');
  perform pg_temp.fc_expect('P36 and they list exactly that one', v, 'ok:FC Consent check|1');
  perform pg_temp.fc_prefix('P37 a contact row whose newer row was revoked is still reachable', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c2'), pg_temp.fc('fu_m2_old'))), 'ok:');
  v := pg_temp.fc_run(pg_temp.fc('fam_multi2'), 'authenticated', 'select jsonb_array_length(public.mportal_forms() -> ''open'')::text');
  perform pg_temp.fc_expect('P37 and that login sees it', v, 'ok:1');
  perform pg_temp.fc_expect('P38 a participant record the login does not open (it opens an older one)', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$select public.form_send_request(%L, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c4'))), 'err:recipient_sees_another_record');
end $$;

-- ── M: the worker app ─────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare v text; v_j jsonb; v_n int; probe record;
begin
  v := pg_temp.fc_run(null, 'anon', format($q$select public.worker_mobile_get_forms('fc-token-w1', %L)::text$q$, pg_temp.fc('s1')));
  perform pg_temp.fc_prefix('M1 the worker app lists forms for the worker''s shift', v, 'ok:');
  if v like 'ok:%' then
    v_j := substr(v, 4)::jsonb;
    perform pg_temp.fc_expect('M1 only the organisation''s published, live forms',
      (select string_agg(x ->> 'title', ',' order by x ->> 'title') from jsonb_array_elements(v_j -> 'forms') x),
      'FC Consent check,FC Home safety check');
  end if;
  select response_count into v_n from public.surveys where id = pg_temp.fc('f1');
  v := pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_submit_form('fc-token-w1', %L, %L, '{"visit_summary":"From the app"}') ->> 'id'$q$,
    pg_temp.fc('s1'), pg_temp.fc('f1')));
  perform pg_temp.fc_prefix('M2 the worker app files a response', v, 'ok:');
  perform pg_temp.fc_expect('M2 the response count went up by one',
    ((select response_count from public.surveys where id = pg_temp.fc('f1')) - v_n)::text, '1');
  if v like 'ok:%' then
    insert into fc_ids values ('r_app', substr(v, 4)::uuid);
    perform pg_temp.fc_expect('M2 about the shift''s client, by the worker',
      (select concat_ws('|', respondent_kind, client_id = pg_temp.fc('c1'), shift_id = pg_temp.fc('s1'), employee_id = pg_temp.fc('e1'),
                        submitted_by = pg_temp.fc('w1'))
         from public.form_responses where id = pg_temp.fc('r_app')),
      'worker|t|t|t|t');
  end if;
  v := pg_temp.fc_run(null, 'anon', format($q$select jsonb_array_length(public.worker_mobile_get_forms('fc-token-w1', %L) -> 'done')::text$q$, pg_temp.fc('s1')));
  perform pg_temp.fc_expect('M3 the shift lists what the worker filled on it', v, 'ok:2');
  perform pg_temp.fc_expect('M4 another worker''s shift', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_submit_form('fc-token-w1', %L, %L, '{"visit_summary":"x"}')::text$q$, pg_temp.fc('s2'), pg_temp.fc('f1'))),
    'err:Shift not found for this worker');
  perform pg_temp.fc_expect('M25 forms are not listed for another worker''s shift', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_get_forms('fc-token-w1', %L)::text$q$, pg_temp.fc('s2'))), 'err:Shift not found for this worker');
  perform pg_temp.fc_expect('M5 another organisation''s shift', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_get_forms('fc-token-w1', %L)::text$q$, pg_temp.fc('so'))), 'err:Shift not found for this worker');
  perform pg_temp.fc_expect('M6 a bad token', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_get_forms('not-a-token', %L)::text$q$, pg_temp.fc('s1'))), 'err:Invalid or expired session');
  perform pg_temp.fc_expect('M7 an unpublished form from the app', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_submit_form('fc-token-w1', %L, %L, '{"visit_summary":"x"}')::text$q$, pg_temp.fc('s1'), pg_temp.fc('f_draft'))),
    'err:form_not_found');
  perform pg_temp.fc_expect('M8 the app checks answers too', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_submit_form('fc-token-w1', %L, %L, '{"score":3}')::text$q$, pg_temp.fc('s1'), pg_temp.fc('f1'))),
    'err:answer_required');
  for probe in select * from (values
    ('M9 another organisation''s form',  'fc-token-w1',  's1',     'f_o',  'err:form_not_found'),
    ('M10 a deleted form',               'fc-token-w1',  's1',     'f_del','err:form_not_found'),
    ('M11 an expired session',           'fc-token-old', 's1',     'f1',   'err:Invalid or expired session'),
    ('M12 a revoked session',            'fc-token-rev', 's1',     'f1',   'err:Invalid or expired session'),
    ('M13 a month-old shift',            'fc-token-w1',  's_old',  'f1',   'err:Shift not found for this worker'),
    ('M14 a cancelled shift',            'fc-token-w1',  's_canc', 'f1',   'err:Shift not found for this worker'),
    ('M15 a shift whose client was deleted', 'fc-token-w1', 's_del', 'f1', 'err:Shift not found for this worker'),
    ('M19 a shift called in sick',       'fc-token-w1',  's_sick', 'f1',   'err:Shift not found for this worker'),
    ('M20 a shift eight days ago',       'fc-token-w1',  's_m8',   'f1',   'err:Shift not found for this worker'),
    ('M21 a shift the day after tomorrow','fc-token-w1', 's_p2',   'f1',   'err:Shift not found for this worker')
  ) p(name, token, shift, form, want) loop
    perform pg_temp.fc_expect(probe.name, pg_temp.fc_run(null, 'anon', format(
      $q$select public.worker_mobile_submit_form(%L, %L, %L, '{"visit_summary":"x"}')::text$q$,
      probe.token, pg_temp.fc(probe.shift), pg_temp.fc(probe.form))), probe.want);
  end loop;
  perform pg_temp.fc_expect('M16 forms are not listed for a month-old shift', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_get_forms('fc-token-w1', %L)::text$q$, pg_temp.fc('s_old'))), 'err:Shift not found for this worker');
  perform pg_temp.fc_expect('M17 nor for a shift whose client was deleted', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_get_forms('fc-token-w1', %L)::text$q$, pg_temp.fc('s_del'))), 'err:Shift not found for this worker');
  perform pg_temp.fc_expect('M18 nor with an expired session', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_get_forms('fc-token-old', %L)::text$q$, pg_temp.fc('s1'))), 'err:Invalid or expired session');
  perform pg_temp.fc_prefix('M22 a shift a week ago is in the window', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_submit_form('fc-token-w1', %L, %L, '{"visit_summary":"Late note"}') ->> 'id'$q$, pg_temp.fc('s_m7'), pg_temp.fc('f1'))), 'ok:');
  perform pg_temp.fc_prefix('M23 a shift tomorrow is in the window', pg_temp.fc_run(null, 'anon', format(
    $q$select public.worker_mobile_submit_form('fc-token-w1', %L, %L, '{"visit_summary":"Pre-visit check"}') ->> 'id'$q$, pg_temp.fc('s_p1'), pg_temp.fc('f1'))), 'ok:');
  perform pg_temp.fc_expect('M24 the web refuses a worker''s sick shift too', pg_temp.fc_run(pg_temp.fc('w1'), 'authenticated', format(
    $q$select public.form_submit(%L, %L, '{"visit_summary":"x"}'::jsonb, %L)$q$, pg_temp.fc('f1'), pg_temp.fc('c1'), pg_temp.fc('s_sick'))), 'err:shift_not_found');
end $$;

-- ── R / Q: who reads what ─────────────────────────────────────────────────────────────────────────────────────────
do $$
declare
  v_all text; v_c1_care text;
  q_all text := $q$select count(*)::text from public.form_responses where tenant_id = %L$q$;
  q_req text := $q$select count(*)::text from public.form_requests where tenant_id = %L$q$;
begin
  select count(*)::text into v_all from public.form_responses where tenant_id = pg_temp.fc('t');
  select count(*)::text into v_c1_care from public.form_responses
   where tenant_id = pg_temp.fc('t') and client_id = pg_temp.fc('c1') and respondent_kind in ('staff', 'worker');
  perform pg_temp.fc_expect('R0 fixtures: responses of every kind exist',
    (select string_agg(distinct respondent_kind, ',' order by respondent_kind) from public.form_responses where tenant_id = pg_temp.fc('t')),
    'family,participant,staff,worker');
  perform pg_temp.fc_expect('R1 staff read every response', pg_temp.fc_count(pg_temp.fc('mgr'), format(q_all, pg_temp.fc('t'))), v_all);
  perform pg_temp.fc_expect('R2 a viewer reads every response', pg_temp.fc_count(pg_temp.fc('viewer'), format(q_all, pg_temp.fc('t'))), v_all);
  perform pg_temp.fc_expect('R3 an auditor reads every response', pg_temp.fc_count(pg_temp.fc('auditor'), format(q_all, pg_temp.fc('t'))), v_all);
  perform pg_temp.fc_expect('R4 a worker reads staff/worker responses about their client only',
    pg_temp.fc_count(pg_temp.fc('w1'), format(q_all, pg_temp.fc('t'))), v_c1_care);
  perform pg_temp.fc_expect('R5 a worker reads no participant or family answer', pg_temp.fc_count(pg_temp.fc('w1'), format(
    $q$select count(*)::text from public.form_responses where respondent_kind in ('participant', 'family') or client_id = %L$q$, pg_temp.fc('c2'))), '0');
  perform pg_temp.fc_expect('R6 a worker rostered with c1 and c2 reads staff/worker responses about both',
    pg_temp.fc_count(pg_temp.fc('w2'), format(q_all, pg_temp.fc('t'))),
    (select count(*)::text from public.form_responses where tenant_id = pg_temp.fc('t') and respondent_kind in ('staff', 'worker')));
  perform pg_temp.fc_expect('R7 an unlinked worker login reads none', pg_temp.fc_count(pg_temp.fc('unlinked'), format(q_all, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('R8 a participant login reads none', pg_temp.fc_count(pg_temp.fc('part'), format(q_all, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('R9 a family login reads none', pg_temp.fc_count(pg_temp.fc('fam'), format(q_all, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('R10 another organisation''s manager reads none', pg_temp.fc_count(pg_temp.fc('outsider'), format(q_all, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('R12 a participant login stamped into the organisation reads none', pg_temp.fc_count(pg_temp.fc('part2'), format(q_all, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('R13 a family login stamped into the organisation reads none', pg_temp.fc_count(pg_temp.fc('fam2'), format(q_all, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_prefix('R11 anon holds no grant', pg_temp.fc_run(null, 'anon', format(q_all, pg_temp.fc('t'))), 'err:permission denied');

  perform pg_temp.fc_expect('Q1 staff read every request', pg_temp.fc_count(pg_temp.fc('mgr'), format(q_req, pg_temp.fc('t'))),
    (select count(*)::text from public.form_requests where tenant_id = pg_temp.fc('t')));
  perform pg_temp.fc_expect('Q2 a viewer reads every request', pg_temp.fc_count(pg_temp.fc('viewer'), format(q_req, pg_temp.fc('t'))),
    (select count(*)::text from public.form_requests where tenant_id = pg_temp.fc('t')));
  perform pg_temp.fc_expect('Q3 a worker reads no request', pg_temp.fc_count(pg_temp.fc('w1'), format(q_req, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('Q4 a participant reads no request row', pg_temp.fc_count(pg_temp.fc('part'), format(q_req, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('Q5 a family login reads no request row', pg_temp.fc_count(pg_temp.fc('fam'), format(q_req, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('Q6 another organisation''s manager reads none', pg_temp.fc_count(pg_temp.fc('outsider'), format(q_req, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('Q7 a participant login stamped into the organisation reads none', pg_temp.fc_count(pg_temp.fc('part2'), format(q_req, pg_temp.fc('t'))), '0');
  perform pg_temp.fc_expect('Q8 a family login stamped into the organisation reads none', pg_temp.fc_count(pg_temp.fc('fam2'), format(q_req, pg_temp.fc('t'))), '0');
end $$;

-- ── W: no direct writes ───────────────────────────────────────────────────────────────────────────────────────────
do $$
declare who text;
begin
  foreach who in array array['mgr', 'w1', 'viewer'] loop
    perform pg_temp.fc_expect('W1 ' || who || ' inserts a response directly', pg_temp.fc_try(pg_temp.fc(who), 'authenticated', format(
      $q$insert into public.form_responses (tenant_id, survey_id, client_id, respondent_kind, form_snapshot, answers)
         values (%L, %L, %L, 'staff', '{"fields":[]}', '{}')$q$, pg_temp.fc('t'), pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:42501');
    perform pg_temp.fc_expect('W2 ' || who || ' updates a response directly', pg_temp.fc_try(pg_temp.fc(who), 'authenticated', format(
      $q$update public.form_responses set answers = '{"visit_summary":"changed"}' where id = %L$q$, pg_temp.fc('r_worker'))), 'err:42501');
    perform pg_temp.fc_expect('W3 ' || who || ' deletes a response directly', pg_temp.fc_try(pg_temp.fc(who), 'authenticated', format(
      $q$delete from public.form_responses where id = %L$q$, pg_temp.fc('r_worker'))), 'err:42501');
    perform pg_temp.fc_expect('W4 ' || who || ' writes a request directly', pg_temp.fc_try(pg_temp.fc(who), 'authenticated', format(
      $q$update public.form_requests set status = 'sent', answered_at = null where id = %L$q$, pg_temp.fc('q_part'))), 'err:42501');
    perform pg_temp.fc_expect('W5 ' || who || ' inserts a request directly', pg_temp.fc_try(pg_temp.fc(who), 'authenticated', format(
      $q$insert into public.form_requests (tenant_id, survey_id, client_id, recipient_kind, form_snapshot, sent_by)
         values (%L, %L, %L, 'participant', '{"fields":[]}', %L)$q$, pg_temp.fc('t'), pg_temp.fc('f1'), pg_temp.fc('c2'), pg_temp.fc(who))), 'err:42501');
  end loop;
  perform pg_temp.fc_expect('W6 a participant deletes their request', pg_temp.fc_try(pg_temp.fc('part'), 'authenticated', format(
    $q$delete from public.form_requests where id = %L$q$, pg_temp.fc('q_part'))), 'err:42501');
  perform pg_temp.fc_expect('W7 anon inserts a response', pg_temp.fc_try(null, 'anon', format(
    $q$insert into public.form_responses (tenant_id, survey_id, client_id, respondent_kind, form_snapshot, answers)
       values (%L, %L, %L, 'staff', '{"fields":[]}', '{}')$q$, pg_temp.fc('t'), pg_temp.fc('f1'), pg_temp.fc('c1'))), 'err:42501');
end $$;

-- ── G: form definitions are staff-only ────────────────────────────────────────────────────────────────────────────
do $$
begin
  perform pg_temp.fc_expect('G1 a worker inserts a form', pg_temp.fc_try(pg_temp.fc('w1'), 'authenticated', format(
    $q$insert into public.surveys (tenant_id, title, questions) values (%L, 'Worker form', '[]')$q$, pg_temp.fc('t'))), 'err:42501');
  perform pg_temp.fc_expect('G2 a worker publishes a draft', pg_temp.fc_try(pg_temp.fc('w1'), 'authenticated', format(
    $q$update public.surveys set is_published = true where id = %L$q$, pg_temp.fc('f_draft'))), 'rows:0');
  perform pg_temp.fc_expect('G3 a worker deletes a form', pg_temp.fc_try(pg_temp.fc('w1'), 'authenticated', format(
    $q$delete from public.surveys where id = %L$q$, pg_temp.fc('f_draft'))), 'rows:0');
  perform pg_temp.fc_expect('G4 a viewer inserts a form', pg_temp.fc_try(pg_temp.fc('viewer'), 'authenticated', format(
    $q$insert into public.surveys (tenant_id, title, questions) values (%L, 'Viewer form', '[]')$q$, pg_temp.fc('t'))), 'err:42501');
  perform pg_temp.fc_expect('G5 a viewer unpublishes a form', pg_temp.fc_try(pg_temp.fc('viewer'), 'authenticated', format(
    $q$update public.surveys set is_published = false where id = %L$q$, pg_temp.fc('f1'))), 'rows:0');
  perform pg_temp.fc_expect('G6 staff still insert a form', pg_temp.fc_try(pg_temp.fc('mgr'), 'authenticated', format(
    $q$insert into public.surveys (tenant_id, title, questions) values (%L, 'Staff form', '[]')$q$, pg_temp.fc('t'))), 'rows:1');
  perform pg_temp.fc_expect('G7 staff still publish a draft', pg_temp.fc_try(pg_temp.fc('mgr'), 'authenticated', format(
    $q$update public.surveys set is_published = true where id = %L$q$, pg_temp.fc('f_draft'))), 'rows:1');
  perform pg_temp.fc_expect('G8 a worker still reads the forms', pg_temp.fc_count(pg_temp.fc('w1'), format(
    $q$select count(*)::text from public.surveys where id = %L$q$, pg_temp.fc('f1'))), '1');
  perform pg_temp.fc_expect('G9 staff cannot publish a form nobody could answer', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$insert into public.surveys (tenant_id, title, questions, is_published, status) values (%L, 'Broken', '[{"key":"a","label":"A","type":"single_choice","options":["Only"]}]', true, 'published') returning id::text$q$,
    pg_temp.fc('t'))), 'err:form_definition_invalid');
  perform pg_temp.fc_expect('G10 but can save it as a draft', pg_temp.fc_try(pg_temp.fc('mgr'), 'authenticated', format(
    $q$insert into public.surveys (tenant_id, title, questions) values (%L, 'Broken draft', '[{"key":"a","label":"A","type":"single_choice","options":["Only"]}]')$q$,
    pg_temp.fc('t'))), 'rows:1');
  perform pg_temp.fc_expect('G11 nor break the questions of a published form', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$update public.surveys set questions = '[{"key":"a","label":"A","type":"rating","min":0,"max":100}]' where id = %L returning id::text$q$, pg_temp.fc('f1'))), 'err:form_definition_invalid');
  perform pg_temp.fc_expect('G16 nor through an upsert', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$insert into public.surveys (id, tenant_id, title, questions) values (%L, %L, 'x', '[]') on conflict (id) do update set questions = '[{"key":"a","label":"A","type":"signature"}]' returning id::text$q$,
    pg_temp.fc('f1'), pg_temp.fc('t'))), 'err:form_definition_invalid');
  perform pg_temp.fc_expect('G15 a published form that breaks the rules can still be unpublished', pg_temp.fc_try(pg_temp.fc('mgr'), 'authenticated', format(
    $q$update public.surveys set is_published = false, status = 'draft' where id = %L$q$, pg_temp.fc('f_bad'))), 'rows:1');
  update public.surveys set is_published = false, status = 'draft' where id = pg_temp.fc('f_bad');
  perform pg_temp.fc_expect('G12 nor publish a broken draft', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$update public.surveys set is_published = true where id = %L returning id::text$q$, pg_temp.fc('f_bad'))), 'err:form_definition_invalid');
  -- a broken form that was published and then deleted cannot come back by being undeleted
  insert into fc_ids values ('f_del_bad', gen_random_uuid());
  insert into public.surveys (id, tenant_id, title, questions, is_published, status, deleted_at)
  values (pg_temp.fc('f_del_bad'), pg_temp.fc('t'), 'FC Deleted broken', '[{"key":"a","label":"A","type":"signature"}]', true, 'published', now());
  perform pg_temp.fc_expect('G14 nor undelete a published form nobody could answer', pg_temp.fc_run(pg_temp.fc('mgr'), 'authenticated', format(
    $q$update public.surveys set deleted_at = null where id = %L returning id::text$q$, pg_temp.fc('f_del_bad'))), 'err:form_definition_invalid');
  perform pg_temp.fc_expect('G13 a published form with a sound definition can still be edited', pg_temp.fc_try(pg_temp.fc('mgr'), 'authenticated', format(
    $q$update public.surveys set title = 'FC Home safety check (v2)' where id = %L$q$, pg_temp.fc('f1'))), 'rows:1');
end $$;

-- ── X: catalogue ──────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare v text;
begin
  select string_agg(format('%s:%s:%s', g.grantee, g.table_name, g.privilege_type), ',' order by g.grantee, g.table_name, g.privilege_type)
    into v
    from information_schema.role_table_grants g
   where g.table_schema = 'public' and g.table_name in ('form_responses', 'form_requests') and g.grantee in ('anon', 'authenticated', 'public');
  perform pg_temp.fc_expect('X1 client roles hold only SELECT on the new tables', v,
    'authenticated:form_requests:SELECT,authenticated:form_responses:SELECT');

  select string_agg(p.proname, ',' order by p.proname) into v
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('_form_answers_check', '_form_definition_check', '_form_definition_ok', '_form_trim', '_form_snapshot',
                       '_form_fillable', '_form_response_record', '_form_worker_shift_current', '_form_portal_record',
                       'tg_surveys_published_definition')
     and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'));
  perform pg_temp.fc_expect('X2 the internal helpers are not executable by client roles', v, null);

  select string_agg(p.proname, ',' order by p.proname) into v
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('form_submit', 'form_send_request', 'form_cancel_request', 'mportal_forms', 'mportal_form_answer',
                       'worker_mobile_get_forms', 'worker_mobile_submit_form')
     and has_function_privilege('anon', p.oid, 'execute');
  perform pg_temp.fc_expect('X3 only the worker-app functions are executable by anon', v, 'worker_mobile_get_forms,worker_mobile_submit_form');

  select string_agg(p.proname, ',' order by p.proname) into v
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('form_submit', 'form_send_request', 'form_cancel_request', 'mportal_forms', 'mportal_form_answer',
                       'worker_mobile_get_forms', 'worker_mobile_submit_form', '_form_snapshot', '_form_fillable', '_form_response_record')
     and not p.prosecdef;
  perform pg_temp.fc_expect('X4 the entry points and table readers are security definer', v, null);
end $$;

-- ── result ────────────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from fc_res;
  for r in select msg from fc_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 240 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[forms_capture_answers_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'forms capture answers regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'forms capture answers regression PASS (% probes: S, V, T, D, P, M, R, Q, W, G, X)', v_n;
end $$;

rollback;
