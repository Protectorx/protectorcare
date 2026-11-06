-- Two-person control means two different people (task #5).
--
-- Every two-person control (authorize_shift's coordinator + PRTCAS legs, the Tier 2 remittance request + payment,
-- the payment-restriction release request + approval, the bank/super change first + second approval, the audit
-- export request + decision) tells its two signers apart by user id only. One person could hold two user ids:
--   R2  a platform_admin mints an auditor login for the PRTCAS tenant with create-auditor (the credentials come back
--       to the caller), the login signs in to the auditor portal (auditor_begin_session stamps it into PRTCAS), the
--       admin adds 'manager' and deletes 'auditor' over PostgREST, and the second login gives the other leg: the
--       shift was authorised, billed and a remittance raised. No audit row linked the admin to the second login.
--   V1  the same without create-auditor: the admin inserted an active auditor_assignments row for any self-signup.
--   V2  a login with its own company_admin role (from onboarding its own tenant) was assigned as an auditor of
--       PRTCAS, re-homed there by auditor_begin_session, and kept company_admin when the admin deleted 'auditor'.
--   V3  the admin deleted the assignment row; the stamp into PRTCAS stayed.
--   L9  a tenant company_admin can do the same inside their own tenant (create-auditor login, then manager).
-- The same route is open to a PRTCAS company_admin, who may also mint auditors for PRTCAS and grant roles there.
--
-- Fixes (design O3 + O1 + 5a + 5b + 5d, plus the NULL-tenant sweep):
--   1. An auditor login is a dedicated, permanently read-only account (O3). Every login that ever held 'auditor', had
--      an auditor assignment or started an auditor session is recorded in auditor_accounts (backfilled; written only
--      by triggers). An assignment may target only such a login or a bare one (no other role, no tenant, no entity
--      membership, no worker record), on every path including the service role. A marked login can never be given
--      another role or a business-entity membership, and 'auditor' can't be given to a login that holds another role.
--      The mark records the first tenant and the issuer (filled in from the assignment when the role came first, as
--      in create-auditor); a mark the auditor issues itself (auditor_begin_session / claim_auditor_access add its
--      own 'auditor' row) records no issuer, never the auditor. current_user_is_auditor() is
--      true for a marked login even after its role row is deleted, so the existing read-only enforcement (restrictive
--      RLS and trg_auditor_read_only on every table) stays with the account, and so does task #4's signing guard
--      (_is_auditor_login, redefined here to read the mark too: the V3 login, whose assignment rows were deleted,
--      signs no delivery leg in authorize_shift or review_subcontractor_claim). auditor_begin_session clears the stamp
--      of a marked login with no live assignment even when the assignment rows are gone, and never stamps a login
--      that holds another role. Signed-in users lose direct writes to auditor_assignments (the UI uses create-auditor
--      and the prtcas_* RPCs).
--      One exemption, kept on purpose: a direct database session of the table's owner (postgres, or a superuser:
--      migrations, psql, test fixtures, data repairs) may still write an auditor login's business-entity membership
--      (pm_onboarding_upload_regression's S6 fixture does). Only such a session can use it: _write_path() must be
--      'migration' (not the service role, a signed-in user, Supabase Auth or pg_cron) AND the session's role (its SET
--      ROLE, else its login) must be a member of the table owner. Any other direct session, e.g. a role that inherits
--      authenticated or service_role, is refused like the application's paths.
--   2. Staff roles change only through grant_user_role / revoke_user_role (O1), which keep the authority today's
--      user_roles policies give and refuse manager / company_admin / platform_admin to a login with no organisation
--      (5a) and 'auditor' always (create-auditor issues it). Signed-in users lose direct writes to user_roles. Every
--      user_roles change on every path is recorded in the append-only user_role_history (who, how, why), always, and
--      in audit_logs only in an organisation it can be placed in, in this order: the login's organisation; for a
--      revoke from a login that has none now (deleted, or a former member), the one it last had (its profile's, when
--      this transaction deleted the profile or cleared its tenant, else the last one its history recorded); the
--      actor's organisation. When none resolves, the history row is the only record: there is no fallback to PRTCAS's
--      log for any login. atomic-onboard's founding admin in a still unaudited organisation stays in the history
--      only, so its failure rollback can still delete the organisation.
--      Only triggers write the history and the marks: no grant on either table, or on the recording functions, for
--      the service role.
--   3. PRTCAS operators are notified when manager / company_admin is granted in PRTCAS, when platform_admin is granted
--      to anyone, and when an auditor assignment is created for PRTCAS (5b).
--   4. Every way the database can set profiles.tenant_id without a reviewed function is caught (5d): functions and
--      procedures whose statements write profiles and name tenant_id (statements split as the server's lexer does,
--      outside literals and comments), BEFORE INSERT/UPDATE triggers on profiles, updatable views over profiles,
--      rules that write profiles, a DEFAULT on profiles.tenant_id, tables that inherit from profiles and pg_cron jobs
--      whose SQL writes it. The functions are pinned to a reviewed list and nothing else may appear: a new way into
--      an organisation fails CI until it is reviewed. Not detectable by any text scan: dynamic SQL that assembles the
--      table name from fragments (a variable, a concatenation).
--   5. Tenant checks that compared get_user_tenant_id(...) with = or <> let a caller with no tenant through (NULL
--      makes the refusing IF skip, or a boolean helper return NULL that a caller negates). Every such guard outside the
--      functions task #4 replaces now uses IS DISTINCT FROM / IS NOT DISTINCT FROM, or coalesce(... = ..., false) where
--      both sides could be NULL; nothing else in those functions changes, except the requester/participant test in
--      disengage_subcontractor, list_participant_subcontractors and cancel_profile_change (section 10).
-- "Server code" below means SECURITY DEFINER functions, triggers and the service role.
-- The file is re-runnable: CREATE ... IF NOT EXISTS, DROP ... IF EXISTS before each policy and trigger, CREATE OR
-- REPLACE for functions, and a backfill that only adds what is missing.

-- ---------------------------------------------------------------------------------------------------------------
-- 0. The two new tables are written by triggers that also run inside an auditor's own session (auditor_begin_session
--    adds the auditor's 'auditor' row): exempt them from the statement-level auditor write block, the way audit_logs
--    is. Signed-in users have no write grant on either; they carry the restrictive auditor_no_* policies below.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public._auditor_write_exempt_tables()
returns text[]
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $function$
  select array['audit_logs', 'audit_results', 'audit_section_reviews', 'audit_notes', 'auditor_assignments',
               'notifications', 'rate_limit_counters', 'rate_limit_log',
               'auditor_accounts', 'user_role_history']::text[];
$function$;

-- How the current write reached the database. 'rpc' = grant_user_role / revoke_user_role; 'definer' = another SECURITY
-- DEFINER function called by a signed-in user (auditor_begin_session, claim_family_access, …); 'service_role' = an
-- edge function or other server code with the service key; 'auth' = Supabase Auth (a deleted login's rows);
-- 'cron' = a pg_cron job; 'migration' = any other direct database session (migrations, psql).
create or replace function public._write_path()
returns text
language sql
stable
set search_path to 'public', 'pg_catalog'
as $function$
  select case
    when coalesce(current_setting('protectorcare.role_change', true), '') = 'rpc' then 'rpc'
    when coalesce(current_setting('role', true), 'none') = 'service_role' then 'service_role'
    when coalesce(current_setting('role', true), 'none') in ('authenticated', 'anon') then 'definer'
    when session_user::text = 'supabase_auth_admin' then 'auth'
    when coalesce(current_setting('application_name', true), '') = 'pg_cron' then 'cron'
    else 'migration'
  end;
$function$;
revoke all on function public._write_path() from public, anon, authenticated;
grant execute on function public._write_path() to service_role;

-- The function whose statement made the change: the innermost function in a PG_CONTEXT call stack, skipping the ones
-- named in _skip (the recording trigger itself), DO blocks and session-temporary (pg_temp) functions.
create or replace function public._calling_function(_context text, _skip text[])
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $function$
  select x.m[2]
    from regexp_matches(coalesce(_context, ''), '(?:PL/pgSQL function |SQL function ")(?:([a-zA-Z_][a-zA-Z0-9_]*)\.)?([a-zA-Z_][a-zA-Z0-9_]*)', 'g')
         with ordinality as x(m, n)
   where x.m[2] <> all (coalesce(_skip, '{}'::text[]) || 'inline_code_block'::text)
     and coalesce(x.m[1], '') not like 'pg\_temp\_%'
   order by x.n
   limit 1;
$function$;
revoke all on function public._calling_function(text, text[]) from public, anon, authenticated;
grant execute on function public._calling_function(text, text[]) to service_role;

-- A short label for a login in a notification: its name, else its email.
create or replace function public._login_label(_uid uuid)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
  select coalesce(
    (select nullif(btrim(p.full_name), '') from public.profiles p where p.id = _uid),
    (select u.email::text from auth.users u where u.id = _uid),
    'an unknown login');
$function$;
revoke all on function public._login_label(uuid) from public, anon, authenticated;
grant execute on function public._login_label(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. O3a: auditor_accounts, the durable marker.
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.auditor_accounts (
  user_id         uuid primary key,
  marked_at       timestamptz not null default now(),
  source          text not null check (source in ('auditor_role', 'auditor_assignment', 'auditor_session', 'backfill')),
  first_tenant_id uuid,
  marked_by       uuid
);
comment on table public.auditor_accounts is
  'Every login that ever held the auditor role, had an auditor assignment or started an auditor session. A marked login is a dedicated, permanently read-only auditor account: current_user_is_auditor() is true for it, it can never hold another role or a business-entity membership, and it is never stamped into an organisation while it has no live assignment. Append-only: a row is never removed and never changed, except that a NULL first_tenant_id / marked_by is filled in once a later assignment knows it (create-auditor adds the role, which marks the login, before the assignment). marked_by is the issuer, never the auditor itself (a mark the auditor issues itself records none). Written only by SECURITY DEFINER triggers (no user, service-role or definer path removes a mark). No foreign key, so the mark outlives the login.';
alter table public.auditor_accounts enable row level security;
revoke all on public.auditor_accounts from public, anon, authenticated, service_role;
grant select on public.auditor_accounts to authenticated, service_role;
drop policy if exists auditor_accounts_read on public.auditor_accounts;
create policy auditor_accounts_read on public.auditor_accounts for select to authenticated
  using (user_id = auth.uid()
         or public.has_role(auth.uid(), 'platform_admin'::public.app_role)
         or (public.has_role(auth.uid(), 'company_admin'::public.app_role)
             and public.get_user_tenant_id(auth.uid()) is not null
             and (first_tenant_id = public.get_user_tenant_id(auth.uid())
                  or exists (select 1 from public.profiles p
                              where p.id = auditor_accounts.user_id and p.tenant_id = public.get_user_tenant_id(auth.uid())))));
drop policy if exists auditor_no_insert on public.auditor_accounts;
drop policy if exists auditor_no_update on public.auditor_accounts;
drop policy if exists auditor_no_delete on public.auditor_accounts;
create policy auditor_no_insert on public.auditor_accounts as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.auditor_accounts as restrictive for update to authenticated using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.auditor_accounts as restrictive for delete to authenticated using (not public.current_user_is_auditor());

create or replace function public.tg_append_only()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $function$
begin
  raise exception 'append_only: % rows are never changed or removed', tg_table_name using errcode = '42501';
end $function$;
revoke all on function public.tg_append_only() from public, anon, authenticated, service_role;

-- auditor_accounts' one exception to append-only: a NULL first_tenant_id / marked_by may be filled in; nothing else
-- (user_id, marked_at, source, or a value already set) ever changes, and a row is never deleted.
create or replace function public.tg_auditor_accounts_fill_only()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $function$
begin
  if tg_op = 'UPDATE'
     and new.user_id = old.user_id and new.marked_at = old.marked_at and new.source = old.source
     and (old.first_tenant_id is null or new.first_tenant_id is not distinct from old.first_tenant_id)
     and (old.marked_by is null or new.marked_by is not distinct from old.marked_by) then
    return new;
  end if;
  raise exception 'append_only: % rows are never changed or removed (only a missing first_tenant_id or marked_by is filled in)', tg_table_name
    using errcode = '42501';
end $function$;
revoke all on function public.tg_auditor_accounts_fill_only() from public, anon, authenticated, service_role;

drop trigger if exists trg_auditor_accounts_append_only on public.auditor_accounts;
create trigger trg_auditor_accounts_append_only before update or delete on public.auditor_accounts
  for each row execute function public.tg_auditor_accounts_fill_only();
drop trigger if exists trg_auditor_accounts_no_truncate on public.auditor_accounts;
create trigger trg_auditor_accounts_no_truncate before truncate on public.auditor_accounts
  for each statement execute function public.tg_append_only();

-- Backfill: every assignment (its first tenant and issuer), every logged auditor session (its tenant), and the auditor
-- role. Re-running fills only what is still missing.
insert into public.auditor_accounts as a (user_id, source, first_tenant_id, marked_by)
select distinct on (aa.auditor_user_id) aa.auditor_user_id, 'backfill', aa.tenant_id, nullif(aa.assigned_by, aa.auditor_user_id)
  from public.auditor_assignments aa
 order by aa.auditor_user_id, aa.assigned_at, aa.created_at
on conflict (user_id) do update
  set first_tenant_id = coalesce(a.first_tenant_id, excluded.first_tenant_id), marked_by = coalesce(a.marked_by, excluded.marked_by)
  where (a.first_tenant_id is null and excluded.first_tenant_id is not null) or (a.marked_by is null and excluded.marked_by is not null);
insert into public.auditor_accounts as a (user_id, source, first_tenant_id)
select distinct on (l.user_id) l.user_id, 'backfill', l.tenant_id
  from public.audit_logs l
 where l.action = 'auditor_session_started' and l.user_id is not null
 order by l.user_id, l.created_at
on conflict (user_id) do update
  set first_tenant_id = excluded.first_tenant_id
  where a.first_tenant_id is null and excluded.first_tenant_id is not null;
insert into public.auditor_accounts (user_id, source)
select distinct ur.user_id, 'backfill' from public.user_roles ur where ur.role = 'auditor'::public.app_role
on conflict (user_id) do nothing;

create or replace function public._is_auditor_account(_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
  select _uid is not null
     and (exists (select 1 from public.auditor_accounts a where a.user_id = _uid)
          or exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role = 'auditor'::public.app_role));
$function$;
revoke all on function public._is_auditor_account(uuid) from public, anon, authenticated;
grant execute on function public._is_auditor_account(uuid) to service_role;

-- Marks a login (first mark wins), or fills in the first tenant / issuer an earlier mark did not know: create-auditor
-- adds the role (marked with neither, as the service role) before the assignment (which knows both). A mark issued by
-- the login itself (auditor_begin_session and claim_auditor_access add the auditor's own 'auditor' row) records no
-- issuer: marked_by is never the auditor.
create or replace function public._mark_auditor_account(_uid uuid, _source text, _tenant uuid, _by uuid)
returns void
language sql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $function$
  insert into public.auditor_accounts as a (user_id, source, first_tenant_id, marked_by)
  values (_uid, _source, _tenant, nullif(_by, _uid))
  on conflict (user_id) do update
    set first_tenant_id = coalesce(a.first_tenant_id, excluded.first_tenant_id),
        marked_by = coalesce(a.marked_by, excluded.marked_by)
    where (a.first_tenant_id is null and excluded.first_tenant_id is not null)
       or (a.marked_by is null and excluded.marked_by is not null);
$function$;
revoke all on function public._mark_auditor_account(uuid, text, uuid, uuid) from public, anon, authenticated, service_role;

-- A login auditor access may be issued to: already an auditor account, or a bare login — no role but 'auditor', no
-- organisation, no business-entity membership, no worker record. create-auditor makes exactly such a login.
create or replace function public._auditor_login_is_dedicated(_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
  select _uid is not null
     and (exists (select 1 from public.auditor_accounts a where a.user_id = _uid)
          or (not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role <> 'auditor'::public.app_role)
              and not exists (select 1 from public.profiles p where p.id = _uid and p.tenant_id is not null)
              and not exists (select 1 from public.business_entity_members m where m.user_id = _uid)
              and not exists (select 1 from public.employees e where e.user_id = _uid)));
$function$;
revoke all on function public._auditor_login_is_dedicated(uuid) from public, anon, authenticated;
grant execute on function public._auditor_login_is_dedicated(uuid) to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. O3b: an assignment targets only a dedicated login, on every path (create-auditor writes with the service role).
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.tg_auditor_assignment_dedicated_login()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
begin
  if tg_op = 'UPDATE' and new.auditor_user_id is not distinct from old.auditor_user_id then return new; end if;
  if not public._auditor_login_is_dedicated(new.auditor_user_id) then
    raise exception 'auditor_login_not_dedicated' using errcode = '42501',
      detail = 'Auditor access is issued only to a dedicated auditor login (Create auditor): this login holds another role, belongs to an organisation or a business entity, or is linked to a worker record.';
  end if;
  perform public._mark_auditor_account(new.auditor_user_id, 'auditor_assignment', new.tenant_id, coalesce(auth.uid(), new.assigned_by));
  return new;
end $function$;
revoke all on function public.tg_auditor_assignment_dedicated_login() from public, anon, authenticated, service_role;
drop trigger if exists trg_auditor_assignment_dedicated_login on public.auditor_assignments;
create trigger trg_auditor_assignment_dedicated_login before insert or update of auditor_user_id on public.auditor_assignments
  for each row execute function public.tg_auditor_assignment_dedicated_login();

-- ---------------------------------------------------------------------------------------------------------------
-- 3. O3c: a marked login holds only 'auditor'; 'auditor' only on a login with no other role. Every path.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.tg_user_roles_auditor_dedicated()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
begin
  if new.role = 'auditor'::public.app_role then
    if exists (select 1 from public.user_roles ur
                where ur.user_id = new.user_id and ur.role <> 'auditor'::public.app_role and ur.id <> new.id) then
      raise exception 'auditor_login_not_dedicated' using errcode = '42501',
        detail = 'A login that holds another role cannot be an auditor login. Create a dedicated auditor login instead.';
    end if;
    perform public._mark_auditor_account(new.user_id, 'auditor_role', null, auth.uid());
  elsif public._is_auditor_account(new.user_id) then
    raise exception 'auditor_login_cannot_hold_role' using errcode = '42501',
      detail = format('%s cannot be given to an auditor login: an auditor login stays a read-only auditor account.', new.role);
  end if;
  return new;
end $function$;
revoke all on function public.tg_user_roles_auditor_dedicated() from public, anon, authenticated, service_role;
drop trigger if exists trg_user_roles_auditor_dedicated on public.user_roles;
create trigger trg_user_roles_auditor_dedicated before insert or update of role, user_id on public.user_roles
  for each row execute function public.tg_user_roles_auditor_dedicated();

-- O3c for business-entity membership: an auditor login can't be made a member of a business entity on any path the
-- application uses: the service role (invite-entity-member and register-business-entity link the login before granting
-- its role; refused here, nothing is left behind), signed-in users (PostgREST or definer functions), and cron. A direct
-- database session of the table's owner (a migration, psql as postgres, a superuser: _write_path() = 'migration' and
-- the session's role, its SET ROLE else its login, is a member of the owner) still may, as test fixtures and data
-- repairs do; any other direct session may not. Winding down an existing membership (deactivating it, or an edit that
-- changes neither who, whether nor what) is always allowed.
create or replace function public.tg_business_entity_members_auditor_dedicated()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
begin
  if tg_op = 'UPDATE' and new.user_id is not distinct from old.user_id
     and (not new.active or (old.active and new.role is not distinct from old.role)) then
    return new;
  end if;
  if public._write_path() = 'migration'
     and pg_has_role(coalesce(nullif(current_setting('role', true), 'none'), session_user::text)::name,
                     (select c.relowner from pg_class c where c.oid = tg_relid), 'MEMBER') then
    return new;
  end if;
  if public._is_auditor_account(new.user_id) then
    raise exception 'auditor_login_cannot_hold_role' using errcode = '42501',
      detail = 'An auditor login cannot be a member of a business entity: an auditor login stays a read-only auditor account. Invite a different login.';
  end if;
  return new;
end $function$;
revoke all on function public.tg_business_entity_members_auditor_dedicated() from public, anon, authenticated, service_role;
drop trigger if exists trg_business_entity_members_auditor_dedicated on public.business_entity_members;
create trigger trg_business_entity_members_auditor_dedicated before insert or update of user_id, active, role on public.business_entity_members
  for each row execute function public.tg_business_entity_members_auditor_dedicated();

-- ---------------------------------------------------------------------------------------------------------------
-- 4. O3d: read-only follows the account, not the role row.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.current_user_is_auditor()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.user_roles ur
    where ur.user_id = auth.uid()
      and ur.role = 'auditor'
  )
  or exists (
    select 1
    from public.auditor_accounts a
    where a.user_id = auth.uid()
  );
$function$;

-- 4b. The signing guard follows the account too. Task #4 (20261029120000) added _is_auditor_login, checked first by
--     authorize_shift and review_subcontractor_claim (and read by get_subcontractor_review_claims): a login that holds
--     the auditor role or has any auditor_assignments row signs no delivery leg. Whoever controls an auditor login
--     could still delete its assignment rows (V3) after its role row is gone, and the login would sign. Below is #4's
--     definition unchanged (signature, SECURITY DEFINER, search_path, no client grant) plus one arm: a login marked in
--     auditor_accounts is an auditor login whatever its current role or assignments. audit_logs is still not consulted
--     (any login with a tenant can insert rows there, and only the triggers above write auditor_accounts).
create or replace function public._is_auditor_login(_uid uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select _uid is not null and (
    exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role = 'auditor'::app_role)
    or exists (select 1 from public.auditor_assignments aa where aa.auditor_user_id = _uid)
    or exists (select 1 from public.auditor_accounts ac where ac.user_id = _uid));
$$;

comment on function public._is_auditor_login(uuid) is
  'True for a login that holds the auditor role, has any auditor_assignments row, or is marked in auditor_accounts (the durable marker: a login that was ever an auditor stays one after its role and assignment rows are deleted). Such a login never signs a delivery leg (authorize_shift, review_subcontractor_claim). audit_logs is not consulted (any login with a tenant can insert rows there). Indexed lookups only (user_roles_user_id_role_key, auditor_assignments_auditor_user_id_tenant_id_status_key, auditor_accounts_pkey). Server-side only.';

revoke all on function public._is_auditor_login(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. O3e: auditor_begin_session. Two changes to the live text: the no-live-assignment branch also clears the stamp of
--    a marked login whose assignment rows are gone, and a login that holds another role is never stamped.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.auditor_begin_session()
 RETURNS TABLE(assignment_id uuid, first_signed_in_at timestamp with time zone, effective_expires_at timestamp with time zone, expired boolean, module_enabled boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  a public.auditor_assignments%rowtype;
  v_uid uuid := auth.uid();
begin
  if v_uid is null then return; end if;
  -- The only place an auditor may write their own profile/role row (see tg_block_auditor_writes).
  perform set_config('protectorcare.auditor_self_service', 'on', true);

  select aa.* into a from public.auditor_assignments aa
   where aa.auditor_user_id = v_uid and aa.status in ('active', 'result_submitted')
   order by aa.assigned_at desc nulls last limit 1;

  if a.id is null then
    if exists (select 1 from public.auditor_assignments aa where aa.auditor_user_id = v_uid)
       or exists (select 1 from public.auditor_accounts ac where ac.user_id = v_uid) then
      update public.profiles set tenant_id = null, updated_at = now()
       where id = v_uid and tenant_id is not null;
      perform set_config('protectorcare.auditor_self_service', 'off', true);
      return query select null::uuid, null::timestamptz, null::timestamptz, true, null::boolean;
    end if;
    return;
  end if;

  -- Tenant switched the Auditor Portal (or Compliance Docs) off: no tenant stamp, so no tenant reads.
  if not public.auditor_portal_enabled(a.tenant_id) then
    update public.profiles set tenant_id = null, updated_at = now()
     where id = v_uid and tenant_id is not null;
    perform set_config('protectorcare.auditor_self_service', 'off', true);
    return query select a.id, a.first_signed_in_at, null::timestamptz, false, false;
    return;
  end if;

  -- An auditor login is a dedicated account: a login that holds another role is never stamped into a tenant.
  if exists (select 1 from public.user_roles ur where ur.user_id = v_uid and ur.role <> 'auditor') then
    raise exception 'auditor_login_not_dedicated' using errcode = '42501',
      detail = 'This login holds another role, so it cannot be used as an auditor login. Use a dedicated auditor login.';
  end if;

  if a.first_signed_in_at is null then
    update public.auditor_assignments aa set first_signed_in_at = now()
     where aa.id = a.id returning aa.first_signed_in_at into a.first_signed_in_at;
  end if;

  insert into public.profiles (id, tenant_id, created_at, updated_at)
  values (v_uid, a.tenant_id, now(), now())
  on conflict (id) do update set tenant_id = excluded.tenant_id, updated_at = now();
  insert into public.user_roles (user_id, role) values (v_uid, 'auditor')
  on conflict (user_id, role) do nothing;
  perform set_config('protectorcare.auditor_self_service', 'off', true);

  -- One session-start entry per 8 hours (the portal re-checks every minute).
  if not exists (
    select 1 from public.audit_logs l
     where l.tenant_id = a.tenant_id and l.user_id = v_uid and l.action = 'auditor_session_started'
       and l.created_at > now() - interval '8 hours'
  ) then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (a.tenant_id, v_uid, 'auditor_session_started', 'auditor_assignment', a.id,
            jsonb_build_object('tier', 1, 'access', 'read_only', 'consent_gates', 'bypassed_logged'));
  end if;

  return query select a.id, a.first_signed_in_at, null::timestamptz, false, true;
end;
$function$;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. O3f: auditor access is issued by create-auditor (service role) and managed by the prtcas_* RPCs only.
-- ---------------------------------------------------------------------------------------------------------------
revoke insert, update, delete on public.auditor_assignments from authenticated, anon;

-- ---------------------------------------------------------------------------------------------------------------
-- 7. O1: user_role_history, recorded on every path, plus an audit_logs row; 5b notifications.
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.user_role_history (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  op          text not null check (op in ('grant', 'revoke')),
  user_id     uuid not null,
  role        public.app_role not null,
  tenant_id   uuid,
  actor       uuid,
  via         text not null check (via in ('rpc', 'definer', 'service_role', 'auth', 'cron', 'migration')),
  source      text,
  reason      text,
  role_row_id uuid
);
comment on table public.user_role_history is
  'Every user_roles change, on every path (append-only). op grant/revoke (an UPDATE is a revoke plus a grant); tenant_id = the login''s organisation at the time (for a revoke from a login that has none then, a deleted login or a former member, the one it last had: its profile''s when the same transaction deleted the profile or cleared its tenant, else the last one recorded here); actor = auth.uid() (null for the service role, cron and migrations); via = public._write_path(); source = the function whose statement made the change (public._calling_function), when one did; reason = what grant_user_role / revoke_user_role were given. Written only by the trg_user_roles_history trigger.';
create index if not exists user_role_history_user_idx on public.user_role_history (user_id, at desc);
create index if not exists user_role_history_tenant_idx on public.user_role_history (tenant_id, at desc);
alter table public.user_role_history enable row level security;
revoke all on public.user_role_history from public, anon, authenticated, service_role;
grant select on public.user_role_history to authenticated, service_role;
drop policy if exists user_role_history_read on public.user_role_history;
create policy user_role_history_read on public.user_role_history for select to authenticated
  using (user_id = auth.uid()
         or public.has_role(auth.uid(), 'platform_admin'::public.app_role)
         or (public.has_role(auth.uid(), 'company_admin'::public.app_role)
             and tenant_id is not null and tenant_id = public.get_user_tenant_id(auth.uid())));
drop policy if exists auditor_no_insert on public.user_role_history;
drop policy if exists auditor_no_update on public.user_role_history;
drop policy if exists auditor_no_delete on public.user_role_history;
create policy auditor_no_insert on public.user_role_history as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.user_role_history as restrictive for update to authenticated using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.user_role_history as restrictive for delete to authenticated using (not public.current_user_is_auditor());
drop trigger if exists trg_user_role_history_append_only on public.user_role_history;
create trigger trg_user_role_history_append_only before update or delete on public.user_role_history
  for each row execute function public.tg_append_only();
drop trigger if exists trg_user_role_history_no_truncate on public.user_role_history;
create trigger trg_user_role_history_no_truncate before truncate on public.user_role_history
  for each statement execute function public.tg_append_only();

-- The organisation a login last had, remembered for the rest of the transaction: a deleted login's profile is gone
-- before its user_roles rows cascade (the profiles foreign key on auth.users fires first), and a former member's
-- profile has no tenant any more, when its roles are revoked. Kept when the profile is deleted (BEFORE DELETE) and
-- when its tenant changes (AFTER UPDATE OF tenant_id). Never writes profiles.
create or replace function public.tg_profiles_remember_tenant()
returns trigger
language plpgsql
set search_path to 'public', 'pg_catalog'
as $function$
begin
  if old.tenant_id is not null then
    perform set_config('protectorcare.gone_profile_tenant_' || replace(old.id::text, '-', ''), old.tenant_id::text, true);
  end if;
  return old;
end $function$;
revoke all on function public.tg_profiles_remember_tenant() from public, anon, authenticated, service_role;
drop trigger if exists trg_profiles_remember_tenant on public.profiles;
create trigger trg_profiles_remember_tenant before delete on public.profiles
  for each row execute function public.tg_profiles_remember_tenant();
drop trigger if exists trg_profiles_remember_left_tenant on public.profiles;
create trigger trg_profiles_remember_left_tenant after update of tenant_id on public.profiles
  for each row execute function public.tg_profiles_remember_tenant();

-- Records one change: the history row (always), the audit_logs row and (5b) the PRTCAS operators' notification.
--   tenant: the login's organisation; for a revoke from a login with none (deleted, or a former member), the one it
--     last had: its profile's when this transaction deleted the profile or cleared its tenant
--     (tg_profiles_remember_tenant), else the last one its history recorded. A grant to a login with no organisation
--     has none (it is not its former organisation's business).
--   audit_logs: in that organisation, else the actor's, whichever exists; with neither, the history row only. Never
--     PRTCAS's log for want of another one.
--     A service-role change to company_admin in an organisation that an earlier transaction created and that has no
--     audit entry yet (atomic-onboard's founding admin, and the role delete of its failure rollback) has only its
--     history row too: audit_logs is append-only and cascades from tenants, so one row there would stop the rollback
--     deleting the half-made organisation.
--   notifications: skipped for direct database sessions (migrations, cron) and for svc_platform_claim, which sends its
--     own.
create or replace function public._record_user_role_change(_op text, _user_id uuid, _role public.app_role, _row_id uuid,
                                                           _via text, _source text, _reason text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_actor uuid := auth.uid();
  v_tenant uuid;
  v_plat uuid := public._prtcas_tenant_id();
  v_log_tenant uuid;
  v_by text;
begin
  select p.tenant_id into v_tenant from public.profiles p where p.id = _user_id;
  if v_tenant is null and _op = 'revoke' then
    v_tenant := nullif(current_setting('protectorcare.gone_profile_tenant_' || replace(_user_id::text, '-', ''), true), '')::uuid;
    if v_tenant is null then
      select h.tenant_id into v_tenant from public.user_role_history h
       where h.user_id = _user_id and h.tenant_id is not null
       order by h.id desc limit 1;
    end if;
  end if;
  insert into public.user_role_history (op, user_id, role, tenant_id, actor, via, source, reason, role_row_id)
  values (_op, _user_id, _role, v_tenant, v_actor, _via, _source, _reason, _row_id);

  v_log_tenant := coalesce(
    (select t.id from public.tenants t where t.id = v_tenant),
    (select t.id from public.tenants t where t.id = public.get_user_tenant_id(v_actor)));
  if _via = 'service_role' and _role = 'company_admin'::public.app_role
     and exists (select 1 from public.tenants t where t.id = v_log_tenant and t.created_at < now())
     and not exists (select 1 from public.audit_logs l where l.tenant_id = v_log_tenant) then
    v_log_tenant := null;
  end if;
  if v_log_tenant is not null then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_log_tenant, v_actor, case _op when 'grant' then 'user_role_granted' else 'user_role_revoked' end, 'user_roles', _row_id,
            jsonb_build_object('user_id', _user_id, 'role', _role, 'tenant_id', v_tenant, 'via', _via, 'source', _source,
                               'reason', _reason));
  end if;

  if _op = 'grant' and v_plat is not null and _via not in ('migration', 'cron')
     and coalesce(_source, '') <> 'svc_platform_claim'
     and (_role = 'platform_admin'::public.app_role
          or (_role in ('company_admin'::public.app_role, 'manager'::public.app_role) and v_tenant = v_plat)) then
    v_by := case when v_actor is null then 'server code (' || _via || ')' else public._login_label(v_actor) end;
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    select v_plat, o.uid, 'PRTCAS access granted',
           public._login_label(_user_id) || ' was given the ' || _role::text || ' role'
             || case when _role = 'platform_admin'::public.app_role then ' (PRTCAS operator access)'
                     else ' in ' || coalesce((select t.name from public.tenants t where t.id = v_plat), 'PRTCAS') end
             || ' by ' || v_by || '. If you don''t recognise this, review it under Access & roles.',
           'warning', '/admin/access'
      from public._prtcas_operator_ids() as o(uid)
     where o.uid is distinct from v_actor and o.uid <> _user_id;
  end if;
end $function$;
revoke all on function public._record_user_role_change(text, uuid, public.app_role, uuid, text, text, text) from public, anon, authenticated, service_role;

create or replace function public.tg_user_roles_history()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_ctx text;
  v_via text := public._write_path();
  v_source text;
  v_reason text := nullif(btrim(coalesce(current_setting('protectorcare.role_change_reason', true), '')), '');
begin
  if tg_op = 'UPDATE' and new.user_id = old.user_id and new.role = old.role then return null; end if;
  get diagnostics v_ctx = pg_context;
  v_source := public._calling_function(v_ctx, array['tg_user_roles_history', '_record_user_role_change']);
  if tg_op in ('DELETE', 'UPDATE') then
    perform public._record_user_role_change('revoke', old.user_id, old.role, old.id, v_via, v_source, v_reason);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform public._record_user_role_change('grant', new.user_id, new.role, new.id, v_via, v_source, v_reason);
  end if;
  return null;
end $function$;
revoke all on function public.tg_user_roles_history() from public, anon, authenticated, service_role;
drop trigger if exists trg_user_roles_history on public.user_roles;
create trigger trg_user_roles_history after insert or update or delete on public.user_roles
  for each row execute function public.tg_user_roles_history();

-- 5b for auditor access: an assignment created for (or moved to) PRTCAS.
create or replace function public.tg_auditor_assignment_notify_prtcas()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_plat uuid := public._prtcas_tenant_id();
  v_actor uuid := coalesce(auth.uid(), new.assigned_by);
  v_via text := public._write_path();
begin
  if v_plat is null or new.tenant_id is distinct from v_plat then return null; end if;
  if tg_op = 'UPDATE' and old.tenant_id is not distinct from new.tenant_id then return null; end if;
  if v_via in ('migration', 'cron') then return null; end if;
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select v_plat, o.uid, 'Auditor access issued for PRTCAS',
         public._login_label(new.auditor_user_id) || ' was given auditor access to '
           || coalesce((select t.name from public.tenants t where t.id = v_plat), 'PRTCAS') || ' by '
           || case when v_actor is null then 'server code (' || v_via || ')' else public._login_label(v_actor) end
           || '. If you don''t recognise this, revoke it under Admin → Auditors.',
         'warning', '/admin?tab=auditors'
    from public._prtcas_operator_ids() as o(uid)
   where o.uid is distinct from v_actor and o.uid <> new.auditor_user_id;
  return null;
end $function$;
revoke all on function public.tg_auditor_assignment_notify_prtcas() from public, anon, authenticated, service_role;
drop trigger if exists trg_auditor_assignment_notify_prtcas on public.auditor_assignments;
create trigger trg_auditor_assignment_notify_prtcas after insert or update of tenant_id on public.auditor_assignments
  for each row execute function public.tg_auditor_assignment_notify_prtcas();

-- ---------------------------------------------------------------------------------------------------------------
-- 8. O1 + 5a: grant_user_role / revoke_user_role. Authority = today's user_roles policies (admins_insert_roles,
--    admins_delete_roles, auditor_no_*): platform_admin for any login and any role; company_admin for logins in their
--    own organisation and never platform_admin; an auditor never. Raised errors (message = code):
--      not_authorised, cannot_grant_platform_admin / cannot_revoke_platform_admin, auditor_read_only, invalid_request,
--      user_not_found, auditor_role_via_create_auditor_only, auditor_login_cannot_hold_role, role_requires_tenant,
--      and LAST_COMPANY_ADMIN (from trg_keep_last_company_admin, unchanged).
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public._assert_may_change_role(_caller uuid, _user_id uuid, _role public.app_role, _op text)
returns void
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_caller_tenant uuid := public.get_user_tenant_id(_caller);
  v_target_tenant uuid;
begin
  if _caller is null then
    raise exception 'not_authorised' using errcode = '42501', detail = 'Sign in to change roles.';
  end if;
  if _user_id is null or _role is null then
    raise exception 'invalid_request' using errcode = '22023', detail = 'A login and a role are required.';
  end if;
  if public._is_auditor_account(_caller) then
    raise exception 'auditor_read_only' using errcode = '42501', detail = 'Auditor access is read-only.';
  end if;
  select p.tenant_id into v_target_tenant from public.profiles p where p.id = _user_id;
  if public.has_role(_caller, 'platform_admin'::public.app_role) then
    if not exists (select 1 from auth.users u where u.id = _user_id) then
      raise exception 'user_not_found' using errcode = '42704', detail = 'No login has that id.';
    end if;
  elsif public.has_role(_caller, 'company_admin'::public.app_role) then
    if _role = 'platform_admin'::public.app_role then
      raise exception '%', case _op when 'grant' then 'cannot_grant_platform_admin' else 'cannot_revoke_platform_admin' end
        using errcode = '42501', detail = 'Only a platform admin can give or remove platform_admin.';
    end if;
    if v_caller_tenant is null or v_target_tenant is distinct from v_caller_tenant then
      raise exception 'not_authorised' using errcode = '42501', detail = 'You can change roles only for people in your organisation.';
    end if;
  else
    raise exception 'not_authorised' using errcode = '42501', detail = 'Only a company admin or a platform admin can change roles.';
  end if;
end $function$;
revoke all on function public._assert_may_change_role(uuid, uuid, public.app_role, text) from public, anon, authenticated;

create or replace function public.grant_user_role(_user_id uuid, _role public.app_role, _reason text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_uid uuid := auth.uid();
  v_n int;
begin
  perform public._assert_may_change_role(v_uid, _user_id, _role, 'grant');
  if _role = 'auditor'::public.app_role then
    raise exception 'auditor_role_via_create_auditor_only' using errcode = '42501',
      detail = 'Auditor access is issued with Create auditor, which makes a dedicated auditor login.';
  end if;
  if public._is_auditor_account(_user_id) then
    raise exception 'auditor_login_cannot_hold_role' using errcode = '42501',
      detail = format('%s cannot be given to an auditor login: an auditor login stays a read-only auditor account.', _role);
  end if;
  if _role in ('manager'::public.app_role, 'company_admin'::public.app_role, 'platform_admin'::public.app_role)
     and public.get_user_tenant_id(_user_id) is null then
    raise exception 'role_requires_tenant' using errcode = '42501',
      detail = format('%s can be given only to someone who belongs to an organisation.', _role);
  end if;

  perform set_config('protectorcare.role_change', 'rpc', true);
  perform set_config('protectorcare.role_change_reason', coalesce(btrim(_reason), ''), true);
  insert into public.user_roles (user_id, role) values (_user_id, _role) on conflict (user_id, role) do nothing;
  get diagnostics v_n = row_count;
  perform set_config('protectorcare.role_change', '', true);
  perform set_config('protectorcare.role_change_reason', '', true);
  return jsonb_build_object('granted', v_n > 0, 'already', v_n = 0);
end $function$;

create or replace function public.revoke_user_role(_user_id uuid, _role public.app_role, _reason text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $function$
declare
  v_uid uuid := auth.uid();
  v_n int;
begin
  perform public._assert_may_change_role(v_uid, _user_id, _role, 'revoke');
  perform set_config('protectorcare.role_change', 'rpc', true);
  perform set_config('protectorcare.role_change_reason', coalesce(btrim(_reason), ''), true);
  delete from public.user_roles where user_id = _user_id and role = _role;
  get diagnostics v_n = row_count;
  perform set_config('protectorcare.role_change', '', true);
  perform set_config('protectorcare.role_change_reason', '', true);
  return jsonb_build_object('revoked', v_n > 0, 'missing', v_n = 0);
end $function$;

revoke all on function public.grant_user_role(uuid, public.app_role, text) from public, anon;
revoke all on function public.revoke_user_role(uuid, public.app_role, text) from public, anon;
grant execute on function public.grant_user_role(uuid, public.app_role, text) to authenticated, service_role;
grant execute on function public.revoke_user_role(uuid, public.app_role, text) to authenticated, service_role;
comment on function public.grant_user_role(uuid, public.app_role, text) is
  'Give a login a role, audited (user_role_history + audit_logs). Authority as the user_roles policies had it; never auditor; manager/company_admin/platform_admin only to a login in an organisation; never to an auditor login. Returns {granted, already}.';
comment on function public.revoke_user_role(uuid, public.app_role, text) is
  'Remove a role from a login, audited (user_role_history + audit_logs). Authority as the user_roles policies had it; the last company_admin of an organisation stays. Returns {revoked, missing}.';

-- Signed-in users change roles only through the two RPCs above (they keep SELECT; the old write policies stay inert).
revoke insert, update, delete on public.user_roles from authenticated, anon;

-- ---------------------------------------------------------------------------------------------------------------
-- 9. 5d: what can set profiles.tenant_id, pinned to a reviewed list of functions (CI: two_person_identity_regression).
--    Reviewed, and why each can't put a login into an organisation it should not be in:
--      auditor_begin_session(), claim_auditor_access()   stamp a dedicated auditor login (O3) into the tenant of its live
--                                                       assignment; claim_auditor_access is service-role only, no caller
--      prtcas_confirm_audit_result(uuid), prtcas_revoke_auditor(uuid), tg_tenant_modules_auditor_unstamp()
--                                                       clear an auditor's stamp
--      svc_platform_claim(uuid,text,text)               service role: PRTCAS operator claim (listed, confirmed email;
--                                                       no organisation, role or entity membership yet)
--      _provision_entity_worker(uuid,uuid,text,text,text), provision_subcontractor_workspace(uuid),
--      complete_due_subcontractor_transitions()         service role / cron: a subcontractor's own workspace tenant,
--                                                       only for a login with no tenant (or leaving PRTCAS)
-- ---------------------------------------------------------------------------------------------------------------
-- Detection. Function and procedure bodies (prosrc, or the parsed body of a BEGIN ATOMIC one) in every schema but the
-- system ones, temp schemas and extensions, and pg_cron job commands, are split into statements the way the server's
-- lexer does (public._sql_statements) and scanned by public._sql_writes_profiles. Also writers: every BEFORE INSERT /
-- UPDATE row trigger on public.profiles (it can assign NEW.tenant_id), every view over profiles (directly or through
-- other views) that can take an INSERT or UPDATE (auto-updatable, or with INSTEAD OF triggers or rules), every rule
-- (on any table or view) that inserts, updates or merges into profiles, a DEFAULT on profiles.tenant_id, and every
-- table that inherits from profiles (its rows read as profiles rows). Not detectable by any text scan: dynamic SQL
-- that assembles the table name from fragments (a variable, a concatenation).

-- Splits SQL / PL/pgSQL source into statements the way the server's lexer sees them: ';' ends a statement only in
-- code, never inside a 'string', E'string', $tag$dollar quote$tag$, "quoted identifier", -- line comment or
-- /* block comment */ (nested, as the server allows). Per statement: code = the statement with comments removed,
-- every literal replaced by '' and quoted identifiers unquoted, lower-cased, whitespace collapsed and `schema . name`
-- closed up; raw = the same but with each literal's text kept in place; lits = the text of each literal; uident = the
-- statement has a U&"..." identifier (its name is not decoded).
create or replace function public._sql_statements(_src text)
returns table (code text, raw text, lits text[], uident boolean)
language plpgsql
immutable
set search_path to 'public', 'pg_catalog'
as $function$
declare
  toks text[];
  t text;
  i int := 1;
  n int;
  v_code text := '';
  v_raw text := '';
  v_lits text[] := '{}';
  v_u boolean := false;
  v_lit text;
  v_tag text;
  v_depth int;
  v_e boolean;
  v_prev text := '';
begin
  select coalesce(array_agg(m[1] order by k), '{}') into toks
    from regexp_matches(coalesce(_src, ''),
           '(--|/\*|\*/|''|"|\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$|[\n\r]|;|\\|[^-/*''"$;\n\r\\]+|.)', 'g') with ordinality as x(m, k);
  n := coalesce(array_length(toks, 1), 0);
  while i <= n loop
    t := toks[i];
    if t = '--' then                                            -- line comment: up to the end of the line
      i := i + 1;
      while i <= n and toks[i] !~ '^[\n\r]$' loop i := i + 1; end loop;
      v_code := v_code || ' '; v_raw := v_raw || ' ';
      v_prev := ' ';
      continue;
    elsif t = '/*' then                                         -- block comment, nested
      v_depth := 1; i := i + 1;
      while i <= n and v_depth > 0 loop
        if toks[i] = '/*' then v_depth := v_depth + 1; elsif toks[i] = '*/' then v_depth := v_depth - 1; end if;
        i := i + 1;
      end loop;
      v_code := v_code || ' '; v_raw := v_raw || ' ';
      v_prev := ' ';
      continue;
    elsif t = '''' then                                         -- 'string', E'string', U&'string', B'..', X'..'
      v_e := v_prev ~ '(^|[^A-Za-z0-9_$])[eE]$';
      v_lit := ''; i := i + 1;
      while i <= n loop
        if v_e and toks[i] = '\' then
          v_lit := v_lit || coalesce(toks[i + 1], ''); i := i + 2; continue;
        elsif toks[i] = '''' then
          if i < n and toks[i + 1] = '''' then v_lit := v_lit || ''''; i := i + 2; continue; end if;
          exit;
        end if;
        v_lit := v_lit || toks[i]; i := i + 1;
      end loop;
      i := i + 1;
      v_code := v_code || ''''' '; v_raw := v_raw || ' ' || v_lit || ' '; v_lits := v_lits || v_lit;
      v_prev := '''';
      continue;
    elsif t = '"' then                                          -- "quoted identifier" / U&"identifier"
      if v_prev ~ '[uU]&$' then v_u := true; end if;
      v_lit := ''; i := i + 1;
      while i <= n loop
        if toks[i] = '"' then
          if i < n and toks[i + 1] = '"' then v_lit := v_lit || '"'; i := i + 2; continue; end if;
          exit;
        end if;
        v_lit := v_lit || toks[i]; i := i + 1;
      end loop;
      i := i + 1;
      v_code := v_code || v_lit; v_raw := v_raw || v_lit;
      v_prev := 'x';
      continue;
    elsif t ~ '^\$([A-Za-z_][A-Za-z0-9_]*)?\$$' and v_prev !~ '[A-Za-z0-9_$]$' then   -- $tag$ dollar quote $tag$
      v_tag := t; v_lit := ''; i := i + 1;
      while i <= n and toks[i] <> v_tag loop v_lit := v_lit || toks[i]; i := i + 1; end loop;
      i := i + 1;
      v_code := v_code || ''''' '; v_raw := v_raw || ' ' || v_lit || ' '; v_lits := v_lits || v_lit;
      v_prev := '''';
      continue;
    elsif t = ';' then
      code := btrim(regexp_replace(regexp_replace(lower(v_code), '\s*\.\s*', '.', 'g'), '\s+', ' ', 'g'));
      raw := btrim(regexp_replace(regexp_replace(lower(v_raw), '\s*\.\s*', '.', 'g'), '\s+', ' ', 'g'));
      lits := v_lits; uident := v_u;
      if code <> '' or raw <> '' then return next; end if;
      v_code := ''; v_raw := ''; v_lits := '{}'; v_u := false; v_prev := ' ';
      i := i + 1;
      continue;
    end if;
    v_code := v_code || t; v_raw := v_raw || t; v_prev := t;
    i := i + 1;
  end loop;
  code := btrim(regexp_replace(regexp_replace(lower(v_code), '\s*\.\s*', '.', 'g'), '\s+', ' ', 'g'));
  raw := btrim(regexp_replace(regexp_replace(lower(v_raw), '\s*\.\s*', '.', 'g'), '\s+', ' ', 'g'));
  lits := v_lits; uident := v_u;
  if code <> '' or raw <> '' then return next; end if;
end $function$;

-- Does _src (a function body, a cron command, a rule's definition) write profiles? _any: any INSERT / UPDATE / MERGE
-- on a table named profiles counts (rules); otherwise only a write that can set tenant_id: from its UPDATE / INSERT
-- INTO / MERGE INTO on profiles onward the statement names tenant_id (any SET form, sub-selects, ON CONFLICT ... DO
-- UPDATE, a CTE), or it is a MERGE, or an INSERT without a column list. Also a writer: a statement that EXECUTEs
-- dynamic SQL and names profiles anywhere (code or literal), a write statement with a U&"..." identifier, and a
-- statement with a literal that is itself such a writer (SQL text handed to EXECUTE, format() or a helper; nested
-- literals too: each is shorter than the text around it, so the recursion ends).
create or replace function public._sql_writes_profiles(_src text, _any boolean default false)
returns boolean
language plpgsql
immutable
set search_path to 'public', 'pg_catalog'
as $function$
declare
  s record;
  w text;
  l text;
begin
  for s in select * from public._sql_statements(_src) loop
    w := substring(s.code from '\m(?:update|insert\s+into|merge\s+into)\s+(?:only\s+)?(?:[a-z_][a-z0-9_$]*\.)?profiles\M.*$');
    if w is not null
       and (_any
            or w ~ '\mtenant_id\M'
            or w ~ '^merge'
            or (w ~ '^insert'
                and w !~ '^insert\s+into\s+(?:[a-z_][a-z0-9_$]*\.)?profiles(?:\s+as\s+[a-z_][a-z0-9_$]*)?\s*\(\s*(?!select\M|with\M|values\M)[a-z_]')) then
      return true;
    end if;
    if s.code ~ '\mexecute\M' and s.raw ~ '\mprofiles\M' then return true; end if;
    if s.uident and s.code ~ '\m(?:update|insert|merge)\M' then return true; end if;
    foreach l in array s.lits loop
      if l ~* 'profiles|u&"' and public._sql_writes_profiles(l, _any) then return true; end if;
    end loop;
  end loop;
  return false;
end $function$;

-- pg_cron's jobs (their command text is SQL the server runs on a schedule), when pg_cron is installed. Read as the
-- owner (postgres bypasses cron.job's row security, which otherwise shows a user only its own jobs).
create or replace function public._cron_job_commands()
returns table (job text, command text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
begin
  if to_regclass('cron.job') is null then return; end if;
  return query execute 'select coalesce(j.jobname, j.jobid::text)::text, j.command::text from cron.job j';
end $function$;

create or replace function public._profile_tenant_writers()
returns table (signature text)
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
  with recursive fn as (
    select p.oid, coalesce(case when p.prosqlbody is not null then pg_get_function_sqlbody(p.oid) end, p.prosrc, '') as body
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname not in ('pg_catalog', 'information_schema')
       and n.nspname not like 'pg\_temp\_%' and n.nspname not like 'pg\_toast\_temp\_%'   -- session-only, never a path
       and p.prokind in ('f', 'p')
       and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
  ), views as (                       -- views reading profiles, directly or through other views
    select r.ev_class as oid
      from pg_depend d join pg_rewrite r on d.classid = 'pg_rewrite'::regclass and d.objid = r.oid
     where d.refclassid = 'pg_class'::regclass and d.refobjid = 'public.profiles'::regclass and r.rulename = '_RETURN'
    union
    select r.ev_class
      from views v
      join pg_depend d on d.refclassid = 'pg_class'::regclass and d.refobjid = v.oid
      join pg_rewrite r on d.classid = 'pg_rewrite'::regclass and d.objid = r.oid and r.rulename = '_RETURN'
  )
  select x.signature from (
    select fn.oid::regprocedure::text as signature
      from fn
     where fn.body ~* 'profiles|u&"' and public._sql_writes_profiles(fn.body)
    union
    select tg.tgfoid::regprocedure::text from pg_trigger tg
     where tg.tgrelid = 'public.profiles'::regclass and not tg.tgisinternal
       and (tg.tgtype & 1) = 1 and (tg.tgtype & 2) = 2 and (tg.tgtype & (4 | 16)) <> 0
    union
    select 'view ' || v.oid::regclass::text from views v
     where (pg_relation_is_updatable(v.oid, true) & (4 | 8)) <> 0
    union
    select 'rule ' || r.rulename::text || ' on ' || r.ev_class::regclass::text
      from pg_rewrite r
     where public._sql_writes_profiles(pg_get_ruledef(r.oid), true)
    union
    select 'default on profiles.tenant_id'
     where exists (select 1 from pg_attrdef ad join pg_attribute a on a.attrelid = ad.adrelid and a.attnum = ad.adnum
                    where ad.adrelid = 'public.profiles'::regclass and a.attname = 'tenant_id')
    union
    select 'child table ' || i.inhrelid::regclass::text from pg_inherits i where i.inhparent = 'public.profiles'::regclass
    union
    select 'cron job ' || j.job from public._cron_job_commands() j
     where j.command ~* 'profiles|u&"' and public._sql_writes_profiles(j.command)
  ) x
  order by 1;
$function$;

create or replace function public._reviewed_profile_tenant_writers()
returns text[]
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $function$
  select array['_provision_entity_worker(uuid,uuid,text,text,text)', 'auditor_begin_session()', 'claim_auditor_access()',
               'complete_due_subcontractor_transitions()', 'provision_subcontractor_workspace(uuid)',
               'prtcas_confirm_audit_result(uuid)', 'prtcas_revoke_auditor(uuid)', 'svc_platform_claim(uuid,text,text)',
               'tg_tenant_modules_auditor_unstamp()']::text[];
$function$;

create or replace function public._unreviewed_profile_tenant_writers()
returns table (signature text)
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $function$
  select w.signature from public._profile_tenant_writers() w
   where w.signature <> all (public._reviewed_profile_tenant_writers())
   order by 1;
$function$;
revoke all on function public._sql_statements(text) from public, anon, authenticated;
revoke all on function public._sql_writes_profiles(text, boolean) from public, anon, authenticated;
revoke all on function public._cron_job_commands() from public, anon, authenticated, service_role;
revoke all on function public._profile_tenant_writers() from public, anon, authenticated;
revoke all on function public._reviewed_profile_tenant_writers() from public, anon, authenticated;
revoke all on function public._unreviewed_profile_tenant_writers() from public, anon, authenticated;
grant execute on function public._sql_statements(text) to service_role;
grant execute on function public._sql_writes_profiles(text, boolean) to service_role;
grant execute on function public._profile_tenant_writers() to service_role;
grant execute on function public._reviewed_profile_tenant_writers() to service_role;
grant execute on function public._unreviewed_profile_tenant_writers() to service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 10. NULL-tenant sweep. Each function below is its live text with its tenant comparison(s) changed (= → IS NOT
--     DISTINCT FROM, <> → IS DISTINCT FROM). Where the other side can also be NULL, IS NOT DISTINCT FROM would turn
--     NULL into true, so those use coalesce(… = …, false) instead: _is_prtcas_staff (_prtcas_tenant_id() is NULL when
--     there is no platform tenant), _is_umbrella_manager, and the 'staff' branches of _helpdesk_requester_valid /
--     _helpdesk_requester_access_ok (no not-null test on the tenant argument). Three guards also had a second NULL that
--     skipped the refusal for every caller, in any tenant (NOT (NULL OR false) is NULL), and change it too:
--     disengage_subcontractor and list_participant_subcontractors, v_client.user_id = v_uid → IS NOT DISTINCT FROM (a
--     participant with no login; v_uid is never NULL there); cancel_profile_change, r.requested_by = v_uid →
--     coalesce(…, false) (a request with no requester; v_uid is not checked for NULL there).
--     Grants are unchanged (CREATE OR REPLACE keeps them). review_subcontractor_claim and record_funder_payment have the
--     same gap and are left to task #4, which replaces them.
-- ---------------------------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public._can_admin_tenant_auditors(_tenant_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  SELECT public.has_role(auth.uid(),'platform_admin'::app_role)
      OR (public.has_role(auth.uid(),'company_admin'::app_role)
          AND public.get_user_tenant_id(auth.uid()) IS NOT DISTINCT FROM _tenant_id);
$function$;

CREATE OR REPLACE FUNCTION public._chat_is_team(_uid uuid, _tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select _uid is not null and _tenant is not null
     and public.get_user_tenant_id(_uid) is not distinct from _tenant
     and exists (select 1 from public.user_roles ur where ur.user_id = _uid
                  and ur.role in ('employee','manager','company_admin','platform_admin'))
     and not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role in ('auditor','viewer'))
$function$;

CREATE OR REPLACE FUNCTION public._coordinator_eligible(_tenant uuid, _user uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select (auth.uid() is null or _tenant is not distinct from public.get_user_tenant_id(auth.uid()))
     and public._coordinator_eligible_core(_tenant, _user)
$function$;

CREATE OR REPLACE FUNCTION public._email_campaign_can_manage(p_uid uuid, p_tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select p_uid is not null and p_tenant is not null
     and public.get_user_tenant_id(p_uid) is not distinct from p_tenant
     and (public.has_role(p_uid, 'company_admin') or public.has_role(p_uid, 'manager'))
     and not exists (select 1 from public.user_roles ur where ur.user_id = p_uid and ur.role::text = 'auditor');
$function$;

CREATE OR REPLACE FUNCTION public._helpdesk_is_agent(_tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select auth.uid() is not null
     and _tenant is not null
     and public.get_user_tenant_id(auth.uid()) is not distinct from _tenant
     and public.is_tenant_staff(auth.uid())
     and not public.current_user_is_auditor()
$function$;

CREATE OR REPLACE FUNCTION public._helpdesk_requester_access_ok(t helpdesk_tickets)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select case t.requester_kind
    when 'worker' then exists (select 1 from public.employees e where e.id = t.employee_id and e.tenant_id = t.tenant_id
                                 and e.user_id = t.requester_user_id and e.deleted_at is null)
    when 'participant' then exists (select 1 from public.clients c where c.id = t.client_id and c.tenant_id = t.tenant_id
                                      and c.user_id = t.requester_user_id and c.deleted_at is null)
    when 'family' then exists (select 1 from public.family_portal_users f where f.id = t.family_user_id and f.tenant_id = t.tenant_id
                                 and f.user_id = t.requester_user_id and coalesce(f.is_active, true) and f.revoked_at is null
                                 and coalesce(f.approval_status, 'approved') = 'approved'
                                 and (f.expires_at is null or f.expires_at > now()))
    when 'staff' then coalesce(public.get_user_tenant_id(t.requester_user_id) = t.tenant_id, false) and public.is_tenant_staff(t.requester_user_id)
    else false end
$function$;

CREATE OR REPLACE FUNCTION public._helpdesk_requester_valid(_kind text, _tenant uuid, _employee uuid, _client uuid, _family uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select case _kind
    when 'worker' then exists (select 1 from public.employees e where e.id = _employee and e.tenant_id = _tenant
                                 and e.user_id = auth.uid() and e.deleted_at is null)
    when 'participant' then exists (select 1 from public.clients c where c.id = _client and c.tenant_id = _tenant
                                      and c.user_id = auth.uid() and c.deleted_at is null)
    when 'family' then exists (select 1 from public.family_portal_users f where f.id = _family and f.tenant_id = _tenant
                                 and f.user_id = auth.uid() and coalesce(f.is_active, true) and f.revoked_at is null
                                 and coalesce(f.approval_status, 'approved') = 'approved'
                                 and (f.expires_at is null or f.expires_at > now()))
    when 'staff' then coalesce(public.get_user_tenant_id(auth.uid()) = _tenant, false) and public.is_tenant_staff(auth.uid())
    else false end
$function$;

CREATE OR REPLACE FUNCTION public._is_prtcas_staff(_uid uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select public.has_role(_uid, 'platform_admin'::app_role)
      or (coalesce(public.get_user_tenant_id(_uid) = public._prtcas_tenant_id(), false)
          and (public.has_role(_uid, 'company_admin'::app_role) or public.has_role(_uid, 'manager'::app_role)));
$function$;

CREATE OR REPLACE FUNCTION public._is_tenant_company_admin(p_uid uuid, p_tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select p_uid is not null and p_tenant is not null
     and public.has_role(p_uid, 'company_admin') and public.get_user_tenant_id(p_uid) is not distinct from p_tenant;
$function$;

CREATE OR REPLACE FUNCTION public._is_tenant_email_admin(p_uid uuid, p_tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select p_uid is not null and (
    public.has_role(p_uid, 'platform_admin')
    or (public.has_role(p_uid, 'company_admin') and public.get_user_tenant_id(p_uid) is not distinct from p_tenant));
$function$;

CREATE OR REPLACE FUNCTION public._is_umbrella_manager(_tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select auth.uid() is not null and coalesce(_tenant = public.get_user_tenant_id(auth.uid()), false)
     and (public.has_role(auth.uid(), 'manager'::app_role) or public.has_role(auth.uid(), 'company_admin'::app_role)
          or public.has_role(auth.uid(), 'platform_admin'::app_role));
$function$;

CREATE OR REPLACE FUNCTION public._kb_is_reader(_uid uuid, _tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select _uid is not null and _tenant is not null
     and public.get_user_tenant_id(_uid) is not distinct from _tenant
     and exists (select 1 from public.user_roles ur where ur.user_id = _uid
                  and ur.role in ('employee','viewer','manager','company_admin','platform_admin'))
     and not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role = 'auditor')
$function$;

CREATE OR REPLACE FUNCTION public._laya_is_staff(_tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select auth.uid() is not null
     and _tenant is not null
     and public.get_user_tenant_id(auth.uid()) is not distinct from _tenant
     and public.is_tenant_staff(auth.uid())
     and not public.current_user_is_auditor()
$function$;

CREATE OR REPLACE FUNCTION public._may_mark_legal_nominee(_uid uuid, _tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select _uid is not null and public.get_user_tenant_id(_uid) is not distinct from _tenant and not public.current_user_is_auditor()
     and (public.has_role(_uid, 'manager'::app_role) or public.has_role(_uid, 'company_admin'::app_role));
$function$;

CREATE OR REPLACE FUNCTION public._may_share_client_documents(_uid uuid, _tenant uuid, _client_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select _uid is not null and public.get_user_tenant_id(_uid) is not distinct from _tenant and not public.current_user_is_auditor()
     and (public.has_role(_uid, 'manager'::app_role) or public.has_role(_uid, 'company_admin'::app_role)
          or exists (select 1 from public.coordinator_assignments ca
                      where ca.user_id = _uid and ca.client_id = _client_id and ca.is_active and ca.tenant_id = _tenant));
$function$;

CREATE OR REPLACE FUNCTION public._recruit_can_manage(_tenant uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select auth.uid() is not null and _tenant is not null
     and public.get_user_tenant_id(auth.uid()) is not distinct from _tenant
     and public.is_tenant_staff(auth.uid())
     and not public.current_user_is_auditor()
$function$;

CREATE OR REPLACE FUNCTION public.acknowledge_fairness_alert(_alert_id uuid, _resolution text DEFAULT NULL::text, _ndis_notified boolean DEFAULT NULL::boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_alert public.fairness_alerts;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO v_alert FROM public.fairness_alerts WHERE id = _alert_id;
  IF v_alert.id IS NULL THEN RAISE EXCEPTION 'alert not found'; END IF;

  IF NOT (
    public.has_role(v_uid, 'platform_admin'::app_role)
    OR (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_alert.tenant_id
        AND (public.has_role(v_uid, 'company_admin'::app_role)
          OR public.has_role(v_uid, 'manager'::app_role)))
  ) THEN
    RAISE EXCEPTION 'not authorised for this alert' USING ERRCODE = 'insufficient_privilege';
  END IF;

  UPDATE public.fairness_alerts
  SET acknowledged_at = COALESCE(acknowledged_at, now()),
      acknowledged_by = COALESCE(acknowledged_by, v_uid),
      resolution      = CASE WHEN _resolution IS NULL THEN resolution
                             ELSE NULLIF(btrim(_resolution), '') END,
      -- resolved_at is set only when a resolution is actually written, so "acknowledged" and
      -- "resolved" stay distinguishable in the record.
      resolved_at     = CASE WHEN NULLIF(btrim(COALESCE(_resolution, '')), '') IS NOT NULL
                             THEN COALESCE(resolved_at, now()) ELSE resolved_at END,
      ndis_notified   = COALESCE(_ndis_notified, ndis_notified)
  WHERE id = _alert_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_alert.tenant_id, v_uid, 'fairness_alert_actioned', 'fairness_alerts',
          jsonb_build_object('alert_id', _alert_id, 'severity', v_alert.alert_severity,
                             'resolution', _resolution, 'ndis_notified', _ndis_notified));
END;
$function$;

CREATE OR REPLACE FUNCTION public.activate_roc_version(_version uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid();
  v public.sil_roc_versions;
  b record; v_sum numeric; v_bad text;
  v_blocks int; v_superseded int := 0;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'only tenant staff may activate a roster of care' using errcode = '42501';
  end if;
  select * into v from public.sil_roc_versions where id = _version for update;
  if v.id is null then raise exception 'RoC version not found'; end if;
  if v.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if v.status <> 'draft' then
    raise exception 'only a draft can be activated (this version is %)', v.status;
  end if;
  -- Hard gate 3: the author of a record is never its sole approver.
  if v.created_by is not null and v.created_by = v_uid then
    raise exception 'the RoC author cannot activate their own version — a second staff member must review and activate'
      using errcode = '42501';
  end if;

  select count(*) into v_blocks from public.sil_roc_blocks where roc_version_id = _version;
  if v_blocks = 0 then
    raise exception 'the version has no coverage blocks — nothing to activate';
  end if;

  -- Every block's shares must sum to 1 and name only CURRENT residents of the
  -- house as at the effective date.
  for b in select id, day_of_week, start_time, shares from public.sil_roc_blocks
            where roc_version_id = _version
  loop
    select coalesce(sum(value::numeric), 0) into v_sum from jsonb_each_text(b.shares);
    if abs(v_sum - 1.0) > 0.001 then
      raise exception 'block dow=% %: resident shares sum to % — they must sum to 1',
        b.day_of_week, b.start_time, v_sum using errcode = '23514';
    end if;
    select key into v_bad from jsonb_each_text(b.shares) je(key, value)
     where not exists (
       select 1 from public.sil_residencies r
        where r.house_id = v.house_id and r.client_id = je.key::uuid
          and r.move_in_date <= v.effective_from
          and (r.move_out_date is null or r.move_out_date >= v.effective_from)
     ) limit 1;
    if v_bad is not null then
      raise exception 'block dow=% %: share participant % is not a resident of the house on %',
        b.day_of_week, b.start_time, v_bad, v.effective_from using errcode = '23514';
    end if;
  end loop;

  perform set_config('app.roc_activation', 'on', true);

  -- Close the incumbent: its effective range ends the day before ours starts.
  update public.sil_roc_versions
     set status = 'superseded',
         effective_to = v.effective_from - 1,
         updated_at = now()
   where house_id = v.house_id and status = 'active' and id <> _version;
  get diagnostics v_superseded = row_count;

  update public.sil_roc_versions
     set status = 'active', activated_by = v_uid, activated_at = now(), updated_at = now()
   where id = _version;

  perform set_config('app.roc_activation', 'off', true);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.tenant_id, v_uid, 'roc_version_activated', 'sil_roc_versions', _version,
          jsonb_build_object('house_id', v.house_id, 'version_no', v.version_no,
                             'effective_from', v.effective_from, 'superseded', v_superseded,
                             'author', v.created_by));

  return jsonb_build_object('activated', true, 'version_no', v.version_no, 'superseded', v_superseded);
end $function$;

CREATE OR REPLACE FUNCTION public.add_employee_qualification(_employee_id uuid, _qualification_type qualification_type_enum, _qualification_number text DEFAULT NULL::text, _issuing_state text DEFAULT NULL::text, _issue_date date DEFAULT NULL::date, _expiry_date date DEFAULT NULL::date, _notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _tenant_id uuid; _new_id uuid;
BEGIN
  IF NOT (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role) OR public.has_role(auth.uid(),'manager'::app_role)) THEN
    RAISE EXCEPTION 'Only managers or admins may modify employee qualifications';
  END IF;
  SELECT tenant_id INTO _tenant_id FROM public.employees WHERE id = _employee_id;
  IF _tenant_id IS NULL THEN RAISE EXCEPTION 'Employee not found'; END IF;
  IF _tenant_id IS DISTINCT FROM public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'Cross-tenant write not permitted';
  END IF;
  IF _expiry_date IS NULL THEN RAISE EXCEPTION 'Expiry date is required'; END IF;

  UPDATE public.employee_qualifications SET deleted_at = now()
   WHERE employee_id = _employee_id AND qualification_type = _qualification_type AND deleted_at IS NULL;

  INSERT INTO public.employee_qualifications (
    tenant_id, employee_id, qualification_type, qualification_number,
    issuing_state, issue_date, expiry_date, notes, created_by
  ) VALUES (
    _tenant_id, _employee_id, _qualification_type, _qualification_number,
    _issuing_state, _issue_date, _expiry_date, _notes, auth.uid()
  ) RETURNING id INTO _new_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (_tenant_id, auth.uid(), 'qualification_added', 'employees', _employee_id,
    jsonb_build_object('qualification_type', _qualification_type, 'expiry_date', _expiry_date));

  RETURN _new_id;
END $function$;

CREATE OR REPLACE FUNCTION public.approve_family_request(_request_id uuid, _approve boolean, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.family_portal_users; v_ok boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.family_portal_users WHERE id = _request_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'request_not_found'; END IF;
  IF r.client_id IS NULL THEN RAISE EXCEPTION 'not_a_participant_request'; END IF;

  v_ok :=
    EXISTS (SELECT 1 FROM public.business_entity_members m
            JOIN public.business_entities b ON b.id = m.entity_id
            WHERE m.user_id = v_uid AND m.active AND m.role IN ('owner','admin')
              AND ( EXISTS (SELECT 1 FROM public.participant_engagements pe
                            WHERE pe.entity_id = b.id AND pe.participant_id = r.client_id AND pe.status='active')
                 OR (b.provider_id IS NOT NULL AND EXISTS (SELECT 1 FROM ndis.provider_allocations a
                            WHERE a.provider_id = b.provider_id AND a.participant_id = r.client_id AND a.status='active')) ))
    OR EXISTS (SELECT 1 FROM ndis.provider_users pu
               JOIN ndis.provider_allocations a ON a.provider_id = pu.provider_id
               WHERE pu.user_id = v_uid AND a.participant_id = r.client_id AND a.status='active')
    OR (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id
        AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)));

  IF NOT v_ok THEN RAISE EXCEPTION 'not_authorised'; END IF;

  IF _approve THEN
    UPDATE public.family_portal_users
      SET approval_status='approved', is_active=true, approved_by=v_uid, approved_at=now(), revoked_at=NULL, updated_at=now()
      WHERE id=_request_id;
  ELSE
    UPDATE public.family_portal_users
      SET approval_status='denied', is_active=false, approved_by=v_uid, approved_at=now(), revoked_at=now(), updated_at=now()
      WHERE id=_request_id;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (r.tenant_id, v_uid, CASE WHEN _approve THEN 'family_request_approved' ELSE 'family_request_denied' END,
          'family_portal_users', jsonb_build_object('request_id', _request_id, 'client_id', r.client_id, 'note', _note));

  RETURN jsonb_build_object('approval_status', CASE WHEN _approve THEN 'approved' ELSE 'denied' END);
END; $function$;

CREATE OR REPLACE FUNCTION public.approve_payment_release(_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); r public.payment_restrictions;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into r from public.payment_restrictions pr where pr.id = _id for update;
  if r.id is null or r.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if r.status <> 'release_requested' then raise exception 'no_release_requested'; end if;
  if r.release_requested_by = v_uid then raise exception 'second_approver_required' using errcode = '42501'; end if;
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  update public.payment_restrictions pr
     set status = 'cleared', cleared_by = v_uid, cleared_at = now(), updated_at = now()
   where pr.id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'payment_restriction_cleared', 'payment_restrictions', r.id,
          jsonb_build_object('payee', r.payee_name, 'requested_by', r.release_requested_by));
  return 'cleared';
end; $function$;

CREATE OR REPLACE FUNCTION public.broadcast_shift_offer(p_shift_id uuid, p_employee_ids uuid[], p_note text DEFAULT NULL::text, p_expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; s public.client_shifts; e uuid; v_user uuid; v_n int := 0; v_when text;
        v_expires timestamptz;
begin
  select * into s from public.client_shifts where id = p_shift_id for update;
  if not found then raise exception 'shift not found'; end if;
  v_tenant := s.tenant_id;
  if not (public.is_tenant_staff(v_uid) and v_tenant is not distinct from public.get_user_tenant_id(v_uid)) then
    raise exception 'only tenant staff may broadcast shift offers';
  end if;
  if s.employee_id is not null or s.status in ('cancelled','completed') or coalesce(s.is_locked,false) then
    raise exception 'this shift is not open for offers';
  end if;

  v_expires := least(coalesce(p_expires_at, now() + interval '72 hours'),
                     greatest((s.shift_date + s.start_time) at time zone public.tenant_tz(v_tenant),
                              now() + interval '2 hours'));

  v_when := to_char(s.shift_date, 'FMDay DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI') || '–' || to_char(s.end_time, 'HH24:MI');
  foreach e in array p_employee_ids loop
    continue when not exists (select 1 from public.employees emp where emp.id = e and emp.tenant_id = v_tenant);
    continue when exists (select 1 from public.shift_offers o where o.shift_id = p_shift_id and o.offered_to_employee_id = e and o.status = 'pending');
    insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at, offered_by, note, expires_at)
      values (v_tenant, p_shift_id, e, 'pending', now(), v_uid, p_note, v_expires);
    select user_id into v_user from public.employees where id = e;
    perform public._so_notify(v_tenant, v_user, 'New shift offer',
      format('You''ve been offered a shift: %s. Open the Shift offers tab to accept.', v_when), 'info', '/worker');
    v_n := v_n + 1;
  end loop;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_uid, 'shift_offer_broadcast', 'client_shift', p_shift_id,
            jsonb_build_object('offered', v_n, 'expires_at', v_expires));
  return jsonb_build_object('offered', v_n, 'expires_at', v_expires);
end; $function$;

CREATE OR REPLACE FUNCTION public.cancel_profile_change(p_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.profile_change_requests; v_is_staff boolean;
BEGIN
  SELECT * INTO r FROM public.profile_change_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'change request not found'; END IF;
  v_is_staff := public.is_tenant_staff(v_uid) AND r.tenant_id IS NOT DISTINCT FROM public.get_user_tenant_id(v_uid);
  IF NOT (v_is_staff OR coalesce(r.requested_by = v_uid, false)) THEN
    RAISE EXCEPTION 'you may only cancel your own change request';
  END IF;
  IF r.status <> 'approved' OR r.applied_at IS NOT NULL OR r.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'only a queued (approved, not-yet-applied) change can be cancelled';
  END IF;
  IF r.effective_at IS NOT NULL AND r.effective_at <= now() THEN
    RAISE EXCEPTION 'the cooling-off window has closed; this change is being applied';
  END IF;

  UPDATE public.profile_change_requests
     SET status='cancelled', cancelled_at=now(), cancelled_by=v_uid,
         review_notes = COALESCE(review_notes,'') || CASE WHEN p_reason IS NOT NULL THEN ' | cancelled: '||p_reason ELSE ' | cancelled' END
   WHERE id=p_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'profile_change_cancelled', 'profile_change_requests', r.id,
            jsonb_build_object('section', r.field_section));

  -- notify the counterparty (worker if staff cancelled; back to worker either way)
  PERFORM public._pcr_notify(r.tenant_id, r.requested_by, 'Change request cancelled',
    format('Your queued %s change was cancelled%s.', replace(r.field_section,'_',' '),
           CASE WHEN v_is_staff AND v_uid <> r.requested_by THEN ' by an administrator' ELSE '' END), 'warning');
  RETURN jsonb_build_object('status','cancelled');
END; $function$;

CREATE OR REPLACE FUNCTION public.client_record_for_caller(_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare c record; v_tenant uuid; out jsonb;
begin
  v_tenant := public.get_user_tenant_id(auth.uid());
  select * into c from public.clients where id = _client_id and deleted_at is null;
  if c.id is null then return null; end if;
  if c.tenant_id is distinct from v_tenant then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  out := jsonb_build_object(
    'id', c.id,
    'name', c.name,
    'preferred_name', c.preferred_name,
    'date_of_birth', c.date_of_birth,
    'gender', c.gender,
    'segment', c.segment,
    'status', c.status,
    'primary_language', c.primary_language,
    'requires_interpreter', c.requires_interpreter,
    'support_coordination_level', c.support_coordination_level
  );

  -- Each restricted field is added only if the caller's role permits it. Omitted rather than nulled:
  -- a null would be indistinguishable from "not recorded", and a reader deserves to know the
  -- difference between absent data and withheld data.
  if public.can_see_field('clients','cultural_considerations') then
    out := out || jsonb_build_object('cultural_considerations', c.cultural_considerations);
  end if;
  if public.can_see_field('clients','atsi_status') then
    out := out || jsonb_build_object('atsi_status', c.atsi_status);
  end if;
  if public.can_see_field('clients','country_of_birth') then
    out := out || jsonb_build_object('country_of_birth', c.country_of_birth);
  end if;
  if public.can_see_field('clients','means_test_class') then
    out := out || jsonb_build_object('means_test_class', c.means_test_class);
  end if;

  -- So a caller can render "3 fields hidden by your role" rather than silently showing less.
  out := out || jsonb_build_object('_withheld', (
    select coalesce(jsonb_agg(f order by f), '[]'::jsonb)
      from unnest(array['cultural_considerations','atsi_status','country_of_birth','means_test_class']) f
     where not public.can_see_field('clients', f)
  ));

  return out;
end $function$;

CREATE OR REPLACE FUNCTION public.complete_breach_assessment(_breach_id uuid, _is_eligible boolean, _reasons text, _serious_harm_factors text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid;
begin
  if coalesce(btrim(_reasons),'') = '' then
    raise exception 'record the reasoning — an assessment without reasons cannot be defended later'
      using errcode='22023';
  end if;
  select tenant_id into v_tenant from public.data_breach_assessments where id = _breach_id;
  if v_tenant is null then raise exception 'breach not found' using errcode='42704'; end if;
  if v_tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;

  update public.data_breach_assessments
     set assessment_completed_at = now(),
         assessed_by = auth.uid(),
         is_eligible_data_breach = _is_eligible,
         assessment_reasons = _reasons,
         serious_harm_factors = coalesce(_serious_harm_factors, serious_harm_factors),
         status = case when _is_eligible then 'eligible_notifying' else 'not_eligible' end
   where id = _breach_id;

  return case when _is_eligible then 'eligible_notifying' else 'not_eligible' end;
end $function$;

CREATE OR REPLACE FUNCTION public.confirm_worker_mapping(p_id uuid, p_confirm boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); m public.schads_worker_mapping; v_missing text[] := '{}';
BEGIN
  SELECT * INTO m FROM public.schads_worker_mapping WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'mapping not found'; END IF;
  IF NOT (public.is_tenant_staff(v_uid) AND m.tenant_id IS NOT DISTINCT FROM public.get_user_tenant_id(v_uid)) THEN
    RAISE EXCEPTION 'only tenant staff may confirm classifications';
  END IF;

  IF p_confirm THEN
    IF m.stream IS NULL THEN v_missing := v_missing || 'award stream'::text; END IF;
    IF m.classification_level IS NULL THEN v_missing := v_missing || 'level'::text; END IF;
    IF m.pay_point IS NULL THEN v_missing := v_missing || 'pay point'::text; END IF;
    IF m.employment_type IS NULL THEN v_missing := v_missing || 'employment type'::text; END IF;
    IF cardinality(v_missing) > 0 THEN
      RAISE EXCEPTION 'Set the worker''s % before confirming the classification', array_to_string(v_missing, ', ');
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.schads_pay_rates r
       WHERE r.tenant_id = m.tenant_id AND r.source = 'award_default'
         AND r.stream = m.stream AND r.employment_type = m.employment_type
         AND r.classification_level = m.classification_level AND r.pay_point = m.pay_point
    ) THEN
      RAISE EXCEPTION 'no award rate exists for % · L% pay point % · % — correct the mapping before confirming',
        m.stream, m.classification_level, m.pay_point, m.employment_type;
    END IF;
    UPDATE public.schads_worker_mapping
       SET status='confirmed', confirmed_by=v_uid, confirmed_at=now(), updated_at=now()
     WHERE id=p_id;
  ELSE
    UPDATE public.schads_worker_mapping
       SET status='provisional', confirmed_by=NULL, confirmed_at=NULL, updated_at=now()
     WHERE id=p_id;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (m.tenant_id, v_uid,
            CASE WHEN p_confirm THEN 'schads_mapping_confirmed' ELSE 'schads_mapping_unconfirmed' END,
            'schads_worker_mapping', p_id,
            jsonb_build_object('stream', m.stream, 'level', m.classification_level,
                               'pay_point', m.pay_point, 'employment_type', m.employment_type));
  RETURN jsonb_build_object('status', CASE WHEN p_confirm THEN 'confirmed' ELSE 'provisional' END);
END; $function$;

CREATE OR REPLACE FUNCTION public.create_sc_recommendation(_participant_id uuid, _service_type text, _service_category text, _options jsonb, _options_reasoning text, _excluded_options_note text DEFAULT NULL::text, _disclosure_shown boolean DEFAULT false)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_is_staff boolean; v_is_member boolean; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _participant_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'participant not found'; END IF;

  v_is_staff := (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_tenant
    AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)));
  v_is_member := EXISTS (
    SELECT 1 FROM public.business_entity_members m
    JOIN public.participant_engagements pe ON pe.entity_id = m.entity_id
    WHERE m.user_id = v_uid AND m.active AND pe.participant_id = _participant_id
      AND pe.service_kind = 'sc' AND pe.status = 'active');
  IF NOT (v_is_staff OR v_is_member) THEN RAISE EXCEPTION 'not authorised for this participant'; END IF;

  INSERT INTO public.sc_recommendations (
    tenant_id, coordinator_id, participant_id, service_type, service_category,
    options, options_reasoning, excluded_options_note, disclosure_shown, disclosure_shown_at)
  VALUES (
    v_tenant, v_uid, _participant_id, _service_type, _service_category,
    _options, _options_reasoning, _excluded_options_note, _disclosure_shown,
    CASE WHEN _disclosure_shown THEN now() ELSE NULL END)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $function$;

CREATE OR REPLACE FUNCTION public.cutover_tenant_to_award(p_tenant uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_unconfirmed int; v_award int; v_legacy int; v_unverified text;
BEGIN
  IF NOT (public.is_tenant_staff(v_uid) AND p_tenant IS NOT DISTINCT FROM public.get_user_tenant_id(v_uid)) THEN
    RAISE EXCEPTION 'only tenant staff may cut this organisation over to award rates';
  END IF;

  SELECT count(*) INTO v_unconfirmed
    FROM public.employees e
   WHERE e.tenant_id = p_tenant AND e.is_active = true
     AND NOT EXISTS (SELECT 1 FROM public.schads_worker_mapping m
                      WHERE m.employee_id = e.id AND m.status = 'confirmed');
  IF v_unconfirmed > 0 THEN
    RAISE EXCEPTION '% active worker(s) have no confirmed classification — confirm all before cutover', v_unconfirmed;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.schads_worker_mapping m
     WHERE m.tenant_id = p_tenant AND m.status = 'confirmed'
       AND NOT EXISTS (SELECT 1 FROM public.schads_pay_rates r
         WHERE r.tenant_id = p_tenant AND r.source = 'award_default'
           AND r.stream = m.stream AND r.employment_type = m.employment_type
           AND r.classification_level = m.classification_level AND r.pay_point = m.pay_point)
  ) THEN
    RAISE EXCEPTION 'a confirmed classification has no matching award rate — re-check before cutover';
  END IF;

  -- Verification gate: every confirmed worker's award rate must be verified against the pay guide.
  SELECT string_agg(DISTINCT m.stream, ', ') INTO v_unverified
    FROM public.schads_worker_mapping m
   WHERE m.tenant_id = p_tenant AND m.status = 'confirmed'
     AND NOT EXISTS (SELECT 1 FROM public.schads_pay_rates r
       WHERE r.tenant_id = p_tenant AND r.source = 'award_default'
         AND r.stream = m.stream AND r.employment_type = m.employment_type
         AND r.classification_level = m.classification_level AND r.pay_point = m.pay_point
         AND r.verified_at IS NOT NULL);
  IF v_unverified IS NOT NULL THEN
    RAISE EXCEPTION 'award rates for stream(s) [%] are not verified against the current Fair Work pay guide — verify before cutover', v_unverified;
  END IF;

  UPDATE public.schads_pay_rates SET is_active = true, updated_at = now()
   WHERE tenant_id = p_tenant AND source = 'award_default' AND is_active = false;
  GET DIAGNOSTICS v_award = ROW_COUNT;

  UPDATE public.schads_pay_rates SET is_active = false, superseded_at = now(), updated_at = now()
   WHERE tenant_id = p_tenant AND source = 'legacy' AND is_active = true;
  GET DIAGNOSTICS v_legacy = ROW_COUNT;

  IF v_award = 0 THEN
    RAISE EXCEPTION 'no dormant award rates to activate for this organisation — is it already cut over?';
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (p_tenant, v_uid, 'schads_award_cutover', 'tenant', p_tenant,
            jsonb_build_object('award_activated', v_award, 'legacy_retired', v_legacy));
  RETURN jsonb_build_object('award_activated', v_award, 'legacy_retired', v_legacy);
END; $function$;

CREATE OR REPLACE FUNCTION public.decide_service_change_request(_request_id uuid, _approve boolean, _notes text DEFAULT NULL::text, _override_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  r public.service_change_requests;
  v_gates jsonb; v_can boolean; v_is_admin boolean;
begin
  select * into r from public.service_change_requests where id = _request_id;
  if r.id is null then raise exception 'request not found' using errcode='42704'; end if;
  if r.tenant_id is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if r.status in ('approved','declined','withdrawn','implemented') then
    raise exception 'this request was already %', r.status using errcode='22023';
  end if;
  if not (public.has_role(auth.uid(),'manager') or public.has_role(auth.uid(),'company_admin')
          or public.has_role(auth.uid(),'platform_admin')) then
    raise exception 'only a manager or administrator can decide a change request' using errcode='42501';
  end if;

  v_gates := public.evaluate_change_request_gates(_request_id);
  v_can := (v_gates->>'can_approve')::boolean;
  v_is_admin := public.has_role(auth.uid(),'company_admin') or public.has_role(auth.uid(),'platform_admin');

  if _approve and not v_can then
    -- Declining is always allowed; approving past a failed gate is not, unless someone with the
    -- authority writes down why. A warning here would just be a decision nobody made.
    if coalesce(btrim(_override_reason),'') = '' then
      raise exception 'cannot approve: %', array_to_string(
        array(select jsonb_array_elements_text(v_gates->'reasons')), ' ')
        using errcode = '22023';
    end if;
    if not v_is_admin then
      raise exception 'only a company administrator can approve a change that fails the consent or funding check'
        using errcode = '42501';
    end if;
  end if;

  update public.service_change_requests
     set status = case when _approve then 'approved' else 'declined' end,
         gate_snapshot = v_gates,
         consent_ok = (v_gates->>'consent_ok')::boolean,
         budget_ok = (v_gates->>'budget_ok')::boolean,
         decided_by = auth.uid(),
         decided_at = now(),
         decision_notes = _notes,
         override_reason = case when _approve and not v_can then btrim(_override_reason) else null end
   where id = _request_id;

  -- Keep the approval engine in step when one is running.
  if r.approval_instance_id is not null then
    begin
      perform public.close_approval_for_entity(
        'service_change_request', _request_id,
        case when _approve then 'approved' else 'rejected' end);
    exception when others then
      raise warning 'could not sync approval instance for %: %', _request_id, sqlerrm;
    end;
  end if;

  return v_gates;
end $function$;

CREATE OR REPLACE FUNCTION public.delete_employee_qualification(_qualification_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _tenant_id uuid;
BEGIN
  IF NOT (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role) OR public.has_role(auth.uid(),'manager'::app_role)) THEN
    RAISE EXCEPTION 'Only managers or admins may modify employee qualifications';
  END IF;
  SELECT tenant_id INTO _tenant_id FROM public.employee_qualifications WHERE id = _qualification_id;
  IF _tenant_id IS NULL THEN RAISE EXCEPTION 'Qualification not found'; END IF;
  IF _tenant_id IS DISTINCT FROM public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'Cross-tenant write not permitted';
  END IF;
  UPDATE public.employee_qualifications SET deleted_at = now() WHERE id = _qualification_id;
END $function$;

CREATE OR REPLACE FUNCTION public.disengage_subcontractor(_participant_id uuid, _entity_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_client public.clients;
  v_provider_id uuid;
  v_ended text[] := ARRAY[]::text[];
  v_is_participant boolean;
  v_is_staff boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;

  SELECT * INTO v_client FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
  IF v_client.id IS NULL THEN RAISE EXCEPTION 'participant_not_found'; END IF;

  SELECT provider_id INTO v_provider_id FROM public.business_entities WHERE id = _entity_id;
  -- (v_provider_id may be NULL for a PM/SC entity; that's fine.)

  -- Authorised = the participant themselves, or umbrella staff in the participant's tenant.
  v_is_participant := (v_client.user_id IS NOT DISTINCT FROM v_uid);
  v_is_staff := (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_client.tenant_id
    AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role)
         OR public.has_role(v_uid,'platform_admin'::app_role)));
  IF NOT (v_is_participant OR v_is_staff) THEN RAISE EXCEPTION 'not_authorised'; END IF;

  -- Model B — PM/SC engagement.
  UPDATE public.participant_engagements
     SET status = 'ended', ended_at = now()
   WHERE participant_id = _participant_id AND entity_id = _entity_id AND status = 'active';
  IF FOUND THEN v_ended := array_append(v_ended, 'engagement'); END IF;

  -- Model A — provider allocation (only if this entity is a delivery provider).
  IF v_provider_id IS NOT NULL THEN
    UPDATE ndis.provider_allocations
       SET status = 'ended', ended_at = now()
     WHERE participant_id = _participant_id AND provider_id = v_provider_id AND status = 'active';
    IF FOUND THEN v_ended := array_append(v_ended, 'allocation'); END IF;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_client.tenant_id, v_uid, 'subcontractor_disengaged', 'clients',
    jsonb_build_object('participant_id', _participant_id, 'entity_id', _entity_id,
                       'ended', v_ended, 'by_participant', v_is_participant));

  RETURN jsonb_build_object('ended', v_ended);
END; $function$;

CREATE OR REPLACE FUNCTION public.feedback_submission_resolve(_id uuid, _status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_row public.feedback_submissions;
BEGIN
  SELECT * INTO v_row FROM public.feedback_submissions WHERE id = _id;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF NOT (v_row.tenant_id IS NOT DISTINCT FROM public.get_user_tenant_id(v_uid)
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _status NOT IN ('new','in_review','resolved','closed') THEN RAISE EXCEPTION 'invalid status'; END IF;
  UPDATE public.feedback_submissions
     SET status = _status,
         resolved_at = CASE WHEN _status IN ('resolved','closed') THEN now() ELSE NULL END,
         updated_at = now()
   WHERE id = _id;
END; $function$;

CREATE OR REPLACE FUNCTION public.form_submission_mark_paid(_submission_id uuid, _amount_cents bigint, _paid_on date, _reference text, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  c_domain constant text := 'notify.prtcas.com.au';
  v_uid uuid := auth.uid();
  s public.form_submissions;
  v_ref text := btrim(coalesce(_reference, ''));
  v_note text := nullif(btrim(coalesce(_note, '')), '');
  v_email text; v_email_status text := 'no_email'; v_in_app boolean := false;
  v_pay uuid; v_label text; v_amount text; v_user uuid; v_tenant_name text; v_msg text;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor()
     or not (public.has_role(v_uid,'company_admin'::app_role) or public.has_role(v_uid,'platform_admin'::app_role)) then
    raise exception 'finance_only' using errcode = '42501',
      hint = 'Only a company admin (finance) can record a payment.';
  end if;
  select * into s from public.form_submissions where id = _submission_id for update;
  if s.id is null then raise exception 'not found' using errcode = '42501'; end if;
  if not public.has_role(v_uid,'platform_admin'::app_role) and s.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not found' using errcode = '42501';
  end if;
  if s.form_type::text not in ('reimbursement','provider_invoice') then raise exception 'not_payable' using errcode = '22023'; end if;
  if s.status = 'paid' then raise exception 'already_paid' using errcode = '22023'; end if;
  if s.status <> 'queued_for_payment' then
    raise exception 'not_queued' using errcode = '22023', hint = 'Approve and queue it for payment first.';
  end if;
  if _amount_cents is null or _amount_cents <= 0 or _amount_cents > 100000000 then
    raise exception 'invalid_amount' using errcode = '22023';
  end if;
  if _paid_on is null or _paid_on > (now() at time zone 'Australia/Sydney')::date then
    raise exception 'invalid_paid_on' using errcode = '22023', hint = 'The payment date can''t be in the future.';
  end if;
  if _paid_on < (s.submitted_at at time zone 'Australia/Sydney')::date then
    raise exception 'paid_before_submitted' using errcode = '22023';
  end if;
  if length(v_ref) < 1 or length(v_ref) > 120 then raise exception 'reference_required' using errcode = '22023'; end if;
  if v_note is not null and length(v_note) > 1000 then raise exception 'note_too_long' using errcode = '22023'; end if;

  insert into public.submission_payments (tenant_id, submission_id, amount_cents, paid_on, reference, note, paid_by)
  values (s.tenant_id, s.id, _amount_cents, _paid_on, v_ref, v_note, v_uid)
  returning id into v_pay;
  update public.form_submissions set status = 'paid', updated_at = now() where id = s.id;
  if s.form_type = 'reimbursement' then
    update public.reimbursements set status = 'paid', updated_at = now() where submission_id = s.id;
  end if;

  v_label := case when s.form_type = 'provider_invoice' then 'invoice' else 'reimbursement claim' end;
  v_amount := '$' || to_char(_amount_cents / 100.0, 'FM999,999,990.00');
  select name into v_tenant_name from public.tenants where id = s.tenant_id;
  v_msg := 'Your ' || v_label
        || coalesce(' ' || nullif(s.payload->>'invoice_number', ''), coalesce(' ' || nullif(s.payload->>'receipt_number', ''), ''))
        || ' was paid: ' || v_amount || ' on ' || to_char(_paid_on, 'DD Mon YYYY') || ', reference ' || v_ref || '.';

  -- Submitter: email (public forms) …
  v_email := lower(btrim(coalesce(s.submitted_by_email, '')));
  if v_email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    begin
      perform public.enqueue_email('transactional_emails', jsonb_build_object(
        'message_id', 'submission-paid-' || s.id,
        'to', v_email,
        'from', coalesce(v_tenant_name, 'ProtectorCare') || ' <noreply@' || c_domain || '>',
        'sender_domain', c_domain,
        'subject', 'Payment made: your ' || v_label,
        'html', '<p>Hello,</p><p>' || public._html_escape(v_msg) || '</p><p>Please allow a few business days for the funds to clear.</p>',
        'text', 'Hello, ' || v_msg || ' Please allow a few business days for the funds to clear.',
        'purpose', 'transactional',
        'label', 'submission_paid',
        'tenant_id', s.tenant_id,
        'queued_at', now()));
      v_email_status := 'queued';
    exception when others then
      v_email_status := 'failed';
    end;
  end if;
  -- … and in-app when the submission belongs to a participant with a login.
  if s.participant_id is not null then
    select c.user_id into v_user from public.clients c where c.id = s.participant_id and c.tenant_id = s.tenant_id;
    if v_user is not null then
      perform public._notify_user(s.tenant_id, v_user, 'Payment made', v_msg, 'info', null);
      v_in_app := true;
    end if;
  end if;
  update public.submission_payments set notify_email = v_email_status, notify_in_app = v_in_app where id = v_pay;

  insert into public.submission_events (tenant_id, submission_id, event_type, actor, detail)
  values (s.tenant_id, s.id, 'paid', v_uid::text,
          jsonb_build_object('payment_id', v_pay, 'amount_cents', _amount_cents, 'paid_on', _paid_on, 'reference', v_ref,
                             'notify_email', v_email_status, 'notify_in_app', v_in_app));
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (s.tenant_id, v_uid, 'submission_marked_paid', 'form_submission', s.id,
          jsonb_build_object('status', s.status),
          jsonb_build_object('status', 'paid', 'payment_id', v_pay, 'amount_cents', _amount_cents, 'paid_on', _paid_on,
                             'reference', v_ref, 'form_type', s.form_type));

  return jsonb_build_object('ok', true, 'payment_id', v_pay, 'notify_email', v_email_status, 'notify_in_app', v_in_app,
                            'email_to', case when v_email_status = 'queued' then v_email end);
end $function$;

CREATE OR REPLACE FUNCTION public.form_submission_transition(_submission_id uuid, _new_status text, _note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid       uuid := auth.uid();
  v_tenant    uuid;
  v_form_type public.form_type;
  v_status    text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'forbidden'; end if;
  if not (public.has_role(v_uid,'manager'::app_role)
       or public.has_role(v_uid,'company_admin'::app_role)
       or public.has_role(v_uid,'platform_admin'::app_role)) then
    raise exception 'forbidden';
  end if;
  if _new_status not in ('received','in_review','approved','queued_for_payment','rejected','closed') then
    if _new_status = 'paid' then
      raise exception 'use_mark_paid' using hint = 'Record the payment (amount, date, reference) to mark it paid.';
    end if;
    raise exception 'invalid status';
  end if;

  select tenant_id, form_type, status into v_tenant, v_form_type, v_status
    from public.form_submissions where id = _submission_id for update;
  if v_tenant is null then raise exception 'not found'; end if;
  if not public.has_role(v_uid,'platform_admin'::app_role)
     and v_tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'forbidden';
  end if;
  if v_status = 'paid' then raise exception 'already_paid'; end if;
  if _new_status = 'queued_for_payment' and v_form_type::text not in ('reimbursement','provider_invoice') then
    raise exception 'not_payable';
  end if;

  update public.form_submissions set status = _new_status, updated_at = now() where id = _submission_id;
  if v_form_type = 'reimbursement' then
    update public.reimbursements set status = _new_status, updated_at = now() where submission_id = _submission_id;
  end if;
  insert into public.submission_events (tenant_id, submission_id, event_type, actor, detail)
  values (v_tenant, _submission_id, 'status_changed', v_uid::text, jsonb_build_object('from', v_status, 'to', _new_status, 'note', _note));
end $function$;

CREATE OR REPLACE FUNCTION public.get_participant_plan_statement(_participant_id uuid, _from date DEFAULT NULL::date, _to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_from date := coalesce(_from, date_trunc('year', current_date)::date);
  v_to   date := coalesce(_to, current_date);
  v_client record;
  v_result jsonb;
begin
  select c.id, c.name, c.ndis_number_mask, c.plan_management_type, c.tenant_id
    into v_client
  from public.clients c
  where c.id = _participant_id and c.deleted_at is null;
  if not found then raise exception 'Participant not found'; end if;

  if not (
    exists (
      select 1 from public.business_entity_members m
      join public.participant_engagements pe
        on pe.entity_id = m.entity_id and pe.status = 'active'
      where m.user_id = auth.uid() and m.active
        and pe.participant_id = _participant_id
    )
    or (
      public.get_user_tenant_id(auth.uid()) is not distinct from v_client.tenant_id
      and (public.has_role(auth.uid(),'manager'::app_role)
           or public.has_role(auth.uid(),'company_admin'::app_role)
           or public.has_role(auth.uid(),'platform_admin'::app_role)
           or public.has_role(auth.uid(),'auditor'::app_role))
    )
    or exists (select 1 from public.clients c2 where c2.id = _participant_id and c2.user_id = auth.uid())
  ) then
    raise exception 'Not authorised to view this participant''s statement' using errcode = '42501';
  end if;

  with
  txns as (
    select i.id,
           i.invoice_number,
           i.issued_date,
           i.total,
           i.status::text as status,
           coalesce(pi.provider_name, prov.entity_name, i.reference, 'Provider') as provider_name,
           (select max(p.paid_at) from public.payments p where p.invoice_id = i.id) as paid_at,
           bi.funding_bucket_id,
           fb.category_name as budget_category
    from public.invoices i
    left join public.pm_invoice_intake pi on pi.invoice_id = i.id
    left join public.pm_invoice_reviews r on r.invoice_id = i.id
    left join ndis.providers prov on prov.id = r.provider_id
    left join public.pm_payment_batch_items bi on bi.invoice_id = i.id and not bi.cancelled
    left join public.funding_buckets fb on fb.id = bi.funding_bucket_id
    where i.deleted_at is null
      and (i.tenant_id = v_client.tenant_id or i.source_type = 'pm_intake')
and i.issued_date between v_from and v_to
      -- Index-usable prefilter over the two ways an invoice reaches a participant, then the
      -- authoritative resolver so the statement uses the same precedence as the review queue.
      and (
        (i.source_type = 'participant_week' and i.status::text <> 'draft' and i.billing_client_id = _participant_id)
        or (i.source_type = 'client_shift' and exists (
select 1 from public.client_shifts cs
            where cs.id = i.source_id and cs.client_id = _participant_id))
        or exists (select 1 from public.pm_invoice_intake pi2
                   where pi2.invoice_id = i.id and pi2.participant_id = _participant_id)
      )
      and public.resolve_invoice_participant(i.id) = _participant_id
  ),
  cats as (
    select b.id, b.category_name, b.category_code,
           b.allocated_amount,
           coalesce(b.spent_amount, 0) as spent_amount,
           coalesce(b.committed_amount, 0) as committed_amount,
           b.effective_from, b.effective_until
    from public.funding_buckets b
    where b.client_id = _participant_id and coalesce(b.is_active, true)
  )
  select jsonb_build_object(
    'participant', jsonb_build_object(
      'id', v_client.id,
      'name', v_client.name,
      'ndis_number', v_client.ndis_number_mask,
      'plan_management_type', v_client.plan_management_type::text
    ),
    'period', jsonb_build_object('from', v_from, 'to', v_to),
    'generated_at', now(),
    'totals', jsonb_build_object(
      'allocated', (select coalesce(sum(allocated_amount), 0) from cats),
      'spent', (select coalesce(sum(spent_amount), 0) from cats),
      'committed', (select coalesce(sum(committed_amount), 0) from cats),
      'remaining', (select coalesce(sum(allocated_amount - spent_amount - committed_amount), 0) from cats),
      'invoiced_in_period', (select coalesce(sum(total), 0) from txns),
      'paid_in_period', (select coalesce(sum(total), 0) from txns where paid_at is not null)
    ),
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object(
        'category_name', category_name,
        'category_code', category_code,
        'allocated', allocated_amount,
        'spent', spent_amount,
        'committed', committed_amount,
        'remaining', allocated_amount - spent_amount - committed_amount,
        'effective_from', effective_from,
        'effective_until', effective_until
      ) order by category_name)
      from cats), '[]'::jsonb),
    'providers', coalesce((
      select jsonb_agg(x order by x->>'provider_name')
      from (
        select jsonb_build_object(
          'provider_name', provider_name,
          'invoice_count', count(*),
          'total', sum(total),
          'paid', sum(total) filter (where paid_at is not null)
        ) as x
        from txns group by provider_name
      ) s), '[]'::jsonb),
    'transactions', coalesce((
      select jsonb_agg(jsonb_build_object(
        'invoice_id', id,
        'invoice_number', invoice_number,
        'date', issued_date,
        'provider_name', provider_name,
        'budget_category', budget_category,
        'amount', total,
        'status', status,
        'paid_at', paid_at
      ) order by issued_date desc, invoice_number)
      from txns), '[]'::jsonb),
    -- Surfaced so the statement never quietly under-reports: an invoice with no category was paid
    -- but is not charged against any budget line, so category totals will not sum to the
    -- transaction total.
    'uncategorised_invoice_count', (select count(*) from txns where funding_bucket_id is null)
  ) into v_result;

  return v_result;
end; $function$;

CREATE OR REPLACE FUNCTION public.get_participant_submissions(_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_tenant uuid; v_result jsonb;
BEGIN
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _client_id;
  IF v_tenant IS NULL THEN RETURN '[]'::jsonb; END IF;
  -- Provider staff of the participant's tenant (or PRTCAS platform_admin) may view.
  IF NOT ( public.has_role(auth.uid(),'platform_admin'::app_role)
        OR ( public.get_user_tenant_id(auth.uid()) IS NOT DISTINCT FROM v_tenant
             AND ( public.has_role(auth.uid(),'manager'::app_role)
                OR public.has_role(auth.uid(),'company_admin'::app_role) ) ) ) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;

  SELECT COALESCE(jsonb_agg(x ORDER BY created_at DESC), '[]'::jsonb) INTO v_result FROM (
    SELECT r.created_at,
      jsonb_build_object('kind','reimbursement','id',r.id,'status',r.status,
        'amount_cents',r.claimable_amount_cents,'created_at',r.created_at,
        'doc_path',r.evidence_ref, 'doc_name',NULL,
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u WHERE u.bucket='intake-uploads' AND u.path=r.evidence_ref),
        'submitted_by',COALESCE(r.submitted_by_name,r.submitted_by_email)) AS x
    FROM public.reimbursements r WHERE r.participant_id = _client_id
    UNION ALL
    SELECT fs.created_at,
      jsonb_build_object('kind','plan_review','id',fs.id,'status',fs.status,
        'amount_cents',NULL,'created_at',fs.created_at,
        'doc_path',fs.payload->>'claim_file', 'doc_name',fs.payload->>'claim_file_name',
        'scan_status',(SELECT u.scan_status FROM public.upload_scans u WHERE u.bucket='intake-uploads' AND u.path=fs.payload->>'claim_file'),
        'submitted_by',fs.submitted_by_email) AS x
    FROM public.form_submissions fs WHERE fs.form_type='plan_review' AND fs.participant_id = _client_id
  ) sub;
  RETURN v_result;
END; $function$;

CREATE OR REPLACE FUNCTION public.get_qualification_document_path(_qualification_id uuid)
 RETURNS TABLE(document_url text, expires_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _doc text; _tenant uuid; _employee uuid;
BEGIN
  SELECT eq.document_url, e.tenant_id, eq.employee_id
    INTO _doc, _tenant, _employee
  FROM public.employee_qualifications eq
  JOIN public.employees e ON e.id = eq.employee_id
  WHERE eq.id = _qualification_id AND eq.deleted_at IS NULL
  LIMIT 1;

  IF _doc IS NULL THEN
    RAISE EXCEPTION 'Qualification or document not found';
  END IF;

  -- Authorisation: same tenant admin OR the worker themselves OR active auditor assignment
  IF NOT (
    (_tenant IS NOT DISTINCT FROM public.get_user_tenant_id(auth.uid())
      AND EXISTS (SELECT 1 FROM public.user_roles ur
                  WHERE ur.user_id = auth.uid()
                    AND ur.role IN ('company_admin','manager','platform_admin')))
    OR EXISTS (SELECT 1 FROM public.employees e
               WHERE e.id = _employee AND e.user_id = auth.uid())
    OR EXISTS (SELECT 1 FROM public.auditor_assignments aa
               WHERE aa.auditor_user_id = auth.uid()
                 AND aa.tenant_id = _tenant
                 AND aa.status = 'active')
  ) THEN
    RAISE EXCEPTION 'Not authorised to view this document';
  END IF;

  RETURN QUERY SELECT _doc, (now() + interval '15 minutes');
END;
$function$;

CREATE OR REPLACE FUNCTION public.grant_client_consent(_client_id uuid, _consent_type text, _scope text[] DEFAULT '{}'::text[], _share_with_kind text DEFAULT NULL::text, _share_with_entity_id uuid DEFAULT NULL::uuid, _share_with_name text DEFAULT NULL::text, _purpose text DEFAULT NULL::text, _expires_at timestamp with time zone DEFAULT NULL::timestamp with time zone, _source text DEFAULT 'portal'::text, _evidence_ref text DEFAULT NULL::text, _consent_text_version text DEFAULT NULL::text, _supersedes uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; v_id uuid;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then
    raise exception 'client not found' using errcode = '42704';
  end if;
  if v_tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden: client belongs to another organisation' using errcode = '42501';
  end if;

  insert into public.client_consents (
    tenant_id, client_id, consent_type, scope, share_with_kind, share_with_entity_id,
    share_with_name, purpose, granted_by, granted_at, expires_at, source, evidence_ref,
    consent_text_version, supersedes
  ) values (
    v_tenant, _client_id, _consent_type, coalesce(_scope, '{}'), _share_with_kind,
    _share_with_entity_id, _share_with_name, _purpose, auth.uid(), now(), _expires_at,
    coalesce(_source, 'portal'), _evidence_ref, _consent_text_version, _supersedes
  )
  returning id into v_id;

  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.group_rollup(_group_id uuid, _from date DEFAULT NULL::date, _to date DEFAULT NULL::date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid(); v_tenant uuid; v_owner uuid; v_is_owner boolean; v_member text;
  v_rows jsonb;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select owner_tenant_id into v_owner from public.tenant_groups where id=_group_id;
  if v_owner is null then raise exception 'group not found' using errcode='P0002'; end if;

  v_is_owner := (v_owner is not distinct from v_tenant);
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
end; $function$;

CREATE OR REPLACE FUNCTION public.helpdesk_update(_ticket_id uuid, _status text DEFAULT NULL::text, _priority text DEFAULT NULL::text, _assigned_to uuid DEFAULT NULL::uuid, _unassign boolean DEFAULT false, _category text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid := public._helpdesk_agent_tenant(); t public.helpdesk_tickets; n public.helpdesk_tickets; v_me text;
begin
  select * into t from public.helpdesk_tickets where id = _ticket_id and tenant_id = v_tenant for update;
  if t.id is null then raise exception 'ticket_not_found' using errcode = '42501'; end if;
  if t.status = 'closed' then raise exception 'ticket_closed' using errcode = '22023'; end if;
  if _status is not null and _status not in ('open','in_progress','waiting','resolved','closed') then raise exception 'invalid_status' using errcode = '22023'; end if;
  if _priority is not null and _priority not in ('low','medium','high','urgent') then raise exception 'invalid_priority' using errcode = '22023'; end if;
  if _category is not null and _category not in ('general','shift','pay','leave','technical','compliance','care','billing','access','other') then
    raise exception 'invalid_category' using errcode = '22023';
  end if;
  if _assigned_to is not null and not (
       public.get_user_tenant_id(_assigned_to) is not distinct from v_tenant and public.is_tenant_staff(_assigned_to)
       and not exists (select 1 from public.user_roles ur where ur.user_id = _assigned_to and ur.role = 'auditor')) then
    raise exception 'invalid_assignee' using errcode = '22023', hint = 'Only managers and admins of this organisation can be assigned.';
  end if;

  update public.helpdesk_tickets
     set status = coalesce(_status, status),
         priority = coalesce(_priority, priority),
         category = coalesce(_category, category),
         assigned_to = case when coalesce(_unassign, false) then null else coalesce(_assigned_to, assigned_to) end,
         resolved_at = case when coalesce(_status, status) = 'resolved' then coalesce(resolved_at, now())
                            when coalesce(_status, status) in ('open','in_progress','waiting') then null else resolved_at end,
         closed_at = case when coalesce(_status, status) = 'closed' then now() else closed_at end,
         last_activity_at = now(), updated_at = now()
   where id = t.id
  returning * into n;

  select p.full_name into v_me from public.profiles p where p.id = auth.uid();
  if n.status is distinct from t.status then
    insert into public.helpdesk_ticket_messages (tenant_id, ticket_id, author_id, author_kind, author_name, body, is_internal)
    values (v_tenant, t.id, auth.uid(), 'system', v_me,
            'Status changed from ' || replace(t.status, '_', ' ') || ' to ' || replace(n.status, '_', ' ') || '.', true);
    if n.status in ('resolved','closed') and n.requester_user_id is not null and n.requester_user_id <> auth.uid()
       and public._helpdesk_requester_access_ok(n) then  -- defined in 20260930050300
      perform public._notify_user(v_tenant, n.requester_user_id,
        'Your request ' || public._helpdesk_ref(n.ticket_no) || ' is ' || n.status,
        n.subject || case when n.status = 'resolved' then ' — reply if it isn’t sorted.' else '.' end,
        'success', public._helpdesk_requester_link(n.requester_kind));
    end if;
  end if;
  if n.assigned_to is distinct from t.assigned_to then
    insert into public.helpdesk_ticket_messages (tenant_id, ticket_id, author_id, author_kind, author_name, body, is_internal)
    values (v_tenant, t.id, auth.uid(), 'system', v_me,
            case when n.assigned_to is null then 'Unassigned.'
                 else 'Assigned to ' || coalesce((select full_name from public.profiles where id = n.assigned_to), 'a team member') || '.' end, true);
    if n.assigned_to is not null and n.assigned_to <> auth.uid() then
      perform public._notify_user(v_tenant, n.assigned_to, 'Helpdesk request assigned to you',
        public._helpdesk_ref(n.ticket_no) || ' — ' || n.subject, 'info', '/helpdesk?ticket=' || n.id::text);
    end if;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_tenant, auth.uid(), 'helpdesk_ticket_updated', 'helpdesk_tickets', t.id,
          jsonb_build_object('status', t.status, 'priority', t.priority, 'assigned_to', t.assigned_to, 'category', t.category),
          jsonb_build_object('status', n.status, 'priority', n.priority, 'assigned_to', n.assigned_to, 'category', n.category));
  return public._helpdesk_ticket_json(n, true);
end;
$function$;

CREATE OR REPLACE FUNCTION public.invite_tenant_to_group(_group_id uuid, _tenant_slug text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_target uuid; v_owner uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode='42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  select owner_tenant_id into v_owner from public.tenant_groups where id=_group_id;
  if v_owner is null then raise exception 'group not found' using errcode='P0002'; end if;
  if v_owner is distinct from v_tenant or not public.has_role(v_uid,'company_admin'::public.app_role) then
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
end; $function$;

CREATE OR REPLACE FUNCTION public.list_participant_subcontractors(_participant_id uuid DEFAULT NULL::uuid)
 RETURNS TABLE(entity_id uuid, source text, name text, kind text, since timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'ndis', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_pid uuid; v_client public.clients;
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;

  IF _participant_id IS NULL THEN
    SELECT id INTO v_pid FROM public.clients WHERE user_id = v_uid AND deleted_at IS NULL LIMIT 1;
  ELSE
    SELECT * INTO v_client FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
    IF v_client.id IS NULL THEN RETURN; END IF;
    IF NOT (v_client.user_id IS NOT DISTINCT FROM v_uid
            OR (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_client.tenant_id
                AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)))) THEN
      RETURN;
    END IF;
    v_pid := _participant_id;
  END IF;
  IF v_pid IS NULL THEN RETURN; END IF;

  RETURN QUERY
  SELECT b.id, 'engagement'::text, COALESCE(b.trading_name, b.legal_name), pe.service_kind::text, pe.chosen_at
  FROM public.participant_engagements pe
  JOIN public.business_entities b ON b.id = pe.entity_id
  WHERE pe.participant_id = v_pid AND pe.status = 'active'
  UNION ALL
  SELECT b.id, 'allocation'::text, COALESCE(b.trading_name, b.legal_name, p.entity_name), 'provider'::text, a.allocated_at
  FROM ndis.provider_allocations a
  JOIN ndis.providers p ON p.id = a.provider_id
  LEFT JOIN public.business_entities b ON b.provider_id = a.provider_id
  WHERE a.participant_id = v_pid AND a.status = 'active';
END; $function$;

CREATE OR REPLACE FUNCTION public.list_restricted_held_invoices(_restriction_id uuid)
 RETURNS TABLE(intake_id uuid, invoice_number text, invoice_date date, participant_name text, total numeric, status text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); r public.payment_restrictions;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into r from public.payment_restrictions pr where pr.id = _restriction_id;
  if r.id is null or r.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if r.payee_abn is null or r.status = 'cleared' then return; end if;
  return query
  select i.id, i.invoice_number::text, i.invoice_date::date, c.name::text, i.total::numeric, i.status::text
    from public.pm_invoice_intake i
    left join public.clients c on c.id = i.participant_id
   where i.tenant_id = r.tenant_id
     and regexp_replace(coalesce(i.provider_abn, ''), '\D', '', 'g') = r.payee_abn
     and i.status <> 'rejected'
     and not exists (select 1 from public.pm_payment_batch_items b
                      where b.invoice_id = i.invoice_id and not coalesce(b.cancelled, false))
   order by i.invoice_date nulls last, i.created_at;
end; $function$;

CREATE OR REPLACE FUNCTION public.provider_respond_audit_note(_note_id uuid, _response text, _response_status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_tenant uuid; v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _response_status NOT IN ('actioned','reflected','disputed') THEN RAISE EXCEPTION 'invalid response status'; END IF;
  IF COALESCE(btrim(_response),'') = '' THEN RAISE EXCEPTION 'response text required'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.audit_notes WHERE id = _note_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'note not found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_tenant
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role)
        OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  UPDATE public.audit_notes
     SET provider_response = _response, provider_response_status = _response_status,
         provider_response_by = v_uid, provider_response_at = now(),
         auditor_reviewed_at = NULL,      -- a fresh response reopens it for the auditor to review
         updated_at = now()
   WHERE id = _note_id;
END; $function$;

CREATE OR REPLACE FUNCTION public.provision_sah_quarter_budget(_client_id uuid, _classification integer, _quarter_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_plan uuid;
  v_qbudget numeric;
  v_cmpct numeric;
  v_care numeric;
  v_service numeric;
  v_qend date;
  v_existing int;
BEGIN
  IF v_uid IS NULL OR NOT public.is_tenant_staff(v_uid) THEN RAISE EXCEPTION 'not authorised'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _client_id;
  IF v_tenant IS NULL OR v_tenant IS DISTINCT FROM public.get_user_tenant_id(v_uid) THEN RAISE EXCEPTION 'client not in your organisation'; END IF;

  SELECT quarterly_budget, COALESCE(care_management_pct, 10) INTO v_qbudget, v_cmpct
    FROM public.sah_classification_budgets
   WHERE classification = _classification AND effective_from <= _quarter_start
   ORDER BY effective_from DESC LIMIT 1;
  IF v_qbudget IS NULL THEN
    RAISE EXCEPTION 'No Support at Home budget loaded for classification % effective % — load sah_classification_budgets from health.gov.au first', _classification, _quarter_start;
  END IF;

  v_qend := (_quarter_start + INTERVAL '3 months' - INTERVAL '1 day')::date;
  v_care := round(v_qbudget * v_cmpct / 100.0, 2);
  v_service := round(v_qbudget - v_care, 2);

  SELECT id INTO v_plan FROM public.care_plans
   WHERE client_id = _client_id AND segment = 'aged_care' AND status = 'active'
   ORDER BY created_at DESC LIMIT 1;

  SELECT count(*) INTO v_existing FROM public.funding_buckets
   WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _quarter_start;
  IF v_existing > 0 THEN
    RETURN jsonb_build_object('already_provisioned', true, 'quarter_start', _quarter_start);
  END IF;

  -- Retire the prior quarter's SaH buckets so the active buckets are this quarter's.
  UPDATE public.funding_buckets SET is_active = false, updated_at = now()
   WHERE client_id = _client_id AND category_code IN ('sah_service','sah_care_management') AND is_active = true;

  INSERT INTO public.funding_buckets
    (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  VALUES
    (v_tenant, _client_id, v_plan, 'aged_care', 'Support at Home — Services', 'sah_service', v_service, 0, 0, _quarter_start, v_qend, true),
    (v_tenant, _client_id, v_plan, 'aged_care', 'Care Management', 'sah_care_management', v_care, 0, 0, _quarter_start, v_qend, true);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'sah_quarter_provisioned', 'clients', _client_id,
          jsonb_build_object('classification', _classification, 'quarter_start', _quarter_start, 'quarter_end', v_qend,
                             'quarterly_budget', v_qbudget, 'care_management', v_care, 'service_budget', v_service));

  RETURN jsonb_build_object('quarter_start', _quarter_start, 'quarter_end', v_qend, 'classification', _classification,
                            'quarterly_budget', v_qbudget, 'care_management', v_care, 'service_budget', v_service);
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_contractor_fault(_tenant uuid, _provider uuid, _type text, _detail text DEFAULT NULL::text, _shift uuid DEFAULT NULL::uuid, _employee uuid DEFAULT NULL::uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _tenant IS DISTINCT FROM public.get_user_tenant_id(v_uid) AND NOT public.has_role(v_uid,'platform_admin'::app_role) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  SELECT id INTO v_id FROM public.contractor_compliance_faults
   WHERE provider_id = _provider AND fault_type = _type AND resolved_at IS NULL
     AND (_shift IS NULL OR shift_id IS NOT DISTINCT FROM _shift) LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO public.contractor_compliance_faults (tenant_id, provider_id, fault_type, detail, shift_id, employee_id)
  VALUES (_tenant, _provider, _type, _detail, _shift, _employee) RETURNING id INTO v_id;
  RETURN v_id;
END; $function$;

CREATE OR REPLACE FUNCTION public.record_onboarding_review(_entity_id uuid, _decision text, _notes text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_type text; v_pid uuid; v_name text; v_abn text; v_own uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if _decision not in ('approve','request_changes','reject') then raise exception 'invalid decision'; end if;
  select tenant_id, entity_type, provider_id, legal_name, abn, own_tenant_id into v_tenant, v_type, v_pid, v_name, v_abn, v_own
    from public.business_entities where id = _entity_id;
  if v_tenant is null then raise exception 'entity not found'; end if;
  if not (public.get_user_tenant_id(v_uid) is not distinct from v_tenant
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

CREATE OR REPLACE FUNCTION public.record_participant_provider_choice(_recommendation_id uuid, _provider_id uuid, _method text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rec public.sc_recommendations;
  v_is_participant boolean;
  v_is_coordinator boolean;
  v_offered boolean;
  v_affiliated boolean;
  v_method text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO v_rec FROM public.sc_recommendations WHERE id = _recommendation_id;
  IF v_rec.id IS NULL THEN RAISE EXCEPTION 'recommendation not found'; END IF;

  v_is_participant := EXISTS (
    SELECT 1 FROM public.clients c
    WHERE c.id = v_rec.participant_id AND c.user_id = v_uid AND c.deleted_at IS NULL);

  -- The coordinating entity (active SC engagement) or tenant staff may record a reported choice.
  v_is_coordinator := EXISTS (
    SELECT 1 FROM public.business_entity_members m
    JOIN public.participant_engagements pe ON pe.entity_id = m.entity_id
    WHERE m.user_id = v_uid AND m.active
      AND pe.participant_id = v_rec.participant_id AND pe.service_kind = 'sc' AND pe.status = 'active'
  ) OR (
    public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_rec.tenant_id
    AND (public.has_role(v_uid,'manager'::app_role)
      OR public.has_role(v_uid,'company_admin'::app_role)
      OR public.has_role(v_uid,'platform_admin'::app_role))
  );

  IF NOT (v_is_participant OR v_is_coordinator) THEN
    RAISE EXCEPTION 'not authorised for this recommendation' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- The choice must be one of the options that were actually offered.
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rec.options) o
    WHERE (o->>'provider_id')::uuid = _provider_id
  ) INTO v_offered;
  IF NOT v_offered THEN
    RAISE EXCEPTION 'that provider was not one of the options offered to the participant';
  END IF;

  -- Choices are recorded once. Changing one is a new recommendation, not an edit — otherwise the
  -- audit trail can be rewritten after the fact.
  IF v_rec.participant_selected_provider_id IS NOT NULL THEN
    RAISE EXCEPTION 'a choice is already recorded for this recommendation';
  END IF;

  v_method := CASE
    WHEN v_is_participant THEN 'participant_portal'
    WHEN _method IS NOT NULL AND btrim(_method) <> '' THEN btrim(_method)
    ELSE 'recorded_by_coordinator'
  END;

  UPDATE public.sc_recommendations
  SET participant_selected_provider_id = _provider_id,
      participant_selected_at = now(),
      participant_selection_method = v_method
  WHERE id = _recommendation_id;

  v_affiliated := public.is_provider_affiliated(_provider_id);
  IF v_affiliated THEN
    INSERT INTO public.conflict_disclosures (
      tenant_id, participant_id, disclosure_type, provider_id, context_ref,
      disclosure_text, shown_at, acknowledged_at, acknowledged_via, created_by)
    VALUES (
      v_rec.tenant_id, v_rec.participant_id, 'affiliated_provider_selected', _provider_id,
      _recommendation_id,
      'The participant was shown that this provider is related to Protector & Care and selected it from '
        || COALESCE(jsonb_array_length(v_rec.options), 0) || ' options offered.',
      COALESCE(v_rec.disclosure_shown_at, now()), now(), v_method, v_uid);
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_rec.tenant_id, v_uid, 'participant_provider_choice', 'sc_recommendations',
          jsonb_build_object('recommendation_id', _recommendation_id, 'provider_id', _provider_id,
                             'method', v_method, 'affiliated', v_affiliated));
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_pm_invoice_decision(_invoice_id uuid, _decision text, _reasoning text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rev public.pm_invoice_reviews; v_is_member boolean; v_is_staff boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _decision NOT IN ('approved','rejected','queried','pending') THEN RAISE EXCEPTION 'invalid decision'; END IF;
  PERFORM public.ensure_pm_invoice_review(_invoice_id);
  SELECT * INTO v_rev FROM public.pm_invoice_reviews WHERE invoice_id = _invoice_id;
  IF v_rev.id IS NULL THEN RAISE EXCEPTION 'no PM review for this invoice'; END IF;

  v_is_member := EXISTS (SELECT 1 FROM public.business_entity_members m
                         WHERE m.entity_id = v_rev.entity_id AND m.user_id = v_uid AND m.active AND m.role IN ('owner','admin'))
    AND EXISTS (SELECT 1 FROM public.participant_engagements pe
                WHERE pe.entity_id = v_rev.entity_id AND pe.participant_id = v_rev.participant_id
                  AND pe.status = 'active');
  v_is_staff := (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_rev.tenant_id
    AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)));
  IF NOT (v_is_member OR v_is_staff) THEN RAISE EXCEPTION 'not authorised for this invoice'; END IF;

  IF _decision = 'approved' AND v_rev.provider_affiliated AND COALESCE(length(btrim(_reasoning)), 0) < 20 THEN
    RAISE EXCEPTION 'approving an affiliated provider invoice requires a written disclosure (min 20 chars)';
  END IF;

  UPDATE public.pm_invoice_reviews
  SET decision = _decision, reasoning = _reasoning, reviewer_id = v_uid, decided_at = now()
  WHERE id = v_rev.id;
END; $function$;

CREATE OR REPLACE FUNCTION public.record_sc_audit_finding(_recommendation_id uuid, _finding text, _note text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_rec public.sc_recommendations;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _finding NOT IN ('compliant','minor_issue','breach','not_assessable') THEN
    RAISE EXCEPTION 'finding must be compliant, minor_issue, breach or not_assessable';
  END IF;
  SELECT * INTO v_rec FROM public.sc_recommendations WHERE id = _recommendation_id;
  IF v_rec.id IS NULL THEN RAISE EXCEPTION 'recommendation not found'; END IF;

  -- An auditor reviews via their own audit_notes workflow and is read-only over operational data;
  -- letting a definer RPC write on their behalf would quietly undo that.
  IF public.current_user_is_auditor() THEN
    RAISE EXCEPTION 'auditors record findings through the audit notes workflow, not here'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT (
    public.has_role(v_uid,'platform_admin'::app_role)
    OR (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_rec.tenant_id
        AND (public.has_role(v_uid,'company_admin'::app_role)
          OR public.has_role(v_uid,'manager'::app_role)))
  ) THEN
    RAISE EXCEPTION 'not authorised for this recommendation' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- A breach must be explained; "breach" with no reasoning is unusable in an audit.
  IF _finding IN ('breach','minor_issue')
     AND COALESCE(length(btrim(_note)),0) < 15 THEN
    RAISE EXCEPTION 'a % finding needs a note explaining what was wrong', _finding;
  END IF;

  UPDATE public.sc_recommendations
  SET audit_finding = _finding,
      audit_note = NULLIF(btrim(COALESCE(_note,'')), ''),
      audit_reviewed_at = now(),
      audit_reviewed_by = v_uid,
      sampled_for_audit = true
  WHERE id = _recommendation_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_rec.tenant_id, v_uid, 'sc_audit_finding_recorded', 'sc_recommendations',
          jsonb_build_object('recommendation_id', _recommendation_id, 'finding', _finding));
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_sc_reasoning_feedback(_recommendation_id uuid, _action text, _notes text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_coordinator uuid; v_entity uuid; v_ok boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _action NOT IN ('approved','rejected','auto_approved','corrected') THEN RAISE EXCEPTION 'invalid action'; END IF;
  SELECT tenant_id, coordinator_id, entity_id INTO v_tenant, v_coordinator, v_entity
  FROM public.sc_recommendations WHERE id = _recommendation_id;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'recommendation not found'; END IF;

  v_ok := (v_uid = v_coordinator)
    OR (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM v_tenant
        AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)))
    OR EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = v_entity AND m.user_id = v_uid AND m.active);
  IF NOT v_ok THEN RAISE EXCEPTION 'not authorised'; END IF;

  INSERT INTO public.ai_extraction_feedback (tenant_id, flow, action, notes, care_plan_id, created_by)
  VALUES (v_tenant, 'sc_reasoning_quality', _action, _notes, _recommendation_id, v_uid);
END; $function$;

CREATE OR REPLACE FUNCTION public.record_screening_verification(_employee uuid, _state text, _check_number text DEFAULT NULL::text, _application_number text DEFAULT NULL::text, _expiry date DEFAULT NULL::date, _outcome text DEFAULT NULL::text, _risk_assessed_role text DEFAULT NULL::text, _notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_id uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'only tenant staff may record a screening verification' using errcode = '42501';
  end if;
  select e.tenant_id into v_tenant from public.employees e where e.id = _employee;
  if v_tenant is null or v_tenant is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'worker not found in your organisation' using errcode = '42501';
  end if;
  if _state not in ('cleared', 'in_process_s14', 'interim_bar', 'suspended', 'excluded', 'expired') then
    raise exception 'unknown screening state %', _state using errcode = '22023';
  end if;
  -- "Cleared" is a registry fact, not an opinion: it demands the check number
  -- and expiry from the Worker Screening Database as recorded evidence.
  if _state = 'cleared' and (coalesce(btrim(_check_number), '') = '' or _expiry is null) then
    raise exception 'a CLEARED verification requires the NDISWSD check number and its expiry date'
      using errcode = '22023';
  end if;

  perform set_config('app.screening_verification', 'on', true);

  insert into public.screening_records
    (tenant_id, employee_id, state, check_number, application_number, outcome,
     risk_assessed_role, expiry_date, verified_at, verified_by, source, notes)
  values
    (v_tenant, _employee, _state, nullif(btrim(_check_number), ''), nullif(btrim(_application_number), ''),
     _outcome, _risk_assessed_role, _expiry, now(), v_uid, 'ndiswsd_portal', _notes)
  on conflict (tenant_id, employee_id) do update
     set state = excluded.state,
         check_number = coalesce(excluded.check_number, public.screening_records.check_number),
         application_number = coalesce(excluded.application_number, public.screening_records.application_number),
         outcome = excluded.outcome,
         risk_assessed_role = coalesce(excluded.risk_assessed_role, public.screening_records.risk_assessed_role),
         expiry_date = excluded.expiry_date,
         verified_at = now(),
         verified_by = excluded.verified_by,
         source = excluded.source,
         notes = excluded.notes,
         updated_at = now()
  returning id into v_id;

  perform set_config('app.screening_verification', 'off', true);

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'screening_verification_recorded', 'screening_records', v_id,
          jsonb_build_object('employee_id', _employee, 'state', _state,
                             'check_number', _check_number, 'expiry', _expiry));
  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.release_quarantined_upload(_bucket text, _path text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_row public.upload_scans;
  v_submission uuid;
  v_tenant uuid;        -- the tenant the file belongs to (NULL when it cannot be attributed)
  v_audit_tenant uuid;  -- the tenant the release is recorded against
begin
  select * into v_row from public.upload_scans where bucket = _bucket and path = _path;
  if v_row.path is null then raise exception 'not found'; end if;
  v_submission := public._upload_scan_submission(_bucket, _path, v_row.submission_id);
  v_tenant := public._upload_scan_tenant(_bucket, _path, v_row.tenant_id, v_row.submission_id);
  if not (public.has_role(v_uid, 'platform_admin'::app_role)
          or (v_tenant is not null
              and v_tenant is not distinct from public.get_user_tenant_id(v_uid)
              and public.has_role(v_uid, 'company_admin'::app_role))) then
    raise exception 'forbidden';
  end if;
  if v_row.scan_status = 'infected' then
    raise exception 'cannot release an infected file';
  end if;
  -- An object nobody can attribute is released by a platform admin: record it against the platform.
  v_audit_tenant := coalesce(v_tenant, public._prtcas_tenant_id());
  if v_audit_tenant is null then
    raise exception 'cannot record this release: the file has no tenant and no platform tenant is configured';
  end if;

  update public.upload_scans
     set scan_status   = 'clean',
         scan_engine   = 'manual_release:' || coalesce(v_uid::text, 'unknown'),
         scan_detail   = 'released after manual review',
         scanned_at    = now(),
         tenant_id     = coalesce(tenant_id, v_tenant),
         submission_id = coalesce(submission_id, v_submission)
   where bucket = _bucket and path = _path;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_audit_tenant, v_uid, 'upload_quarantine_manual_release', 'upload_scans', coalesce(v_row.submission_id, v_submission),
          jsonb_build_object('bucket', _bucket, 'path', _path, 'prev_status', v_row.scan_status,
                             'attributed_tenant', v_tenant));
end;
$function$;

CREATE OR REPLACE FUNCTION public.request_payment_release(_id uuid, _note text DEFAULT NULL::text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); r public.payment_restrictions; v_new text;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into r from public.payment_restrictions pr where pr.id = _id for update;
  if r.id is null or r.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if r.status <> 'restricted' then raise exception 'not_restricted'; end if;
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if public._dual_factor_on() then
    update public.payment_restrictions pr
       set status = 'release_requested', release_requested_by = v_uid, release_requested_at = now(),
           release_note = nullif(btrim(coalesce(_note, '')), ''), updated_at = now()
     where pr.id = r.id;
    v_new := 'release_requested';
  else
    update public.payment_restrictions pr
       set status = 'cleared', release_requested_by = v_uid, release_requested_at = now(),
           release_note = nullif(btrim(coalesce(_note, '')), ''), cleared_by = v_uid, cleared_at = now(), updated_at = now()
     where pr.id = r.id;
    v_new := 'cleared';
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, case v_new when 'cleared' then 'payment_restriction_cleared' else 'payment_release_requested' end,
          'payment_restrictions', r.id, jsonb_build_object('payee', r.payee_name, 'note', _note, 'dual_factor', public._dual_factor_on()));
  return v_new;
end; $function$;

CREATE OR REPLACE FUNCTION public.request_service_change(_client_id uuid, _request_type text, _requested_value text, _rationale text DEFAULT NULL::text, _estimated_cost numeric DEFAULT NULL::numeric, _category_code text DEFAULT NULL::text, _support_category text DEFAULT NULL::text, _current_value text DEFAULT NULL::text, _urgency text DEFAULT 'routine'::text, _requester_relationship text DEFAULT 'staff'::text, _care_plan_id uuid DEFAULT NULL::uuid, _estimated_period text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; v_id uuid; v_instance uuid; v_name text;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then raise exception 'client not found' using errcode='42704'; end if;
  if v_tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if coalesce(btrim(_requested_value), '') = '' then
    raise exception 'say what is being asked for' using errcode='22023';
  end if;

  insert into public.service_change_requests (
    tenant_id, client_id, care_plan_id, request_type, support_category, category_code,
    current_value, requested_value, estimated_cost, estimated_period, rationale, urgency,
    requested_by, requester_relationship, status)
  values (
    v_tenant, _client_id, _care_plan_id, _request_type, _support_category, _category_code,
    _current_value, btrim(_requested_value), _estimated_cost, _estimated_period, _rationale,
    coalesce(_urgency,'routine'), auth.uid(), coalesce(_requester_relationship,'staff'), 'submitted')
  returning id into v_id;

  -- Route it through the approval engine, amount-gated on the estimate. If the tenant has not
  -- defined a workflow for this entity type, start_approval_workflow returns null and the request
  -- simply waits for a manual decision — the engine is additive, never a prerequisite.
  select name into v_name from public.clients where id = _client_id;
  begin
    v_instance := public.start_approval_workflow(
      'service_change_request', v_id,
      format('%s — %s', coalesce(v_name,'participant'), replace(_request_type,'_',' ')),
      coalesce(_estimated_cost, 0));
    if v_instance is not null then
      update public.service_change_requests
         set approval_instance_id = v_instance, status = 'under_review' where id = v_id;
    end if;
  exception when others then
    -- A missing or misconfigured workflow must not lose the request.
    raise warning 'approval workflow did not start for change request %: %', v_id, sqlerrm;
  end;

  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.require_final_report(_notification_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); n public.regulatory_notifications; v_id uuid;
begin
  if v_uid is null or not (public.has_role(v_uid,'manager'::app_role)
        or public.has_role(v_uid,'company_admin'::app_role)
        or public.has_role(v_uid,'platform_admin'::app_role)) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  select * into n from public.regulatory_notifications where id = _notification_id;
  if n.id is null then raise exception 'notification not found'; end if;
  if not public.has_role(v_uid,'platform_admin'::app_role)
     and n.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if n.kind <> 'notify' or n.status <> 'submitted' then
    raise exception 'a final report follows a SUBMITTED notification';
  end if;

  select id into v_id from public.regulatory_notifications
   where incident_id = n.incident_id and kind = 'final';
  if v_id is not null then return v_id; end if;

  -- 60 business days (Rules; mirrors RATES.clocks.finalReportBusinessDays),
  -- from when the Commissioner's requirement is recorded.
  insert into public.regulatory_notifications
    (tenant_id, incident_id, client_id, regulator, scheme, program, priority,
     status, kind, due_at, notify_within, payload)
  values
    (n.tenant_id, n.incident_id, n.client_id, n.regulator, n.scheme, n.program, n.priority,
     'pending', 'final',
     public.add_business_days(now(), 60, public.tenant_jurisdiction(n.tenant_id)),
     '60 business_days',
     jsonb_build_object('source_notification', n.id, 'required_recorded_by', v_uid))
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (n.tenant_id, v_uid, 'final_report_required', 'regulatory_notifications', v_id,
          jsonb_build_object('incident_id', n.incident_id, 'source_notification', n.id));

  perform public._notify_tenant_managers(n.tenant_id,
    'Final incident report required',
    'The Commissioner requires a final report — due in 60 business days. Open the regulatory queue.',
    'warning', '/regulatory-notifications');
  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.review_leave(_leave_id uuid, _approve boolean, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.leave_requests; v_new text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.leave_requests WHERE id=_leave_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'leave_not_found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id AND public.is_tenant_staff(v_uid)) THEN
    RAISE EXCEPTION 'not_authorised'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'not_pending'; END IF;
  v_new := CASE WHEN _approve THEN 'approved' ELSE 'rejected' END;
  UPDATE public.leave_requests
     SET status = v_new::public.leave_status, reviewed_by = v_uid, updated_at = now()
   WHERE id = _leave_id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'leave_'||v_new, 'leave_request', _leave_id,
            jsonb_build_object('note',_note,'employee_id',r.employee_id,'type',r.type,'start',r.start_date,'end',r.end_date));
  RETURN jsonb_build_object('id',_leave_id,'status',v_new);
END; $function$;

CREATE OR REPLACE FUNCTION public.review_manual_timesheet(_entry_id uuid, _approve boolean, _client_id uuid DEFAULT NULL::uuid, _note text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare m public.timesheet_manual_entries; v_tz text; v_in timestamptz; v_att uuid; v_client uuid; v_uid uuid;
begin
  select * into m from public.timesheet_manual_entries where id = _entry_id for update;
  if m.id is null then raise exception 'entry not found'; end if;
  if m.tenant_id is distinct from public.get_user_tenant_id(auth.uid()) or not public.is_tenant_staff(auth.uid()) then raise exception 'not allowed'; end if;
  if m.status <> 'pending' then raise exception 'already reviewed'; end if;
  if m.employee_id = public.my_employee_id() then raise exception 'you cannot review your own entry'; end if;
  if not _approve then
    update public.timesheet_manual_entries set status = 'declined', reviewed_by = auth.uid(), reviewed_at = now(), review_note = nullif(btrim(_note), '') where id = m.id;
  else
    v_client := coalesce(m.client_id, _client_id);
    if v_client is null then raise exception 'choose the client this time was worked for'; end if;
    if not exists (select 1 from public.clients c where c.id = v_client and c.tenant_id = m.tenant_id) then raise exception 'client not found'; end if;
    v_tz := public.tenant_tz(m.tenant_id);
    v_in := (m.work_date + m.start_time) at time zone v_tz;
    -- The manager's approval covers any time beyond the roster.
    insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in, check_out, worked_hours, recorded_hours,
                                          overrun_approved_by, overrun_approved_at, notes)
    values (m.tenant_id, v_client, m.employee_id, m.shift_id, v_in, v_in + make_interval(secs => (m.hours * 3600)::int), m.hours, m.hours,
            auth.uid(), now(),
            'Manual timesheet entry approved' || coalesce(' — ' || nullif(btrim(_note), ''), ''))
    returning id into v_att;
    update public.timesheet_manual_entries set status = 'approved', client_id = v_client, attendance_id = v_att,
           reviewed_by = auth.uid(), reviewed_at = now(), review_note = nullif(btrim(_note), '') where id = m.id;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (m.tenant_id, auth.uid(), case when _approve then 'manual_timesheet_approved' else 'manual_timesheet_declined' end,
          'timesheet_manual_entry', m.id, jsonb_build_object('hours', m.hours, 'work_date', m.work_date, 'attendance_id', v_att));
  select user_id into v_uid from public.employees where id = m.employee_id;
  if v_uid is not null then
    perform public._notify_user(m.tenant_id, v_uid, case when _approve then 'Timesheet entry approved' else 'Timesheet entry declined' end,
      to_char(m.work_date, 'Dy DD Mon') || ' ' || to_char(m.start_time, 'HH24:MI') || '–' || to_char(m.end_time, 'HH24:MI')
        || coalesce(' — ' || nullif(btrim(_note), ''), ''), case when _approve then 'success' else 'warning' end, '/worker');
  end if;
  return v_att;
end; $function$;

CREATE OR REPLACE FUNCTION public.review_profile_change(p_id uuid, p_approve boolean, p_note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); r public.profile_change_requests; v_eff timestamptz; v_name text;
begin
  select * into r from public.profile_change_requests where id = p_id for update;
  if not found then raise exception 'change request not found'; end if;

  -- H3: reviewer must be tenant staff in the request's tenant, and not the requester.
  if not (public.is_tenant_staff(v_uid) and r.tenant_id is not distinct from public.get_user_tenant_id(v_uid)) then
    raise exception 'only tenant staff may review change requests';
  end if;
  if v_uid = r.requested_by then raise exception 'you cannot review your own change request'; end if;
  if r.status <> 'pending' then raise exception 'this request has already been reviewed (%).', r.status; end if;
  if r.field_section not in ('bank', 'super', 'emergency_contact') then
    raise exception 'unsupported change section: %', r.field_section;
  end if;

  if not p_approve then
    update public.profile_change_requests
       set status = 'rejected', reviewed_by = v_uid, reviewed_at = now(), review_notes = p_note
     where id = p_id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (r.tenant_id, v_uid, 'profile_change_rejected', 'profile_change_requests', r.id,
            jsonb_build_object('section', r.field_section, 'first_approved_by', r.first_approved_by));
    perform public._pcr_notify(r.tenant_id, r.requested_by, 'Change request declined',
      format('Your %s change was declined.%s', replace(r.field_section, '_', ' '),
             case when p_note is not null then ' Note: ' || p_note else '' end), 'warning');
    return jsonb_build_object('status', 'rejected');
  end if;

  -- Approve. Contact details apply now; bank/super queue for a 24h cooling-off.
  if r.field_section = 'emergency_contact' then
    perform public._pcr_apply(r);
    update public.profile_change_requests
       set status = 'applied', reviewed_by = v_uid, reviewed_at = now(), review_notes = p_note,
           effective_at = now(), applied_at = now()
     where id = p_id;
    perform public._pcr_notify(r.tenant_id, r.requested_by, 'Change request applied',
      'Your emergency contact change has been applied.', 'success');
    return jsonb_build_object('status', 'applied');
  end if;

  -- Tier 2 rule: approving a bank or super change ALWAYS needs MFA (aal2), whatever the dual-factor
  -- override says (owner decision on PR #45, 20261002050200). The override only adds the second step:
  -- while it is on, two distinct approvers; the first approval is recorded, the cooling-off starts at
  -- the second.
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if public._dual_factor_on() then
    if r.first_approved_by is null then
      select coalesce(nullif(btrim(p.full_name), ''), 'a Tier 2 approver') into v_name from public.profiles p where p.id = v_uid;
      update public.profile_change_requests
         set first_approved_by = v_uid, first_approved_by_name = coalesce(v_name, 'a Tier 2 approver'), first_approved_at = now(),
             review_notes = p_note
       where id = p_id;
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (r.tenant_id, v_uid, 'profile_change_first_approval', 'profile_change_requests', r.id,
              jsonb_build_object('section', r.field_section));
      return jsonb_build_object('status', 'pending_second_approval', 'first_approved_by', v_uid);
    end if;
    if r.first_approved_by = v_uid then raise exception 'second_approver_required' using errcode = '42501'; end if;
  end if;

  v_eff := now() + interval '24 hours';
  update public.profile_change_requests
     set status = 'approved', reviewed_by = v_uid, reviewed_at = now(),
         review_notes = coalesce(nullif(btrim(coalesce(p_note, '')), ''), review_notes), effective_at = v_eff
   where id = p_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'profile_change_approved', 'profile_change_requests', r.id,
          jsonb_build_object('section', r.field_section, 'first_approved_by', r.first_approved_by, 'effective_at', v_eff,
                             'dual_factor', public._dual_factor_on()));
  perform public._pcr_notify(r.tenant_id, r.requested_by, 'Change request approved',
    format('Your %s change was approved and will take effect after a 24-hour safety window (about %s). You can cancel it before then.',
           replace(r.field_section, '_', ' '), to_char(v_eff, 'FMDay DD Mon HH24:MI')), 'info');
  return jsonb_build_object('status', 'approved', 'effective_at', v_eff);
end; $function$;

CREATE OR REPLACE FUNCTION public.review_timesheet(_timesheet_id uuid, _approve boolean, _note text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.worker_timesheets; v_new text; v_locked int := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO r FROM public.worker_timesheets WHERE id=_timesheet_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'timesheet_not_found'; END IF;
  IF NOT (public.get_user_tenant_id(v_uid) IS NOT DISTINCT FROM r.tenant_id AND public.is_tenant_staff(v_uid)) THEN
    RAISE EXCEPTION 'not_authorised'; END IF;
  IF r.status <> 'submitted' THEN RAISE EXCEPTION 'not_pending_review'; END IF;
  v_new := CASE WHEN _approve THEN 'approved' ELSE 'rejected' END;
  UPDATE public.worker_timesheets
     SET status=v_new, reviewed_by=v_uid, reviewed_at=now(), review_note=_note, updated_at=now()
   WHERE id=_timesheet_id;
  IF _approve THEN
    UPDATE public.client_attendance
       SET is_locked=true, locked_at=now()
     WHERE tenant_id=r.tenant_id AND employee_id=r.employee_id
       AND check_in >= r.week_start::timestamptz AND check_in < (r.week_start + 7)::timestamptz
       AND is_locked=false;
    GET DIAGNOSTICS v_locked = ROW_COUNT;
  END IF;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'timesheet_'||v_new, 'worker_timesheet', _timesheet_id,
            jsonb_build_object('note',_note,'employee_id',r.employee_id,'week_start',r.week_start,'attendance_locked',v_locked));
  RETURN jsonb_build_object('id',_timesheet_id,'status',v_new,'attendance_locked',v_locked);
END; $function$;

CREATE OR REPLACE FUNCTION public.revoke_client_consent(_consent_id uuid, _reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_tenant uuid; v_revoked timestamptz;
begin
  if coalesce(btrim(_reason), '') = '' then
    raise exception 'a withdrawal needs a reason' using errcode = '22023';
  end if;

  select tenant_id, revoked_at into v_tenant, v_revoked
    from public.client_consents where id = _consent_id;
  if v_tenant is null then
    raise exception 'consent not found' using errcode = '42704';
  end if;
  if v_tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  -- Idempotent but not silently so: re-revoking would overwrite the original actor and timestamp,
  -- which is precisely the history this table exists to protect.
  if v_revoked is not null then
    raise exception 'this consent was already withdrawn on %', v_revoked using errcode = '22023';
  end if;

  update public.client_consents
     set revoked_at = now(), revoked_by = auth.uid(), revocation_reason = _reason
   where id = _consent_id;
end $function$;

CREATE OR REPLACE FUNCTION public.sah_carryover(_client_id uuid, _from_quarter_start date, _to_quarter_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_alloc numeric; v_spent numeric; v_committed numeric;
  v_unspent numeric; v_qbudget numeric; v_cap numeric; v_carry numeric;
BEGIN
  IF v_uid IS NULL OR NOT public.is_tenant_staff(v_uid) THEN RAISE EXCEPTION 'not authorised'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _client_id;
  IF v_tenant IS NULL OR v_tenant IS DISTINCT FROM public.get_user_tenant_id(v_uid) THEN RAISE EXCEPTION 'client not in your organisation'; END IF;

  SELECT allocated_amount, spent_amount, committed_amount INTO v_alloc, v_spent, v_committed
    FROM public.funding_buckets
   WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _from_quarter_start;
  IF v_alloc IS NULL THEN RAISE EXCEPTION 'No SaH service budget found for the % quarter', _from_quarter_start; END IF;

  v_unspent := GREATEST(0, v_alloc - COALESCE(v_spent,0) - COALESCE(v_committed,0));

  -- Quarterly budget = the from-quarter service + care-management allocation.
  SELECT COALESCE(SUM(allocated_amount),0) INTO v_qbudget FROM public.funding_buckets
   WHERE client_id = _client_id AND category_code IN ('sah_service','sah_care_management') AND effective_from = _from_quarter_start;
  v_cap := GREATEST(1000, round(v_qbudget * 0.10, 2));
  v_carry := LEAST(v_unspent, v_cap);

  UPDATE public.funding_buckets SET allocated_amount = allocated_amount + v_carry, updated_at = now()
   WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _to_quarter_start;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provision the % quarter (provision_sah_quarter_budget) before running carryover', _to_quarter_start;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'sah_carryover', 'clients', _client_id,
          jsonb_build_object('from_quarter', _from_quarter_start, 'to_quarter', _to_quarter_start,
                             'unspent', v_unspent, 'cap', v_cap, 'carried_over', v_carry, 'forfeited', GREATEST(0, v_unspent - v_carry)));

  RETURN jsonb_build_object('unspent', v_unspent, 'cap', v_cap, 'carried_over', v_carry, 'forfeited', GREATEST(0, v_unspent - v_carry));
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_engagement_classification(_care_plan_id uuid, _program text, _management_type text DEFAULT NULL::text, _hcp_level integer DEFAULT NULL::integer, _sah_classification integer DEFAULT NULL::integer, _support_coordination_level integer DEFAULT NULL::integer, _status text DEFAULT 'active'::text, _effective_from date DEFAULT CURRENT_DATE, _reason text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_client uuid; v_key text;
        v_next int; v_cur public.engagement_classifications; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select cp.tenant_id, cp.client_id into v_tenant, v_client
  from public.care_plans cp where cp.id = _care_plan_id;
  if v_tenant is null then raise exception 'care plan not found'; end if;
  if not (v_tenant is not distinct from public.get_user_tenant_id(v_uid) and public.is_tenant_staff(v_uid)) then
    raise exception 'not_authorised';
  end if;
  if _status not in ('pending','active') then
    raise exception 'status must be pending or active (superseded is set automatically)';
  end if;

  v_key := public.classification_config_key(_program, _management_type);
  -- An NDIS engagement with an unknown management type cannot be routed. Record it as PENDING
  -- against the plan-managed key (the route that never auto-lodges to the NDIA) rather than
  -- inventing a route; `claimable` stays false until a human confirms the real type.
  if v_key is null then
    v_key := 'ndis.plan_managed';
    _status := 'pending';
    _reason := coalesce(_reason || ' | ', '') || 'management type unknown at capture — pending until confirmed';
  end if;

  select * into v_cur from public.engagement_classifications
   where care_plan_id = _care_plan_id and effective_to is null;

  -- No-op if nothing material changed (keeps the version history meaningful).
  if v_cur.id is not null
     and v_cur.config_key = v_key
     and coalesce(v_cur.management_type,'') = coalesce(_management_type,'')
     and coalesce(v_cur.hcp_level,-1) = coalesce(_hcp_level,-1)
     and coalesce(v_cur.sah_classification,-1) = coalesce(_sah_classification,-1)
     and coalesce(v_cur.support_coordination_level,-1) = coalesce(_support_coordination_level,-1)
     and v_cur.status = _status then
    return v_cur.id;
  end if;

  if v_cur.id is not null then
    update public.engagement_classifications
       set effective_to = greatest(_effective_from - 1, effective_from),
           status = 'superseded'
     where id = v_cur.id;
  end if;

  select coalesce(max(version),0) + 1 into v_next
    from public.engagement_classifications where care_plan_id = _care_plan_id;

  insert into public.engagement_classifications
    (tenant_id, care_plan_id, client_id, version, config_key, program, management_type,
     hcp_level, sah_classification, support_coordination_level, status, effective_from, reason, created_by)
  values
    (v_tenant, _care_plan_id, v_client, v_next, v_key,
     case when v_key like 'aged_care.%' then 'aged_care' else 'ndis' end,
     _management_type, _hcp_level, _sah_classification, _support_coordination_level,
     _status, _effective_from, _reason, v_uid)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, v_uid, 'engagement_classification_set', 'care_plan', _care_plan_id,
          jsonb_build_object('classification_id', v_id, 'version', v_next, 'config_key', v_key,
                             'status', _status, 'effective_from', _effective_from, 'reason', _reason));
  return v_id;
end; $function$;

CREATE OR REPLACE FUNCTION public.set_qualification_document_url(_qualification_id uuid, _document_url text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _tenant uuid; _employee uuid; _is_admin boolean; _is_self boolean;
BEGIN
  SELECT e.tenant_id, eq.employee_id INTO _tenant, _employee
    FROM public.employee_qualifications eq
    JOIN public.employees e ON e.id = eq.employee_id
   WHERE eq.id = _qualification_id AND eq.deleted_at IS NULL;
  IF _tenant IS NULL THEN RAISE EXCEPTION 'Qualification not found'; END IF;

  SELECT (_tenant IS NOT DISTINCT FROM public.get_user_tenant_id(auth.uid())
          AND EXISTS (SELECT 1 FROM public.user_roles ur
                      WHERE ur.user_id = auth.uid()
                        AND ur.role IN ('company_admin','manager','platform_admin')))
    INTO _is_admin;

  SELECT EXISTS (SELECT 1 FROM public.employees e
                 WHERE e.id = _employee AND e.user_id = auth.uid())
    INTO _is_self;

  IF NOT (_is_admin OR _is_self) THEN
    RAISE EXCEPTION 'Not authorised to set document for this qualification';
  END IF;

  UPDATE public.employee_qualifications
     SET document_url = _document_url, updated_at = now()
   WHERE id = _qualification_id;
END;
$function$;

CREATE OR REPLACE FUNCTION public.upsert_client_allergy(_client_id uuid, _allergen text, _reaction text DEFAULT NULL::text, _severity text DEFAULT 'unknown'::text, _source text DEFAULT 'manual'::text, _source_document_id uuid DEFAULT NULL::uuid, _notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_tenant uuid; v_existing record; v_id uuid;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then raise exception 'client not found' using errcode='42704'; end if;
  if v_tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if coalesce(btrim(_allergen),'') = '' then
    raise exception 'an allergy needs an allergen' using errcode='22023';
  end if;

  select * into v_existing from public.client_allergies
   where client_id = _client_id and lower(allergen) = lower(btrim(_allergen)) and ended_at is null;

  if v_existing.id is null then
    insert into public.client_allergies (tenant_id, client_id, allergen, reaction, severity,
                                         notes, source, source_document_id, recorded_by)
    values (v_tenant, _client_id, btrim(_allergen), _reaction, coalesce(_severity,'unknown'),
            _notes, _source, _source_document_id, auth.uid())
    returning id into v_id;
    return v_id;
  end if;

  -- Same allergen already known. A weaker source may not downgrade or contradict a stronger one.
  if public.clinical_source_rank(_source) < public.clinical_source_rank(v_existing.source)
     and (coalesce(_severity,'unknown') is distinct from v_existing.severity
          or coalesce(_reaction,'') is distinct from coalesce(v_existing.reaction,'')) then
    insert into public.client_clinical_conflicts (
      tenant_id, client_id, field_path, held_value, held_source,
      proposed_value, proposed_source, proposed_document_id)
    values (v_tenant, _client_id, 'allergy:' || lower(btrim(_allergen)),
            v_existing.severity || coalesce(' / ' || v_existing.reaction, ''), v_existing.source,
            coalesce(_severity,'unknown') || coalesce(' / ' || _reaction, ''), _source, _source_document_id);
    return v_existing.id;
  end if;

  update public.client_allergies
     set reaction = coalesce(_reaction, reaction),
         severity = case when _severity is null or _severity = 'unknown' then severity else _severity end,
         notes = coalesce(_notes, notes),
         source = _source,
         source_document_id = coalesce(_source_document_id, source_document_id)
   where id = v_existing.id;
  return v_existing.id;
end $function$;

CREATE OR REPLACE FUNCTION public.verify_employee_qualification(_qualification_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare q record;
begin
  select * into q from public.employee_qualifications where id = _qualification_id and deleted_at is null;
  if q.id is null or q.tenant_id is distinct from public.get_user_tenant_id(auth.uid()) or not public.is_tenant_staff(auth.uid()) then raise exception 'not allowed'; end if;
  update public.employee_qualifications set verified_by = auth.uid(), verified_at = now() where id = q.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (q.tenant_id, auth.uid(), 'qualification_verified', 'employee_qualification', q.id,
          jsonb_build_object('expiry_date', q.expiry_date, 'ai_read', q.ai_read));
end; $function$;

CREATE OR REPLACE FUNCTION public.verify_payroll_schads(_run_id uuid)
 RETURNS TABLE(employee_id uuid, employee_name text, expected numeric, actual numeric, shortfall numeric, compliant boolean, is_subcontractor boolean)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_run record; r record; v_expected numeric; v_provider uuid; v_name text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF NOT (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  SELECT * INTO v_run FROM public.payroll_runs WHERE id = _run_id;
  IF v_run.id IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF NOT public.has_role(v_uid,'platform_admin'::app_role) AND v_run.tenant_id IS DISTINCT FROM public.get_user_tenant_id(v_uid) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;

  FOR r IN SELECT pe.employee_id AS eid, pe.gross_pay AS gp FROM public.payroll_entries pe WHERE pe.payroll_run_id = _run_id LOOP
    SELECT COALESCE(SUM(sp.pay_amount),0) INTO v_expected
      FROM public.shift_pay sp JOIN public.client_shifts cs ON cs.id = sp.shift_id
      WHERE sp.employee_id = r.eid AND cs.shift_date BETWEEN v_run.period_start AND v_run.period_end;
    SELECT e.provider_id, e.full_name INTO v_provider, v_name FROM public.employees e WHERE e.id = r.eid;

    employee_id := r.eid;
    employee_name := v_name;
    expected := round(v_expected,2);
    actual := round(COALESCE(r.gp,0),2);
    shortfall := round(GREATEST(0, v_expected - COALESCE(r.gp,0)),2);
    compliant := COALESCE(r.gp,0) >= v_expected - 0.50;
    is_subcontractor := v_provider IS NOT NULL;

    IF NOT compliant AND v_provider IS NOT NULL AND v_expected > 0 THEN
      INSERT INTO public.contractor_compliance_faults (tenant_id, provider_id, fault_type, detail, employee_id)
      SELECT v_run.tenant_id, v_provider, 'schads_underpayment',
             'Run '||v_run.run_number||': paid '||round(COALESCE(r.gp,0),2)||' vs SCHADS min '||round(v_expected,2), r.eid
      WHERE NOT EXISTS (
        SELECT 1 FROM public.contractor_compliance_faults f
        WHERE f.provider_id = v_provider AND f.fault_type='schads_underpayment' AND f.resolved_at IS NULL
          AND f.employee_id = r.eid AND f.detail LIKE 'Run '||v_run.run_number||'%');
    END IF;
    RETURN NEXT;
  END LOOP;
END; $function$;

select public._attach_auditor_write_block();
