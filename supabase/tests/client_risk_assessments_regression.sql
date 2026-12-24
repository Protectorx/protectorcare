-- 20261223120000_client_risk_assessments: client risk assessments are read by staff, office readers and the client's
-- assigned coordinator (every version) and by a worker only for a client they are rostered to (the current approved
-- version only); they are written only through the risk_assessment_* functions, by staff and the assigned coordinator,
-- and approved and archived only by staff; approved versions never change; a review due raises an alert. Runs in CI
-- against a database built from migrations; everything is rolled back.
--
-- Pins:
--   R  reads: a draft is seen by the manager, the coordinator, the viewer and the auditor, not by the rostered worker;
--      once approved the rostered worker sees it and its hazards; a worker not rostered to the client, tenant B's
--      manager and worker, and a portal login see nothing, and anon may not read at all
--   S  writes through save_draft: the manager and the client's coordinator may; a worker, the viewer, the auditor, a
--      coordinator of another client, tenant B's manager and a portal login may not
--   A  approval: only staff; the overall rating is the worst residual hazard rating; the next review is
--      review_interval_months after the assessment unless staff choose an earlier date
--   D  no client role inserts, updates or deletes either table directly
--   T  as the owner (past RLS) an approved version's content, status and hazards cannot change and it cannot be
--      deleted or truncated; a version cannot be inserted approved or for another organisation's client; deleting
--      the client still removes its assessments when staff or the server deletes it (a one-version series and a
--      superseded-and-archived one) or the server deletes the organisation; a worker cannot delete a client (since
--      20261223204000 only staff may), and the cascade run as a worker past that policy is refused by this table's
--      guard; deleting a login that approved one still works
--   V  versions: an approved version is not edited; a review copies it into a draft (asked twice, the same draft);
--      approving the draft supersedes the old version, which keeps its hazards; the worker then sees only the new one
--   E  bad input is refused: no hazards, a review date past the interval or not after today, a risk after controls
--      higher than before, a future assessment date, a likelihood out of range, nobody at risk
--   X  archive: only staff, with a reason; the worker then sees nothing; an archived assessment cannot be reviewed
--   N  alerts: a review due within 14 days notifies the managers and the client's coordinator once, each with a link
--      they can open; overdue, once (also the day after a due-day alert) and then weekly; one due in 15 days, an
--      archived one, a soft-deleted client's and another organisation's do not reach tenant A's people
--   W  a worker assigned to the client (client_assignments, no shift) reads like a rostered one; a manager who is
--      also an auditor writes nothing; start_review, discard_draft and archive refuse the viewer, the auditor, the
--      manager-auditor, tenant B's manager and a portal login; another organisation's assessment id gets the same
--      'not found' as an id that does not exist; a soft-deleted client's assessments are not written
--   G  grants and catalogue: the tables are RLS, auditor-blocked and select-only for clients; no function is anon-
--      executable; the cycle and helpers are not callable by clients; the cron job is scheduled

begin;

create temp table ra_fail (msg text) on commit drop;
create temp table ra_res (probe text) on commit drop;
create temp table ra_ids (k text primary key, v uuid) on commit drop;
grant insert, select, update on ra_fail, ra_res, ra_ids to authenticated, anon;

create function pg_temp.ra(k text) returns uuid language sql stable as $f$ select v from ra_ids where ra_ids.k = $1 $f$;

-- run `p_sql` (one value) as `p_uid` (null: anon) and keep its effect: the value as text, or 'err:<sqlstate>'
create function pg_temp.ra_do(p_uid uuid, p_sql text) returns text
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

-- run a write as `p_uid` and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.ra_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'ra_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'ra_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- run `p_sql` as `p_uid` and undo it: the refusal's message, or 'no error'
create function pg_temp.ra_msg(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_msg text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    raise exception using errcode = 'P0001', message = 'ra_undo';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := case when v_msg = 'ra_undo' then 'no error' else v_msg end;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

-- run `p_sql` as the owner (triggers on, past RLS) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.ra_owner(p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'ra_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'ra_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.ra_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into ra_res values (p_label);
  if p_got is distinct from p_expected then
    insert into ra_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[client_risk_assessments_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

create function pg_temp.ra_uuid(p text) returns boolean language sql immutable as $f$
  select p ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
$f$;

-- two hazards: residual 2 x 3 = 6 (medium) and 4 x 4 = 16 (high)
create function pg_temp.ra_hazards() returns jsonb language sql immutable as $f$
  select '[{"hazard": "Falls getting out of the shower", "category": "falls", "at_risk": ["client"],
            "likelihood": 4, "consequence": 4, "controls": "Shower chair, rail, non-slip mat; worker stands by",
            "residual_likelihood": 2, "residual_consequence": 3, "responsible": "Support worker"},
           {"hazard": "Aggression when routines change", "category": "behaviour", "at_risk": ["worker", "client"],
            "likelihood": 4, "consequence": 5, "controls": "Follow the behaviour support plan",
            "residual_likelihood": 4, "residual_consequence": 4}]'::jsonb
$f$;

create function pg_temp.ra_save(p_id uuid, p_client uuid, p_hazards jsonb) returns text language sql stable as $f$
  select format('select public.risk_assessment_save_draft(%L, %L, %L, %L, %L, 12, null, null, %L)::text',
                p_id, p_client, 'Personal care and home', 'general', 'Showering and home routines', p_hazards)
$f$;

-- fixtures, written as the owner with triggers off
do $$
declare
  t uuid := gen_random_uuid(); tb uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into ra_ids values ('t', t), ('tb', tb), ('tc', gen_random_uuid()), ('cc', gen_random_uuid()), ('c1', gen_random_uuid()), ('c2', gen_random_uuid()),
                            ('c3', gen_random_uuid()), ('cb', gen_random_uuid()), ('e1', gen_random_uuid()),
                            ('e2', gen_random_uuid()), ('eb', gen_random_uuid()), ('e3', gen_random_uuid()),
                            ('c4', gen_random_uuid()), ('c5', gen_random_uuid()), ('c6', gen_random_uuid());
  insert into public.tenants (id, name, slug) values
    (t, 'RA Care', 'ra-' || substr(md5(random()::text), 1, 10)),
    (tb, 'RA Other', 'rb-' || substr(md5(random()::text), 1, 10)),
    (pg_temp.ra('tc'), 'RA Closing', 'rc-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['mgr', 'adm', 'coord', 'coord2', 'w1', 'w2', 'w3', 'viewer', 'aud', 'fam', 'mgrb', 'wb',
                           'apr', 'mgraud', 'mgrc'] loop
    insert into ra_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.ra(k), 'authenticated', 'authenticated', k || '-' || pg_temp.ra(k) || '@ra.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.ra(k), case when k in ('mgrb', 'wb') then tb when k = 'mgrc' then pg_temp.ra('tc') when k = 'fam' then null else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.ra('mgr'), 'manager'), (pg_temp.ra('adm'), 'company_admin'), (pg_temp.ra('coord'), 'employee'),
    (pg_temp.ra('coord2'), 'employee'), (pg_temp.ra('w1'), 'employee'), (pg_temp.ra('w2'), 'employee'),
    (pg_temp.ra('viewer'), 'viewer'), (pg_temp.ra('aud'), 'auditor'), (pg_temp.ra('fam'), 'family'),
    (pg_temp.ra('mgrb'), 'manager'), (pg_temp.ra('wb'), 'employee'), (pg_temp.ra('w3'), 'employee'),
    (pg_temp.ra('apr'), 'manager'), (pg_temp.ra('mgraud'), 'manager'), (pg_temp.ra('mgraud'), 'auditor'),
    (pg_temp.ra('mgrc'), 'manager');
  insert into public.clients (id, tenant_id, name) values
    (pg_temp.ra('c1'), t, 'Rita Client'), (pg_temp.ra('c2'), t, 'Sam Client'), (pg_temp.ra('c3'), t, 'Tess Client'),
    (pg_temp.ra('cb'), tb, 'Other Client'), (pg_temp.ra('c4'), t, 'Vic Client'), (pg_temp.ra('c5'), t, 'Una Client'),
    (pg_temp.ra('c6'), t, 'Wes Client'), (pg_temp.ra('cc'), pg_temp.ra('tc'), 'Closing Client');
  insert into public.employees (id, tenant_id, full_name, user_id) values
    (pg_temp.ra('e1'), t, 'Worker One', pg_temp.ra('w1')), (pg_temp.ra('e2'), t, 'Worker Two', pg_temp.ra('w2')),
    (pg_temp.ra('eb'), tb, 'Worker B', pg_temp.ra('wb')), (pg_temp.ra('e3'), t, 'Worker Three', pg_temp.ra('w3'));
  -- worker three is assigned to client one (no shift)
  insert into public.client_assignments (tenant_id, client_id, employee_id, is_active)
  values (t, pg_temp.ra('c1'), pg_temp.ra('e3'), true);
  -- worker one is rostered to client one; worker two only to client two; worker B to B's client
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (t, pg_temp.ra('c1'), pg_temp.ra('e1'), current_date + 1, '09:00', '11:00', 'scheduled'),
    (t, pg_temp.ra('c2'), pg_temp.ra('e2'), current_date + 1, '13:00', '15:00', 'scheduled'),
    (tb, pg_temp.ra('cb'), pg_temp.ra('eb'), current_date + 1, '09:00', '11:00', 'scheduled');
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active, start_date) values
    (t, pg_temp.ra('coord'), pg_temp.ra('c1'), true, current_date - 30), (t, pg_temp.ra('coord2'), pg_temp.ra('c2'), true, current_date - 30);
  set local session_replication_role = origin;
end $$;

do $$
declare
  t uuid := pg_temp.ra('t'); c1 uuid := pg_temp.ra('c1'); c2 uuid := pg_temp.ra('c2'); c3 uuid := pg_temp.ra('c3');
  cb uuid := pg_temp.ra('cb');
  v text; a1 uuid; a2 uuid; a3 uuid; who text;
  q_count text := 'select count(*)::text from public.client_risk_assessments where client_id = %L';
  q_hz text := 'select count(*)::text from public.client_risk_hazards where client_id = %L';
  v_today date := public._risk_assessment_today(pg_temp.ra('t'));
begin
  -- ---- S and the draft -----------------------------------------------------------------------------------------
  v := pg_temp.ra_do(pg_temp.ra('mgr'), pg_temp.ra_save(null, c1, pg_temp.ra_hazards()));
  perform pg_temp.ra_expect('S manager creates a draft', pg_temp.ra_uuid(v)::text, 'true');
  if pg_temp.ra_uuid(v) then a1 := v::uuid; insert into ra_ids values ('a1', a1); end if;
  perform pg_temp.ra_expect('S the draft is version 1 of its own series, with two hazards',
    (select format('%s/%s/%s/%s', a.status, a.version, a.series_id = a.id, (select count(*) from public.client_risk_hazards h where h.assessment_id = a.id))
       from public.client_risk_assessments a where a.id = a1), 'draft/1/t/2');
  perform pg_temp.ra_expect('S hazards carry the assessment''s client and organisation',
    (select count(*)::text from public.client_risk_hazards h where h.assessment_id = a1 and h.client_id = c1 and h.tenant_id = t), '2');

  perform pg_temp.ra_expect('S the coordinator saves a draft for their client',
    pg_temp.ra_try(pg_temp.ra('coord'), pg_temp.ra_save(null, c1, pg_temp.ra_hazards())), 'rows:1');
  foreach who in array array['w1', 'w2', 'w3', 'viewer', 'aud', 'coord2', 'mgraud'] loop
    perform pg_temp.ra_expect('S ' || who || ' saves a draft for client one',
      pg_temp.ra_try(pg_temp.ra(who), pg_temp.ra_save(null, c1, pg_temp.ra_hazards())), 'err:42501');
  end loop;
  perform pg_temp.ra_expect('S tenant B''s manager saves a draft for client one',
    pg_temp.ra_try(pg_temp.ra('mgrb'), pg_temp.ra_save(null, c1, pg_temp.ra_hazards())), 'err:42704');
  perform pg_temp.ra_expect('S a portal login saves a draft for client one',
    pg_temp.ra_try(pg_temp.ra('fam'), pg_temp.ra_save(null, c1, pg_temp.ra_hazards())), 'err:42704');
  perform pg_temp.ra_expect('S the worker edits the draft',
    pg_temp.ra_try(pg_temp.ra('w1'), pg_temp.ra_save(a1, null, pg_temp.ra_hazards())), 'err:42501');
  perform pg_temp.ra_expect('S the coordinator edits the draft',
    pg_temp.ra_try(pg_temp.ra('coord'), pg_temp.ra_save(a1, null, pg_temp.ra_hazards())), 'rows:1');
  perform pg_temp.ra_expect('S a draft cannot be moved to another client',
    pg_temp.ra_try(pg_temp.ra('mgr'), pg_temp.ra_save(a1, c2, pg_temp.ra_hazards())), 'err:22023');

  -- ---- R on a draft --------------------------------------------------------------------------------------------
  foreach who in array array['mgr', 'adm', 'coord', 'viewer', 'aud'] loop
    perform pg_temp.ra_expect('R ' || who || ' reads the draft', pg_temp.ra_do(pg_temp.ra(who), format(q_count, c1)), '1');
  end loop;
  foreach who in array array['w1', 'w2', 'w3', 'coord2', 'mgrb', 'wb', 'fam'] loop
    perform pg_temp.ra_expect('R ' || who || ' reads the draft', pg_temp.ra_do(pg_temp.ra(who), format(q_count, c1)), '0');
    perform pg_temp.ra_expect('R ' || who || ' reads the draft''s hazards', pg_temp.ra_do(pg_temp.ra(who), format(q_hz, c1)), '0');
  end loop;

  -- ---- A -------------------------------------------------------------------------------------------------------
  foreach who in array array['coord', 'w1', 'viewer', 'aud', 'mgraud'] loop
    perform pg_temp.ra_expect('A ' || who || ' approves',
      pg_temp.ra_try(pg_temp.ra(who), format('select public.risk_assessment_approve(%L)', a1)), 'err:42501');
  end loop;
  perform pg_temp.ra_expect('A tenant B''s manager approves',
    pg_temp.ra_try(pg_temp.ra('mgrb'), format('select public.risk_assessment_approve(%L)', a1)), 'err:42704');
  perform pg_temp.ra_expect('A the review date cannot be past the interval',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L, %L)', a1, v_today + 400)), 'err:22023');
  perform pg_temp.ra_expect('A the review date must be after today',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L, %L)', a1, v_today)), 'err:22023');
  perform pg_temp.ra_expect('A manager approves',
    pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L)::text', a1)), a1::text);
  perform pg_temp.ra_expect('A approved: rated by the worst residual hazard, reviewed 12 months on, by the manager',
    (select format('%s/%s/%s/%s', a.status, a.overall_rating, a.next_review_due = (a.assessed_on + interval '12 months')::date,
                   a.approved_by = pg_temp.ra('mgr'))
       from public.client_risk_assessments a where a.id = a1), 'approved/high/t/t');
  perform pg_temp.ra_expect('A an approved version is not approved again',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L)', a1)), 'err:55000');

  -- ---- R on the approved version -------------------------------------------------------------------------------
  foreach who in array array['mgr', 'coord', 'viewer', 'aud', 'mgraud', 'w1', 'w3'] loop
    perform pg_temp.ra_expect('R ' || who || ' reads the approved version', pg_temp.ra_do(pg_temp.ra(who), format(q_count, c1)), '1');
    perform pg_temp.ra_expect('R ' || who || ' reads its hazards', pg_temp.ra_do(pg_temp.ra(who), format(q_hz, c1)), '2');
  end loop;
  foreach who in array array['w2', 'coord2', 'mgrb', 'wb', 'fam'] loop
    perform pg_temp.ra_expect('R ' || who || ' reads the approved version', pg_temp.ra_do(pg_temp.ra(who), format(q_count, c1)), '0');
    perform pg_temp.ra_expect('R ' || who || ' reads its hazards', pg_temp.ra_do(pg_temp.ra(who), format(q_hz, c1)), '0');
  end loop;
  perform pg_temp.ra_expect('R anon reads assessments', pg_temp.ra_do(null, format(q_count, c1)), 'err:42501');
  perform pg_temp.ra_expect('R anon reads hazards', pg_temp.ra_do(null, format(q_hz, c1)), 'err:42501');

  -- ---- D -------------------------------------------------------------------------------------------------------
  foreach who in array array['mgr', 'adm', 'coord', 'w1'] loop
    perform pg_temp.ra_expect('D ' || who || ' inserts an assessment directly', pg_temp.ra_try(pg_temp.ra(who),
      format('insert into public.client_risk_assessments (tenant_id, client_id, series_id, title) values (%L, %L, gen_random_uuid(), %L)', t, c1, 'x')),
      'err:42501');
    perform pg_temp.ra_expect('D ' || who || ' updates an assessment directly', pg_temp.ra_try(pg_temp.ra(who),
      format('update public.client_risk_assessments set title = %L where id = %L', 'y', a1)), 'err:42501');
    perform pg_temp.ra_expect('D ' || who || ' deletes an assessment directly', pg_temp.ra_try(pg_temp.ra(who),
      format('delete from public.client_risk_assessments where id = %L', a1)), 'err:42501');
    perform pg_temp.ra_expect('D ' || who || ' inserts a hazard directly', pg_temp.ra_try(pg_temp.ra(who),
      format('insert into public.client_risk_hazards (tenant_id, client_id, assessment_id, hazard, likelihood, consequence, residual_likelihood, residual_consequence) values (%L, %L, %L, %L, 1, 1, 1, 1)', t, c1, a1, 'z')),
      'err:42501');
    perform pg_temp.ra_expect('D ' || who || ' deletes a hazard directly', pg_temp.ra_try(pg_temp.ra(who),
      format('delete from public.client_risk_hazards where assessment_id = %L', a1)), 'err:42501');
  end loop;

  -- ---- T (as the owner) ----------------------------------------------------------------------------------------
  perform pg_temp.ra_expect('T the owner changes an approved version''s title',
    pg_temp.ra_owner(format('update public.client_risk_assessments set title = %L where id = %L', 'Changed', a1)), 'err:55000');
  perform pg_temp.ra_expect('T the owner moves an approved version back to draft',
    pg_temp.ra_owner(format('update public.client_risk_assessments set status = %L where id = %L', 'draft', a1)),
    'err:55000');
  perform pg_temp.ra_expect('T the owner truncates the assessments',
    pg_temp.ra_owner('truncate public.client_risk_assessments cascade'), 'err:55000');
  perform pg_temp.ra_expect('T the owner truncates the hazards',
    pg_temp.ra_owner('truncate public.client_risk_hazards'), 'err:55000');
  perform pg_temp.ra_expect('T the owner pushes back an approved version''s review date',
    pg_temp.ra_owner(format('update public.client_risk_assessments set next_review_due = next_review_due + 300 where id = %L', a1)), 'err:55000');
  perform pg_temp.ra_expect('T the owner deletes an approved version',
    pg_temp.ra_owner(format('delete from public.client_risk_assessments where id = %L', a1)), 'err:55000');
  perform pg_temp.ra_expect('T the owner adds a hazard to an approved version',
    pg_temp.ra_owner(format('insert into public.client_risk_hazards (tenant_id, client_id, assessment_id, hazard, likelihood, consequence, residual_likelihood, residual_consequence) values (%L, %L, %L, %L, 1, 1, 1, 1)', t, c1, a1, 'z')),
    'err:55000');
  perform pg_temp.ra_expect('T the owner lowers a hazard of an approved version',
    pg_temp.ra_owner(format('update public.client_risk_hazards set residual_likelihood = 1 where assessment_id = %L', a1)), 'err:55000');
  perform pg_temp.ra_expect('T the owner deletes a hazard of an approved version',
    pg_temp.ra_owner(format('delete from public.client_risk_hazards where assessment_id = %L', a1)), 'err:55000');
  perform pg_temp.ra_expect('T the owner inserts a version already approved',
    pg_temp.ra_owner(format('insert into public.client_risk_assessments (tenant_id, client_id, series_id, title, status, approved_at, overall_rating, next_review_due) values (%L, %L, gen_random_uuid(), %L, %L, now(), %L, current_date + 30)', t, c1, 'x', 'approved', 'low')),
    'err:55000');
  perform pg_temp.ra_expect('T the owner inserts a version for another organisation''s client',
    pg_temp.ra_owner(format('insert into public.client_risk_assessments (tenant_id, client_id, title) values (%L, %L, %L)', t, cb, 'x')),
    'err:42501');
  perform pg_temp.ra_expect('T the owner forges a second version 1 into the series',
    pg_temp.ra_owner(format('insert into public.client_risk_assessments (tenant_id, client_id, series_id, title) values (%L, %L, %L, %L)', t, c1, a1, 'x')),
    'err:55000');
  perform pg_temp.ra_expect('T the owner forges a review that skips a version',
    pg_temp.ra_owner(format('insert into public.client_risk_assessments (tenant_id, client_id, series_id, version, supersedes_id, title) values (%L, %L, %L, 3, %L, %L)', t, c1, a1, a1, 'x')),
    'err:55000');

  -- ---- V -------------------------------------------------------------------------------------------------------
  perform pg_temp.ra_expect('V an approved version is not edited',
    pg_temp.ra_try(pg_temp.ra('mgr'), pg_temp.ra_save(a1, null, pg_temp.ra_hazards())), 'err:55000');
  perform pg_temp.ra_expect('V a worker starts a review',
    pg_temp.ra_try(pg_temp.ra('w1'), format('select public.risk_assessment_start_review(%L, %L)', a1, 'incident')), 'err:42501');
  perform pg_temp.ra_expect('V a review needs a known reason',
    pg_temp.ra_try(pg_temp.ra('coord'), format('select public.risk_assessment_start_review(%L, %L)', a1, 'whim')), 'err:22023');
  v := pg_temp.ra_do(pg_temp.ra('coord'), format('select public.risk_assessment_start_review(%L, %L, %L)::text', a1, 'incident', 'Fall on 20 Dec'));
  perform pg_temp.ra_expect('V the coordinator starts a review', pg_temp.ra_uuid(v)::text, 'true');
  if pg_temp.ra_uuid(v) then a2 := v::uuid; insert into ra_ids values ('a2', a2); end if;
  perform pg_temp.ra_expect('V the review is version 2 of the series, a draft following version 1, with its hazards copied',
    (select format('%s/%s/%s/%s/%s/%s', a.status, a.version, a.series_id = a1, a.supersedes_id = a1, a.review_reason,
                   (select count(*) from public.client_risk_hazards h where h.assessment_id = a.id))
       from public.client_risk_assessments a where a.id = a2), 'draft/2/t/t/incident/2');
  foreach who in array array['viewer', 'aud', 'mgraud', 'mgrb', 'fam', 'w1'] loop
    perform pg_temp.ra_expect('W ' || who || ' starts a review',
      pg_temp.ra_try(pg_temp.ra(who), format('select public.risk_assessment_start_review(%L)', a1)),
      case when who in ('mgrb', 'fam') then 'err:42704' else 'err:42501' end);
    perform pg_temp.ra_expect('W ' || who || ' discards the draft',
      pg_temp.ra_try(pg_temp.ra(who), format('select public.risk_assessment_discard_draft(%L)', a2)),
      case when who in ('mgrb', 'fam') then 'err:42704' else 'err:42501' end);
    perform pg_temp.ra_expect('W ' || who || ' archives',
      pg_temp.ra_try(pg_temp.ra(who), format('select public.risk_assessment_archive(%L, %L)', a1, 'no')),
      case when who in ('mgrb', 'fam') then 'err:42704' else 'err:42501' end);
    perform pg_temp.ra_expect('W ' || who || ' approves the draft',
      pg_temp.ra_try(pg_temp.ra(who), format('select public.risk_assessment_approve(%L)', a2)),
      case when who in ('mgrb', 'fam') then 'err:42704' else 'err:42501' end);
  end loop;
  foreach v in array array[format('select public.risk_assessment_approve(%L)', a2), format('select public.risk_assessment_discard_draft(%L)', a2),
                           format('select public.risk_assessment_start_review(%L)', a1), format('select public.risk_assessment_archive(%L, %L)', a1, 'x'),
                           format('select public.risk_assessment_save_draft(%L, null, %L)', a2, 'x')] loop
    perform pg_temp.ra_expect('W tenant B''s manager is told only "not found": ' || split_part(v, '(', 1),
      pg_temp.ra_msg(pg_temp.ra('mgrb'), v), 'risk assessment not found');
  end loop;
  perform pg_temp.ra_expect('W an id that does not exist: the same answer',
    pg_temp.ra_msg(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L)', gen_random_uuid())), 'risk assessment not found');
  perform pg_temp.ra_expect('V asked again, the same draft',
    pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_start_review(%L)::text', a1)), coalesce(a2::text, '-'));
  perform pg_temp.ra_expect('V the worker still reads only version 1',
    pg_temp.ra_do(pg_temp.ra('w1'), format('select string_agg(version::text, %L) from public.client_risk_assessments where client_id = %L', ',', c1)), '1');
  perform pg_temp.ra_expect('V the coordinator lowers the draft to one low hazard',
    pg_temp.ra_try(pg_temp.ra('coord'), pg_temp.ra_save(a2, null,
      '[{"hazard": "Falls getting out of the shower", "category": "falls", "likelihood": 4, "consequence": 4, "residual_likelihood": 1, "residual_consequence": 2}]'::jsonb)),
    'rows:1');
  perform pg_temp.ra_do(pg_temp.ra('coord'), pg_temp.ra_save(a2, null,
      '[{"hazard": "Falls getting out of the shower", "category": "falls", "likelihood": 4, "consequence": 4, "residual_likelihood": 1, "residual_consequence": 2}]'::jsonb));
  perform pg_temp.ra_expect('V manager approves version 2',
    pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L)::text', a2)), coalesce(a2::text, '-'));
  perform pg_temp.ra_expect('V version 1 is superseded and keeps its two hazards; version 2 is current and low',
    (select format('%s/%s/%s', (select status from public.client_risk_assessments where id = a1),
                   (select count(*) from public.client_risk_hazards where assessment_id = a1),
                   (select status || ':' || overall_rating from public.client_risk_assessments where id = a2))), 'superseded/2/approved:low');
  perform pg_temp.ra_expect('V the worker now reads only version 2, with one hazard',
    pg_temp.ra_do(pg_temp.ra('w1'), format('select string_agg(version::text, %L) || %L || (select count(*) from public.client_risk_hazards where client_id = %L) from public.client_risk_assessments where client_id = %L', ',', '/', c1, c1)), '2/1');
  perform pg_temp.ra_expect('V the manager reads both versions', pg_temp.ra_do(pg_temp.ra('mgr'), format(q_count, c1)), '2');
  perform pg_temp.ra_expect('T the owner changes a superseded version',
    pg_temp.ra_owner(format('update public.client_risk_assessments set status = %L where id = %L', 'approved', a1)), 'err:55000');
  perform pg_temp.ra_expect('T the owner deletes a superseded version',
    pg_temp.ra_owner(format('delete from public.client_risk_assessments where id = %L', a1)), 'err:55000');

  -- ---- E -------------------------------------------------------------------------------------------------------
  v := pg_temp.ra_do(pg_temp.ra('mgr'), pg_temp.ra_save(null, c2, '[]'::jsonb));
  perform pg_temp.ra_expect('E an empty draft is saved', pg_temp.ra_uuid(v)::text, 'true');
  if pg_temp.ra_uuid(v) then
    perform pg_temp.ra_expect('E a draft with no hazards is not approved',
      pg_temp.ra_try(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L)', v)), 'err:22023');
    perform pg_temp.ra_expect('E the coordinator of client two discards it',
      pg_temp.ra_try(pg_temp.ra('coord2'), format('select public.risk_assessment_discard_draft(%L)', v)), 'rows:1');
    perform pg_temp.ra_expect('E a worker discards it',
      pg_temp.ra_try(pg_temp.ra('w2'), format('select public.risk_assessment_discard_draft(%L)', v)), 'err:42501');
  end if;
  perform pg_temp.ra_expect('E an approved version is not discarded',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('select public.risk_assessment_discard_draft(%L)', a2)), 'err:55000');
  perform pg_temp.ra_expect('E the risk after controls cannot be higher than before',
    pg_temp.ra_try(pg_temp.ra('mgr'), pg_temp.ra_save(null, c2,
      '[{"hazard": "x", "likelihood": 1, "consequence": 2, "residual_likelihood": 2, "residual_consequence": 2}]'::jsonb)), 'err:22023');
  perform pg_temp.ra_expect('E a likelihood is 1 to 5',
    pg_temp.ra_try(pg_temp.ra('mgr'), pg_temp.ra_save(null, c2,
      '[{"hazard": "x", "likelihood": 7, "consequence": 2, "residual_likelihood": 1, "residual_consequence": 1}]'::jsonb)), 'err:22023');
  perform pg_temp.ra_expect('E somebody is at risk',
    pg_temp.ra_try(pg_temp.ra('mgr'), pg_temp.ra_save(null, c2,
      '[{"hazard": "x", "at_risk": [], "likelihood": 2, "consequence": 2, "residual_likelihood": 1, "residual_consequence": 1}]'::jsonb)), 'err:22023');
  perform pg_temp.ra_expect('E a hazard has words',
    pg_temp.ra_try(pg_temp.ra('mgr'), pg_temp.ra_save(null, c2,
      '[{"hazard": " ", "likelihood": 2, "consequence": 2, "residual_likelihood": 1, "residual_consequence": 1}]'::jsonb)), 'err:23514');
  perform pg_temp.ra_expect('E the assessment date is not in the future',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('select public.risk_assessment_save_draft(null, %L, %L, %L, null, 12, %L)', c2, 'x', 'general', v_today + 1)),
    'err:22023');

  -- ---- X -------------------------------------------------------------------------------------------------------
  perform pg_temp.ra_expect('X the coordinator archives',
    pg_temp.ra_try(pg_temp.ra('coord'), format('select public.risk_assessment_archive(%L, %L)', a1, 'moved')), 'err:42501');
  perform pg_temp.ra_expect('X an archive needs a reason',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('select public.risk_assessment_archive(%L, %L)', a1, ' ')), 'err:22023');
  perform pg_temp.ra_expect('X manager archives (named by the superseded version)',
    pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_archive(%L, %L)::text', a1, 'Moved to residential care')),
    coalesce(a2::text, '-'));
  perform pg_temp.ra_expect('X the worker reads nothing', pg_temp.ra_do(pg_temp.ra('w1'), format(q_count, c1)), '0');
  perform pg_temp.ra_expect('X the manager still reads both versions', pg_temp.ra_do(pg_temp.ra('mgr'), format(q_count, c1)), '2');
  perform pg_temp.ra_expect('X an archived assessment is not reviewed',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('select public.risk_assessment_start_review(%L)', a2)), 'err:55000');
  perform pg_temp.ra_expect('X an archived version does not change',
    pg_temp.ra_owner(format('update public.client_risk_assessments set archive_reason = %L where id = %L', 'other', a2)), 'err:55000');

  -- ---- T: deleting the client removes its assessments, when staff or the server deletes it ------------------------
  v := pg_temp.ra_do(pg_temp.ra('mgr'), pg_temp.ra_save(null, c3, pg_temp.ra_hazards()));
  if pg_temp.ra_uuid(v) then
    perform pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L)::text', v));
  end if;
  perform pg_temp.ra_expect('T client three has a current assessment',
    (select count(*)::text from public.client_risk_assessments where client_id = c3 and status = 'approved'), '1');
  -- since 20261223204000 only staff hard-delete a client, so a worker's delete reaches no row; the guard is pinned by
  -- running the cascade as the owner (past the clients policy) with worker one's identity
  perform pg_temp.ra_expect('T worker one deletes a client with no risk assessment (the clients policy: staff only)',
    pg_temp.ra_try(pg_temp.ra('w1'), format('delete from public.clients where id = %L', pg_temp.ra('c6'))), 'rows:0');
  perform pg_temp.ra_expect('T control: as worker one past the clients policy, a client with no assessment goes',
    pg_temp.ra_owner(format('do $x$ begin perform set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true); delete from public.clients where id = %L; end $x$', pg_temp.ra('w1'), pg_temp.ra('c6'))), 'rows:0');
  perform pg_temp.ra_expect('T as worker one past the clients policy, deleting client three is refused (its approved assessment)',
    pg_temp.ra_owner(format('do $x$ begin perform set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true); delete from public.clients where id = %L; end $x$', pg_temp.ra('w1'), c3)), 'err:42501');
  perform pg_temp.ra_expect('T the manager deletes client three',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('delete from public.clients where id = %L', c3)), 'rows:1');
  perform pg_temp.ra_expect('T the server deletes client three',
    pg_temp.ra_owner(format('delete from public.clients where id = %L', c3)), 'rows:1');

  -- a series with a superseded and an archived version, approved by a login that is later deleted
  v := pg_temp.ra_do(pg_temp.ra('mgr'), pg_temp.ra_save(null, pg_temp.ra('c4'), pg_temp.ra_hazards()));
  if pg_temp.ra_uuid(v) then
    a3 := v::uuid;
    perform pg_temp.ra_do(pg_temp.ra('apr'), format('select public.risk_assessment_approve(%L)::text', a3));
    v := pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_start_review(%L)::text', a3));
    perform pg_temp.ra_do(pg_temp.ra('apr'), format('select public.risk_assessment_approve(%L)::text', v));
    perform pg_temp.ra_do(pg_temp.ra('apr'), format('select public.risk_assessment_archive(%L, %L)::text', a3, 'Left the service'));
  end if;
  perform pg_temp.ra_expect('T client four: version 1 superseded, version 2 archived, both by the approver',
    (select string_agg(a.version || ':' || a.status || ':' || (a.approved_by = pg_temp.ra('apr')), ',' order by a.version)
       from public.client_risk_assessments a where a.client_id = pg_temp.ra('c4')), '1:superseded:true,2:archived:true');
  perform pg_temp.ra_expect('T deleting the approver''s login keeps working',
    pg_temp.ra_owner(format('delete from auth.users where id = %L', pg_temp.ra('apr'))), 'rows:1');
  perform pg_temp.ra_expect('T the manager deletes client four (two linked versions)',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('delete from public.clients where id = %L', pg_temp.ra('c4'))), 'rows:1');
  perform pg_temp.ra_expect('T as worker one past the clients policy, deleting client four is refused',
    pg_temp.ra_owner(format('do $x$ begin perform set_config(''request.jwt.claims'', json_build_object(''sub'', %L, ''role'', ''authenticated'')::text, true); delete from public.clients where id = %L; end $x$', pg_temp.ra('w1'), pg_temp.ra('c4'))), 'err:42501');

  -- the server deletes a whole organisation that holds an approved assessment
  v := pg_temp.ra_do(pg_temp.ra('mgrc'), pg_temp.ra_save(null, pg_temp.ra('cc'), pg_temp.ra_hazards()));
  if pg_temp.ra_uuid(v) then
    perform pg_temp.ra_do(pg_temp.ra('mgrc'), format('select public.risk_assessment_approve(%L)::text', v));
  end if;
  perform pg_temp.ra_expect('T tenant C has a current assessment',
    (select count(*)::text from public.client_risk_assessments where tenant_id = pg_temp.ra('tc') and status = 'approved'), '1');
  perform pg_temp.ra_expect('T the server deletes tenant C',
    pg_temp.ra_owner(format('delete from public.tenants where id = %L', pg_temp.ra('tc'))), 'rows:1');
end $$;

-- ---- T: the organisation path of the delete rule, whatever order the cascades fire in --------------------------
-- Deleting an organisation reaches these rows twice (tenant_id, and through clients); which cascade fires first
-- depends on the foreign-key trigger names. Here the organisation row alone is removed (no cascade, as if its
-- direct cascade reached this table before the clients one) while the client is still there.
do $$
declare v text;
begin
  begin
    set local session_replication_role = replica;
    delete from public.tenants where id = pg_temp.ra('tc');
    set local session_replication_role = origin;
    delete from public.client_risk_assessments where client_id = pg_temp.ra('cc');
    v := 'deleted';
    raise exception using errcode = 'P0001', message = 'ra_undo';
  exception when others then
    if sqlerrm <> 'ra_undo' then v := 'err:' || sqlstate; end if;
  end;
  perform pg_temp.ra_expect('T with its organisation gone and its client still there, the server deletes an approved version',
    coalesce(v, '<null>'), 'deleted');
  perform pg_temp.ra_expect('T (the organisation and its assessment are back)',
    (select count(*)::text from public.client_risk_assessments a join public.tenants t on t.id = a.tenant_id
      where a.client_id = pg_temp.ra('cc') and a.status = 'approved'), '1');
end $$;

-- ---- N --------------------------------------------------------------------------------------------------------
do $$
declare
  t uuid := pg_temp.ra('t'); tb uuid := pg_temp.ra('tb'); c2 uuid := pg_temp.ra('c2'); cb uuid := pg_temp.ra('cb');
  v text; a3 uuid; a4 uuid; a5 uuid; ab uuid; v_today date := public._risk_assessment_today(pg_temp.ra('t'));
  v_cycle jsonb;
begin
  -- due in 14 days (client two), due in 20 days (client two), and tenant B's due in 3 days
  v := pg_temp.ra_do(pg_temp.ra('mgr'), pg_temp.ra_save(null, c2, pg_temp.ra_hazards()));
  if pg_temp.ra_uuid(v) then a3 := v::uuid; end if;
  perform pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L, %L)::text', a3, v_today + 14));
  v := pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_save_draft(null, %L, %L, %L, null, 12, null, null, %L)::text',
                                               c2, 'Community outings', 'community_access', pg_temp.ra_hazards()));
  if pg_temp.ra_uuid(v) then a4 := v::uuid; end if;
  perform pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L, %L)::text', a4, v_today + 15));
  -- a soft-deleted client's current assessment, due in 5 days
  v := pg_temp.ra_do(pg_temp.ra('mgr'), pg_temp.ra_save(null, pg_temp.ra('c5'), pg_temp.ra_hazards()));
  if pg_temp.ra_uuid(v) then a5 := v::uuid; end if;
  perform pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_approve(%L, %L)::text', a5, v_today + 5));
  update public.clients set deleted_at = now() where id = pg_temp.ra('c5');
  perform pg_temp.ra_expect('W a soft-deleted client gets no new draft',
    pg_temp.ra_try(pg_temp.ra('mgr'), pg_temp.ra_save(null, pg_temp.ra('c5'), pg_temp.ra_hazards())), 'err:42704');
  perform pg_temp.ra_expect('W a soft-deleted client''s assessment is not reviewed',
    pg_temp.ra_try(pg_temp.ra('mgr'), format('select public.risk_assessment_start_review(%L)', a5)), 'err:42704');
  v := pg_temp.ra_do(pg_temp.ra('mgrb'), pg_temp.ra_save(null, cb, pg_temp.ra_hazards()));
  if pg_temp.ra_uuid(v) then ab := v::uuid; end if;
  perform pg_temp.ra_do(pg_temp.ra('mgrb'), format('select public.risk_assessment_approve(%L, %L)::text', ab, v_today + 3));
  perform pg_temp.ra_expect('N fixtures: four current assessments',
    (select count(*)::text from public.client_risk_assessments where id in (a3, a4, a5, ab) and status = 'approved'), '4');

  delete from public.notifications where tenant_id in (t, tb);
  v_cycle := public.run_risk_assessment_review_cycle();
  perform pg_temp.ra_expect('N the run says what it did',
    format('%s/%s/%s', v_cycle->>'due_soon', v_cycle->>'overdue', v_cycle->>'notified'), '2/0/6');
  perform pg_temp.ra_expect('N due within 14 days: the managers and administrator, and the coordinator of client two',
    (select string_agg(p.full_name, ',' order by p.full_name) from public.notifications n join public.profiles p on p.id = n.user_id
      where n.tenant_id = t and n.title = 'Risk assessment review due' and strpos(n.message, 'Personal care and home') > 0), 'adm,apr,coord2,mgr,mgraud');
  perform pg_temp.ra_expect('N the assessment due in 15 days raises nothing',
    (select count(*)::text from public.notifications n where n.tenant_id = t and strpos(n.message, 'Community outings') > 0), '0');
  perform pg_temp.ra_expect('N tenant B''s manager alone is told of tenant B''s',
    (select string_agg(p.full_name, ',') from public.notifications n join public.profiles p on p.id = n.user_id
      where n.title = 'Risk assessment review due' and strpos(n.message, 'Other Client') > 0), 'mgrb');
  perform pg_temp.ra_expect('N a soft-deleted client''s assessment raises nothing',
    (select count(*)::text from public.notifications n where n.tenant_id = t and strpos(n.message, 'Una Client') > 0), '0');
  perform pg_temp.ra_expect('N the manager''s link opens Client Management on the client',
    (select string_agg(n.link, ',') from public.notifications n where n.tenant_id = t and n.user_id = pg_temp.ra('mgr')),
    '/client-management?tab=risk_assessments&client=' || c2);
  perform pg_temp.ra_expect('N the coordinator''s link opens their coordination workspace on the client',
    (select string_agg(n.link, ',') from public.notifications n where n.tenant_id = t and n.user_id = pg_temp.ra('coord2')),
    '/coordination?client=' || c2 || '&tab=risks');

  v_cycle := public.run_risk_assessment_review_cycle();
  perform pg_temp.ra_expect('N run again the same day: nothing new',
    (select count(*)::text from public.notifications where tenant_id in (t, tb)), '6');

  -- the day after a due-day alert (approved late the day before it fell due): the overdue alert comes at once
  set local session_replication_role = replica;
  update public.client_risk_assessments set next_review_due = v_today - 1, last_alerted_on = v_today - 1 where id = a3;
  set local session_replication_role = origin;
  delete from public.notifications where tenant_id in (t, tb);
  v_cycle := public.run_risk_assessment_review_cycle();
  perform pg_temp.ra_expect('N overdue the day after a due-day alert: the five are told',
    (select count(*)::text from public.notifications where tenant_id = t and title = 'Risk assessment review overdue'), '5');

  -- time passes: the review is ten days overdue, last alerted when it fell due within 14 days (written past the guard)
  set local session_replication_role = replica;
  update public.client_risk_assessments set next_review_due = v_today - 10, last_alerted_on = v_today - 24 where id = a3;
  set local session_replication_role = origin;
  delete from public.notifications where tenant_id in (t, tb);
  v_cycle := public.run_risk_assessment_review_cycle();
  perform pg_temp.ra_expect('N overdue: the five are told',
    (select count(*)::text from public.notifications where tenant_id = t and title = 'Risk assessment review overdue'), '5');
  v_cycle := public.run_risk_assessment_review_cycle();
  perform pg_temp.ra_expect('N overdue, run again: nothing new',
    (select count(*)::text from public.notifications where tenant_id = t and title = 'Risk assessment review overdue'), '5');
  set local session_replication_role = replica;
  update public.client_risk_assessments set last_alerted_on = v_today - 6 where id = a3;
  set local session_replication_role = origin;
  v_cycle := public.run_risk_assessment_review_cycle();
  perform pg_temp.ra_expect('N overdue, six days after the last alert: nothing new',
    (select count(*)::text from public.notifications where tenant_id = t and title = 'Risk assessment review overdue'), '5');
  set local session_replication_role = replica;
  update public.client_risk_assessments set last_alerted_on = v_today - 7 where id = a3;
  set local session_replication_role = origin;
  v_cycle := public.run_risk_assessment_review_cycle();
  perform pg_temp.ra_expect('N overdue, a week after the last alert: told again',
    (select count(*)::text from public.notifications where tenant_id = t and title = 'Risk assessment review overdue'), '10');

  -- archived: no alert
  perform pg_temp.ra_do(pg_temp.ra('mgr'), format('select public.risk_assessment_archive(%L, %L)::text', a3, 'No longer applies'));
  set local session_replication_role = replica;
  update public.client_risk_assessments set last_alerted_on = null where id = a3;
  set local session_replication_role = origin;
  delete from public.notifications where tenant_id = t;
  v_cycle := public.run_risk_assessment_review_cycle();
  perform pg_temp.ra_expect('N an archived assessment raises nothing',
    (select count(*)::text from public.notifications where tenant_id = t), '0');
end $$;

-- ---- G --------------------------------------------------------------------------------------------------------
do $$
declare t text; v_cmd text; f text; v_bad text;
begin
  foreach t in array array['client_risk_assessments', 'client_risk_hazards'] loop
    perform pg_temp.ra_expect('G ' || t || ' has RLS', (select c.relrowsecurity::text from pg_class c where c.oid = ('public.' || t)::regclass), 'true');
    perform pg_temp.ra_expect('G ' || t || ' carries the auditor write block',
      (select count(*)::text from pg_trigger g where g.tgrelid = ('public.' || t)::regclass and g.tgname = 'trg_auditor_read_only'), '1');
    perform pg_temp.ra_expect('G authenticated reads ' || t, has_table_privilege('authenticated', 'public.' || t, 'select')::text, 'true');
    perform pg_temp.ra_expect('G anon reads ' || t, has_table_privilege('anon', 'public.' || t, 'select')::text, 'false');
    foreach v_cmd in array array['insert', 'update', 'delete', 'truncate'] loop
      perform pg_temp.ra_expect(format('G authenticated may %s %s', v_cmd, t),
        (has_table_privilege('authenticated', 'public.' || t, v_cmd) or has_table_privilege('anon', 'public.' || t, v_cmd))::text, 'false');
    end loop;
    perform pg_temp.ra_expect('G service_role may truncate ' || t, has_table_privilege('service_role', 'public.' || t, 'truncate')::text, 'false');
  end loop;
  foreach f in array array['public.risk_assessment_save_draft(uuid, uuid, text, text, text, integer, date, text, jsonb)',
                           'public.risk_assessment_start_review(uuid, text, text)', 'public.risk_assessment_approve(uuid, date)',
                           'public.risk_assessment_discard_draft(uuid)', 'public.risk_assessment_archive(uuid, text)'] loop
    perform pg_temp.ra_expect('G anon executes ' || f, has_function_privilege('anon', f, 'execute')::text, 'false');
    perform pg_temp.ra_expect('G authenticated executes ' || f, has_function_privilege('authenticated', f, 'execute')::text, 'true');
  end loop;
  foreach f in array array['public.run_risk_assessment_review_cycle()', 'public._risk_assessment_client_gate(uuid, boolean)',
                           'public._risk_assessment_today(uuid)', 'public.tg_client_risk_assessment_guard()',
                           'public.tg_client_risk_hazard_guard()', 'public._risk_assessment_load(uuid, boolean)',
                           'public.tg_client_risk_no_truncate()'] loop
    perform pg_temp.ra_expect('G a client role executes ' || f,
      (has_function_privilege('anon', f, 'execute') or has_function_privilege('authenticated', f, 'execute'))::text, 'false');
  end loop;
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prosecdef
     and (p.proname like 'risk_assessment%' or p.proname like '_risk_assessment%' or p.proname = 'run_risk_assessment_review_cycle')
     and not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%');
  perform pg_temp.ra_expect('G every definer function pins its search_path', coalesce(v_bad, '-'), '-');
  perform pg_temp.ra_expect('G the people columns are plain ids, not foreign keys',
    (select count(*)::text from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = any(c.conkey)
      where c.conrelid = 'public.client_risk_assessments'::regclass and c.contype = 'f'
        and a.attname in ('created_by', 'approved_by', 'archived_by')), '0');
  perform pg_temp.ra_expect('G the review cron is scheduled',
    (select count(*)::text from cron.job where jobname = 'risk-assessment-reviews'
        and command like '%run_risk_assessment_review_cycle()%' and schedule = '50 20 * * *'), '1');
  perform pg_temp.ra_expect('G the matrix', (select string_agg(public.risk_rating(s), ',' order by s) from unnest(array[1, 4, 5, 9, 10, 16, 20, 25]) s),
    'low,low,medium,medium,high,high,extreme,extreme');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from ra_res;
  for r in select msg from ra_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 230 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[client_risk_assessments_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'client risk assessments regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'client risk assessments regression PASS (% probes: S, R, A, D, T, V, W, E, X, N, G)', v_n;
end $$;

rollback;
