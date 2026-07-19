-- Sync helper: when an entity is approved/rejected via its OWN detailed UI (e.g. the care-plan
-- review queue keeps the rich extracted-data review), finalise any open approval_instance for it
-- so the generic engine record + inbox stay consistent. Does NOT run the entity's cascade.
CREATE OR REPLACE FUNCTION public.close_approval_for_entity(_entity_type text, _entity_id uuid, _status text)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_n int;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _status NOT IN ('approved','rejected','cancelled') THEN RAISE EXCEPTION 'invalid status'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  UPDATE public.approval_instances
     SET status = _status,
         history = history || jsonb_build_object('event', _status, 'by', v_uid, 'at', now(), 'via', 'entity_action'),
         updated_at = now()
   WHERE tenant_id = v_tenant AND entity_type = _entity_type AND entity_id = _entity_id AND status = 'pending';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END; $$;
REVOKE ALL ON FUNCTION public.close_approval_for_entity(text,uuid,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.close_approval_for_entity(text,uuid,text) TO authenticated;
