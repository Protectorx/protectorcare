-- Fix latent bug in route_incident_to_regulator(): it joined public.profiles on
-- p.user_id, but profiles has no user_id column — profiles.id IS the auth user id.
-- Any reportable incident with an inferable program would therefore hit an
-- "column p.user_id does not exist" error INSIDE the AFTER-INSERT trigger and roll
-- back the incident insert entirely (i.e. reportable incidents could not be logged).
-- 0 reportable incidents exist yet, so it was never triggered. Only the two manager-
-- lookup EXISTS clauses change (p.user_id -> p.id); all routing logic is unchanged.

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
                   WHERE p.id = ur.user_id AND p.tenant_id = NEW.tenant_id);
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
                 WHERE p.id = ur.user_id AND p.tenant_id = NEW.tenant_id);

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
