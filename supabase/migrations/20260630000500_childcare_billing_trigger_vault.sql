-- Childcare CCS billing trigger: read project URL + service-role key from the
-- vault instead of `app.settings.*` GUCs.
--
-- The previous version read current_setting('app.settings.service_role_key'),
-- a plaintext GUC that was never populated, so the trigger always logged
-- 'billing_trigger_misconfigured' and CCS claims were never enqueued on kiosk
-- sign-out. The vault is the project's established secret store (it already
-- holds supabase_url + cron_dispatch_secret) and decrypts only at read time,
-- so we source both values from there. The function is SECURITY DEFINER (owned
-- by a superuser), so it can read vault.decrypted_secrets.
--
-- Behaviour is unchanged except the secret source: if either value is absent
-- the trigger still logs a misconfigured event and never blocks sign-out.
-- Requires a vault secret named 'service_role_key' to actually dispatch.

create or replace function public.process_childcare_attendance_billing()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
DECLARE
  _project_url text := (select decrypted_secret from vault.decrypted_secrets where name = 'supabase_url');
  _service_key text := (select decrypted_secret from vault.decrypted_secrets where name = 'service_role_key');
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
          'reason', 'vault secret supabase_url or service_role_key not set'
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
$function$;
