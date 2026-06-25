
-- =============================================
-- 1. FIX: user_roles RLS - prevent privilege escalation
-- =============================================
DROP POLICY IF EXISTS "Users can view own roles" ON public.user_roles;
DROP POLICY IF EXISTS "Admins can manage roles" ON public.user_roles;
DROP POLICY IF EXISTS "Users can read own roles" ON public.user_roles;
DROP POLICY IF EXISTS "Company admins can manage roles" ON public.user_roles;

CREATE POLICY "users_read_own_roles" ON public.user_roles
  FOR SELECT TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY "platform_admins_read_all_roles" ON public.user_roles
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'platform_admin'));

CREATE POLICY "company_admins_read_tenant_roles" ON public.user_roles
  FOR SELECT TO authenticated
  USING (public.has_role(auth.uid(), 'company_admin'));

CREATE POLICY "admins_insert_roles" ON public.user_roles
  FOR INSERT TO authenticated
  WITH CHECK (
    CASE
      WHEN role = 'platform_admin' THEN public.has_role(auth.uid(), 'platform_admin')
      ELSE public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin')
    END
  );

CREATE POLICY "admins_update_roles" ON public.user_roles
  FOR UPDATE TO authenticated
  USING (
    CASE
      WHEN role = 'platform_admin' THEN public.has_role(auth.uid(), 'platform_admin')
      ELSE public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin')
    END
  )
  WITH CHECK (
    CASE
      WHEN role = 'platform_admin' THEN public.has_role(auth.uid(), 'platform_admin')
      ELSE public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin')
    END
  );

CREATE POLICY "admins_delete_roles" ON public.user_roles
  FOR DELETE TO authenticated
  USING (
    CASE
      WHEN role = 'platform_admin' THEN public.has_role(auth.uid(), 'platform_admin')
      ELSE public.has_role(auth.uid(), 'company_admin') OR public.has_role(auth.uid(), 'platform_admin')
    END
  );

-- =============================================
-- 2. FIX: activities RLS scoped to authenticated
-- =============================================
DO $$
BEGIN
  DROP POLICY IF EXISTS "Tenant isolation for activities" ON public.activities;
  DROP POLICY IF EXISTS "activities_tenant_isolation" ON public.activities;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'activities' AND policyname = 'activities_tenant_read') THEN
    CREATE POLICY "activities_tenant_read" ON public.activities
      FOR SELECT TO authenticated
      USING (tenant_id = public.get_user_tenant_id(auth.uid()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'activities' AND policyname = 'activities_tenant_write') THEN
    CREATE POLICY "activities_tenant_write" ON public.activities
      FOR INSERT TO authenticated
      WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid()));
  END IF;
END $$;

-- =============================================
-- 3. PERF: Composite indexes
-- =============================================
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_status ON public.invoices(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_created ON public.invoices(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_crm_deals_tenant_stage ON public.crm_deals(tenant_id, stage);
CREATE INDEX IF NOT EXISTS idx_crm_deals_tenant_created ON public.crm_deals(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sales_orders_tenant_status ON public.sales_orders(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_sales_orders_tenant_created ON public.sales_orders(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tasks_tenant_status ON public.tasks(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_tasks_tenant_created ON public.tasks(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_products_tenant_created ON public.products(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_employees_tenant_active ON public.employees(tenant_id, is_active);
CREATE INDEX IF NOT EXISTS idx_projects_tenant_status ON public.projects(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_expenses_tenant_status ON public.expenses(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_tickets_tenant_status ON public.tickets(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_tickets_tenant_created ON public.tickets(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_created ON public.audit_logs(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON public.notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_notifications_user_created ON public.notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_tenant_status ON public.purchase_orders(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_partners_tenant_type ON public.partners(tenant_id, partner_type);
CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant_created ON public.stock_movements(tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_attendances_tenant_employee ON public.attendances(tenant_id, employee_id);
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON public.payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_blog_posts_tenant_published ON public.blog_posts(tenant_id, is_published);
CREATE INDEX IF NOT EXISTS idx_email_campaigns_tenant_status ON public.email_campaigns(tenant_id, status);
