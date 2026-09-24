-- Batch A (QA audit 2026-09-24): two database gaps behind the "circular dead-end".
--
-- 1. employees.user_id was written ONLY by the entity-worker invitation handshake. Staff created
--    in HR or by the CSV bulk invite never get linked to their login, so Attendance check-in
--    ("No employee record linked to your account"), the worker portal and the Complete Shift
--    wizard are unreachable for them — including the admin who signed the tenant up.
--    link_my_employee_record(): the caller links THEIR OWN login to the unlinked employee row in
--    their tenant whose email matches their auth email. Idempotent; returns the employee id (or
--    null when there is nothing to link). SECURITY DEFINER because the caller may be a worker
--    whose RLS (worker_self_scope) cannot update employees; anon revoked; the only writable
--    column is user_id and only for the caller's own uid + email match.
--
-- 2. an_acc_rates / an_acc_class_nwau (national AN-ACC price and class weights, no tenant
--    column) had SELECT policies only. The Residential Funding tab offered every company admin
--    an editor whose UPDATE affected zero rows under RLS while the client toasted "saved".
--    These are platform-maintained reference rates: platform_admin gets the write policies; the
--    UI hides the editor from everyone else.

create or replace function public.link_my_employee_record()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_email  text;
  v_tenant uuid;
  v_id     uuid;
begin
  if v_uid is null then return null; end if;
  select lower(u.email) into v_email from auth.users u where u.id = v_uid;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or v_email is null then return null; end if;

  -- Already linked in this tenant → done.
  select e.id into v_id
    from public.employees e
   where e.tenant_id = v_tenant and e.user_id = v_uid and e.deleted_at is null
   limit 1;
  if v_id is not null then return v_id; end if;

  -- Link the (single) unlinked row whose email matches the login.
  update public.employees e
     set user_id = v_uid, updated_at = now()
   where e.id = (
     select e2.id from public.employees e2
      where e2.tenant_id = v_tenant and e2.user_id is null and e2.deleted_at is null
        and lower(e2.email) = v_email
      order by e2.created_at
      limit 1)
  returning e.id into v_id;
  return v_id;
end;
$$;

comment on function public.link_my_employee_record() is
  'Links the calling user''s login (auth.uid) to the unlinked employees row in their tenant whose email matches. Idempotent. Used by attendance check-in and on sign-in.';

revoke all on function public.link_my_employee_record() from public, anon;
grant execute on function public.link_my_employee_record() to authenticated;

-- ---------------------------------------------------------------------------
-- AN-ACC reference rates: platform writes only.
-- ---------------------------------------------------------------------------
drop policy if exists an_acc_rates_platform_write on public.an_acc_rates;
create policy an_acc_rates_platform_write on public.an_acc_rates
  for all to authenticated
  using (public.has_role(auth.uid(), 'platform_admin'))
  with check (public.has_role(auth.uid(), 'platform_admin'));

drop policy if exists an_acc_class_nwau_platform_write on public.an_acc_class_nwau;
create policy an_acc_class_nwau_platform_write on public.an_acc_class_nwau
  for all to authenticated
  using (public.has_role(auth.uid(), 'platform_admin'))
  with check (public.has_role(auth.uid(), 'platform_admin'));

do $do$
begin
  if not exists (select 1 from pg_policies where tablename = 'an_acc_rates' and policyname = 'an_acc_rates_platform_write') then
    raise exception 'an_acc_rates write policy missing';
  end if;
  if has_function_privilege('anon', 'public.link_my_employee_record()', 'EXECUTE') then
    raise exception 'anon must not execute link_my_employee_record';
  end if;
end
$do$;
