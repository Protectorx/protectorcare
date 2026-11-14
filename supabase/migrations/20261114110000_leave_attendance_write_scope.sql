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
--   * Attendances.tsx: check-in / check-out by a worker for themselves - allowed; by staff - allowed; by a viewer -
--     now refused with an error. AttendanceTab.tsx (route gated to MANAGER_ROLES) inserts closed records - staff.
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
