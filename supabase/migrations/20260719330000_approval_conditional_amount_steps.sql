-- Conditional amount-gated steps. A step may carry min_amount / max_amount; at start time the
-- workflow's steps are filtered to those matching the entity's amount and SNAPSHOT onto the
-- instance (so the instance is stable against later workflow edits and index-consistent).
ALTER TABLE public.approval_instances ADD COLUMN IF NOT EXISTS steps jsonb;

DROP FUNCTION IF EXISTS public.start_approval_workflow(text, uuid, text);
CREATE OR REPLACE FUNCTION public.start_approval_workflow(_entity_type text, _entity_id uuid, _subject text DEFAULT NULL, _amount numeric DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_wf record; v_steps jsonb; v_sla int; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  SELECT * INTO v_wf FROM public.approval_workflows
   WHERE tenant_id = v_tenant AND entity_type = _entity_type AND active
     AND jsonb_array_length(steps) > 0
   ORDER BY created_at DESC LIMIT 1;
  IF v_wf.id IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(s ORDER BY ord), '[]'::jsonb) INTO v_steps
  FROM jsonb_array_elements(v_wf.steps) WITH ORDINALITY AS t(s, ord)
  WHERE _amount IS NULL
     OR ((NULLIF(s->>'min_amount','') IS NULL OR _amount >= (s->>'min_amount')::numeric)
     AND (NULLIF(s->>'max_amount','') IS NULL OR _amount <= (s->>'max_amount')::numeric));
  IF jsonb_array_length(v_steps) = 0 THEN RETURN NULL; END IF;
  v_sla := NULLIF(v_steps->0->>'sla_hours','')::int;
  INSERT INTO public.approval_instances (tenant_id, workflow_id, entity_type, entity_id, subject, steps, current_step, status, history, sla_deadline, created_by)
  VALUES (v_tenant, v_wf.id, _entity_type, _entity_id, _subject, v_steps, 0, 'pending',
    jsonb_build_array(jsonb_build_object('event','started','by',v_uid,'at',now())),
    CASE WHEN v_sla IS NOT NULL THEN now() + (v_sla || ' hours')::interval ELSE NULL END, v_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;

CREATE OR REPLACE FUNCTION public.act_on_approval(_instance_id uuid, _action text, _notes text DEFAULT NULL)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE
  v_uid uuid := auth.uid(); v_tenant uuid; v_i record; v_wf record; v_eff jsonb;
  v_role text; v_next int; v_steps int; v_status text; v_sla int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _action NOT IN ('approve','reject') THEN RAISE EXCEPTION 'invalid action'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  SELECT * INTO v_i FROM public.approval_instances WHERE id = _instance_id AND tenant_id = v_tenant;
  IF v_i.id IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF v_i.status <> 'pending' THEN RAISE EXCEPTION 'not pending'; END IF;
  SELECT * INTO v_wf FROM public.approval_workflows WHERE id = v_i.workflow_id;
  v_eff := COALESCE(v_i.steps, v_wf.steps);
  v_role := v_eff->v_i.current_step->>'approver_role';
  IF NOT (public.has_role(v_uid,'platform_admin'::app_role)
      OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_uid AND ur.role::text = v_role)) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  v_steps := jsonb_array_length(v_eff);
  IF _action = 'reject' THEN
    v_status := 'rejected'; v_next := v_i.current_step;
  ELSE
    v_next := v_i.current_step + 1;
    v_status := CASE WHEN v_next >= v_steps THEN 'approved' ELSE 'pending' END;
  END IF;
  v_sla := CASE WHEN v_status = 'pending' THEN NULLIF(v_eff->v_next->>'sla_hours','')::int ELSE NULL END;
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
         (COALESCE(i.steps, w.steps)->i.current_step->>'label'),
         (COALESCE(i.steps, w.steps)->i.current_step->>'approver_role'),
         i.sla_deadline, i.created_at, i.history
  FROM public.approval_instances i JOIN public.approval_workflows w ON w.id = i.workflow_id
  WHERE i.tenant_id = v_tenant AND i.status = 'pending'
    AND (v_admin OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_uid AND ur.role::text = (COALESCE(i.steps, w.steps)->i.current_step->>'approver_role')))
  ORDER BY i.sla_deadline NULLS LAST, i.created_at;
END; $$;

REVOKE ALL ON FUNCTION public.start_approval_workflow(text,uuid,text,numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.start_approval_workflow(text,uuid,text,numeric) TO authenticated;
