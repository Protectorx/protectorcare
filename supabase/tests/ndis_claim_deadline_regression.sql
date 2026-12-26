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
--   V6  more stages: a deleted invoice frees its shift; a legacy per-shift invoice carries its amount; a plan
--       manager's rejection or query lists the shift again, and so does a cancelled invoice; a claim exported
--       7+ days ago with no outcome is listed, one exported 2 days ago is not unless its deadline is within 7
--       days; a rejected claim leaves once a claim is made after the rejection for the same support, or its
--       Ops Inbox card is written off; another claim for the same day, or a card resolved as "resubmit",
--       does not hide it
--   V7  the 90-day "claim by" date and the work order the panel sorts and truncates by
--   N1  notify_ndis_claim_deadlines(): one digest per organisation to its managers only, for supports at a
--       warning level; nothing for supports on track
--   N2  each support is reported once per level: a second run sends nothing; a higher level is reported again;
--       a lower level after a higher one is not
--   N3  hygiene: the notifier and its table are internal; the table is auditor-blocked; the job is scheduled
--   N4  a shift and, later, its claim are one support: not reported twice at the same level
--   N5  an organisation with no manager is not marked as told; once it has one, it is told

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
  s_del uuid; s_legacy uuid; c_exp_old uuid; c_exp_new uuid; c_rej_replaced uuid; c_replacement uuid; c_rej_resolved uuid;
  c_exp_late uuid; c_morning uuid; c_evening uuid;
  v_tc uuid; v_pc2 uuid; v_mgr_c uuid; c_c uuid;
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

  -- D1b: the statutory window and the 90-day "claim by" date, before and from 1 Dec 2026
  select * into d from public.ndis_claim_deadline(date '2026-10-01', date '2026-12-23', 0);
  if (d.statutory_window_days, d.window_days, d.warn_deadline, d.deadline, d.days_left, d.level)
     is distinct from (730, 730, date '2026-12-30', date '2028-09-30', 7, 'urgent'::text) then
    fails := fails || coalesce(format('[D1b before 1 Dec: %s %s %s %s %s %s] ', d.statutory_window_days, d.window_days, d.warn_deadline, d.deadline, d.days_left, d.level), '[D1b failure (message had a NULL part)]');
  end if;
  select * into d from public.ndis_claim_deadline(date '2026-12-10', date '2026-12-20', 30);
  if (d.statutory_window_days, d.window_days, d.warn_deadline, d.deadline) is distinct from (90, 30, date '2027-01-09', date '2027-01-09') then
    fails := fails || coalesce(format('[D1c narrowed: %s %s %s %s] ', d.statutory_window_days, d.window_days, d.warn_deadline, d.deadline), '[D1c failure (message had a NULL part)]');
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
  -- An aged-care shift (no plan: plan A is an NDIS plan, and a shift's plan must be of its own programme,
  -- 20261224102600_shift_care_plan_binding.sql).
  insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, unit_price, segment)
  values (v_t, v_pa, v_today - 30, '15:00', '16:00', 'completed', 60, 'aged_care') returning id into s_aged;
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

  -- ---- V6 more stages (all on track, so the digest counts below are unchanged) ----------------------------
  -- a deleted invoice releases its shift, which is then not billed
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pa, v_plan_a, v_today - 40, '09:00', '10:00', 'completed', 60, 'ndis', v_item) returning id into s_del;
  j := public.bill_completed_shift(s_del, null);
  update public.invoices set deleted_at = now() where id = (j->>'invoice_id')::uuid;
  select stage into v_txt from public.ndis_claim_ageing where source_id = s_del;
  if v_txt is distinct from 'not_invoiced' then
    fails := fails || coalesce('[V6a shift on a deleted invoice: ' || coalesce(v_txt, 'not listed') || '] ', '[V6a failure (message had a NULL part)]');
  end if;
  -- a legacy per-shift invoice (no longer creatable through the app, so its guard is bypassed here)
  insert into public.client_shifts (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
  values (v_t, v_pa, v_plan_a, v_today - 45, '09:00', '10:00', 'completed', 60, 'ndis', v_item) returning id into s_legacy;
  set local session_replication_role = replica;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, total, source_type, source_id)
  values (v_t, 'CDL-LEGACY-1', 'draft', 77, 77, 'client_shift', s_legacy);
  set local session_replication_role = origin;
  select * into r from public.ndis_claim_ageing where source_id = s_legacy;
  if (r.stage, r.amount) is distinct from ('invoice_draft'::text, 77.00::numeric) then
    fails := fails || coalesce(format('[V6b legacy per-shift invoice: %s %s] ', r.stage, r.amount), '[V6b failure (message had a NULL part)]');
  end if;
  -- a plan manager on the platform rejects the issued invoice: the shift is listed again, with the reason
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, decision, reasoning)
  values (v_t, public.shift_invoice_id(s_pm_issued), v_pb, 'rejected', 'Wrong support item')
  on conflict (invoice_id) do update set decision = 'rejected', reasoning = 'Wrong support item';
  select * into r from public.ndis_claim_ageing where source_id = s_pm_issued;
  if (r.stage, r.note) is distinct from ('invoice_returned'::text, 'Plan manager rejected: Wrong support item'::text) then
    fails := fails || coalesce(format('[V6c plan manager rejection: %s %s] ', r.stage, r.note), '[V6c failure (message had a NULL part)]');
  end if;
  update public.pm_invoice_reviews set decision = 'queried', reasoning = null where invoice_id = public.shift_invoice_id(s_pm_issued);
  if not exists (select 1 from public.ndis_claim_ageing where source_id = s_pm_issued and stage = 'invoice_returned') then
    fails := fails || coalesce('[V6d plan manager query did not list the shift] ', '[V6d failure (message had a NULL part)]');
  end if;
  update public.pm_invoice_reviews set decision = 'approved' where invoice_id = public.shift_invoice_id(s_pm_issued);
  if exists (select 1 from public.ndis_claim_ageing where source_id = s_pm_issued) then
    fails := fails || coalesce('[V6e an approved plan-managed invoice is still listed] ', '[V6e failure (message had a NULL part)]');
  end if;
  -- a cancelled invoice: nobody will claim it, so the shift is listed again (sent back, or freed and not billed)
  update public.invoices set status = 'cancelled' where id = public.shift_invoice_id(s_pm_issued);
  select stage into v_txt from public.ndis_claim_ageing where source_id = s_pm_issued;
  if v_txt is null or v_txt not in ('invoice_returned', 'not_invoiced') then
    fails := fails || coalesce('[V6e2 shift on a cancelled invoice: ' || coalesce(v_txt, 'not listed') || '] ', '[V6e2 failure (message had a NULL part)]');
  end if;
  -- exported to the bulk claim file: listed after 7 days with no outcome, not before
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 12, v_today - 12, 'draft', 'pending') returning id into c_exp_old;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 12, v_today - 12, 'draft', 'pending') returning id into c_exp_new;
  insert into public.ndis_claim_events (tenant_id, claim_id, to_status, event_type, created_at)
  values (v_t, c_exp_old, 'exported', 'exported', now() - interval '10 days'),
         (v_t, c_exp_new, 'exported', 'exported', now() - interval '2 days');
  select * into r from public.ndis_claim_ageing where source_id = c_exp_old;
  if r.stage is distinct from 'awaiting_outcome' or coalesce(r.note, '') not like 'Exported to the bulk claim file on %' then
    fails := fails || coalesce(format('[V6f exported 10 days ago, no outcome: %s %s] ', r.stage, r.note), '[V6f failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.ndis_claim_ageing where source_id = c_exp_new) then
    fails := fails || coalesce('[V6g a claim exported 2 days ago is listed] ', '[V6g failure (message had a NULL part)]');
  end if;
  -- exported yesterday, but only 4 days left: listed at once, so the deadline cannot pass unseen
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 1, v_today - 1, 'draft', null) returning id into c_exp_late;
  -- backdated before it is lodged: a lodged claim's dates are locked (20261224094900_ndis_claim_money_server_side)
  update public.ndis_claims set claim_date = v_today - 86, supports_delivered_from = v_today - 86, payment_status = 'pending'
   where id = c_exp_late;
  insert into public.ndis_claim_events (tenant_id, claim_id, to_status, event_type, created_at)
  values (v_t, c_exp_late, 'exported', 'exported', now() - interval '1 day');
  select * into r from public.ndis_claim_ageing where source_id = c_exp_late;
  if (r.stage, r.days_left) is distinct from ('awaiting_outcome'::text, 4) then
    fails := fails || coalesce(format('[V6g2 exported yesterday with 4 days left: %s %s] ', r.stage, r.days_left), '[V6g2 failure (message had a NULL part)]');
  end if;
  -- its outcome arrives (paid), which also keeps the digest counts below as they were
  update public.ndis_claims set status = 'paid', payment_status = 'paid', reconciled_at = now() where id = c_exp_late;
  if exists (select 1 from public.ndis_claim_ageing where source_id = c_exp_late) then
    fails := fails || coalesce('[V6g3 a paid claim is still listed] ', '[V6g3 failure (message had a NULL part)]');
  end if;
  -- a rejected claim leaves once a replacement exists, or once its Ops Inbox card is resolved
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status, created_at, reconciled_at)
  values (v_t, v_pa, v_item, 2, 50, 100, v_today - 9, v_today - 9, 'rejected', 'rejected', now() - interval '2 days', now() - interval '1 day') returning id into c_rej_replaced;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_t, v_pa, v_item, 2, 50, 100, v_today - 9, v_today - 9, 'draft') returning id into c_replacement;
  if exists (select 1 from public.ndis_claim_ageing where source_id = c_rej_replaced)
     or not exists (select 1 from public.ndis_claim_ageing where source_id = c_replacement and stage = 'claim_draft') then
    fails := fails || coalesce('[V6h a replaced rejection is still listed, or its replacement is not] ', '[V6h failure (message had a NULL part)]');
  end if;
  -- two supports the same day with the same item, claimed together: one paid, one rejected. The paid one was
  -- made before the rejection, so it is not a replacement and the rejected one stays listed.
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status, created_at, reconciled_at)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 11, v_today - 11, 'rejected', 'rejected', now() - interval '3 days', now() - interval '1 day') returning id into c_morning;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status, created_at, reconciled_at)
  values (v_t, v_pa, v_item, 1, 50, 50, v_today - 11, v_today - 11, 'paid', 'paid', now() - interval '3 days', now() - interval '1 day') returning id into c_evening;
  if not exists (select 1 from public.ndis_claim_ageing where source_id = c_morning and stage = 'claim_rejected') then
    fails := fails || coalesce('[V6h2 a rejected claim was hidden by another claim for the same day made before the rejection] ', '[V6h2 failure (message had a NULL part)]');
  end if;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, payment_status)
  values (v_t, v_pa, v_item, 3, 50, 150, v_today - 8, v_today - 8, 'rejected', 'rejected') returning id into c_rej_resolved;
  insert into public.ops_exceptions (tenant_id, type, severity, cause, source_table, source_id, status)
  values (v_t, 'claim_rejection', 'money', 'Claim rejected (regression)', 'ndis_claims', c_rej_resolved::text, 'open');
  if not exists (select 1 from public.ndis_claim_ageing where source_id = c_rej_resolved) then
    fails := fails || coalesce('[V6i a rejection with an open Ops Inbox card is not listed] ', '[V6i failure (message had a NULL part)]');
  end if;
  -- (cards resolve through the Ops Inbox actions; its guard is stepped round here to stand for that)
  -- "Fix the cause and resubmit" lodges nothing by itself: the claim stays listed until the new claim exists
  set local session_replication_role = replica;
  update public.ops_exceptions set status = 'resolved', resolution_action = 'resubmit', resolved_at = now() where source_id = c_rej_resolved::text;
  set local session_replication_role = origin;
  if not exists (select 1 from public.ndis_claim_ageing where source_id = c_rej_resolved) then
    fails := fails || coalesce('[V6j a rejection resolved as resubmit, with no new claim, was hidden] ', '[V6j failure (message had a NULL part)]');
  end if;
  set local session_replication_role = replica;
  update public.ops_exceptions set resolution_action = 'write_off' where source_id = c_rej_resolved::text;
  set local session_replication_role = origin;
  if exists (select 1 from public.ndis_claim_ageing where source_id = c_rej_resolved) then
    fails := fails || coalesce('[V6k a rejection written off in the Ops Inbox is still listed] ', '[V6k failure (message had a NULL part)]');
  end if;

  -- ---- V7 the 90-day "claim by" date, and the work order ------------------------------------------------
  select * into r from public.ndis_claim_ageing where source_id = c_old;
  if (r.warn_deadline, r.statutory_window_days) is distinct from (v_today - 10, public.statutory_claim_window_days(v_today - 100)) then
    fails := fails || coalesce(format('[V7a 100-day claim: claim by %s, statutory %s] ', r.warn_deadline, r.statutory_window_days), '[V7a failure (message had a NULL part)]');
  end if;
  select string_agg(distinct level || '=' || work_order, ' ' order by level || '=' || work_order) into v_txt from public.ndis_claim_ageing where tenant_id = v_t;
  if v_txt is distinct from format('due_soon=2 final=0 ok=4 %s urgent=1', case v_lvl when 'expired' then 'expired=5' else 'past_90_days=3' end) then
    fails := fails || coalesce('[V7b work order: ' || coalesce(v_txt, '(none)') || '] ', '[V7b failure (message had a NULL part)]');
  end if;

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

  perform set_config('request.jwt.claims', '', true);   -- back to no signed-in user, as the daily job runs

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
     or v_txt not like '%For a support delivered from 1 Dec 2026, the NDIA does not pay a claim made more than 90 days after delivery unless exceptional circumstances apply%' then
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

  -- ---- N4 a shift and, later, its claim are one support ----------------------------------------------------
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status, shift_id)
  values (v_t, v_pa, v_item, 1, 60, 60, v_today - 62, v_today - 62, 'draft', s_unbilled);
  if not exists (select 1 from public.ndis_claim_ageing where shift_id = s_unbilled and source_kind = 'claim' and level = 'due_soon') then
    fails := fails || coalesce('[N4a the late claim for the shift is not listed at due_soon] ', '[N4a failure (message had a NULL part)]');
  end if;
  perform public.notify_ndis_claim_deadlines();
  select count(*) into n from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr;
  if n <> 2 then fails := fails || coalesce('[N4b the shift''s claim was reported again as a new support (' || n || ')] ', '[N4b failure (message had a NULL part)]'); end if;

  -- ---- N5 an organisation with no manager ------------------------------------------------------------------
  insert into public.tenants (name, slug) values ('CDL Three', 'cdt-' || substr(md5(random()::text), 1, 8)) returning id into v_tc;
  update public.tenants set timezone = 'UTC' where id = v_tc;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_tc, 'ndis', 'registered', now());
  insert into public.clients (tenant_id, name, segment, plan_management_type) values (v_tc, 'CDT Dana', 'ndis', 'ndia_managed') returning id into v_pc2;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, supports_delivered_from, status)
  values (v_tc, v_pc2, v_item, 1, 50, 50, v_today - 86, v_today - 86, 'draft') returning id into c_c;
  perform public.notify_ndis_claim_deadlines();
  if exists (select 1 from public.ndis_claim_deadline_alerts where tenant_id = v_tc) then
    fails := fails || coalesce('[N5a an organisation with no manager was marked as told] ', '[N5a failure (message had a NULL part)]');
  end if;
  v_mgr_c := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr_c, 'cdt-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr_c, v_tc, 'CDT Manager')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr_c, 'company_admin') on conflict do nothing;
  perform public.notify_ndis_claim_deadlines();
  select count(*) into n from public.notifications where title = 'NDIS claim deadlines' and user_id = v_mgr_c;
  if n <> 1 or not exists (select 1 from public.ndis_claim_deadline_alerts where tenant_id = v_tc and source_id = c_c and level = 'final') then
    fails := fails || coalesce('[N5b the new manager was not told (' || n || ' digests)] ', '[N5b failure (message had a NULL part)]');
  end if;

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
