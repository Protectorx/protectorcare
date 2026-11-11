-- Worker app to the design, part A1 (20260927170000). Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_emp uuid; v_other uuid; v_tok text; v_tok2 text; v_sh uuid; v_plan uuid; v_coord uuid;
  v_local timestamp; v_j jsonb; v_n int; v_s text;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('A1 Co', 'a1-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.clients (tenant_id, name, segment, status, address, city, latitude, longitude, geofence_radius_meters,
                              date_of_birth, primary_disability, primary_language, notes)
  values (v_t, 'Sarah Mitchell', 'ndis', 'active', '12 Banksia St', 'Parramatta', -33.8150, 151.0010, 50,
          current_date - interval '24 years' - interval '10 days', 'Autism Spectrum Disorder', 'English', 'Prefers quiet spaces; uses communication cards.')
  returning id into v_c;
  insert into public.employees (tenant_id, full_name, is_active, schads_level) values (v_t, 'Alice Johnson', true, 3) returning id into v_emp;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'Other Worker', true) returning id into v_other;
  insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, status, expiry_date, blocks_shifts)
  values (v_t, v_emp, 'worker_screening', 'NDIS Worker Screening', 'valid', current_date + 365, true);

  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, review_status)
  values (v_t, v_c, 'ndis', 'ndis', current_date - 30, current_date + 300, 'active') returning id into v_plan;
  insert into public.care_plan_supports (tenant_id, care_plan_id, support_category, description, allocated_amount)
  values (v_t, v_plan, 'Core', 'Community outing — local library', 100), (v_t, v_plan, 'Core', 'Meal preparation together', 100);
  insert into public.medications (tenant_id, client_id, medication_name, dosage, frequency, is_active, is_prn)
  values (v_t, v_c, 'Sertraline', '50 mg', 'midday', true, false), (v_t, v_c, 'Paracetamol', '500 mg', 'as needed', true, true);

  -- a coordinator assigned to the client
  v_coord := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_coord, 'a1-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_coord, v_t, 'Grace Kim') on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.coordinator_assignments (tenant_id, user_id, client_id, is_active) values (v_t, v_coord, v_c, true);

  -- started up to 30 minutes ago, but never before local midnight (00:00-00:30 local would otherwise
  -- put the shift on yesterday's date and "today" would be empty)
  v_local := greatest((now() at time zone public.tenant_tz(v_t)) - interval '30 minutes',
                      date_trunc('day', now() at time zone public.tenant_tz(v_t)));
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type, ndis_support_item_number)
  values (v_t, v_c, v_emp, v_local::date, v_local::time, (v_local + interval '2 hours')::time, 'scheduled', 'Community Access', '04_104_0125_6_1')
  returning id into v_sh;

  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);
  select session_token into v_tok2 from public.worker_mobile_issue_session(v_other, '{}'::jsonb);

  -- T1: today (tenant timezone) carries the service, funding tag, geofence point and reference
  select string_agg(funding_tag || '|' || service || '|' || client_address || '|' || radius_m, ',') into v_s
    from public.worker_mobile_get_today_shifts(v_tok);
  if v_s is distinct from 'NDIS · Core|Community Access|12 Banksia St, Parramatta|50' then fails := fails || coalesce('[T1 today ' || coalesce(v_s, 'null') || '] ', '[worker_mobile_design_a1_regression.sql:51 failure (message had a NULL part)]'); end if;
  if (select ref from public.worker_mobile_get_today_shifts(v_tok) limit 1) is distinct from public._shift_ref(v_sh) then fails := fails || coalesce('[T1b ref] ', '[worker_mobile_design_a1_regression.sql:52 failure (message had a NULL part)]'); end if;

  -- S1: shift detail — about, supports from the care plan, scheduled (non-PRN) medication, coordinator
  v_j := public.worker_mobile_get_shift(v_tok, v_sh);
  if v_j->'client'->>'about' is distinct from '24 · Autism Spectrum Disorder' then fails := fails || coalesce('[S1 about ' || coalesce(v_j->'client'->>'about', 'null') || '] ', '[worker_mobile_design_a1_regression.sql:56 failure (message had a NULL part)]'); end if;
  if v_j->'client'->>'first' is distinct from 'Sarah' then fails := fails || coalesce('[S1b first] ', '[worker_mobile_design_a1_regression.sql:57 failure (message had a NULL part)]'); end if;
  if jsonb_array_length(v_j->'tasks') is distinct from 2 then fails := fails || coalesce('[S2 tasks ' || coalesce((v_j->'tasks')::text, 'null') || '] ', '[worker_mobile_design_a1_regression.sql:58 failure (message had a NULL part)]'); end if;
  if (v_j->'medications')::text is distinct from '["Sertraline 50 mg (midday)"]' then fails := fails || coalesce('[S3 meds ' || coalesce((v_j->'medications')::text, 'null') || '] ', '[worker_mobile_design_a1_regression.sql:59 failure (message had a NULL part)]'); end if;
  if v_j->>'coordinator' is distinct from 'Grace Kim' then fails := fails || coalesce('[S4 coordinator] ', '[worker_mobile_design_a1_regression.sql:60 failure (message had a NULL part)]'); end if;
  if (v_j->>'km_rate')::numeric is distinct from public.ato_km_rate(v_local::date) then fails := fails || coalesce('[S5 km rate] ', '[worker_mobile_design_a1_regression.sql:61 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_get_shift(v_tok2, v_sh);
    fails := fails || coalesce('[S6 other worker read the shift] ', '[worker_mobile_design_a1_regression.sql:64 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'Shift not found for this worker' then fails := fails || coalesce('[S6 unexpected: ' || sqlerrm || '] ', '[worker_mobile_design_a1_regression.sql:65 failure (message had a NULL part)]'); end if; end;

  -- C1: completion — unexplained missed supports are refused; then recorded with the reason
  v_j := public.worker_mobile_check_in(v_tok, v_sh, -33.8151, 151.0010);
  if (v_j->>'ok')::boolean is not true then fails := fails || coalesce('[C0 check-in ' || coalesce(v_j::text, 'null') || '] ', '[worker_mobile_design_a1_regression.sql:69 failure (message had a NULL part)]'); end if;
  begin
    perform public.worker_mobile_complete_shift(v_tok, v_sh, -33.8151, 151.0010, 'Library visit went well; chose two books.', '{"mood":"good"}'::jsonb, 6.4, true, null,
      '[{"label":"Community outing — local library","done":true},{"label":"Meal preparation together","done":false}]'::jsonb, null, 'Prompted & taken', true);
    fails := fails || coalesce('[C1 missed without reason] ', '[worker_mobile_design_a1_regression.sql:73 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'missed_reason_required' then fails := fails || coalesce('[C1 unexpected: ' || sqlerrm || '] ', '[worker_mobile_design_a1_regression.sql:74 failure (message had a NULL part)]'); end if; end;

  v_j := public.worker_mobile_complete_shift(v_tok, v_sh, -33.8151, 151.0010, 'Library visit went well; chose two books.', '{"mood":"good"}'::jsonb, 6.4, true, null,
    '[{"label":"Community outing — local library","done":true},{"label":"Meal preparation together","done":false}]'::jsonb, 'Sarah was tired after the outing', 'Prompted & taken', true);
  if (v_j->>'supports_done')::int is distinct from 1 or (v_j->>'supports_total')::int is distinct from 2 then fails := fails || coalesce('[C2 supports ' || coalesce(v_j::text, 'null') || '] ', '[worker_mobile_design_a1_regression.sql:78 failure (message had a NULL part)]'); end if;
  if v_j->>'ref' is distinct from public._shift_ref(v_sh) or (v_j->>'schads_level')::int is distinct from 3 then fails := fails || coalesce('[C3 ref/level ' || coalesce(v_j::text, 'null') || '] ', '[worker_mobile_design_a1_regression.sql:79 failure (message had a NULL part)]'); end if;
  if (v_j->>'coordinators_notified')::int is distinct from 1 or v_j->>'coordinator' is distinct from 'Grace Kim' then fails := fails || coalesce('[C4 coordinator ' || coalesce(v_j::text, 'null') || '] ', '[worker_mobile_design_a1_regression.sql:80 failure (message had a NULL part)]'); end if;
  if (v_j->>'km_amount')::numeric is distinct from round(6.4 * public.ato_km_rate(v_local::date), 2) then fails := fails || coalesce('[C5 km] ', '[worker_mobile_design_a1_regression.sql:81 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.client_notes where shift_id = v_sh
     and content like '%Supports: 1 of 2 delivered. Not delivered: Meal preparation together — Sarah was tired after the outing.%'
     and content like '%Medication: Prompted & taken.%' and content like '%Client transported.%';
  if v_n is distinct from 1 then fails := fails || coalesce('[C6 note content] ', '[worker_mobile_design_a1_regression.sql:85 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_coord and title = 'Shift completed — Sarah Mitchell' and type = 'warning';
  if v_n is distinct from 1 then fails := fails || coalesce('[C7 coordinator notification ' || v_n || '] ', '[worker_mobile_design_a1_regression.sql:87 failure (message had a NULL part)]'); end if;
  if (select allowances_json->>'client_transported' from public.client_shifts where id = v_sh) is distinct from 'true' then fails := fails || coalesce('[C8 transported] ', '[worker_mobile_design_a1_regression.sql:88 failure (message had a NULL part)]'); end if;

  -- B1: brand stays ProtectorCare until the provider is verified
  v_j := public.worker_mobile_get_brand(v_tok);
  if v_j->>'provider_name' is distinct from 'ProtectorCare' or v_j->>'first_name' is distinct from 'Alice' then fails := fails || coalesce('[B1 ' || coalesce(v_j::text, 'null') || '] ', '[worker_mobile_design_a1_regression.sql:92 failure (message had a NULL part)]'); end if;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  v_j := public.worker_mobile_get_brand(v_tok);
  if v_j->>'provider_name' is distinct from 'A1 Co' then fails := fails || coalesce('[B2 ' || coalesce(v_j::text, 'null') || '] ', '[worker_mobile_design_a1_regression.sql:95 failure (message had a NULL part)]'); end if;

  -- F1: funding tags
  if public._shift_funding_tag('aged_care', null, 'HCP L4') is distinct from 'Aged Care · HCP L4' then fails := fails || coalesce('[F1] ', '[worker_mobile_design_a1_regression.sql:98 failure (message had a NULL part)]'); end if;
  if public._shift_funding_tag('ndis', '15_056_0128_1_3', null) is distinct from 'NDIS · Capacity Building' then fails := fails || coalesce('[F2] ', '[worker_mobile_design_a1_regression.sql:99 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'worker mobile design A1 regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'worker mobile design A1 regression: all checks passed';
end $$;

rollback;
