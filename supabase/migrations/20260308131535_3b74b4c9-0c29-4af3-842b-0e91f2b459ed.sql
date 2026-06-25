-- =============================================
-- Phase 4: Workflow Automation Tables
-- =============================================

-- Trigger types enum
CREATE TYPE public.workflow_trigger AS ENUM (
  'deal_created',
  'deal_stage_changed',
  'invoice_created',
  'invoice_overdue',
  'task_completed',
  'task_created',
  'order_created',
  'employee_added'
);

-- Action types enum
CREATE TYPE public.workflow_action_type AS ENUM (
  'send_notification',
  'create_task',
  'update_field',
  'assign_user',
  'send_email'
);

-- Workflows table
CREATE TABLE public.workflows (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  description TEXT,
  trigger_type workflow_trigger NOT NULL,
  trigger_config JSONB NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES auth.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Workflow actions table
CREATE TABLE public.workflow_actions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  workflow_id UUID NOT NULL REFERENCES public.workflows(id) ON DELETE CASCADE,
  action_type workflow_action_type NOT NULL,
  action_config JSONB NOT NULL DEFAULT '{}',
  action_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Workflow execution logs
CREATE TABLE public.workflow_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  workflow_id UUID NOT NULL REFERENCES public.workflows(id) ON DELETE CASCADE,
  trigger_data JSONB,
  status TEXT NOT NULL DEFAULT 'success',
  error_message TEXT,
  executed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Enable RLS
ALTER TABLE public.workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.workflow_logs ENABLE ROW LEVEL SECURITY;

-- RLS policies
CREATE POLICY "Tenant isolation" ON public.workflows FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE POLICY "Tenant isolation via workflow" ON public.workflow_actions FOR ALL TO authenticated
  USING (workflow_id IN (SELECT id FROM public.workflows WHERE tenant_id = public.get_user_tenant_id(auth.uid())))
  WITH CHECK (workflow_id IN (SELECT id FROM public.workflows WHERE tenant_id = public.get_user_tenant_id(auth.uid())));

CREATE POLICY "Tenant isolation" ON public.workflow_logs FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Indexes
CREATE INDEX idx_workflows_tenant ON public.workflows(tenant_id);
CREATE INDEX idx_workflows_trigger ON public.workflows(tenant_id, trigger_type);
CREATE INDEX idx_workflow_actions_workflow ON public.workflow_actions(workflow_id);
CREATE INDEX idx_workflow_logs_tenant ON public.workflow_logs(tenant_id);
CREATE INDEX idx_workflow_logs_workflow ON public.workflow_logs(workflow_id);