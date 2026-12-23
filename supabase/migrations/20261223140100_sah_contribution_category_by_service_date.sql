-- Support at Home: a participant's contribution follows the contribution category in force on the
-- date the service was DELIVERED, and personal care is a Clinical support (no contribution) for
-- services delivered from 1 October 2026.
--
-- WHY. Before this, the claims screen priced every line in the browser with the caps and contribution
-- rates in force on the day the claim was BUILT, used whichever means-test class's rate it found first
-- for the category (the browser cannot read the client's means_test_class: the column is revoked from
-- client roles), and knew nothing of the 1 October 2026 change. Personal care priced at the
-- Independence rate after 30 September 2026 overcharged the participant and under-claimed the subsidy.
--
-- THE RULE (Department of Health, Disability and Ageing, read 23 Dec 2026)
-- * "Personal care contribution change", https://www.health.gov.au/support-at-home/personal-care-contributions
--   (page last updated 21 Aug 2026): from 1 Oct 2026 every personal care service moves from the
--   Independence contribution category to the Clinical Supports category, for contribution purposes
--   only. It applies to services delivered from 1 Oct; services delivered before 1 Oct still attract a
--   contribution even when they are claimed after it. The participant must be approved for the personal
--   care service type and have Support at Home funds available; the service is still paid from their
--   budget. Service IDs do not change.
-- * "Support at Home service list", publication date 24 Sep 2026,
--   https://www.health.gov.au/resources/publications/support-at-home-service-list: 3 contribution
--   categories, 14 service types, 49 services. Personal care (assistance with self-care and activities
--   of daily living; assistance with the self-administration of medication; continence management
--   (non-clinical)) is Independence for services delivered 1 Nov 2025 to 30 Sep 2026 and Clinical
--   supports from 1 Oct 2026. Clinical supports carry no participant contribution.
--
-- WHAT THIS ADDS
--   1. public.sah_service_types / public.sah_service_type_categories: the 14 official service types and
--      the contribution category each was in, by date (national reference data, read-only to clients).
--   2. sah_price_guide.service_type: which official service type a tenant's price row is. Rows whose
--      name or code says personal care are filled in here; the price guide screen asks for the rest.
--   3. public.sah_contribution_category(service_type, category, date): the category on a date. A known
--      service type decides it; otherwise the row's own category (normalised); no date, no category.
--   4. public._sah_line_quote (internal) and three staff RPCs built on it, so a line is priced once, on
--      the server, at its service date: the price row and cap in force that day, the category that day,
--      the client's own means-test class and the tenant's rate for it that day. Clinical is always nil.
--        sah_quote_service_records(ids)  what a claim built from these service records should say
--        sah_recheck_claims(ids)         what these claims should say at their service date (validate,
--                                        export, and the overcharge warning for claims already sent)
--        sah_reprice_draft_claims(ids)   rewrite draft / validated claims to the quote (audited)
--        sah_export_validated_claims(ids) lock, recheck and mark exported; the claim file is built from what it
--                                        returns (a validated claim that fails goes back to draft)
--   A line that cannot be priced is never given a contribution of 0: its contribution is NULL and it
--   carries a problem (no_service_date, no_unit_price, no_price_cap, service_type_needed, unknown_category,
--   no_means_test_class, no_contribution_rate, category_changes_within_dates), so validation refuses it.
--   service_type_needed: a price row with no official service type, in a category some service type moves into
--   or out of on the service date (from 1 Oct 2026 an untyped Independence row may be personal care; before it an
--   untyped Clinical row may be). Its stored category cannot be trusted, so the line is not priced.
--
-- KNOWN LIMITATION (handed to S01): the participant's means-test class is the one recorded now; there is no
-- history of it. S01 replaces the class lookup with the participant's own dated contribution rates (as
-- Services Australia notifies them).
--
-- Contribution rates are read as PERCENT (0-100), as the table's column name, its check constraint and
-- the price guide form all say.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. The official service types and their contribution category over time
-- ---------------------------------------------------------------------------------------------
create table if not exists public.sah_service_types (
  code        text primary key,
  name        text not null,
  services    text[] not null default '{}',
  sort_order  int not null,
  source      text not null
);
comment on table public.sah_service_types is
  'The 14 Support at Home service types of the Department of Health, Disability and Ageing service list '
  '(publication date 24 Sep 2026). National reference data, not tenant data.';

create table if not exists public.sah_service_type_categories (
  service_type          text not null references public.sah_service_types (code),
  contribution_category text not null,
  effective_from        date not null,
  effective_to          date,
  source                text not null,
  verified_on           date not null,
  primary key (service_type, effective_from),
  constraint sah_stc_category_ck check (contribution_category in ('clinical', 'independence', 'everyday_living')),
  constraint sah_stc_dates_ck check (effective_to is null or effective_to >= effective_from),
  constraint sah_stc_no_overlap exclude using gist (
    service_type with =, daterange(effective_from, effective_to, '[]') with &&)
);
comment on table public.sah_service_type_categories is
  'Which participant contribution category a Support at Home service type is in, for services DELIVERED '
  'between effective_from and effective_to (inclusive). Read by sah_contribution_category().';

alter table public.sah_service_types enable row level security;
alter table public.sah_service_type_categories enable row level security;
drop policy if exists sah_service_types_read on public.sah_service_types;
create policy sah_service_types_read on public.sah_service_types for select to authenticated using (true);
drop policy if exists sah_service_type_categories_read on public.sah_service_type_categories;
create policy sah_service_type_categories_read on public.sah_service_type_categories
  for select to authenticated using (true);
revoke all on public.sah_service_types, public.sah_service_type_categories from anon;
revoke insert, update, delete, truncate, references, trigger
  on public.sah_service_types, public.sah_service_type_categories from authenticated;
grant select on public.sah_service_types, public.sah_service_type_categories to authenticated;

insert into public.sah_service_types (code, name, services, sort_order, source) values
  ('nursing_care', 'Nursing care',
   array['Registered nurse', 'Enrolled nurse', 'Nursing assistant', 'Nursing care consumables'], 1,
   'Support at Home service list, 24 Sep 2026'),
  ('allied_health', 'Allied health and other therapeutic services',
   array['Aboriginal and Torres Strait Islander health practitioner', 'Aboriginal and Torres Strait Islander health worker',
         'Allied health therapy assistant', 'Counsellor or psychotherapist', 'Dietitian or nutritionist',
         'Exercise physiologist', 'Music therapist', 'Occupational therapist', 'Physiotherapist', 'Podiatrist',
         'Psychologist', 'Social worker', 'Speech pathologist'], 2,
   'Support at Home service list, 24 Sep 2026'),
  ('personal_care', 'Personal care',
   array['Assistance with self-care and activities of daily living', 'Assistance with the self-administration of medication',
         'Continence management (non-clinical)'], 3,
   'Support at Home service list, 24 Sep 2026'),
  ('nutrition', 'Nutrition', array['Prescribed nutrition'], 4, 'Support at Home service list, 24 Sep 2026'),
  ('care_management', 'Care management', array['Home support care management'], 5,
   'Support at Home service list, 24 Sep 2026'),
  ('restorative_care_management', 'Restorative care management', array['Home support restorative care management'], 6,
   'Support at Home service list, 24 Sep 2026'),
  ('social_support', 'Social support and community engagement',
   array['Group social support', 'Individual social support', 'Accompanied activities', 'Cultural support',
         'Digital education and support', 'Assistance to maintain personal affairs', 'Expenses to maintain personal affairs'], 7,
   'Support at Home service list, 24 Sep 2026'),
  ('therapeutic_independent_living', 'Therapeutic services for independent living',
   array['Acupuncturist', 'Chiropractor', 'Diversional therapist', 'Remedial massage therapist', 'Art therapist', 'Osteopath'], 8,
   'Support at Home service list, 24 Sep 2026'),
  ('respite', 'Respite', array['Respite care'], 9, 'Support at Home service list, 24 Sep 2026'),
  ('transport', 'Transport',
   array['Direct transport (driver and car provided)', 'Indirect transport (taxi or rideshare service vouchers)'], 10,
   'Support at Home service list, 24 Sep 2026'),
  ('assistive_technology_home_modifications', 'Assistive technology and home modifications',
   array['Assistive technology', 'Home modifications'], 11, 'Support at Home service list, 24 Sep 2026'),
  ('domestic_assistance', 'Domestic assistance', array['General house cleaning', 'Laundry services', 'Shopping assistance'], 12,
   'Support at Home service list, 24 Sep 2026'),
  ('home_maintenance', 'Home maintenance and repairs',
   array['Gardening', 'Assistance with home maintenance and repairs', 'Expenses for home maintenance and repairs'], 13,
   'Support at Home service list, 24 Sep 2026'),
  ('meals', 'Meals', array['Meal preparation', 'Meal delivery'], 14, 'Support at Home service list, 24 Sep 2026')
on conflict (code) do update
  set name = excluded.name, services = excluded.services, sort_order = excluded.sort_order, source = excluded.source;

insert into public.sah_service_type_categories (service_type, contribution_category, effective_from, effective_to, source, verified_on)
select v.t, v.cat, v.f, v.e, v.src, date '2026-12-23'
  from (values
    ('nursing_care',                            'clinical',        date '2025-11-01', null::date,        'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('allied_health',                           'clinical',        date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('personal_care',                           'independence',    date '2025-11-01', date '2026-09-30', 'https://www.health.gov.au/support-at-home/personal-care-contributions (updated 21 Aug 2026); service list footnote (24 Sep 2026)'),
    ('personal_care',                           'clinical',        date '2026-10-01', null,              'https://www.health.gov.au/support-at-home/personal-care-contributions (updated 21 Aug 2026); service list footnote (24 Sep 2026)'),
    ('nutrition',                               'clinical',        date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('care_management',                         'clinical',        date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('restorative_care_management',             'clinical',        date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('social_support',                          'independence',    date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('therapeutic_independent_living',          'independence',    date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('respite',                                 'independence',    date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('transport',                               'independence',    date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('assistive_technology_home_modifications', 'independence',    date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('domestic_assistance',                     'everyday_living', date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('home_maintenance',                        'everyday_living', date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)'),
    ('meals',                                   'everyday_living', date '2025-11-01', null,              'https://www.health.gov.au/resources/publications/support-at-home-service-list (24 Sep 2026)')
  ) v(t, cat, f, e, src)
on conflict (service_type, effective_from) do update
  set contribution_category = excluded.contribution_category, effective_to = excluded.effective_to,
      source = excluded.source, verified_on = excluded.verified_on;

-- ---------------------------------------------------------------------------------------------
-- 2. Which official service type a tenant's price row is, and the claim's record of what it used
-- ---------------------------------------------------------------------------------------------
alter table public.sah_price_guide
  add column if not exists service_type text references public.sah_service_types (code);
alter table public.sah_price_guide
  add column if not exists service_type_set_by text;
comment on column public.sah_price_guide.service_type_set_by is
  'Who set service_type: ''backfill'' (20261223140100 guessed it from the name, for an administrator to confirm) or '
  '''admin'' (set or confirmed on the price guide screen).';
comment on column public.sah_price_guide.service_type is
  'The official Support at Home service type this price is for (sah_service_types.code). When set, it decides '
  'the contribution category on the service date (sah_contribution_category); service_category is the fallback.';

alter table public.aged_care_claims
  add column if not exists sah_service_type text,
  add column if not exists contribution_percent numeric;
comment on column public.aged_care_claims.service_category is
  'The participant contribution category on the service date (clinical | independence | everyday_living), '
  'as sah_contribution_category() resolved it when the line was priced.';
comment on column public.aged_care_claims.sah_service_type is
  'The official Support at Home service type the line was priced as (sah_service_types.code), when known.';
comment on column public.aged_care_claims.contribution_percent is
  'The participant contribution rate (percent) applied to this line; 0 for clinical supports; NULL when it '
  'could not be determined (the line then has no contribution and fails validation).';

-- ---------------------------------------------------------------------------------------------
-- 3. The contribution category on a date
-- ---------------------------------------------------------------------------------------------
create or replace function public.sah_normalise_category(_category text)
returns text
language sql
immutable
parallel safe
set search_path to 'pg_catalog'
as $$
  select case btrim(regexp_replace(lower(coalesce(_category, '')), '[^a-z]+', '_', 'g'), '_')
    when 'clinical' then 'clinical'
    when 'clinical_care' then 'clinical'
    when 'clinical_support' then 'clinical'
    when 'clinical_supports' then 'clinical'
    when 'independence' then 'independence'
    when 'everyday_living' then 'everyday_living'
    when 'assistive_technology' then 'independence'
    when 'home_modifications' then 'independence'
    when 'assistive_technology_and_home_modifications' then 'independence'
    else null
  end;
$$;
comment on function public.sah_normalise_category(text) is
  'The participant contribution category a stored category name means: clinical, independence or '
  'everyday_living (assistive technology and home modifications are Independence); NULL when unknown.';

create or replace function public.sah_contribution_category(_service_type text, _service_category text, _on_date date)
returns text
language sql
stable
set search_path to 'public', 'pg_catalog'
as $$
  select case when _on_date is null then null else coalesce(
    (select c.contribution_category
       from public.sah_service_type_categories c
      where c.service_type = lower(btrim(_service_type))
        and c.effective_from <= _on_date
        and (c.effective_to is null or c.effective_to >= _on_date)
      order by c.effective_from desc
      limit 1),
    public.sah_normalise_category(_service_category)) end;
$$;
comment on function public.sah_contribution_category(text, text, date) is
  'The Support at Home participant contribution category (clinical | independence | everyday_living) for a '
  'service DELIVERED on _on_date: the official service type''s category that day when the type is known, else '
  'the stored category normalised; NULL with no date or an unknown category. Personal care is Independence to '
  '30 Sep 2026 and Clinical supports from 1 Oct 2026 (health.gov.au).';

revoke all on function public.sah_normalise_category(text) from public, anon;
revoke all on function public.sah_contribution_category(text, text, date) from public, anon;
grant execute on function public.sah_normalise_category(text) to authenticated, service_role;
grant execute on function public.sah_contribution_category(text, text, date) to authenticated, service_role;

-- Personal care rows already loaded: an INDEPENDENCE row whose name or code says personal care (personal
-- care was Independence until 30 Sep 2026). Rows in other categories are left alone: "Assistant in Nursing /
-- Personal Care Worker" or "OT self-care assessment" are clinical, and typing them as personal care would
-- charge a contribution before 1 Oct 2026. Nothing else is guessed: an untyped row whose category a service
-- type moves in or out of on the service date cannot be priced (problem service_type_needed, below), and the
-- price guide screen lists every untyped row for an administrator to set.
create or replace function public._sah_type_personal_care_prices(_tenant_id uuid default null)
returns integer
language plpgsql
set search_path to 'public', 'pg_catalog'
as $$
declare n int;
begin
  update public.sah_price_guide g
     set service_type = 'personal_care', service_type_set_by = 'backfill', updated_at = now()
   where g.service_type is null
     and (_tenant_id is null or g.tenant_id = _tenant_id)
     and public.sah_normalise_category(g.service_category) = 'independence'
     and (coalesce(g.service_name, '') || ' ' || coalesce(g.service_code, '')) ~* (
           'personal[ _-]*care|self[ _-]*care|activities of daily living|self[ _-]*administ'
           || '|non[ _-]*clinical[ _-]*continence|continence[^;,]*non[ _-]*clinical');
  get diagnostics n = row_count;
  return n;
end;
$$;
comment on function public._sah_type_personal_care_prices(uuid) is
  'Internal, run once by 20261223140100: gives untyped INDEPENDENCE price rows whose name or code says personal '
  'care the service type personal_care (optionally for one tenant). Rows in other categories are never touched.';
revoke all on function public._sah_type_personal_care_prices(uuid) from public, anon, authenticated;

do $$
begin
  raise notice 'sah_price_guide: % personal care row(s) given service_type personal_care',
    public._sah_type_personal_care_prices();
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4. One line, priced at its service date (internal: called by the RPCs below only)
-- ---------------------------------------------------------------------------------------------
create or replace function public._sah_line_quote(
  _tenant_id uuid, _client_id uuid, _service text, _service_date date, _quantity numeric, _rate numeric)
returns table (
  service_code text, service_type text, contribution_category text, unit text, price_cap numeric,
  unit_price numeric, quantity numeric, total numeric, contribution_percent numeric,
  participant_contribution numeric, subsidy_amount numeric, problem text)
language plpgsql
stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_key     text := lower(btrim(coalesce(_service, '')));
  v_code    text;
  v_type    text;
  v_cat     text;
  v_unit    text;
  v_cap     numeric;
  v_ccat    text;
  v_moving  boolean := false;
  v_class   text;
  v_pct     numeric;
  v_price   numeric;
  v_total   numeric;
begin
  -- The tenant's price row in force on the service date: matched on the service code first, then on the
  -- category (the same matching the claims screen has always used), latest effective_from first.
  if _service_date is not null and v_key <> '' then
    -- A row matched only by its category lends no service type: several typed and untyped rows can share a
    -- category, and which one is picked must not decide the line's category.
    select p.service_code,
           case when lower(btrim(p.service_code)) = v_key then p.service_type end,
           p.service_category, p.unit, p.price_cap
      into v_code, v_type, v_cat, v_unit, v_cap
      from public.sah_price_guide p
     where p.tenant_id = _tenant_id
       and p.is_active
       and p.effective_from <= _service_date
       and (p.effective_to is null or p.effective_to >= _service_date)
       and (lower(btrim(p.service_code)) = v_key or lower(btrim(p.service_category)) = v_key)
     order by (lower(btrim(p.service_code)) = v_key) desc, p.effective_from desc, p.id
     limit 1;
  end if;

  -- A price row's own service type; else the service named on the line, if it is an official type code.
  v_type := coalesce(v_type, (select t.code from public.sah_service_types t where t.code = v_key));
  v_ccat := public.sah_contribution_category(v_type, coalesce(v_cat, _service), _service_date);

  -- With no service type, a stored category is only trusted when no official service type moves into or out
  -- of it on the service date. From 1 Oct 2026 an untyped Independence row may be personal care (now
  -- Clinical), and before then an untyped Clinical row may be personal care (then Independence): neither can
  -- be priced until the row's service type is set.
  if v_type is null and v_ccat is not null then
    select exists (
      select 1
        from public.sah_service_type_categories a
        join public.sah_service_type_categories b on b.service_type = a.service_type
       where a.effective_from <= _service_date
         and (a.effective_to is null or a.effective_to >= _service_date)
         and a.contribution_category <> v_ccat
         and b.contribution_category = v_ccat)
      into v_moving;
    if v_moving then
      v_ccat := null;
    end if;
  end if;

  v_price := case when _rate is null or _rate <= 0 then null
                  when v_cap is null then _rate
                  else least(_rate, v_cap) end;
  v_total := round(coalesce(_quantity, 0) * coalesce(v_price, 0), 2);

  if v_ccat = 'clinical' then
    -- Clinical supports never carry a participant contribution, whatever rates are loaded.
    v_pct := 0;
  elsif v_ccat in ('independence', 'everyday_living') then
    select c.means_test_class into v_class
      from public.clients c
     where c.id = _client_id and c.tenant_id = _tenant_id;
    if nullif(btrim(v_class), '') is not null then
      select r.contribution_percent into v_pct
        from public.sah_contribution_rates r
       where r.tenant_id = _tenant_id
         and r.is_active
         and public.sah_normalise_category(r.service_category) = v_ccat
         and lower(btrim(r.means_test_class)) = lower(btrim(v_class))
         and r.effective_from <= _service_date
         and (r.effective_to is null or r.effective_to >= _service_date)
       order by r.effective_from desc, r.id
       limit 1;
    end if;
  end if;

  service_code := coalesce(v_code, nullif(btrim(_service), ''));
  service_type := v_type;
  contribution_category := v_ccat;
  unit := coalesce(v_unit, 'Hour');
  price_cap := v_cap;
  quantity := _quantity;
  unit_price := v_price;
  total := v_total;
  contribution_percent := v_pct;
  if v_pct is not null then
    participant_contribution := round(v_total * v_pct / 100, 2);
    subsidy_amount := v_total - participant_contribution;
  end if;
  problem := case
    when _service_date is null then 'no_service_date'
    when v_price is null then 'no_unit_price'
    when v_cap is null then 'no_price_cap'
    when v_moving then 'service_type_needed'
    when v_ccat is null then 'unknown_category'
    when v_ccat <> 'clinical' and nullif(btrim(v_class), '') is null then 'no_means_test_class'
    when v_pct is null then 'no_contribution_rate'
    else null
  end;
  return next;
end;
$$;
comment on function public._sah_line_quote(uuid, uuid, text, date, numeric, numeric) is
  'Internal. One Support at Home line priced at its service date: the tenant''s price row in force that day '
  '(by service code, then category), unit price capped, the contribution category that day (an untyped row in a '
  'category a service type moves in or out of that day cannot be priced: service_type_needed), the client''s '
  'means-test class and the tenant''s rate for it that day (clinical: 0), contribution and subsidy, and the '
  'first problem that stops it being claimable (contribution NULL when it cannot be determined).';
revoke all on function public._sah_line_quote(uuid, uuid, text, date, numeric, numeric) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 5. Staff RPCs
-- ---------------------------------------------------------------------------------------------
create or replace function public.sah_quote_service_records(_service_record_ids uuid[])
returns table (
  service_record_id uuid, client_id uuid, service_date date, service_code text, service_type text,
  contribution_category text, unit text, price_cap numeric, unit_price numeric, quantity numeric, total numeric,
  contribution_percent numeric, participant_contribution numeric, subsidy_amount numeric, problem text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  return query
    select sr.id, sr.client_id, sr.service_date,
           q.service_code, q.service_type, q.contribution_category, q.unit, q.price_cap, q.unit_price,
           q.quantity, q.total, q.contribution_percent, q.participant_contribution, q.subsidy_amount, q.problem
      from public.service_records sr
     cross join lateral public._sah_line_quote(sr.tenant_id, sr.client_id, sr.service_type, sr.service_date, sr.hours, sr.rate) q
     where sr.id = any (coalesce(_service_record_ids, '{}'))
       and sr.tenant_id = v_tenant
     order by sr.service_date, sr.id;
end;
$$;
comment on function public.sah_quote_service_records(uuid[]) is
  'What a Support at Home claim built from each of these service records (caller''s organisation only) should '
  'say, priced at the service date by _sah_line_quote. Managers and administrators only.';

-- One claim checked at its service date (internal: used by sah_recheck_claims and sah_export_validated_claims, so
-- validation, the sent-claims warning and export apply the same test). The claim's own service, dates, quantity
-- and unit price are priced by _sah_line_quote on its first and last service day; it then says what the stored
-- total should carry, whether the stored contribution or category differs, and the first problem:
--   _sah_line_quote's own problems, then
--   category_changes_within_dates  the line prices differently on its last day (category, rate or cap)
--   over_cap                       unit price above the cap in force on the service date
--   total_mismatch                 total is not quantity x unit price (to the cent)
create or replace function public._sah_claim_check(_claim_id uuid)
returns table (
  q_type text, q_cat text, q_cap numeric, q_pct numeric, expected_contribution numeric, expected_subsidy numeric,
  contribution_mismatch boolean, category_mismatch boolean, problem text)
language plpgsql
stable
set search_path to 'public', 'pg_catalog'
as $$
declare
  c  public.aged_care_claims%rowtype;
  q  record;
  qt record;
  v_service text;
begin
  select * into c from public.aged_care_claims a where a.id = _claim_id;
  if c.id is null then
    return;
  end if;
  v_service := coalesce(nullif(btrim(c.service_code), ''), c.sah_service_type);
  select * into q from public._sah_line_quote(c.tenant_id, c.client_id, v_service, c.service_date_from, c.quantity, c.unit_price);
  select * into qt from public._sah_line_quote(c.tenant_id, c.client_id, v_service,
                                               coalesce(c.service_date_to, c.service_date_from), c.quantity, c.unit_price);
  q_type := q.service_type;
  q_cat := q.contribution_category;
  q_cap := q.price_cap;
  q_pct := q.contribution_percent;
  if q.contribution_percent is not null then
    expected_contribution := round(coalesce(c.total, 0) * q.contribution_percent / 100, 2);
    expected_subsidy := coalesce(c.total, 0) - expected_contribution;
  end if;
  contribution_mismatch := expected_contribution is not null
                           and round(coalesce(c.participant_contribution, -1), 2) is distinct from expected_contribution;
  category_mismatch := q.contribution_category is not null
                       and public.sah_normalise_category(c.service_category) is distinct from q.contribution_category;
  problem := coalesce(
    q.problem,
    case when c.service_date_to is not null and c.service_date_from is not null
              and c.service_date_to <> c.service_date_from
              and (qt.contribution_category, qt.contribution_percent, qt.price_cap)
                  is distinct from (q.contribution_category, q.contribution_percent, q.price_cap)
         then 'category_changes_within_dates' end,
    case when q.price_cap is not null and coalesce(c.unit_price, 0) > q.price_cap + 0.005 then 'over_cap' end,
    case when round(coalesce(c.quantity, 0) * coalesce(c.unit_price, 0), 2) is distinct from round(coalesce(c.total, 0), 2)
         then 'total_mismatch' end);
  return next;
end;
$$;
comment on function public._sah_claim_check(uuid) is
  'Internal. One Support at Home claim checked at its service date: the quote on its first and last service day, '
  'the contribution and subsidy its stored total should carry, contribution and category mismatches, and the first '
  'problem (the quote''s, a change within its dates, over the cap, or total not quantity x unit price).';
revoke all on function public._sah_claim_check(uuid) from public, anon, authenticated;

create or replace function public.sah_recheck_claims(_claim_ids uuid[])
returns table (
  claim_id uuid, status text, service_date date, service_type text, contribution_category text,
  stored_category text, price_cap numeric, contribution_percent numeric, stored_contribution numeric,
  expected_contribution numeric, stored_subsidy numeric, expected_subsidy numeric, total numeric,
  contribution_mismatch boolean, category_mismatch boolean, problem text)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  return query
    select c.id, c.status, c.service_date_from, k.q_type, k.q_cat, c.service_category, k.q_cap, k.q_pct,
           c.participant_contribution, k.expected_contribution, c.subsidy_amount, k.expected_subsidy, c.total,
           k.contribution_mismatch, k.category_mismatch, k.problem
      from public.aged_care_claims c
     cross join lateral public._sah_claim_check(c.id) k
     where c.id = any (coalesce(_claim_ids, '{}'))
       and c.tenant_id = v_tenant
     order by c.service_date_from, c.id;
end;
$$;
comment on function public.sah_recheck_claims(uuid[]) is
  'For each of these Support at Home claims (caller''s organisation only), _sah_claim_check at its service date: the '
  'category, cap and rate in force, the contribution and subsidy its stored total should carry, contribution and '
  'category mismatches, the stored figures (status, total, stored_contribution, stored_subsidy) so a caller can tell '
  'its copy is current, and the first problem. Used by validation and to flag claims already sent with the wrong '
  'contribution. Managers and administrators only.';

-- Export happens here, not in the browser: each claim is locked, checked at its service date, and marked exported
-- only while it is still validated and passes; the file is then built from the rows returned, i.e. the figures
-- the server checked under the lock. A validated claim that fails goes back to draft (logged). Claims in any
-- other status are reported and left alone.
create or replace function public.sah_export_validated_claims(_claim_ids uuid[])
returns table (
  claim_id uuid, outcome text, reason text, batch_id uuid, claim_reference text, aged_care_id text,
  service_code text, service_category text, service_date_from date, service_date_to date, quantity numeric,
  unit text, unit_price numeric, participant_contribution numeric, subsidy_amount numeric, total numeric)
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  v_batch uuid := gen_random_uuid();
  c record;
  k record;
  v_reason text;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then
    raise exception 'not authorised' using errcode = '42501';
  end if;

  for c in
    select ac.id from public.aged_care_claims ac
     where ac.id = any (coalesce(_claim_ids, '{}')) and ac.tenant_id = v_tenant
     order by ac.id
       for update
  loop
    select a.status, a.claim_reference into k from public.aged_care_claims a where a.id = c.id;
    claim_id := c.id;
    batch_id := null;
    claim_reference := k.claim_reference;
    aged_care_id := null; service_code := null; service_category := null; service_date_from := null;
    service_date_to := null; quantity := null; unit := null; unit_price := null;
    participant_contribution := null; subsidy_amount := null; total := null;
    if k.status is distinct from 'validated' then
      outcome := 'not_validated';
      reason := k.status;
      return next;
      continue;
    end if;

    select * into k from public._sah_claim_check(c.id);
    v_reason := coalesce(k.problem,
                         case when k.contribution_mismatch then 'contribution_mismatch' end,
                         case when k.category_mismatch then 'category_mismatch' end,
                         case when (select a.participant_contribution is null from public.aged_care_claims a where a.id = c.id)
                              then 'no_contribution' end);
    if v_reason is not null then
      update public.aged_care_claims a set status = 'draft', updated_at = now() where a.id = c.id;
      insert into public.aged_care_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, detail, created_by)
      values (v_tenant, c.id, claim_reference, 'validated', 'draft', 'returned_to_draft',
              jsonb_build_object('reason', v_reason, 'at', 'export'), v_uid);
      outcome := 'returned_to_draft';
      reason := v_reason;
      return next;
      continue;
    end if;

    update public.aged_care_claims a
       set status = 'exported', claim_batch_id = v_batch, payment_status = 'pending', updated_at = now()
     where a.id = c.id;
    insert into public.aged_care_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, detail, created_by)
    values (v_tenant, c.id, claim_reference, 'validated', 'exported', 'exported', jsonb_build_object('batch_id', v_batch), v_uid);
    select a.service_code, a.service_category, a.service_date_from, a.service_date_to, a.quantity, a.unit, a.unit_price,
           a.participant_contribution, a.subsidy_amount, a.total, cl.aged_care_number_mask
      into service_code, service_category, service_date_from, service_date_to, quantity, unit, unit_price,
           participant_contribution, subsidy_amount, total, aged_care_id
      from public.aged_care_claims a
      left join public.clients cl on cl.id = a.client_id
     where a.id = c.id;
    outcome := 'exported';
    reason := null;
    batch_id := v_batch;
    return next;
  end loop;
end;
$$;
comment on function public.sah_export_validated_claims(uuid[]) is
  'Export these validated Support at Home claims (caller''s organisation only): each is locked and checked at its '
  'service date (_sah_claim_check); one that passes is marked exported in a new batch and returned with the stored '
  'figures to write to the claim file; one that fails goes back to draft (returned_to_draft, with the reason); a claim '
  'in another status is reported (not_validated) and left alone. Events are logged here. Managers and administrators only.';

create or replace function public.sah_reprice_draft_claims(_claim_ids uuid[])
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_catalog'
as $$
declare
  v_uid uuid := auth.uid();
  v_tenant uuid;
  c record;
  q record;
  v_repriced int := 0;
  v_unchanged int := 0;
  v_locked int := 0;
  v_old jsonb;
  v_new jsonb;
  v_from date;
  v_to date;
  v_client uuid;
begin
  if v_uid is null or not public.is_tenant_staff(v_uid) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  v_tenant := public.get_user_tenant_id(v_uid);
  if v_tenant is null then
    raise exception 'not authorised' using errcode = '42501';
  end if;

  for c in
    select ac.* from public.aged_care_claims ac
     where ac.id = any (coalesce(_claim_ids, '{}')) and ac.tenant_id = v_tenant
     order by ac.id
       for update
  loop
    if c.status not in ('draft', 'validated') then
      v_locked := v_locked + 1;
      continue;
    end if;

    -- From the delivered service when the claim came from one (its hours and rate as they are now);
    -- otherwise from the claim's own service, date, quantity and unit price.
    -- From the delivered service when the claim came from one (its date, hours and rate as they are now,
    -- so the claim's dates follow a corrected service record and recheck prices the same day); otherwise
    -- from the claim's own service, dates, quantity and unit price.
    v_from := c.service_date_from;
    v_to := c.service_date_to;
    v_client := c.client_id;
    if c.service_record_id is not null and exists (
         select 1 from public.service_records sr where sr.id = c.service_record_id and sr.tenant_id = v_tenant) then
      select q2.*, sr.service_date as sr_date, sr.client_id as sr_client into q
        from public.service_records sr
       cross join lateral public._sah_line_quote(sr.tenant_id, sr.client_id, sr.service_type, sr.service_date, sr.hours, sr.rate) q2
       where sr.id = c.service_record_id;
      v_from := q.sr_date;
      v_to := q.sr_date;
      v_client := q.sr_client;
    else
      select q2.*, null::date as sr_date, null::uuid as sr_client into q
        from public._sah_line_quote(c.tenant_id, c.client_id, coalesce(nullif(btrim(c.service_code), ''), c.sah_service_type),
                                    c.service_date_from, c.quantity, c.unit_price) q2;
    end if;

    v_old := jsonb_build_object('service_code', c.service_code, 'service_category', c.service_category,
      'sah_service_type', c.sah_service_type, 'unit', c.unit, 'quantity', c.quantity, 'unit_price', c.unit_price,
      'total', c.total, 'contribution_percent', c.contribution_percent,
      'participant_contribution', c.participant_contribution, 'subsidy_amount', c.subsidy_amount,
      'service_date_from', c.service_date_from, 'service_date_to', c.service_date_to, 'client_id', c.client_id,
      'status', c.status);
    v_new := jsonb_build_object('service_code', q.service_code, 'service_category', q.contribution_category,
      'sah_service_type', q.service_type, 'unit', q.unit, 'quantity', q.quantity, 'unit_price', q.unit_price,
      'total', q.total, 'contribution_percent', q.contribution_percent,
      'participant_contribution', q.participant_contribution, 'subsidy_amount', q.subsidy_amount,
      'service_date_from', v_from, 'service_date_to', v_to, 'client_id', v_client, 'status', 'draft');

    -- Only the money and the category make a claim "repriced". A claim that already says the right amounts
    -- keeps its status; the service type and rate it was priced at are filled in where they are missing.
    if (v_old - array['status', 'service_code', 'sah_service_type', 'unit', 'contribution_percent'])
       = (v_new - array['status', 'service_code', 'sah_service_type', 'unit', 'contribution_percent']) then
      update public.aged_care_claims
         set sah_service_type = coalesce(sah_service_type, q.service_type),
             contribution_percent = coalesce(contribution_percent, q.contribution_percent)
       where id = c.id and (sah_service_type is null or contribution_percent is null);
      v_unchanged := v_unchanged + 1;
      continue;
    end if;

    update public.aged_care_claims
       set service_code = q.service_code,
           service_category = q.contribution_category,
           sah_service_type = q.service_type,
           unit = q.unit,
           quantity = q.quantity,
           unit_price = q.unit_price,
           total = q.total,
           contribution_percent = q.contribution_percent,
           participant_contribution = q.participant_contribution,
           subsidy_amount = q.subsidy_amount,
           service_date_from = v_from,
           service_date_to = v_to,
           client_id = v_client,
           status = 'draft',
           updated_at = now()
     where id = c.id;

    insert into public.aged_care_claim_events (tenant_id, claim_id, claim_reference, from_status, to_status, event_type, detail, created_by)
    values (v_tenant, c.id, c.claim_reference, c.status, 'draft', 'repriced',
            jsonb_build_object('old', v_old, 'new', v_new, 'problem', q.problem), v_uid);
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
    values (v_tenant, v_uid, 'sah_claim_repriced', 'aged_care_claims', c.id, v_old, v_new);
    v_repriced := v_repriced + 1;
  end loop;

  return jsonb_build_object('repriced', v_repriced, 'unchanged', v_unchanged, 'not_draft', v_locked);
end;
$$;
comment on function public.sah_reprice_draft_claims(uuid[]) is
  'Rewrite these draft or validated Support at Home claims (caller''s organisation only) to what they should say '
  'at their service date (_sah_line_quote, from the service record when there is one). A changed claim goes back '
  'to draft and is logged (aged_care_claim_events ''repriced'', audit_logs ''sah_claim_repriced''); exported, '
  'submitted, paid and other claims are never changed. Managers and administrators only.';

revoke all on function public.sah_quote_service_records(uuid[]) from public, anon;
revoke all on function public.sah_recheck_claims(uuid[]) from public, anon;
revoke all on function public.sah_reprice_draft_claims(uuid[]) from public, anon;
revoke all on function public.sah_export_validated_claims(uuid[]) from public, anon;
grant execute on function public.sah_quote_service_records(uuid[]) to authenticated;
grant execute on function public.sah_recheck_claims(uuid[]) to authenticated;
grant execute on function public.sah_reprice_draft_claims(uuid[]) to authenticated;
grant execute on function public.sah_export_validated_claims(uuid[]) to authenticated;

-- The reprice audit row is written only by sah_reprice_draft_claims: add it to the server-only actions so a
-- signed-in user cannot insert a look-alike. Appended in place, so no existing entry is lost (the list is
-- replaced whole elsewhere; a later replacement must keep this entry).
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text;
begin
  if position('''sah_claim_repriced''' in v_def) = 0 then
    v_new := replace(v_def, '''sah_carryover'',', '''sah_carryover'', ''sah_claim_repriced'',');
    if v_new = v_def then
      raise exception 'audit_server_only_actions(): anchor sah_carryover not found';
    end if;
    execute v_new;
  end if;
  if not ('sah_claim_repriced' = any (public.audit_server_only_actions())) then
    raise exception 'sah_claim_repriced is not a server-only audit action';
  end if;
end $$;

-- The new tables carry the auditor read-only write block like every other RLS table.
select public._attach_auditor_write_block();

commit;
