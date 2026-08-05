-- Plan management, part 3 of 3: PARTICIPANT STATEMENTS.
--
-- A plan manager must be able to tell a participant, on request, exactly what has been spent
-- from their plan, with whom, and what is left. `get_entity_participant_budget` returns current
-- balances only — a snapshot with no history, no provider breakdown and no period. That answers
-- "how much is left", not "where did my money go", which is the question participants actually
-- ask and the one a plan manager is obliged to be able to answer.
--
-- Returned as a single jsonb document so the UI, a PDF renderer and a CSV export all read the
-- same numbers from one query. Everything is derived — this function stores nothing.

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

  -- Who may see a participant's spending history:
  --   * a business the participant has actively engaged (their plan manager or coordinator)
  --   * staff of the tenant the participant belongs to
  --   * the participant themselves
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
  -- Every invoice raised against this participant in the period, whatever produced it.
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
      -- Cheap index-usable prefilter over the three ways an invoice reaches a participant...
      and (
        i.contact_id = _participant_id
        or (i.source_type = 'client_shift' and exists (
              select 1 from public.client_shifts cs
              where cs.id = i.source_id and cs.client_id = _participant_id))
        or exists (select 1 from public.pm_invoice_intake pi2
                   where pi2.invoice_id = i.id and pi2.participant_id = _participant_id)
      )
      -- ...then the authoritative check, so the statement agrees exactly with the same
      -- precedence rule the review queue uses. The prefilter is an OR; this is a coalesce, and
      -- an invoice whose shift and contact disagree must not appear on both statements.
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
      -- Masked, never the full number: a statement is a document that leaves the building.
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
    -- Surfaced so the statement never quietly under-reports: an invoice with no category was
    -- paid but is not charged against any budget line, so the category totals will not sum to
    -- the transaction total.
    'uncategorised_invoice_count', (select count(*) from txns where funding_bucket_id is null)
  ) into v_result;

  return v_result;
end; $$;

comment on function public.get_participant_plan_statement(uuid,date,date) is
  'A participant plan statement for a period: category balances, provider breakdown and every invoice, as one jsonb document. Readable by an actively engaged business, tenant staff, or the participant. Uses the masked NDIS number.';

revoke all on function public.get_participant_plan_statement(uuid,date,date) from public, anon;
grant execute on function public.get_participant_plan_statement(uuid,date,date) to authenticated;
