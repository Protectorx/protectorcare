-- Scheduled-job hygiene (audit automations-12, automations-15, automations-16, db-rpc-10).
--
-- automations-12  generate_care_alerts (06:00) and run_plan_review_triggers (20:40) both told
--                 managers about the same plan entering its 60-day window, in different words and
--                 with different links. run_plan_review_triggers owns plan reviews: it opens the
--                 review, builds the evidence pack and notifies managers once per plan end. For a
--                 plan it covers (review_status active), generate_care_alerts no longer sends the
--                 manager 60d / 30d alerts. It still sends the manager "overdue" alert (the review
--                 trigger never looks past the plan end) — but only while no review for that plan
--                 end has reached ready / submitted / closed — and it still alerts the engaged plan
--                 manager / support coordinator and the participant, which the review trigger does not.
-- automations-15  run_rp_monthly_cycle printed "August    2026" ('Month' pads to 9 chars): FM prefix.
-- automations-16  cron.job_run_details was never pruned (86k rows / 85 MB): daily prune, 14 days kept.
-- db-rpc-10       auto_validate_provider_registrations ran daily against an empty register with no
--                 active source, re-snapshotting every declaration for nothing. It now no-ops with an
--                 explicit status when there is nothing to validate against.

-- ---------------------------------------------------------------------------
-- automations-15: patch the two month labels in place (the rest of the function is unchanged).
-- ---------------------------------------------------------------------------
do $$
declare def text;
begin
  def := pg_get_functiondef('public.run_rp_monthly_cycle()'::regprocedure);
  if position($q$'Month YYYY'$q$ in def) = 0 and position($q$'FMMonth YYYY'$q$ in def) = 0 then
    raise exception 'scheduled_job_hygiene: month format not found in run_rp_monthly_cycle';
  end if;
  execute replace(def, $q$'Month YYYY'$q$, $q$'FMMonth YYYY'$q$);
end $$;

-- ---------------------------------------------------------------------------
-- automations-12: one source of truth for manager plan-review alerts
-- ---------------------------------------------------------------------------
create or replace function public.generate_care_alerts()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE
  cp record; mgr record; ent record;
  v_days_left int; v_threshold text; v_alerts int := 0; v_notify_mgrs boolean;
  v_alloc numeric; v_used numeric; v_days_total int; v_days_elapsed int; v_daily numeric; v_exhaust date;
BEGIN
  FOR cp IN
    SELECT p.id, p.tenant_id, p.client_id, p.plan_end_date, c.name AS client_name, c.user_id AS client_user,
           (coalesce(p.review_status, 'active') = 'active') AS review_owned
    FROM public.care_plans p JOIN public.clients c ON c.id = p.client_id
    WHERE p.status='active' AND p.plan_end_date IS NOT NULL
      AND p.plan_end_date <= current_date + 60
  LOOP
    v_days_left := cp.plan_end_date - current_date;
    v_threshold := CASE WHEN v_days_left <= 0 THEN 'overdue'
                        WHEN v_days_left <= 30 THEN '30d'
                        ELSE '60d' END;
    IF EXISTS (SELECT 1 FROM public.care_alert_log WHERE care_plan_id=cp.id AND alert_type='plan_expiry' AND threshold=v_threshold) THEN
      CONTINUE;
    END IF;

    -- Managers: run_plan_review_triggers() already told them at 60 days for plans it covers.
    v_notify_mgrs := NOT cp.review_owned
      OR (v_threshold = 'overdue'
          AND NOT EXISTS (SELECT 1 FROM public.plan_reviews r
                           WHERE r.care_plan_id = cp.id AND r.status IN ('ready','submitted','closed')
                             AND r.created_at::date >= cp.plan_end_date - 60));
    IF v_notify_mgrs THEN
      FOR mgr IN
        SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
        WHERE pr.tenant_id = cp.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
      LOOP
        INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
        VALUES (cp.tenant_id, mgr.user_id,
          CASE WHEN v_threshold='overdue' THEN 'Plan review overdue' ELSE 'Plan review due soon' END,
          COALESCE(cp.client_name,'A participant') ||
            CASE WHEN v_days_left <= 0 THEN '''s plan ended on '||to_char(cp.plan_end_date,'DD Mon YYYY')||' — reassessment is overdue.'
                 ELSE '''s plan ends on '||to_char(cp.plan_end_date,'DD Mon YYYY')||' ('||v_days_left||' days). Start their reassessment.' END,
          'plan_review', false,
          CASE WHEN cp.review_owned THEN '/client-management?tab=plan_reviews' ELSE '/client-management' END);
        v_alerts := v_alerts + 1;
      END LOOP;
    END IF;

    FOR ent IN
      SELECT DISTINCT bm.user_id
      FROM public.participant_engagements pe
      JOIN public.business_entity_members bm ON bm.entity_id = pe.entity_id AND bm.active
      WHERE pe.participant_id = cp.client_id AND pe.status = 'active'
    LOOP
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (cp.tenant_id, ent.user_id,
        CASE WHEN v_threshold='overdue' THEN 'Plan review overdue' ELSE 'Plan review due soon' END,
        COALESCE(cp.client_name,'A participant') ||
          CASE WHEN v_days_left <= 0 THEN '''s plan ended on '||to_char(cp.plan_end_date,'DD Mon YYYY')||' — their reassessment is overdue.'
               ELSE '''s plan ends on '||to_char(cp.plan_end_date,'DD Mon YYYY')||' ('||v_days_left||' days). Start planning their reassessment.' END,
        'plan_review', false, '/entity');
      v_alerts := v_alerts + 1;
    END LOOP;
    IF cp.client_user IS NOT NULL THEN
      INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
      VALUES (cp.tenant_id, cp.client_user, 'Your plan review is coming up',
        'Your plan ends on '||to_char(cp.plan_end_date,'DD Mon YYYY')||'. We can help you prepare — you can apply for a reassessment anytime.',
        'plan_review', false, '/request-plan-review');
      v_alerts := v_alerts + 1;
    END IF;
    INSERT INTO public.care_alert_log (tenant_id, care_plan_id, alert_type, threshold)
      VALUES (cp.tenant_id, cp.id, 'plan_expiry', v_threshold);
  END LOOP;

  FOR cp IN
    SELECT p.id, p.tenant_id, p.client_id, p.plan_start_date, p.plan_end_date, c.name AS client_name,
           COALESCE(sum(fb.allocated_amount),0) AS alloc,
           COALESCE(sum(fb.spent_amount),0) + COALESCE(sum(fb.committed_amount),0) AS used
    FROM public.care_plans p JOIN public.clients c ON c.id=p.client_id
    LEFT JOIN public.funding_buckets fb ON fb.care_plan_id=p.id AND fb.is_active
    WHERE p.status='active' AND p.plan_start_date IS NOT NULL AND p.plan_end_date IS NOT NULL
      AND p.plan_end_date > current_date
    GROUP BY p.id, p.tenant_id, p.client_id, p.plan_start_date, p.plan_end_date, c.name
  LOOP
    v_alloc := cp.alloc; v_used := cp.used;
    v_days_total := cp.plan_end_date - cp.plan_start_date;
    v_days_elapsed := current_date - cp.plan_start_date;
    IF v_alloc <= 0 OR v_used <= 0 OR v_days_elapsed < 14 OR v_days_total <= 0 THEN CONTINUE; END IF;
    v_daily := v_used / v_days_elapsed;
    IF v_daily <= 0 THEN CONTINUE; END IF;
    v_exhaust := cp.plan_start_date + floor(v_alloc / v_daily)::int;
    IF v_exhaust < cp.plan_end_date - 14 THEN
      IF EXISTS (SELECT 1 FROM public.care_alert_log WHERE care_plan_id=cp.id AND alert_type='budget_burn' AND threshold='budget') THEN
        CONTINUE;
      END IF;
      FOR mgr IN
        SELECT DISTINCT ur.user_id FROM public.user_roles ur JOIN public.profiles pr ON pr.id=ur.user_id
        WHERE pr.tenant_id=cp.tenant_id AND ur.role IN ('manager'::app_role,'company_admin'::app_role)
      LOOP
        INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
        VALUES (cp.tenant_id, mgr.user_id, 'Funding running low',
          COALESCE(cp.client_name,'A participant')||'''s funding is on track to run out around '||to_char(v_exhaust,'DD Mon YYYY')||
            ', before their plan ends '||to_char(cp.plan_end_date,'DD Mon YYYY')||'. Review spend or plan a reassessment.',
          'budget_alert', false, '/client-management');
        v_alerts := v_alerts + 1;
      END LOOP;
      FOR ent IN
        SELECT DISTINCT bm.user_id
        FROM public.participant_engagements pe
        JOIN public.business_entity_members bm ON bm.entity_id = pe.entity_id AND bm.active
        WHERE pe.participant_id = cp.client_id AND pe.status = 'active'
      LOOP
        INSERT INTO public.notifications (tenant_id, user_id, title, message, type, is_read, link)
        VALUES (cp.tenant_id, ent.user_id, 'Funding running low',
          COALESCE(cp.client_name,'A participant')||'''s funding is on track to run out around '||to_char(v_exhaust,'DD Mon YYYY')||
            ', before their plan ends '||to_char(cp.plan_end_date,'DD Mon YYYY')||'. Check their budget breakdown.',
          'budget_alert', false, '/entity');
        v_alerts := v_alerts + 1;
      END LOOP;
      INSERT INTO public.care_alert_log (tenant_id, care_plan_id, alert_type, threshold)
        VALUES (cp.tenant_id, cp.id, 'budget_burn', 'budget');
    END IF;
  END LOOP;

  RETURN jsonb_build_object('alerts_created', v_alerts, 'run_at', now());
END; $function$;

-- ---------------------------------------------------------------------------
-- automations-16: prune cron history daily (idempotent schedule)
-- ---------------------------------------------------------------------------
create or replace function public.prune_cron_run_details(p_keep_days int default 14)
returns integer
language plpgsql volatile security definer set search_path to 'public', 'pg_catalog'
as $$
declare v_n int;
begin
  delete from cron.job_run_details
   where coalesce(end_time, start_time) < now() - make_interval(days => greatest(coalesce(p_keep_days, 14), 1));
  get diagnostics v_n = row_count;
  return v_n;
end $$;
revoke all on function public.prune_cron_run_details(int) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'prune-cron-run-details') then
    perform cron.unschedule('prune-cron-run-details');
  end if;
  perform cron.schedule('prune-cron-run-details', '43 3 * * *', 'select public.prune_cron_run_details(14);');
end $$;

-- ---------------------------------------------------------------------------
-- db-rpc-10: explicit no-op when there is no register to validate against
-- ---------------------------------------------------------------------------
create or replace function public.auto_validate_provider_registrations()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE rec record; v_verified int:=0; v_review int:=0; v_pending int:=0; v_out text;
        v_rows int; v_sources int; v_waiting int;
BEGIN
  SELECT count(*) INTO v_rows FROM public.provider_register;
  IF v_rows = 0 THEN
    -- Nothing loaded: validating would only re-snapshot "register_not_loaded" on every declaration.
    SELECT count(*) INTO v_sources FROM public.provider_register_sources WHERE is_active;
    SELECT count(*) INTO v_waiting FROM public.tenant_registrations
     WHERE status='registered' AND registration_number IS NOT NULL AND btrim(registration_number)<>'';
    RETURN jsonb_build_object(
      'status', 'skipped',
      'reason', CASE WHEN v_sources = 0 THEN 'no_active_register_source' ELSE 'register_empty' END,
      'detail', CASE WHEN v_sources = 0
                     THEN 'No official register source is configured (set_provider_register_source), so declarations are verified manually.'
                     ELSE 'An active source exists but provider_register has no rows — run refresh-provider-register.' END,
      'declarations_waiting', v_waiting, 'active_sources', v_sources, 'run_at', now());
  END IF;

  FOR rec IN
    SELECT tenant_id, program FROM public.tenant_registrations
    WHERE status='registered' AND registration_number IS NOT NULL AND btrim(registration_number)<>''
  LOOP
    v_out := public.validate_provider_registration(rec.tenant_id, rec.program);
    IF v_out='verified' THEN v_verified:=v_verified+1;
    ELSIF v_out='downgraded' THEN v_review:=v_review+1;
    ELSIF v_out='register_not_loaded' THEN v_pending:=v_pending+1;
    END IF;
  END LOOP;
  RETURN jsonb_build_object('status','ran','verified',v_verified,'flagged_review',v_review,
                            'pending_no_register',v_pending,'run_at',now());
END; $function$;
REVOKE ALL ON FUNCTION public.auto_validate_provider_registrations() FROM PUBLIC, anon, authenticated;
