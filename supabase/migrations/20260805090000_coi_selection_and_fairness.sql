-- Conflict-of-interest layer: close the participant-choice loop and make the fairness tables real.
--
-- The platform ENFORCES the NDIS 3-option rule at write time (enforce_sc_three_option_rule: ≥3
-- distinct providers, affiliated count stamped, disclosure required when any option is affiliated,
-- reasoning ≥40 chars). What it could not do is DEMONSTRATE fairness after the fact:
--
--   1. sc_recommendations.participant_selected_provider_id / _at / _selection_method were never
--      written by any code path. So the record showed three options were offered and nothing about
--      which one the participant actually chose — precisely the evidence an NDIS audit asks for, and
--      the only way to tell "we offered a fair choice" from "we steered them to our own provider".
--   2. fairness_metrics / fairness_alerts / conflict_disclosures existed with zero rows and no
--      computation job. Tables shaped for an affiliated-vs-baseline comparison that nothing ran.
--
-- This adds the write paths and the computation. No UI decisions are baked in here.

-- ---------------------------------------------------------------------------
-- 1. Participant sees the options they were offered.
-- ---------------------------------------------------------------------------
-- Self-scoped: resolves the caller's own client row, no id parameter to tamper with. Returns the
-- options as offered plus whether each is affiliated, so the portal can show the disclosure honestly.
create or replace function public.get_my_provider_choices()
returns table(
  recommendation_id uuid,
  service_type text,
  service_category text,
  options jsonb,
  options_reasoning text,
  affiliated_options_count integer,
  disclosure_shown boolean,
  created_at timestamp with time zone,
  selected_provider_id uuid,
  selected_at timestamp with time zone,
  selection_method text,
  coordinator_entity text
)
language sql
stable
security definer
set search_path to 'public'
as $function$
  SELECT r.id, r.service_type, r.service_category, r.options, r.options_reasoning,
         r.affiliated_options_count, r.disclosure_shown, r.created_at,
         r.participant_selected_provider_id, r.participant_selected_at, r.participant_selection_method,
         COALESCE(b.trading_name, b.legal_name)
  FROM public.sc_recommendations r
  JOIN public.clients c ON c.id = r.participant_id
  LEFT JOIN public.business_entities b ON b.id = r.entity_id
  WHERE c.user_id = auth.uid() AND c.deleted_at IS NULL
  ORDER BY r.created_at DESC;
$function$;

comment on function public.get_my_provider_choices() is
  'A participant reads the provider options their support coordinator offered them, and their own recorded choice. Self-scoped via clients.user_id = auth.uid() — no id parameter.';

revoke all on function public.get_my_provider_choices() from public;
revoke all on function public.get_my_provider_choices() from anon;
grant execute on function public.get_my_provider_choices() to authenticated;

-- ---------------------------------------------------------------------------
-- 2. Record the choice — by the participant, or by a coordinator on their behalf.
-- ---------------------------------------------------------------------------
-- Most participants will choose over the phone, so a coordinator MUST be able to record it; but the
-- method is stamped so an auditor can tell a self-service choice from a reported one. The chosen
-- provider is validated against the options actually offered — you cannot retro-fit a selection for
-- a provider that was never on the list.
--
-- Selecting an AFFILIATED provider also writes a conflict_disclosures row: that is the acknowledgement
-- trail for "the participant was told we own this provider and chose it anyway".
create or replace function public.record_participant_provider_choice(
  _recommendation_id uuid,
  _provider_id uuid,
  _method text default null
)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE
  v_uid uuid := auth.uid();
  v_rec public.sc_recommendations;
  v_is_participant boolean;
  v_is_coordinator boolean;
  v_offered boolean;
  v_affiliated boolean;
  v_method text;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  SELECT * INTO v_rec FROM public.sc_recommendations WHERE id = _recommendation_id;
  IF v_rec.id IS NULL THEN RAISE EXCEPTION 'recommendation not found'; END IF;

  v_is_participant := EXISTS (
    SELECT 1 FROM public.clients c
    WHERE c.id = v_rec.participant_id AND c.user_id = v_uid AND c.deleted_at IS NULL);

  -- The coordinating entity (active SC engagement) or tenant staff may record a reported choice.
  v_is_coordinator := EXISTS (
    SELECT 1 FROM public.business_entity_members m
    JOIN public.participant_engagements pe ON pe.entity_id = m.entity_id
    WHERE m.user_id = v_uid AND m.active
      AND pe.participant_id = v_rec.participant_id AND pe.service_kind = 'sc' AND pe.status = 'active'
  ) OR (
    public.get_user_tenant_id(v_uid) = v_rec.tenant_id
    AND (public.has_role(v_uid,'manager'::app_role)
      OR public.has_role(v_uid,'company_admin'::app_role)
      OR public.has_role(v_uid,'platform_admin'::app_role))
  );

  IF NOT (v_is_participant OR v_is_coordinator) THEN
    RAISE EXCEPTION 'not authorised for this recommendation' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- The choice must be one of the options that were actually offered.
  SELECT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_rec.options) o
    WHERE (o->>'provider_id')::uuid = _provider_id
  ) INTO v_offered;
  IF NOT v_offered THEN
    RAISE EXCEPTION 'that provider was not one of the options offered to the participant';
  END IF;

  -- Choices are recorded once. Changing one is a new recommendation, not an edit — otherwise the
  -- audit trail can be rewritten after the fact.
  IF v_rec.participant_selected_provider_id IS NOT NULL THEN
    RAISE EXCEPTION 'a choice is already recorded for this recommendation';
  END IF;

  v_method := CASE
    WHEN v_is_participant THEN 'participant_portal'
    WHEN _method IS NOT NULL AND btrim(_method) <> '' THEN btrim(_method)
    ELSE 'recorded_by_coordinator'
  END;

  UPDATE public.sc_recommendations
  SET participant_selected_provider_id = _provider_id,
      participant_selected_at = now(),
      participant_selection_method = v_method
  WHERE id = _recommendation_id;

  v_affiliated := public.is_provider_affiliated(_provider_id);
  IF v_affiliated THEN
    INSERT INTO public.conflict_disclosures (
      tenant_id, participant_id, disclosure_type, provider_id, context_ref,
      disclosure_text, shown_at, acknowledged_at, acknowledged_via, created_by)
    VALUES (
      v_rec.tenant_id, v_rec.participant_id, 'affiliated_provider_selected', _provider_id,
      _recommendation_id,
      'The participant was shown that this provider is related to Protector & Care and selected it from '
        || COALESCE(jsonb_array_length(v_rec.options), 0) || ' options offered.',
      COALESCE(v_rec.disclosure_shown_at, now()), now(), v_method, v_uid);
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_rec.tenant_id, v_uid, 'participant_provider_choice', 'sc_recommendations',
          jsonb_build_object('recommendation_id', _recommendation_id, 'provider_id', _provider_id,
                             'method', v_method, 'affiliated', v_affiliated));
END;
$function$;

comment on function public.record_participant_provider_choice(uuid, uuid, text) is
  'Records which offered provider the participant chose. Callable by the participant (method participant_portal) or their engaged SC / tenant staff (recorded_by_coordinator) so a phone choice can be captured, with the method stamped for audit. Validates the provider was actually offered; write-once; an affiliated choice also writes a conflict_disclosures acknowledgement.';

revoke all on function public.record_participant_provider_choice(uuid, uuid, text) from public;
revoke all on function public.record_participant_provider_choice(uuid, uuid, text) from anon;
grant execute on function public.record_participant_provider_choice(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. The coordinator's own recommendation history.
-- ---------------------------------------------------------------------------
create or replace function public.get_my_sc_recommendations()
returns table(
  recommendation_id uuid,
  participant_id uuid,
  participant_name text,
  service_type text,
  service_category text,
  options_count integer,
  affiliated_options_count integer,
  disclosure_shown boolean,
  options_reasoning text,
  ai_quality_verdict text,
  ai_quality_score numeric,
  selected_provider_id uuid,
  selected_provider_name text,
  selected_affiliated boolean,
  selected_at timestamp with time zone,
  selection_method text,
  created_at timestamp with time zone
)
language sql
stable
security definer
set search_path to 'public', 'ndis'
as $function$
  SELECT r.id, r.participant_id, c.name, r.service_type, r.service_category,
         COALESCE(jsonb_array_length(r.options), 0), r.affiliated_options_count, r.disclosure_shown,
         r.options_reasoning, r.ai_quality_verdict, r.ai_quality_score,
         r.participant_selected_provider_id,
         p.entity_name,
         CASE WHEN r.participant_selected_provider_id IS NULL THEN NULL
              ELSE public.is_provider_affiliated(r.participant_selected_provider_id) END,
         r.participant_selected_at, r.participant_selection_method, r.created_at
  FROM public.sc_recommendations r
  JOIN public.clients c ON c.id = r.participant_id
  LEFT JOIN ndis.providers p ON p.id = r.participant_selected_provider_id
  WHERE EXISTS (
    SELECT 1 FROM public.business_entity_members m
    WHERE m.user_id = auth.uid() AND m.active AND m.entity_id = r.entity_id
  )
  ORDER BY r.created_at DESC;
$function$;

comment on function public.get_my_sc_recommendations() is
  'An SC entity member reads their own entity''s recommendation history — options offered, affiliated count, disclosure, AI reasoning verdict, and which provider the participant chose. Scoped by entity membership (sc_recommendations.entity_id is stamped by trigger).';

revoke all on function public.get_my_sc_recommendations() from public;
revoke all on function public.get_my_sc_recommendations() from anon;
grant execute on function public.get_my_sc_recommendations() to authenticated;

-- ---------------------------------------------------------------------------
-- 4. Fairness computation — the job the tables were shaped for but never had.
-- ---------------------------------------------------------------------------
-- Two metrics, both computed only from recorded choices (so closing the loop above is what makes
-- this possible at all):
--
--   affiliated_selection_rate — of recommendations that INCLUDED an affiliated option and ended in a
--     recorded choice, what share chose the affiliated provider? Compared against the baseline you
--     would expect if choice were indifferent: the average share of options that were affiliated.
--     Offering 1-in-3 affiliated and seeing 80% selected is steering; seeing ~33% is not.
--     delta_pct is in PERCENTAGE POINTS above baseline. Breach at +20pp.
--
--   disclosure_compliance — of recommendations with an affiliated option, what share had the
--     disclosure shown? Any miss is a compliance failure, so the threshold is 100%.
--
-- FAIL-CLOSED ON SMALL SAMPLES: with fewer than 5 recorded choices the selection-rate metric is
-- computed and stored but never marked breached — a 1-of-1 affiliated pick is not evidence of bias,
-- and crying wolf on it would train people to dismiss the alert that matters.
create or replace function public.compute_fairness_metrics(
  _period_start date default null,
  _period_end date default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE
  v_start date := COALESCE(_period_start, date_trunc('month', current_date - interval '1 month')::date);
  v_end   date := COALESCE(_period_end, (date_trunc('month', current_date)::date - 1));
  t record;
  v_metric_id uuid;
  v_written int := 0; v_alerts int := 0;
  v_aff int; v_non int; v_baseline numeric; v_actual numeric; v_delta numeric; v_breach boolean;
  v_with_aff int; v_disclosed int; v_rate numeric;
BEGIN
  FOR t IN SELECT DISTINCT tenant_id FROM public.sc_recommendations
           WHERE created_at::date BETWEEN v_start AND v_end
  LOOP
    -- ── affiliated_selection_rate ──
    SELECT
      count(*) FILTER (WHERE public.is_provider_affiliated(r.participant_selected_provider_id)),
      count(*) FILTER (WHERE NOT public.is_provider_affiliated(r.participant_selected_provider_id)),
      avg(r.affiliated_options_count::numeric / NULLIF(jsonb_array_length(r.options), 0))
    INTO v_aff, v_non, v_baseline
    FROM public.sc_recommendations r
    WHERE r.tenant_id = t.tenant_id
      AND r.created_at::date BETWEEN v_start AND v_end
      AND r.affiliated_options_count > 0
      AND r.participant_selected_provider_id IS NOT NULL;

    IF COALESCE(v_aff,0) + COALESCE(v_non,0) > 0 THEN
      v_actual := v_aff::numeric / (v_aff + v_non);
      v_delta  := round((v_actual - COALESCE(v_baseline,0)) * 100, 2);
      -- Only a meaningful sample can breach.
      v_breach := (v_aff + v_non) >= 5 AND v_delta > 20;

      INSERT INTO public.fairness_metrics (
        tenant_id, entity_type, period_start, period_end, metric_name,
        affiliated_value, non_affiliated_value, market_baseline_value, delta_pct,
        alert_threshold, breached, sample_size_affiliated, sample_size_non_affiliated, computed_at)
      VALUES (
        t.tenant_id, 'support_coordination', v_start, v_end, 'affiliated_selection_rate',
        round(v_actual * 100, 2), round((1 - v_actual) * 100, 2), round(COALESCE(v_baseline,0) * 100, 2),
        v_delta, 20, v_breach, v_aff, v_non, now())
      RETURNING id INTO v_metric_id;
      v_written := v_written + 1;

      IF v_breach THEN
        INSERT INTO public.fairness_alerts (tenant_id, metric_id, alert_severity, alert_message)
        VALUES (t.tenant_id, v_metric_id, 'high',
          'Participants chose a related provider in ' || round(v_actual*100) || '% of coordinated choices, '
          || v_delta || ' points above the ' || round(COALESCE(v_baseline,0)*100)
          || '% expected from the mix of options offered (' || (v_aff + v_non)
          || ' recorded choices). Review whether options are being presented even-handedly.');
        v_alerts := v_alerts + 1;
      END IF;
    END IF;

    -- ── disclosure_compliance ──
    SELECT count(*), count(*) FILTER (WHERE r.disclosure_shown)
    INTO v_with_aff, v_disclosed
    FROM public.sc_recommendations r
    WHERE r.tenant_id = t.tenant_id
      AND r.created_at::date BETWEEN v_start AND v_end
      AND r.affiliated_options_count > 0;

    IF COALESCE(v_with_aff,0) > 0 THEN
      v_rate := v_disclosed::numeric / v_with_aff;
      v_breach := v_rate < 1;

      INSERT INTO public.fairness_metrics (
        tenant_id, entity_type, period_start, period_end, metric_name,
        affiliated_value, non_affiliated_value, market_baseline_value, delta_pct,
        alert_threshold, breached, sample_size_affiliated, sample_size_non_affiliated, computed_at)
      VALUES (
        t.tenant_id, 'support_coordination', v_start, v_end, 'disclosure_compliance',
        round(v_rate * 100, 2), NULL, 100, round((v_rate - 1) * 100, 2),
        100, v_breach, v_disclosed, v_with_aff - v_disclosed, now())
      RETURNING id INTO v_metric_id;
      v_written := v_written + 1;

      IF v_breach THEN
        INSERT INTO public.fairness_alerts (tenant_id, metric_id, alert_severity, alert_message)
        VALUES (t.tenant_id, v_metric_id, 'critical',
          (v_with_aff - v_disclosed) || ' of ' || v_with_aff
          || ' recommendations that included a related provider were made without showing the '
          || 'conflict-of-interest disclosure. Every one is a reportable compliance gap.');
        v_alerts := v_alerts + 1;
      END IF;
    END IF;
  END LOOP;

  RETURN jsonb_build_object('period_start', v_start, 'period_end', v_end,
                            'metrics_written', v_written, 'alerts_raised', v_alerts, 'run_at', now());
END;
$function$;

comment on function public.compute_fairness_metrics(date, date) is
  'Computes affiliated_selection_rate (actual vs the baseline implied by the option mix, in percentage points) and disclosure_compliance per tenant for a period, raising fairness_alerts on breach. Selection-rate breaches require >=5 recorded choices — a tiny sample is not evidence of steering. Defaults to last calendar month.';

-- Internal: cron/service_role only. Never an app-callable function (it writes compliance records).
revoke all on function public.compute_fairness_metrics(date, date) from public;
revoke all on function public.compute_fairness_metrics(date, date) from anon;
revoke all on function public.compute_fairness_metrics(date, date) from authenticated;

-- ---------------------------------------------------------------------------
-- 5. Oversight read for PRTCAS / tenant admins.
-- ---------------------------------------------------------------------------
create or replace function public.get_fairness_overview()
returns table(
  metric_id uuid,
  tenant_id uuid,
  metric_name text,
  period_start date,
  period_end date,
  affiliated_value numeric,
  non_affiliated_value numeric,
  market_baseline_value numeric,
  delta_pct numeric,
  alert_threshold numeric,
  breached boolean,
  sample_size_affiliated integer,
  sample_size_non_affiliated integer,
  computed_at timestamp with time zone,
  alert_severity text,
  alert_message text,
  acknowledged_at timestamp with time zone,
  resolution text
)
language sql
stable
security definer
set search_path to 'public'
as $function$
  SELECT m.id, m.tenant_id, m.metric_name, m.period_start, m.period_end,
         m.affiliated_value, m.non_affiliated_value, m.market_baseline_value, m.delta_pct,
         m.alert_threshold, m.breached, m.sample_size_affiliated, m.sample_size_non_affiliated,
         m.computed_at, a.alert_severity, a.alert_message, a.acknowledged_at, a.resolution
  FROM public.fairness_metrics m
  LEFT JOIN public.fairness_alerts a ON a.metric_id = m.id
  WHERE public.has_role(auth.uid(), 'platform_admin'::app_role)
     OR (m.tenant_id = public.get_user_tenant_id(auth.uid())
         AND (public.has_role(auth.uid(), 'company_admin'::app_role)
           OR public.has_role(auth.uid(), 'manager'::app_role)))
  ORDER BY m.period_start DESC, m.breached DESC, m.metric_name;
$function$;

comment on function public.get_fairness_overview() is
  'Fairness metrics + any raised alert. platform_admin sees all tenants; a tenant manager/company_admin sees their own only.';

revoke all on function public.get_fairness_overview() from public;
revoke all on function public.get_fairness_overview() from anon;
grant execute on function public.get_fairness_overview() to authenticated;

-- Monthly, on the 2nd, for the month just ended.
select cron.schedule('compute-fairness-metrics', '30 4 2 * *',
  $$select public.compute_fairness_metrics();$$)
where not exists (select 1 from cron.job where jobname = 'compute-fairness-metrics');
