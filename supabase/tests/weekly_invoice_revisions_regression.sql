-- Weekly invoice dispute → revert to draft → correct → re-issue (20260929090100). Runs in CI against a
-- database built from migrations; everything is rolled back.
--
-- Pins:
--   R1  a plain update can't take an issued weekly invoice back to draft; only a DISPUTED one reopens
--   R2  workers can't dispute, reopen, correct or re-issue
--   R3  dispute_weekly_invoice records the reason; a plain status update to 'disputed' is logged too
--   R4  reopen keeps the number, lines and shifts, and reports submitted NDIS claims loudly
--   R5  a reopened draft never collects new shifts: a same participant/week/payer shift goes on a
--       supplementary draft, and the finaliser / Issue now never issue the reopened draft
--   R6  corrections: quantity/rate change and line removal, with reasons; bad input refused
--   R7  a line removed by staff is not re-billed by the sweeper, but staff can bill it deliberately
--   R8  re-issue: <base>-01 then <base>-02, no fresh number consumed, totals and history recorded
--   R9  NDIS: draft claims follow the corrected lines, a removed line's draft claim is deleted, a
--       submitted claim is never changed and is reported
--   R10 plan-manager review goes back to pending on re-issue
--   R11 an invoice with no lines left can't be re-issued
--   R12 invoice_revisions is append-only and client-read-only; new functions are hardened

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_emp_user uuid;
  v_a uuid; v_b uuid; v_pa uuid; v_pb uuid;
  v_item text := '01_011_0107_1_1';
  v_today date := current_date;
  w2 date;
  s1 uuid; s2 uuid; s3 uuid; s4 uuid; s_b uuid;
  inv_a uuid; inv_b uuid; inv_sup uuid; v_base text; v_num text;
  c1 uuid; c2 uuid; c4 uuid;
  j jsonb; n int; v numeric; v_txt text;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('WRV', 'wrv-' || substr(md5(random()::text),1,8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  v_mgr := gen_random_uuid(); v_emp_user := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'wrv-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp_user]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'WRV Manager'), (v_emp_user, v_t, 'WRV Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_emp_user, 'employee') on conflict do nothing;

  w2 := public.billing_week_start(v_today) - 14;

  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'WRV Alice', 'ndis', 'ndia_managed') returning id into v_a;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'WRV Bob', 'ndis', 'plan_managed') returning id into v_b;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_a, 'ndis', 'ndis', 'active', w2 - 30, v_today + 300, 100000) returning id into v_pa;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget, plan_manager)
  values (v_t, v_b, 'ndis', 'ndis', 'active', w2 - 30, v_today + 300, 100000, 'WRV Plan Managers') returning id into v_pb;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pa, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture'),
         (v_t, v_pb, v_b, 1, 'ndis.plan_managed', 'ndis', 'plan_managed', 'active', w2 - 30, 'regression fixture');

  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2 + 1, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s2;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2 + 2, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s4;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_b, v_pb, w2 + 1, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s_b;

  perform public.bill_completed_shift(s1, null);
  perform public.bill_completed_shift(s2, null);
  perform public.bill_completed_shift(s4, null);
  perform public.bill_completed_shift(s_b, null);
  inv_a := public.shift_invoice_id(s1);
  inv_b := public.shift_invoice_id(s_b);
  perform public.finalize_weekly_invoices(5000);
  select invoice_number into v_base from public.invoices where id = inv_a;
  if (select status::text from public.invoices where id = inv_a) is distinct from 'approved' or coalesce(v_base !~ '^NDIS-\d+$', true) then
    raise exception 'fixture: weekly invoice not issued (%)', v_base;
  end if;
  select id into c1 from public.ndis_claims where shift_id = s1;
  select id into c2 from public.ndis_claims where shift_id = s2;
  select id into c4 from public.ndis_claims where shift_id = s4;
  if c1 is null or c2 is null or c4 is null then raise exception 'fixture: NDIS draft claims missing'; end if;
  -- s2's claim has been lodged with the NDIA
  update public.ndis_claims set status = 'submitted', claim_reference = 'WRV-REF-' || substr(md5(random()::text),1,6), submitted_at = now()
   where id = c2;
  -- the plan manager rejected Bob's invoice
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, decision, reasoning, decided_at)
  values (v_t, inv_b, v_b, 'rejected', 'Wrong rate', now())
  on conflict (invoice_id) do update set decision = 'rejected', reasoning = 'Wrong rate', decided_at = now();

  -- ---- R1 / R2 --------------------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    update public.invoices set status = 'draft' where id = inv_a;
    fails := fails || coalesce('[R1a approved -> draft by plain update] ', '[weekly_invoice_revisions_regression.sql:97 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'WEEKLY_INVOICE_ISSUED%' then fails := fails || coalesce('[R1a unexpected: ' || sqlerrm || '] ', '[weekly_invoice_revisions_regression.sql:99 failure (message had a NULL part)]'); end if;
  end;
  begin
    perform public.reopen_weekly_invoice(inv_a, 'not disputed yet');
    fails := fails || coalesce('[R1b an undisputed invoice was reopened] ', '[weekly_invoice_revisions_regression.sql:103 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Only a disputed weekly invoice%' then fails := fails || coalesce('[R1b unexpected: ' || sqlerrm || '] ', '[weekly_invoice_revisions_regression.sql:105 failure (message had a NULL part)]'); end if;
  end;
  begin
    update public.invoices set invoice_number = 'HACK-1' where id = inv_a;
    fails := fails || coalesce('[R1c a weekly invoice was renumbered from the app] ', '[weekly_invoice_revisions_regression.sql:109 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  begin
    perform public.dispute_weekly_invoice(inv_a, 'worker dispute');
    fails := fails || coalesce('[R2a a worker disputed an invoice] ', '[weekly_invoice_revisions_regression.sql:114 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- ---- R3 dispute --------------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.dispute_weekly_invoice(inv_a, 'no');
    fails := fails || coalesce('[R3a dispute without a reason] ', '[weekly_invoice_revisions_regression.sql:121 failure (message had a NULL part)]');
  exception when others then null; end;
  j := public.dispute_weekly_invoice(inv_a, 'Participant says Monday was 1 hour, not 2');
  update public.invoices set status = 'disputed' where id = inv_b;       -- a plain update (e.g. Finance, portal query)
  perform set_config('role', 'postgres', true); reset role;
  if (select status::text from public.invoices where id = inv_a) is distinct from 'disputed' then fails := fails || coalesce('[R3b not disputed] ', '[weekly_invoice_revisions_regression.sql:126 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.invoice_revisions where invoice_id = inv_a and event = 'disputed'
                  and reason = 'Participant says Monday was 1 hour, not 2' and actor = v_mgr) then
    fails := fails || coalesce('[R3c dispute reason/actor not recorded] ', '[weekly_invoice_revisions_regression.sql:129 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.invoice_revisions where invoice_id = inv_b and event = 'disputed') then
    fails := fails || coalesce('[R3d a plain dispute was not logged] ', '[weekly_invoice_revisions_regression.sql:132 failure (message had a NULL part)]');
  end if;

  -- ---- R4 reopen ------------------------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  begin
    perform public.reopen_weekly_invoice(inv_a, 'worker reopen');
    fails := fails || coalesce('[R2b a worker reopened an invoice] ', '[weekly_invoice_revisions_regression.sql:140 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.reopen_weekly_invoice(inv_a, 'Correcting hours after participant query');
  perform public.reopen_weekly_invoice(inv_b, 'Plan manager rejected the rate');
  perform set_config('role', 'postgres', true); reset role;
  if (select status::text from public.invoices where id = inv_a) is distinct from 'draft'
     or (select invoice_number from public.invoices where id = inv_a) is distinct from v_base
     or (select reopened_at from public.invoices where id = inv_a) is null
     or (select base_invoice_number from public.invoices where id = inv_a) is distinct from v_base then
    fails := fails || coalesce('[R4a reopen state] ', '[weekly_invoice_revisions_regression.sql:150 failure (message had a NULL part)]');
  end if;
  if (j->>'locked_claims')::int is distinct from 1 or coalesce(j->>'message', '') not like '%will NOT be changed%'
     or j->>'next_number' is distinct from v_base || '-01' then
    fails := fails || coalesce('[R4b reopen response ' || j::text || '] ', '[weekly_invoice_revisions_regression.sql:154 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.notifications where tenant_id = v_t and user_id = v_mgr
                  and title = 'Disputed invoice has submitted NDIS claims') then
    fails := fails || coalesce('[R4c submitted claims not notified] ', '[weekly_invoice_revisions_regression.sql:158 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.invoice_line_items where invoice_id = inv_a;
  if n <> 3 or public.shift_invoice_id(s1) is distinct from inv_a then fails := fails || coalesce('[R4d lines/shift links lost on reopen] ', '[weekly_invoice_revisions_regression.sql:161 failure (message had a NULL part)]'); end if;

  -- ---- R5 no new shifts on a reopened draft ---------------------------------------------------------------
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2 + 3, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s3;
  perform public.bill_unbilled_completed_shifts(500);
  inv_sup := public.shift_invoice_id(s3);
  if inv_sup is null or inv_sup = inv_a then fails := fails || coalesce('[R5a same-week shift was absorbed by the reopened invoice] ', '[weekly_invoice_revisions_regression.sql:168 failure (message had a NULL part)]'); end if;
  select count(*) into n from public.invoice_line_items where invoice_id = inv_a;
  if n <> 3 then fails := fails || coalesce('[R5b reopened invoice line count changed to ' || n || '] ', '[weekly_invoice_revisions_regression.sql:170 failure (message had a NULL part)]'); end if;
  perform public.finalize_weekly_invoices(5000);
  if (select status::text from public.invoices where id = inv_a) is distinct from 'draft' then fails := fails || coalesce('[R5c the finaliser issued a reopened draft] ', '[weekly_invoice_revisions_regression.sql:172 failure (message had a NULL part)]'); end if;
  if (select status::text from public.invoices where id = inv_sup) is distinct from 'approved' then fails := fails || coalesce('[R5d supplementary draft not issued] ', '[weekly_invoice_revisions_regression.sql:173 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.issue_weekly_invoices(array[inv_a]);
  if (j->>'issued')::int is distinct from 0 or j->'results'->0->>'reason' is distinct from 'reopened_use_reissue' then
    fails := fails || coalesce('[R5e Issue now on a reopened draft: ' || j::text || '] ', '[weekly_invoice_revisions_regression.sql:178 failure (message had a NULL part)]');
  end if;
  j := public.approve_shift_invoices(array[inv_a]);
  if (j->>'approved')::int is distinct from 0 then fails := fails || coalesce('[R5f approve_shift_invoices issued a reopened draft] ', '[weekly_invoice_revisions_regression.sql:181 failure (message had a NULL part)]'); end if;
  begin
    update public.invoices set status = 'approved' where id = inv_a;
    fails := fails || coalesce('[R5g a reopened draft was approved by plain update] ', '[weekly_invoice_revisions_regression.sql:184 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'WEEKLY_INVOICE_REOPENED%' then fails := fails || coalesce('[R5g unexpected: ' || sqlerrm || '] ', '[weekly_invoice_revisions_regression.sql:186 failure (message had a NULL part)]'); end if;
  end;

  -- ---- R6 corrections ----------------------------------------------------------------------------------------
  begin
    perform public.correct_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s1), 0, 100, 'zero quantity');
    fails := fails || coalesce('[R6a zero quantity accepted] ', '[weekly_invoice_revisions_regression.sql:192 failure (message had a NULL part)]');
  exception when others then null; end;
  begin
    perform public.correct_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s3), 1, 90, 'issued invoice line');
    fails := fails || coalesce('[R6b a line on an issued invoice was corrected] ', '[weekly_invoice_revisions_regression.sql:196 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  begin
    perform public.correct_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s1), 1, 100, 'worker edit');
    fails := fails || coalesce('[R2c a worker corrected a line] ', '[weekly_invoice_revisions_regression.sql:201 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.correct_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s1), 1, 100, 'Monday was 1 hour');
  if (j->>'line_total_after')::numeric is distinct from 100 or (j->>'line_total_before')::numeric is distinct from 200 then fails := fails || coalesce('[R6c correction ' || j::text || '] ', '[weekly_invoice_revisions_regression.sql:205 failure (message had a NULL part)]'); end if;
  perform public.correct_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s2), 0.5, 100, 'Tuesday was 30 minutes');
  j := public.remove_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s4), 'Wednesday shift did not happen');
  perform set_config('role', 'postgres', true); reset role;
  if (select total from public.invoices where id = inv_a) is distinct from 150 then
    fails := fails || coalesce('[R6d draft total ' || (select total from public.invoices where id = inv_a) || ' <> 150] ', '[weekly_invoice_revisions_regression.sql:210 failure (message had a NULL part)]');
  end if;
  if public.shift_invoice_id(s4) is not null
     or not exists (select 1 from public.invoice_shift_links where shift_id = s4 and released_reason = 'removed_by_staff') then
    fails := fails || coalesce('[R6e removed line did not release its shift as removed_by_staff] ', '[weekly_invoice_revisions_regression.sql:214 failure (message had a NULL part)]');
  end if;

  -- ---- R7 the sweeper leaves a removed shift alone -----------------------------------------------------------
  perform public.bill_unbilled_completed_shifts(500);
  if public.shift_invoice_id(s4) is not null then fails := fails || coalesce('[R7a the sweeper re-billed a shift staff removed] ', '[weekly_invoice_revisions_regression.sql:219 failure (message had a NULL part)]'); end if;
  j := public.bill_completed_shift(s4, null);
  if coalesce((j->>'billed')::boolean, true) or j->>'reason' is distinct from 'removed_by_staff' then fails := fails || coalesce('[R7b automatic bill of a removed shift: ' || j::text || '] ', '[weekly_invoice_revisions_regression.sql:221 failure (message had a NULL part)]'); end if;

  -- ---- R8 / R9 / R10 re-issue ----------------------------------------------------------------------------------
  select last_value into v from public.invoice_counters where tenant_id = v_t and prefix = 'NDIS';
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  begin
    perform public.reissue_weekly_invoice(inv_a, 'worker reissue');
    fails := fails || coalesce('[R2d a worker re-issued an invoice] ', '[weekly_invoice_revisions_regression.sql:229 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.reissue_weekly_invoice(inv_a, 'Hours agreed with the participant');
  perform public.reissue_weekly_invoice(inv_b, 'Rate corrected with the plan manager');
  perform set_config('role', 'postgres', true); reset role;
  select invoice_number into v_num from public.invoices where id = inv_a;
  if v_num is distinct from v_base || '-01' or (select status::text from public.invoices where id = inv_a) is distinct from 'approved'
     or (select revision from public.invoices where id = inv_a) is distinct from 1
     or (select reopened_at from public.invoices where id = inv_a) is not null
     or not coalesce((select is_locked from public.invoices where id = inv_a), false)
     or (select total from public.invoices where id = inv_a) is distinct from 150 then
    fails := fails || coalesce('[R8a re-issue state ' || coalesce(v_num, 'null') || '] ', '[weekly_invoice_revisions_regression.sql:241 failure (message had a NULL part)]');
  end if;
  if (j->>'total_before')::numeric is distinct from 400 or (j->>'total')::numeric is distinct from 150 then fails := fails || coalesce('[R8b totals ' || j::text || '] ', '[weekly_invoice_revisions_regression.sql:243 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.invoice_revisions where invoice_id = inv_a and event = 'reissued'
                  and number_before = v_base and number_after = v_base || '-01' and total_before = 400 and total_after = 150
                  and actor = v_mgr and reason = 'Hours agreed with the participant') then
    fails := fails || coalesce('[R8c re-issue history] ', '[weekly_invoice_revisions_regression.sql:247 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.invoice_revisions where invoice_id = inv_a;
  if n <> 6 then fails := fails || coalesce('[R8d expected 6 history rows (dispute, reopen, 2 corrections, removal, re-issue), got ' || n || '] ', '[weekly_invoice_revisions_regression.sql:250 failure (message had a NULL part)]'); end if;

  if (select quantity from public.ndis_claims where id = c1) is distinct from 1 or (select total from public.ndis_claims where id = c1) is distinct from 100
     or (select invoice_id from public.ndis_claims where id = c1) is distinct from inv_a then
    fails := fails || coalesce('[R9a draft claim did not follow the corrected line] ', '[weekly_invoice_revisions_regression.sql:254 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ndis_claims where id = c4) then fails := fails || coalesce('[R9b removed line''s draft claim kept] ', '[weekly_invoice_revisions_regression.sql:256 failure (message had a NULL part)]'); end if;
  if (select total from public.ndis_claims where id = c2) is distinct from 100 or (select quantity from public.ndis_claims where id = c2) is distinct from 1 then
    fails := fails || coalesce('[R9c a submitted claim was changed] ', '[weekly_invoice_revisions_regression.sql:258 failure (message had a NULL part)]');
  end if;
  if jsonb_array_length(j->'claims_not_changed') is distinct from 1 or j->'claims_not_changed'->0->>'claim_id' is distinct from c2::text
     or coalesce(jsonb_array_length(j->'warnings'), 0) < 1 then
    fails := fails || coalesce('[R9d submitted-claim mismatch not reported: ' || j::text || '] ', '[weekly_invoice_revisions_regression.sql:262 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.notifications where tenant_id = v_t and user_id = v_mgr
                  and title = format('Re-issued invoice %s needs attention', v_base || '-01')) then
    fails := fails || coalesce('[R9e managers not told about the unchanged submitted claim] ', '[weekly_invoice_revisions_regression.sql:266 failure (message had a NULL part)]');
  end if;
  if (select decision from public.pm_invoice_reviews where invoice_id = inv_b) is distinct from 'pending'
     or coalesce((select reasoning from public.pm_invoice_reviews where invoice_id = inv_b) not like '%Re-issued as%', true) then
    fails := fails || coalesce('[R10 plan-manager review not back to pending] ', '[weekly_invoice_revisions_regression.sql:270 failure (message had a NULL part)]');
  end if;

  -- second revision: -02 on the same base
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.dispute_weekly_invoice(inv_a, 'Second query from the participant');
  perform public.reopen_weekly_invoice(inv_a, 'Re-checking Tuesday');
  j := public.reissue_weekly_invoice(inv_a, 'No change needed after all');
  if j->>'invoice_number' is distinct from v_base || '-02' or (j->>'revision')::int is distinct from 2 then fails := fails || coalesce('[R8e second revision ' || j::text || '] ', '[weekly_invoice_revisions_regression.sql:279 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role; if (select last_value from public.invoice_counters where tenant_id = v_t and prefix = 'NDIS') is distinct from v then
    fails := fails || coalesce('[R8f a re-issue consumed a fresh invoice number] ', '[weekly_invoice_revisions_regression.sql:281 failure (message had a NULL part)]');
  end if; perform set_config('role', 'authenticated', true);

  -- R7c staff can still bill the removed shift deliberately
  j := public.bill_selected_shifts(array[s4]);
  perform set_config('role', 'postgres', true); reset role;
  if public.shift_invoice_id(s4) is null or public.shift_invoice_id(s4) = inv_a then
    fails := fails || coalesce('[R7c staff could not re-bill the removed shift onto a collecting draft: ' || j::text || '] ', '[weekly_invoice_revisions_regression.sql:288 failure (message had a NULL part)]');
  end if;

  -- ---- R11 nothing left to re-issue ----------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.dispute_weekly_invoice(inv_sup, 'Shift was cancelled by the family');
  perform public.reopen_weekly_invoice(inv_sup, 'Removing the cancelled shift');
  perform public.remove_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s3), 'Cancelled by the family');
  begin
    perform public.reissue_weekly_invoice(inv_sup, 'Nothing left');
    fails := fails || coalesce('[R11 an empty invoice was re-issued] ', '[weekly_invoice_revisions_regression.sql:299 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%no billable lines%' then fails := fails || coalesce('[R11 unexpected: ' || sqlerrm || '] ', '[weekly_invoice_revisions_regression.sql:301 failure (message had a NULL part)]'); end if;
  end;

  -- ---- R12 history and hardening ---------------------------------------------------------------------------------
  begin
    insert into public.invoice_revisions (tenant_id, invoice_id, event, revision) values (v_t, inv_a, 'reissued', 9);
    fails := fails || coalesce('[R12a a client wrote invoice_revisions] ', '[weekly_invoice_revisions_regression.sql:307 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;
  begin
    update public.invoice_revisions set reason = 'rewritten' where invoice_id = inv_a;
    fails := fails || coalesce('[R12b invoice_revisions was edited] ', '[weekly_invoice_revisions_regression.sql:312 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  select string_agg(p.oid::regprocedure::text, ', ') into v_txt
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('dispute_weekly_invoice', 'reopen_weekly_invoice', 'correct_weekly_invoice_line',
                      'remove_weekly_invoice_line', 'reissue_weekly_invoice')
    and (p.provolatile <> 'v' or not p.prosecdef or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')
         or has_function_privilege('anon', p.oid, 'execute'));
  if v_txt is not null then fails := fails || coalesce('[R12c not volatile/definer/search_path or anon-executable: ' || v_txt || '] ', '[weekly_invoice_revisions_regression.sql:321 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from pg_trigger where tgrelid = 'public.invoice_revisions'::regclass and tgname = 'trg_auditor_read_only') then
    fails := fails || coalesce('[R12d invoice_revisions has no auditor write block] ', '[weekly_invoice_revisions_regression.sql:323 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'weekly_invoice_revisions_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'weekly_invoice_revisions_regression PASS';
end $$;

rollback;
