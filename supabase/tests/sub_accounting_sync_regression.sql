-- G6 (20261002020100): a subcontractor's paid PRTCAS remittances queue for its accounting system once
-- its invoice is there; the account mapping is per tenant + provider and only its managers/admins
-- set it; per-item status is recorded idempotently (a posted half is never lost or re-posted).

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_t1 uuid; v_t2 uuid; v_p uuid; v_pr uuid; v_pr2 uuid; v_e uuid; v_e2 uuid;
  v_own uuid; v_mgr uuid; v_x uuid; v_wk uuid; v_emp uuid; v_mirror uuid; v_sa uuid; v_inv uuid; v_claim uuid; v_rem uuid;
  v_op uuid; v_plan uuid;
  v_d date := current_date - 1; v_n int; v_s text; v_j jsonb;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('AS PRTCAS', 'as-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  -- BR-1 (20261002020600): only the PRTCAS platform tenant may hold subcontractors — this scratch
  -- umbrella plays PRTCAS for the length of the (rolled-back) transaction.
  update public.tenants set is_platform = false where is_platform and id <> v_t;
  update public.tenants set is_platform = true where id = v_t;
  insert into public.tenants (name, slug, plan) values ('AS GreenLeaf', 'asg-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t1;
  insert into public.tenants (name, slug, plan) values ('AS Other', 'aso-' || substr(md5(random()::text),1,8), 'starter') returning id into v_t2;
  v_own := gen_random_uuid(); v_mgr := gen_random_uuid(); v_x := gen_random_uuid(); v_wk := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'as-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_own, v_mgr, v_x, v_wk]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_own, v_t1, 'Priya Green'), (v_mgr, v_t, 'Sam Riley'), (v_x, v_t2, 'Other Owner'), (v_wk, v_t1, 'A Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_own, 'company_admin'), (v_mgr, 'manager'), (v_x, 'company_admin'), (v_wk, 'employee') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, status, latitude, longitude, geofence_radius_meters)
  values (v_t, 'Margaret Hale', 'aged_care', 'active', -33.790, 150.990, 150) returning id into v_p;
  insert into ndis.providers (entity_name) values ('GreenLeaf') returning id into v_pr;
  insert into ndis.providers (entity_name) values ('Other') returning id into v_pr2;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'GreenLeaf Pty Ltd', 'active', v_pr, v_t1) returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, provider_id, own_tenant_id)
  values (v_t, 'provider', 'Other Pty Ltd', 'active', v_pr2, v_t2) returning id into v_e2;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_e, v_own, 'owner', true), (v_e2, v_x, 'owner', true);
  insert into ndis.provider_allocations (provider_id, participant_id, status) values (v_pr, v_p, 'active');
  select id into v_mirror from public.clients where tenant_id = v_t1 and source_participant_id = v_p;
  insert into public.employees (tenant_id, full_name, is_active, hire_date) values (v_t1, 'Sam Whitaker', true, current_date - 200) returning id into v_emp;
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, service_type, unit_price)
  values (v_t1, v_mirror, v_d, '09:00', '12:00', 'scheduled', 'Garden maintenance', 81) returning id into v_sa;
  insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, check_in_lat, check_in_lng)
  values (v_t1, v_mirror, v_emp, v_sa, (v_d + time '09:00') at time zone public.tenant_tz(v_t1), (v_d + time '12:00') at time zone public.tenant_tz(v_t1), -33.7901, 150.9901);
  update public.client_shifts set status = 'completed' where id = v_sa;
  select sub_invoice_id, id into v_inv, v_claim from public.subcontractor_shift_claims where shift_id = v_sa;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  perform public.submit_subcontractor_invoice(v_inv);

  -- S1: before pricing the page shows the invoice waiting for PRTCAS; no remittance rows
  select string_agg(i.kind || ':' || i.status, ',') into v_s from public.get_my_accounting_sync_items('xero') i;
  if v_s is distinct from 'invoice:waiting_pricing' then fails := fails || coalesce('[S1 ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:57 failure (message had a NULL part)]'); end if;

  -- A mirror claim is signed by two different people (20261029120000): the manager gives the coordinator leg and a
  -- PRTCAS operator (company_admin of the platform tenant) the PRTCAS leg, at the same amount. Billing it needs the
  -- participant's claimable engagement as at the service date.
  perform set_config('role', 'postgres', true); reset role;
  v_op := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_op, 'as-op-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_op, v_t, 'PRTCAS Operator')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_op, 'company_admin') on conflict do nothing;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_p, 'aged_care', 'aged_care', 'active', v_d - 30, v_d + 300, 50000) returning id into v_plan;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, status, effective_from, reason)
  values (v_t, v_plan, v_p, 1, 'aged_care.sah', 'aged_care', 'active', v_d - 30, 'regression fixture');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.review_subcontractor_claim(v_claim, 'authorize', 100);
  perform set_config('request.jwt.claims', json_build_object('sub', v_op, 'role', 'authenticated')::text, true);
  perform public.review_subcontractor_claim(v_claim, 'authorize', 100);
  perform set_config('role', 'postgres', true); reset role;

  -- P1: $100 over 3 h does not divide into cents → one line of exactly $100 (payment + retention never overpay)
  select (a.lines->0->>'quantity') || '|' || (a.lines->0->>'unit_price') into v_s from public.accounting_subcontractor_invoices_to_push(v_t1) a;
  if v_s is distinct from '1|100' and v_s is distinct from '1|100.00' then fails := fails || coalesce('[P1 line ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:82 failure (message had a NULL part)]'); end if;

  select remittance_id into v_rem from public.subcontractor_shift_claims where id = v_claim;
  -- Q1: not paid yet → nothing to post
  select count(*) into v_n from public.accounting_subcontractor_remittances_to_post(v_t1, 'xero');
  if v_n <> 0 then fails := fails || coalesce('[Q1 unpaid queued ' || v_n || '] ', '[sub_accounting_sync_regression.sql:87 failure (message had a NULL part)]'); end if;
  update public.provider_remittances set status = 'paid', paid_at = now() where id = v_rem;
  -- Q2: paid but its invoice not yet in Xero → still nothing; the page says it waits for the invoice
  select count(*) into v_n from public.accounting_subcontractor_remittances_to_post(v_t1, 'xero');
  if v_n <> 0 then fails := fails || coalesce('[Q2 queued before invoice ' || v_n || '] ', '[sub_accounting_sync_regression.sql:91 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select i.status into v_s from public.get_my_accounting_sync_items('xero') i where i.kind = 'remittance';
  if v_s is distinct from 'waiting_invoice' then fails := fails || coalesce('[Q2b ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:95 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;

  perform public.mark_subcontractor_invoice_synced(v_inv, 'xero-inv-1', 'xero');
  -- Q3: now queued for Xero (not for QuickBooks), with a stable key and the paid / retained split
  select q.idempotency_key || '|' || q.invoice_external_id || '|' || q.paid_amount || '|' || q.retention_amount || '|' || q.adjusted
    into v_s from public.accounting_subcontractor_remittances_to_post(v_t1, 'xero') q;
  if v_s is null or v_s not like 'prtcas-rem-%-xero|xero-inv-1|%|false' then fails := fails || coalesce('[Q3 ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:102 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.accounting_subcontractor_remittances_to_post(v_t1, 'quickbooks');
  if v_n <> 0 then fails := fails || coalesce('[Q3b queued for another provider] ', '[sub_accounting_sync_regression.sql:104 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.accounting_subcontractor_remittances_to_post(v_t2, 'xero');
  if v_n <> 0 then fails := fails || coalesce('[Q3c other tenant got it] ', '[sub_accounting_sync_regression.sql:106 failure (message had a NULL part)]'); end if;

  -- R1: payment posted, retention failed → failed, payment id kept, still queued with that id
  perform public.record_subcontractor_remittance_sync(v_t1, v_rem, 'xero', 'failed', 'pay-1', 'cn-1', false, 'alloc failed');
  select coalesce(q.payment_external_id, '-') || '|' || coalesce(q.retention_external_id, '-') || '|' || q.retention_applied
    into v_s from public.accounting_subcontractor_remittances_to_post(v_t1, 'xero') q;
  if v_s is distinct from 'pay-1|cn-1|false' then fails := fails || coalesce('[R1 ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:112 failure (message had a NULL part)]'); end if;
  -- R2: a later failure without ids never wipes them
  perform public.record_subcontractor_remittance_sync(v_t1, v_rem, 'xero', 'failed', null, null, null, 'network');
  select payment_external_id || '|' || attempts into v_s from public.subcontractor_remittance_syncs where remittance_id = v_rem;
  if v_s is distinct from 'pay-1|2' then fails := fails || coalesce('[R2 ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:116 failure (message had a NULL part)]'); end if;
  -- R3: posted → leaves the queue and stays posted even if a stale attempt reports failed
  perform public.record_subcontractor_remittance_sync(v_t1, v_rem, 'xero', 'posted', null, null, true, null);
  select count(*) into v_n from public.accounting_subcontractor_remittances_to_post(v_t1, 'xero');
  if v_n <> 0 then fails := fails || coalesce('[R3 still queued] ', '[sub_accounting_sync_regression.sql:120 failure (message had a NULL part)]'); end if;
  perform public.record_subcontractor_remittance_sync(v_t1, v_rem, 'xero', 'failed', null, null, null, 'stale');
  select status into v_s from public.subcontractor_remittance_syncs where remittance_id = v_rem;
  if v_s is distinct from 'posted' then fails := fails || coalesce('[R3b posted went back to ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:123 failure (message had a NULL part)]'); end if;
  -- R4: a remittance of another tenant cannot be recorded against this one
  begin
    perform public.record_subcontractor_remittance_sync(v_t2, v_rem, 'xero', 'posted', 'x', null, true, null);
    fails := fails || coalesce('[R4 foreign tenant recorded] ', '[sub_accounting_sync_regression.sql:127 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_found' then fails := fails || coalesce('[R4 unexpected: ' || sqlerrm || '] ', '[sub_accounting_sync_regression.sql:128 failure (message had a NULL part)]'); end if; end;

  -- U1: the page shows the invoice synced and the remittance posted; other subcontractor sees nothing
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  select string_agg(i.kind || ':' || i.status, ',' order by i.kind) into v_s from public.get_my_accounting_sync_items('xero') i;
  if v_s is distinct from 'invoice:synced,remittance:posted' then fails := fails || coalesce('[U1 ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:134 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_accounting_sync_items('xero');
  if v_n <> 0 then fails := fails || coalesce('[U2 other sub sees ' || v_n || '] ', '[sub_accounting_sync_regression.sql:137 failure (message had a NULL part)]'); end if;

  -- M1: mapping — admin sets it; a worker cannot; another tenant cannot read it; service-only queue
  perform set_config('request.jwt.claims', json_build_object('sub', v_own, 'role', 'authenticated')::text, true);
  perform public.set_accounting_account_mapping('xero', ' 090 ', '404');
  select m.bank_account || '|' || m.retention_account into v_s from public.get_my_accounting_account_mapping('xero') m;
  if v_s is distinct from '090|404' then fails := fails || coalesce('[M1 ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:143 failure (message had a NULL part)]'); end if;
  begin
    perform public.set_accounting_account_mapping('sage', '1', '2');
    fails := fails || coalesce('[M1b unknown provider accepted] ', '[sub_accounting_sync_regression.sql:146 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'unknown_provider' then fails := fails || coalesce('[M1b unexpected: ' || sqlerrm || '] ', '[sub_accounting_sync_regression.sql:147 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_wk, 'role', 'authenticated')::text, true);
  begin
    perform public.set_accounting_account_mapping('xero', '1', '2');
    fails := fails || coalesce('[M2 worker set mapping] ', '[sub_accounting_sync_regression.sql:151 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[M2 unexpected: ' || sqlerrm || '] ', '[sub_accounting_sync_regression.sql:152 failure (message had a NULL part)]'); end if; end;
  select count(*) into v_n from public.accounting_account_mappings;
  if v_n <> 0 then fails := fails || coalesce('[M2b worker reads mapping] ', '[sub_accounting_sync_regression.sql:154 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_my_accounting_account_mapping('xero');
  if v_n <> 0 then fails := fails || coalesce('[M3 other tenant reads mapping] ', '[sub_accounting_sync_regression.sql:157 failure (message had a NULL part)]'); end if;
  begin
    perform public.record_subcontractor_remittance_sync(v_t1, v_rem, 'xero', 'posted', 'x', null, true, null);
    fails := fails || coalesce('[M4 authenticated recorded a sync] ', '[sub_accounting_sync_regression.sql:160 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.subcontractor_remittance_syncs (tenant_id, remittance_id, provider, idempotency_key) values (v_t2, v_rem, 'myob', 'k');
    fails := fails || coalesce('[M5 direct insert] ', '[sub_accounting_sync_regression.sql:164 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- A1: an item waiting for a mapping stays queued (not adjusted) for its provider
  insert into public.subcontractor_remittance_syncs (tenant_id, remittance_id, provider, idempotency_key, status)
  values (v_t1, v_rem, 'quickbooks', public._sub_remittance_key(v_rem, 'quickbooks'), 'needs_mapping');
  update public.subcontractor_invoices set external_provider = 'quickbooks' where id = v_inv;
  select q.adjusted::text into v_s from public.accounting_subcontractor_remittances_to_post(v_t1, 'quickbooks') q;
  if v_s is distinct from 'false' then fails := fails || coalesce('[A1 ' || coalesce(v_s, 'null') || '] ', '[sub_accounting_sync_regression.sql:173 failure (message had a NULL part)]'); end if;

  -- T1: new tables carry the auditor write block
  select count(*) into v_n from public._tables_missing_auditor_write_trigger() t
   where t.tablename in ('accounting_account_mappings', 'subcontractor_remittance_syncs');
  if v_n <> 0 then fails := fails || coalesce('[T1 auditor block missing] ', '[sub_accounting_sync_regression.sql:178 failure (message had a NULL part)]'); end if;

  if fails is distinct from '' then raise exception 'SUB ACCOUNTING SYNC REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'sub accounting sync regression: all checks passed';
end $$;

rollback;
