-- Fix departments RLS: use get_user_tenant_id function and add WITH CHECK
DROP POLICY IF EXISTS "tenant_isolation" ON public.departments;
CREATE POLICY "Tenant isolation" ON public.departments
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix leads RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.leads;
CREATE POLICY "Tenant isolation" ON public.leads
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix notes RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.notes;
CREATE POLICY "Tenant isolation" ON public.notes
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix role_permissions RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.role_permissions;
CREATE POLICY "Tenant isolation" ON public.role_permissions
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix email_logs RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.email_logs;
CREATE POLICY "Tenant isolation" ON public.email_logs
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix event_subscriptions RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.event_subscriptions;
CREATE POLICY "Tenant isolation" ON public.event_subscriptions
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix supplier_invoices RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.supplier_invoices;
CREATE POLICY "Tenant isolation" ON public.supplier_invoices
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix scheduled_jobs RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.scheduled_jobs;
CREATE POLICY "Tenant isolation" ON public.scheduled_jobs
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix saved_dashboards RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.saved_dashboards;
CREATE POLICY "Tenant isolation" ON public.saved_dashboards
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix report_definitions RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.report_definitions;
CREATE POLICY "Tenant isolation" ON public.report_definitions
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

-- Fix invoice_items RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.invoice_items;
CREATE POLICY "Tenant isolation" ON public.invoice_items
  FOR ALL TO authenticated
  USING (EXISTS (
    SELECT 1 FROM invoices i
    WHERE i.id = invoice_items.invoice_id
      AND i.tenant_id = get_user_tenant_id(auth.uid())
  ))
  WITH CHECK (EXISTS (
    SELECT 1 FROM invoices i
    WHERE i.id = invoice_items.invoice_id
      AND i.tenant_id = get_user_tenant_id(auth.uid())
  ));

-- Fix task_comments RLS
DROP POLICY IF EXISTS "tenant_isolation" ON public.task_comments;
CREATE POLICY "Tenant isolation" ON public.task_comments
  FOR ALL TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()))
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));