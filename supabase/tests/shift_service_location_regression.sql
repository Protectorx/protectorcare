-- Shift service location (20261223232400_shift_service_location.sql, keep condition Q36).
--
-- A claim made from a shift must be priced (national / remote / very remote) where the shift says
-- the support happened, not always at the participant's home. A service location that prices a
-- shift above the participant's address needs a reason. Telehealth keeps the provider's location.
-- A claim keeps the place it was priced with — including "no postcode", when the participant has
-- no address — across later same-value date writes and export; only a real date change (a claim
-- priced at the shift's own location) or a recorded override moves it.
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
  v_padmin uuid; v_sh_billed uuid; v_inv uuid; v_lock uuid;
  v_id uuid; v_region text; v_detail jsonb; v_cap numeric; v_verified boolean; v_txt text;
  v_sh_none uuid; v_claim_none uuid; v_sh_k7 uuid; v_claim_k7 uuid; v_claim_k6 uuid; v_result jsonb;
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
    fails := fails || coalesce('[S1 a shift with service postcode 87A was accepted] ', '[shift_service_location_regression.sql:78 failure (message had a NULL part)]');
  exception when check_violation then null;
    when others then
      fails := fails || coalesce(format('[S1 a bad postcode failed for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:81 failure (message had a NULL part)]');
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
      fails := fails || coalesce('[S2 a blank postcode did not clear the suburb and reason] ', '[shift_service_location_regression.sql:93 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[S2 a shift with a blank service postcode was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:96 failure (message had a NULL part)]');
  end;

  -- S3: a Sydney participant's shift in Alice Springs (remote) with no reason is refused ...
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_sydney, v_on, '08:00', '08:30', 'scheduled', 'ndis', '0870', 'Alice Springs');
    fails := fails || coalesce('[S3 a remote service location above the participant''s address was accepted without a reason] ', '[shift_service_location_regression.sql:104 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S3 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:107 failure (message had a NULL part)]');
  end;
  -- S4: ... and so is a reason shorter than 10 characters ...
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_tenant, v_sydney, v_on, '08:00', '08:30', 'scheduled', 'ndis', '0870', 'Alice Springs', '  123456789  ');
    fails := fails || coalesce('[S4 a 9-character reason was accepted] ', '[shift_service_location_regression.sql:114 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S4 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:117 failure (message had a NULL part)]');
  end;
  -- S5: ... but accepted with one.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_tenant, v_sydney, v_on, '09:00', '09:30', 'scheduled', 'ndis', '0870', 'Alice Springs',
            'Respite week at the Alice Springs camp')
    returning id into v_sh_remote;
  exception when others then
    fails := fails || coalesce(format('[S5 a remote service location with a reason was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:127 failure (message had a NULL part)]');
  end;
  -- S6: lower than home (an Alice Springs participant seen in Sydney) needs no reason.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_alice, v_on, '10:00', '10:30', 'scheduled', 'ndis', '2000', 'Sydney')
    returning id into v_sh_lower;
  exception when others then
    fails := fails || coalesce(format('[S6 a service location below the participant''s address was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:136 failure (message had a NULL part)]');
  end;
  -- S7: the same region as home (another Sydney suburb) needs no reason.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_sydney, v_on, '11:00', '11:30', 'scheduled', 'ndis', '2010', 'Surry Hills')
    returning id into v_sh_metro;
  exception when others then
    fails := fails || coalesce(format('[S7 a service location in the participant''s own region was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:145 failure (message had a NULL part)]');
  end;
  -- S8: a participant with no address on record counts as national: a remote location needs a reason.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_none, v_on, '12:00', '12:30', 'scheduled', 'ndis', '0870', 'Alice Springs');
    fails := fails || coalesce('[S8 a remote location for a participant with no address was accepted without a reason] ', '[shift_service_location_regression.sql:152 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S8 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:155 failure (message had a NULL part)]');
  end;
  -- S9: taking the reason off the remote shift later is refused; editing its notes is not.
  begin
    update public.client_shifts set service_location_reason = null where id = v_sh_remote;
    fails := fails || coalesce('[S9 the reason was removed from a remote shift] ', '[shift_service_location_regression.sql:160 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S9 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:163 failure (message had a NULL part)]');
  end;
  begin
    update public.client_shifts set notes = 'bring the camp forms' where id = v_sh_remote;
  exception when others then
    fails := fails || coalesce(format('[S9b editing the notes of a remote shift was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:168 failure (message had a NULL part)]');
  end;
  -- S10: moving a Sydney shift to a remote place by update needs a reason too.
  begin
    update public.client_shifts set service_postcode = '6770', service_locality = 'Halls Creek' where id = v_sh_metro;
    fails := fails || coalesce('[S10 an update moved a shift to a very remote place without a reason] ', '[shift_service_location_regression.sql:173 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S10 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:176 failure (message had a NULL part)]');
  end;

  -- S11: a participant the check cannot see (here: a shift filed under another organisation) counts
  -- as national, so a remote place still needs a reason. Never a higher cap by default.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_other, v_alice, v_on, '16:00', '16:30', 'scheduled', 'ndis', '0870', 'Alice Springs');
    fails := fails || coalesce('[S11 a remote location for a participant the check could not see was accepted without a reason] ', '[shift_service_location_regression.sql:185 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S11 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:188 failure (message had a NULL part)]');
  end;

  -- S12: changing the participant on a shift looks again: an Alice Springs participant's camp shift
  -- in Alice Springs needs no reason, but moved to the Sydney participant it does.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_alice, v_on, '18:00', '18:30', 'scheduled', 'ndis', '0870', 'Alice Springs')
    returning id into v_sh_alice;
  exception when others then
    fails := fails || coalesce(format('[S12 an Alice Springs shift for an Alice Springs participant was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:199 failure (message had a NULL part)]');
  end;
  begin
    update public.client_shifts set client_id = v_sydney where id = v_sh_alice;
    fails := fails || coalesce('[S12 moving a remote shift to a Sydney participant needed no reason] ', '[shift_service_location_regression.sql:203 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S12 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:206 failure (message had a NULL part)]');
  end;
  -- S13: changing the date looks again: Parkeston (6434) became an NDIA isolated town (remote) on
  -- 1 Jul 2026. A 30 Jun 2026 shift there needs no reason; moved to 1 Jul 2026 it does.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_sydney, date '2026-06-30', '09:00', '09:30', 'scheduled', 'ndis', '6434', 'Parkeston')
    returning id into v_sh_park;
  exception when others then
    fails := fails || coalesce(format('[S13 a 30 Jun 2026 Parkeston shift was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:216 failure (message had a NULL part)]');
  end;
  begin
    update public.client_shifts set shift_date = date '2026-07-01' where id = v_sh_park;
    fails := fails || coalesce('[S13 moving a Parkeston shift to 1 Jul 2026 (remote) needed no reason] ', '[shift_service_location_regression.sql:220 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[S13 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:223 failure (message had a NULL part)]');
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
        v_region, v_cap, v_verified, v_detail), '[shift_service_location_regression.sql:238 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C1 a claim at the remote cap from a remote shift was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:241 failure (message had a NULL part)]');
  end;
  -- C2: one cent over the remote cap is refused (enforce).
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_rem + 0.01, v_rem + 0.01, v_on, 'draft', v_on, v_sh_remote);
    fails := fails || coalesce('[C2 a claim above the remote cap from a remote shift was accepted] ', '[shift_service_location_regression.sql:248 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C2 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:251 failure (message had a NULL part)]');
    end if;
  end;
  -- C3: the claim and its reason are audited, so a reviewer can see why it was priced there.
  select count(*) into n from public.audit_logs a
   where a.entity_id = v_id and a.action = 'claim_pricing_region_set'
     and a.new_data ->> 'location_source' = 'shift' and a.new_data ->> 'region' = 'remote'
     and a.new_data ->> 'location_reason' = 'Respite week at the Alice Springs camp';
  if n <> 1 then
    fails := fails || coalesce(format('[C3 the claim priced at a shift location was not audited with its reason (%s rows)] ', n), '[shift_service_location_regression.sql:260 failure (message had a NULL part)]');
  end if;
  -- C4: a shift with no service location keeps pricing at the participant's address.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, v_sh_home)
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or v_detail ->> 'location_source' is distinct from 'participant' then
      fails := fails || coalesce(format('[C4 a shift with no service location: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:269 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C4 claim from a shift with no service location refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:272 failure (message had a NULL part)]');
  end;
  -- C5: a location typed on the claim still wins over the shift's.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id, service_postcode, service_locality)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, v_sh_remote, '2000', 'Sydney')
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or v_detail ->> 'location_source' is distinct from 'claim' then
      fails := fails || coalesce(format('[C5 a location typed on the claim did not win: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:281 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C5 claim with a typed location refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:284 failure (message had a NULL part)]');
  end;
  -- C6: telehealth from the remote shift is priced at the provider (Sydney site), not at the
  -- shift's service location: a remote-cap telehealth claim is refused.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id, delivery_mode)
    values (v_tenant, v_sydney, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, v_sh_remote, 'telehealth');
    fails := fails || coalesce('[C6 telehealth from a remote shift was capped at the shift''s service location] ', '[shift_service_location_regression.sql:292 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C6 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:295 failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id, delivery_mode)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, v_sh_remote, 'telehealth')
    returning pricing_region_detail into v_detail;
    if v_detail ->> 'location_source' = 'shift' or v_detail ->> 'location_kind' is distinct from 'provider_location' then
      fails := fails || coalesce(format('[C6b telehealth used the shift''s service location: %s] ', v_detail), '[shift_service_location_regression.sql:304 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C6b telehealth at the national price refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:307 failure (message had a NULL part)]');
  end;
  -- C7: another participant's shift is not used (the Sydney shift id on an Alice claim, and the
  -- remote Sydney shift on a claim for the participant with no address).
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_none, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, v_sh_remote);
    fails := fails || coalesce('[C7 another participant''s remote shift priced this claim remote] ', '[shift_service_location_regression.sql:315 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C7 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:318 failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_alice, v_item, 1, v_rem, v_rem, v_on, 'draft', v_on, v_sh_metro)
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'remote' or v_detail ->> 'location_source' is distinct from 'participant' then
      fails := fails || coalesce(format('[C7b another participant''s shift was used: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:327 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C7b claim with another participant''s shift refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:330 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[C8 another organisation''s remote shift priced this claim remote] ', '[shift_service_location_regression.sql:342 failure (message had a NULL part)]');
  exception when others then
    if v_sh_other is null then
      fails := fails || coalesce(format('[C8 the other organisation''s shift could not be made: %s] ', sqlerrm), '[shift_service_location_regression.sql:345 failure (message had a NULL part)]');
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
    fails := fails || coalesce('[C8b another organisation''s shift for this participant priced the claim remote] ', '[shift_service_location_regression.sql:359 failure (message had a NULL part)]');
  exception when others then
    if v_sh_other is null then
      fails := fails || coalesce(format('[C8b the other organisation''s shift could not be made: %s] ', sqlerrm), '[shift_service_location_regression.sql:362 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[C9 a claim at a national shift location: %s %s, %s audit rows] ', v_region, v_detail, n), '[shift_service_location_regression.sql:374 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C9 claim from a national shift location refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:377 failure (message had a NULL part)]');
  end;
  -- C12: the shift is used only for a claim on its own day: a claim for the day before, pointing at
  -- the remote shift, is capped at the participant's (national) address.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_rem, v_rem, v_on - 1, 'draft', v_on - 1, v_sh_remote);
    fails := fails || coalesce('[C12 a claim for another day was priced at the shift''s remote location] ', '[shift_service_location_regression.sql:385 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C12 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:388 failure (message had a NULL part)]');
    end if;
  end;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on - 1, 'draft', v_on - 1, v_sh_remote)
    returning pricing_region_detail into v_detail;
    if v_detail ->> 'location_source' is distinct from 'participant' then
      fails := fails || coalesce(format('[C12b a claim for another day used the shift''s location: %s] ', v_detail), '[shift_service_location_regression.sql:397 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C12b a national claim for another day was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:400 failure (message had a NULL part)]');
  end;
  -- C13: moving a claim priced at the shift to another day looks again (and is then capped national).
  select id into v_id from public.ndis_claims
   where shift_id = v_sh_remote and pricing_region = 'remote' and pricing_region_detail ->> 'location_source' = 'shift'
   limit 1;
  begin
    update public.ndis_claims set supports_delivered_from = v_on - 1, supports_delivered_to = v_on - 1, claim_date = v_on - 1
     where id = v_id;
    fails := fails || coalesce('[C13 a remote-priced claim moved off its shift''s day kept the remote cap] ', '[shift_service_location_regression.sql:409 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C13 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:412 failure (message had a NULL part)]');
    end if;
  end;

  -- C14: a claim over several days is not priced at a one-day shift's location, even when the range
  -- covers the shift's day (three days around it here).
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, supports_delivered_to, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_rem, v_rem, v_on - 1, 'draft', v_on - 1, v_on + 1, v_sh_remote);
    fails := fails || coalesce('[C14 a three-day claim was priced at a one-day shift''s remote location] ', '[shift_service_location_regression.sql:422 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[C14 refused for another reason than the price cap: %s] ', sqlerrm), '[shift_service_location_regression.sql:425 failure (message had a NULL part)]');
    end if;
  end;
  -- C15: once a shift-priced claim has gone to the NDIA, moving it off its shift's day is refused by
  -- the region lock (it would reprice it).
  select id into v_lock from public.ndis_claims
   where shift_id = v_sh_remote and pricing_region = 'remote' and pricing_region_detail ->> 'location_source' = 'shift'
   limit 1;
  begin
    update public.ndis_claims set payment_status = 'pending' where id = v_lock;
    update public.ndis_claims set supports_delivered_from = v_on - 1, supports_delivered_to = v_on - 1, claim_date = v_on - 1
     where id = v_lock;
    fails := fails || coalesce('[C15 an exported shift-priced claim was moved to another day and repriced] ', '[shift_service_location_regression.sql:437 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'This claim has been exported or submitted%' then
      fails := fails || coalesce(format('[C15 refused for another reason than the region lock: %s] ', sqlerrm), '[shift_service_location_regression.sql:440 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[C10 a later shift edit repriced a claim made from it: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:455 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[C10 editing a claim after its shift moved was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:458 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[C11 %s no longer writes shift_id on the claims it makes] ', r.fn), '[shift_service_location_regression.sql:475 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- K: a claim keeps the place it was priced with, even "no postcode" (Q36) -----------------
  -- A participant with no address is priced with "no postcode" (national) when the claim is made.
  -- A place added to the shift afterwards must not move the claim: not on a same-value date write,
  -- not on export (mark_ndis_claims_exported rewrites supports_delivered_from/to), and no
  -- 'claim_pricing_region_set' audit row may appear. A recorded override still works, and a claim
  -- priced at the shift's own location is still re-priced (and audited) when its dates really change.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment)
    values (v_tenant, v_none, v_on, '22:00', '22:30', 'scheduled', 'ndis') returning id into v_sh_none;
  exception when others then
    fails := fails || coalesce(format('[K0 the no-place shift could not be made: %s] ', sqlerrm), '[shift_service_location_regression.sql:K0 failure (message had a NULL part)]');
  end;

  -- K1: the claim made from the shift before it had a place: national, no postcode, national cap.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_none, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, v_sh_none)
    returning id, pricing_region, pricing_region_detail, price_cap_at_claim, price_cap_verified
      into v_claim_none, v_region, v_detail, v_cap, v_verified;
    if v_region is distinct from 'national'
       or v_detail ->> 'location_source' is distinct from 'participant'
       or v_detail ->> 'postcode' is not null
       or v_detail ->> 'lookup_basis' is distinct from 'no_postcode'
       or v_cap is distinct from v_nat or not coalesce(v_verified, false) then
      fails := fails || coalesce(format('[K1 a claim for a participant with no address: region %s cap %s verified %s detail %s] ',
        v_region, v_cap, v_verified, v_detail), '[shift_service_location_regression.sql:K1 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[K1 the claim for a participant with no address was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:K1x failure (message had a NULL part)]');
  end;

  -- K2: a place is added to the shift afterwards; a notes write does not move the claim.
  begin
    update public.client_shifts
       set service_postcode = '0870', service_locality = 'Alice Springs',
           service_location_reason = 'Respite stay at the Alice camp'
     where id = v_sh_none;
    update public.ndis_claims set notes = 'QA probe' where id = v_claim_none;
    select pricing_region, pricing_region_detail into v_region, v_detail
      from public.ndis_claims where id = v_claim_none;
    if v_region is distinct from 'national' or v_detail ->> 'postcode' is not null then
      fails := fails || coalesce(format('[K2 a notes write after the shift gained a place moved the claim: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:K2 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[K2 adding a place to the shift or writing the notes was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:K2x failure (message had a NULL part)]');
  end;

  -- K3: writing the same dates again keeps the claim national: the place added to the shift is not
  -- picked up, and no region audit row appears.
  begin
    update public.ndis_claims
       set supports_delivered_from = v_on, supports_delivered_to = v_on
     where id = v_claim_none
    returning pricing_region, pricing_region_detail, price_cap_at_claim, price_cap_verified
      into v_region, v_detail, v_cap, v_verified;
    if v_region is distinct from 'national'
       or v_detail ->> 'location_source' is distinct from 'participant'
       or v_detail ->> 'postcode' is not null
       or v_cap is distinct from v_nat or not coalesce(v_verified, false) then
      fails := fails || coalesce(format('[K3 a same-value date write picked up the shift''s new place: %s %s cap %s verified %s] ',
        v_region, v_detail, v_cap, v_verified), '[shift_service_location_regression.sql:K3 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[K3 the same-value date write was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:K3x failure (message had a NULL part)]');
  end;
  select count(*) into n from public.audit_logs
   where entity_id = v_claim_none and action = 'claim_pricing_region_set';
  if n <> 0 then
    fails := fails || coalesce(format('[K3 a same-value date write wrote %s region audit rows] ', n), '[shift_service_location_regression.sql:K3a failure (message had a NULL part)]');
  end if;

  -- K4: a recorded override still works on a claim priced with "no postcode", and is audited.
  begin
    update public.ndis_claims
       set pricing_region_override = 'remote', pricing_region_reason = 'Funded at the remote rate by the plan'
     where id = v_claim_none
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'remote'
       or coalesce((v_detail ->> 'override')::boolean, false) is distinct from true
       or v_detail ->> 'derived_region' is distinct from 'national' then
      fails := fails || coalesce(format('[K4 an override on a no-postcode claim did not apply: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:K4 failure (message had a NULL part)]');
    end if;
    update public.ndis_claims
       set pricing_region_override = null, pricing_region_reason = null
     where id = v_claim_none
    returning pricing_region into v_region;
    if v_region is distinct from 'national' then
      fails := fails || coalesce(format('[K4 clearing the override did not restore national: %s] ', v_region), '[shift_service_location_regression.sql:K4b failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[K4 the override write on a no-postcode claim was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:K4x failure (message had a NULL part)]');
  end;
  select count(*) into n from public.audit_logs
   where entity_id = v_claim_none and action = 'claim_pricing_region_set';
  if n <> 2 then
    fails := fails || coalesce(format('[K4 the override writes wrote %s region audit rows, wanted 2] ', n), '[shift_service_location_regression.sql:K4c failure (message had a NULL part)]');
  end if;

  -- K5: exporting rewrites the claim's dates (same values here); the claim must stay national.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    select public.mark_ndis_claims_exported(jsonb_build_array(jsonb_build_object(
             'id', v_claim_none, 'claim_reference', 'SL-K5',
             'supports_delivered_from', v_on, 'supports_delivered_to', v_on)))
      into v_result;
    select pricing_region, pricing_region_detail, price_cap_at_claim, payment_status
      into v_region, v_detail, v_cap, v_status
      from public.ndis_claims where id = v_claim_none;
    if jsonb_array_length(coalesce(v_result -> 'refused', '[]'::jsonb)) <> 0
       or v_region is distinct from 'national'
       or v_detail ->> 'postcode' is not null
       or v_cap is distinct from v_nat
       or v_status is distinct from 'pending' then
      fails := fails || coalesce(format('[K5 export moved the claim (refused %s, region %s, cap %s, status %s)] ',
        v_result -> 'refused', v_region, v_cap, v_status), '[shift_service_location_regression.sql:K5 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[K5 marking the claim exported failed: %s] ', sqlerrm), '[shift_service_location_regression.sql:K5x failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  select count(*) into n from public.audit_logs
   where entity_id = v_claim_none and action = 'claim_pricing_region_set';
  if n <> 2 then
    fails := fails || coalesce(format('[K5 export wrote region audit rows (now %s, wanted 2)] ', n), '[shift_service_location_regression.sql:K5a failure (message had a NULL part)]');
  end if;

  -- K6: even a real date change keeps a participant-sourced claim at the place it was priced with
  -- ("no postcode" here): it is not re-priced at an address the participant gains later. (A fresh
  -- draft claim: an exported claim's dates cannot change at all — that is the export lock, not the
  -- pricing keep-path.)
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_none, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on)
    returning id into v_claim_k6;
    update public.clients set zip_code = '0870', city = 'Alice Springs' where id = v_none;
    update public.ndis_claims
       set supports_delivered_from = v_on - 1, supports_delivered_to = v_on - 1
     where id = v_claim_k6
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or v_detail ->> 'postcode' is not null then
      fails := fails || coalesce(format('[K6 a real date change re-priced the kept claim: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:K6 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[K6 the date correction on the kept claim was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:K6x failure (message had a NULL part)]');
  end;

  -- K7: a claim priced at the shift's own location is still re-priced when its dates really change,
  -- and the region change is audited. Priced at v_nat so the re-price to national is not refused
  -- by the cap check.
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_tenant, v_sydney, v_on, '23:00', '23:30', 'scheduled', 'ndis', '0870', 'Alice Springs',
            'Respite week at the Alice Springs camp')
    returning id into v_sh_k7;
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from, shift_id)
    values (v_tenant, v_sydney, v_item, 1, v_nat, v_nat, v_on, 'draft', v_on, v_sh_k7)
    returning id, pricing_region, pricing_region_detail into v_claim_k7, v_region, v_detail;
    if v_region is distinct from 'remote' or v_detail ->> 'location_source' is distinct from 'shift' then
      fails := fails || coalesce(format('[K7 the fixture claim was not priced at the shift: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:K7 failure (message had a NULL part)]');
    end if;
    update public.ndis_claims
       set supports_delivered_from = v_on - 1, supports_delivered_to = v_on - 1, claim_date = v_on - 1
     where id = v_claim_k7
    returning pricing_region, pricing_region_detail into v_region, v_detail;
    if v_region is distinct from 'national' or v_detail ->> 'location_source' is distinct from 'participant' then
      fails := fails || coalesce(format('[K7 a real date change did not re-price the shift-sourced claim: %s %s] ', v_region, v_detail), '[shift_service_location_regression.sql:K7b failure (message had a NULL part)]');
    end if;
    select count(*) into n from public.audit_logs
     where entity_id = v_claim_k7 and action = 'claim_pricing_region_set'
       and old_data ->> 'region' = 'remote' and new_data ->> 'region' = 'national';
    if n <> 1 then
      fails := fails || coalesce(format('[K7 the re-price wrote %s remote -> national audit rows, wanted 1] ', n), '[shift_service_location_regression.sql:K7c failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[K7 the shift-sourced re-price check failed: %s] ', sqlerrm), '[shift_service_location_regression.sql:K7x failure (message had a NULL part)]');
  end;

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
      fails := fails || coalesce(format('[A1 changing the service location kept the sign-offs (status %s)] ', v_status), '[shift_service_location_regression.sql:490 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[A1 the sign-off check could not run: %s] ', sqlerrm), '[shift_service_location_regression.sql:493 failure (message had a NULL part)]');
  end;

  -- A1b: a suburb-only change resets them too; A1c: a reason-only change does not.
  begin
    update public.client_shifts
       set authorization_status = 'authorized', coordinator_authorized_at = now(), provider_authorized_at = now()
     where id = v_sh_signed;
    update public.client_shifts set service_location_reason = 'Weekly swim at the Surry Hills pool' where id = v_sh_signed;
    select authorization_status into v_status from public.client_shifts where id = v_sh_signed;
    if v_status is distinct from 'authorized' then
      fails := fails || coalesce(format('[A1c a reason-only change reset the sign-offs (status %s)] ', v_status), '[shift_service_location_regression.sql:504 failure (message had a NULL part)]');
    end if;
    update public.client_shifts set service_locality = 'Redfern' where id = v_sh_signed;
    select authorization_status into v_status from public.client_shifts
     where id = v_sh_signed and coordinator_authorized_at is null;
    if v_status is distinct from 'pending' then
      fails := fails || coalesce(format('[A1b a suburb-only change kept the sign-offs (status %s)] ', v_status), '[shift_service_location_regression.sql:510 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[A1b the suburb/reason sign-off check could not run: %s] ', sqlerrm), '[shift_service_location_regression.sql:513 failure (message had a NULL part)]');
  end;
  -- A2: a billed shift's place cannot change (the claim is made from the invoice later).
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment)
    values (v_tenant, v_sydney, v_on, '21:00', '21:30', 'scheduled', 'ndis') returning id into v_sh_billed;
    -- billed: the shift's own invoice (shift_invoice_id finds it through source_type/source_id)
    insert into public.invoices (tenant_id, invoice_number, status, subtotal, tax_amount, total, source_type, source_id)
    values (v_tenant, 'SL-'||substr(md5(random()::text),1,8), 'draft', 0, 0, 0, 'client_shift', v_sh_billed)
    returning id into v_inv;
    if public.shift_invoice_id(v_sh_billed) is distinct from v_inv then
      fails := fails || coalesce('[A2 the fixture shift is not seen as billed] ', '[shift_service_location_regression.sql:524 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[A2 the billed-shift fixture could not be made: %s] ', sqlerrm), '[shift_service_location_regression.sql:527 failure (message had a NULL part)]');
  end;
  begin
    update public.client_shifts set service_postcode = '0870', service_locality = 'Alice Springs',
                                    service_location_reason = 'Respite week at the camp' where id = v_sh_billed;
    fails := fails || coalesce('[A2 a billed shift''s service location was changed] ', '[shift_service_location_regression.sql:532 failure (message had a NULL part)]');
  exception when check_violation then
    if sqlerrm not like 'This shift is on an invoice%' then
      fails := fails || coalesce(format('[A2 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:535 failure (message had a NULL part)]');
    end if;
    when others then
      fails := fails || coalesce(format('[A2 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:538 failure (message had a NULL part)]');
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
    fails := fails || coalesce(format('[W1 a worker moved their own shift to a very remote place (%s rows)] ', n), '[shift_service_location_regression.sql:562 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like 'workers cannot change where the support happens%' then
      fails := fails || coalesce(format('[W1 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:565 failure (message had a NULL part)]');
    end if;
  end;
  -- W2: nor can they clear it.
  begin
    update public.client_shifts set service_postcode = null where id = v_sh_worker;
    get diagnostics n = row_count;
    fails := fails || coalesce(format('[W2 a worker cleared their shift''s service location (%s rows)] ', n), '[shift_service_location_regression.sql:572 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like 'workers cannot change where the support happens%' then
      fails := fails || coalesce(format('[W2 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:575 failure (message had a NULL part)]');
    end if;
  end;
  -- W3: their other edits still work (the guard is not over-broad).
  begin
    update public.client_shifts set notes = 'bring towels' where id = v_sh_worker;
    get diagnostics n = row_count;
    if n <> 1 then
      fails := fails || coalesce(format('[W3 a worker could not edit their own shift''s notes (%s rows)] ', n), '[shift_service_location_regression.sql:583 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[W3 a worker''s notes edit was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:586 failure (message had a NULL part)]');
  end;
  -- W4: nor can they create a shift with a service location.
  begin
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_tenant, v_sydney, v_emp, v_on + 1, '20:00', '20:30', 'scheduled', 'ndis', '6770', 'Halls Creek', 'Family visit out bush');
    fails := fails || coalesce('[W4 a worker created a shift with a very remote service location] ', '[shift_service_location_regression.sql:593 failure (message had a NULL part)]');
  exception when insufficient_privilege then
    if sqlerrm not like 'workers cannot set where the support happens%' then
      fails := fails || coalesce(format('[W4 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:596 failure (message had a NULL part)]');
    end if;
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
      fails := fails || coalesce(format('[P1 check for a Sydney participant in Alice Springs: %s] ', v_detail), '[shift_service_location_regression.sql:610 failure (message had a NULL part)]');
    end if;
    v_detail := public.ndis_shift_location_check(v_alice, '2000', 'Sydney', v_on);
    if v_detail ->> 'region' is distinct from 'national' or (v_detail ->> 'reason_required')::boolean is distinct from false then
      fails := fails || coalesce(format('[P2 check for an Alice Springs participant in Sydney: %s] ', v_detail), '[shift_service_location_regression.sql:614 failure (message had a NULL part)]');
    end if;
    v_detail := public.ndis_shift_location_check(v_alice, null, null, v_on);
    if v_detail ->> 'home_region' is distinct from 'remote' or (v_detail ->> 'reason_required')::boolean is distinct from false then
      fails := fails || coalesce(format('[P3 check with no service location: %s] ', v_detail), '[shift_service_location_regression.sql:618 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[P1 the check failed for a staff user: %s] ', sqlerrm), '[shift_service_location_regression.sql:621 failure (message had a NULL part)]');
  end;
  -- P4: a staff user's own shift write goes through the same check (the trigger runs as the writer).
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality)
    values (v_tenant, v_sydney, v_on, '14:00', '14:30', 'scheduled', 'ndis', '6770', 'Halls Creek');
    fails := fails || coalesce('[P4 a staff user rostered a very remote service location without a reason] ', '[shift_service_location_regression.sql:628 failure (message had a NULL part)]');
  exception when sqlstate '22023' then null;
    when others then
      fails := fails || coalesce(format('[P4 refused for another reason: %s] ', sqlerrm), '[shift_service_location_regression.sql:631 failure (message had a NULL part)]');
  end;
  begin
    insert into public.client_shifts (tenant_id, client_id, shift_date, start_time, end_time, status, segment,
                                      service_postcode, service_locality, service_location_reason)
    values (v_tenant, v_sydney, v_on, '15:00', '15:30', 'scheduled', 'ndis', '6770', 'Halls Creek',
            'Family visit with support worker')
    returning id into v_sh_auth;
    if v_sh_auth is null then
      fails := fails || coalesce('[P4b no shift id returned] ', '[shift_service_location_regression.sql:640 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[P4b a staff user''s very remote shift with a reason was refused: %s] ', sqlerrm), '[shift_service_location_regression.sql:643 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[P5 another organisation saw this participant''s region: %s] ', v_detail), '[shift_service_location_regression.sql:656 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[P5 the check failed for another organisation''s user: %s] ', sqlerrm), '[shift_service_location_regression.sql:659 failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);

  -- P6: anon cannot call the check (the grant itself, not an error from inside the function).
  if has_function_privilege('anon', 'public.ndis_shift_location_check(uuid, text, text, date)', 'execute') then
    fails := fails || coalesce('[P6 anon may execute ndis_shift_location_check] ', '[shift_service_location_regression.sql:667 failure (message had a NULL part)]');
  end if;
  if has_function_privilege('anon', 'public.tg_client_shifts_service_location()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_client_shifts_service_location()', 'execute') then
    fails := fails || coalesce('[P6b anon or authenticated may execute the shift trigger function] ', '[shift_service_location_regression.sql:671 failure (message had a NULL part)]');
  end if;

  -- P6c: anon cannot call the location lookup either (it was dropped and made again with new arguments).
  if has_function_privilege('anon', 'public.ndis_pricing_location(uuid, uuid, uuid, text, text, text, text, date, date)', 'execute') then
    fails := fails || coalesce('[P6c anon may execute ndis_pricing_location] ', '[shift_service_location_regression.sql:676 failure (message had a NULL part)]');
  end if;

  -- P7: the check reads only the caller's own organisation's participants, even for a caller that
  -- sees every row (the service role, as the backend calls it, on behalf of a user filed under the
  -- other organisation).
  v_padmin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_padmin,'slp-'||substr(md5(random()::text),1,8)||'@example.test',
          crypt('x',gen_salt('bf')),now(),'{}'::jsonb,'{}'::jsonb,'authenticated','authenticated');
  insert into public.profiles (id,tenant_id,full_name) values (v_padmin,v_other,'SL Other Staff')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id,role) values (v_padmin,'company_admin') on conflict do nothing;
  perform set_config('request.jwt.claims', json_build_object('sub', v_padmin, 'role', 'service_role')::text, true);
  perform set_config('role', 'service_role', true);
  begin
    v_detail := public.ndis_shift_location_check(v_alice, '0870', 'Alice Springs', v_on);
    if v_detail ->> 'home_region' is not null then
      fails := fails || coalesce(format('[P7 the check read another organisation''s participant: %s] ', v_detail), '[shift_service_location_regression.sql:694 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[P7 the check failed for the service role: %s] ', sqlerrm), '[shift_service_location_regression.sql:697 failure (message had a NULL part)]');
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', '', true);
  -- P8: the check and the lookup run as the caller (not SECURITY DEFINER), so RLS applies to them.
  if exists (select 1 from pg_proc
              where oid in ('public.ndis_shift_location_check(uuid, text, text, date)'::regprocedure,
                            'public.ndis_pricing_location(uuid, uuid, uuid, text, text, text, text, date, date)'::regprocedure,
                            'public.tg_client_shifts_service_location()'::regprocedure)
                and prosecdef) then
    fails := fails || coalesce('[P8 a new function became SECURITY DEFINER] ', '[shift_service_location_regression.sql:708 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'SHIFT SERVICE LOCATION REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'shift service location regression: all checks passed';
end $$;

-- ---- C: the in-place patches also apply to functions stored with CRLF line endings ---------------------------
-- Production's copies of many functions carry CRLF (tg_client_shift_authorization_scope among them), and several of
-- the migration's anchors span lines; the migration normalises each fetched definition to LF before it counts and
-- applies its patches. Here each of the three patched functions is put back as it was before the migration (every
-- patch undone), stored with CRLF, and the migration's section 4 loop is run on it again. The patches below are the
-- migration's section 4 list, copied as they are: keep them in step. Each anchor must match once on the CRLF copy,
-- and the result must be exactly the function the migration produced.
do $c$
declare
  -- (function, anchor, replacement): the migration's section 4 list
  v_patches text[][] := array[
    -- claim gate: give the lookup the claim's dates
    array['public.tg_enforce_claim_gates()',
      $a$new.delivery_mode, new.service_postcode, new.service_locality) l;$a$,
      $a$new.delivery_mode, new.service_postcode, new.service_locality,
                                        v_date, coalesce(new.supports_delivered_to, v_date)) l;$a$],
    -- claim gate: a claim priced at a shift is looked up again when its own dates change
    array['public.tg_enforce_claim_gates()',
      $a$     and new.shift_id is not distinct from old.shift_id then
    v_loc_pc := old.pricing_region_detail ->> 'postcode';$a$,
      $a$     and new.shift_id is not distinct from old.shift_id
     and (old.pricing_region_detail ->> 'location_source' is distinct from 'shift'
          or (coalesce(new.supports_delivered_from, new.claim_date)
                is not distinct from coalesce(old.supports_delivered_from, old.claim_date)
              and coalesce(new.supports_delivered_to, new.supports_delivered_from, new.claim_date)
                is not distinct from coalesce(old.supports_delivered_to, old.supports_delivered_from, old.claim_date))) then
    v_loc_pc := old.pricing_region_detail ->> 'postcode';$a$],
    -- claim gate: audit a claim priced at a shift location, with the shift's reason
    array['public.tg_enforce_claim_gates()',
      $a$(new.pricing_region_override is not null or v_loc_source = 'claim'$a$,
      $a$(new.pricing_region_override is not null or v_loc_source in ('claim', 'shift')$a$],
    array['public.tg_enforce_claim_gates()',
      $a$'location_source', v_loc_source,$a$,
      $a$'location_source', v_loc_source,
                               'location_reason', case when v_loc_source = 'shift' then
                                 (select s.service_location_reason from public.client_shifts s
                                   where s.id = new.shift_id and s.tenant_id = new.tenant_id) end,$a$],
    -- worker guard: a worker cannot set where the support happens on a new shift ...
    array['public.tg_client_shift_worker_pay_guard()',
      $a$      raise exception 'workers cannot set the price, support item, approval, authorisation or lock of a shift — the office sets these'
        using errcode = '42501';
    end if;
    return new;$a$,
      $a$      raise exception 'workers cannot set the price, support item, approval, authorisation or lock of a shift — the office sets these'
        using errcode = '42501';
    end if;
    if nullif(btrim(coalesce(new.service_postcode, '')), '') is not null
       or nullif(btrim(coalesce(new.service_locality, '')), '') is not null
       or nullif(btrim(coalesce(new.service_location_reason, '')), '') is not null then
      raise exception 'workers cannot set where the support happens on a shift — the office records the service location'
        using errcode = '42501';
    end if;
    return new;$a$],
    -- ... or change it on their own shift
    array['public.tg_client_shift_worker_pay_guard()',
      $a$  if old.employee_id is distinct from v_emp then return new; end if;
$a$,
      $a$  if old.employee_id is distinct from v_emp then return new; end if;
  if nullif(btrim(coalesce(new.service_postcode, '')), '') is distinct from old.service_postcode
     or nullif(btrim(coalesce(new.service_locality, '')), '') is distinct from old.service_locality
     or nullif(btrim(coalesce(new.service_location_reason, '')), '') is distinct from old.service_location_reason then
    raise exception 'workers cannot change where the support happens on their shift — ask the office'
      using errcode = '42501';
  end if;
$a$],
    -- sign-offs: a new service location is a new price input, like the price itself
    array['public.tg_client_shift_authorization_scope()',
      $a$      if new.unit_price is distinct from old.unit_price then v_changed := v_changed || 'price'::text; end if;
$a$,
      $a$      if new.unit_price is distinct from old.unit_price then v_changed := v_changed || 'price'::text; end if;
      if nullif(btrim(coalesce(new.service_postcode, '')), '') is distinct from old.service_postcode
         or nullif(btrim(coalesce(new.service_locality, '')), '') is distinct from old.service_locality then
        v_changed := v_changed || 'service location'::text;
      end if;
$a$],
    -- claim gate: a claim priced with "no postcode" keeps its place (Q36,
    -- 20261228172100_claim-place-keep.sql; keep this entry in step with that migration)
    array['public.tg_enforce_claim_gates()',
      $a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     and old.pricing_region_detail ->> 'postcode' is not null
     and new.client_id is not distinct from old.client_id$a$,
      $a$     and old.pricing_region_detail ->> 'location_kind' = v_kind
     -- Q36: the kept place may be "no postcode" (a participant with no address). Same-value date
     -- writes and an export must not re-look the place up; a real date change still does (shift).
     and new.client_id is not distinct from old.client_id$a$]
  ];
  v_fns constant text[] := array['public.tg_enforce_claim_gates()', 'public.tg_client_shift_worker_pay_guard()',
                                 'public.tg_client_shift_authorization_scope()'];
  f text; d0 text; d text; i int; n int; fails text := '';
begin
  foreach f in array v_fns loop
    d0 := pg_get_functiondef(f::regprocedure);
    -- undo this function's patches, last first
    d := d0;
    for i in reverse array_length(v_patches, 1) .. 1 loop
      continue when v_patches[i][1] is distinct from f;
      n := (length(d) - length(replace(d, v_patches[i][3], ''))) / length(v_patches[i][3]);
      if n is distinct from 1 then
        fails := fails || coalesce(format('[C1 %s: patch %s''s result is in the migrated function %s times, wanted 1] ', f, i, n), '[shift_service_location_regression.sql:C1 failure (message had a NULL part)]');
      end if;
      d := replace(d, v_patches[i][3], v_patches[i][2]);
    end loop;
    -- stored with CRLF, as production's copy is
    execute replace(d, E'\n', E'\r\n');
    if position(E'\r' in (select p.prosrc from pg_proc p where p.oid = f::regprocedure)) = 0 then
      fails := fails || coalesce(format('[C2 the unpatched %s was not stored with CRLF] ', f), '[shift_service_location_regression.sql:C2 failure (message had a NULL part)]');
    end if;
    -- the migration's section 4 loop, for this function
    d := replace(pg_get_functiondef(f::regprocedure), E'\r\n', E'\n');
    for i in 1 .. array_length(v_patches, 1) loop
      continue when v_patches[i][1] is distinct from f;
      n := (length(d) - length(replace(d, v_patches[i][2], ''))) / length(v_patches[i][2]);
      if n is distinct from 1 then
        fails := fails || coalesce(format('[C3 %s: patch %s anchor matched %s times on the CRLF copy, wanted 1] ', f, i, n), '[shift_service_location_regression.sql:C3 failure (message had a NULL part)]');
      end if;
      d := replace(d, v_patches[i][2], v_patches[i][3]);
    end loop;
    execute d;
    if pg_get_functiondef(f::regprocedure) is distinct from d0 then
      fails := fails || coalesce(format('[C4 the patched CRLF copy of %s differs from the migration''s result] ', f), '[shift_service_location_regression.sql:C4 failure (message had a NULL part)]');
    end if;
  end loop;
  if fails is distinct from '' then
    raise exception 'SHIFT SERVICE LOCATION REGRESSION FAILED (CRLF): %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'shift service location regression: CRLF checks passed';
end $c$;

rollback;
