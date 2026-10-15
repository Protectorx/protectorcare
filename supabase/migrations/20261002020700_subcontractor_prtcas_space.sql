-- BR-1, owner decision 2 (2026-10-03): "keep prtcas managed space no own tenant".
--
-- An approved care-provider subcontractor operates in a PRTCAS-managed SPACE inside the PRTCAS tenant —
-- no tenant is created at approval. A tenant is created only when a subcontractor that became registered
-- finishes the 30-day exit transition (it chose a plan); its people and workers move to that tenant, and
-- its clients do NOT (owner decision 3: PRTCAS arranges their supports).
--
-- THIS MIGRATION IS STEP 1 of the space rework (data model, access, approval, exit). What it does:
--   * Approval (record_onboarding_review) activates the space (space_activated_at) and links the NDIS provider;
--     it no longer calls provision_subcontractor_workspace for a provider, and that function now refuses to
--     mint a tenant for a provider subcontractor. PM / SC firms (own portal, own tenant) are unchanged.
--   * Space rows are partitioned by subcontractor: employees.subcontractor_entity_id (the subcontractor's
--     workers, held in the PRTCAS tenant) and client_shifts.subcontractor_entity_id (care it delivers to PRTCAS
--     clients allocated to it). A trigger keeps the partition honest (PRTCAS tenant only, approved and not
--     exited, the client actually allocated to it, the worker its own).
--   * Access: space members stay tenant-less (no PRTCAS tenant membership, so none of the tenant-wide policies
--     apply to them). They read their own partition only: an RLS read policy on client_shifts keyed on the
--     partition, and definer RPCs for workers (employees keeps its restrictive self-scope) and client data
--     (PRTCAS client rows carry PII the space must not read in full). PRTCAS staff keep seeing everything
--     through the existing tenant policies.
--   * Onboard client works for a space (submit / withdraw resolve the space entity).
--   * The coordination unlock (5 onboarded clients) also applies to a space's own workers in the PRTCAS tenant.
--   * Exit: complete_due_subcontractor_transitions mints the tenant for a space subcontractor on the chosen
--     plan, moves its owners/admins (company_admin) and copies its active workers there; PRTCAS clients and
--     their history stay with PRTCAS; the space's upcoming PRTCAS shifts are released for PRTCAS to re-roster.
--
-- NOT YET PORTED (legacy own-tenant code, still used by subcontractors approved before this change and by the
-- regression fixtures that build one): the /provider-portal/* workspace pages, worker invitations
-- (_provision_entity_worker), the worker phone app, shift → claim staging (tg_stage_subcontractor_claim),
-- subcontractor invoices / remittance / accounting sync, messages and family access. See
-- docs/business-rules.md "Space rework — what remains".

-- ── 1. space state + partition keys ───────────────────────────────────────────────────────────────
alter table public.business_entities add column if not exists space_activated_at timestamptz;
comment on column public.business_entities.space_activated_at is
  'BR-1: when PRTCAS approved this care-provider subcontractor and its PRTCAS-managed space became active (no own tenant).';

alter table public.employees add column if not exists subcontractor_entity_id uuid references public.business_entities(id);
alter table public.client_shifts add column if not exists subcontractor_entity_id uuid references public.business_entities(id);
create index if not exists employees_subcontractor_entity_idx on public.employees (subcontractor_entity_id) where subcontractor_entity_id is not null;
create index if not exists client_shifts_subcontractor_entity_idx on public.client_shifts (subcontractor_entity_id, shift_date) where subcontractor_entity_id is not null;
comment on column public.employees.subcontractor_entity_id is 'BR-1 space partition: this worker belongs to that PRTCAS subcontractor (row held in the PRTCAS tenant).';
comment on column public.client_shifts.subcontractor_entity_id is 'BR-1 space partition: this shift is delivered by that PRTCAS subcontractor to a PRTCAS client allocated to it.';

-- The space entity the caller administers (owner/admin member of an approved, space-model provider).
create or replace function public._my_space_entity()
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select b.id from public.business_entities b
    join public.business_entity_members m on m.entity_id = b.id and m.user_id = auth.uid() and m.active and m.role in ('owner', 'admin')
   where b.entity_type = 'provider' and b.own_tenant_id is null and b.space_activated_at is not null and b.exited_at is null
   order by b.created_at limit 1;
$$;
revoke all on function public._my_space_entity() from public, anon, authenticated;

create or replace function public._is_space_admin(_entity_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select exists (select 1 from public.business_entities b
                   join public.business_entity_members m on m.entity_id = b.id and m.user_id = auth.uid() and m.active and m.role in ('owner', 'admin')
                  where b.id = _entity_id and b.entity_type = 'provider' and b.own_tenant_id is null and b.exited_at is null);
$$;
revoke all on function public._is_space_admin(uuid) from public, anon;
grant execute on function public._is_space_admin(uuid) to authenticated;   -- evaluated inside the RLS policies below

-- ── 2. the partition is honest ────────────────────────────────────────────────────────────────────
create or replace function public.tg_subcontractor_space_rows()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare e public.business_entities;
begin
  if new.subcontractor_entity_id is null then return new; end if;
  if tg_op = 'UPDATE' and old.subcontractor_entity_id is not null and new.subcontractor_entity_id <> old.subcontractor_entity_id then
    raise exception 'subcontractor_space_partition: a row can''t be moved from one subcontractor''s space to another''s' using errcode = 'check_violation';
  end if;
  select * into e from public.business_entities where id = new.subcontractor_entity_id;
  if e.id is null or e.entity_type <> 'provider' or e.exited_at is not null then
    raise exception 'subcontractor_space_partition: not an operating PRTCAS care-provider subcontractor' using errcode = 'check_violation';
  end if;
  if new.tenant_id is distinct from public._prtcas_tenant_id() or e.tenant_id is distinct from new.tenant_id then
    raise exception 'subcontractor_space_partition: a subcontractor''s space lives in the PRTCAS tenant' using errcode = 'check_violation';
  end if;
  if tg_table_name = 'client_shifts' then
    if not public._subcontractor_may_deliver(e.provider_id) or e.provider_id is null then
      raise exception 'subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it'
        using errcode = 'check_violation';
    end if;
    if not exists (select 1 from ndis.provider_allocations pa where pa.provider_id = e.provider_id and pa.participant_id = new.client_id and pa.status = 'active') then
      raise exception 'subcontractor_space_partition: that client is not allocated to this subcontractor' using errcode = 'check_violation';
    end if;
    if new.employee_id is not null and not exists (
         select 1 from public.employees w where w.id = new.employee_id and w.subcontractor_entity_id = new.subcontractor_entity_id) then
      raise exception 'subcontractor_space_partition: the worker is not one of this subcontractor''s workers' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end; $$;
revoke all on function public.tg_subcontractor_space_rows() from public, anon, authenticated;
drop trigger if exists subcontractor_space_rows on public.employees;
create trigger subcontractor_space_rows before insert or update of subcontractor_entity_id, tenant_id on public.employees
  for each row execute function public.tg_subcontractor_space_rows();
drop trigger if exists subcontractor_space_rows on public.client_shifts;
create trigger subcontractor_space_rows before insert or update of subcontractor_entity_id, tenant_id, client_id, employee_id on public.client_shifts
  for each row execute function public.tg_subcontractor_space_rows();

-- ── 3. access: a space sees only its own partition ───────────────────────────────────────────────
-- Members are tenant-less, so the tenant policies give them nothing; these are the only doors in.
-- employees keeps its restrictive worker_self_scope (staff or your own row in your tenant), so a space's
-- worker list comes through get_my_space_workers(); shifts get a read policy keyed on the partition.
create or replace function public._my_space_worker_ids()
returns setof uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select w.id from public.employees w
   where w.user_id = auth.uid() and w.subcontractor_entity_id is not null and w.deleted_at is null and w.is_active;
$$;
revoke all on function public._my_space_worker_ids() from public, anon;
grant execute on function public._my_space_worker_ids() to authenticated;   -- evaluated inside the RLS policy below

drop policy if exists employees_subcontractor_space_read on public.employees;
drop policy if exists client_shifts_subcontractor_space_read on public.client_shifts;
create policy client_shifts_subcontractor_space_read on public.client_shifts for select to authenticated
  using (subcontractor_entity_id is not null
         and (public._is_space_admin(subcontractor_entity_id)
              or client_shifts.employee_id in (select public._my_space_worker_ids())));

create or replace function public.get_my_space_workers()
returns table(id uuid, full_name text, email text, is_active boolean, user_id uuid)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_space_entity();
begin
  return query
  select w.id, w.full_name, w.email, w.is_active, w.user_id
    from public.employees w
   where w.deleted_at is null
     and ((v_entity is not null and w.subcontractor_entity_id = v_entity)
          or w.id in (select public._my_space_worker_ids()))
   order by w.full_name;
end; $$;
revoke all on function public.get_my_space_workers() from public, anon;
grant execute on function public.get_my_space_workers() to authenticated;

create or replace function public.get_my_space()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare v_entity uuid := public._my_space_entity(); e public.business_entities;
begin
  if v_entity is null then return null; end if;
  select * into e from public.business_entities where id = v_entity;
  return jsonb_build_object(
    'entity_id', e.id, 'name', coalesce(e.trading_name, e.legal_name), 'status', e.status, 'space_activated_at', e.space_activated_at,
    'clients', (select count(*) from ndis.provider_allocations pa where pa.provider_id = e.provider_id and pa.status = 'active'),
    'workers', (select count(*) from public.employees w where w.subcontractor_entity_id = e.id and w.is_active and w.deleted_at is null),
    'upcoming_shifts', (select count(*) from public.client_shifts s where s.subcontractor_entity_id = e.id and s.shift_date >= current_date
                          and s.status not in ('cancelled', 'completed')));
end; $$;
revoke all on function public.get_my_space() from public, anon;
grant execute on function public.get_my_space() to authenticated;

-- Client data for the space: the same narrow column set the old mirror client carried, never the PRTCAS row.
create or replace function public.get_my_space_clients()
returns table(client_id uuid, name text, segment text, suburb text, state text, status text, allocated_at timestamptz, has_location boolean)
language plpgsql stable security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare v_entity uuid := public._my_space_entity(); v_provider uuid;
begin
  if v_entity is null then return; end if;
  select provider_id into v_provider from public.business_entities where id = v_entity;
  return query
  select c.id, c.name, c.segment::text, c.city, c.state, c.status::text, pa.allocated_at, (c.latitude is not null and c.longitude is not null)
    from ndis.provider_allocations pa join public.clients c on c.id = pa.participant_id and c.deleted_at is null
   where pa.provider_id = v_provider and pa.status = 'active'
   order by c.name;
end; $$;
revoke all on function public.get_my_space_clients() from public, anon;
grant execute on function public.get_my_space_clients() to authenticated;

create or replace function public.get_my_space_shifts(_from date default null)
returns table(id uuid, client_id uuid, client_name text, employee_id uuid, worker_name text, shift_date date, start_time time, end_time time,
              status text, service_type text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_space_entity();
begin
  if v_entity is null then return; end if;
  return query
  select s.id, s.client_id, c.name, s.employee_id, w.full_name, s.shift_date, s.start_time::time, s.end_time::time, s.status::text, s.service_type::text
    from public.client_shifts s
    join public.clients c on c.id = s.client_id
    left join public.employees w on w.id = s.employee_id
   where s.subcontractor_entity_id = v_entity and s.shift_date >= coalesce(_from, current_date - 60)
   order by s.shift_date, s.start_time
   limit 500;
end; $$;
revoke all on function public.get_my_space_shifts(date) from public, anon;
grant execute on function public.get_my_space_shifts(date) to authenticated;

-- Onboard client from a space: the request belongs to PRTCAS (entity's tenant), exactly as before.
create or replace function public._my_onboarding_subcontractor()
returns uuid language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(public._my_subcontractor_entity(), public._my_space_entity());
$$;
revoke all on function public._my_onboarding_subcontractor() from public, anon, authenticated;

create or replace function public.submit_sub_client_onboarding(
  _client_name text, _funding text, _service text, _schedule text default null, _funding_detail text default null,
  _email text default null, _phone text default null, _date_of_birth date default null, _address text default null,
  _document_path text default null, _notes text default null, _request_id uuid default null
) returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_onboarding_subcontractor(); v_tenant uuid; v_status text;
        v_id uuid := coalesce(_request_id, gen_random_uuid()); v_name text;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_entity is null then raise exception 'not_authorised'; end if;
  select b.tenant_id, b.status, coalesce(b.trading_name, b.legal_name) into v_tenant, v_status, v_name
    from public.business_entities b where b.id = v_entity;
  if v_status <> 'active' then raise exception 'subcontractor_not_active'; end if;
  if _document_path is not null and _document_path not like v_entity::text || '/' || v_id::text || '/%' then
    raise exception 'invalid_file_path';
  end if;
  insert into public.sub_client_onboarding_requests (id, entity_id, tenant_id, client_name, email, phone, date_of_birth, address,
    funding, funding_detail, service, schedule, document_path, notes, created_by)
  values (v_id, v_entity, v_tenant, btrim(_client_name), nullif(lower(btrim(_email)), ''), nullif(btrim(_phone), ''), _date_of_birth,
    nullif(btrim(_address), ''), _funding, nullif(btrim(_funding_detail), ''), btrim(_service), nullif(btrim(_schedule), ''),
    _document_path, nullif(btrim(_notes), ''), v_uid);

  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select distinct v_tenant, ur.user_id, 'Subcontractor client to activate',
         format('%s asked to onboard %s — verify funding and activate.', coalesce(v_name, 'A subcontractor'), btrim(_client_name)),
         'info', '/portals?tab=sub'
    from public.user_roles ur join public.profiles p on p.id = ur.user_id
   where p.tenant_id = v_tenant and ur.role in ('manager'::app_role, 'company_admin'::app_role);
  return v_id;
end; $$;

create or replace function public.withdraw_sub_client_onboarding(_request_id uuid)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  update public.sub_client_onboarding_requests r set status = 'withdrawn', updated_at = now()
   where r.id = _request_id and r.status = 'submitted' and r.entity_id = public._my_onboarding_subcontractor();
  if not found then raise exception 'not_authorised'; end if;
end; $$;

-- ── 4. approval activates the space; no tenant for a care-provider subcontractor ─────────────────
create or replace function public.activate_subcontractor_space(_entity_id uuid)
returns void language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
begin
  perform public.ensure_provider_link(_entity_id);
  update public.business_entities set space_activated_at = coalesce(space_activated_at, now()), updated_at = now()
   where id = _entity_id and entity_type = 'provider' and own_tenant_id is null;
end; $$;
revoke all on function public.activate_subcontractor_space(uuid) from public, anon, authenticated;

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

-- provision_subcontractor_workspace no longer mints a tenant for a care-provider subcontractor.
create or replace function public.provision_subcontractor_workspace(_entity_id uuid)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $function$
declare v_ent public.business_entities; v_new_tenant uuid; v_slug text; v_name text; m record;
begin
  select * into v_ent from public.business_entities where id = _entity_id;
  if v_ent.id is null then raise exception 'entity_not_found'; end if;

  perform public.ensure_provider_link(_entity_id);
  select provider_id into v_ent.provider_id from public.business_entities where id = _entity_id;

  if v_ent.own_tenant_id is not null then return v_ent.own_tenant_id; end if;
  if v_ent.entity_type = 'provider' then
    raise exception 'subcontractor_space_no_tenant: a PRTCAS subcontractor works in a PRTCAS-managed space and gets no tenant of its own (BR-1); a tenant is created only when it leaves through the 30-day exit'
      using errcode = 'check_violation';
  end if;

  v_name := coalesce(nullif(btrim(v_ent.trading_name), ''), v_ent.legal_name, 'Subcontractor');
  v_slug := left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || left(replace(gen_random_uuid()::text, '-', ''), 8);

  insert into public.tenants (name, slug, plan) values (v_name, v_slug, 'professional') returning id into v_new_tenant;
  update public.business_entities set own_tenant_id = v_new_tenant, updated_at = now() where id = _entity_id;
  insert into public.tenant_capabilities (tenant_id, capability, enabled, enabled_at) values (v_new_tenant, 'care.ndis', true, now());
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_new_tenant, 'payroll', true)
  on conflict (tenant_id, module_id) do update set is_enabled = true;

  for m in select bem.user_id from public.business_entity_members bem
           where bem.entity_id = _entity_id and bem.active and bem.role in ('owner','admin')
  loop
    update public.profiles set tenant_id = v_new_tenant, updated_at = now() where id = m.user_id and tenant_id is null;
    insert into public.user_roles (user_id, role) values (m.user_id, 'company_admin') on conflict (user_id, role) do nothing;
  end loop;

  for m in select pe.participant_id from public.participant_engagements pe where pe.entity_id = _entity_id and pe.status = 'active'
  loop perform public.ensure_mirror_client(m.participant_id, v_new_tenant); end loop;
  return v_new_tenant;
end; $function$;
revoke all on function public.provision_subcontractor_workspace(uuid) from public, anon, authenticated;

-- ── 5. the coordination unlock covers a space's own workers in the PRTCAS tenant ─────────────────
create or replace function public.tg_subcontractor_coordination_unlock()
returns trigger language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid; v_n int;
begin
  if tg_table_name = 'coordinator_assignments' then
    if tg_op = 'UPDATE' and not (old.ended_at is not null and new.ended_at is null) then return new; end if;
  else
    if tg_op = 'UPDATE' and not (old.revoked_at is not null and new.revoked_at is null) then return new; end if;
  end if;
  v_entity := coalesce(public._subcontractor_for_workspace(new.tenant_id),        -- legacy own-tenant workspace
                       (select w.subcontractor_entity_id from public.employees w   -- a space worker in the PRTCAS tenant
                         where w.tenant_id = new.tenant_id and w.user_id = new.user_id and w.subcontractor_entity_id is not null
                           and w.deleted_at is null limit 1));
  if v_entity is null then return new; end if;   -- ordinary in-house coordination: unchanged
  v_n := public._subcontractor_onboarded_client_count(v_entity);
  if v_n < 5 then
    raise exception 'subcontractor_coordination_locked: in-house coordination unlocks once 5 clients you onboarded are active under PRTCAS (you have %).', v_n
      using errcode = 'check_violation';
  end if;
  return new;
end; $$;

-- ── 6. leaving PRTCAS from a space: the tenant is created at the end of the notice ───────────────
alter table public.subcontractor_transitions alter column workspace_tenant_id drop not null;

create or replace function public.subcontractor_declare_registration(_entity_id uuid, _program text, _registration_number text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); e public.business_entities; t public.subcontractor_transitions; v_match jsonb; v_auto boolean;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if not public._is_subcontractor_admin(_entity_id, v_uid) then raise exception 'not_authorised'; end if;
  if _program not in ('ndis', 'aged_care') then raise exception 'invalid_program'; end if;
  if coalesce(btrim(_registration_number), '') = '' then raise exception 'registration_number_required'; end if;
  select * into e from public.business_entities where id = _entity_id for update;
  if e.entity_type is distinct from 'provider' or e.exited_at is not null or e.status <> 'active' then
    raise exception 'not_an_operating_subcontractor';
  end if;
  if exists (select 1 from public.subcontractor_transitions x where x.entity_id = _entity_id and x.status in ('declared', 'verified', 'notice')) then
    raise exception 'transition_already_open';
  end if;

  v_match := public._register_match(_program, _registration_number);
  v_auto := coalesce((v_match->>'found')::boolean, false) and v_match->>'status' = 'registered';
  insert into public.subcontractor_transitions (entity_id, workspace_tenant_id, program, registration_number, status, register_match,
                                                verification_method, declared_by, verified_at)
  values (_entity_id, e.own_tenant_id, _program, btrim(_registration_number), case when v_auto then 'verified' else 'declared' end, v_match,
          case when v_auto then 'register_auto' end, v_uid, case when v_auto then now() end)
  returning * into t;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (e.tenant_id, v_uid, 'br1_transition_declared', 'subcontractor_transitions', t.id,
          jsonb_build_object('entity_id', _entity_id, 'program', _program, 'registration_number', t.registration_number,
                             'auto_verified', v_auto, 'register_match', v_match));
  perform public._notify_subcontractor_transition(t, 'Subcontractor declared a registration',
    case when v_auto then 'Registration ' || t.registration_number || ' matched the register. Choose a plan to start the 30-day notice to leave PRTCAS.'
         else 'Registration ' || t.registration_number || ' was declared and is awaiting PRTCAS verification.' end);
  return jsonb_build_object('transition_id', t.id, 'status', t.status, 'register_match', v_match);
end; $$;

create or replace function public.get_my_subcontractor_transition()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); e public.business_entities; t public.subcontractor_transitions;
begin
  if v_uid is null then return null; end if;
  select b.* into e from public.business_entities b
    join public.business_entity_members m on m.entity_id = b.id and m.user_id = v_uid and m.active and m.role in ('owner', 'admin')
   where b.entity_type = 'provider'
     and (b.own_tenant_id is null or b.own_tenant_id = public.get_user_tenant_id(v_uid))
   order by b.created_at limit 1;
  if e.id is null then return null; end if;
  select * into t from public.subcontractor_transitions where entity_id = e.id order by declared_at desc limit 1;
  return jsonb_build_object('entity_id', e.id, 'entity_status', e.status, 'exited_at', e.exited_at,
                            'transition', case when t.id is null then null else to_jsonb(t) end);
end; $$;

create or replace function public.complete_due_subcontractor_transitions()
returns integer language plpgsql volatile security definer set search_path to 'public', 'ndis', 'pg_catalog' as $$
declare t public.subcontractor_transitions; e public.business_entities; v_n int := 0; v_platform uuid := public._prtcas_tenant_id();
        v_ws uuid; v_name text; m record; v_released int;
begin
  for t in select * from public.subcontractor_transitions where status = 'notice' and notice_ends_at <= now() for update skip locked loop
    select * into e from public.business_entities where id = t.entity_id for update;
    v_ws := e.own_tenant_id;

    -- A space subcontractor gets its tenant now — and only now — on the plan it chose.
    if v_ws is null then
      v_name := coalesce(nullif(btrim(e.trading_name), ''), e.legal_name);
      insert into public.tenants (name, slug, plan)
      values (v_name, left(regexp_replace(lower(v_name), '[^a-z0-9]+', '-', 'g'), 40) || '-' || left(replace(gen_random_uuid()::text, '-', ''), 8),
              t.plan_code::public.subscription_plan)
      returning id into v_ws;
      update public.business_entities set own_tenant_id = v_ws, updated_at = now() where id = e.id;
      insert into public.tenant_capabilities (tenant_id, capability, enabled, enabled_at)
      values (v_ws, case t.program when 'ndis' then 'care.ndis' else 'care.aged_care' end, true, now())
      on conflict do nothing;
      -- its people move with it: owners/admins run the new tenant…
      for m in select bem.user_id from public.business_entity_members bem where bem.entity_id = e.id and bem.active and bem.role in ('owner', 'admin') loop
        update public.profiles set tenant_id = v_ws, updated_at = now() where id = m.user_id and (tenant_id is null or tenant_id = v_platform);
        insert into public.user_roles (user_id, role) values (m.user_id, 'company_admin') on conflict (user_id, role) do nothing;
      end loop;
      -- …and its active workers are copied there (the PRTCAS-held rows stay, deactivated, with their history).
      for m in select w.* from public.employees w where w.subcontractor_entity_id = e.id and w.is_active and w.deleted_at is null loop
        insert into public.employees (tenant_id, user_id, full_name, email, department, is_active)
        values (v_ws, m.user_id, m.full_name, m.email, m.department, true);
        update public.employees set is_active = false, updated_at = now() where id = m.id;
        if m.user_id is not null then
          update public.profiles set tenant_id = v_ws, updated_at = now() where id = m.user_id and tenant_id = v_platform;
        end if;
      end loop;
      update public.subcontractor_transitions set workspace_tenant_id = v_ws where id = t.id returning * into t;
    end if;
    -- Its upcoming PRTCAS shifts are released for PRTCAS to re-roster: the clients stay with PRTCAS.
    update public.client_shifts set employee_id = null, subcontractor_entity_id = null, updated_at = now()
     where subcontractor_entity_id = e.id and shift_date >= current_date and status not in ('cancelled', 'completed');
    get diagnostics v_released = row_count;

    update public.business_entities set status = 'exited', exited_at = now(), updated_at = now() where id = e.id;
    update public.tenant_registrations
       set status = case when program = t.program then 'registered' else 'unregistered' end,
           registration_number = case when program = t.program then t.registration_number end,
           umbrella_tenant_id = null,
           verified_at = case when program = t.program then coalesce(t.verified_at, now()) end,
           verified_by = case when program = t.program then t.verified_by end,
           verification_method = case when program = t.program then t.verification_method end,
           register_match = case when program = t.program then t.register_match else register_match end,
           updated_at = now()
     where tenant_id = v_ws;
    update public.tenants set plan = t.plan_code::public.subscription_plan, updated_at = now() where id = v_ws;
    perform public._notify_subcontractor_clients(e.id, 'Your provider has left PRTCAS',
      'A provider that supported you through PRTCAS has now left PRTCAS. PRTCAS will arrange your ongoing supports.');
    if e.provider_id is not null then
      update ndis.provider_allocations set status = 'ended', ended_at = now(),
             notes = left(coalesce(notes || ' · ', '') || 'Ended: provider left PRTCAS (BR-1 transition)', 2000)
       where provider_id = e.provider_id and status = 'active';
      update ndis.providers set status = 'offboarded', updated_at = now() where id = e.provider_id;
    end if;
    update public.subcontractor_transitions set status = 'completed', completed_at = now() where id = t.id returning * into t;
    insert into public.audit_logs (tenant_id, action, entity_type, entity_id, new_data)
    values (v_platform, 'br1_transition_completed', 'subcontractor_transitions', t.id,
            jsonb_build_object('entity_id', e.id, 'workspace_tenant_id', v_ws, 'tenant_created_at_exit', e.own_tenant_id is null,
                               'plan_code', t.plan_code, 'program', t.program, 'registration_number', t.registration_number,
                               'shifts_released_to_prtcas', v_released));
    perform public._notify_subcontractor_transition(t, 'Moved to your own tenancy',
      'The 30-day notice has ended. This business now operates on its own tenancy and registration, on the ' || initcap(t.plan_code) || ' plan, and is no longer a PRTCAS subcontractor.');
    v_n := v_n + 1;
  end loop;
  return v_n;
end; $$;
