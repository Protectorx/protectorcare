-- New tables for enterprise upgrade (skip existing)
CREATE TABLE IF NOT EXISTS public.mentions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  mentioned_user_id uuid NOT NULL,
  mentioned_by uuid NOT NULL,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  context text,
  is_read boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_mentions_tenant ON public.mentions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_mentions_user ON public.mentions(mentioned_user_id);
CREATE INDEX IF NOT EXISTS idx_mentions_entity ON public.mentions(entity_type, entity_id);
ALTER TABLE public.mentions ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY "Tenant isolation for mentions" ON public.mentions FOR ALL TO authenticated
    USING (tenant_id = public.get_user_tenant_id(auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.user_presence (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE,
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'offline',
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_presence_tenant ON public.user_presence(tenant_id);
CREATE INDEX IF NOT EXISTS idx_presence_user ON public.user_presence(user_id);
ALTER TABLE public.user_presence ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY "Tenant isolation for presence" ON public.user_presence FOR ALL TO authenticated
    USING (tenant_id = public.get_user_tenant_id(auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.user_presence;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$ BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.mentions;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.ip_allowlists (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  ip_address text NOT NULL,
  description text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ip_allowlist_tenant ON public.ip_allowlists(tenant_id);
ALTER TABLE public.ip_allowlists ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY "Tenant isolation for ip_allowlists" ON public.ip_allowlists FOR ALL TO authenticated
    USING (tenant_id = public.get_user_tenant_id(auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.app_installations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  app_id text NOT NULL,
  installed_by uuid,
  config jsonb DEFAULT '{}',
  is_active boolean NOT NULL DEFAULT true,
  installed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id, app_id)
);
CREATE INDEX IF NOT EXISTS idx_app_installations_tenant ON public.app_installations(tenant_id);
ALTER TABLE public.app_installations ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY "Tenant isolation for app_installations" ON public.app_installations FOR ALL TO authenticated
    USING (tenant_id = public.get_user_tenant_id(auth.uid()));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.ai_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  title text NOT NULL DEFAULT 'New Conversation',
  messages jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_tenant ON public.ai_conversations(tenant_id);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_user ON public.ai_conversations(user_id);
ALTER TABLE public.ai_conversations ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY "Users see own AI conversations" ON public.ai_conversations FOR ALL TO authenticated
    USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND user_id = auth.uid());
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;