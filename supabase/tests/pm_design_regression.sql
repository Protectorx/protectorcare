-- Plan manager to the Desktop design (20260928110000): claims board state, risk review (scores,
-- hold/clear), batch re-export, remittance exceptions, coordinator alert and sidebar badges.
-- Runs in CI against a database built from migrations.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_p uuid; v_e uuid; v_e2 uuid; v_sc uuid; v_admin uuid; v_member uuid; v_x uuid; v_scm uuid;
  v_a uuid; v_b uuid; v_c uuid; v_n int; v_s text; v_j jsonb; v_ids uuid[]; v_batch text; v_rej uuid; v_exc uuid;
  fails text := '';
begin
  insert into public.tenants (name, slug, plan) values ('PMD tenant', 'pmd-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_admin := gen_random_uuid(); v_member := gen_random_uuid(); v_x := gen_random_uuid(); v_scm := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'pmd-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_admin, v_member, v_x, v_scm]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, null, 'PM Admin'), (v_member, null, 'PM Member'), (v_x, null, 'Other PM'), (v_scm, null, 'SC')
    on conflict (id) do update set tenant_id = excluded.tenant_id;

  insert into public.clients (tenant_id, name, segment, status, ndis_number) values (v_t, 'PMD Participant', 'ndis', 'active', '431234567') returning id into v_p;
  update public.clients set ndis_number_enc = coalesce(ndis_number_enc, pgp_sym_encrypt('431234567', public._pii_key())), ndis_number = null where id = v_p;

  insert into public.business_entities (tenant_id, entity_type, legal_name, status, ndis_registration_id)
  values (v_t, 'plan_management', 'Precision PM', 'active', '4050012345') returning id into v_e;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, ndis_registration_id)
  values (v_t, 'plan_management', 'Other PM', 'active', '4050099999') returning id into v_e2;
  insert into public.business_entities (tenant_id, entity_type, legal_name, status) values (v_t, 'support_coordination', 'Clear Path SC', 'active') returning id into v_sc;
  insert into public.business_entity_members (entity_id, user_id, role, active) values
    (v_e, v_admin, 'owner', true), (v_e, v_member, 'member', true), (v_e2, v_x, 'owner', true), (v_sc, v_scm, 'owner', true);
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values
    (v_t, v_p, v_e, 'pm', 'active'), (v_t, v_p, v_sc, 'sc', 'active');

  insert into ndis.papl_catalogue (item_number, item_name, unit, price_national, price_remote, effective_from)
  values ('99_PMD_TEST_1', 'PMD regression item', 'H', 67.56, 94.58, '2020-07-01');

  -- A: pending, one line over the cap. B: pending, within the cap. C: approved, will be claimed.
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'INV-PMD-A', 80, 80, 'payable') returning id into v_a;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'INV-PMD-B', 67.56, 67.56, 'payable') returning id into v_b;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values (v_t, 'INV-PMD-C', 200, 200, 'payable') returning id into v_c;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, decision)
  values (v_t, v_a, v_p, v_e, 'pending'), (v_t, v_b, v_p, v_e, 'pending'), (v_t, v_c, v_p, v_e, 'pending')
  on conflict (invoice_id) do update set decision = 'pending', entity_id = excluded.entity_id, participant_id = excluded.participant_id;
  update public.pm_invoice_reviews set decision = 'approved', decided_at = now() where invoice_id = v_c;
  insert into public.invoice_line_items (invoice_id, tenant_id, description, quantity, unit_price, support_item_number, service_date) values
    (v_a, v_t, 'Over cap', 1, 80.00, '99_PMD_TEST_1', current_date),
    (v_b, v_t, 'Within cap', 1, 67.56, '99_PMD_TEST_1', current_date),
    (v_c, v_t, 'Within cap', 2, 67.56, '99_PMD_TEST_1', current_date);

  perform set_config('role', 'authenticated', true);

  -- ---- B1: board state per invoice; outsiders see nothing ----------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  select string_agg(invoice_number || ':' || decision || ':' || problem_lines || '/' || line_count, ',' order by invoice_number) into v_s
    from public.get_pm_claims_board(v_e);
  if v_s is distinct from 'INV-PMD-A:pending:1/1,INV-PMD-B:pending:0/1,INV-PMD-C:approved:0/1' then fails := fails || coalesce('[B1a ' || coalesce(v_s, 'null') || '] ', '[pm_design_regression.sql:57 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.get_pm_claims_board(v_e);
  if v_n <> 0 then fails := fails || coalesce('[B1b another firm read the board] ', '[pm_design_regression.sql:60 failure (message had a NULL part)]'); end if;

  -- ---- Q1: claim C (two lines), export, re-export while waiting ------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform public.pm_draft_ndia_claims(v_c, '[
    {"support_item_number":"99_PMD_TEST_1","delivered_from":"2026-08-12","hours":1,"unit_price":67.56},
    {"support_item_number":"99_PMD_TEST_1","delivered_from":"2026-08-13","hours":1,"unit_price":67.56}]');
  select array_agg(c.id) into v_ids from public.get_pm_ndia_claims(v_e) c where c.status = 'draft';
  select min(x.batch_number) into v_batch from public.pm_export_ndia_claims(v_e, v_ids) x;
  select count(*) into v_n from public.pm_reexport_ndia_batch(v_e, v_batch);
  if v_n <> 2 then fails := fails || coalesce('[Q1a re-export returned ' || v_n || ' rows] ', '[pm_design_regression.sql:70 failure (message had a NULL part)]'); end if;
  select coalesce(exported_lines, -1) into v_n from public.get_pm_claims_board(v_e) where invoice_id = v_c;
  if v_n is distinct from 2 then fails := fails || coalesce('[Q1b board exported_lines ' || coalesce(v_n, -1) || '] ', '[pm_design_regression.sql:72 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  begin
    perform * from public.pm_reexport_ndia_batch(v_e, v_batch);
    fails := fails || coalesce('[Q1c a non-admin re-exported NDIS numbers] ', '[pm_design_regression.sql:76 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[Q1c unexpected: ' || sqlerrm || '] ', '[pm_design_regression.sql:77 failure (message had a NULL part)]'); end if; end;

  -- ---- R1: outcomes — unmatched lines are kept as remittance exceptions ----------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  v_j := public.pm_record_ndia_outcomes(v_e, '[
    {"claim_reference":"INV-PMD-C-1","status":"paid","amount":67.56},
    {"claim_reference":"INV-PMD-C-2","status":"rejected","reject_code":"PB0003","reject_reason":"Insufficient funds"},
    {"claim_reference":"GHOST-9","status":"paid","amount":38.20}]');
  if (v_j->>'matched')::int is distinct from 2 or v_j->'unmatched' is distinct from '["GHOST-9"]'::jsonb then fails := fails || coalesce('[R1a ' || v_j::text || '] ', '[pm_design_regression.sql:85 failure (message had a NULL part)]'); end if;
  select x.id, count(*) over () into v_exc, v_n from public.get_pm_remittance_exceptions(v_e) x where x.resolved_at is null;
  if coalesce(v_n, 0) <> 1 then fails := fails || coalesce('[R1b expected 1 open exception, got ' || coalesce(v_n, 0) || '] ', '[pm_design_regression.sql:87 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_resolve_remittance_exception(v_exc, 'not ours');
    fails := fails || coalesce('[R1c another firm resolved the exception] ', '[pm_design_regression.sql:91 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[R1c unexpected: ' || sqlerrm || '] ', '[pm_design_regression.sql:92 failure (message had a NULL part)]'); end if; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform public.pm_resolve_remittance_exception(v_exc, 'Adjustment for an earlier paper claim — matched to receipt 1182');
  select count(*) into v_n from public.get_pm_remittance_exceptions(v_e) x where x.resolved_at is null;
  if v_n <> 0 then fails := fails || coalesce('[R1d exception still open] ', '[pm_design_regression.sql:96 failure (message had a NULL part)]'); end if;

  -- ---- R2: importing the same results file again changes nothing ----------------------------------
  v_j := public.pm_record_ndia_outcomes(v_e, '[
    {"claim_reference":"INV-PMD-C-1","status":"paid","amount":67.56},
    {"claim_reference":"INV-PMD-C-2","status":"rejected","reject_code":"PB0003","reject_reason":"Insufficient funds"},
    {"claim_reference":"GHOST-9","status":"paid","amount":38.20}]');
  if (v_j->>'matched')::int is distinct from 0 or v_j->'already_recorded' is distinct from '["INV-PMD-C-1","INV-PMD-C-2"]'::jsonb or v_j->'unmatched' is distinct from '["GHOST-9"]'::jsonb then
    fails := fails || coalesce('[R2a ' || v_j::text || '] ', '[pm_design_regression.sql:104 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.get_pm_remittance_exceptions(v_e);
  if v_n <> 1 then fails := fails || coalesce('[R2b re-import stacked or re-opened exceptions: ' || v_n || '] ', '[pm_design_regression.sql:107 failure (message had a NULL part)]'); end if;

  -- ---- Q2: nothing left awaiting the NDIA → re-export refuses ------------------------------------
  begin
    perform * from public.pm_reexport_ndia_batch(v_e, v_batch);
    fails := fails || coalesce('[Q2 re-exported a settled batch] ', '[pm_design_regression.sql:112 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'nothing_awaiting' then fails := fails || coalesce('[Q2 unexpected: ' || sqlerrm || '] ', '[pm_design_regression.sql:113 failure (message had a NULL part)]'); end if; end;

  -- ---- C1: alert the support coordinator about the rejected line ----------------------------------
  select id into v_rej from public.get_pm_ndia_claims(v_e) where claim_reference = 'INV-PMD-C-2';
  v_n := public.pm_alert_coordinator(v_rej);
  if v_n is distinct from 1 then fails := fails || coalesce('[C1a alerted ' || v_n || ' coordinator members] ', '[pm_design_regression.sql:118 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true);
  select count(*) into v_n from public.notifications where user_id = v_scm and link = '/entity?s=budgets';
  if v_n <> 1 then fails := fails || coalesce('[C1b coordinator not notified] ', '[pm_design_regression.sql:121 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.pm_alert_coordinator((select id from public.get_pm_ndia_claims(v_e) where claim_reference = 'INV-PMD-C-1'));
    fails := fails || coalesce('[C1c alerted on a paid line] ', '[pm_design_regression.sql:125 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_rejected' then fails := fails || coalesce('[C1c unexpected: ' || sqlerrm || '] ', '[pm_design_regression.sql:126 failure (message had a NULL part)]'); end if; end;

  -- ---- B2: the rejected line is an open exception on the board until the invoice is claimed again --
  select b.rejected_lines || ':' || coalesce(b.reject_code, '-') into v_s from public.get_pm_claims_board(v_e) b where b.invoice_id = v_c;
  if v_s is distinct from '1:PB0003' then fails := fails || coalesce('[B2a ' || coalesce(v_s, 'null') || '] ', '[pm_design_regression.sql:130 failure (message had a NULL part)]'); end if;

  -- ---- K1: risk scores from real signals ---------------------------------------------------------
  -- A: over cap 35 + 1 NDIA rejection for this provider 10 + new relationship 10 = 55. B: 10 + 10 = 20.
  -- C has live claim lines, so it is no longer open for review.
  select string_agg(invoice_number || '=' || score, ',' order by invoice_number) into v_s from public.get_pm_risk_flags(v_e);
  if v_s is distinct from 'INV-PMD-A=55,INV-PMD-B=20' then fails := fails || coalesce('[K1a ' || coalesce(v_s, 'null') || '] ', '[pm_design_regression.sql:136 failure (message had a NULL part)]'); end if;
  select signals::text into v_s from public.get_pm_risk_flags(v_e) where invoice_id = v_a;
  if v_s is null or v_s not like '%18.4% above the NDIS price limit%' then fails := fails || coalesce('[K1b manifest: ' || coalesce(v_s, 'null') || '] ', '[pm_design_regression.sql:138 failure (message had a NULL part)]'); end if;

  -- ---- G1: sidebar badges -------------------------------------------------------------------------
  v_j := public.get_pm_workspace_badges(v_e);
  if v_j is distinct from '{"invoices":0,"validation":1,"risk":1}'::jsonb then fails := fails || coalesce('[G1 ' || coalesce(v_j::text, 'null') || '] ', '[pm_design_regression.sql:142 failure (message had a NULL part)]'); end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_x, 'role', 'authenticated')::text, true);
  if public.get_pm_workspace_badges(v_e) is distinct from '{}'::jsonb then fails := fails || coalesce('[G2 outsider read badges] ', '[pm_design_regression.sql:144 failure (message had a NULL part)]'); end if;

  -- ---- K2: only the firm's admins decide ----------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_member, 'role', 'authenticated')::text, true);
  begin
    perform public.pm_decide_risk_flag(v_e, v_a, 'held');
    fails := fails || coalesce('[K2 member held an invoice] ', '[pm_design_regression.sql:150 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_authorised' then fails := fails || coalesce('[K2 unexpected: ' || sqlerrm || '] ', '[pm_design_regression.sql:151 failure (message had a NULL part)]'); end if; end;

  -- ---- K3: hold queries the invoice with the manifest; clear drops the flag -----------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform public.pm_decide_risk_flag(v_e, v_a, 'held', 'Asked provider for the quote');
  perform public.pm_decide_risk_flag(v_e, v_b, 'cleared');
  perform set_config('role', 'postgres', true);
  select decision || '|' || (reasoning like 'Risk hold (score 55): rate 18.4% above%')::text into v_s from public.pm_invoice_reviews where invoice_id = v_a;
  if v_s is distinct from 'queried|true' then fails := fails || coalesce('[K3a ' || coalesce(v_s, 'null') || '] ', '[pm_design_regression.sql:159 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.audit_logs where entity_id in (v_a, v_b) and action in ('pm_risk_held', 'pm_risk_cleared');
  if v_n <> 2 then fails := fails || coalesce('[K3b expected 2 audit rows, got ' || v_n || '] ', '[pm_design_regression.sql:161 failure (message had a NULL part)]'); end if;
  select count(*) into v_n from public.pm_risk_reviews where entity_id = v_e;
  if v_n <> 2 then fails := fails || coalesce('[K3c expected 2 risk reviews, got ' || v_n || '] ', '[pm_design_regression.sql:163 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  select count(*) into v_n from public.get_pm_risk_flags(v_e);
  if v_n <> 0 then fails := fails || coalesce('[K3d ' || v_n || ' flags still open] ', '[pm_design_regression.sql:166 failure (message had a NULL part)]'); end if;
  begin
    perform public.pm_decide_risk_flag(v_e, v_b, 'cleared');
    fails := fails || coalesce('[K3e cleared twice] ', '[pm_design_regression.sql:169 failure (message had a NULL part)]');
  exception when others then if sqlerrm <> 'not_flagged' then fails := fails || coalesce('[K3e unexpected: ' || sqlerrm || '] ', '[pm_design_regression.sql:170 failure (message had a NULL part)]'); end if; end;

  -- ---- W1: nobody writes the new tables around the functions --------------------------------------
  begin
    insert into public.pm_risk_reviews (entity_id, invoice_id, outcome, score, reviewed_by) values (v_e, v_a, 'cleared', 0, v_admin);
    fails := fails || coalesce('[W1 direct insert into pm_risk_reviews] ', '[pm_design_regression.sql:175 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  reset role;
  if fails is distinct from '' then
    raise exception 'PM DESIGN REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'pm design regression: all checks passed';
end $$;

rollback;
