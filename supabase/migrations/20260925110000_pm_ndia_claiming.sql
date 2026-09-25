-- PLAN-MANAGER NDIA CLAIMING — the plan-management firm claims from the NDIA itself.
--
-- A plan-management firm is an independent business: it claims plan-managed supports from the NDIA
-- under ITS OWN NDIS registration, receives the NDIA's payment, and pays the provider. PRTCAS is not
-- the provider of record for these claims and takes no fee on them. Everything here is scoped to the
-- PM entity (business_entities.entity_type = 'plan_management') through its owner/admin members.
--
-- Lodgement follows the path the platform already uses for NDIA claims: claims are drafted and
-- validated here, exported as the NDIA bulk payment request file (uploaded by the firm in the myplace
-- provider portal — live B2B lodgement is gated on Services Australia vendor registration, see
-- supabase/functions/submit-proda-claims), and the NDIA's per-line outcome is imported back.
--
--   approved PM invoice ── pm_draft_ndia_claims ──▶ draft ──▶ exported ──▶ paid | partial | rejected
--                                                   │                      (pm_record_ndia_outcomes)
--                                                   └──▶ cancelled (pm_cancel_ndia_claim)
--
-- Price caps are enforced when a claim is drafted (ndis.papl_catalogue via ndis_price_cap: the cap
-- in force on the delivery date, national rate unless a line says remote / very_remote) — the NDIA would reject an over-cap line anyway, and a plan
-- manager must not pay a provider above the Pricing Arrangements.

-- ── 1. export batches ────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.pm_ndia_claim_batches (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id    uuid NOT NULL REFERENCES public.business_entities(id) ON DELETE CASCADE,
  batch_number text NOT NULL,
  line_count   integer NOT NULL CHECK (line_count > 0),
  total        numeric(12,2) NOT NULL,
  exported_by  uuid NOT NULL,
  exported_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_id, batch_number)
);

-- ── 2. claims ────────────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.pm_ndia_claims (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_id           uuid NOT NULL REFERENCES public.business_entities(id) ON DELETE CASCADE,
  tenant_id           uuid NOT NULL,                       -- tenant of the invoice/participant rows
  invoice_id          uuid NOT NULL REFERENCES public.invoices(id) ON DELETE RESTRICT,
  participant_id      uuid NOT NULL REFERENCES public.clients(id) ON DELETE RESTRICT,
  claim_reference     text NOT NULL CHECK (length(claim_reference) BETWEEN 1 AND 50),
  support_item_number text NOT NULL,
  delivered_from      date NOT NULL,
  delivered_to        date NOT NULL,
  quantity            numeric(10,2),
  hours               numeric(10,2),
  unit_price          numeric(10,2) NOT NULL CHECK (unit_price >= 0),
  total               numeric(12,2) NOT NULL CHECK (total >= 0),
  gst_code            text NOT NULL DEFAULT 'P2' CHECK (gst_code IN ('P1','P2','P5')),
  claim_type          text NOT NULL DEFAULT '' CHECK (claim_type IN ('','CANC','REPW','TRAN','NF2F','THLT','IRSS')),
  cancellation_reason text,
  provider_abn        text,
  price_cap           numeric(10,2),                        -- cap in force when drafted; NULL = item has no cap
  status              text NOT NULL DEFAULT 'draft'
                      CHECK (status IN ('draft','exported','paid','partial','rejected','cancelled')),
  batch_id            uuid REFERENCES public.pm_ndia_claim_batches(id),
  payment_amount      numeric(12,2),
  reject_code         text,
  reject_reason       text,
  outcome_at          timestamptz,
  cancelled_reason    text,
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity_id, claim_reference),
  CONSTRAINT pnc_dates CHECK (delivered_to >= delivered_from),
  CONSTRAINT pnc_qty_or_hours CHECK ((quantity IS NOT NULL AND quantity > 0) <> (hours IS NOT NULL AND hours > 0)),
  CONSTRAINT pnc_within_cap CHECK (price_cap IS NULL OR unit_price <= price_cap),
  CONSTRAINT pnc_exported_has_batch CHECK (status IN ('draft','cancelled') OR batch_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS pnc_entity_status_idx ON public.pm_ndia_claims (entity_id, status);
CREATE INDEX IF NOT EXISTS pnc_invoice_idx ON public.pm_ndia_claims (invoice_id);

CREATE TABLE IF NOT EXISTS public.pm_ndia_claim_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  claim_id    uuid NOT NULL REFERENCES public.pm_ndia_claims(id) ON DELETE CASCADE,
  from_status text,
  to_status   text NOT NULL,
  detail      jsonb,
  actor       uuid,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS pnce_claim_idx ON public.pm_ndia_claim_events (claim_id);

COMMENT ON TABLE public.pm_ndia_claims IS
  'NDIA claims lodged by an independent plan-management firm under its own registration. Written only via pm_draft_ndia_claims / pm_export_ndia_claims / pm_record_ndia_outcomes / pm_cancel_ndia_claim.';

-- Status history is written by trigger so no path can move a claim silently.
CREATE OR REPLACE FUNCTION public.tg_pm_ndia_claim_event()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.pm_ndia_claim_events (claim_id, from_status, to_status, actor) VALUES (NEW.id, NULL, NEW.status, auth.uid());
  ELSIF NEW.status IS DISTINCT FROM OLD.status THEN
    NEW.updated_at := now();
    INSERT INTO public.pm_ndia_claim_events (claim_id, from_status, to_status, detail, actor)
    VALUES (NEW.id, OLD.status, NEW.status,
            jsonb_strip_nulls(jsonb_build_object('reject_code', NEW.reject_code, 'reject_reason', NEW.reject_reason,
                                                 'payment_amount', NEW.payment_amount, 'cancelled_reason', NEW.cancelled_reason)),
            auth.uid());
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_pm_ndia_claim_event() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS pm_ndia_claim_event_ins ON public.pm_ndia_claims;
CREATE TRIGGER pm_ndia_claim_event_ins AFTER INSERT ON public.pm_ndia_claims FOR EACH ROW EXECUTE FUNCTION public.tg_pm_ndia_claim_event();
DROP TRIGGER IF EXISTS pm_ndia_claim_event_upd ON public.pm_ndia_claims;
CREATE TRIGGER pm_ndia_claim_event_upd BEFORE UPDATE ON public.pm_ndia_claims FOR EACH ROW EXECUTE FUNCTION public.tg_pm_ndia_claim_event();

-- ── 3. RLS: the firm's own members read; nobody writes directly ─────────────────────────────────
-- The firm is independent, so umbrella (PRTCAS) staff get no read policy on its claims.
ALTER TABLE public.pm_ndia_claims        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pm_ndia_claim_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.pm_ndia_claim_events  ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS pnc_member_read ON public.pm_ndia_claims;
CREATE POLICY pnc_member_read ON public.pm_ndia_claims FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = pm_ndia_claims.entity_id AND m.user_id = auth.uid() AND m.active));
DROP POLICY IF EXISTS pncb_member_read ON public.pm_ndia_claim_batches;
CREATE POLICY pncb_member_read ON public.pm_ndia_claim_batches FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = pm_ndia_claim_batches.entity_id AND m.user_id = auth.uid() AND m.active));
DROP POLICY IF EXISTS pnce_member_read ON public.pm_ndia_claim_events;
CREATE POLICY pnce_member_read ON public.pm_ndia_claim_events FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.pm_ndia_claims c JOIN public.business_entity_members m ON m.entity_id = c.entity_id
                 WHERE c.id = pm_ndia_claim_events.claim_id AND m.user_id = auth.uid() AND m.active));

REVOKE INSERT, UPDATE, DELETE ON public.pm_ndia_claims, public.pm_ndia_claim_batches, public.pm_ndia_claim_events FROM anon, authenticated;
REVOKE ALL ON public.pm_ndia_claims, public.pm_ndia_claim_batches, public.pm_ndia_claim_events FROM anon;

-- ── 4. authority helper ──────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public._is_pm_admin(_entity_id uuid, _uid uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.business_entity_members m
    JOIN public.business_entities b ON b.id = m.entity_id
    WHERE m.entity_id = _entity_id AND m.user_id = _uid AND m.active AND m.role IN ('owner','admin')
      AND b.entity_type = 'plan_management' AND b.status = 'active'
  );
$$;
REVOKE ALL ON FUNCTION public._is_pm_admin(uuid, uuid) FROM public, anon, authenticated;

-- ── 5. draft claims for an approved invoice ──────────────────────────────────────────────────────
-- _lines: [{support_item_number, delivered_from, delivered_to, quantity|hours, unit_price,
--           geography? (national|remote|very_remote), gst_code?, claim_type?, cancellation_reason?}]
-- Refuses: invoice not approved by this firm, participant not engaged for plan management, an
-- invoice that already has live (non-rejected, non-cancelled) claims, lines over the price cap,
-- and lines that together claim more than the invoice total.
CREATE OR REPLACE FUNCTION public.pm_draft_ndia_claims(_invoice_id uuid, _lines jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE
  v_uid uuid := auth.uid(); r public.pm_invoice_reviews%ROWTYPE; v_inv record; v_line jsonb; v_n integer := 0;
  v_qty numeric; v_hours numeric; v_unit numeric; v_line_total numeric; v_sum numeric := 0; v_cap numeric;
  v_item text; v_from date; v_to date; v_seq integer; v_ref_base text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  SELECT * INTO r FROM public.pm_invoice_reviews WHERE invoice_id = _invoice_id;
  IF r.id IS NULL THEN RAISE EXCEPTION 'invoice_not_found'; END IF;
  IF NOT public._is_pm_admin(r.entity_id, v_uid) THEN RAISE EXCEPTION 'not_authorised'; END IF;
  IF r.decision <> 'approved' THEN RAISE EXCEPTION 'invoice_not_approved'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.participant_engagements pe
                  WHERE pe.entity_id = r.entity_id AND pe.participant_id = r.participant_id
                    AND pe.service_kind = 'pm' AND pe.status = 'active') THEN
    RAISE EXCEPTION 'participant_not_engaged';
  END IF;
  IF jsonb_typeof(_lines) <> 'array' OR jsonb_array_length(_lines) = 0 THEN RAISE EXCEPTION 'no_lines'; END IF;

  -- One live claim set per invoice; re-claiming is allowed once every earlier line was rejected or cancelled.
  PERFORM 1 FROM public.invoices WHERE id = _invoice_id FOR UPDATE;
  IF EXISTS (SELECT 1 FROM public.pm_ndia_claims WHERE invoice_id = _invoice_id AND status NOT IN ('rejected','cancelled')) THEN
    RAISE EXCEPTION 'already_claimed';
  END IF;

  SELECT i.id, i.tenant_id, i.total, i.invoice_number, pr.provider_abn
    INTO v_inv
    FROM public.invoices i
    LEFT JOIN public.pm_invoice_intake pr ON pr.invoice_id = i.id
   WHERE i.id = _invoice_id;

  v_ref_base := left(regexp_replace(coalesce(v_inv.invoice_number, left(_invoice_id::text, 8)), '[^A-Za-z0-9-]', '', 'g'), 40);
  SELECT count(*) INTO v_seq FROM public.pm_ndia_claims WHERE invoice_id = _invoice_id;

  FOR v_line IN SELECT * FROM jsonb_array_elements(_lines) LOOP
    v_item  := nullif(btrim(v_line->>'support_item_number'), '');
    v_from  := (v_line->>'delivered_from')::date;
    v_to    := coalesce((v_line->>'delivered_to')::date, v_from);
    v_qty   := nullif(v_line->>'quantity', '')::numeric;
    v_hours := nullif(v_line->>'hours', '')::numeric;
    v_unit  := (v_line->>'unit_price')::numeric;
    IF v_item IS NULL OR v_from IS NULL OR v_unit IS NULL THEN RAISE EXCEPTION 'line_incomplete'; END IF;
    IF (coalesce(v_qty,0) > 0) = (coalesce(v_hours,0) > 0) THEN RAISE EXCEPTION 'quantity_or_hours'; END IF;

    -- National PAPL catalogue (point-in-time, geography-aware) — the same source every other claim
    -- path validates against. A NULL cap is a quotable / unit-priced item.
    IF NOT EXISTS (SELECT 1 FROM ndis.papl_catalogue c
                    WHERE c.item_number = v_item AND c.effective_from <= v_from
                      AND (c.effective_to IS NULL OR c.effective_to >= v_from)) THEN
      RAISE EXCEPTION 'unknown_support_item:%', v_item;
    END IF;
    v_cap := public.ndis_price_cap(v_item, coalesce(nullif(v_line->>'geography', ''), 'national'), v_from);
    IF v_cap IS NOT NULL AND v_unit > v_cap THEN RAISE EXCEPTION 'over_price_cap:%:%', v_item, v_cap; END IF;

    v_line_total := round(coalesce(v_qty, v_hours) * v_unit, 2);
    v_sum := v_sum + v_line_total;
    v_seq := v_seq + 1;

    INSERT INTO public.pm_ndia_claims (
      entity_id, tenant_id, invoice_id, participant_id, claim_reference, support_item_number,
      delivered_from, delivered_to, quantity, hours, unit_price, total, gst_code, claim_type,
      cancellation_reason, provider_abn, price_cap, created_by)
    VALUES (
      r.entity_id, v_inv.tenant_id, _invoice_id, r.participant_id, v_ref_base || '-' || v_seq, v_item,
      v_from, v_to, v_qty, v_hours, v_unit, v_line_total, coalesce(nullif(v_line->>'gst_code',''), 'P2'),
      coalesce(v_line->>'claim_type', ''), nullif(v_line->>'cancellation_reason', ''), v_inv.provider_abn, v_cap, v_uid);
    v_n := v_n + 1;
  END LOOP;

  IF v_sum > coalesce(v_inv.total, 0) + 0.01 THEN RAISE EXCEPTION 'claims_exceed_invoice:%:%', v_sum, v_inv.total; END IF;
  RETURN v_n;
END; $$;
REVOKE ALL ON FUNCTION public.pm_draft_ndia_claims(uuid, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.pm_draft_ndia_claims(uuid, jsonb) TO authenticated;

-- ── 6. export: mark drafts exported and hand back the bulk-file rows ─────────────────────────────
-- Returns the full NDIS numbers the NDIA file needs — decrypted only here, only for the firm's
-- owners/admins, and every export is written to audit_logs.
CREATE OR REPLACE FUNCTION public.pm_export_ndia_claims(_entity_id uuid, _claim_ids uuid[])
RETURNS TABLE(batch_number text, claim_id uuid, registration_number text, ndis_number text, delivered_from date,
              delivered_to date, support_item_number text, claim_reference text, quantity numeric, hours numeric,
              unit_price numeric, gst_code text, claim_type text, cancellation_reason text, provider_abn text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_reg text; v_batch uuid; v_num text; v_count integer; v_total numeric; v_tenant uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  IF NOT public._is_pm_admin(_entity_id, v_uid) THEN RAISE EXCEPTION 'not_authorised'; END IF;
  SELECT nullif(btrim(ndis_registration_id), '') , tenant_id INTO v_reg, v_tenant FROM public.business_entities WHERE id = _entity_id;
  IF v_reg IS NULL THEN RAISE EXCEPTION 'registration_number_missing'; END IF;
  IF _claim_ids IS NULL OR cardinality(_claim_ids) = 0 THEN RAISE EXCEPTION 'no_claims'; END IF;

  PERFORM 1 FROM public.pm_ndia_claims WHERE id = ANY(_claim_ids) FOR UPDATE;
  IF EXISTS (SELECT 1 FROM unnest(_claim_ids) x(id)
              WHERE NOT EXISTS (SELECT 1 FROM public.pm_ndia_claims c WHERE c.id = x.id AND c.entity_id = _entity_id AND c.status = 'draft')) THEN
    RAISE EXCEPTION 'claims_not_exportable';
  END IF;
  IF EXISTS (SELECT 1 FROM public.pm_ndia_claims c JOIN public.clients p ON p.id = c.participant_id
              WHERE c.id = ANY(_claim_ids) AND p.ndis_number_enc IS NULL) THEN
    RAISE EXCEPTION 'participant_ndis_number_missing';
  END IF;

  SELECT count(*), sum(total) INTO v_count, v_total FROM public.pm_ndia_claims WHERE id = ANY(_claim_ids);
  v_num := 'PMC-' || to_char(now() AT TIME ZONE 'Australia/Sydney', 'YYYYMMDD') || '-'
           || lpad(((SELECT count(*) FROM public.pm_ndia_claim_batches WHERE entity_id = _entity_id) + 1)::text, 4, '0');
  INSERT INTO public.pm_ndia_claim_batches (entity_id, batch_number, line_count, total, exported_by)
  VALUES (_entity_id, v_num, v_count, v_total, v_uid) RETURNING id INTO v_batch;
  UPDATE public.pm_ndia_claims SET status = 'exported', batch_id = v_batch WHERE id = ANY(_claim_ids);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_tenant, v_uid, 'pm_ndia_claim_export', 'pm_ndia_claims',
          jsonb_build_object('entity_id', _entity_id, 'batch', v_num, 'lines', v_count, 'ndis_numbers_decrypted', true));

  RETURN QUERY
  SELECT v_num, c.id, v_reg, pgp_sym_decrypt(p.ndis_number_enc, public._pii_key()), c.delivered_from, c.delivered_to,
         c.support_item_number, c.claim_reference, c.quantity, c.hours, c.unit_price, c.gst_code, c.claim_type,
         c.cancellation_reason, c.provider_abn
    FROM public.pm_ndia_claims c JOIN public.clients p ON p.id = c.participant_id
   WHERE c.id = ANY(_claim_ids)
   ORDER BY c.claim_reference;
END; $$;
REVOKE ALL ON FUNCTION public.pm_export_ndia_claims(uuid, uuid[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.pm_export_ndia_claims(uuid, uuid[]) TO authenticated;

-- ── 7. import the NDIA's per-line outcome ────────────────────────────────────────────────────────
-- _outcomes: [{claim_reference, status: paid|partial|rejected, amount?, reject_code?, reject_reason?}]
-- Only EXPORTED claims of this firm are updated; anything else is reported back as unmatched.
CREATE OR REPLACE FUNCTION public.pm_record_ndia_outcomes(_entity_id uuid, _outcomes jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); o jsonb; v_status text; v_id uuid; v_matched integer := 0; v_unmatched jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  IF NOT public._is_pm_admin(_entity_id, v_uid) THEN RAISE EXCEPTION 'not_authorised'; END IF;
  IF jsonb_typeof(_outcomes) <> 'array' THEN RAISE EXCEPTION 'invalid_outcomes'; END IF;

  FOR o IN SELECT * FROM jsonb_array_elements(_outcomes) LOOP
    v_status := o->>'status';
    IF v_status NOT IN ('paid','partial','rejected') THEN
      v_unmatched := v_unmatched || jsonb_build_array(o->>'claim_reference');
      CONTINUE;
    END IF;
    UPDATE public.pm_ndia_claims
       SET status = v_status,
           payment_amount = CASE WHEN v_status = 'rejected' THEN 0 ELSE coalesce(nullif(o->>'amount','')::numeric, total) END,
           reject_code = nullif(o->>'reject_code',''),
           reject_reason = nullif(o->>'reject_reason',''),
           outcome_at = now()
     WHERE entity_id = _entity_id AND claim_reference = o->>'claim_reference' AND status = 'exported'
     RETURNING id INTO v_id;
    IF v_id IS NULL THEN v_unmatched := v_unmatched || jsonb_build_array(o->>'claim_reference');
    ELSE v_matched := v_matched + 1; END IF;
    v_id := NULL;
  END LOOP;
  RETURN jsonb_build_object('matched', v_matched, 'unmatched', v_unmatched);
END; $$;
REVOKE ALL ON FUNCTION public.pm_record_ndia_outcomes(uuid, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.pm_record_ndia_outcomes(uuid, jsonb) TO authenticated;

-- ── 8. cancel a draft, or close a rejected line that won't be re-claimed ─────────────────────────
CREATE OR REPLACE FUNCTION public.pm_cancel_ndia_claim(_claim_id uuid, _reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); c public.pm_ndia_claims%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF public.current_user_is_auditor() THEN RAISE EXCEPTION 'read_only'; END IF;
  SELECT * INTO c FROM public.pm_ndia_claims WHERE id = _claim_id FOR UPDATE;
  IF c.id IS NULL THEN RAISE EXCEPTION 'claim_not_found'; END IF;
  IF NOT public._is_pm_admin(c.entity_id, v_uid) THEN RAISE EXCEPTION 'not_authorised'; END IF;
  IF c.status NOT IN ('draft','rejected') THEN RAISE EXCEPTION 'not_cancellable'; END IF;
  IF coalesce(btrim(_reason), '') = '' THEN RAISE EXCEPTION 'reason_required'; END IF;
  UPDATE public.pm_ndia_claims SET status = 'cancelled', cancelled_reason = btrim(_reason) WHERE id = _claim_id;
END; $$;
REVOKE ALL ON FUNCTION public.pm_cancel_ndia_claim(uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.pm_cancel_ndia_claim(uuid, text) TO authenticated;

-- ── 9. reads ─────────────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_pm_ndia_claims(_entity_id uuid)
RETURNS TABLE(id uuid, invoice_id uuid, invoice_number text, participant_name text, provider_name text,
              claim_reference text, support_item_number text, delivered_from date, delivered_to date,
              quantity numeric, hours numeric, unit_price numeric, total numeric, price_cap numeric, status text,
              batch_number text, exported_at timestamptz, payment_amount numeric, reject_code text,
              reject_reason text, outcome_at timestamptz, created_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = _entity_id AND m.user_id = auth.uid() AND m.active) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT c.id, c.invoice_id, i.invoice_number, p.name, pi.provider_name, c.claim_reference, c.support_item_number,
         c.delivered_from, c.delivered_to, c.quantity, c.hours, c.unit_price, c.total, c.price_cap, c.status,
         b.batch_number, b.exported_at, c.payment_amount, c.reject_code, c.reject_reason, c.outcome_at, c.created_at
    FROM public.pm_ndia_claims c
    JOIN public.invoices i ON i.id = c.invoice_id
    JOIN public.clients p ON p.id = c.participant_id
    LEFT JOIN public.pm_invoice_intake pi ON pi.invoice_id = c.invoice_id
    LEFT JOIN public.pm_ndia_claim_batches b ON b.id = c.batch_id
   WHERE c.entity_id = _entity_id
   ORDER BY c.created_at DESC
   LIMIT 1000;
END; $$;
REVOKE ALL ON FUNCTION public.get_pm_ndia_claims(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_pm_ndia_claims(uuid) TO authenticated;

-- ── 10. who the plan manager pays ────────────────────────────────────────────────────────────────
-- Commercial rule: when the support was delivered by a PRTCAS SUBCONTRACTOR, the invoice is PRTCAS's
-- (source_type 'subcontractor_claim'): the plan manager pays PRTCAS, and PRTCAS retains its umbrella
-- fee and remits the balance to the subcontractor (review_subcontractor_claim → provider_remittances).
-- For any other provider the plan manager pays the provider in full and PRTCAS takes nothing. The
-- plan manager's own NDIA claiming never applies a fee in either case.
CREATE OR REPLACE FUNCTION public.get_pm_invoice_payees(_entity_id uuid)
RETURNS TABLE(invoice_id uuid, via_prtcas_subcontractor boolean, payee_name text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = _entity_id AND m.user_id = auth.uid() AND m.active) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT r.invoice_id,
         coalesce(i.source_type = 'subcontractor_claim', false),
         CASE WHEN i.source_type = 'subcontractor_claim' THEN t.name ELSE coalesce(pi.provider_name, p.entity_name) END
    FROM public.pm_invoice_reviews r
    JOIN public.invoices i ON i.id = r.invoice_id
    LEFT JOIN public.tenants t ON t.id = i.tenant_id
    LEFT JOIN public.pm_invoice_intake pi ON pi.invoice_id = i.id
    LEFT JOIN ndis.providers p ON p.id = r.provider_id
   WHERE r.entity_id = _entity_id;
END; $$;
REVOKE ALL ON FUNCTION public.get_pm_invoice_payees(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_pm_invoice_payees(uuid) TO authenticated;
