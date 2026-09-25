-- JOB BOARD — cross-servicing between PRTCAS subcontractors (Desktop design handoff).
--
-- Business rules (handoff README → Tenancy & Role Model):
--   * A subcontractor sees only the clients it onboarded. Cross-servicing happens ONLY through the
--     job board, with the client's consent.
--   * Every listing must be approved by the client's SUPPORT COORDINATOR before it reaches the board.
--     Nothing is offered while a listing is pending — the board is not a place to ask permission.
--   * An approved listing is offered to every eligible subcontractor at once; the first to accept
--     takes it, and the other offers close. Subcontractors see the service and the suburb, never the
--     participant's identity, until they accept.
--   * Accepting creates the provider allocation (ndis.provider_allocations). The existing
--     tg_sync_mirror_allocation trigger then creates the mirror client in the subcontractor's own
--     tenant, so the client appears under "My clients" and delivery bills through PRTCAS as usual.
--
-- All writes go through the SECURITY DEFINER functions below; the tables grant authenticated users
-- read access to their own tenant only (PRTCAS staff) and no direct writes.

-- ── 1. listings ──────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.job_board_listings (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,  -- participant's (PRTCAS) tenant
  participant_id       uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
  source               text NOT NULL CHECK (source IN ('client_request','family_request','provider_cannot_deliver','coordinator','staff')),
  source_request_id    uuid,                              -- portal_requests / service_change_requests row, when converted
  service_summary      text NOT NULL CHECK (length(btrim(service_summary)) BETWEEN 3 AND 200),
  service_type         text,
  frequency            text CHECK (frequency IN ('one_off','weekly','fortnightly','monthly')),
  hours_per_visit      numeric(5,2) CHECK (hours_per_visit IS NULL OR (hours_per_visit > 0 AND hours_per_visit <= 24)),
  starts_on            date,
  suburb               text,                              -- the only location a subcontractor sees pre-accept
  funding_note         text,
  details              text,
  exclude_entity_id    uuid REFERENCES public.business_entities(id),  -- e.g. the subcontractor the client is moving from
  status               text NOT NULL DEFAULT 'pending_approval'
                       CHECK (status IN ('pending_approval','open','filled','rejected','withdrawn')),
  raised_by            uuid NOT NULL,
  raised_at            timestamptz NOT NULL DEFAULT now(),
  decided_by           uuid,
  decided_at           timestamptz,
  decision_notes       text,
  consent_confirmed_at timestamptz,
  respond_by           date,
  filled_by_entity_id  uuid REFERENCES public.business_entities(id),
  filled_at            timestamptz,
  -- Backstop for the function-level rules: nothing is open without an SC decision and consent.
  CONSTRAINT jbl_open_needs_approval CHECK (
    status IN ('pending_approval','withdrawn')
    OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)
  ),
  CONSTRAINT jbl_open_needs_consent CHECK (
    status NOT IN ('open','filled') OR consent_confirmed_at IS NOT NULL
  ),
  CONSTRAINT jbl_filled_has_entity CHECK (
    status <> 'filled' OR (filled_by_entity_id IS NOT NULL AND filled_at IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS jbl_tenant_status_idx ON public.job_board_listings (tenant_id, status);
CREATE INDEX IF NOT EXISTS jbl_participant_idx ON public.job_board_listings (participant_id);

COMMENT ON TABLE public.job_board_listings IS
  'Cross-servicing requests for a participant. Must be approved by the participant''s support coordinator (with consent confirmed) before any subcontractor is offered it. Written only via raise_job_listing / decide_job_listing / respond_job_offer.';

-- ── 2. offers ────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.job_board_offers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id   uuid NOT NULL REFERENCES public.job_board_listings(id) ON DELETE CASCADE,
  tenant_id    uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  entity_id    uuid NOT NULL REFERENCES public.business_entities(id) ON DELETE CASCADE,
  status       text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered','accepted','declined','withdrawn')),
  offered_at   timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  responded_by uuid,
  UNIQUE (listing_id, entity_id)
);
CREATE INDEX IF NOT EXISTS jbo_entity_idx ON public.job_board_offers (entity_id, status);
-- At most one accepted offer per listing, whatever path writes it.
CREATE UNIQUE INDEX IF NOT EXISTS jbo_one_accept_uidx ON public.job_board_offers (listing_id) WHERE status = 'accepted';

-- ── 3. RLS: PRTCAS staff read their tenant; nobody writes directly ───────────────────────────────
ALTER TABLE public.job_board_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_board_offers   ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS jbl_staff_read ON public.job_board_listings;
CREATE POLICY jbl_staff_read ON public.job_board_listings FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_tenant_staff(auth.uid()));

DROP POLICY IF EXISTS jbo_staff_read ON public.job_board_offers;
CREATE POLICY jbo_staff_read ON public.job_board_offers FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()) AND public.is_tenant_staff(auth.uid()));

REVOKE INSERT, UPDATE, DELETE ON public.job_board_listings FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.job_board_offers   FROM anon, authenticated;
REVOKE ALL ON public.job_board_listings FROM anon;
REVOKE ALL ON public.job_board_offers   FROM anon;

-- ── 4. authority helpers (internal) ──────────────────────────────────────────────────────────────
-- The participant's support coordinator: an active coordinator assignment in the participant's
-- tenant, or an active member of the support-coordination entity engaged to the participant.
CREATE OR REPLACE FUNCTION public._is_participant_coordinator(_participant_id uuid, _uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
  SELECT EXISTS (
      SELECT 1 FROM public.coordinator_assignments ca
      JOIN public.clients c ON c.id = ca.client_id
      WHERE ca.client_id = _participant_id AND ca.user_id = _uid AND ca.is_active
        AND ca.tenant_id = c.tenant_id
    ) OR EXISTS (
      SELECT 1 FROM public.participant_engagements pe
      JOIN public.business_entity_members m ON m.entity_id = pe.entity_id
      WHERE pe.participant_id = _participant_id AND pe.service_kind = 'sc' AND pe.status = 'active'
        AND m.user_id = _uid AND m.active
    );
$$;
REVOKE ALL ON FUNCTION public._is_participant_coordinator(uuid, uuid) FROM public, anon, authenticated;

-- The subcontractor (provider entity) the caller owns/administers that is allocated to the participant.
CREATE OR REPLACE FUNCTION public._allocated_provider_entity(_participant_id uuid, _uid uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
  SELECT b.id FROM public.business_entity_members m
  JOIN public.business_entities b ON b.id = m.entity_id AND b.entity_type = 'provider'
  JOIN ndis.provider_allocations a ON a.provider_id = b.provider_id
       AND a.participant_id = _participant_id AND a.status = 'active'
  WHERE m.user_id = _uid AND m.active AND m.role IN ('owner','admin')
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public._allocated_provider_entity(uuid, uuid) FROM public, anon, authenticated;

-- ── 5. raise ─────────────────────────────────────────────────────────────────────────────────────
-- Anyone responsible for the participant may RAISE a listing: PRTCAS staff, the participant's
-- coordinator, or the subcontractor currently serving them (a service it can't deliver). Raising
-- never offers anything — the coordinator decides.
CREATE OR REPLACE FUNCTION public.raise_job_listing(
  _participant_id uuid,
  _service_summary text,
  _frequency text DEFAULT NULL,
  _hours_per_visit numeric DEFAULT NULL,
  _starts_on date DEFAULT NULL,
  _service_type text DEFAULT NULL,
  _funding_note text DEFAULT NULL,
  _details text DEFAULT NULL,
  _source text DEFAULT NULL,
  _source_request_id uuid DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE
  v_uid uuid := auth.uid(); v_tenant uuid; v_suburb text; v_source text; v_exclude uuid; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  SELECT tenant_id, city INTO v_tenant, v_suburb FROM public.clients
   WHERE id = _participant_id AND deleted_at IS NULL;
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'participant_not_found'; END IF;

  v_exclude := public._allocated_provider_entity(_participant_id, v_uid);
  IF public._is_participant_coordinator(_participant_id, v_uid) THEN
    v_source := coalesce(_source, 'coordinator');
  ELSIF public.get_user_tenant_id(v_uid) = v_tenant AND public.is_tenant_staff(v_uid) THEN
    v_source := coalesce(_source, 'staff');
  ELSIF v_exclude IS NOT NULL THEN
    v_source := 'provider_cannot_deliver';   -- a subcontractor can only raise what it can't deliver
  ELSE
    RAISE EXCEPTION 'not_authorised';
  END IF;
  IF v_source NOT IN ('client_request','family_request','provider_cannot_deliver','coordinator','staff') THEN
    RAISE EXCEPTION 'invalid_source';
  END IF;
  IF _frequency IS NOT NULL AND _frequency NOT IN ('one_off','weekly','fortnightly','monthly') THEN
    RAISE EXCEPTION 'invalid_frequency';
  END IF;

  INSERT INTO public.job_board_listings (
    tenant_id, participant_id, source, source_request_id, service_summary, service_type, frequency,
    hours_per_visit, starts_on, suburb, funding_note, details, exclude_entity_id, raised_by)
  VALUES (v_tenant, _participant_id, v_source, _source_request_id, btrim(_service_summary), _service_type,
    _frequency, _hours_per_visit, _starts_on, v_suburb, _funding_note, _details, v_exclude, v_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.raise_job_listing(uuid,text,text,numeric,date,text,text,text,text,uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.raise_job_listing(uuid,text,text,numeric,date,text,text,text,text,uuid) TO authenticated;

-- ── 6. coordinator decision ──────────────────────────────────────────────────────────────────────
-- Only the participant's coordinator decides. Approval requires the coordinator to confirm the
-- participant consented to a different subcontractor, then offers the listing to every eligible
-- subcontractor in the participant's tenant (active, provisioned, not excluded, not already serving).
CREATE OR REPLACE FUNCTION public.decide_job_listing(
  _listing_id uuid, _approve boolean, _consent_confirmed boolean DEFAULT false,
  _notes text DEFAULT NULL, _respond_days integer DEFAULT 3
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); l public.job_board_listings%ROWTYPE; v_offers integer := 0;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  SELECT * INTO l FROM public.job_board_listings WHERE id = _listing_id FOR UPDATE;
  IF l.id IS NULL THEN RAISE EXCEPTION 'listing_not_found'; END IF;
  IF NOT public._is_participant_coordinator(l.participant_id, v_uid) THEN RAISE EXCEPTION 'not_coordinator'; END IF;
  IF l.status <> 'pending_approval' THEN RAISE EXCEPTION 'already_decided'; END IF;

  IF NOT _approve THEN
    IF coalesce(btrim(_notes), '') = '' THEN RAISE EXCEPTION 'reason_required'; END IF;
    UPDATE public.job_board_listings
       SET status = 'rejected', decided_by = v_uid, decided_at = now(), decision_notes = btrim(_notes)
     WHERE id = _listing_id;
    RETURN jsonb_build_object('status', 'rejected', 'offers', 0);
  END IF;

  IF NOT coalesce(_consent_confirmed, false) THEN RAISE EXCEPTION 'consent_required'; END IF;
  IF _respond_days IS NULL OR _respond_days NOT BETWEEN 1 AND 14 THEN RAISE EXCEPTION 'invalid_respond_days'; END IF;

  UPDATE public.job_board_listings
     SET status = 'open', decided_by = v_uid, decided_at = now(), decision_notes = nullif(btrim(_notes), ''),
         consent_confirmed_at = now(), respond_by = (now() AT TIME ZONE 'Australia/Sydney')::date + _respond_days
   WHERE id = _listing_id;

  INSERT INTO public.job_board_offers (listing_id, tenant_id, entity_id)
  SELECT l.id, l.tenant_id, b.id
    FROM public.business_entities b
   WHERE b.tenant_id = l.tenant_id AND b.entity_type = 'provider' AND b.status = 'active'
     AND b.provider_id IS NOT NULL AND b.own_tenant_id IS NOT NULL
     AND b.id IS DISTINCT FROM l.exclude_entity_id
     AND NOT EXISTS (SELECT 1 FROM ndis.provider_allocations a
                      WHERE a.provider_id = b.provider_id AND a.participant_id = l.participant_id AND a.status = 'active')
  ON CONFLICT (listing_id, entity_id) DO NOTHING;
  GET DIAGNOSTICS v_offers = ROW_COUNT;
  RETURN jsonb_build_object('status', 'open', 'offers', v_offers);
END; $$;
REVOKE ALL ON FUNCTION public.decide_job_listing(uuid,boolean,boolean,text,integer) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.decide_job_listing(uuid,boolean,boolean,text,integer) TO authenticated;

-- ── 7. coordinator queue ─────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_job_board_approvals()
RETURNS TABLE(id uuid, participant_id uuid, participant_name text, source text, service_summary text,
              frequency text, hours_per_visit numeric, starts_on date, suburb text, funding_note text,
              details text, status text, raised_at timestamptz, raised_by_name text, decided_at timestamptz,
              decision_notes text, respond_by date, offers integer, filled_by text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT l.id, l.participant_id, c.name, l.source, l.service_summary, l.frequency, l.hours_per_visit,
         l.starts_on, l.suburb, l.funding_note, l.details, l.status, l.raised_at, p.full_name,
         l.decided_at, l.decision_notes, l.respond_by,
         (SELECT count(*)::int FROM public.job_board_offers o WHERE o.listing_id = l.id),
         coalesce(fb.trading_name, fb.legal_name)
    FROM public.job_board_listings l
    JOIN public.clients c ON c.id = l.participant_id
    LEFT JOIN public.profiles p ON p.id = l.raised_by
    LEFT JOIN public.business_entities fb ON fb.id = l.filled_by_entity_id
   WHERE public._is_participant_coordinator(l.participant_id, v_uid)
     AND (l.status = 'pending_approval' OR l.raised_at > now() - interval '90 days')
   ORDER BY (l.status = 'pending_approval') DESC, l.raised_at DESC
   LIMIT 200;
END; $$;
REVOKE ALL ON FUNCTION public.get_job_board_approvals() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_job_board_approvals() TO authenticated;

-- ── 8. subcontractor board ───────────────────────────────────────────────────────────────────────
-- Offers to the caller's subcontractor. No participant identity until the offer is accepted.
CREATE OR REPLACE FUNCTION public.get_my_job_offers()
RETURNS TABLE(offer_id uuid, listing_id uuid, offer_status text, listing_status text, service_summary text,
              service_type text, frequency text, hours_per_visit numeric, starts_on date, suburb text,
              funding_note text, details text, approved_by_name text, approved_at timestamptz,
              respond_by date, others_notified integer, participant_name text, offered_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT o.id, l.id,
         CASE WHEN o.status = 'offered' AND l.respond_by < (now() AT TIME ZONE 'Australia/Sydney')::date
              THEN 'expired' ELSE o.status END,
         l.status, l.service_summary, l.service_type, l.frequency, l.hours_per_visit, l.starts_on,
         l.suburb, l.funding_note, l.details, dp.full_name, l.decided_at, l.respond_by,
         (SELECT count(*)::int - 1 FROM public.job_board_offers o2 WHERE o2.listing_id = l.id),
         CASE WHEN o.status = 'accepted' THEN c.name END,
         o.offered_at
    FROM public.job_board_offers o
    JOIN public.job_board_listings l ON l.id = o.listing_id
    JOIN public.clients c ON c.id = l.participant_id
    LEFT JOIN public.profiles dp ON dp.id = l.decided_by
   WHERE EXISTS (SELECT 1 FROM public.business_entity_members m
                  WHERE m.entity_id = o.entity_id AND m.user_id = v_uid AND m.active AND m.role IN ('owner','admin'))
   ORDER BY (o.status = 'offered') DESC, o.offered_at DESC
   LIMIT 100;
END; $$;
REVOKE ALL ON FUNCTION public.get_my_job_offers() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_my_job_offers() TO authenticated;

-- ── 9. respond ───────────────────────────────────────────────────────────────────────────────────
-- First accept wins (the listing row lock serialises concurrent accepts). Accepting allocates the
-- participant to the subcontractor's provider; the mirror client follows via trigger.
CREATE OR REPLACE FUNCTION public.respond_job_offer(_offer_id uuid, _accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','ndis','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); o public.job_board_offers%ROWTYPE; l public.job_board_listings%ROWTYPE;
        v_provider uuid; v_estatus text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  SELECT * INTO o FROM public.job_board_offers WHERE id = _offer_id;
  IF o.id IS NULL THEN RAISE EXCEPTION 'offer_not_found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.business_entity_members m
                  WHERE m.entity_id = o.entity_id AND m.user_id = v_uid AND m.active AND m.role IN ('owner','admin')) THEN
    RAISE EXCEPTION 'not_authorised';
  END IF;

  SELECT * INTO l FROM public.job_board_listings WHERE id = o.listing_id FOR UPDATE;
  SELECT * INTO o FROM public.job_board_offers WHERE id = _offer_id FOR UPDATE;
  IF o.status <> 'offered' THEN RAISE EXCEPTION 'offer_closed'; END IF;

  IF NOT _accept THEN
    UPDATE public.job_board_offers SET status = 'declined', responded_at = now(), responded_by = v_uid WHERE id = o.id;
    RETURN jsonb_build_object('status', 'declined');
  END IF;

  IF l.status <> 'open' THEN RAISE EXCEPTION 'listing_closed'; END IF;
  IF l.respond_by < (now() AT TIME ZONE 'Australia/Sydney')::date THEN RAISE EXCEPTION 'offer_expired'; END IF;
  SELECT provider_id, status INTO v_provider, v_estatus FROM public.business_entities WHERE id = o.entity_id;
  IF v_provider IS NULL OR v_estatus <> 'active' THEN RAISE EXCEPTION 'subcontractor_not_active'; END IF;

  UPDATE public.job_board_offers SET status = 'accepted', responded_at = now(), responded_by = v_uid WHERE id = o.id;
  UPDATE public.job_board_offers SET status = 'withdrawn' WHERE listing_id = l.id AND id <> o.id AND status = 'offered';
  UPDATE public.job_board_listings SET status = 'filled', filled_by_entity_id = o.entity_id, filled_at = now() WHERE id = l.id;

  INSERT INTO ndis.provider_allocations (provider_id, participant_id, allocated_by, status, notes)
  VALUES (v_provider, l.participant_id, v_uid, 'active', 'Job board listing ' || l.id)
  ON CONFLICT (provider_id, participant_id) WHERE (status = 'active') DO NOTHING;

  RETURN jsonb_build_object('status', 'accepted');
END; $$;
REVOKE ALL ON FUNCTION public.respond_job_offer(uuid, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.respond_job_offer(uuid, boolean) TO authenticated;
