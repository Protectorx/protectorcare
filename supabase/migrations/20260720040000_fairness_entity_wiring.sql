-- Fairness engine — wire recommendations & PM invoice review to the engaged business entity, and
-- resolve the invoice -> provider link (fairness-memo flag #4).
--
-- invoice -> provider link: invoices(source_type='client_shift', source_id) -> client_shifts.id ->
-- client_shifts.employee_id -> employees.provider_id. There is NO invoices.provider_id; a provider
-- only touches an invoice through the shift's delivering worker (a subcontractor when the employee
-- has provider_id set). invoice -> participant is client_shifts.client_id.
--
-- "Affiliated" for conflict purposes = ndis.provider_affiliations.category IN ('umbrella_self',
-- 'marketplace') — a related-party provider (the umbrella itself, or an umbrella marketplace
-- provider). 'external' is independent and not a conflict.

-- ── flag #4: invoice -> provider resolver ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.resolve_invoice_provider(_invoice_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT e.provider_id
  FROM public.invoices i
  JOIN public.client_shifts cs ON cs.id = i.source_id
  JOIN public.employees e ON e.id = cs.employee_id
  WHERE i.id = _invoice_id AND i.source_type = 'client_shift'
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.resolve_invoice_provider(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resolve_invoice_provider(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.is_provider_affiliated(_provider_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT EXISTS (
    SELECT 1 FROM ndis.provider_affiliations a
    WHERE a.provider_id = _provider_id AND a.category IN ('umbrella_self','marketplace')
  );
$$;
REVOKE ALL ON FUNCTION public.is_provider_affiliated(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.is_provider_affiliated(uuid) TO authenticated;

-- ── (1) sc_recommendations -> engaged SC entity ───────────────────────────────────────────────────
ALTER TABLE public.sc_recommendations ADD COLUMN IF NOT EXISTS entity_id uuid REFERENCES public.business_entities(id);
CREATE INDEX IF NOT EXISTS sc_reco_entity_idx ON public.sc_recommendations (entity_id);

-- Stamp each recommendation with the SC business entity engaged with the participant, so fairness
-- metrics and the entity portal can roll up per-entity. Best-effort: leaves entity_id null if the
-- participant has no active SC engagement yet (recommendation can precede formal engagement).
CREATE OR REPLACE FUNCTION public.set_sc_recommendation_entity()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
BEGIN
  IF NEW.entity_id IS NULL THEN
    SELECT pe.entity_id INTO NEW.entity_id
    FROM public.participant_engagements pe
    WHERE pe.participant_id = NEW.participant_id AND pe.service_kind = 'sc' AND pe.status = 'active'
    LIMIT 1;
  END IF;
  RETURN NEW;
END; $$;
-- Trigger function is never REST-callable — revoke direct execute (defence in depth).
REVOKE ALL ON FUNCTION public.set_sc_recommendation_entity() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS set_sc_recommendation_entity ON public.sc_recommendations;
CREATE TRIGGER set_sc_recommendation_entity BEFORE INSERT ON public.sc_recommendations
  FOR EACH ROW EXECUTE FUNCTION public.set_sc_recommendation_entity();

-- ── (2) pm_invoice_reviews -> engaged PM entity ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.pm_invoice_reviews (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL,
  invoice_id           uuid NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
  participant_id       uuid,
  entity_id            uuid REFERENCES public.business_entities(id),
  provider_id          uuid,
  provider_affiliated  boolean NOT NULL DEFAULT false,
  decision             text NOT NULL DEFAULT 'pending',   -- pending | approved | rejected | queried
  reasoning            text,
  reviewer_id          uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  decided_at           timestamptz,
  UNIQUE (invoice_id)
);
ALTER TABLE public.pm_invoice_reviews ENABLE ROW LEVEL SECURITY;
-- Tenant staff read/write; PM entity members read their own entity's reviews. Member decisions go
-- through record_pm_invoice_decision (definer), so members need no direct write.
DROP POLICY IF EXISTS pmr_staff_all ON public.pm_invoice_reviews;
CREATE POLICY pmr_staff_all ON public.pm_invoice_reviews FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
DROP POLICY IF EXISTS pmr_member_read ON public.pm_invoice_reviews;
CREATE POLICY pmr_member_read ON public.pm_invoice_reviews FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = pm_invoice_reviews.entity_id AND m.user_id = auth.uid() AND m.active));

-- Idempotently create the review row for a client_shift invoice, resolving participant / engaged PM
-- entity / provider / affiliation. Returns the review id, or null if the invoice is not a
-- client_shift invoice or has no PM engaged with the participant.
CREATE OR REPLACE FUNCTION public.ensure_pm_invoice_review(_invoice_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_tenant uuid; v_participant uuid; v_entity uuid; v_provider uuid; v_affiliated boolean; v_id uuid;
BEGIN
  SELECT id INTO v_id FROM public.pm_invoice_reviews WHERE invoice_id = _invoice_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  SELECT i.tenant_id, cs.client_id INTO v_tenant, v_participant
  FROM public.invoices i JOIN public.client_shifts cs ON cs.id = i.source_id
  WHERE i.id = _invoice_id AND i.source_type = 'client_shift';
  IF v_participant IS NULL THEN RETURN NULL; END IF;

  SELECT pe.entity_id INTO v_entity FROM public.participant_engagements pe
  WHERE pe.participant_id = v_participant AND pe.service_kind = 'pm' AND pe.status = 'active' LIMIT 1;
  IF v_entity IS NULL THEN RETURN NULL; END IF;

  v_provider := public.resolve_invoice_provider(_invoice_id);
  v_affiliated := COALESCE(public.is_provider_affiliated(v_provider), false);

  INSERT INTO public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, provider_id, provider_affiliated)
  VALUES (v_tenant, _invoice_id, v_participant, v_entity, v_provider, v_affiliated)
  ON CONFLICT (invoice_id) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN SELECT id INTO v_id FROM public.pm_invoice_reviews WHERE invoice_id = _invoice_id; END IF;
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.ensure_pm_invoice_review(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.ensure_pm_invoice_review(uuid) TO authenticated;

-- PM member (or tenant staff) records a decision. Blind-review guard: approving an AFFILIATED
-- provider's invoice requires a written reason (a disclosure), mirroring the SC 3-option disclosure.
CREATE OR REPLACE FUNCTION public.record_pm_invoice_decision(_invoice_id uuid, _decision text, _reasoning text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_rev public.pm_invoice_reviews; v_is_member boolean; v_is_staff boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _decision NOT IN ('approved','rejected','queried','pending') THEN RAISE EXCEPTION 'invalid decision'; END IF;
  PERFORM public.ensure_pm_invoice_review(_invoice_id);
  SELECT * INTO v_rev FROM public.pm_invoice_reviews WHERE invoice_id = _invoice_id;
  IF v_rev.id IS NULL THEN RAISE EXCEPTION 'no PM review for this invoice'; END IF;

  v_is_member := EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = v_rev.entity_id AND m.user_id = v_uid AND m.active);
  v_is_staff := (public.get_user_tenant_id(v_uid) = v_rev.tenant_id
    AND (public.has_role(v_uid,'manager'::app_role) OR public.has_role(v_uid,'company_admin'::app_role) OR public.has_role(v_uid,'platform_admin'::app_role)));
  IF NOT (v_is_member OR v_is_staff) THEN RAISE EXCEPTION 'not authorised for this invoice'; END IF;

  IF _decision = 'approved' AND v_rev.provider_affiliated AND COALESCE(length(btrim(_reasoning)), 0) < 20 THEN
    RAISE EXCEPTION 'approving an affiliated provider invoice requires a written disclosure (min 20 chars)';
  END IF;

  UPDATE public.pm_invoice_reviews
  SET decision = _decision, reasoning = _reasoning, reviewer_id = v_uid, decided_at = now()
  WHERE id = v_rev.id;
END; $$;
REVOKE ALL ON FUNCTION public.record_pm_invoice_decision(uuid,text,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_pm_invoice_decision(uuid,text,text) TO authenticated;

-- ── (3) richer scoped participant data for the entity portal ──────────────────────────────────────
-- One participant's summary — ONLY if engaged with an entity the caller is an active member of.
CREATE OR REPLACE FUNCTION public.get_entity_participant_detail(_participant_id uuid)
RETURNS TABLE (
  participant_id uuid, participant_name text, service_kind text,
  plan_type text, plan_status text, plan_start date, plan_end date, total_budget numeric,
  upcoming_shifts bigint
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  WITH mine AS (
    SELECT pe.participant_id, pe.service_kind
    FROM public.business_entity_members m
    JOIN public.participant_engagements pe ON pe.entity_id = m.entity_id AND pe.status = 'active'
    WHERE m.user_id = auth.uid() AND m.active AND pe.participant_id = _participant_id
  )
  SELECT c.id, c.name, mine.service_kind,
         cp.plan_type, cp.status, cp.plan_start_date, cp.plan_end_date, cp.total_budget,
         (SELECT count(*) FROM public.client_shifts s
            WHERE s.client_id = c.id AND s.shift_date >= now()::date AND s.status IN ('scheduled','approved')) AS upcoming_shifts
  FROM mine
  JOIN public.clients c ON c.id = mine.participant_id
  LEFT JOIN LATERAL (
    SELECT plan_type, status, plan_start_date, plan_end_date, total_budget
    FROM public.care_plans p WHERE p.client_id = c.id
    ORDER BY p.plan_start_date DESC NULLS LAST LIMIT 1
  ) cp ON true;
$$;
REVOKE ALL ON FUNCTION public.get_entity_participant_detail(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_entity_participant_detail(uuid) TO authenticated;

-- PM member's invoice-review queue: reviews for participants engaged with the caller's PM entity.
CREATE OR REPLACE FUNCTION public.get_pm_invoice_queue()
RETURNS TABLE (
  review_id uuid, invoice_id uuid, invoice_number text, invoice_total numeric,
  participant_name text, provider_name text, provider_affiliated boolean, decision text, created_at timestamptz
) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $$
  SELECT r.id, r.invoice_id, i.invoice_number, i.total,
         c.name, p.entity_name, r.provider_affiliated, r.decision, r.created_at
  FROM public.pm_invoice_reviews r
  JOIN public.business_entity_members m ON m.entity_id = r.entity_id AND m.user_id = auth.uid() AND m.active
  JOIN public.invoices i ON i.id = r.invoice_id
  LEFT JOIN public.clients c ON c.id = r.participant_id
  LEFT JOIN ndis.providers p ON p.id = r.provider_id
  ORDER BY (r.decision = 'pending') DESC, r.created_at DESC;
$$;
REVOKE ALL ON FUNCTION public.get_pm_invoice_queue() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_pm_invoice_queue() TO authenticated;
