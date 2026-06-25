
-- 1. Fix search_path on email queue functions
CREATE OR REPLACE FUNCTION public.enqueue_email(queue_name text, payload jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN pgmq.send(queue_name, payload);
EXCEPTION WHEN undefined_table THEN
  PERFORM pgmq.create(queue_name);
  RETURN pgmq.send(queue_name, payload);
END;
$function$;

CREATE OR REPLACE FUNCTION public.read_email_batch(queue_name text, batch_size integer, vt integer)
 RETURNS TABLE(msg_id bigint, read_ct integer, message jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN QUERY SELECT r.msg_id, r.read_ct, r.message FROM pgmq.read(queue_name, vt, batch_size) r;
EXCEPTION WHEN undefined_table THEN
  PERFORM pgmq.create(queue_name);
  RETURN;
END;
$function$;

CREATE OR REPLACE FUNCTION public.delete_email(queue_name text, message_id bigint)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  RETURN pgmq.delete(queue_name, message_id);
EXCEPTION WHEN undefined_table THEN
  RETURN FALSE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.move_to_dlq(source_queue text, dlq_name text, message_id bigint, payload jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE new_id BIGINT;
BEGIN
  SELECT pgmq.send(dlq_name, payload) INTO new_id;
  PERFORM pgmq.delete(source_queue, message_id);
  RETURN new_id;
EXCEPTION WHEN undefined_table THEN
  BEGIN
    PERFORM pgmq.create(dlq_name);
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
  SELECT pgmq.send(dlq_name, payload) INTO new_id;
  BEGIN
    PERFORM pgmq.delete(source_queue, message_id);
  EXCEPTION WHEN undefined_table THEN
    NULL;
  END;
  RETURN new_id;
END;
$function$;

-- 2. Create system_events_archive table
CREATE TABLE IF NOT EXISTS public.system_events_archive (
  id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  event_name text NOT NULL,
  source_module text,
  source_user_id uuid,
  payload jsonb DEFAULT '{}'::jsonb,
  status text DEFAULT 'processed'::text,
  created_at timestamptz NOT NULL,
  archived_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.system_events_archive ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant users can view archived events"
  ON public.system_events_archive
  FOR SELECT TO authenticated
  USING (tenant_id = get_user_tenant_id(auth.uid()));

CREATE INDEX idx_system_events_archive_tenant ON public.system_events_archive (tenant_id, archived_at DESC);

-- 3. Cleanup agent memory function (keep last 1000 per agent)
CREATE OR REPLACE FUNCTION public.cleanup_agent_memory()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  deleted_count bigint := 0;
BEGIN
  WITH ranked AS (
    SELECT id, ROW_NUMBER() OVER (PARTITION BY agent_id ORDER BY updated_at DESC) as rn
    FROM public.agent_memory
  ),
  to_delete AS (
    DELETE FROM public.agent_memory
    WHERE id IN (SELECT id FROM ranked WHERE rn > 1000)
    RETURNING 1
  )
  SELECT COUNT(*) INTO deleted_count FROM to_delete;

  RETURN jsonb_build_object('deleted', deleted_count, 'ran_at', now());
END;
$function$;

-- 4. Archive old system events function
CREATE OR REPLACE FUNCTION public.archive_old_events()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
DECLARE
  moved_count bigint := 0;
  cutoff timestamptz := now() - interval '30 days';
BEGIN
  WITH moved AS (
    DELETE FROM public.system_events
    WHERE created_at < cutoff
    RETURNING id, tenant_id, event_name, source_module, source_user_id, payload, status, created_at
  )
  INSERT INTO public.system_events_archive (id, tenant_id, event_name, source_module, source_user_id, payload, status, created_at)
  SELECT id, tenant_id, event_name, source_module, source_user_id, payload, status, created_at
  FROM moved;

  GET DIAGNOSTICS moved_count = ROW_COUNT;

  RETURN jsonb_build_object('archived', moved_count, 'cutoff', cutoff, 'ran_at', now());
END;
$function$;
