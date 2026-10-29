-- Weekly grouped participant invoices (20260929040000_weekly_participant_invoices). Runs in CI against a
-- database built from migrations; everything is rolled back.
--
-- Pins:
--   W1  shifts for the same participant, week and payer accumulate as lines on ONE draft invoice
--   W2  a different payer (Support at Home vs NDIA) or participant gets its own invoice
--   W3  per-line NDIS data: support item, service date, unit, quantity, rate, shift_id
--   W4  a shift can only ever be on one live invoice (re-bill = existing; second live link refused)
--   W5  the generator (bill_selected_shifts) adds to the right weekly invoice and still refuses unpriced
--   W6  an OPEN weekly draft can't be issued / renumbered by a plain update, or forged from the app
--   W7  "Issue now": staff only, closed weeks only
--   W8  finalize_weekly_invoices issues closed weeks only: number, approved, dates, lock; idempotent
--   W9  downstream at issue: NDIS claims per line (NDIA route only); PM route queues or loudly notifies
--   W10 billing runs never pick up an open weekly draft
--   W11 late shift for an issued week -> supplementary draft, issued next run
--   W12 soft-deleting an issued invoice frees its shifts; re-billing never double-debits the budget
--       (the delete reverses the debit and the re-bill re-posts it; the net stays the billed amount)
--   W13 consumers resolve the participant of a weekly invoice
--   W14 the cron job is scheduled; new functions are VOLATILE SECURITY DEFINER with a search_path
--   W15 a plain update can't take an issued weekly invoice back to draft (only reopen_weekly_invoice on a
--       DISPUTED invoice can; see weekly_invoice_revisions_regression.sql)
--   W16 an existing invoice can't be re-typed as a weekly invoice from the app
--   W17 billing_week_start is the ISO Monday independent of the session TimeZone
--   (W12g) a re-billed shift's draft NDIS claim moves to the live invoice

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_mgr uuid; v_emp_user uuid;
  v_a uuid; v_b uuid; v_pa uuid; v_pa_sah uuid; v_pb uuid;
  v_item text := '01_011_0107_1_1';
  v_today date := current_date;
  w2 date; w1 date; wc date;
  s1 uuid; s2 uuid; s_sah uuid; s_b uuid; s_cur uuid; s_b_cur uuid; s_w1 uuid; s_late uuid; s_unpriced uuid; s_gen uuid;
  inv_a uuid; inv_sah uuid; inv_b uuid; inv_cur uuid; inv_b_cur uuid; inv_w1 uuid; inv_late uuid;
  j jsonb; n int; v numeric; v_txt text;
  fails text := '';
begin
  -- ---- fixtures (tenant in UTC so "this week" is deterministic against current_date) ----------------
  insert into public.tenants (name, slug) values ('WKI', 'wki-' || substr(md5(random()::text),1,8)) returning id into v_t;
  update public.tenants set timezone = 'UTC' where id = v_t;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_t, 'ndis', 'registered', now());
  v_mgr := gen_random_uuid(); v_emp_user := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'wki-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp_user]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'WKI Manager'), (v_emp_user, v_t, 'WKI Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_emp_user, 'employee') on conflict do nothing;

  wc := public.billing_week_start(v_today);
  w1 := wc - 7;
  w2 := wc - 14;

  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'WKI Alice', 'ndis', 'ndia_managed') returning id into v_a;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'WKI Bob', 'ndis', 'plan_managed') returning id into v_b;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_a, 'ndis', 'ndis', 'active', w2 - 30, v_today + 300, 100000) returning id into v_pa;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_a, 'aged_care', 'aged_care', 'active', w2 - 30, v_today + 300, 100000) returning id into v_pa_sah;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget, plan_manager)
  values (v_t, v_b, 'ndis', 'ndis', 'active', w2 - 30, v_today + 300, 100000, 'WKI Plan Managers') returning id into v_pb;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_pa, v_a, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', w2 - 30, 'regression fixture'),
         (v_t, v_pb, v_b, 1, 'ndis.plan_managed', 'ndis', 'plan_managed', 'active', w2 - 30, 'regression fixture');
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, status, effective_from, reason)
  values (v_t, v_pa_sah, v_a, 1, 'aged_care.sah', 'aged_care', 'active', w2 - 30, 'regression fixture');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_a, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);

  -- week W-2: two NDIA shifts for Alice (one overnight), one SaH shift for Alice, one plan-managed for Bob
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2, '09:00', '11:00', 'completed', 100, 'ndis', v_item) returning id into s1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2 + 6, '22:00', '02:00', 'completed', 50, 'ndis', v_item) returning id into s2;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment)
  values (v_t, v_a, v_pa_sah, w2 + 1, '13:00', '14:00', 'completed', 80, 'aged_care') returning id into s_sah;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_b, v_pb, w2 + 3, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s_b;
  -- week W-1 (closed, not yet issued) and the current (open) week
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w1 + 2, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s_w1;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, wc, '00:00', '01:00', 'completed', 100, 'ndis', v_item) returning id into s_cur;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_b, v_pb, wc, '00:00', '01:00', 'completed', 100, 'ndis', v_item) returning id into s_b_cur;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2 + 2, '09:00', '10:00', 'completed', null, 'ndis', v_item) returning id into s_unpriced;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2 + 3, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s_gen;

  -- ---- W1 / W2 / W3 accumulate ----------------------------------------------------------------------
  j := public.bill_completed_shift(s1, null);
  inv_a := (j->>'invoice_id')::uuid;
  if not coalesce((j->>'billed')::boolean, false) or not coalesce((j->>'new_invoice')::boolean, false)
     or (j->>'week_start')::date is distinct from w2 or not coalesce((j->>'week_closed')::boolean, false) then
    fails := fails || coalesce('[W1a first shift: ' || j::text || '] ', '[weekly_invoices_regression.sql:99 failure (message had a NULL part)]');
  end if;
  j := public.bill_completed_shift(s2, null);
  if (j->>'invoice_id')::uuid is distinct from inv_a or coalesce((j->>'new_invoice')::boolean, true) then
    fails := fails || coalesce('[W1b same participant/week/payer did not share the invoice: ' || j::text || '] ', '[weekly_invoices_regression.sql:103 failure (message had a NULL part)]');
  end if;
  if (j->>'hours')::numeric is distinct from 4 then fails := fails || coalesce('[W1c overnight hours: ' || j::text || '] ', '[weekly_invoices_regression.sql:105 failure (message had a NULL part)]'); end if;
  select count(*), sum(li.subtotal) into n, v from public.invoice_line_items li where li.invoice_id = inv_a;
  if n <> 2 or v is distinct from 400 then fails := fails || coalesce('[W1d lines=' || n || ' sum=' || v || '] ', '[weekly_invoices_regression.sql:107 failure (message had a NULL part)]'); end if;
  select total into v from public.invoices where id = inv_a;
  if v is distinct from 400 then fails := fails || coalesce('[W1e draft total ' || v || ' <> sum of lines] ', '[weekly_invoices_regression.sql:109 failure (message had a NULL part)]'); end if;
  if coalesce((select invoice_number from public.invoices where id = inv_a), '') not like 'DRAFT-%'
     or (select status::text from public.invoices where id = inv_a) is distinct from 'draft' then
    fails := fails || coalesce('[W1f open invoice is not a DRAFT] ', '[weekly_invoices_regression.sql:112 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.invoice_line_items li where li.invoice_id = inv_a
              and (li.support_item_number is distinct from v_item or li.service_date is null or li.shift_id is null
                   or li.unit is null or li.quantity <= 0 or li.unit_price <= 0)) then
    fails := fails || coalesce('[W3 a line is missing item/date/unit/qty/rate/shift] ', '[weekly_invoices_regression.sql:117 failure (message had a NULL part)]');
  end if;

  j := public.bill_completed_shift(s_sah, null);
  inv_sah := (j->>'invoice_id')::uuid;
  if inv_sah is null or inv_sah = inv_a then fails := fails || coalesce('[W2a SaH payer merged into the NDIA invoice: ' || j::text || '] ', '[weekly_invoices_regression.sql:122 failure (message had a NULL part)]'); end if;
  j := public.bill_completed_shift(s_b, null);
  inv_b := (j->>'invoice_id')::uuid;
  if inv_b is null or inv_b in (inv_a, inv_sah) then fails := fails || coalesce('[W2b other participant shared an invoice] ', '[weekly_invoices_regression.sql:125 failure (message had a NULL part)]'); end if;
  j := public.bill_completed_shift(s_w1, null);
  inv_w1 := (j->>'invoice_id')::uuid;
  j := public.bill_completed_shift(s_cur, null);
  inv_cur := (j->>'invoice_id')::uuid;
  if inv_cur is null or inv_cur in (inv_a, inv_w1) or coalesce((j->>'week_closed')::boolean, true) then
    fails := fails || coalesce('[W2c current week: ' || j::text || '] ', '[weekly_invoices_regression.sql:131 failure (message had a NULL part)]');
  end if;
  j := public.bill_completed_shift(s_b_cur, null);
  inv_b_cur := (j->>'invoice_id')::uuid;

  -- ---- W4 one live invoice per shift ------------------------------------------------------------------
  j := public.bill_completed_shift(s1, null);
  if not coalesce((j->>'existing')::boolean, false) or (j->>'invoice_id')::uuid is distinct from inv_a then
    fails := fails || coalesce('[W4a re-bill: ' || j::text || '] ', '[weekly_invoices_regression.sql:139 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.invoice_line_items where shift_id = s1;
  if n <> 1 then fails := fails || coalesce('[W4b re-bill added a line (' || n || ')] ', '[weekly_invoices_regression.sql:142 failure (message had a NULL part)]'); end if;
  begin
    insert into public.invoice_shift_links (tenant_id, shift_id, invoice_id) values (v_t, s1, inv_sah);
    fails := fails || coalesce('[W4c a second live link for a shift was accepted] ', '[weekly_invoices_regression.sql:145 failure (message had a NULL part)]');
  exception when unique_violation then null; end;

  -- ---- W5 generator ------------------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    perform public.bill_selected_shifts(array[s_gen, s_unpriced]);
    fails := fails || coalesce('[W5a an unpriced shift was invoiced] ', '[weekly_invoices_regression.sql:153 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'UNPRICED_SHIFTS%' then fails := fails || coalesce('[W5a unexpected: ' || sqlerrm || '] ', '[weekly_invoices_regression.sql:155 failure (message had a NULL part)]'); end if;
  end;
  j := public.bill_selected_shifts(array[s_gen, s1]);
  if (j->>'billed')::int is distinct from 1 or (j->>'not_billed')::int is distinct from 1 then
    fails := fails || coalesce('[W5b generator: ' || j::text || '] ', '[weekly_invoices_regression.sql:159 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true); reset role;
  if public.shift_invoice_id(s_gen) is distinct from inv_a then fails := fails || coalesce('[W5c generator did not add to the participant-week invoice] ', '[weekly_invoices_regression.sql:162 failure (message had a NULL part)]'); end if;

  -- ---- W6 open drafts are protected ----------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    update public.invoices set status = 'sent' where id = inv_cur;
    fails := fails || coalesce('[W6a an open weekly draft was marked sent] ', '[weekly_invoices_regression.sql:169 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'WEEKLY_INVOICE_OPEN%' then fails := fails || coalesce('[W6a unexpected: ' || sqlerrm || '] ', '[weekly_invoices_regression.sql:171 failure (message had a NULL part)]'); end if;
  end;
  begin
    insert into public.invoices (id, tenant_id, invoice_number, source_type, source_id, billing_client_id, billing_week_start, billing_payer_key)
    select g, v_t, 'FORGED-' || g, 'participant_week', g, v_a, wc, 'x' from gen_random_uuid() g;
    fails := fails || coalesce('[W6b a weekly invoice was created by hand] ', '[weekly_invoices_regression.sql:176 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, shift_id)
    values (v_t, inv_cur, 'forged', 1, 1, s_unpriced);
    fails := fails || coalesce('[W6c a shift line was added by hand] ', '[weekly_invoices_regression.sql:181 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('role', 'postgres', true); reset role;

  -- ---- W7 Issue now --------------------------------------------------------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_emp_user, 'role', 'authenticated')::text, true);
  begin
    perform public.issue_weekly_invoices(array[inv_w1]);
    fails := fails || coalesce('[W7a a worker issued an invoice] ', '[weekly_invoices_regression.sql:190 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  j := public.issue_weekly_invoices(array[inv_cur]);
  if (j->>'issued')::int is distinct from 0 or j->'results'->0->>'reason' is distinct from 'week_open' then
    fails := fails || coalesce('[W7b open week issued early: ' || j::text || '] ', '[weekly_invoices_regression.sql:195 failure (message had a NULL part)]');
  end if;
  j := public.approve_shift_invoices(array[inv_cur]);
  if (j->>'approved')::int is distinct from 0 or (j->>'still_open')::int is distinct from 1 then fails := fails || coalesce('[W7c approve issued an open week: ' || j::text || '] ', '[weekly_invoices_regression.sql:198 failure (message had a NULL part)]'); end if;
  j := public.issue_weekly_invoices(array[inv_w1]);
  if (j->>'issued')::int is distinct from 1 then fails := fails || coalesce('[W7d closed week not issued now: ' || j::text || '] ', '[weekly_invoices_regression.sql:200 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  if (select status::text from public.invoices where id = inv_w1) is distinct from 'approved'
     or (select approved_by from public.invoices where id = inv_w1) is distinct from v_mgr then
    fails := fails || coalesce('[W7e Issue now did not approve as the manager] ', '[weekly_invoices_regression.sql:204 failure (message had a NULL part)]');
  end if;

  -- ---- W10 (before issue) billing runs ignore open drafts ----------------------------------------------
  if exists (select 1 from public._billing_run_candidates(v_t, 'plan_managed_invoices', w2 - 30, v_today + 1) c
              where c.ref_id in (inv_b, inv_b_cur)) then
    fails := fails || coalesce('[W10a an open weekly draft is a billing-run candidate] ', '[weekly_invoices_regression.sql:210 failure (message had a NULL part)]');
  end if;

  -- ---- W8 / W9 finalize ----------------------------------------------------------------------------------
  j := public.finalize_weekly_invoices(5000);
  if (j->>'failed')::int is distinct from 0 then fails := fails || coalesce('[W8a finalize failures: ' || j::text || '] ', '[weekly_invoices_regression.sql:215 failure (message had a NULL part)]'); end if;
  select count(*) into n from public.invoices
   where tenant_id = v_t and source_type = 'participant_week' and status = 'approved' and deleted_at is null;
  if n <> 4 then fails := fails || coalesce('[W8b expected 4 issued (A, A-SaH, B, A W-1), got ' || n || '] ', '[weekly_invoices_regression.sql:218 failure (message had a NULL part)]'); end if;
  if (select status::text from public.invoices where id = inv_cur) is distinct from 'draft'
     or (select status::text from public.invoices where id = inv_b_cur) is distinct from 'draft' then
    fails := fails || coalesce('[W8c the open week was issued] ', '[weekly_invoices_regression.sql:221 failure (message had a NULL part)]');
  end if;
  if coalesce((select invoice_number from public.invoices where id = inv_a), '') !~ '^NDIS-\d+$'
     or coalesce((select invoice_number from public.invoices where id = inv_sah), '') !~ '^SAH-\d+$' then
    fails := fails || coalesce('[W8d numbering/prefix] ', '[weekly_invoices_regression.sql:225 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.invoices where id in (inv_a, inv_sah, inv_b)
              and (not coalesce(is_locked, false) or due_date is distinct from issued_date + 14 or total <= 0)) then
    fails := fails || coalesce('[W8e issued invoice not locked / wrong dates / zero] ', '[weekly_invoices_regression.sql:229 failure (message had a NULL part)]');
  end if;
  if (select total from public.invoices where id = inv_a) is distinct from 500 then   -- 2h@100 + 4h@50 + 1h@100
    fails := fails || coalesce('[W8f A total ' || (select total from public.invoices where id = inv_a) || '] ', '[weekly_invoices_regression.sql:232 failure (message had a NULL part)]');
  end if;
  j := public.finalize_weekly_invoices(5000);
  select count(*) into n from public.invoices where tenant_id = v_t and source_type = 'participant_week' and status = 'approved';
  if n <> 4 then fails := fails || coalesce('[W8g finalize not idempotent (' || n || ')] ', '[weekly_invoices_regression.sql:236 failure (message had a NULL part)]'); end if;

  select count(*) into n from public.ndis_claims where invoice_id = inv_a;
  if n <> 3 then fails := fails || coalesce('[W9a expected one NDIS claim per NDIA line (3), got ' || n || '] ', '[weekly_invoices_regression.sql:239 failure (message had a NULL part)]'); end if;
  if exists (select 1 from public.ndis_claims c join public.invoice_line_items li on li.shift_id = c.shift_id
              where c.invoice_id = inv_a and (c.total is distinct from round(li.subtotal, 2) or c.supports_delivered_from is distinct from li.service_date)) then
    fails := fails || coalesce('[W9b claim does not match its line] ', '[weekly_invoices_regression.sql:242 failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.ndis_claims where invoice_id in (inv_sah, inv_b);
  if n <> 0 then fails := fails || coalesce('[W9c claims drafted on non-NDIA routes (' || n || ')] ', '[weekly_invoices_regression.sql:245 failure (message had a NULL part)]'); end if;
  if not exists (select 1 from public.pm_invoice_reviews where invoice_id = inv_b)
     and not exists (select 1 from public.notifications where tenant_id = v_t and user_id = v_mgr
                      and title = 'Weekly invoice not queued for plan-manager review') then
    fails := fails || coalesce('[W9d plan-managed invoice neither queued for PM review nor reported] ', '[weekly_invoices_regression.sql:249 failure (message had a NULL part)]');
  end if;

  -- ---- W11 late shift -> supplementary draft ---------------------------------------------------------------
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_a, v_pa, w2 + 4, '09:00', '10:00', 'completed', 100, 'ndis', v_item) returning id into s_late;
  j := public.bill_completed_shift(s_late, null);
  inv_late := (j->>'invoice_id')::uuid;
  if inv_late is null or inv_late = inv_a or not coalesce((j->>'new_invoice')::boolean, false) then fails := fails || coalesce('[W11a late shift: ' || j::text || '] ', '[weekly_invoices_regression.sql:257 failure (message had a NULL part)]'); end if;
  perform public.finalize_weekly_invoices(5000);
  if (select status::text from public.invoices where id = inv_late) is distinct from 'approved' then fails := fails || coalesce('[W11b supplementary not issued] ', '[weekly_invoices_regression.sql:259 failure (message had a NULL part)]'); end if;

  -- ---- W12 soft delete -> release -> re-bill, never a second debit ---------------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  begin
    delete from public.invoice_line_items where invoice_id = inv_a;
    fails := fails || coalesce('[W12a lines of an issued invoice were deleted] ', '[weekly_invoices_regression.sql:266 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  select count(*) into n from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  if n <> 1 then fails := fails || coalesce('[W12b expected one debit for the shift, got ' || n || '] ', '[weekly_invoices_regression.sql:270 failure (message had a NULL part)]'); end if;
  update public.invoices set deleted_at = now() where id = inv_a;
  if public.shift_invoice_id(s1) is not null then fails := fails || coalesce('[W12c deleting the invoice did not free the shift] ', '[weekly_invoices_regression.sql:272 failure (message had a NULL part)]'); end if;
  perform public.bill_unbilled_completed_shifts(500);
  if public.shift_invoice_id(s1) is null or public.shift_invoice_id(s1) = inv_a then fails := fails || coalesce('[W12d the freed shift was not re-billed] ', '[weekly_invoices_regression.sql:274 failure (message had a NULL part)]'); end if;
  perform public.finalize_weekly_invoices(5000);   -- issue the re-billed week too
  -- Deleting the invoice reversed the debit and re-billing re-posted it (20260929090200): three
  -- append-only rows whose net is the shift's billed amount, never a double debit.
  select count(*), sum(amount) into n, v from public.budget_ledger where shift_id = s1 and entry_type = 'debit';
  if n <> 3 or v is distinct from 200 then fails := fails || coalesce('[W12e re-billing: ' || n || ' debit rows, net ' || coalesce(v, 0) || ' (want 3 rows netting 200)] ', '[weekly_invoices_regression.sql:279 failure (message had a NULL part)]'); end if;
  select count(*) into n from public.ndis_claims where shift_id = s1;
  if n <> 1 then fails := fails || coalesce('[W12f re-billing drafted a second claim (' || n || ')] ', '[weekly_invoices_regression.sql:281 failure (message had a NULL part)]'); end if;

  if (select c.invoice_id from public.ndis_claims c where c.shift_id = s1) is distinct from public.shift_invoice_id(s1) then
    fails := fails || coalesce('[W12g the re-billed shift''s draft claim still points at the deleted invoice] ', '[weekly_invoices_regression.sql:284 failure (message had a NULL part)]');
  end if;

  -- ---- W15 a plain update never reopens an issued weekly invoice as a draft ------------------------------
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  update public.invoices set status = 'disputed' where id = inv_b;
  begin
    update public.invoices set status = 'draft' where id = inv_b;
    fails := fails || coalesce('[W15a an issued weekly invoice went back to draft] ', '[weekly_invoices_regression.sql:293 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'WEEKLY_INVOICE_ISSUED%' then fails := fails || coalesce('[W15a unexpected: ' || sqlerrm || '] ', '[weekly_invoices_regression.sql:295 failure (message had a NULL part)]'); end if;
  end;
  update public.invoices set status = 'approved' where id = inv_b;   -- withdraw the dispute
  -- ---- W16 an existing invoice can't be turned into a weekly invoice from the app -----------------------
  begin
    update public.invoices
       set source_type = 'participant_week', source_id = id, billing_client_id = v_a,
           billing_week_start = wc, billing_payer_key = 'x'
     where id = inv_sah;
    fails := fails || coalesce('[W16a an invoice was re-typed as participant_week] ', '[weekly_invoices_regression.sql:304 failure (message had a NULL part)]');
  exception when others then null; end;
  perform set_config('role', 'postgres', true); reset role;
  declare v_manual uuid;
  begin
    insert into public.invoices (tenant_id, invoice_number, source_type) values (v_t, 'WKI-MAN-1', 'manual') returning id into v_manual;
    perform set_config('role', 'authenticated', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
    begin
      update public.invoices
         set source_type = 'participant_week', source_id = id, billing_client_id = v_a,
             billing_week_start = wc, billing_payer_key = 'x'
       where id = v_manual;
      fails := fails || coalesce('[W16b a manual invoice was turned into an open weekly draft] ', '[weekly_invoices_regression.sql:317 failure (message had a NULL part)]');
    exception when insufficient_privilege then null; end;
    perform set_config('role', 'postgres', true); reset role;
  end;

  -- ---- W17 billing week is Mon–Sun whatever the session timezone ---------------------------------------
  perform set_config('timezone', 'Pacific/Kiritimati', true);
  if public.billing_week_start(date '2026-09-27') is distinct from date '2026-09-21'      -- Sunday -> previous Monday
     or public.billing_week_start(date '2026-09-28') is distinct from date '2026-09-28'   -- Monday -> itself
     or public.billing_week_start(date '2026-10-04') is distinct from date '2026-09-28' then -- Sydney DST start (Sunday)
    fails := fails || coalesce('[W17 billing_week_start is not the ISO Monday] ', '[weekly_invoices_regression.sql:327 failure (message had a NULL part)]');
  end if;
  perform set_config('timezone', 'UTC', true);

  -- ---- W13 consumers ----------------------------------------------------------------------------------------
  if public._invoice_client('participant_week', inv_b) is distinct from v_b
     or public.resolve_invoice_participant(inv_b) is distinct from v_b then
    fails := fails || coalesce('[W13a participant of a weekly invoice not resolved] ', '[weekly_invoices_regression.sql:334 failure (message had a NULL part)]');
  end if;
  if public.shift_billed_amount(s2) is distinct from 200 then fails := fails || coalesce('[W13b shift_billed_amount ' || public.shift_billed_amount(s2) || '] ', '[weekly_invoices_regression.sql:336 failure (message had a NULL part)]'); end if;

  -- ---- W14 cron + function hygiene ---------------------------------------------------------------------------
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    execute $q$select count(*) from cron.job where jobname = 'finalize-weekly-invoices' and schedule = '50 * * * *'$q$ into n;
    if n <> 1 then fails := fails || coalesce('[W14a finalize-weekly-invoices cron job missing] ', '[weekly_invoices_regression.sql:341 failure (message had a NULL part)]'); end if;
  end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_txt
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('bill_completed_shift', '_issue_weekly_invoice', 'issue_weekly_invoices', 'finalize_weekly_invoices',
                      'bill_unbilled_completed_shifts', 'approve_shift_invoices')
    and (p.provolatile <> 'v' or not p.prosecdef or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'));
  if v_txt is not null then fails := fails || coalesce('[W14b not volatile/definer/search_path: ' || v_txt || '] ', '[weekly_invoices_regression.sql:349 failure (message had a NULL part)]'); end if;
  select string_agg(f, ', ') into v_txt from unnest(array[
    'public._issue_weekly_invoice(uuid,uuid)', 'public.finalize_weekly_invoices(integer)', 'public.bill_completed_shift(uuid,uuid)']) f
  where has_function_privilege('authenticated', f, 'execute') or has_function_privilege('anon', f, 'execute');
  if v_txt is not null then fails := fails || coalesce('[W14c client-executable internal functions: ' || v_txt || '] ', '[weekly_invoices_regression.sql:353 failure (message had a NULL part)]'); end if;
  if has_table_privilege('authenticated', 'public.invoice_shift_links', 'insert')
     or has_table_privilege('authenticated', 'public.invoice_shift_links', 'delete') then
    fails := fails || coalesce('[W14d clients can write invoice_shift_links] ', '[weekly_invoices_regression.sql:356 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'weekly_invoices_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'weekly_invoices_regression PASS';
end $$;

rollback;
