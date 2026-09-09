-- Phase J — public holidays: authoritative multi-state coverage + a loader
-- (task #14; wiring-audit rule: NEVER hand-invent proclamation dates).
--
-- SOURCE PIVOT, verified live 9 Sep 2026: the handoff pointed at the
-- data.gov.au "Australian Public Holidays Machine Readable Dataset" — that
-- dataset is now marked [INACTIVE] and its last resource is 2025, so it
-- cannot source 2026-27. The maintained machine-readable source with state
-- subdivisions is Nager.Date (date.nager.at, AU + AU-NSW..AU-WA). Every row
-- carries its source attribution; nothing here was typed from memory. The
-- load-public-holidays edge function (quarterly cron) keeps future years
-- current from the same source, and holiday_coverage_gaps() makes a thin
-- year visible instead of silently under-paying penalties.
--
-- Prod before this migration: 7 NATIONAL rows for 2026, no states, no 2027 —
-- every state-only holiday (Labour Day, Melbourne Cup, show days...) was
-- invisible to SCHADS penalties and leave accrual.

-- One holiday per (jurisdiction, date): what payroll consumes is the date
-- set. Dedupe anything already there, then pin it.
delete from public.public_holidays a
 using public.public_holidays b
 where a.jurisdiction = b.jurisdiction and a.holiday_date = b.holiday_date
   and a.ctid > b.ctid;

alter table public.public_holidays
  add column if not exists source text not null default 'manual_seed';

create unique index if not exists public_holidays_jur_date_uq
  on public.public_holidays (jurisdiction, holiday_date);

-- 2026 + 2027, all jurisdictions, fetched from the live source at build time.
insert into public.public_holidays (jurisdiction, holiday_date, name, source) values
  ('ACT', date '2026-03-09', 'Canberra Day', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2026-04-04', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2026-04-05', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2026-04-27', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2026-06-01', 'Reconciliation Day', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2026-06-08', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2026-10-05', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2027-03-08', 'Canberra Day', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2027-03-27', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2027-03-28', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2027-04-26', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2027-05-31', 'Reconciliation Day', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2027-06-14', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('ACT', date '2027-10-04', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2026-01-01', 'New Year''s Day', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2026-01-26', 'Australia Day', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2026-04-03', 'Good Friday', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2026-04-06', 'Easter Monday', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2026-12-25', 'Christmas Day', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2026-12-28', 'St. Stephen''s Day', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2027-01-01', 'New Year''s Day', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2027-01-26', 'Australia Day', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2027-03-26', 'Good Friday', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2027-03-29', 'Easter Monday', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2027-12-27', 'Christmas Day', 'nager.date (fetched 2026-09-09)'),
  ('NATIONAL', date '2027-12-28', 'St. Stephen''s Day', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2026-04-04', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2026-04-05', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2026-04-27', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2026-06-08', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2026-10-05', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2027-03-27', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2027-03-28', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2027-04-26', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2027-06-14', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('NSW', date '2027-10-04', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2026-04-04', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2026-04-05', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2026-04-25', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2026-05-04', 'May Day', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2026-06-08', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2026-08-03', 'Picnic Day', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2027-03-27', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2027-03-28', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2027-04-26', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2027-05-03', 'May Day', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2027-06-14', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('NT', date '2027-08-02', 'Picnic Day', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2026-04-04', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2026-04-05', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2026-04-25', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2026-05-04', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2026-10-05', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2027-03-27', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2027-03-28', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2027-04-26', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2027-05-03', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('QLD', date '2027-10-04', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2026-03-09', 'Adelaide Cup Day', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2026-04-04', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2026-04-05', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2026-04-25', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2026-06-08', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2026-10-05', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2027-03-08', 'Adelaide Cup Day', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2027-03-27', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2027-03-28', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2027-04-25', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2027-06-14', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('SA', date '2027-10-04', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('TAS', date '2026-03-09', 'Eight Hours Day', 'nager.date (fetched 2026-09-09)'),
  ('TAS', date '2026-04-25', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('TAS', date '2026-06-08', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('TAS', date '2027-03-08', 'Eight Hours Day', 'nager.date (fetched 2026-09-09)'),
  ('TAS', date '2027-04-25', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('TAS', date '2027-06-14', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2026-03-09', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2026-04-04', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2026-04-05', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2026-04-25', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2026-06-08', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2026-09-25', 'Friday before AFL Grand Final', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2026-11-03', 'Melbourne Cup', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2027-03-08', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2027-03-27', 'Holy Saturday', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2027-03-28', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2027-04-25', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2027-06-14', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2027-09-24', 'Friday before AFL Grand Final (Tentative Date)', 'nager.date (fetched 2026-09-09)'),
  ('VIC', date '2027-11-02', 'Melbourne Cup', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2026-03-02', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2026-04-05', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2026-04-27', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2026-06-01', 'Western Australia Day', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2026-09-28', 'King''s Birthday', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2027-03-01', 'Labour Day', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2027-03-28', 'Easter Sunday', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2027-04-26', 'Anzac Day', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2027-06-07', 'Western Australia Day', 'nager.date (fetched 2026-09-09)'),
  ('WA', date '2027-09-27', 'King''s Birthday', 'nager.date (fetched 2026-09-09)')
on conflict (jurisdiction, holiday_date)
do update set name = excluded.name, source = excluded.source;

-- Coverage self-check: which jurisdictions are thin for a given year?
-- Counts what payroll actually CONSUMES — the NATIONAL ∪ state union
-- (fetchHolidayDates semantics) — because a state like TAS legitimately has
-- few state-only rows on top of the national set.
create or replace function public.holiday_coverage_gaps(_year integer default null)
returns table (jurisdiction text, yr integer, holidays bigint)
language sql stable
set search_path to 'public', 'pg_catalog' as $$
  with wanted as (
    select j.jur, y.yr
      from unnest(array['NATIONAL','NSW','VIC','QLD','SA','WA','TAS','NT','ACT']) j(jur)
      cross join (select coalesce(_year, extract(year from current_date)::int) as yr
                  union select coalesce(_year, extract(year from current_date)::int) + 1) y
  )
  select w.jur, w.yr, count(distinct ph.holiday_date)
    from wanted w
    left join public.public_holidays ph
      on (ph.jurisdiction = w.jur or ph.jurisdiction = 'NATIONAL')
     and extract(year from ph.holiday_date)::int = w.yr
   group by w.jur, w.yr
  having (w.jur <> 'NATIONAL' and count(distinct ph.holiday_date) < 8)  -- states observe 10+ days
      or (w.jur = 'NATIONAL' and count(distinct ph.holiday_date) < 4)   -- national set alone carries ~6
   order by w.yr, w.jur;
$$;
revoke all on function public.holiday_coverage_gaps(integer) from public, anon;
grant execute on function public.holiday_coverage_gaps(integer) to authenticated, service_role;

-- Quarterly refresh from the live source (proclamations land during the year).
select cron.schedule('load-public-holidays', '0 4 1 */3 *', $CRON$
    SELECT net.http_post(
      url := COALESCE(
        (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'supabase_url' LIMIT 1),
        'https://vdvjthiuabourrnhmgjr.supabase.co'
      ) || '/functions/v1/load-public-holidays',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || COALESCE(
          (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'service_role_key' LIMIT 1), '')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 60000
    );
  $CRON$)
 where not exists (select 1 from cron.job where jobname = 'load-public-holidays');

-- ---------------------------------------------------------------------------
-- The migration proves its own claims
-- ---------------------------------------------------------------------------
do $do$
begin
  -- Assert 2027 only: the gap fn also reports year+1, which is legitimately
  -- empty until proclamations exist — that is the LOADER's job to fill, and
  -- the gap report's job to surface, not a reason to fail this migration.
  if exists (select 1 from public.holiday_coverage_gaps(2027) g where g.yr = 2027) then
    raise exception 'holiday coverage is thin for 2027: %',
      (select string_agg(g.jurisdiction || '/' || g.yr, ', ')
         from public.holiday_coverage_gaps(2027) g where g.yr = 2027);
  end if;
  if not exists (select 1 from public.public_holidays
                  where jurisdiction = 'VIC' and extract(year from holiday_date) = 2027) then
    raise exception 'state holidays did not seed';
  end if;
  if not exists (select 1 from cron.job where jobname = 'load-public-holidays') then
    raise exception 'the holiday loader cron is not scheduled';
  end if;
end $do$;
