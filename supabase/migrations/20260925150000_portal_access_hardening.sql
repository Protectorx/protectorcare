-- Portal access hardening.
--
-- 1. family_portal_users: the only policy was FOR ALL on tenant_id, so any tenant member (a support
--    worker) could read every family access token and open /family as any family member, or insert
--    / reactivate a row with their own email — skipping the manager approval, its audit entry and
--    the consent check. Reads stay tenant-wide (workers notify family on shift completion); writes
--    become manager+; plaintext tokens are hashed on write and never stored.
-- 2. portal_requests: a family/client user could file a request against ANY client in the tenant,
--    or insert it already approved, skipping staff triage.

-- ── 1a. hash tokens on write, drop plaintext ─────────────────────────────────────────────────
-- 20260628000500 added access_token_hash but kept writing plaintext; the resolver accepts the
-- plaintext only where no hash exists, so after this backfill that branch matches nothing.
create or replace function public.tg_family_portal_hash_token()
returns trigger language plpgsql set search_path to 'public', 'extensions', 'pg_catalog' as $$
begin
  if new.access_token is not null then
    new.access_token_hash := encode(digest(new.access_token, 'sha256'), 'hex');
    new.expires_at := coalesce(new.expires_at, now() + interval '90 days');
    new.access_token := null;
  end if;
  return new;
end; $$;
revoke all on function public.tg_family_portal_hash_token() from public, anon, authenticated;

drop trigger if exists family_portal_hash_token on public.family_portal_users;
create trigger family_portal_hash_token before insert or update of access_token on public.family_portal_users
  for each row execute function public.tg_family_portal_hash_token();

update public.family_portal_users
   set access_token_hash = coalesce(access_token_hash, encode(digest(access_token, 'sha256'), 'hex')),
       access_token = null
 where access_token is not null;

-- ── 1b. writes are manager+ ──────────────────────────────────────────────────────────────────
drop policy if exists "Tenant isolation for family_portal_users" on public.family_portal_users;

create policy family_portal_users_staff_read on public.family_portal_users
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

create policy family_portal_users_manager_insert on public.family_portal_users
  for insert to authenticated
  with check (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
         or public.has_role(auth.uid(), 'platform_admin'::app_role))
  );

create policy family_portal_users_manager_update on public.family_portal_users
  for update to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
         or public.has_role(auth.uid(), 'platform_admin'::app_role))
  )
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

create policy family_portal_users_manager_delete on public.family_portal_users
  for delete to authenticated
  using (
    tenant_id = public.get_user_tenant_id(auth.uid())
    and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
         or public.has_role(auth.uid(), 'platform_admin'::app_role))
  );

-- Token material is never readable through the API, even by managers. A column-level REVOKE is a
-- no-op while a table-level SELECT grant exists, so re-grant every other column explicitly.
-- (A column added later must be granted too — select=* fails loudly until it is.)
revoke select on public.family_portal_users from authenticated, anon;
do $$
declare v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols
    from information_schema.columns
   where table_schema = 'public' and table_name = 'family_portal_users'
     and column_name not in ('access_token', 'access_token_hash');
  execute format('grant select (%s) on public.family_portal_users to authenticated', v_cols);
end $$;

-- ── 2. portal requests: own client only, and always pending ──────────────────────────────────
create or replace function public.portal_user_linked_to_client(_uid uuid, _client_id uuid)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select exists (
    select 1 from public.family_portal_users f
     where f.user_id = _uid and f.client_id = _client_id
       and coalesce(f.is_active, true) and f.revoked_at is null
  ) or exists (
    select 1 from public.clients c where c.id = _client_id and c.user_id = _uid and c.deleted_at is null
  );
$$;
revoke all on function public.portal_user_linked_to_client(uuid, uuid) from public, anon;
grant execute on function public.portal_user_linked_to_client(uuid, uuid) to authenticated;

drop policy if exists "Requesters create own portal requests" on public.portal_requests;
create policy "Requesters create own portal requests" on public.portal_requests
  for insert to authenticated
  with check (
    requested_by = auth.uid()
    and tenant_id = public.portal_user_tenant(auth.uid())
    and public.portal_user_linked_to_client(auth.uid(), client_id)
    and status = 'pending'
    and reviewed_by is null and reviewed_at is null and review_notes is null
  );
