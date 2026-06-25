
-- Communications log table
CREATE TABLE public.communications (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  tenant_id UUID NOT NULL REFERENCES public.tenants(id),
  direction TEXT NOT NULL DEFAULT 'outbound' CHECK (direction IN ('inbound', 'outbound', 'system')),
  channel TEXT NOT NULL DEFAULT 'email' CHECK (channel IN ('email', 'sms', 'notification', 'whatsapp')),
  entity_type TEXT,
  entity_id UUID,
  from_address TEXT,
  to_address TEXT NOT NULL,
  subject TEXT,
  body_preview TEXT,
  template_name TEXT,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'received', 'read')),
  triggered_by TEXT NOT NULL DEFAULT 'manual' CHECK (triggered_by IN ('manual', 'workflow', 'agent', 'automation', 'system')),
  triggered_by_id TEXT,
  message_id TEXT,
  metadata JSONB DEFAULT '{}'::jsonb,
  sent_at TIMESTAMPTZ,
  read_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID
);

-- Indexes
CREATE INDEX idx_communications_tenant ON public.communications(tenant_id);
CREATE INDEX idx_communications_entity ON public.communications(entity_type, entity_id);
CREATE INDEX idx_communications_to ON public.communications(to_address);
CREATE INDEX idx_communications_status ON public.communications(status);
CREATE INDEX idx_communications_created ON public.communications(created_at DESC);

-- Enable RLS
ALTER TABLE public.communications ENABLE ROW LEVEL SECURITY;

-- Policies
CREATE POLICY "Users can view their tenant communications"
  ON public.communications FOR SELECT TO authenticated
  USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

CREATE POLICY "Users can create communications in their tenant"
  ON public.communications FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

CREATE POLICY "Users can update their tenant communications"
  ON public.communications FOR UPDATE TO authenticated
  USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- Enable realtime
ALTER PUBLICATION supabase_realtime ADD TABLE public.communications;
