-- E2E bug #2 — an approved care-provider subcontractor's owner landed on /entity (the PM/SC partner portal)
-- instead of /provider-portal (their PRTCAS-managed space, BR-1).
--
-- Cause: 'partner' is the tenant-less routing role for the entity portal at /entity. Applicants of every kind
-- get it (register-business-entity, refer-subcontractor) because the onboarding form lives there, and
-- invite-entity-member granted it to every member of every entity. On approval a care-provider
-- subcontractor's owners/admins are linked to its NDIS provider, which stamps 'provider' — but 'partner' was
-- never taken away, and Login / ProtectedRoute checked 'partner' first.
--
-- Fix (role grant; the routing half is in src/pages/Login.tsx and src/components/ProtectedRoute.tsx):
--   * _sync_partner_role(user): drops 'partner' from a user who holds 'provider' and whose every active entity
--     membership is an approved care-provider subcontractor they are linked to. It never grants, and it keeps
--     'partner' for anyone with a plan-management / support-coordination membership or an application that
--     is not approved yet.
--   * grant_entity_member_access(entity, user) (service_role; used by invite-entity-member): the owner/admin of
--     an approved care-provider subcontractor is linked to its provider ('provider' role, /provider-portal);
--     everyone else — PM / SC firm members and applicants still onboarding — gets 'partner' as before.
--   * record_onboarding_review (latest: 20261002020700) calls _sync_partner_role for the owners/admins of an
--     approved care-provider subcontractor. Nothing else in it changes.
--   * Backfill: owners/admins of already-approved care-provider subcontractors drop 'partner' the same way.
-- PM / SC firms (own portal, own registration) are untouched: their members keep 'partner'.

-- ── 1. does this user still need the entity-portal routing role? ────────────────────────────────────
create or replace function public._entity_member_needs_partner(_user_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
  select exists (
    select 1
      from public.business_entity_members m
      join public.business_entities e on e.id = m.entity_id
     where m.user_id = _user_id and m.active
       and not (e.entity_type = 'provider' and e.onboarding_status = 'active' and e.provider_id is not null
                and exists (select 1 from ndis.provider_users pu where pu.user_id = m.user_id and pu.provider_id = e.provider_id)));
$$;
revoke all on function public._entity_member_needs_partner(uuid) from public, anon, authenticated;

-- ── 2. drop 'partner' once it only points a subcontractor owner at the wrong portal ─────────────────
create or replace function public._sync_partner_role(_user_id uuid)
returns boolean language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
begin
  if _user_id is null then return false; end if;
  -- Only someone who has the provider portal to go to; never strand a user without a portal role.
  if not exists (select 1 from public.user_roles where user_id = _user_id and role = 'provider'::app_role) then return false; end if;
  if public._entity_member_needs_partner(_user_id) then return false; end if;
  delete from public.user_roles where user_id = _user_id and role = 'partner'::app_role;
  return found;
end; $$;
revoke all on function public._sync_partner_role(uuid) from public, anon, authenticated;

-- ── 3. the role an invited entity member gets ───────────────────────────────────────────────────────
create or replace function public.grant_entity_member_access(_entity_id uuid, _user_id uuid)
returns text language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare e public.business_entities; v_member_role text;
begin
  select * into e from public.business_entities where id = _entity_id;
  if e.id is null then raise exception 'entity_not_found'; end if;
  select m.role into v_member_role from public.business_entity_members m
   where m.entity_id = _entity_id and m.user_id = _user_id and m.active;
  if v_member_role is null then raise exception 'not_an_active_member'; end if;

  -- BR-1: the owner/admin of an approved care-provider subcontractor runs its PRTCAS-managed space at
  -- /provider-portal. Link them to its NDIS provider (the grant_provider_role trigger stamps 'provider';
  -- the direct insert covers a link that already existed) and drop 'partner' if nothing else needs it.
  if e.entity_type = 'provider' and e.onboarding_status = 'active' and e.provider_id is not null
     and v_member_role in ('owner', 'admin') then
    insert into ndis.provider_users (user_id, provider_id, role) values (_user_id, e.provider_id, 'owner')
    on conflict (user_id, provider_id) do nothing;
    insert into public.user_roles (user_id, role) values (_user_id, 'provider') on conflict (user_id, role) do nothing;
    perform public._sync_partner_role(_user_id);
    return 'provider';
  end if;

  -- PM / SC firm members, and every applicant whose onboarding is not approved yet (the onboarding form is
  -- in the entity portal): the tenant-less 'partner' role → /entity.
  insert into public.user_roles (user_id, role) values (_user_id, 'partner') on conflict (user_id, role) do nothing;
  return 'partner';
end; $$;
revoke all on function public.grant_entity_member_access(uuid, uuid) from public, anon, authenticated;
grant execute on function public.grant_entity_member_access(uuid, uuid) to service_role;

-- ── 4. approval drops 'partner' for the subcontractor's owners/admins ───────────────────────────────
create or replace function public.record_onboarding_review(_entity_id uuid, _decision text, _notes text default null::text)
returns void language plpgsql volatile security definer set search_path to 'public' as $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_type text; v_pid uuid; v_name text; v_abn text; v_own uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if _decision not in ('approve','request_changes','reject') then raise exception 'invalid decision'; end if;
  select tenant_id, entity_type, provider_id, legal_name, abn, own_tenant_id into v_tenant, v_type, v_pid, v_name, v_abn, v_own
    from public.business_entities where id = _entity_id;
  if v_tenant is null then raise exception 'entity not found'; end if;
  if not (public.get_user_tenant_id(v_uid) = v_tenant
      and (public.has_role(v_uid,'manager'::app_role) or public.has_role(v_uid,'company_admin'::app_role) or public.has_role(v_uid,'platform_admin'::app_role))) then
    raise exception 'not authorised';
  end if;
  if _decision in ('request_changes','reject') and coalesce(length(btrim(_notes)),0) < 5 then
    raise exception 'a note is required when requesting changes or rejecting';
  end if;
  update public.business_entities set
    onboarding_status = case _decision when 'approve' then 'active' when 'request_changes' then 'changes_requested' else 'rejected' end,
    status            = case _decision when 'approve' then 'active' when 'reject' then 'suspended' else status end,
    review_notes = _notes, reviewed_by = v_uid, reviewed_at = now(), updated_at = now()
  where id = _entity_id;
  if _decision = 'approve' and v_type = 'provider' then
    if v_pid is null then
      insert into ndis.providers (entity_name, abn, supplier_type, kind, status)
      values (v_name, v_abn, 'organisation', 'subcontractor', 'active') returning id into v_pid;
      update public.business_entities set provider_id = v_pid where id = _entity_id;
    else
      update ndis.providers set status = 'active', updated_at = now() where id = v_pid;
    end if;
    insert into ndis.provider_users (user_id, provider_id, role)
    select m.user_id, v_pid, 'owner'
    from public.business_entity_members m
    where m.entity_id = _entity_id and m.active and m.role in ('owner','admin')
      and not exists (select 1 from ndis.provider_users pu where pu.user_id = m.user_id and pu.provider_id = v_pid);
  end if;
  if _decision = 'approve' then
    if v_type = 'provider' and v_own is null then
      perform public.activate_subcontractor_space(_entity_id);   -- BR-1: a PRTCAS-managed space, no own tenant
    else
      perform public.provision_subcontractor_workspace(_entity_id);   -- PM / SC firms (and legacy own-tenant providers)
    end if;
  end if;
  -- E2E #2: the owners/admins of an approved care-provider subcontractor now hold 'provider' (linked above)
  -- and work at /provider-portal; drop the applicant-stage 'partner' role (PM/SC portal) they no longer need.
  if _decision = 'approve' and v_type = 'provider' then
    perform public._sync_partner_role(m.user_id)
       from public.business_entity_members m
      where m.entity_id = _entity_id and m.active and m.role in ('owner','admin');
  end if;
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select v_tenant, m.user_id,
    case _decision when 'approve' then 'Application approved' when 'request_changes' then 'Changes requested' else 'Application declined' end,
    case _decision
      when 'approve' then case when v_type = 'provider' and v_own is null
        then 'Your ProtectorCare application is approved — your PRTCAS space is ready. Sign in to the provider portal to see your clients and onboard new ones.'
        else 'Your ProtectorCare application is approved — your business workspace is ready. Sign in to manage your team, finances and operations.' end
      when 'request_changes' then coalesce(_notes, 'Please review and update your application.')
      else coalesce(_notes, 'Your application was declined.') end,
    'onboarding_review', case _decision when 'approve' then case when v_type = 'provider' and v_own is null then '/provider-portal' else '/dashboard' end else '/entity' end
  from public.business_entity_members m where m.entity_id = _entity_id and m.active;
end; $function$;
revoke all on function public.record_onboarding_review(uuid, text, text) from public, anon;
grant execute on function public.record_onboarding_review(uuid, text, text) to authenticated;

-- ── 5. backfill: owners/admins of already-approved care-provider subcontractors ─────────────────────
do $$
declare r record; v_n int := 0;
begin
  for r in
    select distinct m.user_id
      from public.business_entity_members m
      join public.business_entities e on e.id = m.entity_id
      join ndis.provider_users pu on pu.user_id = m.user_id and pu.provider_id = e.provider_id
     where m.active and m.role in ('owner', 'admin') and e.entity_type = 'provider' and e.onboarding_status = 'active'
  loop
    if public._sync_partner_role(r.user_id) then v_n := v_n + 1; end if;
  end loop;
  raise notice 'E2E #2 backfill: partner role removed from % approved subcontractor owner/admin login(s)', v_n;
end $$;
