-- Automate provider-registration verification against the official register, replacing the
-- manual platform-admin approval as the DEFAULT. A tenant's declared "registered" status for
-- ndis / aged_care is validated against public.provider_register (loaded from the NDIS Commission
-- and ACQSC registers): an active match auto-verifies (verification_method='register_auto'); a
-- register-loaded non-match downgrades to review and blocks direct claiming. It "comes back and
-- validates" on a daily cron, so declarations made before the register was loaded get validated
-- once data arrives, and de-registrations / suspensions are caught. Runs immediately on
-- declaration via a trigger too. A platform admin's manual override (verify_tenant_registration,
-- verification_method='manual') is respected and never auto-overwritten — only flagged if it
-- later disagrees with the register.

-- 1. Make the register match effective-date aware: a row past its effective_to is expired even
--    if its status text still says registered. (Also returned so callers can display it.)
CREATE OR REPLACE FUNCTION public._register_match(_program text, _number text)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $function$
DECLARE r public.provider_register; v_loaded boolean; v_norm text; v_status text;
BEGIN
  v_loaded := EXISTS (SELECT 1 FROM public.provider_register WHERE program = _program);
  v_norm := upper(regexp_replace(COALESCE(_number,''), '[^A-Za-z0-9]', '', 'g'));
  IF v_norm <> '' THEN
    SELECT * INTO r FROM public.provider_register
     WHERE program = _program AND registration_number_norm = v_norm LIMIT 1;
  END IF;
  v_status := r.status;
  IF r.id IS NOT NULL AND r.effective_to IS NOT NULL AND r.effective_to < current_date THEN
    v_status := 'expired';
  END IF;
  RETURN jsonb_build_object(
    'register_loaded', v_loaded, 'found', r.id IS NOT NULL, 'status', v_status,
    'legal_name', r.legal_name, 'abn', r.abn, 'source', r.source,
    'source_version', r.source_version, 'effective_to', r.effective_to, 'checked_at', now());
END; $function$;
REVOKE ALL ON FUNCTION public._register_match(text,text) FROM PUBLIC, anon;

-- 2. Validate ONE declaration against the register (the core). Returns an outcome string.
CREATE OR REPLACE FUNCTION public.validate_provider_registration(_tenant_id uuid, _program text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE
  r public.tenant_registrations; m jsonb;
  v_loaded boolean; v_found boolean; v_status text; v_valid boolean; v_is_platform boolean;
  v_platform uuid; v_new_verified timestamptz; v_new_method text; v_new_umbrella uuid;
  v_outcome text; mgr record; v_tenant_name text;
BEGIN
  SELECT * INTO r FROM public.tenant_registrations WHERE tenant_id=_tenant_id AND program=_program;
  IF r.tenant_id IS NULL THEN RETURN 'no_declaration'; END IF;
  IF r.status <> 'registered' OR r.registration_number IS NULL OR btrim(r.registration_number)='' THEN
    RETURN 'not_applicable';
  END IF;

  m := public._register_match(_program, r.registration_number);
  v_loaded := COALESCE((m->>'register_loaded')::boolean, false);
  v_found  := COALESCE((m->>'found')::boolean, false);
  v_status := m->>'status';
  SELECT is_platform INTO v_is_platform FROM public.tenants WHERE id=_tenant_id;

  -- Register not loaded yet → can't validate; snapshot the (empty) match and come back later.
  IF NOT v_loaded THEN
    UPDATE public.tenant_registrations SET register_match=m, updated_at=now()
      WHERE tenant_id=_tenant_id AND program=_program;
    RETURN 'register_not_loaded';
  END IF;

  -- The platform owner (PRTCAS) is never auto-downgraded.
  v_valid := (v_found AND v_status = 'registered') OR COALESCE(v_is_platform, false);
  SELECT id INTO v_platform FROM public.tenants WHERE is_platform IS TRUE ORDER BY created_at LIMIT 1;

  IF v_valid THEN
    v_new_verified := COALESCE(r.verified_at, now());
    v_new_method   := CASE WHEN r.verification_method='manual' THEN 'manual' ELSE 'register_auto' END;
    v_new_umbrella := NULL;
    v_outcome := 'verified';
  ELSIF r.verification_method = 'manual' THEN
    -- A human explicitly approved; respect it, just record the register disagreement.
    v_new_verified := r.verified_at; v_new_method := 'manual'; v_new_umbrella := r.umbrella_tenant_id;
    v_outcome := 'manual_override_flagged';
  ELSE
    -- Register loaded and the declaration is not an active match → cannot claim directly.
    v_new_verified := NULL; v_new_method := 'register_review'; v_new_umbrella := v_platform;
    v_outcome := 'downgraded';
  END IF;

  IF r.verified_at IS DISTINCT FROM v_new_verified
     OR r.verification_method IS DISTINCT FROM v_new_method
     OR r.umbrella_tenant_id IS DISTINCT FROM v_new_umbrella
     OR r.register_match IS DISTINCT FROM m THEN
    UPDATE public.tenant_registrations
       SET verified_at=v_new_verified, verification_method=v_new_method,
           umbrella_tenant_id=v_new_umbrella, register_match=m, updated_at=now()
     WHERE tenant_id=_tenant_id AND program=_program;
  END IF;

  -- Notify only on a real verified↔unverified transition (keeps the daily cron quiet).
  IF (r.verified_at IS NULL) <> (v_new_verified IS NULL) THEN
    SELECT name INTO v_tenant_name FROM public.tenants WHERE id=_tenant_id;
    FOR mgr IN
      SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
      WHERE pr.tenant_id=_tenant_id AND ur.role IN ('company_admin'::app_role,'platform_admin'::app_role)
    LOOP
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (_tenant_id, mgr.user_id,
        CASE WHEN v_new_verified IS NOT NULL THEN upper(_program)||' registration verified'
             ELSE upper(_program)||' registration needs review' END,
        CASE WHEN v_new_verified IS NOT NULL
             THEN 'Your '||upper(_program)||' provider registration was automatically verified against the official register.'
             ELSE 'Your declared '||upper(_program)||' registration could not be matched to an active entry on the official register, so it can''t claim directly until resolved.' END,
        CASE WHEN v_new_verified IS NOT NULL THEN 'success' ELSE 'warning' END,
        false, '/settings');
    END LOOP;
    IF v_new_verified IS NULL AND v_platform IS NOT NULL THEN
      FOR mgr IN
        SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
        WHERE pr.tenant_id=v_platform AND ur.role='platform_admin'::app_role
      LOOP
        INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
        VALUES (v_platform, mgr.user_id, 'Provider registration failed auto-check',
          COALESCE(v_tenant_name,'A tenant')||' declared '||upper(_program)||' registered but was not matched on the official register.',
          'warning', false, '/admin/ndis-providers');
      END LOOP;
    END IF;
  END IF;

  RETURN v_outcome;
END; $$;
REVOKE ALL ON FUNCTION public.validate_provider_registration(uuid,text) FROM PUBLIC, anon, authenticated;

-- 3. Batch revalidation (the "come back and validate" cron entrypoint).
CREATE OR REPLACE FUNCTION public.auto_validate_provider_registrations()
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
DECLARE rec record; v_verified int:=0; v_review int:=0; v_pending int:=0; v_out text;
BEGIN
  FOR rec IN
    SELECT tenant_id, program FROM public.tenant_registrations
    WHERE status='registered' AND registration_number IS NOT NULL AND btrim(registration_number)<>''
  LOOP
    v_out := public.validate_provider_registration(rec.tenant_id, rec.program);
    IF v_out='verified' THEN v_verified:=v_verified+1;
    ELSIF v_out='downgraded' THEN v_review:=v_review+1;
    ELSIF v_out='register_not_loaded' THEN v_pending:=v_pending+1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('verified',v_verified,'flagged_review',v_review,
                            'pending_no_register',v_pending,'run_at',now());
END; $$;
REVOKE ALL ON FUNCTION public.auto_validate_provider_registrations() FROM PUBLIC, anon, authenticated;

-- 4. Validate immediately when a declaration is made/changed. Fires only on status/number
--    changes; the validator writes verified_at/method/etc (not those columns) so it can't recurse.
CREATE OR REPLACE FUNCTION public.trg_validate_registration()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog'
AS $$
BEGIN
  IF NEW.status='registered' AND NEW.registration_number IS NOT NULL AND btrim(NEW.registration_number)<>'' THEN
    PERFORM public.validate_provider_registration(NEW.tenant_id, NEW.program);
  END IF;
  RETURN NULL;
END; $$;
REVOKE ALL ON FUNCTION public.trg_validate_registration() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_tenant_registration_autovalidate ON public.tenant_registrations;
CREATE TRIGGER trg_tenant_registration_autovalidate
  AFTER INSERT OR UPDATE OF status, registration_number ON public.tenant_registrations
  FOR EACH ROW EXECUTE FUNCTION public.trg_validate_registration();

-- 5. Daily re-validation (catches register loads/refreshes + de-registrations).
SELECT cron.schedule('revalidate-provider-registrations', '0 5 * * *',
                     'SELECT public.auto_validate_provider_registrations();');
