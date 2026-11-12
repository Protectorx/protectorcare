CREATE OR REPLACE FUNCTION public.mportal_budget()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v record; v_funding text; v_tz text; v_today date; v_month date; v_buckets jsonb; v_invoices jsonb := '[]'::jsonb;
        v_pm jsonb; v_ndia jsonb; v_charges jsonb := '[]'::jsonb; v_activity jsonb := '[]'::jsonb; v_months jsonb; c record;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  v_funding := public._mportal_funding(v.vclient);
  v_tz := public.tenant_tz(v.vtenant);
  v_today := (now() at time zone v_tz)::date;
  v_month := date_trunc('month', v_today)::date;
  select cl.plan_manager_name, cl.name into c from public.clients cl where cl.id = v.vclient;

  select coalesce(jsonb_agg(jsonb_build_object(
           'name', fb.category_name, 'category', fb.support_category::text,
           'total', case when v_funding = 'plan_managed' then null else fb.allocated_amount end,
           'used', case when v_funding = 'plan_managed' then null else coalesce(fb.spent_amount, 0) + coalesce(fb.committed_amount, 0) end,
           'pct', case when coalesce(fb.allocated_amount, 0) > 0
                       then round(100 * (coalesce(fb.spent_amount, 0) + coalesce(fb.committed_amount, 0)) / fb.allocated_amount) end,
           'elapsed_pct', case when fb.effective_from is not null and fb.effective_until is not null and fb.effective_until > fb.effective_from
                               then round(100 * greatest(0, least(1, (v_today - fb.effective_from)::numeric / (fb.effective_until - fb.effective_from)))) end,
           'from', fb.effective_from, 'until', fb.effective_until) order by fb.allocated_amount desc nulls last), '[]'::jsonb)
    into v_buckets
    from public.funding_buckets fb
   where fb.client_id = v.vclient and fb.is_active and coalesce(fb.review_status, 'active') = 'active'
     and (fb.effective_until is null or fb.effective_until >= v_today);

  if v_funding = 'self_managed' then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', i.id, 'number', i.invoice_number, 'total', i.total, 'status', i.status, 'issued', coalesce(i.issued_date, i.created_at::date),
             'approved_at', i.approved_at,
             'service', case when i.source_type = 'participant_week'
                             then 'Week of ' || to_char(i.billing_week_start, 'FMDD Mon')
                             else coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')) end,
             'date', coalesce(s.shift_date, i.billing_week_start),
'lines', (select count(*) from public.invoice_line_items li where li.invoice_id = i.id)) order by i.created_at desc), '[]'::jsonb)
      into v_invoices
      from (select * from public.invoices inv
             where inv.tenant_id = v.vtenant and inv.deleted_at is null
               and inv.status::text in ('sent', 'overdue', 'paid', 'disputed')
               and public._invoice_client(inv.source_type, inv.source_id) = v.vclient
             order by inv.created_at desc limit 12) i
      left join public.client_shifts s on i.source_type in ('client_shift', 'shift') and s.id = i.source_id;
  elsif v_funding = 'plan_managed' then
    -- Where the invoices go — never an amount.
    select jsonb_build_object('plan_manager', coalesce(nullif(btrim(c.plan_manager_name), ''),
                                (select nullif(btrim(cp.plan_manager), '') from public.care_plans cp where cp.client_id = v.vclient order by cp.plan_start_date desc nulls last limit 1)),
             'latest', (select jsonb_build_object('number', i.invoice_number, 'issued', coalesce(i.issued_date, i.created_at::date),
                                'decision', (select r.decision from public.pm_invoice_reviews r where r.invoice_id = i.id order by r.created_at desc limit 1))
                          from public.invoices i
                         where i.tenant_id = v.vtenant and i.deleted_at is null and i.status::text <> 'cancelled'
                           and not (i.source_type = 'participant_week' and i.status::text = 'draft')
                           and public._invoice_client(i.source_type, i.source_id) = v.vclient
order by i.created_at desc limit 1))
      into v_pm;
  elsif v_funding = 'ndia_managed' then
    select jsonb_build_object('lines', count(*), 'submitted', max(nc.submitted_at),
             'statuses', jsonb_agg(distinct nc.status))
      into v_ndia
      from public.ndis_claims nc
     where nc.client_id = v.vclient and nc.tenant_id = v.vtenant and nc.submitted_at is not null
       and nc.submitted_at::date = (select max(x.submitted_at::date) from public.ndis_claims x
                                      where x.client_id = v.vclient and x.tenant_id = v.vtenant and x.submitted_at is not null);
  end if;

  if v_funding = 'aged_care' then
    -- Itemised charges this month — the statement lines, never presented as invoices.
    select coalesce(jsonb_agg(x order by x->>'date' desc), '[]'::jsonb) into v_charges from (
      select jsonb_build_object('what', coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), ''), 'Support') || ' · '
                                   || trim(to_char(public._mportal_hours(s.start_time, s.end_time), 'FM999990.##')) || 'h',
                                'date', s.shift_date, 'who', e.full_name, 'amt', public.shift_billed_amount(s.id)) as x
        from public.client_shifts s
        left join public.employees e on e.id = s.employee_id
       where s.tenant_id = v.vtenant and public.shift_billed_amount(s.id) is not null
         and s.client_id = v.vclient and s.shift_date >= v_month
) q;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'what', bl.description, 'at', bl.created_at,
             'amt', case when v_funding = 'plan_managed' then null else abs(bl.amount) end,
             'new', bl.created_at > now() - interval '48 hours') order by bl.created_at desc), '[]'::jsonb)
      into v_activity
      from (select * from public.budget_ledger b where b.client_id = v.vclient and b.tenant_id = v.vtenant
             order by b.created_at desc limit 8) bl;
  end if;

  -- Statement months: the last three months with delivered services.
  select coalesce(jsonb_agg(m order by m desc), '[]'::jsonb) into v_months from (
    select distinct date_trunc('month', s.shift_date)::date as m
      from public.client_shifts s
     where s.client_id = v.vclient and s.status = 'completed' and s.shift_date < v_month
       and s.shift_date >= (v_month - interval '12 months')::date
     order by 1 desc limit 3) q;

  return jsonb_build_object('funding', v_funding, 'buckets', v_buckets, 'invoices', v_invoices,
    'plan_managed', v_pm, 'ndia', v_ndia, 'charges', v_charges, 'activity', v_activity,
    'statement_months', v_months, 'month', v_month);
end; $function$

