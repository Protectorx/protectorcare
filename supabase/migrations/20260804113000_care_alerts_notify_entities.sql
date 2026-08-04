-- Care alerts: also notify the PM/SC entity that actually administers the participant's funding.
--
-- generate_care_alerts() raised plan-expiry and budget-burn notifications to tenant managers and
-- company_admins only. But for a plan-managed or coordinated participant, the people whose job it is
-- to act on "funding runs out early" or "plan ends in 30 days" are the engaged plan manager and
-- support coordinator — and they were never told. They also had no in-portal signal at all, so the
-- alert existed but not for its most relevant audience.
--
-- Adds a second recipient set per alert: active members of entities with an ACTIVE engagement for
-- that participant, linked to /entity (their portal) rather than /client-management (staff-only).
-- Idempotency is unchanged — care_alert_log still gates one alert per (care_plan, type, threshold),
-- and the extra recipients are notified inside the same guarded block, so no duplicate storm.
--
-- notifications RLS is per-user_id, so writing the participant's tenant_id as metadata is correct and
-- still readable by an entity member operating from their own tenant.

create or replace function public.generate_care_alerts()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $function$
DECLARE
  cp record; mgr record; ent record;
  v_days_left int; v_threshold text; v_alerts int := 0;
  v_alloc numeric; v_used numeric; v_days_total int; v_days_elapsed int; v_daily numeric; v_exhaust date;
BEGIN
  -- ── Plan expiry ────────────────────────────────────────────────────────────
  FOR cp IN
    SELECT p.id, p.tenant_id, p.client_id, p.plan_end_date, c.name AS client_name, c.user_id AS client_user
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
        'plan_review', false, '/client-management');
      v_alerts := v_alerts + 1;
    END LOOP;
    -- NEW: the engaged plan manager / support coordinator.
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

  -- ── Budget burn ────────────────────────────────────────────────────────────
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
      -- NEW: the entity administering the funding sees it in their own portal.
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

comment on function public.generate_care_alerts() is
  'Daily plan-expiry + budget-burn alerts. Recipients: tenant managers/company_admins (link /client-management), the participant themselves for plan expiry (/request-plan-review), and active members of entities with an ACTIVE engagement for the participant (link /entity) — the PM/SC administering the funding. Idempotent per (care_plan, alert_type, threshold) via care_alert_log.';

-- Internal only: cron/service_role calls this. Never callable by an app user (unchanged).
revoke all on function public.generate_care_alerts() from public;
revoke all on function public.generate_care_alerts() from anon;
revoke all on function public.generate_care_alerts() from authenticated;
