-- Register lookup (operator directive 2026-08-02): validate a declared registration number against the
-- OFFICIAL provider register instead of PRTCAS eyeballing it. Neither regulator exposes a real-time API,
-- but both publish a downloadable register (NDIS Commission Provider Register; ACQSC Provider Register
-- under the Aged Care Act 2024, updated up to weekly). We ingest that file into a reference table
-- (file→DB via scripts/load-provider-register.mjs, never transcribed by the LLM) and match against it.
-- On a self-declaration: a match against a currently-'registered' entry AUTO-VERIFIES; otherwise it stays
-- pending for PRTCAS, with the lookup result shown. The register data itself is operator-loaded — until
-- loaded, every lookup is "register not loaded" and declarations stay pending (fail-safe).

-- ── Official register reference table (national; not tenant data) ─────────────────────────────────
CREATE TABLE IF NOT EXISTS public.provider_register (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  program                  text NOT NULL CHECK (program IN ('ndis','aged_care')),
  registration_number      text NOT NULL,
  registration_number_norm text GENERATED ALWAYS AS (upper(regexp_replace(registration_number, '[^A-Za-z0-9]', '', 'g'))) STORED,
  legal_name               text,
  abn                      text,
  status                   text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','suspended','revoked','expired')),
  state                    text,
  source                   text NOT NULL,          -- e.g. 'NDIS Commission Provider Register'
  source_version           text,                   -- the register file's published date/version
  effective_from           date,
  effective_to             date,
  imported_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (program, registration_number_norm)
);
ALTER TABLE public.provider_register ENABLE ROW LEVEL SECURITY;
-- No policies → deny-all direct access; lookups go through the definer RPC only (controlled surface,
-- no bulk-scrape of the whole register from the client).
CREATE INDEX IF NOT EXISTS idx_provider_register_lookup ON public.provider_register (program, registration_number_norm);
CREATE INDEX IF NOT EXISTS idx_provider_register_abn ON public.provider_register (program, abn);

-- Columns recording HOW a registration was verified + the register lookup result at declaration time.
ALTER TABLE public.tenant_registrations
  ADD COLUMN IF NOT EXISTS verification_method text,   -- null | 'register_auto' | 'manual' | 'platform_admin'
  ADD COLUMN IF NOT EXISTS register_match jsonb;

-- ── Register match helper + public lookup RPC ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._register_match(_program text, _number text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE r public.provider_register; v_loaded boolean; v_norm text;
BEGIN
  v_loaded := EXISTS (SELECT 1 FROM public.provider_register WHERE program = _program);
  v_norm := upper(regexp_replace(COALESCE(_number,''), '[^A-Za-z0-9]', '', 'g'));
  IF v_norm <> '' THEN
    SELECT * INTO r FROM public.provider_register
     WHERE program = _program AND registration_number_norm = v_norm LIMIT 1;
  END IF;
  RETURN jsonb_build_object(
    'register_loaded', v_loaded,
    'found', r.id IS NOT NULL,
    'status', r.status,
    'legal_name', r.legal_name,
    'abn', r.abn,
    'source', r.source,
    'source_version', r.source_version,
    'checked_at', now());
END; $$;
REVOKE ALL ON FUNCTION public._register_match(text,text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.lookup_provider_registration(_program text, _number text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
BEGIN
  IF NOT (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'not authorised';
  END IF;
  IF _program NOT IN ('ndis','aged_care') THEN RAISE EXCEPTION 'invalid program'; END IF;
  RETURN public._register_match(_program, _number);
END; $$;
REVOKE ALL ON FUNCTION public.lookup_provider_registration(text,text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lookup_provider_registration(text,text) TO authenticated;

-- ── set_tenant_registration: register lookup drives auto-verify ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.set_tenant_registration(
  _program text, _status text, _registration_number text DEFAULT NULL, _tenant_id uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_platform_tenant uuid; v_is_platform boolean;
        v_verified_at timestamptz; v_verified_by uuid; v_umbrella uuid; v_method text; v_match jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _program NOT IN ('ndis','aged_care') THEN RAISE EXCEPTION 'invalid program'; END IF;
  IF _status NOT IN ('registered','unregistered') THEN RAISE EXCEPTION 'invalid status'; END IF;

  v_is_platform := public.has_role(v_uid,'platform_admin'::app_role);
  IF v_is_platform THEN
    v_tenant := COALESCE(_tenant_id, public.get_user_tenant_id(v_uid));
  ELSIF public.has_role(v_uid,'company_admin'::app_role) THEN
    v_tenant := public.get_user_tenant_id(v_uid);
    IF _tenant_id IS NOT NULL AND _tenant_id <> v_tenant THEN RAISE EXCEPTION 'not authorised for that tenant'; END IF;
  ELSE
    RAISE EXCEPTION 'not authorised';
  END IF;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'no tenant'; END IF;

  SELECT id INTO v_platform_tenant FROM public.tenants WHERE is_platform IS TRUE ORDER BY created_at LIMIT 1;

  IF _status = 'registered' THEN
    IF COALESCE(btrim(_registration_number),'') = '' THEN
      RAISE EXCEPTION 'a registration number is required for a registered provider';
    END IF;
    v_match := public._register_match(_program, _registration_number);
    IF v_is_platform THEN
      -- PRTCAS is authoritative.
      v_verified_at := now(); v_verified_by := v_uid; v_umbrella := NULL; v_method := 'platform_admin';
    ELSIF (v_match->>'found')::boolean AND (v_match->>'status') = 'registered' THEN
      -- Number matches a currently-registered provider in the official register → auto-verify.
      v_verified_at := now(); v_verified_by := NULL; v_umbrella := NULL; v_method := 'register_auto';
    ELSE
      -- No register match (or register not loaded) → pending PRTCAS review, under umbrella meanwhile.
      v_verified_at := NULL; v_verified_by := NULL; v_umbrella := v_platform_tenant; v_method := NULL;
    END IF;
  ELSE
    v_verified_at := NULL; v_verified_by := NULL; v_umbrella := v_platform_tenant; v_method := NULL; v_match := NULL;
  END IF;

  INSERT INTO public.tenant_registrations (tenant_id, program, status, registration_number, umbrella_tenant_id, verified_at, verified_by, verification_method, register_match)
  VALUES (v_tenant, _program, _status, NULLIF(btrim(_registration_number),''), v_umbrella, v_verified_at, v_verified_by, v_method, v_match)
  ON CONFLICT (tenant_id, program) DO UPDATE
    SET status = EXCLUDED.status, registration_number = EXCLUDED.registration_number,
        umbrella_tenant_id = EXCLUDED.umbrella_tenant_id,
        verified_at = EXCLUDED.verified_at, verified_by = EXCLUDED.verified_by,
        verification_method = EXCLUDED.verification_method, register_match = EXCLUDED.register_match,
        updated_at = now();
END; $$;

-- verify_tenant_registration: manual PRTCAS decision stamps the method.
CREATE OR REPLACE FUNCTION public.verify_tenant_registration(_tenant_id uuid, _program text, _approve boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE v_platform_tenant uuid;
BEGIN
  IF NOT public.has_role(auth.uid(),'platform_admin'::app_role) THEN RAISE EXCEPTION 'not authorised'; END IF;
  IF _program NOT IN ('ndis','aged_care') THEN RAISE EXCEPTION 'invalid program'; END IF;
  IF _approve THEN
    UPDATE public.tenant_registrations
       SET verified_at = now(), verified_by = auth.uid(), verification_method = 'manual',
           umbrella_tenant_id = NULL, updated_at = now()
     WHERE tenant_id = _tenant_id AND program = _program AND status = 'registered';
    IF NOT FOUND THEN RAISE EXCEPTION 'no registered declaration to verify'; END IF;
  ELSE
    SELECT id INTO v_platform_tenant FROM public.tenants WHERE is_platform IS TRUE ORDER BY created_at LIMIT 1;
    UPDATE public.tenant_registrations
       SET status = 'unregistered', registration_number = NULL, verified_at = NULL, verified_by = NULL,
           verification_method = NULL, umbrella_tenant_id = v_platform_tenant, updated_at = now()
     WHERE tenant_id = _tenant_id AND program = _program;
  END IF;
END; $$;

-- Pending queue now surfaces the register-lookup result so PRTCAS can decide informed.
-- (Return type changed — add register_match — so drop the prior signature first.)
DROP FUNCTION IF EXISTS public.list_pending_tenant_registrations();
CREATE OR REPLACE FUNCTION public.list_pending_tenant_registrations()
RETURNS TABLE(tenant_id uuid, tenant_name text, program text, registration_number text, declared_at timestamptz, register_match jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(),'platform_admin'::app_role) THEN RAISE EXCEPTION 'not authorised'; END IF;
  RETURN QUERY
    SELECT tr.tenant_id, t.name, tr.program, tr.registration_number, tr.updated_at, tr.register_match
    FROM public.tenant_registrations tr JOIN public.tenants t ON t.id = tr.tenant_id
    WHERE tr.status = 'registered' AND tr.verified_at IS NULL
    ORDER BY tr.updated_at;
END; $$;
REVOKE ALL ON FUNCTION public.list_pending_tenant_registrations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_pending_tenant_registrations() TO authenticated;

-- get_claiming_context exposes the verification method + register match.
CREATE OR REPLACE FUNCTION public.get_claiming_context(_program text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE v_tenant uuid; r public.tenant_registrations; v_can boolean; v_pending boolean; v_uid uuid; v_uname text;
BEGIN
  v_tenant := public.get_user_tenant_id(auth.uid());
  IF v_tenant IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO r FROM public.tenant_registrations WHERE tenant_id = v_tenant AND program = _program;

  IF r.tenant_id IS NULL THEN
    RETURN jsonb_build_object('program', _program, 'declared', false, 'status', null,
      'can_claim_directly', false, 'verification_pending', false, 'verification_method', null, 'register_match', null,
      'umbrella_tenant_id', null, 'umbrella_name', null, 'registration_number', null);
  END IF;

  v_can := (r.status = 'registered' AND r.verified_at IS NOT NULL);
  v_pending := (r.status = 'registered' AND r.verified_at IS NULL);
  IF NOT v_can THEN
    v_uid := COALESCE(r.umbrella_tenant_id, (SELECT id FROM public.tenants WHERE is_platform IS TRUE ORDER BY created_at LIMIT 1));
    SELECT name INTO v_uname FROM public.tenants WHERE id = v_uid;
  END IF;

  RETURN jsonb_build_object(
    'program', _program, 'declared', true, 'status', r.status,
    'can_claim_directly', v_can, 'verification_pending', v_pending,
    'verification_method', r.verification_method, 'register_match', r.register_match,
    'registration_number', r.registration_number,
    'umbrella_tenant_id', CASE WHEN v_can THEN NULL ELSE v_uid END,
    'umbrella_name', CASE WHEN v_can THEN NULL ELSE v_uname END);
END; $$;
REVOKE ALL ON FUNCTION public.get_claiming_context(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_claiming_context(text) TO authenticated;
