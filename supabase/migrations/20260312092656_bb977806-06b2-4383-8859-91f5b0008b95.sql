
-- =====================================================
-- Performance Indexes for Enterprise Scale
-- =====================================================

-- Core tenant isolation indexes (composite for common query patterns)
CREATE INDEX IF NOT EXISTS idx_partners_tenant_deleted ON public.partners(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_products_tenant_deleted ON public.products(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_employees_tenant_deleted ON public.employees(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_crm_deals_tenant_deleted ON public.crm_deals(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_crm_contacts_tenant_deleted ON public.crm_contacts(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_invoices_tenant_deleted ON public.invoices(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_sales_orders_tenant_deleted ON public.sales_orders(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_tenant_deleted ON public.purchase_orders(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_projects_tenant_deleted ON public.projects(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_leads_tenant_deleted ON public.leads(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_knowledge_articles_tenant_deleted ON public.knowledge_articles(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_blog_posts_tenant_deleted ON public.blog_posts(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_courses_tenant_deleted ON public.courses(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_events_tenant_deleted ON public.events(tenant_id, deleted_at);
CREATE INDEX IF NOT EXISTS idx_email_campaigns_tenant_deleted ON public.email_campaigns(tenant_id, deleted_at);

-- Tenant-only indexes for tables without soft-delete
CREATE INDEX IF NOT EXISTS idx_tasks_tenant ON public.tasks(tenant_id);
CREATE INDEX IF NOT EXISTS idx_activities_tenant ON public.activities(tenant_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant ON public.audit_logs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_notifications_tenant ON public.notifications(tenant_id);
CREATE INDEX IF NOT EXISTS idx_leave_requests_tenant ON public.leave_requests(tenant_id);
CREATE INDEX IF NOT EXISTS idx_attendances_tenant ON public.attendances(tenant_id);
CREATE INDEX IF NOT EXISTS idx_expenses_tenant ON public.expenses(tenant_id);
CREATE INDEX IF NOT EXISTS idx_payslips_tenant ON public.payslips(tenant_id);
CREATE INDEX IF NOT EXISTS idx_departments_tenant ON public.departments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_notes_tenant ON public.notes(tenant_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_tenant ON public.stock_movements(tenant_id);
CREATE INDEX IF NOT EXISTS idx_bookings_tenant ON public.bookings(tenant_id);
CREATE INDEX IF NOT EXISTS idx_equipment_tenant ON public.equipment(tenant_id);
CREATE INDEX IF NOT EXISTS idx_automation_rules_tenant ON public.automation_rules(tenant_id);
CREATE INDEX IF NOT EXISTS idx_channels_tenant ON public.channels(tenant_id);
CREATE INDEX IF NOT EXISTS idx_channel_messages_tenant ON public.channel_messages(tenant_id);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_tenant ON public.chat_sessions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_file_attachments_tenant ON public.file_attachments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_appraisals_tenant ON public.appraisals(tenant_id);
CREATE INDEX IF NOT EXISTS idx_referrals_tenant ON public.referrals(tenant_id);
CREATE INDEX IF NOT EXISTS idx_repair_orders_tenant ON public.repair_orders(tenant_id);
CREATE INDEX IF NOT EXISTS idx_supplier_invoices_tenant ON public.supplier_invoices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_tenant ON public.scheduled_jobs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_saved_dashboards_tenant ON public.saved_dashboards(tenant_id);
CREATE INDEX IF NOT EXISTS idx_report_definitions_tenant ON public.report_definitions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_email_logs_tenant ON public.email_logs(tenant_id);
CREATE INDEX IF NOT EXISTS idx_event_subscriptions_tenant ON public.event_subscriptions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_role_permissions_tenant ON public.role_permissions(tenant_id);
CREATE INDEX IF NOT EXISTS idx_task_comments_tenant ON public.task_comments(tenant_id);
CREATE INDEX IF NOT EXISTS idx_warehouses_tenant ON public.warehouses(tenant_id);
CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON public.api_keys(tenant_id);

-- Status/stage indexes for filtered queries
CREATE INDEX IF NOT EXISTS idx_crm_deals_stage ON public.crm_deals(stage);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON public.invoices(status);
CREATE INDEX IF NOT EXISTS idx_sales_orders_status ON public.sales_orders(status);
CREATE INDEX IF NOT EXISTS idx_purchase_orders_status ON public.purchase_orders(status);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON public.tasks(status);
CREATE INDEX IF NOT EXISTS idx_leads_status ON public.leads(status);
CREATE INDEX IF NOT EXISTS idx_expenses_status ON public.expenses(status);
CREATE INDEX IF NOT EXISTS idx_leave_requests_status ON public.leave_requests(status);
CREATE INDEX IF NOT EXISTS idx_tickets_status ON public.tickets(status);
CREATE INDEX IF NOT EXISTS idx_approval_requests_status ON public.approval_requests(status);
CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_status ON public.scheduled_jobs(status);

-- Foreign key indexes for JOIN performance
CREATE INDEX IF NOT EXISTS idx_tasks_project ON public.tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_order_items_order ON public.sales_order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON public.invoice_items(invoice_id);
CREATE INDEX IF NOT EXISTS idx_purchase_items_order ON public.purchase_order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_stock_movements_product ON public.stock_movements(product_id);
CREATE INDEX IF NOT EXISTS idx_bom_items_bom ON public.bom_items(bom_id);
CREATE INDEX IF NOT EXISTS idx_attendances_employee ON public.attendances(employee_id);
CREATE INDEX IF NOT EXISTS idx_leave_requests_employee ON public.leave_requests(employee_id);
CREATE INDEX IF NOT EXISTS idx_expenses_employee ON public.expenses(employee_id);
CREATE INDEX IF NOT EXISTS idx_payslips_employee ON public.payslips(employee_id);
CREATE INDEX IF NOT EXISTS idx_appraisals_employee ON public.appraisals(employee_id);
CREATE INDEX IF NOT EXISTS idx_tickets_partner ON public.tickets(partner_id);
CREATE INDEX IF NOT EXISTS idx_campaign_contacts_campaign ON public.campaign_contacts(campaign_id);
CREATE INDEX IF NOT EXISTS idx_enrollments_course ON public.enrollments(course_id);
CREATE INDEX IF NOT EXISTS idx_event_registrations_event ON public.event_registrations(event_id);
CREATE INDEX IF NOT EXISTS idx_task_comments_task ON public.task_comments(task_id);
CREATE INDEX IF NOT EXISTS idx_forum_replies_topic ON public.forum_replies(topic_id);
CREATE INDEX IF NOT EXISTS idx_channel_messages_channel ON public.channel_messages(channel_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON public.chat_messages(session_id);
CREATE INDEX IF NOT EXISTS idx_applicants_job ON public.applicants(job_position_id);
CREATE INDEX IF NOT EXISTS idx_field_tasks_project ON public.field_tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_manufacturing_orders_bom ON public.manufacturing_orders(bom_id);

-- Timestamp indexes for ordered/filtered queries
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_created ON public.notifications(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activities_created ON public.activities(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_created ON public.stock_movements(created_at DESC);

-- Composite indexes for common filtered+ordered queries
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON public.notifications(user_id, is_read);
CREATE INDEX IF NOT EXISTS idx_notes_entity ON public.notes(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_file_attachments_entity ON public.file_attachments(entity_type, entity_id);
CREATE INDEX IF NOT EXISTS idx_activities_entity ON public.activities(entity_type, entity_id);

-- User profile lookup
CREATE INDEX IF NOT EXISTS idx_profiles_tenant ON public.profiles(tenant_id);
