-- Fix global_search 400 (QA #3): "column reference \"title\" is ambiguous".
--
-- Migration 20260427092724 rewrote global_search as LANGUAGE plpgsql to add the
-- tenant guard. In plpgsql the RETURNS TABLE output columns (entity_type,
-- entity_id, title, subtitle, route) are in-scope variables, so the bare `title`
-- selected from crm_deals and knowledge_articles became ambiguous between the
-- OUT variable and the table column. PL/pgSQL's default variable_conflict is
-- "error", so the function raised 42702 at runtime -> PostgREST returned 400 on
-- every authenticated search.
--
-- Fix: keep the tenant guard, but (a) set #variable_conflict use_column and
-- (b) fully qualify every selected column with its table name so there is no
-- ambiguity. Behaviour is otherwise identical. Idempotent (CREATE OR REPLACE).

CREATE OR REPLACE FUNCTION public.global_search(_tenant_id uuid, _query text, _limit integer DEFAULT 20)
 RETURNS TABLE(entity_type text, entity_id uuid, title text, subtitle text, route text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
DECLARE
  caller_tenant uuid;
BEGIN
  caller_tenant := public.get_user_tenant_id(auth.uid());
  IF caller_tenant IS NULL OR caller_tenant <> _tenant_id THEN
    RETURN;  -- empty result set
  END IF;

  RETURN QUERY
    SELECT 'Partner'::text, p.id, p.name, p.email, '/contacts'::text
    FROM partners p WHERE p.tenant_id = _tenant_id AND p.deleted_at IS NULL AND p.name ILIKE '%' || _query || '%'
    UNION ALL
    SELECT 'Product'::text, pr.id, pr.name, pr.sku, '/inventory'::text
    FROM products pr WHERE pr.tenant_id = _tenant_id AND pr.deleted_at IS NULL AND pr.name ILIKE '%' || _query || '%'
    UNION ALL
    SELECT 'Employee'::text, e.id, e.full_name, e.department, '/hr'::text
    FROM employees e WHERE e.tenant_id = _tenant_id AND e.deleted_at IS NULL AND e.full_name ILIKE '%' || _query || '%'
    UNION ALL
    SELECT 'Project'::text, prj.id, prj.name, prj.status::text, '/projects'::text
    FROM projects prj WHERE prj.tenant_id = _tenant_id AND prj.deleted_at IS NULL AND prj.name ILIKE '%' || _query || '%'
    UNION ALL
    SELECT 'Deal'::text, d.id, d.title, d.stage::text, '/crm'::text
    FROM crm_deals d WHERE d.tenant_id = _tenant_id AND d.deleted_at IS NULL AND d.title ILIKE '%' || _query || '%'
    UNION ALL
    SELECT 'Contact'::text, c.id, c.name, c.company, '/contacts'::text
    FROM crm_contacts c WHERE c.tenant_id = _tenant_id AND c.deleted_at IS NULL AND c.name ILIKE '%' || _query || '%'
    UNION ALL
    SELECT 'Invoice'::text, i.id, i.invoice_number, i.status::text, '/finance'::text
    FROM invoices i WHERE i.tenant_id = _tenant_id AND i.deleted_at IS NULL AND i.invoice_number ILIKE '%' || _query || '%'
    UNION ALL
    SELECT 'Knowledge'::text, k.id, k.title, k.category, '/knowledge'::text
    FROM knowledge_articles k WHERE k.tenant_id = _tenant_id AND k.deleted_at IS NULL AND k.title ILIKE '%' || _query || '%'
    LIMIT _limit;
END;
$function$;

-- Preserve the grant posture from 20260427092724 (authenticated only, never anon).
REVOKE EXECUTE ON FUNCTION public.global_search(uuid, text, integer) FROM anon, public;
GRANT  EXECUTE ON FUNCTION public.global_search(uuid, text, integer) TO authenticated;
