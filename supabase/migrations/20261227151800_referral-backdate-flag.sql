-- Q77: a late referral cannot be made "on time" afterwards by recording a contact backdated to its arrival
--
-- referral_record_contact accepted any contacted_at from the referral's arrival up to now, and a contact recorded
-- later but dated earlier than the first contact REPLACED it: responded_on (which the on-time report compares with
-- due_on) moved back with it. So after a referral went overdue, a manager could record a second "contact" dated on
-- the arrival day and the referral counted as on time in referral_first_contact_report, without trace.
--
-- What changes:
--   client_referral_events gains `backdated`: true when the claimed contact time is more than 24 h before the
--     moment it is recorded (the short grace for an honest "I forgot to log it"). Shown in the referral history.
--   referral_record_contact: once a referral is overdue — answered late, or never answered and its due day has
--     passed — a contact recorded later can no longer move responded_on back before the day it is recorded on:
--     the first-contact row is not rewritten; the contact is still logged (flagged backdated when it claims an
--     old time), so the history shows what was typed. Before the referral is overdue, and for a contact recorded
--     on its own day, correcting the first contact is unchanged.
--   referral_first_contact_report: gains backdated_events / backdated_first_contacts counts for the period, so a
--     backdating pattern is visible in the report itself.

set lock_timeout = '10s';

alter table public.client_referral_events
  add column if not exists backdated boolean not null default false;
comment on column public.client_referral_events.backdated is
  'Q77: the claimed contact time was more than 24 hours before the moment the contact was recorded.';

create or replace function public.referral_record_contact(_id uuid, _contacted_at timestamptz, _method text, _note text)
returns void
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; r public.client_referrals; v_at timestamptz := coalesce(_contacted_at, now());
        v_backdated boolean; v_first boolean; v_locked boolean;
begin
  v_tenant := public._referral_gate();
  r := public._referral_load(v_tenant, _id);
  if r.status not in ('new', 'contacted') then
    raise exception 'reopen the referral before recording a contact' using errcode = '55000';
  end if;
  if _method is null or _method not in ('phone', 'sms', 'email', 'in_person', 'video', 'other') then
    raise exception 'say how the person was contacted' using errcode = '22023';
  end if;
  if length(btrim(coalesce(_note, ''))) < 3 or length(_note) > 2000 then
    raise exception 'say what happened (3 to 2000 characters)' using errcode = '22023';
  end if;
  -- (to the minute: a screen gives the time without seconds)
  if v_at > now() + interval '5 minutes' or v_at < date_trunc('minute', r.received_at) then
    raise exception 'a contact is after the referral arrived and not in the future' using errcode = '22023';
  end if;
  -- Q77: a claimed time more than a day before it is typed is flagged, in the history and in the report
  v_backdated := v_at < now() - interval '24 hours';
  -- the first contact, or one recorded later that happened earlier than the first: it is the first contact and the
  -- answer (a new or contacted referral has no decline answering it)
  v_first := r.first_contact_at is null or v_at < r.first_contact_at;
  -- Q77: once the referral is overdue — answered late, or never answered and its due day has passed — a contact
  -- recorded later cannot move responded_on back before the day it is recorded on (an honest "yesterday's call"
  -- stays within the 24-hour flag, not a rewritten answer; a first contact recorded on its own day is never locked)
  v_locked := (r.responded_on is not null and r.responded_on > r.due_on
               or r.responded_on is null and r.due_on < public._referral_local_day(v_tenant, now()))
              and public._referral_local_day(v_tenant, v_at) < public._referral_local_day(v_tenant, now());
  if v_first and not v_locked then
    update public.client_referrals
       set status = 'contacted', first_contact_at = v_at, first_contact_method = _method, first_contact_by = auth.uid(),
           first_contact_note = btrim(_note),
           responded_at = v_at,
           responded_on = public._referral_local_day(v_tenant, v_at),
           updated_by = auth.uid()
     where id = r.id;
  end if;
  insert into public.client_referral_events (tenant_id, referral_id, kind, note, contact_method, contacted_at, created_by, backdated)
  values (v_tenant, r.id, case when v_first and not v_locked then 'first_contact' else 'contact' end,
          btrim(_note), _method, v_at, auth.uid(), v_backdated);
end $$;

create or replace function public.referral_first_contact_report(_from date, _to date)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare v_tenant uuid; v_today date; v_out jsonb; v_holidays date[];
declare v_backdated_events int; v_backdated_first int;
begin
  if auth.uid() is null then
    raise exception 'sign in first' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(auth.uid());
  if v_tenant is null or not (public.is_tenant_staff(auth.uid()) or public._worker_scope_office_reader()) then
    raise exception 'only the organisation''s managers, administrators and office readers see the referral report' using errcode = '42501';
  end if;
  if _from is null or _to is null or _to < _from or _to - _from > 366 then
    raise exception 'choose a period of at most a year' using errcode = '22023';
  end if;
  v_today := public._p10_today(v_tenant);
  -- the organisation's holidays from the period's start to today, looked up once
  v_holidays := public.tenant_holiday_dates(v_tenant, _from, greatest(v_today, _to) + 1);
  -- Q77: how many contacts were typed more than a day after they claim to have happened, this period
  select count(*), count(*) filter (where e.kind = 'first_contact') into v_backdated_events, v_backdated_first
    from public.client_referral_events e
   where e.tenant_id = v_tenant and e.backdated and public._referral_local_day(v_tenant, e.created_at) between _from and _to;
  with b as (
    select x.source,
           case
             when x.responded_at is not null and x.first_contact_at is not null and x.first_contact_at = x.responded_at
               then case when x.responded_on <= x.due_on then 'contacted_on_time' else 'contacted_late' end
             when x.responded_at is not null
               then case when x.responded_on <= x.due_on then 'declined_on_time' else 'declined_late' end
             when x.status = 'declined' and x.decline_reason = 'rejected_in_inbox' then 'rejected_in_inbox'
             when x.status = 'withdrawn' and public._referral_local_day(v_tenant, x.decided_at) <= x.due_on then 'withdrawn_before_contact'
             when x.status = 'withdrawn' then 'withdrawn_after_due'
             when x.due_on >= v_today then 'open_in_time'
             else 'open_overdue'
           end as bucket,
           case when x.responded_on is not null then public._referral_business_days(v_holidays, x.received_on, x.responded_on) end as bdays
      from public.client_referrals x
     where x.tenant_id = v_tenant and x.received_on between _from and _to
  ), g as (
    select coalesce(source, 'all') as source,
           count(*) as received,
           count(*) filter (where bucket = 'contacted_on_time') as contacted_on_time,
           count(*) filter (where bucket = 'contacted_late') as contacted_late,
           count(*) filter (where bucket = 'declined_on_time') as declined_on_time,
           count(*) filter (where bucket = 'declined_late') as declined_late,
           count(*) filter (where bucket = 'withdrawn_before_contact') as withdrawn_before_contact,
           count(*) filter (where bucket = 'withdrawn_after_due') as withdrawn_after_due,
           count(*) filter (where bucket = 'rejected_in_inbox') as rejected_in_inbox,
           count(*) filter (where bucket = 'open_in_time') as open_in_time,
           count(*) filter (where bucket = 'open_overdue') as open_overdue,
           round((percentile_cont(0.5) within group (order by bdays) filter (where bdays is not null))::numeric, 1) as median_business_days
      from b
     group by grouping sets ((source), ())
  )
  select jsonb_build_object(
           'from', _from, 'to', _to, 'today', v_today,
           'backdated_events', v_backdated_events,
           'backdated_first_contacts', v_backdated_first,
           'totals', (select to_jsonb(g) - 'source' || jsonb_build_object('on_time_rate',
                        round((g.contacted_on_time + g.declined_on_time)::numeric
                              / nullif(g.contacted_on_time + g.declined_on_time + g.contacted_late + g.declined_late + g.open_overdue + g.withdrawn_after_due, 0), 3))
                        from g where g.source = 'all'),
           'by_source', coalesce((select jsonb_agg(to_jsonb(g) || jsonb_build_object('on_time_rate',
                        round((g.contacted_on_time + g.declined_on_time)::numeric
                              / nullif(g.contacted_on_time + g.declined_on_time + g.contacted_late + g.declined_late + g.open_overdue + g.withdrawn_after_due, 0), 3))
                        order by g.received desc, g.source)
                        from g where g.source <> 'all'), '[]'::jsonb))
    into v_out;
  -- a period with no referrals still has totals
  if v_out->'totals' is null or v_out->'totals' = 'null'::jsonb then
    v_out := jsonb_set(v_out, '{totals}', jsonb_build_object('received', 0, 'contacted_on_time', 0, 'contacted_late', 0,
               'declined_on_time', 0, 'declined_late', 0, 'withdrawn_before_contact', 0, 'withdrawn_after_due', 0, 'rejected_in_inbox', 0, 'open_in_time', 0, 'open_overdue', 0,
               'median_business_days', null, 'on_time_rate', null));
  end if;
  return v_out;
end $$;

-- structural self-check: the flag column exists and the overdue lock is in place (normalise CRLF first)
do $$
declare v_def text;
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'client_referral_events'
                    and column_name = 'backdated' and is_nullable = 'NO' and data_type = 'boolean') then
    raise exception 'Q77: client_referral_events.backdated is missing';
  end if;
  v_def := replace(pg_get_functiondef('public.referral_record_contact(uuid,timestamptz,text,text)'::regprocedure), E'\r\n', E'\n');
  if v_def not like '%r.responded_on is null and r.due_on <%' then
    raise exception 'Q77: referral_record_contact does not lock a never-answered overdue referral';
  end if;
end $$;
