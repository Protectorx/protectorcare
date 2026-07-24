-- Care-sentinel full-platform audit 2026-07-24 — wiring fixes (all verified live before writing):
--
-- 1) route_incident_to_regulator inserted system_events(event_type,...) but the live column is
--    event_name; the broad `EXCEPTION WHEN undefined_column THEN NULL` swallowed the error, so the
--    'regulatory.notification.created' event NEVER landed on the event bus for any reportable
--    incident. Column name fixed (handler kept — incident creation must never fail on event emission).
-- 2) Three zero-arg trigger functions were created without the standard EXECUTE revoke and picked up
--    default PUBLIC EXECUTE → anon-definer advisor count drifted 13→16 vs the CI allowlist. Trigger
--    firing does not require caller EXECUTE, so the revoke is behaviour-neutral.
-- 3) public._pcr_mask_tail(text) had a role-mutable search_path (sole remaining advisor WARN of that
--    class) — pinned.
-- 4) Three PostgREST embeds 400'd at runtime because the linking COLUMN exists but the FK was never
--    created: audit_results→client_shifts (AuditReports page dead), care_plan_supports→care_plans
--    (print-document care-plan PDF dead), provider_remittances→clients (BillingOps remittance panel
--    dead). Orphan-checked: 0 orphans in all three; provider_remittances is empty.
-- 5) send-sms honours an sms_suppression opt-out table that did not exist — and supabase-js returns
--    {error} without throwing, so the "defensive" check silently passed every time (Spam Act
--    exposure once SMS is live). Table created, deny-all RLS (service-role access only).
-- 6) dlq-processor was deployed but had no cron job and no caller — dead-letter retries never ran.

-- ── 1) Event-bus column fix ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.route_incident_to_regulator()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_program text;
  v_regulator text;
  v_priority smallint;
  v_due timestamptz;
  v_has_childcare boolean;
  v_has_ndis boolean;
  v_has_aged boolean;
  v_notif_id uuid;
BEGIN
  IF NOT public.is_reportable_incident(NEW.incident_type, NEW.severity) THEN
    RETURN NEW;
  END IF;

  IF EXISTS (SELECT 1 FROM public.regulatory_notifications WHERE incident_id = NEW.id) THEN
    RETURN NEW;
  END IF;

  v_program := NEW.program;

  IF v_program IS NULL AND NEW.client_id IS NOT NULL THEN
    SELECT (ndis_number_enc IS NOT NULL), (aged_care_number_enc IS NOT NULL)
      INTO v_has_ndis, v_has_aged
      FROM public.clients WHERE id = NEW.client_id;
    IF v_has_ndis THEN v_program := 'ndis';
    ELSIF v_has_aged THEN v_program := 'aged_care';
    END IF;
  END IF;

  IF v_program IS NULL THEN
    SELECT
      bool_or(capability = 'care.childcare' AND enabled),
      bool_or(capability = 'care.ndis' AND enabled),
      bool_or(capability = 'care.aged_care' AND enabled)
    INTO v_has_childcare, v_has_ndis, v_has_aged
    FROM public.tenant_capabilities WHERE tenant_id = NEW.tenant_id;

    IF v_has_childcare AND NOT v_has_ndis AND NOT v_has_aged THEN v_program := 'childcare';
    ELSIF v_has_ndis AND NOT v_has_childcare AND NOT v_has_aged THEN v_program := 'ndis';
    ELSIF v_has_aged AND NOT v_has_childcare AND NOT v_has_ndis THEN v_program := 'aged_care';
    END IF;
  END IF;

  IF v_program IS NULL THEN
    INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
    SELECT NEW.tenant_id, ur.user_id,
           'Reportable incident needs program classification',
           'Incident is reportable but program (childcare/NDIS/aged care) could not be inferred. Please classify manually.',
           'warning', '/incidents/' || NEW.id
    FROM public.user_roles ur
    WHERE ur.role IN ('platform_admin','company_admin','manager')
      AND EXISTS (SELECT 1 FROM public.profiles p
                   WHERE p.user_id = ur.user_id AND p.tenant_id = NEW.tenant_id);
    RETURN NEW;
  END IF;

  v_regulator := CASE v_program
    WHEN 'childcare' THEN 'acecqa'
    WHEN 'ndis' THEN 'ndis_commission'
    WHEN 'aged_care' THEN 'sirs'
  END;

  IF NEW.severity IN ('critical','serious')
     OR NEW.incident_type IN ('death','serious_injury','abuse','assault','missing_child','missing_person','sexual_misconduct')
  THEN
    v_priority := 1;
    v_due := COALESCE(NEW.reported_at, now()) + interval '24 hours';
  ELSE
    v_priority := 2;
    v_due := COALESCE(NEW.reported_at, now()) +
      CASE v_program WHEN 'aged_care' THEN interval '30 days' ELSE interval '7 days' END;
  END IF;

  INSERT INTO public.regulatory_notifications (
    tenant_id, incident_id, client_id, regulator, program, priority, due_at, payload
  ) VALUES (
    NEW.tenant_id, NEW.id, NEW.client_id, v_regulator, v_program, v_priority, v_due,
    jsonb_build_object(
      'incident_type', NEW.incident_type,
      'severity', NEW.severity,
      'description', NEW.description,
      'reported_at', NEW.reported_at,
      'immediate_action_taken', NEW.immediate_action_taken
    )
  ) RETURNING id INTO v_notif_id;

  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
  SELECT NEW.tenant_id, ur.user_id,
    'Regulatory notification required: ' || upper(v_regulator),
    'Priority ' || v_priority || ' incident must be reported to ' ||
      CASE v_regulator
        WHEN 'acecqa' THEN 'ACECQA'
        WHEN 'ndis_commission' THEN 'the NDIS Commission'
        WHEN 'sirs' THEN 'SIRS (Aged Care)'
      END ||
      ' by ' || to_char(v_due, 'DD/MM/YYYY HH24:MI'),
    CASE WHEN v_priority = 1 THEN 'error' ELSE 'warning' END,
    '/regulatory-notifications/' || v_notif_id
  FROM public.user_roles ur
  WHERE ur.role IN ('platform_admin','company_admin','manager')
    AND EXISTS (SELECT 1 FROM public.profiles p
                 WHERE p.user_id = ur.user_id AND p.tenant_id = NEW.tenant_id);

  -- Event bus emission. Column is event_name (NOT event_type — that typo silently killed every
  -- regulatory event via the exception handler below). Handler retained deliberately: incident
  -- creation must never fail because event emission drifted.
  BEGIN
    INSERT INTO public.system_events (tenant_id, event_name, payload)
    VALUES (NEW.tenant_id, 'regulatory.notification.created',
      jsonb_build_object(
        'notification_id', v_notif_id, 'incident_id', NEW.id,
        'regulator', v_regulator, 'program', v_program,
        'priority', v_priority, 'due_at', v_due
      ));
  EXCEPTION WHEN undefined_table OR undefined_column THEN NULL;
  END;

  RETURN NEW;
END;
$function$;

-- ── 2) Restore anon-definer allowlist parity (trigger fns never need caller EXECUTE) ───
REVOKE EXECUTE ON FUNCTION public.employees_audit_contact_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.employees_worker_field_guard() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.pcr_notify_admins() FROM PUBLIC, anon, authenticated;

-- ── 3) Pin the last role-mutable search_path ───────────────────────────────────────────
ALTER FUNCTION public._pcr_mask_tail(text) SET search_path = pg_catalog, public;

-- ── 4) Missing FKs behind broken PostgREST embeds (0 orphans verified pre-migration) ───
ALTER TABLE public.audit_results
  ADD CONSTRAINT audit_results_shift_id_fkey
  FOREIGN KEY (shift_id) REFERENCES public.client_shifts(id) ON DELETE SET NULL;

ALTER TABLE public.care_plan_supports
  ADD CONSTRAINT care_plan_supports_care_plan_id_fkey
  FOREIGN KEY (care_plan_id) REFERENCES public.care_plans(id) ON DELETE CASCADE;

ALTER TABLE public.provider_remittances
  ADD CONSTRAINT provider_remittances_client_id_fkey
  FOREIGN KEY (client_id) REFERENCES public.clients(id);

-- ── 5) SMS opt-out table (send-sms suppression check now actually enforces) ────────────
CREATE TABLE IF NOT EXISTS public.sms_suppression (
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  phone_number text NOT NULL,
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, phone_number)
);
COMMENT ON TABLE public.sms_suppression IS
  'Per-tenant SMS opt-out list honoured by the send-sms edge function (service-role reads). Deny-all RLS: no client-side access.';
ALTER TABLE public.sms_suppression ENABLE ROW LEVEL SECURITY;

-- ── 6) Schedule dead-letter retry processing (was deployed but never invoked) ──────────
SELECT cron.schedule(
  'dlq-processor',
  '*/15 * * * *',
  $cron$
    SELECT net.http_post(
      url := COALESCE(
        (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1),
        'https://vdvjthiuabourrnhmgjr.supabase.co'
      ) || '/functions/v1/dlq-processor',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1),
          ''
        )
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  $cron$
);

-- PostgREST must reload its schema cache to pick up the new FKs (embeds resolve via FKs).
NOTIFY pgrst, 'reload schema';
