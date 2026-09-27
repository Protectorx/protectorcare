-- Budget debits and subcontractor remittances follow APPROVED SHIFT ATTENDANCE (owner decision B).
--
-- Before: bill_completed_shift wrote one budget debit ('debit:shift:<id>') and one provider remittance
-- per shift at billing time, and nothing ever corrected them. Editing or removing a billed line,
-- deleting or cancelling the invoice, correcting a price, or changing the approved attendance left the
-- participant's budget and the subcontractor's remittance at the original amount. A re-bill after a
-- delete kept the old amount too, because of the idempotency key.
--
-- After: for every shift, the NET budget debit and the NET remittance always equal the shift's TARGET:
--   target = what the shift's live billed line(s) charge, capped at what approved attendance supports.
--     * live line: on an invoice that is not deleted or cancelled, through an unreleased
--       invoice_shift_links row. No live line -> target 0.
--     * approved attendance hours (the same rule the pay engine uses): closed attendance records of the
--       shift. Records WITHOUT a manager-approved overrun count together up to the roster (over roster +
--       0.5h -> the rostered hours). Records with an approved overrun count in full. With no attendance at
--       all, the rostered span is used (the same fallback billing uses). A cancelled shift supports 0.
--     * hourly lines (unit H) are capped at the supported hours x the line rate. Other units are supported
--       in full when the shift has any supported hours.
--   When the net differs from the target, the ledger gets APPEND-ONLY entries:
--     * budget_ledger: a reversal of the current net (negative 'debit', source_type 'shift_reversal') and,
--       when the target is above 0, a fresh debit of the target (source_type 'shift_rebill'). The
--       recompute trigger already sums 'debit' rows, so funding_buckets.spent follows. Earlier rows are
--       never edited.
--     * provider_remittances: a 'reversal' row (negative gross/fee/remittance: an amount to claw back if
--       the original was already paid, or to net off if it was not) and, when the target is above 0, a
--       'rebill' row at the original fee percentage.
--   Idempotency keys are 'debit:shift:<id>:rev<n>:<bucket>' / 'debit:shift:<id>:re<n>' and
--   'remit:shift:<id>:rev<n>' / 'remit:shift:<id>:re<n>', where n is one more than the adjustment rows
--   already posted for the shift. Because the delta is computed from the current
--   net, a second run posts nothing. A per-shift advisory lock serialises concurrent runs.
--   Nothing is created for a shift that never had a debit or remittance. bill_completed_shift still
--   creates the originals, and only then does reconciliation keep them right.
--   When the billed amount is above what attendance supports, a 'billed_exceeds_attendance' shift alert
--   is raised: the invoice itself must be corrected (dispute / correct / re-issue).
--
-- Triggers run the reconciliation when: a shift's invoice link is added, released or removed; a shift
-- line's quantity or rate changes; an invoice is cancelled, un-cancelled, deleted or restored; the
-- shift's attendance is added, changed or removed (hours, times, overrun approval, shift link); or the
-- shift is cancelled or re-timed.

-- ─────────────────────────────── 0. patch helper (this session only) ───────────────────────────────
create or replace function pg_temp._sc_patch(_sig text, _old text, _new text)
returns void language plpgsql as $$
declare d text; pat text; n int;
begin
  d := pg_get_functiondef(_sig::regprocedure);
  pat := regexp_replace(btrim(_old), '([.^$*+?()\[\]{}|\\])', '\\\1', 'g');
  pat := regexp_replace(pat, '\s+', '\\s+', 'g');
  select count(*) into n from regexp_matches(d, pat, 'g');
  if n <> 1 then
    raise exception 'shift charge reconciliation: patch of % expected exactly 1 match, found %', _sig, n;
  end if;
  execute regexp_replace(d, pat, replace(btrim(_new), '\', '\\'));
end $$;

-- ─────────────────────────────── 1. remittance ledger rows ───────────────────────────────
alter table public.provider_remittances
  add column if not exists entry_kind text not null default 'original',
  add column if not exists adjustment_reason text,
  add column if not exists idempotency_key text;
comment on column public.provider_remittances.entry_kind is
  'original = created at billing; reversal = negative row that reverses the shift''s net remittance; rebill = the re-computed remittance after a reversal. The net per shift is the sum of its rows.';

alter table public.provider_remittances drop constraint if exists provider_remittances_entry_kind_chk;
alter table public.provider_remittances add constraint provider_remittances_entry_kind_chk
  check (entry_kind in ('original', 'reversal', 'rebill'));
alter table public.provider_remittances drop constraint if exists provider_remittances_gross_amount_check;
alter table public.provider_remittances drop constraint if exists provider_remittances_platform_fee_amount_check;
alter table public.provider_remittances drop constraint if exists provider_remittances_remittance_amount_check;
alter table public.provider_remittances drop constraint if exists provider_remittances_amount_sign_chk;
alter table public.provider_remittances add constraint provider_remittances_amount_sign_chk check (
  case when entry_kind = 'reversal'
       then gross_amount <= 0 and platform_fee_amount <= 0 and remittance_amount <= 0
       else gross_amount >= 0 and platform_fee_amount >= 0 and remittance_amount >= 0 end);

-- One ORIGINAL remittance per shift (was: one row per shift). Adjustments are keyed.
drop index if exists public.provider_remittances_shift_uidx;
create unique index provider_remittances_shift_uidx
  on public.provider_remittances (shift_id) where shift_id is not null and entry_kind = 'original';
create unique index if not exists provider_remittances_idempotency_uidx
  on public.provider_remittances (idempotency_key) where idempotency_key is not null;

-- ─────────────────────────────── 2. what approved attendance supports ───────────────────────────────
create or replace function public._shift_supported_hours(_shift_id uuid)
returns numeric
language plpgsql stable security definer
set search_path = public, pg_catalog
as $$
declare
  v_status text; v_n int; v_unapproved numeric; v_approved numeric; v_rostered numeric;
begin
  select cs.status::text into v_status from public.client_shifts cs where cs.id = _shift_id;
  if v_status is null or v_status = 'cancelled' then return 0; end if;
  select b.rostered_hours into v_rostered from public._shift_bounds(_shift_id) b;

  select count(*),
         sum(h) filter (where not approved),
         sum(h) filter (where approved)
    into v_n, v_unapproved, v_approved
    from (select case when a.worked_hours > 0 then a.worked_hours
                      else round((extract(epoch from (a.check_out - a.check_in)) / 3600.0)::numeric, 2) end as h,
                 a.overrun_approved_at is not null as approved
            from public.client_attendance a
           where a.shift_id = _shift_id
             and (a.worked_hours > 0 or a.check_out is not null)) x;

  if coalesce(v_n, 0) = 0 then
    return greatest(coalesce(v_rostered, 0), 0);
  end if;
  if coalesce(v_rostered, 0) > 0 and coalesce(v_unapproved, 0) > v_rostered + 0.5 then
    v_unapproved := v_rostered;
  end if;
  return greatest(coalesce(v_unapproved, 0) + coalesce(v_approved, 0), 0);
end $$;
revoke all on function public._shift_supported_hours(uuid) from public, anon, authenticated;
grant execute on function public._shift_supported_hours(uuid) to service_role;
comment on function public._shift_supported_hours(uuid) is
  'Approved attendance hours for a shift (pay-engine rule: unapproved records capped together at the roster, approved overruns in full; roster span when no attendance; 0 when cancelled).';

create or replace function public._shift_charge_target(_shift_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_catalog
as $$
declare
  r record; v_supported numeric; v_left numeric; v_billed numeric := 0; v_target numeric := 0; v_part numeric;
  v_invoice uuid; v_lines int := 0;
begin
  v_supported := public._shift_supported_hours(_shift_id);
  v_left := v_supported;
  for r in
    select i.id as invoice_id, li.id as line_id, li.quantity, li.unit_price, li.unit, i.total as invoice_total
      from public.invoice_shift_links l
      join public.invoices i on i.id = l.invoice_id
      left join public.invoice_line_items li on li.id = l.line_item_id
     where l.shift_id = _shift_id and l.released_at is null
       and i.deleted_at is null and i.status::text <> 'cancelled'
     order by l.created_at
  loop
    v_invoice := r.invoice_id;
    v_lines := v_lines + 1;
    if r.line_id is null then
      -- legacy per-shift invoice (one invoice = one shift): its total is the billed amount
      v_billed := v_billed + coalesce(r.invoice_total, 0);
      v_target := v_target + case when v_supported > 0 then coalesce(r.invoice_total, 0) else 0 end;
      continue;
    end if;
    v_billed := v_billed + round(r.quantity * r.unit_price, 2);
    if coalesce(r.unit, 'H') in ('H', 'Hour') then
      v_part := least(r.quantity, greatest(v_left, 0));
      v_left := v_left - v_part;
      v_target := v_target + round(v_part * r.unit_price, 2);
    else
      v_target := v_target + case when v_supported > 0 then round(r.quantity * r.unit_price, 2) else 0 end;
    end if;
  end loop;
  return jsonb_build_object('target', round(v_target, 2), 'billed', round(v_billed, 2),
                            'supported_hours', v_supported, 'invoice_id', v_invoice, 'lines', v_lines);
end $$;
revoke all on function public._shift_charge_target(uuid) from public, anon, authenticated;
grant execute on function public._shift_charge_target(uuid) to service_role;

-- ─────────────────────────────── 3. the reconciliation ───────────────────────────────
create or replace function public._reconcile_shift_charges(_shift_id uuid, _reason text default null, _actor uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  s record; t jsonb; v_target numeric; v_invoice uuid;
  v_budget_net numeric; v_budget_rows int; v_bucket uuid; v_gen int; b record;
  v_rem_net_gross numeric; v_rem_net_fee numeric; v_rem_net numeric; v_rem_rows int; v_rem_last record;
  v_fee numeric; v_posted jsonb := '[]'::jsonb; v_reason text := coalesce(nullif(btrim(_reason), ''), 'reconciled');
  v_client_name text;
begin
  if _shift_id is null then return null; end if;
  -- Cheap exit: nothing was ever charged for this shift.
  if not exists (select 1 from public.budget_ledger bl where bl.shift_id = _shift_id and bl.entry_type = 'debit'
                   and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill'))
     and not exists (select 1 from public.provider_remittances pr where pr.shift_id = _shift_id) then
    return jsonb_build_object('shift_id', _shift_id, 'changed', false, 'reason', 'nothing_charged');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('shift_charges:' || _shift_id::text, 0));
  select cs.id, cs.tenant_id, cs.client_id, cs.employee_id, cs.shift_date into s from public.client_shifts cs where cs.id = _shift_id;
  if s.id is null then return null; end if;

  t := public._shift_charge_target(_shift_id);
  v_target := (t->>'target')::numeric;
  v_invoice := nullif(t->>'invoice_id', '')::uuid;

  -- ---- budget ledger ----
  select coalesce(sum(bl.amount), 0), count(*) into v_budget_net, v_budget_rows
    from public.budget_ledger bl
   where bl.shift_id = _shift_id and bl.entry_type = 'debit' and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill');
  if v_budget_rows > 0 and v_budget_net <> v_target then
    -- generation: one more than every adjustment row so far, so each posting gets fresh keys
    select count(*) + 1 into v_gen from public.budget_ledger bl
     where bl.shift_id = _shift_id and bl.source_type in ('shift_reversal', 'shift_rebill');
    -- reverse the net, per bucket it was charged to
    for b in
      select bl.funding_bucket_id, bl.client_id, sum(bl.amount) as net
        from public.budget_ledger bl
       where bl.shift_id = _shift_id and bl.entry_type = 'debit' and bl.source_type in ('shift', 'shift_reversal', 'shift_rebill')
       group by bl.funding_bucket_id, bl.client_id
      having sum(bl.amount) <> 0
    loop
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, source_id, shift_id, invoice_id,
         idempotency_key, description, created_by)
      values
        (s.tenant_id, b.client_id, b.funding_bucket_id, 'debit', -b.net, 'shift_reversal', _shift_id, _shift_id, v_invoice,
         format('debit:shift:%s:rev%s:%s', _shift_id, v_gen, coalesce(b.funding_bucket_id::text, 'none')),
         format('Reversal of shift debit (%s)', v_reason), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end loop;
    if v_target > 0 then
      select bl.funding_bucket_id into v_bucket from public.budget_ledger bl
       where bl.shift_id = _shift_id and bl.entry_type = 'debit' and bl.amount > 0
         and bl.source_type in ('shift', 'shift_rebill')
       order by bl.created_at desc, bl.id desc limit 1;
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, source_id, shift_id, invoice_id,
         idempotency_key, description, created_by)
      values
        (s.tenant_id, s.client_id, v_bucket, 'debit', v_target, 'shift_rebill', _shift_id, _shift_id, v_invoice,
         format('debit:shift:%s:re%s', _shift_id, v_gen),
         format('Shift debit re-posted from approved attendance (%s)', v_reason), _actor)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
    v_posted := v_posted || jsonb_build_object('ledger', 'budget', 'before', v_budget_net, 'after', v_target);
  end if;

  -- ---- subcontractor remittance ----
  select coalesce(sum(pr.gross_amount), 0), coalesce(sum(pr.platform_fee_amount), 0), coalesce(sum(pr.remittance_amount), 0), count(*)
    into v_rem_net_gross, v_rem_net_fee, v_rem_net, v_rem_rows
    from public.provider_remittances pr where pr.shift_id = _shift_id;
  if v_rem_rows > 0 and v_rem_net_gross <> v_target then
    select pr.* into v_rem_last from public.provider_remittances pr
     where pr.shift_id = _shift_id and pr.entry_kind in ('original', 'rebill')
     order by pr.created_at desc, pr.id desc limit 1;
    select count(*) + 1 into v_gen from public.provider_remittances pr
     where pr.shift_id = _shift_id and pr.entry_kind in ('reversal', 'rebill');
    if v_rem_net_gross <> 0 or v_rem_net_fee <> 0 or v_rem_net <> 0 then
      insert into public.provider_remittances
        (tenant_id, provider_id, client_id, shift_id, invoice_id, gross_amount, platform_fee_pct, platform_fee_amount,
         remittance_amount, fee_tier, status, created_by, entry_kind, adjustment_reason, idempotency_key)
      values
        (v_rem_last.tenant_id, v_rem_last.provider_id, v_rem_last.client_id, _shift_id, v_invoice,
         -v_rem_net_gross, v_rem_last.platform_fee_pct, -v_rem_net_fee, -v_rem_net, v_rem_last.fee_tier,
         'pending', _actor, 'reversal', v_reason, format('remit:shift:%s:rev%s', _shift_id, v_gen))
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
    if v_target > 0 then
      v_fee := round(v_target * coalesce(v_rem_last.platform_fee_pct, 0) / 100.0, 2);
      insert into public.provider_remittances
        (tenant_id, provider_id, client_id, shift_id, invoice_id, gross_amount, platform_fee_pct, platform_fee_amount,
         remittance_amount, fee_tier, status, created_by, entry_kind, adjustment_reason, idempotency_key)
      values
        (v_rem_last.tenant_id, v_rem_last.provider_id, v_rem_last.client_id, _shift_id, v_invoice,
         v_target, v_rem_last.platform_fee_pct, v_fee, round(v_target - v_fee, 2), v_rem_last.fee_tier,
         'pending', _actor, 'rebill', v_reason, format('remit:shift:%s:re%s', _shift_id, v_gen))
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
    v_posted := v_posted || jsonb_build_object('ledger', 'remittance', 'before', v_rem_net_gross, 'after', v_target);
  end if;

  if (t->>'billed')::numeric > v_target then
    select c.name into v_client_name from public.clients c where c.id = s.client_id;
    perform public._raise_shift_alert(s.tenant_id, _shift_id, s.client_id, s.employee_id,
      'billed_exceeds_attendance', 'medium', 'Billed more than approved attendance supports',
      format('%s — %s: invoiced %s, approved attendance supports %s (%s h). The budget and remittance follow attendance; correct the invoice (dispute, revert to draft, correct, re-issue).',
             coalesce(v_client_name, 'Participant'), s.shift_date, t->>'billed', v_target, t->>'supported_hours'));
  end if;

  if jsonb_array_length(v_posted) > 0 then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (s.tenant_id, _actor, 'shift_charges_reconciled', 'client_shift', _shift_id,
            jsonb_build_object('reason', v_reason, 'target', v_target, 'billed', t->'billed',
                               'supported_hours', t->'supported_hours', 'invoice_id', v_invoice, 'posted', v_posted));
  end if;
  return jsonb_build_object('shift_id', _shift_id, 'changed', jsonb_array_length(v_posted) > 0, 'target', v_target,
                            'billed', t->'billed', 'supported_hours', t->'supported_hours', 'posted', v_posted);
end $$;
revoke all on function public._reconcile_shift_charges(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public._reconcile_shift_charges(uuid, text, uuid) to service_role;

-- ─────────────────────────────── 4. triggers ───────────────────────────────
create or replace function public.tg_shift_links_reconcile()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  if tg_op = 'DELETE' then
    perform public._reconcile_shift_charges(old.shift_id, 'invoice line removed', auth.uid());
  elsif tg_op = 'INSERT' then
    perform public._reconcile_shift_charges(new.shift_id, 'shift billed', auth.uid());
  elsif new.released_at is distinct from old.released_at then
    perform public._reconcile_shift_charges(new.shift_id,
      coalesce('invoice link ' || case when new.released_at is null then 'restored' else coalesce(new.released_reason, 'released') end,
               'invoice link changed'), auth.uid());
  end if;
  return null;
end $$;
revoke all on function public.tg_shift_links_reconcile() from public, anon, authenticated;
drop trigger if exists invoice_shift_links_reconcile on public.invoice_shift_links;
create trigger invoice_shift_links_reconcile after insert or update of released_at or delete on public.invoice_shift_links
  for each row execute function public.tg_shift_links_reconcile();

create or replace function public.tg_invoice_lines_reconcile()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  if new.shift_id is not null
     and (new.quantity is distinct from old.quantity or new.unit_price is distinct from old.unit_price
          or new.unit is distinct from old.unit) then
    perform public._reconcile_shift_charges(new.shift_id, 'invoice line corrected', auth.uid());
  end if;
  return null;
end $$;
revoke all on function public.tg_invoice_lines_reconcile() from public, anon, authenticated;
drop trigger if exists invoice_lines_reconcile on public.invoice_line_items;
create trigger invoice_lines_reconcile after update of quantity, unit_price, unit on public.invoice_line_items
  for each row execute function public.tg_invoice_lines_reconcile();

create or replace function public.tg_invoices_reconcile_shifts()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare r record; v_reason text;
begin
  if (old.status::text = 'cancelled') is distinct from (new.status::text = 'cancelled') then
    v_reason := case when new.status::text = 'cancelled' then 'invoice cancelled' else 'invoice un-cancelled' end;
  elsif (old.deleted_at is null) is distinct from (new.deleted_at is null) then
    v_reason := case when new.deleted_at is not null then 'invoice deleted' else 'invoice restored' end;
  else
    return null;
  end if;
  for r in select distinct l.shift_id from public.invoice_shift_links l where l.invoice_id = new.id loop
    perform public._reconcile_shift_charges(r.shift_id, v_reason, auth.uid());
  end loop;
  return null;
end $$;
revoke all on function public.tg_invoices_reconcile_shifts() from public, anon, authenticated;
drop trigger if exists invoices_reconcile_shifts on public.invoices;
create trigger invoices_reconcile_shifts after update of status, deleted_at on public.invoices
  for each row execute function public.tg_invoices_reconcile_shifts();

create or replace function public.tg_attendance_reconcile()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  if tg_op = 'UPDATE'
     and new.worked_hours is not distinct from old.worked_hours and new.check_in is not distinct from old.check_in
     and new.check_out is not distinct from old.check_out and new.overrun_approved_at is not distinct from old.overrun_approved_at
     and new.shift_id is not distinct from old.shift_id then
    return null;
  end if;
  if tg_op in ('UPDATE', 'DELETE') and old.shift_id is not null then
    perform public._reconcile_shift_charges(old.shift_id, 'attendance changed', auth.uid());
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.shift_id is not null
     and (tg_op = 'INSERT' or new.shift_id is distinct from old.shift_id) then
    perform public._reconcile_shift_charges(new.shift_id, 'attendance changed', auth.uid());
  end if;
  return null;
end $$;
revoke all on function public.tg_attendance_reconcile() from public, anon, authenticated;
drop trigger if exists client_attendance_reconcile on public.client_attendance;
create trigger client_attendance_reconcile after insert or update or delete on public.client_attendance
  for each row execute function public.tg_attendance_reconcile();

create or replace function public.tg_shift_reconcile()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
begin
  if new.status is distinct from old.status or new.start_time is distinct from old.start_time
     or new.end_time is distinct from old.end_time or new.shift_date is distinct from old.shift_date then
    perform public._reconcile_shift_charges(new.id,
      case when new.status::text = 'cancelled' and old.status::text is distinct from 'cancelled' then 'shift cancelled'
           else 'shift changed' end, auth.uid());
  end if;
  return null;
end $$;
revoke all on function public.tg_shift_reconcile() from public, anon, authenticated;
drop trigger if exists client_shifts_reconcile_charges on public.client_shifts;
create trigger client_shifts_reconcile_charges after update of status, start_time, end_time, shift_date on public.client_shifts
  for each row execute function public.tg_shift_reconcile();

-- ─────────────────────────────── 5. billing ends with a reconciliation ───────────────────────────────
-- On a first bill this does nothing (the original debit/remittance equal the target). On a re-bill after
-- a delete, the link trigger has already re-posted the charges; bill_completed_shift's own inserts then
-- hit their idempotency key / original-row index and add nothing.
select pg_temp._sc_patch('public.bill_completed_shift(uuid, uuid)',
  $o$update public.client_shifts set is_locked = true, locked_at = now() where id = _shift_id;$o$,
  $n$perform public._reconcile_shift_charges(_shift_id, 'shift billed', _actor);

  update public.client_shifts set is_locked = true, locked_at = now() where id = _shift_id;$n$);

-- The billing remittance insert must only look for the ORIGINAL row now (adjustment rows exist too).
select pg_temp._sc_patch('public.bill_completed_shift(uuid, uuid)',
  $o$and not exists (select 1 from public.provider_remittances pr where pr.shift_id = _shift_id) then$o$,
  $n$and not exists (select 1 from public.provider_remittances pr where pr.shift_id = _shift_id and pr.entry_kind = 'original') then$n$);

-- Staff view: a shift's charge history and its target, for reconciliation screens and support.
create or replace function public.shift_charge_status(_shift_id uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid;
begin
  if auth.uid() is null or not public.is_tenant_staff(auth.uid()) then
    raise exception 'Only managers and admins can view shift charges' using errcode = '42501';
  end if;
  select tenant_id into v_tenant from public.client_shifts where id = _shift_id;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'Shift not found' using errcode = 'P0002';
  end if;
  return public._shift_charge_target(_shift_id) || jsonb_build_object(
    'budget_net', (select coalesce(sum(amount), 0) from public.budget_ledger
                    where shift_id = _shift_id and entry_type = 'debit' and source_type in ('shift', 'shift_reversal', 'shift_rebill')),
    'remittance_gross_net', (select coalesce(sum(gross_amount), 0) from public.provider_remittances where shift_id = _shift_id),
    'remittance_net', (select coalesce(sum(remittance_amount), 0) from public.provider_remittances where shift_id = _shift_id));
end $$;
revoke all on function public.shift_charge_status(uuid) from public, anon;
grant execute on function public.shift_charge_status(uuid) to authenticated, service_role;

-- Recording a REVERSAL row as settled (the amount was recovered or netted off) doesn't wait for the
-- funder's payment: those gates guard money going out, not money coming back.
select pg_temp._sc_patch('public.mark_remittance_paid(uuid)',
  $o$cfg := public.claim_gates_for(r.tenant_id);
  IF cfg.require_funder_payment_before_remittance AND r.funder_paid_at IS NULL THEN$o$,
  $n$cfg := public.claim_gates_for(r.tenant_id);
  IF r.entry_kind = 'reversal' THEN
    UPDATE public.provider_remittances
       SET status = 'paid', paid_at = now(), updated_at = now()
     WHERE id = _remittance_id;
    INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'remittance_reversal_recovered', 'provider_remittances', r.id,
            jsonb_build_object('shift_id', r.shift_id, 'amount', r.remittance_amount));
    RETURN 'paid';
  END IF;
  IF cfg.require_funder_payment_before_remittance AND r.funder_paid_at IS NULL THEN$n$);
