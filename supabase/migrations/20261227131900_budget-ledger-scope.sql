-- Q38: a participant's budget ledger, invoices and invoice lines are read by office staff and office readers only.
--
-- budget_ledger, invoices and invoice_line_items had only the tenant-wide select (any login of the organisation,
-- a support worker not rostered with the participant included). Since the Support at Home subsidy debit (20261224003700,
-- S03), the ledger amount next to the invoice line's gross reveals the participant's contribution percentage, and so
-- their means-test class — the fact budget_ledger_pricing is locked away for exactly this reason.
--
-- The fix is additive: the tenant-wide permissive policies stay, and a restrictive SELECT policy on each table ANDs
-- Q72's office-readers test (_reads_every_client: staff, office readers, auditors) into every read. Workers see none
-- (no worker screen reads these tables; portals read through their own security-definer RPCs, RLS-free).
-- Writes are untouched.
--
-- One second-order effect repaired here: invoice_items' permissive policy proves its invoice reference by selecting
-- public.invoices as the caller. Under the new invoice read scope a worker's write would lose sight of the invoice
-- and be refused for the wrong reason. The check now runs through _invoice_in_my_tenant, a security-definer helper
-- with the same test, so invoice_items' write behaviour is exactly as before.

set lock_timeout = '10s';

create or replace function public._invoice_in_my_tenant(_invoice_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.invoices i
                  where i.id = _invoice_id and i.tenant_id = public.get_user_tenant_id(auth.uid()))
$$;
revoke all on function public._invoice_in_my_tenant(uuid) from public, anon;
grant execute on function public._invoice_in_my_tenant(uuid) to authenticated, service_role;
comment on function public._invoice_in_my_tenant(uuid) is
  'Q38: whether the invoice is in the caller''s organisation, for write policies that prove an invoice reference. Security definer so the check sees the invoice regardless of the caller''s invoice read scope.';

drop policy if exists "Tenant isolation" on public.invoice_items;
create policy "Tenant isolation" on public.invoice_items
  for all to authenticated
  using (public._invoice_in_my_tenant(invoice_id))
  with check (public._invoice_in_my_tenant(invoice_id));

-- client_write_tie_gaps (G3) reads the reference invoice_id -> invoices out of the policy text: a call into a
-- definer helper alone reads as an untied write. The tie below is the recognized helper, a tautology (the invoice
-- matches its own tenant, so it never refuses anything the other checks admit) that puts the reference in the
-- restrictive tie map.
drop policy if exists same_tenant_refs_insert on public.invoice_items;
create policy same_tenant_refs_insert on public.invoice_items as restrictive for insert to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.invoices'::regclass, invoice_id)
        and public.ref_in_tenant_of('public.invoices'::regclass, invoice_id, 'public.invoices'::regclass, invoice_id));

drop policy if exists same_tenant_refs_update on public.invoice_items;
create policy same_tenant_refs_update on public.invoice_items as restrictive for update to authenticated
  with check (public.ref_in_tenant_of('public.products'::regclass, product_id, 'public.invoices'::regclass, invoice_id)
        and public.ref_in_tenant_of('public.invoices'::regclass, invoice_id, 'public.invoices'::regclass, invoice_id));

create policy budget_ledger_staff_select on public.budget_ledger
  as restrictive for select to authenticated
  using (public._reads_every_client());

create policy invoices_staff_select on public.invoices
  as restrictive for select to authenticated
  using (public._reads_every_client());

create policy invoice_line_items_staff_select on public.invoice_line_items
  as restrictive for select to authenticated
  using (public._reads_every_client());

-- invoice_items is the legacy mirror every billing path writes next to invoice_line_items (same description,
-- quantity and prices); without this the gross a worker is refused above reads back out of the mirror. A SELECT
-- restrictive cannot touch writes, and the permissive policy is now definer-safe, so this breaks no write path.
-- (Side effect of the definer helper, accepted: a viewer who cannot READ a payroll bill can still write rows tied
-- to it, as before Q38; the tenant test is unchanged.)
create policy invoice_items_staff_select on public.invoice_items
  as restrictive for select to authenticated
  using (public._reads_every_client());
