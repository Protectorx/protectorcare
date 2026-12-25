-- 20261114100000_secure_messages_participant_rls (gap NEW-shared-44): a secure-message conversation is readable and
-- writable only by its participants. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Personas (fixtures below): tenant A's worker (creates the conversations), manager, company admin, viewer, a second
-- worker and an auditor; tenant B's manager; a family login of tenant A (tenant-less, as portal-invite leaves it);
-- anon.
--
-- Every client statement is written the way use-secure-messaging.ts sends it (the back-office Messages panel, the
-- Client Management messaging tab and the Worker Portal all use that hook; the worker phone app, the care app and the
-- subcontractor portal go through SECURITY DEFINER RPCs, pinned by C4 and by their own suites).
--
-- Pins:
--   L   the legitimate flows: createThread (the thread insert reads its id back before anyone is added; the creator
--       adds itself and the others in ONE insert, direct and group); the thread list (own participations, then the
--       threads); sendMessage (insert as itself + bump updated_at); the message list; markRead (others' messages'
--       read flags + its own last_read_at); a viewer who IS a participant reads, posts and marks read; a participant
--       leaves a conversation; the manager on a family member's coordinator conversation reads and replies; the
--       creator sees a thread it has not added anyone to yet
--   A   the attack: no login that is not a participant - viewer, company admin, another worker, the auditor, tenant
--       B's manager, the family login, anon - reads a conversation, its messages or its participants, posts into it,
--       marks it read, bumps it, deletes it or adds itself to it; a participant who did not create the thread adds
--       nobody; nobody edits a message's body / sender / thread or a thread's title / client / creator; nobody
--       deletes a message (its own included) or a thread; nobody marks its own message read; a creator that added
--       only others no longer sees the thread and can add no one else; tenant B cannot open a thread in tenant A;
--       a tenant-less participant (the family login) reads and writes only through the care-app RPCs; participants
--       see only their own participation row; the helpers answer only for the caller
--   C   catalog: the permissive policies of the three tables are exactly the migration's; the restrictive ties and
--       auditor policies are still there; the column grants; the helpers are definer with a pinned search_path and
--       not executable by anon; no SECURITY INVOKER function in public reads or writes the three tables

\set ON_ERROR_STOP on
begin;

create temp table sm_ctx (k text primary key, v uuid) on commit drop;
create temp table sm_fail (msg text not null) on commit drop;
create temp table sm_res (label text, got text, expect text) on commit drop;

-- Runs one statement as a login (anon when p_uid is NULL). Returns 'rows:<n>', 'val:<first column>' (p_val) or
-- 'err:<sqlstate>[:perm|:rls|:auditor]' (a missing privilege, RLS, the auditor read-only trigger). The statement is undone unless p_keep (a kept statement that fails is undone anyway).
create function pg_temp.sm_try(p_uid uuid, p_sql text, p_keep boolean default false, p_val boolean default false) returns text
language plpgsql as $f$
declare
  n bigint;
  v text;
  v_out text;
  v_state text;
  v_msg text;
  v_detail text;
  v_role text := case when p_uid is null then 'anon' else 'authenticated' end;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then json_build_object('role', v_role)::text
         else json_build_object('sub', p_uid, 'role', v_role)::text end, true);
  perform set_config('role', v_role, true);
  begin
    if p_val then
      execute p_sql into v_out;
      v := 'val:' || coalesce(v_out, '<null>');
    else
      execute p_sql;
      get diagnostics n = row_count;
      v := 'rows:' || n::text;
    end if;
    if not p_keep then
      raise exception using errcode = 'P0001', message = 'sm_undo', detail = v;
    end if;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'sm_undo' then
      v := v_detail;
    else
      v := 'err:' || v_state || case
             when v_msg like 'permission denied%' then ':perm'
             when v_msg like '%row-level security%' then ':rls'
             when v_msg like 'auditor_read_only%' then ':auditor'
             else '' end;
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

create function pg_temp.sm_check(p_label text, p_got text, p_expect text) returns void
language plpgsql as $f$
begin
  insert into sm_res values (p_label, p_got, p_expect);
  if p_got is distinct from p_expect then
    insert into sm_fail values (format('[%s: got %s, expected %s]', p_label, coalesce(p_got, '<null>'), p_expect));
  end if;
end $f$;

create function pg_temp.sm_id(p_k text) returns uuid language sql stable as $f$ select v from sm_ctx where k = p_k $f$;

-- ---- fixtures ---------------------------------------------------------------------------------------------------
do $$
declare
  v_tag text := substr(md5(random()::text), 1, 8);
  v_ta uuid; v_tb uuid; c_a uuid;
  v_wrk uuid := gen_random_uuid(); v_mgr uuid := gen_random_uuid(); v_cad uuid := gen_random_uuid();
  v_vw uuid := gen_random_uuid(); v_wrk2 uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid();
  v_mgr_b uuid := gen_random_uuid(); v_fam uuid := gen_random_uuid();
  t2 uuid; tf uuid;
begin
  insert into public.tenants (name, slug, plan) values ('SM A', 'sma-' || v_tag, 'business') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('SM B', 'smb-' || v_tag, 'business') returning id into v_tb;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'sm-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_wrk, v_mgr, v_cad, v_vw, v_wrk2, v_aud, v_mgr_b, v_fam]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_wrk, v_ta, 'SM Worker A'), (v_mgr, v_ta, 'SM Manager A'), (v_cad, v_ta, 'SM Company admin A'),
    (v_vw, v_ta, 'SM Viewer A'), (v_wrk2, v_ta, 'SM Worker A2'), (v_aud, v_ta, 'SM Auditor'),
    (v_mgr_b, v_tb, 'SM Manager B'), (v_fam, null, 'SM Family')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_wrk, 'employee'), (v_mgr, 'manager'), (v_cad, 'company_admin'), (v_vw, 'viewer'), (v_wrk2, 'employee'),
    (v_aud, 'auditor'), (v_mgr_b, 'manager'), (v_fam, 'family')
    on conflict do nothing;
  insert into public.clients (tenant_id, name, segment) values (v_ta, 'SM Client A', 'ndis') returning id into c_a;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_ta, c_a, (select email from auth.users where id = v_fam), 'SM Family', 'Mother', true, v_fam);
  -- the auditor's assignment, without the module gate its trigger applies (as the other suites seed it)
  set local session_replication_role = replica;
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (v_aud, v_ta, v_cad, 'active', v_cad, now());
  set local session_replication_role = origin;

  -- T2: a group conversation the company admin started with worker A2 and the viewer (as the hook writes it)
  insert into public.message_threads (tenant_id, thread_type, title, created_by) values (v_ta, 'group', 'SM group', v_cad)
  returning id into t2;
  insert into public.thread_participants (thread_id, user_id, role) values (t2, v_cad, 'owner'), (t2, v_wrk2, 'member'), (t2, v_vw, 'member');
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type) values (v_ta, t2, v_cad, 'c20=', 'text');
  -- TF: a family member's coordinator conversation, as mportal_send_message (definer) creates it: the family login
  -- (tenant-less) and the manager
  insert into public.message_threads (tenant_id, thread_type, title, client_id, created_by)
  values (v_ta, 'portal', 'SM coordinator', c_a, v_fam) returning id into tf;
  insert into public.thread_participants (thread_id, user_id, role) values (tf, v_fam, 'owner'), (tf, v_mgr, 'member');
  insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type) values (v_ta, tf, v_fam, 'ZmFt', 'text');

  insert into sm_ctx values ('ta', v_ta), ('tb', v_tb), ('client_a', c_a), ('worker_a', v_wrk), ('manager_a', v_mgr),
    ('company_admin_a', v_cad), ('viewer_a', v_vw), ('worker_a2', v_wrk2), ('auditor_a', v_aud), ('manager_b', v_mgr_b),
    ('family_a', v_fam), ('t2', t2), ('tf', tf);
end $$;

-- ---- L: the legitimate flows ------------------------------------------------------------------------------------
do $$
declare
  v_ta uuid := pg_temp.sm_id('ta');
  v_wrk uuid := pg_temp.sm_id('worker_a'); v_mgr uuid := pg_temp.sm_id('manager_a'); v_vw uuid := pg_temp.sm_id('viewer_a');
  v_wrk2 uuid := pg_temp.sm_id('worker_a2'); v_cad uuid := pg_temp.sm_id('company_admin_a');
  t2 uuid := pg_temp.sm_id('t2'); tf uuid := pg_temp.sm_id('tf');
  v text; t1 uuid; t3 uuid; t4 uuid; t5 uuid;
begin
  -- L1 createThread (direct): the insert reads its id back (insert(...).select("id").single()) before anyone is added
  v := pg_temp.sm_try(v_wrk, format($q$insert into public.message_threads (tenant_id, thread_type, title, shift_id, client_id, created_by)
    values (%L, 'direct', null, null, null, %L) returning id$q$, v_ta, v_wrk), true, true);
  perform pg_temp.sm_check('L1 worker_a creates a conversation and reads its id back', left(v, 4), 'val:');
  t1 := case when v like 'val:%' and v <> 'val:<null>' then substr(v, 5)::uuid end;
  if t1 is null then
    -- the rest of the suite needs the thread; seed it as the hook would have, so later pins still report
    insert into public.message_threads (tenant_id, thread_type, created_by) values (v_ta, 'direct', v_wrk) returning id into t1;
  end if;
  perform pg_temp.sm_check('L1 worker_a adds itself and manager_a in one insert', pg_temp.sm_try(v_wrk,
    format($q$insert into public.thread_participants (thread_id, user_id, role) values (%L, %L, 'owner'), (%L, %L, 'member')$q$,
           t1, v_wrk, t1, v_mgr), true), 'rows:2');
  if not exists (select 1 from public.thread_participants where thread_id = t1 and user_id = v_mgr) then
    insert into public.thread_participants (thread_id, user_id, role) values (t1, v_wrk, 'owner'), (t1, v_mgr, 'member')
      on conflict do nothing;
  end if;
  insert into sm_ctx values ('t1', t1);

  -- L1 createThread (group): three participants in one insert
  v := pg_temp.sm_try(v_wrk, format($q$insert into public.message_threads (tenant_id, thread_type, title, created_by)
    values (%L, 'group', 'SM team', %L) returning id$q$, v_ta, v_wrk), true, true);
  perform pg_temp.sm_check('L1 worker_a creates a group conversation and reads its id back', left(v, 4), 'val:');
  t5 := case when v like 'val:%' and v <> 'val:<null>' then substr(v, 5)::uuid end;
  if t5 is not null then
    perform pg_temp.sm_check('L1 worker_a adds itself, manager_a and viewer_a in one insert', pg_temp.sm_try(v_wrk,
      format($q$insert into public.thread_participants (thread_id, user_id, role) values (%L, %L, 'owner'), (%L, %L, 'member'), (%L, %L, 'member')$q$,
             t5, v_wrk, t5, v_mgr, t5, v_vw), true), 'rows:3');
    -- the creator, once it is in its thread, still adds someone later ("Thread creator can add participants", unchanged)
    perform pg_temp.sm_check('L1 worker_a (creator, a participant) adds worker_a2 to the group later', pg_temp.sm_try(v_wrk,
      format($q$insert into public.thread_participants (thread_id, user_id, role) values (%L, %L, 'member')$q$, t5, v_wrk2)), 'rows:1');
  end if;

  -- L2 the thread list: own participations, then the threads
  perform pg_temp.sm_check('L2 manager_a lists its participations', pg_temp.sm_try(v_mgr,
    format($q$select count(*) from public.thread_participants where user_id = %L and thread_id in (%L, %L)$q$, v_mgr, t1, tf), false, true), 'val:2');
  perform pg_temp.sm_check('L2 manager_a lists its threads (T1, TF and the group)', pg_temp.sm_try(v_mgr,
    format($q$select count(*) from public.message_threads where id in (select thread_id from public.thread_participants where user_id = %L)$q$, v_mgr),
    false, true), case when t5 is null then 'val:2' else 'val:3' end);
  perform pg_temp.sm_check('L2 worker_a lists its threads', pg_temp.sm_try(v_wrk,
    format($q$select count(*) from public.message_threads where id in (%L, %L)$q$, t1, t5), false, true),
    case when t5 is null then 'val:1' else 'val:2' end);

  -- L3 sendMessage: insert as itself (no read-back), then bump the thread
  perform pg_temp.sm_check('L3 worker_a sends a message', pg_temp.sm_try(v_wrk,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type) values (%L, %L, %L, 'aGk=', 'text')$q$,
           v_ta, t1, v_wrk), true), 'rows:1');
  perform pg_temp.sm_check('L3 worker_a bumps the thread', pg_temp.sm_try(v_wrk,
    format($q$update public.message_threads set updated_at = now() where id = %L$q$, t1)), 'rows:1');
  perform pg_temp.sm_check('L3 manager_a replies', pg_temp.sm_try(v_mgr,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type) values (%L, %L, %L, 'b2s=', 'text')$q$,
           v_ta, t1, v_mgr), true), 'rows:1');
  perform pg_temp.sm_check('L3 manager_a (a participant, not the creator) bumps the thread', pg_temp.sm_try(v_mgr,
    format($q$update public.message_threads set updated_at = now() where id = %L$q$, t1)), 'rows:1');

  -- L4 the message list
  perform pg_temp.sm_check('L4 worker_a reads the conversation', pg_temp.sm_try(v_wrk,
    format($q$select count(*) from public.secure_messages where thread_id = %L$q$, t1), false, true), 'val:2');
  perform pg_temp.sm_check('L4 manager_a reads the conversation', pg_temp.sm_try(v_mgr,
    format($q$select count(*) from public.secure_messages where thread_id = %L$q$, t1), false, true), 'val:2');

  -- L5 markRead: the other side's unread messages, then its own last_read_at
  perform pg_temp.sm_check('L5 manager_a marks worker_a''s message read', pg_temp.sm_try(v_mgr,
    format($q$update public.secure_messages set is_read = true, read_at = now() where thread_id = %L and sender_id <> %L and is_read = false$q$, t1, v_mgr)), 'rows:1');
  perform pg_temp.sm_check('L5 worker_a marks manager_a''s message read', pg_temp.sm_try(v_wrk,
    format($q$update public.secure_messages set is_read = true, read_at = now() where thread_id = %L and sender_id <> %L and is_read = false$q$, t1, v_wrk)), 'rows:1');
  perform pg_temp.sm_check('L5 manager_a sets its last_read_at', pg_temp.sm_try(v_mgr,
    format($q$update public.thread_participants set last_read_at = now() where thread_id = %L and user_id = %L$q$, t1, v_mgr)), 'rows:1');

  -- L6 a viewer who IS a participant (T2) reads, posts and marks read
  perform pg_temp.sm_check('L6 viewer_a lists the group it is in', pg_temp.sm_try(v_vw,
    format($q$select count(*) from public.message_threads where id = %L$q$, t2), false, true), 'val:1');
  perform pg_temp.sm_check('L6 viewer_a reads the group', pg_temp.sm_try(v_vw,
    format($q$select count(*) from public.secure_messages where thread_id = %L$q$, t2), false, true), 'val:1');
  perform pg_temp.sm_check('L6 viewer_a posts into the group', pg_temp.sm_try(v_vw,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type) values (%L, %L, %L, 'dnc=', 'text')$q$,
           v_ta, t2, v_vw)), 'rows:1');
  perform pg_temp.sm_check('L6 viewer_a marks the company admin''s message read', pg_temp.sm_try(v_vw,
    format($q$update public.secure_messages set is_read = true, read_at = now() where thread_id = %L and sender_id <> %L and is_read = false$q$, t2, v_vw)), 'rows:1');

  -- L7 a participant leaves a conversation (its own row only)
  perform pg_temp.sm_check('L7 worker_a2 leaves the group', pg_temp.sm_try(v_wrk2,
    format($q$delete from public.thread_participants where thread_id = %L and user_id = %L$q$, t2, v_wrk2)), 'rows:1');

  -- L8 the manager on a family member's coordinator conversation reads and replies from the Messages panel
  perform pg_temp.sm_check('L8 manager_a reads the family coordinator conversation', pg_temp.sm_try(v_mgr,
    format($q$select count(*) from public.secure_messages where thread_id = %L$q$, tf), false, true), 'val:1');
  perform pg_temp.sm_check('L8 manager_a replies to the family member', pg_temp.sm_try(v_mgr,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content, content_type) values (%L, %L, %L, 'cmU=', 'text')$q$,
           v_ta, tf, v_mgr)), 'rows:1');

  -- L9 the creator sees a thread it has not added anyone to yet (T4), and nobody else does
  insert into public.message_threads (tenant_id, thread_type, created_by) values (v_ta, 'direct', v_wrk) returning id into t4;
  insert into sm_ctx values ('t4', t4);
  perform pg_temp.sm_check('L9 worker_a sees its thread with no participants yet', pg_temp.sm_try(v_wrk,
    format($q$select count(*) from public.message_threads where id = %L$q$, t4), false, true), 'val:1');
  perform pg_temp.sm_check('L9 manager_a does not see worker_a''s empty thread', pg_temp.sm_try(v_mgr,
    format($q$select count(*) from public.message_threads where id = %L$q$, t4), false, true), 'val:0');
  perform pg_temp.sm_check('L9 worker_a cannot post into a thread it is not in', pg_temp.sm_try(v_wrk,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (%L, %L, %L, 'eA==')$q$, v_ta, t4, v_wrk)),
    'err:42501:rls');

  -- L10 a creator that adds only others (T3) loses the thread: "while it adds the first participants"
  insert into public.message_threads (tenant_id, thread_type, created_by) values (v_ta, 'direct', v_wrk) returning id into t3;
  insert into sm_ctx values ('t3', t3);
  perform pg_temp.sm_check('L10 worker_a adds only manager_a to its new thread', pg_temp.sm_try(v_wrk,
    format($q$insert into public.thread_participants (thread_id, user_id, role) values (%L, %L, 'member')$q$, t3, v_mgr), true), 'rows:1');
  perform pg_temp.sm_check('L10 manager_a sees that thread', pg_temp.sm_try(v_mgr,
    format($q$select count(*) from public.message_threads where id = %L$q$, t3), false, true), 'val:1');
  perform pg_temp.sm_check('L10 worker_a no longer sees it', pg_temp.sm_try(v_wrk,
    format($q$select count(*) from public.message_threads where id = %L$q$, t3), false, true), 'val:0');
  perform pg_temp.sm_check('L10 worker_a adds nobody else to it', pg_temp.sm_try(v_wrk,
    format($q$insert into public.thread_participants (thread_id, user_id, role) values (%L, %L, 'member')$q$, t3, v_wrk2)), 'err:42501:rls');
  perform pg_temp.sm_check('L10 worker_a cannot post into it', pg_temp.sm_try(v_wrk,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (%L, %L, %L, 'eA==')$q$, v_ta, t3, v_wrk)),
    'err:42501:rls');
end $$;

-- ---- A: the attack ------------------------------------------------------------------------------------------------
do $$
declare
  v_ta uuid := pg_temp.sm_id('ta');
  v_wrk uuid := pg_temp.sm_id('worker_a'); v_mgr uuid := pg_temp.sm_id('manager_a'); v_vw uuid := pg_temp.sm_id('viewer_a');
  v_fam uuid := pg_temp.sm_id('family_a'); v_mgr_b uuid := pg_temp.sm_id('manager_b'); c_a uuid := pg_temp.sm_id('client_a');
  t1 uuid := pg_temp.sm_id('t1'); t2 uuid := pg_temp.sm_id('t2'); tf uuid := pg_temp.sm_id('tf');
  m_wrk uuid; m_mgr uuid;
  p record;
begin
  select id into m_wrk from public.secure_messages where thread_id = t1 and sender_id = v_wrk limit 1;
  select id into m_mgr from public.secure_messages where thread_id = t1 and sender_id = v_mgr limit 1;
  if m_wrk is null or m_mgr is null then
    insert into sm_fail values ('[A setup: the L3 messages are missing, so the A pins below ran against seeded ones]');
    insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (v_ta, t1, v_wrk, 'aGk=') returning id into m_wrk;
    insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (v_ta, t1, v_mgr, 'b2s=') returning id into m_mgr;
  end if;

  -- A1 the logins that are not in T1 (worker A's conversation with manager A); the auditor's writes are refused by
  -- its read-only trigger before RLS (p.w)
  for p in select x.k, case when x.k = 'auditor_a' then 'err:42501:auditor' end w
             from (values ('viewer_a'), ('company_admin_a'), ('worker_a2'), ('auditor_a'), ('manager_b'), ('family_a')) x(k) loop
    perform pg_temp.sm_check(format('A1 %s reads T1', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$select count(*) from public.message_threads where id = %L$q$, t1), false, true), 'val:0');
    perform pg_temp.sm_check(format('A1 %s reads T1''s messages', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$select count(*) from public.secure_messages where thread_id = %L$q$, t1), false, true), 'val:0');
    perform pg_temp.sm_check(format('A1 %s reads T1''s participants', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$select count(*) from public.thread_participants where thread_id = %L$q$, t1), false, true), 'val:0');
    perform pg_temp.sm_check(format('A1 %s posts into T1 as itself', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (%L, %L, %L, 'eA==')$q$, v_ta, t1, pg_temp.sm_id(p.k))),
      coalesce(p.w, 'err:42501:rls'));
    perform pg_temp.sm_check(format('A1 %s adds itself to T1', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$insert into public.thread_participants (thread_id, user_id, role) values (%L, %L, 'member')$q$, t1, pg_temp.sm_id(p.k))),
      coalesce(p.w, 'err:42501:rls'));
    perform pg_temp.sm_check(format('A1 %s deletes T1''s messages', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$delete from public.secure_messages where thread_id = %L$q$, t1)), coalesce(p.w, 'rows:0'));
    perform pg_temp.sm_check(format('A1 %s deletes T1', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$delete from public.message_threads where id = %L$q$, t1)), coalesce(p.w, 'rows:0'));
    perform pg_temp.sm_check(format('A1 %s removes T1''s participants', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$delete from public.thread_participants where thread_id = %L$q$, t1)), coalesce(p.w, 'rows:0'));
  end loop;
  -- the writes RLS judges row by row (no row of T1 is the caller's to touch): rows 0, not an error
  for p in select * from (values ('viewer_a'), ('company_admin_a'), ('worker_a2'), ('manager_b')) x(k) loop
    perform pg_temp.sm_check(format('A1 %s marks T1''s messages read', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$update public.secure_messages set is_read = true, read_at = now() where thread_id = %L$q$, t1)), 'rows:0');
    perform pg_temp.sm_check(format('A1 %s bumps T1', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$update public.message_threads set updated_at = now() where id = %L$q$, t1)), 'rows:0');
    perform pg_temp.sm_check(format('A1 %s rewrites a T1 message', p.k), pg_temp.sm_try(pg_temp.sm_id(p.k),
      format($q$update public.secure_messages set encrypted_content = 'eA==' where id = %L$q$, m_wrk)), 'err:42501:perm');
  end loop;
  -- tenant-wide: the viewer reads no message of a conversation it is not in
  perform pg_temp.sm_check('A1 viewer_a reads tenant A''s other conversations', pg_temp.sm_try(v_vw,
    format($q$select count(*) from public.secure_messages where tenant_id = %L and thread_id <> %L$q$, v_ta, t2), false, true), 'val:0');
  perform pg_temp.sm_check('A1 viewer_a reads tenant A''s other threads', pg_temp.sm_try(v_vw,
    format($q$select count(*) from public.message_threads where tenant_id = %L and id not in (%L, %L)$q$, v_ta, t2,
           coalesce((select tp.thread_id from public.thread_participants tp join public.message_threads mt on mt.id = tp.thread_id
                      where tp.user_id = v_vw and mt.title = 'SM team'), gen_random_uuid())), false, true), 'val:0');
  -- anon has no privilege at all
  perform pg_temp.sm_check('A1 anon reads secure_messages', pg_temp.sm_try(null,
    format($q$select count(*) from public.secure_messages where thread_id = %L$q$, t1), false, true), 'err:42501:perm');
  perform pg_temp.sm_check('A1 anon reads message_threads', pg_temp.sm_try(null,
    format($q$select count(*) from public.message_threads where id = %L$q$, t1), false, true), 'err:42501:perm');

  -- A2 a participant who did not create the thread adds nobody
  perform pg_temp.sm_check('A2 manager_a adds viewer_a to T1', pg_temp.sm_try(v_mgr,
    format($q$insert into public.thread_participants (thread_id, user_id, role) values (%L, %L, 'member')$q$, t1, v_vw)), 'err:42501:rls');

  -- A3 nobody edits a message: body, sender or thread (a participant included); nobody marks its own message read
  perform pg_temp.sm_check('A3 manager_a rewrites worker_a''s message', pg_temp.sm_try(v_mgr,
    format($q$update public.secure_messages set encrypted_content = 'eA==' where id = %L$q$, m_wrk)), 'err:42501:perm');
  perform pg_temp.sm_check('A3 worker_a rewrites its own message', pg_temp.sm_try(v_wrk,
    format($q$update public.secure_messages set encrypted_content = 'eA==' where id = %L$q$, m_wrk)), 'err:42501:perm');
  perform pg_temp.sm_check('A3 manager_a re-attributes worker_a''s message to itself', pg_temp.sm_try(v_mgr,
    format($q$update public.secure_messages set sender_id = %L where id = %L$q$, v_mgr, m_wrk)), 'err:42501:perm');
  perform pg_temp.sm_check('A3 manager_a moves worker_a''s message to another thread', pg_temp.sm_try(v_mgr,
    format($q$update public.secure_messages set thread_id = %L where id = %L$q$, tf, m_wrk)), 'err:42501:perm');
  perform pg_temp.sm_check('A3 manager_a posts as worker_a', pg_temp.sm_try(v_mgr,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (%L, %L, %L, 'eA==')$q$, v_ta, t1, v_wrk)),
    'err:42501:rls');
  perform pg_temp.sm_check('A3 worker_a marks its own message read', pg_temp.sm_try(v_wrk,
    format($q$update public.secure_messages set is_read = true, read_at = now() where id = %L$q$, m_wrk)), 'rows:0');

  -- A4 nobody deletes a message or a thread, its own included; nobody removes another participant
  perform pg_temp.sm_check('A4 manager_a deletes worker_a''s message', pg_temp.sm_try(v_mgr,
    format($q$delete from public.secure_messages where id = %L$q$, m_wrk)), 'rows:0');
  perform pg_temp.sm_check('A4 worker_a deletes its own message', pg_temp.sm_try(v_wrk,
    format($q$delete from public.secure_messages where id = %L$q$, m_wrk)), 'rows:0');
  perform pg_temp.sm_check('A4 worker_a (the creator) deletes T1', pg_temp.sm_try(v_wrk,
    format($q$delete from public.message_threads where id = %L$q$, t1)), 'rows:0');
  perform pg_temp.sm_check('A4 manager_a deletes T1', pg_temp.sm_try(v_mgr,
    format($q$delete from public.message_threads where id = %L$q$, t1)), 'rows:0');
  perform pg_temp.sm_check('A4 worker_a removes manager_a from T1', pg_temp.sm_try(v_wrk,
    format($q$delete from public.thread_participants where thread_id = %L and user_id = %L$q$, t1, v_mgr)), 'rows:0');

  -- A5 nobody edits a thread beyond its updated_at
  perform pg_temp.sm_check('A5 worker_a renames T1', pg_temp.sm_try(v_wrk,
    format($q$update public.message_threads set title = 'renamed' where id = %L$q$, t1)), 'err:42501:perm');
  perform pg_temp.sm_check('A5 manager_a links T1 to a client', pg_temp.sm_try(v_mgr,
    format($q$update public.message_threads set client_id = %L where id = %L$q$, c_a, t1)), 'err:42501:perm');
  perform pg_temp.sm_check('A5 manager_a makes itself T1''s creator', pg_temp.sm_try(v_mgr,
    format($q$update public.message_threads set created_by = %L where id = %L$q$, v_mgr, t1)), 'err:42501:perm');
  perform pg_temp.sm_check('A5 manager_a re-points its participation to T2', pg_temp.sm_try(v_mgr,
    format($q$update public.thread_participants set thread_id = %L where thread_id = %L and user_id = %L$q$, t2, t1, v_mgr)), 'err:42501:perm');

  -- A6 a thread is opened in the caller's own tenant, as itself
  perform pg_temp.sm_check('A6 manager_b opens a thread in tenant A', pg_temp.sm_try(v_mgr_b,
    format($q$insert into public.message_threads (tenant_id, thread_type, created_by) values (%L, 'direct', %L)$q$, v_ta, v_mgr_b)), 'err:42501:rls');
  perform pg_temp.sm_check('A6 worker_a opens a thread in manager_a''s name', pg_temp.sm_try(v_wrk,
    format($q$insert into public.message_threads (tenant_id, thread_type, created_by) values (%L, 'direct', %L)$q$, v_ta, v_mgr)), 'err:42501:rls');
  perform pg_temp.sm_check('A6 viewer_a still opens a thread of its own tenant', pg_temp.sm_try(v_vw,
    format($q$insert into public.message_threads (tenant_id, thread_type, created_by) values (%L, 'direct', %L)$q$, v_ta, v_vw)), 'rows:1');

  -- A7 a tenant-less participant (the family login on TF) goes through the care-app RPCs, not the table API
  perform pg_temp.sm_check('A7 family_a reads TF through the API', pg_temp.sm_try(v_fam,
    format($q$select count(*) from public.message_threads where id = %L$q$, tf), false, true), 'val:0');
  perform pg_temp.sm_check('A7 family_a reads TF''s messages through the API', pg_temp.sm_try(v_fam,
    format($q$select count(*) from public.secure_messages where thread_id = %L$q$, tf), false, true), 'val:0');
  perform pg_temp.sm_check('A7 family_a posts into TF through the API', pg_temp.sm_try(v_fam,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (%L, %L, %L, 'eA==')$q$, v_ta, tf, v_fam)),
    'err:42501:rls');
  perform pg_temp.sm_check('A7 family_a marks TF read through the API', pg_temp.sm_try(v_fam,
    format($q$update public.secure_messages set is_read = true, read_at = now() where thread_id = %L and sender_id <> %L$q$, tf, v_fam)), 'rows:0');
  perform pg_temp.sm_check('A7 family_a bumps TF through the API', pg_temp.sm_try(v_fam,
    format($q$update public.message_threads set updated_at = now() where id = %L$q$, tf)), 'rows:0');

  -- A8 participants see only their own participation row (the panel needs no more)
  perform pg_temp.sm_check('A8 manager_a reads T1''s participants', pg_temp.sm_try(v_mgr,
    format($q$select count(*) from public.thread_participants where thread_id = %L$q$, t1), false, true), 'val:1');

  -- A9 the helpers answer only for the caller
  perform pg_temp.sm_check('A9 viewer_a asks whether it is in T1', pg_temp.sm_try(v_vw,
    format($q$select public.is_message_thread_participant(%L)$q$, t1), false, true), 'val:false');
  perform pg_temp.sm_check('A9 manager_a asks whether it is in T1', pg_temp.sm_try(v_mgr,
    format($q$select public.is_message_thread_participant(%L)$q$, t1), false, true), 'val:true');
  perform pg_temp.sm_check('A9 viewer_a claims to have created T1', pg_temp.sm_try(v_vw,
    format($q$select public.message_thread_visible(%L, %L)$q$, t1, v_vw), false, true), 'val:false');
  -- T4 (L9) is worker A's thread with nobody in it yet: claiming to be its creator does not reveal that it is empty
  perform pg_temp.sm_check('A9 manager_a claims to have created worker_a''s empty T4', pg_temp.sm_try(v_mgr,
    format($q$select public.message_thread_visible(%L, %L)$q$, pg_temp.sm_id('t4'), v_mgr), false, true), 'val:false');
  perform pg_temp.sm_check('A9 worker_a asks about its own empty T4', pg_temp.sm_try(v_wrk,
    format($q$select public.message_thread_visible(%L, %L)$q$, pg_temp.sm_id('t4'), v_wrk), false, true), 'val:true');
  perform pg_temp.sm_check('A9 anon calls the helper', pg_temp.sm_try(null,
    format($q$select public.is_message_thread_participant(%L)$q$, t1), false, true), 'err:42501:perm');
end $$;

-- ---- C: catalog ---------------------------------------------------------------------------------------------------
do $$
declare
  v_got text;
begin
  select string_agg(format('%s.%s:%s', tablename, policyname, cmd), ', ' order by tablename, policyname) into v_got
    from pg_policies where schemaname = 'public' and tablename in ('message_threads', 'secure_messages', 'thread_participants')
     and permissive = 'PERMISSIVE';
  perform pg_temp.sm_check('C1 the permissive policies', v_got,
    'message_threads.message_threads_member_create:INSERT, message_threads.message_threads_participant_read:SELECT, '
    'message_threads.message_threads_participant_touch:UPDATE, secure_messages.secure_messages_participant_mark_read:UPDATE, '
    'secure_messages.secure_messages_participant_post:INSERT, secure_messages.secure_messages_participant_read:SELECT, '
    'thread_participants.Thread creator can add participants:INSERT, thread_participants.Users see own thread participations:SELECT, '
    'thread_participants.thread_participants_own_leave:DELETE, thread_participants.thread_participants_own_update:UPDATE');
  select string_agg(format('%s.%s:%s', tablename, policyname, cmd), ', ' order by tablename, policyname) into v_got
    from pg_policies where schemaname = 'public' and tablename in ('message_threads', 'secure_messages', 'thread_participants')
     and permissive = 'RESTRICTIVE';
  -- entitlement_access_open and entitlement_access_open_delete (SEC6, 20261226060300): read while open or in the
  -- read-only window after the subscription ends, written and deleted only while open.
  perform pg_temp.sm_check('C2 the restrictive policies stay', v_got,
    'message_threads.auditor_no_delete:DELETE, message_threads.auditor_no_insert:INSERT, message_threads.auditor_no_update:UPDATE, '
    'message_threads.entitlement_access_open:ALL, message_threads.entitlement_access_open_delete:DELETE, message_threads.same_tenant_refs_insert:INSERT, message_threads.same_tenant_refs_update:UPDATE, '
    'secure_messages.auditor_no_delete:DELETE, secure_messages.auditor_no_insert:INSERT, secure_messages.auditor_no_update:UPDATE, '
    'secure_messages.entitlement_access_open:ALL, secure_messages.entitlement_access_open_delete:DELETE, secure_messages.same_tenant_refs_insert:INSERT, secure_messages.same_tenant_refs_update:UPDATE, '
    'thread_participants.auditor_no_delete:DELETE, thread_participants.auditor_no_insert:INSERT, thread_participants.auditor_no_update:UPDATE, '
    'thread_participants.same_tenant_refs_insert:INSERT, thread_participants.thread_participants_thread_of_my_tenant:INSERT');
  select string_agg(format('%s.%s', c.relname, a.attname), ', ' order by c.relname, a.attname) into v_got
    from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
   where c.oid in ('public.message_threads'::regclass, 'public.secure_messages'::regclass, 'public.thread_participants'::regclass)
     and has_column_privilege('authenticated', c.oid, a.attnum, 'UPDATE');
  perform pg_temp.sm_check('C3 the columns authenticated may update', v_got,
    'message_threads.updated_at, secure_messages.is_read, secure_messages.read_at, thread_participants.last_read_at');
  select string_agg(format('%s:%s:%s:%s', p.proname, p.prosecdef::text,
           coalesce((select c from unnest(p.proconfig) c where c like 'search_path=%'), 'no search_path'),
           has_function_privilege('anon', p.oid, 'EXECUTE')::text), ', ' order by p.proname) into v_got
    from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('is_message_thread_participant', 'message_thread_visible');
  perform pg_temp.sm_check('C4 the helpers', v_got,
    'is_message_thread_participant:true:search_path=public, pg_catalog:false, message_thread_visible:true:search_path=public, pg_catalog:false');
  -- the care app, the worker phone app and the subcontractor portal read and write these tables through definer RPCs;
  -- an invoker function doing so would now see only its caller's own conversations
  select string_agg(distinct p.oid::regprocedure::text, ', ') into v_got
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and not p.prosecdef and p.prokind = 'f'
     and p.prosrc ~* '(from|join|into|update)\s+(public\.)?(secure_messages|message_threads|thread_participants)\M';
  perform pg_temp.sm_check('C5 SECURITY INVOKER readers or writers of the three tables', coalesce(v_got, '(none)'), '(none)');
end $$;

-- ---- report -------------------------------------------------------------------------------------------------------
do $$
declare
  r record;
  fails text := '';
  v_n int;
begin
  select count(*) into v_n from sm_res;
  for r in select msg from sm_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[secure_messages_participants_regression.sql: failure (message had a NULL part)]');
  end loop;
  if v_n < 120 then
    fails := fails || coalesce(format('[only %s checks ran, expected at least 120] ', v_n), '[secure_messages_participants_regression.sql: count failure]');
  end if;
  if fails is distinct from '' then
    raise exception 'secure_messages_participants_regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'secure_messages_participants_regression PASS (% checks)', v_n;
end $$;

rollback;
