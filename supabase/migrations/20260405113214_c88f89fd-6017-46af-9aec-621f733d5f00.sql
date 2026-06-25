
-- Add rejected and disputed to invoice_status enum
ALTER TYPE invoice_status ADD VALUE IF NOT EXISTS 'rejected';
ALTER TYPE invoice_status ADD VALUE IF NOT EXISTS 'disputed';

-- Add is_partial to payments
ALTER TABLE payments ADD COLUMN IF NOT EXISTS is_partial boolean DEFAULT false;

-- Create invoice_adjustments table
CREATE TABLE IF NOT EXISTS public.invoice_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  adjustment_type text NOT NULL DEFAULT 'credit_note',
  amount numeric NOT NULL,
  reason text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.invoice_adjustments ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for invoice_adjustments"
  ON public.invoice_adjustments
  FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Create notification_rules table
CREATE TABLE IF NOT EXISTS public.notification_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  event_type text NOT NULL,
  recipient_type text NOT NULL DEFAULT 'manager',
  channel text NOT NULL DEFAULT 'in_app',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.notification_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for notification_rules"
  ON public.notification_rules
  FOR ALL
  TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Create notification_preferences table for per-user preferences
CREATE TABLE IF NOT EXISTS public.notification_preferences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  event_type text NOT NULL,
  channel text NOT NULL DEFAULT 'in_app',
  is_enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(user_id, event_type, channel)
);

ALTER TABLE public.notification_preferences ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users manage own notification preferences"
  ON public.notification_preferences
  FOR ALL
  TO authenticated
  USING (user_id = auth.uid())
  WITH CHECK (user_id = auth.uid());
