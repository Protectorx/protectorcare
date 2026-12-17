-- Worker scope: only office viewer/auditor logins and logins with no organisation are exempt.
--
-- The worker-scoped policies (20260723060000 and the modules after it) narrow a worker to their own rows with
--   is_tenant_staff(auth.uid()) OR my_employee_id() IS NULL OR employee_id = my_employee_id()
-- The middle arm was meant for logins that are not workers at all, leaving them to each table's other policies.
-- But my_employee_id() is also NULL for a worker whose employee record was archived (they have left) and for a
-- worker login not yet linked to an employee record. On most of these 34 tables the other policy is only
-- "same organisation", so such a login read, and often wrote, every row of the organisation: everyone's pay,
-- payslips, super, leave, expenses, incidents and medication records. A worker who left could see more than
-- while employed.
--
-- The arm becomes public._worker_scope_exempt(), true only for the caller when
--   * their profile has no organisation (family and participant portal logins, subcontractor-space logins): the
--     organisation-wide policies cannot match them, and their own self-scoped policies (a participant's own
--     shifts, a space admin's space) keep working; or
--   * they are a `viewer` or an auditor (the auditor role, or a listed auditor account: _is_auditor_account) of
--     the organisation, hold no worker or portal role, and have never had an employee record there: these read
--     organisation-wide, as before. (This changes nothing about what a viewer may write: where a table's own
--     policy lets a viewer write, it still does, as before.)
-- Everyone else who is not staff is held to their own employee record, so an archived or unlinked worker login
-- sees none of these rows; nor does a portal login stamped into an organisation by mistake, or a partner login
-- placed in an organisation without an employee record (entity partner and provider logins are tenant-less, and
-- entity workers are given an employee record when they join, so neither changes).
--
-- Staff, linked workers, viewers, auditors, participants and space admins see what they saw before.
--
-- The function reads only the caller's own login (auth.uid()), so it says nothing about anyone else.

create or replace function public._worker_scope_exempt()
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.get_user_tenant_id(auth.uid()) is null
      or ((public.has_role(auth.uid(), 'viewer'::public.app_role) or public._is_auditor_account(auth.uid()))
          and not exists (select 1 from public.user_roles r
                           where r.user_id = auth.uid()
                             and r.role in ('employee', 'family', 'client', 'partner', 'provider'))
          and not exists (select 1 from public.employees e
                           where e.user_id = auth.uid() and e.tenant_id = public.get_user_tenant_id(auth.uid())));
$$;
revoke all on function public._worker_scope_exempt() from public, anon;
grant execute on function public._worker_scope_exempt() to authenticated, service_role;
comment on function public._worker_scope_exempt() is
  'Worker-scoped policies: true when the caller''s profile has no organisation, or the caller is a viewer or auditor that holds no worker or portal role and has no employee record in its organisation. Such logins are left to each table''s other policies; any other non-staff login is held to its own employee record.';

-- Every policy that uses the old arm, rewritten in place (USING and WITH CHECK alike). Counted, so a database
-- that differs from the one this was written against says so instead of half-applying.
do $$
declare
  p record;
  v_old constant text := 'my_employee_id() IS NULL';
  v_new constant text := '(select public._worker_scope_exempt())';
  v_done int := 0;
  v_sql text;
begin
  for p in
    select schemaname, tablename, policyname, cmd, qual, with_check
      from pg_policies
     where schemaname = 'public'
       and (strpos(coalesce(qual, ''), v_old) > 0 or strpos(coalesce(with_check, ''), v_old) > 0)
     order by tablename, policyname
  loop
    v_sql := format('alter policy %I on %I.%I', p.policyname, p.schemaname, p.tablename);
    if p.qual is not null then
      v_sql := v_sql || ' using (' || replace(p.qual, v_old, v_new) || ')';
    end if;
    if p.with_check is not null then
      v_sql := v_sql || ' with check (' || replace(p.with_check, v_old, v_new) || ')';
    end if;
    execute v_sql;
    v_done := v_done + 1;
  end loop;

  if exists (select 1 from pg_policies
              where strpos(coalesce(qual, ''), v_old) > 0 or strpos(coalesce(with_check, ''), v_old) > 0) then
    raise exception 'worker scope: a policy still exempts every login without an employee record';
  end if;
  if v_done < 65 then
    raise exception 'worker scope: expected 65 policies to rewrite, found %', v_done;
  end if;
  raise notice 'worker scope: % policies now exempt only office viewer/auditor logins and logins with no organisation', v_done;
end $$;

-- Two policy comments described the old arm.
comment on policy worker_write_scope_update on public.attendances is
  'Restrictive: tenant staff change any attendance; a worker changes (checks out) only their own open record. USING admits a login the worker-scope exemption covers (no organisation, or an office viewer/auditor) only so WITH CHECK refuses them loudly; any other login with no employee record reaches no row.';
comment on policy worker_write_scope_update on public.leave_requests is
  'Restrictive: tenant staff change any request; a worker changes only their own pending request, and may move it only to rejected (withdraw), naming themselves or no one as reviewer. USING admits a login the worker-scope exemption covers (no organisation, or an office viewer/auditor) only so WITH CHECK refuses them loudly; any other login with no employee record reaches no row.';
