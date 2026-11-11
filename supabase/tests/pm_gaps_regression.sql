-- Plan manager gaps (20260930010000_pm_gaps.sql): line-item intake entry, invoice lines for claim
-- drafting, plan funds, email intake mailbox + service-role filing, statement send, remittance advice
-- and the provider paid notice. Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_p uuid; v_p2 uuid; v_e uuid; v_e2 uuid; v_admin uuid; v_member uuid; v_x uuid; v_pa uuid; v_mgr uuid;
  v_in uuid; v_in2 uuid; v_inv uuid; v_plat uuid; v_bucket uuid; v_n int; v_s text; v_j jsonb; v_local text; v_batch uuid;
  v_mail uuid; v_sc uuid; v_shift uuid; v_sinv uuid; fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('PMG tenant', 'pmg-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_admin := gen_random_uuid(); v_member := gen_random_uuid(); v_x := gen_random_uuid(); v_pa := gen_random_uuid(); v_mgr := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pmg-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_member, v_x, v_pa, v_mgr]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_admin, null, 'PM Admin'), (v_member, null, 'PM Member'), (v_x, null, 'Other PM'), (v_pa, v_t, 'Platform admin'), (v_mgr, v_t, 'Provider manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_pa, 'platform_admin'), (v_mgr, 'manager');

  insert into public.clients (tenant_id, name, segment, status) values (v_t, 'PMG Participant', 'ndis', 'active') returning id into v_p;
  insert into public.clients (tenant_id, name, segment, status, email) values (v_t, 'PMG Emailable', 'ndis', 'active', 'pmg.participant@example.test') returning id into v_p2;

  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'Precision PMG', 'active') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'plan_management', 'Other PMG', 'active') returning id into v_e2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values
    (v_e, v_admin, 'owner', true), (v_e, v_member, 'member', true), (v_e2, v_x, 'owner', true);
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values
    (v_t, v_p, v_e, 'pm', 'active'), (v_t, v_p2, v_e, 'pm', 'active');

  insert into ndis.papl_catalogue (item_number, item_name, unit, price_national, price_remote, effective_from) values
    ('99_PMG_HOUR_1', 'PMG hourly item', 'H', 67.56, 94.58, '2020-07-01'),
    ('99_PMG_EACH_1', 'PMG travel item', 'E', 0.99, 0.99, '2020-07-01');
  insert into public.funding_buckets (tenant_id, client_id, category_name, category_code, allocated_amount, spent_amount, committed_amount, is_active)
  values (v_t, v_p, 'Core supports', 'CORE', 1000, 100, 0, true) returning id into v_bucket;

  insert into public.pm_invoice_intake (id, tenant_id, entity_id, source, status) values (gen_random_uuid(), v_t, v_e, 'upload', 'received') returning id into v_in;
  insert into public.pm_invoice_intake (id, tenant_id, entity_id, source, status) values (gen_random_uuid(), v_t, v_e, 'upload', 'received') returning id into v_in2;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  -- ---- Q1: extracted lines come back with their price caps ------------------------------------------
  perform public.save_pm_intake_extraction(v_in, 'ok', '{"provider_name":"Harbour Care","lines":[
      {"support_item_number":"99_PMG_HOUR_1","service_date":"2026-08-12","quantity":3,"unit_price":67.56},
      {"support_item_number":"99_PMG_EACH_1","service_date":"2026-08-12","quantity":6.4,"unit_price":"not a number"}]}'::jsonb);
  select extracted_lines into v_j from public.get_pm_intake_queue(v_e) where id = v_in;
  if jsonb_array_length(v_j) is distinct from 2 or (v_j->0->>'price_cap')::numeric is distinct from 67.56 or (v_j->1->>'unit_price') is not null then
    fails := fails || coalesce('[Q1 ' || coalesce(v_j::text, 'null') || '] ', '[pm_gaps_regression.sql:52 failure (message had a NULL part)]');
  end if;

  -- ---- L1: lines must add up to the invoice before GST ---------------------------------------------
  begin
    perform public.pm_enter_intake_invoice(v_in, v_p, 'Harbour Care', '51 824 753 556', 'INV-PMG-1', '2026-08-13', null, 209.02, 0,
      '[{"support_item_number":"99_PMG_HOUR_1","service_date":"2026-08-12","quantity":3,"unit_price":67.56}]');
    fails := fails || coalesce('[L1a entered lines that do not match the total] ', '[pm_gaps_regression.sql:59 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'lines_do_not_match_total' then fails := fails || coalesce('[L1a unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:60 failure (message had a NULL part)]'); end if; end;

  -- ---- L2: a non-admin member cannot enter; a participant who has not engaged the firm is refused ----
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_enter_intake_invoice(v_in, v_p, 'Harbour Care', null, 'INV-PMG-1', '2026-08-13', null, 202.68, 0,
      '[{"support_item_number":"99_PMG_HOUR_1","service_date":"2026-08-12","quantity":3,"unit_price":67.56}]');
    fails := fails || coalesce('[L2a member entered an invoice] ', '[pm_gaps_regression.sql:67 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[L2a unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:68 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_enter_intake_invoice(v_in, v_p, 'Harbour Care', null, 'INV-PMG-1', '2026-08-13', null, 202.68, 0,
      '[{"support_item_number":"99_PMG_HOUR_1","service_date":"2026-08-12","quantity":3,"unit_price":67.56}]');
    fails := fails || coalesce('[L2b another firm entered an invoice] ', '[pm_gaps_regression.sql:73 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[L2b unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:74 failure (message had a NULL part)]'); end if; end;

  -- ---- L3: two lines entered as two lines; validation passes both ----------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_j := public.pm_enter_intake_invoice(v_in, v_p, 'Harbour Care', '51 824 753 556', 'INV-PMG-1', '2026-08-13', '2026-08-27', 209.02, 0,
    '[{"support_item_number":"99_pmg_hour_1","service_date":"2026-08-12","quantity":3,"unit_price":67.56},
      {"support_item_number":"99_PMG_EACH_1","service_date":"2026-08-12","quantity":6.4,"unit_price":0.99}]');
  v_inv := (v_j->>'invoice_id')::uuid;
  if (v_j->>'lines')::int is distinct from 2 or (v_j->>'problem_lines')::int is distinct from 0 or not coalesce((v_j->>'queued_for_review')::boolean, false) then fails := fails || coalesce('[L3a ' || v_j::text || '] ', '[pm_gaps_regression.sql:82 failure (message had a NULL part)]'); end if;
  select string_agg(result, ',' order by support_item_number) into v_s from public.get_pm_validation(v_e) where invoice_id = v_inv;
  if v_s is distinct from 'pass,pass' then fails := fails || coalesce('[L3b validation ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_regression.sql:84 failure (message had a NULL part)]'); end if;
  select line_count || '/' || problem_lines into v_s from public.get_pm_claims_board(v_e) where invoice_id = v_inv;
  if v_s is distinct from '2/0' then fails := fails || coalesce('[L3c board ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_regression.sql:86 failure (message had a NULL part)]'); end if;

  -- ---- L4: the same provider invoice cannot be entered twice ---------------------------------------
  begin
    perform public.pm_enter_intake_invoice(v_in2, v_p, 'Harbour Care', '51824753556', 'inv-pmg-1', '2026-08-13', null, 202.68, 0,
      '[{"support_item_number":"99_PMG_HOUR_1","service_date":"2026-08-12","quantity":3,"unit_price":67.56}]');
    fails := fails || coalesce('[L4 duplicate entered] ', '[pm_gaps_regression.sql:92 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'duplicate_invoice' then fails := fails || coalesce('[L4 unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:93 failure (message had a NULL part)]'); end if; end;

  -- ---- D1: lines for claim drafting — members read them, other firms do not ------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  select string_agg(support_item_number || '×' || quantity || '@' || unit_price || ':' || coalesce(unit, '-'), ',' order by support_item_number) into v_s
    from public.get_pm_invoice_lines(v_inv);
  if v_s is distinct from '99_PMG_EACH_1×6.4@0.99:E,99_PMG_HOUR_1×3@67.56:H' then fails := fails || coalesce('[D1a ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_regression.sql:99 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_pm_invoice_lines(v_inv);
  if v_n <> 0 then fails := fails || coalesce('[D1b another firm read invoice lines] ', '[pm_gaps_regression.sql:102 failure (message had a NULL part)]'); end if;

  -- ---- F1: plan funds against the invoice awaiting approval ----------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select live_categories || '|' || remaining into v_s from public.get_pm_invoice_funds(v_e) where invoice_id = v_inv;
  if v_s is distinct from '1|900.00' then fails := fails || coalesce('[F1a ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_regression.sql:107 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_pm_invoice_funds(v_e);
  if v_n <> 0 then fails := fails || coalesce('[F1b another firm read plan funds] ', '[pm_gaps_regression.sql:110 failure (message had a NULL part)]'); end if;

  -- ---- M1: intake address exists but is not offered while platform email intake is off -------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_j := public.pm_intake_mailbox(v_e);
  v_local := v_j->>'local_part';
  if coalesce(v_local, '') !~ '^pm-[a-f0-9]{12}$' or coalesce((v_j->>'enabled')::boolean, true) or v_j->>'address' is not null then fails := fails || coalesce('[M1a ' || v_j::text || '] ', '[pm_gaps_regression.sql:116 failure (message had a NULL part)]'); end if;
  if (public.pm_intake_mailbox(v_e)->>'local_part') is distinct from v_local then fails := fails || coalesce('[M1b address changed on second ask] ', '[pm_gaps_regression.sql:117 failure (message had a NULL part)]'); end if;
  begin
    perform public.set_platform_inbound_email('invoices.example.test', true);
    fails := fails || coalesce('[M1c a PM switched platform email intake on] ', '[pm_gaps_regression.sql:120 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[M1c unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:121 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.pm_record_email_intake(v_e, 'a@b.test', 's', 'm', '[]');
    fails := fails || coalesce('[M1d authenticated user filed email intake] ', '[pm_gaps_regression.sql:124 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- ---- M2: switched on by a platform admin → the address resolves for the inbound function ---------
  perform set_config('request.jwt.claims', json_build_object('sub', v_pa, 'role', 'authenticated')::text, true);
  perform public.set_platform_inbound_email('Invoices.Example.Test', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  if (public.pm_intake_mailbox(v_e)->>'address') is distinct from v_local || '@invoices.example.test' then fails := fails || coalesce('[M2a address not offered] ', '[pm_gaps_regression.sql:131 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'service_role', true);
  select count(*) into v_n from public.pm_email_intake_mailbox(upper(v_local) || '@invoices.example.test') where entity_id = v_e;
  if v_n <> 1 then fails := fails || coalesce('[M2b recipient did not resolve] ', '[pm_gaps_regression.sql:134 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.pm_email_intake_mailbox(v_local || '@elsewhere.test');
  if v_n <> 0 then fails := fails || coalesce('[M2c other domain resolved] ', '[pm_gaps_regression.sql:136 failure (message had a NULL part)]'); end if;

  -- ---- M3: filing an emailed invoice — idempotent per message + attachment, path pinned ------------
  v_mail := gen_random_uuid();
  v_n := public.pm_record_email_intake(v_e, 'Accounts@Harbour.test', 'Invoice INV-9', '<msg-1@harbour.test>',
    jsonb_build_array(jsonb_build_object('intake_id', v_mail, 'path', v_e || '/' || v_mail || '/inv.pdf', 'mime', 'application/pdf', 'size', 1200, 'index', 0)));
  if v_n is distinct from 1 then fails := fails || coalesce('[M3a filed ' || v_n || '] ', '[pm_gaps_regression.sql:142 failure (message had a NULL part)]'); end if;
  v_in2 := gen_random_uuid();
  v_n := public.pm_record_email_intake(v_e, 'accounts@harbour.test', 'Invoice INV-9', '<msg-1@harbour.test>',
    jsonb_build_array(jsonb_build_object('intake_id', v_in2, 'path', v_e || '/' || v_in2 || '/inv.pdf', 'mime', 'application/pdf', 'size', 1200, 'index', 0)));
  if v_n is distinct from 0 then fails := fails || coalesce('[M3b redelivery filed again] ', '[pm_gaps_regression.sql:146 failure (message had a NULL part)]'); end if;
  begin
    perform public.pm_record_email_intake(v_e, 'x@y.test', 's', '<msg-2@y.test>',
      jsonb_build_array(jsonb_build_object('intake_id', v_mail, 'path', v_e2 || '/' || v_mail || '/inv.pdf', 'index', 0)));
    fails := fails || coalesce('[M3c path outside the firm accepted] ', '[pm_gaps_regression.sql:150 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'invalid_file_path' then fails := fails || coalesce('[M3c unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:151 failure (message had a NULL part)]'); end if; end;
  v_n := public.pm_record_email_intake(v_e, 'x@y.test', 'No attachment', '<msg-3@y.test>', '[]');
  if v_n is distinct from 1 then fails := fails || coalesce('[M3d attachment-less email not filed] ', '[pm_gaps_regression.sql:153 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  select string_agg(status || ':' || coalesce(sender_email, '-') || ':' || (file_path is not null)::text, ',' order by status) into v_s
    from public.pm_invoice_intake where entity_id = v_e and source = 'email';
  if v_s is distinct from 'needs_info:x@y.test:false,received:accounts@harbour.test:true' then fails := fails || coalesce('[M3e ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_regression.sql:157 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.upload_scans where bucket = 'pm-invoices' and path = v_e || '/' || v_mail || '/inv.pdf' and scan_status = 'pending';
  if v_n <> 1 then fails := fails || coalesce('[M3f emailed file not queued for scanning] ', '[pm_gaps_regression.sql:159 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_admin and link = '/entity?s=invoices';
  if v_n <> 2 then fails := fails || coalesce('[M3g expected 2 admin notices, got ' || v_n || '] ', '[pm_gaps_regression.sql:161 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.notifications where user_id = v_member and link = '/entity?s=invoices';
  if v_n <> 0 then fails := fails || coalesce('[M3h plain member notified of intake] ', '[pm_gaps_regression.sql:163 failure (message had a NULL part)]'); end if;

  -- ---- S1: statements go to the email on file, and are recorded as sent ----------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_send_participant_statement(v_e, v_p, '2026-07-01', '2026-09-01');
    fails := fails || coalesce('[S1a sent without an email on file] ', '[pm_gaps_regression.sql:170 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'no_email_on_file' then fails := fails || coalesce('[S1a unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:171 failure (message had a NULL part)]'); end if; end;
  begin
    perform public.pm_send_participant_statement(v_e, v_p2, '2026-07-01', current_date + 5);
    fails := fails || coalesce('[S1b future period accepted] ', '[pm_gaps_regression.sql:174 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'period_in_future' then fails := fails || coalesce('[S1b unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:175 failure (message had a NULL part)]'); end if; end;
  v_j := public.pm_send_participant_statement(v_e, v_p2, '2026-07-01', '2026-09-01');
  if v_j->>'queued_to' is distinct from 'pmg.participant@example.test' then fails := fails || coalesce('[S1c ' || v_j::text || '] ', '[pm_gaps_regression.sql:177 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.get_pm_statement_sends(v_e, v_p2);
  if v_n <> 1 then fails := fails || coalesce('[S1d history ' || v_n || '] ', '[pm_gaps_regression.sql:179 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_send_participant_statement(v_e, v_p2, '2026-07-01', '2026-09-01');
    fails := fails || coalesce('[S1e another firm sent a statement] ', '[pm_gaps_regression.sql:183 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[S1e unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:184 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.get_pm_statement_sends(v_e, v_p2);
  if v_n <> 0 then fails := fails || coalesce('[S1f another firm read statement history] ', '[pm_gaps_regression.sql:186 failure (message had a NULL part)]'); end if;
  begin
    insert into public.pm_statement_sends (entity_id, participant_id, tenant_id, period_from, period_to, sent_to_email, email_message_id, snapshot, sent_by)
    values (v_e2, v_p2, v_t, '2026-07-01', '2026-07-02', 'x@y.test', 'm', '{}', v_x);
    fails := fails || coalesce('[S1g direct insert into pm_statement_sends] ', '[pm_gaps_regression.sql:190 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- ---- R1: pay the intake invoice and a platform invoice; remittance advice + provider notice -------
  perform set_config('role', 'postgres', true);
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'INV-PMG-PLAT', 50, 50, 'payable') returning id into v_plat;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, decision)
  values (v_t, v_plat, v_p, v_e, 'approved') on conflict (invoice_id) do update set decision = 'approved', entity_id = excluded.entity_id;
  update public.pm_invoice_reviews set decision = 'approved', decided_at = now() where invoice_id in (v_inv, v_plat);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.get_pm_invoice_remittance(v_inv);
    fails := fails || coalesce('[R1a remittance advice before payment] ', '[pm_gaps_regression.sql:203 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_paid' then fails := fails || coalesce('[R1a unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:204 failure (message had a NULL part)]'); end if; end;
  v_j := public.create_pm_payment_batch(v_e, jsonb_build_array(
    jsonb_build_object('invoice_id', v_inv, 'funding_bucket_id', v_bucket), jsonb_build_object('invoice_id', v_plat, 'funding_bucket_id', null)));
  select id into v_batch from public.pm_payment_batches where entity_id = v_e and batch_number = v_j->>'batch_number';
  perform public.mark_pm_payment_batch_paid(v_batch, 'EFT-PMG-7781');
  v_j := public.get_pm_invoice_remittance(v_inv);
  if v_j->>'payment_reference' is distinct from 'EFT-PMG-7781' or (v_j->>'amount')::numeric is distinct from 209.02 or v_j->>'provider_abn' is distinct from '51824753556' then
    fails := fails || coalesce('[R1b ' || v_j::text || '] ', '[pm_gaps_regression.sql:211 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  begin
    perform public.get_pm_invoice_remittance(v_inv);
    fails := fails || coalesce('[R1c member read remittance advice] ', '[pm_gaps_regression.sql:216 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[R1c unexpected: ' || sqlerrm || '] ', '[pm_gaps_regression.sql:217 failure (message had a NULL part)]'); end if; end;
  perform set_config('role', 'postgres', true);
  -- One notice for the platform invoice only (the intake invoice's provider is outside the platform).
  select count(*), max(message) into v_n, v_s from public.notifications where user_id = v_mgr and title = 'Plan manager paid your invoices';
  if v_n <> 1 or coalesce(v_s, '') not like '%1 invoice (INV-PMG-PLAT)%EFT-PMG-7781%' then fails := fails || coalesce('[R1d ' || v_n || ' ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_regression.sql:221 failure (message had a NULL part)]'); end if;

  -- ---- C1: coordinator sign-off on the shifts behind a platform invoice ---------------------------
  perform set_config('role', 'postgres', true);
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'support_coordination', 'PMG SC', 'active') returning id into v_sc;
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_t, v_p, v_sc, 'sc', 'active');
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time) values (v_t, v_p, current_date - 3, '09:00', '12:00') returning id into v_shift;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type, source_type, source_id)
  values (v_t, 'INV-PMG-SHIFT', 202.68, 202.68, 'payable', 'client_shift', v_shift) returning id into v_sinv;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, decision)
  values (v_t, v_sinv, v_p, v_e, 'pending') on conflict (invoice_id) do update set decision = 'pending', entity_id = excluded.entity_id;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  select shifts || '/' || released into v_s from public.get_pm_invoice_coordinator_release(v_e) where invoice_id = v_sinv;
  if v_s is distinct from '1/0' then fails := fails || coalesce('[C1a ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_regression.sql:235 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  insert into public.sc_shift_reviews (shift_id, entity_id, route, reviewed_by) values (v_shift, v_sc, 'plan_managed', v_admin);
  perform set_config('role', 'authenticated', true);
  select shifts || '/' || released into v_s from public.get_pm_invoice_coordinator_release(v_e) where invoice_id = v_sinv;
  if v_s is distinct from '1/1' then fails := fails || coalesce('[C1b ' || coalesce(v_s, 'null') || '] ', '[pm_gaps_regression.sql:240 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_pm_invoice_coordinator_release(v_e);
  if v_n <> 0 then fails := fails || coalesce('[C1c another firm read coordinator sign-off] ', '[pm_gaps_regression.sql:243 failure (message had a NULL part)]'); end if;

  reset role;
  if fails is distinct from '' then
    raise exception 'PM GAPS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'pm gaps regression: all checks passed';
end $$;

rollback;
