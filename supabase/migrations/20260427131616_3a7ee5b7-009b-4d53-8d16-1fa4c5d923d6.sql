-- ── tenant_capabilities table ────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tenant_capabilities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  capability text NOT NULL CHECK (capability IN ('care.ndis', 'care.aged_care', 'care.childcare')),
  enabled boolean NOT NULL DEFAULT false,
  enabled_at timestamptz,
  enabled_by uuid,
  disabled_at timestamptz,
  disabled_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, capability)
);

CREATE INDEX IF NOT EXISTS idx_tenant_capabilities_tenant
  ON public.tenant_capabilities(tenant_id);
CREATE INDEX IF NOT EXISTS idx_tenant_capabilities_enabled
  ON public.tenant_capabilities(tenant_id, capability) WHERE enabled = true;

ALTER TABLE public.tenant_capabilities ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "tenant_capabilities_select" ON public.tenant_capabilities;
CREATE POLICY "tenant_capabilities_select" ON public.tenant_capabilities
  FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

DROP POLICY IF EXISTS "tenant_capabilities_admin_write" ON public.tenant_capabilities;
CREATE POLICY "tenant_capabilities_admin_write" ON public.tenant_capabilities
  FOR ALL TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'platform_admin'))
  )
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(), 'company_admin')
      OR public.has_role(auth.uid(), 'platform_admin'))
  );

DROP TRIGGER IF EXISTS update_tenant_capabilities_updated_at ON public.tenant_capabilities;
CREATE TRIGGER update_tenant_capabilities_updated_at
  BEFORE UPDATE ON public.tenant_capabilities
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ── Backfill existing tenants: NDIS + Aged Care ON, Childcare OFF ─
INSERT INTO public.tenant_capabilities (tenant_id, capability, enabled, enabled_at)
SELECT t.id, cap, true, now()
FROM public.tenants t
CROSS JOIN (VALUES ('care.ndis'), ('care.aged_care')) AS c(cap)
ON CONFLICT (tenant_id, capability) DO NOTHING;

INSERT INTO public.tenant_capabilities (tenant_id, capability, enabled)
SELECT t.id, 'care.childcare', false
FROM public.tenants t
ON CONFLICT (tenant_id, capability) DO NOTHING;

-- ── Helper function ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.tenant_has_capability(_tenant_id uuid, _capability text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE(
    (SELECT enabled FROM public.tenant_capabilities
     WHERE tenant_id = _tenant_id AND capability = _capability),
    false
  );
$$;