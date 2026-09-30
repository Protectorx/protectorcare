-- Review of 20260930050000_helpdesk: a requester keeps seeing their requests only while the
-- relationship that let them raise it still holds.
--
-- Found in review: requester access was `requester_user_id = auth.uid()` for good. A family member
-- whose access the participant withdrew (revoked / deactivated / expired / unapproved) could still
-- read — and reply on — every help request they had raised about the participant, including staff
-- replies. The same held for a login detached from its client record, and a worker whose employee
-- record was removed. Withdrawn consent must cut access, so each read and reply now re-checks:
--   worker       an employees row in the ticket's tenant with this login, not deleted
--   participant  the ticket's client still has this login and is not deleted
--   family       the ticket's family contact still has this login and is active, not revoked,
--                approved and unexpired
--   staff        still staff of the ticket's tenant

create or replace function public._helpdesk_requester_valid(_kind text, _tenant uuid, _employee uuid, _client uuid, _family uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select case _kind
    when 'worker' then exists (select 1 from public.employees e where e.id = _employee and e.tenant_id = _tenant
                                 and e.user_id = auth.uid() and e.deleted_at is null)
    when 'participant' then exists (select 1 from public.clients c where c.id = _client and c.tenant_id = _tenant
                                      and c.user_id = auth.uid() and c.deleted_at is null)
    when 'family' then exists (select 1 from public.family_portal_users f where f.id = _family and f.tenant_id = _tenant
                                 and f.user_id = auth.uid() and coalesce(f.is_active, true) and f.revoked_at is null
                                 and coalesce(f.approval_status, 'approved') = 'approved'
                                 and (f.expires_at is null or f.expires_at > now()))
    when 'staff' then public.get_user_tenant_id(auth.uid()) = _tenant and public.is_tenant_staff(auth.uid())
    else false end
$$;
revoke all on function public._helpdesk_requester_valid(text, uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public._helpdesk_requester_valid(text, uuid, uuid, uuid, uuid) to authenticated;

drop policy if exists helpdesk_tickets_read on public.helpdesk_tickets;
create policy helpdesk_tickets_read on public.helpdesk_tickets for select to authenticated
  using (
    public._helpdesk_is_agent(tenant_id)
    or (requester_user_id = auth.uid()
        and public._helpdesk_requester_valid(requester_kind, tenant_id, employee_id, client_id, family_user_id))
  );

drop policy if exists helpdesk_messages_read on public.helpdesk_ticket_messages;
create policy helpdesk_messages_read on public.helpdesk_ticket_messages for select to authenticated
  using (
    public._helpdesk_is_agent(tenant_id)
    or (not is_internal and exists (
      select 1 from public.helpdesk_tickets t
       where t.id = ticket_id and t.requester_user_id = auth.uid()
         and public._helpdesk_requester_valid(t.requester_kind, t.tenant_id, t.employee_id, t.client_id, t.family_user_id)))
  );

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
declare t public.helpdesk_tickets; v_name text; v_reopened boolean := false;
begin
  if auth.uid() is null or public.current_user_is_auditor() then raise exception 'not_authorised' using errcode = '42501'; end if;
  select * into t from public.helpdesk_tickets where id = _ticket_id and requester_user_id = auth.uid() for update;
  if t.id is null or not public._helpdesk_requester_valid(t.requester_kind, t.tenant_id, t.employee_id, t.client_id, t.family_user_id) then
    raise exception 'ticket_not_found' using errcode = '42501';
  end if;
  if not public._helpdesk_enabled(t.tenant_id) then raise exception 'helpdesk_not_enabled' using errcode = '42501'; end if;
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

-- Staff are told a reply will reach the person only while their access is valid.
create or replace function public.helpdesk_post(_ticket_id uuid, _body text, _internal boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._helpdesk_agent_tenant(); t public.helpdesk_tickets; v_me text; v_notified boolean := false; v_can_see boolean;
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
  v_can_see := t.requester_user_id is not null and public._helpdesk_requester_access_ok(t);
  if not coalesce(_internal, false) and v_can_see and t.requester_user_id <> auth.uid() then
    perform public._notify_user(v_tenant, t.requester_user_id, 'Reply to your request ' || public._helpdesk_ref(t.ticket_no),
      t.subject, 'info', public._helpdesk_requester_link(t.requester_kind));
    v_notified := true;
  end if;
  return jsonb_build_object('ok', true, 'requester_notified', v_notified, 'requester_can_see', not coalesce(_internal, false) and v_can_see);
end;
$$;
revoke all on function public.helpdesk_post(uuid, text, boolean) from public, anon;
grant execute on function public.helpdesk_post(uuid, text, boolean) to authenticated;

-- The same validity test, evaluated for the ticket's requester (not the caller) — for staff-side
-- decisions such as "will this reply reach them?".
create or replace function public._helpdesk_requester_access_ok(t public.helpdesk_tickets)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select case t.requester_kind
    when 'worker' then exists (select 1 from public.employees e where e.id = t.employee_id and e.tenant_id = t.tenant_id
                                 and e.user_id = t.requester_user_id and e.deleted_at is null)
    when 'participant' then exists (select 1 from public.clients c where c.id = t.client_id and c.tenant_id = t.tenant_id
                                      and c.user_id = t.requester_user_id and c.deleted_at is null)
    when 'family' then exists (select 1 from public.family_portal_users f where f.id = t.family_user_id and f.tenant_id = t.tenant_id
                                 and f.user_id = t.requester_user_id and coalesce(f.is_active, true) and f.revoked_at is null
                                 and coalesce(f.approval_status, 'approved') = 'approved'
                                 and (f.expires_at is null or f.expires_at > now()))
    when 'staff' then public.get_user_tenant_id(t.requester_user_id) = t.tenant_id and public.is_tenant_staff(t.requester_user_id)
    else false end
$$;
revoke all on function public._helpdesk_requester_access_ok(public.helpdesk_tickets) from public, anon, authenticated;

-- The staff ticket JSON's has_login now means "has a login that can still see this".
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
    'has_login', t.requester_user_id is not null and public._helpdesk_requester_access_ok(t)
  ) else '{}'::jsonb end
$$;
revoke all on function public._helpdesk_ticket_json(public.helpdesk_tickets, boolean) from public, anon, authenticated;
