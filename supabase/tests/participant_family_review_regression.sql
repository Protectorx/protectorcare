-- Participant & family review fixes (20260930020100): consent-scoped client-side notifications, the
-- safeguarding hold on family incident alerts, approval on the legacy family token, and in-app
-- feedback / complaints / incident reports filed with the participant's own provider.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_plat uuid; v_c uuid; v_part uuid; v_mgr uuid;
  v_full uuid; v_care uuid; v_undec uuid; v_pend uuid; v_exp uuid;
  f_full uuid; f_care uuid; f_undec uuid; f_pend uuid; f_exp uuid;
  v_j jsonb; v_n int; v_tok text := 'tok-' || md5(random()::text); fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('Harbour Care', 'pfr-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  select id into v_plat from public.tenants where is_platform limit 1;

  v_part := gen_random_uuid(); v_mgr := gen_random_uuid();
  v_full := gen_random_uuid(); v_care := gen_random_uuid(); v_undec := gen_random_uuid(); v_pend := gen_random_uuid(); v_exp := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pfr-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}', '{}', 'authenticated','authenticated'
    from unnest(array[v_part, v_mgr, v_full, v_care, v_undec, v_pend, v_exp]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'Harbour Manager') on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, email, plan_management_type, user_id)
  values (v_t, 'Sarah Mitchell', 'ndis', 'active', (select email from auth.users where id = v_part), 'self_managed', v_part) returning id into v_c;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_t, v_c, 'full@x.test', 'Full Contact', 'Mother', true, v_full) returning id into f_full;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_t, v_c, 'care@x.test', 'Care Contact', 'Brother', true, v_care) returning id into f_care;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_t, v_c, 'undec@x.test', 'Undecided Contact', 'Aunt', true, v_undec) returning id into f_undec;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id, approval_status, access_token_hash)
  values (v_t, v_c, 'pend@x.test', 'Pending Contact', 'Friend', true, v_pend, 'pending', encode(digest(v_tok, 'sha256'), 'hex')) returning id into f_pend;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id, expires_at)
  values (v_t, v_c, 'exp@x.test', 'Expired Contact', 'Cousin', true, v_exp, now() - interval '1 day') returning id into f_exp;

  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  perform public.mportal_set_family_access(f_full, 'full');
  perform public.mportal_set_family_access(f_care, 'care');
  perform set_config('request.jwt.claims', '', true);

  -- NS1: request / invoice news reaches the participant and full-access contacts only.
  perform public._mportal_notify_client_side(v_t, v_c, 'Invoice query resolved', 'INV-1 — ready for your approval again.', 'info');
  select count(*) into v_n from public.notifications where title = 'Invoice query resolved' and user_id = any(array[v_part, v_full]);
  if v_n <> 2 then fails := fails || coalesce('[NS1 participant/full ' || v_n || '] ', '[participant_family_review_regression.sql:47 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where title = 'Invoice query resolved' and user_id = any(array[v_care, v_undec, v_pend, v_exp]);
  if v_n <> 0 then fails := fails || coalesce('[NS1 money news leaked to ' || v_n || '] ', '[participant_family_review_regression.sql:49 failure (message had a NULL part)]'); end if;

  -- NS2: a visit cancellation reaches every valid contact (visit times are shared with all), not
  -- unapproved or expired ones.
  perform public._mportal_notify_client_side(v_t, v_c, 'Visit cancelled', 'Tue 01 Oct 09:00 was cancelled by your coordinator.', 'info');
  select count(*) into v_n from public.notifications where title = 'Visit cancelled' and user_id = any(array[v_part, v_full, v_care, v_undec]);
  if v_n <> 4 then fails := fails || coalesce('[NS2 valid ' || v_n || '] ', '[participant_family_review_regression.sql:55 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where title = 'Visit cancelled' and user_id = any(array[v_pend, v_exp]);
  if v_n <> 0 then fails := fails || coalesce('[NS2 invalid contacts ' || v_n || '] ', '[participant_family_review_regression.sql:57 failure (message had a NULL part)]'); end if;

  -- IN1: an ordinary incident alerts contacts with a sharing choice (full, care), nobody else.
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, reported_at)
  values (v_t, v_c, 'fall', 'low', 'slipped', now());
  select count(*) into v_n from public.notifications where title like 'Incident reported%' and user_id = any(array[v_full, v_care]);
  if v_n <> 2 then fails := fails || coalesce('[IN1 ' || v_n || '] ', '[participant_family_review_regression.sql:63 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where title like 'Incident reported%' and user_id = any(array[v_undec, v_pend, v_exp, v_part]);
  if v_n <> 0 then fails := fails || coalesce('[IN1 wrong people ' || v_n || '] ', '[participant_family_review_regression.sql:65 failure (message had a NULL part)]'); end if;

  -- IN2: safeguarding hold — abuse/neglect (reportable category) and an assault (type) alert no family;
  -- the managers are told the family was not alerted.
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, reported_at, reportable_category)
  values (v_t, v_c, 'other', 'high', 'held one', now(), 'abuse_or_neglect');
  insert into public.incidents (tenant_id, client_id, incident_type, severity, description, reported_at)
  values (v_t, v_c, 'Physical assault', 'high', 'held two', now());
  select count(*) into v_n from public.notifications where title like 'Incident reported%' and user_id = any(array[v_full, v_care]);
  if v_n <> 2 then fails := fails || coalesce('[IN2 family alerted for held incident: ' || v_n || '] ', '[participant_family_review_regression.sql:74 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title like 'Family not alerted%';
  if v_n <> 2 then fails := fails || coalesce('[IN2 team not told ' || v_n || '] ', '[participant_family_review_regression.sql:76 failure (message had a NULL part)]'); end if;

  -- TK1: the legacy token of an unapproved contact opens nothing.
  if exists (select 1 from public.family_portal_user_from_token(v_tok)) then fails := fails || coalesce('[TK1 pending token resolves] ', '[participant_family_review_regression.sql:79 failure (message had a NULL part)]'); end if;
  update public.family_portal_users set approval_status = 'approved' where id = f_pend;
  if not exists (select 1 from public.family_portal_user_from_token(v_tok)) then fails := fails || coalesce('[TK1 approved token fails] ', '[participant_family_review_regression.sql:81 failure (message had a NULL part)]'); end if;
  update public.family_portal_users set approval_status = 'pending' where id = f_pend;

  -- SU1: a named complaint from the participant lands with THEIR provider, not the platform tenant.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  v_j := public.mportal_speak_up('complaint', 'The worker was late three times', false, true, null);
  select count(*) into v_n from public.feedback_submissions
   where id = (v_j->>'id')::uuid and tenant_id = v_t and submission_type = 'complaint' and involvement = 'participant'
     and name = 'Sarah Mitchell' and email is not null and is_confidential;
  if v_n <> 1 then fails := fails || coalesce('[SU1 ' || v_j::text || '] ', '[participant_family_review_regression.sql:90 failure (message had a NULL part)]'); end if;
  if v_plat is not null and exists (select 1 from public.feedback_submissions where tenant_id = v_plat and body = 'The worker was late three times') then
    fails := fails || coalesce('[SU1 filed with platform] ', '[participant_family_review_regression.sql:92 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.notifications where user_id = v_mgr and title = 'Complaint received in the care app';
  if v_n <> 1 then fails := fails || coalesce('[SU1 managers not told ' || v_n || '] ', '[participant_family_review_regression.sql:95 failure (message had a NULL part)]'); end if;

  -- SU2: anonymous feedback from a care-only family contact carries no name or email.
  perform set_config('request.jwt.claims', json_build_object('sub', v_care, 'role', 'authenticated')::text, true);
  v_j := public.mportal_speak_up('feedback', 'Lovely team', true);
  select count(*) into v_n from public.feedback_submissions
   where id = (v_j->>'id')::uuid and tenant_id = v_t and name is null and email is null and involvement = 'family_or_carer';
  if v_n <> 1 then fails := fails || coalesce('[SU2 ' || v_j::text || '] ', '[participant_family_review_regression.sql:102 failure (message had a NULL part)]'); end if;

  -- SU3: an incident report goes to the provider's intake queue, linked to the participant.
  v_j := public.mportal_speak_up('incident', 'Found a bruise on her arm after the visit', false, false, current_date);
  select count(*) into v_n from public.form_submissions
   where id = (v_j->>'id')::uuid and tenant_id = v_t and form_type = 'incident' and participant_id = v_c
     and payload->>'involvement' = 'family_or_carer' and created_by = v_care;
  if v_n <> 1 then fails := fails || coalesce('[SU3 ' || v_j::text || '] ', '[participant_family_review_regression.sql:109 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.submission_events where submission_id = (v_j->>'id')::uuid and event_type = 'received';
  if v_n <> 1 then fails := fails || coalesce('[SU3 event] ', '[participant_family_review_regression.sql:111 failure (message had a NULL part)]'); end if;

  -- SU4: validation, and no path for people who are not a valid portal user.
  begin perform public.mportal_speak_up('praise', 'x'); fails := fails || coalesce('[SU4 kind] ', '[participant_family_review_regression.sql:114 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_kind' then fails := fails || coalesce('[SU4k ' || sqlerrm || '] ', '[participant_family_review_regression.sql:115 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_speak_up('feedback', '   '); fails := fails || coalesce('[SU4 empty] ', '[participant_family_review_regression.sql:116 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'details_required' then fails := fails || coalesce('[SU4e ' || sqlerrm || '] ', '[participant_family_review_regression.sql:117 failure (message had a NULL part)]'); end if; end;
  begin perform public.mportal_speak_up('incident', 'x', false, false, current_date + 5); fails := fails || coalesce('[SU4 future date] ', '[participant_family_review_regression.sql:118 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_incident_date' then fails := fails || coalesce('[SU4d ' || sqlerrm || '] ', '[participant_family_review_regression.sql:119 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_exp, 'role', 'authenticated')::text, true);
  begin perform public.mportal_speak_up('complaint', 'expired contact'); fails := fails || coalesce('[SU4 expired contact filed] ', '[participant_family_review_regression.sql:121 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_portal_user' then fails := fails || coalesce('[SU4x ' || sqlerrm || '] ', '[participant_family_review_regression.sql:122 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.mportal_speak_up('complaint', 'staff'); fails := fails || coalesce('[SU4 staff filed as participant] ', '[participant_family_review_regression.sql:124 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_a_portal_user' then fails := fails || coalesce('[SU4s ' || sqlerrm || '] ', '[participant_family_review_regression.sql:125 failure (message had a NULL part)]'); end if; end;

  -- SU5: anon cannot call it at all.
  if has_function_privilege('anon', 'public.mportal_speak_up(text, text, boolean, boolean, date)', 'execute') then fails := fails || coalesce('[SU5 anon execute] ', '[participant_family_review_regression.sql:128 failure (message had a NULL part)]'); end if;
  if has_function_privilege('authenticated', 'public._mportal_notify_client_side_scoped(uuid, uuid, text, text, text, text)', 'execute') then fails := fails || coalesce('[SU5 helper exposed] ', '[participant_family_review_regression.sql:129 failure (message had a NULL part)]'); end if;

  -- RV1: a withdrawn contact can't be quietly restored — not by the Active switch, a recorded
  -- paper choice, or clearing revoked_at.
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  perform public.mportal_revoke_family_access(f_full, null);
  perform set_config('request.jwt.claims', '', true);
  begin update public.family_portal_users set is_active = true where id = f_full; fails := fails || coalesce('[RV1 reactivated] ', '[participant_family_review_regression.sql:136 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like 'This contact''s access was withdrawn%' then fails := fails || coalesce('[RV1a ' || sqlerrm || '] ', '[participant_family_review_regression.sql:137 failure (message had a NULL part)]'); end if; end;
  begin update public.family_portal_users set revoked_at = null where id = f_full; fails := fails || coalesce('[RV1 unrevoked] ', '[participant_family_review_regression.sql:138 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin perform public.mportal_set_family_access(f_full, 'full'); fails := fails || coalesce('[RV1 paper consent on withdrawn contact] ', '[participant_family_review_regression.sql:141 failure (message had a NULL part)]');
  exception when others then null; end;
  select count(*) into v_n from public.client_consents where evidence_ref = f_full::text and revoked_at is null;
  if v_n <> 0 then fails := fails || coalesce('[RV1 open consent ' || v_n || '] ', '[participant_family_review_regression.sql:144 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', '', true);
  update public.family_portal_users set last_login = now() where id = f_full;  -- ordinary updates still fine

  if fails is distinct from '' then raise exception 'PARTICIPANT FAMILY REVIEW REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'participant family review regression: all checks passed';
end $$;

rollback;
