-- G16 — Team Chat and the Knowledge Base on the worker phone app (/m).
--
-- The phone app authenticates with a PIN session (worker_mobile_sessions), not a Supabase login, so
-- the web RPCs (chat_*, kb_*) — which act as auth.uid() — were unreachable from it. These
-- worker_mobile_* wrappers resolve the session to the worker's OWN staff login
-- (_worker_mobile_user: valid, unexpired, not suspended session; employees.user_id) and run the very
-- same RPC as that login for the duration of the call, so every rule is the web's rule: Team Chat
-- membership (_chat_is_team — viewers / auditors excluded; owner decision 1 Oct), the Discuss module
-- gate, private channels, Knowledge Base audience and published-only reads, acknowledgements.
-- Only reading, posting, joining a public channel, direct messages and acknowledging are exposed —
-- not channel creation, archiving or article editing.
--
-- The identity is set transaction-locally (set_config(..., true)) and restored before returning; an
-- error rolls the subtransaction back, which reverts it too. Every wrapper is VOLATILE (they call
-- worker_mobile_validate_session, which writes) — see worker_mobile_volatility_guard.

create or replace function public._wm_as_worker_login(_session_token text)
returns uuid
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v record;
begin
  select * into v from public._worker_mobile_user(_session_token);   -- raises on invalid session / no_account
  perform set_config('request.jwt.claim.sub', v.user_id::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', v.user_id, 'role', 'authenticated')::text, true);
  return v.user_id;
end; $$;
revoke all on function public._wm_as_worker_login(text) from public, anon, authenticated;

create or replace function public._wm_restore_claims(_claims text, _sub text)
returns void
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
begin
  perform set_config('request.jwt.claims', coalesce(_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(_sub, ''), true);
end; $$;
revoke all on function public._wm_restore_claims(text, text) from public, anon, authenticated;

-- One dispatcher keeps the save / impersonate / restore sequence in a single place.
create or replace function public._wm_chat_call(_session_token text, _op text, _id uuid default null, _body text default null, _before timestamptz default null)
returns jsonb
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_claims text := current_setting('request.jwt.claims', true); v_sub text := current_setting('request.jwt.claim.sub', true); r jsonb;
begin
  perform public._wm_as_worker_login(_session_token);
  r := case _op
         when 'overview'     then public.chat_overview()
         when 'messages'     then public.chat_messages(_id, _before, 50)
         when 'post'         then public.chat_post(_id, _body)
         when 'mark_read'    then public.chat_mark_read(_id)
         when 'join'         then public.chat_join(_id)
         when 'dm_thread'    then public.chat_dm_thread(_id, _before, 50)
         when 'dm_send'      then public.chat_dm_send(_id, _body)
         when 'dm_mark_read' then public.chat_dm_mark_read(_id)
         when 'kb_library'   then public.kb_library()
         when 'kb_ack'       then public.kb_acknowledge(_id)
       end;
  if r is null and _op not in ('overview','messages','post','mark_read','join','dm_thread','dm_send','dm_mark_read','kb_library','kb_ack') then
    raise exception 'invalid_operation';
  end if;
  perform public._wm_restore_claims(v_claims, v_sub);
  return r;
end; $$;
revoke all on function public._wm_chat_call(text, text, uuid, text, timestamptz) from public, anon, authenticated;

create or replace function public.worker_mobile_chat_overview(_session_token text)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'overview');
$$;
create or replace function public.worker_mobile_chat_messages(_session_token text, _channel_id uuid, _before timestamptz default null)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'messages', _channel_id, null, _before);
$$;
create or replace function public.worker_mobile_chat_post(_session_token text, _channel_id uuid, _body text)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'post', _channel_id, _body);
$$;
create or replace function public.worker_mobile_chat_mark_read(_session_token text, _channel_id uuid)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'mark_read', _channel_id);
$$;
create or replace function public.worker_mobile_chat_join(_session_token text, _channel_id uuid)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'join', _channel_id);
$$;
create or replace function public.worker_mobile_chat_dm_thread(_session_token text, _other uuid, _before timestamptz default null)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'dm_thread', _other, null, _before);
$$;
create or replace function public.worker_mobile_chat_dm_send(_session_token text, _other uuid, _body text)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'dm_send', _other, _body);
$$;
create or replace function public.worker_mobile_chat_dm_mark_read(_session_token text, _other uuid)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'dm_mark_read', _other);
$$;
create or replace function public.worker_mobile_kb_library(_session_token text)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'kb_library');
$$;
create or replace function public.worker_mobile_kb_acknowledge(_session_token text, _article_id uuid)
returns jsonb language sql volatile security definer set search_path to 'public', 'pg_catalog' as $$
  select public._wm_chat_call(_session_token, 'kb_ack', _article_id);
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'worker_mobile_chat_overview(text)', 'worker_mobile_chat_messages(text, uuid, timestamptz)', 'worker_mobile_chat_post(text, uuid, text)',
    'worker_mobile_chat_mark_read(text, uuid)', 'worker_mobile_chat_join(text, uuid)', 'worker_mobile_chat_dm_thread(text, uuid, timestamptz)',
    'worker_mobile_chat_dm_send(text, uuid, text)', 'worker_mobile_chat_dm_mark_read(text, uuid)', 'worker_mobile_kb_library(text)',
    'worker_mobile_kb_acknowledge(text, uuid)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
