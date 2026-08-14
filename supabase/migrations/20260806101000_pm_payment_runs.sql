-- Plan management, part 2 of 3: PROVIDER PAYMENT RUNS.
--
-- A plan manager's core obligation is to pay providers on the participant's behalf and account
-- for it against the plan budget. Until now an approved invoice just sat at decision='approved'
-- with nothing downstream: no payment record, no remittance to the provider, no budget movement.
--
-- Design notes worth knowing before changing anything here:
--
--  * DOUBLE-PAY is the failure that matters. Three independent guards: a partial unique index so
--    one invoice can appear in at most one live batch; a status check so a paid batch is terminal;
--    and an idempotency_key on the payments row.
--
--  * BUDGET DEBIT is opt-in per line, never inferred. Mapping a support item number to a funding
--    category needs the NDIA price guide, which is not loaded. Guessing the category would put
--    real money against the wrong bucket and quietly corrupt the participant's remaining balance,
--    so a line with no funding_bucket_id simply does not debit, and mark-paid reports how many
--    lines that was. Silence would be worse than the gap.
--
--  * COMMITTED vs SPENT: creating a batch moves money to `committed_amount` (the participant can
--    see it is spoken for); paying releases the commitment and adds to `spent_amount`. Cancelling
--    a batch releases the commitment. Net effect on a cancelled batch is zero.

create table if not exists public.pm_payment_batches (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  entity_id uuid not null references public.business_entities(id) on delete cascade,
  batch_number text not null,
  -- draft: assembled, still editable by cancelling. paid: terminal. cancelled: terminal.
  status text not null default 'draft',
  item_count integer not null default 0,
  total_amount numeric(12,2) not null default 0,
  payment_reference text,
  paid_at timestamptz,
  paid_by uuid references auth.users(id) on delete set null,
  cancelled_at timestamptz,
  cancelled_reason text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pm_payment_batches_status_chk check (status in ('draft','paid','cancelled')),
  constraint pm_payment_batches_number_uq unique (entity_id, batch_number)
);

comment on table public.pm_payment_batches is
  'A plan manager payment run: a set of approved provider invoices paid together in one bank transfer.';

create table if not exists public.pm_payment_batch_items (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references public.pm_payment_batches(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete restrict,
  participant_id uuid references public.clients(id) on delete set null,
  provider_id uuid references ndis.providers(id) on delete set null,
  -- Snapshotted at batch time. The remittance advice must say what was paid on the day it was
  -- paid, even if the provider later renames itself or the invoice is edited.
  provider_name text,
  provider_abn text,
  invoice_number text,
  amount numeric(12,2) not null,
  funding_bucket_id uuid references public.funding_buckets(id) on delete set null,
  -- Denormalised from the parent batch purely so the uniqueness guard below can be an index.
  -- An index predicate may not contain a subquery, so "is the parent cancelled?" has to live
  -- on the row. cancel_pm_payment_batch is the only thing that sets it.
  cancelled boolean not null default false,
  created_at timestamptz not null default now(),
  constraint pm_payment_batch_items_amount_chk check (amount > 0)
);

create index if not exists pm_payment_batch_items_batch_idx
  on public.pm_payment_batch_items (batch_id);

-- Guard 1: an invoice may sit in at most one batch that has not been cancelled.
create unique index if not exists pm_payment_batch_items_live_invoice_idx
  on public.pm_payment_batch_items (invoice_id)
  where not cancelled;

alter table public.pm_payment_batches enable row level security;
alter table public.pm_payment_batch_items enable row level security;

drop policy if exists pm_payment_batches_entity_admin on public.pm_payment_batches;
create policy pm_payment_batches_entity_admin
on public.pm_payment_batches
for all
to authenticated
using (
  exists (select 1 from public.business_entity_members m
          where m.entity_id = pm_payment_batches.entity_id and m.user_id = auth.uid()
            and m.active and m.role in ('owner','admin'))
  or (public.get_user_tenant_id(auth.uid()) = pm_payment_batches.tenant_id
      and (public.has_role(auth.uid(),'company_admin'::app_role)
           or public.has_role(auth.uid(),'platform_admin'::app_role)))
)
with check (
  exists (select 1 from public.business_entity_members m
          where m.entity_id = pm_payment_batches.entity_id and m.user_id = auth.uid()
            and m.active and m.role in ('owner','admin'))
  or (public.get_user_tenant_id(auth.uid()) = pm_payment_batches.tenant_id
      and (public.has_role(auth.uid(),'company_admin'::app_role)
           or public.has_role(auth.uid(),'platform_admin'::app_role)))
);

drop policy if exists pm_payment_batch_items_via_batch on public.pm_payment_batch_items;
create policy pm_payment_batch_items_via_batch
on public.pm_payment_batch_items
for all
to authenticated
using (exists (select 1 from public.pm_payment_batches b where b.id = pm_payment_batch_items.batch_id))
with check (exists (select 1 from public.pm_payment_batches b where b.id = pm_payment_batch_items.batch_id));

drop policy if exists pm_payment_batches_no_auditor_write on public.pm_payment_batches;
create policy pm_payment_batches_no_auditor_write
on public.pm_payment_batches as restrictive for all to authenticated
using (not public.has_role(auth.uid(),'auditor'::app_role))
with check (not public.has_role(auth.uid(),'auditor'::app_role));

drop policy if exists pm_payment_batch_items_no_auditor_write on public.pm_payment_batch_items;
create policy pm_payment_batch_items_no_auditor_write
on public.pm_payment_batch_items as restrictive for all to authenticated
using (not public.has_role(auth.uid(),'auditor'::app_role))
with check (not public.has_role(auth.uid(),'auditor'::app_role));

create or replace trigger pm_payment_batches_set_updated_at
  before update on public.pm_payment_batches
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- What is payable right now
-- ---------------------------------------------------------------------------
create or replace function public.get_pm_payable_invoices(_entity_id uuid)
returns table (
  invoice_id uuid, invoice_number text, invoice_date date, due_date date,
  total numeric, participant_id uuid, participant_name text,
  provider_id uuid, provider_name text, provider_abn text,
  provider_affiliated boolean, approved_at timestamptz,
  suggested_bucket_id uuid, suggested_bucket_name text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select i.id, i.invoice_number, i.issued_date, i.due_date, i.total,
         r.participant_id, c.name,
         r.provider_id,
         coalesce(pi.provider_name, p.entity_name),
         coalesce(pi.provider_abn, p.abn),
         r.provider_affiliated,
         r.decided_at,
         -- Only ever a HINT for the UI to preselect: if the participant has exactly one live
         -- funding category there is nothing to choose. Two or more returns NULL and the operator
         -- must decide, because charging the wrong category silently corrupts their balance.
         -- min() over uuid does not exist before PG 18; text ordering is irrelevant here because
         -- the count(*) = 1 guard means there is only ever one value to pick.
         (select case when count(*) = 1 then min(b.id::text)::uuid end
            from public.funding_buckets b
           where b.client_id = r.participant_id and coalesce(b.is_active, true)
             and (b.effective_until is null or b.effective_until >= current_date)),
         (select case when count(*) = 1 then min(b.category_name) end
            from public.funding_buckets b
           where b.client_id = r.participant_id and coalesce(b.is_active, true)
             and (b.effective_until is null or b.effective_until >= current_date))
  from public.pm_invoice_reviews r
  join public.invoices i on i.id = r.invoice_id and i.deleted_at is null
  left join public.clients c on c.id = r.participant_id
  left join ndis.providers p on p.id = r.provider_id
  left join public.pm_invoice_intake pi on pi.invoice_id = i.id
  where r.entity_id = _entity_id
    and r.decision = 'approved'
    and i.status <> 'paid'::invoice_status
    and not exists (
      select 1 from public.pm_payment_batch_items bi
      where bi.invoice_id = i.id and not bi.cancelled
    )
    and exists (
      select 1 from public.business_entity_members m
      where m.entity_id = _entity_id and m.user_id = auth.uid() and m.active
        and m.role in ('owner','admin')
    )
  order by i.due_date nulls last, i.issued_date;
$$;

comment on function public.get_pm_payable_invoices(uuid) is
  'Approved provider invoices for this plan manager that are not paid and not already in a live batch.';

-- ---------------------------------------------------------------------------
-- Assemble a batch
-- ---------------------------------------------------------------------------
-- _items: [{"invoice_id": "...", "funding_bucket_id": "..."|null}, ...]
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

  -- Per-entity sequential number. Serialised by the row lock the insert takes on conflict, and
  -- by the unique (entity_id, batch_number) constraint if two runs race.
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
    -- Guard 1, checked explicitly as well as by the index, so the operator gets a message that
    -- names the invoice rather than a bare constraint violation.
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

    -- A chosen bucket must belong to the participant on the invoice. Cross-participant debits
    -- would be undetectable after the fact.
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

    -- Ring-fence the money so the participant's remaining balance reflects it immediately.
    if v_bucket_id is not null then
      update public.funding_buckets
      set committed_amount = coalesce(committed_amount, 0) + v_rec.total
      where id = v_bucket_id;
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
    -- The UI must show this. A line with no category is paid but not accounted against the plan.
    'lines_without_budget_category', v_unallocated
  );
end; $$;

comment on function public.create_pm_payment_batch(uuid,jsonb) is
  'Assemble approved provider invoices into a payment run and ring-fence the amounts as committed against the chosen budget categories. Refuses unapproved, already-paid, or already-batched invoices.';

-- ---------------------------------------------------------------------------
-- Record that the bank transfer happened
-- ---------------------------------------------------------------------------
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

  -- Guard 2: paid is terminal.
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
    -- Guard 3: idempotency key, so a retry cannot create a second payment row.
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
      -- Release the commitment made at batch time and record it as actually spent.
      update public.funding_buckets
      set committed_amount = greatest(coalesce(committed_amount, 0) - v_item.amount, 0),
          spent_amount = coalesce(spent_amount, 0) + v_item.amount
      where id = v_item.funding_bucket_id;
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

-- Signature must match the CREATE above, which takes (_batch_id uuid, _reference text,
-- _paid_at timestamptz). This read (uuid,timestamptz) and aborted a build-from-migrations replay with
-- 42883 — it only ever succeeded in production because an earlier 2-arg version of the function
-- happened to exist there when this migration was applied out of band.
comment on function public.mark_pm_payment_batch_paid(uuid,text,timestamptz) is
  'Record a completed bank transfer for a payment run: writes payments rows, marks the invoices paid, and converts each committed amount into spent. Reports how many lines had no budget category so nothing is charged silently.';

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

  -- Give the ring-fenced money back.
  for v_item in select * from public.pm_payment_batch_items where batch_id = _batch_id loop
    if v_item.funding_bucket_id is not null then
      update public.funding_buckets
      set committed_amount = greatest(coalesce(committed_amount, 0) - v_item.amount, 0)
      where id = v_item.funding_bucket_id;
    end if;
  end loop;

  -- Keeps the uniqueness index honest: these invoices are payable again.
  update public.pm_payment_batch_items set cancelled = true where batch_id = _batch_id;

  update public.pm_payment_batches
  set status = 'cancelled', cancelled_at = now(), cancelled_reason = _reason
  where id = _batch_id;
end; $$;

create or replace function public.get_pm_payment_batches(_entity_id uuid)
returns table (
  id uuid, batch_number text, status text, item_count integer, total_amount numeric,
  payment_reference text, paid_at timestamptz, created_at timestamptz,
  lines_without_budget_category bigint
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select b.id, b.batch_number, b.status, b.item_count, b.total_amount,
         b.payment_reference, b.paid_at, b.created_at,
         (select count(*) from public.pm_payment_batch_items i
           where i.batch_id = b.id and i.funding_bucket_id is null)
  from public.pm_payment_batches b
  where b.entity_id = _entity_id
    and exists (
      select 1 from public.business_entity_members m
      where m.entity_id = _entity_id and m.user_id = auth.uid() and m.active
        and m.role in ('owner','admin')
    )
  order by b.created_at desc;
$$;

-- Remittance advice: what each provider is being paid and for which invoices. This is the
-- document the provider receives; group it by provider in the UI.
create or replace function public.get_pm_payment_batch_items(_batch_id uuid)
returns table (
  invoice_id uuid, invoice_number text, provider_name text, provider_abn text,
  participant_name text, participant_reference text, amount numeric,
  budget_category text
)
language sql
stable
security definer
set search_path to 'public'
as $$
  select i.invoice_id, i.invoice_number, i.provider_name, i.provider_abn,
         c.name, c.ndis_number_mask, i.amount, fb.category_name
  from public.pm_payment_batch_items i
  join public.pm_payment_batches b on b.id = i.batch_id
  left join public.clients c on c.id = i.participant_id
  left join public.funding_buckets fb on fb.id = i.funding_bucket_id
  where i.batch_id = _batch_id
    and exists (
      select 1 from public.business_entity_members m
      where m.entity_id = b.entity_id and m.user_id = auth.uid() and m.active
        and m.role in ('owner','admin')
    )
  order by i.provider_name nulls last, i.invoice_number;
$$;

comment on function public.get_pm_payment_batch_items(uuid) is
  'Remittance advice lines for a payment run. Uses the masked participant number, never the full one - a remittance goes to a third-party provider.';

revoke all on function public.get_pm_payable_invoices(uuid) from public, anon;
revoke all on function public.create_pm_payment_batch(uuid,jsonb) from public, anon;
revoke all on function public.mark_pm_payment_batch_paid(uuid,text,timestamptz) from public, anon;
revoke all on function public.cancel_pm_payment_batch(uuid,text) from public, anon;
revoke all on function public.get_pm_payment_batches(uuid) from public, anon;
revoke all on function public.get_pm_payment_batch_items(uuid) from public, anon;

grant execute on function public.get_pm_payable_invoices(uuid) to authenticated;
grant execute on function public.create_pm_payment_batch(uuid,jsonb) to authenticated;
grant execute on function public.mark_pm_payment_batch_paid(uuid,text,timestamptz) to authenticated;
grant execute on function public.cancel_pm_payment_batch(uuid,text) to authenticated;
grant execute on function public.get_pm_payment_batches(uuid) to authenticated;
grant execute on function public.get_pm_payment_batch_items(uuid) to authenticated;
