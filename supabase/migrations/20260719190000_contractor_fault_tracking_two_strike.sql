-- #1/#2: contractor compliance faults + two-strike remittance HOLD (rolling 90 days,
-- released on remediation, never forfeited).
CREATE TABLE IF NOT EXISTS public.contractor_compliance_faults (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  provider_id  uuid NOT NULL,
  fault_type   text NOT NULL,   -- worker_screening | insurance | schads_underpayment | missing_evidence | unauthorized_delivery
  detail       text,
  shift_id     uuid,
  employee_id  uuid,
  detected_at  timestamptz NOT NULL DEFAULT now(),
  resolved_at  timestamptz,
  resolved_by  uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.contractor_compliance_faults ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contractor_compliance_faults FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ccf_staff_read ON public.contractor_compliance_faults;
CREATE POLICY ccf_staff_read ON public.contractor_compliance_faults FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
CREATE INDEX IF NOT EXISTS ccf_provider_open_idx ON public.contractor_compliance_faults (provider_id, detected_at DESC) WHERE resolved_at IS NULL;

CREATE OR REPLACE FUNCTION public.record_contractor_fault(
  _tenant uuid, _provider uuid, _type text, _detail text DEFAULT NULL, _shift uuid DEFAULT NULL, _employee uuid DEFAULT NULL
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _tenant <> public.get_user_tenant_id(v_uid) AND NOT public.has_role(v_uid,'platform_admin'::app_role) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  SELECT id INTO v_id FROM public.contractor_compliance_faults
   WHERE provider_id = _provider AND fault_type = _type AND resolved_at IS NULL
     AND (_shift IS NULL OR shift_id IS NOT DISTINCT FROM _shift) LIMIT 1;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO public.contractor_compliance_faults (tenant_id, provider_id, fault_type, detail, shift_id, employee_id)
  VALUES (_tenant, _provider, _type, _detail, _shift, _employee) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;

CREATE OR REPLACE FUNCTION public.contractor_on_hold(_provider uuid)
RETURNS boolean LANGUAGE sql SECURITY DEFINER STABLE SET search_path TO 'public'
AS $$
  SELECT (count(*) >= 2) FROM public.contractor_compliance_faults
   WHERE provider_id = _provider AND resolved_at IS NULL AND detected_at > now() - interval '90 days';
$$;

CREATE OR REPLACE FUNCTION public.release_contractor_faults(_provider uuid, _note text DEFAULT NULL)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_n int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF NOT (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  UPDATE public.contractor_compliance_faults
     SET resolved_at = now(), resolved_by = v_uid, detail = COALESCE(detail,'') || CASE WHEN _note IS NOT NULL THEN ' | released: '||_note ELSE '' END
   WHERE provider_id = _provider AND resolved_at IS NULL;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE public.provider_remittances SET status = 'pending', updated_at = now()
   WHERE provider_id = _provider AND status = 'held';
  RETURN v_n;
END; $$;

REVOKE ALL ON FUNCTION public.record_contractor_fault(uuid,uuid,text,text,uuid,uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.contractor_on_hold(uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.release_contractor_faults(uuid,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_contractor_fault(uuid,uuid,text,text,uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.contractor_on_hold(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.release_contractor_faults(uuid,text) TO authenticated;
