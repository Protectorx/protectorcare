
-- Fix: DLQ RLS — remove overly permissive ALL policy, replace with read-only
DROP POLICY IF EXISTS "Tenant isolation for DLQ" ON public.dead_letter_events;

CREATE POLICY "Tenant users can view DLQ events"
  ON public.dead_letter_events
  FOR SELECT
  TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()));

-- No INSERT/UPDATE/DELETE for authenticated users — only service role can modify DLQ

-- Fix: Billing snapshots — explicit RLS blocking UPDATE/DELETE  
CREATE POLICY "Block billing snapshot updates"
  ON public.billing_snapshots
  FOR UPDATE
  TO authenticated
  USING (false);

CREATE POLICY "Block billing snapshot deletes"
  ON public.billing_snapshots
  FOR DELETE
  TO authenticated
  USING (false);

-- Fix: Remove duplicate idempotency index
DROP INDEX IF EXISTS idx_agent_actions_idempotency;
