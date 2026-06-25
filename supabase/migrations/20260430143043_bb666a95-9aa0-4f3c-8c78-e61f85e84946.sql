ALTER TABLE public.incidents
  ADD COLUMN IF NOT EXISTS program text
    CHECK (program IS NULL OR program IN ('childcare','ndis','aged_care'));

CREATE TABLE IF NOT EXISTS public.regulatory_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  incident_id uuid NOT NULL REFERENCES public.incidents(id) ON DELETE CASCADE,
  client_id uuid REFERENCES public.clients(id) ON DELETE SET NULL,
  regulator text NOT NULL CHECK (regulator IN ('acecqa','ndis_commission','sirs')),
  program text NOT NULL CHECK (program IN ('childcare','ndis','aged_care')),
  priority smallint NOT NULL CHECK (priority IN (1,2)),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','submitted','acknowledged','overdue','withdrawn')),
  due_at timestamptz NOT NULL,
  submitted_at timestamptz,
  submitted_by uuid,
  reference_number text,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reg_notif_tenant_status
  ON public.regulatory_notifications (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_reg_notif_due
  ON public.regulatory_notifications (due_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_reg_notif_incident
  ON public.regulatory_notifications (incident_id);

ALTER TABLE public.regulatory_notifications ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Tenant admins read regulatory notifications"
  ON public.regulatory_notifications FOR SELECT
  TO authenticated
  USING (
    tenant_id = get_user_tenant_id(auth.uid())
    AND (
      has_role(auth.uid(), 'platform_admin'::app_role)
      OR has_role(auth.uid(), 'company_admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
    )
  );

CREATE POLICY "Tenant admins update regulatory notifications"
  ON public.regulatory_notifications FOR UPDATE
  TO authenticated
  USING (
    tenant_id = get_user_tenant_id(auth.uid())
    AND (
      has_role(auth.uid(), 'platform_admin'::app_role)
      OR has_role(auth.uid(), 'company_admin'::app_role)
      OR has_role(auth.uid(), 'manager'::app_role)
    )
  )
  WITH CHECK (tenant_id = get_user_tenant_id(auth.uid()));

DROP TRIGGER IF EXISTS trg_reg_notif_updated_at ON public.regulatory_notifications;
CREATE TRIGGER trg_reg_notif_updated_at
  BEFORE UPDATE ON public.regulatory_notifications
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.is_reportable_incident(_type text, _severity text)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path TO public AS $$
  SELECT _severity IN ('high','critical','serious')
    OR _type IN ('death','serious_injury','abuse','neglect','assault',
      'missing_child','missing_person','sexual_misconduct',
      'restrictive_practice','medication_error','unauthorised_use_of_restraint');
$$;

CREATE OR REPLACE FUNCTION public.route_incident_to_regulator()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $$
DECLARE
  v_program text;
  v_regulator text;
  v_priority smallint;
  v_due timestamptz;
  v_client_record record;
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
    SELECT ndis_number, aged_care_number INTO v_client_record
      FROM public.clients WHERE id = NEW.client_id;
    IF v_client_record.ndis_number IS NOT NULL THEN v_program := 'ndis';
    ELSIF v_client_record.aged_care_number IS NOT NULL THEN v_program := 'aged_care';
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

  BEGIN
    INSERT INTO public.system_events (tenant_id, event_type, payload)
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
$$;

DROP TRIGGER IF EXISTS trg_route_incident_to_regulator ON public.incidents;
CREATE TRIGGER trg_route_incident_to_regulator
  AFTER INSERT ON public.incidents
  FOR EACH ROW EXECUTE FUNCTION public.route_incident_to_regulator();

CREATE OR REPLACE FUNCTION public.mark_overdue_regulatory_notifications()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $$
DECLARE v_count integer;
BEGIN
  UPDATE public.regulatory_notifications
     SET status = 'overdue', updated_at = now()
   WHERE status = 'pending' AND due_at < now();
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;