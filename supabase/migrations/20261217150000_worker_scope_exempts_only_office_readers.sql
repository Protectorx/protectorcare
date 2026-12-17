-- Worker scope: only office read-only logins and logins with no organisation are exempt.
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
-- The arm becomes public._worker_scope_exempt(auth.uid()), true only for
--   * a login with no organisation on its profile (family and participant portal logins, subcontractor-space
--     logins): the organisation-wide policies cannot match them, and their own self-scoped policies (a
--     participant's own shifts, a space admin's space) keep working; and
--   * an office read-only login of the organisation, `viewer` or `auditor`, that holds no worker or portal role
--     and has never had an employee record there: these read organisation-wide, as before.
-- Everyone else who is not staff is held to their own employee record, so an archived or unlinked worker login
-- sees none of these rows; nor does a portal login stamped into an organisation by mistake, or a partner login
-- placed in an organisation without an employee record (entity partner and provider logins are tenant-less, and
-- entity workers are given an employee record when they join, so neither changes).
--
-- Staff, linked workers, viewers, auditors, participants and space admins see what they saw before.

create or replace function public._worker_scope_exempt(_uid uuid)
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.get_user_tenant_id(_uid) is null
      or (exists (select 1 from public.user_roles r where r.user_id = _uid and r.role in ('viewer', 'auditor'))
          and not exists (select 1 from public.user_roles r
                           where r.user_id = _uid and r.role in ('employee', 'family', 'client', 'partner', 'provider'))
          and not exists (select 1 from public.employees e
                           where e.user_id = _uid and e.tenant_id = public.get_user_tenant_id(_uid)));
$$;
revoke all on function public._worker_scope_exempt(uuid) from public, anon;
grant execute on function public._worker_scope_exempt(uuid) to authenticated, service_role;
comment on function public._worker_scope_exempt(uuid) is
  'Worker-scoped policies: true for a login with no profile organisation, or a viewer/auditor login that holds no worker or portal role and has no employee record in its organisation. Such logins are left to each table''s other policies; any other non-staff login is held to its own employee record.';

-- Every policy that uses the old arm, rewritten in place (USING and WITH CHECK alike). Counted, so a database
-- that differs from the one this was written against says so instead of half-applying.
do $$
declare
  p record;
  v_old constant text := 'my_employee_id() IS NULL';
  v_new constant text := '(select public._worker_scope_exempt(auth.uid()))';
  v_done int := 0;
  v_sql text;
begin
  for p in
    select schemaname, tablename, policyname, cmd, qual, with_check
      from pg_policies
     where schemaname = 'public'
       and (coalesce(qual, '') like '%' || v_old || '%' or coalesce(with_check, '') like '%' || v_old || '%')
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
              where coalesce(qual, '') like '%' || v_old || '%' or coalesce(with_check, '') like '%' || v_old || '%') then
    raise exception 'worker scope: a policy still exempts every login without an employee record';
  end if;
  if v_done < 65 then
    raise exception 'worker scope: expected 65 policies to rewrite, found %', v_done;
  end if;
  raise notice 'worker scope: % policies now exempt only office read-only logins and logins with no organisation', v_done;
end $$;
