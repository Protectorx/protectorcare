-- 20261224152600_worker_risk_assessments: a rostered worker sees the client's current risk assessments. On the phone,
-- worker_mobile_get_client_risks returns, for a shift of the session's worker, the client's current approved versions with
-- their hazards and controls, never a draft, superseded or archived one; on the web the worker portal reads them
-- through client_risk_assessments_read. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   P  the phone: the shift's client's current approved assessments, the worst rated first, hazards in their order,
--      with the fields a worker needs; another client's and another organisation's are not mixed in; an empty list
--      for a client with none; refused: a bad or revoked session, another worker's shift, another organisation's
--      worker, a session naming another organisation, a cancelled shift, one over 30 days old, a soft-deleted
--      client's shift, no shift
--   W  the web: the rostered worker reads the current versions and their hazards and nothing else; a worker not
--      rostered reads none
--   G  the function is a definer with a pinned search_path, callable by anon (on the allowlist), no public grant

begin;

create temp table qr_fail (msg text) on commit drop;
create temp table qr_res (probe text) on commit drop;
create temp table qr_ids (k text primary key, v uuid) on commit drop;
create temp table qr_tok (k text primary key, v text) on commit drop;
grant insert, select, update on qr_fail, qr_res, qr_ids, qr_tok to authenticated, anon;

create function pg_temp.qr(k text) returns uuid language sql stable as $f$ select v from qr_ids where qr_ids.k = $1 $f$;
create function pg_temp.qr_t(k text) returns text language sql stable as $f$ select v from qr_tok where qr_tok.k = $1 $f$;

-- run `p_sql` (one value) as `p_uid` (null: anon) and keep its effect: the value as text, or 'err:<sqlstate>'
create function pg_temp.qr_do(p_uid uuid, p_sql text) returns text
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
create function pg_temp.qr_try(p_uid uuid, p_sql text) returns text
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
    raise exception using errcode = 'P0001', message = 'qr_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'qr_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- run `p_sql` as `p_uid` (null: anon) and undo it: the refusal's message, or 'no error'
create function pg_temp.qr_msg(p_uid uuid, p_sql text) returns text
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
    raise exception using errcode = 'P0001', message = 'qr_undo';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := case when v_msg = 'qr_undo' then 'no error' else v_msg end;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, '<null>');
end $f$;

-- run `p_sql` as the owner (triggers on, past RLS) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.qr_owner(p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'qr_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'qr_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.qr_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into qr_res values (p_label);
  if p_got is distinct from p_expected then
    insert into qr_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[worker_risk_assessments_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

create function pg_temp.qr_hazards() returns jsonb language sql immutable as $f$
  select '[{"hazard": "Falls getting out of the shower", "category": "falls", "at_risk": ["client"],
            "likelihood": 4, "consequence": 4, "controls": "Shower chair, rail, non-slip mat; worker stands by",
            "residual_likelihood": 2, "residual_consequence": 3, "responsible": "Support worker"},
           {"hazard": "Aggression when routines change", "category": "behaviour", "at_risk": ["worker", "client"],
            "likelihood": 4, "consequence": 5, "controls": "Follow the behaviour support plan",
            "residual_likelihood": 4, "residual_consequence": 4},
           {"hazard": "Burns from hot water", "category": "medical", "at_risk": ["client"],
            "likelihood": 2, "consequence": 4, "controls": "Check the water temperature first",
            "residual_likelihood": 1, "residual_consequence": 3}]'::jsonb
$f$;
create function pg_temp.qr_low_hazards() returns jsonb language sql immutable as $f$
  select '[{"hazard": "Trip on the garden path", "category": "falls", "at_risk": ["client", "worker"],
            "likelihood": 2, "consequence": 2, "controls": "Walk with the client on the path", "residual_likelihood": 1,
            "residual_consequence": 2}]'::jsonb
$f$;
create function pg_temp.qr_save(p_client uuid, p_title text) returns text language sql stable as $f$
  select format('select public.risk_assessment_save_draft(null, %L, %L, %L, %L, 12, null, null, %L)::text',
                p_client, p_title, 'general', 'Showering and home routines',
                case when p_title like 'Community%' then pg_temp.qr_low_hazards() else pg_temp.qr_hazards() end)
$f$;
create function pg_temp.qr_get(p_tok text, p_shift uuid) returns text language sql stable as $f$
  select format('select public.worker_mobile_get_client_risks(%L, %L)::text', p_tok, p_shift)
$f$;

-- fixtures, written as the owner with triggers off
do $$
declare t uuid := gen_random_uuid(); tb uuid := gen_random_uuid(); k text; v_today date;
begin
  set local session_replication_role = replica;
  insert into qr_ids values ('t', t), ('tb', tb);
  foreach k in array array['c1', 'c2', 'c3', 'c5', 'cb', 'e1', 'e2', 'eb', 's1', 's1c', 's1_c2', 's1_c3', 's1_c5', 's1old', 's2', 'sb'] loop
    insert into qr_ids values (k, gen_random_uuid());
  end loop;
  insert into public.tenants (id, name, slug) values
    (t, 'QR Care', 'qr-' || substr(md5(random()::text), 1, 10)), (tb, 'QR Other', 'qs-' || substr(md5(random()::text), 1, 10));
  v_today := (now() at time zone coalesce(public.tenant_tz(t), 'Australia/Sydney'))::date;
  foreach k in array array['mgr', 'w1', 'w2', 'wb'] loop
    insert into qr_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.qr(k), 'authenticated', 'authenticated', k || '-' || pg_temp.qr(k) || '@qr.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.qr(k), case when k = 'wb' then tb else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.qr('mgr'), 'manager'), (pg_temp.qr('w1'), 'employee'), (pg_temp.qr('w2'), 'employee'), (pg_temp.qr('wb'), 'employee');
  insert into public.clients (id, tenant_id, name) values
    (pg_temp.qr('c1'), t, 'Casey Client'), (pg_temp.qr('c2'), t, 'Dana Client'), (pg_temp.qr('c3'), t, 'Eli Client'),
    (pg_temp.qr('c5'), t, 'Gone Client'), (pg_temp.qr('cb'), tb, 'Other Client');
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values
    (pg_temp.qr('e1'), t, 'Wendy Worker', pg_temp.qr('w1'), true), (pg_temp.qr('e2'), t, 'Will Worker', pg_temp.qr('w2'), true),
    (pg_temp.qr('eb'), tb, 'Worker B', pg_temp.qr('wb'), true);
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status) values
    (pg_temp.qr('s1'), t, pg_temp.qr('c1'), pg_temp.qr('e1'), v_today, '09:00', '11:00', 'scheduled'),
    (pg_temp.qr('s1c'), t, pg_temp.qr('c1'), pg_temp.qr('e1'), v_today, '13:00', '14:00', 'cancelled'),
    (pg_temp.qr('s1_c2'), t, pg_temp.qr('c2'), pg_temp.qr('e1'), v_today + 2, '09:00', '11:00', 'scheduled'),
    (pg_temp.qr('s1_c3'), t, pg_temp.qr('c3'), pg_temp.qr('e1'), v_today + 3, '09:00', '11:00', 'completed'),
    (pg_temp.qr('s1_c5'), t, pg_temp.qr('c5'), pg_temp.qr('e1'), v_today + 4, '09:00', '11:00', 'scheduled'),
    (pg_temp.qr('s1old'), t, pg_temp.qr('c1'), pg_temp.qr('e1'), v_today - 40, '09:00', '11:00', 'completed'),
    (pg_temp.qr('s2'), t, pg_temp.qr('c2'), pg_temp.qr('e2'), v_today, '09:00', '11:00', 'scheduled'),
    (pg_temp.qr('sb'), tb, pg_temp.qr('cb'), pg_temp.qr('eb'), v_today, '09:00', '11:00', 'scheduled');
  foreach k in array array['w1', 'w2', 'wb', 'w1revoked', 'w1_tb'] loop insert into qr_tok values (k, 'qr-' || k || '-' || md5(random()::text)); end loop;
  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, expires_at, revoked_at) values
    (t, pg_temp.qr('e1'), encode(sha256(convert_to(pg_temp.qr_t('w1'), 'UTF8')), 'hex'), now() + interval '1 day', null),
    (t, pg_temp.qr('e2'), encode(sha256(convert_to(pg_temp.qr_t('w2'), 'UTF8')), 'hex'), now() + interval '1 day', null),
    (tb, pg_temp.qr('eb'), encode(sha256(convert_to(pg_temp.qr_t('wb'), 'UTF8')), 'hex'), now() + interval '1 day', null),
    (t, pg_temp.qr('e1'), encode(sha256(convert_to(pg_temp.qr_t('w1revoked'), 'UTF8')), 'hex'), now() + interval '1 day', now()),
    -- a session of worker one's employee record that names tenant B (inconsistent data): the organisation check refuses it
    (tb, pg_temp.qr('e1'), encode(sha256(convert_to(pg_temp.qr_t('w1_tb'), 'UTF8')), 'hex'), now() + interval '1 day', null);
  set local session_replication_role = origin;
  update public.clients set deleted_at = now() where id = pg_temp.qr('c5');
end $$;

-- the assessments, made the way staff make them
do $$
declare c1 uuid := pg_temp.qr('c1'); c2 uuid := pg_temp.qr('c2'); mgr uuid := pg_temp.qr('mgr'); v text; k text;
begin
  -- client one: "Home" and "Kitchen" approved (both high), "Home" with a review open (a draft v2); "Community" approved then reviewed and approved again
  -- (v1 superseded, v2 current); "Transport" approved then archived; "Mealtime" a draft only
  foreach k in array array['Home', 'Kitchen', 'Community', 'Transport', 'Mealtime'] loop
    v := pg_temp.qr_do(mgr, pg_temp.qr_save(c1, k));
    insert into qr_ids values ('a_' || k, v::uuid);
    if k <> 'Mealtime' then perform pg_temp.qr_do(mgr, format('select public.risk_assessment_approve(%L)::text', v)); end if;
  end loop;
  v := pg_temp.qr_do(mgr, format('select public.risk_assessment_start_review(%L)::text', pg_temp.qr('a_Home')));
  insert into qr_ids values ('a_Home_v2', v::uuid);
  v := pg_temp.qr_do(mgr, format('select public.risk_assessment_start_review(%L)::text', pg_temp.qr('a_Community')));
  insert into qr_ids values ('a_Community_v2', v::uuid);
  perform pg_temp.qr_do(mgr, format('select public.risk_assessment_approve(%L)::text', v));
  perform pg_temp.qr_do(mgr, format('select public.risk_assessment_archive(%L, %L)::text', pg_temp.qr('a_Transport'), 'No longer driving'));
  -- client two: one approved
  v := pg_temp.qr_do(mgr, pg_temp.qr_save(c2, 'Dana home'));
  insert into qr_ids values ('a_Dana', v::uuid);
  perform pg_temp.qr_do(mgr, format('select public.risk_assessment_approve(%L)::text', v));
  -- past the guards: Home's hazards put in an order that is neither how they were added (Falls, Aggression, Burns) nor
  -- alphabetical (Aggression, Burns, Falls), so only the position gives Burns, Falls, Aggression; and a
  -- current version of client one recorded under tenant B (inconsistent data the organisation check must drop)
  set local session_replication_role = replica;
  update public.client_risk_hazards
     set position = case when hazard like 'Burns%' then 0 when hazard like 'Falls%' then 1 else 2 end,
         -- ids that sort against the positions, so neither the insertion nor the id gives the position order
         id = case when hazard like 'Burns%' then 'ffffffff-0000-4000-8000-000000000003'::uuid
                   when hazard like 'Falls%' then 'ffffffff-0000-4000-8000-000000000002'::uuid
                   else 'ffffffff-0000-4000-8000-000000000001'::uuid end
   where assessment_id = pg_temp.qr('a_Home');
  -- approval times that put recency against the rating (Community, low, the latest) and, between the two high ones,
  -- against their ids (the one with the larger id approved later, so ordering by id instead would swap them)
  update public.client_risk_assessments set approved_at = now() - interval '2 hours'
   where id = least(pg_temp.qr('a_Home'), pg_temp.qr('a_Kitchen'));
  update public.client_risk_assessments set approved_at = now() - interval '1 hour'
   where id = greatest(pg_temp.qr('a_Home'), pg_temp.qr('a_Kitchen'));
  update public.client_risk_assessments set approved_at = now() + interval '1 minute' where id = pg_temp.qr('a_Community_v2');
  insert into qr_ids values ('a_foreign', gen_random_uuid());
  insert into public.client_risk_assessments (id, tenant_id, client_id, series_id, version, title, assessment_type, status,
         review_reason, summary, review_interval_months, assessed_on, overall_rating, next_review_due, created_by, approved_by, approved_at)
  select pg_temp.qr('a_foreign'), pg_temp.qr('tb'), client_id, pg_temp.qr('a_foreign'), 1, 'Foreign', assessment_type, 'approved',
         review_reason, summary, review_interval_months, assessed_on, 'extreme', next_review_due, created_by, approved_by, approved_at
    from public.client_risk_assessments where id = pg_temp.qr('a_Home');
  set local session_replication_role = origin;
end $$;

do $$
declare
  s1 uuid := pg_temp.qr('s1'); tok1 text := pg_temp.qr_t('w1'); v text; j jsonb;
begin
  perform pg_temp.qr_expect('F the fixtures: client one holds two current, one draft review, one superseded, one archived, one draft, one under tenant B',
    (select string_agg(title || ':' || version || ':' || status, ',' order by title, version) from public.client_risk_assessments where client_id = pg_temp.qr('c1')),
    'Community:1:superseded,Community:2:approved,Foreign:1:approved,Home:1:approved,Home:2:draft,Kitchen:1:approved,Mealtime:1:draft,Transport:1:archived');
  -- ---- P: the phone ----
  v := pg_temp.qr_do(null, pg_temp.qr_get(tok1, s1));
  j := case when v like '[%' then v::jsonb end;
  perform pg_temp.qr_expect('P the rostered worker gets the current assessments of the shift''s client, the worst rated first, then the latest approved',
    (select string_agg(x->>'title' || ':' || (x->>'overall_rating'), ',' order by n) from jsonb_array_elements(j) with ordinality as e(x, n)),
    case when pg_temp.qr('a_Kitchen') > pg_temp.qr('a_Home') then 'Kitchen:high,Home:high,Community:low' else 'Home:high,Kitchen:high,Community:low' end);
  perform pg_temp.qr_expect('P a version recorded under another organisation is not returned',
    (select count(*)::text from jsonb_array_elements(j) x where x->>'title' = 'Foreign'), '0');
  perform pg_temp.qr_expect('P ... the current versions (Community''s second, Home''s first), not the draft review',
    (select string_agg(x->>'id', ',' order by x->>'title') from jsonb_array_elements(j) x where x->>'title' in ('Community', 'Home')),
    pg_temp.qr('a_Community_v2') || ',' || pg_temp.qr('a_Home'));
  perform pg_temp.qr_expect('P no draft, superseded or archived version is returned',
    (select count(*)::text from jsonb_array_elements(j) x where (x->>'id')::uuid in (pg_temp.qr('a_Home_v2'), pg_temp.qr('a_Community'), pg_temp.qr('a_Transport'), pg_temp.qr('a_Mealtime'))), '0');
  perform pg_temp.qr_expect('P each carries its rating, review date and hazards in order, with controls and who is at risk',
    (select format('%s/%s/%s/%s/%s', x->>'overall_rating', (x->>'next_review_due') is not null, jsonb_array_length(x->'hazards'),
                   x->'hazards'->0->>'hazard', x->'hazards'->2->>'controls')
       from jsonb_array_elements(j) x where x->>'title' = 'Home'),
    'high/t/3/Burns from hot water/Follow the behaviour support plan');
  perform pg_temp.qr_expect('P the hazards come in their set order',
    (select string_agg(split_part(h->>'hazard', ' ', 1), ',' order by n) from jsonb_array_elements(j) x, jsonb_array_elements(x->'hazards') with ordinality as e(h, n)
      where x->>'title' = 'Home'), 'Burns,Falls,Aggression');
  perform pg_temp.qr_expect('P a hazard''s fields are what the worker needs, nothing more',
    (select string_agg(k, ',' order by k) from jsonb_object_keys((select x->'hazards'->0 from jsonb_array_elements(j) x where x->>'title' = 'Home')) k),
    'at_risk,category,controls,hazard,residual_rating,responsible');
  perform pg_temp.qr_expect('P an assessment''s fields',
    (select string_agg(k, ',' order by k) from jsonb_object_keys((select x from jsonb_array_elements(j) x where x->>'title' = 'Home')) k),
    'assessed_on,assessment_type,hazards,id,next_review_due,overall_rating,summary,title');
  perform pg_temp.qr_expect('P another client''s assessments are not mixed in',
    (select count(*)::text from jsonb_array_elements(j) x where x->>'title' = 'Dana home'), '0');
  perform pg_temp.qr_expect('P a shift on another client gets that client''s',
    (select string_agg(x->>'title', ',') from jsonb_array_elements(case when pg_temp.qr_do(null, pg_temp.qr_get(tok1, pg_temp.qr('s1_c2'))) like '[%'
       then pg_temp.qr_do(null, pg_temp.qr_get(tok1, pg_temp.qr('s1_c2')))::jsonb end) x), 'Dana home');
  perform pg_temp.qr_expect('P a shift over 30 days old is refused',
    pg_temp.qr_msg(null, pg_temp.qr_get(tok1, pg_temp.qr('s1old'))), 'Shift not found for this worker');
  perform pg_temp.qr_expect('P the same worker''s employee record under another organisation''s session',
    pg_temp.qr_msg(null, pg_temp.qr_get(pg_temp.qr_t('w1_tb'), s1)), 'Shift not found for this worker');
  perform pg_temp.qr_expect('P a completed shift, of a client with none: an empty list', pg_temp.qr_do(null, pg_temp.qr_get(tok1, pg_temp.qr('s1_c3'))), '[]');
  -- refusals
  perform pg_temp.qr_expect('P a bad session', pg_temp.qr_msg(null, pg_temp.qr_get('not-a-token', s1)), 'Invalid or expired session');
  perform pg_temp.qr_expect('P a revoked session', pg_temp.qr_msg(null, pg_temp.qr_get(pg_temp.qr_t('w1revoked'), s1)), 'Invalid or expired session');
  perform pg_temp.qr_expect('P another worker''s shift', pg_temp.qr_msg(null, pg_temp.qr_get(pg_temp.qr_t('w2'), s1)), 'Shift not found for this worker');
  perform pg_temp.qr_expect('P tenant B''s worker on tenant A''s shift', pg_temp.qr_msg(null, pg_temp.qr_get(pg_temp.qr_t('wb'), s1)), 'Shift not found for this worker');
  perform pg_temp.qr_expect('P a cancelled shift', pg_temp.qr_msg(null, pg_temp.qr_get(tok1, pg_temp.qr('s1c'))), 'Shift not found for this worker');
  perform pg_temp.qr_expect('P a soft-deleted client''s shift', pg_temp.qr_msg(null, pg_temp.qr_get(tok1, pg_temp.qr('s1_c5'))), 'Shift not found for this worker');
  perform pg_temp.qr_expect('P a shift that does not exist', pg_temp.qr_msg(null, pg_temp.qr_get(tok1, gen_random_uuid())), 'Shift not found for this worker');
  -- ---- W: the web worker portal reads them directly (the existing read policy) ----
  perform pg_temp.qr_expect('W the rostered worker reads client one''s current versions only',
    pg_temp.qr_do(pg_temp.qr('w1'), format('select string_agg(title || '':'' || version, '','' order by title) from public.client_risk_assessments where client_id = %L and status = ''approved''', pg_temp.qr('c1'))),
    'Community:2,Home:1,Kitchen:1');
  perform pg_temp.qr_expect('W ... and nothing else of client one',
    pg_temp.qr_do(pg_temp.qr('w1'), format('select count(*)::text from public.client_risk_assessments where client_id = %L and status <> ''approved''', pg_temp.qr('c1'))), '0');
  perform pg_temp.qr_expect('W ... and their hazards',
    pg_temp.qr_do(pg_temp.qr('w1'), format('select count(*)::text from public.client_risk_hazards where assessment_id = %L', pg_temp.qr('a_Home'))), '3');
  perform pg_temp.qr_expect('W a worker not rostered to client one reads none',
    pg_temp.qr_do(pg_temp.qr('w2'), format('select count(*)::text from public.client_risk_assessments where client_id = %L', pg_temp.qr('c1'))), '0');
  -- ---- G ----
  perform pg_temp.qr_expect('G the phone function is a definer function with a pinned search_path',
    (select (p.prosecdef and exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))::text
       from pg_proc p where p.oid = 'public.worker_mobile_get_client_risks(text, uuid)'::regprocedure), 'true');
  perform pg_temp.qr_expect('G anon may call it (the phone has no login)',
    has_function_privilege('anon', 'public.worker_mobile_get_client_risks(text, uuid)', 'execute')::text, 'true');
  perform pg_temp.qr_expect('G public has no grant of its own',
    (select count(*)::text from aclexplode((select coalesce(proacl, acldefault('f', proowner)) from pg_proc where oid = 'public.worker_mobile_get_client_risks(text, uuid)'::regprocedure)) a where a.grantee = 0), '0');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from qr_res;
  for r in select msg from qr_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 25 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[worker_risk_assessments_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'worker risk assessments regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'worker risk assessments regression PASS (% probes: F, P, W, G)', v_n;
end $$;

rollback;
