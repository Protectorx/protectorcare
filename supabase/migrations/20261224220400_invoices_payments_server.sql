-- Invoices and payments decided on the server (SEC8).
--
-- WHY. The browser decided an invoice's money: it wrote header totals, set any status (paid included,
-- with no payment at all), wrote payment rows directly (zero, negative and over-payments accepted),
-- edited the lines of invoices already issued, and recorded credit notes that changed nothing. The
-- existing paid trigger marked even a draft, cancelled or disputed invoice paid.
--
-- WHAT CHANGES (for writes from the browser: roles authenticated and anon; server functions keep
-- their own rules)
-- 1. Header totals come from the lines. While a manual receivable invoice (source_type 'manual',
--    invoice_type 'invoice': the ones a person types in) is a draft, every line change recomputes
--    subtotal, tax and total, each line rounded to the cent as CreateInvoiceDialog shows it:
--    subtotal = sum(round(quantity x unit_price, 2)), tax = sum(round(quantity x unit_price x tax_rate
--    / 100, 2)), total = subtotal + tax. Issuing it recomputes them again, and needs at least one line.
--    Invoices made from something else (server functions: weekly, NDIS claims, orders, PM intake; the
--    app's automations: coordination, POS, projects ...) keep the amounts they were made with: the
--    browser cannot edit them. The browser creates only drafts, only of the app's own kinds, and an
--    invoice's source, source_id and type can't change after insert. No invoice is issued below $0.
-- 2. An issued invoice is locked: its totals, lines, number and recipient no longer change, and it does
--    not go back to draft (except a rejected one that was never issued and that nothing has been
--    recorded on: a draft the approval flow rejected, which goes back to draft for correction). A
--    cancelled invoice stays cancelled. Corrections are credit (or debit) notes through
--    record_credit_note(). Only a draft with no payments or adjustments can be deleted (or soft-deleted,
--    changing nothing else): a delete would otherwise take its payments with it (ON DELETE CASCADE). A
--    soft-deleted invoice is restored only as it was (Data Recycle, under its own guards). invoices.first_issued_at records
--    when an invoice was first issued. Weekly invoices keep their own dispute / reopen / reissue path,
--    which runs on the server.
-- 3. Payments and adjustments are written only through record_payment() and record_credit_note()
--    (direct INSERT / UPDATE / DELETE revoked). A payment must be positive, no more than what is
--    owed, and on an issued receivable that is not cancelled, rejected or already paid (a payable is
--    paid by its payment run). A credit can't exceed what is owed; writing off or discounting is for
--    company admins; payables take no credit notes.
-- 4. An invoice is paid only when payments and credits cover it: outstanding = total + debit notes
--    - credit notes, discounts and write-offs - payments. invoice_outstanding() gives it.
--    _invoice_settle() marks an issued invoice paid when it reaches 0 (and back to sent if a debit
--    note reopens it); the browser cannot set 'paid' while anything is owed, cannot leave 'paid' while
--    nothing is, and cannot cancel an invoice that has payments.
-- 5. Every payment and adjustment is audited (invoice_payment_recorded, invoice_adjustment_recorded,
--    server-only actions).
-- 7. Existing invoices marked paid with no payment rows (the old POS automation, CSV imports, the
--    old "mark paid") get one payment row for what they lack, so their status agrees with their
--    payments. Count them first (PR description).
-- 6. invoices_source_required (20260427073415) let an invoice leave draft only to 'paid' unless it had
--    a source_id, so a manual invoice could never be sent: it went straight from draft to paid. A
--    manual invoice (no upstream record, by definition) may now be sent; every other source still
--    needs its source_id.

begin;

-- ---------------------------------------------------------------------------------------------
-- What is owed
-- ---------------------------------------------------------------------------------------------
create or replace function public.invoice_outstanding(_invoice_id uuid)
returns numeric
language sql
stable
set search_path to 'pg_catalog', 'public'
as $$
  -- Adjustments are read by their type, whatever sign they were typed with.
  select round(coalesce(i.total, 0)
         + coalesce((select sum(abs(a.amount)) from public.invoice_adjustments a
                      where a.invoice_id = i.id and a.adjustment_type = 'debit_note'), 0)
         - coalesce((select sum(abs(a.amount)) from public.invoice_adjustments a
                      where a.invoice_id = i.id and coalesce(a.adjustment_type, 'credit_note') <> 'debit_note'), 0)
         - coalesce((select sum(p.amount) from public.payments p where p.invoice_id = i.id), 0), 2)
    from public.invoices i
   where i.id = _invoice_id;
$$;
comment on function public.invoice_outstanding(uuid) is
  'What is still owed on an invoice: total + debit notes - credit notes, discounts and write-offs - payments.';
revoke all on function public.invoice_outstanding(uuid) from public, anon;
grant execute on function public.invoice_outstanding(uuid) to authenticated, service_role;

-- Issued and open for payment.
create or replace function public._invoice_is_open(_status public.invoice_status)
returns boolean
language sql
immutable
set search_path to 'pg_catalog', 'public'
as $$
  select _status::text in ('sent', 'approved', 'overdue', 'disputed', 'hold');
$$;

-- ---------------------------------------------------------------------------------------------
-- 6. A manual invoice can be sent
-- ---------------------------------------------------------------------------------------------
alter table public.invoices drop constraint if exists invoices_source_required;
alter table public.invoices add constraint invoices_source_required
  check (status = any (array['cancelled'::public.invoice_status, 'draft'::public.invoice_status, 'paid'::public.invoice_status])
         or source_id is not null or source_type = 'manual');

-- ---------------------------------------------------------------------------------------------
-- 1. Header totals from the lines
-- ---------------------------------------------------------------------------------------------
create or replace function public._invoice_totals_from_lines(_invoice_id uuid)
returns table (subtotal numeric, tax_amount numeric, total numeric, line_count bigint)
language sql
stable
set search_path to 'pg_catalog', 'public'
as $$
  select coalesce(sum(round(l.quantity * l.unit_price, 2)), 0),
         coalesce(sum(round(l.quantity * l.unit_price * coalesce(l.tax_rate, 0) / 100, 2)), 0),
         coalesce(sum(round(l.quantity * l.unit_price, 2)), 0)
           + coalesce(sum(round(l.quantity * l.unit_price * coalesce(l.tax_rate, 0) / 100, 2)), 0),
         count(*)
    from public.invoice_line_items l
   where l.invoice_id = _invoice_id;
$$;
revoke all on function public._invoice_totals_from_lines(uuid) from public, anon;
grant execute on function public._invoice_totals_from_lines(uuid) to authenticated, service_role;

create or replace function public.tg_invoice_lines_header_totals()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $$
declare
  v_id uuid;
  t record;
begin
  for v_id in select distinct x from unnest(array[
                case when tg_op <> 'INSERT' then old.invoice_id end,
                case when tg_op <> 'DELETE' then new.invoice_id end]) x where x is not null
  loop
    select * into t from public._invoice_totals_from_lines(v_id);
    update public.invoices i
       set subtotal = t.subtotal, tax_amount = t.tax_amount, total = t.total
     where i.id = v_id
       and i.status = 'draft'
       and coalesce(i.invoice_type, 'invoice') = 'invoice'
       and coalesce(i.source_type, 'manual') = 'manual'
       and (i.subtotal, i.tax_amount, i.total) is distinct from (t.subtotal, t.tax_amount, t.total);
  end loop;
  return null;
end $$;
revoke execute on function public.tg_invoice_lines_header_totals() from public, anon, authenticated;

drop trigger if exists trg_invoice_lines_header_totals on public.invoice_line_items;
create trigger trg_invoice_lines_header_totals
  after insert or update or delete on public.invoice_line_items
  for each row execute function public.tg_invoice_lines_header_totals();

-- ---------------------------------------------------------------------------------------------
-- 2 and 4. What the browser may do to an invoice
-- ---------------------------------------------------------------------------------------------
create or replace function public.tg_invoices_browser_rules()
returns trigger
language plpgsql
set search_path to 'pg_catalog', 'public'
as $$
declare
  t record;
  v_owed numeric;
  v_src text;
  v_issuing boolean := false;
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;

  -- Deleting (or soft-deleting): only a draft nothing has been recorded on, and a soft delete changes
  -- nothing else.
  if tg_op = 'DELETE' or (tg_op = 'UPDATE' and new.deleted_at is not null and old.deleted_at is null) then
    if old.status <> 'draft'
       or exists (select 1 from public.payments p where p.invoice_id = old.id)
       or exists (select 1 from public.invoice_adjustments a where a.invoice_id = old.id) then
      raise exception 'Only a draft with no payments or credit notes can be deleted. Cancel an issued invoice instead (it has to have no payments), or record a credit note.'
        using errcode = '42501';
    end if;
    if tg_op = 'UPDATE'
       and (to_jsonb(new) - array['deleted_at', 'updated_at']) is distinct from (to_jsonb(old) - array['deleted_at', 'updated_at']) then
      raise exception 'Deleting an invoice changes nothing else about it.' using errcode = '42501';
    end if;
    return coalesce(new, old);
  end if;
  -- A soft-deleted invoice: restoring it (Data Recycle; its own guards decide whether it may come back)
  -- changes nothing else, and it is not otherwise changed.
  if tg_op = 'UPDATE' and old.deleted_at is not null then
    if new.deleted_at is not null
       or (to_jsonb(new) - array['deleted_at', 'updated_at']) is distinct from (to_jsonb(old) - array['deleted_at', 'updated_at']) then
      raise exception 'A deleted invoice is not changed. Restore it as it was, then change it.' using errcode = '42501';
    end if;
    return new;
  end if;

  v_src := coalesce(nullif(btrim(new.source_type), ''), 'manual');

  if tg_op = 'INSERT' then
    if new.status is distinct from 'draft' then
      raise exception 'An invoice is created as a draft and issued afterwards; payments are recorded on it once issued.'
        using errcode = '42501';
    end if;
    -- Only the two kinds the app makes (a plan-manager payable is made by pm_enter_intake_invoice).
    if coalesce(new.invoice_type, 'invoice') not in ('invoice', 'vendor_bill') then
      raise exception 'An invoice''s type must be invoice or vendor_bill.' using errcode = '42501';
    end if;
    -- Only the sources the app's own screens and automations create; the others (weekly, NDIS claims,
    -- orders, shifts, plan-manager intake ...) are made by server functions.
    if v_src not in ('manual', 'coordination', 'expense', 'field_task', 'payroll', 'payroll_tax', 'payroll_super',
                     'pos_session', 'project', 'rental_order', 'repair_order', 'subscription', 'timesheet') then
      raise exception 'Invoices of source % are made by the server, not created directly.', v_src using errcode = '42501';
    end if;
    new.first_issued_at := null;
    return new;
  end if;

  -- When it was first issued is kept by the server.
  new.first_issued_at := old.first_issued_at;

  -- What an invoice is, and what it was made from, don't change after it is created.
  if (new.source_type, new.source_id, new.invoice_type) is distinct from (old.source_type, old.source_id, old.invoice_type) then
    raise exception 'An invoice''s source and type are set when it is created and cannot change.'
      using errcode = '42501';
  end if;
  if old.status = 'cancelled' and new.status is distinct from old.status then
    raise exception 'A cancelled invoice stays cancelled. Create a new invoice instead.'
      using errcode = '42501';
  end if;
  -- An invoice made from something else (a priced entry, a server function) keeps the amounts it was
  -- made with; only a manual invoice's amounts follow its lines.
  if v_src <> 'manual'
     and (new.subtotal, new.tax_amount, new.total) is distinct from (old.subtotal, old.tax_amount, old.total) then
    raise exception 'This invoice''s amounts come from what it was made from and cannot be edited here.'
      using errcode = '42501';
  end if;

  -- An issued invoice: its money, its number and who it is for are fixed (credit or debit notes correct it).
  if old.status <> 'draft' then
    if (new.subtotal, new.tax_amount, new.total) is distinct from (old.subtotal, old.tax_amount, old.total) then
      raise exception 'This invoice has been issued, so its amounts cannot change. Record a credit or debit note instead.'
        using errcode = '42501';
    end if;
    if (new.invoice_number, new.contact_id, new.partner_id, new.billing_client_id, new.order_id, new.pm_entity_id)
       is distinct from (old.invoice_number, old.contact_id, old.partner_id, old.billing_client_id, old.order_id, old.pm_entity_id) then
      raise exception 'This invoice has been issued, so its number and who it is for cannot change.'
        using errcode = '42501';
    end if;
    -- Back to draft: only a rejected invoice that was never issued (the approval flow rejects drafts)
    -- and that nothing has been recorded on. Any other invoice does not go back to draft.
    if new.status = 'draft'
       and not (old.status = 'rejected' and old.first_issued_at is null
                and not exists (select 1 from public.payments p where p.invoice_id = old.id)
                and not exists (select 1 from public.invoice_adjustments a where a.invoice_id = old.id)) then
      raise exception 'An issued invoice does not go back to draft. Record a credit note, or issue a new invoice.'
        using errcode = '42501';
    end if;
  end if;

  if new.status is distinct from old.status then
    -- Issuing: the first move into an issued status, from a draft or from an invoice never issued (a
    -- draft the approval flow rejected). A manual invoice's amounts are then its lines', and it needs one.
    v_issuing := new.status::text in ('sent', 'approved', 'overdue', 'paid', 'disputed', 'hold')
                 and (old.status = 'draft' or old.first_issued_at is null);
    if v_issuing and coalesce(new.invoice_type, 'invoice') = 'invoice' and v_src = 'manual' then
      select * into t from public._invoice_totals_from_lines(new.id);
      if t.line_count = 0 then
        raise exception 'Add at least one line before issuing this invoice: its amounts come from its lines.'
          using errcode = '42501';
      end if;
      new.subtotal := t.subtotal; new.tax_amount := t.tax_amount; new.total := t.total;
    end if;
    if v_issuing and coalesce(new.total, 0) < 0 then
      raise exception 'An invoice is not issued for less than $0.00. Record a credit note against the invoice it corrects.'
        using errcode = '42501';
    end if;

    v_owed := public.invoice_outstanding(new.id) + (coalesce(new.total, 0) - coalesce(old.total, 0));
    if new.status = 'paid' and (coalesce(new.total, 0) <= 0 or v_owed > 0) then
      raise exception 'This invoice is paid only when its payments and credits cover it (still owed: %). Record the payment instead.',
        to_char(greatest(v_owed, 0), 'FM999999999990.00')
        using errcode = '42501';
    end if;
    if old.status = 'paid' and coalesce(old.total, 0) > 0 and v_owed <= 0 then
      raise exception 'This invoice is fully paid, so its status stays paid.'
        using errcode = '42501';
    end if;
    if new.status = 'cancelled'
       and exists (select 1 from public.payments p where p.invoice_id = new.id) then
      raise exception 'This invoice has payments recorded, so it cannot be cancelled. Record a credit note for what is refunded.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end $$;
comment on function public.tg_invoices_browser_rules() is
  'invoices, for browser writes: created as drafts of the app''s own kinds; a manual invoice is issued at '
  'its lines'' totals, others keep the amounts they were made with; issued invoices keep their amounts, number '
  'and recipient and do not return to draft; only plain drafts are deleted; paid only when payments and '
  'credits cover the total; no cancelling an invoice with payments.';
revoke execute on function public.tg_invoices_browser_rules() from public, anon, authenticated;

drop trigger if exists trg_invoices_browser_rules on public.invoices;
create trigger trg_invoices_browser_rules
  before insert or update or delete on public.invoices
  for each row execute function public.tg_invoices_browser_rules();

-- When an invoice was first issued (any writer). Rows that exist before this migration count as issued
-- (the column's fill value), so none of them goes back to draft by the rejected-draft route; new rows
-- start empty and are stamped the first time they leave draft for an issued status.
alter table public.invoices add column if not exists first_issued_at timestamptz default '-infinity';
alter table public.invoices alter column first_issued_at drop default;
comment on column public.invoices.first_issued_at is
  'When the invoice first left draft for an issued status (sent, approved, overdue, paid, disputed, hold); '
  '-infinity for invoices that existed before 20261224220400. Kept by the server.';

create or replace function public.tg_invoices_first_issued()
returns trigger
language plpgsql
set search_path to 'pg_catalog', 'public'
as $$
begin
  if new.first_issued_at is null
     and new.status::text in ('sent', 'approved', 'overdue', 'paid', 'disputed', 'hold') then
    new.first_issued_at := now();
  end if;
  return new;
end $$;
revoke execute on function public.tg_invoices_first_issued() from public, anon, authenticated;

-- Fires after trg_invoices_browser_rules (triggers of a kind fire in name order), which keeps a browser
-- from setting or clearing the stamp.
drop trigger if exists trg_invoices_first_issued on public.invoices;
create trigger trg_invoices_first_issued
  before insert or update of status on public.invoices
  for each row execute function public.tg_invoices_first_issued();

-- Lines of an issued invoice don't change from the browser.
create or replace function public.tg_invoice_lines_issued_lock()
returns trigger
language plpgsql
set search_path to 'pg_catalog', 'public'
as $$
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  -- Lock the invoice row first (FOR SHARE, which an issuing UPDATE waits for and which waits for it),
  -- so a line can't slip in while its invoice is being issued; the status is then read afresh.
  perform 1 from public.invoices i
   where i.id in (case when tg_op <> 'INSERT' then old.invoice_id end,
                  case when tg_op <> 'DELETE' then new.invoice_id end)
   for share;
  if exists (select 1 from public.invoices i
              where i.id in (case when tg_op <> 'INSERT' then old.invoice_id end,
                             case when tg_op <> 'DELETE' then new.invoice_id end)
                and i.status <> 'draft') then
    raise exception 'This invoice has been issued, so its lines cannot change. Record a credit or debit note instead.'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end $$;
revoke execute on function public.tg_invoice_lines_issued_lock() from public, anon, authenticated;

drop trigger if exists trg_invoice_lines_issued_lock on public.invoice_line_items;
create trigger trg_invoice_lines_issued_lock
  before insert or update or delete on public.invoice_line_items
  for each row execute function public.tg_invoice_lines_issued_lock();

-- ---------------------------------------------------------------------------------------------
-- 3. Payments and adjustments only through the server
-- ---------------------------------------------------------------------------------------------
alter table public.payments drop constraint if exists payments_amount_positive;
alter table public.payments add constraint payments_amount_positive check (amount > 0) not valid;
revoke insert, update, delete on public.payments from authenticated, anon;
revoke insert, update, delete on public.invoice_adjustments from authenticated, anon;

-- Paid when covered, from an open status; back to sent if a debit note reopens a paid invoice.
create or replace function public._invoice_settle(_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $$
declare
  i record;
  v_owed numeric;
begin
  select id, status, total into i from public.invoices where id = _invoice_id for update;
  if i.id is null then
    return;
  end if;
  v_owed := public.invoice_outstanding(_invoice_id);
  if public._invoice_is_open(i.status) and coalesce(i.total, 0) > 0 and v_owed <= 0 then
    update public.invoices set status = 'paid' where id = _invoice_id;
  elsif i.status = 'paid' and v_owed > 0 then
    update public.invoices set status = 'sent' where id = _invoice_id;
  end if;
end $$;
revoke execute on function public._invoice_settle(uuid) from public, anon, authenticated;

-- The existing paid trigger (20260308152931) marked any invoice paid, drafts and cancelled ones
-- included: it now settles by the rule above.
create or replace function public.check_invoice_paid()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $$
begin
  perform public._invoice_settle(coalesce(new.invoice_id, old.invoice_id));
  return null;
end $$;

drop trigger if exists trg_invoice_adjustments_settle on public.invoice_adjustments;
create or replace function public.tg_invoice_adjustments_settle()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $$
begin
  perform public._invoice_settle(coalesce(new.invoice_id, old.invoice_id));
  return null;
end $$;
revoke execute on function public.tg_invoice_adjustments_settle() from public, anon, authenticated;
create trigger trg_invoice_adjustments_settle
  after insert or update or delete on public.invoice_adjustments
  for each row execute function public.tg_invoice_adjustments_settle();

create or replace function public.record_payment(
  _invoice_id uuid, _amount numeric, _method public.payment_method default 'bank_transfer',
  _paid_at timestamptz default now(), _reference text default null, _idempotency_key text default null)
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $$
declare
  v_uid uuid := auth.uid();
  i record;
  v_owed numeric;
  v_amount numeric := round(_amount, 2);
  v_id uuid;
  v_existing uuid;
begin
  if v_uid is null then
    raise exception 'Sign in to record a payment.' using errcode = '42501';
  end if;
  select id, tenant_id, status, total, deleted_at into i from public.invoices where id = _invoice_id for update;
  if i.id is null or i.deleted_at is not null
     or i.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'Invoice not found.' using errcode = '42501';
  end if;
  if _idempotency_key is not null then
    select p.id into v_existing from public.payments p
     where p.tenant_id = i.tenant_id and p.idempotency_key = _idempotency_key
       and p.invoice_id = _invoice_id and p.amount = v_amount;
    if v_existing is not null then
      return jsonb_build_object('payment_id', v_existing, 'duplicate', true,
                                'outstanding', public.invoice_outstanding(_invoice_id));
    end if;
    if exists (select 1 from public.payments p where p.tenant_id = i.tenant_id and p.idempotency_key = _idempotency_key) then
      raise exception 'That payment key was already used for another payment.' using errcode = '23505';
    end if;
  end if;
  if (select coalesce(invoice_type, 'invoice') from public.invoices where id = _invoice_id) = 'payable' then
    raise exception 'A payable (what the organisation owes) is paid through its payment run, not here.' using errcode = '22023';
  end if;
  if not public._invoice_is_open(i.status) then
    raise exception 'A payment is recorded only on an issued invoice that is not paid, cancelled or rejected (this one is %).', i.status
      using errcode = '22023';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'A payment must be more than $0.00.' using errcode = '22023';
  end if;
  v_owed := public.invoice_outstanding(_invoice_id);
  if v_amount > v_owed then
    raise exception 'This payment ($%) is more than is owed on the invoice ($%).',
      to_char(v_amount, 'FM999999999990.00'), to_char(greatest(v_owed, 0), 'FM999999999990.00')
      using errcode = '22023';
  end if;
  if length(coalesce(_reference, '')) > 200 then
    raise exception 'The payment reference is too long (200 characters at most).' using errcode = '22023';
  end if;

  insert into public.payments (tenant_id, invoice_id, amount, method, paid_at, reference, is_partial, idempotency_key)
  values (i.tenant_id, _invoice_id, v_amount, coalesce(_method, 'bank_transfer'), coalesce(_paid_at, now()),
          nullif(btrim(coalesce(_reference, '')), ''), v_amount < v_owed, _idempotency_key)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (i.tenant_id, v_uid, 'invoice_payment_recorded', 'invoices', _invoice_id,
          jsonb_build_object('payment_id', v_id, 'amount', v_amount, 'method', _method,
                             'owed_before', v_owed, 'owed_after', v_owed - v_amount));

  return jsonb_build_object('payment_id', v_id, 'duplicate', false, 'outstanding', public.invoice_outstanding(_invoice_id),
                            'status', (select status from public.invoices where id = _invoice_id));
end $$;
comment on function public.record_payment(uuid, numeric, public.payment_method, timestamptz, text, text) is
  'Record a payment on an issued invoice of the caller''s organisation (staff only): positive, no more '
  'than is owed; the invoice is marked paid when nothing is owed. Idempotent on _idempotency_key.';
revoke all on function public.record_payment(uuid, numeric, public.payment_method, timestamptz, text, text) from public, anon;
grant execute on function public.record_payment(uuid, numeric, public.payment_method, timestamptz, text, text) to authenticated, service_role;

create or replace function public.record_credit_note(
  _invoice_id uuid, _amount numeric, _reason text, _adjustment_type text default 'credit_note')
returns jsonb
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $$
declare
  v_uid uuid := auth.uid();
  i record;
  v_owed numeric;
  v_amount numeric := round(_amount, 2);
  v_type text := coalesce(nullif(btrim(_adjustment_type), ''), 'credit_note');
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'Sign in to record a credit note.' using errcode = '42501';
  end if;
  select id, tenant_id, status, total, deleted_at into i from public.invoices where id = _invoice_id for update;
  if i.id is null or i.deleted_at is not null
     or i.tenant_id is distinct from public.get_user_tenant_id(v_uid)
     or not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'Invoice not found.' using errcode = '42501';
  end if;
  if v_type not in ('credit_note', 'debit_note', 'discount', 'write_off') then
    raise exception 'Unknown adjustment type %.', v_type using errcode = '22023';
  end if;
  if i.status in ('draft', 'cancelled') then
    raise exception 'A credit or debit note corrects an issued invoice. Change a draft directly (this one is %).', i.status
      using errcode = '22023';
  end if;
  if (select coalesce(invoice_type, 'invoice') from public.invoices where id = _invoice_id) = 'payable' then
    raise exception 'A payable (what the organisation owes) is settled through its payment run, not here.' using errcode = '22023';
  end if;
  -- Writing off or discounting gives the money up without a payment: a company admin's decision.
  if v_type in ('write_off', 'discount') and not public._is_tenant_company_admin(v_uid, i.tenant_id) then
    raise exception 'Only a company admin can write off or discount an invoice.' using errcode = '42501';
  end if;
  if v_amount is null or v_amount <= 0 or v_amount > 999999999 then
    raise exception 'The amount must be more than $0.00 (the type says which way it goes).' using errcode = '22023';
  end if;
  if length(btrim(coalesce(_reason, ''))) < 5 or length(_reason) > 500 then
    raise exception 'Say why (5 to 500 characters).' using errcode = '22023';
  end if;
  v_owed := public.invoice_outstanding(_invoice_id);
  if v_type <> 'debit_note' and v_amount > v_owed then
    raise exception 'This % ($%) is more than is still owed on the invoice ($%). Refund what was paid outside the invoice.',
      replace(v_type, '_', ' '), to_char(v_amount, 'FM999999999990.00'), to_char(greatest(v_owed, 0), 'FM999999999990.00')
      using errcode = '22023';
  end if;

  insert into public.invoice_adjustments (tenant_id, invoice_id, adjustment_type, amount, reason, created_by)
  values (i.tenant_id, _invoice_id, v_type, v_amount, btrim(_reason), v_uid)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (i.tenant_id, v_uid, 'invoice_adjustment_recorded', 'invoices', _invoice_id,
          jsonb_build_object('adjustment_id', v_id, 'type', v_type, 'amount', v_amount,
                             'owed_before', v_owed, 'reason', btrim(_reason)));

  return jsonb_build_object('adjustment_id', v_id, 'outstanding', public.invoice_outstanding(_invoice_id),
                            'status', (select status from public.invoices where id = _invoice_id));
end $$;
comment on function public.record_credit_note(uuid, numeric, text, text) is
  'Record a credit note, debit note, discount or write-off on an issued invoice of the caller''s '
  'organisation (staff only). A credit never exceeds what is owed; the invoice settles accordingly.';
revoke all on function public.record_credit_note(uuid, numeric, text, text) from public, anon;
grant execute on function public.record_credit_note(uuid, numeric, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. The two audit actions are server-only
-- ---------------------------------------------------------------------------------------------
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_anchor text := '''claim_pricing_region_set'',';
begin
  if position(v_anchor in v_def) = 0 then
    raise exception 'audit_server_only_actions(): anchor claim_pricing_region_set not found';
  end if;
  if position('''invoice_payment_recorded''' in v_def) = 0 then
    execute replace(v_def, v_anchor, v_anchor || ' ''invoice_adjustment_recorded'', ''invoice_payment_recorded'',');
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 7. Invoices already marked paid with no payments behind them
-- ---------------------------------------------------------------------------------------------
insert into public.payments (tenant_id, invoice_id, amount, method, paid_at, reference, is_partial)
select i.tenant_id, i.id, public.invoice_outstanding(i.id), 'other', coalesce(i.updated_at, i.created_at, now()),
       'Recorded as paid before payments were tracked (20261224220400)', false
  from public.invoices i
 where i.status = 'paid' and coalesce(i.total, 0) > 0 and public.invoice_outstanding(i.id) > 0;

commit;
