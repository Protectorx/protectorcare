-- Shifts record where the support happens, and claims made from a shift are priced there.
--
-- WHY. The NDIS price limit depends on "the physical location where the service takes place,
-- regardless of the participants' usual home address" (NDIS Pricing Schedule 2026-27, Part 1, as
-- recorded in 20261220100000_ndis_pricing_region.sql). Claims made from shifts (weekly invoice lines
-- from bill_completed_shift, turned into claims by _issue_weekly_invoice / reissue_weekly_invoice, and
-- review_subcontractor_claim) carry the shift's id
-- but no service address, so a face-to-face support delivered away from home (a remote camp, a
-- respite stay, a community activity in another town) was priced at the participant's home.
--
-- WHAT CHANGES
-- 1. client_shifts gets service_postcode, service_locality and service_location_reason. Blank
--    means "at the participant's address", the behaviour until now. The shift form pre-fills the
--    participant's address and lets the scheduler change it.
-- 2. A shift whose service location prices higher than the participant's address on the shift
--    date needs a reason of at least 10 characters (the same control a typed claim location has).
--    The check runs when the shift is written, against the address the participant has then.
-- 3. ndis_pricing_location(): for a face-to-face support with no location typed on the claim, the
--    shift's service location comes before the participant's address (location_source 'shift').
--    Telehealth and other provider-located supports are unchanged (they price where the deliverer
--    was). A shift of another tenant or another participant is ignored.
-- 4. tg_enforce_claim_gates(): a claim priced at a shift location is audited like a typed one
--    (claim_pricing_region_set, with the shift's reason). As before, the location found when the
--    claim is made is kept: editing the shift later does not move a claim already made from it.
-- 5. ndis_shift_location_check(): what the shift form shows (region, participant's region, whether
--    a reason is needed), run as the signed-in user.

begin;

-- ---------------------------------------------------------------------------------------------
-- 1. Columns
-- ---------------------------------------------------------------------------------------------
alter table public.client_shifts
  add column if not exists service_postcode text,
  add column if not exists service_locality text,
  add column if not exists service_location_reason text;

alter table public.client_shifts drop constraint if exists client_shifts_service_location_check;
alter table public.client_shifts add constraint client_shifts_service_location_check check (
  (service_postcode is null or service_postcode ~ '^[0-9]{4}$')
  and (service_locality is null or (service_postcode is not null and length(service_locality) <= 100))
  and (service_location_reason is null or (service_postcode is not null and length(service_location_reason) <= 500))
);

comment on column public.client_shifts.service_postcode is
  'Postcode where the support is delivered, when that is not the participant''s address. Blank = the '
  'participant''s address. Claims made from the shift are priced (national / remote / very remote) here.';
comment on column public.client_shifts.service_locality is
  'Suburb or town of service_postcode, used to tell apart localities in one postcode.';
comment on column public.client_shifts.service_location_reason is
  'Why the support happens at service_postcode. Required (10+ characters) when that place prices the '
  'shift higher than the participant''s address.';

-- ---------------------------------------------------------------------------------------------
-- 2. Shift check: tidy the values, and ask for a reason when the place prices above home
-- ---------------------------------------------------------------------------------------------
create or replace function public.tg_client_shifts_service_location()
returns trigger
language plpgsql
set search_path to 'pg_catalog', 'public'
as $$
declare
  v_rank constant jsonb := '{"national": 1, "remote": 2, "very_remote": 3}';
  v_on date;
  v_region text;
  v_home text;
begin
  new.service_postcode := nullif(btrim(coalesce(new.service_postcode, '')), '');
  if new.service_postcode is null then
    new.service_locality := null;
    new.service_location_reason := null;
    return new;
  end if;
  new.service_locality := nullif(btrim(coalesce(new.service_locality, '')), '');
  new.service_location_reason := nullif(btrim(coalesce(new.service_location_reason, '')), '');

  -- Looked at again only when something that decides it changes.
  if tg_op = 'UPDATE'
     and new.service_postcode is not distinct from old.service_postcode
     and new.service_locality is not distinct from old.service_locality
     and new.service_location_reason is not distinct from old.service_location_reason
     and new.client_id is not distinct from old.client_id
     and new.shift_date is not distinct from old.shift_date then
    return new;
  end if;

  v_on := coalesce(new.shift_date, current_date);
  select r.region into v_region
    from public.ndis_remoteness(new.service_postcode, new.service_locality, v_on) r;
  -- The participant's address as the writer can see it now. Not visible or no address = national,
  -- so a remote service location then needs a reason: never a higher cap without one.
  select r.region into v_home
    from public.clients c
    cross join lateral public.ndis_remoteness(nullif(btrim(coalesce(c.zip_code, '')), ''),
                                              nullif(btrim(coalesce(c.city, '')), ''), v_on) r
   where c.id = new.client_id and c.tenant_id = new.tenant_id;

  if coalesce((v_rank ->> v_region)::int, 1) > coalesce((v_rank ->> v_home)::int, 1)
     and length(coalesce(new.service_location_reason, '')) < 10 then
    raise exception
      'The service location on this shift (% %) is in a % price region, but the participant''s address is %. Say why the support happens there (at least 10 characters).',
      coalesce(new.service_locality, ''), new.service_postcode, replace(v_region, '_', ' '),
      replace(coalesce(v_home, 'national'), '_', ' ')
      using errcode = '22023';
  end if;
  return new;
end $$;
comment on function public.tg_client_shifts_service_location() is
  'client_shifts: tidies the service location and refuses one that prices above the participant''s '
  'address without a reason (10+ characters). Runs as the writer.';

drop trigger if exists trg_client_shifts_service_location on public.client_shifts;
create trigger trg_client_shifts_service_location
  before insert or update of service_postcode, service_locality, service_location_reason, client_id, shift_date
  on public.client_shifts
  for each row execute function public.tg_client_shifts_service_location();

-- ---------------------------------------------------------------------------------------------
-- 3. Where a claim is priced: the shift's service location before the participant's address
--    (unchanged from 20261220100000 apart from the marked block)
-- ---------------------------------------------------------------------------------------------
create or replace function public.ndis_pricing_location(
  _tenant_id uuid, _client_id uuid, _shift_id uuid,
  _claim_type text, _delivery_mode text, _service_postcode text, _service_locality text)
returns table (kind text, postcode text, locality text, source text)
language plpgsql
stable
set search_path to 'pg_catalog', 'public'
as $$
declare
  v_kind text := public.ndis_pricing_location_kind(_claim_type, _delivery_mode, _service_postcode);
begin
  -- A location typed on the claim: the service address, or for a provider-located support, where
  -- the deliverer was. The claim gate asks for a reason when it raises the region.
  if nullif(btrim(coalesce(_service_postcode, '')), '') is not null then
    return query select v_kind, btrim(_service_postcode), nullif(btrim(coalesce(_service_locality, '')), ''),
                        'claim'::text;
    return;
  end if;

  if v_kind = 'participant_address' then
    -- M06: the service location recorded on the shift the claim came from. Only a shift of this
    -- tenant and this participant counts; its reason was checked when the shift was written.
    if _shift_id is not null then
      return query
        select v_kind, s.service_postcode, s.service_locality, 'shift'::text
          from public.client_shifts s
         where s.id = _shift_id and s.tenant_id = _tenant_id and s.client_id = _client_id
           and s.service_postcode is not null;
      if found then
        return;
      end if;
    end if;

    return query
      select v_kind, nullif(btrim(coalesce(c.zip_code, '')), ''), nullif(btrim(coalesce(c.city, '')), ''),
             'participant'::text
        from public.clients c
       where c.id = _client_id and c.tenant_id = _tenant_id;
    if not found then
      return query select v_kind, null::text, null::text, 'participant'::text;
    end if;
    return;
  end if;

  -- provider_location: the worker's site, the shift's site, or the organisation's only site. NOT the
  -- participant's servicing site: that branch is usually near the participant, not the clinician.
  return query
    with candidates as (
      select 1 as rank, e.location_id as loc, 'worker_site'::text as src
        from public.client_shifts s join public.employees e on e.id = s.employee_id
       where s.id = _shift_id and s.tenant_id = _tenant_id
      union all
      select 2, s.location_id, 'shift_site'
        from public.client_shifts s
       where s.id = _shift_id and s.tenant_id = _tenant_id
      union all
      select 3, min(l.id::text)::uuid, 'only_site'
        from public.locations l
       where l.tenant_id = _tenant_id and l.is_active and nullif(btrim(coalesce(l.postcode, '')), '') is not null
      having count(*) = 1
    )
    select v_kind, btrim(l.postcode), nullif(btrim(coalesce(l.suburb, '')), ''), c.src
      from candidates c
      join public.locations l on l.id = c.loc and l.tenant_id = _tenant_id
     where nullif(btrim(coalesce(l.postcode, '')), '') is not null
     order by c.rank
     limit 1;
  if not found then
    return query select v_kind, null::text, null::text, 'provider'::text;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------
-- 4. Claim gate: audit a claim priced at a shift location like a typed one. Patched in place
--    (each anchor must occur exactly once) so the C01 version of the function is otherwise kept.
-- ---------------------------------------------------------------------------------------------
do $do$
declare
  v_src text := pg_get_functiondef('public.tg_enforce_claim_gates()'::regprocedure);
  v_pairs text[][] := array[
    array[
      $a$(new.pricing_region_override is not null or v_loc_source = 'claim'$a$,
      $a$(new.pricing_region_override is not null or v_loc_source in ('claim', 'shift')$a$],
    array[
      $a$'location_source', v_loc_source,$a$,
      $a$'location_source', v_loc_source,
                               'location_reason', case when v_loc_source = 'shift' then
                                 (select s.service_location_reason from public.client_shifts s
                                   where s.id = new.shift_id and s.tenant_id = new.tenant_id) end,$a$]
  ];
  i int;
  n int;
begin
  for i in 1 .. array_length(v_pairs, 1) loop
    n := (length(v_src) - length(replace(v_src, v_pairs[i][1], ''))) / length(v_pairs[i][1]);
    if n <> 1 then
      raise exception 'tg_enforce_claim_gates: anchor % found % times (expected 1): %', i, n, v_pairs[i][1];
    end if;
    v_src := replace(v_src, v_pairs[i][1], v_pairs[i][2]);
  end loop;
  execute v_src;
end $do$;

-- ---------------------------------------------------------------------------------------------
-- 5. What the shift form shows. Runs as the signed-in user: a participant the caller cannot see
--    has no home region (national), the same as the shift check.
-- ---------------------------------------------------------------------------------------------
create or replace function public.ndis_shift_location_check(
  _client_id uuid, _postcode text, _locality text default null, _on date default current_date)
returns jsonb
language plpgsql
stable
set search_path to 'pg_catalog', 'public'
as $$
declare
  v_rank constant jsonb := '{"national": 1, "remote": 2, "very_remote": 3}';
  v_on date := coalesce(_on, current_date);
  v_pc text := nullif(btrim(coalesce(_postcode, '')), '');
  v_loc text := nullif(btrim(coalesce(_locality, '')), '');
  v_detail jsonb;
  v_home text;
begin
  select r.region into v_home
    from public.clients c
    cross join lateral public.ndis_remoteness(nullif(btrim(coalesce(c.zip_code, '')), ''),
                                              nullif(btrim(coalesce(c.city, '')), ''), v_on) r
   where c.id = _client_id;
  if v_pc is null then
    return jsonb_build_object('home_region', v_home, 'reason_required', false);
  end if;
  v_detail := public.ndis_pricing_region_for('participant_address', v_pc, v_loc, 'shift', v_on, null);
  return v_detail || jsonb_build_object(
    'home_region', v_home,
    'reason_required', coalesce((v_rank ->> (v_detail ->> 'derived_region'))::int, 1)
                       > coalesce((v_rank ->> v_home)::int, 1));
end $$;
revoke all on function public.ndis_shift_location_check(uuid, text, text, date) from public, anon;
grant execute on function public.ndis_shift_location_check(uuid, text, text, date) to authenticated, service_role;
comment on function public.ndis_shift_location_check(uuid, text, text, date) is
  'Shift form: the price region of a service location on a date, the participant''s own region, and '
  'whether the shift needs a reason (the same rule tg_client_shifts_service_location applies).';

commit;
