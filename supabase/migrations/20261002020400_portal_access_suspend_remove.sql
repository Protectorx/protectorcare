-- G18 — Portals → Worker portal / Client portal: suspend or remove portal access WITHOUT
-- deactivating the employee or client record (design: "invite, suspend, remove").
--
--   suspend     worker app: every phone session is revoked, worker_mobile_validate_session refuses
--               the worker's sessions and no new session can be issued (PIN sign-in / setup) until
--               reactivated. Client portal: the participant's own client row is hidden from them
--               (restrictive RLS — every "client reads own …" policy keys on that row), the phone
--               portal no longer recognises them, claim_client_access will not re-link them, and —
--               when the login is ONLY a portal login (no staff role, no family access) — the auth
--               user is banned, so Supabase Auth refuses sign-in and token refresh.
--   reactivate  lifts the suspension (and the ban, if this suspension set it).
--   remove      worker app: sessions revoked, PIN deleted, open invites expired — a fresh invite is
--               needed. Client portal: the login is unlinked from the client and the record is marked
--               so claim_client_access does not silently re-link it by email; a new portal invite
--               links it again. Any suspension is lifted.
-- The employee's is_active and the client's status are never touched.

create table if not exists public.portal_access_suspensions (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  kind          text not null check (kind in ('worker_app', 'client_portal')),
  employee_id   uuid references public.employees(id) on delete cascade,
  client_id     uuid references public.clients(id) on delete cascade,
  user_id       uuid,
  reason        text check (reason is null or length(reason) <= 500),
  auth_banned   boolean not null default false,
  suspended_by  uuid,
  suspended_at  timestamptz not null default now(),
  lifted_at     timestamptz,
  lifted_by     uuid,
  constraint pas_subject check ((kind = 'worker_app' and employee_id is not null and client_id is null)
                                or (kind = 'client_portal' and client_id is not null and employee_id is null))
);
create unique index if not exists pas_one_active_worker on public.portal_access_suspensions (employee_id) where kind = 'worker_app' and lifted_at is null;
create unique index if not exists pas_one_active_client on public.portal_access_suspensions (client_id) where kind = 'client_portal' and lifted_at is null;
create index if not exists pas_user_idx on public.portal_access_suspensions (user_id) where lifted_at is null;
alter table public.portal_access_suspensions enable row level security;
revoke all on public.portal_access_suspensions from anon;
revoke insert, update, delete on public.portal_access_suspensions from authenticated;
grant select on public.portal_access_suspensions to authenticated;
drop policy if exists pas_read on public.portal_access_suspensions;
create policy pas_read on public.portal_access_suspensions for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
              or public.has_role(auth.uid(), 'platform_admin'::app_role)));

alter table public.clients add column if not exists portal_access_removed_at timestamptz;

select public._attach_auditor_write_block();

-- ── checks ──────────────────────────────────────────────────────────────────────────────────────
create or replace function public._worker_app_suspended(_employee_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.portal_access_suspensions s
                  where s.kind = 'worker_app' and s.employee_id = _employee_id and s.lifted_at is null);
$$;
revoke all on function public._worker_app_suspended(uuid) from public, anon, authenticated;

create or replace function public._client_portal_suspended(_uid uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select _uid is not null and exists (
    select 1 from public.portal_access_suspensions s
     where s.kind = 'client_portal' and s.lifted_at is null
       and (s.user_id = _uid or s.client_id in (select c.id from public.clients c where c.user_id = _uid)));
$$;
revoke all on function public._client_portal_suspended(uuid) from public, anon, authenticated;

-- The caller's own state only (used inside an RLS policy, so callable by authenticated — it cannot
-- be pointed at someone else's login).
create or replace function public._my_client_portal_suspended()
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select public._client_portal_suspended(auth.uid());
$$;
revoke all on function public._my_client_portal_suspended() from public, anon;
grant execute on function public._my_client_portal_suspended() to authenticated;

-- ── enforcement: worker app ─────────────────────────────────────────────────────────────────────
create or replace function public.worker_mobile_validate_session(_session_token text)
returns table(session_id uuid, tenant_id uuid, employee_id uuid)
language plpgsql volatile security definer set search_path to 'public' as $$
declare _hash text;
begin
  _hash := encode(digest(_session_token, 'sha256'), 'hex');
  update public.worker_mobile_sessions wms
     set last_seen_at = now()
   where wms.session_token_hash = _hash and wms.revoked_at is null
     and (wms.last_seen_at is null or wms.last_seen_at < now() - interval '1 minute');
  return query
  select wms.id, wms.tenant_id, wms.employee_id
    from public.worker_mobile_sessions wms
   where wms.session_token_hash = _hash and wms.revoked_at is null and wms.expires_at > now()
     and not public._worker_app_suspended(wms.employee_id)
   limit 1;
end; $$;

-- No session can be issued to a suspended worker, whatever path issues it (PIN sign-in, setup).
create or replace function public.tg_worker_session_not_suspended()
returns trigger language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if public._worker_app_suspended(new.employee_id) then raise exception 'worker_app_suspended'; end if;
  return new;
end; $$;
revoke all on function public.tg_worker_session_not_suspended() from public, anon, authenticated;
drop trigger if exists worker_session_not_suspended on public.worker_mobile_sessions;
create trigger worker_session_not_suspended before insert on public.worker_mobile_sessions
  for each row execute function public.tg_worker_session_not_suspended();

-- ── enforcement: client portal ──────────────────────────────────────────────────────────────────
drop policy if exists client_portal_suspended_block on public.clients;
create policy client_portal_suspended_block on public.clients as restrictive for select to authenticated
  using (user_id is distinct from auth.uid() or not public._my_client_portal_suspended());

create or replace function public.claim_client_access()
  returns uuid language plpgsql volatile security definer set search_path to 'public'
as $function$
declare _uid uuid := auth.uid(); _email text; _row public.clients%rowtype;
begin
  if _uid is null then return null; end if;
  if public._client_portal_suspended(_uid) then return null; end if;
  select email into _email from auth.users where id = _uid;
  if _email is null then return null; end if;
  select * into _row from public.clients
   where lower(email) = lower(_email) and deleted_at is null and (user_id is null or user_id = _uid)
     and (portal_access_removed_at is null or user_id = _uid)
   order by (user_id = _uid) desc nulls last limit 1;
  if _row.id is null then return null; end if;
  if exists (select 1 from public.portal_access_suspensions s where s.kind = 'client_portal' and s.client_id = _row.id and s.lifted_at is null) then
    return null;
  end if;
  update public.clients set user_id = _uid where id = _row.id;
  insert into public.user_roles (user_id, role) values (_uid, 'client') on conflict (user_id, role) do nothing;
  return _row.id;
end;
$function$;
revoke execute on function public.claim_client_access() from anon, public;
grant execute on function public.claim_client_access() to authenticated;

-- The phone portal: a suspended participant is not recognised as one.
do $$
declare d text; n int;
begin
  d := pg_get_functiondef('public._mportal_viewer()'::regprocedure);
  select count(*) into n from regexp_matches(d, 'where cl\.user_id = v_uid and cl\.deleted_at is null', 'g');
  if n <> 1 then raise exception 'G18: _mportal_viewer patch expected 1 match, found %', n; end if;
  d := replace(d, 'where cl.user_id = v_uid and cl.deleted_at is null',
                  'where cl.user_id = v_uid and cl.deleted_at is null and not public._client_portal_suspended(v_uid)');
  execute d;
end $$;

-- ── the action ──────────────────────────────────────────────────────────────────────────────────
-- A login is "portal only" when it has no staff role and no live family access — only then is it
-- safe to ban at the auth level (a ban would also lock a staff member out of their work login).
create or replace function public._portal_only_login(_uid uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select _uid is not null
     and not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role::text not in ('client'))
     and not exists (select 1 from public.employees e where e.user_id = _uid and e.deleted_at is null)
     and not exists (select 1 from public.family_portal_users f where f.user_id = _uid and f.revoked_at is null and coalesce(f.is_active, true));
$$;
revoke all on function public._portal_only_login(uuid) from public, anon, authenticated;

create or replace function public.set_portal_access(_kind text, _subject_id uuid, _action text, _reason text default null)
returns text language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid := public.get_user_tenant_id(auth.uid());
        v_emp record; v_cli record; s record; v_ban boolean := false;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_tenant is null or not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)
                              or public.has_role(v_uid, 'platform_admin'::app_role)) then
    raise exception 'not_authorised';
  end if;
  if _action not in ('suspend', 'reactivate', 'remove') then raise exception 'invalid_action'; end if;
  if length(coalesce(_reason, '')) > 500 then raise exception 'reason_too_long'; end if;

  if _kind = 'worker_app' then
    select e.id, e.tenant_id, e.user_id into v_emp from public.employees e
     where e.id = _subject_id and e.tenant_id = v_tenant and e.deleted_at is null;
    if v_emp.id is null then raise exception 'not_found'; end if;
    if _action = 'suspend' then
      if public._worker_app_suspended(v_emp.id) then return 'already_suspended'; end if;
      insert into public.portal_access_suspensions (tenant_id, kind, employee_id, user_id, reason, suspended_by)
      values (v_tenant, 'worker_app', v_emp.id, v_emp.user_id, nullif(btrim(_reason), ''), v_uid);
      update public.worker_mobile_sessions set revoked_at = now() where employee_id = v_emp.id and revoked_at is null;
      return 'suspended';
    elsif _action = 'reactivate' then
      update public.portal_access_suspensions set lifted_at = now(), lifted_by = v_uid
       where kind = 'worker_app' and employee_id = v_emp.id and lifted_at is null;
      if not found then return 'not_suspended'; end if;
      return 'reactivated';
    else
      update public.worker_mobile_sessions set revoked_at = now() where employee_id = v_emp.id and revoked_at is null;
      delete from public.worker_mobile_credentials where employee_id = v_emp.id;
      update public.worker_mobile_invites set expires_at = least(expires_at, now()) where employee_id = v_emp.id and used_at is null;
      update public.portal_access_suspensions set lifted_at = now(), lifted_by = v_uid
       where kind = 'worker_app' and employee_id = v_emp.id and lifted_at is null;
      return 'removed';
    end if;

  elsif _kind = 'client_portal' then
    select c.id, c.tenant_id, c.user_id into v_cli from public.clients c
     where c.id = _subject_id and c.tenant_id = v_tenant and c.deleted_at is null;
    if v_cli.id is null then raise exception 'not_found'; end if;
    if _action = 'suspend' then
      if v_cli.user_id is null then raise exception 'no_portal_login'; end if;
      if exists (select 1 from public.portal_access_suspensions x where x.kind = 'client_portal' and x.client_id = v_cli.id and x.lifted_at is null) then
        return 'already_suspended';
      end if;
      v_ban := public._portal_only_login(v_cli.user_id);
      insert into public.portal_access_suspensions (tenant_id, kind, client_id, user_id, reason, suspended_by, auth_banned)
      values (v_tenant, 'client_portal', v_cli.id, v_cli.user_id, nullif(btrim(_reason), ''), v_uid, v_ban);
      if v_ban then
        update auth.users set banned_until = 'infinity'::timestamptz where id = v_cli.user_id;
      end if;
      return 'suspended';
    end if;
    -- reactivate and remove both lift any suspension (and its ban)
    for s in select * from public.portal_access_suspensions x
              where x.kind = 'client_portal' and x.client_id = v_cli.id and x.lifted_at is null loop
      update public.portal_access_suspensions set lifted_at = now(), lifted_by = v_uid where id = s.id;
      if s.auth_banned and s.user_id is not null then
        update auth.users set banned_until = null where id = s.user_id;
      end if;
    end loop;
    if _action = 'reactivate' then
      return case when found then 'reactivated' else 'not_suspended' end;
    end if;
    update public.clients set user_id = null, portal_access_removed_at = now(), updated_at = now() where id = v_cli.id;
    return 'removed';
  end if;
  raise exception 'invalid_kind';
end; $$;
revoke all on function public.set_portal_access(text, uuid, text, text) from public, anon;
grant execute on function public.set_portal_access(text, uuid, text, text) to authenticated;

-- What the Portals page shows per worker: app set up (PIN) and suspended — readable by managers too
-- (worker_mobile_credentials itself is admin-only).
create or replace function public.portal_worker_app_status()
returns table(employee_id uuid, has_pin boolean, suspended boolean)
language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select e.id,
         exists (select 1 from public.worker_mobile_credentials c where c.employee_id = e.id),
         public._worker_app_suspended(e.id)
    from public.employees e
   where e.tenant_id = public.get_user_tenant_id(auth.uid()) and e.deleted_at is null
     and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
          or public.has_role(auth.uid(), 'platform_admin'::app_role));
$$;
revoke all on function public.portal_worker_app_status() from public, anon;
grant execute on function public.portal_worker_app_status() to authenticated;
