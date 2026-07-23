-- SCHADS cutover — confirm/unconfirm a worker classification mapping. Staff-only definer so
-- confirmed_by is the real confirmer (not spoofable via a direct update). Confirming validates that an
-- award rate actually exists for the chosen (stream, level, pay_point, employment_type) — you cannot
-- sign off a classification that would fail to resolve at cutover.

CREATE OR REPLACE FUNCTION public.confirm_worker_mapping(p_id uuid, p_confirm boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); m public.schads_worker_mapping;
BEGIN
  SELECT * INTO m FROM public.schads_worker_mapping WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'mapping not found'; END IF;
  IF NOT (public.is_tenant_staff(v_uid) AND m.tenant_id = public.get_user_tenant_id(v_uid)) THEN
    RAISE EXCEPTION 'only tenant staff may confirm classifications';
  END IF;

  IF p_confirm THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.schads_pay_rates r
       WHERE r.tenant_id = m.tenant_id AND r.source = 'award_default'
         AND r.stream = m.stream AND r.employment_type = m.employment_type
         AND r.classification_level = m.classification_level AND r.pay_point = m.pay_point
    ) THEN
      RAISE EXCEPTION 'no award rate exists for % · L% pay point % · % — correct the mapping before confirming',
        m.stream, m.classification_level, m.pay_point, m.employment_type;
    END IF;
    UPDATE public.schads_worker_mapping
       SET status='confirmed', confirmed_by=v_uid, confirmed_at=now(), updated_at=now()
     WHERE id=p_id;
  ELSE
    UPDATE public.schads_worker_mapping
       SET status='provisional', confirmed_by=NULL, confirmed_at=NULL, updated_at=now()
     WHERE id=p_id;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (m.tenant_id, v_uid,
            CASE WHEN p_confirm THEN 'schads_mapping_confirmed' ELSE 'schads_mapping_unconfirmed' END,
            'schads_worker_mapping', p_id,
            jsonb_build_object('stream', m.stream, 'level', m.classification_level,
                               'pay_point', m.pay_point, 'employment_type', m.employment_type));
  RETURN jsonb_build_object('status', CASE WHEN p_confirm THEN 'confirmed' ELSE 'provisional' END);
END; $$;
REVOKE ALL ON FUNCTION public.confirm_worker_mapping(uuid,boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.confirm_worker_mapping(uuid,boolean) TO authenticated;
