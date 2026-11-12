-- Funding periods (Phase E1). CI, rolled back.
--
-- The invariants: generation is cents-exact and idempotent; a claim spanning a
-- period boundary is REFUSED at the row (the writer must split); a covered
-- claim stamps its period; rollover moves the ledger-derived remainder within
-- the plan, at most once, and dies entirely at the statutory 1 Feb 2027 cutoff.
--
-- Verification-pass rework: every date derives from current_date so the suite
-- cannot rot — the original used fixed 2026 dates and called rollover
-- unguarded, which would go red on 1 Feb 2027 (the statutory cutoff working
-- as designed) and again when the fixed claim dates aged past the window.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_t uuid; v_c uuid; v_plan uuid;
  v_start date := current_date - 200;                       -- plan began ~7 months ago
  v_end date;
  v_gen jsonb;
  v_count int; v_sum numeric;
  v_p1 public.funding_periods; v_p2 public.funding_periods;
  v_cur public.funding_periods; v_covering uuid;
  v_claim uuid;
  fails text := '';
begin
  v_end := (v_start + interval '12 months' - interval '1 day')::date;  -- exactly 4 quarters

  -- ---- fixtures ----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('FP Co', 'fp-'||substr(md5(random()::text),1,8), 'starter') returning id into v_t;
  -- Satisfy the registration gate so we test PERIOD behaviour, not that gate.
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_t, 'ndis', 'registered', now());
  insert into public.clients (tenant_id, name, segment, status)
  values (v_t, 'Period Participant', 'ndis', 'active') returning id into v_c;
  -- An awkward budget so the cents-exact split is genuinely tested.
  insert into public.care_plans (tenant_id, client_id, plan_start_date, plan_end_date, total_budget)
  values (v_t, v_c, v_start, v_end, 100000.01) returning id into v_plan;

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
  select * into v_cur from public.funding_periods
   where care_plan_id = v_plan and current_date between period_start and period_end;
  if v_cur.id is null then
    fails := fails || '[fixture: no period covers today — the relative-date setup is wrong] ';
  end if;

  -- ---- E1c: a claim inside one period stamps funding_period_id -----------
  begin
    select id into v_covering from public.funding_periods
     where care_plan_id = v_plan and (current_date - 5) between period_start and period_end;
    insert into public.ndis_claims
      (tenant_id, client_id, support_item_number, quantity, unit_price, total,
       claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code, status)
    values
      (v_t, v_c, '01_011_0107_1_1', 2, 70.00, 140.00,
       current_date - 5, current_date - 5, current_date - 5, 2, 'P2', 'draft')
    returning id into v_claim;
    if (select funding_period_id from public.ndis_claims where id = v_claim) is distinct from v_covering then
      fails := fails || '[E1c a covered claim must stamp its funding period] ';
    end if;
  exception when others then
    fails := fails || format('[E1c claim insert failed unexpectedly: %s] ', sqlerrm);
  end;

  -- ---- E1d: a claim SPANNING the boundary is refused ---------------------
  -- The CURRENT period's end boundary is used so the delivery date is always
  -- fresh — immune to the 730/90-day window whatever today's date is.
  begin
    insert into public.ndis_claims
      (tenant_id, client_id, support_item_number, quantity, unit_price, total,
       claim_date, supports_delivered_from, supports_delivered_to, hours, gst_code, status)
    values
      (v_t, v_c, '01_011_0107_1_1', 5, 70.00, 350.00,
       v_cur.period_end - 2, v_cur.period_end - 2, v_cur.period_end + 3, 5, 'P2', 'draft');
    fails := fails || '[E1d a claim spanning a funding-period boundary was accepted] ';
  exception when others then
    if sqlerrm not ilike '%boundary%' then
      fails := fails || format('[E1d refused for the wrong reason: %s] ', sqlerrm);
    end if;
  end;

  -- ---- E1e: rollover — only ended periods, once, within the plan ---------
  -- Period 1 ended ~110 days ago; nothing was spent, so its whole release
  -- rolls into period 2. From 1 Feb 2027 the STATUTORY CUTOFF refuses all
  -- rollover — that is the law working, so the assertion flips with it.
  declare v_roll jsonb;
  begin
    if public.statutory_rollover_allowed(current_date) then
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
    else
      -- Post-cutoff: rollover must REFUSE with the statutory message.
      begin
        v_roll := public.rollover_funding_period(v_p1.id);
        fails := fails || '[E1e rollover succeeded AFTER the 1 Feb 2027 statutory cutoff] ';
      exception when others then
        if sqlerrm not ilike '%66 of 2026%' then
          fails := fails || format('[E1e post-cutoff refusal has the wrong reason: %s] ', sqlerrm);
        end if;
      end;
    end if;
  end;

  -- A period that has not ended yet refuses rollover (any era).
  begin
    perform public.rollover_funding_period(v_cur.id);
    fails := fails || '[E1g an unfinished period rolled over] ';
  exception when others then null; end;

  -- ---- E1h: the statutory cutoff pins ------------------------------------
  if not public.statutory_rollover_allowed(date '2027-01-31')
     or public.statutory_rollover_allowed(date '2027-02-01') then
    fails := fails || '[E1h statutory rollover cutoff is wrong] ';
  end if;

  -- ---- E1i: month-end starts keep whole tranches -------------------------
  -- Fixed dates on purpose: boundaries chained from the previous tranche's end drifted at month ends
  -- (31 Mar -> 29 Jun -> ... -> 29 Mar) and grew a one-day extra tranche. That only showed when
  -- current_date - 200 happened to land on the 29th-31st, so these cases pin it.
  declare
    v_me_plan uuid; v_me_count int; v_me_last date; v_me_min int; v_me_gaps int;
    me record;
  begin
    for me in select * from (values
        (date '2026-03-31', date '2027-03-30', 'quarterly', 4),
        (date '2026-08-30', date '2027-08-29', 'quarterly', 4),
        (date '2026-01-31', date '2027-01-30', 'monthly',   12)) as t(ps, pe, cadence, expected)
    loop
      insert into public.care_plans (tenant_id, client_id, plan_start_date, plan_end_date, total_budget)
      values (v_t, v_c, me.ps, me.pe, 1000.00) returning id into v_me_plan;
      perform public.generate_funding_periods(v_me_plan, me.cadence);
      select count(*), max(period_end), min(period_end - period_start + 1) into v_me_count, v_me_last, v_me_min
        from public.funding_periods where care_plan_id = v_me_plan;
      -- Contiguous: each tranche starts the day after the previous one ends.
      select count(*) into v_me_gaps from (
        select period_start, lag(period_end) over (order by sequence) as prev_end
          from public.funding_periods where care_plan_id = v_me_plan) g
       where prev_end is not null and period_start <> prev_end + 1;
      if v_me_count <> me.expected or v_me_last <> me.pe or v_me_min < 28 or v_me_gaps <> 0 then
        fails := fails || format('[E1i %s plan from %s: %s periods (want %s), last ends %s (want %s), shortest %s days, %s gaps] ',
          me.cadence, me.ps, v_me_count, me.expected, v_me_last, me.pe, v_me_min, v_me_gaps);
      end if;
    end loop;
  end;

  if fails <> '' then
    raise exception 'FUNDING PERIODS REGRESSION FAILED: %', fails;
  end if;
  raise notice 'funding periods regression: all checks passed';
end $$;

rollback;
