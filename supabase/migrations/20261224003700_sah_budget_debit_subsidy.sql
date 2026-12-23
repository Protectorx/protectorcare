-- Support at Home budgets are drawn down by the government subsidy, from the bucket the service belongs to (S03).
--
-- WHAT WAS WRONG (found while building S01). Shift billing (bill_completed_shift) and the roster-time commit
-- (tg_shift_funding_commit) chose a participant's budget bucket as "the first active bucket of the segment, oldest
-- first". For a Support at Home participant both quarter buckets (sah_service and sah_care_management) are created in
-- one statement by provision_sah_quarter_budget, so which one was picked was arbitrary: a support worker's shift could
-- be charged to the care-management reserve. And the amount was the full price of the shift, although the quarterly
-- budget pays only the government subsidy: the price less the participant's contribution (Support at Home program
-- manual v4.4, ch. 9: "the government pays the remainder of the price, as a subsidy"). The budget screens showed
-- funds used up faster than they were.
--
-- WHAT THIS DOES
--   public._shift_budget_target(...) decides, for a shift, the bucket and the amount:
--   * a Support at Home participant (one with sah_* buckets) in the aged_care segment: the bucket for the quarter that
--     contains the shift date (by date, so a late-billed shift from last quarter goes to last quarter's bucket, even
--     after the new quarter was provisioned), the care-management bucket for care management and restorative care
--     management services and the services bucket for everything else; the amount is the subsidy _sah_line_quote
--     works out for the shift at its date (price capped at the Support at Home cap, less the participant's
--     contribution, nil for clinical supports). A shift it cannot price is debited at the full price, never less,
--     and raises a shift alert (budget_debit_estimated) so someone checks it; a shift whose quarter has no budget
--     provisioned is not debited and raises budget_not_provisioned.
--   * anyone else (NDIS, legacy aged care without Support at Home buckets): unchanged, except that ties are broken by
--     id so the choice is no longer arbitrary.
--   bill_completed_shift (debit) and tg_shift_funding_commit (commit) both use it, so a shift's commit and its debit
--   are the same amount on the same bucket and the commit is released in full when the shift is billed
--   (recompute_funding_bucket_balance nets commits against debits per bucket).
--   Both functions are patched in place (each anchor must be found), so their last definitions stay the source.
--
-- NOT CHANGED: ledger entries already written. Past Support at Home debits and commits stay as they were; the
-- monthly statements (S01) compute funding from the claim lines' subsidies and are not affected.

begin;

-- Patch helper (this session only): replaces _old with _new in _src, and raises unless _old occurs exactly once.
create or replace function pg_temp._s03_swap(_src text, _old text, _new text, _what text)
returns text language plpgsql immutable as $$
declare n int := (length(_src) - length(replace(_src, _old, ''))) / greatest(length(_old), 1);
begin
  if n <> 1 then
    raise exception '% anchor: expected exactly 1 match, found %', _what, n;
  end if;
  return replace(_src, _old, _new);
end $$;

create or replace function public._shift_budget_target(
  _tenant_id uuid, _client_id uuid, _segment text, _bucket_code text, _service text, _date date,
  _quantity numeric, _unit_price numeric, _gross numeric)
returns table (bucket_id uuid, amount numeric, basis text)
language plpgsql
stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  q record;
  v_cm boolean;
begin
  if coalesce(_segment, 'ndis') = 'aged_care'
     and exists (select 1 from public.funding_buckets b
                  where b.client_id = _client_id and b.tenant_id = _tenant_id
                    and b.category_code in ('sah_service', 'sah_care_management')) then
    select * into q from public._sah_line_quote(_tenant_id, _client_id, _service, _date, _quantity, _unit_price);
    v_cm := coalesce(q.service_type, '') in ('care_management', 'restorative_care_management');
    select b.id into bucket_id
      from public.funding_buckets b
     where b.client_id = _client_id and b.tenant_id = _tenant_id
       and b.category_code = case when v_cm then 'sah_care_management' else 'sah_service' end
       and b.effective_from <= _date
       and (b.effective_until is null or b.effective_until >= _date)
     order by b.effective_from desc, b.created_at, b.id
     limit 1;
    if q.subsidy_amount is not null then
      amount := q.subsidy_amount;
      basis := 'sah_subsidy';
    else
      amount := _gross;
      basis := 'sah_unpriced_gross';
    end if;
  else
    select b.id into bucket_id
      from public.funding_buckets b
     where b.client_id = _client_id and b.segment = coalesce(_segment, 'ndis')
       and coalesce(b.is_active, true)
       and (_bucket_code is null or b.category_code = _bucket_code)
     order by b.created_at, b.id
     limit 1;
    amount := _gross;
    basis := 'gross';
  end if;
  return next;
end;
$$;
comment on function public._shift_budget_target(uuid, uuid, text, text, text, date, numeric, numeric, numeric) is
  'Internal. The budget bucket and amount a shift draws: for a Support at Home participant the quarter bucket that '
  'contains the shift date (care management or services) and the government subsidy (_sah_line_quote: price less '
  'contribution; the full price when it cannot be priced, basis sah_unpriced_gross); otherwise the first active '
  'bucket of the segment (matching the NDIS item''s category) and the full price.';
revoke all on function public._shift_budget_target(uuid, uuid, text, text, text, date, numeric, numeric, numeric) from public, anon, authenticated;

-- ---- bill_completed_shift: the debit ----------------------------------------------------------------
do $$
declare
  v_def text := pg_get_functiondef('public.bill_completed_shift(uuid,uuid)'::regprocedure);
  v_new text := v_def;
begin
  if position('_shift_budget_target' in v_def) > 0 then
    return;  -- already patched
  end if;
  v_new := pg_temp._s03_swap(v_new, '  v_debited boolean := false;', '  v_debited boolean := false;
  v_debit_amt numeric;
  v_debit_basis text;', 'bill_completed_shift patch: declare');

  v_new := pg_temp._s03_swap(v_new, '  v_code := public.ndis_item_bucket_code(v_item);
  select b.id into v_bucket from public.funding_buckets b
  where b.client_id = s.client_id and b.segment = coalesce(s.segment, ''ndis'')
    and coalesce(b.is_active, true)
    and (v_code is null or b.category_code = v_code)
  order by b.created_at limit 1;', '  v_code := public.ndis_item_bucket_code(v_item);
  -- The bucket and amount the shift draws (20261224003700): for Support at Home, the quarter bucket by date and the
  -- government subsidy; otherwise as before.
  select t.bucket_id, t.amount, t.basis into v_bucket, v_debit_amt, v_debit_basis
    from public._shift_budget_target(s.tenant_id, s.client_id, coalesce(s.segment, ''ndis''), v_code, s.service_type,
                                     s.shift_date, v_qty, s.unit_price, v_total) t;', 'bill_completed_shift patch: bucket');

  v_new := pg_temp._s03_swap(v_new, '        (s.tenant_id, s.client_id, v_bucket, ''debit'', v_total,', '        (s.tenant_id, s.client_id, v_bucket, ''debit'', v_debit_amt,', 'bill_completed_shift patch: amount');

  v_new := pg_temp._s03_swap(v_new, '      v_debited := true;
    exception when others then', '      v_debited := true;
      if v_debit_basis = ''sah_unpriced_gross'' then
        perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
          ''budget_debit_estimated'', ''low'',
          ''Budget debited at the full price'',
          format(''%s — %s: the Support at Home subsidy could not be worked out (no cap, rate or means-test class for the service on that date), so the budget was debited the full price of %s'',
                 s.client_name, s.shift_date, v_total));
      end if;
    exception when others then', 'bill_completed_shift patch: alert');

  v_new := pg_temp._s03_swap(v_new, '    end;
  end if;

  -- ---- SUBCONTRACTOR REMITTANCE: per shift ----', '    end;
  elsif v_debit_basis in (''sah_subsidy'', ''sah_unpriced_gross'') then
    -- A Support at Home shift with no budget provisioned for its quarter: nothing was debited; say so.
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      ''budget_not_provisioned'', ''medium'',
      ''Shift billed with no Support at Home budget for its quarter'',
      format(''%s — %s: provision the quarter''''s Support at Home budget; %s was not debited'', s.client_name, s.shift_date, v_debit_amt));
  end if;

  -- ---- SUBCONTRACTOR REMITTANCE: per shift ----', 'bill_completed_shift patch: no-budget');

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
  v_new := pg_temp._s03_swap(v_new, '      v_code := public.ndis_item_bucket_code(new.ndis_support_item_number);
      select b.id into v_bucket from public.funding_buckets b
      where b.client_id = new.client_id and b.segment = coalesce(new.segment, ''ndis'')
        and coalesce(b.is_active, true)
        and (v_code is null or b.category_code = v_code)
      order by b.created_at limit 1;', '      v_code := public.ndis_item_bucket_code(new.ndis_support_item_number);
      -- The same bucket and amount billing will debit (20261224003700), so the commit is released in full.
      select t.bucket_id, t.amount into v_bucket, v_est
        from public._shift_budget_target(new.tenant_id, new.client_id, coalesce(new.segment, ''ndis''), v_code,
                                         new.service_type, new.shift_date, v_hours, new.unit_price, v_est) t;', 'tg_shift_funding_commit patch: bucket');
  execute v_new;
end $$;

-- ---- _shift_charge_target: the budget's own target ----------------------------------------------------------
-- The reconciliation (20260929090200) keeps a shift's net budget debit equal to its target, and bill_completed_shift
-- runs it straight after posting the debit. Its target was the billed line total, so it reversed the subsidy debit and
-- re-posted the full price. The target now also carries budget_target: per live line, the amount _shift_budget_target
-- gives for the part of the line attendance supports (the subsidy for Support at Home, the gross otherwise), and
-- budget_bucket_id: the Support at Home bucket for the shift's quarter and service (null for anyone else). The
-- remittance still follows the gross target.
do $$
declare
  v_def text := pg_get_functiondef('public._shift_charge_target(uuid)'::regprocedure);
  v_new text := v_def;
begin
  if position('budget_target' in v_def) > 0 then
    return;  -- already patched
  end if;
  v_new := pg_temp._s03_swap(v_new, '  v_invoice uuid; v_lines int := 0;', '  v_invoice uuid; v_lines int := 0;
  sh record; v_btarget numeric := 0; v_bbucket uuid;', '_shift_charge_target patch: declare');

  v_new := pg_temp._s03_swap(v_new, '  v_left := v_supported;
  for r in', '  v_left := v_supported;
  -- The shift, for the budget amount of each line (20261224003700).
  select cs.tenant_id, cs.client_id, coalesce(cs.segment, ''ndis'') as segment, cs.service_type, cs.shift_date
    into sh from public.client_shifts cs where cs.id = _shift_id;
  select t.bucket_id into v_bbucket
    from public._shift_budget_target(sh.tenant_id, sh.client_id, sh.segment, null, sh.service_type, sh.shift_date,
                                     0, null, 0) t
   where t.basis <> ''gross'';
  for r in', '_shift_charge_target patch: shift');

  v_new := pg_temp._s03_swap(v_new, '      v_target := v_target + case when v_supported > 0 then coalesce(r.invoice_total, 0) else 0 end;
      continue;', '      v_target := v_target + case when v_supported > 0 then coalesce(r.invoice_total, 0) else 0 end;
      v_btarget := v_btarget + case when v_supported > 0 then coalesce(r.invoice_total, 0) else 0 end;
      continue;', '_shift_charge_target patch: legacy');

  v_new := pg_temp._s03_swap(v_new, '      v_target := v_target + round(v_part * r.unit_price, 2);', '      v_target := v_target + round(v_part * r.unit_price, 2);
      v_btarget := v_btarget + (select t.amount
        from public._shift_budget_target(sh.tenant_id, sh.client_id, sh.segment, null, sh.service_type, sh.shift_date,
                                         v_part, r.unit_price, round(v_part * r.unit_price, 2)) t);', '_shift_charge_target patch: hourly');

  v_new := pg_temp._s03_swap(v_new, '      v_target := v_target + case when v_supported > 0 then round(r.quantity * r.unit_price, 2) else 0 end;', '      v_target := v_target + case when v_supported > 0 then round(r.quantity * r.unit_price, 2) else 0 end;
      if v_supported > 0 then
        v_btarget := v_btarget + (select t.amount
          from public._shift_budget_target(sh.tenant_id, sh.client_id, sh.segment, null, sh.service_type, sh.shift_date,
                                           r.quantity, r.unit_price, round(r.quantity * r.unit_price, 2)) t);
      end if;', '_shift_charge_target patch: unit');

  v_new := pg_temp._s03_swap(v_new, '''supported_hours'', v_supported, ''invoice_id'', v_invoice, ''lines'', v_lines);', '''supported_hours'', v_supported, ''invoice_id'', v_invoice, ''lines'', v_lines,
                            ''budget_target'', round(v_btarget, 2), ''budget_bucket_id'', v_bbucket);', '_shift_charge_target patch: return');
  execute v_new;
end $$;

-- ---- _reconcile_shift_charges: the budget follows budget_target -------------------------------------------------
-- The budget part reconciles to budget_target instead of the gross target, and a Support at Home re-post goes to
-- budget_bucket_id (the bucket for the shift's quarter and service); anyone else's re-post goes, as before, to the
-- bucket the shift was last debited from. The remittance part and the billed_exceeds_attendance alert are unchanged.
do $$
declare
  v_def text := pg_get_functiondef('public._reconcile_shift_charges(uuid,text,uuid)'::regprocedure);
  v_new text := v_def;
begin
  if position('budget_target' in v_def) > 0 then
    return;  -- already patched
  end if;
  v_new := pg_temp._s03_swap(v_new, '  v_client_name text; v_superseded boolean := false; v_rebill uuid;', '  v_client_name text; v_superseded boolean := false; v_rebill uuid;
  v_btarget numeric;', '_reconcile_shift_charges patch: declare');

  v_new := pg_temp._s03_swap(v_new, '  v_invoice := nullif(t->>''invoice_id'', '''')::uuid;
', '  v_invoice := nullif(t->>''invoice_id'', '''')::uuid;
  -- What the budget is drawn by (20261224003700): the Support at Home subsidy, else the gross target.
  v_btarget := coalesce((t->>''budget_target'')::numeric, v_target);
', '_reconcile_shift_charges patch: target');

  v_new := pg_temp._s03_swap(v_new, '  if v_budget_rows > 0 and v_budget_net <> v_target then', '  if v_budget_rows > 0 and v_budget_net <> v_btarget then', '_reconcile_shift_charges patch: compare');

  v_new := pg_temp._s03_swap(v_new, '    if v_target > 0 then
      select bl.funding_bucket_id into v_bucket from public.budget_ledger bl
       where bl.shift_id = _shift_id and bl.entry_type = ''debit'' and bl.amount > 0
         and bl.source_type in (''shift'', ''shift_rebill'')
       order by bl.created_at desc, bl.id desc limit 1;', '    if v_btarget > 0 then
      v_bucket := nullif(t->>''budget_bucket_id'', '''')::uuid;
      if v_bucket is null then
        select bl.funding_bucket_id into v_bucket from public.budget_ledger bl
         where bl.shift_id = _shift_id and bl.entry_type = ''debit'' and bl.amount > 0
           and bl.source_type in (''shift'', ''shift_rebill'')
         order by bl.created_at desc, bl.id desc limit 1;
      end if;', '_reconcile_shift_charges patch: rebill bucket');

  v_new := pg_temp._s03_swap(v_new, '        (s.tenant_id, s.client_id, v_bucket, ''debit'', v_target, ''shift_rebill'',', '        (s.tenant_id, s.client_id, v_bucket, ''debit'', v_btarget, ''shift_rebill'',', '_reconcile_shift_charges patch: rebill amount');

  v_new := pg_temp._s03_swap(v_new, '''ledger'', ''budget'', ''before'', v_budget_net, ''after'', v_target)', '''ledger'', ''budget'', ''before'', v_budget_net, ''after'', v_btarget)', '_reconcile_shift_charges patch: posted');

  v_new := pg_temp._s03_swap(v_new, 'jsonb_build_object(''reason'', v_reason, ''target'', v_target,', 'jsonb_build_object(''reason'', v_reason, ''target'', v_target, ''budget_target'', v_btarget,', '_reconcile_shift_charges patch: audit');
  execute v_new;
end $$;

commit;
