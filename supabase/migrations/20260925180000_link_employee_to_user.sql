-- Recruitment → HR auto-link. When an applicant is hired, the new employee record is linked to an
-- existing login with the same email so the worker portal works straight away. The client called
-- match_user_by_email, which 20260427073415 revoked from authenticated (it maps any email to a user
-- id) — the call was always denied, the error ignored, and no hire was ever linked.
--
-- link_employee_to_user does the whole step server-side: manager+ of the employee's tenant only,
-- same-tenant login only, never overwrites an existing link or reuses a login already linked to
-- another employee, and writes audit_logs. It returns the linked user id, or NULL.
create or replace function public.link_employee_to_user(_employee_id uuid)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid := public.get_user_tenant_id(auth.uid());
  e record;
  v_user uuid;
begin
  if v_tenant is null or not (public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'platform_admin'::app_role)
                             or public.has_role(v_uid, 'manager'::app_role)) then
    return null;
  end if;
  select id, tenant_id, user_id, email into e from public.employees where id = _employee_id;
  if not found or e.tenant_id is distinct from v_tenant or e.user_id is not null or nullif(btrim(e.email), '') is null then
    return null;
  end if;

  select p.id into v_user
    from public.profiles p join auth.users u on u.id = p.id
   where lower(u.email) = lower(btrim(e.email)) and p.tenant_id = v_tenant
     and not exists (select 1 from public.employees o where o.tenant_id = v_tenant and o.user_id = p.id)
   limit 1;
  if v_user is null then return null; end if;

  update public.employees set user_id = v_user, updated_at = now() where id = _employee_id and user_id is null;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'auto_linked', 'employee', _employee_id,
          jsonb_build_object('linked_user_id', v_user, 'source', 'link_employee_to_user'));
  return v_user;
end; $$;
revoke all on function public.link_employee_to_user(uuid) from public, anon;
grant execute on function public.link_employee_to_user(uuid) to authenticated;
