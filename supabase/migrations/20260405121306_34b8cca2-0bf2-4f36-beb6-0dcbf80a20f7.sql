
-- Basiq connections table for bank feed integration
CREATE TABLE public.basiq_connections (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  basiq_user_id TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  institution_name TEXT,
  institution_logo TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  last_synced_at TIMESTAMPTZ,
  sync_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(tenant_id, connection_id)
);

ALTER TABLE public.basiq_connections ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for basiq_connections"
  ON public.basiq_connections
  FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Super batches table for clearing house integration
CREATE TABLE public.super_batches (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  payroll_run_id UUID REFERENCES public.payroll_runs(id),
  provider TEXT NOT NULL DEFAULT 'beam',
  provider_reference_id TEXT,
  total_amount NUMERIC NOT NULL DEFAULT 0,
  employee_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'draft',
  submitted_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  error_message TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.super_batches ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for super_batches"
  ON public.super_batches
  FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Add basiq_connection_id to bank_accounts for linked feeds
ALTER TABLE public.bank_accounts
  ADD COLUMN IF NOT EXISTS basiq_connection_id UUID REFERENCES public.basiq_connections(id);

-- Add batch_id to super_records
ALTER TABLE public.super_records
  ADD COLUMN IF NOT EXISTS batch_id UUID REFERENCES public.super_batches(id),
  ADD COLUMN IF NOT EXISTS provider_status TEXT DEFAULT 'pending',
  ADD COLUMN IF NOT EXISTS provider_reference TEXT;

-- Bank sync logs for audit trail
CREATE TABLE public.bank_sync_logs (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  basiq_connection_id UUID REFERENCES public.basiq_connections(id),
  bank_account_id UUID REFERENCES public.bank_accounts(id),
  sync_type TEXT NOT NULL DEFAULT 'auto',
  transactions_imported INTEGER NOT NULL DEFAULT 0,
  transactions_duplicated INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'success',
  error_message TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

ALTER TABLE public.bank_sync_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for bank_sync_logs"
  ON public.bank_sync_logs
  FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
