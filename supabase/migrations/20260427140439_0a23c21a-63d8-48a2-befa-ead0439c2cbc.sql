-- Real-time CCS billing trigger: fires enqueue-ccs-claims when a child is
-- signed out (sign_out_at transitions to non-null or changes). Async, never
-- blocks the kiosk sign-out flow.
--
-- TODO(ops): One-time per environment, set:
--   ALTER DATABASE postgres SET app.settings.project_url = 'https://<PROJECT>.supabase.co';
--   ALTER DATABASE postgres SET app.settings.service_role_key = '<SERVICE_ROLE_KEY>';
-- These cannot be set inside this migration (Lovable disallows ALTER DATABASE).

CREATE OR REPLACE FUNCTION public.process_childcare_attendance_billing()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _project_url text := current_setting('app.settings.project_url', true);
  _service_key text := current_setting('app.settings.service_role_key', true);
BEGIN
  -- Only fire when sign_out_at is set and (on UPDATE) actually changed.
  IF NEW.sign_out_at IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.sign_out_at IS NOT NULL AND OLD.sign_out_at = NEW.sign_out_at THEN
    RETURN NEW;
  END IF;
  IF NEW.booking_id IS NULL THEN RETURN NEW; END IF;

  -- Misconfigured environment: log a warning event but do NOT raise — kiosk
  -- sign-out must succeed even if billing automation is offline.
  IF _project_url IS NULL OR _service_key IS NULL OR length(trim(_project_url)) = 0 THEN
    BEGIN
      INSERT INTO public.system_events (tenant_id, event_name, source_module, payload)
      VALUES (
        NEW.tenant_id,
        'billing_trigger_misconfigured',
        'childcare',
        jsonb_build_object(
          'attendance_id', NEW.id,
          'booking_id', NEW.booking_id,
          'reason', 'app.settings.project_url or service_role_key not set'
        )
      );
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
    RETURN NEW;
  END IF;

  -- Async fire-and-forget via pg_net.
  BEGIN
    PERFORM net.http_post(
      url := _project_url || '/functions/v1/enqueue-ccs-claims',
      headers := jsonb_build_object(
        'Authorization', 'Bearer ' || _service_key,
        'Content-Type', 'application/json',
        'X-Internal-Trigger', 'attendance_signed_out'
      ),
      body := jsonb_build_object(
        'attendance_id', NEW.id,
        'booking_id', NEW.booking_id,
        'mode', 'single_booking'
      )
    );
  EXCEPTION WHEN OTHERS THEN
    -- Never block sign-out; record the failure for ops follow-up.
    BEGIN
      INSERT INTO public.system_events (tenant_id, event_name, source_module, payload)
      VALUES (
        NEW.tenant_id,
        'billing_trigger_dispatch_failed',
        'childcare',
        jsonb_build_object('attendance_id', NEW.id, 'error', SQLERRM)
      );
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_attendance_billing ON public.childcare_attendance;
CREATE TRIGGER trg_attendance_billing
  AFTER INSERT OR UPDATE OF sign_out_at ON public.childcare_attendance
  FOR EACH ROW
  EXECUTE FUNCTION public.process_childcare_attendance_billing();