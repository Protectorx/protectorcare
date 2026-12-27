-- Q44: a timesheet invoice's due date is the organisation's date + 30, not the database's UTC date + 30
--
-- invoice_timesheet_entries set due_date = current_date + 30. The database runs in Etc/UTC, so before 10-11 am in
-- Australia the invoice was due a day early — the client code this replaced used the organisation's date (the Q10
-- rule; the same class as Q09 and Q35). The due date is now (now() at time zone tenant_tz(v_tenant))::date + 30.
-- Body otherwise byte-faithful to 20261224232700_timesheet_invoice_transaction (SEC18).

set lock_timeout = '10s';

create or replace function public.invoice_timesheet_entries(_entry_ids uuid[], _hourly_rate numeric)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_ids uuid[];
  v_found int;
  v_not_billable int;
  v_negative int;
  v_invoiced int;
  v_held text;
  v_skipped int;
  g record;
  v_number text;
  v_invoice uuid;
  v_total numeric;
  v_marked int;
  v_created jsonb := '[]'::jsonb;
begin
  if v_uid is null then
    raise exception 'Only a signed-in member of an organisation can invoice its timesheets.' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then
    raise exception 'Only a signed-in member of an organisation can invoice its timesheets.' using errcode = '42501';
  end if;
  if not public.is_tenant_staff(v_uid) or public.current_user_is_auditor() then
    raise exception 'Only a manager or admin of the organisation can invoice its timesheets.' using errcode = '42501';
  end if;
  if _hourly_rate is null or _hourly_rate = 'NaN'::numeric or _hourly_rate <= 0 or _hourly_rate > 100000 then
    raise exception 'Enter the hourly rate to bill: more than 0 and at most 100,000.' using errcode = '22023';
  end if;
  v_ids := array(select distinct x from unnest(coalesce(_entry_ids, '{}'::uuid[])) as x where x is not null order by 1);
  if cardinality(v_ids) = 0 then
    return jsonb_build_object('created', '[]'::jsonb);
  end if;
  if cardinality(v_ids) > 2000 then
    raise exception 'At most 2,000 timesheet entries can be invoiced in one run.' using errcode = '22023';
  end if;

  -- lock the entries, in id order, and see that every one may be billed
  select count(*), count(*) filter (where not t.is_billable), count(*) filter (where t.hours < 0),
         count(*) filter (where t.invoiced)
    into v_found, v_not_billable, v_negative, v_invoiced
    from (select ts.is_billable, ts.hours, ts.invoiced
            from public.timesheets ts
           where ts.id = any(v_ids) and ts.tenant_id = v_tenant
           order by ts.id
             for update) t;
  if v_found <> cardinality(v_ids) then
    raise exception '% of the entries were not found among your organisation''s timesheet entries (one may have been deleted since the list was read); nothing was invoiced.',
      cardinality(v_ids) - v_found using errcode = '22023';
  end if;
  if v_not_billable > 0 then
    raise exception '% of the entries are not billable; nothing was invoiced.', v_not_billable using errcode = '22023';
  end if;
  if v_negative > 0 then
    raise exception '% of the entries have negative hours; nothing was invoiced.', v_negative using errcode = '22023';
  end if;
  if v_invoiced > 0 then
    raise exception '% of the entries are already invoiced (another run may have billed them); refresh and try again. Nothing was invoiced.',
      v_invoiced using errcode = '22023';
  end if;
  -- an entry that already keys a live timesheet invoice: that invoice holds it, though it was never marked
  select string_agg(i.invoice_number, ', ' order by i.invoice_number) into v_held
    from public.invoices i
   where i.tenant_id = v_tenant and i.source_type = 'timesheet' and i.deleted_at is null and i.source_id = any(v_ids);
  if v_held is not null then
    raise exception 'Some of these entries are already on live timesheet invoice(s) %, though they were never marked invoiced (an earlier run stopped part-way). Check those invoices before billing them again. Nothing was invoiced.',
      v_held using errcode = '22023';
  end if;

  for g in
    select ts.project_id,
           coalesce(min(p.name), 'Time without a project') as project_name,
           array_agg(ts.id order by ts.id) as ids,
           round(sum(ts.hours), 2) as hours
      from public.timesheets ts
      left join public.projects p on p.id = ts.project_id and p.tenant_id = v_tenant
     where ts.id = any(v_ids) and ts.tenant_id = v_tenant
     group by ts.project_id
     order by min(ts.id::text collate "C")  -- uuid order (PostgreSQL has no min(uuid))
  loop
    v_total := round(g.hours * _hourly_rate, 2);
    -- the next number no live invoice of the organisation has (one may have been typed by hand)
    v_skipped := 0;
    loop
      v_number := public.next_invoice_number(v_tenant, 'TS');
      exit when not exists (select 1 from public.invoices i
                             where i.tenant_id = v_tenant and i.invoice_number = v_number and i.deleted_at is null);
      v_skipped := v_skipped + 1;
      if v_skipped >= 1000 then
        raise exception 'No free TS invoice number in the next 1,000; nothing was invoiced.' using errcode = 'P0001';
      end if;
    end loop;
    insert into public.invoices (tenant_id, invoice_number, partner_id, subtotal, tax_amount, total, status, due_date,
                                 created_by, source_type, source_id, notes)
    values (v_tenant, v_number, null, v_total, 0, v_total, 'draft',
            (now() at time zone public.tenant_tz(v_tenant))::date + 30,  -- Q44: the organisation's date, not UTC's
            v_uid, 'timesheet', g.ids[1],
            format('Billable hours: %sh @ $%s/h — %s (%s entr%s)', g.hours, _hourly_rate, g.project_name,
                   cardinality(g.ids), case when cardinality(g.ids) = 1 then 'y' else 'ies' end))
    returning id into v_invoice;
    update public.timesheets set invoiced = true, updated_at = now()
     where id = any(g.ids) and tenant_id = v_tenant and not invoiced;
    get diagnostics v_marked = row_count;
    if v_marked <> cardinality(g.ids) then  -- defensive: the entries are locked, so this should not happen
      raise exception 'The entries of % changed while they were being invoiced; nothing was invoiced.', g.project_name
        using errcode = '40001';
    end if;
    v_created := v_created || jsonb_build_array(jsonb_build_object(
      'id', v_invoice, 'invoice_number', v_number, 'project_name', g.project_name,
      'hours', g.hours, 'total', v_total, 'entries', cardinality(g.ids)));
  end loop;
  return jsonb_build_object('created', v_created);
end $$;

-- structural self-check: the due date is computed on the organisation's clock and the UTC form is gone
do $$
declare d text := replace(pg_get_functiondef('public.invoice_timesheet_entries(uuid[],numeric)'::regprocedure), E'\r\n', E'\n');
begin
  if d not like '%tenant_tz(v_tenant))::date + 30%' then
    raise exception 'Q44: invoice_timesheet_entries does not set the due date on the organisation''s clock';
  end if;
  if d like '%current_date + 30%' then
    raise exception 'Q44: invoice_timesheet_entries still uses the UTC current_date';
  end if;
end $$;
