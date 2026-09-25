-- coordinator_assignments decides who coordinates a participant — and with it who approves job-board
-- listings (_is_participant_coordinator) and whose caseload a participant appears in. Its write
-- policy "Admins manage assignments" was FOR ALL on tenant_id only, so ANY tenant member (a support
-- worker) could assign themselves as a participant's coordinator. Nothing in the app writes this
-- table directly; staff administration is manager+.
drop policy if exists "Admins manage assignments" on public.coordinator_assignments;

create policy coordinator_assignments_manager_write on public.coordinator_assignments
  for all to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
         or public.has_role(auth.uid(), 'platform_admin'::app_role))
  )
  with check (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
         or public.has_role(auth.uid(), 'platform_admin'::app_role))
  );
