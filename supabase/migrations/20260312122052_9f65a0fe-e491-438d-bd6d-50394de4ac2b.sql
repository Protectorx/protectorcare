
-- Module tier configuration table
CREATE TABLE IF NOT EXISTS public.module_tier_config (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tier text NOT NULL,
  module_id text NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tier, module_id)
);

-- No RLS needed - this is a reference/config table readable by all authenticated users
ALTER TABLE public.module_tier_config ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Anyone can read module tier config"
  ON public.module_tier_config FOR SELECT
  TO authenticated
  USING (true);

-- Add plan column to tenants if not exists
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='tenants' AND column_name='plan') THEN
    ALTER TABLE public.tenants ADD COLUMN plan text NOT NULL DEFAULT 'free';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='tenants' AND column_name='max_modules') THEN
    ALTER TABLE public.tenants ADD COLUMN max_modules integer NOT NULL DEFAULT 3;
  END IF;
END$$;

-- Seed tier data
-- FREE TIER modules (max 3 active + platform essentials)
INSERT INTO public.module_tier_config (tier, module_id, is_default) VALUES
  ('free', 'dashboard', true),
  ('free', 'crm', true),
  ('free', 'contacts', true),
  ('free', 'discuss', true),
  ('free', 'settings', true),
  ('free', 'app-store', true),
  ('free', 'admin', true)
ON CONFLICT (tier, module_id) DO NOTHING;

-- PROFESSIONAL TIER modules
INSERT INTO public.module_tier_config (tier, module_id, is_default) VALUES
  ('professional', 'dashboard', true),
  ('professional', 'crm', true),
  ('professional', 'contacts', true),
  ('professional', 'sales', true),
  ('professional', 'finance', true),
  ('professional', 'hr', true),
  ('professional', 'inventory', true),
  ('professional', 'projects', true),
  ('professional', 'helpdesk', true),
  ('professional', 'voip', true),
  ('professional', 'discuss', true),
  ('professional', 'reporting', true),
  ('professional', 'workflows', true),
  ('professional', 'settings', true),
  ('professional', 'app-store', true),
  ('professional', 'admin', true),
  ('professional', 'api-keys', true),
  ('professional', 'webhooks', true),
  ('professional', 'monitoring', true)
ON CONFLICT (tier, module_id) DO NOTHING;

-- ENTERPRISE TIER - everything + add-ons
INSERT INTO public.module_tier_config (tier, module_id, is_default) VALUES
  ('enterprise', 'dashboard', true),
  ('enterprise', 'crm', true),
  ('enterprise', 'contacts', true),
  ('enterprise', 'sales', true),
  ('enterprise', 'finance', true),
  ('enterprise', 'hr', true),
  ('enterprise', 'inventory', true),
  ('enterprise', 'projects', true),
  ('enterprise', 'helpdesk', true),
  ('enterprise', 'voip', true),
  ('enterprise', 'discuss', true),
  ('enterprise', 'reporting', true),
  ('enterprise', 'workflows', true),
  ('enterprise', 'settings', true),
  ('enterprise', 'app-store', true),
  ('enterprise', 'admin', true),
  ('enterprise', 'api-keys', true),
  ('enterprise', 'webhooks', true),
  ('enterprise', 'monitoring', true),
  ('enterprise', 'enterprise', true),
  ('enterprise', 'subscriptions', false),
  ('enterprise', 'rental', false),
  ('enterprise', 'purchase', false),
  ('enterprise', 'manufacturing', false),
  ('enterprise', 'marketing-automation', false),
  ('enterprise', 'email-marketing', false),
  ('enterprise', 'sms-marketing', false),
  ('enterprise', 'social-marketing', false),
  ('enterprise', 'events', false),
  ('enterprise', 'elearning', false),
  ('enterprise', 'fleet', false),
  ('enterprise', 'field-service', false),
  ('enterprise', 'ai', false),
  ('enterprise', 'esg', false),
  ('enterprise', 'ecommerce', false),
  ('enterprise', 'plm', false),
  ('enterprise', 'quality', false),
  ('enterprise', 'planning', false),
  ('enterprise', 'payroll', false),
  ('enterprise', 'appraisals', false),
  ('enterprise', 'iot', false),
  ('enterprise', 'studio', false),
  ('enterprise', 'sign', false),
  ('enterprise', 'spreadsheet', false),
  ('enterprise', 'live-chat', false),
  ('enterprise', 'approvals', false)
ON CONFLICT (tier, module_id) DO NOTHING;
