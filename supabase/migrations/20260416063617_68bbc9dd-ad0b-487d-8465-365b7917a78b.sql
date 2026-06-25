CREATE TABLE public.sso_configs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('saml', 'google_workspace')),
  domain TEXT NOT NULL,
  enabled BOOLEAN DEFAULT true,
  saml_entity_id TEXT,
  saml_sso_url TEXT,
  saml_certificate TEXT,
  google_hd TEXT,
  enforce_sso BOOLEAN DEFAULT false,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now(),
  UNIQUE(tenant_id, domain)
);

ALTER TABLE public.sso_configs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Admins manage SSO configs"
  ON public.sso_configs FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin'))
  )
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin'))
  );

CREATE POLICY "Tenant members can read SSO configs"
  ON public.sso_configs FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE OR REPLACE FUNCTION public.update_sso_configs_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SET search_path = public;

CREATE TRIGGER update_sso_configs_updated_at
  BEFORE UPDATE ON public.sso_configs
  FOR EACH ROW
  EXECUTE FUNCTION public.update_sso_configs_updated_at();