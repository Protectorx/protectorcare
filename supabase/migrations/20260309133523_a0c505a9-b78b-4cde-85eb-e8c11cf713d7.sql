
-- 1. departments (org hierarchy)
CREATE TABLE public.departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  parent_id uuid REFERENCES public.departments(id),
  manager_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.departments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.departments FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- Add department_id to employees
ALTER TABLE public.employees ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES public.departments(id);

-- 2. leads (CRM leads separate from deals)
CREATE TABLE public.leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text,
  phone text,
  company text,
  source text,
  status text NOT NULL DEFAULT 'new',
  assigned_to uuid,
  partner_id uuid REFERENCES public.partners(id),
  converted_deal_id uuid REFERENCES public.crm_deals(id),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.leads FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- 3. notes (universal)
CREATE TABLE public.notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  entity_type text NOT NULL,
  entity_id uuid NOT NULL,
  body text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.notes FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- 4. permissions
CREATE TABLE public.permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  module text NOT NULL,
  action text NOT NULL,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(module, action)
);

-- 5. role_permissions
CREATE TABLE public.role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  role public.app_role NOT NULL,
  permission_id uuid NOT NULL REFERENCES public.permissions(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(tenant_id, role, permission_id)
);
ALTER TABLE public.role_permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.role_permissions FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- 6. invoice_items
CREATE TABLE public.invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  product_id uuid REFERENCES public.products(id),
  description text,
  quantity numeric NOT NULL DEFAULT 1,
  unit_price numeric NOT NULL DEFAULT 0,
  total numeric NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.invoice_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.invoice_items FOR ALL USING (
  EXISTS (SELECT 1 FROM public.invoices i WHERE i.id = invoice_items.invoice_id AND i.tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()))
);

-- 7. supplier_invoices
CREATE TABLE public.supplier_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  partner_id uuid REFERENCES public.partners(id),
  purchase_order_id uuid REFERENCES public.purchase_orders(id),
  invoice_number text,
  subtotal numeric NOT NULL DEFAULT 0,
  tax_amount numeric NOT NULL DEFAULT 0,
  total numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'draft',
  due_date date,
  notes text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
ALTER TABLE public.supplier_invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.supplier_invoices FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- 8. task_comments
CREATE TABLE public.task_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  task_id uuid NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  body text NOT NULL,
  author_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.task_comments ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.task_comments FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- 9. scheduled_jobs
CREATE TABLE public.scheduled_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  job_type text NOT NULL,
  payload jsonb DEFAULT '{}',
  status text NOT NULL DEFAULT 'pending',
  scheduled_at timestamptz NOT NULL DEFAULT now(),
  executed_at timestamptz,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.scheduled_jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.scheduled_jobs FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- 10. saved_dashboards
CREATE TABLE public.saved_dashboards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  config jsonb NOT NULL DEFAULT '{}',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.saved_dashboards ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.saved_dashboards FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- 11. report_definitions
CREATE TABLE public.report_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  name text NOT NULL,
  description text,
  query_config jsonb NOT NULL DEFAULT '{}',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.report_definitions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.report_definitions FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- 12. email_logs
CREATE TABLE public.email_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  campaign_id uuid REFERENCES public.email_campaigns(id),
  to_email text NOT NULL,
  subject text,
  status text NOT NULL DEFAULT 'queued',
  sent_at timestamptz,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.email_logs FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- 13. event_subscriptions (event bus)
CREATE TABLE public.event_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  event_name text NOT NULL,
  handler_type text NOT NULL DEFAULT 'webhook',
  handler_config jsonb NOT NULL DEFAULT '{}',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.event_subscriptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON public.event_subscriptions FOR ALL USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

-- Seed default permissions for all modules
INSERT INTO public.permissions (module, action, description) VALUES
  ('crm', 'view', 'View CRM module'),
  ('crm', 'create', 'Create CRM records'),
  ('crm', 'edit', 'Edit CRM records'),
  ('crm', 'delete', 'Delete CRM records'),
  ('sales', 'view', 'View Sales'),
  ('sales', 'create', 'Create sales orders'),
  ('sales', 'edit', 'Edit sales orders'),
  ('sales', 'delete', 'Delete sales orders'),
  ('finance', 'view', 'View Finance'),
  ('finance', 'create', 'Create invoices'),
  ('finance', 'edit', 'Edit invoices'),
  ('finance', 'delete', 'Delete invoices'),
  ('inventory', 'view', 'View Inventory'),
  ('inventory', 'create', 'Create products'),
  ('inventory', 'edit', 'Edit products'),
  ('inventory', 'delete', 'Delete products'),
  ('hr', 'view', 'View HR'),
  ('hr', 'create', 'Create employees'),
  ('hr', 'edit', 'Edit employees'),
  ('hr', 'delete', 'Delete employees'),
  ('projects', 'view', 'View Projects'),
  ('projects', 'create', 'Create projects/tasks'),
  ('projects', 'edit', 'Edit projects/tasks'),
  ('projects', 'delete', 'Delete projects/tasks'),
  ('purchase', 'view', 'View Purchases'),
  ('purchase', 'create', 'Create purchase orders'),
  ('purchase', 'edit', 'Edit purchase orders'),
  ('purchase', 'delete', 'Delete purchase orders'),
  ('marketing', 'view', 'View Marketing'),
  ('marketing', 'create', 'Create campaigns'),
  ('marketing', 'edit', 'Edit campaigns'),
  ('marketing', 'delete', 'Delete campaigns'),
  ('documents', 'view', 'View Documents'),
  ('documents', 'create', 'Upload documents'),
  ('documents', 'edit', 'Edit documents'),
  ('documents', 'delete', 'Delete documents'),
  ('admin', 'view', 'View Admin'),
  ('admin', 'create', 'Create admin records'),
  ('admin', 'edit', 'Edit admin settings'),
  ('admin', 'delete', 'Delete admin records');
