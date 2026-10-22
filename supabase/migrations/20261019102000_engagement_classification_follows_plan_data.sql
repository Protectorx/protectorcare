-- E2E bug #14, review follow-up: a classification that was RECORDED FROM THE PLAN'S OWN DATA follows
-- that data whenever the plan is live, even when the change was saved while the plan was not live.
--
-- Found in review of 20261019100000: _sync_engagement_classification only superseded an ACTIVE
-- classification when the write that fired it changed the plan's programme / management type / level
-- columns. A change saved while the plan was not live (status "Under review" or "Expired") is skipped
-- (nothing is recorded for a plan that is not live), and the later write that makes the plan live
-- again changes only its status — so the old classification stayed in force and billing kept routing
-- by it. Reproduced locally: an NDIA-managed plan set to Expired, changed to plan-managed, then set
-- Active again kept 'ndis.ndia_managed' (claims would go to PRODA instead of a plan-manager invoice),
-- and care_plan_billing_readiness reported it ready. The same happened when status and management type
-- changed in ONE save that took the plan out of Active. Plans whose data changed between the Phase 0
-- backfill (20260811100000) and 20261019100000, when no trigger existed, were in the same state.
--
-- Rule now: an ACTIVE classification that was derived from the plan (this sync's rows, "Recorded from
-- the care plan (…)", and the Phase 0 backfill rows, "Backfilled from care_plans at Phase 0") is
-- superseded whenever the plan's own data now resolves to a different ACTIVE classification. As
-- before, the new version applies from today (or the plan start, if later) and the closed version
-- keeps status 'active', so shifts delivered before stay billable under the rules of their service
-- date. Unchanged:
--   * a classification someone recorded explicitly with set_engagement_classification still stands
--     until the plan's own data really changes in a live write;
--   * missing data never downgrades an active classification (an NDIS plan whose management type is
--     cleared keeps its confirmed route);
--   * a plan that is not live records nothing.
--
-- _sync_engagement_classification is restated from its only definition (20261019100000); the only
-- change is the supersede condition (v_derived). The live plans are re-synced at the end.

create or replace function public._sync_engagement_classification(
  _care_plan_id uuid, _actor uuid, _context text, _inputs_changed boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_catalog
as $$
declare
  d jsonb; p record; cur public.engagement_classifications; v_first date;
  v_key text; v_status text; v_mgmt text; v_hcp int; v_sah int; v_from date; v_next int; v_id uuid;
  v_derived boolean;
begin
  select id, tenant_id, client_id, plan_start_date into p from public.care_plans where id = _care_plan_id;
  if p.id is null then
    return public._care_plan_billing_readiness(_care_plan_id);
  end if;

  -- The plan now starts before its first classification: extend the version(s) that start on the
  -- earliest date back to the plan start. Nothing could be billed before that date (there was no
  -- classification), so nothing already billed changes.
  select min(effective_from) into v_first from public.engagement_classifications where care_plan_id = _care_plan_id;
  if v_first is not null and p.plan_start_date < v_first then
    update public.engagement_classifications
       set effective_from = p.plan_start_date
     where care_plan_id = _care_plan_id and effective_from = v_first;
  end if;

  d := public._derive_engagement_classification(_care_plan_id);
  if not coalesce((d->>'live')::boolean, false) or not coalesce((d->>'classifiable')::boolean, false) then
    return public._care_plan_billing_readiness(_care_plan_id);
  end if;

  v_key := d->>'config_key';
  v_status := d->>'status';
  v_mgmt := d->>'management_type';
  v_hcp := nullif(d->>'hcp_level', '')::int;
  v_sah := nullif(d->>'sah_classification', '')::int;
  if v_sah is not null and (v_sah < 1 or v_sah > 8) then v_sah := null; end if;

  select * into cur from public.engagement_classifications
   where care_plan_id = _care_plan_id and effective_to is null
   for update;

  if cur.id is not null then
    -- Nothing material changed.
    if cur.config_key = v_key
       and coalesce(cur.management_type, '') = coalesce(v_mgmt, '')
       and coalesce(cur.hcp_level, -1) = coalesce(v_hcp, -1)
       and coalesce(cur.sah_classification, -1) = coalesce(v_sah, -1)
       and cur.status = v_status then
      return public._care_plan_billing_readiness(_care_plan_id);
    end if;
    -- Was the current classification itself read off the plan (not recorded explicitly)?
    v_derived := coalesce(cur.reason, '') like 'Recorded from the care plan (%'
              or coalesce(cur.reason, '') like 'Backfilled from care_plans at Phase 0%';
    -- Missing data never downgrades a confirmed classification. An explicit classification
    -- (set_engagement_classification) stands until the plan's own data really changes in a live
    -- write; one read off the plan follows the plan's data.
    if cur.status = 'active' and (v_status <> 'active' or not (_inputs_changed or v_derived)) then
      return public._care_plan_billing_readiness(_care_plan_id);
    end if;
    -- Still pending with nothing new: leave it.
    if cur.status = 'pending' and v_status = 'pending' and not _inputs_changed then
      return public._care_plan_billing_readiness(_care_plan_id);
    end if;

    if cur.status = 'active' then
      -- Genuine re-classification: applies from today (or the plan start, if later). The closed
      -- row keeps status 'active' so shifts before the change stay billable under their own rules.
      v_from := greatest(current_date, p.plan_start_date, cur.effective_from);
      update public.engagement_classifications
         set effective_to = greatest(v_from - 1, effective_from)
       where id = cur.id;
    else
      -- Completing (or correcting) an unconfirmed classification: it was never claimable, so the
      -- confirmed version covers the same period from the same date.
      v_from := cur.effective_from;
      update public.engagement_classifications
         set effective_to = cur.effective_from, status = 'superseded'
       where id = cur.id;
    end if;
  else
    v_from := p.plan_start_date;
  end if;

  select coalesce(max(version), 0) + 1 into v_next
    from public.engagement_classifications where care_plan_id = _care_plan_id;

  insert into public.engagement_classifications
    (tenant_id, care_plan_id, client_id, version, config_key, program, management_type,
     hcp_level, sah_classification, status, effective_from, reason, created_by)
  values
    (p.tenant_id, _care_plan_id, p.client_id, v_next, v_key,
     case when v_key like 'aged_care.%' then 'aged_care' else 'ndis' end,
     v_mgmt, v_hcp, v_sah, v_status, v_from,
     format('Recorded from the care plan (%s)%s', _context,
            case when v_status = 'pending' then ' | NDIS management type not set on the plan — pending until it is' else '' end),
     _actor)
  returning id into v_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (p.tenant_id, _actor, 'engagement_classification_set', 'care_plan', _care_plan_id,
          jsonb_build_object('classification_id', v_id, 'version', v_next, 'config_key', v_key,
                             'status', v_status, 'management_type', v_mgmt, 'effective_from', v_from,
                             'source', 'care_plan', 'context', _context,
                             'superseded_classification_id', cur.id));

  return public._care_plan_billing_readiness(_care_plan_id);
end;
$$;
revoke all on function public._sync_engagement_classification(uuid, uuid, text, boolean) from public, anon, authenticated;

-- Re-sync every live plan: a classification read off the plan that no longer matches the plan's data
-- gets a new version from today; everything else is a no-op.
do $$
declare r record; v_before int; v_after int;
begin
  select count(*) into v_before from public.engagement_classifications;
  for r in
    select cp.id from public.care_plans cp
     where cp.review_status = 'active' and cp.status = 'active'
     order by cp.created_at
  loop
    perform public._sync_engagement_classification(r.id, null, 'resync 20261019102000', false);
  end loop;
  select count(*) into v_after from public.engagement_classifications;
  raise notice 'engagement classification resync: % row(s) written', v_after - v_before;
end $$;
