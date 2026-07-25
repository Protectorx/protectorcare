-- Let tenant managers advance feedback/complaint submissions through a lifecycle (the public
-- feedback form writes via the service role; there was no staff UPDATE path). SECURITY DEFINER so it
-- only ever touches status + resolved_at, never the body/PII. Mirrors form_submission_transition.

CREATE OR REPLACE FUNCTION public.feedback_submission_resolve(_id uuid, _status text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_row public.feedback_submissions;
BEGIN
  SELECT * INTO v_row FROM public.feedback_submissions WHERE id = _id;
  IF v_row.id IS NULL THEN RAISE EXCEPTION 'not found'; END IF;
  IF NOT (v_row.tenant_id = public.get_user_tenant_id(v_uid)
      AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role))) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _status NOT IN ('new','in_review','resolved','closed') THEN RAISE EXCEPTION 'invalid status'; END IF;
  UPDATE public.feedback_submissions
     SET status = _status,
         resolved_at = CASE WHEN _status IN ('resolved','closed') THEN now() ELSE NULL END,
         updated_at = now()
   WHERE id = _id;
END; $$;
GRANT EXECUTE ON FUNCTION public.feedback_submission_resolve(uuid, text) TO authenticated;
