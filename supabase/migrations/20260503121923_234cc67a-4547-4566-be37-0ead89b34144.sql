CREATE TABLE public.compliance_business_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE,
  prefill_enabled boolean NOT NULL DEFAULT true,
  business_name text,
  trading_name text,
  abn text,
  acn text,
  ndis_provider_no text,
  address_line1 text,
  address_line2 text,
  suburb text,
  state text,
  postcode text,
  phone text,
  email_contact text,
  website text,
  contact_person text,
  contact_role text,
  logo_path text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_compliance_business_profiles_email ON public.compliance_business_profiles (lower(email));

ALTER TABLE public.compliance_business_profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Service role manages business profiles"
  ON public.compliance_business_profiles
  FOR ALL TO service_role
  USING (true) WITH CHECK (true);

CREATE POLICY "Users view their own business profile"
  ON public.compliance_business_profiles
  FOR SELECT TO authenticated
  USING (lower(email) = lower((auth.jwt() ->> 'email')));

CREATE OR REPLACE FUNCTION public.touch_compliance_business_profiles_updated_at()
RETURNS trigger LANGUAGE plpgsql SET search_path TO public AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END; $$;

CREATE TRIGGER compliance_business_profiles_updated_at
  BEFORE UPDATE ON public.compliance_business_profiles
  FOR EACH ROW EXECUTE FUNCTION public.touch_compliance_business_profiles_updated_at();

ALTER TABLE public.compliance_doc_entitlements
  ADD COLUMN IF NOT EXISTS prefill boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS invoice_email text;

INSERT INTO storage.buckets (id, name, public)
VALUES ('compliance-logos', 'compliance-logos', false)
ON CONFLICT (id) DO NOTHING;

CREATE POLICY "Service role manages compliance logos"
  ON storage.objects FOR ALL TO service_role
  USING (bucket_id = 'compliance-logos')
  WITH CHECK (bucket_id = 'compliance-logos');