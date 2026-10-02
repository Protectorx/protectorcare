-- PR #44 owner decisions, round 3 ("3 yes 4 auditor read everything"):
--
--   3. The named colleague also gets an SMS when they are ASKED to swap, in addition to the in-app
--      notice. It goes through the same path as the outcome texts (20261002040400): a
--      shift_swap_notices row ('asked') per channel, sent by the shift-swap-sms edge function through
--      send-sms, with the same opt-out (notification_preferences shift_swap / sms → 'suppressed'), no
--      mobile number (→ 'no_contact'), tenant STOP list, retry and failure handling. The text carries
--      the day and time only and the requester's first name — never the requester's client, and not
--      the requester's free-text note (which could name one).
--
--   4. Tier 1 auditors can read worker uploads (document_compliance, including the worker's phone
--      uploads in the worker-documents bucket), read-only, within their live audit assignment's
--      tenant. The gate is the auditor portal's own helper (_auditor_require_live /
--      _auditor_live_assignment: assignment active or result_submitted, Auditor Portal module on).
--        * list_employee_documents_for_auditor(employee) — the auditor portal's Employees view;
--        * auditor_open_worker_document(document) — called by print-document with the auditor's JWT
--          before it signs the file; it refuses outside the assignment's tenant and writes an
--          'auditor_document_opened' entry to audit_logs for every open.
--      No write path is added: tick-off (verify_document_compliance) stays staff-only and the
--      trg_auditor_read_only trigger still refuses any auditor write; worker-documents storage keeps
--      no client write policy (auditor_no_insert/update/delete on storage.objects also apply).
--      Job applicants stay excluded from auditors (earlier owner decision): nothing here reads
--      public.applicants, and applicants_staff_only is untouched.

-- ── 3. the colleague is texted when asked ──────────────────────────────────────────────────────
alter table public.shift_swap_notices drop constraint if exists shift_swap_notices_event_check;
alter table public.shift_swap_notices add constraint shift_swap_notices_event_check
  check (event in ('asked', 'colleague_accepted', 'colleague_declined', 'approved', 'declined'));
comment on table public.shift_swap_notices is
  'How each shift-swap event reached each worker: the colleague being asked, and the outcomes. in_app (notifications row) and sms (sent by the shift-swap-sms edge function through send-sms). Written only by the swap functions and the edge function (service role). There is no push channel for the worker app.';

create or replace function public.worker_mobile_request_swap(
  _session_token text, _shift_id uuid, _target_employee_id uuid, _return_shift_id uuid default null, _note text default null
) returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare _session record; v_id uuid; v_req_first text; v_block text;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  if not public._swap_shift_ok(_session.employee_id, _shift_id, _session.tenant_id) then raise exception 'shift_not_swappable'; end if;
  if _target_employee_id is null or _target_employee_id = _session.employee_id
     or not exists (select 1 from public.employees e where e.id = _target_employee_id and e.tenant_id = _session.tenant_id
                     and coalesce(e.is_active, true) and e.deleted_at is null) then
    raise exception 'colleague_not_found';
  end if;
  if _return_shift_id is not null and not public._swap_shift_ok(_target_employee_id, _return_shift_id, _session.tenant_id) then
    raise exception 'return_shift_not_swappable';
  end if;
  if length(coalesce(_note, '')) > 500 then raise exception 'note_too_long'; end if;
  if exists (select 1 from public.shift_swap_requests r where r.status in ('pending_colleague', 'pending_manager')
              and (r.shift_id in (_shift_id, _return_shift_id) or r.return_shift_id in (_shift_id, _return_shift_id))) then
    raise exception 'swap_already_pending';
  end if;
  -- Refuse up front what acceptance or approval would refuse anyway.
  if public._swap_blocker(_target_employee_id, _shift_id, _return_shift_id) is not null then
    raise exception 'swap_blocked: that colleague isn''t available for this shift';
  end if;
  if _return_shift_id is not null then
    v_block := public._swap_blocker(_session.employee_id, _return_shift_id, _shift_id);
    if v_block is not null then raise exception 'swap_blocked: %', v_block; end if;
  end if;

  insert into public.shift_swap_requests (tenant_id, shift_id, requester_employee_id, target_employee_id, return_shift_id, note, status)
  values (_session.tenant_id, _shift_id, _session.employee_id, _target_employee_id, _return_shift_id, nullif(btrim(_note), ''), 'pending_colleague')
  returning id into v_id;

  select nullif(split_part(btrim(full_name), ' ', 1), '') into v_req_first from public.employees where id = _session.employee_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_session.tenant_id, (select user_id from public.employees where id = _session.employee_id), 'shift_swap_requested',
          'shift_swap_request', v_id, jsonb_build_object('shift_id', _shift_id, 'target_employee_id', _target_employee_id,
          'return_shift_id', _return_shift_id, 'via', 'worker_mobile'));
  -- The colleague answers first; managers hear about it only once they accept. App notice and text
  -- (unless opted out / no mobile): requester's first name, day and time only — no client, no note.
  perform public._swap_notify(v_id, 'asked', _target_employee_id, 'Shift swap request',
    coalesce(v_req_first, 'A colleague') || ' asked you to take ' || public._swap_shift_label(_shift_id)
      || coalesce(' in exchange for your ' || public._swap_shift_label(_return_shift_id), '')
      || '. Accept or decline in the worker app (Work › Roster).', 'info');
  perform public._kick_shift_swap_sms();
  return v_id;
end $$;
revoke all on function public.worker_mobile_request_swap(text, uuid, uuid, uuid, text) from public;
grant execute on function public.worker_mobile_request_swap(text, uuid, uuid, uuid, text) to anon, authenticated;

-- ── 4. auditors read worker uploads (read-only, assignment-scoped, every open logged) ──────────
create or replace function public.list_employee_documents_for_auditor(_employee_id uuid)
returns table(id uuid, document_type text, document_name text, issued_date date, expiry_date date, status text,
              source text, verified boolean, has_file boolean, file_bucket text, scan_status text, created_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare a public.auditor_assignments;
begin
  a := public._auditor_require_live();
  if not exists (select 1 from public.employees e where e.id = _employee_id and e.tenant_id = a.tenant_id and e.deleted_at is null) then
    raise exception 'employee not found' using errcode = 'P0002';
  end if;
  return query
  select d.id, d.document_type::text, d.document_name::text, d.issued_date, d.expiry_date, d.status::text,
         d.source::text, d.verified_at is not null, d.file_path is not null, d.file_bucket,
         (select s.scan_status::text from public.upload_scans s where s.bucket = d.file_bucket and s.path = d.file_path limit 1),
         d.created_at
    from public.document_compliance d
   where d.employee_id = _employee_id and d.tenant_id = a.tenant_id
   order by d.created_at desc, d.document_name;
end $$;
revoke all on function public.list_employee_documents_for_auditor(uuid) from public, anon;
grant execute on function public.list_employee_documents_for_auditor(uuid) to authenticated;

-- print-document calls this with the auditor's own JWT before it signs a document_compliance file:
-- no live assignment, module off, or another tenant's document → refused; otherwise the open is logged.
create or replace function public.auditor_open_worker_document(_document_id uuid)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare a public.auditor_assignments; d record;
begin
  a := public._auditor_require_live();
  select dc.id, dc.tenant_id, dc.employee_id, dc.file_bucket, dc.file_path, dc.document_type, dc.source
    into d from public.document_compliance dc
   where dc.id = _document_id and dc.tenant_id = a.tenant_id;
  if d.id is null then raise exception 'document not found' using errcode = 'P0002'; end if;
  if d.file_path is null then raise exception 'document_has_no_file' using errcode = 'P0002'; end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, auth.uid(), 'auditor_document_opened', 'document_compliance', d.id,
          jsonb_build_object('tier', 1, 'access', 'read_only', 'assignment_id', a.id, 'employee_id', d.employee_id,
                             'bucket', d.file_bucket, 'document_type', d.document_type, 'source', d.source));
  return jsonb_build_object('id', d.id, 'tenant_id', d.tenant_id, 'employee_id', d.employee_id, 'file_bucket', d.file_bucket);
end $$;
revoke all on function public.auditor_open_worker_document(uuid) from public, anon;
grant execute on function public.auditor_open_worker_document(uuid) to authenticated;

-- An auditor may log as themselves, but never forge the server-only auditor events — now including
-- the document-open entry above.
drop policy if exists auditor_audit_log_self_only on public.audit_logs;
create policy auditor_audit_log_self_only on public.audit_logs as restrictive for insert to authenticated
  with check (
    not public.current_user_is_auditor()
    or (user_id = auth.uid()
        and action not in ('auditor_export', 'auditor_consent_bypass', 'auditor_session_started', 'auditor_document_opened'))
  );
