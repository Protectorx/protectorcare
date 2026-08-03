-- Lock the compliance/legal document store to REGISTERED-PROVIDER TENANT ADMINS only.
-- Previously compliance_documents was world-readable ("Anyone can view active compliance
-- documents", role public) — a public store. Per product decision it must be visible and
-- purchasable ONLY to the admin of a main tenant that has signed up as a registered NDIS or
-- aged-care provider — never to umbrella providers, subcontractors, plan managers, support
-- coordinators, non-admins, or the public.
--
-- Eligibility = PRTCAS platform admin (the platform owner), OR a company_admin whose tenant
-- has a VERIFIED registered provider registration (tenant_registrations.status='registered'
-- AND verified_at IS NOT NULL) for ndis or aged_care. This is the same registered/unregistered
-- distinction used by get_claiming_context.

CREATE OR REPLACE FUNCTION public.is_registered_provider_admin(_uid uuid DEFAULT auth.uid())
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
  SELECT
    public.has_role(_uid, 'platform_admin'::app_role)
    OR (
      public.has_role(_uid, 'company_admin'::app_role)
      AND EXISTS (
        SELECT 1 FROM public.tenant_registrations tr
        WHERE tr.tenant_id = public.get_user_tenant_id(_uid)
          AND tr.program IN ('ndis','aged_care')
          AND tr.status = 'registered'
          AND tr.verified_at IS NOT NULL
      )
    );
$$;
-- Definer helper: never expose to anon/public (keeps it off the anon-definer surface).
REVOKE ALL ON FUNCTION public.is_registered_provider_admin(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_registered_provider_admin(uuid) TO authenticated;

-- Replace the public read policy with an eligibility-gated one. Server-side flows
-- (stripe-checkout, payments-webhook, compliance-doc-download) use the service role and
-- bypass RLS, so purchase fulfilment and downloads are unaffected — this only governs who
-- can READ the catalogue directly (i.e. see the store).
DROP POLICY IF EXISTS "Anyone can view active compliance documents" ON public.compliance_documents;
CREATE POLICY "Registered provider admins view compliance documents"
  ON public.compliance_documents FOR SELECT TO authenticated
  USING (is_active = true AND public.is_registered_provider_admin());
