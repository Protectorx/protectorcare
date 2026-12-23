-- Support at Home budgets are drawn down by the government subsidy, from the bucket the service belongs to (S03).
--
-- WHAT WAS WRONG (found while building S01).
--   * Shift billing (bill_completed_shift) and the roster-time commit (tg_shift_funding_commit) chose a participant's
--     budget bucket as "the first active bucket of the segment, oldest first". For a Support at Home participant both
--     quarter buckets (sah_service and sah_care_management) are created in one statement by
--     provision_sah_quarter_budget, so which one was picked was arbitrary: a support worker's shift could be charged to
--     the care-management reserve.
--   * The amount was the full price of the shift, although the quarterly budget pays only the government subsidy: the
--     price less the participant's contribution (Support at Home program manual v4.4, September 2026, ch. 9: the
--     subsidy is the price less the participant contribution; read 2026-12-23 at
--     https://www.health.gov.au/resources/publications/support-at-home-program-manual-a-guide-for-registered-providers).
--   * Even a right first debit did not last: billing ends with the shift charge reconciliation (20260929090200), whose
--     target was the billed line total, so it reversed the debit and re-posted the full price.
--
-- WHAT THIS DOES
--   public._shift_budget_target(...) decides, for a shift, the bucket and the amount:
--   * a Support at Home participant (one with sah_* buckets), a shift in the aged_care segment on or after
--     1 November 2025: the bucket for the quarter that contains the shift date (by date, so a late-billed shift from
--     last quarter goes to last quarter's bucket, even after the new quarter was provisioned; an active bucket wins a
--     tie), the care-management bucket for care management and restorative care management services and the services
--     bucket for everything else (a price row with no service type counts as services); the amount is the subsidy
--     _sah_line_quote works out at the shift date (price capped at the Support at Home cap, less the participant's
--     contribution, nil for clinical supports). A shift it cannot price (any quote problem: no cap, no rate, no
--     means-test class, service type needed) is debited at the full price, never less, and raises a shift alert
--     (budget_debit_estimated); a shift whose quarter has no budget is not debited and raises budget_not_provisioned,
--     and is debited when that quarter is provisioned.
--   * anyone else (NDIS, legacy aged care, and shifts before Support at Home began): unchanged, except that ties are
--     broken by id and Support at Home buckets are never used for them.
--   The pricing a debit was worked out with (contribution percent, price cap, service type, for the service and date
--   it priced) is frozen with the debit, in budget_ledger_pricing: a table no client role can read, because the
--   percent reveals the participant's means-test outcome. Later reconciliations (an attendance change, a corrected
--   line) price and route the shift with the latest frozen pricing while the shift's service and date are unchanged,
--   so a rate or price row retired or replaced after billing, or a change of means-test class, does not re-price or
--   move a billed shift. When the service or date is edited, or a debit has no frozen pricing (billed before this
--   migration, or unpriced), it is priced live and the re-post freezes that pricing.
--   Callers:
--   * bill_completed_shift (the debit) and tg_shift_funding_commit (the roster commit);
--   * a new trigger on budget_ledger that puts every Support at Home roster commit ('commit:shift:<id>', whoever
--     writes it: the roster trigger, the screens, an accepted shift offer) on the same bucket at the same amount;
--   * _shift_charge_target / _reconcile_shift_charges: the budget part reconciles to budget_target on
--     budget_bucket_id, and moves a net debit that sits on another bucket even when the amount is right; the roster
--     commit of a Support at Home shift is then trued up to its debit on each bucket, so the bucket-wide netting in
--     recompute_funding_bucket_balance releases it exactly. The remittance still follows the gross;
--   * provision_sah_quarter_budget posts the debits of shifts billed into that quarter before it had a budget (those
--     with an open budget_not_provisioned alert, which it then resolves);
--   * the cancel release in tg_shift_funding_commit releases what the shift still holds on each bucket (after a
--     true-up that can differ from the original commit), not a copy of the original commit.
--   Every function is patched in place (each anchor must match exactly once), so their last definitions stay the source.
--
-- KNOWN LIMITS (follow-ups): sah_carryover is a one-shot figure and is not recomputed when a shift is billed late
-- into a past quarter; a price row with no service type is routed to the services bucket; PRTCAS mirror claims
-- (review_subcontractor_claim) are not changed; a frozen pricing that was wrong at billing has no re-price action.
--
-- PAST ENTRIES. Nothing is backfilled. A Support at Home shift billed before this migration keeps its debit and commit
-- until something reconciles it again (an attendance or invoice line change, an invoice cancelled, deleted or
-- restored, the shift cancelled or re-timed); that reconciliation then re-posts it at the subsidy on the right bucket
-- and trues up its commit. The monthly statements (S01) compute funding from the claim lines' subsidies and are not
-- affected.

begin;

-- Patch helper (this session only): replaces _old with _new in _src, and raises unless _old occurs exactly once.
-- The function text is CRLF-normalised first: the anchors span lines, and stored function text can carry CRLF line
-- endings (the patched function is then re-created with LF line endings).
create or replace function pg_temp._s03_swap(_src text, _old text, _new text, _what text)
returns text language plpgsql immutable as $$
declare
  v_src text := replace(_src, E'\r\n', E'\n');
  n int := (length(v_src) - length(replace(v_src, _old, ''))) / greatest(length(_old), 1);
begin
  if n <> 1 then
    raise exception '% anchor: expected exactly 1 match, found %', _what, n;
  end if;
  return replace(v_src, _old, _new);
end $$;

-- ---- the frozen pricing of a debit ----------------------------------------------------------------------------
-- One row per Support at Home shift debit (original, re-post, or posted at provisioning): what its amount was worked
-- out with. Only definer functions read or write it; no client role has any privilege on it.
create table if not exists public.budget_ledger_pricing (
  ledger_id uuid primary key references public.budget_ledger(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  pricing jsonb not null,
  created_at timestamptz not null default now()
);
comment on table public.budget_ledger_pricing is
  'Support at Home shift debits: the pricing each amount was worked out with (basis, contribution_percent, price_cap, '
  'contribution_category, service_type, and the service and date it priced; or the quote problem when it could not be '
  'priced). The shift charge reconciliation prices the shift again with the latest one while the service and date are '
  'unchanged. No client access: the percent reveals the participant''s means-test outcome.';
alter table public.budget_ledger_pricing enable row level security;
revoke all on public.budget_ledger_pricing from public, anon, authenticated;
select public._attach_auditor_write_block();

-- ---- the bucket and amount a shift draws ----------------------------------------------------------------------
drop function if exists public._shift_budget_target(uuid, uuid, text, text, text, date, numeric, numeric, numeric);
create or replace function public._shift_budget_target(
  _tenant_id uuid, _client_id uuid, _segment text, _bucket_code text, _service text, _date date,
  _quantity numeric, _unit_price numeric, _gross numeric, _pricing jsonb default null)
returns table (bucket_id uuid, amount numeric, basis text, service_type text, pricing jsonb)
language plpgsql
stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  q record;
  v_cm boolean;
  v_pct numeric;
  v_cap numeric;
  v_price numeric;
  v_total numeric;
begin
  if coalesce(_segment, 'ndis') = 'aged_care'
     and _date >= date '2025-11-01'
     and exists (select 1 from public.funding_buckets b
                  where b.client_id = _client_id and b.tenant_id = _tenant_id
                    and b.category_code in ('sah_service', 'sah_care_management')) then
    select * into q from public._sah_line_quote(_tenant_id, _client_id, _service, _date, _quantity, _unit_price);
    -- Frozen pricing applies only to the service and date it priced (an edited shift is priced afresh).
    if _pricing->>'service' is not distinct from lower(btrim(coalesce(_service, '')))
       and _pricing->>'date' is not distinct from _date::text then
      v_pct := nullif(_pricing->>'contribution_percent', '')::numeric;
      v_cap := nullif(_pricing->>'price_cap', '')::numeric;
    end if;
    service_type := case when v_pct is not null and v_cap is not null then nullif(_pricing->>'service_type', '')
                         else q.service_type end;
    v_cm := coalesce(service_type, '') in ('care_management', 'restorative_care_management');
    select b.id into bucket_id
      from public.funding_buckets b
     where b.client_id = _client_id and b.tenant_id = _tenant_id
       and b.category_code = case when v_cm then 'sah_care_management' else 'sah_service' end
       and b.effective_from <= _date
       and (b.effective_until is null or b.effective_until >= _date)
     order by b.effective_from desc, coalesce(b.is_active, true) desc, b.created_at, b.id
     limit 1;
    if v_pct is not null and v_cap is not null then
      -- Priced at billing: the same arithmetic as _sah_line_quote, with the percent and cap frozen then.
      v_price := case when _unit_price is null or _unit_price <= 0 then null else least(_unit_price, v_cap) end;
      v_total := round(coalesce(_quantity, 0) * coalesce(v_price, 0), 2);
      amount := v_total - round(v_total * v_pct / 100, 2);
      basis := 'sah_subsidy';
      pricing := _pricing;
    elsif q.problem is null and q.subsidy_amount is not null then
      amount := q.subsidy_amount;
      basis := 'sah_subsidy';
      pricing := jsonb_build_object('basis', 'sah_subsidy', 'contribution_percent', q.contribution_percent,
                                    'price_cap', q.price_cap, 'contribution_category', q.contribution_category,
                                    'service_type', q.service_type, 'service', lower(btrim(coalesce(_service, ''))),
                                    'date', _date);
    else
      amount := _gross;
      basis := 'sah_unpriced_gross';
      pricing := jsonb_build_object('basis', 'sah_unpriced_gross', 'problem', q.problem,
                                    'service', lower(btrim(coalesce(_service, ''))), 'date', _date);
    end if;
  else
    select b.id into bucket_id
      from public.funding_buckets b
     where b.client_id = _client_id and b.segment = coalesce(_segment, 'ndis')
       and coalesce(b.is_active, true)
       and coalesce(b.category_code, '') not in ('sah_service', 'sah_care_management')
       and (_bucket_code is null or b.category_code = _bucket_code)
     order by b.created_at, b.id
     limit 1;
    amount := _gross;
    basis := 'gross';
  end if;
  return next;
end;
$$;
comment on function public._shift_budget_target(uuid, uuid, text, text, text, date, numeric, numeric, numeric, jsonb) is
  'Internal. The budget bucket and amount a shift draws: for a Support at Home participant (a shift from 1 Nov 2025) '
  'the quarter bucket that contains the shift date (care management or services) and the government subsidy '
  '(_sah_line_quote: price less contribution, or the frozen _pricing of an earlier debit of the same service and date; the full price when it '
  'cannot be priced, basis sah_unpriced_gross); otherwise the first active non-Support at Home bucket of the segment '
  '(matching the NDIS item''s category) and the full price.';
revoke all on function public._shift_budget_target(uuid, uuid, text, text, text, date, numeric, numeric, numeric, jsonb) from public, anon, authenticated;

-- ---- bill_completed_shift: the debit ----------------------------------------------------------------
do $$
declare
  v_def text := pg_get_functiondef('public.bill_completed_shift(uuid,uuid)'::regprocedure);
  v_new text := v_def;
begin
  if position('_shift_budget_target' in v_def) > 0 then
    return;  -- already patched
  end if;
  v_new := pg_temp._s03_swap(v_new, $o$  v_debited boolean := false;$o$, $n$  v_debited boolean := false;
  v_debit_amt numeric;
  v_debit_basis text;
  v_debit_pricing jsonb;
  v_debit_id uuid;$n$, 'bill_completed_shift patch: declare');

  v_new := pg_temp._s03_swap(v_new, $o$  v_code := public.ndis_item_bucket_code(v_item);
  select b.id into v_bucket from public.funding_buckets b
  where b.client_id = s.client_id and b.segment = coalesce(s.segment, 'ndis')
    and coalesce(b.is_active, true)
    and (v_code is null or b.category_code = v_code)
  order by b.created_at limit 1;$o$, $n$  v_code := public.ndis_item_bucket_code(v_item);
  -- The bucket and amount the shift draws (20261224003700): for Support at Home, the quarter bucket by date and the
  -- government subsidy; otherwise as before.
  select t.bucket_id, t.amount, t.basis, t.pricing into v_bucket, v_debit_amt, v_debit_basis, v_debit_pricing
    from public._shift_budget_target(s.tenant_id, s.client_id, coalesce(s.segment, 'ndis'), v_code, s.service_type,
                                     s.shift_date, v_qty, s.unit_price, v_total) t;$n$, 'bill_completed_shift patch: bucket');

  v_new := pg_temp._s03_swap(v_new, $o$        (s.tenant_id, s.client_id, v_bucket, 'debit', v_total,
         'shift', _shift_id, _shift_id, v_invoice_id, 'debit:shift:' || _shift_id::text,
         format('Invoice debit (week of %s)', v_week), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;$o$, $n$        (s.tenant_id, s.client_id, v_bucket, 'debit', v_debit_amt,
         'shift', _shift_id, _shift_id, v_invoice_id, 'debit:shift:' || _shift_id::text,
         format('Invoice debit (week of %s)', v_week), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing
      returning id into v_debit_id;
      if v_debit_id is not null and v_debit_pricing is not null then
        insert into public.budget_ledger_pricing (ledger_id, tenant_id, pricing) values (v_debit_id, s.tenant_id, v_debit_pricing);
      end if;$n$, 'bill_completed_shift patch: debit');

  v_new := pg_temp._s03_swap(v_new, $o$    end;
  end if;

  -- ---- SUBCONTRACTOR REMITTANCE: per shift ----$o$, $n$    end;
    -- Outside the debit's own block, like the function's other alerts: a failing alert stops the billing instead of
    -- silently dropping the debit.
    if v_debited and v_debit_basis = 'sah_unpriced_gross' then
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'budget_debit_estimated', 'low',
        'Budget debited at the full price',
        format('%s — %s: the Support at Home subsidy could not be worked out (%s), so the budget was debited the full price of %s. Fix the price guide row (cap, service type), the contribution rate or the means-test class.',
               s.client_name, s.shift_date, coalesce(v_debit_pricing->>'problem', 'not priced'), v_total));
    end if;
  elsif v_debit_basis in ('sah_subsidy', 'sah_unpriced_gross') then
    -- A Support at Home shift with no budget provisioned for its quarter: nothing was debited; say so.
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'budget_not_provisioned', 'medium',
      'Shift billed with no Support at Home budget for its quarter',
      format('%s — %s: %s was not debited; it is debited when the quarter''s Support at Home budget is provisioned', s.client_name, s.shift_date, v_debit_amt));
  end if;

  -- ---- SUBCONTRACTOR REMITTANCE: per shift ----$n$, 'bill_completed_shift patch: alerts');

  execute v_new;
end $$;

-- ---- tg_shift_funding_commit: the roster-time commit ------------------------------------------------------
do $$
declare
  v_def text := pg_get_functiondef('public.tg_shift_funding_commit()'::regprocedure);
  v_new text := v_def;
begin
  if position('_shift_budget_target' in v_def) > 0 then
    return;  -- already patched
  end if;
  v_new := pg_temp._s03_swap(v_new, $o$      v_code := public.ndis_item_bucket_code(new.ndis_support_item_number);
      select b.id into v_bucket from public.funding_buckets b
      where b.client_id = new.client_id and b.segment = coalesce(new.segment, 'ndis')
        and coalesce(b.is_active, true)
        and (v_code is null or b.category_code = v_code)
      order by b.created_at limit 1;$o$, $n$      v_code := public.ndis_item_bucket_code(new.ndis_support_item_number);
      -- The same bucket and amount billing will debit (20261224003700), so the commit is released in full.
      select t.bucket_id, t.amount into v_bucket, v_est
        from public._shift_budget_target(new.tenant_id, new.client_id, coalesce(new.segment, 'ndis'), v_code,
                                         new.service_type, new.shift_date, v_hours, new.unit_price, v_est) t;$n$, 'tg_shift_funding_commit patch: bucket');
  -- The cancel release: what the shift still holds on each bucket (the reconciliation's true-up can have moved or
  -- resized it), not a copy of the original commit. For a shift with only its original commit this is the same row
  -- as before (same key, same amount).
  v_new := pg_temp._s03_swap(v_new, $o$      select bl.tenant_id, bl.client_id, bl.funding_bucket_id, 'commit', -bl.amount,
             'shift', new.id, new.id, 'release:shift:' || new.id::text,
             'Released — shift cancelled'
      from public.budget_ledger bl
      where bl.idempotency_key = 'commit:shift:' || new.id::text$o$, $n$      select bl.tenant_id, bl.client_id, bl.funding_bucket_id, 'commit', -sum(bl.amount),
             'shift', new.id, new.id,
             'release:shift:' || new.id::text
               || case when bl.funding_bucket_id is not distinct from
                         (select o.funding_bucket_id from public.budget_ledger o
                           where o.idempotency_key = 'commit:shift:' || new.id::text)
                       then '' else ':' || bl.funding_bucket_id::text end,
             'Released — shift cancelled'
      from public.budget_ledger bl
      where bl.entry_type = 'commit'
        and (bl.shift_id = new.id or bl.idempotency_key = 'commit:shift:' || new.id::text)
      group by bl.tenant_id, bl.client_id, bl.funding_bucket_id
      having sum(bl.amount) > 0$n$, 'tg_shift_funding_commit patch: release');
  execute v_new;
end $$;

-- ---- every Support at Home roster commit on the right bucket, at the subsidy --------------------------------
-- The roster commit 'commit:shift:<id>' is also written by the scheduling screens (an unassigned shift, which the roster
-- trigger skips) and by an accepted shift offer, each with its own bucket and the full price. For a Support at Home
-- shift this puts it where billing will debit it, at the subsidy of the rostered hours. Anything else is left as it is.
create or replace function public.tg_budget_ledger_sah_commit()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  s record; v_hours numeric; t record;
begin
  if new.entry_type is distinct from 'commit' or new.shift_id is null
     or new.idempotency_key is distinct from 'commit:shift:' || new.shift_id::text then
    return new;
  end if;
  select cs.tenant_id, cs.client_id, cs.segment, cs.service_type, cs.shift_date, cs.start_time, cs.end_time,
         cs.unit_price, cs.ndis_support_item_number
    into s from public.client_shifts cs where cs.id = new.shift_id;
  if s.client_id is null or s.client_id is distinct from new.client_id or s.tenant_id is distinct from new.tenant_id then
    return new;
  end if;
  v_hours := round((extract(epoch from (
    (s.shift_date + s.end_time + case when s.end_time < s.start_time then interval '24 hours' else interval '0' end)
    - (s.shift_date + s.start_time))) / 3600.0)::numeric, 2);
  select * into t
    from public._shift_budget_target(s.tenant_id, s.client_id, coalesce(s.segment, 'ndis'),
                                     public.ndis_item_bucket_code(s.ndis_support_item_number), s.service_type,
                                     s.shift_date, v_hours, s.unit_price, round(coalesce(v_hours, 0) * coalesce(s.unit_price, 0), 2));
  if t.basis in ('sah_subsidy', 'sah_unpriced_gross') and t.bucket_id is not null and t.amount > 0 then
    new.funding_bucket_id := t.bucket_id;
    new.amount := t.amount;
  end if;
  return new;
end $$;
revoke all on function public.tg_budget_ledger_sah_commit() from public, anon, authenticated;
drop trigger if exists trg_sah_commit_normalise on public.budget_ledger;
create trigger trg_sah_commit_normalise before insert on public.budget_ledger
  for each row execute function public.tg_budget_ledger_sah_commit();

-- ---- _shift_charge_target: the budget's own target ----------------------------------------------------------
-- The reconciliation (20260929090200) keeps a shift's net budget debit equal to its target, and bill_completed_shift
-- runs it straight after posting the debit. The target now also carries:
--   budget_target    per live line, the amount _shift_budget_target gives for the part of the line attendance supports
--                    (the subsidy for Support at Home, priced with the frozen pricing of the shift's debit when it has
--                    one; the gross otherwise). A legacy per-shift invoice has no line to price, so its total counts.
--   budget_bucket_id the Support at Home bucket for the shift's quarter and service (null for anyone else).
--   budget_estimated a Support at Home line could not be priced, so the budget follows the gross.
--   budget_pricing   the pricing a re-post is worked out with (frozen, or live when the service or date changed or
--                    there is none), for the reconciliation to freeze with the re-post.
do $$
declare
  v_def text := pg_get_functiondef('public._shift_charge_target(uuid)'::regprocedure);
  v_new text := v_def;
begin
  if position('budget_target' in v_def) > 0 then
    return;  -- already patched
  end if;
  v_new := pg_temp._s03_swap(v_new, $o$  v_invoice uuid; v_lines int := 0;$o$, $n$  v_invoice uuid; v_lines int := 0;
  sh record; bt record; v_btarget numeric := 0; v_bbucket uuid; v_pricing jsonb; v_bpricing jsonb;
  v_estimated boolean := false;$n$,
    '_shift_charge_target patch: declare');

  v_new := pg_temp._s03_swap(v_new, $o$  v_left := v_supported;
  for r in$o$, $n$  v_left := v_supported;
  -- The shift and the pricing of its debit, for the budget amount of each line (20261224003700).
  select cs.tenant_id, cs.client_id, coalesce(cs.segment, 'ndis') as segment, cs.service_type, cs.shift_date, cs.unit_price
    into sh from public.client_shifts cs where cs.id = _shift_id;
  -- the latest priced debit: the highest re-post, else the original
  select p.pricing into v_pricing
    from public.budget_ledger bl join public.budget_ledger_pricing p on p.ledger_id = bl.id
   where bl.shift_id = _shift_id and bl.entry_type = 'debit' and bl.source_type in ('shift', 'shift_rebill')
   order by case when bl.source_type = 'shift_rebill'
                 then coalesce(substring(bl.idempotency_key from ':re([0-9]+)$')::int, 0) else 0 end desc,
            bl.created_at desc, bl.id desc
   limit 1;
  select t.bucket_id, t.pricing into v_bbucket, v_bpricing
    from public._shift_budget_target(sh.tenant_id, sh.client_id, sh.segment, null, sh.service_type, sh.shift_date,
                                     1, sh.unit_price, sh.unit_price, v_pricing) t
   where t.basis <> 'gross';
  for r in$n$, '_shift_charge_target patch: shift');

  v_new := pg_temp._s03_swap(v_new, $o$      v_target := v_target + case when v_supported > 0 then coalesce(r.invoice_total, 0) else 0 end;
      continue;$o$, $n$      v_target := v_target + case when v_supported > 0 then coalesce(r.invoice_total, 0) else 0 end;
      v_btarget := v_btarget + case when v_supported > 0 then coalesce(r.invoice_total, 0) else 0 end;
      continue;$n$, '_shift_charge_target patch: legacy');

  v_new := pg_temp._s03_swap(v_new, $o$      v_target := v_target + round(v_part * r.unit_price, 2);$o$, $n$      v_target := v_target + round(v_part * r.unit_price, 2);
      select t.amount, t.basis into bt
        from public._shift_budget_target(sh.tenant_id, sh.client_id, sh.segment, null, sh.service_type, sh.shift_date,
                                         v_part, r.unit_price, round(v_part * r.unit_price, 2), v_pricing) t;
      v_btarget := v_btarget + bt.amount;
      v_estimated := v_estimated or bt.basis = 'sah_unpriced_gross';$n$, '_shift_charge_target patch: hourly');

  v_new := pg_temp._s03_swap(v_new, $o$      v_target := v_target + case when v_supported > 0 then round(r.quantity * r.unit_price, 2) else 0 end;$o$, $n$      v_target := v_target + case when v_supported > 0 then round(r.quantity * r.unit_price, 2) else 0 end;
      if v_supported > 0 then
        select t.amount, t.basis into bt
          from public._shift_budget_target(sh.tenant_id, sh.client_id, sh.segment, null, sh.service_type, sh.shift_date,
                                           r.quantity, r.unit_price, round(r.quantity * r.unit_price, 2), v_pricing) t;
        v_btarget := v_btarget + bt.amount;
        v_estimated := v_estimated or bt.basis = 'sah_unpriced_gross';
      end if;$n$, '_shift_charge_target patch: unit');

  v_new := pg_temp._s03_swap(v_new, $o$'supported_hours', v_supported, 'invoice_id', v_invoice, 'lines', v_lines);$o$, $n$'supported_hours', v_supported, 'invoice_id', v_invoice, 'lines', v_lines,
                            'budget_target', round(v_btarget, 2), 'budget_bucket_id', v_bbucket,
                            'budget_estimated', v_estimated, 'budget_pricing', v_bpricing);$n$, '_shift_charge_target patch: return');
  execute v_new;
end $$;

-- ---- _reconcile_shift_charges: the budget follows budget_target -------------------------------------------------
-- The budget part reconciles to budget_target instead of the gross target. For a Support at Home shift it also re-posts
-- when a net debit sits on a bucket other than budget_bucket_id (a debit from before this migration), the re-post goes
-- to budget_bucket_id, an estimated re-post raises budget_debit_estimated, and the shift's roster commit is trued up to
-- its debit on each bucket. Anyone else's re-post goes, as before, to the bucket the shift was last debited from.
-- The remittance part and the billed_exceeds_attendance alert are unchanged.
do $$
declare
  v_def text := pg_get_functiondef('public._reconcile_shift_charges(uuid,text,uuid)'::regprocedure);
  v_new text := v_def;
begin
  if position('budget_target' in v_def) > 0 then
    return;  -- already patched
  end if;
  v_new := pg_temp._s03_swap(v_new, $o$  v_client_name text; v_superseded boolean := false; v_rebill uuid;$o$, $n$  v_client_name text; v_superseded boolean := false; v_rebill uuid;
  v_btarget numeric; v_bbucket uuid; v_misplaced boolean := false; v_brow uuid;$n$, '_reconcile_shift_charges patch: declare');

  v_new := pg_temp._s03_swap(v_new, $o$  v_invoice := nullif(t->>'invoice_id', '')::uuid;
$o$, $n$  v_invoice := nullif(t->>'invoice_id', '')::uuid;
  -- What the budget is drawn by (20261224003700): the Support at Home subsidy on its bucket, else the gross target.
  v_btarget := coalesce((t->>'budget_target')::numeric, v_target);
  v_bbucket := nullif(t->>'budget_bucket_id', '')::uuid;
  if v_bbucket is not null then
    select exists (select 1 from public.budget_ledger bl
                    where bl.shift_id = _shift_id and bl.entry_type = 'debit'
                      and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill')
                    group by bl.funding_bucket_id
                   having sum(bl.amount) <> 0 and bl.funding_bucket_id is distinct from v_bbucket)
      into v_misplaced;
  end if;
$n$, '_reconcile_shift_charges patch: target');

  v_new := pg_temp._s03_swap(v_new, $o$  if v_budget_rows > 0 and v_budget_net <> v_target then$o$,
    $n$  if v_budget_rows > 0 and (v_budget_net <> v_btarget or v_misplaced) then$n$, '_reconcile_shift_charges patch: compare');

  v_new := pg_temp._s03_swap(v_new, $o$    if v_target > 0 then
      select bl.funding_bucket_id into v_bucket from public.budget_ledger bl
       where bl.shift_id = _shift_id and bl.entry_type = 'debit' and bl.amount > 0
         and bl.source_type in ('shift', 'shift_rebill')
       order by bl.created_at desc, bl.id desc limit 1;$o$, $n$    if v_btarget > 0 then
      v_bucket := v_bbucket;
      if v_bucket is null then
        select bl.funding_bucket_id into v_bucket from public.budget_ledger bl
         where bl.shift_id = _shift_id and bl.entry_type = 'debit' and bl.amount > 0
           and bl.source_type in ('shift', 'shift_rebill')
         order by bl.created_at desc, bl.id desc limit 1;
      end if;$n$, '_reconcile_shift_charges patch: rebill bucket');

  v_new := pg_temp._s03_swap(v_new, $o$        (s.tenant_id, s.client_id, v_bucket, 'debit', v_target, 'shift_rebill',$o$,
    $n$        (s.tenant_id, s.client_id, v_bucket, 'debit', v_btarget, 'shift_rebill',$n$, '_reconcile_shift_charges patch: rebill amount');

  v_new := pg_temp._s03_swap(v_new, $o$         format('Shift debit re-posted from approved attendance (%s)', v_reason), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;$o$, $n$         format('Shift debit re-posted from approved attendance (%s)', v_reason), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing
      returning id into v_brow;
      -- The re-post's pricing is frozen with it (20261224003700).
      if v_brow is not null and v_bbucket is not null and nullif(t->>'budget_pricing', 'null') is not null then
        insert into public.budget_ledger_pricing (ledger_id, tenant_id, pricing)
        values (v_brow, s.tenant_id, t->'budget_pricing');
      end if;$n$, '_reconcile_shift_charges patch: rebill pricing');

  v_new := pg_temp._s03_swap(v_new, $o$    v_posted := v_posted || jsonb_build_object('ledger', 'budget', 'before', v_budget_net, 'after', v_target);$o$, $n$    v_posted := v_posted || jsonb_build_object('ledger', 'budget', 'before', v_budget_net, 'after', v_btarget);
    if v_bbucket is not null and v_btarget > 0 and coalesce((t->>'budget_estimated')::boolean, false) then
      select c.name into v_client_name from public.clients c where c.id = s.client_id;
      perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
        'budget_debit_estimated', 'low', 'Budget debited at the full price',
        format('%s — %s: the Support at Home subsidy could not be worked out, so the budget was re-posted at the full price of %s',
               coalesce(v_client_name, 'Participant'), s.shift_date, v_btarget));
    end if;$n$, '_reconcile_shift_charges patch: posted');

  v_new := pg_temp._s03_swap(v_new, $o$  -- ---- subcontractor remittance ----$o$, $n$  -- ---- the roster commit follows the debit (20261224003700) ----
  -- A Support at Home shift's commit is kept equal to its debit on each bucket, so the bucket-wide netting in
  -- recompute_funding_bucket_balance releases it exactly, wherever the debit went and whatever was committed.
  if v_bbucket is not null
     and exists (select 1 from public.budget_ledger bl where bl.shift_id = _shift_id and bl.entry_type = 'commit') then
    select count(*) + 1 into v_gen from public.budget_ledger bl
     where bl.shift_id = _shift_id and bl.entry_type = 'commit' and bl.idempotency_key like 'commit:shift:%:adj%';
    for b in
      select x.funding_bucket_id, sum(x.d) - sum(x.c) as delta
        from (select bl.funding_bucket_id,
                     case when bl.entry_type = 'debit' then bl.amount else 0 end as d,
                     case when bl.entry_type = 'commit' then bl.amount else 0 end as c
                from public.budget_ledger bl
               where bl.shift_id = _shift_id
                 and (bl.entry_type = 'commit'
                      or (bl.entry_type = 'debit' and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill')))) x
       where x.funding_bucket_id is not null
       group by x.funding_bucket_id
      having sum(x.d) - sum(x.c) <> 0
    loop
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, source_id, shift_id,
         idempotency_key, description, created_by)
      values
        (s.tenant_id, s.client_id, b.funding_bucket_id, 'commit', b.delta, 'shift', _shift_id, _shift_id,
         format('commit:shift:%s:adj%s:%s', _shift_id, v_gen, b.funding_bucket_id),
         format('Roster commit follows the shift debit (%s)', v_reason), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end loop;
  end if;

  -- ---- subcontractor remittance ----$n$, '_reconcile_shift_charges patch: commit');

  v_new := pg_temp._s03_swap(v_new, $o$jsonb_build_object('reason', v_reason, 'target', v_target,$o$,
    $n$jsonb_build_object('reason', v_reason, 'target', v_target, 'budget_target', v_btarget,$n$, '_reconcile_shift_charges patch: audit');
  execute v_new;
end $$;

-- ---- debits for shifts billed before their quarter had a budget ------------------------------------------------
-- A Support at Home shift billed into a quarter with no budget was not debited and has an open budget_not_provisioned
-- alert. When that quarter is provisioned, each such shift on a live invoice line is debited now, as billing would
-- have done, and the alert is resolved. Only those shifts: a shift on a legacy per-shift invoice was debited by its
-- invoice ('debit:invoice:<id>', no shift_id) and has no such alert. A shift that fails is left with an alert and
-- does not stop the others.
create or replace function public._sah_post_missing_debits(_client_id uuid, _from date, _to date, _actor uuid default null)
returns integer
language plpgsql
volatile
set search_path to 'public', 'pg_catalog'
as $$
declare
  r record; t jsonb; p jsonb; v_n int := 0; v_id uuid;
begin
  for r in
    select cs.id, cs.tenant_id, cs.client_id, cs.service_type, cs.shift_date, cs.unit_price
      from public.client_shifts cs
     where cs.client_id = _client_id
       and cs.shift_date between _from and _to
       and coalesce(cs.segment, 'ndis') = 'aged_care'
       and exists (select 1 from public.invoice_shift_links l join public.invoices i on i.id = l.invoice_id
                    where l.shift_id = cs.id and l.released_at is null
                      and i.deleted_at is null and i.status::text <> 'cancelled')
       and exists (select 1 from public.shift_alerts a
                    where a.shift_id = cs.id and a.alert_type = 'budget_not_provisioned' and a.status = 'open')
       and not exists (select 1 from public.budget_ledger bl
                        where bl.shift_id = cs.id and bl.entry_type = 'debit'
                          and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill'))
     order by cs.shift_date, cs.id
  loop
    begin
      t := public._shift_charge_target(r.id);
      if nullif(t->>'budget_bucket_id', '') is null or coalesce((t->>'budget_target')::numeric, 0) <= 0 then
        continue;
      end if;
      v_id := null;
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, source_id, shift_id, invoice_id,
         idempotency_key, description, created_by)
      values
        (r.tenant_id, r.client_id, (t->>'budget_bucket_id')::uuid, 'debit', (t->>'budget_target')::numeric, 'shift',
         r.id, r.id, nullif(t->>'invoice_id', '')::uuid, 'debit:shift:' || r.id::text,
         'Shift debit posted when the quarter''s budget was provisioned', _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing
      returning id into v_id;
      if v_id is not null then
        if nullif(t->>'budget_pricing', 'null') is not null then
          insert into public.budget_ledger_pricing (ledger_id, tenant_id, pricing) values (v_id, r.tenant_id, t->'budget_pricing');
        end if;
        v_n := v_n + 1;
        update public.shift_alerts
           set status = 'resolved', resolved_at = now(), resolved_by = _actor, updated_at = now(),
               resolution_notes = 'Debited when the quarter''s Support at Home budget was provisioned'
         where shift_id = r.id and alert_type = 'budget_not_provisioned' and status = 'open';
        if coalesce((t->>'budget_estimated')::boolean, false) then
          perform public._raise_shift_alert(r.tenant_id, r.id, r.client_id, null,
            'budget_debit_estimated', 'low', 'Budget debited at the full price',
            format('%s: the Support at Home subsidy could not be worked out, so the budget was debited the full price of %s when the quarter was provisioned',
                   r.shift_date, t->>'budget_target'));
        end if;
        perform public._reconcile_shift_charges(r.id, 'quarter provisioned', _actor);
      end if;
    exception when others then
      perform public._raise_shift_alert(r.tenant_id, r.id, r.client_id, null,
        'budget_debit_failed', 'medium', 'Shift not debited when the quarter was provisioned',
        format('%s: %s', r.shift_date, sqlerrm));
    end;
  end loop;
  return v_n;
end $$;
comment on function public._sah_post_missing_debits(uuid, date, date, uuid) is
  'Internal. Debits the Support at Home shifts of a client billed between the dates with no budget debit (their '
  'quarter had no budget), at budget_target on budget_bucket_id. provision_sah_quarter_budget runs it.';
revoke all on function public._sah_post_missing_debits(uuid, date, date, uuid) from public, anon, authenticated;

do $$
declare
  v_def text := pg_get_functiondef('public.provision_sah_quarter_budget(uuid,integer,date)'::regprocedure);
  v_new text := v_def;
begin
  if position('_sah_post_missing_debits' in v_def) > 0 then
    return;  -- already patched
  end if;
  v_new := pg_temp._s03_swap(v_new, $o$  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'sah_quarter_provisioned',$o$, $n$  -- Shifts already billed into this quarter were not debited (it had no budget): debit them now (20261224003700).
  PERFORM public._sah_post_missing_debits(_client_id, _quarter_start, v_qend, v_uid);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'sah_quarter_provisioned',$n$, 'provision_sah_quarter_budget patch: missing debits');
  execute v_new;
end $$;

commit;
