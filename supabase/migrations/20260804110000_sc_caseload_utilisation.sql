-- Support-coordination caseload utilisation feed.
--
-- The entity portal already has get_entity_participants() (who am I engaged to) and
-- get_entity_participant_budget(participant) (one participant's buckets). Neither supports the view a
-- support coordinator actually needs day to day: their WHOLE caseload ranked by budget risk. Calling
-- the per-participant RPC once per participant is an N+1 that gets slower exactly as a coordinator's
-- caseload grows, and it still wouldn't return plan dates — so there is no way to tell "40% spent"
-- at month 5 (healthy) from the same number at month 11 (about to run dry).
--
-- This returns one row per engaged participant with their plan window plus their funding buckets as
-- a jsonb array, so the client can compute pace/projection in one pass (src/lib/sc-utilisation.ts).
--
-- AUTHORISATION mirrors get_entity_participants() exactly — active membership of an entity that has
-- an ACTIVE engagement for the participant. Engagement-gated, so a participant disengaging their
-- coordinator removes them from the caseload immediately (the participant-consent firewall).
--
-- DISCLOSURE: deliberately narrower than get_entity_participant_detail(). Name, plan window and
-- money only — no NDIS number (even masked), no DOB, no address. A budget dashboard has no need for
-- identifiers, and this RPC is read by a list view rather than an opened record.

create or replace function public.get_entity_caseload_utilisation()
returns table(
  participant_id uuid,
  participant_name text,
  service_kind text,
  entity_id uuid,
  entity_name text,
  engaged_since timestamp with time zone,
  care_plan_id uuid,
  plan_start_date date,
  plan_end_date date,
  plan_status text,
  management_type text,
  plan_total_budget numeric,
  buckets jsonb
)
language sql
stable
security definer
set search_path to 'public'
as $function$
  WITH caseload AS (
    SELECT DISTINCT ON (c.id, b.id)
           c.id  AS participant_id,
           c.name AS participant_name,
           pe.service_kind,
           b.id  AS entity_id,
           COALESCE(b.trading_name, b.legal_name) AS entity_name,
           pe.chosen_at AS engaged_since
    FROM public.business_entity_members m
    JOIN public.business_entities b ON b.id = m.entity_id
    JOIN public.participant_engagements pe ON pe.entity_id = b.id AND pe.status = 'active'
    JOIN public.clients c ON c.id = pe.participant_id AND c.deleted_at IS NULL
    WHERE m.user_id = auth.uid() AND m.active
  ),
  -- The participant's current plan: prefer an active one, then the latest start date.
  plan AS (
    SELECT DISTINCT ON (cp.client_id)
           cp.client_id, cp.id, cp.plan_start_date, cp.plan_end_date,
           cp.status::text AS status, cp.management_type::text AS management_type, cp.total_budget
    FROM public.care_plans cp
    JOIN caseload cl ON cl.participant_id = cp.client_id
    ORDER BY cp.client_id,
             (cp.status = 'active') DESC,
             cp.plan_start_date DESC NULLS LAST
  )
  SELECT cl.participant_id,
         cl.participant_name,
         cl.service_kind,
         cl.entity_id,
         cl.entity_name,
         cl.engaged_since,
         p.id,
         p.plan_start_date,
         p.plan_end_date,
         p.status,
         p.management_type,
         p.total_budget,
         COALESCE((
           SELECT jsonb_agg(jsonb_build_object(
                    'id', fb.id,
                    'category_name', fb.category_name,
                    'category_code', fb.category_code,
                    'support_category', fb.support_category,
                    'allocated_amount', fb.allocated_amount,
                    'spent_amount', COALESCE(fb.spent_amount, 0),
                    'committed_amount', COALESCE(fb.committed_amount, 0)
                  ) ORDER BY fb.category_name)
           FROM public.funding_buckets fb
           WHERE fb.client_id = cl.participant_id
             AND COALESCE(fb.is_active, true)
             -- Buckets for the resolved plan when they carry one; plan-less buckets always count.
             AND (p.id IS NULL OR fb.care_plan_id IS NULL OR fb.care_plan_id = p.id)
         ), '[]'::jsonb) AS buckets
  FROM caseload cl
  LEFT JOIN plan p ON p.client_id = cl.participant_id
  ORDER BY cl.participant_name;
$function$;

comment on function public.get_entity_caseload_utilisation() is
  'Support-coordination caseload budget feed: one row per ACTIVELY engaged participant with their current plan window and funding buckets (jsonb). Authorisation mirrors get_entity_participants (active membership + active engagement). Returns no participant identifiers — name, plan dates and money only.';

-- Least-privilege baseline: authenticated entity members only, never anon (keeps the anon
-- SECURITY DEFINER surface at its allowlisted size — CREATE FUNCTION grants PUBLIC by default).
revoke all on function public.get_entity_caseload_utilisation() from public;
revoke all on function public.get_entity_caseload_utilisation() from anon;
grant execute on function public.get_entity_caseload_utilisation() to authenticated;
