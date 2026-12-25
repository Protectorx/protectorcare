-- Q40: billing counts only plans that are live on the shift's date.
--
-- WHY. resolve_shift_engagement counted and picked a client's care plans by programme and date only, with no
-- status, and _sync_engagement_classification returned early for a plan no longer live, leaving its
-- classification open. So a shift whose only plan was Cancelled (or Expired, or Under Review) still resolved
-- to it and stayed claimable (the hourly billing run would bill it and claim it through PRODA), and when a
-- plan was cancelled and replaced over the same dates (the usual case) both counted: every shift not bound to
-- a plan was 'ambiguous_engagement' and stopped billing.
--
-- WHAT
-- 1. _care_plan_live_on(plan, date): the plan is approved (review_status 'active'), not cancelled, covers the
--    date, and is either active or was live on that date (an active classification covers it: an expired or
--    under-review plan bills the dates before it stopped). A cancelled plan never counts: it is replaced, and
--    its shifts bill to the plan that replaces it.
-- 2. resolve_shift_engagement counts and picks only plans live on the shift's date. A shift bound to a plan
--    that isn't is refused ('care_plan_cancelled' / 'care_plan_not_live'); a date covered only by plans that
--    aren't live gives 'no_live_engagement_for_service_date' with those plans listed.
-- 3. When a plan stops being live, _sync_engagement_classification ends its open classification
--    (_end_engagement_classification): effective_to the day it stopped (the organisation's date), or superseded
--    if it had not started then. Shifts
--    after that have no classification, so resolve_engagement_config makes them not claimable. A plan made
--    live again has that classification reopened (engagement_classifications.ended_with_plan_status), so a pause keeps
--    what was recorded, an explicit classification included. When a plan is cancelled, claims and invoices made
--    against it are left as they are, and the organisation's managers are told what to check (claims, invoices,
--    and completed shifts in its dates not yet invoiced). A weekly invoice still a draft for a cancelled plan is
--    held at issue ('care_plan_cancelled'); a shift can't be bound to a cancelled plan (one awaiting approval
--    can be: billing waits until it is approved).
-- 4. _subcontractor_claim_engagement counts plans the same way (it took only plans active today, so an
--    expired plan's earlier visits could not be claimed).
-- 5. Existing plans that are not live have their open classification ended at the earlier of the plan's end
--    date and the day it was last changed (the nearest record of when its status changed; any later edit
--    moves it later, so it errs towards billing what was delivered), with an audit row; the managers of each
--    existing cancelled plan are told once what is left to check.

begin;

-- A classification ended because its plan stopped being live (Q40) remembers the status it had. When the plan is live
-- again it is reopened, so a pause (under review, then active again) keeps what was recorded, an explicit
-- classification included.
alter table public.engagement_classifications add column if not exists ended_with_plan_status text;
comment on column public.engagement_classifications.ended_with_plan_status is
  'Q40: set when this classification was ended because its care plan stopped being live (cancelled, expired, under '
  'review, not approved): the status it had then. When the plan is live again it is reopened with that status.';

create or replace function public._care_plan_live_on(_care_plan_id uuid, _on date)
returns boolean
language sql
stable
set search_path to 'pg_catalog', 'public'
as $$
  select coalesce((
    select cp.review_status = 'active'
       and cp.status is distinct from 'cancelled'
       and _on between cp.plan_start_date and cp.plan_end_date
       and (cp.status = 'active'
            -- stopped (expired, under review): the dates its classifications covered while it was live, all of them
            -- closed (the last one when it stopped); an open one on a stopped plan (recorded while it wasn't live)
            -- doesn't count
            or exists (select 1 from public.engagement_classifications ec
                        where ec.care_plan_id = cp.id and ec.status = 'active'
                          and ec.effective_from <= _on and ec.effective_to >= _on))
      from public.care_plans cp where cp.id = _care_plan_id), false);
$$;
comment on function public._care_plan_live_on(uuid, date) is
  'Q40: is the care plan live on this date for billing: approved, not cancelled, covering the date, and active or '
  'live then (a closed active classification covers the date: an expired or under-review plan bills the dates up to the '
  'day it stopped).';
revoke execute on function public._care_plan_live_on(uuid, date) from public, anon, authenticated;

create or replace function public._end_engagement_classification(_care_plan_id uuid, _actor uuid, _context text)
returns void
language plpgsql
volatile
security definer
set search_path to 'pg_catalog', 'public'
as $$
declare p record; ec record; v_to date; v_after_stop boolean;
begin
  select id, tenant_id, client_id, status, review_status, plan_start_date, plan_end_date into p
    from public.care_plans where id = _care_plan_id;
  if p.id is null or (p.review_status = 'active' and p.status = 'active') then
    return;
  end if;
  for ec in select * from public.engagement_classifications
             where care_plan_id = _care_plan_id and effective_to is null and status <> 'superseded'
             for update loop
    -- the day it stopped, in the organisation's time zone (shifts that day were delivered while it was live)
    v_to := least((now() at time zone public.tenant_tz(p.tenant_id))::date, p.plan_end_date);
    -- recorded while the plan was already stopped (an earlier version was ended by the stop): it was never in force
    -- while the plan was live, so it doesn't become a closed window over the stopped dates
    v_after_stop := exists (select 1 from public.engagement_classifications x
                             where x.care_plan_id = _care_plan_id and x.version < ec.version and x.ended_with_plan_status is not null);
    if v_to < ec.effective_from or v_after_stop then
      -- not started by the day it stopped, or recorded after it stopped: never in force
      update public.engagement_classifications
         set effective_to = ec.effective_from, status = 'superseded', ended_with_plan_status = ec.status where id = ec.id;
    else
      update public.engagement_classifications set effective_to = v_to, ended_with_plan_status = ec.status where id = ec.id;
    end if;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (p.tenant_id, _actor, 'engagement_classification_ended', 'care_plan', _care_plan_id,
            jsonb_build_object('classification_id', ec.id, 'version', ec.version,
                               'effective_to', case when v_to < ec.effective_from or v_after_stop then ec.effective_from else v_to end,
                               'superseded', v_to < ec.effective_from or v_after_stop, 'plan_status', p.status,
                               'plan_review_status', p.review_status, 'context', _context));
  end loop;

end $$;
comment on function public._end_engagement_classification(uuid, uuid, text) is
  'Q40: ends the open classification of a care plan that is no longer live (effective_to the day it stopped, in the '
  'organisation''s time zone, or superseded if it had not started then), remembering its status for a reopen.';

-- When a plan is cancelled, staff are told what already depends on it: claims and invoices made against it (left as
-- they are) and completed shifts in its dates not yet invoiced (they no longer bill to it).
create or replace function public._notify_cancelled_care_plan(_care_plan_id uuid, _open_only boolean default false)
returns integer
language plpgsql
volatile
security definer
set search_path to 'pg_catalog', 'public'
as $$
declare p record; v_claims int; v_invoices int; v_unbilled int; v_bound int; v_prog text; v_today date;
begin
  select cp.id, cp.tenant_id, cp.client_id, cp.plan_start_date, cp.plan_end_date,
         public._programme_of(coalesce(cp.segment, cp.plan_type)) as programme, c.name as client_name
    into p
    from public.care_plans cp left join public.clients c on c.id = cp.client_id
   where cp.id = _care_plan_id and cp.status = 'cancelled';
  if p.id is null then
    return 0;
  end if;
  v_today := (now() at time zone public.tenant_tz(p.tenant_id))::date;
  -- (_open_only, for plans cancelled before this migration: only what is still open — draft claims, invoices not
  -- yet issued, completed shifts of the last 90 days — so long-settled plans are not raised again)
  select count(*) into v_claims from public.ndis_claims nc
    join public.engagement_classifications e on e.id = nc.engagement_classification_id
   where e.care_plan_id = _care_plan_id and coalesce(nc.status, '') not in ('rejected', 'cancelled', 'void', 'voided')
     and (not _open_only or coalesce(nc.status, '') in ('draft', 'pending', 'ready'));
  select count(*) into v_invoices from public.invoices i
    join public.engagement_classifications e on e.id = i.engagement_classification_id
   where e.care_plan_id = _care_plan_id and i.deleted_at is null and i.status <> 'cancelled'
     and (not _open_only or i.status = 'draft');
  select count(*) into v_unbilled from public.client_shifts cs
   where cs.client_id = p.client_id and cs.status = 'completed'
     and cs.shift_date between p.plan_start_date and p.plan_end_date
     and (not _open_only or cs.shift_date >= v_today - 90)
     and public._programme_of(coalesce(cs.segment, 'ndis')) is not distinct from p.programme
     and (cs.care_plan_id is null or cs.care_plan_id = _care_plan_id)
     and public.shift_invoice_id(cs.id) is null;
  select count(*) into v_bound from public.client_shifts cs
   where cs.care_plan_id = _care_plan_id and cs.shift_date >= v_today and coalesce(cs.status, '') not in ('completed', 'cancelled');
  if v_claims + v_invoices + v_unbilled + v_bound = 0 then
    return 0;
  end if;
  v_prog := case when p.programme = 'aged_care' then 'aged-care' else 'NDIS' end;
  return public._notify_tenant_managers(p.tenant_id,
    'A cancelled plan has billing to check',
    format('%s''s %s plan (%s to %s) was cancelled. %s claim(s) and %s invoice(s) made against it have not been changed: check each one (it may need crediting, cancelling or moving to the plan that replaces it). %s completed shift(s) in its dates are not invoiced and no longer bill to it: add the replacing plan if there isn''t one. %s upcoming shift(s) are linked to it: link them to the plan that replaces it.',
           coalesce(nullif(btrim(p.client_name), ''), 'A participant'), v_prog,
           to_char(p.plan_start_date, 'DD Mon YYYY'), to_char(p.plan_end_date, 'DD Mon YYYY'), v_claims, v_invoices, v_unbilled, v_bound),
    'warning', '/finance');
end $$;
comment on function public._notify_cancelled_care_plan(uuid, boolean) is
  'Q40: tells the organisation''s managers what a cancelled care plan leaves to check: claims and invoices made '
  'against it, completed shifts in its dates not yet invoiced, and upcoming shifts linked to it (_open_only: only '
  'what is still open, for plans cancelled before 20261225110200).';
revoke execute on function public._notify_cancelled_care_plan(uuid, boolean) from public, anon, authenticated;

create or replace function public.tg_care_plan_cancelled_notice()
returns trigger
language plpgsql
security definer
set search_path to 'pg_catalog', 'public'
as $$
begin
  perform public._notify_cancelled_care_plan(new.id);
  return null;
end $$;
revoke execute on function public.tg_care_plan_cancelled_notice() from public, anon, authenticated;
drop trigger if exists trg_care_plan_cancelled_notice on public.care_plans;
create trigger trg_care_plan_cancelled_notice
  after update of status on public.care_plans
  for each row when (old.status is distinct from 'cancelled' and new.status = 'cancelled')
  execute function public.tg_care_plan_cancelled_notice();
revoke execute on function public._end_engagement_classification(uuid, uuid, text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.resolve_shift_engagement(_shift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare s record; v_plan uuid; v_n int; v_seg text;
begin
  select cs.id, cs.client_id, cs.care_plan_id, cs.shift_date, coalesce(cs.segment,'ndis') as segment
    into s
  from public.client_shifts cs where cs.id = _shift_id;
  if s.id is null then
    return jsonb_build_object('resolved', false, 'reason', 'shift_not_found');
  end if;

  -- (a) Explicit binding wins, provided it really is this client's engagement.
  if s.care_plan_id is not null then
    select cp.id into v_plan from public.care_plans cp
     where cp.id = s.care_plan_id and cp.client_id = s.client_id;
    -- P08c: a plan edited after the shift was bound no longer bills it.
    if v_plan is not null and not exists (
         select 1 from public.care_plans cp
          where cp.id = v_plan and s.shift_date between cp.plan_start_date and cp.plan_end_date) then
      return jsonb_build_object('resolved', false, 'reason', 'care_plan_not_covering_date', 'care_plan_id', v_plan);
    end if;
    if v_plan is not null and not exists (
         select 1 from public.care_plans cp
          where cp.id = v_plan
            and public._programme_of(coalesce(cp.segment, cp.plan_type)) is not distinct from public._programme_of(s.segment)) then
      return jsonb_build_object('resolved', false, 'reason', 'care_plan_wrong_programme', 'care_plan_id', v_plan);
    end if;
    -- Q40: a plan bills only while it is live (approved and active, or ended after the shift's date).
    if v_plan is not null and not public._care_plan_live_on(v_plan, s.shift_date) then
      return jsonb_build_object('resolved', false,
        'reason', case when (select cp.status from public.care_plans cp where cp.id = v_plan) = 'cancelled'
                       then 'care_plan_cancelled' else 'care_plan_not_live' end,
        'care_plan_id', v_plan, 'plan_status', (select cp.status from public.care_plans cp where cp.id = v_plan));
    end if;
    if v_plan is not null then
      return jsonb_build_object('resolved', true, 'care_plan_id', v_plan, 'via', 'shift.care_plan_id');
    end if;
    return jsonb_build_object('resolved', false, 'reason', 'care_plan_not_for_client');
  end if;

  -- (b) Otherwise: the client's engagement(s) of the SAME programme that are live on the service date (Q40: a
  -- cancelled plan never counts; an expired or under-review one only for dates before it stopped).
  v_seg := case when s.segment in ('aged_care','agedcare','hcp','sah') then 'aged_care' else s.segment end;
  select count(*) into v_n
  from public.care_plans cp
  where cp.client_id = s.client_id
    and case when coalesce(cp.segment, cp.plan_type) in ('aged_care','agedcare','hcp','sah')
             then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
    and s.shift_date between cp.plan_start_date and cp.plan_end_date
    and public._care_plan_live_on(cp.id, s.shift_date);

  if v_n = 0 then
    -- Say so when a plan covers the date but is not live (cancelled, expired or under review): staff act on it.
    if exists (select 1 from public.care_plans cp
                where cp.client_id = s.client_id
                  and case when coalesce(cp.segment, cp.plan_type) in ('aged_care','agedcare','hcp','sah')
                           then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
                  and s.shift_date between cp.plan_start_date and cp.plan_end_date) then
      return jsonb_build_object('resolved', false, 'reason', 'no_live_engagement_for_service_date',
        'plans_not_live', (select jsonb_agg(jsonb_build_object('care_plan_id', cp.id, 'status', cp.status, 'review_status', cp.review_status))
                             from public.care_plans cp
                            where cp.client_id = s.client_id
                              and case when coalesce(cp.segment, cp.plan_type) in ('aged_care','agedcare','hcp','sah')
                                       then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
                              and s.shift_date between cp.plan_start_date and cp.plan_end_date));
    end if;
    return jsonb_build_object('resolved', false, 'reason', 'no_engagement_for_service_date');
  elsif v_n > 1 then
    -- Never guess between concurrent engagements — the operator must bind the shift explicitly.
    return jsonb_build_object('resolved', false, 'reason', 'ambiguous_engagement', 'candidates', v_n);
  end if;

  select cp.id into v_plan
  from public.care_plans cp
  where cp.client_id = s.client_id
    and case when coalesce(cp.segment, cp.plan_type) in ('aged_care','agedcare','hcp','sah')
             then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
    and s.shift_date between cp.plan_start_date and cp.plan_end_date
    and public._care_plan_live_on(cp.id, s.shift_date);
  return jsonb_build_object('resolved', true, 'care_plan_id', v_plan, 'via', 'derived_from_segment_and_date');
end; $function$;

CREATE OR REPLACE FUNCTION public._sync_engagement_classification(_care_plan_id uuid, _actor uuid, _context text, _inputs_changed boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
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
  -- Q40: a plan that stops being live (cancelled, expired, under review, or no longer approved) ends its
  -- classification: shifts up to yesterday keep their rules, later ones have none (not claimable). One that
  -- had not started yet was never in force: it is superseded. A cancelled plan with claims or invoices
  -- already made against it is left as it is, and the organisation's admins are told.
  if not coalesce((d->>'live')::boolean, false) then
    perform public._end_engagement_classification(_care_plan_id, _actor, _context);
    return public._care_plan_billing_readiness(_care_plan_id);
  end if;
  -- Live again after a pause: the classification its plan's stop ended (the latest version) is reopened, and the
  -- rest of this function treats it as the current one (a change saved meanwhile re-classifies from today).
  if not exists (select 1 from public.engagement_classifications where care_plan_id = _care_plan_id and effective_to is null) then
    update public.engagement_classifications ec
       set effective_to = null, status = ec.ended_with_plan_status, ended_with_plan_status = null
     where ec.care_plan_id = _care_plan_id and ec.ended_with_plan_status is not null
       and ec.version = (select max(x.version) from public.engagement_classifications x where x.care_plan_id = _care_plan_id)
    returning ec.id into v_id;
    if v_id is not null then
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (p.tenant_id, _actor, 'engagement_classification_reopened', 'care_plan', _care_plan_id,
              jsonb_build_object('classification_id', v_id, 'context', _context));
      v_id := null;
    end if;
  end if;
  if not coalesce((d->>'classifiable')::boolean, false) then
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
      v_from := greatest((now() at time zone public.tenant_tz(p.tenant_id))::date, p.plan_start_date, cur.effective_from);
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
$function$;

CREATE OR REPLACE FUNCTION public._subcontractor_claim_engagement(_participant_id uuid, _shift_date date, _item text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare v_seg text; v_name text; v_n int; v_plan uuid; v_cfg jsonb; v_problem text;
begin
  select case when coalesce(cl.segment, 'ndis') in ('aged_care', 'agedcare', 'hcp', 'sah') then 'aged_care'
              else coalesce(cl.segment, 'ndis') end, cl.name
    into v_seg, v_name
    from public.clients cl where cl.id = _participant_id;
  select count(*), (array_agg(cp.id))[1] into v_n, v_plan
    from public.care_plans cp
   where cp.client_id = _participant_id
     and case when coalesce(cp.segment, cp.plan_type) in ('aged_care', 'agedcare', 'hcp', 'sah')
              then 'aged_care' else coalesce(cp.segment, cp.plan_type) end = v_seg
     and _shift_date between cp.plan_start_date and cp.plan_end_date
     -- Q40: live on the visit's date, as resolve_shift_engagement counts it.
     and public._care_plan_live_on(cp.id, _shift_date);
  if v_n = 0 then
    v_problem := format('No active plan of the participant covers %s (no_engagement_for_service_date): the claim can''t be billed.', _shift_date);
  elsif v_n > 1 then
    v_problem := format('More than one active plan of the participant covers %s (ambiguous_engagement): the claim can''t be billed.', _shift_date);
  else
    v_cfg := public.resolve_engagement_config(v_plan, _shift_date);
    if not coalesce((v_cfg->>'claimable')::boolean, false) then
      v_problem := format('The participant''s engagement is not claimable on %s (%s): the claim can''t be billed.',
                          _shift_date, coalesce(v_cfg->>'reason', 'classification_not_claimable'));
    elsif v_cfg->>'claim_route' is null or v_cfg->>'claim_route' = 'none' then
      v_problem := format('The participant''s engagement has no claim route on %s: the claim can''t be billed.', _shift_date);
    elsif v_cfg->>'claim_route' = 'ndia_proda' and _item is null then
      v_problem := 'An NDIA-managed claim needs an NDIS support item on the visit: the claim can''t be billed.';
    end if;
  end if;
  return jsonb_build_object('problem', v_problem, 'segment', v_seg, 'participant_name', v_name,
                            'care_plan_id', case when v_problem is null then v_plan end,
                            'config', case when v_problem is null then v_cfg end);
end $function$;

-- In-place patches (each: line endings normalised, every anchor exactly once, read back, skipped when present).
do $q40$
declare
  r record; v_def text; v_new text; i int;
begin
  for r in select * from (values
    -- 1. a weekly invoice still a draft for a cancelled plan is held at issue (the hourly week close and Issue now)
    ('public._issue_weekly_invoice(uuid,uuid)'::text, 'Q40: a weekly draft of a cancelled plan',
     array[E'  if inv.reopened_at is not null then\n    return jsonb_build_object(\'issued\', false, \'invoice_id\', _invoice_id, \'reason\', \'reopened_use_reissue\',\n                              \'invoice_number\', inv.invoice_number);\n  end if;\n'],
     array[E'  if inv.reopened_at is not null then\n    return jsonb_build_object(\'issued\', false, \'invoice_id\', _invoice_id, \'reason\', \'reopened_use_reissue\',\n                              \'invoice_number\', inv.invoice_number);\n  end if;\n'
        || E'  -- Q40: a weekly draft of a cancelled plan is not issued (or claimed): staff move its lines to the plan that\n'
        || E'  -- replaces it, or cancel it.\n'
        || E'  if inv.billing_care_plan_id is not null\n'
        || E'     and exists (select 1 from public.care_plans cp where cp.id = inv.billing_care_plan_id and cp.status = \'cancelled\') then\n'
        || E'    return jsonb_build_object(\'issued\', false, \'invoice_id\', _invoice_id, \'reason\', \'care_plan_cancelled\',\n'
        || E'                              \'invoice_number\', inv.invoice_number);\n'
        || E'  end if;\n']),
    -- 2. a shift can't be bound to a cancelled plan (one awaiting approval can be: intake rosters against it, and
    --    billing waits until it is approved)
    ('public.tg_client_shifts_care_plan_binding()', 'Q40: a cancelled plan',
     array[E'  select cp.id, cp.client_id, cp.tenant_id, cp.plan_start_date, cp.plan_end_date,\n',
           E'  if p.client_id is distinct from new.client_id then\n'],
     array[E'  select cp.id, cp.client_id, cp.tenant_id, cp.plan_start_date, cp.plan_end_date, cp.status, cp.review_status,\n',
           E'  -- Q40: a cancelled plan bills nothing, so a shift isn\'t bound to it.\n'
        || E'  if p.status = \'cancelled\' then\n'
        || E'    raise exception \'The plan chosen for this shift was cancelled. Choose the plan that replaces it.\' using errcode = \'22023\';\n'
        || E'  end if;\n'
        || E'  if p.review_status = \'dismissed\' then\n'
        || E'    raise exception \'The plan chosen for this shift was rejected at review. Choose another.\' using errcode = \'22023\';\n'
        || E'  end if;\n'
        || E'  if p.client_id is distinct from new.client_id then\n']),
    -- 3. a disputed weekly invoice of a cancelled plan is not re-issued (that would draft claims against it)
    ('public.reissue_weekly_invoice(uuid,text)', 'Q40: a disputed weekly invoice of a cancelled plan',
     array[E'    raise exception \'Only a disputed weekly invoice that was reverted to draft can be re-issued\' using errcode = \'22023\';\n  end if;\n'],
     array[E'    raise exception \'Only a disputed weekly invoice that was reverted to draft can be re-issued\' using errcode = \'22023\';\n  end if;\n'
        || E'  -- Q40: a disputed weekly invoice of a cancelled plan is not re-issued (that would draft claims against it).\n'
        || E'  if inv.billing_care_plan_id is not null\n'
        || E'     and exists (select 1 from public.care_plans cp where cp.id = inv.billing_care_plan_id and cp.status = \'cancelled\') then\n'
        || E'    raise exception \'This invoice\'\'s care plan was cancelled: move its shifts to the plan that replaces it, or cancel the invoice.\' using errcode = \'22023\';\n'
        || E'  end if;\n']),
    -- 4. the billing blocker sentence for the new reasons
    ('public._shift_billing_blocker(uuid,text)', 'Q40: no live plan',
     array[E'  elsif coalesce(_reason, \'\') not in (\'no_classification\','],
     array[E'  -- Q40: no live plan\n'
        || E'  elsif _reason = \'no_live_engagement_for_service_date\' then\n'
        || E'    return format(\'%s has no active %s care plan for %s: the plan covering that date is cancelled, expired, under review or not yet approved. Make the right plan active, or add the plan that replaces it, then invoice again.\',\n'
        || E'                  v_who, case when s.segment = \'aged_care\' then \'aged-care\' else \'NDIS\' end, to_char(s.shift_date, \'DD Mon YYYY\'));\n'
        || E'  elsif _reason = \'care_plan_cancelled\' then\n'
        || E'    return format(\'The shift on %s is linked to a care plan that was cancelled. Link it to the plan that replaces it, then invoice again.\',\n'
        || E'                  to_char(s.shift_date, \'DD Mon YYYY\'));\n'
        || E'  elsif _reason = \'care_plan_not_live\' then\n'
        || E'    return format(\'The shift on %s is linked to a care plan that was not active on that date (it had stopped, or is not yet approved). Link it to the right plan, then invoice again.\',\n'
        || E'                  to_char(s.shift_date, \'DD Mon YYYY\'));\n'
        || E'  elsif coalesce(_reason, \'\') not in (\'no_classification\','])
  ) as t(fn, marker, anchors, repls) loop
    v_def := replace(pg_get_functiondef(r.fn::regprocedure), E'\r\n', E'\n');
    continue when position(r.marker in v_def) > 0;
    v_new := v_def;
    for i in 1 .. array_length(r.anchors, 1) loop
      if (length(v_new) - length(replace(v_new, r.anchors[i], ''))) <> length(r.anchors[i]) then
        raise exception '%: an anchor for 20261225110200 was not found exactly once', r.fn;
      end if;
      v_new := replace(v_new, r.anchors[i], r.repls[i]);
    end loop;
    execute v_new;
    if position(r.marker in replace(pg_get_functiondef(r.fn::regprocedure), E'\r\n', E'\n')) = 0 then
      raise exception '%: 20261225110200 did not take', r.fn;
    end if;
  end loop;
end $q40$;

-- The two new audit actions are server-only (written by SECURITY DEFINER functions only). Patched in place after
-- normalising line endings; skipped when already there.
do $q40$
declare
  v_def text := replace(pg_get_functiondef('public.audit_server_only_actions()'::regprocedure), E'\r\n', E'\n');
  v_anchor text := '''engagement_classification_set'',';
begin
  if position('''engagement_classification_ended''' in v_def) > 0 then
    return;
  end if;
  if (length(v_def) - length(replace(v_def, v_anchor, ''))) <> length(v_anchor) then
    raise exception 'audit_server_only_actions(): the anchor engagement_classification_set was not found exactly once';
  end if;
  execute replace(v_def, v_anchor, v_anchor || ' ''engagement_classification_ended'', ''engagement_classification_reopened'',');
end $q40$;

-- Existing plans that are not live: end their open classification at the earlier of the plan's end date and the day
-- the plan was last changed (when its status was most likely set; that day still bills, as when a plan stops now).
with closing as (
  select ec.id, ec.effective_from,
         least(cp.plan_end_date, (cp.updated_at at time zone public.tenant_tz(cp.tenant_id))::date) as v_to
    from public.engagement_classifications ec
    join public.care_plans cp on cp.id = ec.care_plan_id
   where ec.effective_to is null and ec.status <> 'superseded'
     and not (cp.review_status = 'active' and cp.status = 'active')
)
, ended as (
  update public.engagement_classifications ec
     set effective_to = greatest(c.v_to, c.effective_from),
         status = case when c.v_to < c.effective_from then 'superseded' else ec.status end,
         ended_with_plan_status = ec.status
    from closing c
   where ec.id = c.id
  returning ec.id, ec.tenant_id, ec.care_plan_id, ec.version, ec.effective_to, ec.status
)
insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
select e.tenant_id, null, 'engagement_classification_ended', 'care_plan', e.care_plan_id,
       jsonb_build_object('classification_id', e.id, 'version', e.version, 'effective_to', e.effective_to,
                          'superseded', e.status = 'superseded', 'context', '20261225110200 backfill')
  from ended e;

-- Existing cancelled plans: their managers are told once what is still open to check (if anything).
select public._notify_cancelled_care_plan(cp.id, true) from public.care_plans cp where cp.status = 'cancelled';

commit;
