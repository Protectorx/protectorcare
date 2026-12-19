-- NDIS remoteness pricing (20261220100000_ndis_pricing_region.sql + 20261220100100 data).
--
-- A claim's price cap must follow where the support was delivered: national (MMM 1-5), remote (6)
-- or very remote (7), with the NDIA's isolated towns reclassified, telehealth priced at the
-- provider's location, and a recorded override. Before this, every claim was capped at national.
-- Each check below fails if the region stops being derived, the wrong cap is read, or a stamp can
-- be written around.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_tenant uuid; v_admin uuid; v_item text; v_nat numeric; v_rem numeric; v_vrem numeric;
  v_sydney uuid; v_alice uuid; v_halls uuid; v_broken uuid; v_ambig uuid; v_none uuid;
  v_site uuid; v_site2 uuid; v_id uuid; v_id2 uuid; v_region text; v_detail jsonb; v_cap numeric; v_verified boolean;
  v_on date := current_date - 3;
  r record; n int; fails text := '';
begin
  -- ---- reference data --------------------------------------------------------------------------
  -- L1-L9: the lookup itself, on fixed dates.
  for r in select * from (values
      ('L1 metro (Sydney 2000)',              '2000', 'Sydney',      date '2026-12-01', 'national',    1, false, 'locality'),
      ('L2 remote (Alice Springs 0870)',      '0870', 'Alice Springs', date '2026-12-01', 'remote',    6, false, 'locality'),
      ('L3 very remote (Halls Creek 6770)',   '6770', 'Halls Creek', date '2026-12-01', 'very_remote', 7, false, 'locality'),
      ('L4 isolated town (Broken Hill 2880, MMM 3 -> NDIS 6)',
                                              '2880', 'Broken Hill', date '2026-12-01', 'remote',      6, false, 'isolated_town'),
      ('L5 isolated town, very remote (Gunbalanya 0822, MMM 6 -> NDIS 7)',
                                              '0822', 'Gunbalanya',  date '2026-12-01', 'very_remote', 7, false, 'isolated_town'),
      ('L6 Parkeston 6434 before it was listed (30 Jun 2026)',
                                              '6434', 'Parkeston',   date '2026-06-30', 'national',    3, true,  'locality'),
      ('L7 Parkeston 6434 once listed (1 Jul 2026)',
                                              '6434', 'Parkeston',   date '2026-07-01', 'remote',      6, false, 'isolated_town'),
      ('L8 postcode only that spans regions takes the lowest (0822)',
                                              '0822', null,          date '2026-12-01', 'national',    2, true,  'postcode'),
      ('L9 "Mt" is "Mount" (Mt Isa 4825)',   '4825', 'Mt Isa',      date '2026-12-01', 'remote',      6, true,  'locality')
    ) v(label, pc, loc, d, want_region, want_mmm, want_ambig, want_basis)
  loop
    select * into v_detail from (select to_jsonb(x) j from public.ndis_remoteness(r.pc, r.loc, r.d) x) q;
    if v_detail is null
       or v_detail ->> 'region' is distinct from r.want_region
       or (v_detail ->> 'ndis_mmm')::int is distinct from r.want_mmm
       or (v_detail ->> 'ambiguous')::boolean is distinct from r.want_ambig
       or v_detail ->> 'basis' is distinct from r.want_basis then
      fails := fails || coalesce(format('[%s: got %s] ', r.label, v_detail), '[ndis_remoteness_regression.sql:45 failure (message had a NULL part)]');
    end if;
  end loop;

  -- L10: MMM 2023 is not used before 24 Nov 2025 (PAPL 2025-26 v1.1 p.30); MMM 2019 is not loaded,
  -- so the date resolves to nothing rather than to the 2023 rating.
  select to_jsonb(x) into v_detail from public.ndis_remoteness('2880', 'Broken Hill', date '2025-11-23') x;
  if v_detail ->> 'basis' is distinct from 'no_classification_for_date' or v_detail ->> 'region' is distinct from 'national' then
    fails := fails || coalesce(format('[L10 a support before 24 Nov 2025 was rated with MMM 2023: %s] ', v_detail), '[ndis_remoteness_regression.sql:53 failure (message had a NULL part)]');
  end if;
  select to_jsonb(x) into v_detail from public.ndis_remoteness('2880', 'Broken Hill', date '2025-11-24') x;
  if v_detail ->> 'region' is distinct from 'remote' then
    fails := fails || coalesce(format('[L10b MMM 2023 not in force on 24 Nov 2025: %s] ', v_detail), '[ndis_remoteness_regression.sql:57 failure (message had a NULL part)]');
  end if;

  -- L11: bad and unknown postcodes are national, never an error.
  for r in select * from (values ('28800', 'invalid_postcode'), ('9999', 'unknown_postcode'), ('', 'no_postcode')) v(pc, want) loop
    select to_jsonb(x) into v_detail from public.ndis_remoteness(r.pc, null, date '2026-12-01') x;
    if v_detail ->> 'basis' is distinct from r.want or v_detail ->> 'region' is distinct from 'national' then
      fails := fails || coalesce(format('[L11 postcode %L: %s] ', r.pc, v_detail), '[ndis_remoteness_regression.sql:64 failure (message had a NULL part)]');
    end if;
  end loop;

  -- L12: an item with no remote amount gets no loading: the national amount, not "no cap".
  insert into ndis.papl_catalogue (item_number, item_name, unit, price_national, price_remote, price_very_remote,
                                   effective_from, catalogue_version, source)
  values ('ZZ_REMOTENESS_NOLOAD', 'test only', 'H', 50, null, null, date '2026-07-01', 'test', 'test');
  if public.ndis_price_cap('ZZ_REMOTENESS_NOLOAD', 'remote', date '2026-12-01') is distinct from 50
     or public.ndis_price_cap('ZZ_REMOTENESS_NOLOAD', 'very_remote', date '2026-12-01') is distinct from 50 then
    fails := fails || coalesce(format('[L12 an item with no remote amount has no remote cap: %s / %s] ',
      public.ndis_price_cap('ZZ_REMOTENESS_NOLOAD', 'remote', date '2026-12-01'),
      public.ndis_price_cap('ZZ_REMOTENESS_NOLOAD', 'very_remote', date '2026-12-01')), '[ndis_remoteness_regression.sql:76 failure (message had a NULL part)]');
  end if;

  -- ---- fixtures --------------------------------------------------------------------------------
  select item_number, price_national, price_remote, price_very_remote into v_item, v_nat, v_rem, v_vrem
    from ndis.papl_catalogue
   where price_national > 0 and price_remote > price_national and price_very_remote > price_remote
     and effective_from <= v_on and (effective_to is null or effective_to >= v_on)
   order by price_national desc limit 1;
  if v_item is null then
    raise exception 'NDIS REMOTENESS: no current catalogue item has distinct national/remote/very remote caps';
  end if;

  insert into public.tenants (name, slug, plan)
  values ('Remoteness Co', 'rm-'||substr(md5(random()::text),1,8), 'starter') returning id into v_tenant;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_tenant, 'ndis', 'registered', now());
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (v_tenant, 'enforce')
  on conflict (tenant_id) do update set price_cap_mode = 'enforce';

  v_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_admin,'rm-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x',gen_salt('bf')),now(),'{}'::jsonb,'{}'::jsonb,'authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_admin,v_tenant,'RM Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_admin,'company_admin') on conflict do nothing;

  -- The provider's only site is in Sydney: telehealth is priced there.
  insert into public.locations (tenant_id, name, suburb, state, postcode, is_active)
  values (v_tenant, 'Head office', 'Sydney', 'NSW', '2000', true) returning id into v_site;

  insert into public.clients (tenant_id,name,segment,status,city,state,zip_code)
  values (v_tenant,'RM Sydney','ndis','active','Sydney','NSW','2000') returning id into v_sydney;
  insert into public.clients (tenant_id,name,segment,status,city,state,zip_code)
  values (v_tenant,'RM Alice','ndis','active','Alice Springs','NT','0870') returning id into v_alice;
  insert into public.clients (tenant_id,name,segment,status,city,state,zip_code)
  values (v_tenant,'RM Halls Creek','ndis','active','Halls Creek','WA','6770') returning id into v_halls;
  insert into public.clients (tenant_id,name,segment,status,city,state,zip_code)
  values (v_tenant,'RM Broken Hill','ndis','active','Broken Hill','NSW','2880') returning id into v_broken;
  insert into public.clients (tenant_id,name,segment,status,state,zip_code)
  values (v_tenant,'RM 0822 no suburb','ndis','active','NT','0822') returning id into v_ambig;
  insert into public.clients (tenant_id,name,segment,status)
  values (v_tenant,'RM no address','ndis','active') returning id into v_none;

  -- ---- C1-C4: the four kinds of place, each capped at its own region ---------------------------
  for r in select * from (values
      ('C1 metro participant',              v_sydney, 'national',    v_nat),
      ('C2 remote participant',             v_alice,  'remote',      v_rem),
      ('C3 very remote participant',        v_halls,  'very_remote', v_vrem),
      ('C4 isolated-town participant (Broken Hill)', v_broken, 'remote', v_rem)
    ) v(label, client, want_region, want_cap)
  loop
    -- AT the region's cap: accepted, verified, stamped with the region and that cap.
    begin
      insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                      claim_date, status, supports_delivered_from)
      values (v_tenant, r.client, v_item, 1, r.want_cap, r.want_cap, v_on, 'draft', v_on)
      returning id, pricing_region, price_cap_at_claim, price_cap_verified into v_id, v_region, v_cap, v_verified;
      if v_region is distinct from r.want_region or v_cap is distinct from r.want_cap or not coalesce(v_verified, false) then
        fails := fails || coalesce(format('[%s: region %s cap %s verified %s, wanted %s at %s] ',
          r.label, v_region, v_cap, v_verified, r.want_region, r.want_cap), '[ndis_remoteness_regression.sql:137 failure (message had a NULL part)]');
      end if;
    exception when others then
      fails := fails || coalesce(format('[%s: a claim at the %s cap was refused: %s] ', r.label, r.want_region, sqlerrm), '[ndis_remoteness_regression.sql:140 failure (message had a NULL part)]');
    end;
    -- One cent over the region's cap: refused (enforce).
    begin
      insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                      claim_date, status, supports_delivered_from)
      values (v_tenant, r.client, v_item, 1, r.want_cap + 0.01, r.want_cap + 0.01, v_on, 'draft', v_on);
      fails := fails || coalesce(format('[%s: a claim above the %s cap was accepted] ', r.label, r.want_region), '[ndis_remoteness_regression.sql:147 failure (message had a NULL part)]');
    exception when others then null;
    end;
  end loop;

  -- C6: a claim made at a remote region from the participant's address is audited, so it can be
  -- lined up with the address history it came from.
  select count(*) into n from public.audit_logs a join public.ndis_claims c on c.id = a.entity_id
   where c.client_id = v_alice and a.action = 'claim_pricing_region_set'
     and a.new_data ->> 'region' = 'remote' and a.new_data ->> 'location_source' = 'participant';
  if n < 1 then
    fails := fails || coalesce('[C6 a remote claim priced from the participant''s address was not audited] ', '[ndis_remoteness_regression.sql:158 failure (message had a NULL part)]');
  end if;

  -- C5: a metro participant's claim at the REMOTE price is refused (the old national default had
  -- the opposite failure; this one proves the region is not simply "the highest").
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_sydney, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on);
    fails := fails || coalesce('[C5 a metro claim was accepted at the remote price] ', '[ndis_remoteness_regression.sql:167 failure (message had a NULL part)]');
  exception when others then null;
  end;

  -- ---- T1-T3: telehealth is priced where the provider is ---------------------------------------
  -- T1: a very remote participant (Halls Creek) seen by telehealth from Sydney: national.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, claim_type)
    values (v_tenant, v_halls, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, 'THLT')
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or v_detail ->> 'location_kind' is distinct from 'provider_location'
       or v_detail ->> 'postcode' is distinct from '2000' then
      fails := fails || coalesce(format('[T1 telehealth (THLT) to a very remote participant was not priced at the provider''s site: %s %s] ', v_region, v_detail), '[ndis_remoteness_regression.sql:180 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[T1 telehealth claim at the national price refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:183 failure (message had a NULL part)]');
  end;
  -- T2: the same through delivery_mode, and the very remote price is refused.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, delivery_mode)
    values (v_tenant, v_halls, v_item, 1, v_vrem, v_vrem, v_on, 'draft', v_on, 'telehealth');
    fails := fails || coalesce('[T2 a telehealth claim from a Sydney provider was accepted at the very remote price] ', '[ndis_remoteness_regression.sql:190 failure (message had a NULL part)]');
  exception when others then null;
  end;
  -- T3: the participant agreed to the very remote price (PAPL: they may) -> recorded override.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, delivery_mode,
                                    pricing_region_override, pricing_region_reason)
    values (v_tenant, v_halls, v_item, 1, v_vrem, v_vrem, v_on, 'draft', v_on, 'telehealth',
            'very_remote', 'Participant agreed to very remote prices for telehealth')
    returning id, pricing_region, pricing_region_detail into v_id, v_region, v_detail;
    if v_region is distinct from 'very_remote' or v_detail ->> 'derived_region' is distinct from 'national'
       or not coalesce((v_detail ->> 'override')::boolean, false) then
      fails := fails || coalesce(format('[T3 the recorded override did not set the region: %s %s] ', v_region, v_detail), '[ndis_remoteness_regression.sql:203 failure (message had a NULL part)]');
    end if;
    select count(*) into n from public.audit_logs
     where entity_id = v_id and action = 'claim_pricing_region_set' and new_data ->> 'override' = 'very_remote';
    if n <> 1 then
      fails := fails || coalesce(format('[T3b the override was not audited (rows: %s)] ', n), '[ndis_remoteness_regression.sql:208 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[T3 telehealth claim with a recorded very remote override refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:211 failure (message had a NULL part)]');
  end;

  -- O1: an override needs a reason.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, pricing_region_override)
    values (v_tenant, v_sydney, v_item, 1, v_vrem, v_vrem, v_on, 'draft', v_on, 'very_remote');
    fails := fails || coalesce('[O1 an override with no reason was accepted] ', '[ndis_remoteness_regression.sql:219 failure (message had a NULL part)]');
  exception
    when check_violation then null;
    when others then
      fails := fails || coalesce(format('[O1 an override with no reason failed for the wrong reason: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:223 failure (message had a NULL part)]');
  end;

  -- ---- S1: the service address on the claim beats the participant's home -----------------------
  -- S1a: typed, it prices a Sydney participant's support as very remote, so it needs a reason.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, service_postcode, service_locality)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, '6770', 'Halls Creek');
    fails := fails || coalesce('[S1a a typed service address raised the region with no reason] ', '[ndis_remoteness_regression.sql:232 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%Say why in the reason%' then
      fails := fails || coalesce(format('[S1a refused for the wrong reason: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:235 failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, service_postcode, service_locality,
                                    pricing_region_reason)
    values (v_tenant, v_sydney, v_item, 1, v_vrem, v_vrem, v_on, 'draft', v_on, '6770', 'Halls Creek',
            'Respite week delivered at the Halls Creek house')
    returning id, pricing_region into v_id, v_region;
    if v_region is distinct from 'very_remote' then
      fails := fails || coalesce(format('[S1 a support delivered in Halls Creek to a Sydney participant: %s] ', v_region), '[ndis_remoteness_regression.sql:246 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[S1 claim at the very remote price for a Halls Creek service address refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:249 failure (message had a NULL part)]');
  end;
  select count(*) into n from public.audit_logs
   where entity_id = v_id and action = 'claim_pricing_region_set' and new_data ->> 'location_source' = 'claim';
  if n <> 1 then
    fails := fails || coalesce(format('[S1b a typed service address was not audited (rows: %s)] ', n), '[ndis_remoteness_regression.sql:254 failure (message had a NULL part)]');
  end if;
  -- S1c: a typed address that is NOT higher than home needs no reason (Halls Creek participant, Alice Springs day program).
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, service_postcode, service_locality)
    values (v_tenant, v_halls, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, '0870', 'Alice Springs')
    returning pricing_region into v_region;
    if v_region is distinct from 'remote' then
      fails := fails || coalesce(format('[S1c Alice Springs service address for a Halls Creek participant: %s] ', v_region), '[ndis_remoteness_regression.sql:263 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[S1c a lower typed address was refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:266 failure (message had a NULL part)]');
  end;

  -- ---- A1-A2: what the place cannot settle is the lowest, and flagged ---------------------------
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_ambig, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on)
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or not coalesce((v_detail ->> 'ambiguous')::boolean, false) then
      fails := fails || coalesce(format('[A1 postcode 0822 without a suburb should be national and ambiguous: %s %s] ', v_region, v_detail), '[ndis_remoteness_regression.sql:276 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[A1 national claim for postcode 0822 refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:279 failure (message had a NULL part)]');
  end;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_none, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on)
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or v_detail ->> 'lookup_basis' is distinct from 'no_postcode' then
      fails := fails || coalesce(format('[A2 a participant with no address: %s %s] ', v_region, v_detail), '[ndis_remoteness_regression.sql:287 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[A2 national claim with no address refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:290 failure (message had a NULL part)]');
  end;

  -- ---- W1-W3: the stamps cannot be written around, and a move does not reprice ------------------
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on)
    returning id into v_id;
    update public.ndis_claims set pricing_region = 'very_remote', price_cap_at_claim = v_vrem where id = v_id;
    select pricing_region, price_cap_at_claim into v_region, v_cap from public.ndis_claims where id = v_id;
    if v_region is distinct from 'national' or v_cap is distinct from v_nat then
      fails := fails || coalesce(format('[W1 a direct write to pricing_region/price_cap_at_claim stuck: %s %s] ', v_region, v_cap), '[ndis_remoteness_regression.sql:302 failure (message had a NULL part)]');
    end if;
    update public.ndis_claims set pricing_region_detail = jsonb_build_object('region', 'very_remote') where id = v_id;
    select pricing_region_detail ->> 'postcode' into v_region from public.ndis_claims where id = v_id;
    if v_region is distinct from '2000' then
      fails := fails || coalesce(format('[W2 a direct write to pricing_region_detail stuck: %s] ', v_region), '[ndis_remoteness_regression.sql:307 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[W1 metro claim and its edits refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:310 failure (message had a NULL part)]');
  end;

  -- W3: the Broken Hill participant moves to Sydney after the support; editing the claim later keeps
  -- the remote region it was delivered in.
  begin
    select id into v_id from public.ndis_claims where client_id = v_broken and unit_price = v_rem;
    update public.clients set city = 'Sydney', zip_code = '2000' where id = v_broken;
    update public.ndis_claims set unit_price = v_rem - 1, total = v_rem - 1 where id = v_id;
    select pricing_region into v_region from public.ndis_claims where id = v_id;
    if v_region is distinct from 'remote' then
      fails := fails || coalesce(format('[W3 a participant''s later move repriced an earlier support: %s] ', v_region), '[ndis_remoteness_regression.sql:321 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[W3 editing an earlier Broken Hill claim refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:324 failure (message had a NULL part)]');
  end;

  -- ---- K1-K2: telehealth with no shift is never priced at the participant's branch ---------------
  -- A second site (Alice Springs) is the Halls Creek participant's servicing branch. With two sites
  -- and no worker or shift, there is no deliverer location: national and flagged, not "remote".
  insert into public.locations (tenant_id, name, suburb, state, postcode, is_active)
  values (v_tenant, 'Alice office', 'Alice Springs', 'NT', '0870', true) returning id into v_site2;
  update public.clients set location_id = v_site2 where id = v_halls;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, claim_type)
    values (v_tenant, v_halls, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, 'THLT')
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or v_detail ->> 'location_source' = 'participant_site'
       or v_detail ->> 'lookup_basis' is distinct from 'no_postcode' then
      fails := fails || coalesce(format('[K1 telehealth fell back to the participant''s branch: %s %s] ', v_region, v_detail), '[ndis_remoteness_regression.sql:340 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[K1 telehealth claim at the national price refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:343 failure (message had a NULL part)]');
  end;
  -- K2: the worker's location typed on a telehealth claim is used (lower than home: no reason needed).
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, delivery_mode, service_postcode, service_locality)
    values (v_tenant, v_halls, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, 'telehealth', '0870', 'Alice Springs')
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'remote' or v_detail ->> 'location_kind' is distinct from 'provider_location' then
      fails := fails || coalesce(format('[K2 typed worker location for telehealth: %s %s] ', v_region, v_detail), '[ndis_remoteness_regression.sql:352 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[K2 telehealth with a typed worker location refused: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:355 failure (message had a NULL part)]');
  end;

  -- ---- X1-X4: once exported or submitted the region is fixed; changes are audited ---------------
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on)
    returning id into v_id2;
    -- X1: a draft's region change (a typed service address, with a reason) is audited with before/after.
    update public.ndis_claims set service_postcode = '2880', service_locality = 'Broken Hill',
                                  pricing_region_reason = 'Delivered at the Broken Hill respite house'
     where id = v_id2;
    select count(*) into n from public.audit_logs
     where entity_id = v_id2 and action = 'claim_pricing_region_set'
       and old_data ->> 'region' = 'national' and new_data ->> 'region' = 'remote';
    if n <> 1 then
      fails := fails || coalesce(format('[X1 a draft''s region change was not audited with before/after (rows: %s)] ', n), '[ndis_remoteness_regression.sql:372 failure (message had a NULL part)]');
    end if;
    -- X2: exported (payment pending): the region can no longer change.
    update public.ndis_claims set payment_status = 'pending' where id = v_id2;
    begin
      update public.ndis_claims set service_postcode = '6770', service_locality = 'Halls Creek',
                                    pricing_region_reason = 'Moved to the Halls Creek house'
       where id = v_id2;
      fails := fails || coalesce('[X2 an exported claim''s region was changed] ', '[ndis_remoteness_regression.sql:380 failure (message had a NULL part)]');
    exception when others then
      if sqlerrm not like '%cannot change%' then
        fails := fails || coalesce(format('[X2 refused for the wrong reason: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:383 failure (message had a NULL part)]');
      end if;
    end;
    -- X2b: clearing payment_status does not lift the lock.
    update public.ndis_claims set payment_status = null where id = v_id2;
    update public.ndis_claims set unit_price = v_nat, total = v_nat where id = v_id2; -- an ordinary edit in between
    begin
      update public.ndis_claims set service_postcode = '6770', service_locality = 'Halls Creek',
                                    pricing_region_reason = 'Moved to the Halls Creek house'
       where id = v_id2;
      fails := fails || coalesce('[X2b the lock was lifted by clearing payment_status] ', '[ndis_remoteness_regression.sql:393 failure (message had a NULL part)]');
    exception when others then
      if sqlerrm not like '%cannot change%' then
        fails := fails || coalesce(format('[X2b refused for the wrong reason: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:396 failure (message had a NULL part)]');
      end if;
    end;
    -- X3: submitting (a status-only update) stamps the lock; an override then cannot move the region.
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on)
    returning id into v_id2;
    update public.ndis_claims set status = 'submitted' where id = v_id2;
    if not exists (select 1 from public.ndis_claims where id = v_id2 and pricing_region_detail ? 'locked_at') then
      fails := fails || coalesce('[X3a submitting did not stamp the region lock] ', '[ndis_remoteness_regression.sql:406 failure (message had a NULL part)]');
    end if;
    update public.ndis_claims set status = 'draft' where id = v_id2;
    begin
      update public.ndis_claims set pricing_region_override = 'very_remote',
                                    pricing_region_reason = 'Participant agreed to very remote prices'
       where id = v_id2;
      fails := fails || coalesce('[X3 a submitted claim''s region was overridden] ', '[ndis_remoteness_regression.sql:413 failure (message had a NULL part)]');
    exception when others then
      if sqlerrm not like '%cannot change%' then
        fails := fails || coalesce(format('[X3 refused for the wrong reason: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:416 failure (message had a NULL part)]');
      end if;
    end;
  exception when others then
    fails := fails || coalesce(format('[X1-X3 setup failed: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:420 failure (message had a NULL part)]');
  end;
  -- X4: removing an override is audited.
  begin
    select id into v_id from public.ndis_claims
     where tenant_id = v_tenant and pricing_region_override = 'very_remote' limit 1;
    update public.ndis_claims set pricing_region_override = null, pricing_region_reason = null,
                                  unit_price = v_nat, total = v_nat
     where id = v_id;
    select count(*) into n from public.audit_logs
     where entity_id = v_id and action = 'claim_pricing_region_set'
       and old_data ->> 'override' = 'very_remote' and new_data ->> 'override' is null;
    if n <> 1 then
      fails := fails || coalesce(format('[X4 removing an override was not audited (rows: %s)] ', n), '[ndis_remoteness_regression.sql:433 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[X4 removing an override failed: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:436 failure (message had a NULL part)]');
  end;

  -- X5: an Alice Springs participant's claim typed at Alice Springs (same as home, no reason); the
  -- participant then moves to Sydney. Exporting the claim must still work.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, service_postcode, service_locality)
    values (v_tenant, v_alice, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, '0870', 'Alice Springs')
    returning id into v_id2;
    update public.clients set city = 'Sydney', zip_code = '2000' where id = v_alice;
    update public.ndis_claims set claim_type = null, supports_delivered_from = v_on, payment_status = 'pending',
                                  claim_reference = 'RM-X5'
     where id = v_id2;
    if not exists (select 1 from public.ndis_claims where id = v_id2 and claim_reference = 'RM-X5' and pricing_region = 'remote') then
      fails := fails || coalesce('[X5 the export update did not land] ', '[ndis_remoteness_regression.sql:451 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[X5 a participant''s move made a correctly priced claim unwritable: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:454 failure (message had a NULL part)]');
  end;
  update public.clients set city = 'Alice Springs', zip_code = '0870' where id = v_alice;

  -- ---- P1: the claims screen's preview runs as the user and agrees with the trigger -------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    v_detail := public.ndis_claim_pricing_preview(v_alice, v_on);
    if v_detail ->> 'region' is distinct from 'remote' then
      fails := fails || coalesce(format('[P1 preview for a remote participant: %s] ', v_detail), '[ndis_remoteness_regression.sql:464 failure (message had a NULL part)]');
    end if;
    v_detail := public.ndis_claim_pricing_preview(v_halls, v_on, 'THLT', null, '2000', 'Sydney');
    if v_detail ->> 'region' is distinct from 'national' or v_detail ->> 'home_region' is distinct from 'very_remote' then
      fails := fails || coalesce(format('[P1b preview for telehealth from Sydney: %s] ', v_detail), '[ndis_remoteness_regression.sql:468 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[P1 preview failed for a staff user: %s] ', sqlerrm), '[ndis_remoteness_regression.sql:471 failure (message had a NULL part)]');
  end;
  -- P1c: a staff user cannot write a look-alike region audit row.
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_tenant, v_admin, 'claim_pricing_region_set', 'ndis_claims', v_id, '{"region": "very_remote"}');
    fails := fails || coalesce('[P1c a user inserted a claim_pricing_region_set audit row] ', '[ndis_remoteness_regression.sql:477 failure (message had a NULL part)]');
  exception when others then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);

  -- P2: the reference tables are not readable directly (only through the lookups).
  perform set_config('role', 'authenticated', true);
  begin
    perform 1 from ndis.mmm_postcodes limit 1;
    fails := fails || coalesce('[P2 authenticated can read ndis.mmm_postcodes directly] ', '[ndis_remoteness_regression.sql:488 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  perform set_config('role', 'postgres', true);
  reset role;

  if fails is distinct from '' then
    raise exception 'NDIS REMOTENESS REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'ndis remoteness regression: all checks passed';
end $$;

rollback;
