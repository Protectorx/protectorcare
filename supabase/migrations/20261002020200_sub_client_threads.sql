-- G13 — a subcontractor can start a conversation with its own clients.
--
-- Before: Messages → New message offered only PRTCAS operations and the subcontractor's workers.
-- Now: start_subcontractor_client_thread(_mirror_client_id, _body) opens (or reuses) a one-to-one
-- thread between the subcontractor user and the client's PORTAL LOGIN. Scope: only a mirror client
-- of the caller's own subcontractor tenant (an active allocation from PRTCAS), and only when that
-- participant has a portal login (clients.user_id on the participant) — otherwise
-- client_has_no_login. The thread lives in the subcontractor's tenant with client_id = the mirror.
--
-- The participant reads and answers it in the phone portal's Messages: mportal_messages now also
-- returns 'other_threads' (conversations a subcontractor started with them), and
-- mportal_send_sub_message posts into one of those — only threads the participant is on whose
-- client is a mirror of THEIR participant record.

create or replace function public.start_subcontractor_client_thread(_mirror_client_id uuid, _body text)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); v_own uuid;
        v_login uuid; v_name text; v_thread uuid; v_sub text;
begin
  if v_uid is null or v_entity is null then raise exception 'not_authorised'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select b.own_tenant_id, coalesce(b.trading_name, b.legal_name) into v_own, v_sub from public.business_entities b where b.id = v_entity;

  select p.user_id, m.name into v_login, v_name
    from public.clients m
    join public.clients p on p.id = m.source_participant_id and p.deleted_at is null
   where m.id = _mirror_client_id and m.tenant_id = v_own and m.deleted_at is null and m.status = 'active';
  if v_name is null then raise exception 'not_authorised'; end if;                 -- not this subcontractor's client
  if v_login is null or v_login = v_uid then raise exception 'client_has_no_login'; end if;
  if exists (select 1 from public.portal_access_suspensions s
              where s.user_id = v_login and s.kind = 'client_portal' and s.lifted_at is null) then
    raise exception 'client_portal_suspended';
  end if;

  select mt.id into v_thread from public.message_threads mt
   where mt.tenant_id = v_own and mt.thread_type = 'direct' and mt.client_id = _mirror_client_id
     and exists (select 1 from public.thread_participants a where a.thread_id = mt.id and a.user_id = v_uid)
     and exists (select 1 from public.thread_participants a where a.thread_id = mt.id and a.user_id = v_login)
     and (select count(*) from public.thread_participants a where a.thread_id = mt.id) = 2
   order by mt.updated_at desc limit 1;
  if v_thread is null then
    insert into public.message_threads (tenant_id, thread_type, title, client_id, created_by)
    values (v_own, 'direct', v_name || ' — ' || coalesce(v_sub, 'subcontractor'), _mirror_client_id, v_uid) returning id into v_thread;
    insert into public.thread_participants (thread_id, user_id, role) values (v_thread, v_uid, 'owner'), (v_thread, v_login, 'member');
  end if;
  v_thread := public.send_subcontractor_message(v_thread, _body);
  -- the participant's notification lives in their own (PRTCAS) tenant, where their portal reads it
  perform public._notify_user(p.tenant_id, v_login, 'New message from ' || coalesce(v_sub, 'your provider'), left(btrim(_body), 140), 'info', '/m/p/messages')
     from public.clients m join public.clients p on p.id = m.source_participant_id where m.id = _mirror_client_id;
  return v_thread;
end; $$;
revoke all on function public.start_subcontractor_client_thread(uuid, text) from public, anon;
grant execute on function public.start_subcontractor_client_thread(uuid, text) to authenticated;

-- Conversations a subcontractor started with this participant (thread client = a mirror of them).
create or replace function public._mportal_sub_threads(_uid uuid, _participant uuid)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'thread_id', t.id,
           'with', coalesce((select coalesce(b.trading_name, b.legal_name) from public.business_entities b where b.own_tenant_id = t.tenant_id order by b.created_at limit 1), 'Your provider'),
           'unread', (select count(*) from public.secure_messages sm where sm.thread_id = t.id and sm.sender_id <> _uid
                        and sm.created_at > coalesce(tp.last_read_at, 'epoch'::timestamptz)),
           'messages', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'mine', m.sender_id = _uid,
                                 'sender', case when m.sender_id = _uid then 'You' else coalesce(pr.full_name, 'Provider') end,
                                 'body', public._msg_decode(m.encrypted_content), 'at', m.created_at) order by m.created_at), '[]'::jsonb)
                          from (select * from public.secure_messages sm where sm.thread_id = t.id order by sm.created_at desc limit 200) m
                          left join public.profiles pr on pr.id = m.sender_id)
         ) order by t.updated_at desc), '[]'::jsonb)
    from public.message_threads t
    join public.thread_participants tp on tp.thread_id = t.id and tp.user_id = _uid
    join public.clients mc on mc.id = t.client_id and mc.source_participant_id = _participant
   where t.tenant_id = mc.tenant_id and t.tenant_id <> (select c.tenant_id from public.clients c where c.id = _participant);
$$;
revoke all on function public._mportal_sub_threads(uuid, uuid) from public, anon, authenticated;

create or replace function public.mportal_messages()
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record; v_thread uuid; v_other jsonb := '[]'::jsonb;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  v_thread := public._mportal_my_thread(auth.uid(), v.vclient);
  if v_thread is not null then
    update public.thread_participants set last_read_at = now() where thread_id = v_thread and user_id = auth.uid();
  end if;
  if v.vrole = 'participant' then v_other := public._mportal_sub_threads(auth.uid(), v.vclient); end if;
  return jsonb_build_object('thread_id', v_thread, 'coordinator', public._mportal_coordinator_names(v.vclient),
    'messages', case when v_thread is null then '[]'::jsonb else public._mportal_thread_messages(v_thread, auth.uid(), v.vtenant) end,
    'other_threads', v_other);
end; $$;
revoke all on function public.mportal_messages() from public, anon;
grant execute on function public.mportal_messages() to authenticated;

create or replace function public.mportal_mark_sub_thread_read(_thread_id uuid)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  update public.thread_participants tp set last_read_at = now()
   where tp.thread_id = _thread_id and tp.user_id = auth.uid()
     and exists (select 1 from public.message_threads t join public.clients mc on mc.id = t.client_id
                  where t.id = _thread_id and mc.source_participant_id = v.vclient);
end; $$;
revoke all on function public.mportal_mark_sub_thread_read(uuid) from public, anon;
grant execute on function public.mportal_mark_sub_thread_read(uuid) to authenticated;

-- The participant replies in a subcontractor conversation.
create or replace function public.mportal_send_sub_message(_thread_id uuid, _body text)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v record; t record; r record;
begin
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  if v.vrole <> 'participant' then raise exception 'not_a_participant'; end if;
  select mt.id, mt.tenant_id into t
    from public.message_threads mt
    join public.thread_participants tp on tp.thread_id = mt.id and tp.user_id = v_uid
    join public.clients mc on mc.id = mt.client_id and mc.tenant_id = mt.tenant_id and mc.source_participant_id = v.vclient
   where mt.id = _thread_id;
  if t.id is null then raise exception 'not_a_participant'; end if;
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type)
  values (t.tenant_id, t.id, v_uid, public._msg_encode(btrim(_body)), 'text');
  update public.message_threads set updated_at = now() where id = t.id;
  update public.thread_participants set last_read_at = now() where thread_id = t.id and user_id = v_uid;
  for r in select p.user_id from public.thread_participants p where p.thread_id = t.id and p.user_id <> v_uid loop
    perform public._notify_user(t.tenant_id, r.user_id, 'New message from ' || coalesce(v.vname, 'a client'),
      left(btrim(_body), 140), 'info', '/provider-portal/messages');
  end loop;
  return t.id;
end; $$;
revoke all on function public.mportal_send_sub_message(uuid, text) from public, anon;
grant execute on function public.mportal_send_sub_message(uuid, text) to authenticated;

-- The subcontractor's thread list labels these conversations as "client" (the login is the
-- participant's, which lives in PRTCAS's tenant, not on the mirror).
do $$
declare d text; n int;
begin
  d := pg_get_functiondef('public.get_my_subcontractor_threads()'::regprocedure);
  select count(*) into n from regexp_matches(d, 'when exists \(select 1 from public\.clients c where c\.user_id = o\.user_id and c\.tenant_id = v_own\) then ''client''', 'g');
  if n <> 1 then raise exception 'G13: get_my_subcontractor_threads patch expected 1 match, found %', n; end if;
  d := replace(d, 'when exists (select 1 from public.clients c where c.user_id = o.user_id and c.tenant_id = v_own) then ''client''',
    'when exists (select 1 from public.clients c where c.user_id = o.user_id and c.tenant_id = v_own) then ''client''
                when exists (select 1 from public.clients m join public.clients p on p.id = m.source_participant_id
                              where m.tenant_id = v_own and m.deleted_at is null and p.user_id = o.user_id) then ''client''');
  execute d;
end $$;
