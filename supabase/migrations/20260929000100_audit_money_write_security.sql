-- Audit batch 1: money / claims integrity and database write security.
--
-- 1. Money-table writes are restricted to staff. Every finance, payroll, claim, price and credential
--    table below had ONE permissive `FOR ALL` policy that only checked the tenant, so any tenant
--    member (a support worker, a viewer) could insert/update/delete invoices, payments, payroll runs,
--    NDIS claims, price guides and award rates straight through PostgREST. RESTRICTIVE policies now
--    require a staff role (manager / company_admin / platform_admin) for INSERT, UPDATE and DELETE;
--    credential/config tables require company_admin or platform_admin. SELECT is unchanged.
--    SECURITY DEFINER RPCs (bill_completed_shift, worker_mobile_*, the PM/SC/sub RPCs) run as the
--    function owner, which bypasses RLS, so worker-mobile, entity and portal flows keep working.
-- 2. Worker web shift completion bills through the server chain (bill_my_completed_shift) instead
--    of writing invoices/claims directly from the browser (which workers can no longer do).
-- 3. Sales "Confirm order" / Purchase "Receive goods": the RPCs derive the caller from auth.uid(),
--    check role + tenant, allocate a collision-free invoice number, and are granted to authenticated.
-- 4. NDIS "Submit claims" / "Generate invoice" are one atomic RPC (invoice_ndis_claims).
-- 5. Shift invoice generator bills through bill_completed_shift (one invoice per shift, the same
--    dedupe key as the automatic path) and refuses unpriced shifts (bill_selected_shifts).
-- 6. release_contractor_faults is tenant-scoped and refuses releasing your own provider's holds.
-- 7. National reference data (SaH classification budgets, public holidays) is platform_admin only.
-- 8. Worker invite code issue/verify + set_pin are service_role only (the edge function uses them).
-- 9. ensure_pm_invoice_review is no longer callable directly; request_pm_invoice_review checks the
--    caller's role and tenant.
-- 10. The last company_admin of a tenant cannot be removed; manual payslips cannot be duplicated;
--     billing_grace_period gets a fixed search_path.

-- ---------------------------------------------------------------------------------------------
-- 1. Staff-only writes on money tables
-- ---------------------------------------------------------------------------------------------
do $$
declare
  t text;
  staff_tables text[] := array[
    'invoices', 'invoice_items', 'invoice_line_items', 'invoice_adjustments', 'invoice_settings',
    'payments', 'payroll_runs', 'payroll_entries', 'payslips', 'super_records', 'super_batches',
    'payroll_payment_batches', 'payroll_bank_sessions', 'ndis_claims', 'ndis_price_guide',
    'hcp_price_guide', 'schads_pay_rates', 'funding_buckets', 'bank_accounts',
    'coordinator_billing_entries', 'tenant_ccss_credentials'];
  admin_tables text[] := array['role_permissions', 'api_keys', 'ip_allowlists'];
  cond text;
begin
  foreach t in array staff_tables || admin_tables loop
    if to_regclass('public.' || t) is null then
      raise exception 'money write guard: table public.% does not exist', t;
    end if;
    cond := case when t = any(admin_tables)
                 then '(public.has_role(auth.uid(), ''company_admin''::public.app_role) or public.has_role(auth.uid(), ''platform_admin''::public.app_role))'
                 else 'public.is_tenant_staff(auth.uid())' end;
    execute format('drop policy if exists staff_write_insert on public.%I', t);
    execute format('drop policy if exists staff_write_update on public.%I', t);
    execute format('drop policy if exists staff_write_delete on public.%I', t);
    execute format('create policy staff_write_insert on public.%I as restrictive for insert to authenticated with check (%s)', t, cond);
    execute format('create policy staff_write_update on public.%I as restrictive for update to authenticated using (%s) with check (%s)', t, cond, cond);
    execute format('create policy staff_write_delete on public.%I as restrictive for delete to authenticated using (%s)', t, cond);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 2. Worker web: bill a shift I delivered through the server chain
-- ---------------------------------------------------------------------------------------------
create or replace function public.bill_my_completed_shift(_shift_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  s record;
  v_emp uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  select cs.id, cs.tenant_id, cs.employee_id into s from public.client_shifts cs where cs.id = _shift_id;
  if s.id is null or s.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'Shift not found' using errcode = 'P0002';
  end if;
  if not public.is_tenant_staff(v_uid) then
    v_emp := public.my_employee_id();
    if v_emp is null or s.employee_id is distinct from v_emp then
      raise exception 'You can only send your own shifts for billing' using errcode = '42501';
    end if;
  end if;
  return public.bill_completed_shift(_shift_id, v_uid);
end;
$$;
revoke all on function public.bill_my_completed_shift(uuid) from public, anon;
grant execute on function public.bill_my_completed_shift(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 5. Shift invoice generator: staff bill selected completed shifts through the canonical chain
-- ---------------------------------------------------------------------------------------------
create or replace function public.bill_selected_shifts(_shift_ids uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_ids uuid[];
  v_found int;
  v_unpriced text;
  v_id uuid;
  v_res jsonb;
  v_results jsonb := '[]'::jsonb;
  v_billed int := 0;
  v_skipped int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'Only managers and admins can invoice shifts' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select array_agg(distinct x) into v_ids from unnest(_shift_ids) x where x is not null;
  if coalesce(array_length(v_ids, 1), 0) = 0 then raise exception 'Select at least one shift'; end if;

  select count(*) into v_found from public.client_shifts where id = any(v_ids) and tenant_id = v_tenant;
  if v_found <> array_length(v_ids, 1) then
    raise exception 'Some selected shifts were not found in your organisation' using errcode = 'P0002';
  end if;

  -- Never bill at an invented rate: refuse the whole batch while any selected shift has no price.
  select string_agg(format('%s on %s', coalesce(c.name, 'participant'), cs.shift_date), '; ' order by cs.shift_date)
    into v_unpriced
  from public.client_shifts cs left join public.clients c on c.id = cs.client_id
  where cs.id = any(v_ids) and coalesce(cs.unit_price, 0) <= 0;
  if v_unpriced is not null then
    raise exception 'UNPRICED_SHIFTS: these shifts have no price set, so nothing was invoiced: %', v_unpriced
      using errcode = 'P0001', hint = 'Set the support item / price on each shift (NDIS price guide), then invoice again.';
  end if;

  foreach v_id in array v_ids loop
    v_res := public.bill_completed_shift(v_id, v_uid);
    if coalesce((v_res->>'billed')::boolean, false) and not coalesce((v_res->>'existing')::boolean, false) then
      v_billed := v_billed + 1;
    else
      v_skipped := v_skipped + 1;
    end if;
    v_results := v_results || jsonb_build_object('shift_id', v_id) || v_res;
  end loop;

  return jsonb_build_object('billed', v_billed, 'not_billed', v_skipped, 'results', v_results);
end;
$$;
revoke all on function public.bill_selected_shifts(uuid[]) from public, anon;
grant execute on function public.bill_selected_shifts(uuid[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 3. Sales "Confirm order" / Purchase "Receive goods"
--    The caller is auth.uid() (the _user_id argument is only honoured for service_role callers,
--    which have no auth.uid()). Staff only, own tenant only, row-locked, collision-free numbering.
-- ---------------------------------------------------------------------------------------------
create or replace function public.confirm_sales_order(_order_id uuid, _user_id uuid)
returns json
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_actor uuid;
  v_order record;
  v_item record;
  v_invoice_id uuid;
  v_invoice_number text;
  v_tenant_id uuid;
  v_subtotal numeric := 0;
  v_moves int := 0;
begin
  select * into v_order from public.sales_orders where id = _order_id and deleted_at is null for update;
  if not found then raise exception 'Order not found'; end if;

  if v_uid is not null then
    if not public.is_tenant_staff(v_uid) then
      raise exception 'Only managers and admins can confirm orders' using errcode = '42501';
    end if;
    if v_order.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
      raise exception 'Order not found' using errcode = 'P0002';
    end if;
    v_actor := v_uid;
  else
    v_actor := _user_id;
  end if;

  if v_order.status::text <> 'draft' then
    raise exception 'Order must be in draft status to confirm (it is %)', v_order.status;
  end if;
  v_tenant_id := v_order.tenant_id;

  update public.sales_orders set status = 'confirmed', updated_at = now() where id = _order_id;

  for v_item in select * from public.sales_order_items where order_id = _order_id loop
    insert into public.stock_movements (tenant_id, product_id, type, quantity, reference, created_by, order_id)
    values (v_tenant_id, v_item.product_id, 'out', v_item.quantity, 'SO:' || v_order.order_number, v_actor, _order_id);
    update public.products set stock_qty = stock_qty - v_item.quantity, updated_at = now() where id = v_item.product_id;
    v_subtotal := v_subtotal + coalesce(v_item.subtotal, 0);
    v_moves := v_moves + 1;
  end loop;
  if v_subtotal = 0 then v_subtotal := coalesce(v_order.total, 0); end if;

  v_invoice_number := public.next_invoice_number(v_tenant_id, 'INV');
  insert into public.invoices (tenant_id, partner_id, invoice_number, subtotal, tax_amount, total,
    due_date, created_by, source_type, source_id, order_id)
  values (v_tenant_id, v_order.partner_id, v_invoice_number, v_subtotal, 0, v_subtotal,
    (current_date + interval '30 days')::date, v_actor, 'sales_order', _order_id, _order_id)
  returning id into v_invoice_id;

  update public.sales_orders set invoice_id = v_invoice_id, updated_at = now() where id = _order_id;

  insert into public.activities (tenant_id, entity_type, entity_id, activity_type, summary, created_by)
  values (v_tenant_id, 'sales_order', _order_id, 'note',
          'Order confirmed. Invoice ' || v_invoice_number || ' created. Stock movements generated.', v_actor);

  return json_build_object('invoice_id', v_invoice_id, 'invoice_number', v_invoice_number,
                           'stock_movements_created', v_moves);
end;
$$;
revoke all on function public.confirm_sales_order(uuid, uuid) from public, anon;
grant execute on function public.confirm_sales_order(uuid, uuid) to authenticated, service_role;

create or replace function public.receive_purchase_order(_order_id uuid, _user_id uuid)
returns json
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_actor uuid;
  v_order record;
  v_item record;
  v_invoice_id uuid;
  v_invoice_number text;
  v_tenant_id uuid;
  v_subtotal numeric := 0;
  v_items int := 0;
begin
  select * into v_order from public.purchase_orders where id = _order_id and deleted_at is null for update;
  if not found then raise exception 'Purchase order not found'; end if;

  if v_uid is not null then
    if not public.is_tenant_staff(v_uid) then
      raise exception 'Only managers and admins can receive goods' using errcode = '42501';
    end if;
    if v_order.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
      raise exception 'Purchase order not found' using errcode = 'P0002';
    end if;
    v_actor := v_uid;
  else
    v_actor := _user_id;
  end if;

  if v_order.status::text not in ('confirmed', 'sent') then
    raise exception 'Order must be confirmed or sent to receive (it is %)', v_order.status;
  end if;
  v_tenant_id := v_order.tenant_id;

  update public.purchase_orders set status = 'received', updated_at = now() where id = _order_id;

  for v_item in select * from public.purchase_order_items where order_id = _order_id loop
    if v_item.product_id is not null then
      insert into public.stock_movements (tenant_id, product_id, type, quantity, reference, created_by, order_id)
      values (v_tenant_id, v_item.product_id, 'in', v_item.quantity, 'PO:' || v_order.order_number, v_actor, null);
      update public.products set stock_qty = stock_qty + v_item.quantity, updated_at = now() where id = v_item.product_id;
    end if;
    v_subtotal := v_subtotal + coalesce(v_item.subtotal, 0);
    v_items := v_items + 1;
  end loop;
  if v_subtotal = 0 then v_subtotal := coalesce(v_order.total, 0); end if;

  v_invoice_number := public.next_invoice_number(v_tenant_id, 'BILL');
  insert into public.invoices (tenant_id, partner_id, invoice_number, subtotal, tax_amount, total,
    due_date, created_by, source_type, source_id, invoice_type)
  values (v_tenant_id, v_order.partner_id, v_invoice_number, v_subtotal, 0, v_subtotal,
    (current_date + interval '30 days')::date, v_actor, 'purchase_order', _order_id, 'vendor_bill')
  returning id into v_invoice_id;

  update public.purchase_orders set status = 'billed', updated_at = now() where id = _order_id;

  insert into public.activities (tenant_id, entity_type, entity_id, activity_type, summary, created_by)
  values (v_tenant_id, 'purchase_order', _order_id, 'note',
          'Goods received. Vendor bill ' || v_invoice_number || ' created. Stock updated.', v_actor);

  return json_build_object('invoice_id', v_invoice_id, 'invoice_number', v_invoice_number,
                           'items_received', v_items);
end;
$$;
revoke all on function public.receive_purchase_order(uuid, uuid) from public, anon;
grant execute on function public.receive_purchase_order(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 4. NDIS claims: invoice (and optionally submit) selected draft claims in ONE transaction.
--    Claims that already carry a live invoice (e.g. auto-drafted from a completed shift, which the
--    shift invoice already bills) are NOT invoiced a second time. Status flips last, so a claim is
--    never "submitted" without its invoice.
-- ---------------------------------------------------------------------------------------------
create or replace function public.invoice_ndis_claims(_claim_ids uuid[], _submit boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_ids uuid[];
  v_found int;
  v_bad text;
  r record;
  v_inv uuid;
  v_num text;
  v_invoices jsonb := '[]'::jsonb;
  v_already int := 0;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'Only managers and admins can invoice or submit NDIS claims' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select array_agg(distinct x) into v_ids from unnest(_claim_ids) x where x is not null;
  if coalesce(array_length(v_ids, 1), 0) = 0 then raise exception 'Select at least one claim'; end if;

  perform 1 from public.ndis_claims where id = any(v_ids) for update;
  select count(*) into v_found from public.ndis_claims where id = any(v_ids) and tenant_id = v_tenant;
  if v_found <> array_length(v_ids, 1) then
    raise exception 'Some selected claims were not found in your organisation' using errcode = 'P0002';
  end if;

  select string_agg(format('%s %s (%s)', c.support_item_number, coalesce(c.supports_delivered_from, c.claim_date), coalesce(c.status, 'no status')), '; ')
    into v_bad
  from public.ndis_claims c where c.id = any(v_ids) and coalesce(c.status, 'draft') <> 'draft';
  if v_bad is not null then
    raise exception 'Only draft claims can be %: %', case when _submit then 'submitted' else 'invoiced' end, v_bad;
  end if;

  select count(*) into v_already
  from public.ndis_claims c join public.invoices i on i.id = c.invoice_id and i.deleted_at is null
  where c.id = any(v_ids);
  if not _submit and v_already > 0 then
    select string_agg(format('%s %s (invoice %s)', c.support_item_number, coalesce(c.supports_delivered_from, c.claim_date), i.invoice_number), '; ')
      into v_bad
    from public.ndis_claims c join public.invoices i on i.id = c.invoice_id and i.deleted_at is null
    where c.id = any(v_ids);
    raise exception 'These claims are already invoiced: %', v_bad;
  end if;

  for r in
    select c.client_id, min(c.id::text)::uuid as anchor, sum(coalesce(c.total, 0)) as total,
           count(*) as n, array_agg(c.id) as ids, max(cl.name) as client_name
    from public.ndis_claims c
    left join public.invoices i on i.id = c.invoice_id and i.deleted_at is null
    left join public.clients cl on cl.id = c.client_id
    where c.id = any(v_ids) and i.id is null
    group by c.client_id
  loop
    v_num := public.next_invoice_number(v_tenant, 'NDIS');
    insert into public.invoices (tenant_id, invoice_number, subtotal, tax_amount, total, status, due_date,
                                 created_by, source_type, source_id, reference, notes)
    values (v_tenant, v_num, r.total, 0, r.total, 'draft', current_date + 14,
            v_uid, 'ndis_claim', r.anchor, r.client_name,
            format('NDIS claims for %s: %s item(s)', coalesce(r.client_name, 'participant'), r.n))
    returning id into v_inv;

    insert into public.invoice_items (invoice_id, description, quantity, unit_price, total)
    select v_inv,
           format('NDIS %s — %s', c.support_item_number, coalesce(c.supports_delivered_from, c.claim_date)),
           coalesce(c.quantity, 0), coalesce(c.unit_price, 0), coalesce(c.total, 0)
    from public.ndis_claims c where c.id = any(r.ids);

    insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price, tax_rate,
                                           service_date, sort_order, support_item_number)
    select v_tenant, v_inv, format('NDIS %s', c.support_item_number), coalesce(c.quantity, 0),
           coalesce(c.unit_price, 0), 0, coalesce(c.supports_delivered_from, c.claim_date),
           row_number() over (order by coalesce(c.supports_delivered_from, c.claim_date), c.id)::int,
           c.support_item_number
    from public.ndis_claims c where c.id = any(r.ids);

    update public.ndis_claims set invoice_id = v_inv, updated_at = now() where id = any(r.ids);
    v_invoices := v_invoices || jsonb_build_object('invoice_id', v_inv, 'invoice_number', v_num,
                                                   'total', r.total, 'claims', r.n);
  end loop;

  if _submit then
    update public.ndis_claims set status = 'submitted', submitted_at = now(), updated_at = now()
    where id = any(v_ids);
  end if;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, case when _submit then 'ndis_claims_submitted' else 'ndis_claims_invoiced' end,
          'ndis_claims', null,
          jsonb_build_object('claim_ids', to_jsonb(v_ids), 'invoices', v_invoices, 'already_invoiced', v_already));

  return jsonb_build_object('claim_count', array_length(v_ids, 1), 'invoices', v_invoices,
                            'invoice_count', jsonb_array_length(v_invoices),
                            'already_invoiced', v_already, 'submitted', _submit);
end;
$$;
revoke all on function public.invoice_ndis_claims(uuid[], boolean) from public, anon;
grant execute on function public.invoice_ndis_claims(uuid[], boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 6. release_contractor_faults: own tenant only; never your own provider
-- ---------------------------------------------------------------------------------------------
create or replace function public.release_contractor_faults(_provider uuid, _note text default null)
returns integer
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_platform boolean;
  v_tenant uuid;
  v_n int;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)
          or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'forbidden';
  end if;
  v_platform := public.has_role(v_uid, 'platform_admin'::app_role);
  v_tenant := public.get_user_tenant_id(v_uid);

  -- A subcontractor (or anyone acting for it) must never clear its own compliance holds.
  if exists (
    select 1 from public.business_entities b
    where b.provider_id = _provider
      and (b.own_tenant_id = v_tenant
           or exists (select 1 from public.business_entity_members m
                      where m.entity_id = b.id and m.user_id = v_uid and m.active))
  ) or exists (
    select 1 from public.employees e where e.user_id = v_uid and e.provider_id = _provider and e.deleted_at is null
  ) then
    raise exception 'You cannot release compliance holds on your own organisation' using errcode = '42501';
  end if;

  update public.contractor_compliance_faults
     set resolved_at = now(), resolved_by = v_uid,
         detail = coalesce(detail, '') || case when _note is not null then ' | released: ' || _note else '' end
   where provider_id = _provider and resolved_at is null
     and (v_platform or tenant_id = v_tenant);
  get diagnostics v_n = row_count;

  update public.provider_remittances set status = 'pending', updated_at = now()
   where provider_id = _provider and status = 'held'
     and (v_platform or tenant_id = v_tenant);
  return v_n;
end;
$$;
revoke all on function public.release_contractor_faults(uuid, text) from public, anon;
grant execute on function public.release_contractor_faults(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 7. National reference data: platform_admin only
-- ---------------------------------------------------------------------------------------------
create or replace function public.load_sah_classification_budget(_classification integer, _effective_from date,
  _quarterly_budget numeric, _care_management_pct numeric default 10)
returns void
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not public.has_role(v_uid, 'platform_admin'::app_role) then
    raise exception 'not authorised: Support at Home classification budgets are national reference data (platform admin only)'
      using errcode = '42501';
  end if;
  if _classification not between 1 and 8 then raise exception 'classification must be 1..8'; end if;
  if _quarterly_budget is null or _quarterly_budget <= 0 then raise exception 'quarterly_budget must be > 0'; end if;
  insert into public.sah_classification_budgets (classification, effective_from, quarterly_budget, care_management_pct, source, verified_at, verified_source)
  values (_classification, _effective_from, _quarterly_budget, coalesce(_care_management_pct, 10), 'operator', now(), 'operator-loaded (verify vs health.gov.au)')
  on conflict (classification, effective_from)
  do update set quarterly_budget = excluded.quarterly_budget, care_management_pct = excluded.care_management_pct, verified_at = now();
end;
$$;

drop policy if exists ph_admin_write on public.public_holidays;
create policy ph_admin_write on public.public_holidays
  for all to authenticated
  using (public.has_role(auth.uid(), 'platform_admin'::app_role))
  with check (public.has_role(auth.uid(), 'platform_admin'::app_role));

-- ---------------------------------------------------------------------------------------------
-- 8. Worker invite verification is service_role only. `revoke ... from public` never removed the
--    default authenticated grant, so any logged-in user could store their own code hash and then
--    "verify" it without the SMS, and read the worker's phone number.
-- ---------------------------------------------------------------------------------------------
revoke all on function public.worker_mobile_invite_code_issue(text, text) from public, anon, authenticated;
revoke all on function public.worker_mobile_invite_code_verify(text, text) from public, anon, authenticated;
revoke all on function public.worker_mobile_set_pin(text, text) from public, anon, authenticated;
grant execute on function public.worker_mobile_invite_code_issue(text, text) to service_role;
grant execute on function public.worker_mobile_invite_code_verify(text, text) to service_role;
grant execute on function public.worker_mobile_set_pin(text, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- 9. PM invoice review queue: the internal worker is no longer callable by clients; the client
--    entry point checks the caller is staff of the invoice's tenant. Internal SECURITY DEFINER
--    callers (bill_completed_shift, record_pm_invoice_decision, convert_pm_intake_to_invoice,
--    review_subcontractor_claim) run as the owner and keep their EXECUTE.
-- ---------------------------------------------------------------------------------------------
revoke all on function public.ensure_pm_invoice_review(uuid) from public, anon, authenticated;
grant execute on function public.ensure_pm_invoice_review(uuid) to service_role;

create or replace function public.request_pm_invoice_review(_invoice_id uuid)
returns uuid
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'Only managers and admins can queue invoices for plan-manager review' using errcode = '42501';
  end if;
  select tenant_id into v_tenant from public.invoices where id = _invoice_id and deleted_at is null;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'Invoice not found' using errcode = 'P0002';
  end if;
  return public.ensure_pm_invoice_review(_invoice_id);
end;
$$;
revoke all on function public.request_pm_invoice_review(uuid) from public, anon;
grant execute on function public.request_pm_invoice_review(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 10a. Never remove a tenant's last company_admin (self-lockout). Applies to user sessions only:
--      service-role / cascade deletes (auth user removal, tenant teardown) have no auth.uid().
-- ---------------------------------------------------------------------------------------------
create or replace function public.tg_keep_last_company_admin()
returns trigger
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  v_tenant uuid;
  v_left int;
begin
  if auth.uid() is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if old.role <> 'company_admin'::app_role then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'UPDATE' and new.role = 'company_admin'::app_role and new.user_id = old.user_id then
    return new;
  end if;
  select tenant_id into v_tenant from public.profiles where id = old.user_id;
  if v_tenant is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  select count(*) into v_left
  from public.user_roles ur join public.profiles p on p.id = ur.user_id
  where p.tenant_id = v_tenant and ur.role = 'company_admin'::app_role and ur.id <> old.id;
  if v_left = 0 then
    raise exception 'LAST_COMPANY_ADMIN: this is the organisation''s only company admin. Make someone else a company admin first.'
      using errcode = '23514';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function public.tg_keep_last_company_admin() from public, anon, authenticated;

drop trigger if exists trg_keep_last_company_admin on public.user_roles;
create trigger trg_keep_last_company_admin
  before delete or update of role, user_id on public.user_roles
  for each row execute function public.tg_keep_last_company_admin();

-- ---------------------------------------------------------------------------------------------
-- 10b. One manual payslip per employee per period (prod has 0 payslip rows, so this is safe).
-- ---------------------------------------------------------------------------------------------
create unique index if not exists uq_payslips_employee_period
  on public.payslips (tenant_id, employee_id, period_start, period_end);

-- ---------------------------------------------------------------------------------------------
-- 10c. Advisor: function_search_path_mutable
-- ---------------------------------------------------------------------------------------------
alter function public.billing_grace_period() set search_path = pg_catalog;
