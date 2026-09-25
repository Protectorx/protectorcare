-- PLAN REVIEWS — Desktop design → Provider "Plan reviews: plans ending within 60 days trigger
-- preparation automatically", with an evidence pack built from shift records and the goal timeline.
--
-- * plan_review_board(): every active plan with days left, its trigger date (end − 60 days), the
--   burn pace (share of funds used ÷ share of the plan elapsed) and where it stands:
--     watching        more than 60 days left, spending on pace
--     early_review    spending ≥ 1.25× plan pace with at least a quarter of the plan elapsed —
--                     funds would run out before the plan ends
--     due             60 days or fewer left
-- * run_plan_review_triggers() (daily cron): a plan reaching 60 days gets a review opened in
--   'preparing' with its evidence pack built and managers told; a plan burning too fast gets a
--   'suggested' review (told once) that staff start when ready.
-- * The evidence pack (jsonb, rebuilt on demand): delivery by support item, goals with linked
--   notes, incidents by severity, note counts, spend per funding bucket and the burn figures.

create table if not exists public.plan_reviews (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references public.tenants(id) on delete cascade,
  client_id         uuid not null references public.clients(id) on delete cascade,
  care_plan_id      uuid not null references public.care_plans(id) on delete cascade,
  reason            text not null check (reason in ('due_60','burn_rate','manual')),
  status            text not null default 'preparing' check (status in ('suggested','preparing','ready','submitted','closed')),
  plan_end_date     date,
  evidence          jsonb,
  evidence_built_at timestamptz,
  notes             text,
  started_by        uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  closed_at         timestamptz
);
create unique index if not exists plan_reviews_one_open on public.plan_reviews (care_plan_id) where status <> 'closed';
create index if not exists plan_reviews_tenant_idx on public.plan_reviews (tenant_id, status);

alter table public.plan_reviews enable row level security;
drop policy if exists pr_staff_read on public.plan_reviews;
create policy pr_staff_read on public.plan_reviews for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));
revoke insert, update, delete on public.plan_reviews from anon, authenticated;
revoke all on public.plan_reviews from anon;
do $$ begin
  create policy auditor_no_insert on public.plan_reviews as restrictive for insert to authenticated with check (not public.current_user_is_auditor());
  create policy auditor_no_update on public.plan_reviews as restrictive for update to authenticated using (not public.current_user_is_auditor());
  create policy auditor_no_delete on public.plan_reviews as restrictive for delete to authenticated using (not public.current_user_is_auditor());
exception when duplicate_object then null; end $$;

-- Burn figures for a plan, as of _on.
create or replace function public._plan_burn(_care_plan_id uuid, _on date default current_date)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_catalog' as $$
  with p as (
    select id, plan_start_date as s, plan_end_date as e, coalesce(total_budget, 0) as budget
      from public.care_plans where id = _care_plan_id
  ), b as (
    select coalesce(sum(coalesce(allocated_amount, 0)), 0) as alloc,
           coalesce(sum(coalesce(spent_amount, 0) + coalesce(committed_amount, 0)), 0) as used
      from public.funding_buckets
     where care_plan_id = _care_plan_id and coalesce(is_active, true) and coalesce(review_status, 'active') = 'active'
  ), f as (
    select p.*, case when b.alloc > 0 then b.alloc else p.budget end as funds, b.used,
           case when p.s is null or p.e is null or p.e <= p.s then null
                else least(1.0, greatest(0.0, (_on - p.s)::numeric / (p.e - p.s))) end as elapsed
      from p, b
  )
  select jsonb_build_object(
    'funds', round(funds, 2), 'used', round(used, 2),
    'used_pct', case when funds > 0 then round(used / funds * 100, 1) end,
    'elapsed_pct', case when elapsed is not null then round(elapsed * 100, 1) end,
    'pace', case when funds > 0 and elapsed > 0 then round((used / funds) / elapsed, 2) end,
    'exhausts_on', case when funds > 0 and used > 0 and elapsed > 0 and s is not null
                        then (s + ((funds / (used / greatest(_on - s, 1))))::int) end)
  from f;
$$;
revoke all on function public._plan_burn(uuid, date) from public, anon, authenticated;

create or replace function public._build_plan_review_evidence(_care_plan_id uuid)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare p record; v_to date;
begin
  select cp.*, c.name as client_name into p
    from public.care_plans cp join public.clients c on c.id = cp.client_id where cp.id = _care_plan_id;
  if p.id is null then return null; end if;
  v_to := least(coalesce(p.plan_end_date, current_date), current_date);

  return jsonb_build_object(
    'client', p.client_name,
    'segment', p.segment,
    'period', jsonb_build_object('from', p.plan_start_date, 'to', p.plan_end_date, 'as_of', current_date),
    'burn', public._plan_burn(_care_plan_id),
    'delivery', (
      select jsonb_build_object(
        'shifts', count(*),
        'hours', round(coalesce(sum(extract(epoch from (
                   (s.shift_date + s.end_time + case when s.end_time <= s.start_time then interval '1 day' else interval '0' end)
                   - (s.shift_date + s.start_time))) / 3600.0), 0)::numeric, 1),
        'first', min(s.shift_date), 'last', max(s.shift_date),
        'cancelled', (select count(*) from public.client_shifts x
                       where x.client_id = p.client_id and x.status = 'cancelled'
                         and x.shift_date between coalesce(p.plan_start_date, x.shift_date) and v_to))
        from public.client_shifts s
       where s.client_id = p.client_id and s.status in ('completed','approved')
         and s.start_time is not null and s.end_time is not null
         and s.shift_date between coalesce(p.plan_start_date, s.shift_date) and v_to),
    'spend_by_category', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'category', b.category_name, 'allocated', round(coalesce(b.allocated_amount, 0), 2),
               'used', round(coalesce(b.spent_amount, 0) + coalesce(b.committed_amount, 0), 2),
               'used_pct', case when coalesce(b.allocated_amount, 0) > 0
                                then round((coalesce(b.spent_amount, 0) + coalesce(b.committed_amount, 0)) / b.allocated_amount * 100, 1) end)
               order by b.category_name), '[]'::jsonb)
        from public.funding_buckets b
       where b.care_plan_id = _care_plan_id and coalesce(b.is_active, true) and coalesce(b.review_status, 'active') = 'active'),
    'goals', (
      select coalesce(jsonb_agg(jsonb_build_object(
               'goal', g.goal_text, 'category', g.category, 'status', coalesce(g.status, 'in_progress'),
               'target_date', g.target_date, 'progress', g.progress_notes,
               'linked_notes', (select count(*) from public.client_notes n where n.related_goal_id = g.id),
               'last_note', (select max(n.created_at)::date from public.client_notes n where n.related_goal_id = g.id))
               order by g.created_at), '[]'::jsonb)
        from public.care_plan_goals g
       where g.care_plan_id = _care_plan_id and coalesce(g.review_status, 'active') = 'active'),
    'incidents', (
      select jsonb_build_object('total', coalesce(sum(n), 0),
               'by_severity', coalesce(jsonb_object_agg(sev, n) filter (where sev is not null), '{}'::jsonb))
        from (select coalesce(i.severity, 'unrated') as sev, count(*) as n
                from public.incidents i
               where i.client_id = p.client_id
                 and coalesce(i.occurred_at, i.created_at)::date between coalesce(p.plan_start_date, '-infinity'::date) and v_to
               group by 1) x),
    'notes', jsonb_build_object(
      'shift_notes', (select count(*) from public.shift_notes n where n.client_id = p.client_id
                        and n.created_at::date between coalesce(p.plan_start_date, '-infinity'::date) and v_to),
      'case_notes', (select count(*) from public.client_notes n where n.client_id = p.client_id
                        and n.created_at::date between coalesce(p.plan_start_date, '-infinity'::date) and v_to))
  );
end; $$;
revoke all on function public._build_plan_review_evidence(uuid) from public, anon, authenticated;

create or replace function public.plan_review_board()
returns table(care_plan_id uuid, client_id uuid, client_name text, segment text, plan_end_date date, days_left integer,
              trigger_date date, burn jsonb, stage text, review_id uuid, review_status text, review_reason text,
              evidence_built_at timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); v_tenant uuid;
begin
  if v_uid is null then return; end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null or not public.is_tenant_staff(v_uid) then return; end if;
  return query
  with plans as (
    select cp.id, cp.client_id, c.name, cp.segment, cp.plan_end_date, public._plan_burn(cp.id) as burn
      from public.care_plans cp join public.clients c on c.id = cp.client_id
     where cp.tenant_id = v_tenant and coalesce(cp.review_status, 'active') = 'active'
       and coalesce(cp.status, 'active') = 'active'
       and cp.plan_end_date is not null and cp.plan_end_date >= current_date - 30
  )
  select pl.id, pl.client_id, pl.name, pl.segment, pl.plan_end_date, (pl.plan_end_date - current_date)::int,
         pl.plan_end_date - 60, pl.burn,
         case when pl.plan_end_date - current_date <= 60 then 'due'
              when (pl.burn->>'pace')::numeric >= 1.25 and (pl.burn->>'elapsed_pct')::numeric >= 25 then 'early_review'
              else 'watching' end,
         r.id, r.status, r.reason, r.evidence_built_at
    from plans pl
    left join public.plan_reviews r on r.care_plan_id = pl.id and r.status <> 'closed'
   order by pl.plan_end_date;
end; $$;
revoke all on function public.plan_review_board() from public, anon;
grant execute on function public.plan_review_board() to authenticated;

-- Staff: start (or re-open the evidence of) a review for a plan; builds the evidence pack.
create or replace function public.start_plan_review(_care_plan_id uuid)
returns uuid language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); p record; v_id uuid;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select id, tenant_id, client_id, plan_end_date into p from public.care_plans where id = _care_plan_id;
  if p.id is null or p.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;

  select id into v_id from public.plan_reviews where care_plan_id = p.id and status <> 'closed' for update;
  if v_id is null then
    insert into public.plan_reviews (tenant_id, client_id, care_plan_id, reason, status, plan_end_date, evidence, evidence_built_at, started_by)
    values (p.tenant_id, p.client_id, p.id, 'manual', 'preparing', p.plan_end_date,
            public._build_plan_review_evidence(p.id), now(), v_uid)
    returning id into v_id;
  else
    update public.plan_reviews
       set status = case when status = 'suggested' then 'preparing' else status end,
           started_by = coalesce(started_by, v_uid),
           evidence = public._build_plan_review_evidence(p.id), evidence_built_at = now(), updated_at = now()
     where id = v_id;
  end if;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (p.tenant_id, v_uid, 'plan_review_evidence_built', 'plan_review', v_id, jsonb_build_object('care_plan_id', p.id));
  return v_id;
end; $$;
revoke all on function public.start_plan_review(uuid) from public, anon;
grant execute on function public.start_plan_review(uuid) to authenticated;

create or replace function public.set_plan_review_status(_review_id uuid, _status text, _notes text default null)
returns void language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r record;
begin
  if v_uid is null then raise exception 'unauthenticated'; end if;
  if public.current_user_is_auditor() then raise exception 'read_only'; end if;
  select * into r from public.plan_reviews where id = _review_id for update;
  if r.id is null or r.tenant_id is distinct from public.get_user_tenant_id(v_uid) then raise exception 'not_found'; end if;
  if not public.is_tenant_staff(v_uid) then raise exception 'not_authorised'; end if;
  if _status not in ('preparing','ready','submitted','closed') then raise exception 'invalid_status'; end if;
  if r.status = 'closed' then raise exception 'review_closed'; end if;
  if _status in ('ready','submitted') and r.evidence is null then raise exception 'evidence_missing'; end if;
  update public.plan_reviews
     set status = _status, notes = coalesce(nullif(btrim(_notes), ''), notes), updated_at = now(),
         closed_at = case when _status = 'closed' then now() end
   where id = r.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (r.tenant_id, v_uid, 'plan_review_status', 'plan_review', r.id, jsonb_build_object('status', r.status), jsonb_build_object('status', _status));
end; $$;
revoke all on function public.set_plan_review_status(uuid, text, text) from public, anon;
grant execute on function public.set_plan_review_status(uuid, text, text) to authenticated;

-- Daily: open reviews for plans at 60 days, suggest early reviews for plans burning too fast.
create or replace function public.run_plan_review_triggers()
returns jsonb language plpgsql security definer set search_path to 'public', 'pg_catalog' as $$
declare p record; v_burn jsonb; v_due int := 0; v_early int := 0;
begin
  for p in
    select cp.id, cp.tenant_id, cp.client_id, cp.plan_end_date, c.name
      from public.care_plans cp join public.clients c on c.id = cp.client_id
     where coalesce(cp.review_status, 'active') = 'active' and coalesce(cp.status, 'active') = 'active'
       and cp.plan_end_date is not null and cp.plan_end_date >= current_date
       and not exists (select 1 from public.plan_reviews r where r.care_plan_id = cp.id and r.status not in ('closed','suggested'))
  loop
    if p.plan_end_date - current_date <= 60 then
      -- once per plan end: a review already opened (or closed) in this 60-day window counts
      continue when exists (select 1 from public.plan_reviews r where r.care_plan_id = p.id and r.status <> 'suggested'
                              and r.created_at::date >= p.plan_end_date - 60);
      -- a suggested review becomes the real one
      update public.plan_reviews set status = 'preparing', reason = 'due_60', evidence = public._build_plan_review_evidence(p.id),
             evidence_built_at = now(), updated_at = now()
       where care_plan_id = p.id and status = 'suggested';
      if not found then
        insert into public.plan_reviews (tenant_id, client_id, care_plan_id, reason, status, plan_end_date, evidence, evidence_built_at)
        values (p.tenant_id, p.client_id, p.id, 'due_60', 'preparing', p.plan_end_date, public._build_plan_review_evidence(p.id), now());
      end if;
      perform public._notify_tenant_managers(p.tenant_id, 'Plan review due',
        format('%s’s plan ends %s. The evidence pack is ready to check.', p.name, to_char(p.plan_end_date, 'DD Mon YYYY')),
        'info', '/client-management?tab=plan_reviews');
      v_due := v_due + 1;
    else
      -- early-review suggestion at most once per 90 days
      continue when exists (select 1 from public.plan_reviews r where r.care_plan_id = p.id
                              and (r.status <> 'closed' or r.created_at > now() - interval '90 days'));
      v_burn := public._plan_burn(p.id);
      if (v_burn->>'pace')::numeric >= 1.25 and (v_burn->>'elapsed_pct')::numeric >= 25 then
        insert into public.plan_reviews (tenant_id, client_id, care_plan_id, reason, status, plan_end_date)
        values (p.tenant_id, p.client_id, p.id, 'burn_rate', 'suggested', p.plan_end_date);
        perform public._notify_tenant_managers(p.tenant_id, 'Early plan review suggested',
          format('%s is spending at %s× plan pace — funds run out around %s, before the plan ends %s.',
                 p.name, v_burn->>'pace', coalesce(to_char((v_burn->>'exhausts_on')::date, 'DD Mon YYYY'), 'early'),
                 to_char(p.plan_end_date, 'DD Mon YYYY')),
          'warning', '/client-management?tab=plan_reviews');
        v_early := v_early + 1;
      end if;
    end if;
  end loop;
  return jsonb_build_object('due', v_due, 'early', v_early);
end; $$;
revoke all on function public.run_plan_review_triggers() from public, anon, authenticated;
grant execute on function public.run_plan_review_triggers() to service_role;

select cron.schedule('plan-review-triggers', '40 20 * * *', $CRON$ select public.run_plan_review_triggers(); $CRON$)
 where not exists (select 1 from cron.job where jobname = 'plan-review-triggers');
