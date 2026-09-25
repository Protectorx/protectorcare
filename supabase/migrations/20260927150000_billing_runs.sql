-- BILLING OPS — Desktop design → Provider "Billing runs across funding types — claims, statements
-- and invoices".
--
-- Who pays depends on how the client is funded:
--   NDIA-managed  → bulk claim to the NDIA (ndis_claims)
--   plan-managed  → invoices to the plan manager (invoices)
--   self-managed  → invoices to the client / family (invoices)
--   aged care     → monthly statements (aged_care_claims)
-- A billing run gathers everything of one route for a period that isn't already in a run, fixes its
-- value, and moves through queued → sent → completed (or exceptions). The existing claim/invoice
-- screens still do the submitting; the run is the batch, the audit trail and the status.
--
-- billing_ops_overview() gives the page its tiles: delivered shifts not yet billed per route, what
-- each route has ready, overdue self-managed invoices, and exceptions (rejections, disputes, and
-- NDIS clients with no funding type — they can't be routed).

create table if not exists public.billing_runs (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  run_type     text not null check (run_type in ('ndia_claim','plan_managed_invoices','self_managed_invoices','aged_care_statements')),
  period_from  date not null,
  period_to    date not null,
  status       text not null default 'queued' check (status in ('queued','sent','completed','exceptions','cancelled')),
  item_count   integer not null default 0,
  client_count integer not null default 0,
  value        numeric(12,2) not null default 0,
  notes        text,
  created_by   uuid,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (period_to >= period_from)
);
create index if not exists billing_runs_tenant_idx on public.billing_runs (tenant_id, created_at desc);

create table if not exists public.billing_run_items (
  run_id    uuid not null references public.billing_runs(id) on delete cascade,
  tenant_id uuid not null,
  kind      text not null check (kind in ('ndis_claim','invoice','aged_care_claim')),
  ref_id    uuid not null,
  client_id uuid,
  amount    numeric(12,2) not null default 0,
  primary key (run_id, kind, ref_id)
);
create index if not exists billing_run_items_ref_idx on public.billing_run_items (kind, ref_id);

alter table public.billing_runs enable row level security;
alter table public.billing_run_items enable row level security;
drop policy if exists br_staff_read on public.billing_runs;
create policy br_staff_read on public.billing_runs for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
drop policy if exists bri_staff_read on public.billing_run_items;
create policy bri_staff_read on public.billing_run_items for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke insert, update, delete on public.billing_runs, public.billing_run_items from anon, authenticated;
revoke all on public.billing_runs, public.billing_run_items from anon;
do $$ begin
  create policy auditor_no_insert on public.billing_runs as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.billing_runs as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.billing_runs as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;
do $$ begin
  create policy auditor_no_insert on public.billing_run_items as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.billing_run_items as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.billing_run_items as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;

-- Funding route of a client.
create or replace function public._billing_route(_client_id uuid)
returns text language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select case
           when c.segment = 'aged_care' then 'aged_care'
           when coalesce(c.segment, 'ndis') = 'ndis' then coalesce(c.plan_management_type::text, 'unset')
           else 'other' end
    from public.clients c where c.id = _client_id;
$$;
revoke all on function public._billing_route(uuid) from public, anon, authenticated;

-- The client an invoice bills for (invoices carry their source, not a client column).
create or replace function public._invoice_client(_source_type text, _source_id uuid)
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select case _source_type
           when 'client_shift' then (select client_id from public.client_shifts where id = _source_id)
           when 'shift'        then (select client_id from public.client_shifts where id = _source_id)
           when 'ndis_claim'   then (select client_id from public.ndis_claims where id = _source_id)
         end;
$$;
revoke all on function public._invoice_client(text, uuid) from public, anon, authenticated;

-- Candidate items for a run (not already in an active run).
create or replace function public._billing_run_candidates(_tenant uuid, _type text, _from date, _to date)
returns table(kind text, ref_id uuid, client_id uuid, amount numeric)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  with taken as (
    select i.kind, i.ref_id from public.billing_run_items i join public.billing_runs r on r.id = i.run_id
     where r.tenant_id = _tenant and r.status <> 'cancelled'
  )
  select 'ndis_claim', c.id, c.client_id, coalesce(c.total, 0)
    from public.ndis_claims c
   where _type = 'ndia_claim' and c.tenant_id = _tenant
     and coalesce(c.status, 'draft') in ('draft','pending','validated')
     and coalesce(c.supports_delivered_to, c.claim_date) between _from and _to
     and public._billing_route(c.client_id) = 'ndia_managed'
     and not exists (select 1 from taken t where t.kind = 'ndis_claim' and t.ref_id = c.id)
  union all
  select 'invoice', v.id, v.client_id, coalesce(v.total, 0)
    from (select inv.*, public._invoice_client(inv.source_type, inv.source_id) as client_id
            from public.invoices inv
           where inv.tenant_id = _tenant and inv.deleted_at is null
             and inv.status in ('draft','approved')
             and coalesce(inv.issued_date, inv.created_at::date) between _from and _to) v
   where _type in ('plan_managed_invoices','self_managed_invoices') and v.client_id is not null
     and public._billing_route(v.client_id) = case _type when 'plan_managed_invoices' then 'plan_managed' else 'self_managed' end
     and not exists (select 1 from taken t where t.kind = 'invoice' and t.ref_id = v.id)
  union all
  select 'aged_care_claim', a.id, a.client_id, coalesce(a.total, 0)
    from public.aged_care_claims a
   where _type = 'aged_care_statements' and a.tenant_id = _tenant
     and coalesce(a.status, 'draft') in ('draft','pending','validated')
     and coalesce(a.service_date_to, a.service_date_from) between _from and _to
     and not exists (select 1 from taken t where t.kind = 'aged_care_claim' and t.ref_id = a.id);
$$;
revoke all on function public._billing_run_candidates(uuid, text, date, date) from public, anon, authenticated;

create or replace function public._billing_staff_tenant()
returns uuid language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null then return null; end if;
  if not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)
          or public.has_role(v_uid, 'platform_admin'::app_role)) then
    return null;
  end if;
  return public.get_user_tenant_id(v_uid);
end; $$;
revoke all on function public._billing_staff_tenant() from public, anon, authenticated;

create or replace function public.billing_ops_overview()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid := public._billing_staff_tenant(); v_from date := current_date - 90;
begin
  if v_tenant is null then return null; end if;
  return jsonb_build_object(
    'unbilled', (
      select coalesce(jsonb_object_agg(route, jsonb_build_object('shifts', n, 'clients', clients, 'hours', hours)), '{}'::jsonb)
        from (
          select public._billing_route(s.client_id) as route, count(*) as n, count(distinct s.client_id) as clients,
                 round(sum(extract(epoch from ((s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '1 day' else interval '0' end)
                                              - (s.shift_date + s.start_time))) / 3600.0)::numeric, 1) as hours
            from public.client_shifts s
           where s.tenant_id = v_tenant and s.status in ('completed','approved') and s.shift_date between v_from and current_date
             and s.start_time is not null and s.end_time is not null
             and not exists (select 1 from public.ndis_claims c where c.shift_id = s.id)
             and not exists (select 1 from public.invoices i where i.source_id = s.id and i.source_type in ('client_shift','shift') and i.deleted_at is null)
             and not exists (select 1 from public.service_records sr join public.aged_care_claims a on a.service_record_id = sr.id
                              where sr.shift_id = s.id and coalesce(a.status, '') <> 'cancelled')
           group by 1) u),
    'ready', jsonb_build_object(
      'ndia_claim', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'ndia_claim', v_from, current_date)),
      'plan_managed_invoices', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'plan_managed_invoices', v_from, current_date)),
      'self_managed_invoices', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'self_managed_invoices', v_from, current_date)),
      'aged_care_statements', (select jsonb_build_object('items', count(*), 'value', coalesce(sum(amount), 0), 'clients', count(distinct client_id))
                       from public._billing_run_candidates(v_tenant, 'aged_care_statements', v_from, current_date))),
    'self_managed_overdue', (
      select jsonb_build_object('count', count(*), 'value', coalesce(sum(inv.total), 0), 'oldest_days', max(current_date - inv.due_date))
        from public.invoices inv
       where inv.tenant_id = v_tenant and inv.deleted_at is null and inv.status in ('sent','overdue')
         and inv.due_date < current_date
         and public._billing_route(public._invoice_client(inv.source_type, inv.source_id)) = 'self_managed'),
    'exceptions', jsonb_build_object(
      'rejected_claims', (select count(*) from public.ndis_claims where tenant_id = v_tenant and status = 'rejected')
                       + (select count(*) from public.aged_care_claims where tenant_id = v_tenant and status = 'rejected'),
      'disputed_invoices', (select count(*) from public.invoices where tenant_id = v_tenant and deleted_at is null and status in ('disputed','hold','rejected')),
      'clients_without_funding_type', (select count(*) from public.clients where tenant_id = v_tenant and coalesce(segment, 'ndis') = 'ndis'
                                         and plan_management_type is null and coalesce(status, 'active') = 'active'))
  );
end; $$;
revoke all on function public.billing_ops_overview() from public, anon;
grant execute on function public.billing_ops_overview() to authenticated;

create or replace function public.create_billing_run(_type text, _from date, _to date, _notes text default null)
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid := public._billing_staff_tenant(); v_id uuid; v_items int; v_clients int; v_value numeric;
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_tenant is null then raise exception 'not_authorised'; end if;
  if _type not in ('ndia_claim','plan_managed_invoices','self_managed_invoices','aged_care_statements') then raise exception 'invalid_run_type'; end if;
  if _from is null or _to is null or _to < _from then raise exception 'invalid_period'; end if;
  if _to > current_date then raise exception 'period_in_future'; end if;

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
end; $$;
revoke all on function public.create_billing_run(text, date, date, text) from public, anon;
grant execute on function public.create_billing_run(text, date, date, text) to authenticated;

create or replace function public.set_billing_run_status(_run_id uuid, _status text, _notes text default null)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_tenant uuid := public._billing_staff_tenant(); r record;
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_tenant is null then raise exception 'not_authorised'; end if;
  select * into r from public.billing_runs where id = _run_id for update;
  if r.id is null or r.tenant_id <> v_tenant then raise exception 'not_found'; end if;
  if _status not in ('queued','sent','completed','exceptions','cancelled') then raise exception 'invalid_status'; end if;
  if r.status in ('completed','cancelled') then raise exception 'run_closed'; end if;
  if _status = 'cancelled' and r.status <> 'queued' then raise exception 'only_queued_can_be_cancelled'; end if;
  if not ((r.status = 'queued' and _status in ('sent','cancelled'))
          or (r.status = 'sent' and _status in ('completed','exceptions'))
          or (r.status = 'exceptions' and _status in ('sent','completed'))) then
    raise exception 'invalid_transition';
  end if;
  update public.billing_runs set status = _status, notes = coalesce(nullif(btrim(_notes), ''), notes), updated_at = now() where id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, auth.uid(), 'billing_run_status', 'billing_run', r.id, jsonb_build_object('status', r.status), jsonb_build_object('status', _status));
end; $$;
revoke all on function public.set_billing_run_status(uuid, text, text) from public, anon;
grant execute on function public.set_billing_run_status(uuid, text, text) to authenticated;
