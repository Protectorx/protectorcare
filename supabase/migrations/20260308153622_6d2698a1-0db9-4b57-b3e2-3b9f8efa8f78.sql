
-- Dashboard aggregate function (replaces 7 client-side queries with 1 server-side call)
CREATE OR REPLACE FUNCTION public.dashboard_stats(_tenant_id uuid)
RETURNS json
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  result json;
BEGIN
  SELECT json_build_object(
    'pipeline_value', COALESCE((SELECT SUM(value) FROM crm_deals WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND stage IN ('new','qualified','proposal','negotiation','won')), 0),
    'revenue', COALESCE((SELECT SUM(total) FROM invoices WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND status = 'paid'), 0),
    'order_count', (SELECT COUNT(*) FROM sales_orders WHERE tenant_id = _tenant_id AND deleted_at IS NULL),
    'inventory_value', COALESCE((SELECT SUM(price * stock_qty) FROM products WHERE tenant_id = _tenant_id AND deleted_at IS NULL), 0),
    'project_count', (SELECT COUNT(*) FROM projects WHERE tenant_id = _tenant_id AND deleted_at IS NULL),
    'active_projects', (SELECT COUNT(*) FROM projects WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND status = 'active'),
    'task_count', (SELECT COUNT(*) FROM tasks WHERE tenant_id = _tenant_id),
    'completed_tasks', (SELECT COUNT(*) FROM tasks WHERE tenant_id = _tenant_id AND status = 'done'),
    'employee_count', (SELECT COUNT(*) FROM employees WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND is_active = true),
    'invoice_count', (SELECT COUNT(*) FROM invoices WHERE tenant_id = _tenant_id AND deleted_at IS NULL),
    'overdue_invoices', (SELECT COUNT(*) FROM invoices WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND status = 'overdue'),
    'pipeline_by_stage', COALESCE((SELECT json_object_agg(stage, stage_total) FROM (SELECT stage::text, SUM(value) as stage_total FROM crm_deals WHERE tenant_id = _tenant_id AND deleted_at IS NULL GROUP BY stage) s), '{}'),
    'tasks_by_priority', COALESCE((SELECT json_object_agg(priority, cnt) FROM (SELECT priority::text, COUNT(*) as cnt FROM tasks WHERE tenant_id = _tenant_id GROUP BY priority) t), '{}'),
    'invoices_by_status', COALESCE((SELECT json_object_agg(status, total_amt) FROM (SELECT status::text, SUM(total) as total_amt FROM invoices WHERE tenant_id = _tenant_id AND deleted_at IS NULL GROUP BY status) i), '{}'),
    'categories_by_value', COALESCE((SELECT json_object_agg(cat, val) FROM (SELECT COALESCE(category, 'Uncategorized') as cat, SUM(price * stock_qty) as val FROM products WHERE tenant_id = _tenant_id AND deleted_at IS NULL GROUP BY category ORDER BY SUM(price * stock_qty) DESC LIMIT 5) c), '{}')
  ) INTO result;
  RETURN result;
END;
$$;
