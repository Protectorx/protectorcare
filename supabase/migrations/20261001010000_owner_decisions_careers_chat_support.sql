-- Owner decisions, 1 Oct 2026 (PR #46).
--
-- 1. Careers: the public careers page reads PUBLISHED, OPEN Recruitment positions live (it showed a
--    static July snapshot). Who lists where:
--      /jobs/listings                the platform (PRTCAS, tenants.is_platform) organisation's positions
--      /jobs/listings?org=<slug>     any other organisation's published positions, by tenant slug —
--                                    the link a tenant's Recruitment screen shows once it publishes
--    A position is listed only while: is_published, status = 'open', not deleted, closes_at not past,
--    its organisation is active and not archived, and it has the Recruitment (+ HR) module on. Applications from the page land as applicants
--    on that position, in that organisation's Recruitment pipeline (submit-form `job_application`,
--    service-role svc_careers_apply), and the organisation's admins and managers are notified.
--
-- 2. Job positions: each tenant publishes, edits and deletes ITS OWN positions — only its
--    company_admin / manager (and platform_admin), never workers, viewers, auditors or portal users.
--    Before, "Tenant isolation" FOR ALL let every profile in the tenant (workers, viewers, participant
--    and family logins) create, edit and delete positions. Workers and viewers read only advertised
--    (published, open) positions — internal openings, e.g. for referrals — never drafts; portal
--    logins read none; writes go through recruitment_save_position /
--    recruitment_delete_position. Delete is a soft delete so applicants keep the role they applied for.
--    Applicants hold candidate PII and get the same restriction (read and write: admins and managers).
--
-- 3. Team Chat: read-only viewers are not on the team (nor auditors, portal users, partners). Anyone on
--    the team — employees, managers, admins — can DM or start a group with anyone else on the SAME
--    tenant's team; never across tenants. _chat_is_team now also refuses the viewer role explicitly.
--
-- 4. Worker support without the Helpdesk module: a worker's request is no longer a dead end. It is
--    stored as a helpdesk ticket routed to 'managers', every admin / manager of the tenant gets an
--    in-app notification, and they see, answer and resolve it at /support-requests
--    (support_requests / support_request_respond — not gated on the Helpdesk module). If the tenant
--    has no admin or manager to notify, the request is refused with no_support_contacts instead of
--    pretending someone was told. Participant / family requests still need the Helpdesk module.

-- =============================================================================================
-- 1 + 2. job positions
-- =============================================================================================
alter table public.job_positions add column if not exists status text not null default 'open';
alter table public.job_positions add column if not exists location text;
alter table public.job_positions add column if not exists closes_at date;
alter table public.job_positions add column if not exists published_at timestamptz;
alter table public.job_positions add column if not exists deleted_at timestamptz;
alter table public.job_positions add column if not exists updated_by uuid;
do $$ begin
  alter table public.job_positions add constraint job_positions_status_chk check (status in ('open','closed'));
exception when duplicate_object then null; end $$;
update public.job_positions set published_at = coalesce(published_at, updated_at) where is_published and published_at is null;
create index if not exists job_positions_public_idx on public.job_positions (tenant_id, published_at desc)
  where is_published and deleted_at is null and status = 'open';

-- Who may manage a tenant's recruitment: its company admins, managers and platform admins. Never
-- auditors (read-only by contract) and never anyone from another tenant.
create or replace function public._recruit_can_manage(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select auth.uid() is not null and _tenant is not null
     and public.get_user_tenant_id(auth.uid()) = _tenant
     and public.is_tenant_staff(auth.uid())
     and not public.current_user_is_auditor()
$$;
revoke all on function public._recruit_can_manage(uuid) from public, anon;
grant execute on function public._recruit_can_manage(uuid) to authenticated;

drop policy if exists "Tenant isolation" on public.job_positions;
drop policy if exists job_positions_read on public.job_positions;
-- Reads: admins/managers see everything of their own tenant (drafts, closed, deleted — for the
-- applicants that still point at them); auditors see the non-deleted positions (read-only contract);
-- the rest of the tenant's staff (workers, viewers) see only what is actually advertised — published,
-- open, not past its closing date, not deleted — never drafts. Portal logins (participant, family, partner, provider) see none.
create or replace function public._job_position_staff_reader()
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select exists (select 1 from public.user_roles ur where ur.user_id = auth.uid() and ur.role in ('employee','viewer'))
$$;
revoke all on function public._job_position_staff_reader() from public, anon;
grant execute on function public._job_position_staff_reader() to authenticated;

create policy job_positions_read on public.job_positions for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and (public._recruit_can_manage(tenant_id)
              or (deleted_at is null and public.current_user_is_auditor())
              or (deleted_at is null and is_published and status = 'open'
                  and (closes_at is null or closes_at >= (now() at time zone 'Australia/Sydney')::date)
                  and public._job_position_staff_reader())));
revoke insert, update, delete on public.job_positions from anon, authenticated;
grant select on public.job_positions to authenticated;

drop policy if exists "Tenant isolation" on public.applicants;
drop policy if exists applicants_manage on public.applicants;
create policy applicants_manage on public.applicants for all to authenticated
  using (public._recruit_can_manage(tenant_id))
  with check (public._recruit_can_manage(tenant_id));

create or replace function public._job_position_json(p public.job_positions)
returns jsonb
language sql
stable
set search_path = public, pg_catalog
as $$
  select jsonb_build_object(
    'id', p.id, 'title', p.title, 'department', p.department, 'description', p.description,
    'requirements', p.requirements, 'employment_type', p.employment_type, 'location', p.location,
    'closes_at', p.closes_at, 'published_at', p.published_at, 'status', p.status, 'is_published', p.is_published,
    'created_at', p.created_at, 'updated_at', p.updated_at)
$$;
revoke all on function public._job_position_json(public.job_positions) from public, anon, authenticated;

-- Create (_id null) or edit a position. Publishing needs a description: the public page shows it.
create or replace function public.recruitment_save_position(
  _id uuid, _title text, _department text default null, _description text default null, _requirements text default null,
  _employment_type text default 'full_time', _location text default null, _closes_at date default null,
  _is_published boolean default false, _status text default 'open')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid()); p public.job_positions;
        v_pub boolean := coalesce(_is_published, false); v_status text := coalesce(_status, 'open');
begin
  if auth.uid() is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public._recruit_can_manage(v_tenant) then raise exception 'not_authorised' using errcode = '42501'; end if;
  if _title is null or length(btrim(_title)) < 2 or length(btrim(_title)) > 200 then
    raise exception 'invalid_title' using errcode = '22023', hint = 'Give the position a title (2–200 characters).';
  end if;
  if coalesce(_employment_type, '') not in ('full_time','part_time','casual','contract','fixed_term') then
    raise exception 'invalid_employment_type' using errcode = '22023';
  end if;
  if v_status not in ('open','closed') then raise exception 'invalid_status' using errcode = '22023'; end if;
  if length(coalesce(_description, '')) > 20000 or length(coalesce(_requirements, '')) > 10000 then
    raise exception 'text_too_long' using errcode = '22023';
  end if;
  if length(coalesce(_department, '')) > 120 or length(coalesce(_location, '')) > 120 then
    raise exception 'text_too_long' using errcode = '22023';
  end if;
  if v_pub and length(btrim(coalesce(_description, ''))) < 20 then
    raise exception 'description_required_to_publish' using errcode = '22023',
      hint = 'Add a description (at least 20 characters) before publishing — it is what applicants read.';
  end if;

  if _id is null then
    insert into public.job_positions (tenant_id, title, department, description, requirements, employment_type, location,
                                      closes_at, is_published, status, published_at, created_by, updated_by)
    values (v_tenant, btrim(_title), nullif(btrim(coalesce(_department, '')), ''), nullif(btrim(coalesce(_description, '')), ''),
            nullif(btrim(coalesce(_requirements, '')), ''), _employment_type, nullif(btrim(coalesce(_location, '')), ''),
            _closes_at, v_pub, v_status, case when v_pub then now() end, auth.uid(), auth.uid())
    returning * into p;
  else
    select * into p from public.job_positions where id = _id and tenant_id = v_tenant and deleted_at is null for update;
    if p.id is null then raise exception 'position_not_found' using errcode = '42501'; end if;
    update public.job_positions
       set title = btrim(_title), department = nullif(btrim(coalesce(_department, '')), ''),
           description = nullif(btrim(coalesce(_description, '')), ''), requirements = nullif(btrim(coalesce(_requirements, '')), ''),
           employment_type = _employment_type, location = nullif(btrim(coalesce(_location, '')), ''), closes_at = _closes_at,
           is_published = v_pub, status = v_status,
           published_at = case when v_pub and not p.is_published then now() when v_pub then p.published_at else null end,
           updated_by = auth.uid(), updated_at = now()
     where id = p.id
     returning * into p;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, auth.uid(), case when _id is null then 'job_position_created' else 'job_position_updated' end, 'job_positions', p.id,
          jsonb_build_object('title', p.title, 'is_published', p.is_published, 'status', p.status));
  return public._job_position_json(p);
end;
$$;
revoke all on function public.recruitment_save_position(uuid, text, text, text, text, text, text, date, boolean, text) from public, anon;
grant execute on function public.recruitment_save_position(uuid, text, text, text, text, text, text, date, boolean, text) to authenticated;

-- Soft delete: off the public page at once; applicants keep the role they applied for.
create or replace function public.recruitment_delete_position(_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public.get_user_tenant_id(auth.uid()); p public.job_positions; v_apps int;
begin
  if auth.uid() is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if not public._recruit_can_manage(v_tenant) then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into p from public.job_positions where id = _id and tenant_id = v_tenant and deleted_at is null for update;
  if p.id is null then raise exception 'position_not_found' using errcode = '42501'; end if;
  update public.job_positions set deleted_at = now(), is_published = false, status = 'closed', updated_by = auth.uid(), updated_at = now()
   where id = p.id;
  select count(*) into v_apps from public.applicants where job_position_id = p.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data)
  values (v_tenant, auth.uid(), 'job_position_deleted', 'job_positions', p.id, jsonb_build_object('title', p.title));
  return jsonb_build_object('ok', true, 'applicants_kept', v_apps);
end;
$$;
revoke all on function public.recruitment_delete_position(uuid) from public, anon;
grant execute on function public.recruitment_delete_position(uuid) to authenticated;

-- ----- public careers (anon) -------------------------------------------------------------------
create or replace function public._careers_listed(p public.job_positions)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select p.is_published and p.status = 'open' and p.deleted_at is null
     and (p.closes_at is null or p.closes_at >= (now() at time zone 'Australia/Sydney')::date)
     and exists (select 1 from public.tenants t where t.id = p.tenant_id and t.is_active and t.archived_at is null)
     -- the organisation must have Recruitment (and the HR module it depends on) switched on: without
     -- it nobody there can see the applicants, so the role is not advertised and takes no applications
     and (select count(distinct m.module_id) from public.tenant_modules m
           where m.tenant_id = p.tenant_id and m.module_id in ('recruitment','hr') and m.is_enabled) = 2
$$;
revoke all on function public._careers_listed(public.job_positions) from public, anon, authenticated;

-- _org null → the platform organisation. Unknown or inactive slug → org_not_found.
create or replace function public.public_careers(_org text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare t record;
begin
  if _org is null or btrim(_org) = '' then
    select id, name, slug, is_platform into t from public.tenants where is_platform and is_active and archived_at is null limit 1;
  else
    select id, name, slug, is_platform into t from public.tenants
     where lower(slug) = lower(btrim(_org)) and is_active and archived_at is null limit 1;
  end if;
  if t.id is null then raise exception 'org_not_found' using errcode = 'P0002'; end if;
  return jsonb_build_object(
    'org', jsonb_build_object('name', t.name, 'slug', t.slug, 'is_platform', t.is_platform),
    'positions', coalesce((
      select jsonb_agg(public._job_position_json(p) - 'is_published' - 'status' - 'created_at' - 'updated_at'
                       order by p.published_at desc nulls last, p.created_at desc)
        from public.job_positions p
       where p.tenant_id = t.id and public._careers_listed(p)), '[]'::jsonb));
end;
$$;
revoke all on function public.public_careers(text) from public;
grant execute on function public.public_careers(text) to anon, authenticated;

-- One listed position, or null when it is not (or no longer) listed.
create or replace function public.public_career_position(_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select (public._job_position_json(p) - 'is_published' - 'status' - 'created_at' - 'updated_at')
         || jsonb_build_object('org', jsonb_build_object('name', t.name, 'slug', t.slug, 'is_platform', t.is_platform))
    from public.job_positions p join public.tenants t on t.id = p.tenant_id
   where p.id = _id and public._careers_listed(p)
$$;
revoke all on function public.public_career_position(uuid) from public;
grant execute on function public.public_career_position(uuid) to anon, authenticated;

-- ----- applications (service role, from submit-form) -------------------------------------------
-- submit-form records each application in form_submissions (rate limit, idempotency, intake trail)
-- under the position's organisation, then svc_careers_apply makes the applicant.
alter type public.form_type add value if not exists 'job_application';

-- The tenant an application belongs to, or null when the position is not listed (closed / unpublished).
create or replace function public.svc_careers_position_tenant(_position_id uuid)
returns uuid
language sql
stable
security definer
set search_path = public, pg_catalog
as $$ select p.tenant_id from public.job_positions p where p.id = _position_id and public._careers_listed(p) $$;
revoke all on function public.svc_careers_position_tenant(uuid) from public, anon, authenticated;
grant execute on function public.svc_careers_position_tenant(uuid) to service_role;

create or replace function public.svc_careers_apply(_position_id uuid, _name text, _email text, _phone text,
                                                    _message text, _resume_link text, _submission_id uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare p public.job_positions; v_id uuid; v_notified int; v_notes text;
begin
  select * into p from public.job_positions where id = _position_id;
  if p.id is null or not public._careers_listed(p) then raise exception 'position_closed' using errcode = 'P0002'; end if;
  if _name is null or length(btrim(_name)) < 2 then raise exception 'name_required' using errcode = '22023'; end if;
  if _email is null or _email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then raise exception 'invalid_email' using errcode = '22023'; end if;
  v_notes := left(concat_ws(E'\n\n', nullif(btrim(coalesce(_message, '')), ''),
                            case when nullif(btrim(coalesce(_resume_link, '')), '') is not null then 'Résumé / profile: ' || btrim(_resume_link) end), 10000);
  insert into public.applicants (tenant_id, job_position_id, name, email, phone, stage, source, notes)
  values (p.tenant_id, p.id, left(btrim(_name), 200), lower(btrim(_email)), nullif(left(btrim(coalesce(_phone, '')), 40), ''),
          'new', 'Careers page', nullif(v_notes, ''))
  returning id into v_id;
  v_notified := public._notify_tenant_managers(p.tenant_id, 'New application: ' || p.title,
    left(btrim(_name), 200) || ' applied through the careers page.', 'info', '/recruitment');
  return jsonb_build_object('applicant_id', v_id, 'tenant_id', p.tenant_id, 'title', p.title, 'notified', v_notified,
                            'submission_id', _submission_id);
end;
$$;
revoke all on function public.svc_careers_apply(uuid, text, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.svc_careers_apply(uuid, text, text, text, text, text, uuid) to service_role;

-- =============================================================================================
-- 3. Team Chat — viewers are not on the team
-- =============================================================================================
create or replace function public._chat_is_team(_uid uuid, _tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select _uid is not null and _tenant is not null
     and public.get_user_tenant_id(_uid) = _tenant
     and exists (select 1 from public.user_roles ur where ur.user_id = _uid
                  and ur.role in ('employee','manager','company_admin','platform_admin'))
     and not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role in ('auditor','viewer'))
$$;
revoke all on function public._chat_is_team(uuid, uuid) from public, anon, authenticated;

-- =============================================================================================
-- 4. worker support without the Helpdesk module
-- =============================================================================================
alter table public.helpdesk_tickets add column if not exists routed_to text not null default 'helpdesk';
do $$ begin
  alter table public.helpdesk_tickets add constraint helpdesk_tickets_routed_chk check (routed_to in ('helpdesk','managers'));
exception when duplicate_object then null; end $$;

-- Admins and managers a support notification would reach (the same set _notify_tenant_managers uses).
create or replace function public._support_contacts(_tenant uuid)
returns int
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select count(distinct ur.user_id)::int
    from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
   where pr.tenant_id = _tenant and ur.role in ('manager','company_admin','platform_admin')
$$;
revoke all on function public._support_contacts(uuid) from public, anon, authenticated;

create or replace function public.helpdesk_raise(_subject text, _description text default null,
                                                 _category text default 'general', _priority text default 'medium')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare r record; t public.helpdesk_tickets; v_recent int; v_prio text := coalesce(_priority, 'medium');
        v_enabled boolean; v_route text; v_link text; v_notified int;
begin
  select * into r from public._helpdesk_requester();
  if r.kind is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  v_enabled := public._helpdesk_enabled(r.tenant);
  -- Without the Helpdesk module a WORKER's request goes to the admins and managers as a notification;
  -- anyone else still needs the module (there is no desk for participant / family requests otherwise).
  if not v_enabled and r.kind <> 'worker' then raise exception 'helpdesk_not_enabled' using errcode = '42501'; end if;
  v_route := case when v_enabled then 'helpdesk' else 'managers' end;
  if v_route = 'managers' and public._support_contacts(r.tenant) = 0 then
    raise exception 'no_support_contacts' using errcode = '42501',
      hint = 'Your organisation has no admin or manager to receive support requests. Contact them directly.';
  end if;
  if r.kind in ('participant','family') then v_prio := 'medium'; end if;
  perform public._helpdesk_check_text(_subject, _description, coalesce(_category, 'general'), v_prio);
  select count(*) into v_recent from public.helpdesk_tickets
   where requester_user_id = auth.uid() and created_at > now() - interval '24 hours';
  if v_recent >= 20 then raise exception 'too_many_requests' using errcode = '54000', hint = 'You have raised 20 requests today. Add to an open one instead.'; end if;

  insert into public.helpdesk_tickets (tenant_id, subject, description, category, priority, requester_kind, requester_user_id,
                                       requester_name, employee_id, client_id, family_user_id, channel, created_by, routed_to)
  values (r.tenant, btrim(_subject), nullif(btrim(coalesce(_description, '')), ''), coalesce(_category, 'general'), v_prio, r.kind, auth.uid(),
          r.who, r.employee, r.client, r.family, case when r.kind in ('participant','family') then 'app' else 'portal' end, auth.uid(), v_route)
  returning * into t;

  v_link := case when v_route = 'helpdesk' then '/helpdesk?ticket=' else '/support-requests?ticket=' end || t.id::text;
  v_notified := public._notify_tenant_managers(r.tenant,
    case when v_route = 'helpdesk' then 'New helpdesk request ' else 'Worker support request ' end || public._helpdesk_ref(t.ticket_no),
    coalesce(r.who, 'Someone') || ' (' || r.kind || '): ' || t.subject,
    case when t.priority in ('high','urgent') then 'warning' else 'info' end, v_link);
  return jsonb_build_object('id', t.id, 'ref', public._helpdesk_ref(t.ticket_no), 'routed_to', v_route, 'notified', v_notified);
end;
$$;
revoke all on function public.helpdesk_raise(text, text, text, text) from public, anon;
grant execute on function public.helpdesk_raise(text, text, text, text) to authenticated;

create or replace function public.helpdesk_my_tickets()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare r record; v_enabled boolean;
begin
  if auth.uid() is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  select * into r from public._helpdesk_requester();
  v_enabled := coalesce(public._helpdesk_enabled(r.tenant), false);
  return jsonb_build_object(
    'enabled', v_enabled,
    -- where a new request goes: the Helpdesk desk, the admins/managers (worker, no Helpdesk), or nowhere
    'route', case when r.kind is null then null when v_enabled then 'helpdesk' when r.kind = 'worker' then 'managers' else null end,
    'can_raise', r.kind is not null and (v_enabled or r.kind = 'worker'),
    'support_contacts', case when r.kind = 'worker' and not v_enabled then public._support_contacts(r.tenant) end,
    'tickets', coalesce((
      select jsonb_agg(public._helpdesk_ticket_json(t, false) || jsonb_build_object('messages', public._helpdesk_messages_json(t.id, false), 'routed_to', t.routed_to)
                       order by t.last_activity_at desc)
        from public.helpdesk_tickets t
       where t.id in (select h.id from public.helpdesk_tickets h
                       where h.requester_user_id = auth.uid()
                         and public._helpdesk_requester_valid(h.requester_kind, h.tenant_id, h.employee_id, h.client_id, h.family_user_id)
                       order by h.last_activity_at desc limit 100)
    ), '[]'::jsonb));
end;
$$;
revoke all on function public.helpdesk_my_tickets() from public, anon;
grant execute on function public.helpdesk_my_tickets() to authenticated;

create or replace function public.helpdesk_reply(_ticket_id uuid, _body text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare t public.helpdesk_tickets; v_name text; v_reopened boolean := false; v_enabled boolean; v_link text;
begin
  if auth.uid() is null or public.current_user_is_auditor() then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into t from public.helpdesk_tickets where id = _ticket_id and requester_user_id = auth.uid() for update;
  if t.id is null or not public._helpdesk_requester_valid(t.requester_kind, t.tenant_id, t.employee_id, t.client_id, t.family_user_id) then
    raise exception 'ticket_not_found' using errcode = '42501';
  end if;
  v_enabled := public._helpdesk_enabled(t.tenant_id);
  if not v_enabled and t.requester_kind <> 'worker' then raise exception 'helpdesk_not_enabled' using errcode = '42501'; end if;
  if _body is null or length(btrim(_body)) = 0 then raise exception 'message_required' using errcode = '22023'; end if;
  if length(_body) > 5000 then raise exception 'message_too_long' using errcode = '22023'; end if;
  if t.status = 'closed' then raise exception 'ticket_closed' using errcode = '22023', hint = 'This request is closed. Raise a new one.'; end if;
  v_name := t.requester_name;
  insert into public.helpdesk_ticket_messages (tenant_id, ticket_id, author_id, author_kind, author_name, body)
  values (t.tenant_id, t.id, auth.uid(), 'requester', v_name, btrim(_body));
  v_reopened := t.status = 'resolved';
  update public.helpdesk_tickets
     set status = case when status in ('resolved','waiting') then 'open' else status end,
         resolved_at = case when status = 'resolved' then null else resolved_at end,
         routed_to = case when v_enabled then 'helpdesk' else 'managers' end,
         last_activity_at = now(), updated_at = now()
   where id = t.id;
  v_link := case when v_enabled then '/helpdesk?ticket=' else '/support-requests?ticket=' end || t.id::text;
  if t.assigned_to is not null then
    perform public._notify_user(t.tenant_id, t.assigned_to, 'Reply on ' || public._helpdesk_ref(t.ticket_no),
      coalesce(v_name, 'The requester') || ' replied' || case when v_reopened then ' — the request is open again' else '' end || '.',
      'info', v_link);
  else
    perform public._notify_tenant_managers(t.tenant_id, 'Reply on ' || public._helpdesk_ref(t.ticket_no),
      coalesce(v_name, 'The requester') || ' replied to an unassigned request.', 'info', v_link);
  end if;
  return jsonb_build_object('ok', true, 'reopened', v_reopened);
end;
$$;
revoke all on function public.helpdesk_reply(uuid, text) from public, anon;
grant execute on function public.helpdesk_reply(uuid, text) to authenticated;

-- Staff tenant for the worker-support inbox: same people as the Helpdesk desk, NOT gated on the module.
create or replace function public._support_staff_tenant()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor() or not public.is_tenant_staff(v_uid) then raise exception 'not_authorised' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  return v_tenant;
end;
$$;
revoke all on function public._support_staff_tenant() from public, anon, authenticated;

-- Workers' support requests for the admins/managers of a tenant without the Helpdesk module.
-- _status: 'active' (open / in progress / waiting) | 'resolved' (resolved / closed) | 'all'.
create or replace function public.support_requests(_status text default 'active')
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._support_staff_tenant(); v_status text := coalesce(_status, 'active');
begin
  if v_status not in ('active','resolved','all') then raise exception 'invalid_status' using errcode = '22023'; end if;
  return jsonb_build_object(
    'helpdesk_enabled', public._helpdesk_enabled(v_tenant),
    'counts', jsonb_build_object(
      'active', (select count(*) from public.helpdesk_tickets t where t.tenant_id = v_tenant and t.requester_kind = 'worker' and t.status in ('open','in_progress','waiting')),
      'resolved', (select count(*) from public.helpdesk_tickets t where t.tenant_id = v_tenant and t.requester_kind = 'worker' and t.status in ('resolved','closed'))),
    'requests', coalesce((
      select jsonb_agg(public._helpdesk_ticket_json(t, true)
                       || jsonb_build_object('routed_to', t.routed_to, 'messages', public._helpdesk_messages_json(t.id, false))
                       order by (t.status in ('resolved','closed')), t.last_activity_at desc)
        from public.helpdesk_tickets t
       where t.id in (select h.id from public.helpdesk_tickets h
                       where h.tenant_id = v_tenant and h.requester_kind = 'worker'
                         and (v_status = 'all'
                              or (v_status = 'active' and h.status in ('open','in_progress','waiting'))
                              or (v_status = 'resolved' and h.status in ('resolved','closed')))
                       order by h.last_activity_at desc limit 200)), '[]'::jsonb));
end;
$$;
revoke all on function public.support_requests(text) from public, anon;
grant execute on function public.support_requests(text) to authenticated;

-- Reply to a worker's request and/or mark it resolved. The worker is notified when they can still
-- see it (returned as worker_notified so the screen can say so truthfully).
create or replace function public.support_request_respond(_ticket_id uuid, _body text default null, _resolve boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._support_staff_tenant(); t public.helpdesk_tickets; v_me text; v_can_see boolean;
        v_body text := nullif(btrim(coalesce(_body, '')), ''); v_resolve boolean := coalesce(_resolve, false); v_notified boolean := false;
begin
  select * into t from public.helpdesk_tickets where id = _ticket_id and tenant_id = v_tenant and requester_kind = 'worker' for update;
  if t.id is null then raise exception 'ticket_not_found' using errcode = '42501'; end if;
  if t.status = 'closed' then raise exception 'ticket_closed' using errcode = '22023'; end if;
  if v_body is null and not v_resolve then raise exception 'message_required' using errcode = '22023'; end if;
  if v_body is not null and length(v_body) > 5000 then raise exception 'message_too_long' using errcode = '22023'; end if;
  if v_resolve and t.status = 'resolved' and v_body is null then raise exception 'already_resolved' using errcode = '22023'; end if;
  select p.full_name into v_me from public.profiles p where p.id = auth.uid();
  if v_body is not null then
    insert into public.helpdesk_ticket_messages (tenant_id, ticket_id, author_id, author_kind, author_name, body, is_internal)
    values (v_tenant, t.id, auth.uid(), 'staff', v_me, v_body, false);
  end if;
  update public.helpdesk_tickets
     set first_response_at = case when v_body is not null then coalesce(first_response_at, now()) else first_response_at end,
         status = case when v_resolve then 'resolved' when status = 'open' then 'in_progress' else status end,
         resolved_at = case when v_resolve then now() else resolved_at end,
         assigned_to = coalesce(assigned_to, auth.uid()),
         last_activity_at = now(), updated_at = now()
   where id = t.id;
  v_can_see := t.requester_user_id is not null and public._helpdesk_requester_access_ok(t);
  if v_can_see and t.requester_user_id <> auth.uid() then
    perform public._notify_user(v_tenant, t.requester_user_id,
      case when v_resolve then 'Your request ' || public._helpdesk_ref(t.ticket_no) || ' was resolved'
           else 'Reply to your request ' || public._helpdesk_ref(t.ticket_no) end,
      t.subject, 'info', public._helpdesk_requester_link(t.requester_kind));
    v_notified := true;
  end if;
  return jsonb_build_object('ok', true, 'resolved', v_resolve, 'worker_notified', v_notified);
end;
$$;
revoke all on function public.support_request_respond(uuid, text, boolean) from public, anon;
grant execute on function public.support_request_respond(uuid, text, boolean) to authenticated;
