-- =============================================================================
-- Worker mobile auth: magic-link onboarding + PIN-based daily access
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.worker_mobile_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  invite_token text NOT NULL UNIQUE,
  email_sent_to text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  used_at timestamptz,
  used_ip text,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wmi_tenant_employee ON public.worker_mobile_invites(tenant_id, employee_id) WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_wmi_token ON public.worker_mobile_invites(invite_token) WHERE used_at IS NULL;

ALTER TABLE public.worker_mobile_invites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "wmi_admin_all" ON public.worker_mobile_invites;
CREATE POLICY "wmi_admin_all" ON public.worker_mobile_invites
  FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin'::app_role) OR public.has_role(auth.uid(), 'platform_admin'::app_role))
  )
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin'::app_role) OR public.has_role(auth.uid(), 'platform_admin'::app_role))
  );

-- =============================================================================

CREATE TABLE IF NOT EXISTS public.worker_mobile_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE UNIQUE,
  pin_hash text NOT NULL,
  pin_set_at timestamptz NOT NULL DEFAULT now(),
  failed_attempts int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  last_used_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wmc_tenant_employee ON public.worker_mobile_credentials(tenant_id, employee_id);

ALTER TABLE public.worker_mobile_credentials ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "wmc_admin_read" ON public.worker_mobile_credentials;
CREATE POLICY "wmc_admin_read" ON public.worker_mobile_credentials
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin'::app_role) OR public.has_role(auth.uid(), 'platform_admin'::app_role))
  );

-- =============================================================================

CREATE TABLE IF NOT EXISTS public.worker_mobile_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES public.employees(id) ON DELETE CASCADE,
  session_token_hash text NOT NULL UNIQUE,
  device_info jsonb,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '30 days'),
  revoked_at timestamptz,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_wms_tenant_employee ON public.worker_mobile_sessions(tenant_id, employee_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_wms_token ON public.worker_mobile_sessions(session_token_hash) WHERE revoked_at IS NULL;

ALTER TABLE public.worker_mobile_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "wms_admin_read" ON public.worker_mobile_sessions;
CREATE POLICY "wms_admin_read" ON public.worker_mobile_sessions
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin'::app_role) OR public.has_role(auth.uid(), 'platform_admin'::app_role))
  );

-- =============================================================================
-- Validate an invite token; returns employee context (uses employees.full_name).
CREATE OR REPLACE FUNCTION public.worker_mobile_validate_invite(_token text)
RETURNS TABLE (
  invite_id uuid,
  tenant_id uuid,
  employee_id uuid,
  employee_name text,
  email_sent_to text,
  expires_at timestamptz
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  SELECT
    wmi.id,
    wmi.tenant_id,
    wmi.employee_id,
    e.full_name,
    wmi.email_sent_to,
    wmi.expires_at
  FROM public.worker_mobile_invites wmi
  JOIN public.employees e ON e.id = wmi.employee_id
  WHERE wmi.invite_token = _token
    AND wmi.used_at IS NULL
    AND wmi.expires_at > now()
  LIMIT 1;
END;
$$;

GRANT EXECUTE ON FUNCTION public.worker_mobile_validate_invite(text) TO anon, authenticated;

-- =============================================================================
-- Consume invite + set PIN + issue session in one atomic operation.
CREATE OR REPLACE FUNCTION public.worker_mobile_complete_setup(
  _token text,
  _pin_hash text,
  _device_info jsonb DEFAULT NULL
)
RETURNS TABLE (
  session_token text,
  employee_id uuid,
  expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _invite record;
  _session_token text;
  _session_token_hash text;
  _expires_at timestamptz := now() + interval '30 days';
BEGIN
  SELECT * INTO _invite FROM public.worker_mobile_invites
   WHERE invite_token = _token
     AND used_at IS NULL
     AND expires_at > now()
   LIMIT 1;

  IF _invite IS NULL THEN
    RAISE EXCEPTION 'Invalid or expired invite';
  END IF;

  UPDATE public.worker_mobile_invites
     SET used_at = now(),
         used_ip = NULLIF(_device_info->>'ip', '')
   WHERE id = _invite.id;

  INSERT INTO public.worker_mobile_credentials (tenant_id, employee_id, pin_hash)
  VALUES (_invite.tenant_id, _invite.employee_id, _pin_hash)
  ON CONFLICT (employee_id) DO UPDATE
    SET pin_hash = EXCLUDED.pin_hash,
        pin_set_at = now(),
        failed_attempts = 0,
        locked_until = NULL,
        updated_at = now();

  _session_token := encode(gen_random_bytes(32), 'base64');
  _session_token := replace(replace(replace(_session_token, '+', '-'), '/', '_'), '=', '');
  _session_token_hash := encode(digest(_session_token, 'sha256'), 'hex');

  INSERT INTO public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, device_info, expires_at)
  VALUES (_invite.tenant_id, _invite.employee_id, _session_token_hash, _device_info, _expires_at);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data, ip_address)
  VALUES (
    _invite.tenant_id,
    NULL,
    'worker_mobile_setup_completed',
    'employees',
    _invite.employee_id,
    jsonb_build_object('invite_id', _invite.id),
    NULLIF(_device_info->>'ip', '')
  );

  RETURN QUERY SELECT _session_token, _invite.employee_id, _expires_at;
END;
$$;

REVOKE ALL ON FUNCTION public.worker_mobile_complete_setup(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.worker_mobile_complete_setup(text, text, jsonb) TO anon, authenticated;

-- =============================================================================
-- Validate session token; refresh last_seen.
CREATE OR REPLACE FUNCTION public.worker_mobile_validate_session(_session_token text)
RETURNS TABLE (
  session_id uuid,
  tenant_id uuid,
  employee_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _hash text;
BEGIN
  _hash := encode(digest(_session_token, 'sha256'), 'hex');

  UPDATE public.worker_mobile_sessions
     SET last_seen_at = now()
   WHERE session_token_hash = _hash AND revoked_at IS NULL;

  RETURN QUERY
  SELECT wms.id, wms.tenant_id, wms.employee_id
    FROM public.worker_mobile_sessions wms
   WHERE wms.session_token_hash = _hash
     AND wms.revoked_at IS NULL
     AND wms.expires_at > now()
   LIMIT 1;
END;
$$;

GRANT EXECUTE ON FUNCTION public.worker_mobile_validate_session(text) TO anon, authenticated;

-- =============================================================================
-- Verify PIN with 5-attempt / 15-minute lockout.
CREATE OR REPLACE FUNCTION public.worker_mobile_verify_pin(
  _employee_id uuid,
  _pin_hash text
)
RETURNS TABLE (
  ok boolean,
  reason text,
  remaining_attempts int,
  locked_until timestamptz
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _cred record;
BEGIN
  SELECT * INTO _cred FROM public.worker_mobile_credentials WHERE employee_id = _employee_id;

  IF _cred IS NULL THEN
    RETURN QUERY SELECT false, 'no_pin_set', 0, NULL::timestamptz;
    RETURN;
  END IF;

  IF _cred.locked_until IS NOT NULL AND _cred.locked_until > now() THEN
    RETURN QUERY SELECT false, 'locked', 0, _cred.locked_until;
    RETURN;
  END IF;

  IF _cred.pin_hash = _pin_hash THEN
    UPDATE public.worker_mobile_credentials
       SET failed_attempts = 0, locked_until = NULL, last_used_at = now()
     WHERE employee_id = _employee_id;
    RETURN QUERY SELECT true, 'ok', 5, NULL::timestamptz;
    RETURN;
  END IF;

  UPDATE public.worker_mobile_credentials
     SET failed_attempts = failed_attempts + 1,
         locked_until = CASE
                          WHEN failed_attempts + 1 >= 5 THEN now() + interval '15 minutes'
                          ELSE NULL
                        END,
         updated_at = now()
   WHERE employee_id = _employee_id;

  SELECT * INTO _cred FROM public.worker_mobile_credentials WHERE employee_id = _employee_id;

  IF _cred.locked_until IS NOT NULL THEN
    RETURN QUERY SELECT false, 'locked', 0, _cred.locked_until;
  ELSE
    RETURN QUERY SELECT false, 'wrong_pin', GREATEST(0, 5 - _cred.failed_attempts), NULL::timestamptz;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.worker_mobile_verify_pin(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.worker_mobile_verify_pin(uuid, text) TO anon, authenticated;