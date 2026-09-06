-- Phase C3 — restrictive-practice monthly reporting + behaviour support plan
-- clocks (the two remaining statutory cycles the gap analysis found ABSENT).
--
-- 1. restrictive_practice_uses — the actual USE log (append-only; corrections
--    are new rows). Until now "use" existed only as a printable paper form, so
--    the monthly report to the Commissioner had nothing to count.
-- 2. rp_monthly_reports — one row per tenant-month, INCLUDING nil-use months
--    (the Commission requires nil reports). Due = N business days after month
--    end (Commission guidance: 5; the day is set by the Commissioner's form,
--    not the Rules, so N is tenant-configurable via
--    tenant_settings.settings->>'rp_report_due_business_days').
-- 3. behaviour_support_plans — the BSP entity with its two statutory clocks:
--    interim within 1 MONTH of practitioner engagement, comprehensive within
--    6 MONTHS (NDIS RP & Behaviour Support Rules). Reminders run daily.
-- 4. run_rp_monthly_cycle() — idempotent daily job: creates the prior month's
--    report rows, counts uses, flips overdue, nags on BSP clocks.

-- ---------------------------------------------------------------------------
-- 1. The use log (append-only)
-- ---------------------------------------------------------------------------
create table if not exists public.restrictive_practice_uses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid references public.clients(id) on delete set null,
  authorisation_id uuid references public.restrictive_practice_authorisations(id) on delete set null,
  practice_type text not null,
  used_at timestamptz not null default now(),
  duration_minutes integer,
  details text,
  logged_by uuid,
  created_at timestamptz not null default now()
);

create index if not exists rp_uses_tenant_month_idx on public.restrictive_practice_uses (tenant_id, used_at);

create or replace function public.tg_rp_use_append_only()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
begin
  if auth.uid() is not null then
    raise exception 'restrictive-practice use records are append-only — corrections are new rows'
      using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists trg_rp_use_append_only on public.restrictive_practice_uses;
create trigger trg_rp_use_append_only
  before update or delete on public.restrictive_practice_uses
  for each row execute function public.tg_rp_use_append_only();

alter table public.restrictive_practice_uses enable row level security;

drop policy if exists rpu_read on public.restrictive_practice_uses;
create policy rpu_read on public.restrictive_practice_uses for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));

-- Staff log use; a WORKER logs the use they were part of (RBAC: worker C(log use)).
drop policy if exists rpu_insert on public.restrictive_practice_uses;
create policy rpu_insert on public.restrictive_practice_uses for insert to authenticated
  with check (tenant_id = public.get_user_tenant_id(auth.uid())
              and (public.is_tenant_staff(auth.uid()) or public.my_employee_id() is not null));

create policy auditor_no_insert on public.restrictive_practice_uses as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.restrictive_practice_uses as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.restrictive_practice_uses as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

grant select, insert on public.restrictive_practice_uses to authenticated;
grant select, insert, update, delete on public.restrictive_practice_uses to service_role;

comment on table public.restrictive_practice_uses is
  'Every USE of a restrictive practice, logged when it happened (append-only; corrections are new '
  'rows; 7-year retention class). Feeds the monthly report to the Commissioner.';

-- ---------------------------------------------------------------------------
-- 2. The monthly report register (nil months included)
-- ---------------------------------------------------------------------------
create table if not exists public.rp_monthly_reports (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  period_month date not null,           -- first day of the reported month
  due_at timestamptz not null,
  status text not null default 'pending',
  use_count integer not null default 0,
  nil_use boolean not null default true,
  submitted_at timestamptz,
  submitted_by uuid,
  reference_number text,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, period_month)
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'rpmr_status_ck') then
    alter table public.rp_monthly_reports
      add constraint rpmr_status_ck check (status in ('pending', 'submitted', 'overdue'));
  end if;
end $$;

alter table public.rp_monthly_reports enable row level security;

drop policy if exists rpmr_read on public.rp_monthly_reports;
create policy rpmr_read on public.rp_monthly_reports for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists rpmr_write on public.rp_monthly_reports;
create policy rpmr_write on public.rp_monthly_reports for update to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));

create policy auditor_no_insert on public.rp_monthly_reports as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.rp_monthly_reports as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.rp_monthly_reports as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

grant select, update on public.rp_monthly_reports to authenticated;
grant select, insert, update, delete on public.rp_monthly_reports to service_role;

comment on table public.rp_monthly_reports is
  'Monthly restrictive-practice report to the Commissioner, one row per tenant-month INCLUDING '
  'nil-use months. Rows are created by run_rp_monthly_cycle(); staff mark them submitted. Due = '
  'N business days after month end (tenant_settings rp_report_due_business_days, default 5 per '
  'Commission guidance — the exact day is the Commissioner''s form, not the Rules).';

-- ---------------------------------------------------------------------------
-- 3. Behaviour support plans, with the interim/comprehensive clocks
-- ---------------------------------------------------------------------------
create table if not exists public.behaviour_support_plans (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  client_id uuid not null references public.clients(id) on delete cascade,
  practitioner_name text,
  practitioner_contact text,
  engaged_on date not null default current_date,
  interim_due date,
  comprehensive_due date,
  interim_lodged_at timestamptz,
  comprehensive_lodged_at timestamptz,
  review_due date,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists bsp_tenant_idx on public.behaviour_support_plans (tenant_id, client_id);

-- The clocks are LAW, not user input: interim +1 month, comprehensive +6
-- months from practitioner engagement (mirrors RATES.clocks.bspInterimMonths /
-- bspComprehensiveMonths). Recomputed if engagement is corrected; a manual
-- narrower date survives only if earlier than the statutory one.
create or replace function public.tg_bsp_clocks()
returns trigger language plpgsql security definer
set search_path to 'public', 'pg_catalog' as $$
declare v_interim date; v_comp date;
begin
  v_interim := (new.engaged_on + interval '1 month')::date;
  v_comp    := (new.engaged_on + interval '6 months')::date;
  new.interim_due       := least(coalesce(new.interim_due, v_interim), v_interim);
  new.comprehensive_due := least(coalesce(new.comprehensive_due, v_comp), v_comp);
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists trg_bsp_clocks on public.behaviour_support_plans;
create trigger trg_bsp_clocks
  before insert or update of engaged_on, interim_due, comprehensive_due
  on public.behaviour_support_plans
  for each row execute function public.tg_bsp_clocks();

alter table public.behaviour_support_plans enable row level security;

drop policy if exists bsp_read on public.behaviour_support_plans;
create policy bsp_read on public.behaviour_support_plans for select to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()));
drop policy if exists bsp_write on public.behaviour_support_plans;
create policy bsp_write on public.behaviour_support_plans for all to authenticated
  using (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()))
  with check (tenant_id = public.get_user_tenant_id(auth.uid()) and public.is_tenant_staff(auth.uid()));

create policy auditor_no_insert on public.behaviour_support_plans as restrictive for insert to authenticated
  with check (not public.current_user_is_auditor());
create policy auditor_no_update on public.behaviour_support_plans as restrictive for update to authenticated
  using (not public.current_user_is_auditor());
create policy auditor_no_delete on public.behaviour_support_plans as restrictive for delete to authenticated
  using (not public.current_user_is_auditor());

grant select, insert, update, delete on public.behaviour_support_plans to authenticated;
grant select, insert, update, delete on public.behaviour_support_plans to service_role;

comment on table public.behaviour_support_plans is
  'Behaviour support plan lifecycle per participant: interim due 1 MONTH and comprehensive due 6 '
  'MONTHS from practitioner engagement (NDIS RP & Behaviour Support Rules). Clocks are '
  'trigger-computed from engaged_on; run_rp_monthly_cycle() nags as they approach/lapse.';

-- Link authorisations to the BSP entity (bsp_reference stays as legacy free text).
alter table public.restrictive_practice_authorisations
  add column if not exists bsp_id uuid references public.behaviour_support_plans(id) on delete set null;

-- ---------------------------------------------------------------------------
-- 4. The daily cycle: create monthly rows, count uses, flip overdue, nag BSP clocks
-- ---------------------------------------------------------------------------
create or replace function public.run_rp_monthly_cycle()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_month date := date_trunc('month', current_date - interval '1 month')::date;
  v_month_end timestamptz := (date_trunc('month', current_date))::timestamptz;
  r record; v_created int := 0; v_overdue int := 0; v_bsp_nags int := 0;
  v_days int; v_due timestamptz; v_uses int;
begin
  -- (a) The prior month's report row for every tenant that HAS restrictive
  --     practices (an active authorisation, or any use logged that month).
  for r in
    select t.id as tenant_id
    from public.tenants t
    where exists (select 1 from public.restrictive_practice_authorisations a
                   where a.tenant_id = t.id and a.status in ('authorised', 'pending'))
       or exists (select 1 from public.restrictive_practice_uses u
                   where u.tenant_id = t.id
                     and u.used_at >= v_month and u.used_at < v_month_end)
  loop
    if exists (select 1 from public.rp_monthly_reports m
                where m.tenant_id = r.tenant_id and m.period_month = v_month) then
      continue;
    end if;

    select coalesce(nullif(ts.settings->>'rp_report_due_business_days', '')::int, 5)
      into v_days
      from public.tenant_settings ts where ts.tenant_id = r.tenant_id;
    v_days := coalesce(v_days, 5);
    v_due := public.add_business_days(v_month_end, v_days, public.tenant_jurisdiction(r.tenant_id));

    select count(*) into v_uses from public.restrictive_practice_uses u
     where u.tenant_id = r.tenant_id and u.used_at >= v_month and u.used_at < v_month_end;

    insert into public.rp_monthly_reports
      (tenant_id, period_month, due_at, status, use_count, nil_use)
    values (r.tenant_id, v_month, v_due, 'pending', v_uses, v_uses = 0)
    on conflict (tenant_id, period_month) do nothing;
    v_created := v_created + 1;

    perform public._notify_tenant_managers(r.tenant_id,
      'Restrictive practice monthly report due',
      format('The %s report to the Commissioner (%s use%s%s) is due by %s. Nil-use months must still be reported.',
             to_char(v_month, 'Month YYYY'), v_uses, case when v_uses = 1 then '' else 's' end,
             case when v_uses = 0 then ' — nil report' else '' end,
             to_char(v_due, 'DD Mon YYYY')),
      'warning', '/client-management');
  end loop;

  -- (b) Flip overdue (notify once, on the transition).
  for r in
    update public.rp_monthly_reports m
       set status = 'overdue', updated_at = now()
     where m.status = 'pending' and m.due_at < now()
    returning m.tenant_id, m.period_month
  loop
    v_overdue := v_overdue + 1;
    perform public._notify_tenant_managers(r.tenant_id,
      'Restrictive practice monthly report OVERDUE',
      format('The %s report to the Commissioner has passed its due date. Submit it now and record the reference.',
             to_char(r.period_month, 'Month YYYY')),
      'error', '/client-management');
  end loop;

  -- (c) BSP clock nags: 7 days out, 1 day out, then weekly while lapsed.
  for r in
    select b.tenant_id, b.id, c.name as client_name,
           case when b.interim_lodged_at is null then b.interim_due end as i_due,
           case when b.comprehensive_lodged_at is null then b.comprehensive_due end as c_due
    from public.behaviour_support_plans b
    join public.clients c on c.id = b.client_id
    where (b.interim_lodged_at is null and b.interim_due is not null)
       or (b.comprehensive_lodged_at is null and b.comprehensive_due is not null)
  loop
    if r.i_due is not null and (
         (r.i_due - current_date) in (7, 1)
         or (current_date > r.i_due and (current_date - r.i_due) % 7 = 0)) then
      v_bsp_nags := v_bsp_nags + 1;
      perform public._notify_tenant_managers(r.tenant_id,
        case when current_date > r.i_due then 'INTERIM behaviour support plan overdue'
             else 'Interim behaviour support plan due soon' end,
        format('%s: the interim BSP (due 1 month after practitioner engagement) is due %s.',
               r.client_name, to_char(r.i_due, 'DD Mon YYYY')),
        case when current_date > r.i_due then 'error' else 'warning' end, '/client-management');
    end if;
    if r.c_due is not null and (
         (r.c_due - current_date) in (7, 1)
         or (current_date > r.c_due and (current_date - r.c_due) % 7 = 0)) then
      v_bsp_nags := v_bsp_nags + 1;
      perform public._notify_tenant_managers(r.tenant_id,
        case when current_date > r.c_due then 'COMPREHENSIVE behaviour support plan overdue'
             else 'Comprehensive behaviour support plan due soon' end,
        format('%s: the comprehensive BSP (due 6 months after practitioner engagement) is due %s.',
               r.client_name, to_char(r.c_due, 'DD Mon YYYY')),
        case when current_date > r.c_due then 'error' else 'warning' end, '/client-management');
    end if;
  end loop;

  return jsonb_build_object('month', v_month, 'reports_created', v_created,
                            'flipped_overdue', v_overdue, 'bsp_nags', v_bsp_nags, 'run_at', now());
end $$;
revoke all on function public.run_rp_monthly_cycle() from public, anon, authenticated;
grant execute on function public.run_rp_monthly_cycle() to service_role;

select cron.schedule('rp-monthly-cycle', '0 2 * * *',
                     $$select public.run_rp_monthly_cycle();$$)
 where not exists (select 1 from cron.job where jobname = 'rp-monthly-cycle');

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'restrictive_practice_uses' and t.tgname = 'trg_rp_use_append_only') then
    raise exception 'the RP-use append-only trigger is missing';
  end if;
  if not exists (select 1 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                  where c.relname = 'behaviour_support_plans' and t.tgname = 'trg_bsp_clocks') then
    raise exception 'the BSP clock trigger is missing';
  end if;
  if not exists (select 1 from cron.job where jobname = 'rp-monthly-cycle') then
    raise exception 'the rp-monthly-cycle cron is not scheduled';
  end if;
end $$;
