-- Correct a wrong assumption in 20260806100000, caught by running the money path end to end
-- against the live schema in an abort-wrapped transaction.
--
-- I assumed invoices.contact_id pointed at the participant. It does not: it is a FOREIGN KEY to
-- crm_contacts, the sales CRM. Two consequences, both fixed here:
--
--  1. convert_pm_intake_to_invoice wrote _participant_id into contact_id, which fails outright
--     with a foreign-key violation. Every conversion would have errored on first real use.
--  2. resolve_invoice_participant's third branch joined clients on contact_id, so it could only
--     ever match on a uuid collision between a CRM contact and a client. It was dead code wearing
--     a comment claiming hand-keyed invoices were covered.
--
-- crm_contacts carries no participant reference, so no invoice column links to a participant. An
-- invoice reaches a participant exactly two ways: it came from one of our shifts, or it came
-- through pm_invoice_intake. Hand-keyed invoices ARE covered, but by the second route
-- (create_pm_invoice_intake with source='manual' and no document), not by contact_id.
--
-- The statement's prefilter carried the same assumption and is corrected with it.

create or replace function public.resolve_invoice_participant(_invoice_id uuid)
returns uuid
language sql
stable
security definer
set search_path to 'public'
as $$
  select coalesce(
    -- one of our own completed shifts
    (select cs.client_id from public.invoices i
       join public.client_shifts cs on cs.id = i.source_id
      where i.id = _invoice_id and i.source_type = 'client_shift'),
    -- received from a third party, or keyed by hand, through PM intake
    (select pi.participant_id from public.pm_invoice_intake pi where pi.invoice_id = _invoice_id)
  );
$$;

comment on function public.resolve_invoice_participant(uuid) is
  'The participant an invoice relates to: from the shift that produced it, or from its PM intake record. There is no participant column on invoices - contact_id is a CRM contact, not a client.';

create or replace function public.convert_pm_intake_to_invoice(
  _intake_id uuid,
  _participant_id uuid,
  _provider_name text,
  _provider_abn text,
  _invoice_number text,
  _invoice_date date,
  _total numeric,
  _tax_amount numeric default 0,
  _support_item_number text default null,
  _due_date date default null,
  _matched_provider_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_intake public.pm_invoice_intake;
  v_invoice_id uuid; v_review_id uuid; v_subtotal numeric;
begin
  select * into v_intake from public.pm_invoice_intake where id = _intake_id for update;
  if v_intake.id is null then raise exception 'Intake record not found'; end if;

  if not exists (
    select 1 from public.business_entity_members m
    where m.entity_id = v_intake.entity_id and m.user_id = auth.uid() and m.active
      and m.role in ('owner','admin')
  ) then
    raise exception 'Not an administrator of this plan management entity' using errcode = '42501';
  end if;

  if v_intake.status = 'converted' then
    raise exception 'This invoice has already been entered (invoice %)',
      coalesce(v_intake.invoice_id::text, 'unknown');
  end if;
  if v_intake.status = 'rejected' then
    raise exception 'This intake was rejected and cannot be converted';
  end if;

  if not exists (
    select 1 from public.participant_engagements pe
    where pe.participant_id = _participant_id and pe.entity_id = v_intake.entity_id
      and pe.service_kind = 'pm' and pe.status = 'active'
  ) then
    raise exception 'This participant has not engaged you as their plan manager'
      using errcode = '42501';
  end if;

  if coalesce(_total, 0) <= 0 then
    raise exception 'Invoice total must be greater than zero';
  end if;

  if exists (
    select 1 from public.invoices i
    join public.pm_invoice_intake pi on pi.invoice_id = i.id
    where pi.entity_id = v_intake.entity_id
      and lower(pi.invoice_number) = lower(_invoice_number)
      and lower(coalesce(pi.provider_abn,'')) = lower(coalesce(_provider_abn,''))
      and i.deleted_at is null
  ) then
    raise exception 'Invoice % from ABN % has already been entered', _invoice_number, _provider_abn;
  end if;

  v_subtotal := round(coalesce(_total,0) - coalesce(_tax_amount,0), 2);

  -- contact_id is deliberately NOT set: it is a crm_contacts FK, not the participant. The link to
  -- the participant is source_type/source_id -> pm_invoice_intake.participant_id.
  insert into public.invoices
    (tenant_id, invoice_number, status, subtotal, tax_amount, total,
     issued_date, due_date, invoice_type, source_type, source_id,
     funding_source, reference, notes, created_by)
  values
    (v_intake.tenant_id,
     _invoice_number,
     'draft'::invoice_status,
     v_subtotal,
     coalesce(_tax_amount, 0),
     _total,
     coalesce(_invoice_date, current_date),
     _due_date,
     'payable',
     'pm_intake',
     _intake_id,
     'ndis',
     nullif(_provider_name, ''),
     'Received from ' || coalesce(nullif(_provider_name,''), 'provider')
       || case when _provider_abn is null or _provider_abn = '' then '' else ' (ABN ' || _provider_abn || ')' end,
     auth.uid())
  returning id into v_invoice_id;

  if _support_item_number is not null and _support_item_number <> '' then
    insert into public.invoice_line_items
      (invoice_id, tenant_id, description, quantity, unit_price, tax_rate,
       service_date, support_item_number, sort_order)
    values
      (v_invoice_id, v_intake.tenant_id,
       coalesce(nullif(_provider_name,''), 'Provider service'),
       1, v_subtotal, case when coalesce(_tax_amount,0) > 0 then 10 else 0 end,
       _invoice_date, _support_item_number, 0);
  end if;

  update public.pm_invoice_intake set
    status = 'converted',
    invoice_id = v_invoice_id,
    participant_id = _participant_id,
    provider_name = _provider_name,
    provider_abn = _provider_abn,
    matched_provider_id = coalesce(_matched_provider_id, matched_provider_id),
    invoice_number = _invoice_number,
    invoice_date = _invoice_date,
    due_date = _due_date,
    tax_amount = _tax_amount,
    total = _total,
    support_item_number = _support_item_number
  where id = _intake_id;

  v_review_id := public.ensure_pm_invoice_review(v_invoice_id);

  return jsonb_build_object(
    'invoice_id', v_invoice_id,
    'review_id', v_review_id,
    'queued_for_review', v_review_id is not null
  );
end; $$;

comment on function public.convert_pm_intake_to_invoice is
  'Confirm a staged provider invoice and create the payable invoice, then enrol it in PM review. Duplicate-guarded on (entity, provider ABN, invoice number) and gated on an active pm engagement.';

-- Same wrong assumption in the statement's prefilter.
create or replace function public.get_participant_plan_statement(
  _participant_id uuid,
  _from date default null,
  _to date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public'
as $$
declare
  v_from date := coalesce(_from, date_trunc('year', current_date)::date);
  v_to   date := coalesce(_to, current_date);
  v_client record;
  v_result jsonb;
begin
  select c.id, c.name, c.ndis_number_mask, c.plan_management_type, c.tenant_id
    into v_client
  from public.clients c
  where c.id = _participant_id and c.deleted_at is null;
  if not found then raise exception 'Participant not found'; end if;

  if not (
    exists (
      select 1 from public.business_entity_members m
      join public.participant_engagements pe
        on pe.entity_id = m.entity_id and pe.status = 'active'
      where m.user_id = auth.uid() and m.active
        and pe.participant_id = _participant_id
    )
    or (
      public.get_user_tenant_id(auth.uid()) = v_client.tenant_id
      and (public.has_role(auth.uid(),'manager'::app_role)
           or public.has_role(auth.uid(),'company_admin'::app_role)
           or public.has_role(auth.uid(),'platform_admin'::app_role)
           or public.has_role(auth.uid(),'auditor'::app_role))
    )
    or exists (select 1 from public.clients c2 where c2.id = _participant_id and c2.user_id = auth.uid())
  ) then
    raise exception 'Not authorised to view this participant''s statement' using errcode = '42501';
  end if;

  with
  txns as (
    select i.id,
           i.invoice_number,
           i.issued_date,
           i.total,
           i.status::text as status,
           coalesce(pi.provider_name, prov.entity_name, i.reference, 'Provider') as provider_name,
           (select max(p.paid_at) from public.payments p where p.invoice_id = i.id) as paid_at,
           bi.funding_bucket_id,
           fb.category_name as budget_category
    from public.invoices i
    left join public.pm_invoice_intake pi on pi.invoice_id = i.id
    left join public.pm_invoice_reviews r on r.invoice_id = i.id
    left join ndis.providers prov on prov.id = r.provider_id
    left join public.pm_payment_batch_items bi on bi.invoice_id = i.id and not bi.cancelled
    left join public.funding_buckets fb on fb.id = bi.funding_bucket_id
    where i.deleted_at is null
      and i.tenant_id = v_client.tenant_id
      and i.issued_date between v_from and v_to
      -- Index-usable prefilter over the two ways an invoice reaches a participant, then the
      -- authoritative resolver so the statement uses the same precedence as the review queue.
      and (
        (i.source_type = 'client_shift' and exists (
            select 1 from public.client_shifts cs
            where cs.id = i.source_id and cs.client_id = _participant_id))
        or exists (select 1 from public.pm_invoice_intake pi2
                   where pi2.invoice_id = i.id and pi2.participant_id = _participant_id)
      )
      and public.resolve_invoice_participant(i.id) = _participant_id
  ),
  cats as (
    select b.id, b.category_name, b.category_code,
           b.allocated_amount,
           coalesce(b.spent_amount, 0) as spent_amount,
           coalesce(b.committed_amount, 0) as committed_amount,
           b.effective_from, b.effective_until
    from public.funding_buckets b
    where b.client_id = _participant_id and coalesce(b.is_active, true)
  )
  select jsonb_build_object(
    'participant', jsonb_build_object(
      'id', v_client.id,
      'name', v_client.name,
      'ndis_number', v_client.ndis_number_mask,
      'plan_management_type', v_client.plan_management_type::text
    ),
    'period', jsonb_build_object('from', v_from, 'to', v_to),
    'generated_at', now(),
    'totals', jsonb_build_object(
      'allocated', (select coalesce(sum(allocated_amount), 0) from cats),
      'spent', (select coalesce(sum(spent_amount), 0) from cats),
      'committed', (select coalesce(sum(committed_amount), 0) from cats),
      'remaining', (select coalesce(sum(allocated_amount - spent_amount - committed_amount), 0) from cats),
      'invoiced_in_period', (select coalesce(sum(total), 0) from txns),
      'paid_in_period', (select coalesce(sum(total), 0) from txns where paid_at is not null)
    ),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object(
        'category_name', category_name,
        'category_code', category_code,
        'allocated', allocated_amount,
        'spent', spent_amount,
        'committed', committed_amount,
        'remaining', allocated_amount - spent_amount - committed_amount,
        'effective_from', effective_from,
        'effective_until', effective_until
      ) order by category_name)
      from cats), '[]'::jsonb),
    'providers', coalesce((
      select jsonb_agg(x order by x->>'provider_name')
      from (
        select jsonb_build_object(
          'provider_name', provider_name,
          'invoice_count', count(*),
          'total', sum(total),
          'paid', sum(total) filter (where paid_at is not null)
        ) as x
        from txns group by provider_name
      ) s), '[]'::jsonb),
    'transactions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'invoice_id', id,
        'invoice_number', invoice_number,
        'date', issued_date,
        'provider_name', provider_name,
        'budget_category', budget_category,
        'amount', total,
        'status', status,
        'paid_at', paid_at
      ) order by issued_date desc, invoice_number)
      from txns), '[]'::jsonb),
    -- Surfaced so the statement never quietly under-reports: an invoice with no category was paid
    -- but is not charged against any budget line, so category totals will not sum to the
    -- transaction total.
    'uncategorised_invoice_count', (select count(*) from txns where funding_bucket_id is null)
  ) into v_result;

  return v_result;
end; $$;
