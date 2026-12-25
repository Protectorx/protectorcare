-- Timesheet invoicing in one transaction (board task SEC18).
--
-- Billable hours on the Timesheets screen were invoiced from the browser in two requests a project: insert the
-- invoice, then mark its entries invoiced. If the mark failed after the insert, the entries stayed open on a live
-- invoice, and whether a re-run billed them again depended on the invoice's de-duplication key
-- (idx_invoices_source_dedup: the project's first open entry). An entry added or removed before the re-run moved
-- that key, and the same hours were billed twice without an error. Two runs at once with different lists could
-- both bill the same entries.
--
-- public.invoice_timesheet_entries(_entry_ids, _hourly_rate) does it all on the server, in one transaction:
--   * it locks the entries (in id order, so two runs cannot deadlock on them), and refuses the whole run if any
--     entry is not one of the caller's organisation's, not billable, has negative hours, is already invoiced, or
--     is already the key (first entry) of a live timesheet invoice, as one the old two-request flow made and never
--     marked would be: nothing is created, numbered or marked. (That catches such an invoice only through its key
--     entry: not one keyed to a project, as the flow keyed them before 7d668efe, nor one whose key entry was
--     deleted. The old flow could not run in practice: public.timesheets has never had a permissive policy, so
--     no signed-in user could read it. The PR gives the owner a query to confirm there are none.)
--   * then, for each project (time without a project is its own group), it takes the next number from the
--     organisation's 'TS' counter (skipping any a live invoice already has, such as one typed by hand), inserts one
--     draft invoice keyed to the project's first entry, and marks exactly that project's entries invoiced;
--   * any error rolls the whole run back, so an invoice exists only together with the marks on exactly its
--     entries, and an entry is marked only when its invoice exists.
-- A second run with any of the same entries waits for the first (the row locks) and is then refused, because
-- they are invoiced.
--
-- SECURITY DEFINER, as every SQL writer of the staff-only money tables must be (audit_money_security_regression
-- V2), so it checks for itself what row level security and the screen check: the caller is signed in, is staff
-- (manager, company admin or platform admin: is_tenant_staff, the screen's MANAGER_ROLES) of an organisation and
-- not an auditor, and every entry is that organisation's. The invoice triggers and the auditor write block still
-- run. Row level security on public.timesheets itself is board task SEC19.
--
-- Pinned by supabase/tests/timesheet_invoice_transaction_regression.sql and, for two runs at once,
-- backend/tests/api/timesheet_invoices.rs.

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
    values (v_tenant, v_number, null, v_total, 0, v_total, 'draft', current_date + 30, v_uid, 'timesheet', g.ids[1],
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

comment on function public.invoice_timesheet_entries(uuid[], numeric) is
  'Invoices billable timesheet entries at a rate, one draft invoice a project, and marks them invoiced, all or nothing (SEC18).';

revoke all on function public.invoice_timesheet_entries(uuid[], numeric) from public, anon;
grant execute on function public.invoice_timesheet_entries(uuid[], numeric) to authenticated;
