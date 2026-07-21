-- Subcontractor access model, Phase 2c (care delivery — progress notes): let an engaged subcontractor
-- record progress notes against a participant they're actively engaged to, via engagement-gated definer
-- RPCs (RPC-firewall — NO cross-tenant RLS). The note lives in the PARTICIPANT's (umbrella) tenant —
-- single source of truth for the participant's care + billing/oversight — attributed to the
-- subcontractor entity (delivered_by_entity_id) and the caller (author_id).
--
-- Shifts (client_shifts) are deferred: that table has BEFORE regulatory-authorization triggers and is
-- billing-adjacent, so subcontractor-delivered shifts need to engage that authorization machinery
-- deliberately in a follow-up. The delivered_by_entity_id column is added here for that future work.

ALTER TABLE public.client_notes  ADD COLUMN IF NOT EXISTS delivered_by_entity_id uuid;
ALTER TABLE public.client_shifts ADD COLUMN IF NOT EXISTS delivered_by_entity_id uuid;

-- Resolve the caller's entity that is ACTIVELY engaged to the participant (or NULL). The caller must be
-- an active member of that entity, and the entity must have a live PM/SC engagement or provider
-- allocation for the participant — so disengagement immediately removes the ability to log care.
CREATE OR REPLACE FUNCTION public._caller_delivery_entity(_participant_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
  SELECT b.id
  FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id
  WHERE m.user_id = auth.uid() AND m.active
    AND ( EXISTS (SELECT 1 FROM public.participant_engagements pe
                  WHERE pe.entity_id = b.id AND pe.participant_id = _participant_id AND pe.status = 'active')
       OR (b.provider_id IS NOT NULL AND EXISTS (SELECT 1 FROM ndis.provider_allocations a
                  WHERE a.provider_id = b.provider_id AND a.participant_id = _participant_id AND a.status = 'active')) )
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public._caller_delivery_entity(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public._caller_delivery_entity(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.log_participant_note(_participant_id uuid, _content text, _note_type text DEFAULT 'progress')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_entity uuid; v_tenant uuid; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF COALESCE(length(btrim(_content)), 0) < 1 THEN RAISE EXCEPTION 'note content required'; END IF;
  v_entity := public._caller_delivery_entity(_participant_id);
  IF v_entity IS NULL THEN RAISE EXCEPTION 'not_authorised'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'participant_not_found'; END IF;

  INSERT INTO public.client_notes (tenant_id, client_id, author_id, note_type, content, delivered_by_entity_id)
  VALUES (v_tenant, _participant_id, v_uid::text, COALESCE(NULLIF(btrim(_note_type), ''), 'progress'), btrim(_content), v_entity)
  RETURNING id INTO v_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_tenant, v_uid, 'subcontractor_care_note', 'client_notes',
          jsonb_build_object('participant_id', _participant_id, 'entity_id', v_entity, 'note_id', v_id));
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.log_participant_note(uuid, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.log_participant_note(uuid, text, text) TO authenticated;

-- The subcontractor's own care log for a participant (only their entity's notes — the fairness firewall
-- means they never see another subcontractor's notes).
CREATE OR REPLACE FUNCTION public.get_participant_care_log(_participant_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_entity uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  v_entity := public._caller_delivery_entity(_participant_id);
  IF v_entity IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'notes', (SELECT COALESCE(jsonb_agg(to_jsonb(n) ORDER BY n.created_at DESC), '[]'::jsonb)
              FROM (SELECT id, content, note_type, created_at FROM public.client_notes
                    WHERE client_id = _participant_id AND delivered_by_entity_id = v_entity) n)
  );
END; $$;
REVOKE ALL ON FUNCTION public.get_participant_care_log(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_participant_care_log(uuid) TO authenticated;
