-- Q42: worker_credentials and worker_banning_order_checks no longer probe whether a shift id exists
--
-- Both functions looked the shift up first and raised 'not found' (42704) only when it did not exist, and only then
-- checked who was asking ('not authorised', 42501). Any signed-in login, even one with no organisation, could tell a
-- real shift id in any organisation from a made-up one. R06B removed exactly this existence probe from the early
-- childhood functions: check the caller's class before looking anything up, and give a caller who may not see the
-- shift one answer whether or not it exists.
--
-- What changes in each function:
--   the caller's class is checked before the lookup: staff of some tenant (not an auditor), or a portal viewer
--     (participant, family or coordinator). Anyone else is refused without the shift being read.
--   after the lookup, a missing shift and an unauthorised caller raise one 'not found or not authorised' (42501), so
--     the answer never depends on the id existing. Staff of the shift's own tenant, and the participant, their family
--     and their assigned coordinator, still get the rows.

set lock_timeout = '10s';

-- For the worker on a visit, or the one it is being offered to (see 20261225003300): unchanged apart from the
-- caller-class check and the one answer for not-found-or-unauthorised.
create or replace function public.worker_credentials(_shift uuid)
returns table (kind text, code text, status text, checked_on date, checked_by text, method text, expires_on date)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); s record; v record; v_ok boolean := false; v_emp uuid; v_today date; v_tz text;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  -- Q42: the caller's class before the lookup, so the answer never confirms whether an id exists
  select * into v from public._mportal_viewer();
  if not (public.is_tenant_staff(v_uid) and not public.current_user_is_auditor()) and v.vrole is null then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  select cs.id, cs.tenant_id, cs.client_id, cs.employee_id into s from public.client_shifts cs where cs.id = _shift;
  if public.is_tenant_staff(v_uid) and not public.current_user_is_auditor()
     and public.get_user_tenant_id(v_uid) is not distinct from s.tenant_id then
    v_ok := true;
  else
    select * into v from public._mportal_viewer();
    if v.vrole in ('participant', 'family') and v.vclient is not distinct from s.client_id then
      v_ok := true;
    elsif v.vrole = 'coordinator' and v.vtenant is not distinct from s.tenant_id
          and exists (select 1 from public.coordinator_assignments ca
                       where ca.user_id = v_uid and ca.client_id = s.client_id and ca.is_active) then
      v_ok := true;
    end if;
  end if;
  if s.id is null or not v_ok then
    raise exception 'not found or not authorised' using errcode = '42501';
  end if;
  v_emp := coalesce(s.employee_id,
                    (select o.offered_to_employee_id from public.shift_offers o
                      where o.shift_id = s.id and o.status = 'pending' order by o.offered_at desc limit 1));
  if v_emp is null then return; end if;
  v_tz := public.tenant_tz(s.tenant_id);
  v_today := (now() at time zone v_tz)::date;
  return query
    with clearance as (
      select r.state, r.expiry_date, r.verified_at, r.verified_by, r.source
        from public.screening_records r
       where r.employee_id = v_emp
       order by r.verified_at desc
       limit 1
    ), c as (
      select case when x.state = 'cleared' and (x.expiry_date is null or x.expiry_date >= v_today)
                       and x.source = 'ndiswsd_portal' and x.verified_by is not null
                       and not exists (select 1 from public.employees e where e.id = v_emp and e.user_id = x.verified_by)
                    then 'cleared'
                  when x.state = 'cleared' and (x.expiry_date is null or x.expiry_date >= v_today) then 'unconfirmed'
                  when x.state in ('cleared', 'expired') then 'expired'
                  else 'not_cleared' end as st, x.*
        from (select 1) one left join clearance x on true
    ), quals as (
      select q.qualification_type::text as code, q.expiry_date, q.verified_at, q.verified_by, q.verification_method,
             case when q.expiry_date < v_today then 'expired'
                  when q.verified_at is not null and q.verified_by is not null and q.verification_method is not null then 'verified'
                  else 'not_verified' end as st
        from public.employee_qualifications q
       where q.employee_id = v_emp and q.deleted_at is null and q.qualification_type <> 'ndis_worker_screening'
    ), docs as (
      select distinct on (d.document_type)
             d.document_type as code, d.expiry_date, d.verified_at, d.verified_by, d.verification_method,
             case when d.expiry_date < v_today then 'expired'
                  when d.verified_at is not null and d.verified_by is not null and d.verification_method is not null
                       and d.status is distinct from 'pending_review' then 'verified'
                  else 'not_verified' end as st
        from public.document_compliance d
       where d.employee_id = v_emp and d.document_type = any (public._credential_document_types())
       order by d.document_type,
                (d.verified_at is not null and d.verified_by is not null and d.verification_method is not null
                 and d.status is distinct from 'pending_review' and (d.expiry_date is null or d.expiry_date >= v_today)) desc,
                d.expiry_date desc nulls first, d.created_at desc
    )
    select 'clearance'::text, 'ndis_worker_screening'::text, c.st,
           case when c.st = 'cleared' then (c.verified_at at time zone v_tz)::date end,
           case when c.st = 'cleared' then public._credential_checker_name(c.verified_by) end,
           case when c.st = 'cleared' then 'screening_database' end,
           case when c.st in ('cleared', 'unconfirmed', 'expired') then c.expiry_date end
      from c
    union all
    select x.kind, x.code, x.st,
           case when x.st = 'verified' then (x.verified_at at time zone v_tz)::date end,
           case when x.st = 'verified' then public._credential_checker_name(x.verified_by) end,
           case when x.st = 'verified' then x.verification_method end,
           x.expiry_date
      from (select 'qualification'::text as kind, quals.* from quals
            union all
            select 'document'::text, docs.* from docs) x;
end $$;

-- The banning-order results where the worker is shown (see 20261224112800): same guard, same one answer.
create or replace function public.worker_banning_order_checks(_shift uuid)
returns table (register text, label text, status text, checked_on date, next_check_due date)
language plpgsql stable security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); s record; v record; v_ok boolean := false; v_emp uuid; v_today date;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '42501'; end if;
  -- Q42: the caller's class before the lookup, so the answer never confirms whether an id exists
  select * into v from public._mportal_viewer();
  if not (public.is_tenant_staff(v_uid) and not public.current_user_is_auditor()) and v.vrole is null then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  select cs.id, cs.tenant_id, cs.client_id, cs.employee_id into s from public.client_shifts cs where cs.id = _shift;
  if public.is_tenant_staff(v_uid) and not public.current_user_is_auditor()
     and public.get_user_tenant_id(v_uid) is not distinct from s.tenant_id then
    v_ok := true;
  else
    select * into v from public._mportal_viewer();
    if v.vrole in ('participant', 'family') and v.vclient is not distinct from s.client_id then
      v_ok := true;
    elsif v.vrole = 'coordinator' and v.vtenant is not distinct from s.tenant_id
          and exists (select 1 from public.coordinator_assignments ca
                       where ca.user_id = v_uid and ca.client_id = s.client_id and ca.is_active) then
      v_ok := true;
    end if;
  end if;
  if s.id is null or not v_ok then
    raise exception 'not found or not authorised' using errcode = '42501';
  end if;
  v_emp := coalesce(s.employee_id,
                    (select o.offered_to_employee_id from public.shift_offers o
                      where o.shift_id = s.id and o.status = 'pending' order by o.offered_at desc limit 1));
  if v_emp is null then return; end if;
  v_today := (now() at time zone public.tenant_tz(s.tenant_id))::date;
  return query
    select r.reg, public._register_label(r.reg),
           case when c.id is null then 'not_checked'
                when c.banning_order_in_force then 'in_force'
                when c.next_check_due < v_today then 'check_overdue'
                else 'no_order_in_force' end,
           c.checked_on, c.next_check_due
      from unnest(array['ndis_act', 'aged_care_act_2024', 'acqsc_act_2018']) with ordinality as r(reg, ord)
      left join lateral (
        select x.id, x.checked_on, x.next_check_due, x.banning_order_in_force
          from public.register_checks x
         where x.employee_id = v_emp and x.register = r.reg
           and not exists (select 1 from public.register_checks y where y.supersedes = x.id)
         order by x.checked_on desc, x.recorded_at desc
         limit 1) c on true
     order by r.ord;
end $$;

-- structural self-check: both functions carry the caller-class gate and the one answer (LF-normalised first)
do $$
declare d1 text := replace(pg_get_functiondef('public.worker_credentials(uuid)'::regprocedure), E'\r\n', E'\n');
        d2 text := replace(pg_get_functiondef('public.worker_banning_order_checks(uuid)'::regprocedure), E'\r\n', E'\n');
begin
  if d1 not like '%Q42: the caller''s class before the lookup%' or d1 not like '%not found or not authorised%' then
    raise exception 'Q42: worker_credentials does not carry the gate and the one answer';
  end if;
  if d2 not like '%Q42: the caller''s class before the lookup%' or d2 not like '%not found or not authorised%' then
    raise exception 'Q42: worker_banning_order_checks does not carry the gate and the one answer';
  end if;
end $$;
