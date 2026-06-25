-- Event bus trigger
DROP TRIGGER IF EXISTS system_events_dispatch_agent ON public.system_events;
DROP TRIGGER IF EXISTS system_events_after_insert_trigger ON public.system_events;
CREATE TRIGGER system_events_dispatch_agent
  AFTER INSERT ON public.system_events
  FOR EACH ROW EXECUTE FUNCTION public.trigger_agent_on_event();

UPDATE public.system_events SET status = 'archived'
WHERE status = 'pending' AND created_at < now() - interval '5 minutes';

-- Security lockdown
DO $$
DECLARE
  internal_fns text[] := ARRAY[
    'agent_record_error','archive_old_events','atomic_rate_check',
    'auto_flag_incident_review','calculate_tenant_billing','check_billing_limit',
    'check_invoice_paid','cleanup_agent_memory','complete_manufacturing_order',
    'confirm_sales_order','evaluate_system_health','generate_billing_snapshot',
    'get_usage_summary','handle_new_user','increment_usage',
    'lock_shift_pay_trigger','match_user_by_email','process_pending_events',
    'protect_locked_billing_snapshot','receive_purchase_order',
    'recompute_funding_bucket_balance','trigger_agent_on_event',
    'validate_agent_scope','validate_audit_section_review','validate_incident_resolution'
  ];
  fn text; sig text;
BEGIN
  FOREACH fn IN ARRAY internal_fns LOOP
    FOR sig IN
      SELECT format('%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid))
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'public' AND p.proname = fn
    LOOP
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', sig);
    END LOOP;
  END LOOP;
END $$;

DROP POLICY IF EXISTS "Avatar images are publicly accessible" ON storage.objects;
DROP POLICY IF EXISTS "Avatars are viewable by authenticated users" ON storage.objects;
CREATE POLICY "Avatars are viewable by authenticated users"
  ON storage.objects FOR SELECT TO authenticated USING (bucket_id = 'avatars');
UPDATE storage.buckets SET public = false WHERE id = 'avatars';

INSERT INTO public.profiles (id, full_name, created_at, updated_at)
SELECT au.id, COALESCE(au.raw_user_meta_data->>'full_name', au.email), au.created_at, now()
FROM auth.users au
LEFT JOIN public.profiles p ON p.id = au.id
WHERE p.id IS NULL
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints 
    WHERE table_name = 'invoices' AND constraint_name = 'invoices_source_required'
  ) THEN
    ALTER TABLE public.invoices
      ADD CONSTRAINT invoices_source_required 
      CHECK (status IN ('cancelled', 'draft', 'paid') OR source_id IS NOT NULL)
      NOT VALID;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.rate_limit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  identifier TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  hit_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.rate_limit_log ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS idx_rate_limit_log_identifier_endpoint 
  ON public.rate_limit_log (identifier, endpoint, hit_at);

CREATE OR REPLACE FUNCTION public.check_public_rate_limit(
  p_identifier TEXT, p_endpoint TEXT, p_max_per_minute INT DEFAULT 30
) RETURNS BOOLEAN
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE hit_count INT;
BEGIN
  SELECT COUNT(*) INTO hit_count FROM public.rate_limit_log
  WHERE identifier = p_identifier AND endpoint = p_endpoint
    AND hit_at > now() - interval '60 seconds';
  IF hit_count >= p_max_per_minute THEN RETURN FALSE; END IF;
  INSERT INTO public.rate_limit_log (identifier, endpoint) VALUES (p_identifier, p_endpoint);
  DELETE FROM public.rate_limit_log WHERE hit_at < now() - interval '10 minutes';
  RETURN TRUE;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.check_public_rate_limit FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_public_rate_limit TO service_role;

DROP VIEW IF EXISTS public.v_system_health;
CREATE VIEW public.v_system_health
WITH (security_invoker = on) AS
SELECT
  (SELECT COUNT(*) FROM public.system_events WHERE status = 'pending' AND created_at > now() - interval '1 hour') AS pending_events_1h,
  (SELECT COUNT(*) FROM public.system_events WHERE status = 'processed' AND created_at > now() - interval '1 hour') AS processed_events_1h,
  (SELECT COUNT(*) FROM public.system_events WHERE status = 'failed' AND created_at > now() - interval '24 hours') AS failed_events_24h,
  (SELECT COUNT(*) FROM public.system_events WHERE status = 'archived' AND created_at > now() - interval '24 hours') AS archived_events_24h,
  (SELECT COUNT(*) FROM public.dead_letter_events WHERE status IN ('pending', 'retrying')) AS dlq_unresolved,
  (SELECT COUNT(*) FROM cron.job WHERE active = true) AS active_cron_jobs,
  (SELECT COUNT(*) FROM public.invoices WHERE source_id IS NULL AND status NOT IN ('cancelled', 'paid', 'draft')) AS orphan_invoices,
  now() AS checked_at;
GRANT SELECT ON public.v_system_health TO authenticated;

CREATE TABLE IF NOT EXISTS public.error_logs (
  id          UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   UUID        REFERENCES public.tenants(id) ON DELETE CASCADE,
  user_id     UUID        REFERENCES auth.users(id) ON DELETE SET NULL,
  error_msg   TEXT        NOT NULL,
  stack       TEXT,
  component   TEXT,
  action      TEXT,
  metadata    JSONB       DEFAULT '{}'::jsonb,
  url         TEXT,
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_error_logs_tenant_occurred
  ON public.error_logs (tenant_id, occurred_at DESC);
ALTER TABLE public.error_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can log their own tenant errors" ON public.error_logs;
CREATE POLICY "Users can log their own tenant errors"
  ON public.error_logs FOR INSERT TO authenticated
  WITH CHECK (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

DROP POLICY IF EXISTS "Admins can read their tenant error logs" ON public.error_logs;
CREATE POLICY "Admins can read their tenant error logs"
  ON public.error_logs FOR SELECT TO authenticated
  USING (tenant_id = (SELECT tenant_id FROM public.profiles WHERE id = auth.uid()));

CREATE OR REPLACE FUNCTION public.prune_error_logs()
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  DELETE FROM public.error_logs WHERE occurred_at < now() - interval '30 days';
$$;
REVOKE EXECUTE ON FUNCTION public.prune_error_logs FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.prune_error_logs TO service_role;

CREATE OR REPLACE FUNCTION public.adjust_stock(
  _product_id UUID, _tenant_id UUID, _type TEXT, _quantity INTEGER,
  _warehouse_id UUID DEFAULT NULL, _reference TEXT DEFAULT NULL, _created_by UUID DEFAULT NULL
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_delta INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = _product_id AND tenant_id = _tenant_id) THEN
    RAISE EXCEPTION 'Product not found or access denied';
  END IF;
  IF _quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be positive (got %)', _quantity;
  END IF;
  v_delta := CASE _type
    WHEN 'in' THEN _quantity WHEN 'out' THEN -_quantity
    WHEN 'adjustment' THEN _quantity WHEN 'transfer' THEN -_quantity
    ELSE NULL
  END;
  IF v_delta IS NULL THEN
    RAISE EXCEPTION 'Unknown movement type: %', _type;
  END IF;
  INSERT INTO public.stock_movements (tenant_id, product_id, warehouse_id, quantity, type, reference, created_by)
  VALUES (_tenant_id, _product_id, _warehouse_id, _quantity, _type, _reference, _created_by);
  UPDATE public.products
  SET stock_qty = GREATEST(0, stock_qty + v_delta), updated_at = now()
  WHERE id = _product_id AND tenant_id = _tenant_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.adjust_stock FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_stock TO authenticated;