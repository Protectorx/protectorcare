-- 20261223140200_client_alerts_and_contact_preference: client alerts reach the worker on shift, only for their own
-- clients and only the ones staff mean them to see; only staff write them; the contact preference is enforced by the
-- rule its senders use. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   R  who reads client_alerts rows: staff, a viewer, an auditor and the client's coordinator read every alert of the
--      client; a worker rostered to the client reads only the ones shown to workers; a worker of the same organisation
--      who is not rostered to the client reads none; another organisation's manager reads none (cross-tenant); nor
--      does a family portal login, an archived worker whose shift was long ago, a worker whose only shift was 40 days
--      ago or whose only shift is cancelled; a worker with an active assignment does; anon has no table privilege
--   G  staff read and change the two new client columns through the API role (column grants)
--   W  who writes them: only through client_alert_add / client_alert_end. The manager adds one (recorded as theirs)
--      and ends one (recorded as ended by them; ending it again is refused); nobody, the manager included, writes the
--      table directly; a worker, a viewer, an auditor and a coordinator add and end none; another organisation's
--      manager adds none to this organisation's client and ends none of its alerts; a deleted client takes none; a
--      level outside the three and an empty title are refused
--   S  client_alert_summary: every alert, most serious first, for staff, a viewer and the coordinator; the shown ones
--      for the rostered worker; refused for the unrostered worker and for another organisation's manager; not
--      executable by anon; _client_alert_items not executable by anon or authenticated
--   L  what the list holds: severe/anaphylaxis allergies are critical, other allergies warnings; ended and
--      out-of-window alerts, resolved conditions, unauthorised and lapsed restrictive practices are left out; an
--      alert dated for later appears on that date
--   M  worker_mobile_get_shift carries the worker's list and the contact preference for their own shift, and refuses
--      another worker's token and another organisation's worker
--   P  the contact preference: contact_channel_allowed's rule; client_contact_withheld matches the client's phone in
--      any format and its email in any case, honours written = email, ignores other organisations' and deleted
--      clients; a preference outside the four is refused; "+61 0412...", "0061 ..." and "61 0412..." match; a phone
--      shared with such a client (another household member, a worker) is withheld too; email campaigns leave out a
--      client who asked not to be emailed

begin;

create temp table ca_fail (msg text) on commit drop;
create temp table ca_res (probe text) on commit drop;
create temp table ca_ids (k text primary key, v uuid) on commit drop;
grant insert, select on ca_fail, ca_res, ca_ids to authenticated;

create function pg_temp.ca(k text) returns uuid language sql stable as $f$ select v from ca_ids where ca_ids.k = $1 $f$;

-- what `p_sql` returns (one value, as text) when run as `p_uid`, or 'err:<sqlstate>'
create function pg_temp.ca_val(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_state text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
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

-- runs a write as `p_uid` and undoes it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.ca_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'ca_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'ca_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.ca_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into ca_res values (p_label);
  if p_got is distinct from p_expected then
    insert into ca_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[client_alerts_contact_pref_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  ta uuid := gen_random_uuid(); tb uuid := gen_random_uuid(); k text; v_today date;
begin
  set local session_replication_role = replica;
  insert into ca_ids values ('ta', ta), ('tb', tb);
  insert into public.tenants (id, name, slug) values
    (ta, 'CA Care', 'ca-' || substr(md5(random()::text), 1, 10)),
    (tb, 'CB Care', 'cb-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['mgr', 'w1', 'w2', 'viewer', 'aud', 'coord', 'mgrb', 'wb', 'w3', 'w4', 'w5', 'w6', 'w7', 'fam'] loop
    insert into ca_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.ca(k), 'authenticated', 'authenticated', k || '-' || pg_temp.ca(k) || '@ca.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.ca(k), case when k in ('mgrb', 'wb') then tb when k = 'fam' then null else ta end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.ca('mgr'), 'manager'), (pg_temp.ca('w1'), 'employee'), (pg_temp.ca('w2'), 'employee'),
    (pg_temp.ca('viewer'), 'viewer'), (pg_temp.ca('aud'), 'auditor'), (pg_temp.ca('mgrb'), 'manager'),
    (pg_temp.ca('wb'), 'employee'), (pg_temp.ca('w3'), 'employee'), (pg_temp.ca('w4'), 'employee'),
    (pg_temp.ca('w5'), 'employee'), (pg_temp.ca('w6'), 'employee'), (pg_temp.ca('w7'), 'employee'), (pg_temp.ca('fam'), 'family');

  v_today := (now() at time zone public.tenant_tz(ta))::date;
  insert into ca_ids values ('e1', gen_random_uuid()), ('e2', gen_random_uuid()), ('eb', gen_random_uuid()),
    ('c1', gen_random_uuid()), ('c2', gen_random_uuid()), ('c3', gen_random_uuid()), ('c4', gen_random_uuid()),
    ('cb', gen_random_uuid()), ('s1', gen_random_uuid()), ('s1b', gen_random_uuid()), ('sb', gen_random_uuid()),
    ('a1', gen_random_uuid()), ('a2', gen_random_uuid()), ('a3', gen_random_uuid()), ('a4', gen_random_uuid()),
    ('a5', gen_random_uuid()), ('ab', gen_random_uuid()), ('e3', gen_random_uuid()), ('e4', gen_random_uuid()),
    ('e5', gen_random_uuid()), ('e6', gen_random_uuid()), ('c5', gen_random_uuid()), ('c6', gen_random_uuid()),
    ('c7', gen_random_uuid()), ('e7', gen_random_uuid()), ('a6', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values
    (pg_temp.ca('e1'), ta, 'Worker One', pg_temp.ca('w1'), true),
    (pg_temp.ca('e3'), ta, 'Archived Worker', pg_temp.ca('w3'), false),
    (pg_temp.ca('e4'), ta, 'Lapsed Worker', pg_temp.ca('w4'), true),
    (pg_temp.ca('e5'), ta, 'Assigned Worker', pg_temp.ca('w5'), true),
    (pg_temp.ca('e6'), ta, 'Cancelled Worker', pg_temp.ca('w6'), true),
    (pg_temp.ca('e7'), ta, 'Left Today Worker', pg_temp.ca('w7'), false),
    (pg_temp.ca('e2'), ta, 'Worker Two', pg_temp.ca('w2'), true),
    (pg_temp.ca('eb'), tb, 'Worker B', pg_temp.ca('wb'), true);
  insert into public.clients (id, tenant_id, name, phone, email, contact_channel_preference, contact_preference_note, deleted_at) values
    (pg_temp.ca('c1'), ta, 'Alex Rivers', '0412 345 678', 'alex@ca.test', 'written', 'Letters to the PO box', null),
    (pg_temp.ca('c2'), ta, 'Bo Second', null, null, null, null, null),
    (pg_temp.ca('c3'), ta, 'Cy Texter', '+61 400 111 222', 'cy@ca.test', 'sms', null, null),
    (pg_temp.ca('c4'), ta, 'Di Gone', '0400 999 888', 'di@ca.test', 'email', null, now()),
    (pg_temp.ca('cb'), tb, 'Other Org Client', '0412 345 678', 'alex@ca.test', 'phone', null, null),
    -- a household phone shared by a written-only client and one with no preference
    (pg_temp.ca('c5'), ta, 'Ed Household', '0455 000 111', null, 'written', null, null),
    (pg_temp.ca('c6'), ta, 'Flo Household', '0455 000 111', null, null, null, null),
    -- an email-only client whose phone is also worker one's (a family carer employed by the provider)
    (pg_temp.ca('c7'), ta, 'Gus Carer-Family', '0433 111 000', null, 'email', null, null);
  update public.employees set phone = '0433 111 000' where id = pg_temp.ca('e1');
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date)
  values (ta, pg_temp.ca('coord'), pg_temp.ca('c1'), true, v_today - 30);

  -- worker one is rostered to c1 today and on the day alert a5 starts; worker B to cb
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.ca('s1'), ta, pg_temp.ca('c1'), pg_temp.ca('e1'), v_today, '09:00', '11:00', 'scheduled'),
    (pg_temp.ca('s1b'), ta, pg_temp.ca('c1'), pg_temp.ca('e1'), v_today + 10, '09:00', '11:00', 'scheduled'),
    (pg_temp.ca('sb'), tb, pg_temp.ca('cb'), pg_temp.ca('eb'), v_today, '09:00', '11:00', 'scheduled');
  -- the archived worker's shift with c1 was 400 days ago; the lapsed worker's 40 days ago; the cancelled one's is
  -- next week but cancelled; the assigned worker has no shift, only an active assignment
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (ta, pg_temp.ca('c1'), pg_temp.ca('e3'), v_today - 400, '09:00', '11:00', 'completed'),
    (ta, pg_temp.ca('c1'), pg_temp.ca('e4'), v_today - 40, '09:00', '11:00', 'completed'),
    (ta, pg_temp.ca('c1'), pg_temp.ca('e6'), v_today + 7, '09:00', '11:00', 'cancelled'),
    -- an archived worker still on today's roster
    (ta, pg_temp.ca('c1'), pg_temp.ca('e7'), v_today, '13:00', '15:00', 'scheduled');
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active) values (ta, pg_temp.ca('c1'), pg_temp.ca('e5'), true);

  insert into public.client_alerts (id, tenant_id, client_id, category, level, title, detail, show_to_workers, starts_on, ends_on, ended_at, created_by) values
    (pg_temp.ca('a1'), ta, pg_temp.ca('c1'), 'home', 'warning', 'Dog on property', 'Ask for it to be put out back.', true, null, null, null, pg_temp.ca('mgr')),
    (pg_temp.ca('a2'), ta, pg_temp.ca('c1'), 'other', 'info', 'Fee dispute open', 'Office only.', false, null, null, null, pg_temp.ca('mgr')),
    (pg_temp.ca('a3'), ta, pg_temp.ca('c1'), 'risk', 'critical', 'Falls risk', 'Walker within reach at all times.', true, null, null, null, pg_temp.ca('mgr')),
    (pg_temp.ca('a4'), ta, pg_temp.ca('c1'), 'safety', 'warning', 'Smoke alarm faulty', null, true, null, null, now() - interval '1 day', pg_temp.ca('mgr')),
    (pg_temp.ca('a5'), ta, pg_temp.ca('c1'), 'medical', 'warning', 'Post-surgery: no lifting', null, true, v_today + 10, v_today + 20, null, pg_temp.ca('mgr')),
    (pg_temp.ca('ab'), tb, pg_temp.ca('cb'), 'risk', 'critical', 'Other org alert', null, true, null, null, null, pg_temp.ca('mgrb')),
    (pg_temp.ca('a6'), ta, pg_temp.ca('c7'), 'other', 'info', 'To be ended', null, true, null, null, null, pg_temp.ca('mgr'));

  insert into public.client_allergies (tenant_id, client_id, allergen, reaction, severity) values
    (ta, pg_temp.ca('c1'), 'Peanuts', 'Swelling of the throat', 'anaphylaxis'),
    (ta, pg_temp.ca('c1'), 'Penicillin', 'Rash', 'mild');
  insert into public.client_allergies (tenant_id, client_id, allergen, severity, ended_at) values
    (ta, pg_temp.ca('c1'), 'Latex', 'severe', now() - interval '3 days');
  insert into public.client_conditions (tenant_id, client_id, condition, status, management_notes) values
    (ta, pg_temp.ca('c1'), 'Epilepsy', 'active', 'Seizure plan in the folder by the door.');
  insert into public.client_conditions (tenant_id, client_id, condition, status, resolved_at) values
    (ta, pg_temp.ca('c1'), 'Asthma', 'resolved', now() - interval '1 year');
  insert into public.client_clinical_profile (client_id, tenant_id, communication_needs) values
    (pg_temp.ca('c1'), ta, 'Uses Auslan; write things down if unsure.');
  insert into public.restrictive_practice_authorisations (tenant_id, client_id, practice_type, description, status, review_date) values
    (ta, pg_temp.ca('c1'), 'environmental', 'Kitchen knives locked away.', 'authorised', v_today + 60),
    (ta, pg_temp.ca('c1'), 'physical', 'Not yet authorised.', 'pending', v_today + 60),
    (ta, pg_temp.ca('c1'), 'chemical', 'Lapsed authorisation.', 'authorised', v_today - 1);
  insert into public.behaviour_support_plans (tenant_id, client_id, practitioner_name) values (ta, pg_temp.ca('c1'), 'Dr Lee');
  set local session_replication_role = origin;
end $$;

-- R: who reads the rows
do $$
declare q text := 'select count(*) from public.client_alerts where client_id = %L';
        q_hidden text := 'select count(*) from public.client_alerts where id = %L';
begin
  perform pg_temp.ca_expect('R1 manager reads every alert of c1', pg_temp.ca_val(pg_temp.ca('mgr'), format(q, pg_temp.ca('c1'))), '5');
  perform pg_temp.ca_expect('R2 rostered worker reads the shown alerts of c1', pg_temp.ca_val(pg_temp.ca('w1'), format(q, pg_temp.ca('c1'))), '4');
  perform pg_temp.ca_expect('R2b rostered worker does not read the hidden alert', pg_temp.ca_val(pg_temp.ca('w1'), format(q_hidden, pg_temp.ca('a2'))), '0');
  perform pg_temp.ca_expect('R3 unrostered worker reads no alert of c1', pg_temp.ca_val(pg_temp.ca('w2'), format(q, pg_temp.ca('c1'))), '0');
  perform pg_temp.ca_expect('R4 viewer reads every alert of c1', pg_temp.ca_val(pg_temp.ca('viewer'), format(q, pg_temp.ca('c1'))), '5');
  perform pg_temp.ca_expect('R5 auditor reads every alert of c1', pg_temp.ca_val(pg_temp.ca('aud'), format(q, pg_temp.ca('c1'))), '5');
  perform pg_temp.ca_expect('R6 coordinator reads every alert of c1', pg_temp.ca_val(pg_temp.ca('coord'), format(q, pg_temp.ca('c1'))), '5');
  perform pg_temp.ca_expect('R7 other organisation manager reads no alert of c1', pg_temp.ca_val(pg_temp.ca('mgrb'), format(q, pg_temp.ca('c1'))), '0');
  perform pg_temp.ca_expect('R8 worker reads no alert of another organisation', pg_temp.ca_val(pg_temp.ca('w1'), format(q, pg_temp.ca('cb'))), '0');
  perform pg_temp.ca_expect('R9 other organisation worker reads its own client alert', pg_temp.ca_val(pg_temp.ca('wb'), format(q, pg_temp.ca('cb'))), '1');
  perform pg_temp.ca_expect('R10 a family portal login reads no alert', pg_temp.ca_val(pg_temp.ca('fam'), format(q, pg_temp.ca('c1'))), '0');
  perform pg_temp.ca_expect('R11 an archived worker with an old shift reads no alert', pg_temp.ca_val(pg_temp.ca('w3'), format(q, pg_temp.ca('c1'))), '0');
  perform pg_temp.ca_expect('R11b an archived worker reads no alert, even with a shift today', pg_temp.ca_val(pg_temp.ca('w7'), format(q, pg_temp.ca('c1'))), '0');
  perform pg_temp.ca_expect('R12 a worker whose only shift was 40 days ago reads no alert', pg_temp.ca_val(pg_temp.ca('w4'), format(q, pg_temp.ca('c1'))), '0');
  perform pg_temp.ca_expect('R13 a worker whose only shift is cancelled reads no alert', pg_temp.ca_val(pg_temp.ca('w6'), format(q, pg_temp.ca('c1'))), '0');
  perform pg_temp.ca_expect('R14 a worker with an active assignment reads the shown alerts', pg_temp.ca_val(pg_temp.ca('w5'), format(q, pg_temp.ca('c1'))), '4');
  perform pg_temp.ca_expect('R15 anon has no privilege on the table', has_table_privilege('anon', 'public.client_alerts', 'select')::text, 'false');
end $$;

-- G: the new client columns through the API role
do $$
begin
  perform pg_temp.ca_expect('G1 the manager reads the preference and its note',
    pg_temp.ca_val(pg_temp.ca('mgr'), format('select contact_channel_preference || ''|'' || contact_preference_note from public.clients where id = %L', pg_temp.ca('c1'))),
    'written|Letters to the PO box');
  perform pg_temp.ca_expect('G2 the manager changes the preference',
    pg_temp.ca_try(pg_temp.ca('mgr'), format('update public.clients set contact_channel_preference = ''sms'', contact_preference_note = null where id = %L', pg_temp.ca('c1'))),
    'rows:1');
  -- the Clients tab's own select list (ClientsTab.tsx)
  perform pg_temp.ca_expect('G3 the client list query of the app runs',
    pg_temp.ca_val(pg_temp.ca('mgr'), format('select (count(*) > 0)::text from (select id, user_id, tenant_id, name, preferred_name, company, email, phone, address, city, state, zip_code, country, notes, status, segment, ndis_number_mask, aged_care_number_mask, date_of_birth, gender, primary_disability, support_level, is_complex, primary_language, requires_interpreter, cultural_considerations, support_coordination_level, plan_management_type, plan_manager_name, plan_manager_email, plan_manager_phone, support_coordinator_name, support_coordinator_email, support_coordinator_phone, contact_channel_preference, contact_preference_note, source_participant_id, location_id, created_at, updated_at, deleted_at from public.clients where tenant_id = %L) x', pg_temp.ca('ta'))),
    'true');
end $$;

-- W: who writes them
do $$
declare
  ta uuid := pg_temp.ca('ta'); c7 uuid := pg_temp.ca('c7'); c1 uuid := pg_temp.ca('c1');
  q_add text := 'select public.client_alert_add(%L, %L)::text';
  q_end text := 'select public.client_alert_end(%L)::text';
  q_ins text := 'insert into public.client_alerts (tenant_id, client_id, title) values (%L, %L, %L)';
  q_upd text := 'update public.client_alerts set detail = %L where id = %L';
  q_del text := 'delete from public.client_alerts where id = %L';
  who text; v text; v_id text;
begin
  v_id := pg_temp.ca_val(pg_temp.ca('mgr'), format(q_add, c7, 'Stairs at the front'));
  perform pg_temp.ca_expect('W1 the manager adds an alert', case when v_id ~ '^[0-9a-f-]{36}$' then 'added' else v_id end, 'added');
  perform pg_temp.ca_expect('W1b recorded as the manager''s',
    (select (created_by = pg_temp.ca('mgr') and tenant_id = ta and client_id = c7)::text from public.client_alerts
      where id::text = v_id), 'true');
  perform pg_temp.ca_expect('W2 the manager ends an alert', pg_temp.ca_val(pg_temp.ca('mgr'), format(q_end, pg_temp.ca('a6'))), '');
  perform pg_temp.ca_expect('W2b recorded as ended by the manager',
    (select (ended_at is not null and ended_by = pg_temp.ca('mgr'))::text from public.client_alerts where id = pg_temp.ca('a6')), 'true');
  perform pg_temp.ca_expect('W2c an ended alert is not ended again', pg_temp.ca_val(pg_temp.ca('mgr'), format(q_end, pg_temp.ca('a6'))), 'err:42501');
  foreach who in array array['mgr', 'w1', 'w2', 'viewer', 'aud', 'coord'] loop
    perform pg_temp.ca_expect('W3 ' || who || ' writes the table directly in no way',
      pg_temp.ca_try(pg_temp.ca(who), format(q_ins, ta, c1, 'Direct')) || ' ' || pg_temp.ca_try(pg_temp.ca(who), format(q_upd, 'changed', pg_temp.ca('a1')))
        || ' ' || pg_temp.ca_try(pg_temp.ca(who), format(q_del, pg_temp.ca('a3'))), 'err:42501 err:42501 err:42501');
  end loop;
  foreach who in array array['w1', 'w2', 'viewer', 'aud', 'coord'] loop
    perform pg_temp.ca_expect('W4 ' || who || ' adds no alert', pg_temp.ca_val(pg_temp.ca(who), format(q_add, c1, 'Not mine to write')), 'err:42501');
    perform pg_temp.ca_expect('W5 ' || who || ' ends no alert', pg_temp.ca_val(pg_temp.ca(who), format(q_end, pg_temp.ca('a3'))), 'err:42501');
  end loop;
  perform pg_temp.ca_expect('W7 another organisation''s manager adds no alert to this organisation''s client',
    pg_temp.ca_val(pg_temp.ca('mgrb'), format(q_add, c1, 'Cross-tenant')), 'err:42501');
  perform pg_temp.ca_expect('W8 another organisation''s manager ends none of this organisation''s alerts',
    pg_temp.ca_val(pg_temp.ca('mgrb'), format(q_end, pg_temp.ca('a3'))), 'err:42501');
  perform pg_temp.ca_expect('W9 a deleted client takes no alert', pg_temp.ca_val(pg_temp.ca('mgr'), format(q_add, pg_temp.ca('c4'), 'Too late')), 'err:42501');
  perform pg_temp.ca_expect('W12 a level outside the three is refused',
    pg_temp.ca_val(pg_temp.ca('mgr'), format('select public.client_alert_add(%L, %L, %L, %L)::text', c7, 'X', 'risk', 'urgent')), 'err:23514');
  perform pg_temp.ca_expect('W13 an empty title is refused', pg_temp.ca_val(pg_temp.ca('mgr'), format(q_add, c7, '   ')), 'err:23514');
  perform pg_temp.ca_expect('W14 anon runs neither function',
    (has_function_privilege('anon', 'public.client_alert_add(uuid, text, text, text, text, boolean, date, date)', 'execute')
     or has_function_privilege('anon', 'public.client_alert_end(uuid)', 'execute'))::text, 'false');
end $$;

-- S: the summary function
do $$
declare
  c1 uuid := pg_temp.ca('c1');
  q_n text := 'select jsonb_array_length(public.client_alert_summary(%L)->''alerts'')';
  q_titles text := 'select string_agg(x->>''title'', ''|'' order by o) from jsonb_array_elements(public.client_alert_summary(%L)->''alerts'') with ordinality as t(x, o)';
  v_worker_titles text := 'Falls risk|Peanuts|Dog on property|Penicillin|Environmental|Behaviour support plan in place|Epilepsy|Communication|Written contact only: no phone calls or texts';
begin
  perform pg_temp.ca_expect('S1 manager: every alert', pg_temp.ca_val(pg_temp.ca('mgr'), format(q_n, c1)), '10');
  perform pg_temp.ca_expect('S1b manager: most serious first',
    pg_temp.ca_val(pg_temp.ca('mgr'), format(q_titles, c1)),
    'Falls risk|Peanuts|Dog on property|Penicillin|Environmental|Fee dispute open|Behaviour support plan in place|Epilepsy|Communication|Written contact only: no phone calls or texts');
  perform pg_temp.ca_expect('S2 rostered worker: the shown alerts', pg_temp.ca_val(pg_temp.ca('w1'), format(q_titles, c1)), v_worker_titles);
  perform pg_temp.ca_expect('S3 unrostered worker is refused', pg_temp.ca_val(pg_temp.ca('w2'), format(q_n, c1)), 'err:42501');
  perform pg_temp.ca_expect('S4 other organisation manager is refused', pg_temp.ca_val(pg_temp.ca('mgrb'), format(q_n, c1)), 'err:42501');
  perform pg_temp.ca_expect('S5 coordinator: every alert', pg_temp.ca_val(pg_temp.ca('coord'), format(q_n, c1)), '10');
  perform pg_temp.ca_expect('S6 viewer: every alert', pg_temp.ca_val(pg_temp.ca('viewer'), format(q_n, c1)), '10');
  perform pg_temp.ca_expect('S7 summary carries the preference and its note',
    pg_temp.ca_val(pg_temp.ca('w1'), format('select (public.client_alert_summary(%L) - ''alerts'')::text', c1)),
    '{"contact_preference": "written", "contact_preference_note": "Letters to the PO box"}');
  perform pg_temp.ca_expect('S8 anon cannot run the summary',
    has_function_privilege('anon', 'public.client_alert_summary(uuid, date)', 'execute')::text, 'false');
  perform pg_temp.ca_expect('S9 anon cannot run the item builder',
    has_function_privilege('anon', 'public._client_alert_items(uuid, date, boolean)', 'execute')::text, 'false');
  perform pg_temp.ca_expect('S10 authenticated cannot run the item builder',
    has_function_privilege('authenticated', 'public._client_alert_items(uuid, date, boolean)', 'execute')::text, 'false');
  perform pg_temp.ca_expect('S12 an auditor: every alert', pg_temp.ca_val(pg_temp.ca('aud'), format(q_n, c1)), '10');
  perform pg_temp.ca_expect('S13 a family portal login is refused', pg_temp.ca_val(pg_temp.ca('fam'), format(q_n, c1)), 'err:42501');
  perform pg_temp.ca_expect('S14 an archived worker is refused', pg_temp.ca_val(pg_temp.ca('w3'), format(q_n, c1)), 'err:42501');
  perform pg_temp.ca_expect('S14b an archived worker on today''s roster is refused', pg_temp.ca_val(pg_temp.ca('w7'), format(q_n, c1)), 'err:42501');
  perform pg_temp.ca_expect('S15 a lapsed worker is refused', pg_temp.ca_val(pg_temp.ca('w4'), format(q_n, c1)), 'err:42501');
  perform pg_temp.ca_expect('S16 staff see which alerts are office only',
    pg_temp.ca_val(pg_temp.ca('mgr'), format('select string_agg(x->>''title'', ''|'') from jsonb_array_elements(public.client_alert_summary(%L)->''alerts'') x where (x->>''office_only'')::boolean', c1)),
    'Fee dispute open');
  perform pg_temp.ca_expect('S11 a deleted client is refused',
    pg_temp.ca_val(pg_temp.ca('mgr'), format(q_n, pg_temp.ca('c4'))), 'err:42501');
end $$;

-- L: what the list holds
do $$
declare
  c1 uuid := pg_temp.ca('c1'); v_today date := (now() at time zone public.tenant_tz(pg_temp.ca('ta')))::date; v_j jsonb;
begin
  v_j := public._client_alert_items(c1, v_today, true);
  perform pg_temp.ca_expect('L1 anaphylaxis is critical',
    (select x->>'level' from jsonb_array_elements(v_j) x where x->>'title' = 'Peanuts'), 'critical');
  perform pg_temp.ca_expect('L2 a mild allergy is a warning, with its severity and reaction',
    (select (x->>'level') || ' / ' || (x->>'detail') from jsonb_array_elements(v_j) x where x->>'title' = 'Penicillin'), 'warning / Mild · Rash');
  perform pg_temp.ca_expect('L3 ended allergy, ended alert, resolved condition, pending and lapsed practices are left out',
    (select count(*) from jsonb_array_elements(v_j) x
      where x->>'title' in ('Latex', 'Smoke alarm faulty', 'Asthma', 'Physical', 'Chemical', 'Post-surgery: no lifting'))::text, '0');
  perform pg_temp.ca_expect('L4 an alert dated for later appears on that date',
    (select count(*) from jsonb_array_elements(public._client_alert_items(c1, v_today + 10, true)) x
      where x->>'title' = 'Post-surgery: no lifting')::text, '1');
  perform pg_temp.ca_expect('L5 and is gone after its window',
    (select count(*) from jsonb_array_elements(public._client_alert_items(c1, v_today + 21, true)) x
      where x->>'title' = 'Post-surgery: no lifting')::text, '0');
  perform pg_temp.ca_expect('L6 a client with nothing recorded has an empty list',
    public._client_alert_items(pg_temp.ca('c2'), v_today, true)::text, '[]');
  perform pg_temp.ca_expect('L7 the restrictive practice says to follow the plan',
    (select x->>'detail' from jsonb_array_elements(v_j) x where x->>'kind' = 'practice'),
    'Kitchen knives locked away. Use it only as the behaviour support plan sets out.');
end $$;

-- M: the worker app's shift
do $$
declare v_tok1 text; v_tok2 text; v_tokb text; v_j jsonb; v_s text;
begin
  select session_token into v_tok1 from public.worker_mobile_issue_session(pg_temp.ca('e1'), '{}'::jsonb);
  select session_token into v_tok2 from public.worker_mobile_issue_session(pg_temp.ca('e2'), '{}'::jsonb);
  select session_token into v_tokb from public.worker_mobile_issue_session(pg_temp.ca('eb'), '{}'::jsonb);
  v_j := public.worker_mobile_get_shift(v_tok1, pg_temp.ca('s1'));
  perform pg_temp.ca_expect('M1 the shift carries the worker list',
    (select string_agg(x->>'title', '|' order by o) from jsonb_array_elements(v_j->'alerts') with ordinality as t(x, o)),
    'Falls risk|Peanuts|Dog on property|Penicillin|Environmental|Behaviour support plan in place|Epilepsy|Communication|Written contact only: no phone calls or texts');
  perform pg_temp.ca_expect('M2 and the contact preference',
    (v_j->'client'->>'contact_preference') || ' / ' || (v_j->'client'->>'contact_preference_note'), 'written / Letters to the PO box');
  perform pg_temp.ca_expect('M3 the later shift carries the alert dated for it',
    (select count(*) from jsonb_array_elements(public.worker_mobile_get_shift(v_tok1, pg_temp.ca('s1b'))->'alerts') x
      where x->>'title' = 'Post-surgery: no lifting')::text, '1');
  begin
    perform public.worker_mobile_get_shift(v_tok2, pg_temp.ca('s1'));
    v_s := 'read';
  exception when others then v_s := sqlerrm;
  end;
  perform pg_temp.ca_expect('M4 another worker cannot read the shift', v_s, 'Shift not found for this worker');
  begin
    perform public.worker_mobile_get_shift(v_tokb, pg_temp.ca('s1'));
    v_s := 'read';
  exception when others then v_s := sqlerrm;
  end;
  perform pg_temp.ca_expect('M5 another organisation''s worker cannot read the shift', v_s, 'Shift not found for this worker');
  perform pg_temp.ca_expect('M7 a lapsed worker opening their old shift gets no alerts',
    (select (public.worker_mobile_get_shift(t.tok, cs.id)->'alerts')::text
       from public.client_shifts cs,
            lateral (select session_token as tok from public.worker_mobile_issue_session(pg_temp.ca('e4'), '{}'::jsonb)) t
      where cs.employee_id = pg_temp.ca('e4') limit 1), '[]');
  perform pg_temp.ca_expect('M6 the other organisation''s worker sees only its own alert',
    (select string_agg(x->>'title', '|') from jsonb_array_elements(public.worker_mobile_get_shift(v_tokb, pg_temp.ca('sb'))->'alerts') x
      where x->>'kind' = 'alert'), 'Other org alert');
end $$;

-- P: the contact preference
do $$
declare ta uuid := pg_temp.ca('ta'); tb uuid := pg_temp.ca('tb'); v_s text;
begin
  perform pg_temp.ca_expect('P1 the rule',
    (select string_agg(coalesce(p, '-') || '/' || ch || '=' || public.contact_channel_allowed(p, ch)::text, ' ' order by o)
       from (values (1, null, 'sms'), (2, 'sms', 'sms'), (3, 'sms', 'email'), (4, 'email', 'sms'), (5, 'email', 'email'),
                    (6, 'written', 'email'), (7, 'written', 'sms'), (8, 'written', 'phone'), (9, 'phone', 'phone'),
                    (10, 'phone', 'sms'), (11, 'phone', 'email')) v(o, p, ch)),
    '-/sms=true sms/sms=true sms/email=false email/sms=false email/email=true written/email=true written/sms=false written/phone=false phone/phone=true phone/sms=false phone/email=false');
  perform pg_temp.ca_expect('P2 an SMS to a written-only client is withheld, whatever the phone format',
    coalesce(public.client_contact_withheld(ta, 'sms', '+61412345678'), '-') || ' ' || coalesce(public.client_contact_withheld(ta, 'sms', '0412345678'), '-')
      || ' ' || coalesce(public.client_contact_withheld(ta, 'sms', '61 412 345 678'), '-'), 'written written written');
  perform pg_temp.ca_expect('P3 an email to a written-only client goes',
    coalesce(public.client_contact_withheld(ta, 'email', ' ALEX@ca.test '), '-'), '-');
  perform pg_temp.ca_expect('P4 an email to an SMS client is withheld; an SMS goes',
    coalesce(public.client_contact_withheld(ta, 'email', 'Cy@CA.test'), '-') || ' ' || coalesce(public.client_contact_withheld(ta, 'sms', '0400111222'), '-'), 'sms -');
  perform pg_temp.ca_expect('P5 another organisation''s client with the same phone and email does not decide',
    coalesce(public.client_contact_withheld(tb, 'email', 'alex@ca.test'), '-') || ' ' || coalesce(public.client_contact_withheld(ta, 'sms', '0499000000'), '-'), 'phone -');
  perform pg_temp.ca_expect('P6 a deleted client does not decide',
    coalesce(public.client_contact_withheld(ta, 'sms', '0400 999 888'), '-'), '-');
  perform pg_temp.ca_expect('P7 a client with no preference never withholds',
    coalesce(public.client_contact_withheld(ta, 'sms', null), '-') || ' ' || coalesce(public.client_contact_withheld(ta, 'email', ''), '-'), '- -');
  begin
    update public.clients set contact_channel_preference = 'fax' where id = pg_temp.ca('c2');
    v_s := 'stored';
  exception when check_violation then v_s := 'refused';
  end;
  perform pg_temp.ca_expect('P8 a preference outside the four is refused', v_s, 'refused');
  perform pg_temp.ca_expect('P10 a "+61 0412..." number matches',
    coalesce(public.client_contact_withheld(ta, 'sms', '+61 0412 345 678'), '-'), 'written');
  -- the senders know only an address: a phone shared with a client who ruled texts out is withheld, whoever else
  -- has it (exempting the other holder would let anyone who edits their own phone switch the preference off)
  perform pg_temp.ca_expect('P11 a household phone shared with a written-only client is withheld',
    coalesce(public.client_contact_withheld(ta, 'sms', '0455000111'), '-'), 'written');
  perform pg_temp.ca_expect('P12 a phone a worker shares with an email-only client is withheld',
    coalesce(public.client_contact_withheld(ta, 'sms', '0433 111 000'), '-'), 'email');
  perform pg_temp.ca_expect('P14 international and trunk-zero formats match',
    coalesce(public.client_contact_withheld(ta, 'sms', '0061 412 345 678'), '-') || ' ' || coalesce(public.client_contact_withheld(ta, 'sms', '61 0412 345 678'), '-')
      || ' ' || coalesce(public.client_contact_withheld(ta, 'sms', '+61 (0)412 345 678'), '-'), 'written written written');
  perform pg_temp.ca_expect('P13 email campaigns leave out a client who asked not to be emailed',
    (select string_agg(email || '=' || suppressed::text, ' ' order by email)
       from public._email_campaign_audience_rows(ta, array['clients'])), 'alex@ca.test=false cy@ca.test=true');
  perform pg_temp.ca_expect('P9 anon cannot run the withholding check',
    has_function_privilege('anon', 'public.client_contact_withheld(uuid, text, text)', 'execute')::text, 'false');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from ca_res;
  for r in select msg from ca_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 90 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[client_alerts_contact_pref_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'client alerts and contact preference regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'client alerts and contact preference regression PASS (% probes: R, W, S, L, M, P)', v_n;
end $$;

rollback;
