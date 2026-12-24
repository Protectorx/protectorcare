-- Provider progress and outcome reports for the NDIA (20261223190200_provider_reports, task R02). Runs in CI
-- against a database built from migrations; everything is rolled back.
--
-- Personas: manager A and company admin A (staff of organisation A), worker A (an employee login of A), an auditor
-- stamped into A, manager B (organisation B), anon.
--
-- Pins:
--   R  reads: staff of A read A's reports and only those; worker A, the auditor, manager B and anon read none
--      (an auditor login cannot also hold a staff role: user_roles refuses it, auditor_login_cannot_hold_role)
--   W  no direct writes: insert / update / delete on provider_reports are refused to every client role, staff too
--   S  save_provider_report: creates and edits drafts of the caller's own organisation only (client, plan of that
--      client), refuses workers, auditors and other organisations, validates the type, title, period, sections and
--      recommendations, and writes a server-only audit row
--   F  finalise_provider_report: refuses an empty report, a recommendation without its justification or expected
--      outcome, and an NDIA-requested report with no request reference; a final report cannot be saved or deleted
--   D  delete_provider_report: a draft goes, with an audit row
--   B  bill_provider_report: only a final, unbilled report of an NDIS client of a verified NDIS provider (the claim
--      registration gate); NF2F only on an item the catalogue marks non-face-to-face or on an _NF line; REPW only for
--      an NDIA-requested report on an _RR line; hourly items only; minutes 1..1440; dated between the day the report
--      was first saved and the day it was finalised, in the organisation's own dates; the claim is a draft at the price
--      limit where the PROVIDER is (a remote participant does not raise it; the organisation's only site does), or a
--      lower price given (never above the limit, never rounding to nothing), quantity in hours to 2 decimals; once per
--      report, and again only after its draft claim is deleted; a report's claim cannot be deleted once exported (the
--      retention trigger refuses a claim with claim_reference / payment_status stamped), so the writing time cannot be
--      claimed twice; a server-only audit row
--   A  a signed-in user cannot write a look-alike provider_report_* audit row; the helper functions are not callable
--      by clients and no new function is callable by anon

\set ON_ERROR_STOP on
begin;

-- Runs one statement as a role and login and reports 'ok:<first column>' or 'err:<sqlstate>:<message>'.
create or replace function pg_temp.pr_try(p_role text, p_uid uuid, p_sql text) returns text
language plpgsql as $$
declare v_out text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then json_build_object('role', p_role)::text
         else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  perform set_config('role', p_role, true);
  begin
    execute p_sql into v_out;
    v_out := 'ok:' || coalesce(v_out, '');
  exception when others then
    v_out := 'err:' || sqlstate || ':' || sqlerrm;
  end;
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', '', true);
  return v_out;
end $$;

-- '' when p_got starts with p_want, else a failure message.
create or replace function pg_temp.pr_check(p_label text, p_got text, p_want text) returns text
language sql as $$
  select case when coalesce(p_got, '<null>') like p_want || '%' then ''
              else '[' || p_label || ': got ' || coalesce(p_got, '<null>') || ', expected ' || p_want || '] ' end;
$$;

do $$
declare
  v_ta uuid; v_tb uuid;
  v_mgr uuid := gen_random_uuid(); v_adm uuid := gen_random_uuid(); v_wrk uuid := gen_random_uuid();
  v_aud uuid := gen_random_uuid(); v_mgrb uuid := gen_random_uuid();
  v_ca uuid; v_ca2 uuid; v_cb uuid; v_cag uuid; v_pa uuid; v_pa2 uuid; v_pb uuid;
  v_r1 uuid; v_r2 uuid; v_r3 uuid; v_r4 uuid; v_r5 uuid; v_rag uuid; v_rb uuid;
  v_claim uuid; v_got text; v_n int; v_s text; v_row record; v_by uuid;
  v_save text; v_recs text; v_today date;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan, timezone) values ('PRR A', 'prr-a-' || substr(md5(random()::text), 1, 8), 'business', 'Australia/Sydney') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('PRR B', 'prr-b-' || substr(md5(random()::text), 1, 8), 'business') returning id into v_tb;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'prr-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_mgr, v_adm, v_wrk, v_aud, v_mgrb]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_mgr, v_ta, 'PRR Manager A'), (v_adm, v_ta, 'PRR Admin A'), (v_wrk, v_ta, 'PRR Worker A'),
    (v_aud, v_ta, 'PRR Auditor'), (v_mgrb, v_tb, 'PRR Manager B')
  on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values
    (v_mgr, 'manager'), (v_adm, 'company_admin'), (v_wrk, 'employee'), (v_aud, 'auditor'), (v_mgrb, 'manager')
  on conflict do nothing;
  insert into public.employees (tenant_id, full_name, hire_date, user_id) values (v_ta, 'PRR Worker A', current_date - 100, v_wrk);

  -- The participant lives in Alice Springs (remote): a non-face-to-face claim is still priced where the provider is.
  insert into public.clients (tenant_id, name, segment, status, city, state, zip_code) values (v_ta, 'PRR Client', 'ndis', 'active', 'Alice Springs', 'NT', '0870') returning id into v_ca;
  insert into public.clients (tenant_id, name, segment, status) values (v_ta, 'PRR Other Client', 'ndis', 'active') returning id into v_ca2;
  insert into public.clients (tenant_id, name, segment, status) values (v_ta, 'PRR Aged Client', 'aged_care', 'active') returning id into v_cag;
  insert into public.clients (tenant_id, name, segment, status) values (v_tb, 'PRR B Client', 'ndis', 'active') returning id into v_cb;
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_ta, v_ca, 'ndis', 'ndis', current_date - 120, current_date + 245, 20000, 'active') returning id into v_pa;
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_ta, v_ca2, 'ndis', 'ndis', current_date - 120, current_date + 245, 20000, 'active') returning id into v_pa2;
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, plan_start_date, plan_end_date, total_budget, review_status)
  values (v_tb, v_cb, 'ndis', 'ndis', current_date - 120, current_date + 245, 20000, 'active') returning id into v_pb;

  -- Organisation A's own today (the database's current_date is UTC, a day behind Sydney for half of every day).
  v_today := (now() at time zone 'Australia/Sydney')::date;
  -- The save call, with the client, plan, title and recommendations to fill in.
  v_save := 'select public.save_provider_report(%s, %L, %s, ''progress'', %L, current_date - 56, current_date, '
         || '''{"supports_delivered": "12 shifts, 30 h", "goals": "Catching the bus with prompting"}''::jsonb, %L::jsonb, %s, %s)::text';
  v_recs := '[{"recommendation": "Continue community access 6 h a week", "support": "04_210_0125_6_1",'
         || ' "justification": "Goal 1 is progressing with this level of support", "expected_outcome": "Independent bus travel by plan end"}]';

  -- S: create drafts as manager A (and company admin A)
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, 'null', v_ca, quote_literal(v_pa), 'Progress report', v_recs, 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S1 manager saves a draft', v_got, 'ok:'), '[S1 failure (message had a NULL part)]');
  v_r1 := nullif(substr(v_got, 4), '')::uuid;
  v_got := pg_temp.pr_try('authenticated', v_adm, format(v_save, 'null', v_ca, 'null', 'Second report', '[]', 'true', quote_literal('NDIA-REQ-42')));
  fails := fails || coalesce(pg_temp.pr_check('S2 company admin saves a draft', v_got, 'ok:'), '[S2 failure (message had a NULL part)]');
  v_r2 := nullif(substr(v_got, 4), '')::uuid;
  select * into v_row from public.provider_reports where id = v_r1;
  if v_row.id is null or v_row.status is distinct from 'draft' or v_row.author_id is distinct from v_mgr or v_row.tenant_id is distinct from v_ta
     or v_row.care_plan_id is distinct from v_pa or jsonb_array_length(v_row.recommendations) is distinct from 1 then
    fails := fails || coalesce('[S3 saved row ' || coalesce(row_to_json(v_row)::text, 'missing') || '] ', '[S3 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.audit_logs where entity_id = v_r1 and action = 'provider_report_saved' and user_id = v_mgr;
  if v_n is distinct from 1 then fails := fails || coalesce('[S4 save audit rows ' || v_n || '] ', '[S4 failure (message had a NULL part)]'); end if;

  -- S: refusals
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, 'null', v_cb, 'null', 'B client', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S5 another organisation''s client', v_got, 'err:22023:client_not_found'), '[S5 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, 'null', v_ca, quote_literal(v_pa2), 'Wrong plan', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S6 another client''s plan', v_got, 'err:22023:care_plan_not_found'), '[S6 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, 'null', v_ca, quote_literal(v_pb), 'B plan', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S7 another organisation''s plan', v_got, 'err:22023:care_plan_not_found'), '[S7 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_wrk, format(v_save, 'null', v_ca, 'null', 'Worker', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S8 worker', v_got, 'err:42501:not_authorised'), '[S8 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_aud, format(v_save, 'null', v_ca, 'null', 'Auditor', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S9 auditor', v_got, 'err:42501:not_authorised'), '[S9 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgrb, format(v_save, quote_literal(v_r1), v_ca, 'null', 'Hijack', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S10 manager B edits A''s report', v_got, 'err:22023:client_not_found'), '[S10 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgrb, format(v_save, quote_literal(v_r1), v_cb, 'null', 'Hijack', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S11 manager B re-points A''s report', v_got, 'err:22023:report_not_found'), '[S11 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('anon', null, format(v_save, 'null', v_ca, 'null', 'Anon', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S12 anon', v_got, 'err:42501:'), '[S12 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, quote_literal(v_r1), v_ca2, 'null', 'Moved', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S13 a report''s client is fixed', v_got, 'err:22023:report_client_fixed'), '[S13 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, 'null', v_ca, 'null', '   ', '[]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S14 empty title', v_got, 'err:22023:title_invalid'), '[S14 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, 'null', v_ca, 'null', 'Bad recs', '[{"recommendation": "x", "note": "y"}]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('S15 unknown recommendation field', v_got, 'err:22023:recommendations_invalid'), '[S15 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, 'select public.save_provider_report(null, ' || quote_literal(v_ca) || ', null, ''progress'', ''Back to front'', current_date, current_date - 1, ''{}''::jsonb, ''[]''::jsonb)::text');
  fails := fails || coalesce(pg_temp.pr_check('S16 period ends before it starts', v_got, 'err:22023:period_invalid'), '[S16 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, 'select public.save_provider_report(null, ' || quote_literal(v_ca) || ', null, ''progress'', ''Not an object'', current_date - 7, current_date, ''["x"]''::jsonb, ''[]''::jsonb)::text');
  fails := fails || coalesce(pg_temp.pr_check('S17 sections not an object', v_got, 'err:22023:sections_invalid'), '[S17 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, 'select public.save_provider_report(null, ' || quote_literal(v_ca) || ', null, ''invoice'', ''Bad type'', current_date - 7, current_date, ''{}''::jsonb, ''[]''::jsonb)::text');
  fails := fails || coalesce(pg_temp.pr_check('S18 unknown report type', v_got, 'err:22023:report_type_invalid'), '[S18 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, 'select public.save_provider_report(null, ' || quote_literal(v_ca) || ', null, ''progress'', ''Odd key'', current_date - 7, current_date, ''{"hidden": "text no one prints"}''::jsonb, ''[]''::jsonb)::text');
  fails := fails || coalesce(pg_temp.pr_check('S19 an unknown section', v_got, 'err:22023:sections_invalid'), '[S19 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.save_provider_report(null, %L, null, ''progress'', ''Future'', %L::date - 7, %L::date + 1, ''{}''::jsonb, ''[]''::jsonb)::text', v_ca, v_today, v_today));
  fails := fails || coalesce(pg_temp.pr_check('S20 a period ending after the organisation''s today', v_got, 'err:22023:period_invalid'), '[S20 failure (message had a NULL part)]');

  -- R: reads
  v_got := pg_temp.pr_try('authenticated', v_mgr, 'select count(*)::text from public.provider_reports');
  fails := fails || coalesce(pg_temp.pr_check('R1 manager A reads A''s two reports', v_got, 'ok:2'), '[R1 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgrb, 'select count(*)::text from public.provider_reports');
  fails := fails || coalesce(pg_temp.pr_check('R2 manager B reads none', v_got, 'ok:0'), '[R2 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_wrk, 'select count(*)::text from public.provider_reports');
  fails := fails || coalesce(pg_temp.pr_check('R3 worker reads none', v_got, 'ok:0'), '[R3 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_aud, 'select count(*)::text from public.provider_reports');
  fails := fails || coalesce(pg_temp.pr_check('R4 auditor reads none', v_got, 'ok:0'), '[R4 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('anon', null, 'select count(*)::text from public.provider_reports');
  fails := fails || coalesce(pg_temp.pr_check('R5 anon', v_got, 'err:42501:'), '[R5 failure (message had a NULL part)]');

  -- W: no direct writes, staff included
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('insert into public.provider_reports (tenant_id, client_id, title, period_from, period_to) values (%L, %L, ''x'', current_date, current_date) returning id::text', v_ta, v_ca));
  fails := fails || coalesce(pg_temp.pr_check('W1 direct insert', v_got, 'err:42501:'), '[W1 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('update public.provider_reports set status = ''final'', finalised_at = now() where id = %L returning id::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('W2 direct update', v_got, 'err:42501:'), '[W2 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('delete from public.provider_reports where id = %L returning id::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('W3 direct delete', v_got, 'err:42501:'), '[W3 failure (message had a NULL part)]');

  -- F: finalise
  v_got := pg_temp.pr_try('authenticated', v_mgr, 'select public.save_provider_report(null, ' || quote_literal(v_ca) || ', null, ''progress'', ''Empty'', current_date - 7, current_date, ''{"goals": "  "}''::jsonb, ''[]''::jsonb)::text');
  v_r3 := nullif(substr(v_got, 4), '')::uuid;
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.finalise_provider_report(%L)::text', v_r3));
  fails := fails || coalesce(pg_temp.pr_check('F1 an empty report', v_got, 'err:22023:report_empty'), '[F1 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, quote_literal(v_r1), v_ca, quote_literal(v_pa), 'Progress report', '[{"recommendation": "More hours", "justification": " ", "expected_outcome": "Better"}]', 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('F2 edit the draft', v_got, 'ok:'), '[F2 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.finalise_provider_report(%L)::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('F3 a recommendation without a justification', v_got, 'err:22023:recommendation_needs_justification'), '[F3 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, quote_literal(v_r1), v_ca, quote_literal(v_pa), 'Progress report', '[{"recommendation": "More hours", "justification": "Needed for goal 1"}]', 'false', 'null'));
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.finalise_provider_report(%L)::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('F4 a recommendation without an expected outcome', v_got, 'err:22023:recommendation_needs_justification'), '[F4 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, quote_literal(v_r1), v_ca, quote_literal(v_pa), 'Progress report', v_recs, 'false', 'null'));
  v_got := pg_temp.pr_try('authenticated', v_mgrb, format('select public.finalise_provider_report(%L)::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('F5 manager B finalises A''s report', v_got, 'err:22023:report_not_found'), '[F5 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.finalise_provider_report(%L)::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('F6 finalise', v_got, 'ok:'), '[F6 failure (message had a NULL part)]');
  select status, finalised_by into v_s, v_by from public.provider_reports where id = v_r1;
  if v_s is distinct from 'final' or v_by is distinct from v_mgr then
    fails := fails || coalesce('[F7 final ' || coalesce(v_s, 'null') || '] ', '[F7 failure (message had a NULL part)]');
  end if;
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, quote_literal(v_r1), v_ca, quote_literal(v_pa), 'Changed after', v_recs, 'false', 'null'));
  fails := fails || coalesce(pg_temp.pr_check('F8 a final report cannot be saved', v_got, 'err:22023:report_final'), '[F8 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.delete_provider_report(%L)::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('F9 a final report cannot be deleted', v_got, 'err:22023:report_final'), '[F9 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, 'select public.save_provider_report(null, ' || quote_literal(v_ca) || ', null, ''progress'', ''No ref'', current_date - 7, current_date, ''{"goals": "x"}''::jsonb, ''[]''::jsonb, true, null)::text');
  v_r4 := nullif(substr(v_got, 4), '')::uuid;
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.finalise_provider_report(%L)::text', v_r4));
  fails := fails || coalesce(pg_temp.pr_check('F10 an NDIA-requested report needs its reference', v_got, 'err:22023:ndia_request_ref_required'), '[F10 failure (message had a NULL part)]');
  -- The auditor can do none of it.
  v_got := pg_temp.pr_try('authenticated', v_aud, format('select public.finalise_provider_report(%L)::text', v_r3));
  fails := fails || coalesce(pg_temp.pr_check('F11 auditor finalises', v_got, 'err:42501:not_authorised'), '[F11 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_aud, format('select public.delete_provider_report(%L)::text', v_r3));
  fails := fails || coalesce(pg_temp.pr_check('F12 auditor deletes', v_got, 'err:42501:not_authorised'), '[F12 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_aud, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('F13 auditor bills', v_got, 'err:42501:not_authorised'), '[F13 failure (message had a NULL part)]');

  -- D: delete a draft
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.delete_provider_report(%L)::text', v_r3));
  fails := fails || coalesce(pg_temp.pr_check('D1 delete a draft', v_got, 'ok:'), '[D1 failure (message had a NULL part)]');
  if exists (select 1 from public.provider_reports where id = v_r3) then fails := fails || coalesce('[D2 draft still there] ', '[D2 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where entity_id = v_r3 and action = 'provider_report_deleted';
  if v_n is distinct from 1 then fails := fails || coalesce('[D3 delete audit rows ' || v_n || '] ', '[D3 failure (message had a NULL part)]'); end if;

  -- B: billing the writing time
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'')::text', v_r4));
  fails := fails || coalesce(pg_temp.pr_check('B1 a draft cannot be billed', v_got, 'err:22023:report_not_final'), '[B1 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgrb, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B2 manager B bills A''s report', v_got, 'err:22023:report_not_found'), '[B2 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_wrk, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B3 worker', v_got, 'err:42501:not_authorised'), '[B3 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''15_055_0128_1_3'', 60, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B4 a therapy direct-service item is not non-face-to-face', v_got, 'err:22023:item_not_non_face_to_face'), '[B4 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_010_0107_1_1'', 60, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B5 a per-occasion item', v_got, 'err:22023:item_not_hourly'), '[B5 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''99_999_9999_9_9'', 60, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B6 an item not in the catalogue', v_got, 'err:22023:item_not_in_catalogue'), '[B6 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 0, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B7 zero minutes', v_got, 'err:22023:minutes_invalid'), '[B7 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 1441, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B8 more than a day', v_got, 'err:22023:minutes_invalid'), '[B8 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'', %L::date + 1)::text', v_r1, v_today));
  fails := fails || coalesce(pg_temp.pr_check('B9 a date after the report was finalised', v_got, 'err:22023:claim_date_invalid'), '[B9 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'', %L::date - 1)::text', v_r1, v_today));
  fails := fails || coalesce(pg_temp.pr_check('B10 a date before the report was first saved', v_got, 'err:22023:claim_date_invalid'), '[B10 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'', null, 73.59)::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B10b a price above the limit', v_got, 'err:22023:unit_price_above_limit'), '[B10b failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'', null, 0.004)::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B10c a price that rounds to nothing', v_got, 'err:22023:unit_price_invalid'), '[B10c failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''15_055_0128_1_3_RR'', 60, ''ndia_requested'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B11 REPW on a report the NDIA did not request', v_got, 'err:22023:report_not_ndia_requested'), '[B11 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''phone'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B12 an unknown kind', v_got, 'err:22023:kind_invalid'), '[B12 failure (message had a NULL part)]');

  -- B12b: an organisation that is not a verified NDIS provider cannot claim (the claim registration gate)
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 90, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B12b an unverified provider', v_got, 'err:42501:'), '[B12b failure (message had a NULL part)]');
  if exists (select 1 from public.provider_reports where id = v_r1 and claim_id is not null) then
    fails := fails || coalesce('[B12c a refused claim left the report billed] ', '[B12c failure (message had a NULL part)]');
  end if;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_ta, 'ndis', 'registered', now());

  -- B13: NF2F on a core item the catalogue marks non-face-to-face: 90 minutes at the national limit. The participant is
  -- remote, but the organisation has no site recorded, so the claim is national (where the provider is), not remote.
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 90, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B13 bill 90 minutes NF2F', v_got, 'ok:'), '[B13 failure (message had a NULL part)]');
  v_claim := nullif(substr(v_got, 4), '')::uuid;
  select c.tenant_id, c.client_id, c.support_item_number, c.claim_type, c.delivery_mode, c.quantity, c.hours, c.unit_price, c.total,
         c.status, c.claim_date, c.supports_delivered_from, c.supports_delivered_to, c.notes
    into v_row from public.ndis_claims c where c.id = v_claim;
  if v_row.tenant_id is distinct from v_ta or v_row.client_id is distinct from v_ca or v_row.support_item_number is distinct from '01_011_0107_1_1'
     or v_row.claim_type is distinct from 'NF2F' or v_row.delivery_mode is distinct from 'non_face_to_face'
     or v_row.quantity is distinct from 1.5 or v_row.hours is distinct from 1.5 or v_row.unit_price is distinct from 73.58
     or v_row.total is distinct from 110.37 or v_row.status is distinct from 'draft' or v_row.claim_date is distinct from v_today
     or v_row.supports_delivered_from is distinct from v_today or v_row.supports_delivered_to is distinct from v_today
     or coalesce(v_row.notes, '') not like 'Report writing: Progress report (90 minutes, provider report %' then
    fails := fails || coalesce('[B14 claim ' || coalesce(row_to_json(v_row)::text, 'missing') || '] ', '[B14 failure (message had a NULL part)]');
  end if;
  select claim_id, writing_minutes, billed_by into v_row from public.provider_reports where id = v_r1;
  if v_row.claim_id is distinct from v_claim or v_row.writing_minutes is distinct from 90 or v_row.billed_by is distinct from v_mgr then
    fails := fails || coalesce('[B15 report link ' || coalesce(row_to_json(v_row)::text, 'missing') || '] ', '[B15 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.audit_logs where entity_id = v_r1 and action = 'provider_report_billed' and (new_data ->> 'claim_id')::uuid = v_claim;
  if v_n is distinct from 1 then fails := fails || coalesce('[B16 bill audit rows ' || v_n || '] ', '[B16 failure (message had a NULL part)]'); end if;
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 30, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B17 a report is billed once', v_got, 'err:22023:report_already_billed'), '[B17 failure (message had a NULL part)]');
  -- B17b: the draft claim is deleted (wrong item): the time can be claimed again, and the report points at the new claim
  delete from public.ndis_claims where id = v_claim;
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'')::text', v_r1));
  fails := fails || coalesce(pg_temp.pr_check('B17b re-bill after the draft claim was deleted', v_got, 'ok:'), '[B17b failure (message had a NULL part)]');
  select claim_id, writing_minutes into v_row from public.provider_reports where id = v_r1;
  if v_row.claim_id is distinct from nullif(substr(v_got, 4), '')::uuid or v_row.writing_minutes is distinct from 60 then
    fails := fails || coalesce('[B17c re-billed link ' || coalesce(row_to_json(v_row)::text, 'missing') || '] ', '[B17c failure (message had a NULL part)]');
  end if;
  -- B17d: once the claim is exported (the bulk-claim export stamps these and leaves status 'draft'), it cannot be
  -- deleted, so the report can never be billed a second time
  v_claim := v_row.claim_id;
  update public.ndis_claims set claim_reference = 'CLM-PRR-TEST', payment_status = 'pending' where id = v_claim;
  begin
    delete from public.ndis_claims where id = v_claim;
    fails := fails || coalesce('[B17d an exported report claim was deleted] ', '[B17d failure (message had a NULL part)]');
  exception when others then
    if sqlstate is distinct from '42501' or sqlerrm not like 'submitted claims carry a 7-year statutory retention period%' then
      fails := fails || coalesce('[B17d unexpected: ' || sqlstate || ' ' || sqlerrm || '] ', '[B17d failure (message had a NULL part)]');
    end if;
  end;
  if not exists (select 1 from public.provider_reports where id = v_r1 and claim_id = v_claim) then
    fails := fails || coalesce('[B17e the report lost its exported claim] ', '[B17e failure (message had a NULL part)]');
  end if;

  -- B18: REPW on an NDIA-requested report, on the discipline's NDIA Requested Reports line, at a price given below the limit
  v_got := pg_temp.pr_try('authenticated', v_adm, format('select public.finalise_provider_report(%L)::text', v_r2));
  fails := fails || coalesce(pg_temp.pr_check('B18 finalise the NDIA-requested report', v_got, 'ok:'), '[B18 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_adm, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''ndia_requested'')::text', v_r2));
  fails := fails || coalesce(pg_temp.pr_check('B19 REPW on an ordinary item', v_got, 'err:22023:item_not_ndia_requested_report'), '[B19 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_adm, format('select public.bill_provider_report(%L, ''15_055_0128_1_3_RR'', 45, ''ndia_requested'', %L::date, 150)::text', v_r2, v_today));
  fails := fails || coalesce(pg_temp.pr_check('B20 bill 45 minutes REPW', v_got, 'ok:'), '[B20 failure (message had a NULL part)]');
  v_claim := nullif(substr(v_got, 4), '')::uuid;
  select c.claim_type, c.quantity, c.unit_price, c.total, c.claim_date, c.delivery_mode into v_row from public.ndis_claims c where c.id = v_claim;
  if v_row.claim_type is distinct from 'REPW' or v_row.quantity is distinct from 0.75 or v_row.unit_price is distinct from 150
     or v_row.total is distinct from 112.50 or v_row.claim_date is distinct from v_today or v_row.delivery_mode is distinct from 'non_face_to_face' then
    fails := fails || coalesce('[B21 REPW claim ' || coalesce(row_to_json(v_row)::text, 'missing') || '] ', '[B21 failure (message had a NULL part)]');
  end if;

  -- B22: NF2F on a therapy discipline's own non-face-to-face line. The organisation's only site is in Halls Creek (very
  -- remote), so that is where the claim is priced.
  insert into public.locations (tenant_id, name, suburb, state, postcode, is_active) values (v_ta, 'PRR Halls Creek office', 'Halls Creek', 'WA', '6770', true);
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, 'null', v_ca, 'null', 'OT report', '[]', 'false', 'null'));
  v_r5 := nullif(substr(v_got, 4), '')::uuid;
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.finalise_provider_report(%L)::text', v_r5));
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_661_0128_1_3_NF'', 20, ''non_face_to_face'')::text', v_r5));
  fails := fails || coalesce(pg_temp.pr_check('B22 NF2F on an _NF line', v_got, 'ok:'), '[B22 failure (message had a NULL part)]');
  v_claim := nullif(substr(v_got, 4), '')::uuid;
  select c.claim_type, c.quantity, c.unit_price, c.total into v_row from public.ndis_claims c where c.id = v_claim;
  if v_row.claim_type is distinct from 'NF2F' or v_row.quantity is distinct from 0.33 or v_row.unit_price is distinct from 290.99 or v_row.total is distinct from 96.03 then
    fails := fails || coalesce('[B23 _NF claim ' || coalesce(row_to_json(v_row)::text, 'missing') || '] ', '[B23 failure (message had a NULL part)]');
  end if;

  -- B24: an aged-care client's report cannot become an NDIS claim
  v_got := pg_temp.pr_try('authenticated', v_mgr, format(v_save, 'null', v_cag, 'null', 'Aged report', '[]', 'false', 'null'));
  v_rag := nullif(substr(v_got, 4), '')::uuid;
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.finalise_provider_report(%L)::text', v_rag));
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('select public.bill_provider_report(%L, ''01_011_0107_1_1'', 60, ''non_face_to_face'')::text', v_rag));
  fails := fails || coalesce(pg_temp.pr_check('B24 an aged-care client', v_got, 'err:22023:client_not_ndis'), '[B24 failure (message had a NULL part)]');

  -- B25: another organisation's staff still see none of it
  v_got := pg_temp.pr_try('authenticated', v_mgrb, format('select count(*)::text from public.provider_reports where id in (%L, %L)', v_r1, v_r2));
  fails := fails || coalesce(pg_temp.pr_check('B25 manager B reads none', v_got, 'ok:0'), '[B25 failure (message had a NULL part)]');

  -- A: audit look-alikes, helpers and anon
  v_got := pg_temp.pr_try('authenticated', v_mgr, format('insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id) values (%L, %L, ''provider_report_billed'', ''provider_report'', %L) returning id::text', v_ta, v_mgr, v_r4));
  fails := fails || coalesce(pg_temp.pr_check('A1 a look-alike billing audit row', v_got, 'err:42501:'), '[A1 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, 'select public._provider_report_actor()::text');
  fails := fails || coalesce(pg_temp.pr_check('A2 the actor helper is not callable', v_got, 'err:42501:'), '[A2 failure (message had a NULL part)]');
  v_got := pg_temp.pr_try('authenticated', v_mgr, 'select public._provider_report_recommendations_ok(''[]''::jsonb)::text');
  fails := fails || coalesce(pg_temp.pr_check('A3 the recommendations helper is not callable', v_got, 'err:42501:'), '[A3 failure (message had a NULL part)]');
  select count(*) into v_n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('save_provider_report', 'finalise_provider_report', 'delete_provider_report',
                                               'bill_provider_report', '_provider_report_actor', '_provider_report_recommendations_ok')
     and has_function_privilege('anon', p.oid, 'execute');
  if v_n is distinct from 0 then fails := fails || coalesce('[A4 anon can execute ' || v_n || ' provider report function(s)] ', '[A4 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then
    raise exception 'provider reports regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'provider reports regression: all checks passed';
end $$;

rollback;
