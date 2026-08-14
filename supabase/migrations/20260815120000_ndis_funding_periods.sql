-- NDIS Funding Periods: money released in tranches within a plan, tracked per tranche.
--
-- WHAT WAS ALREADY HERE, and why it is not this. care_plans carries plan_start_date / plan_end_date /
-- total_budget, and funding_buckets carries effective_from / effective_until. Together those describe
-- a plan's overall window and a bucket's validity — but not the NDIS funding period, where a plan's
-- money is RELEASED in tranches and overspending the current tranche is a problem even when the plan
-- total is healthy. Nothing in the schema modelled that, so a provider could burn three months of
-- funding in three weeks and every existing balance would still look fine.
--
-- NO SECOND SOURCE OF TRUTH. Spend is NOT stored on the period. budget_ledger remains authoritative
-- (entry_type 'debit' = spent, 'commit' = committed, and committed nets off debits because a debit
-- releases its earlier commit — exactly as recompute_funding_bucket_balance does it). The period
-- status function derives its figures from the ledger on read. Storing a period balance would create
-- the same drift class the funding_buckets trigger exists to prevent.
--
-- ATTRIBUTION DATE. A ledger entry is attributed to a period by the SERVICE date where one is known
-- (via the linked shift), falling back to when the entry was written. Attributing purely by write
-- time would push a late-entered shift into the wrong tranche, which is precisely the error that
-- makes period tracking useless.

create table if not exists public.funding_periods (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants(id) on delete cascade,
  care_plan_id    uuid not null references public.care_plans(id) on delete cascade,
  client_id       uuid references public.clients(id) on delete set null,
  sequence        integer not null,
  period_start    date not null,
  period_end      date not null,
  released_amount numeric(14,2) not null default 0,
  carryover_in    numeric(14,2) not null default 0,
  notes           text,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  constraint funding_periods_dates_sane check (period_end >= period_start),
  constraint funding_periods_amounts_sane check (released_amount >= 0 and carryover_in >= 0),
  constraint funding_periods_sequence_unique unique (care_plan_id, sequence),
  -- Periods within one plan must not overlap: two tranches covering the same day would make "the
  -- current period" ambiguous and every figure below arbitrary. Same btree_gist exclusion approach
  -- used for the no-two-shifts-at-once rule.
  constraint funding_periods_no_overlap
    exclude using gist (
      care_plan_id with =,
      daterange(period_start, period_end, '[]') with &&
    )
);

comment on table public.funding_periods is
  'Tranches of an NDIS plan''s funding. Spend is NOT stored here — budget_ledger stays authoritative and funding_period_status() derives figures on read, so there is no second balance to drift.';

create index if not exists funding_periods_plan_idx on public.funding_periods (care_plan_id, period_start);
create index if not exists funding_periods_tenant_idx on public.funding_periods (tenant_id);

alter table public.funding_periods enable row level security;

drop policy if exists funding_periods_read on public.funding_periods;
create policy funding_periods_read on public.funding_periods
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists funding_periods_manage on public.funding_periods;
create policy funding_periods_manage on public.funding_periods
  for all to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::public.app_role)
      or public.has_role(auth.uid(), 'company_admin'::public.app_role)
      or public.has_role(auth.uid(), 'platform_admin'::public.app_role))
  )
  with check (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::public.app_role)
      or public.has_role(auth.uid(), 'company_admin'::public.app_role)
      or public.has_role(auth.uid(), 'platform_admin'::public.app_role))
  );

drop policy if exists auditor_no_insert on public.funding_periods;
create policy auditor_no_insert on public.funding_periods
  as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on public.funding_periods;
create policy auditor_no_update on public.funding_periods
  as restrictive for update to authenticated using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on public.funding_periods;
create policy auditor_no_delete on public.funding_periods
  as restrictive for delete to authenticated using (not public.current_user_is_auditor());

drop trigger if exists trg_funding_periods_updated_at on public.funding_periods;
create trigger trg_funding_periods_updated_at
  before update on public.funding_periods
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Period status, derived from the ledger
-- ---------------------------------------------------------------------------
create or replace function public.funding_period_status(_care_plan_id uuid, _on date default current_date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  p public.funding_periods;
  v_spent numeric := 0; v_commit numeric := 0;
  v_available numeric; v_committed numeric; v_remaining numeric;
  v_days int; v_elapsed int; v_pct_time numeric; v_pct_spent numeric;
  v_flag text;
begin
  if v_tenant is null then return jsonb_build_object('error', 'no_tenant'); end if;

  select * into p from public.funding_periods
   where care_plan_id = _care_plan_id and tenant_id = v_tenant
     and _on between period_start and period_end;

  if p.id is null then
    -- Distinguish "this plan has no periods at all" from "no period covers this date": the first is a
    -- setup gap, the second usually means a plan has lapsed. Reporting both as "unknown" hides which.
    if exists (select 1 from public.funding_periods
                where care_plan_id = _care_plan_id and tenant_id = v_tenant) then
      return jsonb_build_object('has_period', false, 'reason', 'no_period_covers_date', 'on', _on);
    end if;
    return jsonb_build_object('has_period', false, 'reason', 'no_periods_defined', 'on', _on);
  end if;

  -- Ledger entries for this plan's buckets, attributed by SERVICE date where a shift is linked.
  select
    coalesce(sum(bl.amount) filter (where bl.entry_type = 'debit'), 0),
    coalesce(sum(bl.amount) filter (where bl.entry_type = 'commit'), 0)
  into v_spent, v_commit
  from public.budget_ledger bl
  join public.funding_buckets fb on fb.id = bl.funding_bucket_id
  left join public.client_shifts cs on cs.id = bl.shift_id
  where fb.care_plan_id = _care_plan_id
    and bl.tenant_id = v_tenant
    and coalesce(cs.shift_date, bl.created_at::date) between p.period_start and p.period_end;

  v_available := p.released_amount + p.carryover_in;
  -- Mirrors recompute_funding_bucket_balance: a debit releases its earlier commit.
  v_committed := greatest(0, v_commit - v_spent);
  v_remaining := v_available - v_spent - v_committed;

  v_days    := (p.period_end - p.period_start) + 1;
  v_elapsed := least(greatest((_on - p.period_start) + 1, 0), v_days);
  v_pct_time  := case when v_days > 0 then round((v_elapsed::numeric / v_days) * 100, 1) end;
  v_pct_spent := case when v_available > 0
                      then round(((v_spent + v_committed) / v_available) * 100, 1) end;

  -- Burn rate is the actual signal: "spent 60% with 30% of the period gone" is the warning, not the
  -- raw balance, which looks healthy right up until it isn't.
  v_flag := case
    when v_available <= 0 then 'no_funds_released'
    when v_remaining < 0 then 'overspent'
    when v_pct_spent is not null and v_pct_time is not null and v_pct_spent >= 100 then 'exhausted'
    when v_pct_spent is not null and v_pct_time is not null and v_pct_spent > v_pct_time + 15 then 'burning_fast'
    else 'on_track' end;

  return jsonb_build_object(
    'has_period', true,
    'period_id', p.id, 'sequence', p.sequence,
    'period_start', p.period_start, 'period_end', p.period_end,
    'released', p.released_amount, 'carryover_in', p.carryover_in,
    'available', v_available,
    'spent', v_spent, 'committed', v_committed, 'remaining', v_remaining,
    'pct_time_elapsed', v_pct_time, 'pct_funds_used', v_pct_spent,
    'flag', v_flag, 'on', _on
  );
end;
$$;

revoke all on function public.funding_period_status(uuid, date) from public, anon;
grant execute on function public.funding_period_status(uuid, date) to authenticated;

comment on function public.funding_period_status(uuid, date) is
  'Derives the current funding period''s position from budget_ledger (never a stored balance). Compares funds used against time elapsed and flags burning_fast / exhausted / overspent, because a raw balance looks healthy until the moment it does not.';

-- ---------------------------------------------------------------------------
-- Tenant-wide sweep, for the alerts surface
-- ---------------------------------------------------------------------------
create or replace function public.funding_periods_at_risk(_on date default current_date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid()); v_out jsonb;
begin
  if v_tenant is null then return '[]'::jsonb; end if;
  select coalesce(jsonb_agg(x order by (x->>'pct_funds_used')::numeric desc), '[]'::jsonb) into v_out
  from (
    select public.funding_period_status(cp.id, _on)
           || jsonb_build_object('care_plan_id', cp.id, 'client_id', cp.client_id) as x
    from public.care_plans cp
    where cp.tenant_id = v_tenant
      and exists (select 1 from public.funding_periods fp
                   where fp.care_plan_id = cp.id and _on between fp.period_start and fp.period_end)
  ) t
  where (x->>'flag') in ('overspent', 'exhausted', 'burning_fast', 'no_funds_released');
  return v_out;
end;
$$;

revoke all on function public.funding_periods_at_risk(date) from public, anon;
grant execute on function public.funding_periods_at_risk(date) to authenticated;

comment on function public.funding_periods_at_risk(date) is
  'Every care plan whose current funding period is overspent, exhausted, burning faster than time, or has nothing released. Worst first.';
