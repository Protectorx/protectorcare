-- Spot-audit sampling for support-coordination recommendations.
--
-- sc_recommendations.sampled_for_audit / audit_finding / audit_reviewed_at have existed since the
-- fairness engine was designed and were never written by anything. That left the register as
-- "everything we did" with no subset anyone independently checked — and an unchecked register is a
-- log, not assurance. This adds the sampling job, a controlled finding vocabulary, and the review
-- write path.
--
-- Two columns were missing for the record to be worth anything: WHO reviewed it and WHY they
-- concluded what they did. A finding with no reviewer and no reasoning cannot be defended.
alter table public.sc_recommendations
  add column if not exists audit_reviewed_by uuid,
  add column if not exists audit_note text;

-- Controlled vocabulary — free text cannot be counted, and the point of sampling is a rate.
-- Safe to constrain: no rows carry a finding yet.
do $$
begin
  if not exists (select 1 from pg_constraint
                 where conrelid='public.sc_recommendations'::regclass
                   and conname='sc_recommendations_audit_finding_check') then
    alter table public.sc_recommendations
      add constraint sc_recommendations_audit_finding_check
      check (audit_finding is null or audit_finding in
             ('compliant','minor_issue','breach','not_assessable'));
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- Sampling: risk-weighted PLUS a random baseline.
-- ---------------------------------------------------------------------------
-- Taking only the suspicious-looking records would be self-fulfilling: you would find issues at a
-- high rate and learn nothing about how common they are overall. So the sample is deliberately two
-- parts —
--   TARGETED: every recommendation carrying a real risk signal (an affiliated option with no
--     disclosure, no recorded participant choice, an affiliated provider actually selected, or an
--     AI reasoning verdict of generic/templated). These are reviewed exhaustively, not sampled.
--   BASELINE: a random slice of everything else, so the review can state a base rate honestly.
-- Idempotent PER PERIOD, not merely per record: the baseline is a target size and each run tops up
-- only the shortfall. "Never re-flags the same row" would not be enough — a second run would still
-- take a fresh slice of the remainder and quietly grow the sample, changing the denominator behind
-- any "we reviewed X% and found Y" statement.
create or replace function public.sample_sc_recommendations_for_audit(
  _period_start date default null,
  _period_end date default null,
  _baseline_pct numeric default 10
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE
  v_start date := COALESCE(_period_start, date_trunc('month', current_date - interval '1 month')::date);
  v_end   date := COALESCE(_period_end, (date_trunc('month', current_date)::date - 1));
  v_targeted int := 0; v_baseline int := 0;
  v_pool int; v_have int; v_want int := 0; v_short int;
BEGIN
  -- Exhaustive over risk signals.
  -- NOTE the COALESCE on ai_quality_verdict: it is NULL whenever the optional AI reasoning check
  -- did not run (the normal case), and `NULL IN (...)` is NULL, not false. Untreated, that makes
  -- the NOT(...) baseline predicate below NULL for every clean record and silently empties the
  -- pool — which looks exactly like a quiet month rather than a broken query.
  WITH flagged AS (
    UPDATE public.sc_recommendations r
    SET sampled_for_audit = true
    WHERE r.created_at::date BETWEEN v_start AND v_end
      AND NOT COALESCE(r.sampled_for_audit, false)
      AND r.audit_finding IS NULL
      AND (
        (COALESCE(r.affiliated_options_count,0) > 0 AND NOT COALESCE(r.disclosure_shown,false))
        OR r.participant_selected_provider_id IS NULL
        OR (r.participant_selected_provider_id IS NOT NULL
            AND public.is_provider_affiliated(r.participant_selected_provider_id))
        OR COALESCE(r.ai_quality_verdict,'') IN ('generic','templated')
      )
    RETURNING 1
  ) SELECT count(*) INTO v_targeted FROM flagged;

  -- The non-targeted population for this period, and how much of it is already sampled.
  SELECT count(*), count(*) FILTER (WHERE COALESCE(r.sampled_for_audit,false))
  INTO v_pool, v_have
  FROM public.sc_recommendations r
  WHERE r.created_at::date BETWEEN v_start AND v_end
    AND NOT (
      (COALESCE(r.affiliated_options_count,0) > 0 AND NOT COALESCE(r.disclosure_shown,false))
      OR r.participant_selected_provider_id IS NULL
      OR (r.participant_selected_provider_id IS NOT NULL
          AND public.is_provider_affiliated(r.participant_selected_provider_id))
      OR COALESCE(r.ai_quality_verdict,'') IN ('generic','templated')
    );

  IF v_pool > 0 THEN
    -- The baseline is a TARGET SIZE for the period, not a fresh slice per run. Each run tops up only
    -- the shortfall, so repeated runs cannot grow the sample — that size is the denominator behind
    -- any "we reviewed X% and found Y" statement.
    v_want  := GREATEST(1, ceil(v_pool * COALESCE(_baseline_pct,10) / 100.0)::int);
    v_short := GREATEST(0, v_want - v_have);
    IF v_short > 0 THEN
      WITH picked AS (
        SELECT r.id FROM public.sc_recommendations r
        WHERE r.created_at::date BETWEEN v_start AND v_end
          AND NOT COALESCE(r.sampled_for_audit, false)
          AND r.audit_finding IS NULL
          AND NOT (
            (COALESCE(r.affiliated_options_count,0) > 0 AND NOT COALESCE(r.disclosure_shown,false))
            OR r.participant_selected_provider_id IS NULL
            OR (r.participant_selected_provider_id IS NOT NULL
                AND public.is_provider_affiliated(r.participant_selected_provider_id))
            OR COALESCE(r.ai_quality_verdict,'') IN ('generic','templated')
          )
        ORDER BY random()
        LIMIT v_short
      ), bumped AS (
        UPDATE public.sc_recommendations r
        SET sampled_for_audit = true
        FROM picked WHERE r.id = picked.id
        RETURNING 1
      ) SELECT count(*) INTO v_baseline FROM bumped;
    END IF;
  END IF;

  RETURN jsonb_build_object('period_start', v_start, 'period_end', v_end,
    'targeted', v_targeted, 'baseline_added', v_baseline,
    'baseline_target', v_want, 'baseline_pool', v_pool, 'run_at', now());
END;
$function$;

comment on function public.sample_sc_recommendations_for_audit(date, date, numeric) is
  'Flags support-coordination recommendations for spot audit: EXHAUSTIVE over risk signals (affiliated option undisclosed, no recorded participant choice, affiliated provider selected, generic/templated AI verdict), plus a random baseline sized as a share of the NON-targeted population so the review can state a base rate. Fully idempotent per period — the baseline is a target size and each run tops up only the shortfall. The verdict comparison is COALESCEd because a NULL ai_quality_verdict (the normal case) would otherwise make the NOT(...) baseline predicate NULL and silently empty the pool.';

revoke all on function public.sample_sc_recommendations_for_audit(date, date, numeric) from public;
revoke all on function public.sample_sc_recommendations_for_audit(date, date, numeric) from anon;
revoke all on function public.sample_sc_recommendations_for_audit(date, date, numeric) from authenticated;

-- ---------------------------------------------------------------------------
-- The review queue and the finding.
-- ---------------------------------------------------------------------------
create or replace function public.get_sc_audit_queue(_include_reviewed boolean default false)
returns table(
  recommendation_id uuid, participant_id uuid, participant_name text, entity_name text,
  service_type text, options_count integer, affiliated_options_count integer,
  disclosure_shown boolean, options_reasoning text, ai_quality_verdict text,
  selected_provider_name text, selected_affiliated boolean, selection_method text,
  created_at timestamp with time zone, audit_finding text, audit_note text,
  audit_reviewed_at timestamp with time zone, reviewed_by_name text, risk_reason text
)
language sql stable security definer set search_path to 'public', 'ndis'
as $function$
  SELECT r.id, r.participant_id, c.name, COALESCE(b.trading_name, b.legal_name),
         r.service_type, COALESCE(jsonb_array_length(r.options),0), r.affiliated_options_count,
         r.disclosure_shown, r.options_reasoning, r.ai_quality_verdict,
         p.entity_name,
         CASE WHEN r.participant_selected_provider_id IS NULL THEN NULL
              ELSE public.is_provider_affiliated(r.participant_selected_provider_id) END,
         r.participant_selection_method, r.created_at,
         r.audit_finding, r.audit_note, r.audit_reviewed_at, pr.full_name,
         NULLIF(concat_ws(', ',
           CASE WHEN COALESCE(r.affiliated_options_count,0) > 0 AND NOT COALESCE(r.disclosure_shown,false)
                THEN 'affiliated option not disclosed' END,
           CASE WHEN r.participant_selected_provider_id IS NULL
                THEN 'no participant choice recorded' END,
           CASE WHEN r.participant_selected_provider_id IS NOT NULL
                 AND public.is_provider_affiliated(r.participant_selected_provider_id)
                THEN 'related provider selected' END,
           CASE WHEN r.ai_quality_verdict IN ('generic','templated')
                THEN 'reasoning graded ' || r.ai_quality_verdict END
         ), '')
  FROM public.sc_recommendations r
  JOIN public.clients c ON c.id = r.participant_id
  LEFT JOIN public.business_entities b ON b.id = r.entity_id
  LEFT JOIN ndis.providers p ON p.id = r.participant_selected_provider_id
  LEFT JOIN public.profiles pr ON pr.id = r.audit_reviewed_by
  WHERE COALESCE(r.sampled_for_audit,false)
    AND (_include_reviewed OR r.audit_finding IS NULL)
    AND (
      public.has_role(auth.uid(),'platform_admin'::app_role)
      OR (r.tenant_id = public.get_user_tenant_id(auth.uid())
          AND (public.has_role(auth.uid(),'company_admin'::app_role)
            OR public.has_role(auth.uid(),'manager'::app_role)
            OR public.current_user_is_auditor()))
    )
  ORDER BY (r.audit_finding IS NULL) DESC, r.created_at DESC;
$function$;

comment on function public.get_sc_audit_queue(boolean) is
  'Recommendations flagged for spot audit, with the reason each was sampled. Tenant staff and an ACTIVE auditor may read; the auditor cannot write (auditor_no_* blocks it and record_sc_audit_finding refuses them).';

revoke all on function public.get_sc_audit_queue(boolean) from public;
revoke all on function public.get_sc_audit_queue(boolean) from anon;
grant execute on function public.get_sc_audit_queue(boolean) to authenticated;

create or replace function public.record_sc_audit_finding(
  _recommendation_id uuid, _finding text, _note text default null
)
returns void
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE v_uid uuid := auth.uid(); v_rec public.sc_recommendations;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  IF _finding NOT IN ('compliant','minor_issue','breach','not_assessable') THEN
    RAISE EXCEPTION 'finding must be compliant, minor_issue, breach or not_assessable';
  END IF;
  SELECT * INTO v_rec FROM public.sc_recommendations WHERE id = _recommendation_id;
  IF v_rec.id IS NULL THEN RAISE EXCEPTION 'recommendation not found'; END IF;

  -- An auditor reviews via their own audit_notes workflow and is read-only over operational data;
  -- letting a definer RPC write on their behalf would quietly undo that.
  IF public.current_user_is_auditor() THEN
    RAISE EXCEPTION 'auditors record findings through the audit notes workflow, not here'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NOT (
    public.has_role(v_uid,'platform_admin'::app_role)
    OR (public.get_user_tenant_id(v_uid) = v_rec.tenant_id
        AND (public.has_role(v_uid,'company_admin'::app_role)
          OR public.has_role(v_uid,'manager'::app_role)))
  ) THEN
    RAISE EXCEPTION 'not authorised for this recommendation' USING ERRCODE = 'insufficient_privilege';
  END IF;

  -- A breach must be explained; "breach" with no reasoning is unusable in an audit.
  IF _finding IN ('breach','minor_issue')
     AND COALESCE(length(btrim(_note)),0) < 15 THEN
    RAISE EXCEPTION 'a % finding needs a note explaining what was wrong', _finding;
  END IF;

  UPDATE public.sc_recommendations
  SET audit_finding = _finding,
      audit_note = NULLIF(btrim(COALESCE(_note,'')), ''),
      audit_reviewed_at = now(),
      audit_reviewed_by = v_uid,
      sampled_for_audit = true
  WHERE id = _recommendation_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, new_data)
  VALUES (v_rec.tenant_id, v_uid, 'sc_audit_finding_recorded', 'sc_recommendations',
          jsonb_build_object('recommendation_id', _recommendation_id, 'finding', _finding));
END;
$function$;

comment on function public.record_sc_audit_finding(uuid, text, text) is
  'Records a spot-audit finding (compliant | minor_issue | breach | not_assessable) against a sampled recommendation. Tenant staff/platform_admin only — auditors are explicitly refused because they review through audit_notes and stay read-only over operational data. minor_issue and breach require an explanatory note.';

revoke all on function public.record_sc_audit_finding(uuid, text, text) from public;
revoke all on function public.record_sc_audit_finding(uuid, text, text) from anon;
grant execute on function public.record_sc_audit_finding(uuid, text, text) to authenticated;

-- Monthly, the day after the fairness computation, over the same period.
select cron.schedule('sample-sc-recommendations', '0 5 3 * *',
  $$select public.sample_sc_recommendations_for_audit();$$)
where not exists (select 1 from cron.job where jobname = 'sample-sc-recommendations');
