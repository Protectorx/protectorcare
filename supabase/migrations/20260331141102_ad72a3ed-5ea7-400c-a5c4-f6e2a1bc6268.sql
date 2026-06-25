
-- Bank accounts table
CREATE TABLE public.bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  account_name text NOT NULL,
  account_number text NOT NULL DEFAULT '',
  bsb text,
  currency text NOT NULL DEFAULT 'AUD',
  balance numeric NOT NULL DEFAULT 0,
  provider text NOT NULL DEFAULT 'manual',
  provider_account_id text,
  is_active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.bank_accounts ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for bank_accounts"
  ON public.bank_accounts FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Bank transactions table
CREATE TABLE public.bank_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  bank_account_id uuid NOT NULL REFERENCES public.bank_accounts(id) ON DELETE CASCADE,
  transaction_date date NOT NULL,
  description text NOT NULL DEFAULT '',
  amount numeric NOT NULL DEFAULT 0,
  reference text,
  status text NOT NULL DEFAULT 'unmatched',
  matched_invoice_id uuid REFERENCES public.invoices(id),
  matched_payment_id uuid REFERENCES public.payments(id),
  reconciled_at timestamptz,
  reconciled_by uuid,
  import_batch_id text,
  raw_data jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.bank_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for bank_transactions"
  ON public.bank_transactions FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Bank import logs table
CREATE TABLE public.bank_import_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  bank_account_id uuid NOT NULL REFERENCES public.bank_accounts(id) ON DELETE CASCADE,
  file_name text NOT NULL,
  row_count integer NOT NULL DEFAULT 0,
  imported_at timestamptz NOT NULL DEFAULT now(),
  imported_by uuid
);

ALTER TABLE public.bank_import_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for bank_import_logs"
  ON public.bank_import_logs FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Index for fast lookups
CREATE INDEX idx_bank_transactions_status ON public.bank_transactions(tenant_id, status);
CREATE INDEX idx_bank_transactions_account ON public.bank_transactions(bank_account_id, transaction_date);
