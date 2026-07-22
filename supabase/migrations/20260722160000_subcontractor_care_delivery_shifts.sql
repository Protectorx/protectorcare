-- Subcontractor access model, Phase 2c (care delivery — SHIFTS): let an engaged subcontractor log a
-- DELIVERED shift against a participant they're actively engaged to, via the same engagement-gated
-- definer RPC pattern (RPC-firewall, no cross-tenant RLS). The shift lives in the participant's
-- (umbrella) tenant, attributed to the subcontractor entity.
--
-- Interaction with the client_shifts machinery (verified):
--   * completion_date_check: 'completed' shift must not be future-dated → the RPC rejects unfinished
--     shifts up front so the trigger never fires its exception.
--   * regulatory_check: skips when employee_id IS NULL → we attribute the delivery to the ENTITY, not
--     an umbrella employee (PRTCAS verified the BUSINESS's compliance at onboarding; the subcontractor
--     manages its own workers). No per-worker qualification enforcement here.
--   * lock_shift_pay: no-op on INSERT.
--   * No AFTER trigger consumes budget on insert (budget is commit-at-roster / debit-at-invoice), so
--     this is a delivery RECORD the umbrella authorises + bills later.
--
-- Liability model (unauthorized-subcontractor-wears-cost): the logged shift starts
-- subcontractor_liability=true + authorization_status='pending' — the umbrella authorises + invoices it
-- through the existing flow, which is where funding is resolved.

CREATE OR REPLACE FUNCTION public.log_participant_shift(
  _participant_id uuid, _shift_date date, _start_time time DEFAULT NULL, _end_time time DEFAULT NULL,
  _service_type text DEFAULT NULL, _notes text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_entity uuid; v_client record; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _shift_date IS NULL THEN RAISE EXCEPTION 'shift date required'; END IF;
  -- Must be a finished (past) shift — you log delivery after it happened. Mirrors completion_date_check.
  IF (_shift_date::timestamp + COALESCE(_end_time, _start_time, '00:00'::time)) AT TIME ZONE 'UTC' > now() THEN
    RAISE EXCEPTION 'cannot log a shift that has not finished yet';
  END IF;
  v_entity := public._caller_delivery_entity(_participant_id);
  IF v_entity IS NULL THEN RAISE EXCEPTION 'not_authorised'; END IF;
  SELECT tenant_id, segment INTO v_client FROM public.clients WHERE id = _participant_id AND deleted_at IS NULL;
  IF v_client.tenant_id IS NULL THEN RAISE EXCEPTION 'participant_not_found'; END IF;

  INSERT INTO public.client_shifts (
    tenant_id, client_id, employee_id, shift_date, start_time, end_time, status,
    service_type, notes, created_by, delivered_by_entity_id, subcontractor_liability,
    authorization_status, title, segment)
  VALUES (
    v_client.tenant_id, _participant_id, NULL, _shift_date, _start_time, _end_time, 'completed',
    _service_type, _notes, v_uid::text, v_entity, true,
    'pending', COALESCE(NULLIF(btrim(_service_type), ''), 'Support') || ' (subcontractor)', COALESCE(v_client.segment, 'ndis'))
  RETURNING id INTO v_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_client.tenant_id, v_uid, 'subcontractor_care_shift', 'client_shifts',
          jsonb_build_object('participant_id', _participant_id, 'entity_id', v_entity, 'shift_id', v_id, 'shift_date', _shift_date));
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.log_participant_shift(uuid, date, time, time, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.log_participant_shift(uuid, date, time, time, text, text) TO authenticated;

-- Extend the care log to also return the subcontractor's own delivered shifts for the participant.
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
                    WHERE client_id = _participant_id AND delivered_by_entity_id = v_entity) n),
    'shifts', (SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.shift_date DESC), '[]'::jsonb)
               FROM (SELECT id, shift_date, start_time, end_time, status, service_type, authorization_status
                     FROM public.client_shifts
                     WHERE client_id = _participant_id AND delivered_by_entity_id = v_entity) s)
  );
END; $$;
REVOKE ALL ON FUNCTION public.get_participant_care_log(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_participant_care_log(uuid) TO authenticated;
