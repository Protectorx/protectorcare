-- Team Chat (module `discuss`, every plan): channels and direct messages for a provider's own team —
-- the "Team Chat" module in the catalogue and the Communications sidebar group, which was a
-- placeholder route.
--
-- The tables (channels, channel_members, channel_messages, direct_messages) have existed since March
-- but nothing used them, and their RLS was unsafe to build on:
--   * channels / channel_members / channel_messages had ONE permissive policy: tenant_id = the
--     caller's tenant, FOR ALL. Every profile in the tenant — including participant and family portal
--     logins and partner users, whose profiles carry the provider's tenant_id — could read every
--     "private" channel's messages, post into any channel as anyone (author_id was not checked), add
--     themselves to private channels and delete channels.
--   * direct_messages let any tenant profile (again including clients and family) message anyone,
--     and did not check that the recipient was in the same tenant.
-- This migration replaces those policies. Reads are RLS-scoped (so Realtime works); every write goes
-- through the RPCs below.
--
-- Who can chat: a tenant's TEAM — employees, managers, company admins and platform admins of the
-- tenant. Never auditors, viewers, participants, family, partners or providers.
--
-- Channels: public (any team member reads and may join) or private (members only). Whoever creates a
-- channel owns it; owners and managers add people to private channels and archive channels. Every
-- tenant gets a public #general on first use. Messages cannot be edited or deleted by the app (the
-- record stays as written).

-- =============================================================================================
-- schema additions
-- =============================================================================================
alter table public.channels add column if not exists is_archived boolean not null default false;
alter table public.channels add column if not exists is_default boolean not null default false;
alter table public.channel_members add column if not exists last_read_at timestamptz;
create unique index if not exists channels_tenant_default_uidx on public.channels (tenant_id) where is_default;
create unique index if not exists channels_tenant_name_uidx on public.channels (tenant_id, lower(name)) where not is_archived;
create index if not exists channel_messages_channel_created_idx on public.channel_messages (channel_id, created_at desc);

do $$ begin
  alter table public.channels add constraint channels_name_len check (length(btrim(name)) between 2 and 60);
exception when duplicate_object then null; when check_violation then null; end $$;
do $$ begin
  alter table public.channel_messages add constraint channel_messages_body_len check (length(btrim(body)) between 1 and 4000) not valid;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.direct_messages add constraint direct_messages_body_len check (length(btrim(body)) between 1 and 4000) not valid;
exception when duplicate_object then null; end $$;

-- =============================================================================================
-- who is on the team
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
     and not exists (select 1 from public.user_roles ur where ur.user_id = _uid and ur.role = 'auditor')
$$;
revoke all on function public._chat_is_team(uuid, uuid) from public, anon, authenticated;

create or replace function public._chat_can_see_channel(_channel uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select exists (
    select 1 from public.channels c
     where c.id = _channel
       and public._chat_is_team(auth.uid(), c.tenant_id)
       and (not c.is_private or exists (select 1 from public.channel_members m where m.channel_id = c.id and m.user_id = auth.uid())))
$$;
revoke all on function public._chat_can_see_channel(uuid) from public, anon;
grant execute on function public._chat_can_see_channel(uuid) to authenticated;

create or replace function public._chat_is_team_self(_tenant uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$ select public._chat_is_team(auth.uid(), _tenant) $$;
revoke all on function public._chat_is_team_self(uuid) from public, anon;
grant execute on function public._chat_is_team_self(uuid) to authenticated;

-- =============================================================================================
-- RLS: reads only, scoped to the team; writes via RPC
-- =============================================================================================
drop policy if exists "Tenant isolation" on public.channels;
drop policy if exists chat_channels_read on public.channels;
create policy chat_channels_read on public.channels for select to authenticated
  using (public._chat_can_see_channel(id));

drop policy if exists "Tenant isolation for channel_members" on public.channel_members;
drop policy if exists chat_members_read on public.channel_members;
create policy chat_members_read on public.channel_members for select to authenticated
  using (user_id = auth.uid() or public._chat_can_see_channel(channel_id));

drop policy if exists "Tenant isolation" on public.channel_messages;
drop policy if exists chat_messages_read on public.channel_messages;
create policy chat_messages_read on public.channel_messages for select to authenticated
  using (public._chat_can_see_channel(channel_id));

drop policy if exists "Users can mark own DMs as read" on public.direct_messages;
drop policy if exists "Users can see own DMs" on public.direct_messages;
drop policy if exists "Users can send DMs in tenant" on public.direct_messages;
drop policy if exists chat_dm_read on public.direct_messages;
create policy chat_dm_read on public.direct_messages for select to authenticated
  using ((sender_id = auth.uid() or recipient_id = auth.uid()) and public._chat_is_team_self(tenant_id));

revoke insert, update, delete on public.channels, public.channel_members, public.channel_messages, public.direct_messages from anon, authenticated;
grant select on public.channels, public.channel_members, public.channel_messages, public.direct_messages to authenticated;

-- =============================================================================================
-- RPC helpers
-- =============================================================================================
create or replace function public._chat_tenant()
returns uuid
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if not public._chat_is_team(v_uid, v_tenant) then raise exception 'not_authorised' using errcode = '42501'; end if;
  if not exists (select 1 from public.tenant_modules m where m.tenant_id = v_tenant and m.module_id = 'discuss' and m.is_enabled) then
    raise exception 'chat_not_enabled' using errcode = '42501';
  end if;
  return v_tenant;
end;
$$;
revoke all on function public._chat_tenant() from public, anon, authenticated;

create or replace function public._chat_name(_uid uuid)
returns text
language sql
stable
security definer
set search_path = public, pg_catalog
as $$ select coalesce((select p.full_name from public.profiles p where p.id = _uid), 'Former team member') $$;
revoke all on function public._chat_name(uuid) from public, anon, authenticated;

create or replace function public._chat_can_manage(_channel public.channels)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select public.is_tenant_staff(auth.uid())
      or exists (select 1 from public.channel_members m where m.channel_id = _channel.id and m.user_id = auth.uid() and m.role = 'owner')
$$;
revoke all on function public._chat_can_manage(public.channels) from public, anon, authenticated;

-- =============================================================================================
-- RPCs
-- =============================================================================================
create or replace function public.chat_overview()
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); v_me uuid := auth.uid();
begin
  -- Every team gets a public #general the first time anyone opens chat.
  insert into public.channels (tenant_id, name, description, is_private, is_default, created_by)
  select v_tenant, 'general', 'Everyone on the team', false, true, v_me
   where not exists (select 1 from public.channels where tenant_id = v_tenant and is_default)
  on conflict do nothing;

  return jsonb_build_object(
    'me', v_me,
    'is_manager', public.is_tenant_staff(v_me),
    'channels', coalesce((
      select jsonb_agg(x order by (x->>'is_default')::boolean desc, x->>'name')
        from (
          select jsonb_build_object(
                   'id', c.id, 'name', c.name, 'description', c.description, 'is_private', c.is_private,
                   'is_default', c.is_default, 'is_member', m.user_id is not null, 'my_role', m.role,
                   'can_manage', public._chat_can_manage(c),
                   'members', (select count(*) from public.channel_members mm where mm.channel_id = c.id),
                   'last_message_at', (select max(cm.created_at) from public.channel_messages cm where cm.channel_id = c.id),
                   'unread', case when m.user_id is null then 0 else
                     (select count(*) from public.channel_messages cm where cm.channel_id = c.id and cm.author_id is distinct from v_me
                        and cm.created_at > coalesce(m.last_read_at, m.joined_at)) end) x
            from public.channels c
            left join public.channel_members m on m.channel_id = c.id and m.user_id = v_me
           where c.tenant_id = v_tenant and not c.is_archived
             and (not c.is_private or m.user_id is not null)
        ) s), '[]'::jsonb),
    'people', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', p.id, 'name', coalesce(p.full_name, 'Unnamed'),
               'unread', (select count(*) from public.direct_messages d where d.tenant_id = v_tenant and d.sender_id = p.id and d.recipient_id = v_me and not d.is_read),
               'last_at', (select max(d.created_at) from public.direct_messages d where d.tenant_id = v_tenant
                             and ((d.sender_id = p.id and d.recipient_id = v_me) or (d.sender_id = v_me and d.recipient_id = p.id))))
             order by p.full_name)
        from public.profiles p
       where p.tenant_id = v_tenant and p.id <> v_me and public._chat_is_team(p.id, v_tenant)), '[]'::jsonb));
end;
$$;
revoke all on function public.chat_overview() from public, anon;
grant execute on function public.chat_overview() to authenticated;

create or replace function public.chat_create_channel(_name text, _description text default null, _private boolean default false,
                                                      _member_ids uuid[] default '{}')
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); v_id uuid; v_name text := lower(regexp_replace(btrim(coalesce(_name, '')), '\s+', '-', 'g')); u uuid; v_added int := 0;
begin
  if length(v_name) < 2 or length(v_name) > 60 then raise exception 'invalid_channel_name' using errcode = '22023', hint = 'Use 2–60 characters.'; end if;
  if _description is not null and length(_description) > 300 then raise exception 'description_too_long' using errcode = '22023'; end if;
  if exists (select 1 from public.channels where tenant_id = v_tenant and lower(name) = v_name and not is_archived) then
    raise exception 'channel_exists' using errcode = '23505', hint = 'A channel with that name already exists.';
  end if;
  insert into public.channels (tenant_id, name, description, is_private, created_by)
  values (v_tenant, v_name, nullif(btrim(coalesce(_description, '')), ''), coalesce(_private, false), auth.uid())
  returning id into v_id;
  insert into public.channel_members (channel_id, user_id, tenant_id, role, last_read_at) values (v_id, auth.uid(), v_tenant, 'owner', now());
  foreach u in array coalesce(_member_ids, '{}') loop
    if u <> auth.uid() and public._chat_is_team(u, v_tenant) then
      insert into public.channel_members (channel_id, user_id, tenant_id, role) values (v_id, u, v_tenant, 'member') on conflict do nothing;
      v_added := v_added + 1;
      perform public._notify_user(v_tenant, u, 'Added to #' || v_name, public._chat_name(auth.uid()) || ' added you to a ' ||
        case when coalesce(_private, false) then 'private ' else '' end || 'channel.', 'info', '/discuss?channel=' || v_id::text);
    end if;
  end loop;
  return jsonb_build_object('id', v_id, 'name', v_name, 'added', v_added);
end;
$$;
revoke all on function public.chat_create_channel(text, text, boolean, uuid[]) from public, anon;
grant execute on function public.chat_create_channel(text, text, boolean, uuid[]) to authenticated;

create or replace function public.chat_join(_channel_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); c public.channels;
begin
  select * into c from public.channels where id = _channel_id and tenant_id = v_tenant;
  if c.id is null or c.is_archived then raise exception 'channel_not_found' using errcode = '42501'; end if;
  if c.is_private then raise exception 'channel_private' using errcode = '42501', hint = 'Ask the channel owner to add you.'; end if;
  insert into public.channel_members (channel_id, user_id, tenant_id, role, last_read_at) values (c.id, auth.uid(), v_tenant, 'member', now())
  on conflict (channel_id, user_id) do nothing;
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.chat_join(uuid) from public, anon;
grant execute on function public.chat_join(uuid) to authenticated;

create or replace function public.chat_leave(_channel_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); c public.channels;
begin
  select * into c from public.channels where id = _channel_id and tenant_id = v_tenant;
  if c.id is null then raise exception 'channel_not_found' using errcode = '42501'; end if;
  if c.is_default then raise exception 'cannot_leave_default' using errcode = '22023', hint = 'Everyone stays in #general.'; end if;
  delete from public.channel_members where channel_id = c.id and user_id = auth.uid();
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.chat_leave(uuid) from public, anon;
grant execute on function public.chat_leave(uuid) to authenticated;

create or replace function public.chat_add_members(_channel_id uuid, _user_ids uuid[])
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); c public.channels; u uuid; v_added int := 0; v_skipped int := 0;
begin
  select * into c from public.channels where id = _channel_id and tenant_id = v_tenant;
  if c.id is null or c.is_archived or not public._chat_can_see_channel(c.id) then raise exception 'channel_not_found' using errcode = '42501'; end if;
  if c.is_private and not public._chat_can_manage(c) then raise exception 'not_authorised' using errcode = '42501'; end if;
  if cardinality(coalesce(_user_ids, '{}')) > 200 then raise exception 'too_many_members' using errcode = '22023'; end if;
  foreach u in array coalesce(_user_ids, '{}') loop
    if public._chat_is_team(u, v_tenant) then
      insert into public.channel_members (channel_id, user_id, tenant_id, role) values (c.id, u, v_tenant, 'member') on conflict (channel_id, user_id) do nothing;
      if found then
        v_added := v_added + 1;
        perform public._notify_user(v_tenant, u, 'Added to #' || c.name, public._chat_name(auth.uid()) || ' added you to the channel.', 'info', '/discuss?channel=' || c.id::text);
      end if;
    else
      v_skipped := v_skipped + 1;
    end if;
  end loop;
  return jsonb_build_object('added', v_added, 'skipped', v_skipped);
end;
$$;
revoke all on function public.chat_add_members(uuid, uuid[]) from public, anon;
grant execute on function public.chat_add_members(uuid, uuid[]) to authenticated;

create or replace function public.chat_archive_channel(_channel_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); c public.channels;
begin
  select * into c from public.channels where id = _channel_id and tenant_id = v_tenant for update;
  if c.id is null or not public._chat_can_see_channel(c.id) then raise exception 'channel_not_found' using errcode = '42501'; end if;
  if c.is_default then raise exception 'cannot_archive_default' using errcode = '22023'; end if;
  if not public._chat_can_manage(c) then raise exception 'not_authorised' using errcode = '42501'; end if;
  update public.channels set is_archived = true, updated_at = now() where id = c.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (v_tenant, auth.uid(), 'chat_channel_archived', 'channels', c.id, jsonb_build_object('name', c.name));
  return jsonb_build_object('ok', true);
end;
$$;
revoke all on function public.chat_archive_channel(uuid) from public, anon;
grant execute on function public.chat_archive_channel(uuid) to authenticated;

create or replace function public.chat_messages(_channel_id uuid, _before timestamptz default null, _limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant();
begin
  if not exists (select 1 from public.channels c where c.id = _channel_id and c.tenant_id = v_tenant) or not public._chat_can_see_channel(_channel_id) then
    raise exception 'channel_not_found' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', m.id, 'author_id', m.author_id, 'author', public._chat_name(m.author_id),
                                        'body', m.body, 'created_at', m.created_at, 'mine', m.author_id = auth.uid())
                     order by m.created_at, m.id)
      from public.channel_messages m
     where m.id in (select x.id from public.channel_messages x
                     where x.channel_id = _channel_id and (_before is null or x.created_at < _before)
                     order by x.created_at desc limit least(greatest(coalesce(_limit, 50), 1), 200))
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.chat_messages(uuid, timestamptz, int) from public, anon;
grant execute on function public.chat_messages(uuid, timestamptz, int) to authenticated;

create or replace function public.chat_post(_channel_id uuid, _body text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); c public.channels; v_id uuid;
begin
  select * into c from public.channels where id = _channel_id and tenant_id = v_tenant;
  if c.id is null or not public._chat_can_see_channel(c.id) then raise exception 'channel_not_found' using errcode = '42501'; end if;
  if c.is_archived then raise exception 'channel_archived' using errcode = '22023'; end if;
  if _body is null or length(btrim(_body)) = 0 then raise exception 'message_required' using errcode = '22023'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long' using errcode = '22023'; end if;
  -- Posting in a public channel joins it.
  insert into public.channel_members (channel_id, user_id, tenant_id, role, last_read_at) values (c.id, auth.uid(), v_tenant, 'member', now())
  on conflict (channel_id, user_id) do update set last_read_at = now();
  insert into public.channel_messages (channel_id, tenant_id, author_id, body) values (c.id, v_tenant, auth.uid(), btrim(_body)) returning id into v_id;
  update public.channels set updated_at = now() where id = c.id;
  return jsonb_build_object('id', v_id);
end;
$$;
revoke all on function public.chat_post(uuid, text) from public, anon;
grant execute on function public.chat_post(uuid, text) to authenticated;

create or replace function public.chat_mark_read(_channel_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant();
begin
  update public.channel_members set last_read_at = now()
   where channel_id = _channel_id and user_id = auth.uid() and tenant_id = v_tenant;
  return jsonb_build_object('ok', found);
end;
$$;
revoke all on function public.chat_mark_read(uuid) from public, anon;
grant execute on function public.chat_mark_read(uuid) to authenticated;

create or replace function public.chat_dm_thread(_other uuid, _before timestamptz default null, _limit int default 50)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); v_me uuid := auth.uid();
begin
  if not public._chat_is_team(_other, v_tenant) then raise exception 'person_not_found' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('id', d.id, 'author_id', d.sender_id, 'author', public._chat_name(d.sender_id),
                                        'body', d.body, 'created_at', d.created_at, 'mine', d.sender_id = v_me, 'is_read', d.is_read)
                     order by d.created_at, d.id)
      from public.direct_messages d
     where d.id in (select x.id from public.direct_messages x
                     where x.tenant_id = v_tenant
                       and ((x.sender_id = v_me and x.recipient_id = _other) or (x.sender_id = _other and x.recipient_id = v_me))
                       and (_before is null or x.created_at < _before)
                     order by x.created_at desc limit least(greatest(coalesce(_limit, 50), 1), 200))
  ), '[]'::jsonb);
end;
$$;
revoke all on function public.chat_dm_thread(uuid, timestamptz, int) from public, anon;
grant execute on function public.chat_dm_thread(uuid, timestamptz, int) to authenticated;

create or replace function public.chat_dm_send(_other uuid, _body text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); v_me uuid := auth.uid(); v_id uuid; v_had_unread boolean;
begin
  if _other = v_me then raise exception 'cannot_message_self' using errcode = '22023'; end if;
  if not public._chat_is_team(_other, v_tenant) then raise exception 'person_not_found' using errcode = '42501'; end if;
  if _body is null or length(btrim(_body)) = 0 then raise exception 'message_required' using errcode = '22023'; end if;
  if length(_body) > 4000 then raise exception 'message_too_long' using errcode = '22023'; end if;
  select exists (select 1 from public.direct_messages where tenant_id = v_tenant and sender_id = v_me and recipient_id = _other and not is_read)
    into v_had_unread;
  insert into public.direct_messages (tenant_id, sender_id, recipient_id, body) values (v_tenant, v_me, _other, btrim(_body)) returning id into v_id;
  -- One bell notification per unread run, not one per message.
  if not v_had_unread then
    perform public._notify_user(v_tenant, _other, 'New message from ' || public._chat_name(v_me), left(btrim(_body), 140), 'info',
                                '/discuss?dm=' || v_me::text);
  end if;
  return jsonb_build_object('id', v_id);
end;
$$;
revoke all on function public.chat_dm_send(uuid, text) from public, anon;
grant execute on function public.chat_dm_send(uuid, text) to authenticated;

create or replace function public.chat_dm_mark_read(_other uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare v_tenant uuid := public._chat_tenant(); v_n int;
begin
  update public.direct_messages set is_read = true, read_at = now()
   where tenant_id = v_tenant and sender_id = _other and recipient_id = auth.uid() and not is_read;
  get diagnostics v_n = row_count;
  return jsonb_build_object('marked', v_n);
end;
$$;
revoke all on function public.chat_dm_mark_read(uuid) from public, anon;
grant execute on function public.chat_dm_mark_read(uuid) to authenticated;
