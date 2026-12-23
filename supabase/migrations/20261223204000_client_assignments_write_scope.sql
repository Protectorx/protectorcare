-- SEC1: only the organisation's managers and admins write client_assignments.
--
-- client_assignments links a worker to a client, and public.is_my_client() reads an active row as
-- "this worker cares for this client". That answer opens the worker's view of the client's clinical
-- records (emar_records, service_records, incidents, care plans, client risk assessments and others).
-- Until now the insert, update and delete policies checked only the organisation, so any signed-in
-- member of it (a worker, a viewer, a partner login) could add, re-activate or re-point a row for
-- themselves and pass that check for any client.
--
-- The one writer in the app is the Assign Workers dialog (src/components/client-management/
-- AssignWorkerDialog.tsx, opened from Client Management > Clients). It inserts a row and later sets
-- is_active = false. The page sits behind MANAGER_ROLES (platform_admin, company_admin, manager), the
-- roles public.is_tenant_staff() answers for. No database function, edge function, backend job or
-- worker-app call writes the table; the service role and the table owner are not subject to these
-- policies.
--
-- So each write policy now also needs public.is_tenant_staff(auth.uid()). Reading is unchanged.
-- The RESTRICTIVE same_tenant_refs_* ties (client and employee in the row's organisation) and the
-- auditor read-only trigger stay as they are.

drop policy if exists "client_assignments_insert" on public.client_assignments;
create policy "client_assignments_insert" on public.client_assignments for insert to authenticated
  with check (tenant_id = (select public.get_user_tenant_id(auth.uid()))
              and (select public.is_tenant_staff(auth.uid())));

drop policy if exists "client_assignments_update" on public.client_assignments;
create policy "client_assignments_update" on public.client_assignments for update to authenticated
  using      (tenant_id = (select public.get_user_tenant_id(auth.uid()))
              and (select public.is_tenant_staff(auth.uid())))
  with check (tenant_id = (select public.get_user_tenant_id(auth.uid()))
              and (select public.is_tenant_staff(auth.uid())));

drop policy if exists "client_assignments_delete" on public.client_assignments;
create policy "client_assignments_delete" on public.client_assignments for delete to authenticated
  using      (tenant_id = (select public.get_user_tenant_id(auth.uid()))
              and (select public.is_tenant_staff(auth.uid())));

-- Self-check: RLS on, every policy that admits a write names is_tenant_staff, and no other role than
-- authenticated and the service role holds a write grant.
do $$
declare
  v_bad text;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.client_assignments'::regclass) then
    raise exception 'SEC1: row level security is off on client_assignments';
  end if;

  select string_agg(policyname, ', ' order by policyname) into v_bad
    from pg_policies
   where schemaname = 'public' and tablename = 'client_assignments'
     and permissive = 'PERMISSIVE' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
     and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) not like '%is_tenant_staff(auth.uid())%';
  if v_bad is not null then
    raise exception 'SEC1: write policies on client_assignments without the staff check: %', v_bad;
  end if;

  select string_agg(distinct grantee || ':' || privilege_type, ', ') into v_bad
    from information_schema.role_table_grants
   where table_schema = 'public' and table_name = 'client_assignments'
     and grantee in ('anon', 'public')
     and privilege_type in ('INSERT', 'UPDATE', 'DELETE', 'TRUNCATE');
  if v_bad is not null then
    raise notice 'SEC1: anon/public write grants on client_assignments (RLS still refuses them): %', v_bad;
  end if;
end $$;
