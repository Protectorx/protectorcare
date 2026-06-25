
-- 1. EVENT BUS trigger
DROP TRIGGER IF EXISTS system_events_dispatch_agent ON public.system_events;
CREATE TRIGGER system_events_dispatch_agent
  AFTER INSERT ON public.system_events
  FOR EACH ROW
  EXECUTE FUNCTION public.trigger_agent_on_event();

-- 2. Backfill stale pending events
UPDATE public.system_events
SET status = 'archived'
WHERE status = 'pending' AND created_at < now() - interval '5 minutes';

-- 3. Revoke EXECUTE on internal SECURITY DEFINER functions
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
    'validate_agent_scope','validate_audit_section_review',
    'validate_incident_resolution'
  ];
  fn text; sig text;
BEGIN
  FOREACH fn IN ARRAY internal_fns LOOP
    FOR sig IN
      SELECT format('%I(%s)', p.proname, pg_get_function_identity_arguments(p.oid))
      FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='public' AND p.proname=fn
    LOOP
      EXECUTE format('REVOKE EXECUTE ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', sig);
    END LOOP;
  END LOOP;
END $$;

-- 4. Avatars bucket: private + authenticated-only SELECT
DROP POLICY IF EXISTS "Avatar images are publicly accessible" ON storage.objects;
DROP POLICY IF EXISTS "Avatars are viewable by authenticated users" ON storage.objects;
CREATE POLICY "Avatars are viewable by authenticated users"
  ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'avatars');
UPDATE storage.buckets SET public = false WHERE id = 'avatars';

-- 5. Cancel orphan invoices (using valid enum value)
UPDATE public.invoices
SET status = 'cancelled',
    notes = COALESCE(notes,'') || E'\n[Auto-cancelled: missing source_id during production audit ' || now()::date || ']'
WHERE source_id IS NULL AND deleted_at IS NULL AND status NOT IN ('cancelled','paid');

-- 6. System health view
CREATE OR REPLACE VIEW public.v_system_health
WITH (security_invoker=on) AS
SELECT
  (SELECT COUNT(*) FROM public.system_events WHERE status='pending' AND created_at > now() - interval '1 hour') as pending_events_1h,
  (SELECT COUNT(*) FROM public.system_events WHERE status='processed' AND created_at > now() - interval '1 hour') as processed_events_1h,
  (SELECT COUNT(*) FROM public.system_events WHERE status='failed' AND created_at > now() - interval '24 hours') as failed_events_24h,
  (SELECT COUNT(*) FROM public.dead_letter_events WHERE status IN ('pending','retrying')) as dlq_unresolved,
  (SELECT COUNT(*) FROM cron.job WHERE active=true) as active_cron_jobs;
