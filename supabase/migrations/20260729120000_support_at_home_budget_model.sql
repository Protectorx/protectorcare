-- Support at Home (aged care, from 1 Nov 2025) budget model. Reuses funding_buckets (+ the budget_ledger
-- gate/debit machinery) but adds the SaH-specific mechanics that were missing: QUARTERLY classification
-- budgets, the 10% care-management carve-out, and the $1,000-or-10% carryover cap.
--
-- Rates policy: the classification dollar amounts are national + indexed each July, so they are
-- OPERATOR-LOADED (never invented in code), fail-closed until loaded — same pattern as ndis_price_guide /
-- sah_price_guide / schads. Load from the Dept of Health "Support at Home classifications and budgets"
-- publication (health.gov.au). The 10% care-management and $1k/10% carryover are stable POLICY rules
-- (verified 29 Jul 2026 vs health.gov.au / myagedcare) and are encoded as defaults.

-- ── Participant classification (1..8) on the aged-care care plan ──────────────
ALTER TABLE public.care_plans ADD COLUMN IF NOT EXISTS sah_classification int;
COMMENT ON COLUMN public.care_plans.sah_classification IS 'Support at Home ongoing funding classification (1..8) → quarterly budget via sah_classification_budgets.';

-- ── Operator-loaded classification budget table (national reference data) ─────
CREATE TABLE IF NOT EXISTS public.sah_classification_budgets (
  classification    int  NOT NULL,
  effective_from    date NOT NULL,
  quarterly_budget  numeric NOT NULL,            -- AUD per quarter for this classification
  care_management_pct numeric NOT NULL DEFAULT 10,-- % of the quarterly budget reserved for care management
  source            text,
  verified_at       timestamptz,
  verified_source   text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (classification, effective_from),
  CONSTRAINT sah_classification_range CHECK (classification BETWEEN 1 AND 8)
);
ALTER TABLE public.sah_classification_budgets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sah_class_budget_read ON public.sah_classification_budgets;
CREATE POLICY sah_class_budget_read ON public.sah_classification_budgets FOR SELECT TO authenticated USING (true);
REVOKE INSERT, UPDATE, DELETE ON public.sah_classification_budgets FROM anon, authenticated;  -- loaded via service role

-- ── Provision a participant's quarter budget from their classification ────────
-- Creates two funding_buckets for the quarter: the spendable SERVICE budget (quarterly − care mgmt) and
-- the CARE MANAGEMENT reserve (10%). Deactivates the prior quarter's SaH buckets so the funding gate uses
-- the current quarter. Fail-closed if the classification budget isn't loaded. Idempotent per client+quarter.
CREATE OR REPLACE FUNCTION public.provision_sah_quarter_budget(_client_id uuid, _classification int, _quarter_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_plan uuid;
  v_qbudget numeric;
  v_cmpct numeric;
  v_care numeric;
  v_service numeric;
  v_qend date;
  v_existing int;
BEGIN
  IF v_uid IS NULL OR NOT public.is_tenant_staff(v_uid) THEN RAISE EXCEPTION 'not authorised'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _client_id;
  IF v_tenant IS NULL OR v_tenant <> public.get_user_tenant_id(v_uid) THEN RAISE EXCEPTION 'client not in your organisation'; END IF;

  SELECT quarterly_budget, COALESCE(care_management_pct, 10) INTO v_qbudget, v_cmpct
    FROM public.sah_classification_budgets
   WHERE classification = _classification AND effective_from <= _quarter_start
   ORDER BY effective_from DESC LIMIT 1;
  IF v_qbudget IS NULL THEN
    RAISE EXCEPTION 'No Support at Home budget loaded for classification % effective % — load sah_classification_budgets from health.gov.au first', _classification, _quarter_start;
  END IF;

  v_qend := (_quarter_start + INTERVAL '3 months' - INTERVAL '1 day')::date;
  v_care := round(v_qbudget * v_cmpct / 100.0, 2);
  v_service := round(v_qbudget - v_care, 2);

  SELECT id INTO v_plan FROM public.care_plans
   WHERE client_id = _client_id AND segment = 'aged_care' AND status = 'active'
   ORDER BY created_at DESC LIMIT 1;

  SELECT count(*) INTO v_existing FROM public.funding_buckets
   WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _quarter_start;
  IF v_existing > 0 THEN
    RETURN jsonb_build_object('already_provisioned', true, 'quarter_start', _quarter_start);
  END IF;

  -- Retire the prior quarter's SaH buckets so the active buckets are this quarter's.
  UPDATE public.funding_buckets SET is_active = false, updated_at = now()
   WHERE client_id = _client_id AND category_code IN ('sah_service','sah_care_management') AND is_active = true;

  INSERT INTO public.funding_buckets
    (tenant_id, client_id, care_plan_id, segment, category_name, category_code, allocated_amount, spent_amount, committed_amount, effective_from, effective_until, is_active)
  VALUES
    (v_tenant, _client_id, v_plan, 'aged_care', 'Support at Home — Services', 'sah_service', v_service, 0, 0, _quarter_start, v_qend, true),
    (v_tenant, _client_id, v_plan, 'aged_care', 'Care Management', 'sah_care_management', v_care, 0, 0, _quarter_start, v_qend, true);

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'sah_quarter_provisioned', 'clients', _client_id,
          jsonb_build_object('classification', _classification, 'quarter_start', _quarter_start, 'quarter_end', v_qend,
                             'quarterly_budget', v_qbudget, 'care_management', v_care, 'service_budget', v_service));

  RETURN jsonb_build_object('quarter_start', _quarter_start, 'quarter_end', v_qend, 'classification', _classification,
                            'quarterly_budget', v_qbudget, 'care_management', v_care, 'service_budget', v_service);
END;
$function$;

REVOKE ALL ON FUNCTION public.provision_sah_quarter_budget(uuid, int, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.provision_sah_quarter_budget(uuid, int, date) TO authenticated;

-- ── Quarter carryover: unspent service funds → next quarter, capped $1,000 or 10% ─
-- Carries the from-quarter's UNSPENT service funds (allocated − spent − committed) into the already-
-- provisioned next quarter's service bucket, capped at GREATEST($1,000, 10% of the quarterly budget).
-- Anything above the cap is forfeited (returned to government). Requires the to-quarter to be provisioned.
CREATE OR REPLACE FUNCTION public.sah_carryover(_client_id uuid, _from_quarter_start date, _to_quarter_start date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_alloc numeric; v_spent numeric; v_committed numeric;
  v_unspent numeric; v_qbudget numeric; v_cap numeric; v_carry numeric;
BEGIN
  IF v_uid IS NULL OR NOT public.is_tenant_staff(v_uid) THEN RAISE EXCEPTION 'not authorised'; END IF;
  SELECT tenant_id INTO v_tenant FROM public.clients WHERE id = _client_id;
  IF v_tenant IS NULL OR v_tenant <> public.get_user_tenant_id(v_uid) THEN RAISE EXCEPTION 'client not in your organisation'; END IF;

  SELECT allocated_amount, spent_amount, committed_amount INTO v_alloc, v_spent, v_committed
    FROM public.funding_buckets
   WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _from_quarter_start;
  IF v_alloc IS NULL THEN RAISE EXCEPTION 'No SaH service budget found for the % quarter', _from_quarter_start; END IF;

  v_unspent := GREATEST(0, v_alloc - COALESCE(v_spent,0) - COALESCE(v_committed,0));

  -- Quarterly budget = the from-quarter service + care-management allocation.
  SELECT COALESCE(SUM(allocated_amount),0) INTO v_qbudget FROM public.funding_buckets
   WHERE client_id = _client_id AND category_code IN ('sah_service','sah_care_management') AND effective_from = _from_quarter_start;
  v_cap := GREATEST(1000, round(v_qbudget * 0.10, 2));
  v_carry := LEAST(v_unspent, v_cap);

  UPDATE public.funding_buckets SET allocated_amount = allocated_amount + v_carry, updated_at = now()
   WHERE client_id = _client_id AND category_code = 'sah_service' AND effective_from = _to_quarter_start;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provision the % quarter (provision_sah_quarter_budget) before running carryover', _to_quarter_start;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'sah_carryover', 'clients', _client_id,
          jsonb_build_object('from_quarter', _from_quarter_start, 'to_quarter', _to_quarter_start,
                             'unspent', v_unspent, 'cap', v_cap, 'carried_over', v_carry, 'forfeited', GREATEST(0, v_unspent - v_carry)));

  RETURN jsonb_build_object('unspent', v_unspent, 'cap', v_cap, 'carried_over', v_carry, 'forfeited', GREATEST(0, v_unspent - v_carry));
END;
$function$;

REVOKE ALL ON FUNCTION public.sah_carryover(uuid, date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sah_carryover(uuid, date, date) TO authenticated;
