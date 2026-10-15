-- Access & roles → Tier 2: "Payment release, restricted-status changes and AUDIT EXPORTS require a
-- second factor + a second Tier 2 approver." Payment release and restricted status were enforced
-- (20260928130000); audit exports were not — the PRTCAS Audit Reports page downloaded the evidence
-- pack, the screening audit and the shift sample on one click, and the audit log had no export.
--
-- While the platform dual-factor policy is ON (the default), every audit export now needs:
--   1. a request by a PRTCAS operator signed in at MFA level (aal2),
--   2. approval by a DIFFERENT PRTCAS operator, also at aal2,
--   3. the export itself run by the requester at aal2 within 24 hours of approval, for exactly the
--      tenant, kind and period that were approved.
-- With the policy OFF, a request is approved on creation (recorded as such). Every export — either
-- way — writes an 'audit_export' entry to the exported tenant's audit log.
--
-- The existing export functions (prtcas_shift_sample, prtcas_screening_audit) keep their
-- signatures and consume an approved request; the evidence pack and the audit log get export
-- functions of their own (prtcas_export_audit_pack, prtcas_export_audit_log). The on-screen views
-- (prtcas_audit_pack, prtcas_audit_log) are unchanged — looking is not exporting.

create table if not exists public.audit_export_requests (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references public.tenants(id) on delete cascade,
  kind          text not null check (kind in ('evidence_pack', 'shift_sample', 'screening_audit', 'audit_log')),
  period_from   date,
  period_to     date,
  reason        text not null check (length(btrim(reason)) between 3 and 500),
  requested_by  uuid not null,
  requested_at  timestamptz not null default now(),
  status        text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'expired')),
  decided_by    uuid,
  decided_at    timestamptz,
  decision_note text,
  auto_approved boolean not null default false,
  expires_at    timestamptz,
  export_count  integer not null default 0,
  last_export_at timestamptz,
  check ((period_from is null) = (period_to is null)),
  check (period_to is null or period_to >= period_from)
);
create index if not exists idx_audit_export_requests_status on public.audit_export_requests (status, requested_at desc);
create index if not exists idx_audit_export_requests_requester on public.audit_export_requests (requested_by, requested_at desc);

alter table public.audit_export_requests enable row level security;
drop policy if exists audit_export_requests_prtcas_read on public.audit_export_requests;
create policy audit_export_requests_prtcas_read on public.audit_export_requests
  for select to authenticated using (public.is_prtcas_operator(auth.uid()));
-- Writes only through the functions below.
revoke insert, update, delete on public.audit_export_requests from anon, authenticated;
select public._attach_auditor_write_block();

-- PRTCAS operators other than _except (for the approval notification).
create or replace function public._prtcas_operator_ids(_except uuid)
returns setof uuid
language sql stable security definer set search_path = public, pg_catalog
as $$
  select distinct ur.user_id from public.user_roles ur
   where ur.user_id is distinct from _except
     and ur.role in ('platform_admin'::app_role, 'company_admin'::app_role)
     and public.is_prtcas_operator(ur.user_id);
$$;
revoke all on function public._prtcas_operator_ids(uuid) from public, anon, authenticated;

create or replace function public.prtcas_request_audit_export(_tenant uuid, _kind text, _from date, _to date, _reason text)
returns uuid
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v_uid uuid := public._require_prtcas(); v_id uuid; v_dual boolean := public._dual_factor_on(); v_tname text; v_op uuid;
begin
  if _kind is null or _kind not in ('evidence_pack', 'shift_sample', 'screening_audit', 'audit_log') then
    raise exception 'invalid_export_kind';
  end if;
  select t.name into v_tname from public.tenants t where t.id = _tenant;
  if v_tname is null then raise exception 'not_found'; end if;
  if _kind = 'screening_audit' then
    _from := null; _to := null;                    -- a point-in-time register, not a period
  elsif _from is null or _to is null or _to < _from then
    raise exception 'invalid_period';
  end if;
  if coalesce(length(btrim(_reason)), 0) < 3 then raise exception 'reason_required'; end if;
  if v_dual and not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;

  insert into public.audit_export_requests (tenant_id, kind, period_from, period_to, reason, requested_by,
                                            status, auto_approved, decided_at, decision_note, expires_at)
  values (_tenant, _kind, _from, _to, btrim(_reason), v_uid,
          case when v_dual then 'pending' else 'approved' end, not v_dual,
          case when v_dual then null else now() end,
          case when v_dual then null else 'Dual-factor override is off — no second approver required' end,
          case when v_dual then null else now() + interval '24 hours' end)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_tenant, v_uid, 'audit_export_requested', 'audit_export_requests', v_id,
          jsonb_build_object('kind', _kind, 'from', _from, 'to', _to, 'auto_approved', not v_dual));

  if v_dual then
    for v_op in select * from public._prtcas_operator_ids(v_uid) loop
      insert into public.notifications (tenant_id, user_id, title, message, type, link)
      select public.get_user_tenant_id(v_op), v_op, 'Audit export awaiting second approval',
             replace(_kind, '_', ' ') || ' for ' || v_tname || ' — requested by '
               || coalesce((select p.full_name from public.profiles p where p.id = v_uid), 'a PRTCAS operator'),
             'approval', '/admin/audit-reports'
       where public.get_user_tenant_id(v_op) is not null;
    end loop;
  end if;
  return v_id;
end $$;
revoke all on function public.prtcas_request_audit_export(uuid, text, date, date, text) from public, anon;
grant execute on function public.prtcas_request_audit_export(uuid, text, date, date, text) to authenticated;

create or replace function public.prtcas_decide_audit_export(_id uuid, _approve boolean, _note text default null)
returns text
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v_uid uuid := public._require_prtcas(); r public.audit_export_requests; v_status text;
begin
  select * into r from public.audit_export_requests where id = _id for update;
  if r.id is null then raise exception 'not_found'; end if;
  if r.status <> 'pending' then raise exception 'not_pending'; end if;
  if r.requested_by = v_uid then raise exception 'second_approver_required' using errcode = '42501'; end if;
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if _approve is null then raise exception 'invalid'; end if;
  if not _approve and coalesce(length(btrim(_note)), 0) < 3 then raise exception 'reason_required'; end if;
  -- A request nobody decided within 7 days lapses rather than being approved stale. Returned (not
  -- raised) so the 'expired' status is kept: an exception would roll the update back.
  if r.requested_at < now() - interval '7 days' then
    update public.audit_export_requests set status = 'expired', decided_at = now() where id = _id;
    return 'expired';
  end if;
  v_status := case when _approve then 'approved' else 'declined' end;
  update public.audit_export_requests
     set status = v_status, decided_by = v_uid, decided_at = now(), decision_note = nullif(btrim(coalesce(_note, '')), ''),
         expires_at = case when _approve then now() + interval '24 hours' end
   where id = _id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'audit_export_' || v_status, 'audit_export_requests', r.id,
          jsonb_build_object('kind', r.kind, 'requested_by', r.requested_by));
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  select public.get_user_tenant_id(r.requested_by), r.requested_by,
         case when _approve then 'Audit export approved' else 'Audit export declined' end,
         replace(r.kind, '_', ' ') || case when _approve then ' — export within 24 hours' else coalesce(' — ' || btrim(_note), '') end,
         'approval', '/admin/audit-reports'
   where public.get_user_tenant_id(r.requested_by) is not null;
  return v_status;
end $$;
revoke all on function public.prtcas_decide_audit_export(uuid, boolean, text) from public, anon;
grant execute on function public.prtcas_decide_audit_export(uuid, boolean, text) to authenticated;

create or replace function public.prtcas_audit_exports(_limit integer default 50)
returns table(id uuid, tenant_id uuid, tenant_name text, kind text, period_from date, period_to date, reason text,
              requested_by uuid, requested_by_name text, requested_at timestamptz, status text,
              decided_by_name text, decided_at timestamptz, decision_note text, auto_approved boolean,
              expires_at timestamptz, export_count integer, last_export_at timestamptz,
              mine boolean, can_decide boolean, usable boolean)
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
declare v_uid uuid := public._require_prtcas();
begin
  return query
  select r.id, r.tenant_id, t.name::text, r.kind, r.period_from, r.period_to, r.reason,
         r.requested_by, coalesce(rp.full_name, 'PRTCAS operator')::text, r.requested_at,
         case when r.status = 'pending' and r.requested_at < now() - interval '7 days' then 'expired'
              when r.status = 'approved' and r.expires_at < now() then 'expired'
              else r.status end,
         dp.full_name::text, r.decided_at, r.decision_note, r.auto_approved, r.expires_at, r.export_count, r.last_export_at,
         r.requested_by = v_uid,
         r.status = 'pending' and r.requested_by <> v_uid and r.requested_at >= now() - interval '7 days',
         r.status = 'approved' and r.requested_by = v_uid and r.expires_at > now()
    from public.audit_export_requests r
    join public.tenants t on t.id = r.tenant_id
    left join public.profiles rp on rp.id = r.requested_by
    left join public.profiles dp on dp.id = r.decided_by
   order by r.requested_at desc
   limit greatest(1, least(coalesce(_limit, 50), 200));
end $$;
revoke all on function public.prtcas_audit_exports(integer) from public, anon;
grant execute on function public.prtcas_audit_exports(integer) to authenticated;

-- Gate used by every PRTCAS audit export. Raises unless the caller holds an approved, unexpired
-- request for exactly this export (and, with dual-factor on, is at aal2). Records the export.
create or replace function public._consume_audit_export(_kind text, _tenant uuid, _from date, _to date, _rows integer)
returns uuid
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); r public.audit_export_requests;
begin
  if public._dual_factor_on() and not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select * into r from public.audit_export_requests x
   where x.requested_by = v_uid and x.tenant_id = _tenant and x.kind = _kind and x.status = 'approved'
     and x.expires_at > now()
     and x.period_from is not distinct from _from and x.period_to is not distinct from _to
   order by x.decided_at desc limit 1
   for update;
  if r.id is null then raise exception 'export_needs_approval' using errcode = '42501'; end if;
  update public.audit_export_requests set export_count = export_count + 1, last_export_at = now() where id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_tenant, v_uid, 'audit_export', 'audit_export_requests', r.id,
          jsonb_build_object('kind', _kind, 'from', _from, 'to', _to, 'rows', greatest(coalesce(_rows, 0), 0),
                             'approved_by', r.decided_by, 'auto_approved', r.auto_approved));
  return r.id;
end $$;
revoke all on function public._consume_audit_export(text, uuid, date, date, integer) from public, anon, authenticated;

create or replace function public.prtcas_shift_sample(_tenant uuid, _from date, _to date, _n integer default 50)
returns table(shift_id uuid, shift_date date, client_name text, worker_name text, has_note boolean,
              checked_in boolean, in_geofence boolean, billed boolean)
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v_rows int;
begin
  perform public._require_prtcas();
  -- RETURN QUERY appends the rows; the gate runs after, and an exception there discards them.
  return query select * from public._audit_shift_sample(_tenant, _from, _to, _n);
  get diagnostics v_rows = row_count;
  perform public._consume_audit_export('shift_sample', _tenant, _from, _to, v_rows);
end $$;
revoke all on function public.prtcas_shift_sample(uuid, date, date, integer) from public, anon;
grant execute on function public.prtcas_shift_sample(uuid, date, date, integer) to authenticated;

create or replace function public.prtcas_screening_audit(_tenant uuid)
returns table(worker_name text, qualification_type text, qualification_number text, expiry_date date,
              verified boolean, standing text)
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v_rows int;
begin
  perform public._require_prtcas();
  return query select * from public._audit_screening_rows(_tenant);
  get diagnostics v_rows = row_count;
  perform public._consume_audit_export('screening_audit', _tenant, null, null, v_rows);
end $$;
revoke all on function public.prtcas_screening_audit(uuid) from public, anon;
grant execute on function public.prtcas_screening_audit(uuid) to authenticated;

create or replace function public.prtcas_export_audit_pack(_tenant uuid, _from date, _to date)
returns jsonb
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v jsonb;
begin
  perform public._require_prtcas();
  v := public._audit_pack_data(_tenant, _from, _to);
  perform public._consume_audit_export('evidence_pack', _tenant, _from, _to, 1);
  return v || jsonb_build_object('tenant_name', (select t.name from public.tenants t where t.id = _tenant));
end $$;
revoke all on function public.prtcas_export_audit_pack(uuid, date, date) from public, anon;
grant execute on function public.prtcas_export_audit_pack(uuid, date, date) to authenticated;

create or replace function public.prtcas_export_audit_log(_tenant uuid, _from date, _to date)
returns table(created_at timestamptz, actor text, action text, entity_type text, entity_id uuid,
              chain_seq bigint, entry_hash text, prev_hash text)
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare v_rows int;
begin
  perform public._require_prtcas();
  if _from is null or _to is null or _to < _from then raise exception 'invalid_period'; end if;
  select count(*) into v_rows from public.audit_logs a
   where a.tenant_id = _tenant and a.created_at >= _from and a.created_at < _to + 1;
  if v_rows > 50000 then raise exception 'period_too_large'; end if;
  perform public._consume_audit_export('audit_log', _tenant, _from, _to, v_rows);
  return query
  select a.created_at,
         coalesce((select p.full_name from public.profiles p where p.id = a.user_id), case when a.user_id is null then 'system' else 'user' end)::text,
         a.action::text, a.entity_type::text, a.entity_id, a.chain_seq, a.entry_hash, a.prev_hash
    from public.audit_logs a
   where a.tenant_id = _tenant and a.created_at >= _from and a.created_at < _to + 1
   order by a.chain_seq nulls last, a.created_at;
end $$;
revoke all on function public.prtcas_export_audit_log(uuid, date, date) from public, anon;
grant execute on function public.prtcas_export_audit_log(uuid, date, date) to authenticated;
