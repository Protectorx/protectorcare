-- Module 7 Part A — worker shift offers (targeted broadcast, first-accept-wins).
-- A manager broadcasts an open shift to selected workers; the first to accept wins it, the rest expire.
-- Overrides at broadcast time cannot bypass the hard gates enforced here at accept time:
--   HARD BLOCK  first-accept-wins (shift must still be open)
--   HARD BLOCK  approved leave covering the shift date
--   HARD BLOCK  double-booking (an overlapping assigned shift)
--   HARD BLOCK  compliance — a shift-blocking document that is missing/expired for the shift date
--   WARN ONLY   stated unavailability (surfaced in the UI; the worker may still pick up the shift)
-- shift_offers previously had only tenant-wide RLS (any worker could read/write every offer).

-- ── 1. Columns ───────────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.shift_offers
  ADD COLUMN IF NOT EXISTS offered_by  uuid,
  ADD COLUMN IF NOT EXISTS expires_at  timestamptz,
  ADD COLUMN IF NOT EXISTS note        text;
CREATE INDEX IF NOT EXISTS idx_shift_offers_shift ON public.shift_offers(shift_id);
CREATE INDEX IF NOT EXISTS idx_shift_offers_emp_status ON public.shift_offers(offered_to_employee_id, status);

-- ── 2. Worker-scoped RLS: worker reads only own offers; never writes directly (RPCs only) ────────
DROP POLICY IF EXISTS so_worker_read_own ON public.shift_offers;
CREATE POLICY so_worker_read_own ON public.shift_offers AS RESTRICTIVE FOR SELECT TO authenticated
  USING (public.is_tenant_staff(auth.uid()) OR public.my_employee_id() IS NULL OR offered_to_employee_id = public.my_employee_id());

CREATE OR REPLACE FUNCTION public.shift_offers_block_worker_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  -- A worker (has an employee row, not staff) may never write shift_offers directly — responses go
  -- through respond_shift_offer(). Definer RPCs run as owner and bypass this trigger.
  IF public.my_employee_id() IS NOT NULL AND NOT public.is_tenant_staff(auth.uid()) THEN
    RAISE EXCEPTION 'shift offers can only be answered through the accept/decline action';
  END IF;
  RETURN COALESCE(NEW, OLD);
END; $$;
DROP TRIGGER IF EXISTS shift_offers_block_worker_write ON public.shift_offers;
CREATE TRIGGER shift_offers_block_worker_write BEFORE INSERT OR UPDATE OR DELETE ON public.shift_offers
  FOR EACH ROW EXECUTE FUNCTION public.shift_offers_block_worker_write();

-- ── 3. Notification helper ───────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._so_notify(p_tenant uuid, p_user uuid, p_title text, p_msg text, p_type text, p_link text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF p_user IS NULL OR p_tenant IS NULL THEN RETURN; END IF;
  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
    VALUES (p_tenant, p_user, p_title, p_msg, COALESCE(p_type,'info'), p_link);
END; $$;
REVOKE ALL ON FUNCTION public._so_notify(uuid,uuid,text,text,text,text) FROM public, anon, authenticated;

-- ── 4. Broadcast an open shift to selected workers (staff-only) ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.broadcast_shift_offer(p_shift_id uuid, p_employee_ids uuid[], p_note text DEFAULT NULL, p_expires_at timestamptz DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; s public.client_shifts; e uuid; v_user uuid; v_n int := 0; v_when text;
BEGIN
  SELECT * INTO s FROM public.client_shifts WHERE id = p_shift_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'shift not found'; END IF;
  v_tenant := s.tenant_id;
  IF NOT (public.is_tenant_staff(v_uid) AND v_tenant = public.get_user_tenant_id(v_uid)) THEN
    RAISE EXCEPTION 'only tenant staff may broadcast shift offers';
  END IF;
  IF s.employee_id IS NOT NULL OR s.status IN ('cancelled','completed') OR COALESCE(s.is_locked,false) THEN
    RAISE EXCEPTION 'this shift is not open for offers';
  END IF;

  v_when := to_char(s.shift_date, 'FMDay DD Mon') || ' ' || to_char(s.start_time, 'HH24:MI') || '–' || to_char(s.end_time, 'HH24:MI');
  FOREACH e IN ARRAY p_employee_ids LOOP
    -- must be an employee of this tenant; skip if already offered and still pending
    CONTINUE WHEN NOT EXISTS (SELECT 1 FROM public.employees emp WHERE emp.id = e AND emp.tenant_id = v_tenant);
    CONTINUE WHEN EXISTS (SELECT 1 FROM public.shift_offers o WHERE o.shift_id = p_shift_id AND o.offered_to_employee_id = e AND o.status = 'pending');
    INSERT INTO public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status, offered_at, offered_by, note, expires_at)
      VALUES (v_tenant, p_shift_id, e, 'pending', now(), v_uid, p_note, p_expires_at);
    SELECT user_id INTO v_user FROM public.employees WHERE id = e;
    PERFORM public._so_notify(v_tenant, v_user, 'New shift offer',
      format('You''ve been offered a shift: %s. Open the Shift offers tab to accept.', v_when), 'info', '/worker');
    v_n := v_n + 1;
  END LOOP;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (v_tenant, v_uid, 'shift_offer_broadcast', 'client_shift', p_shift_id, jsonb_build_object('offered', v_n));
  RETURN jsonb_build_object('offered', v_n);
END; $$;
REVOKE ALL ON FUNCTION public.broadcast_shift_offer(uuid,uuid[],text,timestamptz) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.broadcast_shift_offer(uuid,uuid[],text,timestamptz) TO authenticated;

-- ── 5. Worker accepts / declines an offer (worker-own; hard gates enforced here) ─────────────────
CREATE OR REPLACE FUNCTION public.respond_shift_offer(p_offer_id uuid, p_accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_emp uuid := public.my_employee_id(); o public.shift_offers; s public.client_shifts;
BEGIN
  SELECT * INTO o FROM public.shift_offers WHERE id = p_offer_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'offer not found'; END IF;
  IF v_emp IS NULL OR o.offered_to_employee_id <> v_emp THEN RAISE EXCEPTION 'this offer is not addressed to you'; END IF;
  IF o.status <> 'pending' THEN RAISE EXCEPTION 'this offer is no longer open (%).', o.status; END IF;
  IF o.expires_at IS NOT NULL AND o.expires_at <= now() THEN
    UPDATE public.shift_offers SET status='expired', responded_at=now() WHERE id=p_offer_id;
    RAISE EXCEPTION 'this offer has expired';
  END IF;

  IF NOT p_accept THEN
    UPDATE public.shift_offers SET status='declined', responded_at=now() WHERE id=p_offer_id;
    PERFORM public._so_notify(o.tenant_id, (SELECT user_id FROM public.employees WHERE id=o.offered_by), 'Shift offer declined',
      'A worker declined a shift offer.', 'info', '/clients');
    RETURN jsonb_build_object('status','declined');
  END IF;

  SELECT * INTO s FROM public.client_shifts WHERE id = o.shift_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'shift not found'; END IF;

  -- HARD GATE 1: first-accept-wins
  IF s.employee_id IS NOT NULL OR s.status IN ('cancelled','completed') OR COALESCE(s.is_locked,false) THEN
    UPDATE public.shift_offers SET status='expired', responded_at=now() WHERE id=p_offer_id;
    RAISE EXCEPTION 'this shift has already been filled';
  END IF;
  -- HARD GATE 2: approved leave
  IF EXISTS (SELECT 1 FROM public.leave_requests l WHERE l.employee_id=v_emp AND l.status='approved'
              AND s.shift_date BETWEEN l.start_date AND l.end_date) THEN
    RAISE EXCEPTION 'you are on approved leave for this date';
  END IF;
  -- HARD GATE 3: double-booking (overlapping assigned shift)
  IF EXISTS (SELECT 1 FROM public.client_shifts c WHERE c.employee_id=v_emp AND c.shift_date=s.shift_date
              AND c.id<>s.id AND c.status NOT IN ('cancelled','sick')
              AND c.start_time < s.end_time AND c.end_time > s.start_time) THEN
    RAISE EXCEPTION 'you already have a shift booked at that time';
  END IF;
  -- HARD GATE 4: compliance — a shift-blocking document missing/expired for the shift date
  IF EXISTS (SELECT 1 FROM public.document_compliance d WHERE d.employee_id=v_emp AND d.blocks_shifts=true
              AND ( d.status IS NULL OR d.status NOT IN ('valid','verified','approved')
                    OR (d.expiry_date IS NOT NULL AND d.expiry_date < s.shift_date) )) THEN
    RAISE EXCEPTION 'a required compliance document is missing or expired — contact your coordinator';
  END IF;

  -- Assign the shift and close the offers.
  UPDATE public.client_shifts SET employee_id=v_emp, status='scheduled', updated_at=now() WHERE id=s.id;
  UPDATE public.shift_offers SET status='accepted', responded_at=now() WHERE id=p_offer_id;
  UPDATE public.shift_offers SET status='expired', responded_at=now()
    WHERE shift_id=s.id AND status='pending' AND id<>p_offer_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (o.tenant_id, v_uid, 'shift_offer_accepted', 'client_shift', s.id, jsonb_build_object('offer_id', p_offer_id, 'employee_id', v_emp));
  PERFORM public._so_notify(o.tenant_id, (SELECT user_id FROM public.employees WHERE id=o.offered_by), 'Shift offer accepted',
    format('%s accepted a shift on %s.', (SELECT full_name FROM public.employees WHERE id=v_emp), to_char(s.shift_date,'FMDay DD Mon')), 'success', '/clients');
  RETURN jsonb_build_object('status','accepted');
END; $$;
REVOKE ALL ON FUNCTION public.respond_shift_offer(uuid,boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.respond_shift_offer(uuid,boolean) TO authenticated;
