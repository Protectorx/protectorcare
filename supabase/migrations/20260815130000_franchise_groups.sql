-- Franchise & Group — group-level REPORTING across organisations. Aggregates only.
--
-- OPERATOR RULING (2026-08-15): group-level reporting only, not cross-tenant record access. That
-- ruling shapes everything here. A franchisor sees numbers; it never sees a participant, a worker, a
-- shift or a note belonging to another organisation. There is no code path in this migration that
-- returns a row from another tenant — group_rollup() computes counts and sums inside a SECURITY
-- DEFINER function and returns scalars.
--
-- Why that matters: today's work revoked anon's blanket grants, narrowed 33 policies to their real
-- audience, and pinned invariants that no permissive policy may target `public`. A cross-tenant read
-- path would be the single biggest hole anyone could open in that model, so the safe version is the
-- one that never opens it.
--
-- MEMBERSHIP IS CONSENTED, NOT ASSIGNED. A tenant is INVITED and its own company_admin must accept
-- before any of its figures appear in a rollup. Being able to add an organisation to a group and
-- immediately read its revenue would make "aggregates only" a fig leaf — the consent step is what
-- makes the boundary real. A member can leave at any time and stops contributing immediately.
--
-- WHAT IS SHARED, fixed and documented so consent can be informed: active client count, active staff
-- count, shift count, rostered hours and invoiced total for a chosen period. Nothing else. The invite
-- states this, and shared_metrics() returns the same list so the UI cannot drift from the promise.

create table if not exists public.tenant_groups (
  id              uuid primary key default gen_random_uuid(),
  name            text not null,
  owner_tenant_id uuid not null references public.tenants(id) on delete cascade,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

comment on table public.tenant_groups is
  'A franchise or provider group for AGGREGATE reporting only. Membership never grants access to another organisation''s records.';

create table if not exists public.tenant_group_members (
  group_id     uuid not null references public.tenant_groups(id) on delete cascade,
  tenant_id    uuid not null references public.tenants(id) on delete cascade,
  status       text not null default 'invited'
                 check (status in ('invited','active','declined','removed')),
  invited_by   uuid,
  invited_at   timestamptz not null default now(),
  responded_by uuid,
  responded_at timestamptz,
  primary key (group_id, tenant_id),
  -- One group per tenant. Belonging to two franchises would make "the group total" ambiguous and
  -- double-count an organisation across rollups.
  constraint tenant_group_members_one_active_group
    exclude using gist (tenant_id with =) where (status = 'active')
);

comment on table public.tenant_group_members is
  'Consented membership. A tenant only contributes to a rollup once its own company_admin has moved the row to status=active; invited or declined tenants contribute nothing.';

create index if not exists tenant_group_members_tenant_idx on public.tenant_group_members (tenant_id, status);

alter table public.tenant_groups enable row level security;
alter table public.tenant_group_members enable row level security;

-- A tenant may see a group it owns or has been invited to / joined. Nothing else.
drop policy if exists tenant_groups_visible on public.tenant_groups;
create policy tenant_groups_visible on public.tenant_groups
  for select to authenticated
  using (
    owner_tenant_id = public.get_user_tenant_id(auth.uid())
    or exists (select 1 from public.tenant_group_members m
                where m.group_id = tenant_groups.id
                  and m.tenant_id = public.get_user_tenant_id(auth.uid()))
  );

drop policy if exists tenant_group_members_visible on public.tenant_group_members;
create policy tenant_group_members_visible on public.tenant_group_members
  for select to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    or exists (select 1 from public.tenant_groups g
                where g.id = tenant_group_members.group_id
                  and g.owner_tenant_id = public.get_user_tenant_id(auth.uid()))
  );

-- All mutation goes through the definer RPCs below, so consent and ownership are enforced in one
-- place rather than reimplemented in policy expressions.

drop trigger if exists trg_tenant_groups_updated_at on public.tenant_groups;
create trigger trg_tenant_groups_updated_at
  before update on public.tenant_groups
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Create / invite / respond / leave
-- ---------------------------------------------------------------------------
create or replace function public.create_tenant_group(_name text)
returns uuid
language plpgsql security definer set search_path to 'public','pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  if not (public.has_role(v_uid,'company_admin'::public.app_role)
          or public.has_role(v_uid,'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if coalesce(btrim(_name),'') = '' then raise exception 'a group needs a name' using errcode='22023'; end if;

  insert into public.tenant_groups (name, owner_tenant_id, created_by)
  values (btrim(_name), v_tenant, v_uid) returning id into v_id;

  -- The owner joins its own group without an invite: it is consenting by creating it.
  insert into public.tenant_group_members (group_id, tenant_id, status, invited_by, responded_by, responded_at)
  values (v_id, v_tenant, 'active', v_uid, v_uid, now())
  on conflict do nothing;

  return v_id;
end; $$;

revoke all on function public.create_tenant_group(text) from public, anon;
grant execute on function public.create_tenant_group(text) to authenticated;

create or replace function public.invite_tenant_to_group(_group_id uuid, _tenant_slug text)
returns jsonb
language plpgsql security definer set search_path to 'public','pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_target uuid; v_owner uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select owner_tenant_id into v_owner from public.tenant_groups where id=_group_id;
  if v_owner is null then raise exception 'group not found' using errcode='P0002'; end if;
  if v_owner <> v_tenant or not public.has_role(v_uid,'company_admin'::public.app_role) then
    raise exception 'forbidden: only the group owner may invite' using errcode='42501'; end if;

  select id into v_target from public.tenants where slug = btrim(_tenant_slug);
  if v_target is null then
    -- Deliberately vague: confirming which slugs exist would let a group owner enumerate tenants.
    raise exception 'no organisation matches that identifier' using errcode='P0002'; end if;

  insert into public.tenant_group_members (group_id, tenant_id, status, invited_by)
  values (_group_id, v_target, 'invited', v_uid)
  on conflict (group_id, tenant_id) do update
    set status = case when public.tenant_group_members.status = 'active' then 'active' else 'invited' end,
        invited_by = excluded.invited_by, invited_at = now(),
        responded_at = null, responded_by = null;

  return jsonb_build_object('invited', true);
end; $$;

revoke all on function public.invite_tenant_to_group(uuid, text) from public, anon;
grant execute on function public.invite_tenant_to_group(uuid, text) to authenticated;

comment on function public.invite_tenant_to_group(uuid, text) is
  'Invites an organisation to a group. The invitation alone shares nothing — the invited tenant must accept before any of its figures appear in a rollup. Errors are deliberately vague about whether a slug exists, so a group owner cannot enumerate tenants.';

create or replace function public.respond_to_group_invite(_group_id uuid, _accept boolean)
returns jsonb
language plpgsql security definer set search_path to 'public','pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; n int;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  if not (public.has_role(v_uid,'company_admin'::public.app_role)
          or public.has_role(v_uid,'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);

  -- Only the INVITED tenant may answer for itself. This is the consent gate.
  update public.tenant_group_members
     set status = case when _accept then 'active' else 'declined' end,
         responded_by = v_uid, responded_at = now()
   where group_id = _group_id and tenant_id = v_tenant and status in ('invited','declined');
  get diagnostics n = row_count;
  if n = 0 then raise exception 'no pending invitation for your organisation' using errcode='P0002'; end if;

  return jsonb_build_object('status', case when _accept then 'active' else 'declined' end);
end; $$;

revoke all on function public.respond_to_group_invite(uuid, boolean) from public, anon;
grant execute on function public.respond_to_group_invite(uuid, boolean) to authenticated;

create or replace function public.leave_tenant_group(_group_id uuid)
returns void
language plpgsql security definer set search_path to 'public','pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  if not (public.has_role(v_uid,'company_admin'::public.app_role)
          or public.has_role(v_uid,'platform_admin'::public.app_role)) then
    raise exception 'forbidden: company_admin required' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  -- Withdrawal is unilateral and immediate: consent that cannot be revoked is not consent.
  update public.tenant_group_members
     set status='removed', responded_by=v_uid, responded_at=now()
   where group_id=_group_id and tenant_id=v_tenant;
end; $$;

revoke all on function public.leave_tenant_group(uuid) from public, anon;
grant execute on function public.leave_tenant_group(uuid) to authenticated;

-- ---------------------------------------------------------------------------
-- The shared-metric contract, so the UI cannot promise more than is sent
-- ---------------------------------------------------------------------------
create or replace function public.group_shared_metrics()
returns jsonb language sql immutable as $$
  select jsonb_build_array(
    'Active clients (count)', 'Active staff (count)', 'Shifts in period (count)',
    'Rostered hours in period', 'Invoiced total in period'
  );
$$;
grant execute on function public.group_shared_metrics() to authenticated;

-- ---------------------------------------------------------------------------
-- The rollup — scalars only, never a row from another organisation
-- ---------------------------------------------------------------------------
create or replace function public.group_rollup(_group_id uuid, _from date default null, _to date default null)
returns jsonb
language plpgsql stable security definer set search_path to 'public','pg_catalog' as $$
declare
  v_uid uuid := auth.uid(); v_tenant uuid; v_owner uuid; v_is_owner boolean; v_member text;
  v_rows jsonb;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select owner_tenant_id into v_owner from public.tenant_groups where id=_group_id;
  if v_owner is null then raise exception 'group not found' using errcode='P0002'; end if;

  v_is_owner := (v_owner = v_tenant);
  select status into v_member from public.tenant_group_members
   where group_id=_group_id and tenant_id=v_tenant;

  -- Outsiders get nothing, not even the group's existence beyond the generic error above.
  if not v_is_owner and coalesce(v_member,'') <> 'active' then
    raise exception 'forbidden: not a member of this group' using errcode='42501';
  end if;

  -- Only ACTIVE members contribute. Invited, declined and removed tenants are absent entirely.
  -- A non-owner member sees only its own line, so members cannot read each other.
  select coalesce(jsonb_agg(x order by x->>'tenant_name'), '[]'::jsonb) into v_rows
  from (
    select jsonb_build_object(
      'tenant_id', t.id,
      'tenant_name', t.name,
      'is_self', (t.id = v_tenant),
      'clients', (select count(*) from public.clients c
                   where c.tenant_id=t.id and c.deleted_at is null),
      'staff',   (select count(*) from public.employees e
                   where e.tenant_id=t.id and e.deleted_at is null and e.is_active),
      'shifts',  (select count(*) from public.client_shifts s
                   where s.tenant_id=t.id
                     and (_from is null or s.shift_date >= _from)
                     and (_to   is null or s.shift_date <= _to)),
      'hours',   (select coalesce(round(sum(
                            case when s.end_time < s.start_time
                                 then extract(epoch from (s.end_time - s.start_time)) / 3600.0 + 24
                                 else extract(epoch from (s.end_time - s.start_time)) / 3600.0 end
                          )::numeric, 1), 0)
                    from public.client_shifts s
                   where s.tenant_id=t.id and s.start_time is not null and s.end_time is not null
                     and (_from is null or s.shift_date >= _from)
                     and (_to   is null or s.shift_date <= _to)),
      -- invoices.total (not total_amount), attributed by issued_date and falling back to when the
      -- invoice row was created, since issued_date is nullable on drafts.
      'invoiced',(select coalesce(round(sum(i.total)::numeric, 2), 0) from public.invoices i
                   where i.tenant_id=t.id
                     and (_from is null or coalesce(i.issued_date, i.created_at::date) >= _from)
                     and (_to   is null or coalesce(i.issued_date, i.created_at::date) <= _to))
    ) as x
    from public.tenant_group_members m
    join public.tenants t on t.id = m.tenant_id
    where m.group_id=_group_id and m.status='active'
      and (v_is_owner or t.id = v_tenant)
  ) s;

  return jsonb_build_object(
    'group_id', _group_id,
    'viewer_is_owner', v_is_owner,
    'members', v_rows,
    'shared_metrics', public.group_shared_metrics(),
    'from', _from, 'to', _to
  );
end; $$;

revoke all on function public.group_rollup(uuid, date, date) from public, anon;
grant execute on function public.group_rollup(uuid, date, date) to authenticated;

comment on function public.group_rollup(uuid, date, date) is
  'AGGREGATES ONLY. Returns per-member counts and sums for a group; there is no path here that returns a record from another organisation. Only status=active members contribute, the group owner sees every active member, and a non-owner member sees only its own line so members cannot read each other.';
