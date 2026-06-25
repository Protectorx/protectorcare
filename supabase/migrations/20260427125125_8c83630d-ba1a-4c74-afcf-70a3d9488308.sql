-- ════════════════════════════════════════════════════════════════════
-- MIGRATION — PRODA B2B Unattended: per-tenant credentials + token cache
-- Uses Supabase Vault for private key encryption at rest.
-- ════════════════════════════════════════════════════════════════════

-- ── 1. TENANT PRODA CREDENTIALS ─────────────────────────────────────
CREATE TABLE public.tenant_proda_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  environment text NOT NULL CHECK (environment IN ('test', 'prod')),
  org_id text NOT NULL,
  device_name text NOT NULL,
  client_id text NOT NULL,
  -- Reference to the Supabase Vault secret holding the PEM-encoded RSA private key.
  -- The actual ciphertext lives in vault.secrets; only service-role functions can decrypt.
  private_key_secret_id uuid,
  public_key_jwk jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'expired', 'locked', 'revoked')),
  key_expiry timestamptz,
  device_expiry timestamptz,
  last_activated_at timestamptz,
  last_refreshed_at timestamptz,
  last_authenticated_at timestamptz,
  key_fingerprint text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  UNIQUE (tenant_id, environment, device_name)
);

CREATE INDEX idx_proda_creds_tenant ON public.tenant_proda_credentials(tenant_id);
CREATE INDEX idx_proda_creds_status ON public.tenant_proda_credentials(tenant_id, status);
CREATE INDEX idx_proda_creds_key_expiry ON public.tenant_proda_credentials(key_expiry)
  WHERE status = 'active';

ALTER TABLE public.tenant_proda_credentials ENABLE ROW LEVEL SECURITY;

CREATE POLICY "proda_creds_tenant_select" ON public.tenant_proda_credentials
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "proda_creds_admin_write" ON public.tenant_proda_credentials
  FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'platform_admin')
    )
  )
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'platform_admin')
    )
  );

CREATE TRIGGER update_tenant_proda_credentials_updated_at
  BEFORE UPDATE ON public.tenant_proda_credentials
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ── 2. TOKEN CACHE ──────────────────────────────────────────────────
CREATE TABLE public.proda_token_cache (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  credential_id uuid NOT NULL REFERENCES public.tenant_proda_credentials(id) ON DELETE CASCADE,
  service_audience text NOT NULL,
  access_token text NOT NULL,
  token_type text NOT NULL DEFAULT 'bearer',
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (credential_id, service_audience)
);
CREATE INDEX idx_proda_token_cache_tenant ON public.proda_token_cache(tenant_id);
CREATE INDEX idx_proda_token_cache_expiry ON public.proda_token_cache(expires_at);

ALTER TABLE public.proda_token_cache ENABLE ROW LEVEL SECURITY;

CREATE POLICY "proda_token_cache_admin_only" ON public.proda_token_cache
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND public.has_role(auth.uid(), 'platform_admin')
  );

-- ── 3. AUDIT LOG ────────────────────────────────────────────────────
CREATE TABLE public.proda_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  credential_id uuid REFERENCES public.tenant_proda_credentials(id) ON DELETE SET NULL,
  event_type text NOT NULL CHECK (event_type IN (
    'activate_attempted', 'activate_succeeded', 'activate_failed',
    'refresh_attempted', 'refresh_succeeded', 'refresh_failed',
    'token_minted', 'token_reused', 'token_failed',
    'expiry_warning', 'status_changed'
  )),
  proda_error_code text,
  message text,
  details jsonb,
  acted_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_proda_audit_tenant ON public.proda_audit_log(tenant_id, created_at DESC);
CREATE INDEX idx_proda_audit_credential ON public.proda_audit_log(credential_id, created_at DESC);
CREATE INDEX idx_proda_audit_event ON public.proda_audit_log(tenant_id, event_type, created_at DESC);

ALTER TABLE public.proda_audit_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "proda_audit_tenant_select" ON public.proda_audit_log
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (
      public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'platform_admin')
      OR public.has_role(auth.uid(), 'manager')
    )
  );

-- ── 4. SECURE ACCESSORS FOR PRIVATE KEY (via Supabase Vault) ────────
-- Edge functions running with service role MUST go through these
-- functions rather than reading vault.secrets directly.

CREATE OR REPLACE FUNCTION public.proda_set_private_key(
  _credential_id uuid,
  _pem text,
  _public_key_jwk jsonb,
  _key_fingerprint text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _existing_secret uuid;
  _new_secret_id uuid;
  _secret_name text;
BEGIN
  SELECT private_key_secret_id INTO _existing_secret
    FROM public.tenant_proda_credentials
    WHERE id = _credential_id;

  _secret_name := 'proda_private_key:' || _credential_id::text;

  IF _existing_secret IS NULL THEN
    SELECT vault.create_secret(_pem, _secret_name, 'PRODA RSA private key for credential ' || _credential_id::text)
      INTO _new_secret_id;
  ELSE
    PERFORM vault.update_secret(_existing_secret, _pem, _secret_name, 'PRODA RSA private key for credential ' || _credential_id::text);
    _new_secret_id := _existing_secret;
  END IF;

  UPDATE public.tenant_proda_credentials
    SET private_key_secret_id = _new_secret_id,
        public_key_jwk = _public_key_jwk,
        key_fingerprint = _key_fingerprint,
        updated_at = now()
    WHERE id = _credential_id;
END;
$$;

REVOKE ALL ON FUNCTION public.proda_set_private_key(uuid, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.proda_set_private_key(uuid, text, jsonb, text) TO service_role;

CREATE OR REPLACE FUNCTION public.proda_get_decrypted_private_key(_credential_id uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _secret_id uuid;
  _pem text;
BEGIN
  SELECT private_key_secret_id INTO _secret_id
    FROM public.tenant_proda_credentials
    WHERE id = _credential_id;

  IF _secret_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT decrypted_secret INTO _pem
    FROM vault.decrypted_secrets
    WHERE id = _secret_id
    LIMIT 1;

  RETURN _pem;
END;
$$;

REVOKE ALL ON FUNCTION public.proda_get_decrypted_private_key(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.proda_get_decrypted_private_key(uuid) TO service_role;

-- ── 5. CRON: register name only (schedule registered post-deploy) ───
DO $$
DECLARE
  _job_id bigint;
BEGIN
  SELECT jobid INTO _job_id FROM cron.job WHERE jobname = 'proda-refresh-keys';
  IF _job_id IS NOT NULL THEN
    PERFORM cron.unschedule(_job_id);
  END IF;
END $$;

COMMENT ON TABLE public.tenant_proda_credentials IS
  'PRODA B2B Unattended credentials per tenant. Private key encrypted via Supabase Vault. Schedule the refresh job after deploy: SELECT cron.schedule(''proda-refresh-keys'', ''0 */6 * * *'', $$SELECT net.http_post(url := ''<PROJECT_URL>/functions/v1/proda-refresh-key'', headers := jsonb_build_object(''Authorization'', ''Bearer <SERVICE_ROLE_KEY>'', ''Content-Type'', ''application/json''), body := ''{"all_tenants": true}''::jsonb)$$);';