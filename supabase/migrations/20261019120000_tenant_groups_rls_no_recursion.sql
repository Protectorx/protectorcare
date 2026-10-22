-- E2E #1: /group-reporting answered 500 "infinite recursion detected in policy for relation
-- tenant_groups" (42P17).
--
-- Cause: the two SELECT policies from 20260815130000_franchise_groups.sql read each other's table.
-- tenant_groups_visible looked into tenant_group_members, whose policy tenant_group_members_visible
-- looked back into tenant_groups — so planning either query expanded the other policy forever.
--
-- Fix: each cross-table check moves into a SECURITY DEFINER helper. A definer function reads the
-- other table as its owner, so the other table's policy is not expanded again and the cycle is gone.
-- The visibility rules themselves are unchanged:
--   * a group is visible to its owner tenant and to any tenant holding a membership row in it
--     (invited, active, declined or removed — an invited tenant has to see the group to answer);
--   * a membership row is visible to the tenant it belongs to and to the group's owner tenant.
-- Aggregates still come only from group_rollup(); nothing here exposes another tenant's records.

create or replace function public._tenant_group_owned_by_my_tenant(_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (
    select 1
      from public.tenant_groups g
     where g.id = _group_id
       and g.owner_tenant_id = public.get_user_tenant_id(auth.uid())
  );
$$;

comment on function public._tenant_group_owned_by_my_tenant(uuid) is
  'RLS helper (E2E #1): true when the caller''s tenant owns the group. SECURITY DEFINER so the tenant_group_members policy can ask without re-entering the tenant_groups policy.';

create or replace function public._tenant_group_has_my_tenant(_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select exists (
    select 1
      from public.tenant_group_members m
     where m.group_id = _group_id
       and m.tenant_id = public.get_user_tenant_id(auth.uid())
  );
$$;

comment on function public._tenant_group_has_my_tenant(uuid) is
  'RLS helper (E2E #1): true when the caller''s tenant holds a membership row (any status) in the group. SECURITY DEFINER so the tenant_groups policy can ask without re-entering the tenant_group_members policy.';

revoke all on function public._tenant_group_owned_by_my_tenant(uuid) from public, anon;
revoke all on function public._tenant_group_has_my_tenant(uuid) from public, anon;
grant execute on function public._tenant_group_owned_by_my_tenant(uuid) to authenticated;
grant execute on function public._tenant_group_has_my_tenant(uuid) to authenticated;

drop policy if exists tenant_groups_visible on public.tenant_groups;
create policy tenant_groups_visible on public.tenant_groups
  for select to authenticated
  using (
    owner_tenant_id = public.get_user_tenant_id(auth.uid())
    or public._tenant_group_has_my_tenant(id)
  );

drop policy if exists tenant_group_members_visible on public.tenant_group_members;
create policy tenant_group_members_visible on public.tenant_group_members
  for select to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    or public._tenant_group_owned_by_my_tenant(group_id)
  );
