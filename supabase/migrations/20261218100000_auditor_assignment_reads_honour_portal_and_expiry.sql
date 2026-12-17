-- Auditor reads that go by assignment honour the organisation's portal switch and the assignment's expiry.
--
-- Four policies let an auditor in by looking at auditor_assignments directly, not at the auditor's profile
-- organisation:
--   employees                 "Auditors can view assigned tenant employees"          (read)
--   employee_qualifications   "Auditors can view qualifications in assigned tenants" (read)
--   storage.objects           qualification_docs_read, its auditor branch            (read the certificate files)
--   audit_results             auditors_insert_results                                (submit a result)
-- Each asked only for an assignment with status 'active'. But an organisation that switches the Auditor Portal (or
-- Compliance Docs) off keeps its assignments active: auditor_begin_session then clears the auditor's profile
-- organisation ("no tenant stamp, so no tenant reads"), and the tenant-wide policies stop matching, while these four
-- kept matching. An auditor shut out by the organisation could still read its staff list, every worker's
-- qualifications and their certificate files. And they ignored expires_at, which claim_auditor_access honours.
--
-- public._auditor_assignment_live(tenant) answers, for the caller only: do they hold an active, unexpired
-- assignment to that organisation, and does the organisation have the Auditor Portal on
-- (public.auditor_portal_enabled, the test auditor_begin_session uses). The four policies use it in place of
-- their own lookup. Nothing is widened: the same 'active' status, and nothing else, admits an auditor.

create or replace function public._auditor_assignment_live(_tenant_id uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select auth.uid() is not null
     and _tenant_id is not null
     and exists (select 1 from public.auditor_assignments aa
                  where aa.auditor_user_id = auth.uid()
                    and aa.tenant_id = _tenant_id
                    and aa.status = 'active'
                    and (aa.expires_at is null or aa.expires_at > now()))
     and public.auditor_portal_enabled(_tenant_id);
$$;
revoke all on function public._auditor_assignment_live(uuid) from public, anon;
grant execute on function public._auditor_assignment_live(uuid) to authenticated, service_role;
comment on function public._auditor_assignment_live(uuid) is
  'True when the caller holds an active, unexpired auditor assignment to the organisation and the organisation has the Auditor Portal on. Used by the policies that admit an auditor by assignment.';

alter policy "Auditors can view assigned tenant employees" on public.employees
  using (public._auditor_assignment_live(tenant_id));

alter policy "Auditors can view qualifications in assigned tenants" on public.employee_qualifications
  using (public._auditor_assignment_live(tenant_id));

alter policy auditors_insert_results on public.audit_results
  with check (auditor_user_id = auth.uid() and public._auditor_assignment_live(tenant_id));

-- Read: staff of the tenant in the first folder; the worker whose employee row is the second folder, only when that
-- employee row belongs to the tenant in the first folder; an auditor with a live assignment to that tenant.
alter policy qualification_docs_read on storage.objects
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
         or public._auditor_assignment_live(((storage.foldername(objects.name))[1])::uuid)));

-- Self-check: no policy admits an auditor by a bare assignment lookup any more.
do $$
declare v_left text;
begin
  select string_agg(schemaname || '.' || tablename || ' ' || policyname, ', ') into v_left
    from pg_policies
   where strpos(coalesce(qual, '') || coalesce(with_check, ''), 'auditor_assignments') > 0
     and policyname in ('Auditors can view assigned tenant employees', 'Auditors can view qualifications in assigned tenants',
                        'auditors_insert_results', 'qualification_docs_read');
  if v_left is not null then
    raise exception 'auditor assignment reads: still a bare assignment lookup in %', v_left;
  end if;
end $$;
