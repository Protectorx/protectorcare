-- Funding periods (Phase E1). CI, rolled back.
--
-- The invariants: generation is cents-exact and idempotent; a claim spanning a
-- period boundary is REFUSED at the row (the writer must split); a covered
-- claim stamps its period; rollover moves the ledger-derived remainder within
-- the plan, at most once, and dies entirely at the statutory 1 Feb 2027 cutoff.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_plan uuid;
  v_gen jsonb;
  v_count int; v_sum numeric;
  v_p1 public.funding_periods; v_p2 public.funding_periods;
  v_claim uuid;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('FP Co', 'fp-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  -- Satisfy the registration gate so we test PERIOD behaviour, not that gate.
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_t, 'ndis', 'registered', now());
  insert into public.clients (tenant_id, name, segment, status)
  values (v_t, 'Period Participant', 'ndis', 'active') returning id into v_c;
  -- A 12-month plan with an awkward budget so the cents-exact split is tested.
  insert into public.care_plans (tenant_id, client_id, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_c, date '2026-01-01', date '2026-12-31', 100000.01) returning id into v_plan;

  -- ---- E1a: generation — quarterly default, cents-exact, idempotent ------
  v_gen := public.generate_funding_periods(v_plan, null);
  if (v_gen->>'cadence') <> 'quarterly' then
    fails := fails || format('[E1a expected quarterly cadence, got %s] ', v_gen->>'cadence');
  end if;
  select count(*), coalesce(sum(released_amount), 0) into v_count, v_sum
    from public.funding_periods where care_plan_id = v_plan;
  if v_count <> 4 then
    fails := fails || format('[E1a expected 4 quarterly periods, got %s] ', v_count);
  end if;
  if v_sum <> 100000.01 then
    fails := fails || format('[E1a released amounts must reassemble the budget exactly: %s] ', v_sum);
  end if;

  v_gen := public.generate_funding_periods(v_plan, null);
  if (v_gen->>'created')::int <> 0 then
    fails := fails || '[E1b double-generation must be refused] ';
  end if;

  select * into v_p1 from public.funding_periods where care_plan_id = v_plan and sequence = 1;
  select * into v_p2 from public.funding_periods where care_plan_id = v_plan and sequence = 2;

  -- ---- E1c: a claim inside one period stamps funding_period_id -----------
  begin
    insert into public.ndis_claims
      (tenant_id, client_id, support_item_number, quantity, unit_price, total,
       claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code, status)
    values
      (v_t, v_c, '01_011_0107_1_1', 2, 70.00, 140.00,
       date '2026-02-10', date '2026-02-10', date '2026-02-10', 2, 'P2', 'draft')
    returning id into v_claim;
    if (select funding_period_id from public.ndis_claims where id = v_claim) is distinct from v_p1.id then
      fails := fails || '[E1c a covered claim must stamp its funding period] ';
    end if;
  exception when others then
    fails := fails || format('[E1c claim insert failed unexpectedly: %s] ', sqlerrm);
  end;

  -- ---- E1d: a claim SPANNING the boundary is refused ---------------------
  begin
    insert into public.ndis_claims
      (tenant_id, client_id, support_item_number, quantity, unit_price, total,
       claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code, status)
    values
      (v_t, v_c, '01_011_0107_1_1', 10, 70.00, 700.00,
       date '2026-03-28', date '2026-03-28', date '2026-04-05', 10, 'P2', 'draft');
    fails := fails || '[E1d a claim spanning a funding-period boundary was accepted] ';
  exception when others then
    if sqlerrm not ilike '%boundary%' then
      fails := fails || format('[E1d refused for the wrong reason: %s] ', sqlerrm);
    end if;
  end;

  -- ---- E1e: rollover — only ended periods, once, within the plan ---------
  -- Period 1 (Jan–Mar 2026) has ended relative to today; nothing was spent,
  -- so its whole release rolls into period 2.
  declare v_roll jsonb;
  begin
    v_roll := public.rollover_funding_period(v_p1.id);
    if (v_roll->>'rolled')::numeric <> v_p1.released_amount then
      fails := fails || format('[E1e expected %s rolled, got %s] ', v_p1.released_amount, v_roll->>'rolled');
    end if;
    if (select carryover_in from public.funding_periods where id = v_p2.id) <> v_p1.released_amount then
      fails := fails || '[E1e carryover_in did not receive the remainder] ';
    end if;
    begin
      v_roll := public.rollover_funding_period(v_p1.id);
      fails := fails || '[E1f a period rolled over twice] ';
    exception when others then null; end;
  end;

  -- A period that has not ended yet refuses rollover.
  declare v_future uuid;
  begin
    select id into v_future from public.funding_periods
     where care_plan_id = v_plan and period_end >= current_date
     order by sequence limit 1;
    if v_future is not null then
      begin
        perform public.rollover_funding_period(v_future);
        fails := fails || '[E1g an unfinished period rolled over] ';
      exception when others then null; end;
    end if;
  end;

  -- ---- E1h: the statutory cutoff pins ------------------------------------
  if not public.statutory_rollover_allowed(date '2027-01-31')
     or public.statutory_rollover_allowed(date '2027-02-01') then
    fails := fails || '[E1h statutory rollover cutoff is wrong] ';
  end if;

  if fails <> '' then
    raise exception 'FUNDING PERIODS REGRESSION FAILED: %', fails;
  end if;
  raise notice 'funding periods regression: all checks passed';
end $$;

rollback;
