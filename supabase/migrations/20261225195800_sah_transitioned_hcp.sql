-- Support at Home for people who were on a Home Care Package (S02): their transitioned budget, their HCP unspent
-- funds, and the grandfathered contribution rules.
--
-- THE RULES (Support at Home program manual v4.4, September 2026, read 24 Dec 2026 at
-- https://www.health.gov.au/resources/publications/support-at-home-program-manual-a-guide-for-registered-providers;
-- paraphrased):
--   * 6.7.2 A transitioned HCP care recipient (on a package on 31 Oct 2025, or on the National Priority System then,
--     who transitions when funding is available) keeps an equivalent level of funding: the previous annual package
--     amount, divided by four, is the quarterly budget. The amounts are in the Schedule of Subsidies and Supplements for
--     Support at Home, include care management, and are indexed.
--   * 9.3.1 Unspent package funds held on 31 Oct 2025 are kept, also after a reassessment, in three parts: the
--     participant portion (held by the provider, used to pay the participant's contributions, refunded on exit), the
--     Commonwealth portion held by Services Australia in the home care account, and a Commonwealth portion still held
--     by the provider (none for people who joined HCP after 1 Sep 2021).
--   * 9.3.1.4, 9.7.5, 16.4.5 The Commonwealth portion pays for approved services once the quarterly budget is used up,
--     drawn in this order: the quarterly budget, then the provider-held Commonwealth portion, then the home care
--     account (Services Australia draws it down when it processes claims). For AT-HM it is used before the AT-HM tiers.
--   * 12.3.3, 12.4 On a change of provider or exit: the provider-held Commonwealth portion goes back to Services
--     Australia within 60 days of the exit date (into the home care account) and the participant portion is paid to
--     the person within 70 days (to the estate within 14 days of probate or letters of administration).
--   * 9.4.1 A grandfathered HCP care recipient (first approved on or before 12 Sep 2024) is no worse off: nil
--     contributions for good if they paid no income-tested care fee under their package, otherwise independence and
--     everyday-living rates of at most 25%, notified by Services Australia.
--   * 17.2 The monthly statement shows the HCP unspent funds: the total and the three parts.
--
-- WHAT THIS ADDS
--   sah_hcp_transitions          per client: the HCP level, the transition date, the first approval date (which makes
--                                them grandfathered), and whether they paid an income-tested care fee under HCP.
--                                Written by sah_set_hcp_transition (staff, audited).
--   sah_hcp_level_budgets        the national quarterly amount per HCP level (1-4) from a date; loaded by a platform
--                                admin with load_sah_hcp_level_budget, like sah_classification_budgets.
--   provision_sah_transitioned_quarter_budget(client, quarter)
--                                the quarter's two Support at Home buckets from the HCP level's amount (10% care
--                                management), pro-rated by days when the person transitioned during the quarter; the
--                                same buckets as provision_sah_quarter_budget, so billing and statements treat both
--                                alike. Both now retire only earlier quarters (provisioning a past quarter late no
--                                longer retires the current one).
--   sah_hcp_unspent_movements    the unspent funds ledger per portion: opening balance, draw-down, contribution paid
--                                from the participant portion, provider-held Commonwealth portion returned (and
--                                received into the home care account), participant portion refunded, adjustment. No
--                                portion can go below nil. Written by sah_record_hcp_unspent (staff, audited).
--   sah_hcp_overview(client)     staff view: the transition, balances, movements, each provisioned quarter's expected
--                                draw-down in claiming order (provider-held first, then the home care account; what
--                                neither covers is for the participant to pay only if agreed, else written off) next
--                                to what was recorded.
--   sah_hcp_exit_obligations(client, exit date)
--                                what has to go back, to whom, and by when.
--   Contributions: a rate with basis 'grandfathered' needs a grandfathered transition, and a grandfathered person's
--   rates are at most 25% (nil when they paid no income-tested care fee); _sah_line_quote never charges a
--   grandfathered person from the means-test-class table (nil, or their own notified rate, else no_contribution_rate).
--   The monthly statement shows the three portions at the end of the month.
--
-- ALSO (review): a shift of a transitioned client is a Support at Home shift from the transition date even before a
-- quarter is provisioned (_shift_budget_target), so it is debited when the quarter is provisioned; provisioning a
-- transitioned quarter also adopts the client's shifts billed into it before the transition was recorded (no debit:
-- debited now; a debit on another bucket: reconciled onto the quarter at the subsidy); so does classification
-- provisioning for a transitioned client. Until a quarter is provisioned, such a shift's debit is left as it is.
-- Whether someone is grandfathered (and paid a fee) changes what their billed shifts cost: when that changes
-- (recording, correcting or removing the transition), only the contribution percent frozen with each billed shift's
-- debit is re-worked from the rules now (price cap, service and date stay frozen) and the shift reconciled.
-- The HCP level and the transition date cannot change once quarters are provisioned from them.
-- THE QUARTER KEY (section 10): a Support at Home quarter's buckets start on its first day. The budgets page used to
-- send the day before (a UTC date in Australia). Provisioning and carry-over now read that as the quarter and refuse
-- any other day that is not a quarter's first; buckets already made that way move to their quarter's own dates, and
-- the shifts on the days that changed are re-routed. APPLY THIS MIGRATION BEFORE THE APP IS DEPLOYED: the new page
-- sends quarters' first days, and the old provisioning would put those beside a client's existing day-before buckets
-- and retire them, starting the quarter's budget again.
-- Then run select public._sah_fix_quarter_keys(); once more (it should move nothing; see section 10).
-- SEC6 (section 11): where SEC6's expiry gate is already in, the two tenant tables get its entitlement_access_open
-- policy here; where it comes later, SEC6's own loop adds it.
-- KNOWN LIMITS: a quarter a person joined part-way is provisioned from its first day (a shift before the transition
-- date is not a Support at Home shift, but the quarter's figures start on the 1st); movements are not idempotent (a
-- retried request records twice).
--
-- NOT HERE (follow-ups): the participant portion settling contribution invoices automatically; the grandfathered
-- fortnightly cap and the HCP lifetime cap; nil contribution on the part of a claim paid from Commonwealth unspent
-- funds (needs Services Australia claim outcomes); AT-HM accounts; the dementia and cognition supplement.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. The transition record
-- ---------------------------------------------------------------------------------------------
create table if not exists public.sah_hcp_transitions (
  client_id               uuid primary key references public.clients (id) on delete cascade,
  tenant_id               uuid not null references public.tenants (id) on delete cascade,
  hcp_level               integer not null,
  transitioned_on         date not null default date '2025-11-01',
  first_approval_date     date,
  grandfathered           boolean generated always as
                            (first_approval_date is not null and first_approval_date <= date '2024-09-12') stored,
  paid_income_tested_fee  boolean,
  notes                   text,
  updated_by              uuid,
  updated_at              timestamptz not null default now(),
  constraint sah_hcpt_level_ck check (hcp_level between 1 and 4),
  constraint sah_hcpt_dates_ck check (transitioned_on >= date '2025-11-01'
                                      and (first_approval_date is null or first_approval_date <= transitioned_on))
);
comment on table public.sah_hcp_transitions is
  'A Support at Home participant who was on a Home Care Package: the HCP level (1-4) their quarterly budget follows, '
  'the date they transitioned (1 Nov 2025, or later from the National Priority System), the first approval date '
  '(on or before 12 Sep 2024: grandfathered contributions) and whether they paid an income-tested care fee under HCP '
  '(null: not known). Written through sah_set_hcp_transition.';
comment on column public.sah_hcp_transitions.paid_income_tested_fee is
  'Whether the person paid an income-tested care fee under their package. A grandfathered person who did not pays no '
  'Support at Home contribution, ever (program manual 9.4.1). Null: not known.';

-- ---------------------------------------------------------------------------------------------
-- 2. The national quarterly amount per HCP level
-- ---------------------------------------------------------------------------------------------
create table if not exists public.sah_hcp_level_budgets (
  hcp_level            integer not null,
  effective_from       date not null,
  quarterly_budget     numeric not null,
  care_management_pct  numeric not null default 10,
  source               text,
  verified_at          timestamptz,
  created_at           timestamptz not null default now(),
  primary key (hcp_level, effective_from),
  constraint sah_hcplb_level_ck check (hcp_level between 1 and 4),
  constraint sah_hcplb_amount_ck check (quarterly_budget > 0 and quarterly_budget = round(quarterly_budget, 2)),
  constraint sah_hcplb_cm_ck check (care_management_pct between 0 and 100)
);
comment on table public.sah_hcp_level_budgets is
  'Support at Home quarterly budget for a transitioned HCP care recipient at each HCP level, from a date: the annual '
  'package amount divided by four, inclusive of care management (Schedule of Subsidies and Supplements for Support at '
  'Home). National reference data, loaded by a platform admin (load_sah_hcp_level_budget).';

-- ---------------------------------------------------------------------------------------------
-- 3. The unspent funds ledger
-- ---------------------------------------------------------------------------------------------
create table if not exists public.sah_hcp_unspent_movements (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references public.tenants (id) on delete cascade,
  client_id       uuid not null references public.clients (id) on delete cascade,
  portion         text not null,
  kind            text not null,
  amount          numeric not null,
  effective_date  date not null,
  reference       text,
  notes           text,
  pair_id         uuid,
  claim_quarter   date,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  constraint sah_hcpu_portion_ck check (portion in ('commonwealth_held', 'provider_held_commonwealth', 'participant')),
  constraint sah_hcpu_kind_ck check (kind in ('opening', 'drawdown', 'contribution_paid', 'returned', 'received',
                                              'refunded', 'adjustment')),
  constraint sah_hcpu_amount_ck check (amount = round(amount, 2) and (amount <> 0 or kind = 'opening')),
  constraint sah_hcpu_sign_ck check (
    (kind = 'opening' and amount >= 0)
    or (kind = 'received' and amount > 0)
    or (kind in ('drawdown', 'contribution_paid', 'returned', 'refunded') and amount < 0)
    or kind = 'adjustment'),
  constraint sah_hcpu_kind_portion_ck check (
    (kind <> 'drawdown' or portion in ('commonwealth_held', 'provider_held_commonwealth'))
    and (kind not in ('contribution_paid', 'refunded') or portion = 'participant')
    and (kind <> 'returned' or portion = 'provider_held_commonwealth')
    and (kind <> 'received' or portion = 'commonwealth_held')),
  -- a draw-down says which quarter's claims it paid (Services Australia's payment statement), not when it was seen
  constraint sah_hcpu_claim_quarter_ck check (
    (kind = 'drawdown') = (claim_quarter is not null)
    and (claim_quarter is null or claim_quarter = date_trunc('quarter', claim_quarter)::date))
);
comment on table public.sah_hcp_unspent_movements is
  'A transitioned HCP care recipient''s unspent package funds, per portion (commonwealth_held: the Services Australia '
  'home care account; provider_held_commonwealth: the Commonwealth portion the provider still holds; participant: the '
  'participant portion the provider holds), as signed movements: opening (once per portion), drawdown, '
  'contribution_paid, returned (provider-held Commonwealth back to Services Australia) with the matching received '
  '(into the home care account, same pair_id), refunded, adjustment. An opening can be nil. A drawdown names the '
  'quarter whose claims it paid (claim_quarter). Written through sah_record_hcp_unspent.';
create unique index if not exists sah_hcpu_opening_uq on public.sah_hcp_unspent_movements (client_id, portion)
  where kind = 'opening';
create index if not exists sah_hcpu_client_idx on public.sah_hcp_unspent_movements (client_id, effective_date);

-- ---- access: staff read their organisation's rows; every write goes through the functions below -----------------
alter table public.sah_hcp_transitions enable row level security;
alter table public.sah_hcp_level_budgets enable row level security;
alter table public.sah_hcp_unspent_movements enable row level security;
drop policy if exists sah_hcpt_staff_read on public.sah_hcp_transitions;
create policy sah_hcpt_staff_read on public.sah_hcp_transitions for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
drop policy if exists sah_hcplb_read on public.sah_hcp_level_budgets;
create policy sah_hcplb_read on public.sah_hcp_level_budgets for select to authenticated using (true);
drop policy if exists sah_hcpu_staff_read on public.sah_hcp_unspent_movements;
create policy sah_hcpu_staff_read on public.sah_hcp_unspent_movements for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke all on public.sah_hcp_transitions, public.sah_hcp_level_budgets, public.sah_hcp_unspent_movements from anon;
revoke insert, update, delete, truncate, references, trigger
  on public.sah_hcp_transitions, public.sah_hcp_level_budgets, public.sah_hcp_unspent_movements from authenticated;
grant select on public.sah_hcp_transitions, public.sah_hcp_level_budgets, public.sah_hcp_unspent_movements to authenticated;
select public._attach_auditor_write_block();

-- ---------------------------------------------------------------------------------------------
-- 4. Writing the transition and the level budgets
-- ---------------------------------------------------------------------------------------------
-- When whether someone is grandfathered changes, the contribution percent frozen with each of their billed Support at
-- Home debits (budget_ledger_pricing) is re-worked from the rules now (_sah_line_quote: nil, their own notified rate,
-- or the class table), keeping the price cap, service and date that were frozen, and the shift is reconciled. A shift
-- the rules cannot price now (no notified rate) keeps what was frozen. Returns how many shifts were re-priced.
create or replace function public._sah_hcp_reprice_contributions(_client_id uuid, _from date, _actor uuid default null)
returns integer
language plpgsql
volatile
set search_path to 'public', 'pg_catalog'
as $$
declare s record; v_pct numeric; v_n int := 0; v_changed int;
begin
  for s in
    select distinct cs.id, cs.tenant_id, cs.service_type, cs.shift_date, cs.unit_price
      from public.budget_ledger bl
      join public.budget_ledger_pricing p on p.ledger_id = bl.id
      join public.client_shifts cs on cs.id = bl.shift_id
     where bl.client_id = _client_id and bl.entry_type = 'debit' and bl.source_type in ('shift', 'shift_rebill')
       and coalesce(cs.segment, 'ndis') = 'aged_care' and cs.shift_date >= _from
  loop
    select q.contribution_percent into v_pct
      from public._sah_line_quote(s.tenant_id, _client_id, s.service_type, s.shift_date, 1, s.unit_price) q;
    if v_pct is null then continue; end if;
    update public.budget_ledger_pricing p
       set pricing = jsonb_set(p.pricing, '{contribution_percent}', to_jsonb(v_pct))
      from public.budget_ledger bl
     where p.ledger_id = bl.id and bl.shift_id = s.id and p.pricing ? 'contribution_percent'
       and (p.pricing->>'contribution_percent')::numeric is distinct from v_pct;
    get diagnostics v_changed = row_count;
    if v_changed > 0 then
      perform public._reconcile_shift_charges(s.id, 'hcp contribution rules changed', _actor);
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;
comment on function public._sah_hcp_reprice_contributions(uuid, date, uuid) is
  'Internal. Re-works the contribution percent frozen with a client''s billed Support at Home debits from a date when '
  'whether they are grandfathered changes, and reconciles the shifts whose percent changed.';
revoke all on function public._sah_hcp_reprice_contributions(uuid, date, uuid) from public, anon, authenticated;

create or replace function public.sah_set_hcp_transition(
  _client_id uuid, _hcp_level integer, _transitioned_on date default date '2025-11-01',
  _first_approval_date date default null, _paid_income_tested_fee boolean default null, _notes text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  c record;
  r public.sah_hcp_transitions;
  v_old public.sah_hcp_transitions;
  v_bad int;
  v_repriced int := 0;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select cl.id, cl.tenant_id, cl.segment into c from public.clients cl where cl.id = _client_id for update;
  if v_tenant is null or c.tenant_id is distinct from v_tenant then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  if coalesce(c.segment, '') <> 'aged_care' then
    raise exception 'not_aged_care: only an aged-care client can have a Home Care Package transition' using errcode = '22023';
  end if;
  if _hcp_level is null or _hcp_level not between 1 and 4 then
    raise exception 'hcp_level_invalid: the HCP level is 1 to 4' using errcode = '22023';
  end if;

  select * into v_old from public.sah_hcp_transitions t where t.client_id = _client_id;
  -- Quarters provisioned from the level and the transition date stay as they were funded.
  if v_old.client_id is not null
     and (v_old.hcp_level is distinct from _hcp_level or v_old.transitioned_on is distinct from coalesce(_transitioned_on, date '2025-11-01'))
     and exists (select 1 from public.funding_buckets b where b.client_id = _client_id and b.category_code = 'sah_service'
                   and b.category_name like '%(HCP Level %') then
    raise exception 'hcp_quarters_provisioned: quarters were provisioned from this HCP level and transition date; they cannot change now' using errcode = '23514';
  end if;
  insert into public.sah_hcp_transitions as t (client_id, tenant_id, hcp_level, transitioned_on, first_approval_date,
                                                paid_income_tested_fee, notes, updated_by, updated_at)
  values (_client_id, v_tenant, _hcp_level, coalesce(_transitioned_on, date '2025-11-01'), _first_approval_date,
          _paid_income_tested_fee, nullif(btrim(_notes), ''), v_uid, now())
  on conflict (client_id) do update
     set hcp_level = excluded.hcp_level, transitioned_on = excluded.transitioned_on,
         first_approval_date = excluded.first_approval_date, paid_income_tested_fee = excluded.paid_income_tested_fee,
         notes = excluded.notes, updated_by = excluded.updated_by, updated_at = now()
  returning t.* into r;

  -- Rates already recorded must fit the grandfathered rules this record now says apply.
  if r.grandfathered then
    select count(*) into v_bad from public.sah_participant_contribution_rates p
     where p.client_id = _client_id and p.basis <> 'lifetime_cap_reached'
       and (greatest(p.independence_percent, p.everyday_living_percent) > 25
            or (r.paid_income_tested_fee is false and greatest(p.independence_percent, p.everyday_living_percent) > 0));
    if v_bad > 0 then
      raise exception 'grandfathered_rates_conflict: % recorded contribution rate(s) are above what a grandfathered HCP care recipient can pay; correct them first', v_bad
        using errcode = '23514';
    end if;
  elsif exists (select 1 from public.sah_participant_contribution_rates p
                 where p.client_id = _client_id and p.basis = 'grandfathered') then
    raise exception 'grandfathered_basis_in_use: rates recorded as grandfathered need a first approval date on or before 12 Sep 2024'
      using errcode = '23514';
  end if;

  -- No provider-held Commonwealth portion for someone who joined HCP after 1 Sep 2021 (9.3.1).
  if r.first_approval_date > date '2021-09-01'
     and exists (select 1 from public.sah_hcp_unspent_movements m
                  where m.client_id = _client_id and m.portion = 'provider_held_commonwealth' and m.amount > 0) then
    raise exception 'provider_held_conflict: a provider-held Commonwealth portion is recorded, which someone first approved after 1 Sep 2021 cannot have' using errcode = '23514';
  end if;

  -- Whether they are grandfathered (and paid a fee) changes what their billed shifts cost the budget: re-work the
  -- contribution frozen with those debits (20261224003700) and reconcile.
  if (coalesce(v_old.grandfathered, false) or r.grandfathered)
     and (v_old.client_id is null or v_old.grandfathered is distinct from r.grandfathered
          or v_old.paid_income_tested_fee is distinct from r.paid_income_tested_fee) then
    v_repriced := public._sah_hcp_reprice_contributions(_client_id, r.transitioned_on, v_uid);
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'sah_hcp_transition_set', 'clients', _client_id,
          jsonb_build_object('hcp_level', r.hcp_level, 'transitioned_on', r.transitioned_on,
                             'first_approval_date', r.first_approval_date, 'grandfathered', r.grandfathered,
                             'paid_income_tested_fee', r.paid_income_tested_fee, 'shifts_repriced', v_repriced));
  return to_jsonb(r) || jsonb_build_object('shifts_repriced', v_repriced);
end;
$$;
revoke all on function public.sah_set_hcp_transition(uuid, integer, date, date, boolean, text) from public, anon;
grant execute on function public.sah_set_hcp_transition(uuid, integer, date, date, boolean, text) to authenticated;

create or replace function public.sah_delete_hcp_transition(_client_id uuid)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_client_tenant uuid;
  r public.sah_hcp_transitions;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select c.tenant_id into v_client_tenant from public.clients c where c.id = _client_id for update;
  if v_tenant is null or v_client_tenant is distinct from v_tenant then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  select * into r from public.sah_hcp_transitions t where t.client_id = _client_id;
  if r.client_id is null then return; end if;
  if exists (select 1 from public.sah_hcp_unspent_movements m where m.client_id = _client_id) then
    raise exception 'has_movements: unspent funds movements are recorded for this client; correct them with adjustments instead' using errcode = '23514';
  end if;
  if exists (select 1 from public.sah_participant_contribution_rates p where p.client_id = _client_id and p.basis = 'grandfathered') then
    raise exception 'grandfathered_basis_in_use: remove or change the grandfathered contribution rates first' using errcode = '23514';
  end if;
  if exists (select 1 from public.funding_buckets b where b.client_id = _client_id and b.category_code = 'sah_service'
               and b.category_name like '%(HCP Level %') then
    raise exception 'hcp_quarters_provisioned: quarters were provisioned from the HCP level; the transition stays' using errcode = '23514';
  end if;
  delete from public.sah_hcp_transitions where client_id = _client_id;
  -- What a grandfathered record changed on billed shifts is undone by the same re-working.
  if r.grandfathered then
    perform public._sah_hcp_reprice_contributions(_client_id, r.transitioned_on, v_uid);
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data)
  values (v_tenant, v_uid, 'sah_hcp_transition_deleted', 'clients', _client_id, to_jsonb(r));
end;
$$;
revoke all on function public.sah_delete_hcp_transition(uuid) from public, anon;
grant execute on function public.sah_delete_hcp_transition(uuid) to authenticated;

create or replace function public.load_sah_hcp_level_budget(_hcp_level integer, _effective_from date,
  _quarterly_budget numeric, _care_management_pct numeric default 10, _source text default null)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.has_role(v_uid, 'platform_admin'::app_role) then
    raise exception 'not authorised: HCP level budgets are national reference data (platform admin only)'
      using errcode = '42501';
  end if;
  if _hcp_level is null or _hcp_level not between 1 and 4 then raise exception 'hcp_level must be 1..4' using errcode = '22023'; end if;
  if _effective_from is null then raise exception 'effective_from_required' using errcode = '22023'; end if;
  if _quarterly_budget is null or _quarterly_budget <= 0 or _quarterly_budget <> round(_quarterly_budget, 2) then
    raise exception 'quarterly_budget must be > 0, in dollars and cents' using errcode = '22023';
  end if;
  insert into public.sah_hcp_level_budgets (hcp_level, effective_from, quarterly_budget, care_management_pct, source, verified_at)
  values (_hcp_level, _effective_from, _quarterly_budget, coalesce(_care_management_pct, 10),
          coalesce(nullif(btrim(_source), ''), 'operator-loaded (verify against the Schedule of Subsidies and Supplements for Support at Home)'), now())
  on conflict (hcp_level, effective_from)
  do update set quarterly_budget = excluded.quarterly_budget, care_management_pct = excluded.care_management_pct,
                source = excluded.source, verified_at = now();
end;
$$;
revoke all on function public.load_sah_hcp_level_budget(integer, date, numeric, numeric, text) from public, anon;
grant execute on function public.load_sah_hcp_level_budget(integer, date, numeric, numeric, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Provisioning a transitioned client's quarter
-- ---------------------------------------------------------------------------------------------
-- A transitioned client's shift is a Support at Home shift from the transition date, even before any quarter is
-- provisioned: billing then raises budget_not_provisioned, and provisioning debits it. _shift_budget_target
-- (20261224003700) is patched in place (CRLF normalised first; the anchor must match exactly once).
do $$
declare
  v_def text := replace(pg_get_functiondef('public._shift_budget_target(uuid,uuid,text,text,text,date,numeric,numeric,numeric,jsonb)'::regprocedure),
                        E'\r\n', E'\n');
  v_new text := v_def;
  a1 text := $o$     and exists (select 1 from public.funding_buckets b
                  where b.client_id = _client_id and b.tenant_id = _tenant_id
                    and b.category_code in ('sah_service', 'sah_care_management')) then$o$;
begin
  if position('sah_hcp_transitions' in v_def) > 0 then
    return;  -- already patched
  end if;
  if (length(v_new) - length(replace(v_new, a1, ''))) / length(a1) <> 1 then
    raise exception '_shift_budget_target patch: Support at Home anchor must match exactly once';
  end if;
  -- With a transition record, the transition date decides (before it the person was not a Support at Home
  -- participant); without one, having Support at Home buckets does, as before.
  v_new := replace(v_new, a1, $n$     and ((not exists (select 1 from public.sah_hcp_transitions h0
                        where h0.client_id = _client_id and h0.tenant_id = _tenant_id)
           and exists (select 1 from public.funding_buckets b
                        where b.client_id = _client_id and b.tenant_id = _tenant_id
                          and b.category_code in ('sah_service', 'sah_care_management')))
          or exists (select 1 from public.sah_hcp_transitions h
                      where h.client_id = _client_id and h.tenant_id = _tenant_id and h.transitioned_on <= _date)) then$n$);
  execute v_new;
end $$;

-- Until a Support at Home shift's quarter is provisioned there is no bucket to move its debit to, so the reconcile
-- leaves an existing debit as it is (it is reconciled onto the quarter when the quarter is provisioned); a target of
-- nil (the line released, the invoice cancelled) still reverses it. S03's patched _reconcile_shift_charges is patched
-- in place (CRLF normalised first; each anchor must match exactly once).
do $$
declare
  v_def text := replace(pg_get_functiondef('public._reconcile_shift_charges(uuid,text,uuid)'::regprocedure), E'\r\n', E'\n');
  v_new text := v_def;
  a1 text := $o$  v_btarget numeric; v_bbucket uuid; v_misplaced boolean := false; v_brow uuid;$o$;
  a2 text := $o$  v_bbucket := nullif(t->>'budget_bucket_id', '')::uuid;
$o$;
  a3 text := $o$  if v_budget_rows > 0 and (v_budget_net <> v_btarget or v_misplaced) then$o$;
begin
  if position('v_hold' in v_def) > 0 then
    return;  -- already patched
  end if;
  if (length(v_new) - length(replace(v_new, a1, ''))) / length(a1) <> 1 then
    raise exception '_reconcile_shift_charges patch: declare anchor must match exactly once';
  end if;
  v_new := replace(v_new, a1, a1 || $n$ v_hold boolean;$n$);
  if (length(v_new) - length(replace(v_new, a2, ''))) / length(a2) <> 1 then
    raise exception '_reconcile_shift_charges patch: bucket anchor must match exactly once';
  end if;
  v_new := replace(v_new, a2, a2 || $n$  -- A Support at Home shift with no bucket for its quarter yet keeps its debit until the quarter is provisioned
  -- (20261225195800); budget_pricing is set only for a Support at Home shift.
  v_hold := v_bbucket is null and v_btarget > 0 and nullif(t->>'budget_pricing', 'null') is not null;
$n$);
  if (length(v_new) - length(replace(v_new, a3, ''))) / length(a3) <> 1 then
    raise exception '_reconcile_shift_charges patch: compare anchor must match exactly once';
  end if;
  v_new := replace(v_new, a3, $n$  if v_budget_rows > 0 and (v_budget_net <> v_btarget or v_misplaced) and not v_hold then$n$);
  execute v_new;
end $$;

-- Shifts of a transitioned client billed into a quarter before the transition was recorded: one with no budget
-- debit is flagged budget_not_provisioned (so _sah_post_missing_debits debits it), one debited elsewhere (the full
-- price on another aged-care bucket) is reconciled onto the quarter at the subsidy. Only shifts on a live invoice
-- line: a legacy per-shift invoice was debited by the invoice.
create or replace function public._sah_hcp_adopt_billed_shifts(_client_id uuid, _from date, _to date, _actor uuid default null)
returns integer
language plpgsql
volatile
set search_path to 'public', 'pg_catalog'
as $$
declare r record; v_n int := 0; t jsonb;
begin
  for r in
    select cs.id, cs.tenant_id, cs.client_id, cs.employee_id, cs.shift_date,
           exists (select 1 from public.budget_ledger bl where bl.shift_id = cs.id and bl.entry_type = 'debit'
                     and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill')) as debited
      from public.client_shifts cs
     where cs.client_id = _client_id and cs.shift_date between _from and _to
       and coalesce(cs.segment, 'ndis') = 'aged_care'
       and exists (select 1 from public.invoice_shift_links l join public.invoices i on i.id = l.invoice_id
                    where l.shift_id = cs.id and l.released_at is null and l.line_item_id is not null
                      and i.deleted_at is null and i.status::text <> 'cancelled')
     order by cs.shift_date, cs.id
  loop
    begin
      if r.debited then
        perform public._reconcile_shift_charges(r.id, 'hcp quarter provisioned', _actor);
      else
        t := public._shift_charge_target(r.id);
        if coalesce((t->>'budget_target')::numeric, 0) > 0 then
          perform public._raise_shift_alert(r.tenant_id, r.id, r.client_id, r.employee_id,
            'budget_not_provisioned', 'medium', 'Shift billed with no Support at Home budget for its quarter',
            format('%s: billed before the Home Care Package transition was recorded; debited when the quarter is provisioned', r.shift_date));
        end if;
      end if;
      v_n := v_n + 1;
    exception when others then
      perform public._raise_shift_alert(r.tenant_id, r.id, r.client_id, r.employee_id,
        'budget_debit_failed', 'medium', 'Shift not brought onto the provisioned quarter', format('%s: %s', r.shift_date, sqlerrm));
    end;
  end loop;
  return v_n;
end;
$$;
comment on function public._sah_hcp_adopt_billed_shifts(uuid, date, date, uuid) is
  'Internal. Brings a transitioned client''s shifts billed into a quarter before the transition was recorded onto '
  'that quarter: flags the undebited ones for _sah_post_missing_debits, reconciles the ones debited elsewhere.';
revoke all on function public._sah_hcp_adopt_billed_shifts(uuid, date, date, uuid) from public, anon, authenticated;

create or replace function public.provision_sah_transitioned_quarter_budget(_client_id uuid, _quarter_start date)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_client_tenant uuid;
  tr public.sah_hcp_transitions;
  lb record;
  v_qend date;
  v_from date;
  v_qbudget numeric;
  v_care numeric;
  v_service numeric;
  v_plan uuid;
  v_active boolean;
  v_posted int;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select c.tenant_id into v_client_tenant from public.clients c where c.id = _client_id for update;
  if v_tenant is null or v_client_tenant is distinct from v_tenant then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  select * into tr from public.sah_hcp_transitions t where t.client_id = _client_id and t.tenant_id = v_tenant;
  if tr.client_id is null then
    raise exception 'not_transitioned: record the client''s Home Care Package transition first' using errcode = '22023';
  end if;
  if _quarter_start is null or _quarter_start <> date_trunc('quarter', _quarter_start)::date then
    raise exception 'quarter_start must be the first day of a calendar quarter' using errcode = '22023';
  end if;
  v_qend := (_quarter_start + interval '3 months' - interval '1 day')::date;
  v_from := greatest(_quarter_start, tr.transitioned_on);
  if v_from > v_qend then
    raise exception 'before_transition: the client transitioned on %, after that quarter', tr.transitioned_on using errcode = '22023';
  end if;

  select b.quarterly_budget, b.care_management_pct, b.effective_from into lb
    from public.sah_hcp_level_budgets b
   where b.hcp_level = tr.hcp_level and b.effective_from <= v_from
   order by b.effective_from desc limit 1;
  if lb.quarterly_budget is null then
    raise exception 'No Support at Home budget loaded for HCP level % effective % — load it from the Schedule of Subsidies and Supplements for Support at Home first',
      tr.hcp_level, v_from;
  end if;

  if exists (select 1 from public.funding_buckets b
              where b.client_id = _client_id and b.category_code = 'sah_service' and b.effective_from = _quarter_start) then
    return jsonb_build_object('already_provisioned', true, 'quarter_start', _quarter_start);
  end if;

  -- A quarter the person joined part-way through is funded for the days from the transition.
  v_qbudget := round(lb.quarterly_budget * (v_qend - v_from + 1)::numeric / (v_qend - _quarter_start + 1)::numeric, 2);
  v_care := round(v_qbudget * lb.care_management_pct / 100.0, 2);
  v_service := round(v_qbudget - v_care, 2);

  select p.id into v_plan from public.care_plans p
   where p.client_id = _client_id and p.segment = 'aged_care' and p.status = 'active'
   order by p.created_at desc limit 1;

  -- Earlier quarters are retired; a later quarter already provisioned stays the active one.
  update public.funding_buckets set is_active = false, updated_at = now()
   where client_id = _client_id and category_code in ('sah_service', 'sah_care_management') and is_active = true
     and effective_from < _quarter_start;
  v_active := not exists (select 1 from public.funding_buckets b
                           where b.client_id = _client_id and b.category_code in ('sah_service', 'sah_care_management')
                             and b.effective_from > _quarter_start);

  insert into public.funding_buckets
    (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, spent_amount,
     committed_amount, effective_from, effective_until, is_active)
  values
    (v_tenant, _client_id, v_plan, 'aged_care', format('Support at Home — Services (HCP Level %s)', tr.hcp_level),
     'sah_service', v_service, 0, 0, _quarter_start, v_qend, v_active),
    (v_tenant, _client_id, v_plan, 'aged_care', 'Care Management', 'sah_care_management', v_care, 0, 0,
     _quarter_start, v_qend, v_active);

  -- Shifts billed into this quarter before the transition was recorded are adopted (debited, or moved onto the
  -- quarter), and those billed while it had no budget are debited now (20261224003700).
  perform public._sah_hcp_adopt_billed_shifts(_client_id, v_from, v_qend, v_uid);
  v_posted := public._sah_post_missing_debits(_client_id, _quarter_start, v_qend, v_uid);
  -- A shift held on another quarter's budget moves onto this one (_sah_rehome_debits, section 10).
  perform public._sah_rehome_debits(_client_id, _quarter_start, v_qend, v_uid);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'sah_quarter_provisioned', 'clients', _client_id,
          jsonb_build_object('basis', 'hcp_level', 'hcp_level', tr.hcp_level, 'quarter_start', _quarter_start,
                             'quarter_end', v_qend, 'funded_from', v_from, 'level_quarterly_budget', lb.quarterly_budget,
                             'quarterly_budget', v_qbudget, 'care_management', v_care, 'service_budget', v_service,
                             'debits_posted', v_posted));
  return jsonb_build_object('quarter_start', _quarter_start, 'quarter_end', v_qend, 'funded_from', v_from,
                            'hcp_level', tr.hcp_level, 'quarterly_budget', v_qbudget, 'care_management', v_care,
                            'service_budget', v_service, 'active', v_active, 'debits_posted', v_posted);
end;
$$;
revoke all on function public.provision_sah_transitioned_quarter_budget(uuid, date) from public, anon;
grant execute on function public.provision_sah_transitioned_quarter_budget(uuid, date) to authenticated;

-- The classification provisioning gets the same rule: it retires only earlier quarters, and a quarter provisioned
-- late is not made the active one when a later quarter exists. Patched in place (CRLF normalised first; each anchor
-- must match exactly once).
do $$
declare
  v_def text := replace(pg_get_functiondef('public.provision_sah_quarter_budget(uuid,integer,date)'::regprocedure),
                        E'\r\n', E'\n');
  v_new text := v_def;
  a1 text := $o$   WHERE client_id = _client_id AND category_code IN ('sah_service','sah_care_management') AND is_active = true;$o$;
  a2 text := $o$  PERFORM public._sah_post_missing_debits(_client_id, _quarter_start, v_qend, v_uid);$o$;
  a0 text := $o$  SELECT count(*) INTO v_existing FROM public.funding_buckets$o$;
begin
  if position('effective_from < _quarter_start' in v_def) > 0 then
    return;  -- already patched
  end if;
  if (length(v_new) - length(replace(v_new, a1, ''))) / length(a1) <> 1 then
    raise exception 'provision_sah_quarter_budget patch: retire anchor must match exactly once';
  end if;
  v_new := replace(v_new, a1, $n$   WHERE client_id = _client_id AND category_code IN ('sah_service','sah_care_management') AND is_active = true
     AND effective_from < _quarter_start;$n$);
  if (length(v_new) - length(replace(v_new, a0, ''))) / length(a0) <> 1 then
    raise exception 'provision_sah_quarter_budget patch: existing-quarter anchor must match exactly once';
  end if;
  -- One provisioning of a client at a time (also the HCP-level one, which locks the client too).
  v_new := replace(v_new, a0, $n$  PERFORM 1 FROM public.clients WHERE id = _client_id FOR UPDATE;
$n$ || a0);
  if (length(v_new) - length(replace(v_new, a2, ''))) / length(a2) <> 1 then
    raise exception 'provision_sah_quarter_budget patch: missing-debits anchor must match exactly once';
  end if;
  v_new := replace(v_new, a2, $n$  -- A later quarter already provisioned stays the active one (20261225195800).
  UPDATE public.funding_buckets SET is_active = false, updated_at = now()
   WHERE client_id = _client_id AND category_code IN ('sah_service','sah_care_management') AND effective_from = _quarter_start
     AND EXISTS (SELECT 1 FROM public.funding_buckets l
                  WHERE l.client_id = _client_id AND l.category_code IN ('sah_service','sah_care_management')
                    AND l.effective_from > _quarter_start);
  -- A transitioned client's shifts billed into the quarter before it was provisioned are brought onto it.
  IF EXISTS (SELECT 1 FROM public.sah_hcp_transitions h WHERE h.client_id = _client_id) THEN
    PERFORM public._sah_hcp_adopt_billed_shifts(_client_id,
      greatest(_quarter_start, (SELECT h.transitioned_on FROM public.sah_hcp_transitions h WHERE h.client_id = _client_id)),
      v_qend, v_uid);
  END IF;
$n$ || a2);
  execute v_new;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 6. Unspent funds: balances, recording, the quarter's draw-down, exit
-- ---------------------------------------------------------------------------------------------
create or replace function public._sah_hcp_unspent_balances(_client_id uuid, _as_at date default null)
returns jsonb
language sql
stable
set search_path to 'public', 'pg_catalog'
as $$
  select case
    when not exists (select 1 from public.sah_hcp_unspent_movements m where m.client_id = _client_id) then null
    else jsonb_build_object(
      'as_at', _as_at,
      -- a portion with no opening by the date is not recorded (null), not nil
      'commonwealth_held', case when bool_or(m.portion = 'commonwealth_held' and m.kind = 'opening')
                                then coalesce(sum(m.amount) filter (where m.portion = 'commonwealth_held'), 0) end,
      'provider_held_commonwealth', case when bool_or(m.portion = 'provider_held_commonwealth' and m.kind = 'opening')
                                then coalesce(sum(m.amount) filter (where m.portion = 'provider_held_commonwealth'), 0) end,
      'participant', case when bool_or(m.portion = 'participant' and m.kind = 'opening')
                                then coalesce(sum(m.amount) filter (where m.portion = 'participant'), 0) end,
      'total', case when bool_or(m.kind = 'opening') then coalesce(sum(m.amount), 0) end)
    end
    from public.sah_hcp_unspent_movements m
   where m.client_id = _client_id and (_as_at is null or m.effective_date <= _as_at);
$$;
comment on function public._sah_hcp_unspent_balances(uuid, date) is
  'Internal. A transitioned HCP care recipient''s unspent funds per portion at a date (all movements when null): null '
  'for a portion with no opening by then (not recorded), and null altogether when nothing is recorded for them (nil '
  'balances are recorded as nil openings).';
revoke all on function public._sah_hcp_unspent_balances(uuid, date) from public, anon, authenticated;

drop function if exists public.sah_record_hcp_unspent(uuid, text, text, numeric, date, text, text);
create or replace function public.sah_record_hcp_unspent(
  _client_id uuid, _portion text, _kind text, _amount numeric, _effective_date date,
  _reference text default null, _notes text default null, _claim_quarter date default null)
returns uuid
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_client_tenant uuid;
  tr public.sah_hcp_transitions;
  v_signed numeric;
  v_low numeric;
  v_opened date;
  v_id uuid;
  v_pair uuid;
  v_con text;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if public.current_user_is_auditor() then raise exception 'read_only' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select c.tenant_id into v_client_tenant from public.clients c where c.id = _client_id for update;
  if v_tenant is null or v_client_tenant is distinct from v_tenant then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  select * into tr from public.sah_hcp_transitions t where t.client_id = _client_id and t.tenant_id = v_tenant;
  if tr.client_id is null then
    raise exception 'not_transitioned: record the client''s Home Care Package transition first' using errcode = '22023';
  end if;
  if _kind is null or _kind not in ('opening', 'drawdown', 'contribution_paid', 'returned', 'refunded', 'adjustment') then
    raise exception 'kind_invalid' using errcode = '22023';
  end if;
  if _portion is null or _portion not in ('commonwealth_held', 'provider_held_commonwealth', 'participant') then
    raise exception 'portion_invalid' using errcode = '22023';
  end if;
  if _effective_date is null then raise exception 'effective_date_required' using errcode = '22023'; end if;
  if _amount is null or _amount <> round(_amount, 2) or (_amount = 0 and _kind <> 'opening') then
    raise exception 'amount_invalid: a non-zero amount in dollars and cents (only an opening balance can be nil)' using errcode = '22023';
  end if;
  if _kind <> 'adjustment' and _amount < 0 then
    raise exception 'amount_invalid: give the amount as a positive figure; the kind says which way it moves' using errcode = '22023';
  end if;
  if _kind in ('adjustment', 'contribution_paid', 'refunded', 'returned') and length(btrim(coalesce(_reference, _notes, ''))) < 3 then
    raise exception 'reference_required: say what this movement is (a statement, a Services Australia notice, a payment)' using errcode = '22023';
  end if;
  if _kind = 'drawdown' and (_claim_quarter is null or _claim_quarter <> date_trunc('quarter', _claim_quarter)::date) then
    raise exception 'claim_quarter_required: say which quarter''s claims the draw-down paid (its first day)' using errcode = '22023';
  end if;
  if _kind = 'drawdown' and _claim_quarter > _effective_date then
    raise exception 'claim_quarter_after_date: a draw-down cannot be for claims of a quarter that had not started' using errcode = '22023';
  end if;
  -- Recipients who joined HCP after 1 Sep 2021 never have a provider-held Commonwealth portion (9.3.1).
  if _portion = 'provider_held_commonwealth' and _kind in ('opening', 'adjustment') and _amount > 0
     and tr.first_approval_date is not null and tr.first_approval_date > date '2021-09-01' then
    raise exception 'no_provider_held_portion: someone first approved after 1 Sep 2021 has no Commonwealth portion held by the provider' using errcode = '23514';
  end if;
  if _kind <> 'opening' then
    select m.effective_date into v_opened from public.sah_hcp_unspent_movements m
     where m.client_id = _client_id and m.portion = _portion and m.kind = 'opening';
    if v_opened is null then
      raise exception 'no_opening: record the % portion''s opening balance first', _portion using errcode = '23514';
    end if;
    if _effective_date < v_opened then
      raise exception 'before_opening: the % portion opened on %', _portion, v_opened using errcode = '23514';
    end if;
  end if;
  v_signed := case when _kind in ('opening', 'adjustment') then _amount else -_amount end;

  if _kind = 'returned' then v_pair := gen_random_uuid(); end if;
  insert into public.sah_hcp_unspent_movements
    (tenant_id, client_id, portion, kind, amount, effective_date, reference, notes, pair_id, claim_quarter, created_by)
  values (v_tenant, _client_id, _portion, _kind, v_signed, _effective_date, nullif(btrim(_reference), ''),
          nullif(btrim(_notes), ''), v_pair, case when _kind = 'drawdown' then _claim_quarter end, v_uid)
  returning id into v_id;
  -- Provider-held Commonwealth funds returned to Services Australia go into the home care account (12.3.3).
  if _kind = 'returned' then
    if not exists (select 1 from public.sah_hcp_unspent_movements m
                    where m.client_id = _client_id and m.portion = 'commonwealth_held' and m.kind = 'opening'
                      and m.effective_date <= _effective_date) then
      raise exception 'no_opening: record the home care account''s (Commonwealth-held) opening balance before a return' using errcode = '23514';
    end if;
    insert into public.sah_hcp_unspent_movements
      (tenant_id, client_id, portion, kind, amount, effective_date, reference, notes, pair_id, created_by)
    values (v_tenant, _client_id, 'commonwealth_held', 'received', _amount, _effective_date, nullif(btrim(_reference), ''),
            'Provider-held Commonwealth portion returned to Services Australia', v_pair, v_uid);
  end if;

  -- No portion below nil on any day: the running balance, in date order, never goes negative.
  select min(x.running) into v_low
    from (select sum(m.amount) over (order by m.effective_date, (m.kind <> 'opening'), m.created_at, m.id) as running
            from public.sah_hcp_unspent_movements m
           where m.client_id = _client_id and m.portion = _portion) x;
  if v_low < 0 then
    raise exception 'insufficient_balance: the % portion would hold less than nothing on some day', _portion
      using errcode = '23514';
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'sah_hcp_unspent_recorded', 'clients', _client_id,
          jsonb_build_object('movement_id', v_id, 'portion', _portion, 'kind', _kind, 'amount', v_signed,
                             'effective_date', _effective_date, 'reference', _reference, 'pair_id', v_pair,
                             'claim_quarter', _claim_quarter));
  return v_id;
exception
  when unique_violation then
    get stacked diagnostics v_con = constraint_name;
    if v_con = 'sah_hcpu_opening_uq' then
      raise exception 'opening_exists: the % portion already has an opening balance; record an adjustment instead', _portion
        using errcode = '23505';
    end if;
    raise;
end;
$$;
revoke all on function public.sah_record_hcp_unspent(uuid, text, text, numeric, date, text, text, date) from public, anon;
grant execute on function public.sah_record_hcp_unspent(uuid, text, text, numeric, date, text, text, date) to authenticated;

-- The expected draw-down: what each quarter's services budget could not cover, in the claiming order (16.4.5),
-- quarter by quarter: a quarter draws on what earlier quarters left (the larger of expected and recorded).
create or replace function public._sah_hcp_drawdowns(_client_id uuid)
returns jsonb
language plpgsql
stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  q record;
  v_out jsonb := '[]'::jsonb;
  v_over numeric; v_base_ph numeric; v_base_cw numeric; v_rec_ph numeric; v_rec_cw numeric;
  v_used_ph numeric := 0; v_used_cw numeric := 0; e_ph numeric; e_cw numeric; v_orph_ph numeric; v_orph_cw numeric;
begin
  for q in
    select distinct on (b.effective_from) b.effective_from as qs,
           (b.effective_from + interval '3 months' - interval '1 day')::date as qe,
           b.allocated_amount as alloc, coalesce(b.spent_amount, 0) as spent
      from public.funding_buckets b
     where b.client_id = _client_id and b.category_code = 'sah_service'
     order by b.effective_from, coalesce(b.is_active, true) desc, b.created_at, b.id  -- the bucket billing debits
  loop
    v_over := greatest(round(q.spent - q.alloc, 2), 0);
    -- what each Commonwealth portion had by the quarter's end, before any draw-down
    select coalesce(sum(m.amount) filter (where m.portion = 'provider_held_commonwealth' and m.kind <> 'drawdown'), 0),
           coalesce(sum(m.amount) filter (where m.portion = 'commonwealth_held' and m.kind <> 'drawdown'), 0),
           -coalesce(sum(m.amount) filter (where m.portion = 'provider_held_commonwealth' and m.kind = 'drawdown' and m.claim_quarter = q.qs), 0),
           -coalesce(sum(m.amount) filter (where m.portion = 'commonwealth_held' and m.kind = 'drawdown' and m.claim_quarter = q.qs), 0)
      into v_base_ph, v_base_cw, v_rec_ph, v_rec_cw
      from public.sah_hcp_unspent_movements m
     where m.client_id = _client_id and (m.effective_date <= q.qe or m.kind = 'drawdown');
    -- draw-downs recorded for earlier quarters that have no bucket here are spent too
    select -coalesce(sum(m.amount) filter (where m.portion = 'provider_held_commonwealth'), 0),
           -coalesce(sum(m.amount) filter (where m.portion = 'commonwealth_held'), 0)
      into v_orph_ph, v_orph_cw
      from public.sah_hcp_unspent_movements m
     where m.client_id = _client_id and m.kind = 'drawdown' and m.claim_quarter < q.qs
       and not exists (select 1 from public.funding_buckets b2
                        where b2.client_id = _client_id and b2.category_code = 'sah_service' and b2.effective_from = m.claim_quarter);
    e_ph := least(v_over, greatest(v_base_ph - v_used_ph - v_orph_ph, 0));
    e_cw := least(v_over - e_ph, greatest(v_base_cw - v_used_cw - v_orph_cw, 0));
    v_used_ph := v_used_ph + greatest(e_ph, v_rec_ph);
    v_used_cw := v_used_cw + greatest(e_cw, v_rec_cw);
    v_out := v_out || jsonb_build_object(
      'quarter_start', q.qs, 'quarter_end', q.qe, 'service_budget', q.alloc, 'spent', q.spent, 'over_budget', v_over,
      'expected_provider_held_commonwealth', e_ph, 'expected_commonwealth_held', e_cw,
      'not_covered', round(v_over - e_ph - e_cw, 2),
      'recorded_provider_held_commonwealth', v_rec_ph, 'recorded_commonwealth_held', v_rec_cw);
  end loop;
  return v_out;
end;
$$;
comment on function public._sah_hcp_drawdowns(uuid) is
  'Internal. For each provisioned quarter in order: the subsidy spent beyond the services budget and how it is '
  'expected to be drawn from the HCP Commonwealth unspent funds (provider-held first, then the home care account; '
  'program manual 16.4.5), from what earlier quarters left, next to the draw-downs recorded for that quarter''s claims. '
  'not_covered is for the participant to pay only if their agreement says so, otherwise written off (9.7.3).';
revoke all on function public._sah_hcp_drawdowns(uuid) from public, anon, authenticated;

create or replace function public._sah_hcp_quarter_drawdown(_client_id uuid, _quarter_start date)
returns jsonb
language sql
stable
set search_path to 'public', 'pg_catalog'
as $$
  select e from jsonb_array_elements(public._sah_hcp_drawdowns(_client_id)) e
   where (e->>'quarter_start')::date = _quarter_start;
$$;
comment on function public._sah_hcp_quarter_drawdown(uuid, date) is
  'Internal. One quarter of _sah_hcp_drawdowns.';
revoke all on function public._sah_hcp_quarter_drawdown(uuid, date) from public, anon, authenticated;

create or replace function public._sah_hcp_exit_obligations(_client_id uuid, _exit_date date)
returns jsonb
language sql
stable
set search_path to 'public', 'pg_catalog'
as $$
  with b as (select public._sah_hcp_unspent_balances(_client_id, null) as v)
  select jsonb_build_object(
    'exit_date', _exit_date,
    'return_to_services_australia', (b.v->>'provider_held_commonwealth')::numeric,
    'return_by', _exit_date + 60,
    'refund_to_participant', (b.v->>'participant')::numeric,
    'refund_by', _exit_date + 70,
    'refund_by_if_deceased', 'within 14 days of being shown probate or letters of administration',
    'notify_services_australia_by', _exit_date + 28,
    'finalise_claims_by', _exit_date + 60)
  from b where b.v is not null;
$$;
comment on function public._sah_hcp_exit_obligations(uuid, date) is
  'Internal. What a transitioned HCP care recipient''s exit (or change of provider) leaves to do: the provider-held '
  'Commonwealth portion back to Services Australia within 60 days, the participant portion refunded within 70 days '
  '(program manual 12.3.3, 12.4).';
revoke all on function public._sah_hcp_exit_obligations(uuid, date) from public, anon, authenticated;

create or replace function public.sah_hcp_overview(_client_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._sah_staff_tenant();
begin
  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant) then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'transition', (select to_jsonb(t) from public.sah_hcp_transitions t where t.client_id = _client_id),
    'balances', public._sah_hcp_unspent_balances(_client_id, null),
    'movements', coalesce((select jsonb_agg(to_jsonb(m) - 'tenant_id' order by m.effective_date, m.created_at)
                             from public.sah_hcp_unspent_movements m where m.client_id = _client_id), '[]'::jsonb),
    'quarters', public._sah_hcp_drawdowns(_client_id));
end;
$$;
revoke all on function public.sah_hcp_overview(uuid) from public, anon;
grant execute on function public.sah_hcp_overview(uuid) to authenticated;

create or replace function public.sah_hcp_exit_obligations(_client_id uuid, _exit_date date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := public._sah_staff_tenant();
begin
  if not exists (select 1 from public.clients c where c.id = _client_id and c.tenant_id = v_tenant) then
    raise exception 'client not in your organisation' using errcode = '42501';
  end if;
  if _exit_date is null then raise exception 'exit_date_required' using errcode = '22023'; end if;
  return public._sah_hcp_exit_obligations(_client_id, _exit_date);
end;
$$;
revoke all on function public.sah_hcp_exit_obligations(uuid, date) from public, anon;
grant execute on function public.sah_hcp_exit_obligations(uuid, date) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- 7. Grandfathered contributions
-- ---------------------------------------------------------------------------------------------
create or replace function public.tg_sah_rate_grandfathered()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
declare t record;
begin
  -- Serialise with sah_set_hcp_transition (which locks the client too) so neither misses the other.
  perform 1 from public.clients c where c.id = new.client_id for update;
  select g.grandfathered, g.paid_income_tested_fee into t from public.sah_hcp_transitions g where g.client_id = new.client_id;
  if new.basis = 'grandfathered' and t.grandfathered is not true then
    raise exception 'grandfathered_basis_needs_transition: record the client''s Home Care Package transition with a first approval date on or before 12 Sep 2024 first'
      using errcode = '23514';
  end if;
  if t.grandfathered and new.basis <> 'lifetime_cap_reached' then
    if t.paid_income_tested_fee is false and greatest(new.independence_percent, new.everyday_living_percent) > 0 then
      raise exception 'grandfathered_nil: a grandfathered HCP care recipient who paid no income-tested care fee pays no contribution'
        using errcode = '23514';
    end if;
    if greatest(new.independence_percent, new.everyday_living_percent) > 25 then
      raise exception 'grandfathered_above_25: a grandfathered HCP care recipient pays at most 25%% for independence and everyday living'
        using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.tg_sah_rate_grandfathered() from public, anon, authenticated;
drop trigger if exists sah_rate_grandfathered on public.sah_participant_contribution_rates;
create trigger sah_rate_grandfathered
  before insert or update of client_id, independence_percent, everyday_living_percent, basis
  on public.sah_participant_contribution_rates
  for each row execute function public.tg_sah_rate_grandfathered();

-- _sah_line_quote never prices a grandfathered person from the means-test-class table: nil when they paid no
-- income-tested care fee, otherwise only their own notified rate (else no_contribution_rate). Patched in place
-- (CRLF normalised first; each anchor must match exactly once).
do $$
declare
  v_def text := replace(pg_get_functiondef('public._sah_line_quote(uuid,uuid,text,date,numeric,numeric)'::regprocedure),
                        E'\r\n', E'\n');
  v_new text := v_def;
  a1 text := $o$  v_own     boolean := false;$o$;
  a2 text := $o$    v_own := found;
  end if;$o$;
begin
  if position('sah_hcp_transitions' in v_def) > 0 then
    return;  -- already patched
  end if;
  if (length(v_new) - length(replace(v_new, a1, ''))) / length(a1) <> 1 then
    raise exception '_sah_line_quote patch: declare anchor must match exactly once';
  end if;
  v_new := replace(v_new, a1, a1 || $n$
  v_gf      boolean;
  v_gf_paid boolean;$n$);
  if (length(v_new) - length(replace(v_new, a2, ''))) / length(a2) <> 1 then
    raise exception '_sah_line_quote patch: own-rate anchor must match exactly once';
  end if;
  v_new := replace(v_new, a2, $n$    v_own := found;
    -- A grandfathered HCP care recipient (20261225195800) is never priced from the class table: nil when they paid
    -- no income-tested care fee under their package, otherwise only their own notified rate.
    if not v_own then
      select g.grandfathered, g.paid_income_tested_fee into v_gf, v_gf_paid
        from public.sah_hcp_transitions g
       where g.client_id = _client_id and g.tenant_id = _tenant_id and g.transitioned_on <= _service_date;
      if v_gf then
        v_own := true;
        v_pct := case when v_gf_paid is false then 0 end;
      end if;
    end if;
  end if;$n$);
  execute v_new;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 8. The monthly statement shows the unspent funds
-- ---------------------------------------------------------------------------------------------
do $$
declare
  v_def text := replace(pg_get_functiondef('public._sah_statement_payload(uuid,date,boolean,boolean)'::regprocedure),
                        E'\r\n', E'\n');
  v_new text := v_def;
  a1 text := $o$    'funding', case when v_alloc is null then null else jsonb_build_object($o$;
begin
  if position('_sah_hcp_unspent_balances' in v_def) > 0 then
    return;  -- already patched
  end if;
  if (length(v_new) - length(replace(v_new, a1, ''))) / length(a1) <> 1 then
    raise exception '_sah_statement_payload patch: funding anchor must match exactly once';
  end if;
  v_new := replace(v_new, a1, $n$    'hcp_unspent_funds', public._sah_hcp_unspent_balances(_client_id, v_to),
$n$ || a1);
  execute v_new;
end $$;

do $$
declare
  v_def text := replace(pg_get_functiondef('public._sah_statement_html(jsonb)'::regprocedure), E'\r\n', E'\n');
  v_new text := v_def;
  a1 text := $o$    || '<p style="font-size:11px;color:#555">Not held by your provider''s system yet, so not shown: primary supplements, '
    || 'assistive technology and home modifications accounts, and Home Care Package unspent funds.</p>'$o$;
begin
  if position('hcp_unspent_funds' in v_def) > 0 then
    return;  -- already patched
  end if;
  if (length(v_new) - length(replace(v_new, a1, ''))) / length(a1) <> 1 then
    raise exception '_sah_statement_html patch: not-held anchor must match exactly once';
  end if;
  v_new := replace(v_new, a1, $n$    || case when nullif(_p->'hcp_unspent_funds', 'null'::jsonb) is null then
         '<p style="font-size:11px;color:#555">Not held by your provider''s system yet, so not shown: primary supplements, '
         || 'assistive technology and home modifications accounts, and Home Care Package unspent funds.</p>'
       else '<h3>Home Care Package unspent funds</h3><table cellpadding="4" style="border-collapse:collapse">'
         || '<tr><td>Held by Services Australia (your home care account)</td><td style="text-align:right">'
         || case when (_p->'hcp_unspent_funds'->>'commonwealth_held') is null then 'Not recorded'
                 else public._pm_money((_p->'hcp_unspent_funds'->>'commonwealth_held')::numeric) end || '</td></tr>'
         || '<tr><td>Commonwealth portion held by your provider</td><td style="text-align:right">'
         || case when (_p->'hcp_unspent_funds'->>'provider_held_commonwealth') is null then 'Not recorded'
                 else public._pm_money((_p->'hcp_unspent_funds'->>'provider_held_commonwealth')::numeric) end || '</td></tr>'
         || '<tr><td>Your portion held by your provider (refunded to you when you leave)</td><td style="text-align:right">'
         || case when (_p->'hcp_unspent_funds'->>'participant') is null then 'Not recorded'
                 else public._pm_money((_p->'hcp_unspent_funds'->>'participant')::numeric) end || '</td></tr>'
         || '<tr><td><strong>Total at the end of the month</strong></td><td style="text-align:right"><strong>'
         || public._pm_money((_p->'hcp_unspent_funds'->>'total')::numeric) || '</strong></td></tr></table>'
         || '<p style="font-size:11px;color:#555">The Commonwealth portions pay for services once the quarterly budget is used up. '
         || 'Not held by your provider''s system yet, so not shown: primary supplements, and assistive technology and '
         || 'home modifications accounts.</p>'
       end$n$);
  execute v_new;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 9. The audit rows these functions write are server-only (appended in place after sah_claim_repriced)
-- ---------------------------------------------------------------------------------------------
do $$
declare
  v_def text;
  v_new text;
  v_name text;
begin
  foreach v_name in array array['sah_hcp_transition_set', 'sah_hcp_unspent_recorded', 'sah_hcp_transition_deleted',
                                'sah_quarter_key_corrected'] loop
    v_def := replace(pg_get_functiondef('public.audit_server_only_actions()'::regprocedure), E'\r\n', E'\n');
    if position('''' || v_name || '''' in v_def) = 0 then
      v_new := replace(v_def, '''sah_claim_repriced'',', '''sah_claim_repriced'', ''' || v_name || ''',');
      if v_new = v_def then
        raise exception 'audit_server_only_actions(): anchor sah_claim_repriced not found';
      end if;
      execute v_new;
    end if;
  end loop;
  if not (array['sah_hcp_transition_set', 'sah_hcp_unspent_recorded', 'sah_hcp_transition_deleted',
                'sah_quarter_key_corrected'] <@ public.audit_server_only_actions()) then
    raise exception 'the HCP transition actions are not server-only audit actions';
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 10. The quarter key is the quarter's first day
-- ---------------------------------------------------------------------------------------------
-- The Support at Home budgets page sent a quarter's start as a UTC date, which in Australia is the day before (for
-- example 2026-09-30 for the October quarter), and provision_sah_quarter_budget stored it as the buckets'
-- effective_from. So page-made buckets ran from 30 Sep to 29 Dec: a shift on 30 or 31 Dec found no bucket (billing
-- routes by date) and one on 30 Sep was debited from the next quarter; the monthly statement, which finds a quarter by
-- its first day, found no budget; carry-over and the HCP draw-downs were keyed on the wrong day. Now:
--   * provision_sah_quarter_budget and sah_carryover take quarters' first days. The day before a quarter (what the
--     old page sent for provisioning, and what a tab opened before this change still sends) is read as that quarter;
--     any other day that is not a quarter's first is refused. (The old page's carry-over sent two days before the
--     earlier quarter, which never matched a bucket outside a January quarter; that stays refused.)
--   * _sah_fix_quarter_keys() moves Support at Home buckets that start the day before a quarter to the quarter's own
--     dates, and:
--       - re-prices a classification quarter from the budget in force on the quarter's first day where that differs
--         from the one in force the day before (one provisioned on 30 Jun, before a 1 July indexation, got the year
--         before's amount), keeping any carry-over added to it; an amount corrected later is left as provisioned;
--       - writes one sah_quarter_key_corrected audit row per client and quarter (old and new dates, any re-pricing);
--       - re-routes the shifts on the days that changed: a debit now outside its bucket's dates is reconciled onto
--         the bucket for its day (which can also re-post a remittance or raise a billed-over-attendance alert that was
--         already out of line, as any reconcile does); where that quarter has no budget yet the debit is held where
--         it is, with a budget_debit_held alert, and provisioning the quarter moves it (_sah_rehome_debits, called by
--         both provisioning functions, which resolves the alert); a shift no bucket covered is debited.
--     It locks funding_buckets (access exclusive) while it runs, so billing and provisioning wait for it and then see
--     the new dates. A provisioning call already running the old code when this ran could still add a bucket on the
--     old key afterwards: the owner runs select public._sah_fix_quarter_keys() once more after applying (it should
--     move nothing). It refuses when a client also has a bucket of
--     the same kind starting on that quarter's first day (moving it would give the quarter two budgets), so this
--     migration stops until that is sorted out by hand. It runs as the owner (every writer of funding_buckets does)
--     and nobody else may call it; it stays installed so the suite can test it, and running it again changes nothing.
--     Known limits: a rostered shift not yet billed keeps its roster commit on the bucket it was made on until it is
--     billed (billing puts the commit with the debit); only this correction raises budget_debit_held (a debit held
--     because a shift's date was edited into a quarter with no budget has no alert), and the alert is resolved when
--     the quarter is provisioned, not when the debit is moved another way.
--   * The statement counts a carry-over recorded with the old key as the quarter's.
create or replace function public._sah_fix_quarter_keys()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_conflicts text; v_moved uuid[]; v_reconciled int := 0; v_held int := 0; v_debited int := 0; v_repriced int := 0;
  r record; j jsonb; v_prov jsonb; v_qb numeric; v_pct numeric; v_care numeric; v_service numeric;
  v_ds numeric; v_dc numeric; v_from date; v_skip text;
begin
  -- Billing and provisioning read and write the buckets: they wait for this transaction, and then see the new dates.
  lock table public.funding_buckets in access exclusive mode;

  select string_agg(format('client %s %s from %s', o.client_id, o.category_code, o.effective_from), '; '
                    order by o.client_id, o.effective_from, o.category_code)
    into v_conflicts
    from public.funding_buckets o
   where o.category_code in ('sah_service', 'sah_care_management')
     and o.effective_from + 1 = date_trunc('quarter', o.effective_from + 1)::date
     and exists (select 1 from public.funding_buckets n
                  where n.client_id = o.client_id and n.category_code = o.category_code
                    and n.effective_from = o.effective_from + 1);
  if v_conflicts is not null then
    raise exception 'quarter_key_conflict: these Support at Home buckets start the day before a quarter the client already has a bucket for: %', v_conflicts
      using errcode = '23505';
  end if;

  with moved as (
    update public.funding_buckets b
       set effective_from = b.effective_from + 1,
           effective_until = case when b.effective_until = (b.effective_from + interval '3 months' - interval '1 day')::date
                                  then (b.effective_from + 1 + interval '3 months' - interval '1 day')::date
                                  else b.effective_until end,
           updated_at = now()
     where b.category_code in ('sah_service', 'sah_care_management')
       and b.effective_from + 1 = date_trunc('quarter', b.effective_from + 1)::date
    returning b.id
  )
  select array_agg(id) into v_moved from moved;
  if v_moved is null then
    return jsonb_build_object('moved', 0, 'repriced', 0, 'reconciled', 0, 'held', 0, 'debited', 0);
  end if;

  -- Each quarter moved: a classification quarter is funded from the budget in force on its own first day (one
  -- provisioned on the day before a 1 July indexation got the year before's), keeping any carry-over added to it.
  -- One audit row per client and quarter, with the old and the new dates.
  for r in
    select b.tenant_id, b.client_id, b.effective_from as qs, b.effective_from - 1 as old_qs,
           array_agg(b.id order by b.category_code) as ids
      from public.funding_buckets b
     where b.id = any (v_moved)
     group by b.tenant_id, b.client_id, b.effective_from
     order by b.client_id, b.effective_from
  loop
    v_ds := 0; v_dc := 0; v_qb := null; v_from := null; v_skip := null;
    select l.new_data into v_prov
      from public.audit_logs l
     where l.action = 'sah_quarter_provisioned' and l.entity_id = r.client_id
       and l.new_data->>'quarter_start' = r.old_qs::text and l.new_data ? 'classification'
     order by l.created_at desc limit 1;
    if v_prov is not null then
      select cb.quarterly_budget, coalesce(cb.care_management_pct, 10), cb.effective_from into v_qb, v_pct, v_from
        from public.sah_classification_budgets cb
       where cb.classification = (v_prov->>'classification')::int and cb.effective_from <= r.qs
       order by cb.effective_from desc limit 1;
      -- Only where the budget in force changes between the two days (a 1 July indexation): an amount corrected or
      -- loaded after the quarter was provisioned is not what this corrects, as it is not for quarters on the new key.
      if v_qb is not null and v_from <= r.old_qs then
        v_qb := null;
      elsif v_qb is not null and exists (select 1 from public.funding_buckets b where b.id = any (r.ids)
                                          group by b.category_code having count(*) > 1) then
        v_skip := 'more than one bucket of a kind for the quarter: not re-priced';
        v_qb := null;
      end if;
      if v_qb is not null then
        v_care := round(v_qb * v_pct / 100.0, 2);
        v_service := round(v_qb - v_care, 2);
        v_ds := v_service - coalesce((v_prov->>'service_budget')::numeric, v_service);
        v_dc := v_care - coalesce((v_prov->>'care_management')::numeric, v_care);
        if v_ds <> 0 or v_dc <> 0 then
          update public.funding_buckets b
             set allocated_amount = b.allocated_amount
                                    + case b.category_code when 'sah_service' then v_ds else v_dc end,
                 updated_at = now()
           where b.id = any (r.ids);
          v_repriced := v_repriced + 1;
        end if;
      end if;
    end if;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (r.tenant_id, null, 'sah_quarter_key_corrected', 'clients', r.client_id,
            jsonb_build_object('buckets', to_jsonb(r.ids), 'old_quarter_start', r.old_qs, 'quarter_start', r.qs,
                               'quarter_end', (r.qs + interval '3 months' - interval '1 day')::date,
                               'classification', v_prov->'classification',
                               'quarterly_budget_was', v_prov->'quarterly_budget',
                               'quarterly_budget', case when v_ds <> 0 or v_dc <> 0 then v_qb end,
                               'service_change', v_ds, 'care_management_change', v_dc, 'repricing_skipped', v_skip));
  end loop;

  -- A debit now outside its bucket's dates goes to the bucket for its day. Where that quarter has no budget yet, it
  -- is held where it is, with an alert; provisioning the quarter moves it (_sah_rehome_debits).
  for r in
    select distinct x.shift_id, x.tenant_id, x.client_id, x.shift_date
      from (select bl.shift_id, cs.tenant_id, cs.client_id, cs.shift_date
              from public.budget_ledger bl
              join public.funding_buckets b on b.id = bl.funding_bucket_id
              join public.client_shifts cs on cs.id = bl.shift_id
             where b.id = any (v_moved)
               and bl.entry_type = 'debit' and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill')
               and (cs.shift_date < b.effective_from or cs.shift_date > b.effective_until)
             group by bl.shift_id, cs.tenant_id, cs.client_id, cs.shift_date, b.id
            having sum(bl.amount) <> 0) x
     order by x.shift_id
  loop
    j := public._reconcile_shift_charges(r.shift_id, 'quarter dates corrected', null);
    -- Held: a net debit still sits on a bucket whose dates leave out the shift's day.
    if not exists (select 1 from public.budget_ledger bl join public.funding_buckets b on b.id = bl.funding_bucket_id
                    where bl.shift_id = r.shift_id and bl.entry_type = 'debit'
                      and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill')
                      and b.category_code in ('sah_service', 'sah_care_management')
                      and (r.shift_date < b.effective_from or r.shift_date > coalesce(b.effective_until, 'infinity'::date))
                    group by b.id having sum(bl.amount) <> 0) then
      v_reconciled := v_reconciled + 1;
    else
      v_held := v_held + 1;
      perform public._raise_shift_alert(r.tenant_id, r.shift_id, r.client_id, null,
        'budget_debit_held', 'medium', 'Shift debited from another quarter',
        format('%s: this shift''s budget debit stays on another quarter''s Support at Home budget until the budget for the quarter from %s is provisioned',
               r.shift_date, date_trunc('quarter', r.shift_date)::date));
    end if;
  end loop;

  -- A shift no bucket covered (the last day or two of a quarter) is debited now.
  for r in
    select b.client_id, b.effective_from, b.effective_until
      from public.funding_buckets b
     where b.id = any (v_moved) and b.category_code = 'sah_service' and b.effective_until is not null
     order by b.client_id, b.effective_from
  loop
    v_debited := v_debited + public._sah_post_missing_debits(r.client_id, r.effective_from, r.effective_until, null);
  end loop;

  return jsonb_build_object('moved', cardinality(v_moved), 'repriced', v_repriced, 'reconciled', v_reconciled,
                            'held', v_held, 'debited', v_debited);
end $$;
revoke all on function public._sah_fix_quarter_keys() from public, anon, authenticated;

-- A shift in a quarter just provisioned whose debit sits on another quarter's Support at Home budget (held there
-- because its own quarter had none) is moved onto its quarter, and its held alert resolved. Called by both
-- provisioning functions.
create or replace function public._sah_rehome_debits(_client_id uuid, _from date, _to date, _actor uuid default null)
returns integer
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
declare r record; j jsonb; v_n int := 0;
begin
  for r in
    select distinct x.shift_id, x.tenant_id, x.shift_date
      from (select bl.shift_id, cs.tenant_id, cs.shift_date
              from public.budget_ledger bl
              join public.funding_buckets b on b.id = bl.funding_bucket_id
              join public.client_shifts cs on cs.id = bl.shift_id
             where cs.client_id = _client_id and cs.shift_date between _from and _to
               and b.category_code in ('sah_service', 'sah_care_management')
               and bl.entry_type = 'debit' and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill')
               and (cs.shift_date < b.effective_from or cs.shift_date > coalesce(b.effective_until, 'infinity'::date))
             group by bl.shift_id, cs.tenant_id, cs.shift_date, b.id
            having sum(bl.amount) <> 0) x
     order by x.shift_id
  loop
    begin
      j := public._reconcile_shift_charges(r.shift_id, 'its quarter was provisioned', _actor);
      if coalesce((j->>'changed')::boolean, false) then
        v_n := v_n + 1;
      end if;
    exception when others then
      -- One shift that cannot be moved does not stop the quarter being provisioned.
      perform public._raise_shift_alert(r.tenant_id, r.shift_id, _client_id, null,
        'budget_debit_failed', 'medium', 'Shift not moved onto its quarter', format('%s: %s', r.shift_date, sqlerrm));
    end;
  end loop;
  -- A held alert is resolved once the shift's debit is on its own quarter (moved here, or by the HCP adopt step).
  update public.shift_alerts a
     set status = 'resolved', resolved_at = now(), resolved_by = _actor, updated_at = now(),
         resolution_notes = 'Moved onto its own quarter''s Support at Home budget when that was provisioned'
    from public.client_shifts cs
   where cs.id = a.shift_id and cs.client_id = _client_id and cs.shift_date between _from and _to
     and a.alert_type = 'budget_debit_held' and a.status = 'open'
     and not exists (select 1 from public.budget_ledger bl join public.funding_buckets b on b.id = bl.funding_bucket_id
                      where bl.shift_id = cs.id and bl.entry_type = 'debit'
                        and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill')
                        and (cs.shift_date < b.effective_from or cs.shift_date > coalesce(b.effective_until, 'infinity'::date))
                      group by b.id having sum(bl.amount) <> 0);
  return v_n;
end $$;
revoke all on function public._sah_rehome_debits(uuid, date, date, uuid) from public, anon, authenticated;

-- Provisioning and carry-over take quarters' first days (patched in place; CRLF normalised first; each anchor must
-- match exactly once).
do $$
declare
  v_fn text;
  v_def text;
  v_new text;
  a1 text := $o$  IF v_tenant IS NULL OR v_tenant IS DISTINCT FROM public.get_user_tenant_id(v_uid) THEN RAISE EXCEPTION 'client not in your organisation'; END IF;
$o$;
  v_check text;
begin
  foreach v_fn in array array['public.provision_sah_quarter_budget(uuid,integer,date)', 'public.sah_carryover(uuid,date,date)'] loop
    v_def := replace(pg_get_functiondef(v_fn::regprocedure), E'\r\n', E'\n');
    if position('quarter_start must be the first day of a calendar quarter' in v_def) > 0 then
      continue;  -- already patched
    end if;
    if (length(v_def) - length(replace(v_def, a1, ''))) / length(a1) <> 1 then
      raise exception '% patch: organisation-check anchor must match exactly once', v_fn;
    end if;
    if v_fn like 'public.provision_sah_quarter_budget%' then
      v_check := $n$  -- The quarter key is the quarter's first day (20261225195800). The day before a quarter, which the old budgets
  -- page sent, is read as that quarter; any other day is refused.
  IF _quarter_start + 1 = date_trunc('quarter', _quarter_start + 1)::date THEN _quarter_start := _quarter_start + 1; END IF;
  IF _quarter_start IS NULL OR _quarter_start <> date_trunc('quarter', _quarter_start)::date THEN
    RAISE EXCEPTION 'quarter_start must be the first day of a calendar quarter' USING ERRCODE = '22023';
  END IF;
$n$;
    else
      v_check := $n$  -- The quarter keys are quarters' first days (20261225195800). The day before a quarter, which the old budgets
  -- page sent, is read as that quarter; any other day is refused.
  IF _from_quarter_start + 1 = date_trunc('quarter', _from_quarter_start + 1)::date THEN _from_quarter_start := _from_quarter_start + 1; END IF;
  IF _to_quarter_start + 1 = date_trunc('quarter', _to_quarter_start + 1)::date THEN _to_quarter_start := _to_quarter_start + 1; END IF;
  IF _from_quarter_start IS NULL OR _from_quarter_start <> date_trunc('quarter', _from_quarter_start)::date
     OR _to_quarter_start IS NULL OR _to_quarter_start <> date_trunc('quarter', _to_quarter_start)::date THEN
    RAISE EXCEPTION 'quarter_start must be the first day of a calendar quarter' USING ERRCODE = '22023';
  END IF;
$n$;
    end if;
    v_new := replace(v_def, a1, a1 || v_check);
    execute v_new;
  end loop;
end $$;

-- Classification provisioning moves a shift held on another quarter's budget onto the quarter too.
do $$
declare
  v_def text := replace(pg_get_functiondef('public.provision_sah_quarter_budget(uuid,integer,date)'::regprocedure),
                        E'\r\n', E'\n');
  a1 text := $o$  PERFORM public._sah_post_missing_debits(_client_id, _quarter_start, v_qend, v_uid);
$o$;
begin
  if position('_sah_rehome_debits' in v_def) > 0 then
    return;  -- already patched
  end if;
  if (length(v_def) - length(replace(v_def, a1, ''))) / length(a1) <> 1 then
    raise exception 'provision_sah_quarter_budget patch: missing-debits anchor must match exactly once';
  end if;
  execute replace(v_def, a1, a1 || $n$  PERFORM public._sah_rehome_debits(_client_id, _quarter_start, v_qend, v_uid);
$n$);
end $$;

-- The statement counts a carry-over recorded with the old key (the day before the quarter) as the quarter's.
do $$
declare
  v_def text := replace(pg_get_functiondef('public._sah_statement_payload(uuid,date,boolean,boolean)'::regprocedure),
                        E'\r\n', E'\n');
  a1 text := $o$     and (l.new_data->>'to_quarter')::date = v_q;$o$;
begin
  if position('carry-over keyed the day before' in v_def) > 0 then
    return;  -- already patched
  end if;
  if (length(v_def) - length(replace(v_def, a1, ''))) / length(a1) <> 1 then
    raise exception '_sah_statement_payload patch: carry-over anchor must match exactly once';
  end if;
  execute replace(v_def, a1, $n$     -- also a carry-over keyed the day before the quarter (20261225195800)
     and date_trunc('quarter', (l.new_data->>'to_quarter')::date + 1)::date = v_q;$n$);
end $$;

-- Buckets already made with the old key move to their quarter's own dates.
do $$
declare j jsonb;
begin
  j := public._sah_fix_quarter_keys();
  raise notice 'S02: Support at Home quarter keys corrected: %', j;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 11. An expired organisation's access (SEC6)
-- ---------------------------------------------------------------------------------------------
-- Where SEC6's expiry gate is in (public.caller_access_open), the two tenant tables get its restrictive
-- entitlement_access_open policy, as every tenant table has. Where SEC6 comes later, its own loop gives it to them.
-- sah_hcp_level_budgets is national reference data (no tenant).
do $$
declare v_t text;
begin
  if to_regprocedure('public.caller_access_open()') is null then
    return;
  end if;
  foreach v_t in array array['sah_hcp_transitions', 'sah_hcp_unspent_movements'] loop
    execute format('drop policy if exists entitlement_access_open on public.%I', v_t);
    execute format($p$create policy entitlement_access_open on public.%I as restrictive for all to authenticated
                       using ((select public.caller_access_open())) with check ((select public.caller_access_open()))$p$, v_t);
  end loop;
end $$;

commit;
