-- Provision the Plan-Manager and Support-Coordinator test entities their own subcontractor
-- workspaces, matching the provider test account (Sunrise Supports).
--
-- PM / SC / provider are all the SAME model: rows in business_entities differing only by
-- entity_type. On real PRTCAS approval, record_onboarding_review() calls
-- provision_subcontractor_workspace() for ANY approved entity — minting its own Professional-plan
-- tenant + company_admin (the only provider-specific extra is an ndis.providers record). The seed
-- (20260725120000) created ClearPlan + Guiding Star as active but left them un-provisioned, so they
-- sat in the pre-approval umbrella state (partner role, no tenant, /entity portal). This provisions
-- them so both test logins demo the full subcontractor flow (/dashboard, own workspace) like Sunrise.
--
-- Idempotent: provision_subcontractor_workspace() returns early when own_tenant_id is already set.

DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT id FROM public.business_entities
     WHERE legal_name IN ('ClearPlan Management Pty Ltd', 'Guiding Star Coordination Pty Ltd')
       AND own_tenant_id IS NULL
  LOOP
    PERFORM public.provision_subcontractor_workspace(r.id);
  END LOOP;
END $$;
