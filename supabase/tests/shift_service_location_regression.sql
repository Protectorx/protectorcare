-- Shift service location (20261223232400_shift_service_location.sql).
--
-- A claim made from a shift must be priced (national / remote / very remote) where the shift says
-- the support happened, not always at the participant's home. A service location that prices a
-- shift above the participant's address needs a reason. Telehealth keeps the provider's location.
-- Each check below fails if the shift's location stops being used, is used where it must not be
-- (another participant's or organisation's shift, telehealth), or a higher cap can be had without a
-- reason.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_tenant uuid; v_other uuid; v_admin uuid; v_other_admin uuid;
  v_item text; v_nat numeric; v_rem numeric; v_vrem numeric;
  v_sydney uuid; v_alice uuid; v_none uuid; v_other_client uuid; v_site uuid;
  v_sh_remote uuid; v_sh_home uuid; v_sh_lower uuid; v_sh_metro uuid; v_sh_other uuid; v_sh_auth uuid;
  v_worker uuid; v_emp uuid; v_sh_worker uuid; v_sh_signed uuid; v_sh_alice uuid; v_sh_park uuid; v_status text;
  v_id uuid; v_region text; v_detail jsonb; v_cap numeric; v_verified boolean; v_txt text;
  v_on date := current_date - 3;
  v_hour int := 0;
  r record; n int; fails text := '';
begin
  select item_number, price_national, price_remote, price_very_remote into v_item, v_nat, v_rem, v_vrem
    from ndis.papl_catalogue
   where price_national > 0 and price_remote > price_national and price_very_remote > price_remote
     and effective_from <= v_on and (effective_to is null or effective_to >= v_on)
     and not exists (select 1 from ndis.papl_unregistered_amounts u where u.item_number = papl_catalogue.item_number)
   order by price_national desc limit 1;
  if v_item is null then
    raise exception 'SHIFT SERVICE LOCATION: no current catalogue item has distinct national/remote/very remote caps';
  end if;

  -- ---- fixtures --------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('Shift Location Co', 'sl-'||substr(md5(random()::text),1,8), 'starter') returning id into v_tenant;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_tenant, 'ndis', 'registered', now());
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (v_tenant, 'enforce')
  on conflict (tenant_id) do update set price_cap_mode = 'enforce';
  insert into public.tenants (name, slug, plan)
  values ('Other Shift Co', 'sl2-'||substr(md5(random()::text),1,8), 'starter') returning id into v_other;
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (v_other, 'enforce')
  on conflict (tenant_id) do update set price_cap_mode = 'enforce';

  v_admin := gen_random_uuid();
  v_other_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_admin,'sl-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x',gen_salt('bf')),now(),'{}'::jsonb,'{}'::jsonb,'authenticated','authenticated'),
         (v_other_admin,'sl2-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x',gen_salt('bf')),now(),'{}'::jsonb,'{}'::jsonb,'authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_admin,v_tenant,'SL Admin'), (v_other_admin,v_other,'SL Other')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_admin,'company_admin'), (v_other_admin,'company_admin')
    on conflict do nothing;

  -- The provider's only site is in Sydney: telehealth is priced there.
  insert into public.locations (tenant_id, name, suburb, state, postcode, is_active)
  values (v_tenant, 'Head office', 'Sydney', 'NSW', '2000', true) returning id into v_site;

  insert into public.clients (tenant_id,name,segment,status,city,state,zip_code)
  values (v_tenant,'SL Sydney','ndis','active','Sydney','NSW','2000') returning id into v_sydney;
  insert into public.clients (tenant_id,name,segment,status,city,state,zip_code)
  values (v_tenant,'SL Alice','ndis','active','Alice Springs','NT','0870') returning id into v_alice;
  insert into public.clients (tenant_id,name,segment,status)
  values (v_tenant,'SL no address','ndis','active') returning id into v_none;
  insert into public.clients (tenant_id,name,segment,status,city,state,zip_code)
  values (v_other,'SL other org','ndis','active','Sydney','NSW','2000') returning id into v_other_client;

  -- ---- S: the shift check ----------------------------------------------------------------------
  -- S1: a postcode that is not four digits is refused.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment, service_postcode)
    values (v_tenant, v_sydney, v_on, '06:00', '06:30', 'scheduled', 'ndis', '87A');
    fails := fails || coalesce('[S1 a shift with service postcode 87A was accepted] ', '[shift_service_location_regression.sql:77 failure (message had a NULL part)]');
  exception when check_violation then null;
    when others then
      fails := fails || coalesce(format('[S1 a bad postcode failed for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:80 failure (message had a NULL part)]');
  end;

  -- S2: blanks are stored as no location; a suburb or reason without a postcode is dropped.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_tenant, v_sydney, v_on, '07:00', '07:30', 'scheduled', 'ndis', '  ', 'Alice Springs', 'a reason that is long')
    returning id into v_sh_home;
    select count(*) into n from public.client_shifts
     where id = v_sh_home and service_postcode is null and service_locality is null and service_location_reason is null;
    if n <> 1 then
      fails := fails || coalesce('[S2 a blank postcode did not clear the suburb and reason] ', '[shift_service_location_regression.sql:92 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[S2 a shift with a blank service postcode was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:95 failure (message had a NULL part)]');
  end;

  -- S3: a Sydney participant's shift in Alice Springs (remote) with no reason is refused ...
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_sydney, v_on, '08:00', '08:30', 'scheduled', 'ndis', '0870', 'Alice Springs');
    fails := fails || coalesce('[S3 a remote service location above the participant''s address was accepted without a reason] ', '[shift_service_location_regression.sql:103 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S3 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:106 failure (message had a NULL part)]');
  end;
  -- S4: ... and so is a reason shorter than 10 characters ...
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_tenant, v_sydney, v_on, '08:00', '08:30', 'scheduled', 'ndis', '0870', 'Alice Springs', '  123456789  ');
    fails := fails || coalesce('[S4 a 9-character reason was accepted] ', '[shift_service_location_regression.sql:113 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S4 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:116 failure (message had a NULL part)]');
  end;
  -- S5: ... but accepted with one.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_tenant, v_sydney, v_on, '09:00', '09:30', 'scheduled', 'ndis', '0870', 'Alice Springs',
            'Respite week at the Alice Springs camp')
    returning id into v_sh_remote;
  exception when others then
    fails := fails || coalesce(format('[S5 a remote service location with a reason was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:126 failure (message had a NULL part)]');
  end;
  -- S6: lower than home (an Alice Springs participant seen in Sydney) needs no reason.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_alice, v_on, '10:00', '10:30', 'scheduled', 'ndis', '2000', 'Sydney')
    returning id into v_sh_lower;
  exception when others then
    fails := fails || coalesce(format('[S6 a service location below the participant''s address was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:135 failure (message had a NULL part)]');
  end;
  -- S7: the same region as home (another Sydney suburb) needs no reason.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_sydney, v_on, '11:00', '11:30', 'scheduled', 'ndis', '2010', 'Surry Hills')
    returning id into v_sh_metro;
  exception when others then
    fails := fails || coalesce(format('[S7 a service location in the participant''s own region was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:144 failure (message had a NULL part)]');
  end;
  -- S8: a participant with no address on record counts as national: a remote location needs a reason.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_none, v_on, '12:00', '12:30', 'scheduled', 'ndis', '0870', 'Alice Springs');
    fails := fails || coalesce('[S8 a remote location for a participant with no address was accepted without a reason] ', '[shift_service_location_regression.sql:151 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S8 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:154 failure (message had a NULL part)]');
  end;
  -- S9: taking the reason off the remote shift later is refused; editing its notes is not.
  begin
    update public.client_shifts set service_location_reason = null where id = v_sh_remote;
    fails := fails || coalesce('[S9 the reason was removed from a remote shift] ', '[shift_service_location_regression.sql:159 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S9 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:162 failure (message had a NULL part)]');
  end;
  begin
    update public.client_shifts set notes = 'bring the camp forms' where id = v_sh_remote;
  exception when others then
    fails := fails || coalesce(format('[S9b editing the notes of a remote shift was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:167 failure (message had a NULL part)]');
  end;
  -- S10: moving a Sydney shift to a remote place by update needs a reason too.
  begin
    update public.client_shifts set service_postcode = '6770', service_locality = 'Halls Creek' where id = v_sh_metro;
    fails := fails || coalesce('[S10 an update moved a shift to a very remote place without a reason] ', '[shift_service_location_regression.sql:172 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S10 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:175 failure (message had a NULL part)]');
  end;

  -- S11: a participant the check cannot see (here: a shift filed under another organisation) counts
  -- as national, so a remote place still needs a reason. Never a higher cap by default.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_other, v_alice, v_on, '16:00', '16:30', 'scheduled', 'ndis', '0870', 'Alice Springs');
    fails := fails || coalesce('[S11 a remote location for a participant the check could not see was accepted without a reason] ', '[shift_service_location_regression.sql:184 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S11 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:187 failure (message had a NULL part)]');
  end;

  -- S12: changing the participant on a shift looks again: an Alice Springs participant's camp shift
  -- in Alice Springs needs no reason, but moved to the Sydney participant it does.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_alice, v_on, '18:00', '18:30', 'scheduled', 'ndis', '0870', 'Alice Springs')
    returning id into v_sh_alice;
  exception when others then
    fails := fails || coalesce(format('[S12 an Alice Springs shift for an Alice Springs participant was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:198 failure (message had a NULL part)]');
  end;
  begin
    update public.client_shifts set client_id = v_sydney where id = v_sh_alice;
    fails := fails || coalesce('[S12 moving a remote shift to a Sydney participant needed no reason] ', '[shift_service_location_regression.sql:202 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S12 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:205 failure (message had a NULL part)]');
  end;
  -- S13: changing the date looks again: Parkeston (6434) became an NDIA isolated town (remote) on
  -- 1 Jul 2026. A 30 Jun 2026 shift there needs no reason; moved to 1 Jul 2026 it does.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_sydney, date '2026-06-30', '09:00', '09:30', 'scheduled', 'ndis', '6434', 'Parkeston')
    returning id into v_sh_park;
  exception when others then
    fails := fails || coalesce(format('[S13 a 30 Jun 2026 Parkeston shift was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:215 failure (message had a NULL part)]');
  end;
  begin
    update public.client_shifts set shift_date = date '2026-07-01' where id = v_sh_park;
    fails := fails || coalesce('[S13 moving a Parkeston shift to 1 Jul 2026 (remote) needed no reason] ', '[shift_service_location_regression.sql:219 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S13 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:222 failure (message had a NULL part)]');
  end;

  -- ---- C: claims made from shifts --------------------------------------------------------------
  -- C1: a claim from the remote shift is priced remote, from the shift, at the remote cap.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, v_sh_remote)
    returning id, pricing_region, pricing_region_detail, price_cap_at_claim, price_cap_verified
      into v_id, v_region, v_detail, v_cap, v_verified;
    if v_region is distinct from 'remote' or v_detail ->> 'location_source' is distinct from 'shift'
       or v_detail ->> 'postcode' is distinct from '0870' or v_detail ->> 'locality' is distinct from 'Alice Springs'
       or v_cap is distinct from v_rem or not coalesce(v_verified, false) then
      fails := fails || coalesce(format('[C1 claim from a remote shift: region %s cap %s verified %s detail %s] ',
        v_region, v_cap, v_verified, v_detail), '[shift_service_location_regression.sql:237 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C1 a claim at the remote cap from a remote shift was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:240 failure (message had a NULL part)]');
  end;
  -- C2: one cent over the remote cap is refused (enforce).
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_rem + 0.01, v_rem + 0.01, v_on, 'draft', v_on, v_sh_remote);
    fails := fails || coalesce('[C2 a claim above the remote cap from a remote shift was accepted] ', '[shift_service_location_regression.sql:247 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C2 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:250 failure (message had a NULL part)]');
    end if;
  end;
  -- C3: the claim and its reason are audited, so a reviewer can see why it was priced there.
  select count(*) into n from public.audit_logs a
   where a.entity_id = v_id and a.action = 'claim_pricing_region_set'
     and a.new_data ->> 'location_source' = 'shift' and a.new_data ->> 'region' = 'remote'
     and a.new_data ->> 'location_reason' = 'Respite week at the Alice Springs camp';
  if n <> 1 then
    fails := fails || coalesce(format('[C3 the claim priced at a shift location was not audited with its reason (%s rows)] ', n), '[shift_service_location_regression.sql:259 failure (message had a NULL part)]');
  end if;
  -- C4: a shift with no service location keeps pricing at the participant's address.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, v_sh_home)
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or v_detail ->> 'location_source' is distinct from 'participant' then
      fails := fails || coalesce(format('[C4 a shift with no service location: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:268 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C4 claim from a shift with no service location refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:271 failure (message had a NULL part)]');
  end;
  -- C5: a location typed on the claim still wins over the shift's.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id, service_postcode, service_locality)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, v_sh_remote, '2000', 'Sydney')
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or v_detail ->> 'location_source' is distinct from 'claim' then
      fails := fails || coalesce(format('[C5 a location typed on the claim did not win: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:280 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C5 claim with a typed location refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:283 failure (message had a NULL part)]');
  end;
  -- C6: telehealth from the remote shift is priced at the provider (Sydney site), not at the
  -- shift's service location: a remote-cap telehealth claim is refused.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id, delivery_mode)
    values (v_tenant, v_sydney, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, v_sh_remote, 'telehealth');
    fails := fails || coalesce('[C6 telehealth from a remote shift was capped at the shift''s service location] ', '[shift_service_location_regression.sql:291 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C6 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:294 failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id, delivery_mode)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, v_sh_remote, 'telehealth')
    returning pricing_region_detail into v_detail;
    if v_detail ->> 'location_source' = 'shift' or v_detail ->> 'location_kind' is distinct from 'provider_location' then
      fails := fails || coalesce(format('[C6b telehealth used the shift''s service location: %s] ', v_detail), '[shift_service_location_regression.sql:303 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C6b telehealth at the national price refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:306 failure (message had a NULL part)]');
  end;
  -- C7: another participant's shift is not used (the Sydney shift id on an Alice claim, and the
  -- remote Sydney shift on a claim for the participant with no address).
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_none, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, v_sh_remote);
    fails := fails || coalesce('[C7 another participant''s remote shift priced this claim remote] ', '[shift_service_location_regression.sql:314 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C7 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:317 failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_alice, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, v_sh_metro)
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'remote' or v_detail ->> 'location_source' is distinct from 'participant' then
      fails := fails || coalesce(format('[C7b another participant''s shift was used: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:326 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C7b claim with another participant''s shift refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:329 failure (message had a NULL part)]');
  end;
  -- C8: another organisation's shift is not used either.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_other, v_other_client, v_on, '13:00', '13:30', 'scheduled', 'ndis', '0870', 'Alice Springs',
            'Other organisation camp week')
    returning id into v_sh_other;
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, v_sh_other);
    fails := fails || coalesce('[C8 another organisation''s remote shift priced this claim remote] ', '[shift_service_location_regression.sql:341 failure (message had a NULL part)]');
  exception when others then
    if v_sh_other is null then
      fails := fails || coalesce(format('[C8 the other organisation''s shift could not be made: %s] ', sqlerrm), '[shift_service_location_regression.sql:344 failure (message had a NULL part)]');
    end if;
  end;
  -- C8b: nor a shift filed under another organisation for this same participant.
  v_sh_other := null;
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_other, v_sydney, v_on, '17:00', '17:30', 'scheduled', 'ndis', '0870', 'Alice Springs',
            'Filed under the other organisation')
    returning id into v_sh_other;
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, v_sh_other);
    fails := fails || coalesce('[C8b another organisation''s shift for this participant priced the claim remote] ', '[shift_service_location_regression.sql:358 failure (message had a NULL part)]');
  exception when others then
    if v_sh_other is null then
      fails := fails || coalesce(format('[C8b the other organisation''s shift could not be made: %s] ', sqlerrm), '[shift_service_location_regression.sql:361 failure (message had a NULL part)]');
    end if;
  end;
  -- C9: a claim priced at a national shift location is audited too (a typed place, like the claim's).
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_alice, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, v_sh_lower)
    returning id, pricing_region, pricing_region_detail into v_id, v_region, v_detail;
    select count(*) into n from public.audit_logs a
     where a.entity_id = v_id and a.action = 'claim_pricing_region_set' and a.new_data ->> 'location_source' = 'shift';
    if v_region is distinct from 'national' or v_detail ->> 'location_source' is distinct from 'shift' or n <> 1 then
      fails := fails || coalesce(format('[C9 a claim at a national shift location: %s %s, %s audit rows] ', v_region, v_detail, n), '[shift_service_location_regression.sql:373 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C9 claim from a national shift location refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:376 failure (message had a NULL part)]');
  end;
  -- C12: the shift is used only for a claim on its own day: a claim for the day before, pointing at
  -- the remote shift, is capped at the participant's (national) address.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_rem, v_rem, v_on - 1, 'draft', v_on - 1, v_sh_remote);
    fails := fails || coalesce('[C12 a claim for another day was priced at the shift''s remote location] ', '[shift_service_location_regression.sql:384 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C12 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:387 failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on - 1, 'draft', v_on - 1, v_sh_remote)
    returning pricing_region_detail into v_detail;
    if v_detail ->> 'location_source' is distinct from 'participant' then
      fails := fails || coalesce(format('[C12b a claim for another day used the shift''s location: %s] ', v_detail), '[shift_service_location_regression.sql:396 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C12b a national claim for another day was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:399 failure (message had a NULL part)]');
  end;
  -- C13: moving a claim priced at the shift to another day looks again (and is then capped national).
  select id into v_id from public.ndis_claims
   where shift_id = v_sh_remote and pricing_region = 'remote' and pricing_region_detail ->> 'location_source' = 'shift'
   limit 1;
  begin
    update public.ndis_claims set supports_delivered_from = v_on - 1, supports_delivered_to = v_on - 1, claim_date = v_on - 1
     where id = v_id;
    fails := fails || coalesce('[C13 a remote-priced claim moved off its shift''s day kept the remote cap] ', '[shift_service_location_regression.sql:408 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C13 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:411 failure (message had a NULL part)]');
    end if;
  end;

  -- C10: editing the shift afterwards does not move a claim already made from it.
  select id into v_id from public.ndis_claims
   where shift_id = v_sh_remote and pricing_region = 'remote' and pricing_region_detail ->> 'location_source' = 'shift'
   limit 1;
  begin
    update public.client_shifts set service_postcode = '2000', service_locality = 'Sydney', service_location_reason = null
     where id = v_sh_remote;
    -- unit_price is one of the columns the claim gate runs on, so the region is worked out again.
    update public.ndis_claims set unit_price = unit_price, notes = 'checked by the coordinator' where id = v_id
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'remote' or v_detail ->> 'postcode' is distinct from '0870' then
      fails := fails || coalesce(format('[C10 a later shift edit repriced a claim made from it: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:426 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C10 editing a claim after its shift moved was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:429 failure (message had a NULL part)]');
  end;
  -- C11: the functions that make claims from shifts still pass the shift's id, which is how the
  -- claim finds the shift's location. bill_completed_shift bills a shift onto a weekly invoice line;
  -- _issue_weekly_invoice / reissue_weekly_invoice turn the lines into claims. Any of them that
  -- inserts claims must carry shift_id, and the two claim makers must still insert them.
  -- (review_subcontractor_claim is left out: its claims point at the subcontractor organisation's
  -- shift, which ndis_pricing_location ignores by design.)
  for r in select * from (values ('bill_completed_shift', false), ('_issue_weekly_invoice', true),
                                 ('reissue_weekly_invoice', true)) v(fn, must_insert)
  loop
    select string_agg(pg_get_functiondef(p.oid), ' ') into v_txt
      from pg_proc p join pg_namespace s on s.oid = p.pronamespace
     where s.nspname = 'public' and p.proname = r.fn;
    if v_txt is null
       or (r.must_insert and v_txt !~* 'insert into public\.ndis_claims')
       or (v_txt ~* 'insert into public\.ndis_claims' and v_txt !~* 'insert into public\.ndis_claims[^;]*shift_id') then
      fails := fails || coalesce(format('[C11 %s no longer writes shift_id on the claims it makes] ', r.fn), '[shift_service_location_regression.sql:446 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- A: a new service location resets the coordinator and PRTCAS sign-offs -----------------
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment)
    values (v_tenant, v_sydney, v_on, '19:00', '19:30', 'scheduled', 'ndis') returning id into v_sh_signed;
    update public.client_shifts
       set authorization_status = 'authorized', coordinator_authorized_at = now(), provider_authorized_at = now()
     where id = v_sh_signed;
    update public.client_shifts set service_postcode = '2010', service_locality = 'Surry Hills' where id = v_sh_signed;
    select authorization_status into v_status from public.client_shifts
     where id = v_sh_signed and coordinator_authorized_at is null and provider_authorized_at is null;
    if v_status is distinct from 'pending' then
      fails := fails || coalesce(format('[A1 changing the service location kept the sign-offs (status %s)] ', v_status), '[shift_service_location_regression.sql:461 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[A1 the sign-off check could not run: %s] ', sqlerrm), '[shift_service_location_regression.sql:464 failure (message had a NULL part)]');
  end;

  -- ---- W: a worker cannot set or change where the support happens -------------------------------
  v_worker := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_worker,'slw-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x',gen_salt('bf')),now(),'{}'::jsonb,'{}'::jsonb,'authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_worker,v_tenant,'SL Worker')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_worker,'employee') on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_tenant, v_worker, 'SL Worker', true)
  returning id into v_emp;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment,
                                    service_postcode, service_locality, service_location_reason)
  values (v_tenant, v_sydney, v_emp, v_on, '20:00', '20:30', 'scheduled', 'ndis', '2010', 'Surry Hills', 'Weekly swim at the pool')
  returning id into v_sh_worker;
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  -- W1: changing it on their own shift is refused, by the guard (not just a missing grant).
  begin
    update public.client_shifts set service_postcode = '6770', service_locality = 'Halls Creek',
                                    service_location_reason = 'Family visit out bush' where id = v_sh_worker;
    get diagnostics n = row_count;
    fails := fails || coalesce(format('[W1 a worker moved their own shift to a very remote place (%s rows)] ', n), '[shift_service_location_regression.sql:488 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like 'workers cannot change where the support happens%' then
      fails := fails || coalesce(format('[W1 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:491 failure (message had a NULL part)]');
    end if;
  end;
  -- W2: nor can they clear it.
  begin
    update public.client_shifts set service_postcode = null where id = v_sh_worker;
    get diagnostics n = row_count;
    fails := fails || coalesce(format('[W2 a worker cleared their shift''s service location (%s rows)] ', n), '[shift_service_location_regression.sql:498 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like 'workers cannot change where the support happens%' then
      fails := fails || coalesce(format('[W2 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:501 failure (message had a NULL part)]');
    end if;
  end;
  -- W3: their other edits still work (the guard is not over-broad).
  begin
    update public.client_shifts set notes = 'bring towels' where id = v_sh_worker;
    get diagnostics n = row_count;
    if n <> 1 then
      fails := fails || coalesce(format('[W3 a worker could not edit their own shift''s notes (%s rows)] ', n), '[shift_service_location_regression.sql:509 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[W3 a worker''s notes edit was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:512 failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- ---- P: the shift form's check, as the signed-in user ----------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    v_detail := public.ndis_shift_location_check(v_sydney, '0870', 'Alice Springs', v_on);
    if v_detail ->> 'region' is distinct from 'remote' or v_detail ->> 'home_region' is distinct from 'national'
       or (v_detail ->> 'reason_required')::boolean is distinct from true then
      fails := fails || coalesce(format('[P1 check for a Sydney participant in Alice Springs: %s] ', v_detail), '[shift_service_location_regression.sql:525 failure (message had a NULL part)]');
    end if;
    v_detail := public.ndis_shift_location_check(v_alice, '2000', 'Sydney', v_on);
    if v_detail ->> 'region' is distinct from 'national' or (v_detail ->> 'reason_required')::boolean is distinct from false then
      fails := fails || coalesce(format('[P2 check for an Alice Springs participant in Sydney: %s] ', v_detail), '[shift_service_location_regression.sql:529 failure (message had a NULL part)]');
    end if;
    v_detail := public.ndis_shift_location_check(v_alice, null, null, v_on);
    if v_detail ->> 'home_region' is distinct from 'remote' or (v_detail ->> 'reason_required')::boolean is distinct from false then
      fails := fails || coalesce(format('[P3 check with no service location: %s] ', v_detail), '[shift_service_location_regression.sql:533 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[P1 the check failed for a staff user: %s] ', sqlerrm), '[shift_service_location_regression.sql:536 failure (message had a NULL part)]');
  end;
  -- P4: a staff user's own shift write goes through the same check (the trigger runs as the writer).
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_sydney, v_on, '14:00', '14:30', 'scheduled', 'ndis', '6770', 'Halls Creek');
    fails := fails || coalesce('[P4 a staff user rostered a very remote service location without a reason] ', '[shift_service_location_regression.sql:543 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[P4 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:546 failure (message had a NULL part)]');
  end;
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_tenant, v_sydney, v_on, '15:00', '15:30', 'scheduled', 'ndis', '6770', 'Halls Creek',
            'Family visit with support worker')
    returning id into v_sh_auth;
    if v_sh_auth is null then
      fails := fails || coalesce('[P4b no shift id returned] ', '[shift_service_location_regression.sql:555 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[P4b a staff user''s very remote shift with a reason was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:558 failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- P5: another organisation's user learns nothing about this participant's address: no home
  -- region, so a remote place needs a reason.
  perform set_config('request.jwt.claims', json_build_object('sub', v_other_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    v_detail := public.ndis_shift_location_check(v_alice, '0870', 'Alice Springs', v_on);
    if v_detail ->> 'home_region' is not null or (v_detail ->> 'reason_required')::boolean is distinct from true then
      fails := fails || coalesce(format('[P5 another organisation saw this participant''s region: %s] ', v_detail), '[shift_service_location_regression.sql:571 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[P5 the check failed for another organisation''s user: %s] ', sqlerrm), '[shift_service_location_regression.sql:574 failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- P6: anon cannot call the check (the grant itself, not an error from inside the function).
  if has_function_privilege('anon', 'public.ndis_shift_location_check(uuid, text, text, date)', 'execute') then
    fails := fails || coalesce('[P6 anon may execute ndis_shift_location_check] ', '[shift_service_location_regression.sql:582 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.tg_client_shifts_service_location()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_client_shifts_service_location()', 'execute') then
    fails := fails || coalesce('[P6b anon or authenticated may execute the shift trigger function] ', '[shift_service_location_regression.sql:586 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'SHIFT SERVICE LOCATION REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'shift service location regression: all checks passed';
end $$;

rollback;
