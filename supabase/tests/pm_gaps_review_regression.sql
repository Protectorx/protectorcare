-- Plan manager review fixes (20260930010000_pm_gaps.sql + 20260930010100_pm_gaps_review.sql): staged plan
-- budgets on onboarding, statements counting intake invoices entered in another tenant, the statement
-- resend guard, emailed-invoice sender verification, GST on claim lines, and role overreach (participant,
-- auditor, another firm) against the plan-manager RPCs.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t2 uuid; v_e uuid; v_e2 uuid; v_admin uuid; v_mgr uuid; v_part uuid; v_aud uuid; v_x uuid;
  v_req uuid; v_req2 uuid; v_client uuid; v_p uuid; v_in uuid; v_inv uuid; v_n int; v_s text; v_j jsonb; v_mail uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('PMR provider', 'pmr-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  insert into public.tenants (name, slug, plan) values ('PMR firm', 'pmr-' || substr(md5(random()::text),1,8), 'business') returning id into v_t2;
  v_admin := gen_random_uuid(); v_mgr := gen_random_uuid(); v_part := gen_random_uuid(); v_aud := gen_random_uuid(); v_x := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pmr-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_mgr, v_part, v_aud, v_x]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_admin, v_t, 'PMR Admin'), (v_mgr, v_t, 'PMR Manager'), (v_part, v_t, 'PMR Participant user'), (v_aud, v_t, 'PMR Auditor'), (v_x, v_t2, 'PMR other firm')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_aud, 'auditor');

  -- The firm that onboards (same tenant as the provider, as submit_pm_onboarding records it) …
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'PMR Plan Mgmt', 'active') returning id into v_e;
  -- … and a firm in another tenant that a participant engaged directly.
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t2, 'plan_management', 'PMR Elsewhere PM', 'active') returning id into v_e2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_admin, 'owner', true), (v_e2, v_x, 'owner', true);

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- ---- O1: staged budgets are validated -------------------------------------------------------------
  begin
    perform public.submit_pm_onboarding(_entity_id => v_e, _participant_name => 'Olive Budget',
      _budgets => '[{"support_category":"core_transport","allocated":1200}]');
    fails := fails || coalesce('[O1a budgets without plan dates] ', '[pm_gaps_review_regression.sql:39 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'plan_dates_required' then fails := fails || coalesce('[O1a unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:40 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.submit_pm_onboarding(_entity_id => v_e, _participant_name => 'Olive Budget', _plan_start => '2026-07-01', _plan_end => '2027-06-30',
      _budgets => '[{"support_category":"core_transport","allocated":1200},{"support_category":"core_transport","allocated":5}]');
    fails := fails || coalesce('[O1b duplicate category] ', '[pm_gaps_review_regression.sql:44 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'duplicate_budget_category' then fails := fails || coalesce('[O1b unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:45 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.submit_pm_onboarding(_entity_id => v_e, _participant_name => 'Olive Budget', _plan_start => '2026-07-01', _plan_end => '2027-06-30',
      _budgets => '[{"support_category":"pizza","allocated":1200}]');
    fails := fails || coalesce('[O1c unknown category] ', '[pm_gaps_review_regression.sql:49 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_budget_category' then fails := fails || coalesce('[O1c unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:50 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.submit_pm_onboarding(_entity_id => v_e, _participant_name => 'Olive Budget', _plan_start => '2026-07-01', _plan_end => '2027-06-30',
      _budgets => '[{"support_category":"core_transport","allocated":-3}]');
    fails := fails || coalesce('[O1d negative amount] ', '[pm_gaps_review_regression.sql:54 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_budget_amount' then fails := fails || coalesce('[O1d unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:55 failure (message had a NULL part)]'); end if; end;
  -- An auditor cannot submit, even with budgets.
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.submit_pm_onboarding(_entity_id => v_e, _participant_name => 'Olive Budget');
    fails := fails || coalesce('[O1e auditor submitted] ', '[pm_gaps_review_regression.sql:60 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'read_only' then fails := fails || coalesce('[O1e unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:61 failure (message had a NULL part)]'); end if; end;

  -- ---- O2: confirmation loads the staged budgets for the plan period, once ---------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_req := public.submit_pm_onboarding(_entity_id => v_e, _participant_name => 'Olive Budget', _plan_start => '2026-07-01', _plan_end => '2027-06-30',
    _budgets => '[{"support_category":"core_daily_activities","allocated":"26200"},{"support_category":"cb_support_coordination","allocated":3800.505}]');
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_client := public.decide_pm_onboarding(v_req, true, null, null);
  perform set_config('role', 'postgres', true);
  select string_agg(category_name || ':' || support_category || ':' || allocated_amount || ':' || effective_from || '..' || effective_until || ':' || segment, ',' order by category_code)
    into v_s from public.funding_buckets where client_id = v_client;
  if v_s is distinct from 'Support Coordination:cb_support_coordination:3800.51:2026-07-01..2027-06-30:ndis,Assistance with Daily Life:core_daily_activities:26200.00:2026-07-01..2027-06-30:ndis' then
    fails := fails || coalesce('[O2a buckets ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_review_regression.sql:73 failure (message had a NULL part)]');
  end if;
  if coalesce((select budgets_loaded_at is null or budgets_note is not null from public.pm_onboarding_requests where id = v_req), true) then fails := fails || coalesce('[O2b request not marked loaded] ', '[pm_gaps_review_regression.sql:75 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_admin and title = 'Plan budgets live';
  if v_n <> 1 then fails := fails || coalesce('[O2c firm told budgets live: ' || v_n || '] ', '[pm_gaps_review_regression.sql:77 failure (message had a NULL part)]'); end if;

  -- ---- O3: a second request for a client who already has live budgets does not double them ---------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_req2 := public.submit_pm_onboarding(_entity_id => v_e, _participant_name => 'Olive Budget', _plan_start => '2026-09-01', _plan_end => '2027-08-31',
    _budgets => '[{"support_category":"core_transport","allocated":900}]');
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.decide_pm_onboarding(v_req2, true, v_client, null);
  perform set_config('role', 'postgres', true);
  select count(*) into v_n from public.funding_buckets where client_id = v_client;
  if v_n <> 2 then fails := fails || coalesce('[O3a budgets doubled: ' || v_n || '] ', '[pm_gaps_review_regression.sql:88 failure (message had a NULL part)]'); end if;
  if coalesce((select budgets_loaded_at is not null or budgets_note is null or budgets_note not like 'The client already had 2 live budgets%' from public.pm_onboarding_requests where id = v_req2), true) then
    fails := fails || coalesce('[O3b request did not say why budgets were not loaded] ', '[pm_gaps_review_regression.sql:90 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.notifications where user_id = v_admin and title = 'Plan budgets not loaded';
  if v_n <> 1 then fails := fails || coalesce('[O3c firm not told budgets were not loaded: ' || v_n || '] ', '[pm_gaps_review_regression.sql:93 failure (message had a NULL part)]'); end if;

  -- ---- P1: a firm in another tenant — its intake invoice is on the participant's statement ---------
  insert into public.clients (tenant_id, name, segment, status, email, user_id) values (v_t, 'PMR Crosstenant', 'ndis', 'active', 'pmr.cross@example.test', v_part) returning id into v_p;
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_t, v_p, v_e2, 'pm', 'active');
  insert into public.pm_invoice_intake (id, tenant_id, entity_id, source, status) values (gen_random_uuid(), v_t2, v_e2, 'upload', 'received') returning id into v_in;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  v_j := public.pm_enter_intake_invoice(v_in, v_p, 'Harbour Care', null, 'INV-PMR-1', current_date - 2, null, 110, 10,
    jsonb_build_array(jsonb_build_object('support_item_number', '05_221_0103_1_1', 'service_date', (current_date - 3)::text, 'quantity', 1, 'unit_price', 100)));
  v_inv := (v_j->>'invoice_id')::uuid;
  v_j := public.get_participant_plan_statement(v_p, current_date - 30, current_date);
  if (v_j->'totals'->>'invoiced_in_period')::numeric is distinct from 110 or jsonb_array_length(v_j->'transactions') is distinct from 1 then
    fails := fails || coalesce('[P1a statement missed the intake invoice: '::text || coalesce(v_j->'totals'::text, 'null') || '] ', '[pm_gaps_review_regression.sql:106 failure (message had a NULL part)]');
  end if;
  -- The GST the provider charged comes through to claim drafting.
  select string_agg(tax_rate::text, ',') into v_s from public.get_pm_invoice_lines(v_inv);
  if v_s is distinct from '10' and v_s is distinct from '10.00' then fails := fails || coalesce('[G1 tax rate ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_review_regression.sql:110 failure (message had a NULL part)]'); end if;

  -- ---- T1: the same statement cannot be emailed twice in a row --------------------------------------
  perform public.pm_send_participant_statement(v_e2, v_p, current_date - 30, current_date);
  begin
    perform public.pm_send_participant_statement(v_e2, v_p, current_date - 30, current_date);
    fails := fails || coalesce('[T1 same statement emailed twice within minutes] ', '[pm_gaps_review_regression.sql:116 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'recently_sent' then fails := fails || coalesce('[T1 unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:117 failure (message had a NULL part)]'); end if; end;

  -- ---- V1: the sending firm reads its own sends and intake address directly (RLS, not only RPCs) ----
  select count(*) into v_n from public.pm_statement_sends where participant_id = v_p;
  if v_n <> 1 then fails := fails || coalesce('[V1a firm could not read its statement sends: ' || v_n || '] ', '[pm_gaps_review_regression.sql:121 failure (message had a NULL part)]'); end if;
  perform public.pm_intake_mailbox(v_e2);
  select count(*) into v_n from public.pm_intake_mailboxes where entity_id = v_e2;
  if v_n <> 1 then fails := fails || coalesce('[V1b firm could not read its intake address] ', '[pm_gaps_review_regression.sql:124 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.pm_statement_sends;
  if v_n <> 0 then fails := fails || coalesce('[V1c another firm read statement sends] ', '[pm_gaps_review_regression.sql:127 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.pm_intake_mailboxes where entity_id = v_e2;
  if v_n <> 0 then fails := fails || coalesce('[V1d another firm read an intake address] ', '[pm_gaps_review_regression.sql:129 failure (message had a NULL part)]'); end if;

  -- ---- R1: the participant themself cannot use the plan manager's tools -----------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_part, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_pm_intake_queue(v_e2);
  if v_n <> 0 then fails := fails || coalesce('[R1a participant read the intake queue] ', '[pm_gaps_review_regression.sql:134 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_pm_invoice_funds(v_e2);
  if v_n <> 0 then fails := fails || coalesce('[R1b participant read plan funds] ', '[pm_gaps_review_regression.sql:136 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_pm_invoice_lines(v_inv);
  if v_n <> 0 then fails := fails || coalesce('[R1c participant read invoice lines] ', '[pm_gaps_review_regression.sql:138 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_pm_statement_sends(v_e2, v_p);
  if v_n <> 0 then fails := fails || coalesce('[R1d participant read statement send history] ', '[pm_gaps_review_regression.sql:140 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.pm_statement_sends;
  if v_n <> 0 then fails := fails || coalesce('[R1e participant read pm_statement_sends directly] ', '[pm_gaps_review_regression.sql:142 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.pm_intake_mailboxes;
  if v_n <> 0 then fails := fails || coalesce('[R1f participant read intake mailboxes] ', '[pm_gaps_review_regression.sql:144 failure (message had a NULL part)]'); end if;
  begin
    perform public.pm_send_participant_statement(v_e2, v_p, current_date - 60, current_date - 31);
    fails := fails || coalesce('[R1g participant sent a statement] ', '[pm_gaps_review_regression.sql:147 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[R1g unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:148 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.pm_intake_mailbox(v_e2);
    fails := fails || coalesce('[R1h participant created/read the intake address] ', '[pm_gaps_review_regression.sql:151 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[R1h unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:152 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.get_pm_invoice_remittance(v_inv);
    fails := fails || coalesce('[R1i participant read remittance advice] ', '[pm_gaps_review_regression.sql:155 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[R1i unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:156 failure (message had a NULL part)]'); end if; end;

  -- ---- R2: an auditor reads nothing through the firm's RPCs and writes nothing ----------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_aud, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_send_participant_statement(v_e2, v_p, current_date - 60, current_date - 31);
    fails := fails || coalesce('[R2a auditor sent a statement] ', '[pm_gaps_review_regression.sql:162 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'read_only' then fails := fails || coalesce('[R2a unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:163 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.set_platform_inbound_email('x.example.test', false);
    fails := fails || coalesce('[R2b auditor changed the platform email switch] ', '[pm_gaps_review_regression.sql:166 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'read_only' then fails := fails || coalesce('[R2b unexpected: ' || sqlerrm || '] ', '[pm_gaps_review_regression.sql:167 failure (message had a NULL part)]'); end if; end;

  -- ---- R3: the firm that onboarded the provider's clients cannot see the other firm's invoices ------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_pm_invoice_lines(v_inv);
  if v_n <> 0 then fails := fails || coalesce('[R3a other firm read invoice lines] ', '[pm_gaps_review_regression.sql:172 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_pm_statement_sends(v_e2, v_p);
  if v_n <> 0 then fails := fails || coalesce('[R3b other firm read statement history] ', '[pm_gaps_review_regression.sql:174 failure (message had a NULL part)]'); end if;

  -- ---- E1: emailed invoices record whether the sender passed DMARC ---------------------------------
  perform set_config('role', 'postgres', true);
  insert into public.platform_inbound_email (singleton, domain, enabled) values (true, 'invoices.pmr.test', true)
    on conflict (singleton) do update set domain = excluded.domain, enabled = true;
  perform set_config('role', 'service_role', true);
  v_mail := gen_random_uuid();
  perform public.pm_record_email_intake(v_e2, 'accounts@harbour.test', 'INV', '<pmr-1@harbour.test>',
    jsonb_build_array(jsonb_build_object('intake_id', v_mail, 'path', v_e2 || '/' || v_mail || '/inv.pdf', 'mime', 'application/pdf', 'size', 10, 'index', 0)), true);
  perform public.pm_record_email_intake(v_e2, 'spoof@harbour.test', 'INV', '<pmr-2@harbour.test>', '[]');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select string_agg(sender_email || ':' || coalesce(sender_verified::text, 'null'), ',' order by sender_email) into v_s
    from public.get_pm_intake_queue(v_e2) where source = 'email';
  if v_s is distinct from 'accounts@harbour.test:true,spoof@harbour.test:false' then fails := fails || coalesce('[E1 ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_review_regression.sql:189 failure (message had a NULL part)]'); end if;

  reset role;
  if fails is distinct from '' then
    raise exception 'PM GAPS REVIEW REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'pm gaps review regression: all checks passed';
end $$;

rollback;
