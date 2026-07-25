-- Xero OAuth 2.0 two-way integration: per-tenant connection tokens + OAuth CSRF state.
-- Tokens are SERVER-ONLY: RLS default-denies all client access to these tables; only the edge
-- functions (service role) read/write them. Clients read connection status via the SECURITY DEFINER
-- xero_connection_status() (non-secret fields only). Hardening follow-up: vault/pgsodium at-rest
-- encryption of the token columns.

CREATE TABLE IF NOT EXISTS public.xero_connections (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL UNIQUE REFERENCES public.tenants(id) ON DELETE CASCADE,
  xero_tenant_id    text,                 -- the connected Xero organisation id
  org_name          text,
  access_token      text,                 -- server-only
  refresh_token     text,                 -- server-only
  token_expires_at  timestamptz,
  scopes            text,
  status            text NOT NULL DEFAULT 'disconnected',  -- disconnected | connected | error
  last_sync_at      timestamptz,
  last_sync_summary jsonb,
  last_error        text,
  connected_by      uuid,
  connected_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.xero_connections ENABLE ROW LEVEL SECURITY;
-- No policies for the authenticated role → default deny. Edge functions use the service role.

CREATE TABLE IF NOT EXISTS public.xero_oauth_states (
  state         text PRIMARY KEY,
  tenant_id     uuid NOT NULL,
  code_verifier text,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.xero_oauth_states ENABLE ROW LEVEL SECURITY;
-- Default deny; server-only.

-- Client-safe connection status for the caller's own tenant (no tokens).
CREATE OR REPLACE FUNCTION public.xero_connection_status()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
  SELECT COALESCE(
    (SELECT jsonb_build_object(
        'connected',        c.status = 'connected',
        'status',           c.status,
        'org_name',         c.org_name,
        'token_expires_at', c.token_expires_at,
        'last_sync_at',     c.last_sync_at,
        'last_sync_summary',c.last_sync_summary,
        'last_error',       c.last_error,
        'connected_at',     c.connected_at)
       FROM public.xero_connections c
      WHERE c.tenant_id = public.get_user_tenant_id(auth.uid())),
    jsonb_build_object('connected', false, 'status', 'disconnected'));
$$;

GRANT EXECUTE ON FUNCTION public.xero_connection_status() TO authenticated;
