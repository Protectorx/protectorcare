-- SEC1: a worker can no longer make themselves "my client" for a client they were not given.
--
-- public.is_my_client() answers true for a worker when they hold an active client_assignments row for the
-- client, or any client_shifts row (of any status) with them as the worker. That answer opens the client's
-- clinical records to the worker (emar_records, service_records, incidents, care plans, client risk
-- assessments and others). Both tables let a worker write that row themselves:
--
--   * client_assignments: the insert, update and delete policies checked only the organisation, so any
--     signed-in member (a worker, a viewer, a partner login) could add, re-activate or re-point a row.
--   * client_shifts: the worker_self_scope policy lets a worker write rows naming themselves, and the
--     worker pay guard lets a worker insert a shift that is not completed or approved, so a worker could
--     insert a shift (a cancelled one even skips the screening gate) for any client of the organisation.
--
-- Writers found in the code:
--   * client_assignments: only the Assign Workers dialog (src/components/client-management/
--     AssignWorkerDialog.tsx, in Client Management > Clients): it inserts a row and later sets
--     is_active = false. The page sits behind MANAGER_ROLES (platform_admin, company_admin, manager), the
--     roles public.is_tenant_staff() answers for. No database function, edge function, backend job or
--     worker-app call writes the table.
--   * client_shifts inserts from the browser: Client Management (Rostering, Clinical bookings, care plan
--     upload), the Schedule's shift form (canManage = staff), guided onboarding (an admin) and the
--     provider portal's direct booking (that portal's own staff; a PRTCAS space books through the
--     sub_book_shift function). No worker screen inserts a shift: workers update their own shift
--     (check-in, completion, compliance status), which stays as it is. Worker-app calls, shift offers and
--     swaps, roster publishing and the demo seed write through SECURITY DEFINER functions or the service
--     role, which these policies do not reach.
--
-- So:
--   * each client_assignments write policy now also needs public.is_tenant_staff(auth.uid()); reading is
--     unchanged, and the RESTRICTIVE same_tenant_refs_* ties and the auditor trigger stay;
--   * a new RESTRICTIVE policy, worker_no_insert, refuses a client_shifts insert unless the caller is
--     staff or exempt from worker scoping (public._worker_scope_exempt()), the same test as the existing
--     worker_no_delete. A worker's update of their own shift is unchanged: RLS already refuses another
--     worker's or an open shift, and the pay guard refuses moving it to another client.
--
-- Also: clients_delete let any member of the organisation hard-delete a client (and with it, by cascade, its
-- records). No signed-in screen hard-deletes a client: clients are archived (deleted_at), the recycle bin's permanent
-- delete does not list clients, and the delete-organisation wizard only files an org_deletion_requests row. The one
-- function that deletes clients, clear_demo_data, is SECURITY DEFINER for the service role and is not affected. The
-- delete policy now needs is_tenant_staff as well.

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

drop policy if exists worker_no_insert on public.client_shifts;
create policy worker_no_insert on public.client_shifts as restrictive for insert to authenticated
  with check ((select public.is_tenant_staff(auth.uid())) or (select public._worker_scope_exempt()));

comment on policy "client_assignments_insert" on public.client_assignments is
  'SEC1: only the organisation''s staff (is_tenant_staff) add an assignment; an active one makes is_my_client() true.';
comment on policy "client_assignments_update" on public.client_assignments is
  'SEC1: only the organisation''s staff (is_tenant_staff) change an assignment, checked on the old row and the new one.';
comment on policy "client_assignments_delete" on public.client_assignments is
  'SEC1: only the organisation''s staff (is_tenant_staff) delete an assignment.';
comment on policy worker_no_insert on public.client_shifts is
  'SEC1: a worker does not insert shifts (a shift naming them makes is_my_client() true); staff, or a login exempt from worker scoping, may.';

drop policy if exists "clients_delete" on public.clients;
create policy "clients_delete" on public.clients for delete to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and (select public.is_tenant_staff(auth.uid())));
comment on policy "clients_delete" on public.clients is
  'SEC1: only the organisation''s staff (is_tenant_staff) hard-delete a client; the app archives clients (deleted_at) instead.';

-- Self-check: RLS on both tables; every client_assignments policy that admits a write names
-- is_tenant_staff; the client_shifts insert guard is in place; every permissive delete policy on clients names
-- is_tenant_staff.
do $$
declare
  v_bad text;
begin
  if not (select relrowsecurity from pg_class where oid = 'public.client_assignments'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.client_shifts'::regclass) then
    raise exception 'SEC1: row level security is off on client_assignments or client_shifts';
  end if;

  select string_agg(policyname, ', ' order by policyname) into v_bad
    from pg_policies
   where schemaname = 'public' and tablename = 'client_assignments'
     and permissive = 'PERMISSIVE' and cmd in ('INSERT', 'UPDATE', 'DELETE', 'ALL')
     and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) not like '%is_tenant_staff(auth.uid())%';
  if v_bad is not null then
    raise exception 'SEC1: write policies on client_assignments without the staff check: %', v_bad;
  end if;

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'client_shifts'
                    and policyname = 'worker_no_insert' and permissive = 'RESTRICTIVE' and cmd = 'INSERT') then
    raise exception 'SEC1: client_shifts.worker_no_insert is missing';
  end if;

  select string_agg(policyname, ', ' order by policyname) into v_bad
    from pg_policies
   where schemaname = 'public' and tablename = 'clients'
     and permissive = 'PERMISSIVE' and cmd in ('DELETE', 'ALL')
     and coalesce(qual, '') not like '%is_tenant_staff(auth.uid())%';
  if v_bad is not null then
    raise exception 'SEC1: delete policies on clients without the staff check: %', v_bad;
  end if;
end $$;
