-- Auditor (Tier 1) portal gaps: evidence pack, server-side dashboard, incident register.
--
-- 1. The Auditor Portal dashboard computed its compliance score, SLA breaches and totals in the
--    browser from the latest 200 shifts, AFTER the Shifts tab's client/worker filters — so the
--    "compliance score" silently changed with a filter and never covered the whole tenant.
--    auditor_dashboard_summary() counts every shift of the audited tenant on the server.
-- 2. Evidence pack: the design's "Compliance evidence pack · Screening & qualification audit ·
--    Shift-record sample (n=50)" existed only on the PRTCAS-only Audit Reports page. The auditor —
--    the person the pack is for — had no way to compile it. The pack data now comes from shared
--    internal helpers (_audit_pack_data, _audit_shift_sample, _audit_screening_rows) used by both
--    the PRTCAS functions (unchanged behaviour) and new auditor_* wrappers that take the tenant
--    from the auditor's live assignment (module-gated, like every other auditor read).
-- 3. Incident register: auditors saw only an open/resolved count. auditor_list_incidents() returns
--    the tenant's incidents with the statutory notification timeline (due / notified / reference).
-- 4. auditor_record_export accepts the new export kinds, so every evidence file is logged and
--    watermarked like the existing exports.
--
-- No new tables. Read functions are STABLE; the sample (random()) and anything writing is VOLATILE.
-- SECURITY DEFINER functions pin search_path.

-- ── shared internals (not callable by clients) ─────────────────────────────────────────────────

create or replace function public._audit_pack_data(_tenant uuid, _from date, _to date)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
declare v_shifts int; v_noted int; v_open_inc int; v_workers int; v_current int; v_expiring int; v_chain jsonb;
begin
  if _from is null or _to is null or _to < _from then raise exception 'invalid_period'; end if;
  select count(*), count(*) filter (where coalesce(btrim(s.notes), '') <> '' or exists (
           select 1 from public.shift_notes sn where sn.shift_id = s.id))
    into v_shifts, v_noted
    from public.client_shifts s
   where s.tenant_id = _tenant and s.status = 'completed' and s.shift_date between _from and _to;
  select count(*) into v_open_inc from public.incidents x
   where x.tenant_id = _tenant and x.created_at::date <= _to and coalesce(x.status, 'open') not in ('closed', 'resolved');
  select count(*), count(*) filter (where not exists (
           select 1 from public.employee_qualifications q
            where q.employee_id = e.id and q.deleted_at is null and q.expiry_date < current_date))
    into v_workers, v_current
    from public.employees e where e.tenant_id = _tenant and coalesce(e.is_active, true) and e.deleted_at is null;
  select count(*) into v_expiring from public.employee_qualifications q
   join public.employees e on e.id = q.employee_id
   where e.tenant_id = _tenant and coalesce(e.is_active, true) and e.deleted_at is null and q.deleted_at is null
     and q.expiry_date between current_date and current_date + 60;
  select jsonb_build_object('verified_ok', a.verified_ok, 'anchored_at', a.anchored_at, 'hashed_entries', a.hashed_entries)
    into v_chain from public.audit_chain_anchors a where a.tenant_id = _tenant order by a.anchored_at desc limit 1;
  return jsonb_build_object('shifts', v_shifts, 'shifts_with_notes', v_noted, 'open_incidents', v_open_inc,
    'active_workers', v_workers, 'workers_current', v_current, 'qualifications_expiring_60d', v_expiring, 'chain', v_chain,
    'from', _from, 'to', _to);
end $$;
revoke all on function public._audit_pack_data(uuid, date, date) from public, anon, authenticated;

create or replace function public._audit_shift_sample(_tenant uuid, _from date, _to date, _n integer)
returns table(shift_id uuid, shift_date date, client_name text, worker_name text, has_note boolean,
              checked_in boolean, in_geofence boolean, billed boolean)
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
begin
  if _from is null or _to is null or _to < _from then raise exception 'invalid_period'; end if;
  return query
  select s.id, s.shift_date, c.name::text, e.full_name::text,
         (coalesce(btrim(s.notes), '') <> '' or exists (select 1 from public.shift_notes sn where sn.shift_id = s.id)),
         exists (select 1 from public.client_attendance ca where ca.shift_id = s.id and ca.check_in is not null),
         exists (select 1 from public.client_attendance ca where ca.shift_id = s.id and ca.is_within_geofence),
         public.shift_invoice_id(s.id) is not null
           or exists (select 1 from public.ndis_claims nc where nc.shift_id = s.id)
    from public.client_shifts s
    left join public.clients c on c.id = s.client_id
    left join public.employees e on e.id = s.employee_id
   where s.tenant_id = _tenant and s.status = 'completed' and s.shift_date between _from and _to
   order by random()
   limit greatest(1, least(coalesce(_n, 50), 200));
end $$;
revoke all on function public._audit_shift_sample(uuid, date, date, integer) from public, anon, authenticated;

create or replace function public._audit_screening_rows(_tenant uuid)
returns table(worker_name text, qualification_type text, qualification_number text, expiry_date date,
              verified boolean, standing text)
language sql stable security definer set search_path = public, pg_catalog
as $$
  select e.full_name::text, q.qualification_type::text, q.qualification_number::text, q.expiry_date::date,
         q.verified_at is not null,
         case when q.id is null then 'no qualifications recorded'
              when q.expiry_date is null then 'no expiry'
              when q.expiry_date < current_date then 'expired'
              when q.expiry_date <= current_date + 60 then 'expiring within 60 days'
              else 'current' end::text
    from public.employees e
    left join public.employee_qualifications q on q.employee_id = e.id and q.deleted_at is null
   where e.tenant_id = _tenant and coalesce(e.is_active, true) and e.deleted_at is null
   order by e.full_name, q.expiry_date nulls last;
$$;
revoke all on function public._audit_screening_rows(uuid) from public, anon, authenticated;

-- PRTCAS on-screen pack: same result as before, now from the shared helper.
create or replace function public.prtcas_audit_pack(_tenant uuid, _from date, _to date)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
begin
  perform public._require_prtcas();
  return public._audit_pack_data(_tenant, _from, _to);
end $$;

-- ── Tier 1 auditor reads ───────────────────────────────────────────────────────────────────────

create or replace function public.auditor_dashboard_summary()
returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
declare a public.auditor_assignments; v jsonb; v_inc jsonb; v_ovr int; v_esc int;
begin
  a := public._auditor_require_live();
  select jsonb_build_object(
    'total_shifts', count(*),
    'completed_shifts', count(*) filter (where s.status = 'completed'),
    'compliant_shifts', count(*) filter (where s.compliance_status = 'completed'),
    'non_compliant_completed', count(*) filter (where s.status = 'completed' and coalesce(s.compliance_status, 'draft') <> 'completed'),
    'late_records', count(*) filter (where s.end_time is not null and s.updated_at is not null
                                       and s.updated_at > ((s.shift_date + s.end_time) at time zone coalesce(t.timezone, 'Australia/Sydney')) + interval '2 hours'),
    'failed_syncs', count(*) filter (where s.sync_status = 'failed'),
    'first_shift', min(s.shift_date), 'last_shift', max(s.shift_date))
    into v
    from public.client_shifts s
    join public.tenants t on t.id = s.tenant_id
   where s.tenant_id = a.tenant_id;
  select jsonb_build_object(
    'open', count(*) filter (where coalesce(i.status, 'open') not in ('closed', 'resolved')),
    'resolved', count(*) filter (where i.status in ('closed', 'resolved')),
    'reportable', count(*) filter (where i.reportable_category is not null),
    'notification_overdue', count(*) filter (where i.notification_due_at is not null and i.notified_at is null and i.notification_due_at < now()))
    into v_inc
    from public.incidents i where i.tenant_id = a.tenant_id;
  select count(*) into v_ovr from public.compliance_overrides o where o.tenant_id = a.tenant_id;
  select count(*) into v_esc from public.system_escalations e where e.tenant_id = a.tenant_id and e.resolved_at is null;
  return v || jsonb_build_object('incidents', v_inc, 'overrides', v_ovr, 'open_escalations', v_esc, 'computed_at', now(),
                                 'tenant_name', (select t.name from public.tenants t where t.id = a.tenant_id));
end $$;
revoke all on function public.auditor_dashboard_summary() from public, anon;
grant execute on function public.auditor_dashboard_summary() to authenticated;

create or replace function public.auditor_evidence_pack(_from date, _to date)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
declare a public.auditor_assignments;
begin
  a := public._auditor_require_live();
  return public._audit_pack_data(a.tenant_id, _from, _to);
end $$;
revoke all on function public.auditor_evidence_pack(date, date) from public, anon;
grant execute on function public.auditor_evidence_pack(date, date) to authenticated;

create or replace function public.auditor_shift_sample(_from date, _to date, _n integer default 50)
returns table(shift_id uuid, shift_date date, client_name text, worker_name text, has_note boolean,
              checked_in boolean, in_geofence boolean, billed boolean)
language plpgsql volatile security definer set search_path = public, pg_catalog
as $$
declare a public.auditor_assignments;
begin
  a := public._auditor_require_live();
  return query select * from public._audit_shift_sample(a.tenant_id, _from, _to, _n);
end $$;
revoke all on function public.auditor_shift_sample(date, date, integer) from public, anon;
grant execute on function public.auditor_shift_sample(date, date, integer) to authenticated;

create or replace function public.auditor_screening_audit()
returns table(worker_name text, qualification_type text, qualification_number text, expiry_date date,
              verified boolean, standing text)
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
declare a public.auditor_assignments;
begin
  a := public._auditor_require_live();
  return query select * from public._audit_screening_rows(a.tenant_id);
end $$;
revoke all on function public.auditor_screening_audit() from public, anon;
grant execute on function public.auditor_screening_audit() to authenticated;

create or replace function public.auditor_list_incidents(_limit integer default 500)
returns table(incident_id uuid, occurred_at timestamptz, reported_at timestamptz, client_name text,
              incident_type text, severity text, status text, reportable_category text,
              notification_due_at timestamptz, notified_at timestamptz, commission_reference text,
              description text, resolution_date timestamptz)
language plpgsql stable security definer set search_path = public, pg_catalog
as $$
declare a public.auditor_assignments;
begin
  a := public._auditor_require_live();
  return query
    select i.id, coalesce(i.occurred_at, i.created_at), i.reported_at, c.name::text,
           i.incident_type::text, i.severity::text, coalesce(i.status, 'open')::text, i.reportable_category::text,
           i.notification_due_at, i.notified_at, i.commission_reference::text,
           left(coalesce(i.description, ''), 500), i.resolution_date::timestamptz
      from public.incidents i
      left join public.clients c on c.id = i.client_id
     where i.tenant_id = a.tenant_id
     order by coalesce(i.occurred_at, i.created_at) desc
     limit greatest(1, least(coalesce(_limit, 500), 2000));
end $$;
revoke all on function public.auditor_list_incidents(integer) from public, anon;
grant execute on function public.auditor_list_incidents(integer) to authenticated;

-- ── export kinds ───────────────────────────────────────────────────────────────────────────────
create or replace function public.auditor_record_export(_export_kind text, _row_count integer, _file_name text default null)
returns table(export_ref uuid, auditor_name text, auditor_email text, tenant_name text, exported_at timestamptz)
language plpgsql volatile security definer set search_path = public, pg_catalog, auth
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
  if _export_kind is null or _export_kind not in ('shifts', 'audit_log', 'audit_history', 'participant_record', 'app_download',
                                                  'evidence_pack', 'shift_sample', 'screening_audit', 'incidents') then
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
