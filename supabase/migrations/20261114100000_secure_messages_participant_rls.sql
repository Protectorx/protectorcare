-- Secure messages are readable only by the conversation's participants (gap NEW-shared-44).
--
-- Before: public.secure_messages and public.message_threads each had ONE permissive policy, FOR ALL TO authenticated
-- USING / WITH CHECK (tenant_id = get_user_tenant_id(auth.uid())) - "Tenant isolation for secure_messages" and
-- "Tenant isolation for message_threads" (20260408100543). So any login of the organisation, a viewer included,
-- could read every conversation of the organisation through the API (and through Realtime, which applies the same
-- SELECT policies), rewrite any message's body, and delete any message or whole thread. Only the screen filtered by
-- thread_participants. On top of that, thread_participants' "Users see own thread participations" was FOR ALL with
-- WITH CHECK (user_id = auth.uid()), so a login could add ITSELF to any thread of its own tenant and then read it.
--
-- After:
--   message_threads  SELECT  a participant of the thread, or its creator while the thread has no participants yet
--                            (createThread's insert ... select('id') reads the new row back before it adds anyone)
--                    INSERT  unchanged: a thread of the caller's own tenant (created_by = the caller stays the
--                            restrictive same_tenant_refs_insert's)
--                    UPDATE  a participant, and only updated_at (sendMessage bumps it); nothing else of a thread is
--                            client-editable
--                    DELETE  nobody (deleting a thread cascades to everyone's messages)
--   secure_messages  SELECT  a participant of the message's thread
--                    INSERT  a participant of the thread (sender_id = the caller stays the restrictive tie's)
--                    UPDATE  a participant, on messages OTHER people sent, and only is_read / read_at (markRead)
--                    DELETE  nobody
--   thread_participants      INSERT only through "Thread creator can add participants" (no more self-insert into
--                            another login's thread); SELECT / UPDATE (last_read_at only, 20261029150000) / DELETE
--                            (leave a thread) of the caller's own row, as before
-- Every new permissive policy also keeps the old tenant condition, so it is the old policy AND the participant rule:
-- nothing is opened that was closed. In particular a tenant-less portal login (participant or family) or another
-- tenant's subcontractor login that a definer RPC added to a thread still reads and writes it only through those
-- RPCs (mportal_*, get_my_subcontractor_*, worker_mobile_*), which check its access (an ended family link, a
-- disengagement) themselves.
-- No oversight read for managers or company admins (an owner decision; the Messages panel already shows every login
-- only its own conversations). Auditors, already write-blocked, also lose the API read they had.
--
-- The SECURITY DEFINER writers and readers (worker_mobile_*, mportal_*, *_subcontractor_*, _mportal_*) run as the
-- owner, which bypasses RLS, and are not affected. The restrictive same_tenant_refs_* and auditor_no_* policies stay.
-- Recursion: message_threads' policies read thread_participants only through the two definer helpers below, so no
-- policy expansion loops (thread_participants' INSERT policies read message_threads).
-- The UPDATE policies give no WITH CHECK, so Postgres checks the new row against their USING expression (a row a
-- client may touch stays one it may touch; the column grants keep thread_id / sender_id / tenant_id fixed anyway).
-- Idempotent: helpers are create-or-replace, policies drop-if-exists then create, grants are re-stated.

-- ---- 1. helpers (definer: they see thread_participants whatever its own RLS shows the caller) --------------------
create or replace function public.is_message_thread_participant(_thread_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select exists (select 1 from public.thread_participants p where p.thread_id = _thread_id and p.user_id = auth.uid());
$$;
comment on function public.is_message_thread_participant(uuid) is
  'RLS helper (secure messages): is the signed-in login a participant of this thread. Answers only for the caller.';

-- A thread row is visible to a participant, and to its creator while it has no participants yet. _created_by is the
-- row's own column (an INSERT ... RETURNING checks the new row before it is in the table, so the thread cannot be
-- looked up by id here). The last clause is for a direct call only: in a policy _created_by IS the stored creator, but
-- a login calling the helper itself could pass its own id for another login's thread and learn whether that thread
-- has anyone in it yet; a stored thread with another creator answers false.
create or replace function public.message_thread_visible(_thread_id uuid, _created_by uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_catalog
as $$
  select exists (select 1 from public.thread_participants p where p.thread_id = _thread_id and p.user_id = auth.uid())
      or (_created_by = auth.uid()
          and not exists (select 1 from public.thread_participants p where p.thread_id = _thread_id)
          and not exists (select 1 from public.message_threads t
                           where t.id = _thread_id and t.created_by is distinct from auth.uid()));
$$;
comment on function public.message_thread_visible(uuid, uuid) is
  'RLS helper (secure messages): a message thread row is visible to its participants, and to its creator (_created_by = the caller) only while it has no participants yet.';

revoke all on function public.is_message_thread_participant(uuid) from public, anon;
revoke all on function public.message_thread_visible(uuid, uuid) from public, anon;
grant execute on function public.is_message_thread_participant(uuid) to authenticated, service_role;
grant execute on function public.message_thread_visible(uuid, uuid) to authenticated, service_role;

-- ---- 2. message_threads ---------------------------------------------------------------------------------------------
drop policy if exists "Tenant isolation for message_threads" on public.message_threads;

drop policy if exists message_threads_participant_read on public.message_threads;
create policy message_threads_participant_read on public.message_threads
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.message_thread_visible(id, created_by));

drop policy if exists message_threads_member_create on public.message_threads;
create policy message_threads_member_create on public.message_threads
  for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid()));

drop policy if exists message_threads_participant_touch on public.message_threads;
create policy message_threads_participant_touch on public.message_threads
  for update to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_message_thread_participant(id));

-- a client may change only updated_at (use-secure-messaging's sendMessage); the definer RPCs are the owner
revoke update on public.message_threads from anon, authenticated;
grant update (updated_at) on public.message_threads to authenticated;

-- ---- 3. secure_messages ---------------------------------------------------------------------------------------------
drop policy if exists "Tenant isolation for secure_messages" on public.secure_messages;

drop policy if exists secure_messages_participant_read on public.secure_messages;
create policy secure_messages_participant_read on public.secure_messages
  for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_message_thread_participant(thread_id));

drop policy if exists secure_messages_participant_post on public.secure_messages;
create policy secure_messages_participant_post on public.secure_messages
  for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and public.is_message_thread_participant(thread_id));

drop policy if exists secure_messages_participant_mark_read on public.secure_messages;
create policy secure_messages_participant_mark_read on public.secure_messages
  for update to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid())
         and public.is_message_thread_participant(thread_id)
         and sender_id <> auth.uid());

-- a client may change only the read flags (use-secure-messaging's markRead); no client edits a message's body,
-- sender or thread
revoke update on public.secure_messages from anon, authenticated;
grant update (is_read, read_at) on public.secure_messages to authenticated;

-- ---- 4. thread_participants: no self-insert ------------------------------------------------------------------------
drop policy if exists "Users see own thread participations" on public.thread_participants;
create policy "Users see own thread participations" on public.thread_participants
  for select to authenticated
  using (user_id = auth.uid());

drop policy if exists thread_participants_own_update on public.thread_participants;
create policy thread_participants_own_update on public.thread_participants
  for update to authenticated
  using (user_id = auth.uid());

drop policy if exists thread_participants_own_leave on public.thread_participants;
create policy thread_participants_own_leave on public.thread_participants
  for delete to authenticated
  using (user_id = auth.uid());

-- ---- 5. self-check: the shape this migration sets -------------------------------------------------------------------
do $$
declare
  v_bad text;
begin
  select string_agg(format('%s.%s (%s)', tablename, policyname, cmd), ', ') into v_bad
    from pg_policies
   where schemaname = 'public' and tablename in ('message_threads', 'secure_messages', 'thread_participants')
     and permissive = 'PERMISSIVE'
     and (cmd = 'ALL' or cmd = 'DELETE' and tablename <> 'thread_participants');
  if v_bad is not null then
    raise exception 'secure messages: a permissive FOR ALL / DELETE policy is still in place: %', v_bad;
  end if;
  if has_table_privilege('authenticated', 'public.secure_messages', 'UPDATE')
     or has_table_privilege('authenticated', 'public.message_threads', 'UPDATE') then
    raise exception 'secure messages: authenticated still holds table-wide UPDATE on secure_messages / message_threads';
  end if;
end $$;
