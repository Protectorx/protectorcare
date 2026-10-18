-- generate_funding_periods: tranche boundaries are now anchored to the plan start date.
--
-- The generator chained each tranche from the previous tranche's end (start := end + 1, end := start +
-- step - 1 day). Month arithmetic clamps at month ends, so a plan starting on the 29th-31st lost a day
-- at every short month and the last regular tranche ended before the plan did, leaving a one-day extra
-- tranche: 31 Mar -> 29 Jun, 29 Sep, 29 Dec, 29 Mar for a plan ending 30 Mar = five quarterly
-- periods instead of four, the last releasing a day's worth of budget. The regression suite
-- (funding_periods_regression.sql, plan start = current_date - 200) hit it on 2026-10-17, when that
-- start fell on 31 Mar.
--
-- Now tranche n covers [start + n*step, start + (n+1)*step - 1 day], capped at the plan end. Everything
-- else (cadence detection, cents-exact proportional release, tenant/staff guards, idempotency, audit
-- row, grants) is the 20260908100000 definition unchanged. Existing funding_periods rows are not
-- touched: generation is refused once a plan has periods, so plans generated before this keep theirs.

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
    v_n int := 0;
    i int;
  begin
    -- Every boundary is measured from the plan start (start + n x step), never from the previous
    -- period's end. Chaining drifted at month ends: a plan starting 31 Mar stepped 31 Mar -> 29 Jun ->
    -- 29 Sep -> 29 Dec -> 29 Mar, one day short of the plan end, and grew a one-day fifth tranche.
    loop
      v_start := (cp.plan_start_date + v_n * v_step)::date;
      exit when v_start > cp.plan_end_date;
      v_end := least((cp.plan_start_date + (v_n + 1) * v_step - interval '1 day')::date, cp.plan_end_date);
      v_bounds := v_bounds || v_start || v_end;
      v_days := v_days || ((v_end - v_start) + 1);
      v_n := v_n + 1;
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
