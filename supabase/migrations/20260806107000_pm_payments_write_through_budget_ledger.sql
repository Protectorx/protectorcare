-- The PM payment run wrote funding_buckets.spent_amount / committed_amount DIRECTLY. That is
-- wrong, and silently so.
--
-- budget_ledger is the single source of truth for budget movement, and
-- trg_recompute_funding_bucket_balance recomputes both columns from it ABSOLUTELY on every ledger
-- write:
--     spent     = SUM(amount) WHERE entry_type = 'debit'
--     committed = GREATEST(0, SUM(commits) - SUM(debits))
--
-- So a direct column write survives only until the next ledger entry touches that bucket -- the
-- next shift rostered through commitFunding, say -- at which point the recompute overwrites it
-- from the ledger and every PM payment's spend VANISHES. The participant's plan quietly gains
-- back money that has already left the bank. Nothing errors; the number just goes backwards.
--
-- Both RPCs now write ledger entries and let the trigger derive the columns, which also means the
-- PM path and the shift path (src/lib/funding-engine.ts) finally agree on where budget state lives.
--
-- Two consequences of the trigger's semantics worth knowing:
--   * A debit automatically releases its own earlier commit, so there is nothing to release by
--     hand on payment -- writing the debit is sufficient.
--   * Cancelling writes an OFFSETTING NEGATIVE commit rather than deleting the original. The
--     ledger stays append-only, so a cancelled run remains visible in the audit trail.
--
-- idempotency_key carries a unique index, so a retried payment cannot double-debit a bucket even
-- if the batch-level guard is somehow bypassed.

create or replace function public.create_pm_payment_batch(_entity_id uuid, _items jsonb)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_tenant uuid; v_batch_id uuid; v_number text;
  v_item jsonb; v_invoice_id uuid; v_bucket_id uuid;
  v_rec record; v_count integer := 0; v_total numeric := 0; v_unallocated integer := 0;
begin
  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = _entity_id and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;

  if _items is null or jsonb_array_length(_items) = 0 then
    raise exception 'Select at least one invoice to pay';
  end if;

  select tenant_id into v_tenant from public.business_entities where id = _entity_id;

  select 'PR-' || to_char(now(), 'YYYYMM') || '-' ||
         lpad((count(*) + 1)::text, 3, '0')
    into v_number
  from public.pm_payment_batches
  where entity_id = _entity_id and date_trunc('month', created_at) = date_trunc('month', now());

  insert into public.pm_payment_batches (tenant_id, entity_id, batch_number, created_by)
  values (v_tenant, _entity_id, v_number, auth.uid())
  returning id into v_batch_id;

  for v_item in select * from jsonb_array_elements(_items) loop
    v_invoice_id := (v_item->>'invoice_id')::uuid;
    v_bucket_id  := nullif(v_item->>'funding_bucket_id','')::uuid;

    select r.participant_id, r.provider_id, r.decision, i.total, i.invoice_number, i.status,
           coalesce(pi.provider_name, p.entity_name) as pname,
           coalesce(pi.provider_abn, p.abn) as pabn
      into v_rec
    from public.pm_invoice_reviews r
    join public.invoices i on i.id = r.invoice_id and i.deleted_at is null
    left join ndis.providers p on p.id = r.provider_id
    left join public.pm_invoice_intake pi on pi.invoice_id = i.id
    where r.invoice_id = v_invoice_id and r.entity_id = _entity_id;

    if not found then
      raise exception 'Invoice % is not in your review queue', v_invoice_id using errcode = '42501';
    end if;
    if exists (
      select 1 from public.pm_payment_batch_items bi
      where bi.invoice_id = v_invoice_id and not bi.cancelled
    ) then
      raise exception 'Invoice % is already in an open payment run', v_rec.invoice_number;
    end if;
    if v_rec.decision <> 'approved' then
      raise exception 'Invoice % has not been approved (currently %)', v_rec.invoice_number, v_rec.decision;
    end if;
    if v_rec.status = 'paid'::invoice_status then
      raise exception 'Invoice % is already marked paid', v_rec.invoice_number;
    end if;

    if v_bucket_id is not null and not exists (
      select 1 from public.funding_buckets b
      where b.id = v_bucket_id and b.client_id = v_rec.participant_id
    ) then
      raise exception 'Selected budget category does not belong to the participant on invoice %',
        v_rec.invoice_number;
    end if;
    if v_bucket_id is null then v_unallocated := v_unallocated + 1; end if;

    insert into public.pm_payment_batch_items
      (batch_id, tenant_id, invoice_id, participant_id, provider_id,
       provider_name, provider_abn, invoice_number, amount, funding_bucket_id)
    values
      (v_batch_id, v_tenant, v_invoice_id, v_rec.participant_id, v_rec.provider_id,
       v_rec.pname, v_rec.pabn, v_rec.invoice_number, v_rec.total, v_bucket_id);

    -- Ring-fence via the ledger; the recompute trigger updates committed_amount.
    if v_bucket_id is not null then
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, invoice_id, description, created_by, idempotency_key)
      values
        (v_tenant, v_rec.participant_id, v_bucket_id, 'commit', v_rec.total,
         'pm_payment_batch', v_batch_id, v_invoice_id,
         'Committed for payment run ' || v_number || ' (' || coalesce(v_rec.pname,'provider') || ')',
         auth.uid(), 'pm_batch_commit:' || v_batch_id::text || ':' || v_invoice_id::text);
    end if;

    v_count := v_count + 1;
    v_total := v_total + v_rec.total;
  end loop;

  update public.pm_payment_batches
  set item_count = v_count, total_amount = v_total
  where id = v_batch_id;

  return jsonb_build_object(
    'batch_id', v_batch_id,
    'batch_number', v_number,
    'item_count', v_count,
    'total_amount', v_total,
    'lines_without_budget_category', v_unallocated
  );
end; $$;

comment on function public.create_pm_payment_batch(uuid,jsonb) is
  'Assemble approved provider invoices into a payment run and ring-fence the amounts as commit entries in budget_ledger. Refuses unapproved, already-paid, or already-batched invoices.';

create or replace function public.mark_pm_payment_batch_paid(
  _batch_id uuid, _reference text, _paid_at timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_batch public.pm_payment_batches;
  v_item record; v_debited integer := 0; v_undebited integer := 0;
begin
  select * into v_batch from public.pm_payment_batches where id = _batch_id for update;
  if v_batch.id is null then raise exception 'Payment run not found'; end if;

  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = v_batch.entity_id and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;

  if v_batch.status = 'paid' then
    raise exception 'Payment run % was already marked paid on %',
      v_batch.batch_number, to_char(v_batch.paid_at, 'DD Mon YYYY');
  end if;
  if v_batch.status = 'cancelled' then
    raise exception 'Payment run % was cancelled', v_batch.batch_number;
  end if;
  if coalesce(trim(_reference), '') = '' then
    raise exception 'Enter the bank transfer reference so the payment can be traced';
  end if;

  for v_item in
    select * from public.pm_payment_batch_items where batch_id = _batch_id
  loop
    insert into public.payments
      (tenant_id, invoice_id, amount, method, reference, paid_at, idempotency_key)
    values
      (v_item.tenant_id, v_item.invoice_id, v_item.amount, 'bank_transfer'::payment_method,
       _reference, _paid_at, 'pm_batch:' || _batch_id::text || ':' || v_item.invoice_id::text)
    on conflict do nothing;

    update public.invoices
    set status = 'paid'::invoice_status
    where id = v_item.invoice_id;

    if v_item.funding_bucket_id is not null then
      -- A debit releases its own earlier commit inside the recompute trigger, so there is
      -- nothing to release by hand here.
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, invoice_id, description, created_by, idempotency_key)
      values
        (v_item.tenant_id, v_item.participant_id, v_item.funding_bucket_id, 'debit', v_item.amount,
         'pm_payment_batch', _batch_id, v_item.invoice_id,
         'Paid ' || coalesce(v_item.provider_name,'provider')
           || ' invoice ' || coalesce(v_item.invoice_number,'') || ' (run ' || v_batch.batch_number || ')',
         auth.uid(), 'pm_batch_debit:' || _batch_id::text || ':' || v_item.invoice_id::text)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
      v_debited := v_debited + 1;
    else
      v_undebited := v_undebited + 1;
    end if;
  end loop;

  update public.pm_payment_batches
  set status = 'paid', payment_reference = _reference, paid_at = _paid_at, paid_by = auth.uid()
  where id = _batch_id;

  return jsonb_build_object(
    'batch_number', v_batch.batch_number,
    'invoices_paid', v_batch.item_count,
    'total_amount', v_batch.total_amount,
    'budgets_debited', v_debited,
    'not_charged_to_a_budget', v_undebited
  );
end; $$;

comment on function public.mark_pm_payment_batch_paid(uuid,text,timestamptz) is
  'Record a completed bank transfer for a payment run: writes payments rows, marks the invoices paid, and writes debit entries to budget_ledger (which releases the earlier commit via the recompute trigger). Reports how many lines had no budget category so nothing is charged silently.';

create or replace function public.cancel_pm_payment_batch(_batch_id uuid, _reason text)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_batch public.pm_payment_batches; v_item record;
begin
  select * into v_batch from public.pm_payment_batches where id = _batch_id for update;
  if v_batch.id is null then raise exception 'Payment run not found'; end if;
  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = v_batch.entity_id and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;
  if v_batch.status = 'paid' then
    raise exception 'Payment run % has been paid and cannot be cancelled', v_batch.batch_number;
  end if;
  if v_batch.status = 'cancelled' then return; end if;

  -- Offset the commit rather than deleting it, so budget_ledger stays append-only and a cancelled
  -- run is still visible in the audit trail.
  for v_item in select * from public.pm_payment_batch_items where batch_id = _batch_id loop
    if v_item.funding_bucket_id is not null then
      insert into public.budget_ledger
        (tenant_id, client_id, funding_bucket_id, entry_type, amount,
         source_type, source_id, invoice_id, description, created_by, idempotency_key)
      values
        (v_item.tenant_id, v_item.participant_id, v_item.funding_bucket_id, 'commit', -v_item.amount,
         'pm_payment_batch', _batch_id, v_item.invoice_id,
         'Released — payment run ' || v_batch.batch_number || ' cancelled',
         auth.uid(), 'pm_batch_release:' || _batch_id::text || ':' || v_item.invoice_id::text)
      on conflict (idempotency_key) where idempotency_key is not null do nothing;
    end if;
  end loop;

  update public.pm_payment_batch_items set cancelled = true where batch_id = _batch_id;

  update public.pm_payment_batches
  set status = 'cancelled', cancelled_at = now(), cancelled_reason = _reason
  where id = _batch_id;
end; $$;

comment on function public.cancel_pm_payment_batch(uuid,text) is
  'Cancel an unpaid payment run and release its ring-fenced amounts with offsetting negative commit entries, keeping budget_ledger append-only.';
