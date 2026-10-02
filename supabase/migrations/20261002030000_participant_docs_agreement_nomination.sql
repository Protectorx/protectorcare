-- Participant & family gaps, round 3 (G7 documents + "request a copy", G8 accepting the service
-- agreement in the app, G19 the participant nominating a new family contact).
--
-- G7  Documents. client_documents gains shared_with_client: nothing a provider files is visible to
--     the participant until a staff member shares it (staff_set_document_shared — managers, admins
--     and the participant's assigned coordinators; a guard trigger stops a direct table write from
--     sharing around that audited path). mportal_documents lists what is shared with the
--     participant, or a full-access family contact (documents are not in the care-updates-only
--     consent scope). mportal_document_access is what the mportal-document-url edge function asks
--     before it signs a five-minute download link; every open is audit-logged.
--     portal_requests gains two kinds from the Desktop design's Portal Requests table:
--       document_copy     "Document access — NDIS plan copy": staff fulfil it by sharing a filed
--                         document (staff_fulfil_document_request) or decline it with a reason.
--       statement_resend  "Statement re-send — July": filed by mportal_request_statement_resend and
--                         auto-completed by the mportal-statement-resend edge function once the
--                         statement email is queued; if it cannot be emailed it stays pending for
--                         staff, who close it with staff_close_portal_request.
-- G8  The service agreement. send_service_agreement only notified; there was no way for the
--     participant to accept. mportal_agreement shows the sent (or signed) agreement — schedule of
--     supports, term and, where money is shared, prices and value. mportal_accept_agreement takes the
--     participant's typed full name and an explicit confirmation, writes an append-only acceptance
--     record (who, when, the IP and browser the request came from when the gateway passes them, and
--     a hash of exactly what was shown), marks the agreement signed (a signed variation supersedes
--     its parent, as record_service_agreement_signed does) and tells the provider.
-- G19 Nominating family. mportal_nominate_family files a pending contact (approval_status
--     'pending', inactive — no access). Staff approve or decline it (staff_decide_family_nomination,
--     on top of approve_family_request); once approved the participant is asked on their next
--     sign-in what to share (the existing consent screen), and staff send the login invite as for
--     any contact.

-- ── G7. documents ────────────────────────────────────────────────────────────────────────────────
alter table public.client_documents
  add column if not exists shared_with_client boolean not null default false,
  add column if not exists shared_at timestamptz,
  add column if not exists shared_by uuid;
create index if not exists client_documents_shared_idx on public.client_documents (client_id) where shared_with_client;

create or replace function public.tg_client_document_share_guard() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  if coalesce(current_setting('app.doc_share', true), '') = 'on' then return new; end if;
  if tg_op = 'INSERT' then
    new.shared_with_client := false; new.shared_at := null; new.shared_by := null;
  elsif new.shared_with_client is distinct from old.shared_with_client
        or new.shared_at is distinct from old.shared_at
        or new.shared_by is distinct from old.shared_by then
    raise exception 'use_staff_set_document_shared';
  end if;
  return new;
end; $$;
revoke all on function public.tg_client_document_share_guard() from public, anon, authenticated;
drop trigger if exists client_document_share_guard on public.client_documents;
create trigger client_document_share_guard before insert or update on public.client_documents
  for each row execute function public.tg_client_document_share_guard();

-- Who on the provider side may share a participant's documents with them.
create or replace function public._may_share_client_documents(_uid uuid, _tenant uuid, _client_id uuid)
returns boolean language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select _uid is not null and public.get_user_tenant_id(_uid) = _tenant and not public.current_user_is_auditor()
     and (public.has_role(_uid, 'manager'::app_role) or public.has_role(_uid, 'company_admin'::app_role)
          or exists (select 1 from public.coordinator_assignments ca
                      where ca.user_id = _uid and ca.client_id = _client_id and ca.is_active and ca.tenant_id = _tenant));
$$;
revoke all on function public._may_share_client_documents(uuid, uuid, uuid) from public, anon, authenticated;

-- A document a participant can be given: filed (not a "please upload" placeholder) and stored under
-- that participant's own folder.
create or replace function public._client_document_shareable(_d public.client_documents)
returns boolean language sql immutable set search_path to 'public', 'pg_catalog' as $$
  select coalesce(_d.status, '') <> 'requested' and nullif(btrim(coalesce(_d.file_path, '')), '') is not null
     and _d.file_path like 'client-docs/' || _d.tenant_id::text || '/' || _d.client_id::text || '/%';
$$;
revoke all on function public._client_document_shareable(public.client_documents) from public, anon, authenticated;

create or replace function public._set_document_shared(_doc_id uuid, _shared boolean, _by uuid)
returns public.client_documents language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare d public.client_documents;
begin
  perform set_config('app.doc_share', 'on', true);
  update public.client_documents
     set shared_with_client = _shared,
         shared_at = case when _shared then now() end,
         shared_by = case when _shared then _by end,
         updated_at = now()
   where id = _doc_id
  returning * into d;
  perform set_config('app.doc_share', 'off', true);
  return d;
end; $$;
revoke all on function public._set_document_shared(uuid, boolean, uuid) from public, anon, authenticated;

create or replace function public.staff_set_document_shared(_document_id uuid, _shared boolean)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); d public.client_documents;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select * into d from public.client_documents where id = _document_id for update;
  if d.id is null or d.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'document_not_found'; end if;
  if not public._may_share_client_documents(v_uid, d.tenant_id, d.client_id) then raise exception 'not_authorised'; end if;
  if coalesce(_shared, false) and not public._client_document_shareable(d) then raise exception 'document_not_shareable'; end if;
  if d.shared_with_client = coalesce(_shared, false) then
    return jsonb_build_object('id', d.id, 'shared', d.shared_with_client, 'changed', false);
  end if;
  d := public._set_document_shared(d.id, coalesce(_shared, false), v_uid);
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (d.tenant_id, v_uid, case when d.shared_with_client then 'client_document_shared' else 'client_document_unshared' end,
          'client_document', d.id, jsonb_build_object('client_id', d.client_id, 'file_name', d.file_name));
  if d.shared_with_client then
    perform public._mportal_notify_client_side_scoped(d.tenant_id, d.client_id, 'New document in your app',
      d.file_name || ' has been shared with you. Open Documents in the app to view it.', 'info', 'full');
  end if;
  return jsonb_build_object('id', d.id, 'shared', d.shared_with_client, 'changed', true);
end; $$;
revoke all on function public.staff_set_document_shared(uuid, boolean) from public, anon;
grant execute on function public.staff_set_document_shared(uuid, boolean) to authenticated;

-- ── portal request kinds ─────────────────────────────────────────────────────────────────────────
alter table public.portal_requests drop constraint if exists portal_requests_request_type_check;
alter table public.portal_requests add constraint portal_requests_request_type_check
  check (request_type in ('update_details', 'service', 'additional_hours', 'document_copy', 'statement_resend'));

create or replace function public._document_kind_label(_kind text)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select case _kind when 'ndis_plan' then 'NDIS plan copy' when 'service_agreement' then 'Service agreement copy'
                    when 'care_plan' then 'Care plan copy' else 'Other document' end;
$$;

-- What the participant (or a full-access contact) sees on the Documents screen.
create or replace function public.mportal_documents()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_docs jsonb; v_reqs jsonb;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if v.vrole = 'family' and v.vscope <> 'full' then
    return jsonb_build_object('allowed', false);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'name', d.file_name, 'type', d.document_type, 'mime', d.mime_type,
           'size', d.file_size, 'shared_at', coalesce(d.shared_at, d.created_at), 'created_at', d.created_at)
           order by coalesce(d.shared_at, d.created_at) desc), '[]'::jsonb)
    into v_docs
    from public.client_documents d
   where d.client_id = v.vclient and d.tenant_id = v.vtenant and d.shared_with_client and public._client_document_shareable(d);
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.request_type, 'status', r.status, 'message', r.message,
           'document_kind', r.payload->>'document_kind', 'month', r.payload->>'month', 'decision_note', r.review_notes,
           'created_at', r.created_at, 'reviewed_at', r.reviewed_at, 'mine', r.requested_by = auth.uid()) order by r.created_at desc), '[]'::jsonb)
    into v_reqs
    from (select * from public.portal_requests pr
           where pr.client_id = v.vclient and pr.tenant_id = v.vtenant and pr.request_type in ('document_copy', 'statement_resend')
           order by pr.created_at desc limit 20) r;
  return jsonb_build_object('allowed', true, 'documents', v_docs, 'requests', v_reqs);
end; $$;
revoke all on function public.mportal_documents() from public, anon;
grant execute on function public.mportal_documents() to authenticated;

-- The edge function's question before it signs a download link. Audit-logged; only shared,
-- filed documents of the viewer's own participant; participant or full-access family only.
create or replace function public.mportal_document_access(_document_id uuid)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; d public.client_documents;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  select * into d from public.client_documents
   where id = _document_id and client_id = v.vclient and tenant_id = v.vtenant and shared_with_client;
  if d.id is null or not public._client_document_shareable(d) then raise exception 'document_not_found'; end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (d.tenant_id, auth.uid(), 'client_document_opened_in_app', 'client_document', d.id,
          jsonb_build_object('client_id', d.client_id, 'viewer_role', v.vrole, 'family_id', v.vfamily));
  return jsonb_build_object('path', d.file_path, 'name', d.file_name, 'mime', d.mime_type);
end; $$;
revoke all on function public.mportal_document_access(uuid) from public, anon;
grant execute on function public.mportal_document_access(uuid) to authenticated;

create or replace function public.mportal_request_document(_kind text, _note text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; r public.portal_requests; v_note text := nullif(btrim(coalesce(_note, '')), ''); v_client text; v_label text;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if _kind not in ('ndis_plan', 'service_agreement', 'care_plan', 'other') then raise exception 'invalid_kind'; end if;
  if _kind = 'other' and v_note is null then raise exception 'details_required'; end if;
  if length(coalesce(v_note, '')) > 1000 then raise exception 'note_too_long'; end if;
  if exists (select 1 from public.portal_requests pr
              where pr.client_id = v.vclient and pr.tenant_id = v.vtenant and pr.request_type = 'document_copy'
                and pr.status = 'pending' and pr.requested_by = auth.uid() and pr.payload->>'document_kind' = _kind
                and _kind <> 'other') then
    raise exception 'request_already_open';
  end if;
  v_label := 'Document access — ' || public._document_kind_label(_kind);
  select c.name into v_client from public.clients c where c.id = v.vclient;
  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload, message)
  values (v.vtenant, v.vclient, auth.uid(), case v.vrole when 'family' then 'family' else 'client' end, 'document_copy',
          jsonb_build_object('document_kind', _kind, 'note', v_note, 'source', 'portal'),
          v_label || coalesce(' · ' || v_note, ''))
  returning * into r;
  perform public._mportal_notify_team(v.vtenant, v.vclient, v_label || ' — ' || coalesce(v_client, 'participant'),
    'Requested by ' || case v.vrole when 'family' then coalesce(v.vname, 'family') || ' (family)' else 'the participant' end
      || '. Share the document from Portal Requests.', 'info', '/requests');
  return jsonb_build_object('id', r.id, 'status', r.status, 'created_at', r.created_at);
end; $$;
revoke all on function public.mportal_request_document(text, text) from public, anon;
grant execute on function public.mportal_request_document(text, text) to authenticated;

-- Files the statement re-send and returns what the edge function needs to email it. The request
-- stays 'pending' until the email is queued (the edge function then marks it actioned).
create or replace function public.mportal_request_statement_resend(_month date)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; r public.portal_requests; v_from date; v_today date; v_label text; v_email text; v_stmt jsonb;
begin
  select * into v from public._mportal_subject(true) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if _month is null then raise exception 'invalid_month'; end if;
  v_today := (now() at time zone public.tenant_tz(v.vtenant))::date;
  v_from := date_trunc('month', _month)::date;
  if v_from > date_trunc('month', v_today)::date or v_from < (date_trunc('month', v_today) - interval '24 months')::date then
    raise exception 'invalid_month';
  end if;
  if not exists (select 1 from public.client_shifts s
                  where s.client_id = v.vclient and s.tenant_id = v.vtenant and s.status = 'completed'
                    and s.shift_date >= v_from and s.shift_date < (v_from + interval '1 month')::date) then
    raise exception 'no_statement_for_month';
  end if;
  if exists (select 1 from public.portal_requests pr
              where pr.client_id = v.vclient and pr.request_type = 'statement_resend' and pr.requested_by = auth.uid()
                and pr.payload->>'month' = v_from::text and pr.created_at > now() - interval '10 minutes') then
    raise exception 'request_already_open';
  end if;
  select u.email into v_email from auth.users u where u.id = auth.uid();
  if nullif(btrim(coalesce(v_email, '')), '') is null then raise exception 'no_email_on_login'; end if;
  v_label := 'Statement re-send — ' || to_char(v_from, 'FMMonth YYYY');
  insert into public.portal_requests (tenant_id, client_id, requested_by, requester_role, request_type, payload, message)
  values (v.vtenant, v.vclient, auth.uid(), case v.vrole when 'family' then 'family' else 'client' end, 'statement_resend',
          jsonb_build_object('month', v_from, 'source', 'portal', 'email', v_email), v_label)
  returning * into r;
  v_stmt := public.mportal_statement(v_from);
  return jsonb_build_object('id', r.id, 'month', v_from, 'label', v_label, 'email', v_email,
    'tenant_id', v.vtenant, 'person', (select c.name from public.clients c where c.id = v.vclient),
    'provider', coalesce(public._mportal_brand(v.vtenant)->>'provider_name', 'Your provider'),
    'funding', v_stmt->'funding', 'rows', v_stmt->'rows');
end; $$;
revoke all on function public.mportal_request_statement_resend(date) from public, anon;
grant execute on function public.mportal_request_statement_resend(date) to authenticated;

-- Staff: fulfil a document request by sharing a filed document of that participant.
create or replace function public.staff_fulfil_document_request(_request_id uuid, _document_id uuid, _note text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.portal_requests; d public.client_documents;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select * into r from public.portal_requests where id = _request_id for update;
  if r.id is null or r.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'request_not_found'; end if;
  if r.request_type <> 'document_copy' then raise exception 'not_a_document_request'; end if;
  if r.status <> 'pending' then raise exception 'request_closed'; end if;
  if not public._may_share_client_documents(v_uid, r.tenant_id, r.client_id) then raise exception 'not_authorised'; end if;
  select * into d from public.client_documents where id = _document_id and client_id = r.client_id and tenant_id = r.tenant_id for update;
  if d.id is null then raise exception 'document_not_found'; end if;
  if not public._client_document_shareable(d) then raise exception 'document_not_shareable'; end if;
  if length(coalesce(_note, '')) > 500 then raise exception 'reason_too_long'; end if;
  if not d.shared_with_client then d := public._set_document_shared(d.id, true, v_uid); end if;
  update public.portal_requests
     set status = 'actioned', reviewed_by = v_uid, reviewed_at = now(),
         review_notes = coalesce(nullif(btrim(_note), ''), 'Shared: ' || d.file_name),
         payload = payload || jsonb_build_object('document_id', d.id)
   where id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'document_request_fulfilled', 'portal_request', r.id,
          jsonb_build_object('client_id', r.client_id, 'document_id', d.id, 'file_name', d.file_name));
  perform public._notify_user(r.tenant_id, r.requested_by, 'Your document is ready',
    d.file_name || ' is now in Documents in the app.', 'success', null);
  return jsonb_build_object('id', r.id, 'status', 'actioned', 'document_id', d.id);
end; $$;
revoke all on function public.staff_fulfil_document_request(uuid, uuid, text) from public, anon;
grant execute on function public.staff_fulfil_document_request(uuid, uuid, text) to authenticated;

-- Staff: close a document or statement request — declined (reason required) or done another way.
create or replace function public.staff_close_portal_request(_request_id uuid, _outcome text, _note text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.portal_requests; v_note text := nullif(btrim(coalesce(_note, '')), '');
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if _outcome not in ('rejected', 'actioned') then raise exception 'invalid_outcome'; end if;
  if v_note is null then raise exception 'note_required'; end if;
  if length(v_note) > 500 then raise exception 'reason_too_long'; end if;
  select * into r from public.portal_requests where id = _request_id for update;
  if r.id is null or r.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'request_not_found'; end if;
  if r.request_type not in ('document_copy', 'statement_resend') then raise exception 'not_supported_here'; end if;
  if r.status <> 'pending' then raise exception 'request_closed'; end if;
  if not public._may_share_client_documents(v_uid, r.tenant_id, r.client_id) then raise exception 'not_authorised'; end if;
  update public.portal_requests set status = _outcome, reviewed_by = v_uid, reviewed_at = now(), review_notes = v_note where id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'portal_request_' || _outcome, 'portal_request', r.id,
          jsonb_build_object('client_id', r.client_id, 'kind', r.request_type, 'note', v_note));
  perform public._notify_user(r.tenant_id, r.requested_by,
    case when _outcome = 'rejected' then 'Your request was not approved' else 'Your request is done' end,
    coalesce(r.message, 'Your request') || ' — ' || v_note, case when _outcome = 'rejected' then 'warning' else 'success' end, null);
  return jsonb_build_object('id', r.id, 'status', _outcome);
end; $$;
revoke all on function public.staff_close_portal_request(uuid, text, text) from public, anon;
grant execute on function public.staff_close_portal_request(uuid, text, text) to authenticated;

-- Service role (the mportal-statement-resend edge function) records how the email went.
create or replace function public.statement_resend_outcome(_request_id uuid, _queued boolean, _delivery_configured boolean, _message_id text, _detail text)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare r public.portal_requests; v_client text;
begin
  select * into r from public.portal_requests where id = _request_id and request_type = 'statement_resend' for update;
  if r.id is null then raise exception 'request_not_found'; end if;
  if r.status <> 'pending' then return jsonb_build_object('id', r.id, 'status', r.status); end if;
  if _queued and _delivery_configured then
    update public.portal_requests
       set status = 'actioned', reviewed_at = now(),
           review_notes = 'Emailed to ' || coalesce(r.payload->>'email', 'your login email'),
           payload = payload || jsonb_build_object('message_id', _message_id, 'auto_completed', true)
     where id = r.id;
    return jsonb_build_object('id', r.id, 'status', 'actioned');
  end if;
  -- Not on its way: leave it with staff, and say why.
  update public.portal_requests
     set payload = payload || jsonb_build_object('message_id', _message_id,
           'email_problem', case when _queued then 'email_delivery_not_configured' else coalesce(_detail, 'enqueue_failed') end)
   where id = r.id;
  select c.name into v_client from public.clients c where c.id = r.client_id;
  perform public._mportal_notify_team(r.tenant_id, r.client_id, 'Statement re-send needs you — ' || coalesce(v_client, 'participant'),
    coalesce(r.message, 'A statement re-send') || ' could not be emailed automatically ('
      || case when _queued then 'email delivery is not set up' else 'the email could not be queued' end
      || '). Send it another way, then close the request in Portal Requests.', 'warning', '/requests');
  return jsonb_build_object('id', r.id, 'status', 'pending');
end; $$;
revoke all on function public.statement_resend_outcome(uuid, boolean, boolean, text, text) from public, anon, authenticated;
grant execute on function public.statement_resend_outcome(uuid, boolean, boolean, text, text) to service_role;

-- ── G8. accepting the service agreement ──────────────────────────────────────────────────────────
create table if not exists public.service_agreement_acceptances (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  client_id         uuid not null references public.clients(id) on delete cascade,
  agreement_id      uuid not null references public.service_agreements(id) on delete cascade,
  agreement_version integer not null,
  accepted_by       uuid not null,
  accepted_role     text not null default 'participant' check (accepted_role in ('participant')),
  typed_name        text not null,
  snapshot          jsonb not null,
  snapshot_sha256   text not null,
  ip                text,
  user_agent        text,
  accepted_at       timestamptz not null default now()
);
create unique index if not exists service_agreement_acceptances_one on public.service_agreement_acceptances (agreement_id);
alter table public.service_agreement_acceptances enable row level security;
drop policy if exists saa_staff_read on public.service_agreement_acceptances;
create policy saa_staff_read on public.service_agreement_acceptances for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke insert, update, delete, truncate on public.service_agreement_acceptances from anon, authenticated;
revoke all on public.service_agreement_acceptances from anon;
grant select on public.service_agreement_acceptances to authenticated;

-- The record of acceptance is evidence: never edited or removed (cascade with the client aside).
create or replace function public.tg_saa_append_only() returns trigger
language plpgsql set search_path to 'public', 'pg_catalog' as $$
begin
  raise exception 'service_agreement_acceptances is append-only';
end; $$;
revoke all on function public.tg_saa_append_only() from public, anon, authenticated;
drop trigger if exists saa_append_only on public.service_agreement_acceptances;
create trigger saa_append_only before update on public.service_agreement_acceptances
  for each row execute function public.tg_saa_append_only();

select public._attach_auditor_write_block();

-- The agreement as the participant reads it (what they accept is exactly this snapshot).
create or replace function public._mportal_agreement_view(_agreement_id uuid, _money boolean)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select jsonb_build_object(
    'id', a.id, 'status', a.status, 'version', a.version, 'start', a.start_date, 'end', a.end_date,
    'sent_at', a.sent_at, 'signed_at', a.signed_at, 'notes', a.notes, 'is_variation', a.parent_id is not null,
    'value', case when _money then a.total_value end,
    'lines', (select coalesce(jsonb_agg(jsonb_build_object(
                'description', coalesce(nullif(btrim(l->>'description'), ''), nullif(btrim(l->>'service'), ''), 'Support'),
                'item_code', nullif(btrim(l->>'item_code'), ''), 'category', nullif(btrim(l->>'category'), ''),
                'hours', case when (l->>'hours') ~ '^-?[0-9.]+$' then (l->>'hours')::numeric end,
                'unit_price', case when _money and (l->>'unit_price') ~ '^-?[0-9.]+$' then (l->>'unit_price')::numeric end,
                'amount', case when _money and (l->>'amount') ~ '^-?[0-9.]+$' then (l->>'amount')::numeric end)), '[]'::jsonb)
              from jsonb_array_elements(case when jsonb_typeof(a.lines) = 'array' then a.lines else '[]'::jsonb end) l))
  from public.service_agreements a where a.id = _agreement_id;
$$;
revoke all on function public._mportal_agreement_view(uuid, boolean) from public, anon, authenticated;

create or replace function public.mportal_agreement()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_id uuid; v_money boolean; v_acc jsonb; c record;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if v.vrole = 'family' and v.vscope <> 'full' then return jsonb_build_object('allowed', false); end if;
  v_money := public._mportal_funding(v.vclient) <> 'plan_managed';
  select a.id into v_id from public.service_agreements a
   where a.client_id = v.vclient and a.tenant_id = v.vtenant and a.status in ('sent', 'signed')
   order by (a.status = 'sent') desc, a.version desc, a.created_at desc limit 1;
  select cl.name into c from public.clients cl where cl.id = v.vclient;
  if v_id is null then
    return jsonb_build_object('allowed', true, 'can_sign', false, 'agreement', null, 'client_name', c.name);
  end if;
  select jsonb_build_object('typed_name', x.typed_name, 'accepted_at', x.accepted_at) into v_acc
    from public.service_agreement_acceptances x where x.agreement_id = v_id;
  return jsonb_build_object('allowed', true, 'can_sign', v.vrole = 'participant', 'client_name', c.name,
    'provider', coalesce(public._mportal_brand(v.vtenant)->>'provider_name', 'Your provider'),
    'money_shown', v_money,
    'agreement', public._mportal_agreement_view(v_id, v_money), 'acceptance', v_acc);
end; $$;
revoke all on function public.mportal_agreement() from public, anon;
grant execute on function public.mportal_agreement() to authenticated;

create or replace function public._normalise_person_name(_s text)
returns text language sql immutable set search_path to 'pg_catalog' as $$
  select lower(regexp_replace(btrim(coalesce(_s, '')), '\s+', ' ', 'g'));
$$;

create or replace function public.mportal_accept_agreement(_agreement_id uuid, _typed_name text, _confirm boolean)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'extensions', 'pg_catalog' as $$
declare v record; a public.service_agreements; v_money boolean; v_snap jsonb; v_hash text; v_hdr jsonb; v_ip text; v_ua text;
        v_client text; v_acc uuid; v_name text := regexp_replace(btrim(coalesce(_typed_name, '')), '\s+', ' ', 'g');
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if v.vrole <> 'participant' then raise exception 'participant_only'; end if;
  if not coalesce(_confirm, false) then raise exception 'confirm_required'; end if;
  if length(v_name) < 2 then raise exception 'name_required'; end if;
  select * into a from public.service_agreements where id = _agreement_id for update;
  if a.id is null or a.client_id <> v.vclient or a.tenant_id <> v.vtenant then raise exception 'agreement_not_found'; end if;
  if a.status <> 'sent' then raise exception 'not_signable'; end if;
  select c.name into v_client from public.clients c where c.id = v.vclient;
  if public._normalise_person_name(v_name) <> public._normalise_person_name(v_client) then raise exception 'name_mismatch'; end if;

  v_money := public._mportal_funding(v.vclient) <> 'plan_managed';
  v_snap := public._mportal_agreement_view(a.id, v_money);
  v_hash := encode(digest(convert_to(v_snap::text, 'UTF8'), 'sha256'::text), 'hex');
  begin v_hdr := nullif(current_setting('request.headers', true), '')::jsonb; exception when others then v_hdr := null; end;
  v_ip := nullif(btrim(split_part(coalesce(v_hdr->>'x-forwarded-for', v_hdr->>'cf-connecting-ip', v_hdr->>'x-real-ip', ''), ',', 1)), '');
  v_ua := left(nullif(btrim(coalesce(v_hdr->>'user-agent', '')), ''), 400);

  insert into public.service_agreement_acceptances (tenant_id, client_id, agreement_id, agreement_version, accepted_by, typed_name,
                                                    snapshot, snapshot_sha256, ip, user_agent)
  values (a.tenant_id, a.client_id, a.id, a.version, auth.uid(), v_name, v_snap, v_hash, v_ip, v_ua)
  returning id into v_acc;
  update public.service_agreements set status = 'signed', signed_at = now(), updated_at = now() where id = a.id;
  if a.parent_id is not null then
    update public.service_agreements set status = 'superseded', updated_at = now() where id = a.parent_id and status = 'signed';
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (a.tenant_id, auth.uid(), 'service_agreement_accepted_in_app', 'service_agreement', a.id,
          jsonb_build_object('client_id', a.client_id, 'acceptance_id', v_acc, 'typed_name', v_name, 'version', a.version,
                             'ip', v_ip, 'snapshot_sha256', v_hash));
  perform public._mportal_notify_team(a.tenant_id, a.client_id, 'Service agreement signed — ' || coalesce(v_client, 'participant'),
    coalesce(v_client, 'The participant') || ' accepted version ' || a.version || ' of their service agreement in the app.',
    'success', '/client-management?tab=agreements');
  if exists (select 1 from public.coordinator_assignments ca where ca.client_id = a.client_id and ca.is_active and ca.tenant_id = a.tenant_id) then
    perform public._mportal_notify_managers(a.tenant_id, 'Service agreement signed — ' || coalesce(v_client, 'participant'),
      coalesce(v_client, 'The participant') || ' accepted version ' || a.version || ' of their service agreement in the app.',
      'success', '/client-management?tab=agreements');
  end if;
  return jsonb_build_object('status', 'signed', 'acceptance_id', v_acc, 'accepted_at', now());
end; $$;
revoke all on function public.mportal_accept_agreement(uuid, text, boolean) from public, anon;
grant execute on function public.mportal_accept_agreement(uuid, text, boolean) to authenticated;

-- ── G19. nominating a family contact ─────────────────────────────────────────────────────────────
alter table public.family_portal_users
  add column if not exists nominated_by uuid,
  add column if not exists nominated_at timestamptz,
  add column if not exists nomination_note text;

create or replace function public.mportal_nominate_family(_name text, _email text, _relationship text default null, _note text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_id uuid; v_nm text := regexp_replace(btrim(coalesce(_name, '')), '\s+', ' ', 'g');
        v_em text := lower(btrim(coalesce(_email, ''))); v_rel text := nullif(btrim(coalesce(_relationship, '')), '');
        v_note text := nullif(btrim(coalesce(_note, '')), ''); v_client text; v_n int;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if v.vrole <> 'participant' then raise exception 'participant_only'; end if;
  if length(v_nm) < 2 or length(v_nm) > 120 then raise exception 'name_required'; end if;
  if v_em !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_em) > 254 then raise exception 'invalid_email'; end if;
  if length(coalesce(v_rel, '')) > 60 then raise exception 'relationship_too_long'; end if;
  if length(coalesce(v_note, '')) > 500 then raise exception 'reason_too_long'; end if;
  if exists (select 1 from public.family_portal_users f
              where f.client_id = v.vclient and lower(btrim(f.email)) = v_em and f.revoked_at is null
                and coalesce(f.approval_status, 'approved') in ('approved', 'pending')) then
    raise exception 'contact_exists';
  end if;
  select count(*) into v_n from public.family_portal_users f
   where f.client_id = v.vclient and f.approval_status = 'pending' and f.revoked_at is null;
  if v_n >= 5 then raise exception 'too_many_pending'; end if;

  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, approval_status,
                                          nominated_by, nominated_at, nomination_note)
  values (v.vtenant, v.vclient, v_em, v_nm, v_rel, false, 'pending', auth.uid(), now(), v_note)
  returning id into v_id;
  select c.name into v_client from public.clients c where c.id = v.vclient;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v.vtenant, auth.uid(), 'family_contact_nominated', 'family_portal_user', v_id,
          jsonb_build_object('client_id', v.vclient, 'name', v_nm, 'relationship', v_rel));
  perform public._mportal_notify_team(v.vtenant, v.vclient, 'Family contact nominated — ' || coalesce(v_client, 'participant'),
    coalesce(v_client, 'The participant') || ' nominated ' || v_nm || coalesce(' (' || v_rel || ')', '')
      || ' as a family contact in the app. Approve or decline it under Client Management → Family Portal.',
    'info', '/client-management?tab=family_portal');
  return jsonb_build_object('id', v_id, 'status', 'pending');
end; $$;
revoke all on function public.mportal_nominate_family(text, text, text, text) from public, anon;
grant execute on function public.mportal_nominate_family(text, text, text, text) to authenticated;

-- The participant's own nominations that are still waiting, or were declined in the last 90 days.
create or replace function public.mportal_family_nominations()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if v.vrole <> 'participant' then raise exception 'participant_only'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'email', f.email, 'relationship', f.relationship,
             'status', f.approval_status, 'nominated_at', f.nominated_at, 'decided_at', f.approved_at) order by f.nominated_at desc)
      from public.family_portal_users f
     where f.client_id = v.vclient and f.tenant_id = v.vtenant and f.nominated_by is not null
       and (f.approval_status = 'pending' or (f.approval_status = 'denied' and f.approved_at > now() - interval '90 days'))), '[]'::jsonb);
end; $$;
revoke all on function public.mportal_family_nominations() from public, anon;
grant execute on function public.mportal_family_nominations() to authenticated;

-- Staff decide a nomination made in the app. Approving opens nothing by itself: the participant
-- then chooses what to share (consent screen), and staff send the login invite.
create or replace function public.staff_decide_family_nomination(_family_id uuid, _approve boolean, _note text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); f public.family_portal_users; v_client_user uuid; v_note text := nullif(btrim(coalesce(_note, '')), '');
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  select * into f from public.family_portal_users where id = _family_id for update;
  if f.id is null or f.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'contact_not_found'; end if;
  if f.nominated_by is null then raise exception 'not_a_nomination'; end if;
  if f.approval_status <> 'pending' or f.revoked_at is not null then raise exception 'request_closed'; end if;
  if not (public.has_role(v_uid, 'manager'::app_role) or public.has_role(v_uid, 'company_admin'::app_role)) then raise exception 'not_authorised'; end if;
  if not coalesce(_approve, false) and v_note is null then raise exception 'note_required'; end if;
  if length(coalesce(v_note, '')) > 500 then raise exception 'reason_too_long'; end if;
  perform public.approve_family_request(f.id, coalesce(_approve, false), v_note);
  select c.user_id into v_client_user from public.clients c where c.id = f.client_id;
  if v_client_user is not null then
    if coalesce(_approve, false) then
      perform public._notify_user(f.tenant_id, v_client_user, f.name || ' was approved as your family contact',
        'Next time you open the app you’ll choose what to share with them. Nothing is shared until you do.', 'success', null);
    else
      perform public._notify_user(f.tenant_id, v_client_user, f.name || ' was not added as a family contact',
        v_note, 'warning', null);
    end if;
  end if;
  return jsonb_build_object('id', f.id, 'approval_status', case when coalesce(_approve, false) then 'approved' else 'denied' end,
    'invite_ready', coalesce(_approve, false) and f.user_id is null and nullif(btrim(f.email), '') is not null);
end; $$;
revoke all on function public.staff_decide_family_nomination(uuid, boolean, text) from public, anon;
grant execute on function public.staff_decide_family_nomination(uuid, boolean, text) to authenticated;
