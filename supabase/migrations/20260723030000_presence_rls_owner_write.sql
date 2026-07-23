-- Care Sentinel 2026-07-23: user_presence was modelled as multi-tenant business data
-- (FOR ALL USING tenant match) but it's per-user online-status telemetry keyed UNIQUE(user_id).
-- On any tenant change the owner's row freezes on the old tenant and every heartbeat's
-- ON CONFLICT DO UPDATE is RLS-denied forever → continuous postgres ERROR flood.
-- Fix: write authority follows row ownership (user_id); reads stay tenant-scoped for team visibility.
DROP POLICY IF EXISTS "Tenant isolation for presence" ON public.user_presence;
CREATE POLICY presence_rw ON public.user_presence FOR ALL TO authenticated
  USING (user_id = auth.uid() OR tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (user_id = auth.uid() AND tenant_id = public.get_user_tenant_id(auth.uid()));
-- The auditor_no_insert/update/delete RESTRICTIVE policies still AND on top, unchanged.

-- One-time cleanup: orphaned rows whose owner now has no tenant (junk-tenant cleanup /
-- test.provider re-null). They can't satisfy the WITH CHECK and self-regenerate if the user rejoins.
DELETE FROM public.user_presence up WHERE public.get_user_tenant_id(up.user_id) IS NULL;
