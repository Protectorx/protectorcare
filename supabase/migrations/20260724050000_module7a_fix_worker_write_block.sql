-- Fix: the BEFORE-write trigger blocked the RPC itself, because auth.uid() stays the worker inside a
-- SECURITY DEFINER function (definer changes the privilege owner, not auth.uid()). Use RLS write-block
-- policies instead: the definer RPCs are owned by postgres (BYPASSRLS) so they bypass these, while a
-- worker acting as the `authenticated` role directly cannot INSERT/UPDATE/DELETE shift_offers.

DROP TRIGGER IF EXISTS shift_offers_block_worker_write ON public.shift_offers;
DROP FUNCTION IF EXISTS public.shift_offers_block_worker_write();

DROP POLICY IF EXISTS so_block_worker_insert ON public.shift_offers;
CREATE POLICY so_block_worker_insert ON public.shift_offers AS RESTRICTIVE FOR INSERT TO authenticated
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL);

DROP POLICY IF EXISTS so_block_worker_update ON public.shift_offers;
CREATE POLICY so_block_worker_update ON public.shift_offers AS RESTRICTIVE FOR UPDATE TO authenticated
  USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL)
  WITH CHECK (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL);

DROP POLICY IF EXISTS so_block_worker_delete ON public.shift_offers;
CREATE POLICY so_block_worker_delete ON public.shift_offers AS RESTRICTIVE FOR DELETE TO authenticated
  USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL);
