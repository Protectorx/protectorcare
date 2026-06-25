
-- Add missing columns to bank_accounts
ALTER TABLE public.bank_accounts
  ADD COLUMN IF NOT EXISTS connection_status text NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS last_synced_at timestamptz;

-- Add missing columns to bank_transactions
ALTER TABLE public.bank_transactions
  ADD COLUMN IF NOT EXISTS direction text NOT NULL DEFAULT 'credit',
  ADD COLUMN IF NOT EXISTS external_id text;

-- Create unique index on external_id for dedup
CREATE UNIQUE INDEX IF NOT EXISTS idx_bank_transactions_external_id
  ON public.bank_transactions (bank_account_id, external_id)
  WHERE external_id IS NOT NULL;

-- Create reconciliations table
CREATE TABLE public.reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id),
  bank_transaction_id uuid NOT NULL REFERENCES public.bank_transactions(id),
  linked_invoice_id uuid REFERENCES public.invoices(id),
  linked_payment_id uuid REFERENCES public.payments(id),
  match_confidence_score integer NOT NULL DEFAULT 0 CHECK (match_confidence_score BETWEEN 0 AND 100),
  matched_by text NOT NULL DEFAULT 'system' CHECK (matched_by IN ('system', 'user')),
  match_rule text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid
);

-- Enable RLS
ALTER TABLE public.reconciliations ENABLE ROW LEVEL SECURITY;

-- RLS policies for reconciliations
CREATE POLICY "Tenant users can view reconciliations"
  ON public.reconciliations FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant users can create reconciliations"
  ON public.reconciliations FOR INSERT TO authenticated
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant users can update reconciliations"
  ON public.reconciliations FOR UPDATE TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Enable realtime for reconciliations
ALTER PUBLICATION supabase_realtime ADD TABLE public.reconciliations;
