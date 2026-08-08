-- Money-path regression (audit #10). Guards the SQL functions that move money:
--   * bill_completed_shift        — hours/total, no_hours guard, invoice idempotency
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

  insert into public.client_shifts
      (tenant_id, client_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
    values (v_tenant, v_client, current_date-1, '09:00','09:00','completed',100,'ndis',v_item)
    returning id into v_s_zero;
  insert into public.client_shifts
      (tenant_id, client_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
    values (v_tenant, v_client, current_date-1, '09:00','17:00','completed',100,'ndis',v_item)
    returning id into v_s_norm;
  insert into public.client_shifts
      (tenant_id, client_id, shift_date, start_time, end_time, status, unit_price, segment, ndis_support_item_number)
    values (v_tenant, v_client, current_date-1, '22:00','06:00','completed',100,'ndis',v_item)
    returning id into v_s_night;

  -- ---- T1: zero-length shift must NOT bill (no invented 24h) ----
  r_zero := public.bill_completed_shift(v_s_zero, null);
  if coalesce(r_zero->>'billed','') <> 'false' or coalesce(r_zero->>'reason','') <> 'no_hours' then
    v_fail := v_fail || format(' [T1 zero-length: expected billed=false/no_hours, got %s]', r_zero);
  end if;

  -- ---- T2: normal 8h shift bills 8h x $100 = $800 ----
  r_norm := public.bill_completed_shift(v_s_norm, null);
  if coalesce(r_norm->>'billed','') <> 'true'
     or (r_norm->>'hours')::numeric <> 8 or (r_norm->>'total')::numeric <> 800 then
    v_fail := v_fail || format(' [T2 normal: expected billed 8h/$800, got %s]', r_norm);
  end if;

  -- ---- T3: overnight 22:00->06:00 is 8h (not 0, not 24) ----
  r_night := public.bill_completed_shift(v_s_night, null);
  if (r_night->>'hours')::numeric <> 8 or (r_night->>'total')::numeric <> 800 then
    v_fail := v_fail || format(' [T3 overnight: expected 8h/$800, got %s]', r_night);
  end if;

  -- ---- T4: billing is idempotent — a second call returns the same invoice, never a duplicate ----
  r_norm2 := public.bill_completed_shift(v_s_norm, null);
  select count(*) into v_inv_count
    from public.invoices
    where source_type='client_shift' and source_id=v_s_norm and deleted_at is null;
  if coalesce(r_norm2->>'existing','') <> 'true' or v_inv_count <> 1 then
    v_fail := v_fail || format(' [T4 idempotency: expected existing=true / 1 invoice, got existing=%s count=%s]',
                               r_norm2->>'existing', v_inv_count);
  end if;

  -- ---- T5: funding_buckets.spent_amount is the recompute trigger's derived truth (= sum of debits) ----
  select coalesce(sum(amount),0) into v_debit
    from public.budget_ledger where funding_bucket_id=v_bucket and entry_type='debit';
  select spent_amount into v_spent from public.funding_buckets where id=v_bucket;
  if v_spent <> v_debit then
    v_fail := v_fail || format(' [T5 ledger source-of-truth: bucket.spent_amount=%s <> sum(debits)=%s]',
                               v_spent, v_debit);
  end if;
  if v_debit <> 1600 then   -- the two billed shifts (norm + overnight) each debit $800
    v_fail := v_fail || format(' [T5 expected total debits $1600 from 2 billed shifts, got %s]', v_debit);
  end if;

  if v_fail <> '' then
    raise exception 'MONEY_REGRESSION_FAIL ::%', v_fail;
  end if;
  raise notice 'MONEY_REGRESSION_PASS :: 5/5 (norm=$%, overnight=$%, bucket.spent=$% == debits=$%)',
    r_norm->>'total', r_night->>'total', v_spent, v_debit;
end $$;

rollback;
