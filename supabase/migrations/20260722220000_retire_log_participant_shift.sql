-- Retire the redundant lightweight shift-logging RPC. Subcontractors now roster/deliver shifts
-- NATIVELY against mirror clients in their own tenant (Client Management → shifts → payroll), and the
-- reconciliation stages those native shifts for PRTCAS. The old log_participant_shift wrote a shift
-- into the UMBRELLA tenant — a second, parallel shift path that reconciliation didn't read. Drop it.
-- Progress NOTES (log_participant_note) stay — a quick note from the engaged-participants view is still
-- useful. get_participant_care_log returns notes only.

DROP FUNCTION IF EXISTS public.log_participant_shift(uuid, date, time, time, text, text);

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
