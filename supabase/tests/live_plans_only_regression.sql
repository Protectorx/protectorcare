-- Billing counts only plans that are live on the shift's date (Q40, 20261225110200_live_plans_only.sql).
--
-- A cancelled plan never bills (its shifts bill to the plan that replaces it); an expired or under-review plan
-- bills only the dates before it stopped; a plan that stops being live ends its classification, so later
-- shifts are not claimable; claims and invoices already made against a cancelled plan stay and staff are told.
-- Each check fails if a rule stops holding.

\set ON_ERROR_STOP on
begin;
-- trg_care_plan_engagement_classification is a deferred constraint trigger (it runs at commit); this suite rolls
-- back, so it runs each one when its statement ends instead.
set constraints all immediate;

do $$
declare
  v_t uuid; v_adm uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid();
  c1 uuid := gen_random_uuid(); c2 uuid := gen_random_uuid(); c3 uuid := gen_random_uuid(); c4 uuid := gen_random_uuid();
  c5 uuid := gen_random_uuid(); p8 uuid; s6 uuid := gen_random_uuid(); c6 uuid := gen_random_uuid(); p9 uuid; v_wk uuid; v_txt text;
  c7 uuid := gen_random_uuid(); p10 uuid; s7 uuid := gen_random_uuid();
  c8 uuid := gen_random_uuid(); p11 uuid; p12 uuid; s8 uuid := gen_random_uuid(); v_wk2 uuid; s9 uuid := gen_random_uuid();
  c9 uuid := gen_random_uuid(); p13 uuid; s10 uuid := gen_random_uuid();
  p1 uuid; p2 uuid; p3 uuid; p4 uuid; p5 uuid; p6 uuid; p7 uuid;
  s1 uuid := gen_random_uuid(); s1b uuid := gen_random_uuid(); s3a uuid := gen_random_uuid(); s3b uuid := gen_random_uuid();
  s4a uuid := gen_random_uuid(); s4b uuid := gen_random_uuid(); s5 uuid := gen_random_uuid();
  v_ec uuid; v_inv uuid; v_claim uuid; j jsonb; n int; v_today date := current_date;
  fails text := '';
begin
  -- ---- fixtures ---------------------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('LPO', 'lpo-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  -- the organisation's date is the database's here, so "today" below is the day a plan stops
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into auth.users (id, aud, role, email, created_at, updated_at)
  select u, 'authenticated', 'authenticated', 'lpo-' || u || '@lpo.test', now(), now() from unnest(array[v_adm, v_mgr]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_adm, v_t, 'LPO Admin'), (v_mgr, v_t, 'LPO Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_adm, 'company_admin'), (v_mgr, 'manager') on conflict do nothing;
  insert into public.clients (id, tenant_id, name, segment) values
    (c1, v_t, 'Casey Client', 'ndis'), (c2, v_t, 'Eddie Expired', 'ndis'), (c3, v_t, 'Una Review', 'ndis'), (c4, v_t, 'Pat Pending', 'ndis');
  -- each plan live from 60 days ago to 300 days ahead, NDIA managed (classified active)
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c1, 'ndis', 'ndis', 'ndia_managed', v_today - 60, v_today + 300, 'active', 'active') returning id into p1;
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c2, 'ndis', 'ndis', 'ndia_managed', v_today - 60, v_today + 300, 'active', 'active') returning id into p3;
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c3, 'ndis', 'ndis', 'ndia_managed', v_today - 60, v_today + 300, 'active', 'active') returning id into p4;
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c4, 'ndis', 'ndis', 'ndia_managed', v_today - 60, v_today + 300, 'active', 'active') returning id into p5;
  -- a second plan for c4 awaiting review (not approved)
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c4, 'ndis', 'ndis', 'plan_managed', v_today - 60, v_today + 300, 'active', 'pending_review') returning id into p6;
  -- a plan for c1 that has not started yet
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c1, 'ndis', 'ndis', 'ndia_managed', v_today + 400, v_today + 700, 'active', 'active') returning id into p7;
  set local session_replication_role = replica;
  insert into public.client_shifts (id, tenant_id, client_id, shift_date, start_time, end_time, status, segment, care_plan_id) values
    (s1, v_t, c1, v_today - 10, '09:00', '11:00', 'completed', 'ndis', null),
    (s1b, v_t, c1, v_today - 9, '09:00', '11:00', 'completed', 'ndis', p1),
    (s3a, v_t, c2, v_today - 10, '09:00', '11:00', 'completed', 'ndis', null),
    (s3b, v_t, c2, v_today + 5, '09:00', '11:00', 'scheduled', 'ndis', null),
    (s4a, v_t, c3, v_today - 10, '09:00', '11:00', 'completed', 'ndis', null),
    (s4b, v_t, c3, v_today + 5, '09:00', '11:00', 'scheduled', 'ndis', null),
    (s5, v_t, c4, v_today - 10, '09:00', '11:00', 'completed', 'ndis', null);
  set local session_replication_role = origin;

  -- sanity: before anything changes, each resolves to its own plan
  if public.resolve_shift_engagement(s1)->>'care_plan_id' is distinct from p1::text
     or public.resolve_shift_engagement(s3b)->>'care_plan_id' is distinct from p3::text then
    fails := fails || coalesce(format('[A0 the live plans did not resolve: %s / %s] ', public.resolve_shift_engagement(s1), public.resolve_shift_engagement(s3b)), '[live_plans_only_regression.sql:68 failure (message had a NULL part)]');
  end if;
  -- K1: a plan awaiting review is not counted (c4 is not ambiguous)
  if public.resolve_shift_engagement(s5)->>'care_plan_id' is distinct from p5::text then
    fails := fails || coalesce(format('[K1 a plan awaiting review was counted: %s] ', public.resolve_shift_engagement(s5)), '[live_plans_only_regression.sql:72 failure (message had a NULL part)]');
  end if;

  -- an invoice and a claim already made against p1, before it is cancelled
  select id into v_ec from public.engagement_classifications where care_plan_id = p1 and effective_to is null;
  if v_ec is null then
    fails := fails || coalesce('[A1 the live plan p1 has no open classification] ', '[live_plans_only_regression.sql:78 failure (message had a NULL part)]');
  end if;
  set local session_replication_role = replica;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id, engagement_classification_id)
  values (v_t, 'LPO-1', 'sent', 100, 0, 100, 'client_shift', s1b, v_ec) returning id into v_inv;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, status, shift_id, engagement_classification_id)
  values (v_t, c1, '01_011_0107_1_1', 'draft', s1b, v_ec) returning id into v_claim;
  set local session_replication_role = origin;

  -- ---- C: the only plan cancelled -----------------------------------------------------------------------------
  update public.care_plans set status = 'cancelled' where id = p1;
  j := public.resolve_shift_engagement(s1);
  if coalesce((j->>'resolved')::boolean, true) or j->>'reason' is distinct from 'no_live_engagement_for_service_date'
     or not (j->'plans_not_live' @> jsonb_build_array(jsonb_build_object('care_plan_id', p1, 'status', 'cancelled'))) then
    fails := fails || coalesce(format('[C1 a shift whose only plan is cancelled: %s] ', j), '[live_plans_only_regression.sql:92 failure (message had a NULL part)]');
  end if;
  -- C2: a shift bound to the cancelled plan is refused, with the reason
  j := public.resolve_shift_engagement(s1b);
  if coalesce((j->>'resolved')::boolean, true) or j->>'reason' is distinct from 'care_plan_cancelled' then
    fails := fails || coalesce(format('[C2 a shift bound to a cancelled plan: %s] ', j), '[live_plans_only_regression.sql:97 failure (message had a NULL part)]');
  end if;
  -- C3: the cancelled plan's classification has ended (nothing after yesterday is claimable on it)
  if exists (select 1 from public.engagement_classifications where care_plan_id = p1 and effective_to is null)
     or coalesce((public.resolve_engagement_config(p1, v_today + 5)->>'claimable')::boolean, false) then
    fails := fails || coalesce('[C3 a cancelled plan still has an open classification, or is claimable after it stopped] ', '[live_plans_only_regression.sql:102 failure (message had a NULL part)]');
  end if;
  -- C4: what was already billed stays, and the admin and the manager are told once
  if (select status::text from public.invoices where id = v_inv) is distinct from 'sent'
     or (select status from public.ndis_claims where id = v_claim) is distinct from 'draft'
     or (select engagement_classification_id from public.invoices where id = v_inv) is distinct from v_ec then
    fails := fails || coalesce('[C4 cancelling the plan changed what was already billed] ', '[live_plans_only_regression.sql:108 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.notifications
   where tenant_id = v_t and title = 'A cancelled plan has billing to check' and user_id in (v_adm, v_mgr) and message like '%1 claim(s) and 1 invoice(s)%';
  if n <> 2 then
    fails := fails || coalesce(format('[C4b %s notifications about the cancelled plan, expected 2 (admin, manager)] ', n), '[live_plans_only_regression.sql:113 failure (message had a NULL part)]');
  end if;
  -- saved again as the plan form saves it (status among the fields), which runs the plan trigger again
  update public.care_plans set status = 'cancelled', notes = 'edited after cancelling' where id = p1;
  select count(*) into n from public.notifications where tenant_id = v_t and title = 'A cancelled plan has billing to check';
  if n <> 2 then
    fails := fails || coalesce(format('[C4c editing the cancelled plan notified again (%s)] ', n), '[live_plans_only_regression.sql:119 failure (message had a NULL part)]');
  end if;

  -- ---- R: cancelled and replaced over the same dates ----------------------------------------------------------
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c1, 'ndis', 'ndis', 'plan_managed', v_today - 60, v_today + 300, 'active', 'active') returning id into p2;
  j := public.resolve_shift_engagement(s1);
  if coalesce((j->>'resolved')::boolean, false) is false or j->>'care_plan_id' is distinct from p2::text then
    fails := fails || coalesce(format('[R1 a shift after its plan was cancelled and replaced: %s, expected the new plan] ', j), '[live_plans_only_regression.sql:127 failure (message had a NULL part)]');
  end if;
  if not coalesce((public.resolve_engagement_config(p2, v_today - 10)->>'claimable')::boolean, false) then
    fails := fails || coalesce('[R2 the replacing plan is not claimable] ', '[live_plans_only_regression.sql:130 failure (message had a NULL part)]');
  end if;
  -- R3: the subcontractor claim path picks the replacing plan too
  j := public._subcontractor_claim_engagement(c1, v_today - 10, '01_011_0107_1_1');
  if j->>'care_plan_id' is distinct from p2::text or j->>'problem' is not null then
    fails := fails || coalesce(format('[R3 a subcontractor claim after the plan was replaced: %s] ', j), '[live_plans_only_regression.sql:135 failure (message had a NULL part)]');
  end if;

  -- ---- E: an expired plan bills the dates before it stopped, not after -------------------------------------
  update public.care_plans set status = 'expired' where id = p3;
  -- the classification ends on the day it stopped, in the organisation's time zone
  if (select effective_to from public.engagement_classifications where care_plan_id = p3 order by version desc limit 1)
     is distinct from (now() at time zone public.tenant_tz(v_t))::date then
    fails := fails || coalesce(format('[E0 an expired plan''s classification ends %s, expected the organisation''s today] ',
      (select effective_to from public.engagement_classifications where care_plan_id = p3 order by version desc limit 1)), '[live_plans_only_regression.sql:144 failure (message had a NULL part)]');
  end if;
  if public.resolve_shift_engagement(s3a)->>'care_plan_id' is distinct from p3::text
     or not coalesce((public.resolve_engagement_config(p3, v_today - 10)->>'claimable')::boolean, false) then
    fails := fails || coalesce(format('[E1 a shift before the plan expired: %s] ', public.resolve_shift_engagement(s3a)), '[live_plans_only_regression.sql:148 failure (message had a NULL part)]');
  end if;
  j := public.resolve_shift_engagement(s3b);
  if coalesce((j->>'resolved')::boolean, true) or j->>'reason' is distinct from 'no_live_engagement_for_service_date'
     or coalesce((public.resolve_engagement_config(p3, v_today + 5)->>'claimable')::boolean, false) then
    fails := fails || coalesce(format('[E2 a shift after the plan expired: %s] ', j), '[live_plans_only_regression.sql:153 failure (message had a NULL part)]');
  end if;
  j := public._subcontractor_claim_engagement(c2, v_today - 10, '01_011_0107_1_1');
  if j->>'care_plan_id' is distinct from p3::text then
    fails := fails || coalesce(format('[E3 a subcontractor visit before the plan expired: %s] ', j), '[live_plans_only_regression.sql:157 failure (message had a NULL part)]');
  end if;
  if public._subcontractor_claim_engagement(c2, v_today + 5, '01_011_0107_1_1')->>'problem' is null then
    fails := fails || coalesce('[E4 a subcontractor visit after the plan expired was claimable] ', '[live_plans_only_regression.sql:160 failure (message had a NULL part)]');
  end if;
  -- E5: made active again, it bills again
  update public.care_plans set status = 'active' where id = p3;
  if public.resolve_shift_engagement(s3b)->>'care_plan_id' is distinct from p3::text
     or not coalesce((public.resolve_engagement_config(p3, v_today + 5)->>'claimable')::boolean, false) then
    fails := fails || coalesce(format('[E5 a plan made active again: %s, claimable %s] ', public.resolve_shift_engagement(s3b), public.resolve_engagement_config(p3, v_today + 5)->>'claimable'), '[live_plans_only_regression.sql:166 failure (message had a NULL part)]');
  end if;

  -- E6: and it is the same classification, reopened (a pause keeps what was recorded)
  if (select count(*) from public.engagement_classifications where care_plan_id = p3) <> 1
     or not exists (select 1 from public.engagement_classifications where care_plan_id = p3 and effective_to is null and ended_with_plan_status is null) then
    fails := fails || coalesce(format('[E6 a plan made active again has %s classifications, expected its one reopened] ',
      (select count(*) from public.engagement_classifications where care_plan_id = p3)), '[live_plans_only_regression.sql:173 failure (message had a NULL part)]');
  end if;

  -- E7: a plan whose classification starts after the day it pauses, live again, gets it back as it was
  insert into public.clients (id, tenant_id, name, segment) values (c5, v_t, 'Tess Today', 'ndis');
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c5, 'ndis', 'ndis', 'ndia_managed', v_today + 1, v_today + 300, 'active', 'active') returning id into p8;
  set local session_replication_role = replica;
  insert into public.client_shifts (id, tenant_id, client_id, shift_date, start_time, end_time, status, segment)
  values (s6, v_t, c5, v_today + 1, '09:00', '11:00', 'scheduled', 'ndis');
  set local session_replication_role = origin;
  update public.care_plans set status = 'under_review' where id = p8;
  if coalesce((public.resolve_shift_engagement(s6)->>'resolved')::boolean, true) then
    fails := fails || coalesce(format('[E7 a plan under review before it started billed: %s] ', public.resolve_shift_engagement(s6)), '[live_plans_only_regression.sql:186 failure (message had a NULL part)]');
  end if;
  update public.care_plans set status = 'active' where id = p8;
  if public.resolve_shift_engagement(s6)->>'care_plan_id' is distinct from p8::text
     or not coalesce((public.resolve_engagement_config(p8, v_today + 1)->>'claimable')::boolean, false)
     or (select count(*) from public.engagement_classifications where care_plan_id = p8) <> 1 then
    fails := fails || coalesce(format('[E7b a plan live again before it started: %s, classifications %s] ', public.resolve_engagement_config(p8, v_today + 1),
      (select string_agg(status || ':' || coalesce(effective_to::text, 'open'), ', ') from public.engagement_classifications where care_plan_id = p8)), '[live_plans_only_regression.sql:193 failure (message had a NULL part)]');
  end if;

  -- E8: a plan re-classified while live, then expired, still bills its earlier dates under the earlier version
  insert into public.clients (id, tenant_id, name, segment) values (c7, v_t, 'Vera Versions', 'ndis');
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c7, 'ndis', 'ndis', 'ndia_managed', v_today - 60, v_today + 300, 'active', 'active') returning id into p10;
  update public.care_plans set management_type = 'plan_managed' where id = p10;
  update public.care_plans set status = 'expired' where id = p10;
  set local session_replication_role = replica;
  insert into public.client_shifts (id, tenant_id, client_id, shift_date, start_time, end_time, status, segment)
  values (s7, v_t, c7, v_today - 10, '09:00', '11:00', 'completed', 'ndis');
  set local session_replication_role = origin;
  if public.resolve_shift_engagement(s7)->>'care_plan_id' is distinct from p10::text
     or public.resolve_engagement_config(p10, v_today - 10)->>'config_key' is distinct from 'ndis.ndia_managed'
     or not coalesce((public.resolve_engagement_config(p10, v_today - 10)->>'claimable')::boolean, false) then
    fails := fails || coalesce(format('[E8 a re-classified, then expired plan''s earlier shift: %s / %s] ', public.resolve_shift_engagement(s7),
      public.resolve_engagement_config(p10, v_today - 10)->>'config_key'), '[live_plans_only_regression.sql:210 failure (message had a NULL part)]');
  end if;

  -- ---- U: under review, like expired ------------------------------------------------------------------------
  update public.care_plans set status = 'under_review' where id = p4;
  if public.resolve_shift_engagement(s4a)->>'care_plan_id' is distinct from p4::text
     or coalesce((public.resolve_shift_engagement(s4b)->>'resolved')::boolean, true) then
    fails := fails || coalesce(format('[U1 a plan under review: before %s / after %s] ', public.resolve_shift_engagement(s4a), public.resolve_shift_engagement(s4b)), '[live_plans_only_regression.sql:217 failure (message had a NULL part)]');
  end if;

  -- ---- N: a plan cancelled before it started was never in force -----------------------------------------------
  update public.care_plans set status = 'cancelled' where id = p7;
  if exists (select 1 from public.engagement_classifications where care_plan_id = p7 and status <> 'superseded') then
    fails := fails || coalesce('[N1 a plan cancelled before it started kept a classification in force] ', '[live_plans_only_regression.sql:223 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.notifications where tenant_id = v_t and message like '%0 claim(s) and 0 invoice(s)%') then
    fails := fails || coalesce('[N2 staff were told about a cancelled plan with nothing billed] ', '[live_plans_only_regression.sql:226 failure (message had a NULL part)]');
  end if;

  -- ---- X: round-1 cases ----------------------------------------------------------------------------------------
  -- X1: an explicit classification recorded on a stopped plan doesn't make it bill after it stopped
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  perform public.set_engagement_classification(p4, 'ndis', 'self_managed', null, null, null, 'active', v_today + 1, 'set while under review');
  perform set_config('request.jwt.claims', '', true);
  if coalesce((public.resolve_shift_engagement(s4b)->>'resolved')::boolean, true) then
    fails := fails || coalesce(format('[X1 a classification set on a plan under review made it bill: %s] ', public.resolve_shift_engagement(s4b)), '[live_plans_only_regression.sql:235 failure (message had a NULL part)]');
  end if;
  -- X2: a plan expired and then cancelled still tells staff
  insert into public.clients (id, tenant_id, name, segment) values (c6, v_t, 'Xavi Twice', 'ndis');
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c6, 'ndis', 'ndis', 'ndia_managed', v_today - 60, v_today + 300, 'active', 'active') returning id into p9;
  set local session_replication_role = replica;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id, engagement_classification_id)
  values (v_t, 'LPO-2', 'sent', 50, 0, 50, 'client_shift', gen_random_uuid(),
          (select id from public.engagement_classifications where care_plan_id = p9 and effective_to is null));
  set local session_replication_role = origin;
  update public.care_plans set status = 'expired' where id = p9;
  update public.care_plans set status = 'cancelled' where id = p9;
  select count(*) into n from public.notifications where tenant_id = v_t and title = 'A cancelled plan has billing to check' and message like 'Xavi Twice%';
  if n <> 2 then
    fails := fails || coalesce(format('[X2 a plan expired then cancelled told %s people, expected 2] ', n), '[live_plans_only_regression.sql:250 failure (message had a NULL part)]');
  end if;
  -- X3: a weekly draft for a cancelled plan is held at issue
  v_wk := gen_random_uuid();
  set local session_replication_role = replica;
  insert into public.invoices (id, tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id,
                               billing_client_id, billing_week_start, billing_payer_key, billing_care_plan_id, billing_config_key)
  values (v_wk, v_t, 'LPO-W1', 'draft', 100, 0, 100, 'participant_week', v_wk, c1, date_trunc('week', v_today)::date, 'ndia', p1, 'ndis.ndia_managed');
  set local session_replication_role = origin;
  j := public._issue_weekly_invoice(v_wk, null);
  if coalesce((j->>'issued')::boolean, true) or j->>'reason' is distinct from 'care_plan_cancelled'
     or (select status::text from public.invoices where id = v_wk) is distinct from 'draft' then
    fails := fails || coalesce(format('[X3 a weekly draft of a cancelled plan: %s] ', j), '[live_plans_only_regression.sql:262 failure (message had a NULL part)]');
  end if;
  -- X4: a shift can't be bound to a cancelled plan; one bound to a plan awaiting approval doesn't bill yet
  begin
    update public.client_shifts set care_plan_id = p1 where id = s1;
    fails := fails || coalesce('[X4 a shift was bound to a cancelled plan] ', '[live_plans_only_regression.sql:267 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%was cancelled%' then fails := fails || coalesce(format('[X4 binding to a cancelled plan: %s] ', sqlerrm), '[live_plans_only_regression.sql:269 failure (message had a NULL part)]'); end if;
  end;
  -- (a plan awaiting approval can be chosen: intake rosters against it; it bills once approved)
  update public.client_shifts set care_plan_id = p6 where id = s5;
  if coalesce((public.resolve_shift_engagement(s5)->>'resolved')::boolean, true)
     or public.resolve_shift_engagement(s5)->>'reason' is distinct from 'care_plan_not_live' then
    fails := fails || coalesce(format('[X4b a shift bound to a plan awaiting approval: %s] ', public.resolve_shift_engagement(s5)), '[live_plans_only_regression.sql:275 failure (message had a NULL part)]');
  end if;
  -- X5: staff are told why in words
  v_txt := public._shift_billing_blocker(s1, 'no_live_engagement_for_service_date');
  if v_txt is null or v_txt not like 'Casey Client has no active NDIS care plan for %' then
    fails := fails || coalesce(format('[X5 the blocker for no live plan: %s] ', v_txt), '[live_plans_only_regression.sql:280 failure (message had a NULL part)]');
  end if;
  v_txt := public._shift_billing_blocker(s1b, 'care_plan_cancelled');
  if v_txt is null or v_txt not like '%linked to a care plan that was cancelled%' then
    fails := fails || coalesce(format('[X5b the blocker for a cancelled bound plan: %s] ', v_txt), '[live_plans_only_regression.sql:284 failure (message had a NULL part)]');
  end if;

  -- ---- Y: round-2 cases ----------------------------------------------------------------------------------------
  -- Y1: a classification recorded while the plan was already stopped, then another status change: still not in force
  insert into public.clients (id, tenant_id, name, segment) values (c8, v_t, 'Yara Again', 'ndis');
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c8, 'ndis', 'ndis', 'ndia_managed', v_today - 90, v_today + 300, 'active', 'active') returning id into p11;
  update public.care_plans set status = 'under_review' where id = p11;
  -- (as if it had stopped 40 days ago)
  update public.engagement_classifications set effective_to = v_today - 40 where care_plan_id = p11 and ended_with_plan_status is not null;
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  perform public.set_engagement_classification(p11, 'ndis', 'plan_managed', null, null, null, 'active', v_today - 30, 'set while stopped');
  perform set_config('request.jwt.claims', '', true);
  update public.care_plans set status = 'expired' where id = p11;
  set local session_replication_role = replica;
  insert into public.client_shifts (id, tenant_id, client_id, shift_date, start_time, end_time, status, segment)
  values (s8, v_t, c8, v_today - 10, '09:00', '11:00', 'completed', 'ndis');
  set local session_replication_role = origin;
  if coalesce((public.resolve_shift_engagement(s8)->>'resolved')::boolean, true)
     or coalesce((public.resolve_engagement_config(p11, v_today - 10)->>'claimable')::boolean, false) then
    fails := fails || coalesce(format('[Y1 a classification recorded while stopped became billable at the next stop: %s] ', public.resolve_shift_engagement(s8)), '[live_plans_only_regression.sql:305 failure (message had a NULL part)]');
  end if;
  -- Y2: billing a shift whose only plan was cancelled (Xavi's, X2) says why, in words, and bills nothing
  set local session_replication_role = replica;
  insert into public.client_shifts (id, tenant_id, client_id, shift_date, start_time, end_time, status, segment, unit_price, ndis_support_item_number)
  values (s9, v_t, c6, v_today - 10, '09:00', '11:00', 'completed', 'ndis', 70.23, '01_011_0107_1_1');
  set local session_replication_role = origin;
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  j := public.bill_selected_shifts(array[s9]);
  if coalesce((j->>'billed')::int, -1) <> 0 or j->'results'->0->>'reason' is distinct from 'no_live_engagement_for_service_date'
     or coalesce(j->'results'->0->>'blocker', '') not like 'Xavi Twice has no active NDIS care plan%' then
    fails := fails || coalesce(format('[Y2 billing a shift whose plan was cancelled: %s] ', j), '[live_plans_only_regression.sql:316 failure (message had a NULL part)]');
  end if;
  -- Y3: a disputed weekly invoice of a cancelled plan is not re-issued
  v_wk2 := gen_random_uuid();
  set local session_replication_role = replica;
  insert into public.invoices (id, tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id,
                               billing_client_id, billing_week_start, billing_payer_key, billing_care_plan_id, billing_config_key, reopened_at)
  values (v_wk2, v_t, 'LPO-W2', 'draft', 100, 0, 100, 'participant_week', v_wk2, c1, date_trunc('week', v_today)::date - 7, 'ndia', p1, 'ndis.ndia_managed', now());
  set local session_replication_role = origin;
  begin
    perform public.reissue_weekly_invoice(v_wk2, 'dispute settled with the family');
    fails := fails || coalesce('[Y3 a disputed weekly invoice of a cancelled plan was re-issued] ', '[live_plans_only_regression.sql:327 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%care plan was cancelled%' then fails := fails || coalesce(format('[Y3 re-issuing a cancelled plan''s invoice: %s] ', sqlerrm), '[live_plans_only_regression.sql:329 failure (message had a NULL part)]'); end if;
  end;
  perform set_config('request.jwt.claims', '', true);
  -- Y4: nor is a shift bound to a plan rejected at review
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c4, 'ndis', 'ndis', 'plan_managed', v_today - 60, v_today + 300, 'active', 'dismissed') returning id into p12;
  begin
    update public.client_shifts set care_plan_id = p12 where id = s5;
    fails := fails || coalesce('[Y4 a shift was bound to a rejected plan] ', '[live_plans_only_regression.sql:337 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%rejected at review%' then fails := fails || coalesce(format('[Y4 binding to a rejected plan: %s] ', sqlerrm), '[live_plans_only_regression.sql:339 failure (message had a NULL part)]'); end if;
  end;
  -- Y5: a plan cancelled with only an upcoming shift linked to it still tells staff (to link it elsewhere)
  insert into public.clients (id, tenant_id, name, segment) values (c9, v_t, 'Zane Upcoming', 'ndis');
  insert into public.care_plans (tenant_id, client_id, segment, plan_type, management_type, plan_start_date, plan_end_date, status, review_status)
  values (v_t, c9, 'ndis', 'ndis', 'ndia_managed', v_today - 60, v_today + 300, 'active', 'active') returning id into p13;
  insert into public.client_shifts (id, tenant_id, client_id, shift_date, start_time, end_time, status, segment, care_plan_id)
  values (s10, v_t, c9, v_today + 7, '09:00', '11:00', 'scheduled', 'ndis', p13);
  update public.care_plans set status = 'cancelled' where id = p13;
  if not exists (select 1 from public.notifications where tenant_id = v_t and message like 'Zane Upcoming%' and message like '%1 upcoming shift(s) are linked to it%') then
    fails := fails || coalesce('[Y5 cancelling a plan with an upcoming linked shift told nobody] ', '[live_plans_only_regression.sql:349 failure (message had a NULL part)]');
  end if;

  -- ---- G: the helpers are internal ---------------------------------------------------------------------------
  if has_function_privilege('anon', 'public._care_plan_live_on(uuid, date)', 'execute')
     or has_function_privilege('authenticated', 'public._care_plan_live_on(uuid, date)', 'execute')
     or has_function_privilege('anon', 'public._end_engagement_classification(uuid, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'public._end_engagement_classification(uuid, uuid, text)', 'execute')
     or has_function_privilege('authenticated', 'public._notify_cancelled_care_plan(uuid, boolean)', 'execute')
     or has_function_privilege('anon', 'public._notify_cancelled_care_plan(uuid, boolean)', 'execute')
     or has_function_privilege('authenticated', 'public.resolve_shift_engagement(uuid)', 'execute')
     or has_function_privilege('authenticated', 'public._sync_engagement_classification(uuid, uuid, text, boolean)', 'execute') then
    fails := fails || coalesce('[G1 a plan-billing helper is callable by clients] ', '[live_plans_only_regression.sql:361 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'LIVE PLANS ONLY REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'live plans only regression: all checks passed';
end $$;

rollback;
