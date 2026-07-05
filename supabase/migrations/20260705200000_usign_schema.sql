-- USIGN Phase 1 — e-signature schema + RLS gate + append-only audit + platform
-- signing authority (Vault). Follows the codebase conventions:
--   RLS via get_user_tenant_id(auth.uid()) + has_role(auth.uid(),'…'::app_role);
--   append-only via a BEFORE UPDATE OR DELETE RAISE EXCEPTION trigger (mirrors
--   protect_locked_billing_snapshot); private key in Vault via SECURITY DEFINER
--   service-role RPCs (mirrors ccss_set_private_key / ccss_get_decrypted_private_key);
--   assertion-guarded RLS. Management is staff-only (manager/company_admin/
--   platform_admin); external signers never touch these tables — they go through
--   service-role edge functions (Phase 3).

-- ── 1. Envelopes ──
CREATE TABLE IF NOT EXISTS public.usign_envelopes (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL,
  created_by            uuid,
  title                 text NOT NULL,
  status                text NOT NULL DEFAULT 'draft',   -- draft|sent|in_progress|completed|declined|voided|expired
  doc_type              text,
  source_document_path  text,
  sealed_document_path  text,
  certificate_path      text,
  routing_type          text NOT NULL DEFAULT 'sequential',
  current_routing_order int  NOT NULL DEFAULT 1,
  expires_at            timestamptz,
  completed_at          timestamptz,
  document_hash         text,
  seal_signature        text,
  seal_key_fingerprint  text,
  sealed_at             timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- ── 2. Recipients (signers) ──
CREATE TABLE IF NOT EXISTS public.usign_recipients (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  envelope_id       uuid NOT NULL REFERENCES public.usign_envelopes(id) ON DELETE CASCADE,
  tenant_id         uuid NOT NULL,
  name              text NOT NULL,
  email             text NOT NULL,
  routing_order     int  NOT NULL DEFAULT 1,
  recipient_role    text NOT NULL DEFAULT 'signer',
  auth_method       text NOT NULL DEFAULT 'email',       -- email|access_code (sms staged)
  status            text NOT NULL DEFAULT 'pending',      -- pending|sent|viewed|signed|declined
  access_token_hash text,                                 -- sha256 hex of the signing-link token
  token_expires_at  timestamptz,
  access_code_hash  text,                                 -- PBKDF2, when auth_method='access_code'
  viewed_at         timestamptz,
  signed_at         timestamptz,
  signed_ip         text,
  decline_reason    text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (envelope_id, email)
);
CREATE INDEX IF NOT EXISTS idx_usign_recipients_token ON public.usign_recipients(access_token_hash) WHERE access_token_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_usign_recipients_envelope ON public.usign_recipients(envelope_id);

-- ── 3. Field placements ──
CREATE TABLE IF NOT EXISTS public.usign_fields (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  envelope_id  uuid NOT NULL REFERENCES public.usign_envelopes(id) ON DELETE CASCADE,
  tenant_id    uuid NOT NULL,
  recipient_id uuid NOT NULL REFERENCES public.usign_recipients(id) ON DELETE CASCADE,
  field_type   text NOT NULL,                             -- signature|initial|date|text|checkbox
  page         int  NOT NULL DEFAULT 1,
  pos_x        numeric NOT NULL,                           -- normalized 0–1 of page
  pos_y        numeric NOT NULL,
  width        numeric NOT NULL,
  height       numeric NOT NULL,
  required     boolean NOT NULL DEFAULT true,
  value        text,                                       -- filled at signing; signature = base64 PNG
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_usign_fields_envelope ON public.usign_fields(envelope_id);

-- ── 4. Append-only audit trail ──
CREATE TABLE IF NOT EXISTS public.usign_audit_events (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  envelope_id  uuid NOT NULL,
  tenant_id    uuid NOT NULL,
  recipient_id uuid,
  event_type   text NOT NULL,
  actor        text,                                       -- staff uuid or signer email
  actor_ip     text,
  detail       jsonb,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_usign_audit_envelope ON public.usign_audit_events(tenant_id, envelope_id);

-- ── 5. Platform signing authority (one active row; no tenant_id) ──
CREATE TABLE IF NOT EXISTS public.usign_signing_authority (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  public_key_jwk       jsonb NOT NULL,
  key_fingerprint      text NOT NULL,
  private_key_secret_id uuid NOT NULL,                     -- Vault secret id ONLY (never the key)
  is_active            boolean NOT NULL DEFAULT true,
  created_at           timestamptz NOT NULL DEFAULT now()
);

-- ── RLS ──
ALTER TABLE public.usign_envelopes         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usign_recipients        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usign_fields            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usign_audit_events      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.usign_signing_authority ENABLE ROW LEVEL SECURITY;

-- Staff-in-tenant predicate (reused across the management tables).
--   tenant match AND (manager | company_admin | platform_admin)
-- Envelopes
DROP POLICY IF EXISTS usign_env_select ON public.usign_envelopes;
CREATE POLICY usign_env_select ON public.usign_envelopes FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
DROP POLICY IF EXISTS usign_env_insert ON public.usign_envelopes;
CREATE POLICY usign_env_insert ON public.usign_envelopes FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
DROP POLICY IF EXISTS usign_env_update ON public.usign_envelopes;
CREATE POLICY usign_env_update ON public.usign_envelopes FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Recipients
DROP POLICY IF EXISTS usign_rec_select ON public.usign_recipients;
CREATE POLICY usign_rec_select ON public.usign_recipients FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
DROP POLICY IF EXISTS usign_rec_insert ON public.usign_recipients;
CREATE POLICY usign_rec_insert ON public.usign_recipients FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
DROP POLICY IF EXISTS usign_rec_update ON public.usign_recipients;
CREATE POLICY usign_rec_update ON public.usign_recipients FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Fields
DROP POLICY IF EXISTS usign_fld_select ON public.usign_fields;
CREATE POLICY usign_fld_select ON public.usign_fields FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
DROP POLICY IF EXISTS usign_fld_insert ON public.usign_fields;
CREATE POLICY usign_fld_insert ON public.usign_fields FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
DROP POLICY IF EXISTS usign_fld_update ON public.usign_fields;
CREATE POLICY usign_fld_update ON public.usign_fields FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Audit events: staff read the trail; staff/service insert; NO update/delete (append-only).
DROP POLICY IF EXISTS usign_audit_select ON public.usign_audit_events;
CREATE POLICY usign_audit_select ON public.usign_audit_events FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
DROP POLICY IF EXISTS usign_audit_insert ON public.usign_audit_events;
CREATE POLICY usign_audit_insert ON public.usign_audit_events FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE OR REPLACE FUNCTION public.usign_audit_immutable()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  RAISE EXCEPTION 'usign_audit_events is append-only (attempted %)', TG_OP;
END $$;
DROP TRIGGER IF EXISTS usign_audit_no_mutate ON public.usign_audit_events;
CREATE TRIGGER usign_audit_no_mutate BEFORE UPDATE OR DELETE ON public.usign_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.usign_audit_immutable();

-- Signing authority: service-role only (no anon/authenticated policy + revoke).
REVOKE ALL ON public.usign_signing_authority FROM anon, authenticated;

-- ── Vault RPCs (service-role only) — mirror the CCSS/PRODA key pattern ──
CREATE OR REPLACE FUNCTION public.usign_set_signing_key(_pem text, _public_key_jwk jsonb, _key_fingerprint text)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _secret_id uuid;
  _id uuid;
BEGIN
  _secret_id := vault.create_secret(_pem, 'usign_signing_key:' || _key_fingerprint, 'USIGN platform signing private key');
  UPDATE public.usign_signing_authority SET is_active = false WHERE is_active = true;
  INSERT INTO public.usign_signing_authority (public_key_jwk, key_fingerprint, private_key_secret_id, is_active)
  VALUES (_public_key_jwk, _key_fingerprint, _secret_id, true)
  RETURNING id INTO _id;
  RETURN _id;
END;
$$;

CREATE OR REPLACE FUNCTION public.usign_get_decrypted_private_key()
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public
AS $$
DECLARE
  _sid uuid;
  _pem text;
BEGIN
  SELECT private_key_secret_id INTO _sid FROM public.usign_signing_authority WHERE is_active = true ORDER BY created_at DESC LIMIT 1;
  IF _sid IS NULL THEN RETURN NULL; END IF;
  SELECT decrypted_secret INTO _pem FROM vault.decrypted_secrets WHERE id = _sid;
  RETURN _pem;
END;
$$;

REVOKE ALL ON FUNCTION public.usign_set_signing_key(text, jsonb, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.usign_set_signing_key(text, jsonb, text) TO service_role;
REVOKE ALL ON FUNCTION public.usign_get_decrypted_private_key() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.usign_get_decrypted_private_key() TO service_role;

-- ── Assertion guard ──
DO $$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.usign_envelopes'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.usign_recipients'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.usign_fields'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.usign_audit_events'::regclass)
     OR NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.usign_signing_authority'::regclass) THEN
    RAISE EXCEPTION 'USIGN tables must have RLS enabled';
  END IF;
END $$;
