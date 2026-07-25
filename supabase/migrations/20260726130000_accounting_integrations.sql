-- Generalise the Xero OAuth integration into a provider-agnostic accounting layer supporting
-- Xero, QuickBooks Online and MYOB. One connection model, one set of edge functions, per-provider
-- adapters. The Xero-specific tables (empty, never connected) are retired in favour of these.
-- Tokens stay SERVER-ONLY: RLS default-denies all client access; clients read status via the
-- SECURITY DEFINER accounting_connection_status().

CREATE TABLE IF NOT EXISTS public.accounting_connections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  provider          text NOT NULL,                       -- xero | quickbooks | myob
  external_org_id   text,                                -- xero tenantId / qbo realmId / myob company-file guid
  org_name          text,
  access_token      text,                                -- server-only
  refresh_token     text,                                -- server-only
  token_expires_at  timestamptz,
  scopes            text,
  provider_meta     jsonb NOT NULL DEFAULT '{}'::jsonb,  -- e.g. myob company-file uri, qbo minorversion
  status            text NOT NULL DEFAULT 'disconnected',-- disconnected | connected | error
  last_sync_at      timestamptz,
  last_sync_summary jsonb,
  last_error        text,
  connected_by      uuid,
  connected_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, provider)
);
ALTER TABLE public.accounting_connections ENABLE ROW LEVEL SECURITY;
-- No policies for authenticated → default deny. Edge functions use the service role.

CREATE TABLE IF NOT EXISTS public.accounting_oauth_states (
  state         text PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  provider      text NOT NULL,
  code_verifier text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.accounting_oauth_states ENABLE ROW LEVEL SECURITY;

-- Records which accounting system an invoice's external_id belongs to.
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS external_provider text;

-- Client-safe status for every provider connected on the caller's tenant (no tokens).
CREATE OR REPLACE FUNCTION public.accounting_connection_status()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (SELECT jsonb_agg(jsonb_build_object(
        'provider',          c.provider,
        'connected',         c.status = 'connected',
        'status',            c.status,
        'org_name',          c.org_name,
        'token_expires_at',  c.token_expires_at,
        'last_sync_at',      c.last_sync_at,
        'last_sync_summary', c.last_sync_summary,
        'last_error',        c.last_error,
        'connected_at',      c.connected_at)
        ORDER BY c.provider)
       FROM public.accounting_connections c
      WHERE c.tenant_id = public.get_user_tenant_id(auth.uid())),
    '[]'::jsonb);
$$;
GRANT EXECUTE ON FUNCTION public.accounting_connection_status() TO authenticated;

-- Retire the Xero-specific scaffolding (empty — no live connections).
DROP FUNCTION IF EXISTS public.xero_connection_status();
DROP TABLE IF EXISTS public.xero_oauth_states;
DROP TABLE IF EXISTS public.xero_connections;
