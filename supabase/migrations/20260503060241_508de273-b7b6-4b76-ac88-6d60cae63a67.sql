
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS external_id text;
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS external_id text;
ALTER TABLE public.invoices ADD COLUMN IF NOT EXISTS external_id text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_tenant_external_id
  ON public.clients(tenant_id, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_tenant_external_id
  ON public.employees(tenant_id, external_id) WHERE external_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_tenant_external_id
  ON public.invoices(tenant_id, external_id) WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_clients_tenant_ndis_number
  ON public.clients(tenant_id, ndis_number) WHERE ndis_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_employees_tenant_email
  ON public.employees(tenant_id, lower(email)) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_invoice_number
  ON public.invoices(tenant_id, invoice_number) WHERE invoice_number IS NOT NULL;

CREATE OR REPLACE FUNCTION public.migration_find_duplicate(
  _tenant_id uuid,
  _entity text,
  _candidate jsonb
)
RETURNS TABLE (match_id uuid, match_type text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _natural_match uuid;
  _external_match uuid;
BEGIN
  IF _entity NOT IN ('clients', 'employees', 'invoices') THEN
    RAISE EXCEPTION 'Unsupported entity for migration: %', _entity;
  END IF;

  IF _entity = 'clients' AND _candidate->>'ndis_number' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.clients
     WHERE tenant_id = _tenant_id AND ndis_number = _candidate->>'ndis_number'
     LIMIT 1;
  ELSIF _entity = 'employees' AND _candidate->>'email' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.employees
     WHERE tenant_id = _tenant_id AND lower(email) = lower(_candidate->>'email')
     LIMIT 1;
  ELSIF _entity = 'invoices' AND _candidate->>'invoice_number' IS NOT NULL THEN
    SELECT id INTO _natural_match
      FROM public.invoices
     WHERE tenant_id = _tenant_id AND invoice_number = _candidate->>'invoice_number'
     LIMIT 1;
  END IF;

  IF _natural_match IS NOT NULL THEN
    RETURN QUERY SELECT _natural_match, 'natural'::text;
    RETURN;
  END IF;

  IF _candidate->>'external_id' IS NOT NULL THEN
    EXECUTE format(
      'SELECT id FROM public.%I WHERE tenant_id = $1 AND external_id = $2 LIMIT 1',
      _entity
    ) INTO _external_match
    USING _tenant_id, _candidate->>'external_id';
  END IF;

  IF _external_match IS NOT NULL THEN
    RETURN QUERY SELECT _external_match, 'external'::text;
  END IF;
END;
$$;

GRANT EXECUTE ON FUNCTION public.migration_find_duplicate(uuid, text, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.migration_resolve_client(
  _tenant_id uuid,
  _client_name text
)
RETURNS TABLE (client_id uuid, match_count int)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  WITH matches AS (
    SELECT id
      FROM public.clients
     WHERE tenant_id = _tenant_id
       AND lower(trim(name)) = lower(trim(_client_name))
       AND deleted_at IS NULL
  )
  SELECT
    (SELECT id FROM matches LIMIT 1),
    (SELECT count(*)::int FROM matches);
$$;

GRANT EXECUTE ON FUNCTION public.migration_resolve_client(uuid, text) TO authenticated;
