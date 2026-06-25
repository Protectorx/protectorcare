
CREATE OR REPLACE FUNCTION public.global_search(
  _tenant_id uuid,
  _query text,
  _limit int DEFAULT 20
)
RETURNS TABLE(entity_type text, entity_id uuid, title text, subtitle text, route text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public'
AS $$
  SELECT 'Partner'::text, id, name, email, '/contacts'::text
  FROM partners WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND name ILIKE '%' || _query || '%'
  UNION ALL
  SELECT 'Product'::text, id, name, sku, '/inventory'::text
  FROM products WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND name ILIKE '%' || _query || '%'
  UNION ALL
  SELECT 'Employee'::text, id, full_name, department, '/hr'::text
  FROM employees WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND full_name ILIKE '%' || _query || '%'
  UNION ALL
  SELECT 'Project'::text, id, name, status::text, '/projects'::text
  FROM projects WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND name ILIKE '%' || _query || '%'
  UNION ALL
  SELECT 'Deal'::text, id, title, stage::text, '/crm'::text
  FROM crm_deals WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND title ILIKE '%' || _query || '%'
  UNION ALL
  SELECT 'Contact'::text, id, name, company, '/contacts'::text
  FROM crm_contacts WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND name ILIKE '%' || _query || '%'
  UNION ALL
  SELECT 'Invoice'::text, id, invoice_number, status::text, '/finance'::text
  FROM invoices WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND invoice_number ILIKE '%' || _query || '%'
  UNION ALL
  SELECT 'Knowledge'::text, id, title, category, '/knowledge'::text
  FROM knowledge_articles WHERE tenant_id = _tenant_id AND deleted_at IS NULL AND title ILIKE '%' || _query || '%'
  LIMIT _limit;
$$;
