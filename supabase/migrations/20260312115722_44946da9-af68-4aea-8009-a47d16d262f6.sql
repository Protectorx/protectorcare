
-- =============================================
-- ENTERPRISE UPGRADE: New tables for SMS, VoIP, Currencies, Direct Messages
-- =============================================

-- 1. SMS Logs
CREATE TABLE public.sms_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  phone_number TEXT NOT NULL,
  message TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'outbound',
  status TEXT NOT NULL DEFAULT 'queued',
  error_message TEXT,
  provider_sid TEXT,
  triggered_by TEXT,
  created_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.sms_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for sms_logs" ON public.sms_logs
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE INDEX idx_sms_logs_tenant_id ON public.sms_logs(tenant_id);
CREATE INDEX idx_sms_logs_created_at ON public.sms_logs(created_at DESC);

-- 2. Call Logs
CREATE TABLE public.call_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  caller_id UUID,
  receiver_id UUID,
  contact_id UUID REFERENCES public.partners(id),
  deal_id UUID REFERENCES public.crm_deals(id),
  direction TEXT NOT NULL DEFAULT 'outbound',
  phone_number TEXT,
  call_duration INTEGER DEFAULT 0,
  call_status TEXT NOT NULL DEFAULT 'initiated',
  notes TEXT,
  recording_url TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.call_logs ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for call_logs" ON public.call_logs
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE INDEX idx_call_logs_tenant_id ON public.call_logs(tenant_id);
CREATE INDEX idx_call_logs_contact_id ON public.call_logs(contact_id);
CREATE INDEX idx_call_logs_deal_id ON public.call_logs(deal_id);
CREATE INDEX idx_call_logs_created_at ON public.call_logs(created_at DESC);

-- 3. Currencies
CREATE TABLE public.currencies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL DEFAULT '$',
  exchange_rate NUMERIC NOT NULL DEFAULT 1.0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Seed common currencies (no RLS needed - reference table)
INSERT INTO public.currencies (code, name, symbol, exchange_rate) VALUES
  ('USD', 'US Dollar', '$', 1.0),
  ('EUR', 'Euro', '€', 0.92),
  ('GBP', 'British Pound', '£', 0.79),
  ('JPY', 'Japanese Yen', '¥', 149.50),
  ('CAD', 'Canadian Dollar', 'C$', 1.36),
  ('AUD', 'Australian Dollar', 'A$', 1.53),
  ('CHF', 'Swiss Franc', 'CHF', 0.88),
  ('CNY', 'Chinese Yuan', '¥', 7.24),
  ('INR', 'Indian Rupee', '₹', 83.12),
  ('BRL', 'Brazilian Real', 'R$', 4.97),
  ('MXN', 'Mexican Peso', '$', 17.15),
  ('SGD', 'Singapore Dollar', 'S$', 1.34),
  ('AED', 'UAE Dirham', 'د.إ', 3.67),
  ('SAR', 'Saudi Riyal', '﷼', 3.75),
  ('ZAR', 'South African Rand', 'R', 18.50);

-- 4. Direct Messages table for private messaging
CREATE TABLE public.direct_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  sender_id UUID NOT NULL,
  recipient_id UUID NOT NULL,
  body TEXT NOT NULL,
  is_read BOOLEAN NOT NULL DEFAULT false,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.direct_messages ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Users can see own DMs" ON public.direct_messages
  FOR SELECT TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND (sender_id = auth.uid() OR recipient_id = auth.uid())
  );

CREATE POLICY "Users can send DMs in tenant" ON public.direct_messages
  FOR INSERT TO authenticated
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND sender_id = auth.uid()
  );

CREATE POLICY "Users can mark own DMs as read" ON public.direct_messages
  FOR UPDATE TO authenticated
  USING (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND recipient_id = auth.uid()
  )
  WITH CHECK (
    tenant_id = public.get_user_tenant_id(auth.uid())
    AND recipient_id = auth.uid()
  );

CREATE INDEX idx_direct_messages_tenant_id ON public.direct_messages(tenant_id);
CREATE INDEX idx_direct_messages_sender ON public.direct_messages(sender_id, created_at DESC);
CREATE INDEX idx_direct_messages_recipient ON public.direct_messages(recipient_id, created_at DESC);
CREATE INDEX idx_direct_messages_conversation ON public.direct_messages(tenant_id, sender_id, recipient_id);

-- 5. Add currency_code to tenants (for tenant base currency)
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS currency_code TEXT DEFAULT 'USD';
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS locale TEXT DEFAULT 'en';
ALTER TABLE public.tenants ADD COLUMN IF NOT EXISTS timezone TEXT DEFAULT 'UTC';

-- 6. Add channel_members table for membership tracking
CREATE TABLE public.channel_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  user_id UUID NOT NULL,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member',
  joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(channel_id, user_id)
);

ALTER TABLE public.channel_members ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant isolation for channel_members" ON public.channel_members
  FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE INDEX idx_channel_members_channel ON public.channel_members(channel_id);
CREATE INDEX idx_channel_members_user ON public.channel_members(user_id);

-- 7. Enable realtime for direct_messages and channel_messages
ALTER PUBLICATION supabase_realtime ADD TABLE public.direct_messages;
