-- Help assistant: "Talk to a person" and the ProtectorCare support inbox, help assistant upgrade PR D.
--
-- When the help assistant can't answer, the person can send the conversation to a real person:
--   a worker (an employees login in their organisation) → their own organisation: its Helpdesk when the
--     module is on, otherwise its admins and managers (helpdesk_raise's 'managers' route, answered at
--     /support-requests). Their managers know their rosters and processes; ProtectorCare doesn't.
--   everyone else — organisation admins and managers, plan managers, support coordinators, providers and
--     subcontractors, and a worker whose organisation has nobody to receive it → the ProtectorCare support
--     team (PRTCAS operators, is_prtcas_operator), in the new platform support inbox at /admin/support-inbox.
--   If neither has anyone to receive it the request is refused (no_support_contacts) rather than sent
--   somewhere nobody reads.
-- What is sent: the conversation as the assistant stored it (questions already redacted, the guides or
-- written answer it showed, which answers were marked unhelpful) and an optional message, redacted the same
-- way (e-mail addresses, phone and ID numbers). Never records from the organisation. The transcript is
-- built here from the stored turns, not from text the browser sends.
-- Replies come back into the conversation (help_conversation_get → handover.messages, "Your questions") and
-- as an in-app notification whose link reopens it (?help=<conversation id>). A conversation is handed over
-- once; after that the person replies on the same request (help_handover_reply).
--
-- platform_support_tickets / _messages are RPC-only like the help tables (RLS on, no policies, no client
-- grants). The requester reads their request only through help_conversation_get; PRTCAS operators work the
-- queue through platform_support_*; internal notes never reach the requester. Auditors can't write. Requests
-- are kept like helpdesk tickets; a deleted conversation leaves its request (help_conversation_id → null),
-- a deleted login removes both.

-- =============================================================================================
-- tables
-- =============================================================================================
create sequence if not exists public.platform_support_ticket_no_seq;

create table if not exists public.platform_support_tickets (
  id uuid primary key default gen_random_uuid(),
  ticket_no bigint not null default nextval('public.platform_support_ticket_no_seq') unique,
  requester_user_id uuid not null references auth.users(id) on delete cascade,
  requester_name text,
  requester_org text,
  requester_tenant_id uuid references public.tenants(id) on delete set null,
  persona text not null,
  help_conversation_id uuid references public.help_conversations(id) on delete set null,
  subject text not null,
  description text,
  status text not null default 'open',
  assigned_to uuid references auth.users(id) on delete set null,
  first_response_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  last_activity_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint platform_support_tickets_persona_chk
    check (persona in ('staff_admin', 'staff_employee', 'plan_manager', 'support_coordinator', 'provider', 'worker')),
  constraint platform_support_tickets_subject_len check (length(btrim(subject)) between 3 and 200),
  constraint platform_support_tickets_description_len check (description is null or length(description) <= 6000),
  constraint platform_support_tickets_status_chk check (status in ('open', 'in_progress', 'resolved', 'closed'))
);
create index if not exists platform_support_tickets_status_idx on public.platform_support_tickets (status, last_activity_at desc);
create index if not exists platform_support_tickets_requester_idx on public.platform_support_tickets (requester_user_id, created_at desc);

create table if not exists public.platform_support_messages (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null references public.platform_support_tickets(id) on delete cascade,
  author_id uuid,
  author_kind text not null,
  author_name text,
  body text not null,
  is_internal boolean not null default false,
  created_at timestamptz not null default now(),
  constraint platform_support_messages_kind_chk check (author_kind in ('requester', 'support', 'system')),
  constraint platform_support_messages_body_len check (length(btrim(body)) between 1 and 5000),
  constraint platform_support_messages_internal_chk check (not is_internal or author_kind in ('support', 'system'))
);
create index if not exists platform_support_messages_ticket_idx on public.platform_support_messages (ticket_id, created_at);

alter table public.platform_support_tickets enable row level security;
alter table public.platform_support_messages enable row level security;
-- No policies: the functions below are the only paths.
revoke all on public.platform_support_tickets from anon, authenticated;
revoke all on public.platform_support_messages from anon, authenticated;
revoke all on sequence public.platform_support_ticket_no_seq from anon, authenticated;

alter table public.help_conversations
  add column if not exists helpdesk_ticket_id uuid references public.helpdesk_tickets(id) on delete set null,
  add column if not exists support_ticket_id uuid references public.platform_support_tickets(id) on delete set null,
  add column if not exists handed_over_at timestamptz;
do $$ begin
  alter table public.help_conversations add constraint help_conversations_one_desk
    check (helpdesk_ticket_id is null or support_ticket_id is null);
exception when duplicate_object then null; end $$;

-- =============================================================================================
-- helpers
-- =============================================================================================
create or replace function public._support_ref(_no bigint)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$ select 'PS-' || lpad(_no::text, 6, '0') $$;
revoke all on function public._support_ref(bigint) from public, anon, authenticated;

-- Where a reply notification takes the person: the page their help assistant lives on, opened on the
-- conversation (HelpAssistant reads ?help=).
create or replace function public._help_conversation_link(_persona text, _conversation_id uuid)
returns text
language sql
immutable
set search_path to 'public', 'pg_catalog'
as $$
  select case _persona when 'plan_manager' then '/entity' when 'support_coordinator' then '/entity'
                       when 'provider' then '/provider-portal' when 'worker' then '/worker' else '/dashboard' end
         || coalesce('?help=' || _conversation_id::text, '')
$$;
revoke all on function public._help_conversation_link(text, uuid) from public, anon, authenticated;

-- Where "Talk to a person" goes for the caller: 'organisation' (a worker whose organisation has a Helpdesk
-- or an admin / manager to receive it), 'protectorcare' (everyone else, while PRTCAS has an operator), or
-- null when nobody could receive it.
create or replace function public._help_handover_route()
returns text
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_uid uuid := auth.uid(); r record;
begin
  if v_uid is null then return null; end if;
  if not public.is_tenant_staff(v_uid) then
    select * into r from public._helpdesk_requester();
    if r.kind = 'worker' and (public._helpdesk_enabled(r.tenant) or public._support_contacts(r.tenant) > 0) then
      return 'organisation';
    end if;
  end if;
  if public._prtcas_tenant_id() is not null and exists (select 1 from public._prtcas_operator_ids()) then
    return 'protectorcare';
  end if;
  return null;
end;
$$;
revoke all on function public._help_handover_route() from public, anon, authenticated;

-- The conversation as a person will read it, from the stored (already redacted) turns.
create or replace function public._help_transcript(_conversation_id uuid)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(string_agg(
           replace(case t.kind
             when 'question' then 'Asked: ' || coalesce(t.text, '')
             when 'guides' then 'Shown guides: ' || array_to_string(t.guide_ids, ', ')
             when 'written' then 'Written answer: '
               || coalesce(nullif(btrim(concat_ws(' ', t.answer->>'intro',
                    (select string_agg(s->>'text', ' / ' order by o)
                       from jsonb_array_elements(case when jsonb_typeof(t.answer->'steps') = 'array' then t.answer->'steps' else '[]'::jsonb end)
                            with ordinality as e(s, o)))), ''), '(no text)')
               || case when cardinality(t.screen_ids) > 0 then ' (screens: ' || array_to_string(t.screen_ids, ', ') || ')' else '' end
             when 'none' then 'No answer found' || coalesce(' — ' || t.text, '')
             else 'Not about the app'
           end, '**', '')
           || case when t.verdict is false then ' [they said this didn''t answer their question]'
                   when t.verdict then ' [they said this answered it]' else '' end,
           E'\n' order by t.seq), '')
    from public.help_conversation_turns t
   where t.conversation_id = _conversation_id;
$$;
revoke all on function public._help_transcript(uuid) from public, anon, authenticated;

-- Has someone answered since the requester last wrote? (Drives "A person replied" and the inbox badge.)
create or replace function public._support_awaiting_reply(_ticket uuid)
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce((select m.author_kind from public.platform_support_messages m
                    where m.ticket_id = _ticket and not m.is_internal and m.author_kind in ('requester', 'support')
                    order by m.created_at desc, m.id desc limit 1), 'requester') = 'requester'
$$;
revoke all on function public._support_awaiting_reply(uuid) from public, anon, authenticated;

create or replace function public._support_notify_requester(_t public.platform_support_tickets, _title text, _msg text, _type text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid;
begin
  -- notifications.tenant_id is required; plan managers, coordinators and providers have no organisation, so
  -- theirs are filed under PRTCAS (the bell reads by user, not tenant).
  v_tenant := coalesce(public.get_user_tenant_id(_t.requester_user_id), _t.requester_tenant_id, public._prtcas_tenant_id());
  if v_tenant is null then return; end if;
  insert into public.notifications (tenant_id, user_id, title, message, type, link)
  values (v_tenant, _t.requester_user_id, _title, _msg, coalesce(_type, 'info'),
          public._help_conversation_link(_t.persona, _t.help_conversation_id));
end;
$$;
revoke all on function public._support_notify_requester(public.platform_support_tickets, text, text, text) from public, anon, authenticated;

-- PRTCAS operators to tell about a request: its assignee while they are still an operator, else all of them.
create or replace function public._support_notify_operators(_t public.platform_support_tickets, _title text, _msg text, _type text)
returns int
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_plat uuid := public._prtcas_tenant_id(); v_n int := 0; v_op uuid;
begin
  if v_plat is null then return 0; end if;
  for v_op in
    select u from public._prtcas_operator_ids() u
     where _t.assigned_to is null or not public.is_prtcas_operator(_t.assigned_to) or u = _t.assigned_to
  loop
    insert into public.notifications (tenant_id, user_id, title, message, type, link)
    values (v_plat, v_op, _title, _msg, coalesce(_type, 'info'), '/admin/support-inbox?ticket=' || _t.id::text);
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public._support_notify_operators(public.platform_support_tickets, text, text, text) from public, anon, authenticated;

-- The person-to-person part of a conversation, as its owner sees it: where it went, its reference and
-- status, whether someone has replied since they last wrote, and (for one conversation) the public messages.
create or replace function public._help_handover_json(_conv public.help_conversations, _with_messages boolean)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare h public.helpdesk_tickets; s public.platform_support_tickets; v_msgs jsonb; v_person timestamptz; v_me timestamptz;
begin
  if _conv.helpdesk_ticket_id is not null then
    select * into h from public.helpdesk_tickets where id = _conv.helpdesk_ticket_id and requester_user_id = _conv.user_id;
    -- A worker who has left the organisation no longer reads its requests (same rule as helpdesk_my_tickets).
    if h.id is null or not public._helpdesk_requester_valid(h.requester_kind, h.tenant_id, h.employee_id, h.client_id, h.family_user_id) then
      return null;
    end if;
    select max(m.created_at) filter (where m.author_kind = 'staff'), max(m.created_at) filter (where m.author_kind = 'requester')
      into v_person, v_me
      from public.helpdesk_ticket_messages m where m.ticket_id = h.id and not m.is_internal;
    if _with_messages then
      select coalesce(jsonb_agg(jsonb_build_object(
               'from', case m.author_kind when 'requester' then 'you' when 'staff' then 'person' else 'system' end,
               'name', case when m.author_kind = 'requester' then null else m.author_name end,
               'body', m.body, 'at', m.created_at) order by m.created_at, m.id), '[]'::jsonb)
        into v_msgs
        from public.helpdesk_ticket_messages m where m.ticket_id = h.id and not m.is_internal;
    end if;
    return jsonb_strip_nulls(jsonb_build_object(
      'to', 'organisation', 'desk', h.routed_to, 'ref', public._helpdesk_ref(h.ticket_no), 'status', h.status,
      'sent_at', h.created_at, 'replied', coalesce(v_person > coalesce(v_me, '-infinity'::timestamptz), false), 'messages', v_msgs));
  elsif _conv.support_ticket_id is not null then
    select * into s from public.platform_support_tickets where id = _conv.support_ticket_id and requester_user_id = _conv.user_id;
    if s.id is null then return null; end if;
    if _with_messages then
      select coalesce(jsonb_agg(jsonb_build_object(
               'from', case m.author_kind when 'requester' then 'you' when 'support' then 'person' else 'system' end,
               'name', case when m.author_kind = 'requester' then null else m.author_name end,
               'body', m.body, 'at', m.created_at) order by m.created_at, m.id), '[]'::jsonb)
        into v_msgs
        from public.platform_support_messages m where m.ticket_id = s.id and not m.is_internal;
    end if;
    return jsonb_strip_nulls(jsonb_build_object(
      'to', 'protectorcare', 'ref', public._support_ref(s.ticket_no), 'status', s.status, 'sent_at', s.created_at,
      'replied', not public._support_awaiting_reply(s.id), 'messages', v_msgs));
  end if;
  return null;
end;
$$;
revoke all on function public._help_handover_json(public.help_conversations, boolean) from public, anon, authenticated;

-- =============================================================================================
-- the requester: where it would go, send it, reply on it
-- =============================================================================================
create or replace function public.help_handover_route()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_route text; r record;
begin
  perform public._help_require_writer();
  v_route := public._help_handover_route();
  if v_route = 'organisation' then
    select * into r from public._helpdesk_requester();
    return jsonb_build_object('to', 'organisation', 'desk', case when public._helpdesk_enabled(r.tenant) then 'helpdesk' else 'managers' end);
  end if;
  return jsonb_build_object('to', v_route);
end;
$$;
revoke all on function public.help_handover_route() from public, anon;
grant execute on function public.help_handover_route() to authenticated;

create or replace function public.help_handover(_conversation_id uuid, _message text default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := public._help_require_writer();
  v_conv public.help_conversations;
  v_msg text := nullif(left(public._help_redact(_message), 1000), '');
  v_subject text;
  v_transcript text;
  v_body text;
  v_route text;
  v_res jsonb;
  v_t public.platform_support_tickets;
  v_tenant uuid;
  v_name text;
  v_org text;
  v_recent int;
begin
  select * into v_conv from public.help_conversations where id = _conversation_id for update;
  if v_conv.id is null or v_conv.user_id <> v_uid then raise exception 'not_found' using errcode = '42704'; end if;
  if v_conv.helpdesk_ticket_id is not null or v_conv.support_ticket_id is not null then
    raise exception 'already_with_a_person' using errcode = '22023', hint = 'Reply on the request you already sent.';
  end if;
  if not exists (select 1 from public.help_conversation_turns where conversation_id = v_conv.id and kind = 'question') then
    raise exception 'nothing_to_send' using errcode = '22023';
  end if;

  v_subject := left('Help assistant: ' || v_conv.title, 200);
  v_transcript := public._help_transcript(v_conv.id);
  if length(v_transcript) > 4000 then v_transcript := '…' || right(v_transcript, 3999); end if; -- keep the latest turns
  v_body := coalesce('Message: ' || v_msg || E'\n\n', '') || 'From the help assistant:' || E'\n' || v_transcript;
  v_route := public._help_handover_route();

  if v_route = 'organisation' then
    -- The organisation's own desk, exactly as the worker's Support tab raises it (module gate, 'managers'
    -- route without the module, 20-a-day limit, managers notified).
    v_res := public.helpdesk_raise(v_subject, v_body, 'technical', 'medium');
    update public.help_conversations
       set helpdesk_ticket_id = (v_res->>'id')::uuid, handed_over_at = now(), updated_at = now()
     where id = v_conv.id;
    return jsonb_build_object('to', 'organisation', 'desk', v_res->>'routed_to', 'ref', v_res->>'ref');
  elsif v_route = 'protectorcare' then
    select count(*) into v_recent from public.platform_support_tickets
     where requester_user_id = v_uid and created_at > now() - interval '24 hours';
    if v_recent >= 10 then
      raise exception 'too_many_requests' using errcode = '54000', hint = 'You have sent 10 questions to ProtectorCare today. Reply on an open one instead.';
    end if;
    v_tenant := public.get_user_tenant_id(v_uid);
    select p.full_name into v_name from public.profiles p where p.id = v_uid;
    v_org := coalesce(
      (select t.name from public.tenants t where t.id = v_tenant),
      (select coalesce(b.trading_name, b.legal_name) from public.business_entity_members m
         join public.business_entities b on b.id = m.entity_id
        where m.user_id = v_uid and m.active
        order by coalesce(b.trading_name, b.legal_name) limit 1));
    insert into public.platform_support_tickets (requester_user_id, requester_name, requester_org, requester_tenant_id, persona,
                                                 help_conversation_id, subject, description)
    values (v_uid, v_name, v_org, v_tenant, v_conv.persona, v_conv.id, v_subject, v_body)
    returning * into v_t;
    perform public._support_notify_operators(v_t, 'New support question ' || public._support_ref(v_t.ticket_no),
      coalesce(v_name, 'Someone') || coalesce(' (' || v_org || ')', '') || ': ' || v_conv.title, 'info');
    update public.help_conversations
       set support_ticket_id = v_t.id, handed_over_at = now(), updated_at = now()
     where id = v_conv.id;
    return jsonb_build_object('to', 'protectorcare', 'ref', public._support_ref(v_t.ticket_no));
  end if;
  raise exception 'no_support_contacts' using errcode = '42501', hint = 'Nobody can take questions right now. Try again later.';
end;
$$;
revoke all on function public.help_handover(uuid, text) from public, anon;
grant execute on function public.help_handover(uuid, text) to authenticated;

create or replace function public.help_handover_reply(_conversation_id uuid, _body text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := public._help_require_writer();
  v_conv public.help_conversations;
  v_body text := btrim(public._help_redact(_body));
  v_t public.platform_support_tickets;
  v_res jsonb;
  v_reopened boolean := false;
begin
  select * into v_conv from public.help_conversations where id = _conversation_id for update;
  if v_conv.id is null or v_conv.user_id <> v_uid then raise exception 'not_found' using errcode = '42704'; end if;
  if length(v_body) = 0 then raise exception 'message_required' using errcode = '22023'; end if;
  if length(v_body) > 2000 then raise exception 'message_too_long' using errcode = '22023'; end if;

  if v_conv.helpdesk_ticket_id is not null then
    v_res := public.helpdesk_reply(v_conv.helpdesk_ticket_id, v_body);
    v_reopened := coalesce((v_res->>'reopened')::boolean, false);
  elsif v_conv.support_ticket_id is not null then
    select * into v_t from public.platform_support_tickets
     where id = v_conv.support_ticket_id and requester_user_id = v_uid for update;
    if v_t.id is null then raise exception 'not_found' using errcode = '42704'; end if;
    if v_t.status = 'closed' then
      raise exception 'ticket_closed' using errcode = '22023', hint = 'This request is closed. Ask a new question.';
    end if;
    insert into public.platform_support_messages (ticket_id, author_id, author_kind, author_name, body)
    values (v_t.id, v_uid, 'requester', v_t.requester_name, v_body);
    v_reopened := v_t.status = 'resolved';
    update public.platform_support_tickets
       set status = case when status = 'resolved' then 'open' else status end,
           resolved_at = case when status = 'resolved' then null else resolved_at end,
           last_activity_at = now(), updated_at = now()
     where id = v_t.id;
    perform public._support_notify_operators(v_t, 'Reply on ' || public._support_ref(v_t.ticket_no),
      coalesce(v_t.requester_name, 'The requester') || ' replied' || case when v_reopened then ' — the request is open again' else '' end || '.',
      'info');
  else
    raise exception 'not_with_a_person' using errcode = '22023';
  end if;
  update public.help_conversations set updated_at = now() where id = v_conv.id;
  return jsonb_build_object('ok', true, 'reopened', v_reopened);
end;
$$;
revoke all on function public.help_handover_reply(uuid, text) from public, anon;
grant execute on function public.help_handover_reply(uuid, text) to authenticated;

-- "Your questions" and one conversation now carry the person-to-person part (20261028180000 defined them).
create or replace function public.help_conversations_mine(_limit int default 30)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'title', c.title, 'status', c.status, 'persona', c.persona, 'updated_at', c.updated_at,
           'handover', public._help_handover_json(c, false))
           order by c.updated_at desc), '[]'::jsonb)
    from public.help_conversations c
   where c.id in (select h.id from public.help_conversations h
                   where h.user_id = auth.uid()
                   order by h.updated_at desc
                   limit greatest(1, least(coalesce(_limit, 30), 100)));
$$;
revoke all on function public.help_conversations_mine(int) from public, anon;
grant execute on function public.help_conversations_mine(int) to authenticated;

create or replace function public.help_conversation_get(_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_conv public.help_conversations;
begin
  select * into v_conv from public.help_conversations where id = _id and user_id = auth.uid();
  if v_conv.id is null then raise exception 'not_found' using errcode = '42704'; end if;
  return jsonb_build_object(
    'id', v_conv.id, 'title', v_conv.title, 'status', v_conv.status, 'persona', v_conv.persona, 'updated_at', v_conv.updated_at,
    'handover', public._help_handover_json(v_conv, true),
    'turns', coalesce((select jsonb_agg(jsonb_build_object(
                         'id', t.id, 'seq', t.seq, 'kind', t.kind, 'text', t.text, 'guide_ids', t.guide_ids,
                         'screen_ids', t.screen_ids, 'answer', t.answer, 'verdict', t.verdict) order by t.seq)
                         from public.help_conversation_turns t where t.conversation_id = v_conv.id), '[]'::jsonb));
end;
$$;
revoke all on function public.help_conversation_get(uuid) from public, anon;
grant execute on function public.help_conversation_get(uuid) to authenticated;

-- =============================================================================================
-- PRTCAS: the support inbox
-- =============================================================================================
create or replace function public._support_ticket_json(t public.platform_support_tickets, _with_messages boolean)
returns jsonb
language sql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
  select jsonb_build_object(
    'id', t.id, 'ref', public._support_ref(t.ticket_no), 'subject', t.subject, 'description', t.description,
    'status', t.status, 'persona', t.persona, 'requester_name', t.requester_name, 'requester_org', t.requester_org,
    'requester_email', (select u.email from auth.users u where u.id = t.requester_user_id),
    'assigned_to', t.assigned_to, 'assignee_name', (select p.full_name from public.profiles p where p.id = t.assigned_to),
    'created_at', t.created_at, 'last_activity_at', t.last_activity_at, 'first_response_at', t.first_response_at,
    'awaiting_reply', t.status in ('open', 'in_progress') and public._support_awaiting_reply(t.id))
  || case when _with_messages then jsonb_build_object('messages', (
       select coalesce(jsonb_agg(jsonb_build_object(
                'id', m.id, 'author_kind', m.author_kind, 'author_name', m.author_name, 'body', m.body,
                'is_internal', m.is_internal, 'created_at', m.created_at) order by m.created_at, m.id), '[]'::jsonb)
         from public.platform_support_messages m where m.ticket_id = t.id)) else '{}'::jsonb end
$$;
revoke all on function public._support_ticket_json(public.platform_support_tickets, boolean) from public, anon, authenticated;

-- _status: 'active' (open / in progress) | 'resolved' (resolved / closed) | 'all'
create or replace function public.platform_support_queue(_status text default 'active')
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_status text := coalesce(_status, 'active');
begin
  perform public._require_prtcas();
  if v_status not in ('active', 'resolved', 'all') then raise exception 'invalid_status' using errcode = '22023'; end if;
  return jsonb_build_object(
    'counts', (select jsonb_build_object(
                 'awaiting_reply', count(*) filter (where status in ('open', 'in_progress') and public._support_awaiting_reply(id)),
                 'active', count(*) filter (where status in ('open', 'in_progress')),
                 'resolved', count(*) filter (where status in ('resolved', 'closed')))
               from public.platform_support_tickets),
    'tickets', coalesce((
      select jsonb_agg(public._support_ticket_json(t, true) order by t.last_activity_at desc)
        from public.platform_support_tickets t
       where t.id in (select s.id from public.platform_support_tickets s
                       where v_status = 'all'
                          or (v_status = 'active' and s.status in ('open', 'in_progress'))
                          or (v_status = 'resolved' and s.status in ('resolved', 'closed'))
                       order by s.last_activity_at desc limit 200)), '[]'::jsonb));
end;
$$;
revoke all on function public.platform_support_queue(text) from public, anon;
grant execute on function public.platform_support_queue(text) to authenticated;

create or replace function public.platform_support_post(_ticket_id uuid, _body text, _internal boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := public._require_prtcas();
  v_internal boolean := coalesce(_internal, false);
  v_body text := btrim(coalesce(_body, ''));
  t public.platform_support_tickets;
  v_me text;
begin
  if public.current_user_is_auditor() then raise exception 'auditor_read_only' using errcode = '42501'; end if;
  select * into t from public.platform_support_tickets where id = _ticket_id for update;
  if t.id is null then raise exception 'not_found' using errcode = '42704'; end if;
  if t.status = 'closed' then raise exception 'ticket_closed' using errcode = '22023'; end if;
  if length(v_body) = 0 then raise exception 'message_required' using errcode = '22023'; end if;
  if length(v_body) > 5000 then raise exception 'message_too_long' using errcode = '22023'; end if;
  select p.full_name into v_me from public.profiles p where p.id = v_uid;
  insert into public.platform_support_messages (ticket_id, author_id, author_kind, author_name, body, is_internal)
  values (t.id, v_uid, 'support', v_me, v_body, v_internal);
  update public.platform_support_tickets
     set first_response_at = case when v_internal then first_response_at else coalesce(first_response_at, now()) end,
         status = case when status = 'open' and not v_internal then 'in_progress' else status end,
         assigned_to = coalesce(assigned_to, v_uid),
         last_activity_at = now(), updated_at = now()
   where id = t.id;
  if not v_internal then
    update public.help_conversations set updated_at = now() where id = t.help_conversation_id;
    perform public._support_notify_requester(t, 'ProtectorCare replied to your question', t.subject, 'info');
  end if;
  return jsonb_build_object('ok', true, 'requester_notified', not v_internal);
end;
$$;
revoke all on function public.platform_support_post(uuid, text, boolean) from public, anon;
grant execute on function public.platform_support_post(uuid, text, boolean) to authenticated;

create or replace function public.platform_support_set_status(_ticket_id uuid, _status text)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := public._require_prtcas();
  v_plat uuid := public._prtcas_tenant_id();
  t public.platform_support_tickets;
  n public.platform_support_tickets;
  v_me text;
begin
  if public.current_user_is_auditor() then raise exception 'auditor_read_only' using errcode = '42501'; end if;
  if _status is null or _status not in ('open', 'in_progress', 'resolved', 'closed') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  select * into t from public.platform_support_tickets where id = _ticket_id for update;
  if t.id is null then raise exception 'not_found' using errcode = '42704'; end if;
  if t.status = 'closed' then raise exception 'ticket_closed' using errcode = '22023'; end if;
  if t.status = _status then raise exception 'no_change' using errcode = '22023'; end if;

  update public.platform_support_tickets
     set status = _status,
         resolved_at = case when _status = 'resolved' then now() when _status in ('open', 'in_progress') then null else resolved_at end,
         closed_at = case when _status = 'closed' then now() else closed_at end,
         assigned_to = coalesce(assigned_to, v_uid),
         last_activity_at = now(), updated_at = now()
   where id = t.id
  returning * into n;
  select p.full_name into v_me from public.profiles p where p.id = v_uid;
  insert into public.platform_support_messages (ticket_id, author_id, author_kind, author_name, body, is_internal)
  values (t.id, v_uid, 'system', v_me, 'Status changed from ' || replace(t.status, '_', ' ') || ' to ' || replace(n.status, '_', ' ') || '.', true);
  if v_plat is not null then
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (v_plat, v_uid, 'platform_support_status', 'platform_support_tickets', t.id,
            jsonb_build_object('status', t.status), jsonb_build_object('status', n.status));
  end if;
  if n.status in ('resolved', 'closed') then
    update public.help_conversations set updated_at = now() where id = n.help_conversation_id;
    perform public._support_notify_requester(n, 'Your question ' || public._support_ref(n.ticket_no) || ' is ' || n.status,
      n.subject || case when n.status = 'resolved' then ' — reply if it isn''t sorted.' else '.' end, 'success');
  end if;
  return public._support_ticket_json(n, false);
end;
$$;
revoke all on function public.platform_support_set_status(uuid, text) from public, anon;
grant execute on function public.platform_support_set_status(uuid, text) to authenticated;

-- =============================================================================================
-- sidebar count: support questions waiting on PRTCAS (20261002010000 defined the rest unchanged)
-- =============================================================================================
create or replace function public.admin_nav_badges()
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid; v_prtcas boolean;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then return '{}'::jsonb; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  v_prtcas := public.is_prtcas_operator(v_uid);
  return jsonb_strip_nulls(jsonb_build_object(
    'timesheet_approvals', (select count(*) from public.worker_timesheets w where w.tenant_id = v_tenant and w.status = 'submitted'),
    'profile_change_approvals', (select count(*) from public.profile_change_requests r where r.tenant_id = v_tenant and r.status = 'pending'),
    'subcontractor_claims', (select count(*) from public.subcontractor_shift_claims c where c.tenant_id = v_tenant and c.status = 'pending_review'),
    'restricted_payments', (select count(*) from public.payment_restrictions p where p.tenant_id = v_tenant and p.status <> 'cleared'),
    'portal_requests',
        (select count(*) from public.portal_requests pr where pr.tenant_id = v_tenant and pr.status = 'pending')
      + (select count(*) from public.approval_requests ar where ar.tenant_id = v_tenant and ar.request_type = 'worker_access' and ar.status = 'pending'),
    'prtcas_approvals', case when v_prtcas then
        (select count(*) from public.approval_instances i join public.approval_workflows w on w.id = i.workflow_id
          where i.tenant_id = v_tenant and i.status = 'pending'
            and (public.has_role(v_uid, 'platform_admin'::app_role)
                 or exists (select 1 from public.user_roles ur where ur.user_id = v_uid
                             and ur.role::text = (coalesce(i.steps, w.steps) -> i.current_step ->> 'approver_role'))))
      + (select count(*) from public.business_entities b where b.tenant_id = v_tenant and b.onboarding_status in ('submitted', 'changes_requested'))
      + (select count(*) from public.employees e where e.tenant_id = v_tenant and e.onboarding_status = 'submitted')
      + (select count(*) from public.care_plans cp where cp.tenant_id = v_tenant and cp.review_status = 'pending_review') end,
    'regulatory_notices', case when v_prtcas then
        (select count(*) from public.platform_regulatory_notices n where n.status <> 'acknowledged') end,
    'ai_staged', case when v_prtcas then
        (select count(*) from public.care_plans cp where cp.review_status = 'pending_review')
      + (select count(*) from public.pm_invoice_intake i where i.status = 'extracted') end,
    'sales_enquiries', case when v_prtcas then
        (select count(*) from public.leads l join public.tenants t on t.id = l.tenant_id and t.is_platform is true
          where l.demo_request_id is not null and l.deleted_at is null and l.status = 'new') end,
    'support_inbox', case when v_prtcas then
        (select count(*) from public.platform_support_tickets s
          where s.status in ('open', 'in_progress') and public._support_awaiting_reply(s.id)) end));
end; $$;
revoke all on function public.admin_nav_badges() from public, anon;
grant execute on function public.admin_nav_badges() to authenticated;

select public._attach_auditor_write_block();
