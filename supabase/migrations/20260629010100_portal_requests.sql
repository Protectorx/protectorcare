-- Shared request backend for the family and client portals.
--
-- Family (read-only portal) and clients submit requests instead of editing data
-- directly: detail-update requests, service requests, and additional-hours
-- requests. Tenant staff triage them and managers/admins action them.
--
-- Requester (family/client) can only see and create THEIR OWN requests. Tenant
-- staff can read all requests in their tenant; managers/admins can action them.

CREATE TABLE IF NOT EXISTS public.portal_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  client_id      uuid REFERENCES public.clients(id) ON DELETE CASCADE,
  requested_by   uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  requester_role text NOT NULL CHECK (requester_role IN ('family','client')),
  request_type   text NOT NULL CHECK (request_type IN ('update_details','service','additional_hours')),
  payload        jsonb NOT NULL DEFAULT '{}'::jsonb,
  message        text,
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','actioned')),
  reviewed_by    uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at    timestamptz,
  review_notes   text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_portal_requests_tenant_status ON public.portal_requests(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_portal_requests_requested_by  ON public.portal_requests(requested_by);
CREATE INDEX IF NOT EXISTS idx_portal_requests_client        ON public.portal_requests(client_id);

ALTER TABLE public.portal_requests ENABLE ROW LEVEL SECURITY;

-- Requester: see only their own requests.
CREATE POLICY "Requesters see own portal requests" ON public.portal_requests
  FOR SELECT TO authenticated
  USING (requested_by = auth.uid());

-- Requester: create only their own, scoped to their own tenant.
CREATE POLICY "Requesters create own portal requests" ON public.portal_requests
  FOR INSERT TO authenticated
  WITH CHECK (
    requested_by = auth.uid()
    AND tenant_id = public.get_user_tenant_id(auth.uid())
  );

-- Tenant staff: read all requests in their tenant for triage.
CREATE POLICY "Tenant staff read portal requests" ON public.portal_requests
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'employee'::app_role)
      OR public.has_role(auth.uid(), 'manager'::app_role)
      OR public.has_role(auth.uid(), 'company_admin'::app_role)
      OR public.has_role(auth.uid(), 'platform_admin'::app_role)
    )
  );

-- Managers / admins: action (update) requests in their tenant.
CREATE POLICY "Managers action portal requests" ON public.portal_requests
  FOR UPDATE TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'manager'::app_role)
      OR public.has_role(auth.uid(), 'company_admin'::app_role)
      OR public.has_role(auth.uid(), 'platform_admin'::app_role)
    )
  )
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

GRANT SELECT, INSERT, UPDATE ON public.portal_requests TO authenticated;
