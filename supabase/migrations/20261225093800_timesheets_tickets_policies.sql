-- Timesheets and tickets get the permissive policies they never had (board task SEC19).
--
-- 20260309062015 created public.timesheets and public.tickets with only RESTRICTIVE policies ("Tenant isolation",
-- later the auditor_no_* blocks). With no permissive policy row level security admits no row, so no signed-in user
-- could read or write either table: the Timesheets screen and timesheet invoicing showed nothing and saved nothing
-- (production too: coordinator's read-only check of pg_policies, 2026-12-24).
--
-- public.timesheets (only src/pages/Timesheets.tsx uses it; route /timesheets, MANAGER_ROLES):
--   * staff of the organisation (is_tenant_staff: manager, company admin, platform admin) read, add and delete its
--     entries; workers, viewers, auditors and everyone else get nothing (workers' own hours are worker_timesheets);
--   * no client UPDATE at all: the screen never edits an entry, and `invoiced` is set only by
--     public.invoice_timesheet_entries (SEC18, security definer), so no client can clear the mark and bill the same
--     hours again, or change the hours of an entry once billed;
--   * an entry is added open (invoiced false), and an invoiced entry cannot be deleted (its invoice holds it);
--   * an entry's hours are 0 to 24 (a CHECK, for every writer): no NaN, negative or overflowing hours reach an invoice;
--   * the insert's references are tied to the caller's organisation (same_tenant_refs_insert, as
--     20261029150000_cross_tenant_write_ties writes them): created_by is the caller, and the employee, project and
--     task are the organisation's or none.
-- public.tickets (no screen writes it; the Helpdesk uses public.helpdesk_tickets): staff of the organisation may read
-- it; no client writes. (The report builder's "Helpdesk Tickets" source reads it, and asks for a column it does not
-- have; that source is board task Q24's.)
-- The client privileges no policy uses are revoked too (UPDATE on timesheets; INSERT, UPDATE, DELETE on tickets), so
-- a client write there is refused outright rather than matching no row.
--
-- The RESTRICTIVE "Tenant isolation" and auditor_no_* policies stay and still apply to every command.
-- Pinned by supabase/tests/timesheets_tickets_policies_regression.sql; the insert ties by
-- cross_tenant_write_ties_regression.sql's manifest.

-- ---- timesheets ----------------------------------------------------------------------------------------------------
drop policy if exists timesheets_staff_select on public.timesheets;
create policy timesheets_staff_select on public.timesheets for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));

drop policy if exists timesheets_staff_insert on public.timesheets;
create policy timesheets_staff_insert on public.timesheets for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()) and not invoiced);

drop policy if exists timesheets_staff_delete on public.timesheets;
create policy timesheets_staff_delete on public.timesheets for delete to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()) and not invoiced);

drop policy if exists same_tenant_refs_insert on public.timesheets;
create policy same_tenant_refs_insert on public.timesheets as restrictive for insert to authenticated
  with check ((created_by = auth.uid())
              and public.ref_in_tenant('public.employees'::regclass, employee_id, tenant_id)
              and public.ref_in_tenant('public.projects'::regclass, project_id, tenant_id)
              and public.ref_in_tenant('public.tasks'::regclass, task_id, tenant_id));

-- hours of one entry: 0 to 24 (NaN sorts above every number in PostgreSQL, so it fails the upper bound). Validated
-- here: no client could write the table before, so there should be no row to fail it (the PR has a pre-check).
alter table public.timesheets drop constraint if exists timesheets_hours_range;
alter table public.timesheets add constraint timesheets_hours_range check (hours >= 0 and hours <= 24) not valid;
alter table public.timesheets validate constraint timesheets_hours_range;

revoke update on table public.timesheets from anon, authenticated;

-- the list reads the organisation's entries newest first, a page at a time
create index if not exists idx_timesheets_tenant_date on public.timesheets (tenant_id, date desc, id);

-- ---- tickets -------------------------------------------------------------------------------------------------------
drop policy if exists tickets_staff_select on public.tickets;
create policy tickets_staff_select on public.tickets for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));

revoke insert, update, delete on table public.tickets from anon, authenticated;
