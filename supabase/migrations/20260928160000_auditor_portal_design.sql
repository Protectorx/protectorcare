-- Auditor (Tier 1, read-only) — web login + Auditor Portal, to the desktop design.
--
-- Design sources: "Access & roles" → "Tier 1 — Auditor: Read-only everything, exports watermarked.
-- Cannot alter records, approve payments or edit rosters. N seats active." and the permission matrix
-- row "Tier 1 Auditor | Clients: All (read-only) | Financials: Read-only | Rosters: Read-only |
-- Audit: Full read | Consent-gated: Bypass logged". Module catalogue: "Auditor Portal — External NDIS
-- auditor access for shift review and compliance audit trails", requires Compliance Docs.
--
-- What already existed (kept): dedicated auditor logins minted per tenant (create-auditor), the
-- result-gated assignment lifecycle, auditor_begin_session() tenant stamping, and the RESTRICTIVE
-- auditor_no_insert/update/delete RLS policies on every RLS table (20260630000400 + 20260804100000).
--
-- Gaps this migration closes:
--   1. SECURITY DEFINER functions bypass RLS, so the RESTRICTIVE policies alone do not stop an auditor
--      reaching a write through an RPC (e.g. record_ai_extraction_feedback, link_my_employee_record,
--      any RPC that authorises by tenant only). A statement-level trigger on EVERY public table (bar
--      the auditor workflow's own) refuses any write whose JWT belongs to an auditor, whichever path it
--      takes, with a CI gate for tables added later. Service-role/cron writes (auth.uid() null) and
--      every non-auditor are unaffected. Storage writes, forged audit-log entries and module toggles
--      are closed too.
--   2. Module gating: the portal and new auditor access follow the tenant's "Auditor Portal" module,
--      which depends on "Compliance Docs". A disabled module blocks new/re-activated assignments (the
--      create-auditor edge function inserts through this gate too) and auditor_begin_session() stops
--      stamping the tenant, so tenant RLS no longer grants reads.
--   3. Audit: Full read — the audit log is admin-only under RLS; auditor_list_audit_log() gives the
--      live-assignment auditor a read-only, tenant-scoped view plus hash-chain verification.
--   4. Exports watermarked — auditor_record_export() writes the export to the audit log and returns the
--      server-side identity (auditor name/email, tenant, timestamp, reference) the watermark is built from.
--   5. Consent-gated: Bypass logged — auditor_open_participant() returns a participant record with its
--      consent register and writes an 'auditor_consent_bypass' audit entry for every open; each portal
--      session start is also logged.
--   6. "N seats active" — auditor_seat_summary() counts the tenant's live auditor logins.
--   7. auditors_view_own_assignments only admitted status='active'; a result_submitted auditor lost
--      sight of their own row before the tenant stamp. Widened to the live set.
--   8. Module off must end access at once, without the auditor's co-operation: switching the module (or
--      Compliance Docs) off clears the tenant stamp on that tenant's auditor logins, and every
--      assignment-based auditor RPC (notes, result, Employees tab) now follows the module gate.

-- ---------------------------------------------------------------------------------------------------
-- 1. Module gate helper
-- ---------------------------------------------------------------------------------------------------
create or replace function public.auditor_portal_enabled(_tenant_id uuid)
returns boolean
language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$
  select exists (select 1 from public.tenant_modules tm
                  where tm.tenant_id = _tenant_id and tm.module_id = 'auditor-portal' and tm.is_enabled)
     and exists (select 1 from public.tenant_modules tm
                  where tm.tenant_id = _tenant_id and tm.module_id = 'compliance-docs' and tm.is_enabled);
$$;
revoke all on function public.auditor_portal_enabled(uuid) from public, anon;
grant execute on function public.auditor_portal_enabled(uuid) to authenticated, service_role;

-- New or re-activated auditor access requires the module (applies to the create-auditor edge function,
-- which inserts with the service role, as well as any admin path).
create or replace function public.tg_auditor_assignment_module_gate()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
begin
  if new.status = 'active'
     and (tg_op = 'INSERT' or old.status is distinct from new.status)
     and not public.auditor_portal_enabled(new.tenant_id) then
    raise exception 'auditor_portal_not_enabled: switch on the Auditor Portal module (requires Compliance Docs) for this tenant before issuing auditor access'
      using errcode = 'P0001';
  end if;
  return new;
end $$;
revoke all on function public.tg_auditor_assignment_module_gate() from public, anon, authenticated;

drop trigger if exists trg_auditor_assignment_module_gate on public.auditor_assignments;
create trigger trg_auditor_assignment_module_gate
  before insert or update of status on public.auditor_assignments
  for each row execute function public.tg_auditor_assignment_module_gate();

-- ---------------------------------------------------------------------------------------------------
-- 2. Read-only enforcement that definer RPCs cannot bypass
-- ---------------------------------------------------------------------------------------------------
-- The trigger goes on EVERY table in public (not a hand-picked list): 125 SECURITY DEFINER functions
-- that write are executable by `authenticated`, and many only check the caller's tenant — which an
-- auditor holds. A table list would silently miss the next one. The only tables left writable are the
-- auditor workflow's own (audit trail, results, findings, notes, its assignment, the managers'
-- notification) and rate-limit bookkeeping. profiles/user_roles are writable by an auditor only inside
-- auditor_begin_session(), which sets a transaction-local flag no client can set (PostgREST exposes
-- only functions in `public`, and set_config is not one of them).
create or replace function public._auditor_write_exempt_tables()
returns text[]
language sql immutable set search_path to 'public', 'pg_catalog'
as $$
  select array['audit_logs', 'audit_results', 'audit_section_reviews', 'audit_notes', 'auditor_assignments',
               'notifications', 'rate_limit_counters', 'rate_limit_log']::text[];
$$;
revoke all on function public._auditor_write_exempt_tables() from public, anon, authenticated;

create or replace function public.tg_block_auditor_writes()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
begin
  if auth.uid() is null then return null; end if;   -- service role, cron, migrations
  if tg_table_name in ('profiles', 'user_roles')
     and coalesce(current_setting('protectorcare.auditor_self_service', true), '') = 'on' then
    return null;
  end if;
  if public.current_user_is_auditor() then
    raise exception 'auditor_read_only: Tier 1 auditor access is read-only — % cannot be changed', tg_table_name
      using errcode = '42501';
  end if;
  return null;
end $$;
revoke all on function public.tg_block_auditor_writes() from public, anon, authenticated;

create or replace function public._attach_auditor_write_block()
returns integer
language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
declare r record; n int := 0;
begin
  for r in
    select c.relname from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public' and c.relkind in ('r', 'p')
       and c.relname <> all(public._auditor_write_exempt_tables())
       and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
       and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'trg_auditor_read_only')
  loop
    execute format(
      'create trigger trg_auditor_read_only before insert or update or delete or truncate on public.%I '
      'for each statement execute function public.tg_block_auditor_writes()', r.relname);
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public._attach_auditor_write_block() from public, anon, authenticated;
grant execute on function public._attach_auditor_write_block() to service_role;

select public._attach_auditor_write_block();

-- CI gate: tables created by later migrations must carry the block too (asserted empty by
-- supabase/tests/auditor_portal_regression.sql). A new migration fixes a hit by calling
-- public._attach_auditor_write_block().
create or replace function public._tables_missing_auditor_write_trigger()
returns table(tablename text)
language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$
  select c.relname::text from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relkind in ('r', 'p')
     and c.relname <> all(public._auditor_write_exempt_tables())
     and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
     and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'trg_auditor_read_only')
   order by 1;
$$;
revoke all on function public._tables_missing_auditor_write_trigger() from public, anon, authenticated;
grant execute on function public._tables_missing_auditor_write_trigger() to service_role;

-- Storage: the 'files' bucket lets any tenant member upload/delete under their tenant folder, and the
-- auditor holds the tenant stamp. The public-schema sweep never reached storage.objects.
drop policy if exists auditor_no_insert on storage.objects;
create policy auditor_no_insert on storage.objects as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
drop policy if exists auditor_no_update on storage.objects;
create policy auditor_no_update on storage.objects as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
drop policy if exists auditor_no_delete on storage.objects;
create policy auditor_no_delete on storage.objects as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

-- audit_logs is exempt from the block (every user's view/action logging inserts into it), but its
-- permissive insert policy only checks the tenant — an auditor could write entries attributed to
-- someone else, or forge the server-only auditor events. Auditors may only log as themselves.
drop policy if exists auditor_audit_log_self_only on public.audit_logs;
create policy auditor_audit_log_self_only on public.audit_logs as restrictive for insert to authenticated
  with check (
    not public.current_user_is_auditor()
    or (user_id = auth.uid()
        and action not in ('auditor_export', 'auditor_consent_bypass', 'auditor_session_started'))
  );

-- Audit results/findings only while the module is on for the audited tenant.
drop policy if exists auditor_results_module_gate on public.audit_results;
create policy auditor_results_module_gate on public.audit_results as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor() or public.auditor_portal_enabled(tenant_id));

-- ---------------------------------------------------------------------------------------------------
-- 3. Own-assignment visibility for the whole live window
-- ---------------------------------------------------------------------------------------------------
drop policy if exists auditors_view_own_assignments on public.auditor_assignments;
create policy auditors_view_own_assignments on public.auditor_assignments
  for select to authenticated
  using (auditor_user_id = auth.uid() and status in ('active', 'result_submitted'));

-- ---------------------------------------------------------------------------------------------------
-- 4. auditor_begin_session: module-gated + session start logged
-- ---------------------------------------------------------------------------------------------------
drop function if exists public.auditor_begin_session();
create function public.auditor_begin_session()
returns table(assignment_id uuid, first_signed_in_at timestamptz, effective_expires_at timestamptz,
              expired boolean, module_enabled boolean)
language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $function$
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
    if exists (select 1 from public.auditor_assignments aa where aa.auditor_user_id = v_uid) then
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
revoke all on function public.auditor_begin_session() from public, anon;
grant execute on function public.auditor_begin_session() to authenticated;

-- The caller's live assignment, now only while the tenant has the Auditor Portal module on. Every
-- auditor RPC built on it (notes, result submission, the new reads) follows the module gate; before,
-- only the tenant stamp did, so notes/results/definer reads kept working after the module was off.
create or replace function public._auditor_live_assignment()
returns public.auditor_assignments
language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$
  select aa.* from public.auditor_assignments aa
   where aa.auditor_user_id = auth.uid() and aa.status in ('active', 'result_submitted')
     and public.auditor_portal_enabled(aa.tenant_id)
   order by aa.assigned_at desc nulls last limit 1;
$$;
revoke all on function public._auditor_live_assignment() from public, anon, authenticated;

-- The two employee reads (Employees tab) checked the assignment but not the module; same gate now.
create or replace function public.list_tenant_employees_for_auditor(_tenant_id uuid)
returns table(id uuid, full_name text, email text, schads_level integer, schads_employment_type text,
              is_active boolean, compliance_grace_until timestamptz)
language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$
  select e.id, e.full_name, e.email, e.schads_level, e.schads_employment_type, e.is_active, e.compliance_grace_until
    from public.employees e
   where e.tenant_id = _tenant_id
     and e.deleted_at is null
     and (public._auditor_live_assignment()).tenant_id = _tenant_id
   order by e.full_name;
$$;
revoke all on function public.list_tenant_employees_for_auditor(uuid) from public, anon;
grant execute on function public.list_tenant_employees_for_auditor(uuid) to authenticated;

create or replace function public.list_employee_qualifications_for_auditor(_employee_id uuid)
returns table(id uuid, qualification_type public.qualification_type_enum, qualification_number text,
              issuing_state text, issue_date date, expiry_date date, document_url text, notes text,
              created_at timestamptz, is_expired boolean, days_until_expiry integer)
language sql stable security definer set search_path to 'public', 'pg_catalog'
as $$
  select eq.id, eq.qualification_type, eq.qualification_number, eq.issuing_state,
         eq.issue_date, eq.expiry_date, eq.document_url, eq.notes, eq.created_at,
         (eq.expiry_date < current_date) as is_expired,
         (eq.expiry_date - current_date)::int as days_until_expiry
    from public.employee_qualifications eq
    join public.employees e on e.id = eq.employee_id
   where eq.employee_id = _employee_id
     and eq.deleted_at is null
     and (public._auditor_live_assignment()).tenant_id = e.tenant_id
   order by eq.expiry_date asc;
$$;
revoke all on function public.list_employee_qualifications_for_auditor(uuid) from public, anon;
grant execute on function public.list_employee_qualifications_for_auditor(uuid) to authenticated;

-- Switching the module (or Compliance Docs) off, or removing it, ends tenant reads at once: the
-- tenant stamp on the tenant's auditor logins is cleared here, not on the auditor's next page load
-- (a hostile auditor would simply never call auditor_begin_session again).
create or replace function public.tg_tenant_modules_auditor_unstamp()
returns trigger
language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid := coalesce(new.tenant_id, old.tenant_id);
begin
  if coalesce(new.module_id, old.module_id) in ('auditor-portal', 'compliance-docs')
     and not public.auditor_portal_enabled(v_tenant) then
    update public.profiles p set tenant_id = null, updated_at = now()
     where p.tenant_id = v_tenant
       and exists (select 1 from public.auditor_assignments aa where aa.auditor_user_id = p.id and aa.tenant_id = v_tenant)
       and exists (select 1 from public.user_roles ur where ur.user_id = p.id and ur.role = 'auditor')
       and not exists (select 1 from public.user_roles ur where ur.user_id = p.id
                        and ur.role in ('company_admin', 'manager', 'platform_admin', 'employee'));
  end if;
  return null;
end $$;
revoke all on function public.tg_tenant_modules_auditor_unstamp() from public, anon, authenticated;

drop trigger if exists trg_tenant_modules_auditor_unstamp on public.tenant_modules;
create trigger trg_tenant_modules_auditor_unstamp
  after update or delete on public.tenant_modules
  for each row execute function public.tg_tenant_modules_auditor_unstamp();

-- Internal: the caller's live assignment on an enabled tenant, or an exception.
create or replace function public._auditor_require_live()
returns public.auditor_assignments
language plpgsql stable security definer set search_path to 'public', 'pg_catalog'
as $$
declare a public.auditor_assignments;
begin
  a := public._auditor_live_assignment();
  if a.id is null then
    if exists (select 1 from public.auditor_assignments aa
                where aa.auditor_user_id = auth.uid() and aa.status in ('active', 'result_submitted')) then
      raise exception 'auditor_portal_not_enabled' using errcode = '42501';
    end if;
    raise exception 'no live audit assignment' using errcode = '42501';
  end if;
  return a;
end $$;
revoke all on function public._auditor_require_live() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------
-- 5. Audit: Full read
-- ---------------------------------------------------------------------------------------------------
create or replace function public.auditor_list_audit_log(_limit integer default 200, _before_seq bigint default null)
returns table(log_id uuid, created_at timestamptz, actor_name text, action text, entity_type text,
              entity_id uuid, chain_seq bigint, entry_hash text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog'
as $$
declare a public.auditor_assignments;
begin
  a := public._auditor_require_live();
  return query
    select l.id, l.created_at,
           case when l.user_id is null then 'system' else coalesce(p.full_name, 'User ' || left(l.user_id::text, 8)) end,
           l.action, l.entity_type, l.entity_id, l.chain_seq, l.entry_hash
      from public.audit_logs l
      left join public.profiles p on p.id = l.user_id
     where l.tenant_id = a.tenant_id
       and (_before_seq is null or l.chain_seq < _before_seq)
     order by l.created_at desc, l.chain_seq desc nulls last
     limit greatest(1, least(coalesce(_limit, 200), 1000));
end $$;
revoke all on function public.auditor_list_audit_log(integer, bigint) from public, anon;
grant execute on function public.auditor_list_audit_log(integer, bigint) to authenticated;

create or replace function public.auditor_verify_audit_chain()
returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_catalog'
as $$
declare a public.auditor_assignments;
begin
  a := public._auditor_require_live();
  return public.verify_audit_chain(a.tenant_id, 1000);
end $$;
revoke all on function public.auditor_verify_audit_chain() from public, anon;
grant execute on function public.auditor_verify_audit_chain() to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- 6. Exports watermarked (and logged)
-- ---------------------------------------------------------------------------------------------------
create or replace function public.auditor_record_export(_export_kind text, _row_count integer, _file_name text default null)
returns table(export_ref uuid, auditor_name text, auditor_email text, tenant_name text, exported_at timestamptz)
language plpgsql security definer set search_path to 'public', 'pg_catalog', 'auth'
as $$
declare
  a public.auditor_assignments;
  v_ref uuid := gen_random_uuid();
  v_at timestamptz := now();
  v_name text; v_email text; v_tenant text;
begin
  a := public._auditor_require_live();
  -- app_download: any other in-app download made during an auditor session (see
  -- src/lib/auditor-download-guard.ts), re-issued with this watermark.
  if _export_kind is null or _export_kind not in ('shifts', 'audit_log', 'audit_history', 'participant_record', 'app_download') then
    raise exception 'invalid export kind';
  end if;
  select p.full_name into v_name from public.profiles p where p.id = auth.uid();
  select u.email::text into v_email from auth.users u where u.id = auth.uid();
  select t.name into v_tenant from public.tenants t where t.id = a.tenant_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, auth.uid(), 'auditor_export', 'auditor_export', v_ref,
          jsonb_build_object('kind', _export_kind, 'rows', greatest(coalesce(_row_count, 0), 0),
                             'file', left(nullif(btrim(coalesce(_file_name, '')), ''), 200),
                             'assignment_id', a.id, 'watermarked', true));

  return query select v_ref, coalesce(nullif(btrim(v_name), ''), split_part(coalesce(v_email, ''), '@', 1)),
                      v_email, v_tenant, v_at;
end $$;
revoke all on function public.auditor_record_export(text, integer, text) from public, anon;
grant execute on function public.auditor_record_export(text, integer, text) to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- 7. Consent-gated: Bypass logged
-- ---------------------------------------------------------------------------------------------------
create or replace function public.auditor_open_participant(_client_id uuid)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_catalog'
as $$
declare
  a public.auditor_assignments;
  c public.clients;
  v_consents jsonb;
  v_active int;
begin
  a := public._auditor_require_live();
  select * into c from public.clients cl where cl.id = _client_id and cl.tenant_id = a.tenant_id;
  if c.id is null then raise exception 'participant not found' using errcode = 'P0002'; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'consent_type', cc.consent_type, 'share_with_kind', cc.share_with_kind,
           'share_with_name', cc.share_with_name, 'scope', cc.scope, 'purpose', cc.purpose,
           'granted_at', cc.granted_at, 'expires_at', cc.expires_at, 'revoked_at', cc.revoked_at)
           order by cc.granted_at desc), '[]'::jsonb),
         count(*) filter (where cc.revoked_at is null and (cc.expires_at is null or cc.expires_at > now()))
    into v_consents, v_active
    from public.client_consents cc
   where cc.client_id = c.id and cc.tenant_id = a.tenant_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, auth.uid(), 'auditor_consent_bypass', 'client', c.id,
          jsonb_build_object('tier', 1, 'active_consents', v_active, 'assignment_id', a.id));

  return jsonb_build_object(
    'id', c.id, 'name', c.name, 'preferred_name', c.preferred_name, 'segment', c.segment,
    'status', c.status, 'ndis_number_mask', c.ndis_number_mask,
    'plan_management_type', c.plan_management_type, 'support_level', c.support_level,
    'created_at', c.created_at, 'active_consents', v_active, 'consents', v_consents,
    'bypass_logged_at', now());
end $$;
revoke all on function public.auditor_open_participant(uuid) from public, anon;
grant execute on function public.auditor_open_participant(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------------
-- 8. "N seats active" (Access & roles, Tier 1 card)
-- ---------------------------------------------------------------------------------------------------
create or replace function public.auditor_seat_summary(_tenant_id uuid default null)
returns table(active_seats integer, module_enabled boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.has_role(v_uid, 'platform_admin'::app_role) then
    v_tenant := coalesce(_tenant_id, public.get_user_tenant_id(v_uid));
  elsif public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'manager'::app_role) then
    v_tenant := public.get_user_tenant_id(v_uid);
    if _tenant_id is not null and _tenant_id is distinct from v_tenant then
      raise exception 'not authorised' using errcode = '42501';
    end if;
  else
    raise exception 'not authorised' using errcode = '42501';
  end if;
  return query
    select (select count(distinct aa.auditor_user_id)::int from public.auditor_assignments aa
             where aa.tenant_id = v_tenant and aa.status in ('active', 'result_submitted')),
           public.auditor_portal_enabled(v_tenant);
end $$;
revoke all on function public.auditor_seat_summary(uuid) from public, anon;
grant execute on function public.auditor_seat_summary(uuid) to authenticated;
