-- Money-path regression (audit #10). Guards the SQL functions that move money:
--   * bill_completed_shift        — hours/total, no_hours guard, invoice idempotency (weekly line link)
--   * the zero-length span guard  — end_time = start_time must NOT bill 24x (audit #5)
--   * the overnight span          — end_time < start_time must add 24h correctly
--   * budget_ledger recompute     — funding_buckets.spent_amount is the trigger's derived
--                                   truth (= sum of debits), never a direct write (audit "ledger
--                                   is source of truth")
--
-- Design: everything runs inside ONE transaction that is ALWAYS rolled back, so it can be run
-- against any database — including production — without persisting a single row. It raises an
-- exception ONLY when an assertion fails, so under `psql -v ON_ERROR_STOP=1` the exit code is the
-- pass/fail signal (0 = pass, non-zero = a failed assertion), and the trailing ROLLBACK discards
-- the scratch tenant on success.
--
-- Run locally / in CI:  psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/money_functions_regression.sql

begin;

do $$
declare
  v_tenant uuid; v_client uuid; v_code text; v_bucket uuid;
  v_plan uuid; v_class uuid; v_plan_pending uuid; v_s_pending uuid; r_pending jsonb;
  v_s_zero uuid; v_s_norm uuid; v_s_night uuid;
  r_zero jsonb; r_norm jsonb; r_norm2 jsonb; r_night jsonb;
  v_inv_count int; v_debit numeric; v_spent numeric;
  v_item text := '01_011_0107_1_1';   -- Assistance With Self-Care, Weekday Daytime (unit: Hour)
  v_fail text := '';
begin
  -- ---- seed a fully self-contained scratch scenario ----
  insert into public.tenants (name, slug)
    values ('REGTEST money', 'regtest-money-'||substr(md5(clock_timestamp()::text),1,8))
    returning id into v_tenant;
  insert into public.clients (tenant_id, name, segment, plan_management_type)
    values (v_tenant, 'REGTEST participant', 'ndis', 'ndia_managed')
    returning id into v_client;
  v_code := public.ndis_item_bucket_code(v_item);
  insert into public.funding_buckets
      (tenant_id, client_id, segment, category_name, category_code, allocated_amount, is_active)
    values (v_tenant, v_client, 'ndis', 'Core - Daily Activities', v_code, 100000, true)
    returning id into v_bucket;

  -- Phase 0: billing routes from the ENGAGEMENT's classification, so a shift needs an engagement
  -- with a CONFIRMED (active) classification to be billable. Inserted directly rather than via
  -- set_engagement_classification() because this regression runs without an auth.uid().
  insert into public.care_plans
      (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
    values (v_tenant, v_client, 'ndis', 'ndis', 'active', current_date - 30, current_date + 300, 100000)
    returning id into v_plan;
  insert into public.engagement_classifications
      (tenant_id, care_plan_id, client_id, version, config_key, program, management_type,
       status, effective_from, reason)
    values (v_tenant, v_plan, v_client, 1, 'ndis.ndia_managed', 'ndis', 'ndia_managed',
            'active', current_date - 30, 'regression fixture')
    returning id into v_class;

  insert into public.client_shifts
      (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
    values (v_tenant, v_client, v_plan, current_date-1, '09:00','09:00','completed',100,'ndis',v_item)
    returning id into v_s_zero;
  insert into public.client_shifts
      (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
    values (v_tenant, v_client, v_plan, current_date-1, '09:00','17:00','completed',100,'ndis',v_item)
    returning id into v_s_norm;
  insert into public.client_shifts
      (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
    values (v_tenant, v_client, v_plan, current_date-1, '22:00','06:00','completed',100,'ndis',v_item)
    returning id into v_s_night;

  -- ---- T1: zero-length shift must NOT bill (no invented 24h) ----
  r_zero := public.bill_completed_shift(v_s_zero, null);
  if coalesce(r_zero->>'billed','') <> 'false' or coalesce(r_zero->>'reason','') <> 'no_hours' then
    v_fail := v_fail || coalesce(format(' [T1 zero-length: expected billed=false/no_hours, got %s]', r_zero), '[money_functions_regression.sql:72 failure (message had a NULL part)]');
  end if;

  -- ---- T2: normal 8h shift bills 8h x $100 = $800 ----
  r_norm := public.bill_completed_shift(v_s_norm, null);
  if coalesce(r_norm->>'billed','') <> 'true'
     or (r_norm->>'hours')::numeric is distinct from 8 or (r_norm->>'total')::numeric is distinct from 800 then
    v_fail := v_fail || coalesce(format(' [T2 normal: expected billed 8h/$800, got %s]', r_norm), '[money_functions_regression.sql:79 failure (message had a NULL part)]');
  end if;

  -- ---- T3: overnight 22:00->06:00 is 8h (not 0, not 24) ----
  r_night := public.bill_completed_shift(v_s_night, null);
  if (r_night->>'hours')::numeric is distinct from 8 or (r_night->>'total')::numeric is distinct from 800 then
    v_fail := v_fail || coalesce(format(' [T3 overnight: expected 8h/$800, got %s]', r_night), '[money_functions_regression.sql:85 failure (message had a NULL part)]');
  end if;

  -- ---- T4: billing is idempotent — a second call returns the same invoice, never a duplicate ----
  r_norm2 := public.bill_completed_shift(v_s_norm, null);
  -- Weekly participant invoices (20260929040000): the shift is ONE line on its participant-week
  -- invoice, reserved by exactly one live invoice_shift_links row.
  select count(*) into v_inv_count
    from public.invoice_shift_links
    where shift_id=v_s_norm and released_at is null;
  if coalesce(r_norm2->>'existing','') <> 'true' or v_inv_count <> 1 then
    v_fail := v_fail || coalesce(format(' [T4 idempotency: expected existing=true / 1 live link, got existing=%s count=%s]',
                               r_norm2->>'existing', v_inv_count), '[money_functions_regression.sql:96 failure (message had a NULL part)]');
  end if;

  -- ---- T5: funding_buckets.spent_amount is the recompute trigger's derived truth (= sum of debits) ----
  select coalesce(sum(amount),0) into v_debit
    from public.budget_ledger where funding_bucket_id=v_bucket and entry_type='debit';
  select spent_amount into v_spent from public.funding_buckets where id=v_bucket;
  if v_spent is distinct from v_debit then
    v_fail := v_fail || coalesce(format(' [T5 ledger source-of-truth: bucket.spent_amount=%s <> sum(debits)=%s]',
                               v_spent, v_debit), '[money_functions_regression.sql:105 failure (message had a NULL part)]');
  end if;
  if v_debit <> 1600 then   -- the two billed shifts (norm + overnight) each debit $800
    v_fail := v_fail || coalesce(format(' [T5 expected total debits $1600 from 2 billed shifts, got %s]', v_debit), '[money_functions_regression.sql:109 failure (message had a NULL part)]');
  end if;

  -- ---- T6 (Phase 0): a PENDING classification must BLOCK billing, never route on a guess ----
  insert into public.clients (tenant_id, name, segment) values (v_tenant, 'REGTEST pending', 'ndis')
    returning id into v_s_pending;   -- reuse var: holds the client id briefly
  insert into public.care_plans
      (tenant_id, client_id, plan_type, segment, status, plan_start_date, plan_end_date, total_budget)
    values (v_tenant, v_s_pending, 'ndis', 'ndis', 'active', current_date - 30, current_date + 300, 1000)
    returning id into v_plan_pending;
  insert into public.engagement_classifications
      (tenant_id, care_plan_id, client_id, version, config_key, program,
       status, effective_from, reason)
    values (v_tenant, v_plan_pending, v_s_pending, 1, 'ndis.plan_managed', 'ndis',
            'pending', current_date - 30, 'regression: unconfirmed management type')
    returning id into v_class;
  insert into public.client_shifts
      (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
    values (v_tenant, v_s_pending, v_plan_pending, current_date-1, '09:00','12:00','completed',100,'ndis',v_item)
    returning id into v_s_pending;
  r_pending := public.bill_completed_shift(v_s_pending, null);
  if coalesce(r_pending->>'billed','') <> 'false' then
    v_fail := v_fail || coalesce(format(' [T6 pending classification WAS billed: %s]', r_pending), '[money_functions_regression.sql:131 failure (message had a NULL part)]');
  end if;

  -- ---- T7 (Phase 0): a client can never hold two concurrent shifts (one shift, one worker) ----
  begin
    insert into public.client_shifts
        (tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, unit_price, segment)
      values (v_tenant, v_client, v_plan, current_date-1, '12:00','15:00','scheduled',100,'ndis');
    v_fail := v_fail || coalesce(' [T7 overlapping shift for the same client was ALLOWED]', '[money_functions_regression.sql:139 failure (message had a NULL part)]');
  exception when exclusion_violation then
    null;  -- expected: client_shifts_no_client_overlap rejected it
  end;

  -- ---- T8 (Phase 2): the umbrella platform fee is a FLAT 18% / 82% remitted ----
  -- Guards against a silent return to per-service-type tiering or a complexity uplift.
  if public.umbrella_fee_fraction() is distinct from 0.18 then
    v_fail := v_fail || coalesce(format(' [T8 umbrella fee should be 0.18, got %s]', public.umbrella_fee_fraction()), '[money_functions_regression.sql:147 failure (message had a NULL part)]');
  end if;
  if round(1000 * public.umbrella_fee_fraction(), 2) is distinct from 180.00
     or round(1000 - 1000 * public.umbrella_fee_fraction(), 2) is distinct from 820.00 then
    v_fail := v_fail || coalesce(' [T8 $1000 gross should split 180 fee / 820 remittance]', '[money_functions_regression.sql:151 failure (message had a NULL part)]');
  end if;

  if v_fail is distinct from '' then
    raise exception 'MONEY_REGRESSION_FAIL ::%', coalesce(v_fail, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'MONEY_REGRESSION_PASS :: 8/8 (norm=$%, overnight=$%, bucket.spent=$% == debits=$%, pending blocked, overlap blocked)',
    r_norm->>'total', r_night->>'total', v_spent, v_debit;
end $$;

rollback;
