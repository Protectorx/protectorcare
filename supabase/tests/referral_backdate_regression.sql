-- Q77: a late referral cannot be made "on time" afterwards by recording a contact backdated to its arrival
-- (20261227151800_referral-backdate-flag). Runs in CI against a database built from migrations; everything is
-- rolled back.
--
-- One organisation, one manager. Referral A arrived 10 days ago (its due day long past); referral B arrived today.
-- Pins:
--   S1 the bug: A's first contact recorded late makes it overdue; a contact then recorded but dated on A's arrival
--      day is logged (flagged backdated) yet leaves first_contact_at and responded_on untouched — the report still
--      counts A as contacted late
--   S2 no regression: while B is not overdue, an earlier correction within the grace still replaces the first
--      contact, and nothing is flagged backdated
--   S3 the report: backdated_events counts the flagged contact, backdated_first_contacts stays 0, the buckets are
--      A late and B on time
--   S4 the bounds: a contact in the future or before the referral arrived is still refused
--   S5 a referral that went overdue with no contact at all cannot be made on time by one backdated contact;
--      its genuine first contact recorded on its own day still answers it as late

\set ON_ERROR_STOP on
begin;

create temp table rb_fail (msg text) on commit drop;
create temp table rb_res (probe text) on commit drop;
create temp table rb_ids (k text primary key, v uuid) on commit drop;
grant select on rb_ids to authenticated;

create function pg_temp.rb(k text) returns uuid language sql stable as $f$ select v from rb_ids where rb_ids.k = $1 $f$;

-- run one statement as the user; 'ok' or 'err:<sqlstate>'
create function pg_temp.rb_try(p_user text, p_sql text) returns text
language plpgsql as $f$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.rb('u_' || p_user), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    perform set_config('role', 'postgres', true);
    perform set_config('request.jwt.claims', '', true);
    return 'ok';
  exception when others then
    perform set_config('role', 'postgres', true);
    perform set_config('request.jwt.claims', '', true);
    return 'err:' || sqlstate;
  end;
end $f$;

-- a scalar query as the user; the value as text, or 'error: ...'
create function pg_temp.rb_seen(p_user text, p_sql text) returns text
language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.rb('u_' || p_user), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into v;
  exception when others then
    v := 'error: ' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $f$;

-- fixtures: the organisation, the manager, referral A arrived 10 days ago (due day long past), referral B today
do $$
declare t uuid; v_id uuid;
begin
  insert into rb_ids values ('t', gen_random_uuid()), ('u_mgr', gen_random_uuid());
  insert into public.tenants (id, name, slug, timezone) values (pg_temp.rb('t'), 'RB Care', 'rb-' || substr(md5(random()::text), 1, 10), 'Australia/Sydney');
  insert into auth.users (id, aud, role, email, created_at, updated_at)
  values (pg_temp.rb('u_mgr'), 'authenticated', 'authenticated', 'rb-mgr-' || substr(md5(random()::text), 1, 8) || '@rb.test', now(), now());
  insert into public.profiles (id, tenant_id, full_name) values (pg_temp.rb('u_mgr'), pg_temp.rb('t'), 'RB Manager')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (pg_temp.rb('u_mgr'), 'manager');

  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.rb('u_mgr'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_id := public.referral_save(null, jsonb_build_object('source', 'self', 'person_name', 'Ray Referral', 'notes', 'RB QA'));
  perform set_config('role', 'postgres', true);
  insert into rb_ids values ('A', v_id);
  perform set_config('role', 'authenticated', true);
  v_id := public.referral_save(null, jsonb_build_object('source', 'self', 'person_name', 'Rita Referral', 'notes', 'RB QA'));
  perform set_config('role', 'postgres', true);
  insert into rb_ids values ('B', v_id);
  perform set_config('request.jwt.claims', '', true);
  -- backdate A ten days, with a due day five calendar days after it (long past); triggers off, the arrival guard
  -- refuses a live write
  set local session_replication_role = replica;
  update public.client_referrals
     set received_at = now() - interval '10 days',
         received_on = public._referral_local_day(pg_temp.rb('t'), now() - interval '10 days'),
         due_on = public._referral_local_day(pg_temp.rb('t'), now() - interval '10 days') + 5
   where id = pg_temp.rb('A');
  -- B arrived three hours ago (same day, or just before midnight at worst), so its due day is still days away and
  -- contacts an hour or two old are legitimately after it
  update public.client_referrals
     set received_at = now() - interval '3 hours',
         received_on = public._referral_local_day(pg_temp.rb('t'), now() - interval '3 hours'),
         due_on = public._referral_local_day(pg_temp.rb('t'), now() - interval '3 hours') + 5
   where id = pg_temp.rb('B');
  set local session_replication_role = origin;
end $$;

-- S1: the late referral stays late when a backdated contact is recorded on it
do $$
declare v_first timestamptz; v_resp date; v_n int; v_flag bool; v_kind bool;
begin
  insert into rb_res values ('S1 late contact');
  if pg_temp.rb_try('mgr', format($q$select public.referral_record_contact(%L, null, 'phone', 'QA called after the due day')$q$, pg_temp.rb('A'))) is distinct from 'ok' then
    insert into rb_fail values ('[S1 the late first contact was not accepted]');
  end if;
  select first_contact_at, responded_on into v_first, v_resp from public.client_referrals where id = pg_temp.rb('A');
  if v_resp is null or v_resp <= (select due_on from public.client_referrals where id = pg_temp.rb('A')) then
    insert into rb_fail values ('[S1 the late first contact did not make the referral overdue]');
  end if;

  insert into rb_res values ('S1 backdated contact');
  if pg_temp.rb_try('mgr', format($q$select public.referral_record_contact(%L, %L, 'phone', 'QA backdated call to the arrival day')$q$,
                                  pg_temp.rb('A'), (select received_at + interval '1 minute' from public.client_referrals where id = pg_temp.rb('A')))) is distinct from 'ok' then
    insert into rb_fail values ('[S1 the backdated contact was refused instead of logged]');
  end if;
  -- the answer must not have moved back
  if exists (select 1 from public.client_referrals where id = pg_temp.rb('A')
             and (first_contact_at is distinct from v_first or responded_on is distinct from v_resp)) then
    insert into rb_fail values ('[S1 the backdated contact moved the first contact or responded_on back]');
  end if;
  -- but the history shows what was typed, flagged
  select count(*), bool_or(e.backdated), bool_or(e.kind = 'contact') into v_n, v_flag, v_kind
    from public.client_referral_events e where e.referral_id = pg_temp.rb('A') and e.note = 'QA backdated call to the arrival day';
  insert into rb_res values ('S1 flag');
  if v_n is distinct from 1 or coalesce(v_flag, true) is distinct from true or coalesce(v_kind, false) is distinct from true then
    insert into rb_fail values (coalesce(format('[S1 the backdated contact in history: %s rows, flagged %s, kind %s]',
                                                coalesce(v_n, 0), coalesce(v_flag::text, 'NULL'), coalesce(v_kind::text, 'NULL')),
                                         '[referral_backdate_regression.sql: the S1 history message had a NULL part]'));
  end if;
end $$;

-- S2: an on-time referral still takes an earlier correction within the grace
do $$
declare v_first timestamptz; v_earlier timestamptz; v_flag text;
begin
  insert into rb_res values ('S2 first contact');
  if pg_temp.rb_try('mgr', format($q$select public.referral_record_contact(%L, %L, 'phone', 'QA first call')$q$,
                                  pg_temp.rb('B'), now() - interval '1 hour')) is distinct from 'ok' then
    insert into rb_fail values ('[S2 the first contact on B was not accepted]');
  end if;
  select first_contact_at into v_first from public.client_referrals where id = pg_temp.rb('B');
  v_earlier := now() - interval '2 hours';
  insert into rb_res values ('S2 earlier correction');
  if pg_temp.rb_try('mgr', format($q$select public.referral_record_contact(%L, %L, 'phone', 'QA earlier call')$q$,
                                  pg_temp.rb('B'), v_earlier)) is distinct from 'ok' then
    insert into rb_fail values ('[S2 the earlier correction on B was not accepted]');
  end if;
  select case when exists (select 1 from public.client_referrals where id = pg_temp.rb('B') and first_contact_at = v_earlier)
              then 'moved' else 'not' end
    into v_flag;
  if v_flag is distinct from 'moved' then
    insert into rb_fail values ('[S2 the earlier correction did not replace the first contact while B was on time]');
  end if;
  if exists (select 1 from public.client_referral_events e where e.referral_id = pg_temp.rb('B') and e.backdated) then
    insert into rb_fail values ('[S2 a within-grace correction on B was flagged backdated]');
  end if;
end $$;

-- S3: the report shows the late bucket, the on-time bucket and the backdated counter
do $$
declare v_rep jsonb; v_from date; v_to date;
begin
  v_to := public._referral_local_day(pg_temp.rb('t'), now());
  v_from := v_to - 30;
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.rb('u_mgr'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select public.referral_first_contact_report(v_from, v_to) into v_rep;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  insert into rb_res values ('S3 report');
  if v_rep -> 'totals' ->> 'received' is distinct from '2'
     or v_rep -> 'totals' ->> 'contacted_late' is distinct from '1'
     or v_rep -> 'totals' ->> 'contacted_on_time' is distinct from '1'
     or v_rep ->> 'backdated_events' is distinct from '1'
     or v_rep ->> 'backdated_first_contacts' is distinct from '0' then
    insert into rb_fail values (coalesce(format('[S3 report totals: received %s, late %s, on time %s, backdated %s / first %s]',
        coalesce(v_rep -> 'totals' ->> 'received', 'NULL'), coalesce(v_rep -> 'totals' ->> 'contacted_late', 'NULL'),
        coalesce(v_rep -> 'totals' ->> 'contacted_on_time', 'NULL'), coalesce(v_rep ->> 'backdated_events', 'NULL'),
        coalesce(v_rep ->> 'backdated_first_contacts', 'NULL')),
        '[referral_backdate_regression.sql: the S3 message had a NULL part]'));
  end if;
end $$;

-- S4: the time bounds still refuse
do $$
begin
  insert into rb_res values ('S4 future');
  if pg_temp.rb_try('mgr', format($q$select public.referral_record_contact(%L, %L, 'phone', 'QA call from tomorrow')$q$,
                                  pg_temp.rb('B'), now() + interval '2 hours')) not like 'err:22023%' then
    insert into rb_fail values ('[S4 a contact two hours in the future was not refused 22023]');
  end if;
  insert into rb_res values ('S4 before arrival');
  if pg_temp.rb_try('mgr', format($q$select public.referral_record_contact(%L, %L, 'phone', 'QA call before arrival')$q$,
                                  pg_temp.rb('B'), now() - interval '11 days')) not like 'err:22023%' then
    insert into rb_fail values ('[S4 a contact before B arrived was not refused 22023]');
  end if;
end $$;

-- S5: a referral that went overdue with no contact at all cannot be made on time by one backdated contact,
-- and its genuine first contact, recorded on its own day, still answers it as late
do $$
declare v_id uuid; v_resp date; v_due date; v_n int; v_flag bool; v_kind bool; v_rep jsonb; v_from date; v_to date;
begin
  insert into rb_res values ('S5 fixture');
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.rb('u_mgr'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v_id := public.referral_save(null, jsonb_build_object('source', 'self', 'person_name', 'Una Referral', 'notes', 'RB QA'));
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  -- backdate C ten days with a due day long past, exactly like A; triggers off, as in the fixture
  set local session_replication_role = replica;
  update public.client_referrals
     set received_at = now() - interval '10 days',
         received_on = public._referral_local_day(pg_temp.rb('t'), now() - interval '10 days'),
         due_on = public._referral_local_day(pg_temp.rb('t'), now() - interval '10 days') + 5
   where id = v_id;
  set local session_replication_role = origin;

  insert into rb_res values ('S5 backdated first');
  if pg_temp.rb_try('mgr', format($q$select public.referral_record_contact(%L, %L, 'phone', 'QA backdated first call')$q$,
                                  v_id, now() - interval '10 days' + interval '1 minute')) is distinct from 'ok' then
    insert into rb_fail values ('[S5 the backdated first contact on the never-answered overdue referral was refused instead of logged]');
  end if;
  select responded_on into v_resp from public.client_referrals where id = v_id;
  if v_resp is not null then
    insert into rb_fail values ('[S5 one backdated contact answered the never-answered overdue referral]');
  end if;
  -- but the history shows what was typed, flagged and not a first_contact
  select count(*), bool_or(e.backdated), bool_or(e.kind = 'contact') into v_n, v_flag, v_kind
    from public.client_referral_events e where e.referral_id = v_id and e.note = 'QA backdated first call';
  insert into rb_res values ('S5 flag');
  if v_n is distinct from 1 or coalesce(v_flag, true) is distinct from true or coalesce(v_kind, false) is distinct from true then
    insert into rb_fail values (coalesce(format('[S5 the backdated first contact in history: %s rows, flagged %s, kind-contact %s]',
                                                coalesce(v_n, 0), coalesce(v_flag::text, 'NULL'), coalesce(v_kind::text, 'NULL')),
                                         '[referral_backdate_regression.sql: the S5 history message had a NULL part]'));
  end if;

  insert into rb_res values ('S5 same-day first');
  if pg_temp.rb_try('mgr', format($q$select public.referral_record_contact(%L, null, 'phone', 'QA real first call today')$q$, v_id)) is distinct from 'ok' then
    insert into rb_fail values ('[S5 the genuine first contact on the overdue referral was not accepted]');
  end if;
  select responded_on, due_on into v_resp, v_due from public.client_referrals where id = v_id;
  if v_resp is null then
    insert into rb_fail values ('[S5 the genuine first contact on the overdue referral did not record responded_on]');
  elsif v_resp <= v_due then
    insert into rb_fail values ('[S5 the genuine first contact on the overdue referral was counted on time]');
  end if;

  insert into rb_res values ('S5 report');
  v_to := public._referral_local_day(pg_temp.rb('t'), now());
  v_from := v_to - 30;
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.rb('u_mgr'), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select public.referral_first_contact_report(v_from, v_to) into v_rep;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  if v_rep -> 'totals' ->> 'received' is distinct from '3'
     or v_rep -> 'totals' ->> 'contacted_late' is distinct from '2'
     or v_rep -> 'totals' ->> 'contacted_on_time' is distinct from '1'
     or v_rep ->> 'backdated_events' is distinct from '2'
     or v_rep ->> 'backdated_first_contacts' is distinct from '0' then
    insert into rb_fail values (coalesce(format('[S5 report totals: received %s, late %s, on time %s, backdated %s / first %s]',
        coalesce(v_rep -> 'totals' ->> 'received', 'NULL'), coalesce(v_rep -> 'totals' ->> 'contacted_late', 'NULL'),
        coalesce(v_rep -> 'totals' ->> 'contacted_on_time', 'NULL'), coalesce(v_rep ->> 'backdated_events', 'NULL'),
        coalesce(v_rep ->> 'backdated_first_contacts', 'NULL')),
        '[referral_backdate_regression.sql: the S5 message had a NULL part]'));
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from rb_res;
  for r in select msg from rb_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 13 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)),
                               '[referral_backdate_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'referral backdate regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'referral backdate regression PASS (% probes: S1-S4)', v_n;
end $$;

rollback;
