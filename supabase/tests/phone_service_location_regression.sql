-- The worker's phone follows a shift's service location (Q32, 20261225094200_phone_service_location.sql).
--
-- A shift the office records as happening away from the participant's address (#182: service_postcode /
-- service_locality) is shown on the phone at that place, with no home pin, and check-in does not fence on
-- the home pin there (no geofence violation against a visit at the recorded place). A shift at the
-- participant's address is unchanged: the home address, its pin, and the fence. A worker cannot set the
-- service location to get round the fence. Each check fails if a rule stops holding.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_w uuid := gen_random_uuid(); v_e uuid := gen_random_uuid(); v_c uuid := gen_random_uuid();
  s_home uuid := gen_random_uuid(); s_away uuid := gen_random_uuid(); s_home2 uuid := gen_random_uuid();
  s_away2 uuid := gen_random_uuid(); s_away3 uuid := gen_random_uuid(); s_offer uuid := gen_random_uuid();
  v_tok text; v_today date; v_local timestamp; v_base timestamp; j jsonb; r record; n int; v_txt text;
  fails text := '';
begin
  -- ---- fixtures: a participant with a pin in Parramatta, a worker with a phone session --------------------
  insert into public.tenants (name, slug) values ('PSL', 'psl-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  insert into auth.users (id, aud, role, email, created_at, updated_at)
  values (v_w, 'authenticated', 'authenticated', 'psl-' || v_w || '@psl.test', now(), now());
  insert into public.profiles (id, tenant_id, full_name) values (v_w, v_t, 'PSL Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_w, 'employee') on conflict do nothing;
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values (v_e, v_t, 'PSL Worker', v_w, true);
  insert into public.clients (id, tenant_id, name, address, city, latitude, longitude, geofence_radius_meters)
  values (v_c, v_t, 'Casey Client', '1 Test Street', 'Parramatta', -33.8150, 151.0010, 100);
  -- The five shifts the worker checks in to are today's, around the current time in the organisation's time zone:
  -- check-in stamps now() (SEC7a) and is open from 2 hours before a shift starts to 2 hours after it ends. They run
  -- back to back (20 minutes each, 5 minutes apart, so the worker is never booked twice), starting from an hour ago,
  -- moved later near midnight and earlier late in the evening so that all five stay on today's date. Each window holds
  -- now at any hour: the last starts at most 100 minutes after the first, and the first ends at most 140 minutes before now.
  v_local := now() at time zone public.tenant_tz(v_t);
  v_today := v_local::date;
  v_base := least(greatest(date_trunc('minute', v_local) - interval '60 minutes', v_today::timestamp), v_today + time '21:50');
  set local session_replication_role = replica;
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status,
                                    service_postcode, service_locality, service_location_reason)
  select x.id, v_t, v_c, v_e, v_today, (v_base + x.k * interval '25 minutes')::time,
         (v_base + x.k * interval '25 minutes' + interval '20 minutes')::time, 'scheduled', x.pc, x.loc, x.why
    from (values (0, s_home, null, null, null),
                 (1, s_away, '4825', 'Mount Isa', 'Participant is on a family visit in Mount Isa this week'),
                 (2, s_home2, null, null, null),
                 (3, s_away2, '4825', 'Mount Isa', null),
                 (4, s_away3, '4870', 'Cairns', null)) x(k, id, pc, loc, why);
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status,
                                    service_postcode, service_locality, service_location_reason) values
    (s_offer, v_t, v_c, null, v_today + 1, '09:00', '11:00', 'scheduled', '4825', 'Mount Isa', null);
  -- (the fixture holds: each check-in window holds now, and the shifts do not overlap)
  if exists (select 1 from public.client_shifts s cross join lateral public._shift_bounds(s.id) b
              where s.id in (s_home, s_away, s_home2, s_away2, s_away3)
                and (now() < b.starts_at - interval '2 hours' or now() > b.ends_at + interval '2 hours' or s.shift_date <> v_today))
     or exists (select 1 from public.client_shifts a join public.client_shifts b on a.id < b.id
                 where a.id in (s_home, s_away, s_home2, s_away2, s_away3) and b.id in (s_home, s_away, s_home2, s_away2, s_away3)
                   and a.start_time < b.end_time and b.start_time < a.end_time) then
    raise exception 'phone_service_location_regression.sql: the fixture shifts do not sit around now (local time %)', v_local;
  end if;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at)
  values (v_t, s_offer, v_e, 'pending', now());
  set local session_replication_role = origin;
  select session_token into v_tok from public.worker_mobile_issue_session(v_e, '{}'::jsonb);

  -- ---- T: today's list ------------------------------------------------------------------------------------
  for r in select * from public.worker_mobile_get_today_shifts(v_tok) loop
    if r.id = s_away and (r.service_place is distinct from 'Mount Isa 4825' or r.client_lat is not null or r.client_lng is not null) then
      fails := fails || coalesce(format('[T1 a shift held in Mount Isa: place %s, pin %s,%s] ', r.service_place, r.client_lat, r.client_lng), '[phone_service_location_regression.sql:68 failure (message had a NULL part)]');
    end if;
    if r.id = s_home and (r.service_place is not null or r.client_lat is distinct from -33.8150::double precision
                          or r.client_address is distinct from '1 Test Street, Parramatta') then
      fails := fails || coalesce(format('[T2 a shift at the participant''s address: place %s, pin %s, address %s] ', r.service_place, r.client_lat, r.client_address), '[phone_service_location_regression.sql:72 failure (message had a NULL part)]');
    end if;
  end loop;
  select count(*) into n from public.worker_mobile_get_today_shifts(v_tok);
  if n <> 5 then
    fails := fails || coalesce(format('[T3 today''s list has %s shifts, expected 5] ', n), '[phone_service_location_regression.sql:77 failure (message had a NULL part)]');
  end if;

  -- ---- S: one shift ---------------------------------------------------------------------------------------
  j := public.worker_mobile_get_shift(v_tok, s_away);
  if j->>'service_place' is distinct from 'Mount Isa 4825' or j->'client'->>'lat' is not null or j->'client'->>'lng' is not null
     or j ? 'service_location_reason' or j::text like '%family visit%' then
    fails := fails || coalesce(format('[S1 the Mount Isa shift: %s] ', j - 'tasks' - 'medications' - 'alerts'), '[phone_service_location_regression.sql:84 failure (message had a NULL part)]');
  end if;
  j := public.worker_mobile_get_shift(v_tok, s_home);
  if j ? 'service_place' and j->>'service_place' is not null or (j->'client'->>'lat')::double precision is distinct from -33.8150::double precision then
    fails := fails || coalesce(format('[S2 the home shift: %s] ', j->'client'), '[phone_service_location_regression.sql:88 failure (message had a NULL part)]');
  end if;

  -- ---- C: check-in ----------------------------------------------------------------------------------------
  -- C1: at the recorded place, 1,600 km from the home pin: checked in, no geofence violation, position kept.
  j := public.worker_mobile_check_in(v_tok, s_away, -20.7256, 139.4927);
  if not coalesce((j->>'ok')::boolean, false)
     or exists (select 1 from public.geofence_violations where shift_id = s_away)
     or not exists (select 1 from public.client_attendance where shift_id = s_away and check_in_lat = -20.7256 and check_in_lng = 139.4927) then
    fails := fails || coalesce(format('[C1 check-in at the recorded place: %s] ', j), '[phone_service_location_regression.sql:97 failure (message had a NULL part)]');
  end if;
  -- (closed, so the worker can check in to the next one: one open record per worker, SEC7A2)
  set local session_replication_role = replica;
  update public.client_attendance set check_out = now() where employee_id = v_e and check_out is null;
  set local session_replication_role = origin;
  -- C2: a home shift away from the pin is still fenced: refused, and the violation recorded.
  j := public.worker_mobile_check_in(v_tok, s_home2, -20.7256, 139.4927);
  if coalesce((j->>'ok')::boolean, true) or j->>'reason' is distinct from 'outside_geofence'
     or not exists (select 1 from public.geofence_violations where shift_id = s_home2) then
    fails := fails || coalesce(format('[C2 a home shift checked in 1,600 km from the pin: %s] ', j), '[phone_service_location_regression.sql:107 failure (message had a NULL part)]');
  end if;
  -- (closed if C2 checked in after all, so the next check's result is its own; a no-op when C2 holds)
  set local session_replication_role = replica;
  update public.client_attendance set check_out = now() where employee_id = v_e and check_out is null;
  set local session_replication_role = origin;
  -- C3: and inside the fence it checks in.
  j := public.worker_mobile_check_in(v_tok, s_home, -33.8151, 151.0011);
  if not coalesce((j->>'ok')::boolean, false) then
    fails := fails || coalesce(format('[C3 a home shift checked in at the pin: %s] ', j), '[phone_service_location_regression.sql:116 failure (message had a NULL part)]');
  end if;
  -- (closed, so the worker can check in to the next one: one open record per worker, SEC7A2)
  set local session_replication_role = replica;
  update public.client_attendance set check_out = now() where employee_id = v_e and check_out is null;
  set local session_replication_role = origin;
  -- C4: a home shift still needs the worker's location.
  begin
    perform public.worker_mobile_check_in(v_tok, s_home2, null, null);
    fails := fails || coalesce('[C4 a fenced home shift checked in with no location] ', '[phone_service_location_regression.sql:125 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'location_required' then
      fails := fails || coalesce(format('[C4 a fenced home shift with no location: %s] ', sqlerrm), '[phone_service_location_regression.sql:128 failure (message had a NULL part)]');
    end if;
  end;

  -- (closed if C4 checked in after all; a no-op when it holds)
  set local session_replication_role = replica;
  update public.client_attendance set check_out = now() where employee_id = v_e and check_out is null;
  set local session_replication_role = origin;
  -- C5: a shift held elsewhere still needs the worker's location (it is stored with the check-in).
  begin
    perform public.worker_mobile_check_in(v_tok, s_away2, null, null);
    fails := fails || coalesce('[C5 a shift held elsewhere checked in with no location] ', '[phone_service_location_regression.sql:139 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'location_required' then
      fails := fails || coalesce(format('[C5 a shift held elsewhere with no location: %s] ', sqlerrm), '[phone_service_location_regression.sql:142 failure (message had a NULL part)]');
    end if;
  end;
  -- (closed if C5 checked in after all; a no-op when it holds)
  set local session_replication_role = replica;
  update public.client_attendance set check_out = now() where employee_id = v_e and check_out is null;
  set local session_replication_role = origin;
  -- C6: when the office clears the service location, the home pin and the fence are back.
  update public.client_shifts set service_postcode = null, service_locality = null where id = s_away3;
  j := public.worker_mobile_get_shift(v_tok, s_away3);
  if j->>'service_place' is not null or (j->'client'->>'lat')::double precision is distinct from -33.8150::double precision then
    fails := fails || coalesce(format('[C6 a shift moved back home: %s] ', j->'client'), '[phone_service_location_regression.sql:153 failure (message had a NULL part)]');
  end if;
  j := public.worker_mobile_check_in(v_tok, s_away3, -20.7256, 139.4927);
  if coalesce((j->>'ok')::boolean, true) or not exists (select 1 from public.geofence_violations where shift_id = s_away3) then
    fails := fails || coalesce(format('[C6b a shift moved back home was not fenced: %s] ', j), '[phone_service_location_regression.sql:157 failure (message had a NULL part)]');
  end if;

  -- ---- O: the week list, offers and board name the place -----------------------------------------------------
  select suburb into v_txt from public.worker_mobile_get_upcoming(v_tok, 14) where id = s_away;
  if v_txt is distinct from 'Mount Isa 4825' then
    fails := fails || coalesce(format('[O1 the week list names %s for the Mount Isa shift] ', v_txt), '[phone_service_location_regression.sql:163 failure (message had a NULL part)]');
  end if;
  select suburb into v_txt from public.worker_mobile_get_offers(v_tok) where shift_id = s_offer;
  if v_txt is distinct from 'Mount Isa 4825' then
    fails := fails || coalesce(format('[O2 the offer names %s] ', v_txt), '[phone_service_location_regression.sql:167 failure (message had a NULL part)]');
  end if;
  select * into r from public.worker_mobile_get_offers_detail(v_tok) where shift_id = s_offer;
  if r.suburb is distinct from 'Mount Isa 4825' or r.client_lat is not null or r.client_lng is not null then
    fails := fails || coalesce(format('[O3 the offer detail: %s, pin %s,%s] ', r.suburb, r.client_lat, r.client_lng), '[phone_service_location_regression.sql:171 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.worker_mobile_get_board(v_tok) b where b.stage = 'offered' and b.label = 'Mount Isa 4825') then
    fails := fails || coalesce('[O4 the board does not name the offered shift''s place] ', '[phone_service_location_regression.sql:174 failure (message had a NULL part)]');
  end if;

  -- ---- V: a subcontractor visit's location check does not measure a visit held elsewhere from the home pin ----
  if public._sub_visit_geofence(s_away) is distinct from 'no_location' then
    fails := fails || coalesce(format('[V1 a visit held elsewhere reads %s, expected no_location] ', public._sub_visit_geofence(s_away)), '[phone_service_location_regression.sql:179 failure (message had a NULL part)]');
  end if;
  -- (a home visit recorded 1,600 km from the pin, as a subcontractor's staff might record it; anything left open by a
  -- check-in that should have been refused is closed first)
  set local session_replication_role = replica;
  update public.client_attendance set check_out = now() where employee_id = v_e and check_out is null;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_in_lat, check_in_lng)
  values (v_t, v_c, v_e, s_away3, now(), -20.7256, 139.4927);
  set local session_replication_role = origin;
  if public._sub_visit_geofence(s_home) is distinct from 'verified' or public._sub_visit_geofence(s_away3) is distinct from 'outside' then
    fails := fails || coalesce(format('[V2 home visits read %s / %s, expected verified / outside] ', public._sub_visit_geofence(s_home), public._sub_visit_geofence(s_away3)), '[phone_service_location_regression.sql:189 failure (message had a NULL part)]');
  end if;

  -- ---- W: the worker cannot move the shift to get round the fence -----------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_w, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    update public.client_shifts set service_postcode = '4825', service_locality = 'Mount Isa' where id = s_home2;
    get diagnostics n = row_count;
    if n > 0 then
      fails := fails || coalesce('[W1 a worker set the service location on their own shift] ', '[phone_service_location_regression.sql:199 failure (message had a NULL part)]');
    end if;
  exception when others then
    if sqlerrm !~* 'where the support happens|service location' and sqlstate <> '42501' then
      fails := fails || coalesce(format('[W1 a worker setting the service location failed for another reason: %s] ', sqlerrm), '[phone_service_location_regression.sql:203 failure (message had a NULL part)]');
    end if;
  end;
  -- W2: nor create a shift with one (RLS refuses a worker's insert; the guard would refuse the location). It is on a
  -- day with no other shift, so the one-shift-at-a-time rule is not what refuses it.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_postcode, service_locality)
    values (v_t, v_c, v_e, v_today + 3, '20:00', '21:00', 'scheduled', '4825', 'Mount Isa');
    fails := fails || coalesce('[W2 a worker created a shift with a service location] ', '[phone_service_location_regression.sql:211 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm !~* 'where the support happens|service location|row-level security' and sqlstate <> '42501' then
      fails := fails || coalesce(format('[W2 a worker''s shift insert failed for another reason: %s] ', sqlerrm), '[phone_service_location_regression.sql:214 failure (message had a NULL part)]');
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  if (select service_postcode from public.client_shifts where id = s_home2) is not null then
    fails := fails || coalesce('[W1b the home shift now has a service location] ', '[phone_service_location_regression.sql:221 failure (message had a NULL part)]');
  end if;

  -- ---- G: grants unchanged ----------------------------------------------------------------------------------
  select string_agg(f, ', ') into v_txt from unnest(array[
    'public.worker_mobile_get_today_shifts(text)', 'public.worker_mobile_get_shift(text, uuid)',
    'public.worker_mobile_check_in(text, uuid, double precision, double precision)', 'public.worker_mobile_get_upcoming(text, integer)',
    'public.worker_mobile_get_offers(text)', 'public.worker_mobile_get_offers_detail(text)']) f
   where not has_function_privilege('anon', f, 'execute') or not has_function_privilege('authenticated', f, 'execute');
  if v_txt is not null then
    fails := fails || coalesce(format('[G1 the phone can no longer call: %s] ', v_txt), '[phone_service_location_regression.sql:231 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from pg_proc p where p.oid in ('public.worker_mobile_get_today_shifts(text)'::regprocedure,
                'public.worker_mobile_get_shift(text, uuid)'::regprocedure,
                'public.worker_mobile_check_in(text, uuid, double precision, double precision)'::regprocedure,
                'public.worker_mobile_get_upcoming(text, integer)'::regprocedure, 'public.worker_mobile_get_offers(text)'::regprocedure,
                'public.worker_mobile_get_offers_detail(text)'::regprocedure, 'public.worker_mobile_get_board(text)'::regprocedure,
                'public._sub_visit_geofence(uuid)'::regprocedure)
              and (not p.prosecdef or array_to_string(p.proacl, ',') ~ '(^|,)=X/')) then
    fails := fails || coalesce('[G2 a phone function lost SECURITY DEFINER or is executable by PUBLIC] ', '[phone_service_location_regression.sql:240 failure (message had a NULL part)]');
  end if;

  -- G3: the board and the subcontractor check stay closed to clients, as before.
  if has_function_privilege('anon', 'public.worker_mobile_get_board(text)', 'execute')
     or has_function_privilege('authenticated', 'public.worker_mobile_get_board(text)', 'execute')
     or has_function_privilege('anon', 'public._sub_visit_geofence(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._sub_visit_geofence(uuid)', 'execute') then
    fails := fails || coalesce('[G3 worker_mobile_get_board or _sub_visit_geofence became callable by clients] ', '[phone_service_location_regression.sql:248 failure (message had a NULL part)]');
  end if;
  -- G4: check-in carries this change once (its in-place patch is a no-op when run again).
  select (length(d) - length(replace(d, '20261225094200 (Q32)', ''))) / length('20261225094200 (Q32)') into n
    from (select pg_get_functiondef('public.worker_mobile_check_in(text, uuid, double precision, double precision)'::regprocedure) d) x;
  if n <> 1 then
    fails := fails || coalesce(format('[G4 worker_mobile_check_in carries 20261225094200 %s times] ', n), '[phone_service_location_regression.sql:254 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'PHONE SERVICE LOCATION REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'phone service location regression: all checks passed';
end $$;

rollback;
