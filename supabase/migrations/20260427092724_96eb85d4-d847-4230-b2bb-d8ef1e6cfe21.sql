-- ============================================================
-- Migration 2: Tenant-guard hardening for user-facing data RPCs
-- Closes 4 Amber findings without breaking the frontend.
-- ============================================================

-- ---------- 1. dashboard_stats ----------
CREATE OR REPLACE FUNCTION public.dashboard_stats(_tenant_id uuid)
 RETURNS json
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  result json;
  caller_tenant uuid;
BEGIN
  -- Tenant guard: block cross-tenant probing
  caller_tenant := public.get_user_tenant_id(auth.uid());
  IF caller_tenant IS NULL OR caller_tenant <> _tenant_id THEN
    RETURN '{}'::json;
  END IF;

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
$function$;

-- ---------- 2. global_search ----------
CREATE OR REPLACE FUNCTION public.global_search(_tenant_id uuid, _query text, _limit integer DEFAULT 20)
 RETURNS TABLE(entity_type text, entity_id uuid, title text, subtitle text, route text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  caller_tenant uuid;
BEGIN
  caller_tenant := public.get_user_tenant_id(auth.uid());
  IF caller_tenant IS NULL OR caller_tenant <> _tenant_id THEN
    RETURN;  -- empty result set
  END IF;

  RETURN QUERY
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
END;
$function$;

-- ---------- 3. compute_intake_completeness ----------
CREATE OR REPLACE FUNCTION public.compute_intake_completeness(_client_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _client record;
  _missing text[] := ARRAY[]::text[];
  _passed int := 0;
  _total int := 8;
  _has_contact boolean; _has_plan boolean; _has_goal boolean;
  _has_bucket boolean; _has_ledger boolean; _has_agreement boolean; _has_consent boolean;
  _duplicate_count int;
  _caller_tenant uuid;
BEGIN
  SELECT * INTO _client FROM public.clients WHERE id = _client_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('score', 0, 'missing', ARRAY['client_not_found'], 'can_activate', false);
  END IF;

  -- Tenant guard: caller must belong to the client's tenant
  _caller_tenant := public.get_user_tenant_id(auth.uid());
  IF _caller_tenant IS NULL OR _caller_tenant <> _client.tenant_id THEN
    RETURN jsonb_build_object('score', 0, 'missing', ARRAY['access_denied'], 'can_activate', false);
  END IF;

  -- 1. Identity
  IF _client.name IS NOT NULL AND length(trim(_client.name)) > 0
     AND _client.date_of_birth IS NOT NULL
     AND _client.ndis_number IS NOT NULL AND length(trim(_client.ndis_number)) > 0 THEN
    _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'identity_incomplete'); END IF;

  -- 2. No duplicate NDIS
  SELECT COUNT(*) INTO _duplicate_count FROM public.clients
  WHERE tenant_id = _client.tenant_id AND ndis_number = _client.ndis_number
    AND id != _client_id AND deleted_at IS NULL
    AND status IN ('draft', 'pending', 'active');
  IF _duplicate_count = 0 THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'duplicate_ndis_number'); END IF;

  -- 3. Primary contact
  SELECT EXISTS(SELECT 1 FROM public.client_contacts WHERE client_id = _client_id AND is_primary = true) INTO _has_contact;
  IF _has_contact THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'no_primary_contact'); END IF;

  -- 4. Care plan extracted
  SELECT EXISTS(SELECT 1 FROM public.care_plans
    WHERE client_id = _client_id
      AND extraction_status IN ('extracted', 'confirmed')
      AND COALESCE(extraction_confidence, 0) >= 0.8) INTO _has_plan;
  IF _has_plan THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'care_plan_not_extracted_or_low_confidence'); END IF;

  -- 5. At least 1 goal
  SELECT EXISTS(SELECT 1 FROM public.care_plan_goals g
    JOIN public.care_plans p ON p.id = g.care_plan_id
    WHERE p.client_id = _client_id) INTO _has_goal;
  IF _has_goal THEN _passed := _passed + 1; ELSE _missing := array_append(_missing, 'no_care_plan_goal'); END IF;

  -- 6. Budget allocated + ledger entry
  SELECT EXISTS(SELECT 1 FROM public.funding_buckets fb
    WHERE fb.client_id = _client_id AND COALESCE(fb.allocated_amount, 0) > 0) INTO _has_bucket;
  SELECT EXISTS(SELECT 1 FROM public.budget_ledger bl
    WHERE bl.client_id = _client_id AND bl.entry_type = 'allocation') INTO _has_ledger;
  IF _has_bucket AND _has_ledger THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'budget_not_allocated'); END IF;

  -- 7. Service agreement signed
  SELECT EXISTS(SELECT 1 FROM public.client_documents
    WHERE client_id = _client_id
      AND document_type = 'service_agreement'
      AND status = 'signed') INTO _has_agreement;
  IF _has_agreement THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'service_agreement_not_signed'); END IF;

  -- 8. Active consent
  SELECT EXISTS(SELECT 1 FROM public.client_consents
    WHERE client_id = _client_id
      AND granted_at IS NOT NULL
      AND revoked_at IS NULL) INTO _has_consent;
  IF _has_consent THEN _passed := _passed + 1;
  ELSE _missing := array_append(_missing, 'no_active_consent'); END IF;

  RETURN jsonb_build_object(
    'score', round((_passed::numeric / _total) * 100),
    'passed', _passed, 'total', _total,
    'missing', _missing,
    'can_activate', _passed = _total
  );
END;
$function$;

-- ---------- 4. validate_shift_completion ----------
CREATE OR REPLACE FUNCTION public.validate_shift_completion(_shift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  _shift record;
  _missing text[] := ARRAY[]::text[];
  _step_count int;
  _note_ok boolean; _emar_pending int; _open_incidents int;
  _has_check_in boolean; _has_check_out boolean; _signatures_ok boolean;
  _caller_tenant uuid;
BEGIN
  SELECT * INTO _shift FROM public.client_shifts WHERE id = _shift_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('valid', false, 'missing', ARRAY['shift_not_found']); END IF;

  -- Tenant guard
  _caller_tenant := public.get_user_tenant_id(auth.uid());
  IF _caller_tenant IS NULL OR _caller_tenant <> _shift.tenant_id THEN
    RETURN jsonb_build_object('valid', false, 'missing', ARRAY['access_denied']);
  END IF;

  SELECT COUNT(*) INTO _step_count FROM public.shift_completion_steps
  WHERE shift_id = _shift_id AND completed = true;
  IF _step_count < 7 THEN _missing := array_append(_missing, format('only_%s_of_7_steps_complete', _step_count)); END IF;

  SELECT EXISTS(SELECT 1 FROM public.client_notes
    WHERE shift_id = _shift_id
      AND length(coalesce(content, '')) >= 50
      AND related_goal_id IS NOT NULL) INTO _note_ok;
  IF NOT _note_ok THEN _missing := array_append(_missing, 'progress_note_missing_or_too_short_or_unlinked'); END IF;

  SELECT COUNT(*) INTO _emar_pending FROM public.emar_records
  WHERE shift_id = _shift_id AND administered_at IS NULL;
  IF _emar_pending > 0 THEN _missing := array_append(_missing, format('%s_emar_records_pending', _emar_pending)); END IF;

  SELECT COUNT(*) INTO _open_incidents FROM public.incidents
  WHERE shift_id = _shift_id AND status = 'open';
  IF _open_incidents > 0 THEN _missing := array_append(_missing, format('%s_open_incidents', _open_incidents)); END IF;

  SELECT bool_or(check_in IS NOT NULL), bool_or(check_out IS NOT NULL)
  INTO _has_check_in, _has_check_out
  FROM public.client_attendance WHERE shift_id = _shift_id;

  IF NOT COALESCE(_has_check_in, false) THEN _missing := array_append(_missing, 'no_check_in'); END IF;
  IF NOT COALESCE(_has_check_out, false) THEN _missing := array_append(_missing, 'no_check_out'); END IF;

  SELECT EXISTS(SELECT 1 FROM public.shift_completion_steps
    WHERE shift_id = _shift_id AND step_number = 7 AND completed = true
      AND data ? 'worker_signature' AND data ? 'client_signature') INTO _signatures_ok;
  IF NOT _signatures_ok THEN _missing := array_append(_missing, 'signatures_missing'); END IF;

  RETURN jsonb_build_object(
    'valid', array_length(_missing, 1) IS NULL,
    'missing', _missing,
    'shift_id', _shift_id
  );
END;
$function$;

-- ---------- 5. Revoke from anon (keep authenticated) ----------
REVOKE EXECUTE ON FUNCTION public.dashboard_stats(uuid)              FROM anon, public;
REVOKE EXECUTE ON FUNCTION public.global_search(uuid, text, integer) FROM anon, public;
REVOKE EXECUTE ON FUNCTION public.compute_intake_completeness(uuid)  FROM anon, public;
REVOKE EXECUTE ON FUNCTION public.validate_shift_completion(uuid)    FROM anon, public;

GRANT EXECUTE ON FUNCTION public.dashboard_stats(uuid)              TO authenticated;
GRANT EXECUTE ON FUNCTION public.global_search(uuid, text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.compute_intake_completeness(uuid)  TO authenticated;
GRANT EXECUTE ON FUNCTION public.validate_shift_completion(uuid)    TO authenticated;
