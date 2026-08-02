-- Harden the registration model against the two bypasses the pentest found (2026-08-02):
--   T5: a provider could self-declare "registered" with a fake number and claim directly.
--   T6: the claiming gate was client-side only — a direct API insert into ndis_claims/aged_care_claims
--       passed tenant-isolation RLS (no registration check).
-- Fix 1: "registered" must be VERIFIED by PRTCAS (platform_admin) before it lets a provider claim
--        directly; a company_admin's self-declaration is "pending" and stays under the umbrella meanwhile.
-- Fix 2: a BEFORE INSERT trigger on the claim tables rejects a direct claim unless the tenant is a
--        registered-AND-verified provider for that program — enforced in the database, not just the UI.

-- ── Single source of truth: may this tenant lodge <program> claims directly? ──────────────────────
CREATE OR REPLACE FUNCTION public.tenant_can_claim_directly(_tenant_id uuid, _program text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.tenant_registrations
    WHERE tenant_id = _tenant_id AND program = _program
      AND status = 'registered' AND verified_at IS NOT NULL
  );
$$;
REVOKE ALL ON FUNCTION public.tenant_can_claim_directly(uuid,text) FROM PUBLIC, anon, authenticated;

-- ── Fix 1a: self-declared "registered" is unverified; PRTCAS declarations are trusted ─────────────
CREATE OR REPLACE FUNCTION public.set_tenant_registration(
  _program text, _status text, _registration_number text DEFAULT NULL, _tenant_id uuid DEFAULT NULL
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_platform_tenant uuid; v_is_platform boolean;
        v_verified_at timestamptz; v_verified_by uuid; v_umbrella uuid;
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
    IF v_is_platform THEN
      -- PRTCAS is authoritative: its own declaration is verified immediately, and it stands alone.
      v_verified_at := now(); v_verified_by := v_uid; v_umbrella := NULL;
    ELSE
      -- A provider self-declaring: PENDING PRTCAS verification. Until verified they can't claim directly,
      -- so they stay under the umbrella.
      v_verified_at := NULL; v_verified_by := NULL; v_umbrella := v_platform_tenant;
    END IF;
  ELSE
    v_verified_at := NULL; v_verified_by := NULL; v_umbrella := v_platform_tenant;
  END IF;

  INSERT INTO public.tenant_registrations (tenant_id, program, status, registration_number, umbrella_tenant_id, verified_at, verified_by)
  VALUES (v_tenant, _program, _status, NULLIF(btrim(_registration_number),''), v_umbrella, v_verified_at, v_verified_by)
  ON CONFLICT (tenant_id, program) DO UPDATE
    SET status = EXCLUDED.status, registration_number = EXCLUDED.registration_number,
        umbrella_tenant_id = EXCLUDED.umbrella_tenant_id,
        verified_at = EXCLUDED.verified_at, verified_by = EXCLUDED.verified_by,
        updated_at = now();
END; $$;

-- ── Fix 1b: PRTCAS verifies (or rejects) a provider's self-declared registration ──────────────────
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
       SET verified_at = now(), verified_by = auth.uid(), umbrella_tenant_id = NULL, updated_at = now()
     WHERE tenant_id = _tenant_id AND program = _program AND status = 'registered';
    IF NOT FOUND THEN RAISE EXCEPTION 'no registered declaration to verify'; END IF;
  ELSE
    -- Rejected → pushed back under the umbrella.
    SELECT id INTO v_platform_tenant FROM public.tenants WHERE is_platform IS TRUE ORDER BY created_at LIMIT 1;
    UPDATE public.tenant_registrations
       SET status = 'unregistered', registration_number = NULL, verified_at = NULL, verified_by = NULL,
           umbrella_tenant_id = v_platform_tenant, updated_at = now()
     WHERE tenant_id = _tenant_id AND program = _program;
  END IF;
END; $$;
REVOKE ALL ON FUNCTION public.verify_tenant_registration(uuid,text,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_tenant_registration(uuid,text,boolean) TO authenticated;

-- Pending-verification queue for PRTCAS.
CREATE OR REPLACE FUNCTION public.list_pending_tenant_registrations()
RETURNS TABLE(tenant_id uuid, tenant_name text, program text, registration_number text, declared_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
BEGIN
  IF NOT public.has_role(auth.uid(),'platform_admin'::app_role) THEN RAISE EXCEPTION 'not authorised'; END IF;
  RETURN QUERY
    SELECT tr.tenant_id, t.name, tr.program, tr.registration_number, tr.updated_at
    FROM public.tenant_registrations tr JOIN public.tenants t ON t.id = tr.tenant_id
    WHERE tr.status = 'registered' AND tr.verified_at IS NULL
    ORDER BY tr.updated_at;
END; $$;
REVOKE ALL ON FUNCTION public.list_pending_tenant_registrations() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_pending_tenant_registrations() TO authenticated;

-- ── Fix 1c: resolver now gates on VERIFIED registration + exposes the pending state ───────────────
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
      'can_claim_directly', false, 'verification_pending', false,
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
    'registration_number', r.registration_number,
    'umbrella_tenant_id', CASE WHEN v_can THEN NULL ELSE v_uid END,
    'umbrella_name', CASE WHEN v_can THEN NULL ELSE v_uname END);
END; $$;
REVOKE ALL ON FUNCTION public.get_claiming_context(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_claiming_context(text) TO authenticated;

-- ── Fix 2: server-side claim gate — reject a direct claim from a non-verified-registered tenant ───
CREATE OR REPLACE FUNCTION public.enforce_claim_registration()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
BEGIN
  IF NOT public.tenant_can_claim_directly(NEW.tenant_id, TG_ARGV[0]) THEN
    RAISE EXCEPTION 'This organisation is not a verified % provider — % claims must be lodged through your umbrella provider, not directly.', TG_ARGV[0], TG_ARGV[0]
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END; $$;
-- Trigger fn is invoked internally only — keep it off the anon-executable-definer surface (CI gate).
REVOKE ALL ON FUNCTION public.enforce_claim_registration() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_ndis_claims_registration ON public.ndis_claims;
CREATE TRIGGER trg_ndis_claims_registration BEFORE INSERT ON public.ndis_claims
  FOR EACH ROW EXECUTE FUNCTION public.enforce_claim_registration('ndis');

DROP TRIGGER IF EXISTS trg_aged_care_claims_registration ON public.aged_care_claims;
CREATE TRIGGER trg_aged_care_claims_registration BEFORE INSERT ON public.aged_care_claims
  FOR EACH ROW EXECUTE FUNCTION public.enforce_claim_registration('aged_care');

-- ── Backfill: PRTCAS's registered rows are verified (it IS the registered provider) so its claiming
--    keeps working; without this the new verified-gate would lock PRTCAS out of its own claims. ────
UPDATE public.tenant_registrations tr
   SET verified_at = COALESCE(tr.verified_at, now()), updated_at = now()
  FROM public.tenants t
 WHERE t.id = tr.tenant_id AND t.is_platform IS TRUE AND tr.status = 'registered';
