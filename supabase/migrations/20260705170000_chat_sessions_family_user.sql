-- Live Chat from the family/client portal: link a chat session to the
-- family_portal_user who started it, so the portal chat endpoint can scope
-- send/poll to the owner's own session (no cross-family access). Writes happen
-- via the service-role family-portal-chat function; staff read via the existing
-- authenticated tenant-isolation policy — no RLS change needed here.

ALTER TABLE public.chat_sessions
  ADD COLUMN IF NOT EXISTS family_user_id uuid;

CREATE INDEX IF NOT EXISTS idx_chat_sessions_family_user
  ON public.chat_sessions(family_user_id);
