-- Q72: an employee reads a participant's client notes and care plans only where they may read that participant.
--
-- WHY: client_notes_select and "Tenant isolation for care_plans" checked only the organisation, so any member of an
-- organisation, a support worker included, read every participant's notes and care plans through the data API, even
-- those of participants they do not support. Since Q23 (20261224204700) the same worker reads a participant's client
-- record only where public._can_read_client lets them.
-- WHAT: reading a note or a care plan now needs the same rule as reading the participant, and the row in the caller's
-- organisation. The rule is kept in one place:
--   * public._reads_every_client(): the callers who read every participant of their organisation (the organisation's
--     staff, office readers, auditors), the part of the rule that does not depend on the row;
--   * public._can_read_client(client) = that, or the participant's coordinator (_is_client_coordinator), or a worker
--     who cares for them (is_my_client). Its meaning is unchanged; it is now written in terms of the helper;
--   * clients_select, client_notes_select and care_plans_select are each `(select public._reads_every_client()) or
--     public._is_client_coordinator(<client>) or public.is_my_client(<client>)`: the row-independent part runs once
--     per query (a SECURITY DEFINER function is not inlined, so calling _can_read_client per row repeated it for
--     every row), the rest per row. clients_select means exactly what it did (Q23 wrote the same terms out).
--   A participant the organisation has removed (clients.deleted_at) is hidden by clients_select; their notes and care
--   plans stay readable to whoever reads every participant and to a worker who cared for them, as print_document
--   treats them (_can_read_client has no deleted_at check; a coordinator's link ends with the removal).
--   Unchanged:
--   * office roles (company_admin, manager, platform_admin; viewers and auditors as office readers) still read every
--     note and care plan of the organisation;
--   * the client portal's own policy ("Client reads own care plans");
--   * writes: client_notes' insert, update and delete policies are untouched; care plans' one every-command policy
--     becomes one policy per command, the three write policies holding exactly its organisation check (the restrictive
--     clinical_plan_write_* policies still decide who writes a plan);
--   * the phone app, the portals and server jobs, which read through SECURITY DEFINER functions or the service role.
-- supabase/tests/participant_notes_care_plans_scope_regression.sql pins it.
-- HOW: functions replaced and policies dropped and created again (a second run changes nothing). Apply by hand with
-- `psql -1` (one transaction): the closing check refuses, and so undoes everything, if the tables do not end with
-- exactly these read policies (a policy that production holds under another name would keep the old read open).

set lock_timeout = '10s';

create or replace function public._reads_every_client()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.is_tenant_staff(auth.uid())
      or public._worker_scope_office_reader()
      or public.current_user_is_auditor()
$$;
revoke all on function public._reads_every_client() from public, anon;
grant execute on function public._reads_every_client() to authenticated, service_role;
comment on function public._reads_every_client() is
  'Q72: whether the signed-in caller reads every participant of their organisation (staff, office readers, auditors): the row-independent part of _can_read_client, for policies to run once per query.';

create or replace function public._can_read_client(_client_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public._reads_every_client()
      or public._is_client_coordinator(_client_id)
      or public.is_my_client(_client_id)
$$;
comment on function public._can_read_client(uuid) is
  'Q23, Q72: whether the signed-in caller may read this client (staff, office readers, auditors, the client''s coordinator, a worker who cares for them). The organisation check is the caller''s job.';

drop policy if exists "clients_select" on public.clients;
create policy "clients_select" on public.clients for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and deleted_at is null
         and ((select public._reads_every_client()) or public._is_client_coordinator(id) or public.is_my_client(id)));
comment on policy "clients_select" on public.clients is
  'Q23, Q72: staff, office readers, auditors, the client''s coordinator and a worker who cares for the client read it (the client''s own login has its own policy).';

drop policy if exists "client_notes_select" on public.client_notes;
create policy "client_notes_select" on public.client_notes for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and ((select public._reads_every_client()) or public._is_client_coordinator(client_id) or public.is_my_client(client_id)));
comment on policy "client_notes_select" on public.client_notes is
  'Q72: a note is read by whoever may read its participant (the rule of _can_read_client and clients_select), in the caller''s organisation.';

drop policy if exists "Tenant isolation for care_plans" on public.care_plans;
drop policy if exists "care_plans_select" on public.care_plans;
drop policy if exists "care_plans_insert" on public.care_plans;
drop policy if exists "care_plans_update" on public.care_plans;
drop policy if exists "care_plans_delete" on public.care_plans;
create policy "care_plans_select" on public.care_plans for select to authenticated
  using (tenant_id = (select public.get_user_tenant_id(auth.uid()))
         and ((select public._reads_every_client()) or public._is_client_coordinator(client_id) or public.is_my_client(client_id)));
create policy "care_plans_insert" on public.care_plans for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));
create policy "care_plans_update" on public.care_plans for update to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())) with check (tenant_id = public.get_user_tenant_id(auth.uid()));
create policy "care_plans_delete" on public.care_plans for delete to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
comment on policy "care_plans_select" on public.care_plans is
  'Q72: a care plan is read by whoever may read its participant (the rule of _can_read_client and clients_select), in the caller''s organisation; the client portal has its own policy.';
comment on policy "care_plans_insert" on public.care_plans is
  'Q72: the organisation check of the old "Tenant isolation for care_plans", for writes; clinical_plan_write_insert decides who.';
comment on policy "care_plans_update" on public.care_plans is
  'Q72: the organisation check of the old "Tenant isolation for care_plans", for writes; clinical_plan_write_update decides who.';
comment on policy "care_plans_delete" on public.care_plans is
  'Q72: the organisation check of the old "Tenant isolation for care_plans", for writes; clinical_plan_write_delete decides who.';

-- The closing check: each table's permissive read policies are exactly these, and each scoped one holds the rule.
do $$
declare r record; v_got text;
begin
  for r in select * from (values
      ('public.clients'::regclass, 'Client reads own record,clients_select', 'clients_select', 'id'),
      ('public.client_notes'::regclass, 'client_notes_select', 'client_notes_select', 'client_id'),
      ('public.care_plans'::regclass, 'Client reads own care plans,care_plans_select', 'care_plans_select', 'client_id')
    ) t(rel, want, scoped, col)
  loop
    select string_agg(p.polname, ',' order by p.polname) into v_got
      from pg_policy p where p.polrelid = r.rel and p.polpermissive and p.polcmd in ('r', '*');
    if v_got is distinct from r.want then
      raise exception 'Q72: % has the permissive read policies %, expected % (applied with psql -1, nothing is kept)', r.rel, coalesce(v_got, 'none'), r.want;
    end if;
    select pg_get_expr(p.polqual, p.polrelid) into v_got from pg_policy p where p.polrelid = r.rel and p.polname = r.scoped;
    if position('_reads_every_client()' in v_got) = 0 or position('_is_client_coordinator(' || r.col || ')' in v_got) = 0
       or position('is_my_client(' || r.col || ')' in v_got) = 0 then
      raise exception 'Q72: %.% does not read as the participant rule: % (applied with psql -1, nothing is kept)', r.rel, r.scoped, v_got;
    end if;
  end loop;
end $$;

reset lock_timeout;
