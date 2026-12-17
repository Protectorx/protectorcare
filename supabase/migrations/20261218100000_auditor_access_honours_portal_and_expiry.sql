-- Auditor access honours the organisation's portal switch and the assignment's expiry, everywhere.
--
-- An organisation that switches the Auditor Portal (or Compliance Docs) off keeps its auditor assignments active:
-- auditor_begin_session then clears the auditor's profile organisation ("no tenant stamp, so no tenant reads") and the
-- portal's RPCs refuse (_auditor_live_assignment checks the portal). But some paths looked at auditor_assignments
-- directly, asking only for status 'active', and kept admitting the auditor:
--   employee_qualifications   "Auditors can view qualifications in assigned tenants"  every worker's qualifications
--   storage.objects           qualification_docs_read, its auditor branch             their certificate files
--   audit_notes               audit_notes_auditor_read (any assignment at all)        the notes thread, with the
--                                                                                      organisation's responses
--   get_qualification_document_path(uuid)                                             a certificate's path; and it
--                             said whether a qualification exists before checking who was asking
--   audit_results             auditors_insert_results                                 (already gated on the portal
--                                                                                      by auditor_results_module_gate)
--   employees                 "Auditors can view assigned tenant employees"           (cannot admit an auditor: the
--                                                                                      restrictive worker_self_scope
--                                                                                      refuses first; changed to match)
-- And no auditor path looked at expires_at: claim_auditor_access did, but it is retired. Nothing sets expires_at in
-- the current model, but an assignment whose expiry has passed should not admit its auditor.
--
-- public._auditor_active_tenant_ids() lists, for the caller only, the organisations where they hold an active,
-- unexpired assignment and the Auditor Portal is on (auditor_portal_enabled, the portal's own test). The direct
-- paths use it (once per statement: tenant_id in (select ...)). _auditor_live_assignment, _auditor_require_live and
-- auditor_begin_session, which every portal RPC and the Rust functions go through, now also skip an expired
-- assignment; an expired auditor's session is cleared as for one with no assignment. Nothing is widened: the same
-- statuses as before admit an auditor on each path.
--
-- What expiry does not do on its own: an auditor stamped into the organisation by an earlier session keeps the
-- organisation-wide reads that stamp gives until their next session start clears it (the portal starts one every
-- minute; a client calling the API directly need not). Switching the portal off, revoking and confirming clear the
-- stamp when they happen; expiry is only time passing, and there is no sweep. Nothing sets expires_at today; if it
-- comes into use, a scheduled sweep that moves lapsed assignments to 'expired' and clears the stamp (as
-- prtcas_revoke_auditor does) should come with it.

create or replace function public._auditor_active_tenant_ids()
returns setof uuid
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select aa.tenant_id
    from public.auditor_assignments aa
   where aa.auditor_user_id = auth.uid()
     and aa.status = 'active'
     and (aa.expires_at is null or aa.expires_at > now())
     and public.auditor_portal_enabled(aa.tenant_id);
$$;
revoke all on function public._auditor_active_tenant_ids() from public, anon;
grant execute on function public._auditor_active_tenant_ids() to authenticated, service_role;
comment on function public._auditor_active_tenant_ids() is
  'The organisations where the caller holds an active, unexpired auditor assignment and the Auditor Portal is on. Used by the policies and functions that admit an auditor by assignment.';

-- ---- the direct paths ------------------------------------------------------------------------------------------
alter policy "Auditors can view qualifications in assigned tenants" on public.employee_qualifications
  using (tenant_id in (select public._auditor_active_tenant_ids()));

alter policy "Auditors can view assigned tenant employees" on public.employees
  using (tenant_id in (select public._auditor_active_tenant_ids()));

alter policy auditors_insert_results on public.audit_results
  with check (auditor_user_id = auth.uid() and tenant_id in (select public._auditor_active_tenant_ids()));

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
         or ((storage.foldername(objects.name))[1])::uuid in (select public._auditor_active_tenant_ids())));

-- The notes thread of the caller's own assignment, while it is live (active, or its result submitted and the notes
-- locked), unexpired, and the organisation's portal is on.
alter policy audit_notes_auditor_read on public.audit_notes
  using (exists (select 1 from public.auditor_assignments a
                  where a.id = audit_notes.assignment_id
                    and a.auditor_user_id = auth.uid()
                    and a.status in ('active', 'result_submitted')
                    and (a.expires_at is null or a.expires_at > now())
                    and public.auditor_portal_enabled(a.tenant_id)));

-- Who may see a qualification's document path is decided before anything is said about whether it exists.
create or replace function public.get_qualification_document_path(_qualification_id uuid)
returns table(document_url text, expires_at timestamp with time zone)
language plpgsql
stable security definer
set search_path to 'public'
as $function$
declare _doc text; _tenant uuid; _employee uuid;
begin
  select eq.document_url, e.tenant_id, eq.employee_id
    into _doc, _tenant, _employee
  from public.employee_qualifications eq
  join public.employees e on e.id = eq.employee_id
  where eq.id = _qualification_id and eq.deleted_at is null
  limit 1;

  -- Authorisation: same tenant admin OR the worker themselves OR a live auditor assignment to the tenant
  if _tenant is null or not (
    (_tenant is not distinct from public.get_user_tenant_id(auth.uid())
      and exists (select 1 from public.user_roles ur
                  where ur.user_id = auth.uid()
                    and ur.role in ('company_admin','manager','platform_admin')))
    or exists (select 1 from public.employees e
               where e.id = _employee and e.user_id = auth.uid())
    or _tenant in (select public._auditor_active_tenant_ids())
  ) then
    raise exception 'Not authorised to view this document';
  end if;

  if _doc is null then
    raise exception 'Qualification or document not found';
  end if;

  return query select _doc, (now() + interval '15 minutes');
end;
$function$;

-- ---- the portal's own gate: every auditor RPC, auditor_begin_session and the Rust functions --------------------
create or replace function public._auditor_live_assignment()
returns public.auditor_assignments
language sql
stable security definer
set search_path to 'public', 'pg_catalog'
as $function$
  select aa.* from public.auditor_assignments aa
   where aa.auditor_user_id = auth.uid() and aa.status in ('active', 'result_submitted')
     and (aa.expires_at is null or aa.expires_at > now())
     and public.auditor_portal_enabled(aa.tenant_id)
   order by aa.assigned_at desc nulls last limit 1;
$function$;

create or replace function public._auditor_require_live()
returns public.auditor_assignments
language plpgsql
stable security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare a public.auditor_assignments;
begin
  a := public._auditor_live_assignment();
  if a.id is null then
    if exists (select 1 from public.auditor_assignments aa
                where aa.auditor_user_id = auth.uid() and aa.status in ('active', 'result_submitted')
                  and (aa.expires_at is null or aa.expires_at > now())) then
      raise exception 'auditor_portal_not_enabled' using errcode = '42501';
    end if;
    raise exception 'no live audit assignment' using errcode = '42501';
  end if;
  return a;
end $function$;

-- auditor_begin_session as 20261029130000 left it, with one change: an assignment whose expiry has passed is not
-- live, so its auditor falls to the "no live assignment" branch (organisation stamp cleared, expired = true).
create or replace function public.auditor_begin_session()
 RETURNS TABLE(assignment_id uuid, first_signed_in_at timestamp with time zone, effective_expires_at timestamp with time zone, expired boolean, module_enabled boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  a public.auditor_assignments%rowtype;
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  -- The only place an auditor may write their own profile/role row (see tg_block_auditor_writes).
  perform set_config('protectorcare.auditor_self_service', 'on', true);

  select aa.* into a from public.auditor_assignments aa
   where aa.auditor_user_id = v_uid and aa.status in ('active', 'result_submitted')
     and (aa.expires_at is null or aa.expires_at > now())
   order by aa.assigned_at desc nulls last limit 1;

  if a.id is null then
    if exists (select 1 from public.auditor_assignments aa where aa.auditor_user_id = v_uid)
       or exists (select 1 from public.auditor_accounts ac where ac.user_id = v_uid) then
      update public.profiles set tenant_id = null, updated_at = now()
       where id = v_uid and tenant_id is not null;
      perform set_config('protectorcare.auditor_self_service', 'off', true);
      return query select null::uuid, null::timestamptz, null::timestamptz, true, null::boolean;
    end if;
    return;
  end if;

  -- Tenant switched the Auditor Portal (or Compliance Docs) off: no tenant stamp, so no tenant reads.
  if not public.auditor_portal_enabled(a.tenant_id) then
    update public.profiles set tenant_id = null, updated_at = now()
     where id = v_uid and tenant_id is not null;
    perform set_config('protectorcare.auditor_self_service', 'off', true);
    return query select a.id, a.first_signed_in_at, null::timestamptz, false, false;
    return;
  end if;

  -- An auditor login is a dedicated account: a login that holds another role is never stamped into a tenant.
  if exists (select 1 from public.user_roles ur where ur.user_id = v_uid and ur.role <> 'auditor') then
    raise exception 'auditor_login_not_dedicated' using errcode = '42501',
      detail = 'This login holds another role, so it cannot be used as an auditor login. Use a dedicated auditor login.';
  end if;

  if a.first_signed_in_at is null then
    update public.auditor_assignments aa set first_signed_in_at = now()
     where aa.id = a.id returning aa.first_signed_in_at into a.first_signed_in_at;
  end if;

  insert into public.profiles (id, tenant_id, created_at, updated_at)
  values (v_uid, a.tenant_id, now(), now())
  on conflict (id) do update set tenant_id = excluded.tenant_id, updated_at = now();
  insert into public.user_roles (user_id, role) values (v_uid, 'auditor')
  on conflict (user_id, role) do nothing;
  perform set_config('protectorcare.auditor_self_service', 'off', true);

  -- One session-start entry per 8 hours (the portal re-checks every minute).
  if not exists (
    select 1 from public.audit_logs l
     where l.tenant_id = a.tenant_id and l.user_id = v_uid and l.action = 'auditor_session_started'
       and l.created_at > now() - interval '8 hours'
  ) then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (a.tenant_id, v_uid, 'auditor_session_started', 'auditor_assignment', a.id,
            jsonb_build_object('tier', 1, 'access', 'read_only', 'consent_gates', 'bypassed_logged'));
  end if;

  return query select a.id, a.first_signed_in_at, null::timestamptz, false, true;
end;
$function$;

-- ---- self-check --------------------------------------------------------------------------------------------------
do $$
declare v_left text;
begin
  select string_agg(schemaname || '.' || tablename || ' ' || policyname, ', ') into v_left
    from pg_policies
   where policyname in ('Auditors can view assigned tenant employees', 'Auditors can view qualifications in assigned tenants',
                        'auditors_insert_results', 'qualification_docs_read')
     and (strpos(coalesce(qual, '') || coalesce(with_check, ''), 'auditor_assignments') > 0
          or strpos(coalesce(qual, '') || coalesce(with_check, ''), '_auditor_active_tenant_ids()') = 0);
  if v_left is not null then
    raise exception 'auditor access: still a bare assignment lookup in %', v_left;
  end if;
  if strpos(pg_get_functiondef('public.auditor_begin_session()'::regprocedure), 'expires_at > now()') = 0
     or strpos(pg_get_functiondef('public._auditor_live_assignment()'::regprocedure), 'expires_at > now()') = 0 then
    raise exception 'auditor access: the portal gate does not check expiry';
  end if;
end $$;
