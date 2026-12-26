-- MPW1 (T1 of docs/MPW-design.md, the critique's corrected breakdown): one login, several organisations.
--
-- Until now one login belonged to one organisation: get_user_tenant_id() was profiles.tenant_id, and a role in
-- user_roles applied in whatever organisation the login was in. This migration makes membership explicit and roles
-- belong to an organisation, while every single-organisation login keeps working as before:
--
-- 1. tenant_memberships: which organisations a login belongs to (active or ended). Clients read their own rows only
--    and cannot write any. Setting profiles.tenant_id (which only server code can do: a login cannot change its own)
--    makes that membership active and ends the one it moved away from, so every existing writer of
--    profiles.tenant_id (invitations, onboarding, space provisioning, the Rust backend, edge functions) keeps its
--    meaning with no change. Ending a membership moves the profile to another active membership, or to none.
-- 2. get_user_tenant_id(_uid) is still the profile's organisation (the active one; design critique item 23), but only
--    while that membership is active. Auditor logins have no memberships: theirs is the assignment stamp, which
--    resolves as before.
-- 3. Roles belong to an organisation. user_roles is renamed user_role_grants and gains tenant_id: required for the
--    organisation roles (company_admin, manager, employee, viewer), empty for the others (platform_admin, auditor and
--    the portal and space roles family, client, partner, provider). One key, (user_id, role, tenant_id) with NULLs
--    equal, replaces (user_id, role). A role inserted without tenant_id takes the login's active organisation (what
--    it meant before); a login with no organisation keeps it with none, and then it applies only while the login is
--    in no organisation (as an organisation role of a login with no organisation did before: nothing organisation-
--    scoped). It never applies inside an organisation.
--    public.user_roles is now a view of each login's roles that apply: the ones of its active organisation, plus the
--    roles that belong to none. has_role() reads the same. So the ~90 functions and the policies that read
--    user_roles directly, and every caller of has_role(), see only the active organisation's roles: an admin in A is
--    not an admin while in B. The few checks that mean "holds a role anywhere" (dedicated auditor login, already a
--    member) and the role writers read or write user_role_grants. Inserts, upserts and deletes through the view keep
--    working (its key is the table's), and a delete through it removes only the roles that apply.
-- 4. Rows a login reads because they are its own (notifications, chat membership, presence, the client and family
--    portal rows, helpdesk requests): a row in an organisation the login holds or held a
--    membership in shows only while that organisation is active. Logins with no membership there (portal logins)
--    are unchanged.
-- 5. profiles.tenant_id no longer deletes the profile with its organisation (SET NULL); employees gets one live row
--    per (tenant_id, user_id).
-- 6. Workers only, for now (owner, 2026-12-26): a login may hold more than one active membership only as a worker.
--    A login with any staff or admin role (company_admin, manager, viewer, platform_admin) holds one, and a second
--    membership is a worker membership. Enforced both ways: a second membership is refused for such a login, and
--    such a role is refused for a login that holds several.
-- 7. SEC6's purge of a lapsed organisation (20261226060400) follows: the organisation's roles go by their
--    organisation (user_role_grants), a login's own roles are not a row that still names it (_login_still_named), an
--    active membership of another organisation is access elsewhere (_login_has_other_access), and a login that is
--    still an active member of another organisation moves to it instead of to none. Its triggers are switched off on
--    user_role_grants, as they were on user_roles. Neither table is behind SEC6's expiry gate (apply_tenant_access_gate,
--    20261226060300): like profiles, a login of an expired organisation reads them to sign in (user_roles had no
--    tenant_id, so it never was), and a worker whose active organisation has closed keeps its other memberships.
--
-- Not in T1 (later tasks): switching organisation (T2), joining a second organisation by invitation (T3), the worker
-- app across organisations (T4). Space logins are unchanged apart from roles that now belong to the workspace.

-- One transaction: if anything below fails (for example a function in this database differs from main's text, so an
-- anchor of section 6 is not found), nothing is changed. Section 6 is also checked first, before any change.
begin;

-- The functions section 6 patches in place, and a check, before any change, that each anchor is there.
create temp table mpw1_patches (ord serial, fn text, marker text, anchors text[], repls text[], counts int[]) on commit drop;
insert into pg_temp.mpw1_patches (fn, marker, anchors, repls, counts) values
    ('public.accept_staff_invitation(text)', '-- MPW1: roles anywhere',
      array['     or exists (select 1 from public.user_roles r where r.user_id = v_uid)',
            '  insert into public.user_roles (user_id, role) values (v_uid, v_inv.role) on conflict (user_id, role) do nothing;'],
      array['     or exists (select 1 from public.user_role_grants r where r.user_id = v_uid) -- MPW1: roles anywhere',
            '  insert into public.user_roles (user_id, role, tenant_id)'
              || E'\n  values (v_uid, v_inv.role, case when public._role_is_tenant_scoped(v_inv.role) then v_inv.tenant_id end)'
              || E'\n  on conflict (user_id, role, tenant_id) do nothing;'],
      array[1, 1]),
    ('public.get_staff_invitation(text)', '-- MPW1: roles anywhere',
      array['      or exists (select 1 from public.user_roles r where r.user_id = v_uid)'],
      array['      or exists (select 1 from public.user_role_grants r where r.user_id = v_uid) -- MPW1: roles anywhere'],
      array[1]),
    ('public.provision_subcontractor_workspace(uuid)', '-- MPW1: workspace role',
      array[$a$    insert into public.user_roles (user_id, role) values (m.user_id, 'company_admin') on conflict (user_id, role) do nothing;$a$],
      array[$a$    insert into public.user_roles (user_id, role, tenant_id) values (m.user_id, 'company_admin', v_new_tenant) on conflict (user_id, role, tenant_id) do nothing; -- MPW1: workspace role$a$],
      array[1]),
    ('public.complete_due_subcontractor_transitions()', '-- MPW1: workspace role',
      array[$a$        insert into public.user_roles (user_id, role) values (m.user_id, 'company_admin') on conflict (user_id, role) do nothing;$a$,
            $a$          update public.profiles set tenant_id = v_ws, updated_at = now() where id = m.user_id and tenant_id = v_platform;$a$],
      array[$a$        insert into public.user_roles (user_id, role, tenant_id) values (m.user_id, 'company_admin', v_ws) on conflict (user_id, role, tenant_id) do nothing; -- MPW1: workspace role$a$,
            $a$          update public.profiles set tenant_id = v_ws, updated_at = now() where id = m.user_id and tenant_id = v_platform;$a$
              || E'\n' || $a$          -- MPW1: a worker who moves keeps a worker's role, in the workspace (its PRTCAS one went with that membership)$a$
              || E'\n' || $a$          if found then$a$
              || E'\n' || $a$            insert into public.user_roles (user_id, role, tenant_id) values (m.user_id, 'employee', v_ws) on conflict (user_id, role, tenant_id) do nothing;$a$
              || E'\n' || $a$          end if;$a$],
      array[1, 1]),
    ('public._provision_entity_worker(uuid,uuid,text,text,text)', '-- MPW1: workspace role',
      array[$a$    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'provider') ON CONFLICT (user_id, role) DO NOTHING;$a$,
            $a$    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'employee') ON CONFLICT (user_id, role) DO NOTHING;$a$,
            $a$    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'partner') ON CONFLICT (user_id, role) DO NOTHING;$a$],
      array[$a$    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'provider') ON CONFLICT (user_id, role, tenant_id) DO NOTHING;$a$,
            $a$    INSERT INTO public.user_roles (user_id, role, tenant_id) VALUES (_user_id, 'employee', v_ws) ON CONFLICT (user_id, role, tenant_id) DO NOTHING; -- MPW1: workspace role$a$,
            $a$    INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'partner') ON CONFLICT (user_id, role, tenant_id) DO NOTHING;$a$],
      array[1, 2, 1]),
    ('public.grant_entity_member_access(uuid,uuid)', '(user_id, role, tenant_id)',
      array[$a$    insert into public.user_roles (user_id, role) values (_user_id, 'provider') on conflict (user_id, role) do nothing;$a$,
            $a$  insert into public.user_roles (user_id, role) values (_user_id, 'partner') on conflict (user_id, role) do nothing;$a$],
      array[$a$    insert into public.user_roles (user_id, role) values (_user_id, 'provider') on conflict (user_id, role, tenant_id) do nothing;$a$,
            $a$  insert into public.user_roles (user_id, role) values (_user_id, 'partner') on conflict (user_id, role, tenant_id) do nothing;$a$],
      array[1, 1]),
    ('public.claim_auditor_access()', '(user_id, role, tenant_id)',
      array['  ON CONFLICT (user_id, role) DO NOTHING;'],
      array['  ON CONFLICT (user_id, role, tenant_id) DO NOTHING;'],
      array[1]),
    ('public.auditor_begin_session()', '-- MPW1: roles anywhere',
      array[$a$  if exists (select 1 from public.user_roles ur where ur.user_id = v_uid and ur.role <> 'auditor') then$a$,
            '  on conflict (user_id, role) do nothing;'],
      array[$a$  if exists (select 1 from public.user_role_grants ur where ur.user_id = v_uid and ur.role <> 'auditor') then -- MPW1: roles anywhere$a$,
            '  on conflict (user_id, role, tenant_id) do nothing;'],
      array[1, 1]),
    ('public.claim_client_access()', '(user_id, role, tenant_id)',
      array[$a$  insert into public.user_roles (user_id, role) values (_uid, 'client') on conflict (user_id, role) do nothing;$a$],
      array[$a$  insert into public.user_roles (user_id, role) values (_uid, 'client') on conflict (user_id, role, tenant_id) do nothing;$a$],
      array[1]),
    ('public.claim_family_access()', '(user_id, role, tenant_id)',
      array['  ON CONFLICT (user_id, role) DO NOTHING;'],
      array['  ON CONFLICT (user_id, role, tenant_id) DO NOTHING;'],
      array[1]),
    ('public.grant_user_role(uuid,app_role,text)', '-- MPW1: in the organisation',
      array['  insert into public.user_roles (user_id, role) values (_user_id, _role) on conflict (user_id, role) do nothing;'],
      array['  -- MPW1: in the organisation the login is in (the caller''s, for a company admin: _assert_may_change_role)'
              || E'\n  insert into public.user_roles (user_id, role, tenant_id)'
              || E'\n  values (_user_id, _role, case when public._role_is_tenant_scoped(_role) then public.get_user_tenant_id(_user_id) end)'
              || E'\n  on conflict (user_id, role, tenant_id) do nothing;'],
      array[1]),
    ('public.svc_platform_claim(uuid,text,text)', '-- MPW1: roles anywhere',
      array['     or exists (select 1 from public.user_roles where user_id = _uid)',
            $a$  insert into public.user_roles (user_id, role) values (_uid, 'company_admin');$a$],
      array['     or exists (select 1 from public.user_role_grants where user_id = _uid) -- MPW1: roles anywhere',
            $a$  insert into public.user_roles (user_id, role, tenant_id) values (_uid, 'company_admin', v_plat.id);$a$],
      array[1, 1]),
    ('public.tg_user_roles_auditor_dedicated()', '-- MPW1: roles anywhere',
      array['    if exists (select 1 from public.user_roles ur' || E'\n'],
      array['    if exists (select 1 from public.user_role_grants ur -- MPW1: roles anywhere' || E'\n'],
      array[1]),
    ('public.tg_tenant_modules_auditor_unstamp()', '-- MPW1: roles anywhere',
      array['       and not exists (select 1 from public.user_roles ur where ur.user_id = p.id' || E'\n'],
      array['       and not exists (select 1 from public.user_role_grants ur where ur.user_id = p.id -- MPW1: roles anywhere' || E'\n'],
      array[1]),
    ('public._auditor_login_is_dedicated(uuid)', '-- MPW1: roles anywhere',
      array[$a$          or (not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role <> 'auditor'::public.app_role)$a$],
      array[$a$          or (not exists (select 1 from public.user_role_grants ur where ur.user_id = _uid and ur.role <> 'auditor'::public.app_role) -- MPW1: roles anywhere$a$],
      array[1]),
    ('public._portal_only_login(uuid)', '-- MPW1: roles anywhere',
      array[$a$     and not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role::text not in ('client'))$a$],
      array[$a$     and not exists (select 1 from public.user_role_grants ur where ur.user_id = _uid and ur.role::text not in ('client')) -- MPW1: roles anywhere$a$],
      array[1]),
    ('public._assert_may_change_role(uuid,uuid,app_role,text)', '-- MPW1: active membership',
      array['  select p.tenant_id into v_target_tenant from public.profiles p where p.id = _user_id;'],
      array['  v_target_tenant := public.get_user_tenant_id(_user_id); -- MPW1: active membership'],
      array[1]),
    ('public._record_user_role_change(text,uuid,app_role,uuid,text,text,text)', '-- MPW1: the role''s organisation',
      array['  select p.tenant_id into v_tenant from public.profiles p where p.id = _user_id;'],
      array['  -- MPW1: the role''s organisation, when it has one (tg_user_roles_history passes it); else the login''s.'
              || E'\n  v_tenant := nullif(current_setting(''protectorcare.role_row_tenant'', true), '''')::uuid;'
              || E'\n  if v_tenant is null then'
              || E'\n    select p.tenant_id into v_tenant from public.profiles p where p.id = _user_id;'
              || E'\n  end if;'],
      array[1]),
    ('public.tg_user_roles_history()', '-- MPW1: role row tenant',
      array[$a$  if tg_op = 'UPDATE' and new.user_id = old.user_id and new.role = old.role then return null; end if;$a$,
            $a$    perform public._record_user_role_change('revoke', old.user_id, old.role, old.id, v_via, v_source, v_reason);$a$,
            $a$    perform public._record_user_role_change('grant', new.user_id, new.role, new.id, v_via, v_source, v_reason);$a$],
      array[$a$  if tg_op = 'UPDATE' and new.user_id = old.user_id and new.role = old.role and new.tenant_id is not distinct from old.tenant_id then return null; end if;$a$,
            $a$    perform set_config('protectorcare.role_row_tenant', coalesce(old.tenant_id::text, ''), true); -- MPW1: role row tenant$a$
              || E'\n' || $a$    perform public._record_user_role_change('revoke', old.user_id, old.role, old.id, v_via, v_source, v_reason);$a$
              || E'\n' || $a$    perform set_config('protectorcare.role_row_tenant', '', true);$a$,
            $a$    perform set_config('protectorcare.role_row_tenant', coalesce(new.tenant_id::text, ''), true);$a$
              || E'\n' || $a$    perform public._record_user_role_change('grant', new.user_id, new.role, new.id, v_via, v_source, v_reason);$a$
              || E'\n' || $a$    perform set_config('protectorcare.role_row_tenant', '', true);$a$],
      array[1, 1, 1]),
    ('public.tg_block_auditor_writes()', '-- MPW1: the table''s new name',
      array[$a$  if tg_table_name in ('profiles', 'user_roles')$a$],
      array[$a$  if tg_table_name in ('profiles', 'user_roles', 'user_role_grants') -- MPW1: the table's new name$a$],
      array[1]),
    ('public.worker_mobile_session_from_login(jsonb)', '-- MPW1: the active organisation''s record',
      array['   where e.user_id = auth.uid() and coalesce(e.is_active, true)' || E'\n'],
      array['   where e.user_id = auth.uid() and coalesce(e.is_active, true)'
              || E'\n     -- MPW1: the active organisation''s record, or one in an organisation the login holds no membership'
              || E'\n     -- in (a subcontractor''s PRTCAS-held row, as before); never one whose membership has stopped'
              || E'\n     and (e.tenant_id = public.get_user_tenant_id(auth.uid())'
              || E'\n          or not exists (select 1 from public.tenant_memberships m where m.user_id = auth.uid() and m.tenant_id = e.tenant_id))' || E'\n'],
      array[1]),
    ('public.worker_mobile_issue_session(uuid,jsonb)', '-- MPW1: not once the membership has stopped',
      array['  IF _tenant_id IS NULL THEN RAISE EXCEPTION ''Employee not found''; END IF;' || E'\n'],
      array['  IF _tenant_id IS NULL THEN RAISE EXCEPTION ''Employee not found''; END IF;'
              || E'\n  -- MPW1: not once the membership has stopped: the record''s login is a former member of its organisation'
              || E'\n  IF EXISTS (SELECT 1 FROM public.employees e'
              || E'\n              WHERE e.id = _employee_id AND e.user_id IS NOT NULL'
              || E'\n                AND EXISTS (SELECT 1 FROM public.tenant_memberships m WHERE m.user_id = e.user_id AND m.tenant_id = e.tenant_id)'
              || E'\n                AND NOT EXISTS (SELECT 1 FROM public.tenant_memberships m'
              || E'\n                                 WHERE m.user_id = e.user_id AND m.tenant_id = e.tenant_id AND m.status = ''active'')) THEN'
              || E'\n    RAISE EXCEPTION ''Employee not found'';'
              || E'\n  END IF;' || E'\n'],
      array[1]),
    -- SEC6's purge (20261226060400): a login's own roles are user_role_grants now, and are not a row that still names
    -- it; an active membership elsewhere is access elsewhere; the purge removes its organisation's roles by their
    -- organisation (through the view they no longer show once the profile has left), and a login that is also an
    -- active member of another organisation moves to it, as when a membership ends.
    ('public._login_still_named(uuid)', '-- MPW1: its roles are user_role_grants',
      array[$a$       and con.conrelid <> 'public.user_roles'::regclass$a$ || E'\n'],
      array[$a$       and con.conrelid <> 'public.user_role_grants'::regclass -- MPW1: its roles are user_role_grants (user_roles is a view)$a$ || E'\n'],
      array[1]),
    ('public._login_has_other_access(uuid)', '-- MPW1: an active membership',
      array['      or exists (select 1 from public.employees e where e.user_id = _uid and e.deleted_at is null)' || E'\n'],
      array['      -- MPW1: an active membership of another organisation (the purged one''s memberships went with its rows)'
              || E'\n      or exists (select 1 from public.tenant_memberships m where m.user_id = _uid and m.status = ''active'')'
              || E'\n      or exists (select 1 from public.employees e where e.user_id = _uid and e.deleted_at is null)' || E'\n'],
      array[1]),
    ('public._tenant_purge_apply(uuid,uuid)', '-- MPW1: roles belong to an organisation',
      array[$a$'public.profiles'::regclass::oid, 'public.user_roles'::regclass::oid]$a$,
            $a$  with u as (update public.profiles set tenant_id = null where tenant_id = _tenant_id returning id)$a$ || E'\n',
            $a$  delete from public.user_roles where user_id = any (v_users)$a$
              || E'\n' || $a$     and role in ('company_admin'::app_role, 'manager'::app_role, 'employee'::app_role, 'viewer'::app_role);$a$ || E'\n',
            $a$           where be.tenant_id = _tenant_id) x$a$ || E'\n'],
      array[$a$'public.profiles'::regclass::oid, 'public.user_role_grants'::regclass::oid]$a$,
            $a$  -- MPW1: roles belong to an organisation. A login that is still an active member of another organisation$a$
              || E'\n' || $a$  -- moves to it (its latest, as when a membership ends), any other to none; the memberships here go with$a$
              || E'\n' || $a$  -- the rows (step 7), its triggers off like the profile's. An auditor's stamp is cleared as before.$a$
              || E'\n' || $a$  with u as (update public.profiles p$a$
              || E'\n' || $a$                set tenant_id = case when public._is_auditor_login_raw(p.id) then null else$a$
              || E'\n' || $a$                  (select m.tenant_id from public.tenant_memberships m$a$
              || E'\n' || $a$                    where m.user_id = p.id and m.status = 'active' and m.tenant_id <> _tenant_id$a$
              || E'\n' || $a$                    order by m.joined_at desc, m.id limit 1) end$a$
              || E'\n' || $a$              where p.tenant_id = _tenant_id returning p.id)$a$ || E'\n',
            $a$  -- (MPW1: from user_role_grants: every role in this organisation, whoever holds it, and the organisation roles$a$
              || E'\n' || $a$  -- with none of the logins that were in it. Through the user_roles view the first would no longer show once$a$
              || E'\n' || $a$  -- the profile has left, and a login that moved to another organisation would lose that one's.)$a$
              || E'\n' || $a$  delete from public.user_role_grants g$a$
              || E'\n' || $a$   where g.tenant_id = _tenant_id$a$
              || E'\n' || $a$      or (g.user_id = any (v_users) and g.tenant_id is null$a$
              || E'\n' || $a$          and g.role in ('company_admin'::app_role, 'manager'::app_role, 'employee'::app_role, 'viewer'::app_role));$a$ || E'\n',
            $a$           where be.tenant_id = _tenant_id$a$
              || E'\n' || $a$    -- (MPW1: and every login that is or was a member: one kept earlier only because this organisation's$a$
              || E'\n' || $a$    -- record of its ended membership named it goes once that record goes)$a$
              || E'\n' || $a$    union select tm.user_id from public.tenant_memberships tm where tm.tenant_id = _tenant_id) x$a$ || E'\n'],
      array[1, 1, 1, 1]),
    ('public._reviewed_profile_tenant_writers()', 'tg_tenant_membership_changed()',
      array[$a$               'tg_tenant_modules_auditor_unstamp()']::text[];$a$],
      array[$a$               'tg_tenant_modules_auditor_unstamp()', 'tg_tenant_membership_changed()']::text[];$a$],
      array[1]);
do $$
declare r record; v_def text; i int; n int; v_bad text := '';
begin
  for r in select * from pg_temp.mpw1_patches order by ord loop
    v_def := replace(pg_get_functiondef(r.fn::regprocedure), E'\r\n', E'\n');
    continue when position(lower(r.marker) in lower(v_def)) > 0;
    for i in 1 .. array_length(r.anchors, 1) loop
      n := (length(v_def) - length(replace(v_def, r.anchors[i], ''))) / length(r.anchors[i]);
      if n <> r.counts[i] then v_bad := v_bad || format('%s anchor %s occurs %s times, expected %s; ', r.fn, i, n, r.counts[i]); end if;
    end loop;
  end loop;
  if v_bad <> '' then
    raise exception 'MPW1: this database''s functions differ from the ones this migration was written against: %', v_bad;
  end if;
end $$;

-- ============================================================================================================
-- 1. Memberships
-- ============================================================================================================
create table public.tenant_memberships (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('worker', 'staff', 'portal', 'space')),
  status text not null default 'active' check (status in ('active', 'ended')),
  created_via text not null default 'profile',
  joined_at timestamptz not null default now(),
  ended_at timestamptz,
  ended_reason text,
  constraint tenant_memberships_user_tenant_key unique (user_id, tenant_id),
  constraint tenant_memberships_ended_has_time check ((status = 'ended') = (ended_at is not null))
);
create index tenant_memberships_tenant_idx on public.tenant_memberships (tenant_id, status);
comment on table public.tenant_memberships is
  'MPW1: the organisations a login belongs to. get_user_tenant_id() resolves profiles.tenant_id only while its membership is active. Written by server code only (setting profiles.tenant_id activates; leaving or ending ends).';
alter table public.tenant_memberships enable row level security;
create policy tenant_memberships_own_read on public.tenant_memberships for select to authenticated
  using (user_id = auth.uid());
revoke all on public.tenant_memberships from public, anon, authenticated;
grant select on public.tenant_memberships to authenticated;
grant all on public.tenant_memberships to service_role;
-- An auditor session writes nothing (memberships included).
select public._attach_auditor_write_block();

-- Organisation roles: the ones that need a tenant_id.
create or replace function public._role_is_tenant_scoped(_role public.app_role)
returns boolean language sql immutable set search_path to 'pg_catalog'
as $$ select _role::text in ('company_admin', 'manager', 'employee', 'viewer') $$;
revoke execute on function public._role_is_tenant_scoped(public.app_role) from public, anon;
grant execute on function public._role_is_tenant_scoped(public.app_role) to authenticated, service_role;

-- ============================================================================================================
-- 2. Roles belong to an organisation: user_roles -> user_role_grants, and user_roles becomes a view
-- ============================================================================================================
alter table public.user_roles rename to user_role_grants;
alter table public.user_role_grants add column tenant_id uuid references public.tenants(id) on delete cascade;
comment on column public.user_role_grants.tenant_id is
  'MPW1: the organisation the role belongs to; required for company_admin, manager, employee and viewer, empty for platform_admin, auditor, family, client, partner and provider.';

-- Backfill: an organisation role belongs to the organisation its login is in. (The history trigger skips an update
-- that keeps the login and the role, so the backfill writes no history.)
update public.user_role_grants g set tenant_id = p.tenant_id
  from public.profiles p
 where p.id = g.user_id and p.tenant_id is not null and g.tenant_id is null
   and public._role_is_tenant_scoped(g.role);

alter table public.user_role_grants drop constraint user_roles_user_id_role_key;
alter table public.user_role_grants
  add constraint user_role_grants_user_role_tenant_key unique nulls not distinct (user_id, role, tenant_id);
create index user_role_grants_tenant_idx on public.user_role_grants (tenant_id) where tenant_id is not null;

-- Only organisation roles carry an organisation. (An organisation role with none is a login that is in no
-- organisation: it applies only while that stays so; see has_role.)
alter table public.user_role_grants add constraint user_role_grants_tenant_scope
  check (public._role_is_tenant_scoped(role) or tenant_id is null);

-- ============================================================================================================
-- 3. The resolver and the role check
-- ============================================================================================================
-- An auditor login, read from the tables themselves (not the user_roles view, which calls the resolver).
create or replace function public._is_auditor_login_raw(_uid uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$
  select _uid is not null and (
    exists (select 1 from public.user_role_grants g where g.user_id = _uid and g.role = 'auditor'::public.app_role)
    or exists (select 1 from public.auditor_assignments aa where aa.auditor_user_id = _uid)
    or exists (select 1 from public.auditor_accounts ac where ac.user_id = _uid))
$$;
revoke execute on function public._is_auditor_login_raw(uuid) from public, anon, authenticated;

-- A login with no membership rows at all behaves as before MPW1: its profile's organisation, and its roles with no
-- organisation apply. After the backfill below no such login has an organisation, except auditor logins (handled on
-- their own): such logins come only from rows loaded with triggers off (a restore, a test fixture), and server code
-- cannot delete memberships (they are ended, below).
create or replace function public._is_legacy_login(_uid uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$ select not exists (select 1 from public.tenant_memberships m where m.user_id = _uid) $$;
revoke execute on function public._is_legacy_login(uuid) from public, anon;
grant execute on function public._is_legacy_login(uuid) to authenticated, service_role;

create or replace function public.get_user_tenant_id(_user_id uuid)
returns uuid language sql stable security definer set search_path to 'public'
as $$
  -- MPW1: the profile's organisation while its membership is active. As before MPW1: an auditor login (its
  -- organisation is the assignment stamp, set and cleared by auditor_begin_session and the revoke paths; it never
  -- gets a membership, though one it held before it became an auditor login may remain, ended), and a login with no
  -- memberships at all (rows loaded with triggers off).
  select p.tenant_id from public.profiles p
   where p.id = _user_id and p.tenant_id is not null
     and (exists (select 1 from public.tenant_memberships m
                   where m.user_id = p.id and m.tenant_id = p.tenant_id and m.status = 'active')
          or not exists (select 1 from public.tenant_memberships m where m.user_id = p.id)
          or public._is_auditor_login_raw(p.id))
$$;

create or replace function public.has_role(_user_id uuid, _role public.app_role)
returns boolean language sql stable security definer set search_path to 'public'
as $$
  -- MPW1: an organisation role counts in its own organisation only, while it is the login's active one; the other
  -- roles count everywhere. An organisation role with no organisation counts while the login is in none, or for a
  -- login with no memberships (as before).
  select exists (
    select 1 from public.user_role_grants g
     where g.user_id = _user_id and g.role = _role
       and (not public._role_is_tenant_scoped(g.role)
            or g.tenant_id is not distinct from public.get_user_tenant_id(_user_id)
            or (g.tenant_id is null and public._is_legacy_login(_user_id))))
$$;

-- The roles that apply, for every reader of user_roles. security_invoker: a client reads it under
-- user_role_grants' own policies (tightened below).
create view public.user_roles with (security_invoker = true) as
  select g.id, g.user_id, g.role, g.tenant_id
    from public.user_role_grants g
   where not public._role_is_tenant_scoped(g.role)
      or g.tenant_id is not distinct from public.get_user_tenant_id(g.user_id)
      or (g.tenant_id is null and public._is_legacy_login(g.user_id));
comment on view public.user_roles is
  'MPW1: the roles that apply to each login: its active organisation''s (user_role_grants.tenant_id = get_user_tenant_id) and the ones that belong to no organisation. Writes go through to user_role_grants; a delete removes only roles that apply.';
revoke all on public.user_roles from public, anon, authenticated;
grant select on public.user_roles to authenticated;
grant all on public.user_roles to service_role;

-- A role inserted without tenant_id takes the login's active organisation (the meaning it had before). Rows loaded
-- with triggers off (a restore) keep the organisation they had.
create or replace function public.tg_user_role_grants_fill_tenant()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
begin
  if public._role_is_tenant_scoped(new.role) then
    if new.tenant_id is null then
      new.tenant_id := public.get_user_tenant_id(new.user_id);
    end if;
  elsif new.tenant_id is not null then
    raise exception 'role_has_no_tenant' using errcode = '23514',
      detail = format('%s does not belong to an organisation.', new.role);
  end if;
  return new;
end $$;
revoke execute on function public.tg_user_role_grants_fill_tenant() from public, anon, authenticated;
create trigger trg_user_role_grants_fill_tenant before insert or update of role on public.user_role_grants
  for each row execute function public.tg_user_role_grants_fill_tenant();

-- Rows a login reads as its own: hidden while another organisation is active, if the login is (or was) a member of
-- the row's organisation. No organisation on the row, or no membership in it (portal logins): shown, as before.
create or replace function public._own_row_tenant_ok(_tenant uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$
  select _tenant is null
      or _tenant is not distinct from public.get_user_tenant_id(auth.uid())
      or not exists (select 1 from public.tenant_memberships m where m.user_id = auth.uid() and m.tenant_id = _tenant)
$$;
revoke execute on function public._own_row_tenant_ok(uuid) from public, anon;
grant execute on function public._own_row_tenant_ok(uuid) to authenticated, service_role;

-- A portal row (the login's own client or family record): access comes from the portal link, not a membership, so a
-- membership that has ended does not hide it (a former worker who is also a participant's family keeps that); only
-- an active membership in another organisation than the active one does (it shows once switched there).
create or replace function public._own_portal_row_ok(_tenant uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$
  select _tenant is null
      or _tenant is not distinct from public.get_user_tenant_id(auth.uid())
      or not exists (select 1 from public.tenant_memberships m
                      where m.user_id = auth.uid() and m.tenant_id = _tenant and m.status = 'active')
$$;
revoke execute on function public._own_portal_row_ok(uuid) from public, anon;
grant execute on function public._own_portal_row_ok(uuid) to authenticated, service_role;

-- What a membership is (a staff role marks it staff, below).
create or replace function public._membership_kind(_uid uuid, _tenant uuid)
returns text language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$
  select case
    when exists (select 1 from public.business_entities b where b.own_tenant_id = _tenant) then 'space'
    when exists (select 1 from public.user_role_grants g
                  where g.user_id = _uid and (g.tenant_id = _tenant or g.role = 'platform_admin')
                    and g.role in ('company_admin', 'manager', 'viewer', 'platform_admin')) then 'staff'
    when exists (select 1 from public.clients c where c.user_id = _uid and c.tenant_id = _tenant)
      or exists (select 1 from public.family_portal_users f where f.user_id = _uid and f.tenant_id = _tenant) then 'portal'
    else 'worker' end
$$;
revoke execute on function public._membership_kind(uuid, uuid) from public, anon, authenticated;

-- ============================================================================================================
-- 4. Memberships follow profiles.tenant_id; a membership that stops takes the login's roles and sessions there
-- ============================================================================================================
create or replace function public.tg_profiles_tenant_membership()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
declare v_old uuid := case when tg_op = 'UPDATE' then old.tenant_id end;
begin
  if new.tenant_id is not distinct from v_old then return null; end if;
  -- An auditor login has no memberships: its organisation is the assignment stamp.
  if public._is_auditor_login_raw(new.id) then return null; end if;
  -- A switch between the login's own active memberships (T2's switch sets this) leaves them alone; the
  -- organisation switched to must be one of them.
  if coalesce(current_setting('protectorcare.tenant_switch', true), '') = 'on' then
    if new.tenant_id is not null and not exists (select 1 from public.tenant_memberships m
         where m.user_id = new.id and m.tenant_id = new.tenant_id and m.status = 'active') then
      raise exception 'not_a_member' using errcode = '42501',
        detail = 'A login switches only to an organisation it is an active member of.';
    end if;
    return null;
  end if;
  -- Server code put the login in another organisation (or in none): it has left the one it was in.
  perform set_config('protectorcare.membership_sync', 'on', true);
  if v_old is not null then
    update public.tenant_memberships m set status = 'ended', ended_at = now(), ended_reason = 'left'
     where m.user_id = new.id and m.tenant_id = v_old and m.status = 'active';
  end if;
  if new.tenant_id is not null then
    insert into public.tenant_memberships as m (user_id, tenant_id, kind, created_via)
    values (new.id, new.tenant_id, public._membership_kind(new.id, new.tenant_id), 'profile')
    on conflict (user_id, tenant_id) do update
      set status = 'active', ended_at = null, ended_reason = null, kind = excluded.kind
      where m.status <> 'active';
  end if;
  perform set_config('protectorcare.membership_sync', '', true);
  return null;
end $$;
revoke execute on function public.tg_profiles_tenant_membership() from public, anon, authenticated;
create trigger trg_profiles_tenant_membership after insert or update of tenant_id on public.profiles
  for each row execute function public.tg_profiles_tenant_membership();

-- A membership's login and organisation never change, and it is never deleted except with its login or its
-- organisation: one that stops is ended, and stays as history.
create or replace function public.tg_tenant_memberships_guard()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() <= 1 then
      raise exception 'membership_delete_refused' using errcode = '42501',
        detail = 'End the membership instead (status ended): it then stays as history.';
    end if;
    return old;
  end if;
  if new.user_id is distinct from old.user_id or new.tenant_id is distinct from old.tenant_id then
    raise exception 'membership_is_fixed' using errcode = '42501',
      detail = 'A membership''s login and organisation do not change: end it and start another.';
  end if;
  return new;
end $$;
revoke execute on function public.tg_tenant_memberships_guard() from public, anon, authenticated;
create trigger trg_tenant_memberships_guard before update or delete on public.tenant_memberships
  for each row execute function public.tg_tenant_memberships_guard();

-- After any change to a membership: one that stopped (ended, or deleted with its organisation or login) takes the
-- login's roles there and revokes its worker-app sessions there; and the login's profile always points at an active
-- membership, or at none (the latest other active one is taken).
create or replace function public.tg_tenant_membership_changed()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := case when tg_op = 'DELETE' then old.user_id else new.user_id end;
  v_stopped uuid;
  v_next uuid;
begin
  if tg_op = 'DELETE' and old.status = 'active' then
    v_stopped := old.tenant_id;
  elsif tg_op = 'UPDATE' and old.status = 'active' and new.status <> 'active' then
    v_stopped := new.tenant_id;
  end if;
  if v_stopped is not null then
    delete from public.user_role_grants g where g.user_id = v_uid and g.tenant_id = v_stopped;
    update public.worker_mobile_sessions s set revoked_at = now()
     where s.tenant_id = v_stopped and s.revoked_at is null
       and s.employee_id in (select e.id from public.employees e where e.tenant_id = v_stopped and e.user_id = v_uid);
  end if;
  -- (tg_profiles_tenant_membership is moving the profile itself: only honoured inside a trigger, never as a
  -- session setting)
  if pg_trigger_depth() > 1 and coalesce(current_setting('protectorcare.membership_sync', true), '') = 'on' then return null; end if;
  if public._is_auditor_login_raw(v_uid) then return null; end if;
  if exists (select 1 from public.profiles p where p.id = v_uid
              and (p.tenant_id is null
                   or not exists (select 1 from public.tenant_memberships m
                                   where m.user_id = p.id and m.tenant_id = p.tenant_id and m.status = 'active'))) then
    select m.tenant_id into v_next from public.tenant_memberships m
     where m.user_id = v_uid and m.status = 'active' order by m.joined_at desc, m.id limit 1;
    update public.profiles p set tenant_id = v_next, updated_at = now()
     where p.id = v_uid and p.tenant_id is distinct from v_next
       and (v_next is not null or not public._is_legacy_login(v_uid));
  end if;
  return null;
end $$;
revoke execute on function public.tg_tenant_membership_changed() from public, anon, authenticated;
create trigger trg_tenant_membership_changed after insert or update or delete on public.tenant_memberships
  for each row execute function public.tg_tenant_membership_changed();

-- Backfill: one membership per profile with an organisation (auditor logins excepted).
insert into public.tenant_memberships (user_id, tenant_id, kind, created_via, joined_at)
select p.id, p.tenant_id, public._membership_kind(p.id, p.tenant_id), 'backfill', coalesce(p.created_at, now())
  from public.profiles p
  join auth.users u on u.id = p.id
 where p.tenant_id is not null and not public._is_auditor_login_raw(p.id)
on conflict (user_id, tenant_id) do nothing;

-- A profile outlives an organisation it was in (it may be in others; the membership trigger moves it there).
alter table public.profiles drop constraint profiles_tenant_id_fkey,
  add constraint profiles_tenant_id_fkey foreign key (tenant_id) references public.tenants(id) on delete set null;

-- One live employee record per login per organisation (my_employee_id() and own-record lookups expect one). A
-- subcontractor's worker rows are apart (BR-1: one PRTCAS-held row per subcontractor a login works for).
create unique index employees_tenant_user_key on public.employees (tenant_id, user_id)
  where user_id is not null and deleted_at is null and subcontractor_entity_id is null;

-- The last company admin: the organisation the role belongs to (a legacy role with none: its login's); a role that
-- does not apply there now (its login is not an active member), or an organisation being deleted, leaves the
-- organisation's admins as they are; the admins counted are the logins whose roles apply there (the user_roles view).
create or replace function public.tg_keep_last_company_admin()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  v_tenant uuid;
  v_left int;
begin
  if auth.uid() is null then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if old.role <> 'company_admin'::app_role then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'UPDATE' and new.role = 'company_admin'::app_role and new.user_id = old.user_id
     and new.tenant_id is not distinct from old.tenant_id then
    return new;
  end if;
  v_tenant := coalesce(old.tenant_id, (select p.tenant_id from public.profiles p where p.id = old.user_id));
  if v_tenant is null
     or not exists (select 1 from public.tenants t where t.id = v_tenant)
     or public.get_user_tenant_id(old.user_id) is distinct from v_tenant
     or (old.tenant_id is null and not public._is_legacy_login(old.user_id)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  select count(*) into v_left
  from public.user_roles ur join public.profiles p on p.id = ur.user_id
  where p.tenant_id = v_tenant and ur.role = 'company_admin'::app_role and ur.id <> old.id;
  if v_left = 0 then
    raise exception 'LAST_COMPANY_ADMIN: this is the organisation''s only company admin. Make someone else a company admin first.'
      using errcode = '23514';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
drop trigger trg_keep_last_company_admin on public.user_role_grants;
create trigger trg_keep_last_company_admin before delete or update of role, user_id, tenant_id on public.user_role_grants
  for each row execute function public.tg_keep_last_company_admin();

-- ============================================================================================================
-- 4b. Workers only: several active memberships are for workers (owner decision 1, 2026-12-26)
-- ============================================================================================================
create or replace function public._role_is_staff(_role public.app_role)
returns boolean language sql immutable set search_path to 'pg_catalog'
as $$ select _role::text in ('company_admin', 'manager', 'viewer', 'platform_admin') $$;
revoke execute on function public._role_is_staff(public.app_role) from public, anon, authenticated;

create or replace function public.tg_tenant_memberships_workers_only()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
begin
  if new.status <> 'active' then return new; end if;
  -- (one login's membership and role changes are decided one after another)
  perform pg_advisory_xact_lock(hashtextextended('mpw1_login:' || new.user_id::text, 0));
  if not exists (select 1 from public.tenant_memberships m
                  where m.user_id = new.user_id and m.status = 'active' and m.tenant_id <> new.tenant_id) then
    return new;
  end if;
  -- a second active membership: worker memberships of a login with no staff or admin role only
  if new.kind <> 'worker'
     or exists (select 1 from public.tenant_memberships m
                 where m.user_id = new.user_id and m.status = 'active' and m.tenant_id <> new.tenant_id and m.kind <> 'worker')
     or exists (select 1 from public.user_role_grants g where g.user_id = new.user_id and public._role_is_staff(g.role)) then
    raise exception 'multi_membership_workers_only' using errcode = '42501',
      detail = 'For now a login belongs to more than one organisation only as a worker: a login with a staff or admin role belongs to one.';
  end if;
  return new;
end $$;
revoke execute on function public.tg_tenant_memberships_workers_only() from public, anon, authenticated;
create trigger trg_tenant_memberships_workers_only before insert or update of status, kind on public.tenant_memberships
  for each row execute function public.tg_tenant_memberships_workers_only();

create or replace function public.tg_user_role_grants_workers_only()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
begin
  if not public._role_is_staff(new.role) then return new; end if;
  -- (one login's membership and role changes are decided one after another)
  perform pg_advisory_xact_lock(hashtextextended('mpw1_login:' || new.user_id::text, 0));
  if (select count(*) from public.tenant_memberships m where m.user_id = new.user_id and m.status = 'active') > 1 then
    raise exception 'multi_membership_workers_only' using errcode = '42501',
      detail = format('%s cannot be given to a login that belongs to more than one organisation: for now that is for workers only.', new.role);
  end if;
  return new;
end $$;
revoke execute on function public.tg_user_role_grants_workers_only() from public, anon, authenticated;
create trigger trg_user_role_grants_workers_only before insert or update of role, user_id on public.user_role_grants
  for each row execute function public.tg_user_role_grants_workers_only();

-- A staff or admin role marks the login's membership there (or, for platform_admin, its memberships) as staff.
create or replace function public.tg_user_role_grants_membership_kind()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
begin
  if public._role_is_staff(new.role) then
    update public.tenant_memberships m set kind = 'staff'
     where m.user_id = new.user_id and (m.tenant_id = new.tenant_id or new.tenant_id is null) and m.kind = 'worker';
  end if;
  return null;
end $$;
revoke execute on function public.tg_user_role_grants_membership_kind() from public, anon, authenticated;
create trigger trg_user_role_grants_membership_kind after insert or update of role on public.user_role_grants
  for each row execute function public.tg_user_role_grants_membership_kind();
-- (the backfill's kinds, from the roles now in place)
update public.tenant_memberships m set kind = 'staff'
 where m.kind = 'worker' and exists (select 1 from public.user_role_grants g
        where g.user_id = m.user_id and (g.tenant_id = m.tenant_id or g.tenant_id is null) and public._role_is_staff(g.role));

-- ============================================================================================================
-- 5. Policies
-- ============================================================================================================
-- user_role_grants' own read policies: a login still reads all of its own roles; others' roles only where they
-- belong to the reader's organisation or to none (never another organisation's).
alter policy "Users can view roles in their tenant" on public.user_role_grants
  using ((user_id in (select profiles.id from public.profiles where profiles.tenant_id = public.get_user_tenant_id(auth.uid())))
         and (tenant_id is null or tenant_id = public.get_user_tenant_id(auth.uid())));
alter policy company_admins_read_tenant_roles on public.user_role_grants
  using ((user_id = auth.uid())
         or public.has_role(auth.uid(), 'platform_admin'::public.app_role)
         or (public.has_role(auth.uid(), 'company_admin'::public.app_role)
             and user_id in (select profiles.id from public.profiles where profiles.tenant_id = public.get_user_tenant_id(auth.uid()))
             and (tenant_id is null or tenant_id = public.get_user_tenant_id(auth.uid()))));

-- Policies elsewhere that read user_roles were bound to the table when created, so after the rename they read
-- user_role_grants; point them at the view (the roles that apply).
do $$
declare r record; v_q text; v_w text; v_sql text;
begin
  for r in
    select distinct p.polname, n.nspname, c.relname, pg_get_expr(p.polqual, p.polrelid) as q, pg_get_expr(p.polwithcheck, p.polrelid) as w
      from pg_depend d join pg_policy p on p.oid = d.objid
      join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
     where d.classid = 'pg_policy'::regclass and d.refobjid = 'public.user_role_grants'::regclass
       and p.polrelid <> 'public.user_role_grants'::regclass
  loop
    v_q := regexp_replace(r.q, '\m(public\.)?user_role_grants\M', 'public.user_roles', 'g');
    v_w := regexp_replace(r.w, '\m(public\.)?user_role_grants\M', 'public.user_roles', 'g');
    v_sql := format('alter policy %I on %I.%I', r.polname, r.nspname, r.relname)
          || case when v_q is not null then format(' using (%s)', v_q) else '' end
          || case when v_w is not null then format(' with check (%s)', v_w) else '' end;
    execute v_sql;
  end loop;
  if exists (select 1 from pg_depend d join pg_policy p on p.oid = d.objid
              where d.classid = 'pg_policy'::regclass and d.refobjid = 'public.user_role_grants'::regclass
                and p.polrelid <> 'public.user_role_grants'::regclass) then
    raise exception 'MPW1: a policy still reads user_role_grants directly';
  end if;
end $$;

-- Own-row policies: add the organisation check to the "it is mine" branch. Each anchor must occur exactly once.
do $$
declare
  r record; v_expr text; v_new text;
begin
  for r in select * from (values
    ('public', 'notifications', 'Users can view own notifications', 'q', '(user_id = auth.uid())', '((user_id = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'notifications', 'Users can update own notifications', 'q', '(user_id = auth.uid())', '((user_id = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'notifications', 'Users can delete own notifications', 'q', '(user_id = auth.uid())', '((user_id = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'channel_members', 'chat_members_read', 'q', '(user_id = auth.uid())', '((user_id = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'kb_acknowledgements', 'kb_ack_read', 'q', '(user_id = auth.uid())', '((user_id = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'user_presence', 'presence_rw', 'q', '(user_id = auth.uid())', '((user_id = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'user_role_history', 'user_role_history_read', 'q', '(user_id = auth.uid())', '((user_id = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'clients', 'Client reads own record', 'q', '(user_id = auth.uid())', '((user_id = auth.uid()) AND public._own_portal_row_ok(tenant_id))'),
    ('public', 'care_plans', 'Client reads own care plans', 'q', '(c.user_id = auth.uid())', '((c.user_id = auth.uid()) AND public._own_portal_row_ok(c.tenant_id))'),
    ('public', 'client_shifts', 'Client reads own shifts', 'q', '(c.user_id = auth.uid())', '((c.user_id = auth.uid()) AND public._own_portal_row_ok(c.tenant_id))'),
    ('public', 'family_portal_users', 'Family reads own portal user row', 'q', '(user_id = auth.uid())', '((user_id = auth.uid()) AND public._own_portal_row_ok(tenant_id))'),
    ('public', 'helpdesk_tickets', 'helpdesk_tickets_read', 'q', '(requester_user_id = auth.uid())', '((requester_user_id = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'helpdesk_ticket_messages', 'helpdesk_messages_read', 'q', '(t.requester_user_id = auth.uid())', '((t.requester_user_id = auth.uid()) AND public._own_row_tenant_ok(t.tenant_id))'),
    ('public', 'worker_referrals', 'Workers see own referrals', 'q', '(submitted_by = auth.uid())', '((submitted_by = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'profile_change_requests', 'Workers see own requests', 'q', '(requested_by = auth.uid())', '((requested_by = auth.uid()) AND public._own_row_tenant_ok(tenant_id))'),
    ('public', 'portal_requests', 'Requesters see own portal requests', 'q', '(requested_by = auth.uid())', '((requested_by = auth.uid()) AND public._own_row_tenant_ok(tenant_id))')
    -- (storage qualification_docs_read's own-file branch needs nothing: its employees lookup runs under the
    -- caller's employees policies, which already show only the active organisation's records)
  ) as x(nsp, tbl, pol, part, anchor, repl)
  loop
    select case r.part when 'q' then pg_get_expr(p.polqual, p.polrelid) else pg_get_expr(p.polwithcheck, p.polrelid) end
      into v_expr
      from pg_policy p where p.polrelid = format('%I.%I', r.nsp, r.tbl)::regclass and p.polname = r.pol;
    if v_expr is null then
      raise exception 'MPW1: policy %.% "%" not found', r.nsp, r.tbl, r.pol;
    end if;
    if (length(v_expr) - length(replace(v_expr, r.anchor, ''))) / length(r.anchor) <> 1 then
      raise exception 'MPW1: policy %.% "%": anchor % does not occur exactly once', r.nsp, r.tbl, r.pol, r.anchor;
    end if;
    v_new := replace(v_expr, r.anchor, r.repl);
    execute format('alter policy %I on %I.%I %s (%s)', r.pol, r.nsp, r.tbl,
                   case r.part when 'q' then 'using' else 'with check' end, v_new);
  end loop;
end $$;

-- Policies that read the caller's organisation straight from profiles read it through the resolver (so an ended
-- membership counts), the same value while the membership is active.
do $$
declare r record; v_q text; v_w text; v_sql text;
  c_pat constant text := '\(\s*SELECT\s+(profiles|p)\.tenant_id\s+FROM\s+profiles(\s+p)?\s+WHERE\s+\(\s*(profiles|p)\.id\s*=\s*auth\.uid\(\)\s*\)\s*\)';
begin
  for r in
    select p.polname, n.nspname, c.relname, pg_get_expr(p.polqual, p.polrelid) as q, pg_get_expr(p.polwithcheck, p.polrelid) as w
      from pg_policy p join pg_class c on c.oid = p.polrelid join pg_namespace n on n.oid = c.relnamespace
     where coalesce(pg_get_expr(p.polqual, p.polrelid), '') ~* c_pat or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') ~* c_pat
  loop
    v_q := regexp_replace(r.q, c_pat, '( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)', 'gi');
    v_w := regexp_replace(r.w, c_pat, '( SELECT public.get_user_tenant_id(auth.uid()) AS get_user_tenant_id)', 'gi');
    v_sql := format('alter policy %I on %I.%I', r.polname, r.nspname, r.relname)
          || case when v_q is not null then format(' using (%s)', v_q) else '' end
          || case when v_w is not null then format(' with check (%s)', v_w) else '' end;
    execute v_sql;
  end loop;
  if exists (select 1 from pg_policy p
              where coalesce(pg_get_expr(p.polqual, p.polrelid), '') ~* c_pat or coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') ~* c_pat) then
    raise exception 'MPW1: a policy still reads the caller''s organisation from profiles';
  end if;
end $$;

-- user_role_grants' admin write policies (no client holds the write grant today): a company admin writes only its own
-- organisation's roles, and roles that belong to no organisation.
alter policy admins_insert_roles on public.user_role_grants
  with check (public.has_role(auth.uid(), 'platform_admin'::public.app_role)
              or (public.has_role(auth.uid(), 'company_admin'::public.app_role) and role <> 'platform_admin'::public.app_role
                  and user_id in (select profiles.id from public.profiles where profiles.tenant_id = public.get_user_tenant_id(auth.uid()))
                  and (tenant_id = public.get_user_tenant_id(auth.uid()) or (tenant_id is null and not public._role_is_tenant_scoped(role)))));
alter policy admins_update_roles on public.user_role_grants
  using (public.has_role(auth.uid(), 'platform_admin'::public.app_role)
         or (public.has_role(auth.uid(), 'company_admin'::public.app_role)
             and user_id in (select profiles.id from public.profiles where profiles.tenant_id = public.get_user_tenant_id(auth.uid()))
             and (tenant_id = public.get_user_tenant_id(auth.uid()) or (tenant_id is null and not public._role_is_tenant_scoped(role)))))
  with check (public.has_role(auth.uid(), 'platform_admin'::public.app_role)
              or (public.has_role(auth.uid(), 'company_admin'::public.app_role) and role <> 'platform_admin'::public.app_role
                  and user_id in (select profiles.id from public.profiles where profiles.tenant_id = public.get_user_tenant_id(auth.uid()))
                  and (tenant_id = public.get_user_tenant_id(auth.uid()) or (tenant_id is null and not public._role_is_tenant_scoped(role)))));
alter policy admins_delete_roles on public.user_role_grants
  using (public.has_role(auth.uid(), 'platform_admin'::public.app_role)
         or (public.has_role(auth.uid(), 'company_admin'::public.app_role) and role <> 'platform_admin'::public.app_role
             and user_id in (select profiles.id from public.profiles where profiles.tenant_id = public.get_user_tenant_id(auth.uid()))
             and (tenant_id = public.get_user_tenant_id(auth.uid()) or (tenant_id is null and not public._role_is_tenant_scoped(role)))));

-- ============================================================================================================
-- 6. Functions: role writers name the organisation; "holds a role anywhere" checks read every organisation's
--    roles. Patched in place from the live text (line endings made LF first); each anchor must occur exactly the
--    stated number of times, and the result is read back for its marker. A function that already carries its
--    marker is left alone, so a second run changes nothing.
-- ============================================================================================================
do $$
declare
  r record; v_def text; v_new text; i int; n int;
begin
  for r in select * from pg_temp.mpw1_patches order by ord
  loop
    v_def := replace(pg_get_functiondef(r.fn::regprocedure), E'\r\n', E'\n');
    if position(lower(r.marker) in lower(v_def)) > 0 then
      continue;
    end if;
    v_new := v_def;
    for i in 1 .. array_length(r.anchors, 1) loop
      n := (length(v_new) - length(replace(v_new, r.anchors[i], ''))) / length(r.anchors[i]);
      if n <> r.counts[i] then
        raise exception 'MPW1: % anchor % occurs % times, expected %', r.fn, i, n, r.counts[i];
      end if;
      v_new := replace(v_new, r.anchors[i], r.repls[i]);
    end loop;
    execute v_new;
    v_def := replace(pg_get_functiondef(r.fn::regprocedure), E'\r\n', E'\n');
    if position(lower(r.marker) in lower(v_def)) = 0 then
      raise exception 'MPW1: % does not carry its change after patching', r.fn;
    end if;
  end loop;
  -- No live function still targets the old key.
  if exists (select 1 from pg_proc p join pg_namespace s on s.oid = p.pronamespace
              where s.nspname = 'public' and p.prosrc ~* 'on\s+conflict\s*\(\s*user_id\s*,\s*role\s*\)') then
    raise exception 'MPW1: a function still uses ON CONFLICT (user_id, role)';
  end if;
end $$;
comment on function public._login_has_other_access(uuid) is
  'SEC6: true while a login still has access other than the organisation being purged (checked after its rows are gone), an active membership of another organisation included (MPW1).';

commit;
