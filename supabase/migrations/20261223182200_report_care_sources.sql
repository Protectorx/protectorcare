-- Report builder: care data sources (clients, shifts, claims, incidents, budgets, workers), and scheduled care reports
-- that run with the scheduling manager's own access.
--
-- The builder only knew business tables (invoices, deals, orders, products...). Care data could not be reported on.
-- The obvious way in, letting the builder read client_shifts, ndis_claims, incidents, funding_buckets and employees
-- directly, would lean on policies that let ANY member of the organisation read those tables (tenant-only policies),
-- so a support worker could have built a report of everyone's claims, incidents and pay details. Instead:
--
-- * Six views, public.report_clients / report_shifts / report_claims / report_incidents / report_budgets /
--   report_workers, each SECURITY INVOKER (the caller's own table policies still apply) and each gated by
--   public._care_report_reader(): the caller must be staff (manager, company_admin, platform_admin; the Reporting
--   page's roles) and only rows of the caller's own organisation are returned. Anyone else, the service role
--   included (no signed-in user), gets no rows. They carry reportable columns only: no contact details, no NDIS or
--   My Aged Care numbers, no bank, super or tax details, no salary, no incident narratives or witness details.
--
-- * public._care_report_columns(source): the column allowlist of each view (null for any other name). The scheduled
--   runner accepts nothing else.
--
-- * public.report_schedule_rows(schedule, limit): for the scheduled-report job (service_role only). It runs a saved
--   care report as the manager who scheduled it: refused if that login is no longer staff of the schedule's
--   organisation; columns and filter columns must be on the allowlist; filter values are bound, never spliced. It
--   returns the rows and the recipients still entitled to them (staff of the organisation).
--
-- * A care report may be scheduled to staff of the organisation only (tg_report_schedule_care_recipients on
--   report_schedules), checked again at each run.

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Who may read care reports
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public._care_report_reader()
returns boolean
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  select auth.uid() is not null
     and public.get_user_tenant_id(auth.uid()) is not null
     and public.is_tenant_staff(auth.uid());
$$;
revoke all on function public._care_report_reader() from public, anon;
grant execute on function public._care_report_reader() to authenticated, service_role;
comment on function public._care_report_reader() is
  'True when the signed-in caller may read the care report views: staff (manager, company_admin, platform_admin) of an organisation. False for the service role and for anyone else.';

create or replace function public._report_programme(_segment text)
returns text
language sql immutable
set search_path to 'pg_catalog'
as $$
  select case coalesce(_segment, 'ndis')
           when 'ndis' then 'NDIS'
           when 'aged_care' then 'Aged care'
           else initcap(replace(_segment, '_', ' ')) end;
$$;
revoke all on function public._report_programme(text) from public, anon;
grant execute on function public._report_programme(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. The views
-- ---------------------------------------------------------------------------------------------------------------
create or replace view public.report_clients with (security_invoker = true) as
select c.tenant_id,
       c.name,
       nullif(btrim(c.preferred_name), '') as preferred_name,
       c.status,
       public._report_programme(c.segment) as programme,
       nullif(btrim(c.support_level), '') as support_level,
       nullif(btrim(c.primary_disability), '') as primary_disability,
       c.plan_management_type::text as plan_management,
       coalesce(c.is_complex, false) as is_complex,
       nullif(btrim(c.city), '') as suburb,
       nullif(btrim(c.state), '') as state,
       case when c.date_of_birth is not null then extract(year from age(current_date, c.date_of_birth))::int end as age,
       c.created_at::date as client_since
  from public.clients c
 where c.deleted_at is null
   and c.tenant_id = public.get_user_tenant_id(auth.uid())
   and public._care_report_reader();

create or replace view public.report_shifts with (security_invoker = true) as
select s.tenant_id,
       s.shift_date,
       s.start_time,
       s.end_time,
       round((extract(epoch from (s.end_time - s.start_time)) / 3600.0
              + case when s.end_time < s.start_time then 24 else 0 end)::numeric, 2) as hours,
       s.status,
       c.name as client,
       e.full_name as worker,
       coalesce(nullif(btrim(s.service_type), ''), nullif(btrim(s.title), '')) as service,
       public._report_programme(coalesce(s.segment, c.segment)) as programme,
       s.ndis_support_item_number as support_item,
       s.unit_price,
       coalesce(s.is_sleepover, false) as is_sleepover,
       s.mileage_km,
       s.compliance_status,
       s.authorization_status,
       s.day_type
  from public.client_shifts s
  left join public.clients c on c.id = s.client_id and c.tenant_id = s.tenant_id
  left join public.employees e on e.id = s.employee_id and e.tenant_id = s.tenant_id
 where s.tenant_id = public.get_user_tenant_id(auth.uid())
   and public._care_report_reader();

create or replace view public.report_claims with (security_invoker = true) as
select n.tenant_id,
       'NDIS'::text as programme,
       n.claim_reference,
       c.name as client,
       n.support_item_number as item,
       n.supports_delivered_from as service_from,
       n.supports_delivered_to as service_to,
       n.quantity,
       n.unit_price,
       n.total,
       n.status,
       n.payment_status,
       n.payment_amount,
       n.reject_reason,
       n.submitted_at,
       n.created_at
  from public.ndis_claims n
  left join public.clients c on c.id = n.client_id and c.tenant_id = n.tenant_id
 where n.tenant_id = public.get_user_tenant_id(auth.uid())
   and public._care_report_reader()
union all
select a.tenant_id,
       'Aged care'::text,
       a.claim_reference,
       c.name,
       a.service_code,
       a.service_date_from,
       a.service_date_to,
       a.quantity,
       a.unit_price,
       a.total,
       a.status,
       a.payment_status,
       a.payment_amount,
       a.reject_reason,
       a.submitted_at,
       a.created_at
  from public.aged_care_claims a
  left join public.clients c on c.id = a.client_id and c.tenant_id = a.tenant_id
 where a.tenant_id = public.get_user_tenant_id(auth.uid())
   and public._care_report_reader();

create or replace view public.report_incidents with (security_invoker = true) as
select i.tenant_id,
       i.occurred_at,
       i.reported_at,
       i.incident_type,
       i.severity,
       i.status,
       public._report_programme(i.program) as programme,
       i.reportable_category,
       (i.reportable_category is not null) as reportable,
       i.triage_status,
       coalesce(i.follow_up_required, false) as follow_up_required,
       i.notification_due_at,
       i.notified_at,
       i.resolution_date,
       c.name as client,
       e.full_name as worker
  from public.incidents i
  left join public.clients c on c.id = i.client_id and c.tenant_id = i.tenant_id
  left join public.employees e on e.id = i.employee_id and e.tenant_id = i.tenant_id
 where i.tenant_id = public.get_user_tenant_id(auth.uid())
   and public._care_report_reader();

create or replace view public.report_budgets with (security_invoker = true) as
select f.tenant_id,
       c.name as client,
       public._report_programme(coalesce(f.segment, c.segment)) as programme,
       coalesce(f.support_category::text, f.category_name) as category,
       f.category_code,
       f.allocated_amount as allocated,
       coalesce(f.spent_amount, 0) as spent,
       coalesce(f.committed_amount, 0) as committed,
       coalesce(f.allocated_amount, 0) - coalesce(f.spent_amount, 0) - coalesce(f.committed_amount, 0) as remaining,
       case when f.allocated_amount > 0 then round(100 * coalesce(f.spent_amount, 0) / f.allocated_amount, 1) end as used_pct,
       f.effective_from,
       f.effective_until,
       coalesce(f.is_active, true) as is_active
  from public.funding_buckets f
  left join public.clients c on c.id = f.client_id and c.tenant_id = f.tenant_id
 where f.tenant_id = public.get_user_tenant_id(auth.uid())
   and public._care_report_reader();

create or replace view public.report_workers with (security_invoker = true) as
select e.tenant_id,
       e.full_name as name,
       nullif(btrim(e.position), '') as position,
       nullif(btrim(e.department), '') as department,
       e.schads_employment_type as employment_type,
       e.schads_level,
       coalesce(e.is_active, true) as is_active,
       e.hire_date,
       e.weekly_capacity_hours,
       coalesce(e.is_registered_nurse, false) as is_registered_nurse,
       e.onboarding_status
  from public.employees e
 where e.deleted_at is null
   and e.tenant_id = public.get_user_tenant_id(auth.uid())
   and public._care_report_reader();

do $$
declare v text;
begin
  foreach v in array array['report_clients', 'report_shifts', 'report_claims', 'report_incidents', 'report_budgets', 'report_workers'] loop
    execute format('revoke all on public.%I from public, anon', v);
    execute format('grant select on public.%I to authenticated, service_role', v);
  end loop;
end $$;

comment on view public.report_clients is 'Report builder source: clients (no contact details or scheme numbers). Staff of the caller''s organisation only.';
comment on view public.report_shifts is 'Report builder source: shifts with client, worker and hours. Staff of the caller''s organisation only.';
comment on view public.report_claims is 'Report builder source: NDIS and aged care claims. Staff of the caller''s organisation only.';
comment on view public.report_incidents is 'Report builder source: incidents, categories and dates only (no narrative, witnesses or notifier details). Staff of the caller''s organisation only.';
comment on view public.report_budgets is 'Report builder source: funding buckets with spent, committed and remaining. Staff of the caller''s organisation only.';
comment on view public.report_workers is 'Report builder source: workers (no contact, bank, super, tax or salary details). Staff of the caller''s organisation only.';

-- ---------------------------------------------------------------------------------------------------------------
-- 3. The allowlist, and the scheduled runner
-- ---------------------------------------------------------------------------------------------------------------
-- Every column of the view, tenant_id aside; null when _source is not one of the six.
create or replace function public._care_report_columns(_source text)
returns text[]
language sql stable
set search_path to 'public', 'pg_catalog'
as $$
  select case when _source in ('report_clients', 'report_shifts', 'report_claims', 'report_incidents', 'report_budgets', 'report_workers')
    then (select array_agg(a.attname::text order by a.attnum)
            from pg_attribute a
           where a.attrelid = ('public.' || _source)::regclass and a.attnum > 0 and not a.attisdropped
             and a.attname <> 'tenant_id')
  end;
$$;
revoke all on function public._care_report_columns(text) from public, anon;
grant execute on function public._care_report_columns(text) to authenticated, service_role;

create or replace function public.report_schedule_rows(_schedule_id uuid, _limit integer default 500)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_s record;
  v_source text;
  v_allowed text[];
  v_cols text[];
  v_col text;
  v_op text;
  v_type text;
  v_where text := '';
  v_vals text[] := '{}';
  f jsonb;
  v_rows jsonb;
  v_recipients jsonb;
  v_claims text;
begin
  select s.id, s.tenant_id, s.created_by, s.recipients, d.query_config
    into v_s
    from public.report_schedules s
    join public.report_definitions d on d.id = s.report_definition_id and d.tenant_id = s.tenant_id
   where s.id = _schedule_id and s.active;
  if v_s.id is null then
    raise exception 'scheduled report not found' using errcode = '42704';
  end if;

  v_source := v_s.query_config ->> 'table';
  v_allowed := public._care_report_columns(v_source);
  if v_allowed is null then
    raise exception 'not a care report source: %', coalesce(v_source, '(none)') using errcode = '22023';
  end if;
  -- the manager who scheduled it must still be staff of that organisation
  if v_s.created_by is null
     or public.get_user_tenant_id(v_s.created_by) is distinct from v_s.tenant_id
     or not public.is_tenant_staff(v_s.created_by) then
    raise exception 'the person who scheduled this report can no longer read it' using errcode = '42501';
  end if;

  select coalesce(array_agg(x), '{}') into v_cols
    from jsonb_array_elements_text(case when jsonb_typeof(v_s.query_config -> 'selectedCols') = 'array'
                                        then v_s.query_config -> 'selectedCols' else '[]'::jsonb end) x;
  if cardinality(v_cols) = 0 then v_cols := v_allowed; end if;
  foreach v_col in array v_cols loop
    if not (v_col = any(v_allowed)) then
      raise exception 'column % is not available in this report', v_col using errcode = '22023';
    end if;
  end loop;

  for f in select value from jsonb_array_elements(case when jsonb_typeof(v_s.query_config -> 'filters') = 'array'
                                                     then v_s.query_config -> 'filters' else '[]'::jsonb end)
  loop
    continue when coalesce(f ->> 'value', '') = '';
    v_col := f ->> 'column';
    if v_col is null or not (v_col = any(v_allowed)) then
      raise exception 'filter column % is not available in this report', coalesce(v_col, '(none)') using errcode = '22023';
    end if;
    v_op := case f ->> 'operator' when 'eq' then '=' when 'neq' then '<>' when 'gt' then '>' when 'lt' then '<'
                                  when 'ilike' then 'ilike' end;
    if v_op is null then
      raise exception 'filter operator % is not supported', coalesce(f ->> 'operator', '(none)') using errcode = '22023';
    end if;
    v_vals := v_vals || case when v_op = 'ilike' then '%' || (f ->> 'value') || '%' else f ->> 'value' end;
    if v_op = 'ilike' then
      v_where := v_where || format(' and %I::text ilike $1[%s]', v_col, cardinality(v_vals));
    else
      select format_type(a.atttypid, a.atttypmod) into v_type
        from pg_attribute a where a.attrelid = ('public.' || v_source)::regclass and a.attname = v_col;
      v_where := v_where || format(' and %I %s ($1[%s])::%s', v_col, v_op, cardinality(v_vals), v_type);
    end if;
  end loop;

  -- Run it as the manager: the views read auth.uid() for the organisation and the staff check.
  v_claims := current_setting('request.jwt.claims', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_s.created_by, 'role', 'authenticated')::text, true);
  begin
    execute format('select coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) from (select %s from public.%I where tenant_id = $2%s limit %s) x',
                   (select string_agg(format('%I', c), ', ') from unnest(v_cols) c), v_source, v_where,
                   least(greatest(coalesce(_limit, 500), 1), 1000))
      into v_rows using v_vals, v_s.tenant_id;
  exception when others then
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    raise;
  end;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);

  -- recipients still entitled to it: staff logins of the organisation
  select coalesce(jsonb_agg(distinct lower(btrim(r))), '[]'::jsonb) into v_recipients
    from unnest(coalesce(v_s.recipients, '{}')) r
   where exists (select 1 from auth.users u join public.profiles p on p.id = u.id
                  where lower(u.email) = lower(btrim(r)) and p.tenant_id = v_s.tenant_id and public.is_tenant_staff(u.id));

  return jsonb_build_object('rows', v_rows, 'recipients', v_recipients);
end;
$$;
revoke all on function public.report_schedule_rows(uuid, integer) from public, anon, authenticated;
grant execute on function public.report_schedule_rows(uuid, integer) to service_role;
comment on function public.report_schedule_rows(uuid, integer) is
  'Scheduled-report job only (service_role): the rows of a scheduled care report, run with the access of the manager who scheduled it (refused once they are no longer staff of the organisation), allowlisted columns and filters only, and the recipients still entitled to it.';

-- ---------------------------------------------------------------------------------------------------------------
-- 4. A care report goes to staff of the organisation only
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.tg_report_schedule_care_recipients()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_source text; v_bad text;
begin
  select d.query_config ->> 'table' into v_source
    from public.report_definitions d where d.id = new.report_definition_id and d.tenant_id = new.tenant_id;
  if public._care_report_columns(v_source) is null then
    return new;
  end if;
  select string_agg(r, ', ') into v_bad
    from unnest(coalesce(new.recipients, '{}')) r
   where not exists (select 1 from auth.users u join public.profiles p on p.id = u.id
                      where lower(u.email) = lower(btrim(r)) and p.tenant_id = new.tenant_id and public.is_tenant_staff(u.id));
  if v_bad is not null then
    raise exception 'A care report can only be sent to staff of your organisation. Not staff: %', v_bad using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function public.tg_report_schedule_care_recipients() from public, anon, authenticated;

drop trigger if exists trg_report_schedule_care_recipients on public.report_schedules;
create trigger trg_report_schedule_care_recipients
  before insert or update of recipients, report_definition_id on public.report_schedules
  for each row execute function public.tg_report_schedule_care_recipients();
