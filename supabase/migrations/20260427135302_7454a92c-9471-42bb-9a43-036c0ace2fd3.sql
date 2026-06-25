
-- ──────────────────────────────────────────────────────────────────
-- 0. childcare_bookings.fee_cents (standardise on cents)
-- ──────────────────────────────────────────────────────────────────
ALTER TABLE public.childcare_bookings ADD COLUMN IF NOT EXISTS fee_cents integer;
UPDATE public.childcare_bookings SET fee_cents = ROUND(fee_amount * 100)::int
  WHERE fee_cents IS NULL AND fee_amount IS NOT NULL;

-- ──────────────────────────────────────────────────────────────────
-- 1. childcare_guardians (was missing from previous run)
-- ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.childcare_guardians (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  email text,
  phone text,
  client_id uuid,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_guardians_tenant ON public.childcare_guardians(tenant_id);
CREATE INDEX IF NOT EXISTS idx_guardians_email ON public.childcare_guardians(tenant_id, lower(email));
ALTER TABLE public.childcare_guardians ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "guardians_select" ON public.childcare_guardians;
CREATE POLICY "guardians_select" ON public.childcare_guardians FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (deleted_at IS NULL OR public.has_role(auth.uid(), 'platform_admin'::app_role)));
DROP POLICY IF EXISTS "guardians_manager_write" ON public.childcare_guardians;
CREATE POLICY "guardians_manager_write" ON public.childcare_guardians FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_childcare_manager(auth.uid()));

-- ──────────────────────────────────────────────────────────────────
-- 2. invoices.guardian_id + childcare_enrolments.guardian_id
-- ──────────────────────────────────────────────────────────────────
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS guardian_id uuid REFERENCES public.childcare_guardians(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS idx_invoices_guardian ON public.invoices(guardian_id);

ALTER TABLE public.childcare_enrolments ADD COLUMN IF NOT EXISTS guardian_id uuid REFERENCES public.childcare_guardians(id) ON DELETE SET NULL;

-- ──────────────────────────────────────────────────────────────────
-- 3. Migrate existing Prompt 3 tables: replace guardian_contact_id/child_id with guardian_id
-- ──────────────────────────────────────────────────────────────────
ALTER TABLE public.childcare_family_ccs_profiles ADD COLUMN IF NOT EXISTS guardian_id uuid REFERENCES public.childcare_guardians(id) ON DELETE SET NULL;
ALTER TABLE public.childcare_family_ccs_profiles DROP COLUMN IF EXISTS guardian_contact_id;
ALTER TABLE public.childcare_family_ccs_profiles DROP COLUMN IF EXISTS child_id;

ALTER TABLE public.childcare_daily_reports DROP COLUMN IF EXISTS child_id;

ALTER TABLE public.childcare_ccs_claim_queue DROP COLUMN IF EXISTS child_id;

ALTER TABLE public.childcare_parent_dd_authorisations ADD COLUMN IF NOT EXISTS guardian_id uuid REFERENCES public.childcare_guardians(id) ON DELETE SET NULL;
ALTER TABLE public.childcare_parent_dd_authorisations DROP COLUMN IF EXISTS guardian_contact_id;
CREATE INDEX IF NOT EXISTS idx_dd_auth_guardian ON public.childcare_parent_dd_authorisations(guardian_id);

-- ──────────────────────────────────────────────────────────────────
-- 4. Capability gate — re-attach to ALL childcare-prefixed tables
-- ──────────────────────────────────────────────────────────────────
DROP TRIGGER IF EXISTS trg_centres_cap ON public.childcare_centres;
CREATE TRIGGER trg_centres_cap BEFORE INSERT OR UPDATE ON public.childcare_centres
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_rooms_cap ON public.childcare_rooms;
CREATE TRIGGER trg_rooms_cap BEFORE INSERT OR UPDATE ON public.childcare_rooms
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_enrol_cap ON public.childcare_enrolments;
CREATE TRIGGER trg_enrol_cap BEFORE INSERT OR UPDATE ON public.childcare_enrolments
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_kiosk_cap ON public.childcare_kiosk_devices;
CREATE TRIGGER trg_kiosk_cap BEFORE INSERT OR UPDATE ON public.childcare_kiosk_devices
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_att_cap ON public.childcare_attendance;
CREATE TRIGGER trg_att_cap BEFORE INSERT OR UPDATE ON public.childcare_attendance
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_book_cap ON public.childcare_bookings;
CREATE TRIGGER trg_book_cap BEFORE INSERT OR UPDATE ON public.childcare_bookings
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_guardians_cap ON public.childcare_guardians;
CREATE TRIGGER trg_guardians_cap BEFORE INSERT OR UPDATE ON public.childcare_guardians
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_ccs_profiles_cap ON public.childcare_family_ccs_profiles;
CREATE TRIGGER trg_ccs_profiles_cap BEFORE INSERT OR UPDATE ON public.childcare_family_ccs_profiles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_daily_reports_cap ON public.childcare_daily_reports;
CREATE TRIGGER trg_daily_reports_cap BEFORE INSERT OR UPDATE ON public.childcare_daily_reports
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_ccs_queue_cap ON public.childcare_ccs_claim_queue;
CREATE TRIGGER trg_ccs_queue_cap BEFORE INSERT OR UPDATE ON public.childcare_ccs_claim_queue
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_ccss_creds_cap ON public.tenant_ccss_credentials;
CREATE TRIGGER trg_ccss_creds_cap BEFORE INSERT OR UPDATE ON public.tenant_ccss_credentials
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

DROP TRIGGER IF EXISTS trg_dd_auth_cap ON public.childcare_parent_dd_authorisations;
CREATE TRIGGER trg_dd_auth_cap BEFORE INSERT OR UPDATE ON public.childcare_parent_dd_authorisations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_childcare_capability();

-- ──────────────────────────────────────────────────────────────────
-- 5. set_updated_at triggers
-- ──────────────────────────────────────────────────────────────────
DROP TRIGGER IF EXISTS trg_guardians_updated ON public.childcare_guardians;
CREATE TRIGGER trg_guardians_updated BEFORE UPDATE ON public.childcare_guardians
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_ccs_profiles_updated ON public.childcare_family_ccs_profiles;
CREATE TRIGGER trg_ccs_profiles_updated BEFORE UPDATE ON public.childcare_family_ccs_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_daily_reports_updated ON public.childcare_daily_reports;
CREATE TRIGGER trg_daily_reports_updated BEFORE UPDATE ON public.childcare_daily_reports
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_ccs_queue_updated ON public.childcare_ccs_claim_queue;
CREATE TRIGGER trg_ccs_queue_updated BEFORE UPDATE ON public.childcare_ccs_claim_queue
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_ccss_creds_updated ON public.tenant_ccss_credentials;
CREATE TRIGGER trg_ccss_creds_updated BEFORE UPDATE ON public.tenant_ccss_credentials
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_dd_auth_updated ON public.childcare_parent_dd_authorisations;
CREATE TRIGGER trg_dd_auth_updated BEFORE UPDATE ON public.childcare_parent_dd_authorisations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ──────────────────────────────────────────────────────────────────
-- 6. Activity band helper + auto-set trigger
-- ──────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.compute_ccs_activity_band(_hours numeric)
RETURNS text LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE
    WHEN _hours < 8 THEN '0-8'
    WHEN _hours < 16 THEN '8-16'
    WHEN _hours < 48 THEN '16-48'
    ELSE '48+'
  END;
$$;

CREATE OR REPLACE FUNCTION public.ccs_profile_set_band()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
BEGIN
  NEW.activity_test_band := public.compute_ccs_activity_band(NEW.activity_hours_per_fortnight);
  RETURN NEW;
END; $$;

DROP TRIGGER IF EXISTS trg_ccs_profile_band ON public.childcare_family_ccs_profiles;
CREATE TRIGGER trg_ccs_profile_band BEFORE INSERT OR UPDATE OF activity_hours_per_fortnight
  ON public.childcare_family_ccs_profiles
  FOR EACH ROW EXECUTE FUNCTION public.ccs_profile_set_band();

-- ──────────────────────────────────────────────────────────────────
-- 7. CCSS credential helpers (Vault, mirrors PRODA)
-- ──────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ccss_set_private_key(
  _credential_id uuid, _pem text, _public_key_jwk jsonb, _key_fingerprint text
)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _existing_secret uuid; _new_secret_id uuid; _secret_name text;
BEGIN
  SELECT private_key_secret_id INTO _existing_secret
    FROM public.tenant_ccss_credentials WHERE id = _credential_id;
  _secret_name := 'ccss_private_key:' || _credential_id::text;
  IF _existing_secret IS NULL THEN
    SELECT vault.create_secret(_pem, _secret_name, 'CCSS RSA private key for credential ' || _credential_id::text)
      INTO _new_secret_id;
  ELSE
    PERFORM vault.update_secret(_existing_secret, _pem, _secret_name, 'CCSS RSA private key for credential ' || _credential_id::text);
    _new_secret_id := _existing_secret;
  END IF;
  UPDATE public.tenant_ccss_credentials
    SET private_key_secret_id = _new_secret_id, public_key_jwk = _public_key_jwk,
        key_fingerprint = _key_fingerprint, updated_at = now()
    WHERE id = _credential_id;
END; $$;

REVOKE ALL ON FUNCTION public.ccss_set_private_key(uuid, text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ccss_set_private_key(uuid, text, jsonb, text) TO service_role;

CREATE OR REPLACE FUNCTION public.ccss_get_decrypted_private_key(_credential_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE _secret_id uuid; _pem text;
BEGIN
  SELECT private_key_secret_id INTO _secret_id
    FROM public.tenant_ccss_credentials WHERE id = _credential_id;
  IF _secret_id IS NULL THEN RETURN NULL; END IF;
  SELECT decrypted_secret INTO _pem
    FROM vault.decrypted_secrets WHERE id = _secret_id LIMIT 1;
  RETURN _pem;
END; $$;

REVOKE ALL ON FUNCTION public.ccss_get_decrypted_private_key(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.ccss_get_decrypted_private_key(uuid) TO service_role;

-- ──────────────────────────────────────────────────────────────────
-- 8. Audit log entry — retroactive trigger wiring
-- ──────────────────────────────────────────────────────────────────
INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
SELECT t.id, NULL, 'capability_gate_triggers_attached', 'system_migration', NULL,
  jsonb_build_object(
    'migration', 'childcare_billing_prompt3',
    'tables', ARRAY[
      'childcare_centres','childcare_rooms','childcare_enrolments','childcare_kiosk_devices',
      'childcare_attendance','childcare_bookings',
      'childcare_guardians','childcare_family_ccs_profiles','childcare_daily_reports',
      'childcare_ccs_claim_queue','tenant_ccss_credentials','childcare_parent_dd_authorisations'
    ],
    'trigger_function', 'enforce_childcare_capability',
    'note', 'Re-attached capability gate to all childcare-prefixed tenant tables (Prompt 3)'
  )
FROM public.tenants t LIMIT 1;

-- TODO(CCSS): pg_cron schedules to register post-deploy:
--   weekly Monday 03:00 → submit-ccs-sessions
--   nightly 18:30 → daily-report-overdue check
