-- Release review fixes (20260929090600). Runs in CI against a database built from migrations;
-- everything is rolled back.
--
-- Pins:
--   V1 (B) a line corrected before anything was paid: the original and the reversal are superseded,
--          only the re-post is payable, and it pays exactly the new amount (funder gate still applies)
--   V2 (B) the original was already paid, then the line was corrected: one click settles the shift's
--          net as a recovery; money out equals the corrected amount
--   V3 (A) a weekly invoice's shift line can't be edited or deleted straight through the API
--   V4 (A) a shift staff removed stays out of automatic billing, until staff bill it again and that
--          invoice is deleted: then the sweeper bills it like any released shift
--   V5 (A) a re-issue whose <base>-NN number is taken stops with a clear message
--   V6 (C) a web-signed-in worker can't create a shift carrying a service type, care plan, day type
--          or allowances (the pay guard refuses it, before any policy); since 20261223204000 a plain shift is refused
--          too (client_shifts.worker_no_insert: a shift naming the worker would make is_my_client() true
--          for any client, and no worker screen creates shifts)
--   V7 (G) grace notices: a second run never notifies again; stuck SMS rows become 'failed'
--   V8 CI gate helper: a table with the auditor trigger is protected, one with nothing is reported

\set ON_ERROR_STOP on
begin;
-- These pins exercise the single-approver path; the Tier 2 dual-approval path (MFA + a second
-- approver, 20261002050000) is pinned in tier2_dual_approval_regression.sql. Paying a remittance needs
-- an MFA (aal2) session in both modes (20261002050300), so the payer's claims carry aal2. Rolled back below.
update public.platform_policies set value = 'false'::jsonb where key = 'dual_factor_override';

do $$
declare
  v_t uuid; v_mgr uuid; v_admin uuid; v_wuser uuid; v_prov uuid; v_e_sub uuid; v_e_own uuid; v_e_w uuid;
  v_a uuid; v_pa uuid;
  v_item text := '01_011_0107_1_1';
  w2 date;
  s1 uuid; s2 uuid; s3 uuid; s5 uuid;
  inv uuid; inv3 uuid; inv3b uuid; inv5 uuid; v_base text;
  r1_orig uuid; r1_re uuid; r2_orig uuid; r2_re uuid;
  v_sub uuid; v_since timestamptz;
  j jsonb; n int; v numeric; v2 numeric; v_txt text;
  fails text := '';
begin
  -- ---- fixtures ------------------------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('RRV', 'rrv-' || substr(md5(random()::text),1,8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  v_mgr := gen_random_uuid(); v_admin := gen_random_uuid(); v_wuser := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'rrv-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_admin, v_wuser]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'RRV Manager'), (v_admin, v_t, 'RRV Admin'), (v_wuser, v_t, 'RRV Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_admin, 'company_admin'), (v_wuser, 'employee') on conflict do nothing;

  w2 := public.billing_week_start(current_date) - 14;
  insert into ndis.providers (entity_name) values ('RRV Subcontractor') returning id into v_prov;
  insert into public.employees (tenant_id, full_name, is_active, provider_id) values (v_t, 'RRV Sub Worker', true, v_prov) returning id into v_e_sub;
  insert into public.employees (tenant_id, full_name, is_active) values (v_t, 'RRV Own Worker', true) returning id into v_e_own;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_t, v_wuser, 'RRV Web Worker', true) returning id into v_e_w;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'RRV Alice', 'ndis', 'ndia_managed') returning id into v_a;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_a, 'ndis', 'ndis', 'active', w2 - 30, current_date + 300, 100000) returning id into v_pa;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pa, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_a, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);
  update public.claim_gate_config set require_funder_payment_before_remittance = true, remittance_days_after_funder_payment = 0 where tenant_id = v_t;
  if not found then
    insert into public.claim_gate_config (tenant_id, require_funder_payment_before_remittance, remittance_days_after_funder_payment) values (v_t, true, 0);
  end if;

  -- two subcontractor shifts (2h each) on the same weekly draft
  -- (both legs recorded, by two different people: since 20261029120000 round 8 (D25) an authorised status alone,
  -- with no leg timestamps, is not a sign-off and bills nothing for a subcontractor's shift)
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number, authorization_status,
                                    coordinator_authorized_by, coordinator_authorized_at, provider_authorized_by, provider_authorized_at)
  values (v_t, v_a, v_pa, v_e_sub, w2, '09:00', '11:00', 'completed', 100, 'ndis', v_item, 'authorized', v_mgr, now(), v_admin, now()) returning id into s1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status,
                                    unit_price, segment, ndis_support_item_number, authorization_status,
                                    coordinator_authorized_by, coordinator_authorized_at, provider_authorized_by, provider_authorized_at)
  values (v_t, v_a, v_pa, v_e_sub, w2 + 1, '09:00', '11:00', 'completed', 100, 'ndis', v_item, 'authorized', v_mgr, now(), v_admin, now()) returning id into s2;
  j := public.bill_completed_shift(s1, null);
  if not coalesce((j->>'remittance_created')::boolean, false) then raise exception 'fixture: s1 has no remittance: %', j; end if;
  j := public.bill_completed_shift(s2, null);
  if not coalesce((j->>'remittance_created')::boolean, false) then raise exception 'fixture: s2 has no remittance: %', j; end if;
  inv := (j->>'invoice_id')::uuid;
  select id into r1_orig from public.provider_remittances where shift_id = s1 and entry_kind = 'original';
  select id into r2_orig from public.provider_remittances where shift_id = s2 and entry_kind = 'original';

  -- ---- V1 corrected before anything was paid --------------------------------------------------------
  update public.invoice_line_items set quantity = 1 where invoice_id = inv and shift_id = s1;   -- server path
  select id into r1_re from public.provider_remittances where shift_id = s1 and entry_kind = 'rebill';
  if (select status from public.provider_remittances where id = r1_orig) is distinct from 'superseded'
     or exists (select 1 from public.provider_remittances where shift_id = s1 and entry_kind = 'reversal' and status <> 'superseded')
     or (select status from public.provider_remittances where id = r1_re) is distinct from 'pending' then
    fails := fails || coalesce('[V1a statuses after the correction: ' ||
      (select string_agg(entry_kind || '=' || status, ',' order by created_at) from public.provider_remittances where shift_id = s1) || '] ', '[release_review_regression.sql:88 failure (message had a NULL part)]');
  end if;
  select sum(gross_amount) into v from public.provider_remittances where shift_id = s1;
  if v is distinct from 100 then fails := fails || coalesce('[V1b ledger net ' || v || ' (want 100)] ', '[release_review_regression.sql:92 failure (message had a NULL part)]'); end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  begin
    perform public.mark_remittance_paid(r1_orig);
    fails := fails || coalesce('[V1c the superseded original was paid] ', '[release_review_regression.sql:98 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%superseded%' then fails := fails || coalesce('[V1c unexpected: ' || sqlerrm || '] ', '[release_review_regression.sql:100 failure (message had a NULL part)]'); end if;
  end;
  begin
    perform public.mark_remittance_paid(r1_re);
    fails := fails || coalesce('[V1d re-post paid before the funder paid] ', '[release_review_regression.sql:104 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'The funder has not paid%' then fails := fails || coalesce('[V1d unexpected: ' || sqlerrm || '] ', '[release_review_regression.sql:106 failure (message had a NULL part)]'); end if;
  end;
  perform public.record_funder_payment(r1_orig, now() - interval '1 day');   -- recorded on the original row
  v_txt := public.mark_remittance_paid(r1_re);
  perform set_config('role', 'postgres', true); reset role;
  if v_txt is distinct from 'paid' then fails := fails || coalesce('[V1e re-post not paid: ' || v_txt || '] ', '[release_review_regression.sql:111 failure (message had a NULL part)]'); end if;
  select coalesce(sum(gross_amount), 0) into v from public.provider_remittances where shift_id = s1 and status = 'paid';
  if v <> 100 then fails := fails || coalesce('[V1f money out ' || v || ' (want the corrected 100)] ', '[release_review_regression.sql:113 failure (message had a NULL part)]'); end if;

  -- ---- V2 original paid, then corrected ----------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  perform public.record_funder_payment(r2_orig, now() - interval '1 day');
  v_txt := public.mark_remittance_paid(r2_orig);
  perform set_config('role', 'postgres', true); reset role;
  update public.invoice_line_items set quantity = 1 where invoice_id = inv and shift_id = s2;
  select id into r2_re from public.provider_remittances where shift_id = s2 and entry_kind = 'rebill';
  if exists (select 1 from public.provider_remittances where shift_id = s2 and status = 'superseded') then
    fails := fails || coalesce('[V2a rows superseded although money had been paid] ', '[release_review_regression.sql:124 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated', 'aal', 'aal2')::text, true);
  v_txt := public.mark_remittance_paid(r2_re);
  perform set_config('role', 'postgres', true); reset role;
  if exists (select 1 from public.provider_remittances where shift_id = s2 and status <> 'paid') then
    fails := fails || coalesce('[V2b the shift was not settled as one net] ', '[release_review_regression.sql:131 failure (message had a NULL part)]');
  end if;
  select sum(gross_amount), sum(remittance_amount) into v, v2 from public.provider_remittances where shift_id = s2 and status = 'paid';
  if v is distinct from 100 then fails := fails || coalesce('[V2c net money out ' || v || ' (want 100)] ', '[release_review_regression.sql:134 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.audit_logs where tenant_id = v_t and action = 'remittance_shift_recovered'
                  and (new_data->>'shift_id')::uuid = s2 and (new_data->>'net_amount')::numeric < 0) then
    fails := fails || coalesce('[V2d no recovery audit record] ', '[release_review_regression.sql:137 failure (message had a NULL part)]');
  end if;

  -- ---- V3 direct writes to weekly shift lines --------------------------------------------------------
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_own, w2 + 2, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s3;
  perform public.bill_completed_shift(s3, null);
  inv3 := public.shift_invoice_id(s3);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    update public.invoice_line_items set quantity = 0.5 where shift_id = s3;
    fails := fails || coalesce('[V3a a weekly shift line was re-priced directly] ', '[release_review_regression.sql:149 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    delete from public.invoice_line_items where shift_id = s3;
    fails := fails || coalesce('[V3b a weekly shift line was deleted directly] ', '[release_review_regression.sql:153 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- ---- V4 removed by staff, re-billed by staff, invoice deleted ------------------------------------------
  perform public.remove_weekly_invoice_line((select id from public.invoice_line_items where shift_id = s3), 'Not delivered as rostered');
  perform set_config('role', 'postgres', true); reset role;
  perform public.bill_unbilled_completed_shifts(5000);
  if public.shift_invoice_id(s3) is not null then fails := fails || coalesce('[V4a the sweeper re-billed a shift staff removed] ', '[release_review_regression.sql:160 failure (message had a NULL part)]'); end if;
  j := public.bill_completed_shift(s3, v_mgr);
  inv3b := (j->>'invoice_id')::uuid;
  if inv3b is null then raise exception 'fixture: deliberate re-bill failed: %', j; end if;
  update public.invoices set deleted_at = now() where id = inv3b;
  if public.shift_invoice_id(s3) is not null then raise exception 'fixture: deleted invoice still holds s3'; end if;
  perform public.bill_unbilled_completed_shifts(5000);
  if public.shift_invoice_id(s3) is null then
    fails := fails || coalesce('[V4b a shift released by an invoice delete stayed unbilled because it was once removed by staff] ', '[release_review_regression.sql:168 failure (message had a NULL part)]');
  end if;

  -- ---- V5 re-issue number taken ----------------------------------------------------------------------------
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, v_e_own, w2 - 7, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s5;
  perform public.bill_completed_shift(s5, null);
  inv5 := public.shift_invoice_id(s5);
  perform public.finalize_weekly_invoices(5000);
  select invoice_number into v_base from public.invoices where id = inv5;
  if (select status::text from public.invoices where id = inv5) is distinct from 'approved' then raise exception 'fixture: invoice % not issued', v_base; end if;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, due_date)
  values (v_t, v_base || '-01', 'draft', 0, 0, 0, current_date);
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  perform public.dispute_weekly_invoice(inv5, 'Participant queried the hours');
  perform public.reopen_weekly_invoice(inv5, 'Correcting the hours');
  begin
    perform public.reissue_weekly_invoice(inv5, 'Hours confirmed');
    fails := fails || coalesce('[V5a re-issued onto a number that is taken] ', '[release_review_regression.sql:187 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Can''t re-issue as %already has that number%' then fails := fails || coalesce('[V5a unexpected: ' || sqlerrm || '] ', '[release_review_regression.sql:189 failure (message had a NULL part)]'); end if;
  end;
  perform set_config('role', 'postgres', true); reset role;
  if (select status::text from public.invoices where id = inv5) is distinct from 'draft' then fails := fails || coalesce('[V5b failed re-issue changed the invoice] ', '[release_review_regression.sql:192 failure (message had a NULL part)]'); end if;

  -- ---- V6 worker-created shifts --------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_wuser, 'role', 'authenticated')::text, true);
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, service_type)
    values (v_t, v_a, v_e_w, current_date + 1, '09:00', '10:00', 'scheduled', 'community_access');
    fails := fails || coalesce('[V6a worker created a shift with a service type] ', '[release_review_regression.sql V6a failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like 'workers cannot set %' then
      fails := fails || coalesce('[V6a refused by something other than the worker pay guard: ' || sqlerrm || '] ', '[release_review_regression.sql V6a failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, care_plan_id)
    values (v_t, v_a, v_e_w, current_date + 1, '09:00', '10:00', 'scheduled', v_pa);
    fails := fails || coalesce('[V6b worker created a shift charged to a care plan] ', '[release_review_regression.sql V6b failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like 'workers cannot set %' then
      fails := fails || coalesce('[V6b refused by something other than the worker pay guard: ' || sqlerrm || '] ', '[release_review_regression.sql V6b failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, allowances_json)
    values (v_t, v_a, v_e_w, current_date + 1, '09:00', '10:00', 'scheduled', '{"meal": 1}'::jsonb);
    fails := fails || coalesce('[V6c worker created a shift with allowances] ', '[release_review_regression.sql V6c failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like 'workers cannot set %' then
      fails := fails || coalesce('[V6c refused by something other than the worker pay guard: ' || sqlerrm || '] ', '[release_review_regression.sql V6c failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
    values (v_t, v_a, v_e_w, current_date + 1, '09:00', '10:00', 'scheduled');
    fails := fails || coalesce('[V6d worker created a plain shift for themselves] ', '[release_review_regression.sql V6d failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like '%"worker_no_insert"%' then
      fails := fails || coalesce('[V6d plain worker shift refused by something else: ' || sqlerrm || '] ', '[release_review_regression.sql V6d failure (message had a NULL part)]');
    end if;
  end;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- V7 grace notices -------------------------------------------------------------------------------------
  v_since := now() - interval '1 hour';
  insert into public.subscriptions (tenant_id, plan_code, status, stripe_subscription_id, stripe_customer_id, is_platform_billing,
                                    past_due_since, first_paid_at, last_payment_failed_at)
  values (v_t, 'business', 'past_due', 'sub_rrv_' || substr(md5(random()::text),1,8), 'cus_rrv', true, v_since, now() - interval '60 days', v_since)
  returning id into v_sub;
  perform public.run_billing_grace_notices();
  -- simulate a lost idempotency check: the stage looks new to the run, but the admin's notice row exists
  delete from public.billing_grace_notices where subscription_id = v_sub and channel <> 'in_app';
  perform public.run_billing_grace_notices();
  select count(*) into n from public.notifications where tenant_id = v_t and user_id = v_admin and link = '/settings/subscription';
  if n <> 1 then fails := fails || coalesce('[V7a admin notified ' || n || ' times for one stage] ', '[release_review_regression.sql:229 failure (message had a NULL part)]'); end if;
  insert into public.billing_grace_notices (tenant_id, subscription_id, past_due_since, stage, channel, recipient_user_id, recipient, message, status, attempts, updated_at)
  values (v_t, v_sub, v_since - interval '1 day', 'start', 'sms', v_admin, '+61400000009', 'x', 'pending', 3, now() - interval '2 hours');
  perform public.run_billing_grace_notices();
  if not exists (select 1 from public.billing_grace_notices where subscription_id = v_sub and past_due_since = v_since - interval '1 day'
                  and channel = 'sms' and status = 'failed' and detail like 'not sent after 3 attempts%') then
    fails := fails || coalesce('[V7b a stuck SMS stayed pending] ', '[release_review_regression.sql:235 failure (message had a NULL part)]');
  end if;

  -- ---- V8 auditor gate helper -------------------------------------------------------------------------------
  create table public.rrv_gate_probe (id int primary key, tenant_id uuid);
  alter table public.rrv_gate_probe enable row level security;
  if not exists (select 1 from public._tables_missing_auditor_block() where tablename = 'rrv_gate_probe') then
    fails := fails || coalesce('[V8a an unprotected table was not reported] ', '[release_review_regression.sql:242 failure (message had a NULL part)]');
  end if;
  perform public._attach_auditor_write_block();
  if exists (select 1 from public._tables_missing_auditor_block() where tablename = 'rrv_gate_probe') then
    fails := fails || coalesce('[V8b a table with the auditor trigger was reported] ', '[release_review_regression.sql:246 failure (message had a NULL part)]');
  end if;
  alter table public.rrv_gate_probe disable trigger trg_auditor_read_only;
  if not exists (select 1 from public._tables_missing_auditor_block() where tablename = 'rrv_gate_probe') then
    fails := fails || coalesce('[V8c a disabled auditor trigger counted as protection] ', '[release_review_regression.sql:250 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public._tables_missing_auditor_block()', 'execute') then
    fails := fails || coalesce('[V8d gate helper callable by clients] ', '[release_review_regression.sql:253 failure (message had a NULL part)]');
  end if;

  -- V9: the anon demo_requests INSERT policy is gone (submit-demo-request edge function is the only path).
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'demo_requests'
              and policyname = 'Anyone can submit demo request') then
    fails := fails || coalesce('[V9 anon demo_requests insert policy still present] ', '[release_review_regression.sql:259 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'release_review_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'release_review_regression PASS';
end $$;

rollback;
