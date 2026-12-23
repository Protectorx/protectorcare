-- Workflows and their actions are written only by those who may build workflows: a manager, a company_admin or a
-- platform_admin of the organisation.
--
-- save_workflow() has refused anyone else since 20260929020000, but it is SECURITY INVOKER and the tables' own
-- policies ("Tenant isolation", "Tenant isolation via workflow", the auditor blocks) let any other member of the
-- organisation (an employee, a viewer, a family or participant portal login) insert, change or delete workflows and
-- actions directly through the data API. Since the Rust service runs workflow events (20261224000700), such rows
-- would run: a webhook to an address of the writer's choosing with each new record, emails from the organisation's
-- sending name, notifications and tasks with the writer's text. workflow_actions has no author column, so an action
-- of a manager's workflow could be pointed elsewhere without trace.
--
-- Now each table has restrictive insert, update and delete policies that require one of those three roles, as
-- save_workflow does. Reading is unchanged. The Workflows page (a manager's screen) creates through save_workflow and
-- switches or deletes with direct writes, which managers and admins may still do. Deleting a workflow removes its
-- actions through the foreign key, as before.
--
-- The service does not rely on this alone: it runs a workflow only while its author is still a member of the
-- organisation holding one of those roles, at most save_workflow's 10 actions of it, and only the parts of an
-- action's settings save_workflow keeps (backend/src/workflows.rs).

drop policy if exists builders_only_insert on public.workflows;
create policy builders_only_insert on public.workflows as restrictive for insert to authenticated
  with check (public.has_role(auth.uid(), 'manager'::public.app_role)
              or public.has_role(auth.uid(), 'company_admin'::public.app_role)
              or public.has_role(auth.uid(), 'platform_admin'::public.app_role));

drop policy if exists builders_only_update on public.workflows;
create policy builders_only_update on public.workflows as restrictive for update to authenticated
  using (public.has_role(auth.uid(), 'manager'::public.app_role)
         or public.has_role(auth.uid(), 'company_admin'::public.app_role)
         or public.has_role(auth.uid(), 'platform_admin'::public.app_role))
  with check (public.has_role(auth.uid(), 'manager'::public.app_role)
              or public.has_role(auth.uid(), 'company_admin'::public.app_role)
              or public.has_role(auth.uid(), 'platform_admin'::public.app_role));

drop policy if exists builders_only_delete on public.workflows;
create policy builders_only_delete on public.workflows as restrictive for delete to authenticated
  using (public.has_role(auth.uid(), 'manager'::public.app_role)
         or public.has_role(auth.uid(), 'company_admin'::public.app_role)
         or public.has_role(auth.uid(), 'platform_admin'::public.app_role));

drop policy if exists builders_only_insert on public.workflow_actions;
create policy builders_only_insert on public.workflow_actions as restrictive for insert to authenticated
  with check (public.has_role(auth.uid(), 'manager'::public.app_role)
              or public.has_role(auth.uid(), 'company_admin'::public.app_role)
              or public.has_role(auth.uid(), 'platform_admin'::public.app_role));

drop policy if exists builders_only_update on public.workflow_actions;
create policy builders_only_update on public.workflow_actions as restrictive for update to authenticated
  using (public.has_role(auth.uid(), 'manager'::public.app_role)
         or public.has_role(auth.uid(), 'company_admin'::public.app_role)
         or public.has_role(auth.uid(), 'platform_admin'::public.app_role))
  with check (public.has_role(auth.uid(), 'manager'::public.app_role)
              or public.has_role(auth.uid(), 'company_admin'::public.app_role)
              or public.has_role(auth.uid(), 'platform_admin'::public.app_role));

drop policy if exists builders_only_delete on public.workflow_actions;
create policy builders_only_delete on public.workflow_actions as restrictive for delete to authenticated
  using (public.has_role(auth.uid(), 'manager'::public.app_role)
         or public.has_role(auth.uid(), 'company_admin'::public.app_role)
         or public.has_role(auth.uid(), 'platform_admin'::public.app_role));
