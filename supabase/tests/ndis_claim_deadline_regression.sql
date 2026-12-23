-- NDIS claim deadlines (20261223140300_ndis_claim_deadline_ageing, board task C03). Runs in CI against a
-- database built from migrations; everything is rolled back.
--
-- Pins:
--   D1  ndis_claim_deadline(): the same cases as src/test/claim-deadline.test.ts (60/75/85 days, the 90-day
--       window from 1 Dec 2026, 730 days before it with warnings still at 90, an organisation's narrower window)
--   D2  no delivery date, no deadline; D3 the function is pure, not a definer, and clients may call it
--   V1  the ageing view lists exactly the supports still to be claimed: unlodged and rejected claims, and
--       completed NDIS shifts with no claim (not billed, invoice not issued, NDIA invoice issued but no claim);
--       never a lodged claim, a shift handed to a plan manager, another programme, an unfinished shift, or a
--       support long past its deadline
--   V2  levels, days left, amount, note and route on those rows
--   V3  an organisation's narrower window applies, and rows drop off 30 days after their deadline
--   V4  "today" is the organisation's local date
--   V5  row level security: the view is security_invoker; a manager sees only their own organisation; a
--       manager sees exactly what the owner sees for it; anon cannot read it
--   N1  notify_ndis_claim_deadlines(): one digest per organisation to its managers only, for supports at a
--       warning level; nothing for supports on track
--   N2  each support is reported once per level: a second run sends nothing; a higher level is reported again;
--       a lower level after a higher one is not
--   N3  hygiene: the notifier and its table are internal; the table is auditor-blocked; the job is scheduled

\set ON_ERROR_STOP on
begin;

do $$
declare
  r record;
  d record;
  v_t uuid; v_tb uuid; v_mgr uuid; v_emp uuid; v_mgr_b uuid;
  v_pa uuid; v_pb uuid; v_pc uuid; v_plan_a uuid; v_plan_b uuid; v_plan_c uuid;
  v_item text := '01_011_0107_1_1';
  v_today date := (now() at time zone 'UTC')::date;
  s_unbilled uuid; s_draft uuid; s_pm_issued uuid; s_pm_draft uuid; s_ndia uuid; s_missing uuid;
  s_aged uuid; s_sched uuid; s_old uuid;
  c_final uuid; c_exported uuid; c_submitted uuid; c_paid uuid; c_rejected uuid; c_old uuid; c_b uuid; c_auto uuid;
  inv uuid; j jsonb; n int; v_txt text; v_lvl text; v_set text; v_set2 text;
  fails text := '';
begin
  -- ---- D1 the pure function ------------------------------------------------------------------------------
  for r in
    select * from (values
      (date '2026-12-01', date '2026-12-01', 0, 90, 90, date '2027-03-01', 90, 'ok'),
      (date '2026-12-01', date '2027-01-29', 0, 90, 90, date '2027-03-01', 31, 'ok'),
      (date '2026-12-01', date '2027-01-30', 0, 90, 90, date '2027-03-01', 30, 'due_soon'),
      (date '2026-12-01', date '2027-02-13', 0, 90, 90, date '2027-03-01', 16, 'due_soon'),
      (date '2026-12-01', date '2027-02-14', 0, 90, 90, date '2027-03-01', 15, 'urgent'),
      (date '2026-12-01', date '2027-02-23', 0, 90, 90, date '2027-03-01', 6, 'urgent'),
      (date '2026-12-01', date '2027-02-24', 0, 90, 90, date '2027-03-01', 5, 'final'),
      (date '2026-12-01', date '2027-03-01', 0, 90, 90, date '2027-03-01', 0, 'final'),
      (date '2026-12-01', date '2027-03-02', 0, 90, 90, date '2027-03-01', -1, 'expired'),
      (date '2028-02-01', date '2028-05-01', 0, 90, 90, date '2028-05-01', 0, 'final'),
      (date '2026-11-30', date '2027-01-28', 0, 730, 90, date '2028-11-29', 31, 'ok'),
      (date '2026-11-30', date '2027-01-29', 0, 730, 90, date '2028-11-29', 30, 'due_soon'),
      (date '2026-11-30', date '2027-02-28', 0, 730, 90, date '2028-11-29', 0, 'final'),
      (date '2026-11-30', date '2027-03-01', 0, 730, 90, date '2028-11-29', -1, 'past_90_days'),
      (date '2026-11-30', date '2028-11-29', 0, 730, 90, date '2028-11-29', -640, 'past_90_days'),
      (date '2026-11-30', date '2028-11-30', 0, 730, 90, date '2028-11-29', -641, 'expired'),
      (date '2026-12-10', date '2026-12-20', 30, 30, 30, date '2027-01-09', 20, 'due_soon'),
      (date '2026-12-10', date '2026-12-25', 30, 30, 30, date '2027-01-09', 15, 'urgent'),
      (date '2026-12-10', date '2027-01-10', 30, 30, 30, date '2027-01-09', -1, 'expired'),
      (date '2026-12-10', date '2026-12-20', 200, 90, 90, date '2027-03-10', 80, 'ok'),
      (date '2026-06-01', date '2026-12-20', 200, 200, 90, date '2026-12-18', -112, 'expired'),
      (date '2026-06-01', date '2026-12-17', 200, 200, 90, date '2026-12-18', -109, 'past_90_days'),
      (date '2027-01-10', date '2026-12-23', 0, 90, 90, date '2027-04-10', 108, 'ok'),
      (date '2026-12-01', date '2027-01-30', -5, 90, 90, date '2027-03-01', 30, 'due_soon')
    ) as t(delivered, on_date, org, win, warn, deadline, left_days, lvl)
  loop
    select * into d from public.ndis_claim_deadline(r.delivered, r.on_date, r.org);
    if (d.window_days, d.warn_window_days, d.deadline, d.days_left, d.level)
       is distinct from (r.win, r.warn, r.deadline, r.left_days, r.lvl) then
      fails := fails || coalesce(format('[D1 delivered %s on %s org %s: got window %s warn %s deadline %s left %s level %s, want %s %s %s %s %s] ',
        r.delivered, r.on_date, r.org, d.window_days, d.warn_window_days, d.deadline, d.days_left, d.level,
        r.win, r.warn, r.deadline, r.left_days, r.lvl), '[D1 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- D2 / D3 -------------------------------------------------------------------------------------------
  select * into d from public.ndis_claim_deadline(null, date '2027-01-01', 0);
  if d.level is not null or d.deadline is not null then
    fails := fails || coalesce(format('[D2 no delivery date gave level %s deadline %s] ', d.level, d.deadline), '[D2 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from pg_proc p where p.oid = 'public.ndis_claim_deadline(date,date,integer)'::regprocedure
              and (p.provolatile <> 'i' or p.prosecdef
                   or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))) then
    fails := fails || coalesce('[D3a ndis_claim_deadline is not immutable, invoker, with a search_path] ', '[D3a failure (message had a NULL part)]');
  end if;
  if not has_function_privilege('authenticated', 'public.ndis_claim_deadline(date,date,integer)', 'execute')
     or has_function_privilege('anon', 'public.ndis_claim_deadline(date,date,integer)', 'execute') then
    fails := fails || coalesce('[D3b ndis_claim_deadline grants: authenticated must, anon must not] ', '[D3b failure (message had a NULL part)]');
  end if;

  -- ---- fixtures (organisation in UTC so its "today" is v_today) ------------------------------------------
  insert into public.tenants (name, slug) values ('CDL', 'cdl-' || substr(md5(random()::text), 1, 8)) returning id into v_t;
  insert into public.tenants (name, slug) values ('CDL Other', 'cdo-' || substr(md5(random()::text), 1, 8)) returning id into v_tb;
  update public.tenants set timezone = 'UTC' where id in (v_t, v_tb);
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_t, 'ndis', 'registered', now()), (v_tb, 'ndis', 'registered', now());
  v_mgr := gen_random_uuid(); v_emp := gen_random_uuid(); v_mgr_b := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'cdl-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp, v_mgr_b]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'CDL Manager'), (v_emp, v_t, 'CDL Worker'), (v_mgr_b, v_tb, 'CDO Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager'), (v_emp, 'employee'), (v_mgr_b, 'manager') on conflict do nothing;

  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'CDL Alice', 'ndis', 'ndia_managed') returning id into v_pa;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_t, 'CDL Bob', 'ndis', 'plan_managed') returning id into v_pb;
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_tb, 'CDO Carol', 'ndis', 'ndia_managed') returning id into v_pc;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_pa, 'ndis', 'ndis', 'active', v_today - 900, v_today + 300, 100000) returning id into v_plan_a;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget, plan_manager)
  values (v_t, v_pb, 'ndis', 'ndis', 'active', v_today - 900, v_today + 300, 100000, 'CDL Plan Managers') returning id into v_plan_b;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
  values (v_tb, v_pc, 'ndis', 'ndis', 'active', v_today - 900, v_today + 300, 100000) returning id into v_plan_c;
  insert into public.engagement_classifications (tenant_id, care_plan_id, client_id, version, config_key, program, management_type, status, effective_from, reason)
  values (v_t, v_plan_a, v_pa, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed', 'active', v_today - 900, 'regression fixture'),
         (v_t, v_plan_b, v_pb, 1, 'ndis.plan_managed', 'ndis', 'plan_managed', 'active', v_today - 900, 'regression fixture');
  insert into public.funding_buckets (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
  values (v_t, v_pa, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true),
         (v_t, v_pb, 'ndis', 'Core', public.ndis_item_bucket_code(v_item), 100000, true);

  -- Shifts. A not billed (no price: billing raises an alert), B on a draft invoice, C/D plan-managed issued
  -- and draft, E NDIA issued with its claim, F NDIA issued whose claim is gone, and three never listed.
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pa, v_plan_a, v_today - 62, '09:00', '10:00', 'completed', null, 'ndis', v_item) returning id into s_unbilled;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pa, v_plan_a, v_today - 76, '09:00', '11:00', 'completed', 60, 'ndis', v_item) returning id into s_draft;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pb, v_plan_b, v_today - 20, '09:00', '10:00', 'completed', 60, 'ndis', v_item) returning id into s_pm_issued;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pb, v_plan_b, v_today - 3, '09:00', '10:00', 'completed', 60, 'ndis', v_item) returning id into s_pm_draft;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pa, v_plan_a, v_today - 20, '13:00', '14:00', 'completed', 60, 'ndis', v_item) returning id into s_ndia;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pa, v_plan_a, v_today - 27, '13:00', '14:00', 'completed', 60, 'ndis', v_item) returning id into s_missing;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment)
  values (v_t, v_pa, v_plan_a, v_today - 30, '15:00', '16:00', 'completed', 60, 'aged_care') returning id into s_aged;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pa, v_plan_a, v_today - 5, '15:00', '16:00', 'scheduled', 60, 'ndis', v_item) returning id into s_sched;
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pa, v_plan_a, v_today - 800, '09:00', '10:00', 'completed', 60, 'ndis', v_item) returning id into s_old;

  j := public.bill_completed_shift(s_unbilled, null);
  if coalesce((j->>'billed')::boolean, true) then fails := fails || coalesce('[F1 an unpriced shift was billed: ' || j::text || '] ', '[F1 failure (message had a NULL part)]'); end if;
  j := public.bill_completed_shift(s_draft, null);
  if not coalesce((j->>'billed')::boolean, false) then fails := fails || coalesce('[F2 draft shift not billed: ' || j::text || '] ', '[F2 failure (message had a NULL part)]'); end if;
  j := public.bill_completed_shift(s_pm_draft, null);
  j := public.bill_completed_shift(s_pm_issued, null);
  perform public._issue_weekly_invoice((j->>'invoice_id')::uuid, null);
  j := public.bill_completed_shift(s_ndia, null);
  perform public._issue_weekly_invoice((j->>'invoice_id')::uuid, null);
  j := public.bill_completed_shift(s_missing, null);
  perform public._issue_weekly_invoice((j->>'invoice_id')::uuid, null);
  select id into c_auto from public.ndis_claims where shift_id = s_ndia;
  if c_auto is null then fails := fails || coalesce('[F3 issuing the NDIA invoice made no claim] ', '[F3 failure (message had a NULL part)]'); end if;
  if (select status::text from public.invoices where id = public.shift_invoice_id(s_pm_issued)) not in ('approved', 'sent') then
    fails := fails || coalesce('[F4 the plan-managed invoice was not issued] ', '[F4 failure (message had a NULL part)]');
  end if;
  -- the claim that issuing made for F is lost (as when the claim gate refused it)
  delete from public.ndis_claims where shift_id = s_missing;

  -- Claims entered by hand. The claim gate checks the window only on insert, so an old delivery date is
  -- written by update (in the field, these are claims saved in time and never lodged).
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 86, v_today - 86, 'draft') returning id into c_final;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 40, v_today - 40, 'draft', 'pending') returning id into c_exported;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 40, v_today - 40, 'submitted') returning id into c_submitted;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 40, v_today - 40, 'paid', 'paid') returning id into c_paid;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status, reject_code, reject_reason)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 10, v_today - 10, 'rejected', 'rejected', 'PC0002', 'Price exceeds limit') returning id into c_rejected;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 1, v_today - 1, 'draft') returning id into c_old;
  update public.ndis_claims set claim_date = v_today - 100, supports_delivered_from = v_today - 100 where id = c_old;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_tb, v_pc, v_item, 1, 50, 50, v_today - 2, v_today - 2, 'draft') returning id into c_b;

  -- ---- V1 exactly the right rows -------------------------------------------------------------------------
  select string_agg(x, ' ' order by x) into v_set
    from (select a.source_kind || ':' || a.stage || ':' ||
                 case a.source_id when s_unbilled then 'A' when s_draft then 'B' when s_pm_draft then 'D'
                                  when s_missing then 'F' when c_final then 'final' when c_rejected then 'rejected'
                                  when c_old then 'old' when c_auto then 'auto' else a.source_id::text end as x
            from public.ndis_claim_ageing a where a.tenant_id = v_t) q;
  if v_set is distinct from 'claim:claim_draft:auto claim:claim_draft:final claim:claim_draft:old claim:claim_rejected:rejected shift:claim_missing:F shift:invoice_draft:B shift:invoice_draft:D shift:not_invoiced:A' then
    fails := fails || coalesce('[V1 wrong rows: ' || coalesce(v_set, '(none)') || '] ', '[V1 failure (message had a NULL part)]');
  end if;

  -- ---- V2 the values on those rows -----------------------------------------------------------------------
  select * into r from public.ndis_claim_ageing where source_id = s_unbilled;
  if (r.level, r.days_left, r.age_days, r.amount, r.note, r.client_name, r.delivered_on)
     is distinct from ('due_soon'::text, 28, 62, null::numeric, 'Shift not billed: no price set'::text, 'CDL Alice'::text, v_today - 62) then
    fails := fails || coalesce(format('[V2a not billed: %s %s %s %s %s] ', r.level, r.days_left, r.amount, r.note, r.client_name), '[V2a failure (message had a NULL part)]');
  end if;
  select * into r from public.ndis_claim_ageing where source_id = s_draft;
  if (r.level, r.days_left, r.amount, r.claim_route) is distinct from ('urgent'::text, 14, 120.00::numeric, 'ndia_proda'::text) then
    fails := fails || coalesce(format('[V2b draft invoice: %s %s %s %s] ', r.level, r.days_left, r.amount, r.claim_route), '[V2b failure (message had a NULL part)]');
  end if;
  select * into r from public.ndis_claim_ageing where source_id = s_pm_draft;
  if (r.level, r.claim_route, r.amount) is distinct from ('ok'::text, 'plan_manager_invoice'::text, 60.00::numeric) then
    fails := fails || coalesce(format('[V2c plan-managed draft: %s %s %s] ', r.level, r.claim_route, r.amount), '[V2c failure (message had a NULL part)]');
  end if;
  select * into r from public.ndis_claim_ageing where source_id = c_final;
  if (r.level, r.days_left, r.amount, r.deadline)
     is distinct from ('final'::text, 4, 50.00::numeric, (v_today - 86) + public.statutory_claim_window_days(v_today - 86)) then
    fails := fails || coalesce(format('[V2d 86-day claim: %s %s %s %s] ', r.level, r.days_left, r.amount, r.deadline), '[V2d failure (message had a NULL part)]');
  end if;
  select * into r from public.ndis_claim_ageing where source_id = c_rejected;
  if (r.level, r.note) is distinct from ('ok'::text, 'PC0002: Price exceeds limit'::text) then
    fails := fails || coalesce(format('[V2e rejected: %s %s] ', r.level, r.note), '[V2e failure (message had a NULL part)]');
  end if;
  -- 100 days old: past 90 days if delivered before 1 Dec 2026 (730-day window), past the deadline after it
  v_lvl := case when v_today - 100 < date '2026-12-01' then 'past_90_days' else 'expired' end;
  select * into r from public.ndis_claim_ageing where source_id = c_old;
  if (r.level, r.days_left) is distinct from (v_lvl, -10) then
    fails := fails || coalesce(format('[V2f 100-day claim: %s %s, want %s -10] ', r.level, r.days_left, v_lvl), '[V2f failure (message had a NULL part)]');
  end if;

  -- ---- V3 the organisation's narrower window; rows drop off 30 days after the deadline --------------------
  insert into public.claim_gate_config (tenant_id, claim_window_days) values (v_t, 30)
    on conflict (tenant_id) do update set claim_window_days = 30;
  select * into r from public.ndis_claim_ageing where source_id = c_rejected;
  if (r.window_days, r.warn_window_days, r.days_left, r.level, r.deadline) is distinct from (30, 30, 20, 'due_soon'::text, v_today + 20) then
    fails := fails || coalesce(format('[V3a narrowed window: %s %s %s %s %s] ', r.window_days, r.warn_window_days, r.days_left, r.level, r.deadline), '[V3a failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ndis_claim_ageing where source_id = c_final) then
    fails := fails || coalesce('[V3b an 86-day support is still listed under a 30-day window (more than 30 days past it)] ', '[V3b failure (message had a NULL part)]');
  end if;
  -- 27 days old against a 30-day window: 3 days left
  select * into r from public.ndis_claim_ageing where source_id = s_missing;
  if (r.level, r.days_left) is distinct from ('final'::text, 3) then
    fails := fails || coalesce(format('[V3c 27 days old under a 30-day window: %s %s] ', r.level, r.days_left), '[V3c failure (message had a NULL part)]');
  end if;
  -- 32 days old: past the 30-day window, still listed (within 30 days of it)
  update public.client_shifts set shift_date = v_today - 32 where id = s_missing;
  select * into r from public.ndis_claim_ageing where source_id = s_missing;
  if (r.level, r.deadline) is distinct from ('expired'::text, v_today - 2) then
    fails := fails || coalesce(format('[V3d 32 days old under a 30-day window: %s %s] ', r.level, r.deadline), '[V3d failure (message had a NULL part)]');
  end if;
  update public.client_shifts set shift_date = v_today - 27 where id = s_missing;
  update public.claim_gate_config set claim_window_days = 0 where tenant_id = v_t;

  -- ---- V4 today is the organisation's local date ---------------------------------------------------------
  -- Two zones 25 hours apart: their dates always differ, so at least one differs from the UTC date, whatever
  -- the time of day the suite runs.
  foreach v_txt in array array['Pacific/Kiritimati', 'Pacific/Pago_Pago'] loop
    update public.tenants set timezone = v_txt where id = v_t;
    select today into r from public.ndis_claim_ageing where source_id = c_rejected;
    if r.today is distinct from (now() at time zone v_txt)::date then
      fails := fails || coalesce(format('[V4 today %s is not the organisation''s local date in %s] ', r.today, v_txt), '[V4 failure (message had a NULL part)]');
    end if;
  end loop;
  update public.tenants set timezone = 'UTC' where id = v_t;

  -- ---- V5 row level security -----------------------------------------------------------------------------
  if not exists (select 1 from pg_class c where c.oid = 'public.ndis_claim_ageing'::regclass
                  and c.reloptions && array['security_invoker=on', 'security_invoker=true', 'security_invoker=1']) then
    fails := fails || coalesce('[V5a the view is not security_invoker] ', '[V5a failure (message had a NULL part)]');
  end if;
  if has_table_privilege('anon', 'public.ndis_claim_ageing', 'select') or not has_table_privilege('authenticated', 'public.ndis_claim_ageing', 'select') then
    fails := fails || coalesce('[V5b view grants: authenticated may read, anon may not] ', '[V5b failure (message had a NULL part)]');
  end if;
  select string_agg(source_id::text, ',' order by source_id) into v_set from public.ndis_claim_ageing where tenant_id = v_t;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  select string_agg(source_id::text, ',' order by source_id) into v_set2 from public.ndis_claim_ageing where tenant_id = v_t;
  select count(*) into n from public.ndis_claim_ageing where tenant_id <> v_t;
  perform set_config('role', 'postgres', true); reset role;
  if v_set2 is distinct from v_set then
    fails := fails || coalesce('[V5c the manager does not see what the owner sees for their organisation: ' || coalesce(v_set2, '(none)') || ' vs ' || coalesce(v_set, '(none)') || '] ', '[V5c failure (message had a NULL part)]');
  end if;
  if n <> 0 then fails := fails || coalesce('[V5d a manager saw ' || n || ' rows of another organisation] ', '[V5d failure (message had a NULL part)]'); end if;
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr_b, 'role', 'authenticated')::text, true);
  select string_agg(source_id::text, ',') into v_set2 from public.ndis_claim_ageing;
  perform set_config('role', 'postgres', true); reset role;
  if v_set2 is distinct from c_b::text then
    fails := fails || coalesce('[V5e the other organisation''s manager saw: ' || coalesce(v_set2, '(none)') || '] ', '[V5e failure (message had a NULL part)]');
  end if;
  begin
    perform set_config('role', 'anon', true);
    perform count(*) from public.ndis_claim_ageing;
    perform set_config('role', 'postgres', true); reset role;
    fails := fails || coalesce('[V5f anon read the view] ', '[V5f failure (message had a NULL part)]');
  exception when insufficient_privilege then
    perform set_config('role', 'postgres', true); reset role;
  end;

  -- ---- N1 the first digest -------------------------------------------------------------------------------
  delete from public.notifications where title = 'NDIS claim deadlines';
  perform public.notify_ndis_claim_deadlines();
  select string_agg(a.level || ':' || case a.source_id when s_unbilled then 'A' when s_draft then 'B' when c_final then 'final'
                                                       when c_old then 'old' else a.source_id::text end, ' ' order by a.level, a.source_id)
    into v_set from public.ndis_claim_deadline_alerts a where a.tenant_id = v_t;
  if v_set is distinct from format('due_soon:A final:final %s:old urgent:B', v_lvl) then
    fails := fails || coalesce('[N1a alerts recorded: ' || coalesce(v_set, '(none)') || '] ', '[N1a failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr and tenant_id = v_t;
  if n <> 1 then fails := fails || coalesce('[N1b the manager got ' || n || ' digests, want 1] ', '[N1b failure (message had a NULL part)]'); end if;
  select message into v_txt from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr;
  if v_txt not like '4 NDIS supports delivered but not yet claimed%' or v_txt not like '%1 with 5 days or fewer left%'
     or v_txt not like '%1 with 15 days or fewer left%' or v_txt not like '%1 with 30 days or fewer left%'
     or v_txt not like '%are not paid unless exceptional circumstances apply%' then
    fails := fails || coalesce('[N1c digest text: ' || coalesce(v_txt, '(none)') || '] ', '[N1c failure (message had a NULL part)]');
  end if;
  if (select link from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr) is distinct from '/admin/billing-ops#claim-deadlines' then
    fails := fails || coalesce('[N1d digest link] ', '[N1d failure (message had a NULL part)]');
  end if;
  select count(*) into n from public.notifications where title = 'NDIS claim deadlines' and user_id in (v_emp, v_mgr_b);
  if n <> 0 then fails := fails || coalesce('[N1e a worker or the on-track organisation was notified (' || n || ')] ', '[N1e failure (message had a NULL part)]'); end if;

  -- ---- N2 once per level --------------------------------------------------------------------------------
  perform public.notify_ndis_claim_deadlines();
  select count(*) into n from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr;
  if n <> 1 then fails := fails || coalesce('[N2a a second run sent another digest (' || n || ')] ', '[N2a failure (message had a NULL part)]'); end if;
  update public.client_shifts set shift_date = v_today - 80 where id = s_unbilled;   -- 10 days left: urgent now
  perform public.notify_ndis_claim_deadlines();
  select count(*) into n from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr;
  if n <> 2 or not exists (
       select 1 from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr
          and message like '1 NDIS support delivered but not yet claimed reached a new warning: 1 with 15 days or fewer left.%') then
    fails := fails || coalesce('[N2b escalation: ' || n || ' digests, want 2, the second for one support at 15 days] ', '[N2b failure (message had a NULL part)]');
  end if;
  update public.client_shifts set shift_date = v_today - 62 where id = s_unbilled;   -- back to due soon: already told
  perform public.notify_ndis_claim_deadlines();
  select count(*) into n from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr;
  if n <> 2 then fails := fails || coalesce('[N2c a lower level was reported again (' || n || ')] ', '[N2c failure (message had a NULL part)]'); end if;
  -- B was first reported at 15 days (it never had a 30-day report); moved back to 25 days left, it is not
  -- reported at the lower level either
  update public.client_shifts set shift_date = v_today - 65 where id = s_draft;
  perform public.notify_ndis_claim_deadlines();
  select count(*) into n from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr;
  if n <> 2 then fails := fails || coalesce('[N2d a support first reported higher was reported at a lower level (' || n || ')] ', '[N2d failure (message had a NULL part)]'); end if;

  -- ---- N3 hygiene ----------------------------------------------------------------------------------------
  if exists (select 1 from pg_proc p where p.oid = 'public.notify_ndis_claim_deadlines()'::regprocedure
              and (p.provolatile <> 'v' or not p.prosecdef
                   or not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%'))) then
    fails := fails || coalesce('[N3a the notifier is not volatile definer with a search_path] ', '[N3a failure (message had a NULL part)]');
  end if;
  if has_function_privilege('authenticated', 'public.notify_ndis_claim_deadlines()', 'execute')
     or has_function_privilege('anon', 'public.notify_ndis_claim_deadlines()', 'execute') then
    fails := fails || coalesce('[N3b clients can run the notifier] ', '[N3b failure (message had a NULL part)]');
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.ndis_claim_deadline_alerts'::regclass)
     or has_table_privilege('authenticated', 'public.ndis_claim_deadline_alerts', 'select')
     or has_table_privilege('authenticated', 'public.ndis_claim_deadline_alerts', 'insert')
     or has_table_privilege('anon', 'public.ndis_claim_deadline_alerts', 'select') then
    fails := fails || coalesce('[N3c the alerts table is open to clients] ', '[N3c failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public._tables_missing_auditor_block() m where m.tablename = 'ndis_claim_deadline_alerts') then
    fails := fails || coalesce('[N3d the alerts table has no auditor write block] ', '[N3d failure (message had a NULL part)]');
  end if;
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    execute $q$select count(*) from cron.job where jobname = 'notify-ndis-claim-deadlines' and schedule = '30 20 * * *'
                and command like '%notify_ndis_claim_deadlines()%'$q$ into n;
    if n <> 1 then fails := fails || coalesce('[N3e the daily job is not scheduled] ', '[N3e failure (message had a NULL part)]'); end if;
  end if;

  if fails is distinct from '' then raise exception 'ndis_claim_deadline_regression FAIL: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'ndis_claim_deadline_regression PASS';
end $$;

rollback;
