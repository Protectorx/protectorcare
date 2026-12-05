-- Leave and attendance writes: only the approvers, or the worker on their own open record (gap NEW-staff-employee-11).
--
-- WHAT WAS WRONG. leave_requests and attendances are admitted by the permissive "Tenant isolation" policy (any login
-- whose profile names the tenant) and narrowed by the restrictive pair from 20260723070000_worker_scoped_rls_sweep.sql:
--
--   worker_self_scope  USING / CHECK (is_tenant_staff(uid) OR my_employee_id() IS NULL OR employee_id = my_employee_id())
--   worker_no_delete   USING         (is_tenant_staff(uid) OR my_employee_id() IS NULL)
--
-- plus, on leave_requests, leave_no_self_approve (20260723140000), whose WITH CHECK has the same middle branch. That
-- branch means "not a worker, so worker scoping does not apply" - and my_employee_id() is NULL for every login that is
-- not linked to an employees row: a viewer, an `employee` login HR has not linked yet, a partner. For all of them every
-- restrictive policy passed, so through the API they could approve or reject any leave request in the organisation
-- (status, reviewed_by), create one for anyone - already approved - and delete any; and check out, rewrite (worked_hours
-- feeds payroll-engine) or delete any attendance. 20260924130000_batchC_security.sql closed the same fall-through on
-- employees only. Production carries exactly these policies (read from pg_policies before this was written).
--
-- WHO MAY WRITE, after this migration (reads are not changed - see the end of this comment):
--   leave_requests
--     * tenant staff (is_tenant_staff: manager, company_admin, platform_admin - the roles review_leave and the Leave
--       approvals flow admit; a viewer is not staff): any write in their own tenant, as before.
--     * a worker (a login linked to an employees row): creates their own request, pending and with no reviewer
--       (TimeOff "New Request"); edits their own request while it is pending; withdraws it - pending -> rejected,
--       naming themselves or no one as reviewer (TimeOff's cross on their own row, the only withdraw path the app
--       has: leave_status has no 'cancelled'). They cannot approve, set another reviewer, reopen or change a request
--       that is no longer pending, move it to another employee, or delete it.
--     * everyone else (viewer, unlinked employee, partner, ...): no insert, update or delete.
--   attendances
--     * tenant staff: any write in their own tenant, as before (Attendances page, ClientManagement's AttendanceTab).
--     * a worker: checks themselves in (an open record: check_out NULL), and edits / checks out their own record only
--       while it is open. A closed record is the payroll source; only staff change it. No delete.
--       On a worker's own write the server keeps the clock (tg_attendances_worker_clock, below): a check-in is stamped
--       now() with worked_hours 0; a check-out is stamped now() and worked_hours is calculated from check_in and
--       check_out (rounded to 2 places, as Attendances.tsx does); a worker cannot move the check-in of a record or set
--       worked_hours on an open one. Without this a worker could check out claiming any worked_hours, backdate the
--       check-in of their open record, or check in "30 days ago" and close it - and payroll-engine pays closed
--       attendances on worked_hours. Attendances.tsx sends the browser's own clock for both times and its own hours,
--       so the screen behaves as before (the stored values come from the server's clock instead).
--     * everyone else: no insert, update or delete.
--
-- HOW. The existing policies are kept (none is loosened); new RESTRICTIVE policies are ANDed onto them:
--   worker_write_scope_insert / worker_write_scope_update on both tables, and worker_no_delete re-created on both
--   without the middle branch (the batch C shape). The new names sort after same_tenant_refs_* and worker_self_scope,
--   so where an existing policy already refused a row it still reports first.
--   The UPDATE policies keep "my_employee_id() IS NULL" in USING on purpose, and only there: it lets an unlinked
--   caller's UPDATE reach the row so that WITH CHECK - which has no such branch - refuses it with an error (42501,
--   "You don't have permission ..." in reportSaveError) instead of a silent 0-row update that the Time Off and
--   Attendances screens would report as success. No row can pass that WITH CHECK for such a caller.
--
-- CALLERS, each checked (src/**, supabase/functions/**, production's definer functions):
--   * TimeOff.tsx: create (worker own, staff any) - allowed; tick / cross by staff - allowed; cross by a worker on
--     their own pending request - allowed (withdraw); tick or cross by a viewer - now refused with an error.
--   * HR.tsx (MANAGER_ROLES), approval-completions.ts finaliseApproval('leave') (the approver of a manager /
--     company_admin / platform_admin step; an auditor step was already refused by auditor_no_update) - staff, allowed.
--   * review_leave, request_leave, worker_mobile_request_leave(__pre_br1), act_on_approval, start_approval_workflow,
--     close_approval_for_entity: SECURITY DEFINER owned by postgres (BYPASSRLS), unaffected by any policy here.
--   * Attendances.tsx: check-in / check-out by a worker for themselves - allowed (times and hours from the server's
--     clock); by staff - allowed, values kept as sent; by a viewer - now refused with an error. AttendanceTab.tsx
--     (route gated to MANAGER_ROLES) inserts closed records - staff, values kept. No database function and no edge
--     function writes attendances (production's pg_proc and supabase/functions searched).
--   * Readers (TimeOff, LeaveBalances, PublicHolidaysPanel, AvailabilityPopover, WorkerLeaveTab, payroll-engine,
--     worker-allocation-engine, timeoff-payroll, cross-module-automation, Attendances): SELECT is unchanged.
--   * supabase/functions: no edge function writes either table; the service role bypasses RLS anyway.
--
-- NOT CHANGED, reported: SELECT still passes worker_self_scope's middle branch, so a viewer or an unlinked employee
-- reads every leave request (type included, 'fdv' among them) and every attendance in the tenant. Whether that read is
-- wanted is an owner decision; this migration fixes the writes only.

-- ---- leave_requests --------------------------------------------------------------------------------------------
drop policy if exists worker_no_delete on public.leave_requests;
create policy worker_no_delete on public.leave_requests as restrictive for delete to authenticated
  using (public.is_tenant_staff(auth.uid()));

drop policy if exists worker_write_scope_insert on public.leave_requests;
create policy worker_write_scope_insert on public.leave_requests as restrictive for insert to authenticated
  with check (
    public.is_tenant_staff(auth.uid())
    or (employee_id = public.my_employee_id()
        and status = 'pending'::public.leave_status
        and reviewed_by is null)
  );

drop policy if exists worker_write_scope_update on public.leave_requests;
create policy worker_write_scope_update on public.leave_requests as restrictive for update to authenticated
  using (
    public.is_tenant_staff(auth.uid())
    or public.my_employee_id() is null
    or (employee_id = public.my_employee_id() and status = 'pending'::public.leave_status)
  )
  with check (
    public.is_tenant_staff(auth.uid())
    or (employee_id = public.my_employee_id()
        and status in ('pending'::public.leave_status, 'rejected'::public.leave_status)
        and (reviewed_by is null or reviewed_by = auth.uid()))
  );

comment on policy worker_no_delete on public.leave_requests is
  'Restrictive: only tenant staff delete a leave request. The old "OR my_employee_id() IS NULL" branch let every '
  'unlinked login (a viewer, an unlinked employee) delete any request.';
comment on policy worker_write_scope_insert on public.leave_requests is
  'Restrictive: tenant staff create any request; a worker creates only their own, pending, with no reviewer. '
  'Everyone else creates none.';
comment on policy worker_write_scope_update on public.leave_requests is
  'Restrictive: tenant staff change any request; a worker changes only their own pending request, and may move it '
  'only to rejected (withdraw), naming themselves or no one as reviewer. USING admits an unlinked caller only so '
  'WITH CHECK refuses them loudly.';

-- ---- attendances -----------------------------------------------------------------------------------------------
drop policy if exists worker_no_delete on public.attendances;
create policy worker_no_delete on public.attendances as restrictive for delete to authenticated
  using (public.is_tenant_staff(auth.uid()));

drop policy if exists worker_write_scope_insert on public.attendances;
create policy worker_write_scope_insert on public.attendances as restrictive for insert to authenticated
  with check (
    public.is_tenant_staff(auth.uid())
    or (employee_id = public.my_employee_id() and check_out is null)
  );

drop policy if exists worker_write_scope_update on public.attendances;
create policy worker_write_scope_update on public.attendances as restrictive for update to authenticated
  using (
    public.is_tenant_staff(auth.uid())
    or public.my_employee_id() is null
    or (employee_id = public.my_employee_id() and check_out is null)
  )
  with check (
    public.is_tenant_staff(auth.uid())
    or employee_id = public.my_employee_id()
  );

comment on policy worker_no_delete on public.attendances is
  'Restrictive: only tenant staff delete an attendance. The old "OR my_employee_id() IS NULL" branch let every '
  'unlinked login delete any.';
comment on policy worker_write_scope_insert on public.attendances is
  'Restrictive: tenant staff record any attendance; a worker only checks themselves in (an open record).';
comment on policy worker_write_scope_update on public.attendances is
  'Restrictive: tenant staff change any attendance; a worker changes (checks out) only their own open record. USING '
  'admits an unlinked caller only so WITH CHECK refuses them loudly.';

-- ---- attendances: the server keeps a worker's clock ------------------------------------------------------------
-- A BEFORE INSERT OR UPDATE row trigger. It acts only on a direct client write (current_user anon / authenticated:
-- inside SECURITY DEFINER code current_user is the function's owner; the service role and cron are neither) by a
-- linked worker who is not tenant staff. Staff keep every value they send (corrections, AttendanceTab's closed
-- records). A login with no linked employees row is left to RLS, which refuses all of its writes above - so its
-- refusal stays RLS's own message. SECURITY INVOKER on purpose (as a definer, current_user would always be its owner),
-- with a pinned search_path. Named so it fires before trg_attendances_dedupe (BEFORE triggers run in name order): the
-- duplicate check must see the stamped check-in, not the one the client sent.
create or replace function public.tg_attendances_worker_clock()
returns trigger
language plpgsql
security invoker
set search_path to 'public', 'pg_catalog'
as $$
begin
  -- Server-side writers and tenant staff: values as sent.
  if current_user not in ('anon', 'authenticated') or public.is_tenant_staff(auth.uid()) then
    return new;
  end if;
  -- Not a linked worker: worker_write_scope_* refuses every write of theirs; leave it to RLS.
  if public.my_employee_id() is null then
    return new;
  end if;

  if tg_op = 'INSERT' then
    new.check_in := now();
    new.worked_hours := 0;
    return new;
  end if;

  if new.check_in is distinct from old.check_in then
    raise exception 'attendances: the check-in time is set by the server when you check in'
      using errcode = '42501';
  end if;
  if old.check_out is null and new.check_out is not null then
    new.check_out := now();
    new.worked_hours := round(extract(epoch from (new.check_out - new.check_in)) / 3600, 2);
  elsif new.worked_hours is distinct from old.worked_hours then
    raise exception 'attendances: worked hours are calculated by the server when you check out'
      using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.tg_attendances_worker_clock() from public, anon, authenticated;

comment on function public.tg_attendances_worker_clock() is
  'On a linked worker''s own direct write to attendances (not tenant staff, not server-side code): a check-in is '
  'stamped now() with worked_hours 0; a check-out is stamped now() and worked_hours = check_out - check_in in hours, '
  'rounded to 2 places; check_in never changes and worked_hours is not set on an open record. Staff, SECURITY '
  'DEFINER writers and the service role keep the values they send; unlinked logins are left to RLS.';

drop trigger if exists attendances_worker_clock on public.attendances;
create trigger attendances_worker_clock
  before insert or update on public.attendances
  for each row execute function public.tg_attendances_worker_clock();
