-- Generic multi-step, role-based approval engine. One definition per entity_type carries an
-- ordered list of steps; an instance tracks an entity through those steps with full history + SLA.
-- Replaces per-type hardcoded approvals over time (care plan / incident / invoice / expense / RP).

CREATE TABLE IF NOT EXISTS public.approval_workflows (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL,
  entity_type  text NOT NULL,
  name         text NOT NULL,
  steps        jsonb NOT NULL DEFAULT '[]'::jsonb,
  active       boolean NOT NULL DEFAULT true,
  created_by   uuid,
  created_at   timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.approval_workflows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_workflows FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS awf_staff_read ON public.approval_workflows;
CREATE POLICY awf_staff_read ON public.approval_workflows FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
DROP POLICY IF EXISTS awf_admin_write ON public.approval_workflows;
CREATE POLICY awf_admin_write ON public.approval_workflows FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));

CREATE TABLE IF NOT EXISTS public.approval_instances (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL,
  workflow_id   uuid NOT NULL,
  entity_type   text NOT NULL,
  entity_id     uuid,
  subject       text,
  current_step  int NOT NULL DEFAULT 0,
  status        text NOT NULL DEFAULT 'pending',
  history       jsonb NOT NULL DEFAULT '[]'::jsonb,
  sla_deadline  timestamptz,
  created_by    uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.approval_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.approval_instances FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ain_staff_read ON public.approval_instances;
CREATE POLICY ain_staff_read ON public.approval_instances FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS approval_instances_pending_idx ON public.approval_instances (tenant_id, status, current_step) WHERE status = 'pending';

CREATE OR REPLACE FUNCTION public.start_approval_workflow(_entity_type text, _entity_id uuid, _subject text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_wf record; v_sla int; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  SELECT * INTO v_wf FROM public.approval_workflows
   WHERE tenant_id = v_tenant AND entity_type = _entity_type AND active
     AND jsonb_array_length(steps) > 0
   ORDER BY created_at DESC LIMIT 1;
  IF v_wf.id IS NULL THEN RETURN NULL; END IF;
  v_sla := NULLIF(v_wf.steps->0->>'sla_hours','')::int;
  INSERT INTO public.approval_instances (tenant_id, workflow_id, entity_type, entity_id, subject, current_step, status, history, sla_deadline, created_by)
  VALUES (v_tenant, v_wf.id, _entity_type, _entity_id, _subject, 0, 'pending',
    jsonb_build_array(jsonb_build_object('event','started','by',v_uid,'at',now())),
    CASE WHEN v_sla IS NOT NULL THEN now() + (v_sla || ' hours')::interval ELSE NULL END, v_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;

CREATE OR REPLACE FUNCTION public.act_on_approval(_instance_id uuid, _action text, _notes text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid(); v_tenant uuid; v_i record; v_wf record;
  v_role text; v_next int; v_steps int; v_status text; v_sla int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _action NOT IN ('approve','reject') THEN RAISE EXCEPTION 'invalid action'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  SELECT * INTO v_i FROM public.approval_instances WHERE id = _instance_id AND tenant_id = v_tenant;
  IF v_i.id IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF v_i.status <> 'pending' THEN RAISE EXCEPTION 'not pending'; END IF;
  SELECT * INTO v_wf FROM public.approval_workflows WHERE id = v_i.workflow_id;
  v_role := v_wf.steps->v_i.current_step->>'approver_role';
  IF NOT (public.has_role(v_uid,'platform_admin'::app_role)
      OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_uid AND ur.role::text = v_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  v_steps := jsonb_array_length(v_wf.steps);
  IF _action = 'reject' THEN
    v_status := 'rejected'; v_next := v_i.current_step;
  ELSE
    v_next := v_i.current_step + 1;
    v_status := CASE WHEN v_next >= v_steps THEN 'approved' ELSE 'pending' END;
  END IF;
  v_sla := CASE WHEN v_status = 'pending' THEN NULLIF(v_wf.steps->v_next->>'sla_hours','')::int ELSE NULL END;
  UPDATE public.approval_instances SET
    status = v_status,
    current_step = CASE WHEN v_status = 'pending' THEN v_next ELSE current_step END,
    sla_deadline = CASE WHEN v_sla IS NOT NULL THEN now() + (v_sla || ' hours')::interval ELSE sla_deadline END,
    history = history || jsonb_build_object('event',_action,'step',v_i.current_step,'by',v_uid,'at',now(),'notes',_notes),
    updated_at = now()
  WHERE id = _instance_id;
  RETURN v_status;
END; $$;

CREATE OR REPLACE FUNCTION public.my_pending_approvals()
RETURNS TABLE (id uuid, entity_type text, entity_id uuid, subject text, current_step int,
               step_label text, approver_role text, sla_deadline timestamptz, created_at timestamptz, history jsonb)
LANGUAGE plpgsql SECURITY DEFINER STABLE SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_admin boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  v_admin := public.has_role(v_uid,'platform_admin'::app_role);
  RETURN QUERY
  SELECT i.id, i.entity_type, i.entity_id, i.subject, i.current_step,
         (w.steps->i.current_step->>'label'), (w.steps->i.current_step->>'approver_role'),
         i.sla_deadline, i.created_at, i.history
  FROM public.approval_instances i JOIN public.approval_workflows w ON w.id = i.workflow_id
  WHERE i.tenant_id = v_tenant AND i.status = 'pending'
    AND (v_admin OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_uid AND ur.role::text = (w.steps->i.current_step->>'approver_role')))
  ORDER BY i.sla_deadline NULLS LAST, i.created_at;
END; $$;

REVOKE ALL ON FUNCTION public.start_approval_workflow(text,uuid,text) FROM public, anon;
REVOKE ALL ON FUNCTION public.act_on_approval(uuid,text,text) FROM public, anon;
REVOKE ALL ON FUNCTION public.my_pending_approvals() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.start_approval_workflow(text,uuid,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.act_on_approval(uuid,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.my_pending_approvals() TO authenticated;
