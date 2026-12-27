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

set lock_timeout = '10s';

create policy budget_ledger_staff_select on public.budget_ledger
  as restrictive for select to authenticated
  using (public._reads_every_client());

create policy invoices_staff_select on public.invoices
  as restrictive for select to authenticated
  using (public._reads_every_client());

create policy invoice_line_items_staff_select on public.invoice_line_items
  as restrictive for select to authenticated
  using (public._reads_every_client());
