-- Conform the three new plan-management tables to the house auditor pattern.
--
-- The tables shipped with a single RESTRICTIVE `for all` policy. That is wrong in two ways, both
-- caught by running _tables_missing_auditor_block() straight after applying them:
--
--  1. `for all` includes SELECT, so it blocked auditors from READING payment runs and received
--     invoices. Reading the financial record is precisely an auditor's job; the pattern is to
--     stop them writing, not looking.
--  2. The CI gate matches on the three policy NAMES (auditor_no_insert / _update / _delete), so a
--     differently-shaped equivalent still reads as an unprotected table and fails the build.
--
-- Same predicate as everywhere else: current_user_is_auditor().

drop policy if exists pm_invoice_intake_no_auditor_write on public.pm_invoice_intake;
drop policy if exists pm_payment_batches_no_auditor_write on public.pm_payment_batches;
drop policy if exists pm_payment_batch_items_no_auditor_write on public.pm_payment_batch_items;

do $$
declare t text;
begin
  foreach t in array array['pm_invoice_intake','pm_payment_batches','pm_payment_batch_items'] loop
    execute format(
      'drop policy if exists auditor_no_insert on public.%I;
       create policy auditor_no_insert on public.%I as restrictive for insert to authenticated
         with check (not public.current_user_is_auditor());', t, t);
    execute format(
      'drop policy if exists auditor_no_update on public.%I;
       create policy auditor_no_update on public.%I as restrictive for update to authenticated
         using (not public.current_user_is_auditor());', t, t);
    execute format(
      'drop policy if exists auditor_no_delete on public.%I;
       create policy auditor_no_delete on public.%I as restrictive for delete to authenticated
         using (not public.current_user_is_auditor());', t, t);
  end loop;
end $$;
