-- Fairness Engine — SAFE foundation only. Reconciled with the real schema:
--  * providers/provider_affiliations live in the `ndis` schema (spec assumed public) — NOT touched here.
--  * NO REVOKE on providers (would break the app). NO business_entities parallel model (see review notes).
--  * uses audit_logs (not audit_log); no postgis; affiliation of an option comes from the options JSON.

DO $$ BEGIN
  CREATE TYPE public.firewall_mode AS ENUM ('standard','affiliation_opt_out','quarantined_coordination');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS firewall_mode public.firewall_mode NOT NULL DEFAULT 'standard';
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS firewall_mode_set_at timestamptz;
ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS firewall_mode_set_by uuid;

CREATE OR REPLACE FUNCTION public.set_firewall_mode(_client_id uuid, _mode public.firewall_mode)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  IF NOT EXISTS (SELECT 1 FROM public.clients c WHERE c.id = _client_id AND c.tenant_id = v_tenant) THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  UPDATE public.clients SET firewall_mode = _mode, firewall_mode_set_at = now(), firewall_mode_set_by = v_uid WHERE id = _client_id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (v_tenant, v_uid, 'firewall_mode_changed', 'client', _client_id, jsonb_build_object('mode', _mode));
END; $$;
REVOKE ALL ON FUNCTION public.set_firewall_mode(uuid, public.firewall_mode) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_firewall_mode(uuid, public.firewall_mode) TO authenticated;

CREATE TABLE IF NOT EXISTS public.conflict_disclosures (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  participant_id  uuid NOT NULL,
  disclosure_type text NOT NULL,
  provider_id     uuid,
  context_ref     uuid,
  disclosure_text text NOT NULL,
  shown_at        timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  acknowledged_via text,
  witnessed_by    uuid,
  created_by      uuid
);
ALTER TABLE public.conflict_disclosures ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conflict_disclosures FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cd_staff_read ON public.conflict_disclosures;
CREATE POLICY cd_staff_read ON public.conflict_disclosures FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));
CREATE INDEX IF NOT EXISTS cd_participant_idx ON public.conflict_disclosures (participant_id, shown_at DESC);

CREATE OR REPLACE FUNCTION public.record_conflict_disclosure(
  _participant_id uuid, _disclosure_type text, _disclosure_text text,
  _provider_id uuid DEFAULT NULL, _context_ref uuid DEFAULT NULL, _acknowledged_via text DEFAULT NULL
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  INSERT INTO public.conflict_disclosures (tenant_id, participant_id, disclosure_type, provider_id, context_ref, disclosure_text, acknowledged_at, acknowledged_via, created_by)
  VALUES (v_tenant, _participant_id, _disclosure_type, _provider_id, _context_ref, _disclosure_text,
          CASE WHEN _acknowledged_via IS NOT NULL THEN now() ELSE NULL END, _acknowledged_via, v_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
REVOKE ALL ON FUNCTION public.record_conflict_disclosure(uuid,text,text,uuid,uuid,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_conflict_disclosure(uuid,text,text,uuid,uuid,text) TO authenticated;

CREATE TABLE IF NOT EXISTS public.sc_recommendations (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                  uuid NOT NULL,
  coordinator_id             uuid NOT NULL,
  participant_id             uuid NOT NULL,
  service_type               text NOT NULL,
  service_category           text,
  options                    jsonb NOT NULL,
  options_reasoning          text NOT NULL,
  excluded_options_note      text,
  affiliated_options_count   int NOT NULL DEFAULT 0,
  disclosure_shown           boolean NOT NULL DEFAULT false,
  disclosure_shown_at        timestamptz,
  participant_selected_provider_id uuid,
  participant_selected_at    timestamptz,
  participant_selection_method text,
  sampled_for_audit          boolean NOT NULL DEFAULT false,
  audit_finding              text,
  audit_reviewed_at          timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sc_min_three_options CHECK (jsonb_array_length(options) >= 3)
);
ALTER TABLE public.sc_recommendations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sc_recommendations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS scr_staff_all ON public.sc_recommendations;
CREATE POLICY scr_staff_all ON public.sc_recommendations FOR ALL TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)))
  WITH CHECK (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
CREATE INDEX IF NOT EXISTS scr_participant_idx ON public.sc_recommendations (tenant_id, participant_id, created_at DESC);

CREATE OR REPLACE FUNCTION public.enforce_sc_three_option_rule()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public'
AS $$
DECLARE v_distinct int; v_affiliated int;
BEGIN
  IF jsonb_array_length(NEW.options) < 3 THEN RAISE EXCEPTION 'recommendation_needs_at_least_3_options'; END IF;
  SELECT COUNT(DISTINCT (o->>'provider_id')) INTO v_distinct FROM jsonb_array_elements(NEW.options) o;
  IF v_distinct < 3 THEN RAISE EXCEPTION 'three_options_must_be_distinct_providers'; END IF;
  SELECT COUNT(*) INTO v_affiliated FROM jsonb_array_elements(NEW.options) o WHERE (o->>'is_affiliated')::boolean IS TRUE;
  NEW.affiliated_options_count := v_affiliated;
  IF v_affiliated > 0 AND NOT NEW.disclosure_shown THEN RAISE EXCEPTION 'affiliation_disclosure_required_before_save'; END IF;
  IF length(coalesce(NEW.options_reasoning,'')) < 40 THEN RAISE EXCEPTION 'recommendation_reasoning_too_brief'; END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS enforce_sc_three_options ON public.sc_recommendations;
CREATE TRIGGER enforce_sc_three_options BEFORE INSERT OR UPDATE ON public.sc_recommendations
  FOR EACH ROW EXECUTE FUNCTION public.enforce_sc_three_option_rule();

CREATE TABLE IF NOT EXISTS public.fairness_metrics (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id             uuid NOT NULL,
  entity_type           text NOT NULL,
  period_start          date NOT NULL,
  period_end            date NOT NULL,
  metric_name           text NOT NULL,
  affiliated_value      numeric,
  non_affiliated_value  numeric,
  market_baseline_value numeric,
  delta_pct             numeric,
  alert_threshold       numeric,
  breached              boolean,
  sample_size_affiliated int,
  sample_size_non_affiliated int,
  computed_at           timestamptz NOT NULL DEFAULT now(),
  published_at          timestamptz,
  UNIQUE (tenant_id, entity_type, period_start, metric_name)
);
ALTER TABLE public.fairness_metrics ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fm_staff_read ON public.fairness_metrics;
CREATE POLICY fm_staff_read ON public.fairness_metrics FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid()));

CREATE TABLE IF NOT EXISTS public.fairness_alerts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL,
  metric_id       uuid,
  alert_severity  text NOT NULL,
  alert_message   text NOT NULL,
  detected_at     timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  acknowledged_by uuid,
  resolution      text,
  resolved_at     timestamptz,
  ndis_notified   boolean NOT NULL DEFAULT false
);
ALTER TABLE public.fairness_alerts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fa_staff_read ON public.fairness_alerts;
CREATE POLICY fa_staff_read ON public.fairness_alerts FOR SELECT TO authenticated
  USING (tenant_id = public.get_user_tenant_id(auth.uid())
    AND (public.has_role(auth.uid(),'manager'::app_role) OR public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role)));
