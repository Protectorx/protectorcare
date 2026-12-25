-- 20261224105400_waitlist_and_coordination_risks: the waitlist is kept by the organisation's staff (managers and admins)
-- and read by them and office readers; the crisis and risk register is kept by staff and the client's assigned
-- coordinator and read by them and office readers, never by workers; both are written only through their functions,
-- their histories only grow, a critical risk is escalated to the managers as it is raised, and the daily jobs remind
-- once. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   L  the waitlist: staff add and change entries (a missing field kept, a null cleared, services sorted and unique,
--      the email lowered); the viewer, the auditor, a manager-auditor, a coordinator, a worker, family and client
--      logins and anon may not; tenant B's manager gets 'not found'; staff and office readers read it and its history,
--      no one else; bad input is refused with a sentence; a contact records a note and the next follow-up; the daily
--      job tells the managers once when a follow-up falls due; offered, placed (with a client record of the
--      organisation), closed (with a reason), reopened; the history keeps the close reason, the placed client and the
--      follow-ups; only the organisation's own form submission is a source; a follow-up tomorrow is not alerted
--      today; deleting the placed client clears the link; no client role
--      writes the tables; the organisation and a client of another organisation are refused past RLS; the history
--      only grows
--   C  the register: the client's coordinator and staff raise, update, escalate, resolve and reopen; another
--      client's coordinator, a worker, the viewer, the auditor, a manager-auditor and a client login may not; tenant
--      B, a family login and a soft-deleted client get 'client not found'; staff, office readers and the client's
--      coordinators read it and its history, no one else; a critical risk (raised or updated to it) is escalated and
--      the managers and the client's other coordinators are told, never the person acting; the daily job reminds
--      the client's coordinators once (the managers when it has none), and not for a review tomorrow; a reopened
--      critical risk is escalated again; a note on a critical risk raises no new alert; emptied actions clear; the
--      history keeps each change's actions and review; the client, kind and author do not change; a critical risk
--      is escalated or resolved; an entry is not deleted while its client exists, and a non-staff login deleting
--      the client is refused (staff take the register with it); the history only grows and goes with the client
--   G  catalogue: RLS, auditor block, row audit, select-only for clients, no service-role truncate, nothing
--      anon-executable, helpers not client-callable, search_path pinned, the two daily jobs scheduled

begin;
-- the organisations here keep Sydney time, so "today" and "tomorrow" in the daily jobs' first cut (current_date) match
-- theirs at any hour of the UTC day
set local time zone 'Australia/Sydney';

create temp table wr_fail (msg text) on commit drop;
create temp table wr_res (probe text) on commit drop;
create temp table wr_ids (k text primary key, v uuid) on commit drop;
create temp table wr_tok (k text primary key, v text) on commit drop;
grant insert, select, update on wr_fail, wr_res, wr_ids, wr_tok to authenticated, anon;

create function pg_temp.wr(k text) returns uuid language sql stable as $f$ select v from wr_ids where wr_ids.k = $1 $f$;
create function pg_temp.wr_t(k text) returns text language sql stable as $f$ select v from wr_tok where wr_tok.k = $1 $f$;

-- run `p_sql` (one value) as `p_uid` (null: anon) and keep its effect: the value as text, or 'err:<sqlstate>'
create function pg_temp.wr_do(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_state text;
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
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    v := 'err:' || v_state;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

-- run a write as `p_uid` (null: anon) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.wr_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'wr_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'wr_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- run `p_sql` as `p_uid` (null: anon) and undo it: the refusal's message, or 'no error'
create function pg_temp.wr_msg(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_msg text;
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    perform set_config('role', 'anon', true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
    perform set_config('role', 'authenticated', true);
  end if;
  begin
    execute p_sql;
    raise exception using errcode = 'P0001', message = 'wr_undo';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := case when v_msg = 'wr_undo' then 'no error' else v_msg end;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

-- run `p_sql` as the owner (triggers on, past RLS) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.wr_owner(p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'wr_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'wr_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.wr_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into wr_res values (p_label);
  if p_got is distinct from p_expected then
    insert into wr_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[waitlist_and_coordination_risks_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare t uuid := gen_random_uuid(); tb uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into wr_ids values ('t', t), ('tb', tb);
  foreach k in array array['c1', 'c2', 'c3', 'c5', 'cb', 'e1'] loop insert into wr_ids values (k, gen_random_uuid()); end loop;
  insert into public.tenants (id, name, slug) values
    (t, 'WR Care', 'wr-' || substr(md5(random()::text), 1, 10)), (tb, 'WR Other', 'ws-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['mgr', 'adm', 'viewer', 'aud', 'mgraud', 'coord', 'coord1b', 'coord2', 'w1', 'fam', 'cli', 'mgrb', 'coordb'] loop
    insert into wr_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.wr(k), 'authenticated', 'authenticated', k || '-' || pg_temp.wr(k) || '@wr.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.wr(k), case when k in ('mgrb', 'coordb') then tb when k = 'fam' then null else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.wr('mgr'), 'manager'), (pg_temp.wr('adm'), 'company_admin'), (pg_temp.wr('viewer'), 'viewer'),
    (pg_temp.wr('aud'), 'auditor'), (pg_temp.wr('mgraud'), 'manager'), (pg_temp.wr('mgraud'), 'auditor'),
    (pg_temp.wr('coord'), 'employee'), (pg_temp.wr('coord1b'), 'employee'), (pg_temp.wr('coord2'), 'employee'),
    (pg_temp.wr('w1'), 'employee'), (pg_temp.wr('fam'), 'family'), (pg_temp.wr('cli'), 'client'),
    (pg_temp.wr('mgrb'), 'manager'), (pg_temp.wr('coordb'), 'employee');
  insert into public.clients (id, tenant_id, name) values
    (pg_temp.wr('c1'), t, 'Ivy Client'), (pg_temp.wr('c2'), t, 'Jo Client'), (pg_temp.wr('c3'), t, 'Kit Client'),
    (pg_temp.wr('c5'), t, 'Gone Client'), (pg_temp.wr('cb'), tb, 'Other Client');
  update public.clients set deleted_at = now() where id = pg_temp.wr('c5');
  update public.clients set user_id = pg_temp.wr('cli') where id = pg_temp.wr('c2');
  -- a form submission each, of tenant A and of tenant B
  insert into wr_ids values ('fs_a', gen_random_uuid()), ('fs_b', gen_random_uuid());
  insert into public.form_submissions (id, tenant_id, form_type) values
    (pg_temp.wr('fs_a'), t, 'participant_referral'), (pg_temp.wr('fs_b'), tb, 'participant_referral');
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values (pg_temp.wr('e1'), t, 'Worker One', pg_temp.wr('w1'), true);
  -- worker one cares for client one; coord and coord1b coordinate client one, coord2 client two, coordb B's client
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active) values (t, pg_temp.wr('c1'), pg_temp.wr('e1'), true);
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date) values
    (t, pg_temp.wr('coord'), pg_temp.wr('c1'), true, current_date - 30), (t, pg_temp.wr('coord1b'), pg_temp.wr('c1'), true, current_date - 30),
    (t, pg_temp.wr('coord2'), pg_temp.wr('c2'), true, current_date - 30), (tb, pg_temp.wr('coordb'), pg_temp.wr('cb'), true, current_date - 30);
  set local session_replication_role = origin;
end $$;

-- ---- L: the waitlist --------------------------------------------------------------------------------------------------
do $$
declare
  t uuid := pg_temp.wr('t'); c1 uuid := pg_temp.wr('c1'); c3 uuid := pg_temp.wr('c3'); cb uuid := pg_temp.wr('cb');
  v text; w1 uuid; w2 uuid; who text; v_today date := public._p10_today(pg_temp.wr('t')); v_n int;
  q_save text := 'select public.waitlist_save(%L, %L)::text';
  q_count text := 'select count(*)::text from public.client_waitlist where tenant_id = %L';
  entry jsonb := jsonb_build_object('person_name', 'Lou Waiting', 'phone', '0400 000 001', 'email', 'Lou@Example.test',
    'services', jsonb_build_array('personal_care', 'community_access', 'personal_care'), 'funding', 'ndis', 'suburb', 'Parramatta',
    'postcode', '2150', 'priority', 'high', 'notes', 'Prefers mornings');
begin
  v := pg_temp.wr_do(pg_temp.wr('mgr'), format(q_save, null, entry));
  perform pg_temp.wr_expect('L the manager adds an entry', (v ~ '^[0-9a-f-]{36}$')::text, 'true');
  if v ~ '^[0-9a-f-]{36}$' then w1 := v::uuid; insert into wr_ids values ('w_lou', w1); end if;
  perform pg_temp.wr_expect('L it is waiting, added today, services sorted and deduplicated, email lowered',
    (select format('%s/%s/%s/%s/%s', status, added_on = v_today, services, email, created_by = pg_temp.wr('mgr')) from public.client_waitlist where id = w1),
    'waiting/t/{community_access,personal_care}/lou@example.test/t');
  perform pg_temp.wr_expect('L the history says added', (select string_agg(kind, ',') from public.client_waitlist_events where waitlist_id = w1), 'added');
  perform pg_temp.wr_expect('L the company admin adds one', pg_temp.wr_try(pg_temp.wr('adm'), format(q_save, null, '{"person_name": "Max Waiting"}')), 'rows:1');
  foreach who in array array['viewer', 'aud', 'mgraud', 'coord', 'w1', 'fam', 'cli'] loop
    perform pg_temp.wr_expect('L ' || who || ' adds an entry', pg_temp.wr_try(pg_temp.wr(who), format(q_save, null, '{"person_name": "X"}')), 'err:42501');
  end loop;
  perform pg_temp.wr_expect('L anon may not call it', pg_temp.wr_try(null, format(q_save, null, '{"person_name": "X"}')), 'err:42501');
  perform pg_temp.wr_expect('L tenant B''s manager changes tenant A''s entry',
    pg_temp.wr_msg(pg_temp.wr('mgrb'), format(q_save, w1, '{"priority": "low"}')), 'waitlist entry not found');
  -- reads
  foreach who in array array['mgr', 'adm', 'viewer', 'aud'] loop
    perform pg_temp.wr_expect('L ' || who || ' reads the waitlist', pg_temp.wr_do(pg_temp.wr(who), format(q_count, t)), '1');
    perform pg_temp.wr_expect('L ' || who || ' reads its history',
      pg_temp.wr_do(pg_temp.wr(who), format('select count(*)::text from public.client_waitlist_events where waitlist_id = %L', w1)), '1');
  end loop;
  foreach who in array array['coord', 'w1', 'fam', 'cli', 'mgrb'] loop
    perform pg_temp.wr_expect('L ' || who || ' reads the waitlist', pg_temp.wr_do(pg_temp.wr(who), format(q_count, t)), '0');
    perform pg_temp.wr_expect('L ' || who || ' reads its history',
      pg_temp.wr_do(pg_temp.wr(who), format('select count(*)::text from public.client_waitlist_events where waitlist_id = %L', w1)), '0');
  end loop;
  perform pg_temp.wr_expect('L anon reads nothing', pg_temp.wr_do(null, format(q_count, t)), 'err:42501');
  -- input
  perform pg_temp.wr_expect('L a name is needed', pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, null, '{"phone": "1"}')), 'the person''s name is needed');
  perform pg_temp.wr_expect('L a bad email', pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, null, '{"person_name": "A", "email": "nope"}')), 'the email address is not valid');
  perform pg_temp.wr_expect('L a bad postcode', pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, null, '{"person_name": "A", "postcode": "21500"}')),
    'a waitlist field is out of range (services, funding, priority, postcode or length)');
  perform pg_temp.wr_expect('L an unknown service', pg_temp.wr_try(pg_temp.wr('mgr'), format(q_save, null, '{"person_name": "A", "services": ["flying"]}')), 'err:22023');
  perform pg_temp.wr_expect('L an unknown priority', pg_temp.wr_try(pg_temp.wr('mgr'), format(q_save, null, '{"person_name": "A", "priority": "asap"}')), 'err:22023');
  perform pg_temp.wr_expect('L an unknown field', pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, null, '{"person_name": "A", "ndis_number": "1"}')), 'ndis_number is not a waitlist field');
  perform pg_temp.wr_expect('L a follow-up in the past', pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, null, jsonb_build_object('person_name', 'A', 'follow_up_on', v_today - 1))), 'a follow-up is today or later');
  perform pg_temp.wr_expect('L a date that is not a date', pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, null, '{"person_name": "A", "follow_up_on": "soon"}')), 'a waitlist field is not a valid date or id');
  perform pg_temp.wr_expect('L the source is set only on adding', pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, w1, jsonb_build_object('source_submission_id', gen_random_uuid()))), 'the source of an entry is set when it is added');
  perform pg_temp.wr_expect('L services must be a list', pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, w1, '{"services": "transport"}')), 'services is a list');
  perform pg_temp.wr_expect('L a form submission of another organisation',
    pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, null, jsonb_build_object('person_name', 'A', 'source_submission_id', pg_temp.wr('fs_b')))),
    'the form submission is not one of this organisation''s');
  perform pg_temp.wr_expect('L a form submission that does not exist',
    pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_save, null, jsonb_build_object('person_name', 'A', 'source_submission_id', gen_random_uuid()))),
    'the form submission is not one of this organisation''s');
  perform pg_temp.wr_expect('L the organisation''s own form submission',
    pg_temp.wr_try(pg_temp.wr('mgr'), format(q_save, null, jsonb_build_object('person_name', 'A', 'source_submission_id', pg_temp.wr('fs_a')))), 'rows:1');
  -- an entry whose follow-up is tomorrow: the daily job leaves it alone today
  perform pg_temp.wr_do(pg_temp.wr('mgr'), format(q_save, null, jsonb_build_object('person_name', 'Tomorrow Person', 'follow_up_on', v_today + 1)));
  -- an update keeps what it does not name, and a null clears
  v := pg_temp.wr_do(pg_temp.wr('adm'), format(q_save, w1, jsonb_build_object('priority', 'urgent', 'notes', null, 'follow_up_on', v_today)));
  perform pg_temp.wr_expect('L an update keeps the rest, clears a null, sets the follow-up',
    (select format('%s/%s/%s/%s/%s', priority, coalesce(notes, 'cleared'), suburb, follow_up_on = v_today, updated_by = pg_temp.wr('adm')) from public.client_waitlist where id = w1),
    'urgent/cleared/Parramatta/t/t');
  -- contacts
  perform pg_temp.wr_expect('L a contact needs a note',
    pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_log_contact(%L, %L, null)', w1, 'x')), 'say what happened (3 to 2000 characters)');
  perform pg_temp.wr_expect('L a contact''s next follow-up is not in the past',
    pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_log_contact(%L, %L, %L)', w1, 'Called, no answer', v_today - 2)), 'a follow-up is today or later');
  perform pg_temp.wr_expect('L the viewer records a contact',
    pg_temp.wr_try(pg_temp.wr('viewer'), format('select public.waitlist_log_contact(%L, %L, null)', w1, 'Called')), 'err:42501');
  -- ---- the daily follow-up job (the entry's follow-up is today) ----
  select count(*) into v_n from public.notifications where tenant_id = t;
  v := public.run_waitlist_follow_up_cycle()::text;
  perform pg_temp.wr_expect('L the follow-up due today notifies the managers',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title = 'Waitlist follow-up due'), 'adm,mgr,mgraud');
  perform pg_temp.wr_expect('L ... with a link to the entry',
    (select bool_and(n.link = '/client-management?tab=waitlist&entry=' || w1 and n.message like 'Lou Waiting (urgent priority, waiting since %') from public.notifications n where n.tenant_id = t and n.title = 'Waitlist follow-up due')::text, 'true');
  perform public.run_waitlist_follow_up_cycle();
  perform pg_temp.wr_expect('L a second run notifies nobody again',
    (select count(*)::text from public.notifications where tenant_id = t and title = 'Waitlist follow-up due'), '3');
  perform pg_temp.wr_expect('L a follow-up due tomorrow is not alerted today',
    (select count(*)::text from public.notifications where tenant_id = t and message like 'Tomorrow Person%'), '0');
  perform pg_temp.wr_expect('L tenant B''s manager is not told', (select count(*)::text from public.notifications where user_id = pg_temp.wr('mgrb')), '0');
  v := pg_temp.wr_do(pg_temp.wr('mgr'), format('select public.waitlist_log_contact(%L, %L, %L)::text', w1, 'Called, will call back Friday', v_today + 3));
  perform pg_temp.wr_expect('L the contact is recorded with the next follow-up',
    (select format('%s/%s', w.follow_up_on = v_today + 3, (select string_agg(kind || ':' || coalesce(note, ''), ',' order by created_at, kind) from public.client_waitlist_events e where e.waitlist_id = w1)) from public.client_waitlist w where w.id = w1),
    't/added:,contacted:Called, will call back Friday,updated:');
  -- status
  perform pg_temp.wr_expect('L offered', pg_temp.wr_do(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''offered'', null, null, %L)::text', w1, 'Mon/Wed mornings offered')), '');
  perform pg_temp.wr_expect('L offered twice', pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''offered'', null, null, null)', w1)), 'only a waiting entry is offered a place');
  perform pg_temp.wr_expect('L placed needs the client record', pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''placed'', null, null, null)', w1)), 'choose the client record the person became');
  perform pg_temp.wr_expect('L placed with another organisation''s client', pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''placed'', %L, null, null)', w1, cb)), 'choose the client record the person became');
  perform pg_temp.wr_expect('L placed with a soft-deleted client', pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''placed'', %L, null, null)', w1, pg_temp.wr('c5'))), 'choose the client record the person became');
  perform pg_temp.wr_expect('L closed needs a reason', pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''closed'', null, null, null)', w1)), 'say why the entry is closed');
  perform pg_temp.wr_expect('L closed as other needs a note', pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''closed'', null, ''other'', null)', w1)), 'say why the entry is closed');
  perform pg_temp.wr_expect('L an unknown status', pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''lost'', null, null, null)', w1)), 'a waitlist entry is waiting, offered, placed or closed');
  perform pg_temp.wr_expect('L the viewer places it', pg_temp.wr_try(pg_temp.wr('viewer'), format('select public.waitlist_set_status(%L, ''placed'', %L, null, null)', w1, c3)), 'err:42501');
  perform pg_temp.wr_expect('L placed with client three', pg_temp.wr_do(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''placed'', %L, null, ''Started 2 Jan'')::text', w1, c3)), '');
  perform pg_temp.wr_expect('L it is placed, linked, with no follow-up',
    (select format('%s/%s/%s', status, client_id = c3, coalesce(follow_up_on::text, 'none')) from public.client_waitlist where id = w1), 'placed/t/none');
  perform pg_temp.wr_expect('L a placed entry takes no contact', pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_log_contact(%L, %L, null)', w1, 'Called again')), 'reopen the entry before recording a contact');
  perform pg_temp.wr_expect('L deleting the client clears the link, the entry stays placed',
    pg_temp.wr_owner(format('do $x$ begin delete from public.clients where id = %L; if (select format(''%%s/%%s'', status, coalesce(client_id::text, ''none'')) from public.client_waitlist where id = %L) <> ''placed/none'' then raise exception ''wrong''; end if; end $x$', c3, w1)), 'rows:0');
  perform pg_temp.wr_expect('L reopened', pg_temp.wr_do(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''waiting'', null, null, ''Placement fell through'')::text', w1)), '');
  perform pg_temp.wr_expect('L reopened: waiting, unlinked',
    (select format('%s/%s', status, coalesce(client_id::text, 'none')) from public.client_waitlist where id = w1), 'waiting/none');
  perform pg_temp.wr_expect('L reopening a waiting entry', pg_temp.wr_msg(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''waiting'', null, null, null)', w1)), 'the entry is already waiting');
  perform pg_temp.wr_expect('L closed as no longer needed', pg_temp.wr_do(pg_temp.wr('mgr'), format('select public.waitlist_set_status(%L, ''closed'', null, ''no_longer_needed'', null)::text', w1)), '');
  perform pg_temp.wr_expect('L the history keeps why it closed and whom it became (the entry clears them on reopening)',
    (select string_agg(kind || ':' || coalesce(closed_reason, client_id::text, '-'), ',' order by kind) from public.client_waitlist_events
      where waitlist_id = w1 and kind in ('placed', 'closed')), format('closed:no_longer_needed,placed:%s', c3));
  perform pg_temp.wr_expect('L the history keeps the follow-ups set',
    (select string_agg(kind, ',' order by kind) from public.client_waitlist_events where waitlist_id = w1 and follow_up_on is not null), 'contacted,updated');
  perform pg_temp.wr_expect('L the full history, in order',
    (select string_agg(kind, ',' order by created_at, kind) from public.client_waitlist_events where waitlist_id = w1), 'added,closed,contacted,offered,placed,reopened,updated');
  -- guards past RLS
  perform pg_temp.wr_expect('L D no client role inserts an entry directly',
    pg_temp.wr_try(pg_temp.wr('mgr'), format('insert into public.client_waitlist (tenant_id, person_name, added_on) values (%L, ''X'', current_date)', t)), 'err:42501');
  perform pg_temp.wr_expect('L D no client role updates an entry directly',
    pg_temp.wr_try(pg_temp.wr('mgr'), format('update public.client_waitlist set priority = ''low'' where id = %L', w1)), 'err:42501');
  perform pg_temp.wr_expect('L D no client role deletes an entry directly',
    pg_temp.wr_try(pg_temp.wr('mgr'), format('delete from public.client_waitlist where id = %L', w1)), 'err:42501');
  perform pg_temp.wr_expect('L D no client role writes the history directly',
    pg_temp.wr_try(pg_temp.wr('mgr'), format('insert into public.client_waitlist_events (tenant_id, waitlist_id, kind) values (%L, %L, ''note'')', t, w1)), 'err:42501');
  perform pg_temp.wr_expect('L T the organisation does not change', pg_temp.wr_owner(format('update public.client_waitlist set tenant_id = %L where id = %L', pg_temp.wr('tb'), w1)), 'err:55000');
  perform pg_temp.wr_expect('L T a client of another organisation', pg_temp.wr_owner(format('update public.client_waitlist set client_id = %L where id = %L', cb, w1)), 'err:42501');
  perform pg_temp.wr_expect('L T the history does not change', pg_temp.wr_owner(format('update public.client_waitlist_events set note = ''x'' where waitlist_id = %L', w1)), 'err:55000');
  perform pg_temp.wr_expect('L T the history is not deleted', pg_temp.wr_owner(format('delete from public.client_waitlist_events where waitlist_id = %L', w1)), 'err:55000');
  perform pg_temp.wr_expect('L T the history is not truncated', pg_temp.wr_owner('truncate public.client_waitlist_events'), 'err:55000');
  perform pg_temp.wr_expect('L T the entry goes with its history', pg_temp.wr_owner(format('delete from public.client_waitlist where id = %L', w1)), 'rows:1');
  perform pg_temp.wr_expect('L T closed needs a reason (the table)', pg_temp.wr_owner(format('update public.client_waitlist set closed_reason = null where id = %L', w1)), 'err:23514');
end $$;

-- ---- C: the crisis and risk register -------------------------------------------------------------------------------
do $$
declare
  t uuid := pg_temp.wr('t'); c1 uuid := pg_temp.wr('c1'); c2 uuid := pg_temp.wr('c2'); c3 uuid := pg_temp.wr('c3');
  cb uuid := pg_temp.wr('cb'); v text; r1 uuid; r2 uuid; r3 uuid; who text; v_today date := public._p10_today(pg_temp.wr('t')); v_n int;
  q_raise text := 'select public.coordination_risk_raise(%L, %L, %L, %L, %L, %L, %L)::text';
  q_count text := 'select count(*)::text from public.coordination_client_risks where client_id = %L';
  q_hist text := 'select count(*)::text from public.coordination_client_risk_updates where client_id = %L';
begin
  v := pg_temp.wr_do(pg_temp.wr('coord'), format(q_raise, c1, 'housing', 'medium', 'Tenancy at risk', 'Lease ends in March', 'Housing referral made', v_today + 7));
  perform pg_temp.wr_expect('C the client''s coordinator raises a risk', (v ~ '^[0-9a-f-]{36}$')::text, 'true');
  if v ~ '^[0-9a-f-]{36}$' then r1 := v::uuid; end if;
  perform pg_temp.wr_expect('C it is open, raised by the coordinator, with its history',
    (select format('%s/%s/%s', r.status, r.raised_by = pg_temp.wr('coord'), (select string_agg(u.kind || ':' || u.severity || ':' || u.status, ',') from public.coordination_client_risk_updates u where u.risk_id = r.id))
       from public.coordination_client_risks r where r.id = r1), 'open/t/raised:medium:open');
  -- (kept: the daily review below reminds the managers about it)
  v := pg_temp.wr_do(pg_temp.wr('mgr'), format(q_raise, c3, 'financial', 'low', 'Unpaid rent', null, null, null));
  perform pg_temp.wr_expect('C the manager raises one for a client with no coordinator', (v ~ '^[0-9a-f-]{36}$')::text, 'true');
  foreach who in array array['coord2', 'w1', 'viewer', 'aud', 'mgraud', 'cli'] loop
    perform pg_temp.wr_expect('C ' || who || ' raises a risk for client one',
      pg_temp.wr_try(pg_temp.wr(who), format(q_raise, c1, 'other', 'low', 'Something', null, null, null)), 'err:42501');
  end loop;
  foreach who in array array['mgrb', 'fam', 'coordb'] loop
    perform pg_temp.wr_expect('C ' || who || ' raises a risk for client one',
      pg_temp.wr_msg(pg_temp.wr(who), format(q_raise, c1, 'other', 'low', 'Something', null, null, null)), 'client not found');
  end loop;
  perform pg_temp.wr_expect('C a soft-deleted client', pg_temp.wr_msg(pg_temp.wr('mgr'), format(q_raise, pg_temp.wr('c5'), 'other', 'low', 'Something', null, null, null)), 'client not found');
  perform pg_temp.wr_expect('C anon may not call it', pg_temp.wr_try(null, format(q_raise, c1, 'other', 'low', 'Something', null, null, null)), 'err:42501');
  -- input
  perform pg_temp.wr_expect('C a bad category', pg_temp.wr_msg(pg_temp.wr('coord'), format(q_raise, c1, 'weather', 'low', 'Something', null, null, null)), 'choose the kind of risk');
  perform pg_temp.wr_expect('C a bad severity', pg_temp.wr_msg(pg_temp.wr('coord'), format(q_raise, c1, 'other', 'extreme', 'Something', null, null, null)), 'severity is low, medium, high or critical');
  perform pg_temp.wr_expect('C a title too short', pg_temp.wr_msg(pg_temp.wr('coord'), format(q_raise, c1, 'other', 'low', 'x', null, null, null)), 'give the risk a short title (3 to 200 characters)');
  perform pg_temp.wr_expect('C a review in the past', pg_temp.wr_msg(pg_temp.wr('coord'), format(q_raise, c1, 'other', 'low', 'Something', null, null, v_today - 1)), 'a review is today or later');
  -- reads
  foreach who in array array['mgr', 'adm', 'viewer', 'aud', 'coord', 'coord1b'] loop
    perform pg_temp.wr_expect('C ' || who || ' reads client one''s register', pg_temp.wr_do(pg_temp.wr(who), format(q_count, c1)), '1');
    perform pg_temp.wr_expect('C ' || who || ' reads its history', pg_temp.wr_do(pg_temp.wr(who), format(q_hist, c1)), '1');
  end loop;
  foreach who in array array['coord2', 'w1', 'fam', 'cli', 'mgrb', 'coordb'] loop
    perform pg_temp.wr_expect('C ' || who || ' reads client one''s register', pg_temp.wr_do(pg_temp.wr(who), format(q_count, c1)), '0');
    perform pg_temp.wr_expect('C ' || who || ' reads its history', pg_temp.wr_do(pg_temp.wr(who), format(q_hist, c1)), '0');
  end loop;
  perform pg_temp.wr_expect('C anon reads nothing', pg_temp.wr_do(null, format(q_count, c1)), 'err:42501');
  -- critical: escalated at once, the managers and the other coordinators told, not the raiser
  select count(*) into v_n from public.notifications where tenant_id = t;
  v := pg_temp.wr_do(pg_temp.wr('coord'), format(q_raise, c1, 'self_harm_suicide', 'critical', 'Expressed suicidal thoughts', 'Told the worker on Tuesday', 'Crisis line called; GP today', null));
  if v ~ '^[0-9a-f-]{36}$' then r2 := v::uuid; end if;
  perform pg_temp.wr_expect('C a critical risk is escalated as it is raised',
    (select format('%s/%s/%s', status, escalated_by = pg_temp.wr('coord'), escalation_note) from public.coordination_client_risks where id = r2), 'escalated/t/Raised as critical');
  perform pg_temp.wr_expect('C ... the managers and the other coordinator are told, the raiser is not',
    (select string_agg(p.full_name || '=' || split_part(n.link, '?', 1), ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title = 'Critical risk raised: Ivy Client'), 'adm=/client-management,coord1b=/coordination,mgr=/client-management,mgraud=/client-management');
  -- update
  perform pg_temp.wr_expect('C the coordinator updates severity and moves it to monitoring',
    pg_temp.wr_do(pg_temp.wr('coord'), format('select public.coordination_risk_update(%L, ''high'', ''monitoring'', ''Weekly check-ins'', %L, ''Lease extended a month'')::text', r1, v_today + 14)), '');
  perform pg_temp.wr_expect('C ... stored, with its history',
    (select format('%s/%s/%s/%s', r.severity, r.status, r.actions, (select string_agg(u.kind || ':' || u.severity || ':' || u.status, ',' order by u.created_at, u.kind) from public.coordination_client_risk_updates u where u.risk_id = r.id))
       from public.coordination_client_risks r where r.id = r1), 'high/monitoring/Weekly check-ins/raised:medium:open,updated:high:monitoring');
  perform pg_temp.wr_expect('C the history keeps the actions and review of each change',
    (select format('%s/%s', u.actions, u.review_on = v_today + 14) from public.coordination_client_risk_updates u where u.risk_id = r1 and u.kind = 'updated'), 'Weekly check-ins/t');
  perform pg_temp.wr_expect('C an update cannot escalate or resolve by status',
    pg_temp.wr_msg(pg_temp.wr('coord'), format('select public.coordination_risk_update(%L, null, ''resolved'', null, null, null)', r1)), 'escalate or resolve a risk with its own action');
  perform pg_temp.wr_expect('C another client''s coordinator updates it',
    pg_temp.wr_try(pg_temp.wr('coord2'), format('select public.coordination_risk_update(%L, ''low'', null, null, null, null)', r1)), 'err:42501');
  perform pg_temp.wr_expect('C tenant B''s manager updates it',
    pg_temp.wr_msg(pg_temp.wr('mgrb'), format('select public.coordination_risk_update(%L, ''low'', null, null, null, null)', r1)), 'risk not found');
  v := pg_temp.wr_do(pg_temp.wr('mgr'), format('select public.coordination_risk_update(%L, null, ''open'', null, null, ''GP seen'')::text', r2));
  perform pg_temp.wr_expect('C an escalated risk stays escalated when an update asks for open',
    (select format('%s/%s', v, status) from public.coordination_client_risks where id = r2), '/escalated');
  select count(*) into v_n from public.notifications where tenant_id = t;
  perform pg_temp.wr_expect('C raising a risk to critical escalates it',
    pg_temp.wr_do(pg_temp.wr('coord1b'), format('select public.coordination_risk_update(%L, ''critical'', null, null, null, ''Eviction notice served'')::text', r1)), '');
  perform pg_temp.wr_expect('C ... escalated, and the managers and the other coordinator are told',
    (select format('%s/%s', (select status from public.coordination_client_risks where id = r1),
      (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
        where n.tenant_id = t and n.title = 'Risk escalated: Ivy Client' and n.message = 'Tenancy at risk is now critical.'))), 'escalated/adm,coord,mgr,mgraud');
  -- escalate, resolve, reopen
  v := pg_temp.wr_do(pg_temp.wr('coord2'), format(q_raise, c2, 'carer_breakdown', 'high', 'Carer in hospital', null, null, null));
  if v ~ '^[0-9a-f-]{36}$' then r3 := v::uuid; end if;
  foreach who in array array['w1', 'viewer', 'aud', 'coord', 'mgraud'] loop
    perform pg_temp.wr_expect('C ' || who || ' escalates client two''s risk',
      pg_temp.wr_try(pg_temp.wr(who), format('select public.coordination_risk_escalate(%L, %L)', r3, 'Escalate this now')), 'err:42501');
    perform pg_temp.wr_expect('C ' || who || ' resolves client two''s risk',
      pg_temp.wr_try(pg_temp.wr(who), format('select public.coordination_risk_resolve(%L, %L)', r3, 'All sorted now')), 'err:42501');
  end loop;
  perform pg_temp.wr_expect('C tenant B''s manager escalates it',
    pg_temp.wr_msg(pg_temp.wr('mgrb'), format('select public.coordination_risk_escalate(%L, %L)', r3, 'Escalate this now')), 'risk not found');
  perform pg_temp.wr_expect('C escalation needs a note', pg_temp.wr_msg(pg_temp.wr('coord2'), format('select public.coordination_risk_escalate(%L, %L)', r3, 'no')), 'say why it is escalated (5 to 4000 characters)');
  perform pg_temp.wr_expect('C the coordinator escalates', pg_temp.wr_do(pg_temp.wr('coord2'), format('select public.coordination_risk_escalate(%L, %L)::text', r3, 'No respite available this week')), '');
  perform pg_temp.wr_expect('C ... the managers are told, the escalating coordinator is not',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title = 'Risk escalated: Jo Client'), 'adm,mgr,mgraud');
  perform pg_temp.wr_expect('C escalating twice', pg_temp.wr_msg(pg_temp.wr('coord2'), format('select public.coordination_risk_escalate(%L, %L)', r3, 'Still none')), 'only an open or monitored risk is escalated');
  perform pg_temp.wr_expect('C resolving needs the outcome', pg_temp.wr_msg(pg_temp.wr('coord2'), format('select public.coordination_risk_resolve(%L, %L)', r3, 'ok')), 'say how it was resolved (5 to 4000 characters)');
  perform pg_temp.wr_expect('C the coordinator resolves', pg_temp.wr_do(pg_temp.wr('coord2'), format('select public.coordination_risk_resolve(%L, %L)::text', r3, 'Emergency respite booked; carer home')), '');
  perform pg_temp.wr_expect('C a resolved risk is not changed', pg_temp.wr_msg(pg_temp.wr('coord2'), format('select public.coordination_risk_update(%L, ''low'', null, null, null, null)', r3)), 'reopen the risk before changing it');
  perform pg_temp.wr_expect('C a resolved risk is not escalated', pg_temp.wr_msg(pg_temp.wr('coord2'), format('select public.coordination_risk_escalate(%L, %L)', r3, 'Again please')), 'only an open or monitored risk is escalated');
  perform pg_temp.wr_expect('C resolving twice', pg_temp.wr_msg(pg_temp.wr('coord2'), format('select public.coordination_risk_resolve(%L, %L)', r3, 'Done again')), 'the risk is already resolved');
  foreach who in array array['w1', 'viewer', 'aud', 'coord', 'mgraud'] loop
    perform pg_temp.wr_expect('C ' || who || ' reopens client two''s risk',
      pg_temp.wr_try(pg_temp.wr(who), format('select public.coordination_risk_reopen(%L, %L)', r3, 'Back again now')), 'err:42501');
  end loop;
  perform pg_temp.wr_expect('C reopening needs a note', pg_temp.wr_msg(pg_temp.wr('coord2'), format('select public.coordination_risk_reopen(%L, %L)', r3, '')), 'say why it is reopened (5 to 4000 characters)');
  perform pg_temp.wr_expect('C reopening an open risk', pg_temp.wr_msg(pg_temp.wr('coord'), format('select public.coordination_risk_reopen(%L, %L)', r1, 'Why not')), 'only a resolved risk is reopened');
  perform pg_temp.wr_expect('C reopened', pg_temp.wr_do(pg_temp.wr('coord2'), format('select public.coordination_risk_reopen(%L, %L)::text', r3, 'Carer readmitted')), '');
  perform pg_temp.wr_expect('C its history, in order',
    (select string_agg(kind || ':' || status, ',' order by created_at, kind) from public.coordination_client_risk_updates where risk_id = r3), 'escalated:escalated,raised:open,reopened:open,resolved:resolved');
  perform pg_temp.wr_expect('C reopened clears the outcome',
    (select format('%s/%s', status, coalesce(resolution, 'none')) from public.coordination_client_risks where id = r3), 'open/none');
  -- a critical risk, resolved and reopened, is escalated again and the managers are told again
  perform pg_temp.wr_do(pg_temp.wr('coord'), format('select public.coordination_risk_resolve(%L, %L)::text', r2, 'Safety plan in place, GP follow-up'));
  perform pg_temp.wr_do(pg_temp.wr('coord'), format('select public.coordination_risk_reopen(%L, %L)::text', r2, 'Further disclosure today'));
  perform pg_temp.wr_expect('C a reopened critical risk is escalated again',
    (select format('%s/%s', status, escalation_note) from public.coordination_client_risks where id = r2), 'escalated/Reopened as critical');
  perform pg_temp.wr_expect('C ... and the managers and the other coordinator are told',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title = 'Critical risk reopened: Ivy Client'), 'adm,coord1b,mgr,mgraud');
  select count(*) into v_n from public.notifications where tenant_id = t and message like '%is now critical.';
  perform pg_temp.wr_do(pg_temp.wr('coord'), format('select public.coordination_risk_update(%L, ''critical'', null, null, null, ''Crisis team visited'')::text', r2));
  perform pg_temp.wr_expect('C a note on a risk that is already critical raises no "now critical" alert',
    (select (count(*) - v_n)::text from public.notifications where tenant_id = t and message like '%is now critical.'), '0');
  -- a risk with a review tomorrow: the daily job leaves it alone today
  perform pg_temp.wr_do(pg_temp.wr('coord2'), format(q_raise, c2, 'other', 'low', 'Tomorrow review', null, null, v_today + 1));
  -- the daily review job: client one's risk r1 and client three's risk with a review today
  perform pg_temp.wr_do(pg_temp.wr('coord'), format('select public.coordination_risk_update(%L, null, null, null, %L, null)::text', r1, v_today));
  perform pg_temp.wr_do(pg_temp.wr('mgr'), format('select public.coordination_risk_update(id, null, null, null, %L, null)::text from public.coordination_client_risks where client_id = %L', v_today, c3));
  select count(*) into v_n from public.notifications where tenant_id = t;
  perform public.run_coordination_risk_review_cycle();
  perform pg_temp.wr_expect('C a review due today reminds client one''s coordinators (not the managers)',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title = 'Risk review due: Ivy Client'), 'coord,coord1b');
  perform pg_temp.wr_expect('C ... and a client with no coordinator reminds the managers',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title = 'Risk review due: Kit Client'), 'adm,mgr,mgraud');
  perform public.run_coordination_risk_review_cycle();
  perform pg_temp.wr_expect('C a second run reminds nobody again',
    (select count(*)::text from public.notifications where tenant_id = t and title like 'Risk review due:%'), '5');
  -- a manager acting is not told about their own action; the other managers are
  perform pg_temp.wr_do(pg_temp.wr('mgr'), format('select public.coordination_risk_update(id, ''critical'', null, null, null, ''Arrears notice'')::text from public.coordination_client_risks where client_id = %L', c3));
  perform pg_temp.wr_expect('C a manager escalating is not told about it; the other managers are',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title = 'Risk escalated: Kit Client'), 'adm,mgraud');
  perform pg_temp.wr_expect('C a review due tomorrow is not reminded today',
    (select count(*)::text from public.notifications where tenant_id = t and message like 'Tomorrow review%'), '0');
  perform pg_temp.wr_do(pg_temp.wr('coord'), format('select public.coordination_risk_update(%L, null, null, '''', %L, null)::text', r1, v_today));
  perform pg_temp.wr_expect('C emptied actions are cleared', (select coalesce(actions, 'cleared') from public.coordination_client_risks where id = r1), 'cleared');
  perform pg_temp.wr_expect('C tenant B is never told', (select count(*)::text from public.notifications where user_id in (pg_temp.wr('mgrb'), pg_temp.wr('coordb'))), '0');
  -- direct writes and guards
  perform pg_temp.wr_expect('C D no client role inserts a risk directly',
    pg_temp.wr_try(pg_temp.wr('mgr'), format('insert into public.coordination_client_risks (tenant_id, client_id, category, severity, title, raised_by) values (%L, %L, ''other'', ''low'', ''Sneaky'', %L)', t, c1, pg_temp.wr('mgr'))), 'err:42501');
  perform pg_temp.wr_expect('C D no client role updates a risk directly',
    pg_temp.wr_try(pg_temp.wr('coord'), format('update public.coordination_client_risks set severity = ''low'' where id = %L', r1)), 'err:42501');
  perform pg_temp.wr_expect('C D no client role deletes a risk directly',
    pg_temp.wr_try(pg_temp.wr('mgr'), format('delete from public.coordination_client_risks where id = %L', r1)), 'err:42501');
  perform pg_temp.wr_expect('C T the client does not change', pg_temp.wr_owner(format('update public.coordination_client_risks set client_id = %L where id = %L', c2, r1)), 'err:55000');
  perform pg_temp.wr_expect('C T the kind does not change', pg_temp.wr_owner(format('update public.coordination_client_risks set category = ''other'' where id = %L', r1)), 'err:55000');
  perform pg_temp.wr_expect('C T who raised it does not change', pg_temp.wr_owner(format('update public.coordination_client_risks set raised_by = %L where id = %L', pg_temp.wr('mgr'), r1)), 'err:55000');
  perform pg_temp.wr_expect('C T a risk for another organisation''s client',
    pg_temp.wr_owner(format('insert into public.coordination_client_risks (tenant_id, client_id, category, severity, title, raised_by) values (%L, %L, ''other'', ''low'', ''Cross'', %L)', t, cb, pg_temp.wr('mgr'))), 'err:42501');
  perform pg_temp.wr_expect('C T a critical risk is escalated or resolved (the table)',
    pg_temp.wr_owner(format('update public.coordination_client_risks set status = ''open'' where id = %L', r2)), 'err:23514');
  perform pg_temp.wr_expect('C T resolved needs an outcome (the table)',
    pg_temp.wr_owner(format('update public.coordination_client_risks set status = ''resolved'', resolved_at = now() where id = %L', r1)), 'err:23514');
  perform pg_temp.wr_expect('C T the history does not change', pg_temp.wr_owner(format('update public.coordination_client_risk_updates set note = ''x'' where risk_id = %L', r1)), 'err:55000');
  perform pg_temp.wr_expect('C T the history is not deleted', pg_temp.wr_owner(format('delete from public.coordination_client_risk_updates where risk_id = %L', r1)), 'err:55000');
  perform pg_temp.wr_expect('C T the history is not truncated', pg_temp.wr_owner('truncate public.coordination_client_risk_updates'), 'err:55000');
  perform pg_temp.wr_expect('C T a register entry is not deleted while its client exists',
    pg_temp.wr_owner(format('delete from public.coordination_client_risks where id = %L', r1)), 'err:55000');
  -- the cascade as a signed-in login deleting the client (past the clients table's own policy)
  perform pg_temp.wr_expect('C T a non-staff login deleting a client with a register is refused, with the guard''s sentence',
    pg_temp.wr_owner(format('do $x$ begin perform set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true); begin delete from public.clients where id = %L; raise exception ''deleted''; exception when insufficient_privilege then if sqlerrm <> ''only a manager or administrator deletes a client with a crisis and risk register'' then raise exception ''wrong refusal: %%'', sqlerrm; end if; end; end $x$', pg_temp.wr('w1'), c1)), 'rows:0');
  perform pg_temp.wr_expect('C T staff deleting a client takes its register',
    pg_temp.wr_owner(format('do $x$ begin perform set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true); delete from public.clients where id = %L; if exists (select 1 from public.coordination_client_risks where client_id = %L) then raise exception ''left''; end if; end $x$', pg_temp.wr('mgr'), c1, c1)), 'rows:0');
  perform pg_temp.wr_expect('C T deleting the client takes its register with it',
    pg_temp.wr_owner(format('do $x$ begin delete from public.clients where id = %L; if exists (select 1 from public.coordination_client_risk_updates where client_id = %L) then raise exception ''left''; end if; end $x$', c2, c2)), 'rows:0');
end $$;

-- ---- G: catalogue ----------------------------------------------------------------------------------------------------
do $$
declare t text; v_cmd text; f text; v_bad text;
begin
  foreach t in array array['client_waitlist', 'client_waitlist_events', 'coordination_client_risks', 'coordination_client_risk_updates'] loop
    perform pg_temp.wr_expect('G RLS on ' || t, (select relrowsecurity::text from pg_class where oid = ('public.' || t)::regclass), 'true');
    perform pg_temp.wr_expect('G auditor block on ' || t,
      (select count(*)::text from pg_trigger where tgrelid = ('public.' || t)::regclass and tgname = 'trg_auditor_read_only'), '1');
    perform pg_temp.wr_expect('G row audit on ' || t,
      (select count(*)::text from pg_trigger where tgrelid = ('public.' || t)::regclass and tgfoid = 'public.tg_audit_row()'::regprocedure), '1');
    foreach v_cmd in array array['insert', 'update', 'delete', 'truncate'] loop
      perform pg_temp.wr_expect(format('G no client role may %s %s', v_cmd, t),
        (has_table_privilege('anon', 'public.' || t, v_cmd) or has_table_privilege('authenticated', 'public.' || t, v_cmd))::text, 'false');
    end loop;
    perform pg_temp.wr_expect('G the service role may not truncate ' || t, has_table_privilege('service_role', 'public.' || t, 'truncate')::text, 'false');
    perform pg_temp.wr_expect('G anon may not read ' || t, has_table_privilege('anon', 'public.' || t, 'select')::text, 'false');
  end loop;
  select string_agg(p.proname, ',' order by p.proname) into v_bad from pg_proc p
   where p.pronamespace = 'public'::regnamespace and (p.proname like '%waitlist%' or p.proname like '%coordination_risk%' or p.proname like '%p10%')
     and has_function_privilege('anon', p.oid, 'execute');
  perform pg_temp.wr_expect('G no new function is anon-executable', coalesce(v_bad, '-'), '-');
  foreach f in array array['public._waitlist_gate()', 'public._coordination_risk_gate(uuid)', 'public._coordination_risk_load(uuid)',
                           'public._coordination_risk_check(text, text, text, text, text, date, uuid)', 'public._p10_today(uuid)',
                           'public.run_waitlist_follow_up_cycle()', 'public.run_coordination_risk_review_cycle()',
                           'public.tg_p10_row_guard()', 'public.tg_p10_history_append_only()'] loop
    perform pg_temp.wr_expect('G a client role executes ' || f,
      (has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute'))::text, 'false');
  end loop;
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and (p.proname like '%waitlist%' or p.proname like '%coordination_risk%' or p.proname like '%p10%')
     and not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%');
  perform pg_temp.wr_expect('G every definer function pins its search_path', coalesce(v_bad, '-'), '-');
  perform pg_temp.wr_expect('G the daily jobs are scheduled',
    (select string_agg(jobname || '@' || schedule, ',' order by jobname) from cron.job where jobname in ('waitlist-follow-ups', 'coordination-risk-reviews')),
    'coordination-risk-reviews@45 20 * * *,waitlist-follow-ups@40 20 * * *');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from wr_res;
  for r in select msg from wr_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 235 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[waitlist_and_coordination_risks_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'waitlist and coordination risks regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'waitlist and coordination risks regression PASS (% probes: L, C, G)', v_n;
end $$;

rollback;
