-- 20261225094100_referral_first_contact_timer: the referral register and its 3-business-day first-contact timer.
--   T  the clock: the due day is the third business day after the local day of arrival, skipping weekends and the
--      organisation's holidays (its state's, and its own additions); the organisation's local day of a moment;
--      business days between two days
--   W  a participant_referral or ndis_intake submission makes a referral by itself (mapped, trimmed, never refusing
--      the submission, the managers told when it cannot be recorded); other forms make none; converting the submission
--      (convert_submission_to_client, as staff) records and links the client and only for the organisation's own
--      submissions; rejecting it in the inbox declines the referral as rejected in the inbox (not an answer), and
--      reopening it there reopens the referral; a failing follow-up never stops the inbox
--   A  who sees and writes: staff write and read, office readers read, workers, partners, auditors' writes, another
--      organisation and anon get nothing; no direct writes
--   F  logging, contacts (the first stops the timer), accepting (after contact, with a client or waitlist entry),
--      declining (a decline before contact stops the timer), withdrawing, reopening, and what is refused
--   G  the guards: arrival, due day and source never change; a client of another organisation is refused; the
--      history only grows and goes only with its referral
--   C  the daily reminder: once on the due day, once when overdue, never for a contacted referral
--   R  the report: on time, late, declined, withdrawn (before or after the due day) and open, by source, with the
--      median business days and the on-time rate; who may run it and for what period
--   K  the catalogue: grants, the trigger and the daily job
-- Runs in CI against a database built from migrations; everything is rolled back.
begin;

create temp table rf_fail (msg text) on commit drop;
create temp table rf_res (probe text) on commit drop;
create temp table rf_ids (k text primary key, v uuid) on commit drop;
create temp table rf_tok (k text primary key, v text) on commit drop;
grant insert, select, update on rf_fail, rf_res, rf_ids, rf_tok to authenticated, anon;

create function pg_temp.rf(k text) returns uuid language sql stable as $f$ select v from rf_ids where rf_ids.k = $1 $f$;
create function pg_temp.rf_t(k text) returns text language sql stable as $f$ select v from rf_tok where rf_tok.k = $1 $f$;

-- run `p_sql` (one value) as `p_uid` (null: anon) and keep its effect: the value as text, or 'err:<sqlstate>'
create function pg_temp.rf_do(p_uid uuid, p_sql text) returns text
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
create function pg_temp.rf_try(p_uid uuid, p_sql text) returns text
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
    raise exception using errcode = 'P0001', message = 'rf_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'rf_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- run `p_sql` as `p_uid` (null: anon) and undo it: the refusal's message, or 'no error'
create function pg_temp.rf_msg(p_uid uuid, p_sql text) returns text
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
    raise exception using errcode = 'P0001', message = 'rf_undo';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := case when v_msg = 'rf_undo' then 'no error' else v_msg end;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

-- run `p_sql` as the owner (triggers on, past RLS) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.rf_owner(p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'rf_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'rf_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  return coalesce(v, 'err:<null>');
end $f$;

-- business days between two days on an organisation's calendar
create function pg_temp.rf_bd(p_tenant uuid, p_from date, p_to date) returns int language sql stable as $f$
  select public._referral_business_days(public.tenant_holiday_dates(p_tenant, p_from, p_to), p_from, p_to) $f$;

create function pg_temp.rf_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into rf_res values (p_label);
  if p_got is distinct from p_expected then
    insert into rf_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[referral_first_contact_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;


-- fixtures, written as the owner with triggers off
do $$
declare t uuid := gen_random_uuid(); tb uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into rf_ids values ('t', t), ('tb', tb);
  foreach k in array array['c1', 'cb', 'cdel', 'wl1', 'wlb', 'e1'] loop insert into rf_ids values (k, gen_random_uuid()); end loop;
  insert into public.tenants (id, name, slug, timezone) values
    (t, 'RF Care', 'rf-' || substr(md5(random()::text), 1, 10), 'Australia/Sydney'),
    (tb, 'RF West', 'rg-' || substr(md5(random()::text), 1, 10), 'Australia/Perth');
  foreach k in array array['mgr', 'adm', 'viewer', 'aud', 'w1', 'partner', 'mgrb'] loop
    insert into rf_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.rf(k), 'authenticated', 'authenticated', k || '-' || pg_temp.rf(k) || '@rf.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.rf(k), case when k = 'mgrb' then tb else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.rf('mgr'), 'manager'), (pg_temp.rf('adm'), 'company_admin'), (pg_temp.rf('viewer'), 'viewer'),
    (pg_temp.rf('aud'), 'auditor'), (pg_temp.rf('w1'), 'employee'), (pg_temp.rf('partner'), 'partner'),
    (pg_temp.rf('mgrb'), 'manager');
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values (pg_temp.rf('e1'), t, 'Worker One', pg_temp.rf('w1'), true);
  insert into public.clients (id, tenant_id, name) values (pg_temp.rf('c1'), t, 'Cara Client'), (pg_temp.rf('cb'), tb, 'West Client');
  insert into public.clients (id, tenant_id, name, deleted_at) values (pg_temp.rf('cdel'), t, 'Gone Client', now());
  insert into public.client_waitlist (id, tenant_id, person_name, added_on) values
    (pg_temp.rf('wl1'), t, 'Wait Person', current_date), (pg_temp.rf('wlb'), tb, 'West Wait', current_date);
  -- a public holiday of New South Wales only, on Tuesday 4 March 2031
  insert into public.public_holidays (jurisdiction, holiday_date, name) values ('NSW', date '2031-03-04', 'RF test holiday')
  on conflict do nothing;
  -- the organisation's own extra holiday, on Tuesday 18 March 2031
  insert into public.tenant_public_holidays (tenant_id, jurisdiction, holiday_date, action, name) values (t, 'NSW', date '2031-03-18', 'add', 'RF show day');
  -- (set local lasts to the end of the transaction: the probes below run with triggers on)
  set local session_replication_role = origin;
end $$;

-- ---- T: the clock ------------------------------------------------------------------------------------------------
do $$
declare t uuid := pg_temp.rf('t'); tb uuid := pg_temp.rf('tb');
begin
  perform pg_temp.rf_expect('T Monday 5 Jan 2026 is due Thursday 8 Jan', public._referral_due_on(t, date '2026-01-05')::text, '2026-01-08');
  perform pg_temp.rf_expect('T Friday 9 Jan is due Wednesday 14 Jan', public._referral_due_on(t, date '2026-01-09')::text, '2026-01-14');
  perform pg_temp.rf_expect('T Saturday 10 Jan counts from Monday: due Wednesday 14 Jan', public._referral_due_on(t, date '2026-01-10')::text, '2026-01-14');
  perform pg_temp.rf_expect('T Sunday 11 Jan is also due Wednesday 14 Jan', public._referral_due_on(t, date '2026-01-11')::text, '2026-01-14');
  perform pg_temp.rf_expect('T a state holiday is skipped (NSW Tuesday 4 Mar 2031: Monday 3 Mar due Friday 7 Mar)',
    public._referral_due_on(t, date '2031-03-03')::text, '2031-03-07');
  perform pg_temp.rf_expect('T another state''s holiday is not (WA: Monday 3 Mar due Thursday 6 Mar)',
    public._referral_due_on(tb, date '2031-03-03')::text, '2031-03-06');
  perform pg_temp.rf_expect('T arriving on the holiday counts from the next business day (due Friday 7 Mar)',
    public._referral_due_on(t, date '2031-03-04')::text, '2031-03-07');
  perform pg_temp.rf_expect('T the organisation''s own holiday is skipped (Monday 17 Mar 2031 due Friday 21 Mar, not Thursday)',
    public._referral_due_on(t, date '2031-03-17')::text, '2031-03-21');
  perform pg_temp.rf_expect('T ... and only for that organisation', public._referral_due_on(tb, date '2031-03-17')::text, '2031-03-20');
  perform pg_temp.rf_expect('T Christmas Eve 2026 is due 31 Dec (25, 26 and 28 Dec are holidays)', public._referral_due_on(t, date '2026-12-24')::text, '2026-12-31');
  perform pg_temp.rf_expect('T business days Monday to Friday over the NSW holiday', pg_temp.rf_bd(t, date '2031-03-03', date '2031-03-07')::text, '3');
  perform pg_temp.rf_expect('T ... and in WA', pg_temp.rf_bd(tb, date '2031-03-03', date '2031-03-07')::text, '4');
  perform pg_temp.rf_expect('T a weekend is not counted (Friday 9 Jan to Wednesday 14 Jan)', pg_temp.rf_bd(t, date '2026-01-09', date '2026-01-14')::text, '3');
  perform pg_temp.rf_expect('T no business days to the same day', pg_temp.rf_bd(t, date '2026-01-05', date '2026-01-05')::text, '0');
  perform pg_temp.rf_expect('T none backwards', pg_temp.rf_bd(t, date '2026-01-08', date '2026-01-05')::text, '0');
  perform pg_temp.rf_expect('T 00:30 in Sydney is that day there (13:30 UTC the day before)',
    public._referral_local_day(t, timestamptz '2026-12-21 13:30:00+00')::text, '2026-12-22');
  perform pg_temp.rf_expect('T ... and still the day before in Perth', public._referral_local_day(tb, timestamptz '2026-12-21 13:30:00+00')::text, '2026-12-21');
end $$;

-- ---- W: web-form referrals arrive by themselves ---------------------------------------------------------------------
do $$
declare t uuid := pg_temp.rf('t'); v_today date := public._p10_today(pg_temp.rf('t')); s1 uuid := gen_random_uuid(); s2 uuid := gen_random_uuid(); v_client uuid;
        s3 uuid := gen_random_uuid(); s4 uuid := gen_random_uuid(); s5 uuid := gen_random_uuid();
begin
  insert into rf_ids values ('s1', s1), ('s2', s2), ('s3', s3), ('s4', s4), ('s5', s5);
  perform pg_temp.rf_expect('W a referral form submission is accepted',
    pg_temp.rf_owner(format($q$insert into public.form_submissions (id, tenant_id, form_type, payload) values (%L, %L, 'participant_referral',
      '{"referrer_name": " Rita Referrer ", "organisation": "Org X", "email": "RITA@X.TEST", "phone": "0400 000 001",
        "participant_name": "Paula Person", "support_needs": "Personal care twice a week", "segment": "ndis", "consent": "yes"}')$q$, s1, t)), 'rows:1');
  -- kept this time
  insert into public.form_submissions (id, tenant_id, form_type, payload) values (s1, t, 'participant_referral',
    '{"referrer_name": " Rita Referrer ", "organisation": "Org X", "email": "RITA@X.TEST", "phone": "0400 000 001",
      "participant_name": "Paula Person", "support_needs": "Personal care twice a week", "segment": "ndis", "consent": "yes"}');
  perform pg_temp.rf_expect('W ... becomes a referral: who, from whom, funding, notes',
    (select concat_ws('|', source, person_name, referrer_name, referrer_org, referrer_email, referrer_phone, funding, notes, status)
       from public.client_referrals where submission_id = s1),
    'web_form|Paula Person|Rita Referrer|Org X|rita@x.test|0400 000 001|ndis|Personal care twice a week|new');
  perform pg_temp.rf_expect('W ... received today, due 3 business days later',
    (select (received_on = v_today and due_on = public._referral_due_on(t, v_today) and due_on > received_on)::text
       from public.client_referrals where submission_id = s1), 'true');
  perform pg_temp.rf_expect('W ... with its history', (select string_agg(e.kind, ',') from public.client_referral_events e
     join public.client_referrals r on r.id = e.referral_id where r.submission_id = s1), 'received');
  insert into public.form_submissions (id, tenant_id, form_type, payload) values (s2, t, 'ndis_intake',
    '{"first_name": "Ivy", "last_name": "Intake", "email": "ivy@x.test", "phone": "0400 000 002", "completing_for": "Parent",
      "contact_person": "Mum Intake", "consultation_type": "Phone", "requires_interpreter": "Yes", "appointment_info": "After 3pm",
      "primary_service": "Nursing", "segment": "aged_care"}');
  perform pg_temp.rf_expect('W an intake form becomes a referral with what the person wrote about being contacted',
    (select concat_ws('|', person_name, person_email, referrer_name, contact_preferences, funding, replace(notes, E'\n', ' / '))
       from public.client_referrals where submission_id = s2),
    'Ivy Intake|ivy@x.test|Mum Intake|Contact person: Mum Intake; Needs an interpreter; After 3pm|aged_care|Nursing / Consultation: Phone');
  insert into public.form_submissions (tenant_id, form_type, payload, idempotency_key) values (t, 'ndis_intake',
    '{"first_name": "Nia", "last_name": "Self", "completing_for": "Participant", "consultation_type": "Phone", "requires_interpreter": "No"}', 'rf-nia-' || s2::text);
  perform pg_temp.rf_expect('W an intake is NDIS funding, and a form default is not a contact preference',
    (select concat_ws('|', funding, coalesce(contact_preferences, '-'), coalesce(referrer_name, '-')) from public.client_referrals where person_name = 'Nia Self'),
    'ndis|-|-');
  insert into public.form_submissions (tenant_id, form_type, payload, idempotency_key) values (t, 'participant_referral',
    '{"participant_name": "Noted Person", "support_needs": "Transport", "note": "Call the mother first"}', 'rf-noted-' || s2::text);
  perform pg_temp.rf_expect('W a referral form''s note is kept', (select replace(notes, E'\n', ' / ') from public.client_referrals where person_name = 'Noted Person'),
    'Transport / Call the mother first');
  insert into public.form_submissions (tenant_id, form_type, payload, participant_id, idempotency_key) values (t, 'ndis_intake',
    '{"first_name": "Known", "last_name": "Client"}', pg_temp.rf('c1'), 'rf-known-' || s2::text);
  insert into public.form_submissions (tenant_id, form_type, payload, participant_id, idempotency_key) values (t, 'ndis_intake',
    '{"first_name": "Other", "last_name": "Org"}', pg_temp.rf('cb'), 'rf-other-' || s2::text);
  perform pg_temp.rf_expect('W a form sent by a signed-in client links its client record from the start (only its own organisation''s)',
    (select string_agg(person_name || '=' || coalesce((client_id = pg_temp.rf('c1'))::text, '-'), ',' order by person_name)
       from public.client_referrals where person_name in ('Known Client', 'Other Org')), 'Known Client=true,Other Org=-');
  insert into public.form_submissions (id, tenant_id, form_type, payload) values (s3, t, 'provider_registration', '{"name": "Not a referral"}');
  perform pg_temp.rf_expect('W another form makes no referral', (select count(*)::text from public.client_referrals where submission_id = s3), '0');
  perform pg_temp.rf_expect('W an over-long name does not stop the submission',
    pg_temp.rf_owner(format($q$insert into public.form_submissions (id, tenant_id, form_type, payload) values (%L, %L, 'participant_referral',
      jsonb_build_object('participant_name', repeat('x', 500), 'phone', repeat('9', 100), 'support_needs', repeat('n', 9000)))$q$, s4, t)), 'rows:1');
  insert into public.form_submissions (id, tenant_id, form_type, payload) values (s4, t, 'participant_referral',
    jsonb_build_object('participant_name', repeat('x', 500), 'phone', repeat('9', 100), 'support_needs', repeat('n', 9000)));
  perform pg_temp.rf_expect('W ... and its referral is trimmed to the limits',
    (select length(person_name) || ',' || length(referrer_phone) || ',' || length(notes) from public.client_referrals where submission_id = s4), '200,40,4000');
  insert into public.form_submissions (id, tenant_id, form_type, payload) values (s5, t, 'ndis_intake', '["not", "an", "object"]');
  perform pg_temp.rf_expect('W a payload that is not an object still makes a referral to follow up',
    (select person_name from public.client_referrals where submission_id = s5), 'Name not given');
  insert into public.form_submissions (tenant_id, form_type, payload, idempotency_key) values (pg_temp.rf('tb'), 'participant_referral',
    '{"participant_name": "West Person"}', 'rf-' || s1::text);
  perform pg_temp.rf_expect('W a submission to another organisation makes its referral there',
    (select string_agg(tenant_id::text, ',') from public.client_referrals where person_name = 'West Person'), pg_temp.rf('tb')::text);
  -- a referral that cannot be recorded does not stop the submission, and the managers hear of it
  perform pg_temp.rf_expect('W a submission for an organisation that does not exist is still accepted',
    pg_temp.rf_owner(format($q$insert into public.form_submissions (tenant_id, form_type, payload) values (%L, 'participant_referral', '{"participant_name": "Lost"}')$q$,
      gen_random_uuid())), 'rows:1');
  alter table public.client_referrals add constraint rf_test_boom check (person_name <> 'Boom Person');
  insert into public.form_submissions (tenant_id, form_type, payload, idempotency_key) values (t, 'participant_referral', '{"participant_name": "Boom Person"}', 'rf-boom-' || s1::text);
  alter table public.client_referrals drop constraint rf_test_boom;
  perform pg_temp.rf_expect('W ... when its referral fails, the submission stays and both managers are told',
    (select count(*)::text from public.form_submissions where idempotency_key = 'rf-boom-' || s1::text) || '|' ||
    (select count(*)::text from public.client_referrals where person_name = 'Boom Person') || '|' ||
    (select count(*)::text from public.notifications where tenant_id = t and title = 'A web referral was not added to the register' and link = '/admin/submissions'),
    '1|0|2');
  insert into rf_ids select 'web1', id from public.client_referrals where submission_id = s1;
  insert into rf_ids select 'webx', id from public.client_referrals where submission_id = s4;
  -- the Submissions Inbox, as the manager uses it
  perform pg_temp.rf_expect('W tenant B''s manager cannot convert tenant A''s submission',
    pg_temp.rf_try(pg_temp.rf('mgrb'), format('select public.convert_submission_to_client(%L)', s1)), 'err:P0001');
  v_client := pg_temp.rf_do(pg_temp.rf('mgr'), format('select public.convert_submission_to_client(%L)::text', s1))::uuid;
  perform pg_temp.rf_expect('W converting the submission records its client on it',
    (select status || '|' || (participant_id = v_client)::text from public.form_submissions where id = s1), 'approved|true');
  perform pg_temp.rf_expect('W ... and links it to the referral, which still waits for its first contact',
    (select concat_ws('|', status, (client_id = v_client)::text, (select string_agg(kind || ':' || (e.created_by = pg_temp.rf('mgr'))::text, ',' order by kind)
       from public.client_referral_events e where e.referral_id = r.id and e.kind = 'linked')) from public.client_referrals r where submission_id = s1),
    'new|true|linked:true');
  perform pg_temp.rf_do(pg_temp.rf('mgr'), format('select public.form_submission_transition(%L, ''rejected'', null)::text', s2));
  perform pg_temp.rf_expect('W rejecting it in the inbox declines the referral as rejected there, by the manager, with no answer',
    (select concat_ws('|', status, decline_reason, decision_note, (decided_by = pg_temp.rf('mgr'))::text, coalesce(responded_at::text, '-'))
       from public.client_referrals where submission_id = s2),
    'declined|rejected_in_inbox|Rejected in the Submissions Inbox|true|-');
  perform pg_temp.rf_do(pg_temp.rf('mgr'), format('select public.form_submission_transition(%L, ''in_review'', null)::text', s2));
  perform pg_temp.rf_expect('W reopening it in the inbox reopens the referral, back to waiting',
    (select concat_ws('|', status, coalesce(decline_reason, '-'), coalesce(decided_at::text, '-'), coalesce(last_alert, '-'),
            (select string_agg(kind, ',' order by kind) from public.client_referral_events e where e.referral_id = r.id))
       from public.client_referrals r where submission_id = s2), 'new|-|-|-|declined,received,reopened');
  -- a referral already contacted and then rejected keeps its contact as the answer
  perform pg_temp.rf_do(pg_temp.rf('mgr'), format('select public.referral_record_contact(%L, null, ''phone'', ''Called the family'')::text',
    (select id from public.client_referrals where submission_id = s2)));
  perform pg_temp.rf_do(pg_temp.rf('mgr'), format('select public.form_submission_transition(%L, ''rejected'', null)::text', s2));
  perform pg_temp.rf_expect('W a contacted referral rejected in the inbox keeps its contact as what answered it',
    (select status || '|' || decline_reason || '|' || (responded_at = first_contact_at)::text from public.client_referrals where submission_id = s2),
    'declined|rejected_in_inbox|true');
  -- a follow-up that fails does not stop the inbox
  alter table public.client_referrals add constraint rf_test_boom2 check (decision_note is distinct from 'Rejected in the Submissions Inbox') not valid;
  -- (the change first, then what it left: a subquery in the same statement would not see it)
  perform pg_temp.rf_expect('W the inbox''s change goes through', pg_temp.rf_do(pg_temp.rf('mgr'), format('select public.form_submission_transition(%L, ''rejected'', null)::text', s4)), '');
  perform pg_temp.rf_expect('W ... when its referral cannot follow, the submission is still rejected and the referral unchanged',
    (select status from public.form_submissions where id = s4) || '|' || (select status from public.client_referrals where submission_id = s4), 'rejected|new');
  alter table public.client_referrals drop constraint rf_test_boom2;
  insert into rf_ids select 'web2', id from public.client_referrals where submission_id = s2;
end $$;

-- ---- A: who sees and writes -----------------------------------------------------------------------------------------
do $$
declare t uuid := pg_temp.rf('t'); who text; v text;
  q_log text := $q$select public.referral_save(null, '{"source": "support_coordinator", "person_name": "Sam Logged", "referrer_name": "Coord C",
                   "contact_preferences": "Text first, calls after 3pm", "services": ["personal_care", "transport"], "funding": "ndis",
                   "postcode": "2000"}'::jsonb)::text$q$;
  q_count text;
begin
  q_count := format('select count(*)::text from public.client_referrals where tenant_id = %L', t);
  v := pg_temp.rf_do(pg_temp.rf('mgr'), q_log);
  perform pg_temp.rf_expect('A the manager logs a referral', (v ~ '^[0-9a-f-]{36}$')::text, 'true');
  insert into rf_ids values ('L1', v::uuid);
  perform pg_temp.rf_expect('A the company admin logs one too', pg_temp.rf_try(pg_temp.rf('adm'), q_log), 'rows:1');
  foreach who in array array['viewer', 'aud', 'w1', 'partner'] loop
    perform pg_temp.rf_expect('A ' || who || ' logs a referral', pg_temp.rf_try(pg_temp.rf(who), q_log), 'err:42501');
  end loop;
  perform pg_temp.rf_expect('A anon logs a referral', pg_temp.rf_try(null, q_log), 'err:42501');
  perform pg_temp.rf_expect('A tenant B''s manager changes tenant A''s referral',
    pg_temp.rf_try(pg_temp.rf('mgrb'), format($q$select public.referral_save(%L, '{"notes": "x"}'::jsonb)$q$, pg_temp.rf('L1'))), 'err:42704');
  perform pg_temp.rf_expect('A ... records a contact on it',
    pg_temp.rf_try(pg_temp.rf('mgrb'), format('select public.referral_record_contact(%L, null, ''phone'', ''Called her'')', pg_temp.rf('L1'))), 'err:42704');
  perform pg_temp.rf_expect('A ... declines it',
    pg_temp.rf_try(pg_temp.rf('mgrb'), format('select public.referral_decide(%L, ''declined'', ''no_capacity'', null, null, null)', pg_temp.rf('L1'))), 'err:42704');
  perform pg_temp.rf_expect('A ... reopens one',
    pg_temp.rf_try(pg_temp.rf('mgrb'), format('select public.referral_reopen(%L, ''Reopen it'')', pg_temp.rf('web2'))), 'err:42704');
  perform pg_temp.rf_expect('A staff do not choose the inbox''s own reason',
    pg_temp.rf_try(pg_temp.rf('mgr'), format('select public.referral_decide(%L, ''declined'', ''rejected_in_inbox'', null, null, null)', pg_temp.rf('L1'))), 'err:22023');
  -- reads (tenant A has the web-form referrals and L1)
  foreach who in array array['mgr', 'adm', 'viewer', 'aud'] loop
    perform pg_temp.rf_expect('A ' || who || ' reads tenant A''s referrals', pg_temp.rf_do(pg_temp.rf(who), q_count),
      (select count(*)::text from public.client_referrals where tenant_id = t));
  end loop;
  foreach who in array array['w1', 'partner', 'mgrb'] loop
    perform pg_temp.rf_expect('A ' || who || ' reads tenant A''s referrals', pg_temp.rf_do(pg_temp.rf(who), q_count), '0');
    perform pg_temp.rf_expect('A ' || who || ' reads tenant A''s referral history',
      pg_temp.rf_do(pg_temp.rf(who), format('select count(*)::text from public.client_referral_events where tenant_id = %L', t)), '0');
  end loop;
  perform pg_temp.rf_expect('A the viewer reads the history', (pg_temp.rf_do(pg_temp.rf('viewer'),
      format('select count(*)::text from public.client_referral_events where tenant_id = %L', t))::int > 0)::text, 'true');
  perform pg_temp.rf_expect('A anon reads referrals', pg_temp.rf_do(null, q_count), 'err:42501');
  perform pg_temp.rf_expect('A the manager inserts a referral directly',
    pg_temp.rf_try(pg_temp.rf('mgr'), format($q$insert into public.client_referrals (tenant_id, source, received_at, received_on, due_on, person_name)
      values (%L, 'self', now(), current_date, current_date + 3, 'Direct')$q$, t)), 'err:42501');
  perform pg_temp.rf_expect('A the manager updates a referral directly',
    pg_temp.rf_try(pg_temp.rf('mgr'), 'update public.client_referrals set notes = ''x'''), 'err:42501');
  perform pg_temp.rf_expect('A the manager deletes history directly',
    pg_temp.rf_try(pg_temp.rf('mgr'), 'delete from public.client_referral_events'), 'err:42501');
end $$;

-- ---- F: what staff do -----------------------------------------------------------------------------------------------
do $$
declare t uuid := pg_temp.rf('t'); m uuid := pg_temp.rf('mgr'); l1 uuid := pg_temp.rf('L1'); l2 uuid; l3 uuid; v text;
        v_today date := public._p10_today(pg_temp.rf('t')); v_first timestamptz;
  q_contact text := 'select public.referral_record_contact(%L, %L::timestamptz, %L, %L)';
  q_decide text := 'select public.referral_decide(%L, %L, %L, %L, %L::uuid, %L::uuid)';
begin
  perform pg_temp.rf_expect('F the logged referral: who, how they want contact, services, due 3 business days on',
    (select concat_ws('|', source, person_name, referrer_name, contact_preferences, array_to_string(services, ','), funding, postcode, status,
                      (due_on = public._referral_due_on(t, received_on))::text, (received_on = v_today)::text)
       from public.client_referrals where id = l1),
    'support_coordinator|Sam Logged|Coord C|Text first, calls after 3pm|personal_care,transport|ndis|2000|new|true|true');
  -- validation of logging
  perform pg_temp.rf_expect('F logging needs a source', pg_temp.rf_msg(m, $q$select public.referral_save(null, '{"person_name": "X"}')$q$),
    'say who referred the person (a web-form referral arrives by itself)');
  perform pg_temp.rf_expect('F staff do not log a web-form referral',
    pg_temp.rf_try(m, $q$select public.referral_save(null, '{"source": "web_form", "person_name": "X"}')$q$), 'err:22023');
  perform pg_temp.rf_expect('F a referral more than 90 days old is refused',
    pg_temp.rf_try(m, format($q$select public.referral_save(null, jsonb_build_object('source', 'self', 'person_name', 'X', 'received_at', %L))$q$,
      now() - interval '100 days')), 'err:22023');
  perform pg_temp.rf_expect('F a referral from the future is refused',
    pg_temp.rf_try(m, format($q$select public.referral_save(null, jsonb_build_object('source', 'self', 'person_name', 'X', 'received_at', %L))$q$,
      now() + interval '1 hour')), 'err:22023');
  perform pg_temp.rf_expect('F an unknown field is refused',
    pg_temp.rf_try(m, $q$select public.referral_save(null, '{"source": "self", "person_name": "X", "status": "accepted"}')$q$), 'err:22023');
  perform pg_temp.rf_expect('F a bad email is refused',
    pg_temp.rf_try(m, $q$select public.referral_save(null, '{"source": "self", "person_name": "X", "person_email": "nope"}')$q$), 'err:22023');
  perform pg_temp.rf_expect('F a name is needed',
    pg_temp.rf_try(m, $q$select public.referral_save(null, '{"source": "self", "person_name": "  "}')$q$), 'err:22023');
  perform pg_temp.rf_expect('F a postcode is four digits',
    pg_temp.rf_try(m, $q$select public.referral_save(null, '{"source": "self", "person_name": "X", "postcode": "12"}')$q$), 'err:22023');
  perform pg_temp.rf_expect('F an unknown service is refused',
    pg_temp.rf_try(m, $q$select public.referral_save(null, '{"source": "self", "person_name": "X", "services": ["gardening"]}')$q$), 'err:22023');
  v := pg_temp.rf_do(m, format($q$select public.referral_save(null, jsonb_build_object('source', 'hospital_health', 'person_name', 'Back Dated',
         'received_at', %L))::text$q$, now() - interval '10 days'));
  perform pg_temp.rf_expect('F a backdated arrival sets the due day from that day',
    (select (r.received_on = public._referral_local_day(t, now() - interval '10 days') and r.due_on = public._referral_due_on(t, r.received_on)
             and r.received_at = now() - interval '10 days')::text
       from public.client_referrals r where r.id = v::uuid), 'true');
  -- a contact recorded later that happened earlier becomes the first contact and the answer
  v := pg_temp.rf_do(m, format($q$select public.referral_save(null, jsonb_build_object('source', 'hospital_health', 'person_name', 'Earlier Contact',
         'received_at', %L))::text$q$, now() - interval '10 days'));
  perform pg_temp.rf_do(m, format(q_contact, v::uuid, null, 'email', 'Emailed the hospital social worker'));
  perform pg_temp.rf_do(m, format(q_contact, v::uuid, now() - interval '9 days', 'phone', 'Rang the person the day after it arrived'));
  perform pg_temp.rf_expect('F an earlier contact recorded later becomes the first contact and the answer',
    (select concat_ws('|', first_contact_method, (first_contact_at = now() - interval '9 days')::text, (responded_at = first_contact_at)::text,
            (responded_on = public._referral_local_day(t, now() - interval '9 days'))::text,
            (select string_agg(kind, ',' order by kind) from public.client_referral_events e where e.referral_id = v::uuid and kind like '%contact'))
       from public.client_referrals where id = v::uuid), 'phone|true|true|true|first_contact,first_contact');
  perform pg_temp.rf_do(m, format(q_contact, v::uuid, now() - interval '2 days', 'sms', 'Texted a reminder'));
  perform pg_temp.rf_expect('F ... and a later one stays a contact', (select first_contact_method || '|' ||
     (select count(*) from public.client_referral_events e where e.referral_id = v::uuid and kind = 'contact') from public.client_referrals where id = v::uuid), 'phone|1');
  perform pg_temp.rf_expect('F the source is not changed later', pg_temp.rf_try(m, format($q$select public.referral_save(%L, '{"source": "self"}')$q$, l1)), 'err:22023');
  perform pg_temp.rf_expect('F nor when it arrived', pg_temp.rf_try(m, format($q$select public.referral_save(%L, jsonb_build_object('received_at', now()))$q$, l1)), 'err:22023');
  perform pg_temp.rf_do(m, format($q$select public.referral_save(%L, '{"notes": "Lives with sister"}')::text$q$, l1));
  perform pg_temp.rf_expect('F details change, with the history', (select notes || '|' || (select string_agg(kind, ',' order by created_at, kind)
     from public.client_referral_events e where e.referral_id = l1) from public.client_referrals where id = l1), 'Lives with sister|received,updated');
  perform pg_temp.rf_expect('F a web-form referral''s details change, its source does not',
    pg_temp.rf_do(m, format($q$select public.referral_save(%L, '{"person_phone": "0400 000 009"}') || (select source from public.client_referrals where id = %L)$q$,
      pg_temp.rf('web1'), pg_temp.rf('web1'))), pg_temp.rf('web1')::text || 'web_form');
  -- contacts
  perform pg_temp.rf_expect('F a contact needs a method', pg_temp.rf_try(m, format(q_contact, l1, null, null, 'Called her')), 'err:22023');
  perform pg_temp.rf_expect('F ... a known one', pg_temp.rf_try(m, format(q_contact, l1, null, 'pigeon', 'Called her')), 'err:22023');
  perform pg_temp.rf_expect('F ... and a note of what happened', pg_temp.rf_try(m, format(q_contact, l1, null, 'phone', 'ok')), 'err:22023');
  perform pg_temp.rf_expect('F a contact is not before the referral arrived',
    pg_temp.rf_try(m, format(q_contact, l1, now() - interval '1 day', 'phone', 'Called her')), 'err:22023');
  perform pg_temp.rf_expect('F ... nor in the future', pg_temp.rf_try(m, format(q_contact, l1, now() + interval '1 hour', 'phone', 'Called her')), 'err:22023');
  perform pg_temp.rf_expect('F a contact in the minute it arrived is allowed (a screen gives no seconds)',
    pg_temp.rf_try(m, format(q_contact, l1, date_trunc('minute', now()), 'phone', 'Called her')), 'rows:1');
  perform pg_temp.rf_expect('F the viewer records a contact', pg_temp.rf_try(pg_temp.rf('viewer'), format(q_contact, l1, null, 'phone', 'Called her')), 'err:42501');
  perform pg_temp.rf_expect('F accepting before any contact is refused',
    pg_temp.rf_msg(m, format(q_decide, l1, 'accepted', null, null, pg_temp.rf('c1'), null)), 'record the first contact before accepting the referral');
  perform pg_temp.rf_do(m, format(q_contact, l1, null, 'phone', 'Called, booked a meet-and-greet'));
  select first_contact_at into v_first from public.client_referrals where id = l1;
  perform pg_temp.rf_expect('F the first contact stops the timer: contacted, how, by whom, answered today',
    (select concat_ws('|', status, first_contact_method, (first_contact_by = m)::text, (responded_at = first_contact_at)::text,
                      (responded_on = v_today)::text, first_contact_note) from public.client_referrals where id = l1),
    'contacted|phone|true|true|true|Called, booked a meet-and-greet');
  perform pg_temp.rf_do(m, format(q_contact, l1, null, 'sms', 'Sent the meeting time by text'));
  perform pg_temp.rf_expect('F a later contact is history only: the first contact stays',
    (select (first_contact_at = v_first)::text || '|' || first_contact_method || '|' ||
            (select string_agg(kind, ',' order by created_at, kind) from public.client_referral_events e where e.referral_id = l1)
       from public.client_referrals where id = l1), 'true|phone|contact,first_contact,received,updated');
  -- accepting
  perform pg_temp.rf_expect('F accepting needs the client or waitlist entry', pg_temp.rf_try(m, format(q_decide, l1, 'accepted', null, null, null, null)), 'err:22023');
  perform pg_temp.rf_expect('F ... of this organisation (client)', pg_temp.rf_try(m, format(q_decide, l1, 'accepted', null, null, pg_temp.rf('cb'), null)), 'err:22023');
  perform pg_temp.rf_expect('F ... not deleted', pg_temp.rf_try(m, format(q_decide, l1, 'accepted', null, null, pg_temp.rf('cdel'), null)), 'err:22023');
  perform pg_temp.rf_expect('F ... of this organisation (waitlist)', pg_temp.rf_try(m, format(q_decide, l1, 'accepted', null, null, null, pg_temp.rf('wlb'))), 'err:22023');
  perform pg_temp.rf_expect('F an unknown outcome is refused', pg_temp.rf_try(m, format(q_decide, l1, 'maybe', null, null, null, null)), 'err:22023');
  perform pg_temp.rf_do(m, format(q_decide, l1, 'accepted', null, 'Starts Monday', pg_temp.rf('c1'), null));
  perform pg_temp.rf_expect('F accepted, as the client it became',
    (select concat_ws('|', status, (client_id = pg_temp.rf('c1'))::text, decision_note, (decided_by = m)::text, (responded_at = v_first)::text)
       from public.client_referrals where id = l1), 'accepted|true|Starts Monday|true|true');
  perform pg_temp.rf_expect('F a decided referral is not decided again', pg_temp.rf_try(m, format(q_decide, l1, 'withdrawn', null, 'Changed mind', null, null)), 'err:55000');
  perform pg_temp.rf_expect('F Q49 a decided referral''s details are not edited (accepted)',
    pg_temp.rf_try(m, format($q$select public.referral_save(%L, '{"person_name": "Edited after decision"}')$q$, l1)), 'err:55000');
  perform pg_temp.rf_expect('F ... nor contacted', pg_temp.rf_try(m, format(q_contact, l1, null, 'phone', 'Called again')), 'err:55000');
  perform pg_temp.rf_expect('F reopening needs a reason', pg_temp.rf_try(m, format('select public.referral_reopen(%L, %L)', l1, '')), 'err:22023');
  perform pg_temp.rf_do(m, format('select public.referral_reopen(%L, %L)', l1, 'Client changed their mind'));
  perform pg_temp.rf_expect('F reopened: back to contacted, the first contact still answers it',
    (select concat_ws('|', status, coalesce(client_id::text, '-'), coalesce(decided_at::text, '-'), (responded_at = v_first)::text)
       from public.client_referrals where id = l1), 'contacted|-|-|true');
  perform pg_temp.rf_expect('F only a decided referral is reopened', pg_temp.rf_try(m, format('select public.referral_reopen(%L, %L)', l1, 'Again please')), 'err:55000');
  perform pg_temp.rf_do(m, format(q_decide, l1, 'accepted', null, null, null, pg_temp.rf('wl1')));
  perform pg_temp.rf_expect('F accepted onto the waitlist', (select status || '|' || (waitlist_id = pg_temp.rf('wl1'))::text from public.client_referrals where id = l1), 'accepted|true');
  -- a decline before any contact
  l2 := pg_temp.rf_do(m, $q$select public.referral_save(null, '{"source": "family_carer", "person_name": "Dee Declined"}')::text$q$)::uuid;
  insert into rf_ids values ('L2', l2);
  perform pg_temp.rf_expect('F declining needs a reason', pg_temp.rf_try(m, format(q_decide, l2, 'declined', null, null, null, null)), 'err:22023');
  perform pg_temp.rf_expect('F ... and a note when it is other', pg_temp.rf_try(m, format(q_decide, l2, 'declined', 'other', null, null, null)), 'err:22023');
  perform pg_temp.rf_do(m, format(q_decide, l2, 'declined', 'no_capacity', 'Told the family by phone', null, null));
  perform pg_temp.rf_expect('F a decline before contact stops the timer today',
    (select concat_ws('|', status, decline_reason, coalesce(first_contact_at::text, '-'), (responded_at is not null)::text, (responded_on = v_today)::text)
       from public.client_referrals where id = l2), 'declined|no_capacity|-|true|true');
  update public.client_referrals set last_alert = 'overdue' where id = l2;
  perform pg_temp.rf_do(m, format('select public.referral_reopen(%L, %L)', l2, 'A place came up'));
  perform pg_temp.rf_expect('F reopening it puts it back to new, the timer running again and the reminder re-armed',
    (select concat_ws('|', status, coalesce(decline_reason, '-'), coalesce(responded_at::text, '-'), coalesce(responded_on::text, '-'), coalesce(last_alert, '-'))
       from public.client_referrals where id = l2), 'new|-|-|-|-');
  perform pg_temp.rf_do(m, format($q$select public.referral_save(%L, '{"notes": "A place came up, called the family"}')::text$q$, l2));
  perform pg_temp.rf_expect('F Q49 an undecided (reopened) referral''s details still change',
    (select notes from public.client_referrals where id = l2), 'A place came up, called the family');
  perform pg_temp.rf_expect('F withdrawing needs a note', pg_temp.rf_try(m, format(q_decide, l2, 'withdrawn', null, null, null, null)), 'err:22023');
  perform pg_temp.rf_do(m, format(q_decide, l2, 'withdrawn', null, 'Family found another provider', null, null));
  perform pg_temp.rf_expect('F withdrawn: the timer did not answer it',
    (select status || '|' || coalesce(responded_at::text, '-') from public.client_referrals where id = l2), 'withdrawn|-');
  perform pg_temp.rf_expect('F Q49 a decided referral''s details are not edited (withdrawn)',
    pg_temp.rf_try(m, format($q$select public.referral_save(%L, '{"notes": "Rewritten after withdrawal"}')$q$, l2)), 'err:55000');
  perform pg_temp.rf_expect('F Q49 the withdrawal left the details alone',
    (select notes from public.client_referrals where id = l2), 'A place came up, called the family');
  perform pg_temp.rf_expect('F the whole history of the declined one',
    (select string_agg(kind, ',' order by created_at, kind) from public.client_referral_events where referral_id = l2), 'declined,received,reopened,updated,withdrawn');
  perform pg_temp.rf_expect('F the history keeps the decline reason',
    (select decline_reason from public.client_referral_events where referral_id = l2 and kind = 'declined'), 'no_capacity');
  -- a decline after contact keeps the contact as what answered it
  l3 := pg_temp.rf_do(m, $q$select public.referral_save(null, '{"source": "gp_allied_health", "person_name": "Cal Contacted"}')::text$q$)::uuid;
  perform pg_temp.rf_do(m, format(q_contact, l3, null, 'email', 'Emailed the GP and the person'));
  perform pg_temp.rf_do(m, format(q_decide, l3, 'declined', 'outside_service_area', null, null, null));
  perform pg_temp.rf_expect('F a decline after contact: the contact answered it',
    (select status || '|' || (responded_at = first_contact_at)::text from public.client_referrals where id = l3), 'declined|true');
  perform pg_temp.rf_expect('F Q49 a decided referral''s details are not edited (declined)',
    pg_temp.rf_try(m, format($q$select public.referral_save(%L, '{"person_name": "Edited after decision", "notes": "Rewritten"}')$q$, l3)), 'err:55000');
  perform pg_temp.rf_expect('F Q49 the decline left the person''s name alone',
    (select person_name from public.client_referrals where id = l3), 'Cal Contacted');
end $$;

-- ---- G: the guards (as the owner, past RLS, triggers on) ------------------------------------------------------------
do $$
declare l1 uuid := pg_temp.rf('L1'); l2 uuid := pg_temp.rf('L2'); wx uuid := pg_temp.rf('webx');
begin
  perform pg_temp.rf_expect('G when it arrived does not change', pg_temp.rf_owner(format('update public.client_referrals set received_at = received_at - interval ''1 day'' where id = %L', l1)), 'err:55000');
  perform pg_temp.rf_expect('G nor its due day', pg_temp.rf_owner(format('update public.client_referrals set due_on = due_on + 7 where id = %L', l1)), 'err:55000');
  perform pg_temp.rf_expect('G nor its source', pg_temp.rf_owner(format('update public.client_referrals set source = ''self'' where id = %L', l1)), 'err:55000');
  perform pg_temp.rf_expect('G nor its organisation', pg_temp.rf_owner(format('update public.client_referrals set tenant_id = %L where id = %L', pg_temp.rf('tb'), l1)), 'err:55000');
  perform pg_temp.rf_expect('G a client of another organisation is refused', pg_temp.rf_owner(format('update public.client_referrals set client_id = %L where id = %L', pg_temp.rf('cb'), l1)), 'err:42501');
  perform pg_temp.rf_expect('G a waitlist entry of another organisation is refused', pg_temp.rf_owner(format('update public.client_referrals set waitlist_id = %L where id = %L', pg_temp.rf('wlb'), l1)), 'err:42501');
  perform pg_temp.rf_expect('G a contacted referral has its first contact (a new one moved by hand)',
    pg_temp.rf_owner(format('update public.client_referrals set status = ''contacted'' where id = %L and status = ''new''', wx)), 'err:23514');
  perform pg_temp.rf_expect('G ... and the referral used here is new', (select status from public.client_referrals where id = wx), 'new');
  perform pg_temp.rf_expect('G the history does not change', pg_temp.rf_owner(format('update public.client_referral_events set note = ''x'' where referral_id = %L', l1)), 'err:55000');
  perform pg_temp.rf_expect('G ... nor lose a row', pg_temp.rf_owner(format('delete from public.client_referral_events where referral_id = %L', l1)), 'err:55000');
  perform pg_temp.rf_expect('G ... nor is it truncated', pg_temp.rf_owner('truncate public.client_referral_events'), 'err:55000');
  perform pg_temp.rf_expect('G a referral goes with its history (the server)', pg_temp.rf_owner(format('delete from public.client_referrals where id = %L', l2)), 'rows:1');
end $$;

-- ---- C: the daily reminder ------------------------------------------------------------------------------------------
do $$
declare t uuid := pg_temp.rf('t'); v_today date := public._p10_today(pg_temp.rf('t')); k text; v jsonb; v_before int;
begin
  set local session_replication_role = replica;
  foreach k in array array['cd', 'co', 'co2', 'cf', 'cc', 'cb2'] loop insert into rf_ids values (k, gen_random_uuid()); end loop;
  insert into public.client_referrals (id, tenant_id, source, received_at, received_on, due_on, person_name, status) values
    (pg_temp.rf('cb2'), pg_temp.rf('tb'), 'self', now() - interval '3 days', public._p10_today(pg_temp.rf('tb')) - 3, public._p10_today(pg_temp.rf('tb')), 'West Due', 'new');
  insert into public.client_referrals (id, tenant_id, source, received_at, received_on, due_on, person_name, status, last_alert,
                                       first_contact_at, first_contact_method, responded_at, responded_on) values
    (pg_temp.rf('cd'), t, 'self', now() - interval '3 days', v_today - 3, v_today, 'Due Today', 'new', null, null, null, null, null),
    (pg_temp.rf('co'), t, 'self', now() - interval '4 days', v_today - 4, v_today - 1, 'Was Due Yesterday', 'new', 'due', null, null, null, null),
    (pg_temp.rf('co2'), t, 'self', now() - interval '6 days', v_today - 6, v_today - 3, 'Long Overdue', 'new', null, null, null, null, null),
    (pg_temp.rf('cf'), t, 'self', now(), v_today, v_today + 2, 'Not Yet', 'new', null, null, null, null, null),
    (pg_temp.rf('cc'), t, 'self', now() - interval '4 days', v_today - 4, v_today - 1, 'Was Contacted', 'contacted', null, now(), 'phone', now(), v_today);
  update public.client_referrals set contact_preferences = 'Text only, never before 10am' where id = pg_temp.rf('cd');
  -- an organisation whose day is not UTC's right now (Kiritimati is a day ahead of UTC from 10:00 UTC, Pago Pago a day
  -- behind until 11:00 UTC): its referral due on its own today is reminded as due today
  insert into rf_ids values ('tz', gen_random_uuid()), ('mgrz', gen_random_uuid()), ('cz', gen_random_uuid());
  insert into public.tenants (id, name, slug, timezone) values (pg_temp.rf('tz'), 'RF Island', 'rz-' || substr(md5(random()::text), 1, 10),
    case when (now() at time zone 'Pacific/Kiritimati')::date <> (now() at time zone 'UTC')::date then 'Pacific/Kiritimati' else 'Pacific/Pago_Pago' end);
  insert into auth.users (id, aud, role, email, created_at, updated_at) values (pg_temp.rf('mgrz'), 'authenticated', 'authenticated', 'mgrz-' || pg_temp.rf('mgrz') || '@rf.test', now(), now());
  insert into public.profiles (id, tenant_id, full_name) values (pg_temp.rf('mgrz'), pg_temp.rf('tz'), 'mgrz') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (pg_temp.rf('mgrz'), 'manager');
  insert into public.client_referrals (id, tenant_id, source, received_at, received_on, due_on, person_name, status) values
    (pg_temp.rf('cz'), pg_temp.rf('tz'), 'self', now() - interval '3 days', public._p10_today(pg_temp.rf('tz')) - 3, public._p10_today(pg_temp.rf('tz')), 'Island Due', 'new');
  set local session_replication_role = origin;
  v := public.run_referral_first_contact_cycle();
  perform pg_temp.rf_expect('C an organisation''s own today decides (its local day differs from UTC''s now)',
    (select coalesce(last_alert, '-') from public.client_referrals where id = pg_temp.rf('cz')) || '|' ||
    ((public._p10_today(pg_temp.rf('tz'))) <> (now() at time zone 'UTC')::date)::text, 'due|true');
  perform pg_temp.rf_expect('C the run reports what it sent', (v ? 'due' and v ? 'overdue' and v ? 'notified')::text, 'true');
  perform pg_temp.rf_expect('C each referral''s reminder',
    (select string_agg(person_name || '=' || coalesce(last_alert, '-'), ',' order by person_name) from public.client_referrals
      where id in (pg_temp.rf('cd'), pg_temp.rf('co'), pg_temp.rf('co2'), pg_temp.rf('cf'), pg_temp.rf('cc'))),
    'Due Today=due,Long Overdue=overdue,Not Yet=-,Was Contacted=-,Was Due Yesterday=overdue');
  perform pg_temp.rf_expect('C both managers hear of each, with a link to it',
    (select string_agg(r.person_name || ':' || (select count(*) from public.notifications n where n.tenant_id = t and n.link = '/client-management?tab=referrals&referral=' || r.id), ',' order by r.person_name)
       from public.client_referrals r where r.id in (pg_temp.rf('cd'), pg_temp.rf('co'), pg_temp.rf('co2'), pg_temp.rf('cf'), pg_temp.rf('cc'))),
    'Due Today:2,Long Overdue:2,Not Yet:0,Was Contacted:0,Was Due Yesterday:2');
  perform pg_temp.rf_expect('C the due-day reminder says to contact today, the overdue one says it was due',
    (select string_agg(distinct n.title, ' / ' order by n.title) from public.notifications n where n.tenant_id = t
      and n.link in ('/client-management?tab=referrals&referral=' || pg_temp.rf('cd'), '/client-management?tab=referrals&referral=' || pg_temp.rf('co2'))),
    'Referral overdue: no first contact / Referral: first contact due today');
  perform pg_temp.rf_expect('C the reminder carries the contact preferences when there are some',
    (select string_agg(distinct (n.message like '%Contact preferences: Text only, never before 10am%')::text, ',') from public.notifications n
      where n.tenant_id = t and n.link = '/client-management?tab=referrals&referral=' || pg_temp.rf('cd')), 'true');
  perform pg_temp.rf_expect('C ... and not when there are none',
    (select string_agg(distinct (n.message like '%Contact preferences:%')::text, ',') from public.notifications n
      where n.tenant_id = t and n.link = '/client-management?tab=referrals&referral=' || pg_temp.rf('co2')), 'false');
  select count(*) into v_before from public.notifications n where n.tenant_id = t and n.link like '/client-management?tab=referrals&referral=%';
  v := public.run_referral_first_contact_cycle();
  perform pg_temp.rf_expect('C a second run tells no one again',
    (select count(*) - v_before from public.notifications n where n.tenant_id = t and n.link like '/client-management?tab=referrals&referral=%')::text
      || '|' || (v->>'due') || '|' || (v->>'overdue'), '0|0|0');
  perform pg_temp.rf_expect('C a referral logged as arriving 10 days ago is overdue at once',
    (select last_alert from public.client_referrals where person_name = 'Back Dated'), 'overdue');
  perform pg_temp.rf_expect('C tenant B''s referral due today told tenant B''s manager only',
    (select string_agg(distinct n.tenant_id::text || ':' || n.user_id::text, ',') from public.notifications n
      where n.link = '/client-management?tab=referrals&referral=' || pg_temp.rf('cb2')),
    pg_temp.rf('tb')::text || ':' || pg_temp.rf('mgrb')::text);
end $$;

-- ---- R: the report --------------------------------------------------------------------------------------------------
do $$
declare t uuid := pg_temp.rf('t'); v jsonb; q text := 'select public.referral_first_contact_report(%L, %L)::text';
begin
  set local session_replication_role = replica;
  insert into public.client_referrals (tenant_id, source, submission_id, received_at, received_on, due_on, person_name, status,
                                       first_contact_at, first_contact_method, responded_at, responded_on, decided_at, decline_reason) values
    -- contacted on the 2nd business day
    (t, 'self', null, '2026-01-05 01:00+00', '2026-01-05', '2026-01-08', 'R1', 'contacted', '2026-01-07 01:00+00', 'phone', '2026-01-07 01:00+00', '2026-01-07', null, null),
    -- contacted a day late (4 business days)
    (t, 'self', null, '2026-01-05 01:00+00', '2026-01-05', '2026-01-08', 'R2', 'contacted', '2026-01-09 01:00+00', 'phone', '2026-01-09 01:00+00', '2026-01-09', null, null),
    -- declined before contact, on time
    (t, 'support_coordinator', null, '2026-01-06 01:00+00', '2026-01-06', '2026-01-09', 'R3', 'declined', null, null, '2026-01-08 01:00+00', '2026-01-08', '2026-01-08 01:00+00', 'no_capacity'),
    -- withdrawn before contact
    (t, 'support_coordinator', null, '2026-01-07 01:00+00', '2026-01-07', '2026-01-12', 'R4', 'withdrawn', null, null, null, null, '2026-01-08 01:00+00', null),
    -- never contacted, long overdue
    (t, 'web_form', gen_random_uuid(), '2026-01-12 01:00+00', '2026-01-12', '2026-01-15', 'R5', 'new', null, null, null, null, null, null),
    -- still waiting and not yet due (a fixture: its due day is put a month ahead)
    (t, 'self', null, '2026-01-20 01:00+00', '2026-01-20', current_date + 30, 'R7', 'new', null, null, null, null, null, null),
    -- contacted on the 1st business day, then declined: the contact answered it
    (t, 'gp_allied_health', null, '2026-01-13 01:00+00', '2026-01-13', '2026-01-16', 'R8', 'declined', '2026-01-14 01:00+00', 'phone', '2026-01-14 01:00+00', '2026-01-14', '2026-01-15 01:00+00', 'no_capacity'),
    -- contacted late (5 business days), then withdrawn: the late contact answered it
    (t, 'gp_allied_health', null, '2026-01-13 01:00+00', '2026-01-13', '2026-01-16', 'R9', 'withdrawn', '2026-01-20 01:00+00', 'phone', '2026-01-20 01:00+00', '2026-01-20', '2026-01-21 01:00+00', null),
    -- withdrawn with no contact after its due day: a miss
    (t, 'other', null, '2026-01-19 01:00+00', '2026-01-19', '2026-01-22', 'R10', 'withdrawn', null, null, null, null, '2026-01-27 01:00+00', null),
    -- rejected in the inbox with no contact (spam): outside the rate
    (t, 'web_form', gen_random_uuid(), '2026-01-21 01:00+00', '2026-01-21', '2026-01-26', 'R11', 'declined', null, null, null, null, '2026-01-21 02:00+00', 'rejected_in_inbox'),
    -- outside the period
    (t, 'self', null, '2026-02-02 01:00+00', '2026-02-02', '2026-02-05', 'R6', 'new', null, null, null, null, null, null),
    -- another organisation's
    (pg_temp.rf('tb'), 'self', null, '2026-01-05 01:00+00', '2026-01-05', '2026-01-08', 'RB', 'new', null, null, null, null, null, null);
  set local session_replication_role = origin;
  v := pg_temp.rf_do(pg_temp.rf('mgr'), format(q, '2026-01-01', '2026-01-31'))::jsonb;
  perform pg_temp.rf_expect('R the totals for January 2026',
    (select string_agg(k || '=' || coalesce(v->'totals'->>k, 'null'), ',' order by k) from unnest(array['received', 'contacted_on_time',
       'contacted_late', 'declined_on_time', 'declined_late', 'withdrawn_before_contact', 'withdrawn_after_due', 'rejected_in_inbox', 'open_in_time',
       'open_overdue', 'median_business_days', 'on_time_rate']) k),
    'contacted_late=2,contacted_on_time=2,declined_late=0,declined_on_time=1,median_business_days=2.0,on_time_rate=0.429,open_in_time=1,open_overdue=1,received=10,rejected_in_inbox=1,withdrawn_after_due=1,withdrawn_before_contact=1');
  perform pg_temp.rf_expect('R the report says the organisation''s today', v->>'today', public._p10_today(t)::text);
  perform pg_temp.rf_expect('R by source, most referrals first',
    (select string_agg(s->>'source' || ':' || (s->>'received') || ':' || coalesce(s->>'on_time_rate', 'null') || ':' || coalesce(s->>'median_business_days', 'null'), ',' order by ord)
       from jsonb_array_elements(v->'by_source') with ordinality x(s, ord)),
    'self:3:0.500:3.0,gp_allied_health:2:0.500:3.0,support_coordinator:2:1.000:2.0,web_form:2:0.000:null,other:1:0.000:null');
  perform pg_temp.rf_expect('R the period is echoed', (v->>'from') || '..' || (v->>'to'), '2026-01-01..2026-01-31');
  perform pg_temp.rf_expect('R an office reader runs it', (pg_temp.rf_do(pg_temp.rf('viewer'), format(q, '2026-01-01', '2026-01-31'))::jsonb->'totals'->>'received'), '10');
  perform pg_temp.rf_expect('R a worker does not', pg_temp.rf_do(pg_temp.rf('w1'), format(q, '2026-01-01', '2026-01-31')), 'err:42501');
  perform pg_temp.rf_expect('R a partner does not', pg_temp.rf_do(pg_temp.rf('partner'), format(q, '2026-01-01', '2026-01-31')), 'err:42501');
  perform pg_temp.rf_expect('R anon does not', pg_temp.rf_do(null, format(q, '2026-01-01', '2026-01-31')), 'err:42501');
  perform pg_temp.rf_expect('R tenant B''s manager sees tenant B''s only',
    (pg_temp.rf_do(pg_temp.rf('mgrb'), format(q, '2026-01-01', '2026-01-31'))::jsonb->'totals'->>'received'), '1');
  perform pg_temp.rf_expect('R an empty period has zero totals',
    (pg_temp.rf_do(pg_temp.rf('mgr'), format(q, '2025-01-01', '2025-01-31'))::jsonb->'totals'->>'received') || '|' ||
    (pg_temp.rf_do(pg_temp.rf('mgr'), format(q, '2025-01-01', '2025-01-31'))::jsonb->>'by_source'), '0|[]');
  perform pg_temp.rf_expect('R the end is not before the start', pg_temp.rf_do(pg_temp.rf('mgr'), format(q, '2026-01-31', '2026-01-01')), 'err:22023');
  perform pg_temp.rf_expect('R at most a year', pg_temp.rf_do(pg_temp.rf('mgr'), format(q, '2025-01-01', '2026-03-01')), 'err:22023');
end $$;

-- ---- K: the catalogue -----------------------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['public.referral_save(uuid, jsonb)', 'public.referral_record_contact(uuid, timestamptz, text, text)',
                           'public.referral_decide(uuid, text, text, text, uuid, uuid)', 'public.referral_reopen(uuid, text)',
                           'public.referral_first_contact_report(date, date)'] loop
    perform pg_temp.rf_expect('K anon may not run ' || f, has_function_privilege('anon', f, 'execute')::text, 'false');
    perform pg_temp.rf_expect('K signed-in users may run ' || f, has_function_privilege('authenticated', f, 'execute')::text, 'true');
  end loop;
  foreach f in array array['public.run_referral_first_contact_cycle()', 'public._referral_gate()', 'public._referral_due_on(uuid, date)',
                           'public._referral_business_days(date[], date, date)', 'public._referral_local_day(uuid, timestamptz)',
                           'public._referral_load(uuid, uuid)', 'public.tg_form_submission_referral()',
                           'public.tg_form_submission_referral_follow()'] loop
    perform pg_temp.rf_expect('K signed-in users may not run ' || f, has_function_privilege('authenticated', f, 'execute')::text, 'false');
  end loop;
  perform pg_temp.rf_expect('K the server runs the daily cycle', has_function_privilege('service_role', 'public.run_referral_first_contact_cycle()', 'execute')::text, 'true');
  perform pg_temp.rf_expect('K the daily job', (select schedule || ' ' || command from cron.job where jobname = 'referral-first-contact'),
    '50 20 * * * select public.run_referral_first_contact_cycle();');
  perform pg_temp.rf_expect('K web-form referrals come from the two forms only',
    (select pg_get_triggerdef(g.oid) from pg_trigger g where g.tgrelid = 'public.form_submissions'::regclass and g.tgname = 'trg_form_submissions_referral'),
    'CREATE TRIGGER trg_form_submissions_referral AFTER INSERT ON public.form_submissions FOR EACH ROW WHEN (((new.form_type)::text = ANY (ARRAY[''participant_referral''::text, ''ndis_intake''::text]))) EXECUTE FUNCTION tg_form_submission_referral()');
  perform pg_temp.rf_expect('K and follow those two forms'' submissions',
    (select pg_get_triggerdef(g.oid) like 'CREATE TRIGGER trg_form_submissions_referral_follow AFTER UPDATE OF status, participant_id ON public.form_submissions FOR EACH ROW WHEN ((((new.form_type)::text = ANY (ARRAY[''participant_referral''::text, ''ndis_intake''::text]))%'
       from pg_trigger g where g.tgrelid = 'public.form_submissions'::regclass and g.tgname = 'trg_form_submissions_referral_follow')::text, 'true');
  perform pg_temp.rf_expect('K the read policies are the only permissive ones',
    (select string_agg(tablename || ':' || policyname, ',' order by tablename) from pg_policies
      where schemaname = 'public' and tablename in ('client_referrals', 'client_referral_events') and permissive = 'PERMISSIVE'),
    'client_referral_events:client_referral_events_read,client_referrals:client_referrals_read');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from rf_res;
  for r in select msg from rf_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 120 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[referral_first_contact_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'referral first contact regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'referral first contact regression PASS (% probes: T, W, A, F, G, C, R, K)', v_n;
end $$;

rollback;
