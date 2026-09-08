-- Phase E1 — funding periods get a WRITE PATH and claim-time teeth.
--
-- Gap report 3/4 §4: the tranche table was well designed but reporting-only —
-- no INSERT anywhere, no claim-time check, no auto-split, no rollover. This
-- migration closes all four:
--
--   generate_funding_periods(plan, cadence)  builds the tranches: quarterly by
--       default (s33 statutory hook), monthly where the plan carries SIL/SDA/
--       plan-management money; released amounts split by DAYS, cents-exact.
--   rollover_funding_period(period)          moves an ENDED period's ledger-
--       derived remainder into the next period's carryover_in — within the
--       same plan only, refused entirely from 1 Feb 2027 (Act No. 66 of 2026
--       ends fund rollover).
--   tg_enforce_claim_gates v3                stamps ndis_claims.funding_period_id,
--       HARD-refuses a claim spanning a period boundary (the writer must
--       split), and warn-notes a claim whose delivery date no period covers.
--
-- Spend stays derived from budget_ledger (funding_period_status) — nothing
-- here stores a second balance.

alter table public.funding_periods
  add column if not exists rolled_over_at timestamptz;

comment on column public.funding_periods.rolled_over_at is
  'Set when this period''s remainder was rolled into the next period — a period rolls over at most once.';

alter table public.ndis_claims
  add column if not exists funding_period_id uuid references public.funding_periods(id) on delete set null;

create index if not exists ndis_claims_funding_period_idx on public.ndis_claims (funding_period_id);

-- ---------------------------------------------------------------------------
-- Statutory rollover cutoff (Act No. 66 of 2026): no fund rollover from
-- 1 Feb 2027. Pure and separately testable, like statutory_claim_window_days.
-- ---------------------------------------------------------------------------
create or replace function public.statutory_rollover_allowed(_on date default current_date)
returns boolean language sql immutable as $$
  select _on < date '2027-02-01';
$$;
revoke all on function public.statutory_rollover_allowed(date) from public, anon;
grant execute on function public.statutory_rollover_allowed(date) to authenticated, service_role;
comment on function public.statutory_rollover_allowed(date) is
  'Act No. 66 of 2026: plan fund rollover ends 1 Feb 2027. Mirrors RATES.ndis.rolloverEndsFrom in src/lib/rates-engine.ts — the two must agree.';

-- ---------------------------------------------------------------------------
-- generate_funding_periods — the write path
-- ---------------------------------------------------------------------------
create or replace function public.generate_funding_periods(
  _care_plan uuid,
  _cadence text default null  -- 'monthly' | 'quarterly'; null = detect from the plan's buckets
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  cp public.care_plans;
  v_cadence text;
  v_step interval;
  v_total_cents bigint;
  v_total_days int;
  v_start date; v_end date;
  v_seq int := 0;
  v_created int := 0;
  v_alloc_cents bigint := 0;
  v_period_days int;
  v_cents bigint;
begin
  select * into cp from public.care_plans where id = _care_plan;
  if cp.id is null then
    raise exception 'care plan not found' using errcode = 'P0002';
  end if;
  -- Tenant guard (A4 pattern): service context, platform admin, or same tenant.
  if v_uid is not null
     and not public.has_role(v_uid, 'platform_admin'::public.app_role)
     and cp.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'care plan belongs to another organisation' using errcode = '42501';
  end if;
  if v_uid is not null and not public.is_tenant_staff(v_uid) then
    raise exception 'only staff can generate funding periods' using errcode = '42501';
  end if;
  if cp.plan_start_date is null or cp.plan_end_date is null or cp.plan_end_date < cp.plan_start_date then
    raise exception 'the plan needs valid start and end dates before periods can be generated';
  end if;
  if exists (select 1 from public.funding_periods where care_plan_id = _care_plan) then
    return jsonb_build_object('created', 0, 'reason', 'periods_already_exist');
  end if;

  -- Cadence: explicit choice wins. Otherwise monthly where the plan carries
  -- SIL / SDA / plan-management money (the NDIA monthly-release list in
  -- RATES.ndis.fundingPeriods.monthly), quarterly for everything else.
  v_cadence := lower(coalesce(_cadence, ''));
  if v_cadence not in ('monthly', 'quarterly') then
    if exists (
      select 1 from public.funding_buckets fb
       where fb.care_plan_id = _care_plan and coalesce(fb.is_active, true)
         and (fb.category_code ilike '%sil%' or fb.category_name ilike '%sil%'
              or fb.category_name ilike '%supported independent%'
              or fb.category_code ilike '%sda%' or fb.category_name ilike '%specialist disability accommodation%'
              or fb.category_name ilike '%plan manage%')
    ) then v_cadence := 'monthly'; else v_cadence := 'quarterly'; end if;
  end if;
  v_step := case v_cadence when 'monthly' then interval '1 month' else interval '3 months' end;

  -- Released total: the plan's active bucket allocations; care_plans.total_budget
  -- as the fallback where buckets aren't set up yet.
  select coalesce(sum(fb.allocated_amount), 0) * 100 into v_alloc_cents
    from public.funding_buckets fb
   where fb.care_plan_id = _care_plan and coalesce(fb.is_active, true);
  v_total_cents := coalesce(nullif(v_alloc_cents, 0), (coalesce(cp.total_budget, 0) * 100)::bigint);
  v_total_days := (cp.plan_end_date - cp.plan_start_date) + 1;

  -- Tranches: released proportional to DAYS COVERED (a short final tranche
  -- releases less), floor per period with the remainder cents distributed one
  -- per period in sequence order — the sum is exact by construction.
  declare
    v_bounds date[] := '{}';
    v_days int[] := '{}';
    v_cents_arr bigint[] := '{}';
    v_spent bigint := 0;
    i int;
  begin
    v_start := cp.plan_start_date;
    while v_start <= cp.plan_end_date loop
      v_end := least((v_start + v_step - interval '1 day')::date, cp.plan_end_date);
      v_bounds := v_bounds || v_start || v_end;
      v_days := v_days || ((v_end - v_start) + 1);
      v_start := (v_end + 1);
    end loop;

    for i in 1 .. array_length(v_days, 1) loop
      v_cents := (v_total_cents * v_days[i]) / v_total_days; -- integer floor
      v_cents_arr := v_cents_arr || v_cents;
      v_spent := v_spent + v_cents;
    end loop;
    i := 1;
    while v_spent < v_total_cents loop
      v_cents_arr[i] := v_cents_arr[i] + 1;
      v_spent := v_spent + 1;
      i := i + 1;
      if i > array_length(v_cents_arr, 1) then i := 1; end if;
    end loop;

    for i in 1 .. array_length(v_days, 1) loop
      v_seq := v_seq + 1;
      insert into public.funding_periods
        (tenant_id, care_plan_id, client_id, sequence, period_start, period_end,
         released_amount, created_by, notes)
      values
        (cp.tenant_id, cp.id, cp.client_id, v_seq,
         v_bounds[i * 2 - 1], v_bounds[i * 2],
         v_cents_arr[i] / 100.0, v_uid,
         format('generated (%s cadence)', v_cadence));
      v_created := v_created + 1;
    end loop;
  end;

  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (cp.tenant_id, v_uid, 'funding_periods_generated', 'care_plans', cp.id,
            jsonb_build_object('cadence', v_cadence, 'periods', v_created,
                               'total_released', v_total_cents / 100.0));
  exception when others then null;
  end;

  return jsonb_build_object('created', v_created, 'cadence', v_cadence,
                            'total_released', v_total_cents / 100.0);
end $$;

revoke all on function public.generate_funding_periods(uuid, text) from public, anon;
grant execute on function public.generate_funding_periods(uuid, text) to authenticated, service_role;
comment on function public.generate_funding_periods(uuid, text) is
  'Builds a plan''s funding tranches: quarterly default, monthly where SIL/SDA/plan-management '
  'buckets exist (or by explicit cadence). Released amounts are proportional to days covered and '
  'cents-exact. Idempotent — refuses to double-generate.';

-- ---------------------------------------------------------------------------
-- rollover_funding_period — within-plan, once, and never from 1 Feb 2027
-- ---------------------------------------------------------------------------
create or replace function public.rollover_funding_period(_period uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  p public.funding_periods;
  nxt public.funding_periods;
  v_spent numeric := 0; v_commit numeric := 0;
  v_remaining numeric;
begin
  select * into p from public.funding_periods where id = _period;
  if p.id is null then
    raise exception 'funding period not found' using errcode = 'P0002';
  end if;
  if v_uid is not null
     and not public.has_role(v_uid, 'platform_admin'::public.app_role)
     and p.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'funding period belongs to another organisation' using errcode = '42501';
  end if;
  if v_uid is not null and not public.is_tenant_staff(v_uid) then
    raise exception 'only staff can roll over a funding period' using errcode = '42501';
  end if;
  if not public.statutory_rollover_allowed(current_date) then
    raise exception 'Fund rollover ended on 1 Feb 2027 under Act No. 66 of 2026 — unspent tranche funds no longer carry forward.';
  end if;
  if p.period_end >= current_date then
    raise exception 'this period has not ended yet (ends %) — rollover applies to finished tranches', p.period_end;
  end if;
  if p.rolled_over_at is not null then
    raise exception 'this period was already rolled over on %', p.rolled_over_at::date;
  end if;

  select * into nxt from public.funding_periods
   where care_plan_id = p.care_plan_id and sequence = p.sequence + 1;
  if nxt.id is null then
    raise exception 'no next period in this plan to roll into — rollover never crosses plans';
  end if;

  -- The remainder is DERIVED from the ledger, exactly as funding_period_status
  -- does it (a debit releases its earlier commit; service-date attribution).
  select
    coalesce(sum(bl.amount) filter (where bl.entry_type = 'debit'), 0),
    coalesce(sum(bl.amount) filter (where bl.entry_type = 'commit'), 0)
  into v_spent, v_commit
  from public.budget_ledger bl
  join public.funding_buckets fb on fb.id = bl.funding_bucket_id
  left join public.client_shifts cs on cs.id = bl.shift_id
  where fb.care_plan_id = p.care_plan_id
    and bl.tenant_id = p.tenant_id
    and coalesce(cs.shift_date, bl.created_at::date) between p.period_start and p.period_end;

  v_remaining := (p.released_amount + p.carryover_in) - v_spent - greatest(0, v_commit - v_spent);
  if v_remaining <= 0 then
    update public.funding_periods set rolled_over_at = now() where id = p.id;
    return jsonb_build_object('rolled', 0, 'reason', 'nothing_remaining', 'remaining', v_remaining);
  end if;

  update public.funding_periods set carryover_in = carryover_in + v_remaining where id = nxt.id;
  update public.funding_periods set rolled_over_at = now() where id = p.id;

  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (p.tenant_id, v_uid, 'funding_period_rolled_over', 'funding_periods', p.id,
            jsonb_build_object('amount', v_remaining, 'into_period', nxt.id, 'into_sequence', nxt.sequence));
  exception when others then null;
  end;

  return jsonb_build_object('rolled', v_remaining, 'into_sequence', nxt.sequence);
end $$;

revoke all on function public.rollover_funding_period(uuid) from public, anon;
grant execute on function public.rollover_funding_period(uuid) to authenticated, service_role;
comment on function public.rollover_funding_period(uuid) is
  'Moves an ended period''s ledger-derived remainder into the next period''s carryover_in. Same plan '
  'only, at most once per period, and refused entirely from 1 Feb 2027 (Act No. 66 of 2026).';

-- ---------------------------------------------------------------------------
-- Claim gates v3 — funding-period stamp, span refusal, coverage warn
-- ---------------------------------------------------------------------------
create or replace function public.tg_enforce_claim_gates()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  cfg public.claim_gate_config;
  v_cap numeric;
  v_date date;
  v_geo text := 'national';
  v_age int;
  v_from date;
  v_to date;
  v_window int;
  v_statutory int;
  v_period public.funding_periods;
begin
  cfg := public.claim_gates_for(new.tenant_id);

  -- ---- price cap -------------------------------------------------------
  v_date := coalesce(new.supports_delivered_from, new.claim_date, current_date);

  if new.support_item_number is not null then
    v_cap := public.ndis_price_cap(new.support_item_number, v_geo, v_date);
  end if;

  new.price_cap_at_claim := v_cap;
  new.price_cap_verified := (v_cap is not null);

  if v_cap is not null and coalesce(new.unit_price, 0) > v_cap then
    if cfg.price_cap_mode in ('enforce', 'strict') then
      raise exception
        'Price cap exceeded: % is capped at % for % but this claim is priced at %. Reprice the line or claim it as a quoted support.',
        new.support_item_number,
        to_char(v_cap, 'FM$999,999,990.00'),
        to_char(v_date, 'DD Mon YYYY'),
        to_char(new.unit_price, 'FM$999,999,990.00')
        using errcode = '22023';
    elsif cfg.price_cap_mode = 'warn' then
      -- 2026-27: the published price is a recommended maximum. Record the
      -- breach loudly — unverified flag, evidence note, audit row — but never
      -- block a lawful claim.
      new.price_cap_verified := false;
      new.evidence_note := left(coalesce(new.evidence_note || ' ', '') ||
        format('[priced above the recommended maximum: %s vs %s on %s]',
               to_char(new.unit_price, 'FM$999,999,990.00'),
               to_char(v_cap, 'FM$999,999,990.00'),
               to_char(v_date, 'DD Mon YYYY')), 2000);
      begin
        insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
        values (new.tenant_id, null, 'claim_priced_above_recommended_max', 'ndis_claims', new.id,
                jsonb_build_object('support_item_number', new.support_item_number,
                                   'unit_price', new.unit_price, 'price_cap', v_cap,
                                   'on_date', v_date));
      exception when others then null; -- an audit hiccup must not abort the claim write
      end;
    end if;
  end if;

  -- 'strict' additionally refuses what it cannot verify. Quoted and stated
  -- supports genuinely have no published cap, so this stays opt-in.
  if cfg.price_cap_mode = 'strict' and v_cap is null then
    raise exception
      'No published price cap found for % on %, and this organisation requires every claim to be cap-verified.',
      coalesce(new.support_item_number, '(no item number)'), to_char(v_date, 'DD Mon YYYY')
      using errcode = '22023';
  end if;

  -- ---- claim window ----------------------------------------------------
  -- Only on INSERT: re-saving an old claim to correct a typo must not become
  -- impossible just because time has passed. The statutory window ALWAYS
  -- applies (Act No. 66 of 2026); a tenant's claim_window_days can only
  -- narrow it, never widen it.
  if tg_op = 'INSERT' then
    v_from := coalesce(new.supports_delivered_from, new.claim_date);
    if v_from is not null then
      v_statutory := public.statutory_claim_window_days(v_from);
      v_window := v_statutory;
      if cfg.claim_window_days > 0 then
        v_window := least(cfg.claim_window_days, v_statutory);
      end if;
      v_age := current_date - v_from;
      if v_age > v_window then
        raise exception
          'Outside the claim window: the support was delivered % days ago and the window is % days (statutory % days under Act No. 66 of 2026%).',
          v_age, v_window, v_statutory,
          case when cfg.claim_window_days > 0 and cfg.claim_window_days < v_statutory
               then format('; narrowed to %s by organisation policy', cfg.claim_window_days)
               else '' end
          using errcode = '22023';
      end if;
    end if;
  end if;

  -- ---- funding periods (phase E1) --------------------------------------
  -- Where the participant's plan has tranches defined, a claim is attributed
  -- to the period containing its delivery date. Spanning a boundary is a hard
  -- refusal — money must land in the tranche that released it, so the writer
  -- splits at the boundary (splitRangeByFundingPeriods in TS does this
  -- automatically). A delivery date NO period covers is warn-only: it usually
  -- means a lapsed plan, which is a conversation, not a mechanical rejection.
  if tg_op = 'INSERT' and new.client_id is not null then
    v_from := coalesce(new.supports_delivered_from, new.claim_date);
    v_to   := coalesce(new.supports_delivered_to, v_from);
    if v_from is not null then
      select fp.* into v_period
        from public.funding_periods fp
        join public.care_plans cp on cp.id = fp.care_plan_id
       where cp.client_id = new.client_id
         and fp.tenant_id = new.tenant_id
         and v_from between fp.period_start and fp.period_end
       order by fp.period_start desc
       limit 1;
      if v_period.id is not null then
        new.funding_period_id := v_period.id;
        if v_to > v_period.period_end then
          raise exception
            'This claim spans a funding period boundary: delivery runs % to % but the period ends %. Split the claim at the boundary so each tranche is charged for its own days.',
            v_from, v_to, v_period.period_end
            using errcode = '22023';
        end if;
      elsif exists (
        select 1 from public.funding_periods fp
          join public.care_plans cp on cp.id = fp.care_plan_id
         where cp.client_id = new.client_id and fp.tenant_id = new.tenant_id
      ) then
        new.evidence_note := left(coalesce(new.evidence_note || ' ', '') ||
          format('[no funding period covers the delivery date %s — the plan may have lapsed]', v_from), 2000);
        begin
          insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
          values (new.tenant_id, null, 'claim_outside_funding_periods', 'ndis_claims', new.id,
                  jsonb_build_object('delivered_from', v_from, 'client_id', new.client_id));
        exception when others then null;
        end;
      end if;
    end if;
  end if;

  -- ---- evidence --------------------------------------------------------
  -- A shift with no attendance record bills at full rostered hours. Where a
  -- tenant has turned this on, a claim tied to a shift must have attendance.
  if tg_op = 'INSERT' and cfg.require_attendance and new.shift_id is not null then
    if not exists (select 1 from public.client_attendance a
                    where a.shift_id = new.shift_id and coalesce(a.worked_hours, 0) > 0) then
      raise exception
        'No attendance recorded for this shift, so there is no evidence the support was delivered.'
        using errcode = '22023';
    end if;
  end if;

  return new;
end $$;

comment on function public.tg_enforce_claim_gates() is
  'Price cap, claim window, funding-period attribution and evidence, enforced on the CLAIM ROW so '
  'every path passes through it. Cap modes: off | warn (default) | enforce | strict. Window: '
  'statutory 730/90 by delivery date, tenant narrows only. Funding periods: claims stamp their '
  'period; spanning a boundary is refused (split at the boundary); an uncovered date is warn-only.';

-- Re-run the trigger-function EXECUTE sweep (hosted migrations keep granting
-- PUBLIC on new/replaced functions — see 20260907195000).
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.prorettype = 'pg_catalog.trigger'::regtype
       and (has_function_privilege('anon', p.oid, 'EXECUTE')
            or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', f.sig);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
begin
  if not public.statutory_rollover_allowed(date '2027-01-31') then
    raise exception 'rollover should be allowed on 31 Jan 2027';
  end if;
  if public.statutory_rollover_allowed(date '2027-02-01') then
    raise exception 'rollover must be refused from 1 Feb 2027';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'ndis_claims'
                    and column_name = 'funding_period_id') then
    raise exception 'ndis_claims.funding_period_id is missing';
  end if;
end $$;
