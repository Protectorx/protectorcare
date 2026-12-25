-- Q09: Billing Ops counts today's delivered shifts. billing_ops_overview and create_billing_run compared shift and
-- period dates with current_date, the database's UTC date, which is still yesterday in Australia until 10 or 11 am:
-- a shift delivered this morning was missing from "Delivered, not yet billed" and from the ready-to-bill counts, and a
-- billing run up to today was refused as "in the future". Both now use the organisation's date,
-- (now() at time zone tenant_tz(tenant))::date. Nothing else in either function changes.

CREATE OR REPLACE FUNCTION public.billing_ops_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid := public._billing_staff_tenant(); v_today date; v_from date;
begin
  if v_tenant is null then return null; end if;
  -- Q09: the organisation's today, not the database's UTC date (a day behind Australia every morning)
  v_today := (now() at time zone public.tenant_tz(v_tenant))::date;
  v_from := v_today - 90;
  return jsonb_build_object(
    'unbilled', (
      select coalesce(jsonb_object_agg(route, jsonb_build_object('shifts', n, 'clients', clients, 'hours', hours)), '{}'::jsonb)
        from (
          select public._billing_route(s.client_id) as route, count(*) as n, count(distinct s.client_id) as clients,
                 round(sum(extract(epoch from ((s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '1 day' else interval '0' end)
                                              - (s.shift_date + s.start_time))) / 3600.0)::numeric, 1) as hours
            from public.client_shifts s
           where s.tenant_id = v_tenant and s.status in ('completed','approved') and s.shift_date between v_from and v_today
             and s.start_time is not null and s.end_time is not null
             and not exists (select 1 from public.ndis_claims c where c.shift_id = s.id)
             and public.shift_invoice_id(s.id) is null
and not exists (select 1 from public.service_records sr join public.aged_care_claims a on a.service_record_id = sr.id
                              where sr.shift_id = s.id and coalesce(a.status, '') <> 'cancelled')
           group by 1) u),
    'ready', jsonb_build_object(
      'ndia_claim', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'ndia_claim', v_from, v_today)),
      'plan_managed_invoices', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'plan_managed_invoices', v_from, v_today)),
      'self_managed_invoices', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'self_managed_invoices', v_from, v_today)),
      'aged_care_statements', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'aged_care_statements', v_from, v_today))),
    'self_managed_overdue', (
      select jsonb_build_object('count', count(*), 'value', coalesce(sum(inv.total), 0), 'oldest_days', max(v_today - inv.due_date))
        from public.invoices inv
       where inv.tenant_id = v_tenant and inv.deleted_at is null and inv.status in ('sent','overdue')
         and inv.due_date < v_today
         and public._billing_route(public._invoice_client(inv.source_type, inv.source_id)) = 'self_managed'),
    'exceptions', jsonb_build_object(
      'rejected_claims', (select count(*) from public.ndis_claims where tenant_id = v_tenant and status = 'rejected')
                       + (select count(*) from public.aged_care_claims where tenant_id = v_tenant and status = 'rejected'),
      'disputed_invoices', (select count(*) from public.invoices where tenant_id = v_tenant and deleted_at is null and status in ('disputed','hold','rejected')))
  );
end; $function$;

CREATE OR REPLACE FUNCTION public.create_billing_run(_type text, _from date, _to date, _notes text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid := public._billing_staff_tenant(); v_id uuid; v_items int; v_clients int; v_value numeric;
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_tenant is null then raise exception 'not_authorised'; end if;
  if _type not in ('ndia_claim','plan_managed_invoices','self_managed_invoices','aged_care_statements') then raise exception 'invalid_run_type'; end if;
  if _from is null or _to is null or _to < _from then raise exception 'invalid_period'; end if;
  -- Q09: a run may go up to the organisation's today (the UTC date refused today until 10 or 11 am)
  if _to > (now() at time zone public.tenant_tz(v_tenant))::date then raise exception 'period_in_future'; end if;

  -- one run per tenant at a time, so two people can't batch the same items
  perform pg_advisory_xact_lock(hashtext('billing_run:' || v_tenant::text));
  create temporary table if not exists _br_candidates (kind text, ref_id uuid, client_id uuid, amount numeric) on commit drop;
  delete from _br_candidates;
  insert into _br_candidates select * from public._billing_run_candidates(v_tenant, _type, _from, _to);
  select count(*), count(distinct client_id), coalesce(sum(amount), 0) into v_items, v_clients, v_value from _br_candidates;
  if v_items = 0 then raise exception 'nothing_to_bill'; end if;

  insert into public.billing_runs (tenant_id, run_type, period_from, period_to, item_count, client_count, value, notes, created_by)
  values (v_tenant, _type, _from, _to, v_items, v_clients, v_value, nullif(btrim(_notes), ''), auth.uid())
  returning id into v_id;
  insert into public.billing_run_items (run_id, tenant_id, kind, ref_id, client_id, amount)
  select v_id, v_tenant, kind, ref_id, client_id, amount from _br_candidates;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, auth.uid(), 'billing_run_created', 'billing_run', v_id,
          jsonb_build_object('type', _type, 'from', _from, 'to', _to, 'items', v_items, 'value', v_value));
  return jsonb_build_object('id', v_id, 'items', v_items, 'clients', v_clients, 'value', v_value);
end; $function$;
