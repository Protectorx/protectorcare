-- A PRTCAS SUBCONTRACTOR MUST BILL THROUGH PRTCAS — never a plan manager directly.
--
-- Commercial rule: when the provider is on PRTCAS's subcontractor list, PRTCAS takes its umbrella fee
-- (flat 18%) and the subcontractor is paid the balance. That only happens if the money flows through
-- PRTCAS: the subcontractor invoices PRTCAS, PRTCAS invoices the plan manager (invoice source_type
-- 'subcontractor_claim', raised by review_subcontractor_claim), the plan manager pays PRTCAS.
--
-- If a subcontractor sends its invoice straight to a plan manager, the plan manager must not approve,
-- pay or NDIA-claim it — it is sent back to be billed through PRTCAS. Independent providers (not on
-- the subcontractor list) are unaffected: the plan manager pays them in full and PRTCAS takes nothing.
--
-- Enforced in the database, not the UI: triggers on the approval and payment-run tables (so the
-- existing record_pm_invoice_decision / create_pm_payment_batch paths are covered without being
-- rewritten) and a check in pm_draft_ndia_claims.

-- ── 1. is this invoice a subcontractor billing a plan manager directly? ───────────────────────────
-- A subcontractor = an active provider business entity of the invoice's (umbrella) tenant, matched by
-- the provider record on the review/intake or by ABN. PRTCAS's own invoice for subcontracted work
-- (source_type 'subcontractor_claim') is the legitimate route and never counts as direct.
CREATE OR REPLACE FUNCTION public._pm_invoice_direct_subcontractor(_invoice_id uuid)
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  RETURN (
  SELECT b.id
    FROM public.invoices i
    LEFT JOIN public.pm_invoice_reviews r ON r.invoice_id = i.id
    LEFT JOIN public.pm_invoice_intake pi ON pi.invoice_id = i.id
    JOIN public.business_entities b
      ON b.tenant_id = i.tenant_id AND b.entity_type = 'provider' AND b.status = 'active'
     AND (
           (b.provider_id IS NOT NULL AND b.provider_id IN (r.provider_id, pi.matched_provider_id))
        OR (nullif(regexp_replace(coalesce(b.abn, ''), '\D', '', 'g'), '') IS NOT NULL
            AND regexp_replace(coalesce(b.abn, ''), '\D', '', 'g') = regexp_replace(coalesce(pi.provider_abn, ''), '\D', '', 'g'))
         )
   WHERE i.id = _invoice_id
     AND i.source_type IS DISTINCT FROM 'subcontractor_claim'
   LIMIT 1
  );
END; $$;
REVOKE ALL ON FUNCTION public._pm_invoice_direct_subcontractor(uuid) FROM public, anon, authenticated;

-- ── 2. approval: a direct subcontractor invoice can be rejected/queried, never approved ────────────
CREATE OR REPLACE FUNCTION public.tg_pm_review_subcontractor_redirect()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF NEW.decision = 'approved' AND NEW.decision IS DISTINCT FROM OLD.decision
     AND public._pm_invoice_direct_subcontractor(NEW.invoice_id) IS NOT NULL THEN
    RAISE EXCEPTION 'subcontractor_must_bill_via_prtcas'
      USING HINT = 'This provider is a PRTCAS subcontractor: it must invoice PRTCAS, and PRTCAS invoices the plan manager.';
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_pm_review_subcontractor_redirect() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS pm_review_subcontractor_redirect ON public.pm_invoice_reviews;
CREATE TRIGGER pm_review_subcontractor_redirect BEFORE UPDATE OF decision ON public.pm_invoice_reviews
  FOR EACH ROW EXECUTE FUNCTION public.tg_pm_review_subcontractor_redirect();

-- ── 3. payment: never into a payment run (covers anything approved before this rule) ──────────────
CREATE OR REPLACE FUNCTION public.tg_pm_payment_subcontractor_redirect()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF public._pm_invoice_direct_subcontractor(NEW.invoice_id) IS NOT NULL THEN
    RAISE EXCEPTION 'subcontractor_must_bill_via_prtcas'
      USING HINT = 'This provider is a PRTCAS subcontractor: pay PRTCAS against PRTCAS''s invoice, not the subcontractor.';
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_pm_payment_subcontractor_redirect() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS pm_payment_subcontractor_redirect ON public.pm_payment_batch_items;
CREATE TRIGGER pm_payment_subcontractor_redirect BEFORE INSERT ON public.pm_payment_batch_items
  FOR EACH ROW EXECUTE FUNCTION public.tg_pm_payment_subcontractor_redirect();

-- ── 4. NDIA claim: not for a direct subcontractor invoice ────────────────────────────────────────
-- Claim rows are only ever inserted by pm_draft_ndia_claims; a row trigger keeps that function
-- untouched and still refuses.
CREATE OR REPLACE FUNCTION public.tg_pm_claim_subcontractor_redirect()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF public._pm_invoice_direct_subcontractor(NEW.invoice_id) IS NOT NULL THEN
    RAISE EXCEPTION 'subcontractor_must_bill_via_prtcas';
  END IF;
  RETURN NEW;
END; $$;
REVOKE ALL ON FUNCTION public.tg_pm_claim_subcontractor_redirect() FROM public, anon, authenticated;
DROP TRIGGER IF EXISTS pm_claim_subcontractor_redirect ON public.pm_ndia_claims;
CREATE TRIGGER pm_claim_subcontractor_redirect BEFORE INSERT ON public.pm_ndia_claims
  FOR EACH ROW EXECUTE FUNCTION public.tg_pm_claim_subcontractor_redirect();

-- ── 5. tell the plan manager up front ────────────────────────────────────────────────────────────
-- get_pm_invoice_payees gains must_bill_via_prtcas so the UI can hide Approve / Pay / Claim and offer
-- "send back" instead. (Return type changes, so drop and recreate.)
DROP FUNCTION IF EXISTS public.get_pm_invoice_payees(uuid);
CREATE FUNCTION public.get_pm_invoice_payees(_entity_id uuid)
RETURNS TABLE(invoice_id uuid, via_prtcas_subcontractor boolean, payee_name text, must_bill_via_prtcas boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.business_entity_members m WHERE m.entity_id = _entity_id AND m.user_id = auth.uid() AND m.active) THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT r.invoice_id,
         coalesce(i.source_type = 'subcontractor_claim', false),
         CASE WHEN i.source_type = 'subcontractor_claim' THEN t.name ELSE coalesce(pi.provider_name, p.entity_name) END,
         public._pm_invoice_direct_subcontractor(r.invoice_id) IS NOT NULL
    FROM public.pm_invoice_reviews r
    JOIN public.invoices i ON i.id = r.invoice_id
    LEFT JOIN public.tenants t ON t.id = i.tenant_id
    LEFT JOIN public.pm_invoice_intake pi ON pi.invoice_id = i.id
    LEFT JOIN ndis.providers p ON p.id = r.provider_id
   WHERE r.entity_id = _entity_id;
END; $$;
REVOKE ALL ON FUNCTION public.get_pm_invoice_payees(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_pm_invoice_payees(uuid) TO authenticated;
