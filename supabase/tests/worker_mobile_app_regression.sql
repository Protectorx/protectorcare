-- Worker mobile app (20260926140000). Runs in CI against a database built from migrations.
-- Mobile clock-in must be as strict as the web portal (screening gate on the day, geofence);
-- offers, roster, alerts and structured completion work through the PIN session token.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_c2 uuid; v_emp uuid; v_other uuid; v_tok text; v_tok2 text; v_sh uuid; v_sh2 uuid; v_sh3 uuid; v_open uuid;
  v_offer uuid; v_doc uuid; v_n int; v_s text; v_j jsonb; v_local timestamp;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('WM Co', 'wm-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status, city, latitude, longitude, geofence_radius_meters)
  values (v_t, 'WM Geo Client', 'ndis', 'active', 'Parramatta', -33.8150, 151.0010, 100) returning id into v_c;
  insert into public.clients (tenant_id, name, segment, status, city) values (v_t, 'WM Plain Client', 'ndis', 'active', 'Epping') returning id into v_c2;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'WM Worker', true) returning id into v_emp;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'WM Other', true) returning id into v_other;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true) returning id into v_doc;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_other, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);

  -- Shifts around "now" in the tenant's timezone, so check-in falls inside the shift window.
  v_local := (now() at time zone public.tenant_tz(v_t)) - interval '30 minutes';
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c, v_emp, v_local::date, v_local::time, (v_local + interval '2 hours')::time, 'scheduled') returning id into v_sh;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_t, v_c2, v_emp, (v_local + interval '3 hours')::date, (v_local + interval '3 hours')::time, (v_local + interval '4 hours')::time, 'scheduled') returning id into v_sh2;
  -- an unfilled shift offered to the worker
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status)
  values (v_t, v_c2, current_date + 2, '09:00', '10:00', 'scheduled') returning id into v_open;
  insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (v_t, v_open, v_emp, 'pending') returning id into v_offer;

  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);
  select session_token into v_tok2 from public.worker_mobile_issue_session(v_other, '{}'::jsonb);

  -- M1: geofence — location required, outside refused and logged, inside allowed
  begin
    perform public.worker_mobile_check_in(v_tok, v_sh, null, null);
    fails := fails || coalesce('[M1a no-location check-in allowed] ', '[worker_mobile_app_regression.sql:42 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'location_required' then fails := fails || coalesce('[M1a unexpected: ' || sqlerrm || '] ', '[worker_mobile_app_regression.sql:43 failure (message had a NULL part)]'); end if; end;
  v_j := public.worker_mobile_check_in(v_tok, v_sh, -33.8300, 151.0010);   -- ~1.7 km away
  if coalesce((v_j->>'ok')::boolean, true) or v_j->>'reason' is distinct from 'outside_geofence' or (v_j->>'radius')::int is distinct from 100 then fails := fails || coalesce('[M1b outside geofence: ' || v_j::text || '] ', '[worker_mobile_app_regression.sql:45 failure (message had a NULL part)]'); end if;
  -- the legacy entry point refuses too
  begin
    perform public.worker_mobile_clock_in(v_tok, v_sh, -33.8300, 151.0010);
    fails := fails || coalesce('[M1b2 legacy clock-in outside geofence allowed] ', '[worker_mobile_app_regression.sql:49 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'outside_geofence:%:100' then fails := fails || coalesce('[M1b2 unexpected: ' || sqlerrm || '] ', '[worker_mobile_app_regression.sql:50 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.geofence_violations where shift_id = v_sh and action_taken = 'blocked';
  if v_n < 1 then fails := fails || coalesce('[M1c violation not logged: ' || v_n || '] ', '[worker_mobile_app_regression.sql:52 failure (message had a NULL part)]'); end if;
  v_j := public.worker_mobile_check_in(v_tok, v_sh, -33.8152, 151.0011);
  if not coalesce((v_j->>'ok')::boolean, false) then fails := fails || coalesce('[M1d2 inside refused: ' || v_j::text || '] ', '[worker_mobile_app_regression.sql:54 failure (message had a NULL part)]'); end if;
  select status into v_s from public.client_shifts where id = v_sh;
  if v_s is distinct from 'in_progress' then fails := fails || coalesce('[M1d inside check-in failed: ' || v_s || '] ', '[worker_mobile_app_regression.sql:56 failure (message had a NULL part)]'); end if;

  -- M2: screening lapses after rostering → mobile check-in refused on the day
  update public.document_compliance set expiry_date = current_date - 1 where id = v_doc;
  begin
    perform public.worker_mobile_check_in(v_tok, v_sh2, null, null);
    fails := fails || coalesce('[M2 lapsed screening checked in] ', '[worker_mobile_app_regression.sql:62 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'compliance_blocked:%' then fails := fails || coalesce('[M2 unexpected: ' || sqlerrm || '] ', '[worker_mobile_app_regression.sql:63 failure (message had a NULL part)]'); end if; end;
  v_j := public.worker_mobile_get_alerts(v_tok);
  if v_j->>'compliance_gap' is null then fails := fails || coalesce('[M2b alert missing compliance gap] ', '[worker_mobile_app_regression.sql:65 failure (message had a NULL part)]'); end if;
  update public.document_compliance set expiry_date = current_date + 365 where id = v_doc;

  -- M3: completion needs the declaration and a real note; records note, km and an incident for triage
  begin
    perform public.worker_mobile_complete_shift(v_tok, v_sh, -33.8152, 151.0011, 'Went to the library and chose two books.', '{}'::jsonb, 6.4, false, null);
    fails := fails || coalesce('[M3a completed without declaration] ', '[worker_mobile_app_regression.sql:71 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'declaration_required' then fails := fails || coalesce('[M3a unexpected: ' || sqlerrm || '] ', '[worker_mobile_app_regression.sql:72 failure (message had a NULL part)]'); end if; end;
  v_j := public.worker_mobile_complete_shift(v_tok, v_sh, -33.8152, 151.0011,
           'Went to the library and chose two books independently.', '{"mood":"good","meals":"all","mobility":"usual"}'::jsonb, 6.4, true,
           '{"severity":"moderate","type":"behavioural","description":"Became distressed by noise at the library; calmed with a quiet break."}'::jsonb);
  select status || '|' || coalesce(mileage_km::text, '') into v_s from public.client_shifts where id = v_sh;
  if v_s is distinct from 'completed|6.4' then fails := fails || coalesce('[M3b shift ' || v_s || '] ', '[worker_mobile_app_regression.sql:77 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.km_reimbursements where shift_id = v_sh and distance_km = 6.4 and total_amount = round(6.4 * public.ato_km_rate(current_date), 2);
  if v_n <> 1 then fails := fails || coalesce('[M3e km not reimbursed] ', '[worker_mobile_app_regression.sql:79 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.client_notes where shift_id = v_sh and content like '%Wellbeing: mood good · meals all · mobility usual%';
  if v_n <> 1 then fails := fails || coalesce('[M3c wellbeing note missing] ', '[worker_mobile_app_regression.sql:81 failure (message had a NULL part)]'); end if;
  -- severity and source as reported; whether it needs regulator triage is the incident router's call
  select severity || '|' || source || '|' || (triage_status is not null)::text into v_s from public.incidents where id = (v_j->>'incident_id')::uuid;
  if v_s is distinct from 'medium|worker_mobile|true' then fails := fails || coalesce('[M3d incident ' || coalesce(v_s, 'missing') || '] ', '[worker_mobile_app_regression.sql:84 failure (message had a NULL part)]'); end if;

  -- M4: roster and offers through the session; another worker can't take this worker's offer
  select count(*) into v_n from public.worker_mobile_get_upcoming(v_tok, 14);
  if v_n < 2 then fails := fails || coalesce('[M4a roster rows ' || v_n || '] ', '[worker_mobile_app_regression.sql:88 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.worker_mobile_get_offers(v_tok) where id = v_offer;
  if v_n <> 1 then fails := fails || coalesce('[M4b offer not listed] ', '[worker_mobile_app_regression.sql:90 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_respond_offer(v_tok2, v_offer, true);
    fails := fails || coalesce('[M4c another worker took the offer] ', '[worker_mobile_app_regression.sql:93 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'this offer is not addressed to you' then fails := fails || coalesce('[M4c unexpected: ' || sqlerrm || '] ', '[worker_mobile_app_regression.sql:94 failure (message had a NULL part)]'); end if; end;
  v_j := public.worker_mobile_respond_offer(v_tok, v_offer, true);
  select employee_id::text into v_s from public.client_shifts where id = v_open;
  if v_j->>'status' is distinct from 'accepted' or v_s is distinct from v_emp::text then fails := fails || coalesce('[M4d accept did not assign] ', '[worker_mobile_app_regression.sql:97 failure (message had a NULL part)]'); end if;

  -- M5: a bad token reads nothing
  begin
    perform public.worker_mobile_get_upcoming('not-a-token', 14);
    fails := fails || coalesce('[M5 bad token accepted] ', '[worker_mobile_app_regression.sql:102 failure (message had a NULL part)]');
  exception when others then null; end;

  if fails is distinct from '' then
    raise exception 'WORKER MOBILE REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'worker mobile regression: all checks passed';
end $$;

rollback;
