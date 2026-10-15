-- Helpdesk (module `helpdesk`, Business+): one ticket desk for the support requests a provider gets
-- from its workers, participants and their family — the module the catalogue has advertised as
-- "Track, prioritise, and resolve participant and family support requests" but which was a
-- placeholder route.
--
-- Why this replaces the worker "Support" tab's direct table write
--   WorkerPortal → Support inserted into worker_support_tickets WITHOUT employee_id. The table's
--   RESTRICTIVE worker_self_scope policy requires employee_id = my_employee_id() for a worker, so
--   every insert by a real support worker was refused, and the read (filtered on submitted_by) came
--   back empty — while the form promised "admin has been notified". Nothing notified anyone and no
--   staff screen ever read that table. Existing rows are copied here (legacy_worker_ticket_id) and the
--   worker tab now goes through helpdesk_raise / helpdesk_my_tickets.
--
-- Model
--   helpdesk_tickets           one request. requester_kind = worker | participant | family | staff.
--                              requester_user_id is the login that sees the ticket in its own portal
--                              (null when staff log a call for someone without a login).
--   helpdesk_ticket_messages   the conversation. is_internal notes are staff-only and never reach the
--                              requester (RLS, and every requester-facing RPC filters them).
--   Both tables: no client write policies — every write goes through the RPCs below. Staff (manager /
--   company admin / platform admin of the tenant) read the tenant's tickets; a requester reads only
--   their own ticket and its public replies. Auditor write block attached.
--
-- First-response targets (calendar hours, shown as targets not guarantees): urgent 4, high 8,
-- medium 24, low 72.
--
-- RPCs
--   requester : helpdesk_raise, helpdesk_my_tickets, helpdesk_reply
--   staff     : helpdesk_queue, helpdesk_ticket, helpdesk_update, helpdesk_post, helpdesk_log,
--               helpdesk_agents, helpdesk_requesters
--   Every RPC refuses auditors and callers from another tenant, and refuses when the tenant has not
--   switched the Helpdesk module on (helpdesk_not_enabled) — a request must never go somewhere no one
--   can read it.

-- =============================================================================================
-- tables
-- =============================================================================================
create sequence if not exists public.helpdesk_ticket_no_seq;

create table if not exists public.helpdesk_tickets (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  ticket_no bigint not null default nextval('public.helpdesk_ticket_no_seq'),
  subject text not null,
  description text,
  category text not null default 'general',
  priority text not null default 'medium',
  status text not null default 'open',
  requester_kind text not null,
  requester_user_id uuid,
  requester_name text,
  employee_id uuid references public.employees(id) on delete set null,
  client_id uuid references public.clients(id) on delete set null,
  family_user_id uuid references public.family_portal_users(id) on delete set null,
  channel text not null default 'portal',
  assigned_to uuid,
  first_response_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  last_activity_at timestamptz not null default now(),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  legacy_worker_ticket_id uuid unique,
  constraint helpdesk_tickets_subject_len check (length(btrim(subject)) between 3 and 200),
  constraint helpdesk_tickets_description_len check (description is null or length(description) <= 5000),
  constraint helpdesk_tickets_category_chk check (category in ('general','shift','pay','leave','technical','compliance','care','billing','access','other')),
  constraint helpdesk_tickets_priority_chk check (priority in ('low','medium','high','urgent')),
  constraint helpdesk_tickets_status_chk check (status in ('open','in_progress','waiting','resolved','closed')),
  constraint helpdesk_tickets_kind_chk check (requester_kind in ('worker','participant','family','staff')),
  constraint helpdesk_tickets_channel_chk check (channel in ('portal','app','phone','email','in_person'))
);
create unique index if not exists helpdesk_tickets_no_uidx on public.helpdesk_tickets (ticket_no);
create index if not exists helpdesk_tickets_tenant_status_idx on public.helpdesk_tickets (tenant_id, status, last_activity_at desc);
create index if not exists helpdesk_tickets_requester_idx on public.helpdesk_tickets (requester_user_id, created_at desc);
create index if not exists helpdesk_tickets_assignee_idx on public.helpdesk_tickets (assigned_to) where status not in ('resolved','closed');

create table if not exists public.helpdesk_ticket_messages (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  ticket_id uuid not null references public.helpdesk_tickets(id) on delete cascade,
  author_id uuid,
  author_kind text not null,
  author_name text,
  body text not null,
  is_internal boolean not null default false,
  created_at timestamptz not null default now(),
  constraint helpdesk_msg_kind_chk check (author_kind in ('staff','requester','system')),
  constraint helpdesk_msg_body_len check (length(btrim(body)) between 1 and 5000),
  constraint helpdesk_msg_internal_staff check (not is_internal or author_kind in ('staff','system'))
);
create index if not exists helpdesk_ticket_messages_ticket_idx on public.helpdesk_ticket_messages (ticket_id, created_at);

alter table public.helpdesk_tickets enable row level security;
alter table public.helpdesk_ticket_messages enable row level security;

-- Staff of the ticket's tenant (manager / company admin / platform admin), never an auditor.
create or replace function public._helpdesk_is_agent(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select auth.uid() is not null
     and _tenant is not null
     and public.get_user_tenant_id(auth.uid()) = _tenant
     and public.is_tenant_staff(auth.uid())
     and not public.current_user_is_auditor()
$$;
revoke all on function public._helpdesk_is_agent(uuid) from public, anon;
grant execute on function public._helpdesk_is_agent(uuid) to authenticated;

drop policy if exists helpdesk_tickets_read on public.helpdesk_tickets;
create policy helpdesk_tickets_read on public.helpdesk_tickets for select to authenticated
  using (public._helpdesk_is_agent(tenant_id) or requester_user_id = auth.uid());

drop policy if exists helpdesk_messages_read on public.helpdesk_ticket_messages;
create policy helpdesk_messages_read on public.helpdesk_ticket_messages for select to authenticated
  using (
    public._helpdesk_is_agent(tenant_id)
    or (not is_internal and exists (
      select 1 from public.helpdesk_tickets t where t.id = ticket_id and t.requester_user_id = auth.uid()))
  );

revoke insert, update, delete on public.helpdesk_tickets from anon, authenticated;
revoke insert, update, delete on public.helpdesk_ticket_messages from anon, authenticated;
grant select on public.helpdesk_tickets to authenticated;
grant select on public.helpdesk_ticket_messages to authenticated;

select public._attach_auditor_write_block();

-- =============================================================================================
-- helpers
-- =============================================================================================
create or replace function public._helpdesk_enabled(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select exists (select 1 from public.tenant_modules m where m.tenant_id = _tenant and m.module_id = 'helpdesk' and m.is_enabled)
$$;
revoke all on function public._helpdesk_enabled(uuid) from public, anon, authenticated;

create or replace function public._helpdesk_ref(_no bigint)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$ select 'HD-' || lpad(_no::text, 6, '0') $$;

create or replace function public._helpdesk_target_hours(_priority text)
returns int
language sql
immutable
set search_path = public, pg_catalog
as $$ select case _priority when 'urgent' then 4 when 'high' then 8 when 'medium' then 24 else 72 end $$;

-- Staff tenant for staff RPCs. Auditors and non-staff refused.
create or replace function public._helpdesk_agent_tenant()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  if public.current_user_is_auditor() or not public.is_tenant_staff(v_uid) then
    raise exception 'not_authorised' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  if not public._helpdesk_enabled(v_tenant) then raise exception 'helpdesk_not_enabled' using errcode = '42501'; end if;
  return v_tenant;
end;
$$;
revoke all on function public._helpdesk_agent_tenant() from public, anon, authenticated;

-- Who is asking: worker (an employees row in their tenant), participant / family (the phone/web
-- portal login), or staff. Returns null kind when the caller may not raise tickets.
create or replace function public._helpdesk_requester(out kind text, out tenant uuid, out employee uuid,
                                                      out client uuid, out family uuid, out who text)
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); e record; v record;
begin
  if v_uid is null or public.current_user_is_auditor() then return; end if;
  select em.id, em.tenant_id, em.full_name into e
    from public.employees em
   where em.user_id = v_uid and em.deleted_at is null and em.tenant_id = public.get_user_tenant_id(v_uid)
   limit 1;
  if e.id is not null then
    kind := 'worker'; tenant := e.tenant_id; employee := e.id; who := e.full_name; return;
  end if;
  select * into v from public._mportal_viewer();
  if v.vrole = 'participant' then
    kind := 'participant'; tenant := v.vtenant; client := v.vclient; who := v.vname; return;
  elsif v.vrole = 'family' then
    kind := 'family'; tenant := v.vtenant; client := v.vclient; family := v.vfamily; who := v.vname; return;
  end if;
  if public.is_tenant_staff(v_uid) then
    kind := 'staff'; tenant := public.get_user_tenant_id(v_uid);
    select p.full_name into who from public.profiles p where p.id = v_uid;
  end if;
end;
$$;
revoke all on function public._helpdesk_requester() from public, anon, authenticated;

-- Link for a requester's notification, by kind.
create or replace function public._helpdesk_requester_link(_kind text)
returns text
language sql
immutable
set search_path = public, pg_catalog
as $$
  select case _kind when 'worker' then '/worker?tab=tickets'
                    when 'participant' then '/m/p/help'
                    when 'family' then '/m/f/help'
                    else '/helpdesk' end
$$;

create or replace function public._helpdesk_ticket_json(t public.helpdesk_tickets, _staff boolean)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select jsonb_build_object(
    'id', t.id, 'ref', public._helpdesk_ref(t.ticket_no), 'subject', t.subject, 'description', t.description,
    'category', t.category, 'priority', t.priority, 'status', t.status,
    'requester_kind', t.requester_kind, 'requester_name', t.requester_name, 'channel', t.channel,
    'created_at', t.created_at, 'last_activity_at', t.last_activity_at,
    'first_response_at', t.first_response_at, 'resolved_at', t.resolved_at, 'closed_at', t.closed_at,
    'target_hours', public._helpdesk_target_hours(t.priority),
    'first_response_due', t.created_at + make_interval(hours => public._helpdesk_target_hours(t.priority)),
    'response_overdue', t.first_response_at is null and t.status not in ('resolved','closed')
                        and now() > t.created_at + make_interval(hours => public._helpdesk_target_hours(t.priority))
  ) || case when _staff then jsonb_build_object(
    'assigned_to', t.assigned_to,
    'assignee_name', (select p.full_name from public.profiles p where p.id = t.assigned_to),
    'client_id', t.client_id,
    'client_name', (select c.name from public.clients c where c.id = t.client_id),
    'employee_id', t.employee_id,
    'has_login', t.requester_user_id is not null
  ) else '{}'::jsonb end
$$;
revoke all on function public._helpdesk_ticket_json(public.helpdesk_tickets, boolean) from public, anon, authenticated;

create or replace function public._helpdesk_messages_json(_ticket uuid, _include_internal boolean)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', m.id, 'author_kind', m.author_kind, 'author_name', m.author_name, 'body', m.body,
           'is_internal', m.is_internal, 'created_at', m.created_at, 'mine', m.author_id = auth.uid())
           order by m.created_at, m.id), '[]'::jsonb)
    from public.helpdesk_ticket_messages m
   where m.ticket_id = _ticket and (_include_internal or not m.is_internal)
$$;
revoke all on function public._helpdesk_messages_json(uuid, boolean) from public, anon, authenticated;

create or replace function public._helpdesk_check_text(_subject text, _description text, _category text, _priority text)
returns void
language plpgsql
immutable
set search_path = public, pg_catalog
as $$
begin
  if _subject is null or length(btrim(_subject)) < 3 then raise exception 'subject_required' using errcode = '22023', hint = 'Give the request a short subject (at least 3 characters).'; end if;
  if length(btrim(_subject)) > 200 then raise exception 'subject_too_long' using errcode = '22023'; end if;
  if _description is not null and length(_description) > 5000 then raise exception 'description_too_long' using errcode = '22023'; end if;
  if _category is null or _category not in ('general','shift','pay','leave','technical','compliance','care','billing','access','other') then
    raise exception 'invalid_category' using errcode = '22023';
  end if;
  if _priority is null or _priority not in ('low','medium','high','urgent') then raise exception 'invalid_priority' using errcode = '22023'; end if;
end;
$$;
revoke all on function public._helpdesk_check_text(text, text, text, text) from public, anon, authenticated;

-- =============================================================================================
-- requester RPCs
-- =============================================================================================
create or replace function public.helpdesk_raise(_subject text, _description text default null,
                                                 _category text default 'general', _priority text default 'medium')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare r record; t public.helpdesk_tickets; v_recent int; v_prio text := coalesce(_priority, 'medium');
begin
  select * into r from public._helpdesk_requester();
  if r.kind is null then raise exception 'not_authorised' using errcode = '42501'; end if;
  if not public._helpdesk_enabled(r.tenant) then raise exception 'helpdesk_not_enabled' using errcode = '42501'; end if;
  -- Participants and family don't set a priority: every request is triaged by staff.
  if r.kind in ('participant','family') then v_prio := 'medium'; end if;
  perform public._helpdesk_check_text(_subject, _description, coalesce(_category, 'general'), v_prio);
  select count(*) into v_recent from public.helpdesk_tickets
   where requester_user_id = auth.uid() and created_at > now() - interval '24 hours';
  if v_recent >= 20 then raise exception 'too_many_requests' using errcode = '54000', hint = 'You have raised 20 requests today. Add to an open one instead.'; end if;

  insert into public.helpdesk_tickets (tenant_id, subject, description, category, priority, requester_kind, requester_user_id,
                                       requester_name, employee_id, client_id, family_user_id, channel, created_by)
  values (r.tenant, btrim(_subject), nullif(btrim(coalesce(_description, '')), ''), coalesce(_category, 'general'), v_prio, r.kind, auth.uid(),
          r.who, r.employee, r.client, r.family, case when r.kind in ('participant','family') then 'app' else 'portal' end, auth.uid())
  returning * into t;

  perform public._notify_tenant_managers(r.tenant, 'New helpdesk request ' || public._helpdesk_ref(t.ticket_no),
    coalesce(r.who, 'Someone') || ' (' || r.kind || '): ' || t.subject,
    case when t.priority in ('high','urgent') then 'warning' else 'info' end, '/helpdesk?ticket=' || t.id::text);
  return jsonb_build_object('id', t.id, 'ref', public._helpdesk_ref(t.ticket_no));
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
declare r record;
begin
  if auth.uid() is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  select * into r from public._helpdesk_requester();
  return jsonb_build_object(
    'enabled', coalesce(public._helpdesk_enabled(r.tenant), false),
    'can_raise', r.kind is not null,
    'tickets', coalesce((
      select jsonb_agg(public._helpdesk_ticket_json(t, false) || jsonb_build_object('messages', public._helpdesk_messages_json(t.id, false))
                       order by t.last_activity_at desc)
        from public.helpdesk_tickets t
       where t.id in (select h.id from public.helpdesk_tickets h where h.requester_user_id = auth.uid()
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
declare t public.helpdesk_tickets; v_name text; v_reopened boolean := false;
begin
  if auth.uid() is null or public.current_user_is_auditor() then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into t from public.helpdesk_tickets where id = _ticket_id and requester_user_id = auth.uid() for update;
  if t.id is null then raise exception 'ticket_not_found' using errcode = '42501'; end if;
  if not public._helpdesk_enabled(t.tenant_id) then raise exception 'helpdesk_not_enabled' using errcode = '42501'; end if;
  if _body is null or length(btrim(_body)) = 0 then raise exception 'message_required' using errcode = '22023'; end if;
  if length(_body) > 5000 then raise exception 'message_too_long' using errcode = '22023'; end if;
  if t.status = 'closed' then raise exception 'ticket_closed' using errcode = '22023', hint = 'This request is closed. Raise a new one.'; end if;
  v_name := t.requester_name;
  insert into public.helpdesk_ticket_messages (tenant_id, ticket_id, author_id, author_kind, author_name, body)
  values (t.tenant_id, t.id, auth.uid(), 'requester', v_name, btrim(_body));
  if t.status in ('resolved','waiting') then v_reopened := t.status = 'resolved'; end if;
  update public.helpdesk_tickets
     set status = case when status in ('resolved','waiting') then 'open' else status end,
         resolved_at = case when status = 'resolved' then null else resolved_at end,
         last_activity_at = now(), updated_at = now()
   where id = t.id;
  if t.assigned_to is not null then
    perform public._notify_user(t.tenant_id, t.assigned_to, 'Reply on ' || public._helpdesk_ref(t.ticket_no),
      coalesce(v_name, 'The requester') || ' replied' || case when v_reopened then ' — the request is open again' else '' end || '.',
      'info', '/helpdesk?ticket=' || t.id::text);
  else
    perform public._notify_tenant_managers(t.tenant_id, 'Reply on ' || public._helpdesk_ref(t.ticket_no),
      coalesce(v_name, 'The requester') || ' replied to an unassigned request.', 'info', '/helpdesk?ticket=' || t.id::text);
  end if;
  return jsonb_build_object('ok', true, 'reopened', v_reopened);
end;
$$;
revoke all on function public.helpdesk_reply(uuid, text) from public, anon;
grant execute on function public.helpdesk_reply(uuid, text) to authenticated;

-- =============================================================================================
-- staff RPCs
-- =============================================================================================
create or replace function public.helpdesk_queue(_status text default 'active', _mine boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._helpdesk_agent_tenant();
begin
  if _status is not null and _status not in ('active','all','open','in_progress','waiting','resolved','closed') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
                 'open', count(*) filter (where status = 'open'),
                 'in_progress', count(*) filter (where status = 'in_progress'),
                 'waiting', count(*) filter (where status = 'waiting'),
                 'resolved', count(*) filter (where status = 'resolved'),
                 'closed', count(*) filter (where status = 'closed'),
                 'unassigned', count(*) filter (where assigned_to is null and status not in ('resolved','closed')),
                 'overdue', count(*) filter (where first_response_at is null and status not in ('resolved','closed')
                                              and now() > created_at + make_interval(hours => public._helpdesk_target_hours(priority)))
               ) from public.helpdesk_tickets where tenant_id = v_tenant),
    'tickets', coalesce((
      select jsonb_agg(public._helpdesk_ticket_json(t, true) order by
               case t.priority when 'urgent' then 0 when 'high' then 1 when 'medium' then 2 else 3 end, t.last_activity_at desc)
        from public.helpdesk_tickets t
       where t.id in (select h.id from public.helpdesk_tickets h
               where h.tenant_id = v_tenant
                 and (coalesce(_status, 'active') = 'all'
                      or (coalesce(_status, 'active') = 'active' and h.status not in ('resolved','closed'))
                      or h.status = _status)
                 and (not coalesce(_mine, false) or h.assigned_to = auth.uid())
               order by h.last_activity_at desc limit 500)
    ), '[]'::jsonb));
end;
$$;
revoke all on function public.helpdesk_queue(text, boolean) from public, anon;
grant execute on function public.helpdesk_queue(text, boolean) to authenticated;

create or replace function public.helpdesk_ticket(_ticket_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._helpdesk_agent_tenant(); t public.helpdesk_tickets;
begin
  select * into t from public.helpdesk_tickets where id = _ticket_id and tenant_id = v_tenant;
  if t.id is null then raise exception 'ticket_not_found' using errcode = '42501'; end if;
  return public._helpdesk_ticket_json(t, true) || jsonb_build_object('messages', public._helpdesk_messages_json(t.id, true));
end;
$$;
revoke all on function public.helpdesk_ticket(uuid) from public, anon;
grant execute on function public.helpdesk_ticket(uuid) to authenticated;

create or replace function public.helpdesk_agents()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._helpdesk_agent_tenant();
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object('user_id', p.id, 'name', coalesce(p.full_name, 'Unnamed')) order by p.full_name)
      from public.profiles p
     where p.tenant_id = v_tenant and public.is_tenant_staff(p.id)
       and not exists (select 1 from public.user_roles ur where ur.user_id = p.id and ur.role = 'auditor')
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.helpdesk_agents() from public, anon;
grant execute on function public.helpdesk_agents() to authenticated;

create or replace function public.helpdesk_update(_ticket_id uuid, _status text default null, _priority text default null,
                                                  _assigned_to uuid default null, _unassign boolean default false,
                                                  _category text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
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
       public.get_user_tenant_id(_assigned_to) = v_tenant and public.is_tenant_staff(_assigned_to)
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
$$;
revoke all on function public.helpdesk_update(uuid, text, text, uuid, boolean, text) from public, anon;
grant execute on function public.helpdesk_update(uuid, text, text, uuid, boolean, text) to authenticated;

create or replace function public.helpdesk_post(_ticket_id uuid, _body text, _internal boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._helpdesk_agent_tenant(); t public.helpdesk_tickets; v_me text; v_notified boolean := false;
begin
  select * into t from public.helpdesk_tickets where id = _ticket_id and tenant_id = v_tenant for update;
  if t.id is null then raise exception 'ticket_not_found' using errcode = '42501'; end if;
  if t.status = 'closed' then raise exception 'ticket_closed' using errcode = '22023'; end if;
  if _body is null or length(btrim(_body)) = 0 then raise exception 'message_required' using errcode = '22023'; end if;
  if length(_body) > 5000 then raise exception 'message_too_long' using errcode = '22023'; end if;
  select p.full_name into v_me from public.profiles p where p.id = auth.uid();
  insert into public.helpdesk_ticket_messages (tenant_id, ticket_id, author_id, author_kind, author_name, body, is_internal)
  values (v_tenant, t.id, auth.uid(), 'staff', v_me, btrim(_body), coalesce(_internal, false));
  update public.helpdesk_tickets
     set first_response_at = case when not coalesce(_internal, false) then coalesce(first_response_at, now()) else first_response_at end,
         status = case when status = 'open' then 'in_progress' else status end,
         assigned_to = coalesce(assigned_to, auth.uid()),
         last_activity_at = now(), updated_at = now()
   where id = t.id;
  if not coalesce(_internal, false) and t.requester_user_id is not null and t.requester_user_id <> auth.uid() then
    perform public._notify_user(v_tenant, t.requester_user_id, 'Reply to your request ' || public._helpdesk_ref(t.ticket_no),
      t.subject, 'info', public._helpdesk_requester_link(t.requester_kind));
    v_notified := true;
  end if;
  return jsonb_build_object('ok', true, 'requester_notified', v_notified,
                            'requester_can_see', not coalesce(_internal, false) and t.requester_user_id is not null);
end;
$$;
revoke all on function public.helpdesk_post(uuid, text, boolean) from public, anon;
grant execute on function public.helpdesk_post(uuid, text, boolean) to authenticated;

-- Staff log a call / email / walk-in for a worker, participant or family member of this tenant.
create or replace function public.helpdesk_log(_subject text, _description text, _category text, _priority text,
                                               _requester_kind text, _employee_id uuid default null, _client_id uuid default null,
                                               _family_user_id uuid default null, _channel text default 'phone')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._helpdesk_agent_tenant(); t public.helpdesk_tickets; v_user uuid; v_name text; v_client uuid := _client_id;
begin
  perform public._helpdesk_check_text(_subject, _description, coalesce(_category, 'general'), coalesce(_priority, 'medium'));
  if _channel is null or _channel not in ('phone','email','in_person','portal','app') then raise exception 'invalid_channel' using errcode = '22023'; end if;
  if _requester_kind = 'worker' then
    select e.user_id, e.full_name into v_user, v_name from public.employees e
     where e.id = _employee_id and e.tenant_id = v_tenant and e.deleted_at is null;
    if v_name is null then raise exception 'requester_not_found' using errcode = '22023'; end if;
    v_client := null;
  elsif _requester_kind = 'participant' then
    select c.user_id, c.name into v_user, v_name from public.clients c
     where c.id = _client_id and c.tenant_id = v_tenant and c.deleted_at is null;
    if v_name is null then raise exception 'requester_not_found' using errcode = '22023'; end if;
  elsif _requester_kind = 'family' then
    -- A family contact's login only sees the ticket while their portal access is valid.
    select case when coalesce(f.is_active, true) and f.revoked_at is null and coalesce(f.approval_status, 'approved') = 'approved'
                     and (f.expires_at is null or f.expires_at > now()) then f.user_id end,
           f.name, f.client_id
      into v_user, v_name, v_client
      from public.family_portal_users f
     where f.id = _family_user_id and f.tenant_id = v_tenant;
    if v_name is null then raise exception 'requester_not_found' using errcode = '22023'; end if;
  elsif _requester_kind = 'staff' then
    v_user := auth.uid(); select p.full_name into v_name from public.profiles p where p.id = auth.uid(); v_client := null;
  else
    raise exception 'invalid_requester' using errcode = '22023';
  end if;

  insert into public.helpdesk_tickets (tenant_id, subject, description, category, priority, requester_kind, requester_user_id,
                                       requester_name, employee_id, client_id, family_user_id, channel, created_by)
  values (v_tenant, btrim(_subject), nullif(btrim(coalesce(_description, '')), ''), coalesce(_category, 'general'), coalesce(_priority, 'medium'),
          _requester_kind, v_user, v_name,
          case when _requester_kind = 'worker' then _employee_id end, v_client,
          case when _requester_kind = 'family' then _family_user_id end, _channel, auth.uid())
  returning * into t;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, auth.uid(), 'helpdesk_ticket_logged', 'helpdesk_tickets', t.id,
          jsonb_build_object('requester_kind', _requester_kind, 'channel', _channel));
  return jsonb_build_object('id', t.id, 'ref', public._helpdesk_ref(t.ticket_no), 'requester_can_see', v_user is not null);
end;
$$;
revoke all on function public.helpdesk_log(text, text, text, text, text, uuid, uuid, uuid, text) from public, anon;
grant execute on function public.helpdesk_log(text, text, text, text, text, uuid, uuid, uuid, text) to authenticated;

-- People a ticket can be logged for (staff "Log a request" picker).
create or replace function public.helpdesk_requesters(_kind text, _q text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._helpdesk_agent_tenant(); v_q text := nullif(btrim(coalesce(_q, '')), '');
begin
  if _kind = 'worker' then
    return coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'name', e.full_name, 'has_login', e.user_id is not null) order by e.full_name)
      from (select * from public.employees where tenant_id = v_tenant and deleted_at is null
              and (v_q is null or full_name ilike '%' || v_q || '%') order by full_name limit 50) e), '[]'::jsonb);
  elsif _kind = 'participant' then
    return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'has_login', c.user_id is not null) order by c.name)
      from (select * from public.clients where tenant_id = v_tenant and deleted_at is null
              and (v_q is null or name ilike '%' || v_q || '%') order by name limit 50) c), '[]'::jsonb);
  elsif _kind = 'family' then
    return coalesce((select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'client_name', c.name,
                                                         'has_login', f.user_id is not null and coalesce(f.is_active, true) and f.revoked_at is null) order by f.name)
      from (select * from public.family_portal_users where tenant_id = v_tenant
              and (v_q is null or name ilike '%' || v_q || '%') order by name limit 50) f
      left join public.clients c on c.id = f.client_id), '[]'::jsonb);
  end if;
  raise exception 'invalid_requester' using errcode = '22023';
end;
$$;
revoke all on function public.helpdesk_requesters(text, text) from public, anon;
grant execute on function public.helpdesk_requesters(text, text) to authenticated;

-- =============================================================================================
-- carry the worker tickets that did get in (staff inserts, or rows written before the worker scope
-- policy) across, so nobody's history disappears
-- =============================================================================================
insert into public.helpdesk_tickets (tenant_id, subject, description, category, priority, status, requester_kind,
                                     requester_user_id, requester_name, employee_id, channel, assigned_to,
                                     resolved_at, created_by, created_at, updated_at, last_activity_at, legacy_worker_ticket_id)
select w.tenant_id,
       case when length(btrim(w.subject)) < 3 then 'Support request' else left(btrim(w.subject), 200) end,
       left(w.description, 5000),
       case w.category when 'shift_issue' then 'shift' when 'payroll' then 'pay' when 'leave' then 'leave'
                       when 'technical' then 'technical' when 'compliance' then 'compliance' else 'general' end,
       case when w.priority in ('low','medium','high','urgent') then w.priority else 'medium' end,
       case w.status when 'in_progress' then 'in_progress' when 'resolved' then 'resolved' when 'closed' then 'closed' else 'open' end,
       'worker', w.submitted_by,
       coalesce((select e.full_name from public.employees e where e.id = w.employee_id),
                (select p.full_name from public.profiles p where p.id = w.submitted_by)),
       w.employee_id, 'portal', w.assigned_to, w.resolved_at, w.submitted_by, w.created_at, w.updated_at, w.updated_at, w.id
  from public.worker_support_tickets w
 where not exists (select 1 from public.helpdesk_tickets h where h.legacy_worker_ticket_id = w.id);

insert into public.helpdesk_ticket_messages (tenant_id, ticket_id, author_kind, author_name, body, created_at)
select h.tenant_id, h.id, 'system', null, 'Resolution: ' || left(w.resolution_notes, 4900), coalesce(w.resolved_at, w.updated_at)
  from public.worker_support_tickets w join public.helpdesk_tickets h on h.legacy_worker_ticket_id = w.id
 where nullif(btrim(coalesce(w.resolution_notes, '')), '') is not null
   and not exists (select 1 from public.helpdesk_ticket_messages m where m.ticket_id = h.id and m.author_kind = 'system');

-- The old table is no longer written by the app. Stop direct writes so a stale client can't file a
-- ticket nobody will ever see; history stays readable to staff.
drop policy if exists worker_support_tickets_retired_write on public.worker_support_tickets;
create policy worker_support_tickets_retired_write on public.worker_support_tickets as restrictive for insert to authenticated
  with check (false);
