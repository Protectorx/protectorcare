-- Office viewers read the worker-scoped tables but do not write them.
--
-- The worker-scoped policies (20261217150000) exempt an office reader - a `viewer` or auditor of the organisation
-- with no worker or portal role and no employee record there - so they read organisation-wide. The exemption sits in
-- every one of those policies, WITH CHECK and the write commands included, so where a table's tenant policy lets any
-- member write, a viewer could too: insert another worker's shift notes, availability or expenses, rewrite a shift,
-- update an incident. Nothing in the product needs that. Every screen and API that writes these tables is for staff
-- (manager, company_admin, platform_admin), the worker themselves, a subcontractor space or the worker phone app,
-- none of which a viewer reaches, and the schema already calls the viewer the read-only role
-- (20260816100000: "viewer and auditor never write"; 20261114110000: "a viewer is not staff"). Auditors are already
-- refused by auditor_no_* and tg_block_auditor_writes.
--
-- public._worker_scope_office_reader() names that login (and is now the second half of _worker_scope_exempt, which
-- is otherwise unchanged); every table whose policies use the exemption gets three restrictive policies that refuse
-- it any write. An update is refused loudly (WITH CHECK), not as a silent no-op; a delete reaches no row.
-- Staff, workers, portal and subcontractor-space logins are untouched, and what a viewer reads is unchanged.

create or replace function public._worker_scope_office_reader()
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.get_user_tenant_id(auth.uid()) is not null
     and not public.is_tenant_staff(auth.uid())
     and (public.has_role(auth.uid(), 'viewer'::public.app_role) or public._is_auditor_account(auth.uid()))
     and not exists (select 1 from public.user_roles r
                      where r.user_id = auth.uid()
                        and r.role in ('employee', 'family', 'client', 'partner', 'provider'))
     and not exists (select 1 from public.employees e
                      where e.user_id = auth.uid() and e.tenant_id = public.get_user_tenant_id(auth.uid()));
$$;
revoke all on function public._worker_scope_office_reader() from public, anon;
grant execute on function public._worker_scope_office_reader() to authenticated, service_role;
comment on function public._worker_scope_office_reader() is
  'True when the caller is an office reader of their organisation: not staff, a viewer or auditor, holding no worker or portal role and no employee record there. Reads the worker-scoped tables organisation-wide; writes none of them.';

-- The same exemption as before, written in terms of the office reader. (A staff login that is also a viewer was
-- exempt before and is not now; every policy that uses the exemption admits staff first, so nothing changes.)
create or replace function public._worker_scope_exempt()
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.get_user_tenant_id(auth.uid()) is null
      or public._worker_scope_office_reader();
$$;

do $$
declare
  t record;
  v_done int := 0;
begin
  for t in
    select distinct schemaname, tablename
      from pg_policies
     where schemaname = 'public'
       and strpos(coalesce(qual, '') || coalesce(with_check, ''), '_worker_scope_exempt()') > 0
     order by tablename
  loop
    execute format('drop policy if exists office_reader_no_insert on %I.%I', t.schemaname, t.tablename);
    execute format('drop policy if exists office_reader_no_update on %I.%I', t.schemaname, t.tablename);
    execute format('drop policy if exists office_reader_no_delete on %I.%I', t.schemaname, t.tablename);
    execute format('create policy office_reader_no_insert on %I.%I as restrictive for insert to authenticated '
                   'with check (not (select public._worker_scope_office_reader()))', t.schemaname, t.tablename);
    execute format('create policy office_reader_no_update on %I.%I as restrictive for update to authenticated '
                   'using (true) with check (not (select public._worker_scope_office_reader()))', t.schemaname, t.tablename);
    execute format('create policy office_reader_no_delete on %I.%I as restrictive for delete to authenticated '
                   'using (not (select public._worker_scope_office_reader()))', t.schemaname, t.tablename);
    execute format('comment on policy office_reader_no_insert on %I.%I is %L', t.schemaname, t.tablename,
                   'Restrictive: an office reader (viewer or auditor with no worker role or employee record) reads this worker-scoped table but adds no rows.');
    execute format('comment on policy office_reader_no_update on %I.%I is %L', t.schemaname, t.tablename,
                   'Restrictive: an office reader changes no row of this worker-scoped table; refused with an error, not a silent no-op.');
    execute format('comment on policy office_reader_no_delete on %I.%I is %L', t.schemaname, t.tablename,
                   'Restrictive: an office reader deletes no row of this worker-scoped table.');
    v_done := v_done + 1;
  end loop;
  if v_done < 34 then
    raise exception 'viewers read-only: expected 34 worker-scoped tables, found %', v_done;
  end if;
  raise notice 'viewers read-only: % worker-scoped tables refuse office readers any write', v_done;
end $$;
