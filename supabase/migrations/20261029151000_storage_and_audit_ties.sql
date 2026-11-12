-- Task #12 round 2: storage buckets (FIXES2 E3). Applies after 20261029150000_cross_tenant_write_ties.
--
-- Every bucket's client write and read policies were reviewed against the object paths the app's writers build
-- (src/ and supabase/functions/); the per-bucket table is in docs/security/security-definer-triage.md, "Storage
-- buckets (task #12 round 2)". Two buckets let a client write into, or read from, another tenant's namespace:
--
-- files (V4 / RT-2): file_belongs_to_my_tenant() - used by the read, insert and delete policies - accepted a path
--   whose SECOND folder is the caller's tenant whatever the first folder was. A member of tenant A could upload
--   '<tenant B>/<tenant A>/x.pdf' into B's namespace (B's staff then saw it as their own), read or delete such an
--   object, and B could plant '<tenant A>/<tenant B>/x.pdf' in A's namespace and read it back. The only writers that
--   put the tenant second are the two category prefixes 'client-docs/{tenant}/...' (DocumentsTab,
--   ServiceAgreementsRegister, the coordinator portal's CoordCase) and 'compliance/{tenant}/...'
--   (ShiftCompletionWizard and its offline replay in sync-engine.ts); every other writer uses '{tenant}/...'. The
--   repo's history has never used another category prefix. Now:
--     - a write (INSERT, DELETE) needs the first folder to be the caller's tenant, or one of those two prefixes
--       followed by the caller's tenant; the employee-docs subtree keeps its worker scope (files_write_allowed);
--     - a read is the same, plus the 'agreements/{entityId}-...' objects start-agreement-esign (service role)
--       writes for an entity of the caller's tenant (file_belongs_to_my_tenant). No client writes or deletes
--       'agreements/' objects, so client writes there are no longer admitted.
-- qualification-documents (V5, the rest of BYP-9): the staff branch of qualification_docs_write tied only the first
--   folder, so manager A could upload 'A/<employee of B>/x.pdf', and the employee branch of qualification_docs_read
--   matched the second folder against the caller's employee rows without the first, so B's worker then read it. Now
--   the second folder must be an employee of the caller's tenant on every write (staff: any employee of the tenant,
--   as QualificationDialog uploads; anyone else: only their own employee row), and a worker reads only objects whose
--   first folder is their employee row's tenant.
-- The other buckets' client writes were already tied to the caller (avatars: the caller's own folder), to a
-- business entity the caller is an active member of (pm-invoices, pm-onboarding, sub-onboarding,
-- subcontractor-docs), to a platform admin (compliance-docs), or not open to clients at all (compliance-logos,
-- intake-uploads, worker-documents: service-role writers only). No change there.
--
-- audit_logs (E5): NOT changed. Its client writers set user_id to the signed-in user, except the offline sync
-- engine: syncAuditLogs() (src/lib/offline/sync-engine.ts) inserts every unsynced row of the device-wide IndexedDB
-- queue (offlineDb.auditLog, filled by logOfflineAction via enqueueWrite in src/lib/offline/sync-queue.ts) under
-- whichever login is signed in when it runs, with user_id copied from the queued row (or NULL), and sign-out clears
-- neither that queue nor the write queue. On a shared device a replay therefore inserts one login's rows under
-- another login's session, which a user_id = auth.uid() check would refuse (and keep retrying, blocking the queue).
-- Per FIXES2 E5 the policy is left as it is for the coordinator's decision.
--
-- Re-applying this migration is a no-op: functions are replaced, policies dropped and re-created, revokes repeat.

-- ---- 1. files bucket ---------------------------------------------------------------------------------------------
-- files_write_allowed(name): may the signed-in user create or delete this object in the files bucket?
--   {tenant}/employee-docs/{employee_id}/...  the caller's tenant, and tenant staff or the worker whose folder it is
--   {tenant}/...                              the caller's tenant
--   client-docs/{tenant}/..., compliance/{tenant}/...   the caller's tenant, after one of the two category prefixes
-- Anything else (another tenant's prefix, a tenant id after any other first folder, agreements/, a tenant-less
-- caller, a bare file name) is refused.
create or replace function public.files_write_allowed(_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, storage, pg_catalog
as $function$
declare
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_segs text[];
begin
  if v_tenant is null or _name is null then
    return false;
  end if;
  v_segs := storage.foldername(_name);

  -- employee-docs subtree is worker-scoped: {tenant}/employee-docs/{employee_id}/...
  if v_segs[2] = 'employee-docs' then
    return coalesce(v_segs[1] = v_tenant::text
                    and (public.is_tenant_staff(auth.uid()) or v_segs[3] = public.my_employee_id()::text), false);
  end if;

  if v_segs[1] = v_tenant::text then
    return true;
  end if;

  -- {category}/{tenant}/...: only the category prefixes the app's writers use
  return coalesce(v_segs[1] = any (array['client-docs', 'compliance']) and v_segs[2] = v_tenant::text, false);
end;
$function$;

revoke all on function public.files_write_allowed(text) from public, anon;
grant execute on function public.files_write_allowed(text) to authenticated, service_role;

-- file_belongs_to_my_tenant(name): may the signed-in user read this object in the files bucket? Everything it may
-- write, plus agreements/{entityId}-{timestamp}.pdf for a business entity of the caller's tenant.
create or replace function public.file_belongs_to_my_tenant(_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, storage, pg_catalog
as $function$
declare
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  v_segs text[];
begin
  if v_tenant is null or _name is null then
    return false;
  end if;
  if public.files_write_allowed(_name) then
    return true;
  end if;
  v_segs := storage.foldername(_name);
  -- agreements/{entityId}-{timestamp}.pdf (start-agreement-esign, service role) -> the entity's tenant reads it
  if v_segs[1] = 'agreements' and exists (
       select 1 from public.business_entities be
        where be.tenant_id = v_tenant and _name like 'agreements/' || be.id::text || '%'
     ) then
    return true;
  end if;
  return false;
end;
$function$;

revoke all on function public.file_belongs_to_my_tenant(text) from public, anon;
grant execute on function public.file_belongs_to_my_tenant(text) to authenticated, service_role;

drop policy if exists files_insert_own_tenant on storage.objects;
create policy files_insert_own_tenant on storage.objects
  for insert to authenticated
  with check (bucket_id = 'files' and public.files_write_allowed(name));

drop policy if exists files_delete_own_tenant on storage.objects;
create policy files_delete_own_tenant on storage.objects
  for delete to authenticated
  using (bucket_id = 'files' and public.files_write_allowed(name));

drop policy if exists files_read_own_tenant on storage.objects;
create policy files_read_own_tenant on storage.objects
  for select to authenticated
  using (bucket_id = 'files' and public.file_belongs_to_my_tenant(name));

-- ---- 2. qualification-documents bucket ---------------------------------------------------------------------------
-- Path: {tenant}/{employee_id}/{qualification_id}/{file} (QualificationDialog; worker-mobile-qualification-upload
-- writes the same shape with the service role). A write needs the first folder to be the caller's tenant and the
-- second an employee of that tenant: any of its employees for company_admin / manager (QualificationDialog), only
-- the caller's own employee row for anyone else.
drop policy if exists qualification_docs_write on storage.objects;
create policy qualification_docs_write on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'qualification-documents'
    and ((storage.foldername(name))[1])::uuid = public.get_user_tenant_id(auth.uid())
    and ((storage.foldername(name))[2])::uuid in (
          select e.id from public.employees e
           where e.tenant_id = public.get_user_tenant_id(auth.uid())
             and (e.user_id = auth.uid()
                  or exists (select 1 from public.user_roles ur
                              where ur.user_id = auth.uid()
                                and ur.role = any (array['company_admin'::public.app_role, 'manager'::public.app_role])))));

-- Read: staff of the tenant in the first folder; the worker whose employee row is the second folder, only when that
-- employee row belongs to the tenant in the first folder; an auditor with an active assignment to that tenant.
drop policy if exists qualification_docs_read on storage.objects;
create policy qualification_docs_read on storage.objects
  for select to authenticated
  using (
    bucket_id = 'qualification-documents'
    and ((((storage.foldername(name))[1])::uuid = public.get_user_tenant_id(auth.uid())
          and exists (select 1 from public.user_roles ur
                       where ur.user_id = auth.uid()
                         and ur.role = any (array['company_admin'::public.app_role, 'manager'::public.app_role,
                                                  'platform_admin'::public.app_role])))
         or exists (select 1 from public.employees e
                     where e.user_id = auth.uid()
                       and e.id = ((storage.foldername(objects.name))[2])::uuid
                       and e.tenant_id = ((storage.foldername(objects.name))[1])::uuid)
         or exists (select 1 from public.auditor_assignments aa
                     where aa.auditor_user_id = auth.uid()
                       and aa.tenant_id = ((storage.foldername(objects.name))[1])::uuid
                       and aa.status = 'active')));

-- ---- 3. self-check -----------------------------------------------------------------------------------------------
do $$
declare
  v_fn regprocedure;
  v_pol record;
begin
  foreach v_fn in array array['public.files_write_allowed(text)'::regprocedure, 'public.file_belongs_to_my_tenant(text)'::regprocedure] loop
    if not (select p.prosecdef from pg_proc p where p.oid = v_fn) then
      raise exception '20261029151000 self-check: % is not SECURITY DEFINER', v_fn;
    end if;
    if has_function_privilege('anon', v_fn, 'execute') then
      raise exception '20261029151000 self-check: anon can execute %', v_fn;
    end if;
    if not has_function_privilege('authenticated', v_fn, 'execute') then
      raise exception '20261029151000 self-check: authenticated cannot execute %', v_fn;
    end if;
  end loop;

  -- each rebuilt policy exists, for authenticated only, and depends on what ties it
  for v_pol in
    select * from (values
      ('files_insert_own_tenant', 'a', 'public.files_write_allowed(text)'::regprocedure, null::text),
      ('files_delete_own_tenant', 'd', 'public.files_write_allowed(text)'::regprocedure, null),
      ('files_read_own_tenant', 'r', 'public.file_belongs_to_my_tenant(text)'::regprocedure, null),
      ('qualification_docs_write', 'a', 'public.get_user_tenant_id(uuid)'::regprocedure, 'tenant_id'),
      ('qualification_docs_read', 'r', 'public.get_user_tenant_id(uuid)'::regprocedure, 'tenant_id')
    ) t(polname, polcmd, fn, emp_col)
  loop
    if not exists (
         select 1 from pg_policy pl
          where pl.polrelid = 'storage.objects'::regclass and pl.polname = v_pol.polname and pl.polcmd = v_pol.polcmd
            and pl.polpermissive and pl.polroles = array['authenticated'::regrole::oid]
            and exists (select 1 from pg_depend d
                         where d.classid = 'pg_policy'::regclass and d.objid = pl.oid
                           and d.refclassid = 'pg_proc'::regclass and d.refobjid = v_pol.fn)
            and (v_pol.emp_col is null or exists (
                   select 1 from pg_depend d
                    join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
                   where d.classid = 'pg_policy'::regclass and d.objid = pl.oid
                     and d.refobjid = 'public.employees'::regclass and a.attname = v_pol.emp_col))) then
      raise exception '20261029151000 self-check: storage policy % is missing or does not depend on % / employees.%',
        v_pol.polname, v_pol.fn, coalesce(v_pol.emp_col, '-');
    end if;
  end loop;

  -- the write-tie gate of 20261029150000 (when present) reports nothing new on storage.objects
  if to_regprocedure('public.client_write_tie_gaps()') is not null then
    if exists (select 1 from public.client_write_tie_gaps() g
                where to_regclass(g.tablename) = 'storage.objects'::regclass and g.allowed_reason is null) then
      raise exception '20261029151000 self-check: client_write_tie_gaps() flags a storage.objects policy';
    end if;
  end if;
end $$;
