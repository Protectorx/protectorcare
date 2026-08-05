-- The conflict-of-interest disclosure gate must not depend on the client telling the truth.
--
-- enforce_sc_three_option_rule() derived affiliated_options_count from
-- `(o->>'is_affiliated')::boolean` — a field the CALLER puts in the options payload. So the control
-- that forces a disclosure ("affiliation_disclosure_required_before_save") could be sidestepped by
-- simply omitting the flag, and the same omission silently removed the recommendation from the
-- fairness metrics, which key off affiliated_options_count > 0. A COI control the subject of the
-- control can switch off is not a control.
--
-- The server already knows: is_provider_affiliated(provider_id) reads ndis.provider_affiliations
-- (categories umbrella_self / marketplace). Derive it there and OR it with the caller's claim, so a
-- caller flagging an affiliation the register doesn't record yet still counts (conservative — it can
-- only ever ADD disclosure obligations, never remove them).
create or replace function public.enforce_sc_three_option_rule()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
DECLARE v_distinct int; v_affiliated int;
BEGIN
  IF jsonb_array_length(NEW.options) < 3 THEN RAISE EXCEPTION 'recommendation_needs_at_least_3_options'; END IF;
  SELECT COUNT(DISTINCT (o->>'provider_id')) INTO v_distinct FROM jsonb_array_elements(NEW.options) o;
  IF v_distinct < 3 THEN RAISE EXCEPTION 'three_options_must_be_distinct_providers'; END IF;

  -- Server-derived affiliation, OR-ed with the caller's declaration.
  SELECT COUNT(*) INTO v_affiliated
  FROM jsonb_array_elements(NEW.options) o
  WHERE (o->>'is_affiliated')::boolean IS TRUE
     OR (
       (o->>'provider_id') IS NOT NULL
       AND (o->>'provider_id') ~ '^[0-9a-fA-F-]{36}$'
       AND public.is_provider_affiliated((o->>'provider_id')::uuid)
     );
  NEW.affiliated_options_count := v_affiliated;

  IF v_affiliated > 0 AND NOT NEW.disclosure_shown THEN RAISE EXCEPTION 'affiliation_disclosure_required_before_save'; END IF;
  IF length(coalesce(NEW.options_reasoning,'')) < 40 THEN RAISE EXCEPTION 'recommendation_reasoning_too_brief'; END IF;
  RETURN NEW;
END; $function$;

comment on function public.enforce_sc_three_option_rule() is
  'NDIS 3-option rule at write time: >=3 distinct providers, reasoning >=40 chars, and a mandatory disclosure when any option is affiliated. Affiliation is SERVER-DERIVED from ndis.provider_affiliations (OR-ed with the caller''s claim) so omitting is_affiliated from the payload cannot escape the disclosure requirement or the fairness metrics.';
