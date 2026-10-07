-- BR-1 space rework, step 5: messages and family access for a PRTCAS space.
--
-- A space's own conversations (with its workers and its clients) live in the PRTCAS tenant, partitioned by
-- message_threads.subcontractor_entity_id; a conversation with PRTCAS operations is an ordinary PRTCAS thread the
-- space owner takes part in. The subcontractor message functions, the client phone portal and the worker phone app
-- read and write these; a space worker's "message my managers" now reaches the subcontractor's owners/admins, never
-- PRTCAS staff. Family access covers the space's allocated clients. Legacy own-tenant workspaces are unchanged.

alter table public.message_threads add column if not exists subcontractor_entity_id uuid references public.business_entities(id);
create index if not exists message_threads_subcontractor_entity_idx on public.message_threads (subcontractor_entity_id) where subcontractor_entity_id is not null;
comment on column public.message_threads.subcontractor_entity_id is 'BR-1 space partition: a conversation owned by that PRTCAS subcontractor (with its workers or clients), held in the PRTCAS tenant.';

create or replace function public.get_my_subcontractor_threads()
returns table(id uuid, from_name text, from_kind text, last_message text, last_at timestamptz, unread integer, awaiting_reply boolean)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); v_umbrella uuid; v_own uuid;
begin
  if v_uid is null or v_entity is null then return; end if;
  select b.tenant_id, b.own_tenant_id into v_umbrella, v_own from public.business_entities b where b.id = v_entity;
  return query
  with t as (
    select mt.id as tid, mt.tenant_id as ttenant, mt.subcontractor_entity_id as tpart, mt.title, mt.created_at as tcreated, p.last_read_at
      from public.thread_participants p
      join public.message_threads mt on mt.id = p.thread_id
     where p.user_id = v_uid and mt.tenant_id in (v_umbrella, v_own)
       and (mt.subcontractor_entity_id is null or mt.subcontractor_entity_id = v_entity)
  ), oth as (
    select t.tid, o.user_id,
           case when exists (select 1 from public.employees e where e.user_id = o.user_id
                              and ((v_own is not null and e.tenant_id = v_own) or e.subcontractor_entity_id = v_entity)) then 'worker'
                when exists (select 1 from public._sub_client_pairs(v_entity) cp join public.clients c on c.id = cp.participant_id
                              where c.user_id = o.user_id) then 'client'
                when v_own is not null and exists (select 1 from public.clients c where c.user_id = o.user_id and c.tenant_id = v_own) then 'client'
                else 'team' end as kind
      from t join public.thread_participants o on o.thread_id = t.tid and o.user_id <> v_uid
  ), lastm as (
    select distinct on (m.thread_id) m.thread_id, m.sender_id, m.encrypted_content, m.created_at
      from public.secure_messages m where m.thread_id in (select t.tid from t)
     order by m.thread_id, m.created_at desc
  )
  select t.tid,
         case when t.ttenant = v_umbrella and ((v_own is not null and v_umbrella <> v_own) or (v_own is null and t.tpart is null)) then 'PRTCAS operations'
              else coalesce((select string_agg(coalesce(pr.full_name, 'Team member'), ', ' order by pr.full_name)
                               from oth o left join public.profiles pr on pr.id = o.user_id where o.tid = t.tid), t.title, 'Conversation') end,
         case when t.ttenant = v_umbrella and ((v_own is not null and v_umbrella <> v_own) or (v_own is null and t.tpart is null)) then 'prtcas'
              else coalesce((select min(o.kind) from oth o where o.tid = t.tid and o.kind <> 'team'), 'team') end,
         public._msg_decode(l.encrypted_content),
         coalesce(l.created_at, t.tcreated),
         (select count(*)::int from public.secure_messages m where m.thread_id = t.tid and m.sender_id <> v_uid
             and m.created_at > coalesce(t.last_read_at, 'epoch'::timestamptz)),
         coalesce(l.sender_id <> v_uid, false)
    from t left join lastm l on l.thread_id = t.tid
   order by 5 desc
   limit 100;
end; $$;

create or replace function public.start_subcontractor_worker_thread(_employee_id uuid, _body text)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); v_own uuid; v_umbrella uuid;
        v_worker uuid; v_name text; v_thread uuid; v_home uuid;
begin
  if v_uid is null or v_entity is null then raise exception 'not_authorised'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select b.own_tenant_id, b.tenant_id into v_own, v_umbrella from public.business_entities b where b.id = v_entity;
  select e.user_id, e.full_name into v_worker, v_name from public.employees e
   where e.id = _employee_id and e.is_active and e.deleted_at is null
     and ((v_own is not null and e.tenant_id = v_own) or (v_own is null and e.subcontractor_entity_id = v_entity));
  if v_worker is null then raise exception 'worker_has_no_login'; end if;
  if v_worker = v_uid then raise exception 'not_authorised'; end if;
  v_home := coalesce(v_own, v_umbrella);

  select mt.id into v_thread from public.message_threads mt
   where mt.tenant_id = v_home and mt.thread_type = 'direct'
     and (v_own is not null or mt.subcontractor_entity_id = v_entity)
     and exists (select 1 from public.thread_participants a where a.thread_id = mt.id and a.user_id = v_uid)
     and exists (select 1 from public.thread_participants a where a.thread_id = mt.id and a.user_id = v_worker)
     and (select count(*) from public.thread_participants a where a.thread_id = mt.id) = 2
   order by mt.updated_at desc limit 1;
  if v_thread is null then
    insert into public.message_threads (tenant_id, thread_type, title, created_by, subcontractor_entity_id)
    values (v_home, 'direct', v_name, v_uid, case when v_own is null then v_entity end) returning id into v_thread;
    insert into public.thread_participants (thread_id, user_id, role) values (v_thread, v_uid, 'owner'), (v_thread, v_worker, 'member');
  end if;
  return public.send_subcontractor_message(v_thread, _body);
end; $$;

-- _mirror_client_id: a legacy mirror client, or (space) the PRTCAS client allocated to the space.
create or replace function public.start_subcontractor_client_thread(_mirror_client_id uuid, _body text)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_entity uuid := public._my_subcontractor_entity(); v_own uuid; v_umbrella uuid;
        v_login uuid; v_name text; v_thread uuid; v_sub text; v_ptenant uuid; v_home uuid;
begin
  if v_uid is null or v_entity is null then raise exception 'not_authorised'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select b.own_tenant_id, b.tenant_id, coalesce(b.trading_name, b.legal_name) into v_own, v_umbrella, v_sub from public.business_entities b where b.id = v_entity;

  select p.user_id, m.name, p.tenant_id into v_login, v_name, v_ptenant
    from public._sub_client_pairs(v_entity) cp
    join public.clients m on m.id = cp.client_id and m.deleted_at is null and m.status = 'active'
    join public.clients p on p.id = cp.participant_id and p.deleted_at is null
   where cp.client_id = _mirror_client_id;
  if v_name is null then raise exception 'not_authorised'; end if;
  if v_login is null or v_login = v_uid then raise exception 'client_has_no_login'; end if;
  if exists (select 1 from public.portal_access_suspensions s
              where s.user_id = v_login and s.kind = 'client_portal' and s.lifted_at is null) then
    raise exception 'client_portal_suspended';
  end if;
  v_home := coalesce(v_own, v_umbrella);

  select mt.id into v_thread from public.message_threads mt
   where mt.tenant_id = v_home and mt.thread_type = 'direct' and mt.client_id = _mirror_client_id
     and (v_own is not null or mt.subcontractor_entity_id = v_entity)
     and exists (select 1 from public.thread_participants a where a.thread_id = mt.id and a.user_id = v_uid)
     and exists (select 1 from public.thread_participants a where a.thread_id = mt.id and a.user_id = v_login)
     and (select count(*) from public.thread_participants a where a.thread_id = mt.id) = 2
   order by mt.updated_at desc limit 1;
  if v_thread is null then
    insert into public.message_threads (tenant_id, thread_type, title, client_id, created_by, subcontractor_entity_id)
    values (v_home, 'direct', v_name || ' — ' || coalesce(v_sub, 'subcontractor'), _mirror_client_id, v_uid, case when v_own is null then v_entity end)
    returning id into v_thread;
    insert into public.thread_participants (thread_id, user_id, role) values (v_thread, v_uid, 'owner'), (v_thread, v_login, 'member');
  end if;
  v_thread := public.send_subcontractor_message(v_thread, _body);
  perform public._notify_user(v_ptenant, v_login, 'New message from ' || coalesce(v_sub, 'your provider'), left(btrim(_body), 140), 'info', '/m/p/messages');
  return v_thread;
end; $$;

-- The client phone portal: legacy mirror-client threads and (space) partitioned threads about this client.
create or replace function public._mportal_sub_threads(_uid uuid, _participant uuid)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'thread_id', t.id,
           'with', coalesce((select coalesce(b.trading_name, b.legal_name) from public.business_entities b
                              where (t.subcontractor_entity_id is not null and b.id = t.subcontractor_entity_id)
                                 or (t.subcontractor_entity_id is null and b.own_tenant_id = t.tenant_id)
                              order by b.created_at limit 1), 'Your provider'),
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
   where (t.subcontractor_entity_id is not null and t.client_id = _participant)
      or (t.subcontractor_entity_id is null and exists (
            select 1 from public.clients mc where mc.id = t.client_id and mc.source_participant_id = _participant and mc.tenant_id = t.tenant_id
              and t.tenant_id <> (select c.tenant_id from public.clients c where c.id = _participant)));
$$;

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
   where mt.id = _thread_id
     and ((mt.subcontractor_entity_id is not null and mt.client_id = v.vclient)
          or exists (select 1 from public.clients mc where mc.id = mt.client_id and mc.tenant_id = mt.tenant_id and mc.source_participant_id = v.vclient));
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

create or replace function public.mportal_mark_sub_thread_read(_thread_id uuid)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._mportal_subject(false) as (vrole text, vtenant uuid, vclient uuid, vfamily uuid, vscope text, vname text);
  update public.thread_participants tp set last_read_at = now()
   where tp.thread_id = _thread_id and tp.user_id = auth.uid()
     and exists (select 1 from public.message_threads t
                  where t.id = _thread_id
                    and ((t.subcontractor_entity_id is not null and t.client_id = v.vclient)
                         or exists (select 1 from public.clients mc where mc.id = t.client_id and mc.source_participant_id = v.vclient)));
end; $$;

-- The worker phone app: a space worker's new "managers" thread goes to their subcontractor.
create or replace function public.worker_mobile_send_message(_session_token text, _thread_id uuid, _body text)
returns uuid language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare w record; v_thread uuid := _thread_id; v_name text; v_space uuid;
begin
  select * into w from public._worker_mobile_user(_session_token);
  if length(btrim(coalesce(_body, ''))) = 0 then raise exception 'empty_message'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long'; end if;
  select full_name into v_name from public.employees where id = w.employee_id;
  select e.subcontractor_entity_id into v_space from public.employees e where e.id = w.employee_id;
  if v_thread is null and v_space is not null then
    -- BR-1 space worker: "managers" are their subcontractor's owners/admins, never PRTCAS staff.
    insert into public.message_threads (tenant_id, thread_type, title, created_by, subcontractor_entity_id)
    values (w.tenant_id, 'direct', coalesce(v_name, 'Worker') || ' — managers', w.user_id, v_space)
    returning id into v_thread;
    insert into public.thread_participants (thread_id, user_id, role) values (v_thread, w.user_id, 'owner');
    insert into public.thread_participants (thread_id, user_id, role)
    select distinct v_thread, m.user_id, 'member'
      from public.business_entity_members m
     where m.entity_id = v_space and m.active and m.role in ('owner', 'admin') and m.user_id <> w.user_id;
  elsif v_thread is null then
    insert into public.message_threads (tenant_id, thread_type, title, created_by)
    values (w.tenant_id, 'direct', coalesce(v_name, 'Worker') || ' — managers', w.user_id)
    returning id into v_thread;
    insert into public.thread_participants (thread_id, user_id, role) values (v_thread, w.user_id, 'owner');
    insert into public.thread_participants (thread_id, user_id, role)
    select distinct v_thread, ur.user_id, 'member'
      from public.user_roles ur join public.profiles pr on pr.id = ur.user_id
     where pr.tenant_id = w.tenant_id and ur.role in ('manager'::app_role, 'company_admin'::app_role)
       and ur.user_id <> w.user_id;
  elsif not exists (select 1 from public.thread_participants tp join public.message_threads t on t.id = tp.thread_id
                     where tp.thread_id = v_thread and tp.user_id = w.user_id and t.tenant_id = w.tenant_id) then
    raise exception 'not_a_participant';
  end if;
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type)
  values (w.tenant_id, v_thread, w.user_id, public._msg_encode(btrim(_body)), 'text');
  update public.message_threads set updated_at = now() where id = v_thread;
  update public.thread_participants set last_read_at = now() where thread_id = v_thread and user_id = w.user_id;
  return v_thread;
end; $$;


-- Family access for the space's clients (and legacy mirror clients, as before).
create or replace function public.get_my_subcontractor_portal_users()
returns table(kind text, ref_id uuid, client_id uuid, client_name text, user_name text, relationship text, status text)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if v_entity is null then return; end if;
  return query
  with mine as (
    select m.id as mirror_id, m.name as mname, p.id as pid, p.user_id as puser
      from public._sub_client_pairs(v_entity) cp
      join public.clients m on m.id = cp.client_id and m.deleted_at is null and m.status = 'active'
      join public.clients p on p.id = cp.participant_id and p.deleted_at is null
  )
  select 'client'::text, mine.mirror_id, mine.mirror_id, mine.mname, mine.mname, null::text,
         case when mine.puser is null then 'none'
              when (select au.last_sign_in_at from auth.users au where au.id = mine.puser) is null then 'invited'
              else 'active' end
    from mine
  union all
  select 'family'::text, f.id, mine.mirror_id, mine.mname, coalesce(f.name, 'Family member'), f.relationship,
         case when not coalesce(f.is_active, false) then 'suspended'
              when f.approval_status = 'pending' then 'pending'
              when f.verified_at is null then 'invited'
              else 'active' end
    from mine join public.family_portal_users f on f.client_id = mine.pid and f.revoked_at is null;
end; $$;

create or replace function public.set_subcontractor_family_access(_family_id uuid, _active boolean)
returns void language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_entity uuid := public._my_subcontractor_entity();
begin
  if auth.uid() is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  if v_entity is null then raise exception 'not_authorised'; end if;
  update public.family_portal_users f set is_active = _active, updated_at = now()
   where f.id = _family_id and f.revoked_at is null
     and exists (select 1 from public._sub_client_pairs(v_entity) cp join public.clients m on m.id = cp.client_id
                  where cp.participant_id = f.client_id and m.deleted_at is null and m.status = 'active');
  if not found then raise exception 'not_authorised'; end if;
end; $$;
