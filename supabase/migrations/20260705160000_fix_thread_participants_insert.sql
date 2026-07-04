-- Fix in-app messaging: a thread creator could not add OTHER participants.
-- The only permissive policy on thread_participants was (user_id = auth.uid()),
-- so createThread's insert of the recipient's row (worker/manager/admin) was
-- denied by RLS — the other party never got a participant row and never saw the
-- conversation. Add a permissive INSERT policy allowing the thread's creator to
-- add participants to their own tenant's thread. The RESTRICTIVE auditor_no_insert
-- policy still applies (auditors remain read-only).

DROP POLICY IF EXISTS "Thread creator can add participants" ON public.thread_participants;
CREATE POLICY "Thread creator can add participants" ON public.thread_participants
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.message_threads t
      WHERE t.id = thread_participants.thread_id
        AND t.created_by = auth.uid()
        AND t.tenant_id = public.get_user_tenant_id(auth.uid())
    )
  );
