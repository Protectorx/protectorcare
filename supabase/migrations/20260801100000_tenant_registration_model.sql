-- Provider registration model (operator directive 2026-08-01): a provider must be NDIS- or
-- aged-care-registered to operate/claim directly; an UNREGISTERED provider operates under the umbrella
-- of a registered provider (PRTCAS) and can only claim through it. This makes that rule first-class:
-- per-tenant, per-program registration status + the umbrella link, a resolver the claim UIs gate on,
-- and a backfill of the known state (PRTCAS registered; existing subcontractors unregistered-under-PRTCAS).

CREATE TABLE IF NOT EXISTS public.tenant_registrations (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  program             text NOT NULL CHECK (program IN ('ndis','aged_care')),
  status              text NOT NULL DEFAULT 'unregistered' CHECK (status IN ('registered','unregistered')),
  registration_number text,                                   -- NDIS Commission reg no. / aged-care approved-provider no.
  umbrella_tenant_id  uuid REFERENCES public.tenants(id),     -- the registered provider they operate under (unregistered only)
  verified_at         timestamptz,                            -- reserved for live verification against the registers
  verified_by         uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, program)
);
ALTER TABLE public.tenant_registrations ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS idx_tenant_registrations_tenant ON public.tenant_registrations(tenant_id);

-- Reads: a tenant's members see their own tenant's registrations; platform_admin sees all. Writes via RPC.
DROP POLICY IF EXISTS tenant_registrations_read ON public.tenant_registrations;
CREATE POLICY tenant_registrations_read ON public.tenant_registrations FOR SELECT TO authenticated
USING (tenant_id = public.get_user_tenant_id(auth.uid())
   OR public.has_role(auth.uid(),'platform_admin'::app_role));

-- Set (create/update) a tenant's registration for a program. company_admin manages own tenant;
-- platform_admin may target any tenant. Unregistered → auto-link the platform umbrella (PRTCAS).
CREATE OR REPLACE FUNCTION public.set_tenant_registration(
  _program text, _status text, _registration_number text DEFAULT NULL, _tenant_id uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_umbrella uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _program NOT IN ('ndis','aged_care') THEN RAISE EXCEPTION 'invalid program'; END IF;
  IF _status NOT IN ('registered','unregistered') THEN RAISE EXCEPTION 'invalid status'; END IF;

  -- Resolve target tenant with authorization: platform_admin any; company_admin own only.
  IF public.has_role(v_uid,'platform_admin'::app_role) THEN
    v_tenant := COALESCE(_tenant_id, public.get_user_tenant_id(v_uid));
  ELSIF public.has_role(v_uid,'company_admin'::app_role) THEN
    v_tenant := public.get_user_tenant_id(v_uid);
    IF _tenant_id IS NOT NULL AND _tenant_id <> v_tenant THEN RAISE EXCEPTION 'not authorised for that tenant'; END IF;
  ELSE
    RAISE EXCEPTION 'not authorised';
  END IF;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'no tenant'; END IF;

  IF _status = 'registered' THEN
    IF COALESCE(btrim(_registration_number),'') = '' THEN
      RAISE EXCEPTION 'a registration number is required for a registered provider';
    END IF;
    v_umbrella := NULL;
  ELSE
    -- Unregistered → operate under the platform umbrella (the registered provider).
    SELECT id INTO v_umbrella FROM public.tenants WHERE is_platform IS TRUE ORDER BY created_at LIMIT 1;
  END IF;

  INSERT INTO public.tenant_registrations (tenant_id, program, status, registration_number, umbrella_tenant_id)
  VALUES (v_tenant, _program, _status, NULLIF(btrim(_registration_number),''), v_umbrella)
  ON CONFLICT (tenant_id, program) DO UPDATE
    SET status = EXCLUDED.status,
        registration_number = EXCLUDED.registration_number,
        umbrella_tenant_id = EXCLUDED.umbrella_tenant_id,
        verified_at = NULL, verified_by = NULL,   -- re-declaration clears any prior verification
        updated_at = now();
END; $$;
REVOKE ALL ON FUNCTION public.set_tenant_registration(text,text,text,uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_tenant_registration(text,text,text,uuid) TO authenticated;

-- Resolver the claim UIs gate on: for the caller's tenant + a program, can they claim directly?
CREATE OR REPLACE FUNCTION public.get_claiming_context(_program text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE v_tenant uuid; r public.tenant_registrations; v_uname text;
BEGIN
  v_tenant := public.get_user_tenant_id(auth.uid());
  IF v_tenant IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO r FROM public.tenant_registrations WHERE tenant_id = v_tenant AND program = _program;

  IF r.tenant_id IS NULL THEN
    -- Not yet declared → fail closed: cannot claim directly until registration is declared.
    RETURN jsonb_build_object('program', _program, 'declared', false, 'status', null,
      'can_claim_directly', false, 'umbrella_tenant_id', null, 'umbrella_name', null, 'registration_number', null);
  END IF;

  IF r.umbrella_tenant_id IS NOT NULL THEN
    SELECT name INTO v_uname FROM public.tenants WHERE id = r.umbrella_tenant_id;
  END IF;

  RETURN jsonb_build_object(
    'program', _program, 'declared', true, 'status', r.status,
    'can_claim_directly', (r.status = 'registered'),
    'registration_number', r.registration_number,
    'umbrella_tenant_id', r.umbrella_tenant_id, 'umbrella_name', v_uname);
END; $$;
REVOKE ALL ON FUNCTION public.get_claiming_context(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_claiming_context(text) TO authenticated;

-- ── Backfill known state ─────────────────────────────────────────────────────────────────────────
DO $$
DECLARE v_platform uuid;
BEGIN
  SELECT id INTO v_platform FROM public.tenants WHERE is_platform IS TRUE ORDER BY created_at LIMIT 1;
  IF v_platform IS NULL THEN RETURN; END IF;

  -- PRTCAS (the platform/umbrella) is the registered provider for NDIS + aged care. Number left for the
  -- operator to fill via the UI (not invented here); status is what gates claiming.
  INSERT INTO public.tenant_registrations (tenant_id, program, status)
  VALUES (v_platform, 'ndis', 'registered'), (v_platform, 'aged_care', 'registered')
  ON CONFLICT (tenant_id, program) DO NOTHING;

  -- Existing subcontractors (a tenant that is some business_entity's own_tenant_id) operate UNDER PRTCAS:
  -- mark them unregistered-under-umbrella for both programs.
  INSERT INTO public.tenant_registrations (tenant_id, program, status, umbrella_tenant_id)
  SELECT DISTINCT be.own_tenant_id, prog.p, 'unregistered', v_platform
  FROM public.business_entities be
  CROSS JOIN (VALUES ('ndis'), ('aged_care')) AS prog(p)
  WHERE be.own_tenant_id IS NOT NULL AND be.own_tenant_id <> v_platform
  ON CONFLICT (tenant_id, program) DO NOTHING;
END $$;
