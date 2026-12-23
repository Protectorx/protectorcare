-- NDIS registration-based price differentiation (20261223100000_ndis_unregistered_price_limits.sql
-- + 20261223100100 data).
--
-- From 1 Jan 2027 a provider not registered with the NDIS Commission for a support's registration
-- group is capped at the lower amounts in the NDIA's pricing schedule (6% lower for some daily-living
-- items, 20% lower for some participation items; some SIL items only a registered provider may claim).
-- Registered providers, exempt items and every date before 1 Jan 2027 keep the catalogue cap. Each
-- check below fails if the lower cap stops applying, applies where it must not, or can be written
-- around.

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_tenant uuid; v_other uuid; v_unverified uuid; v_client uuid;
  v_admin uuid; v_platform uuid; v_other_admin uuid;
  v_after date := greatest(current_date - 3, date '2027-01-04');
  v_id uuid; v_id2 uuid; v_lock uuid; v_grp uuid;
  v_cap numeric; v_reg numeric; v_basis text; v_verified boolean; v_note text; v_txt text;
  v_item text; v_n int; v_n2 int;
  r record; fails text := '';
  -- PM fixtures
  v_pm uuid; v_pm_admin uuid; v_inv1 uuid; v_inv2 uuid; v_inv3 uuid; v_inv4 uuid; v_inv5 uuid; v_inv6 uuid;
  v_remote_client uuid; v_d1 uuid; v_d2 uuid; v_unreg_provider uuid;
  v_d4 uuid; v_d5 uuid; v_d6 uuid; v_d7 uuid; v_inv7 uuid; v_inv8 uuid; v_inv9 uuid; v_susp_provider uuid; v_reg_provider uuid;
begin
  -- ---- D: the reference data -------------------------------------------------------------------
  select count(*) filter (where not registered_only), count(*) filter (where registered_only)
    into v_n, v_n2
    from ndis.papl_unregistered_amounts where effective_from = date '2027-01-01';
  if v_n is distinct from 69 or v_n2 is distinct from 38 then
    fails := fails || coalesce(format('[D1 expected 69 lower and 38 registered-only items from 1 Jan 2027, got %s and %s] ', v_n, v_n2), '[ndis_unregistered_pricing_regression.sql:33 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from ndis.papl_unregistered_amounts where effective_from < date '2027-01-01') then
    fails := fails || coalesce('[D2 an unregistered amount starts before 1 Jan 2027] ', '[ndis_unregistered_pricing_regression.sql:36 failure (message had a NULL part)]');
  end if;
  -- Every lower amount is in the catalogue, below or at its registered cap in every region, and only
  -- in the two categories the NDIA named (01 daily living, 04 participation).
  select count(*) into v_n
    from ndis.papl_unregistered_amounts a
   where not a.registered_only
     and (public.ndis_price_cap(a.item_number, 'national', date '2027-01-04') is null
          or a.price_national > public.ndis_price_cap(a.item_number, 'national', date '2027-01-04')
          or a.price_remote > public.ndis_price_cap(a.item_number, 'remote', date '2027-01-04')
          or a.price_very_remote > public.ndis_price_cap(a.item_number, 'very_remote', date '2027-01-04')
          or a.registered_national is distinct from public.ndis_price_cap(a.item_number, 'national', date '2027-01-04')
          or split_part(a.item_number, '_', 1) not in ('01', '04'));
  if v_n is distinct from 0 then
    fails := fails || coalesce(format('[D3 %s lower amounts are missing from the catalogue, above the registered cap or outside categories 01/04] ', v_n), '[ndis_unregistered_pricing_regression.sql:50 failure (message had a NULL part)]');
  end if;
  -- The percentages the NDIA announced: 6% lower in category 01, 20% lower in category 04 (rounded).
  select count(*) into v_n
    from ndis.papl_unregistered_amounts a
   where not a.registered_only
     and abs(a.price_national / a.registered_national
             - case split_part(a.item_number, '_', 1) when '01' then 0.94 else 0.80 end) > 0.005;
  if v_n is distinct from 0 then
    fails := fails || coalesce(format('[D4 %s lower amounts are not 6%% (01) or 20%% (04) below the registered amount] ', v_n), '[ndis_unregistered_pricing_regression.sql:59 failure (message had a NULL part)]');
  end if;
  -- ... and in every region: a swapped remote / very remote column would show here.
  select count(*) into v_n
    from ndis.papl_unregistered_amounts a
   where not a.registered_only
     and (coalesce(abs(a.price_remote / public.ndis_price_cap(a.item_number, 'remote', date '2027-01-04')
                       - case split_part(a.item_number, '_', 1) when '01' then 0.94 else 0.80 end) > 0.005, true)
          or coalesce(abs(a.price_very_remote / public.ndis_price_cap(a.item_number, 'very_remote', date '2027-01-04')
                       - case split_part(a.item_number, '_', 1) when '01' then 0.94 else 0.80 end) > 0.005, true));
  if v_n is distinct from 0 then
    fails := fails || coalesce(format('[D4b %s remote or very remote lower amounts are not 6%%/20%% below the registered amount for that region] ', v_n), '[ndis_unregistered_pricing_regression.sql:70 failure (message had a NULL part)]');
  end if;
  -- Exempt: home and yard (0120), group activities (0136), therapy (0128), nursing (0114), and the
  -- SIL items of group 0115.
  if exists (select 1 from ndis.papl_unregistered_amounts
              where registration_group in ('0120', '0136', '0128', '0114')
                 or item_number in ('01_801_0115_1_1', '01_811_0115_1_1', '01_832_0115_1_1')) then
    fails := fails || coalesce('[D5 an exempt support (home and yard, group, therapy, nursing or SIL) has an unregistered amount] ', '[ndis_unregistered_pricing_regression.sql:77 failure (message had a NULL part)]');
  end if;

  -- ---- F: ndis_price_limit on fixed dates ------------------------------------------------------
  for r in select * from (values
      ('F1 unregistered, 6% item, national',     '01_011_0107_1_1', 'national',    date '2027-01-04', false, 69.17::numeric, 'unregistered'),
      ('F1b unregistered, 6% item, remote',      '01_011_0107_1_1', 'remote',      date '2027-01-04', false, 96.84,  'unregistered'),
      ('F1c unregistered, 6% item, very remote', '01_011_0107_1_1', 'very_remote', date '2027-01-04', false, 103.76, 'unregistered'),
      ('F2 registered, 6% item',                 '01_011_0107_1_1', 'national',    date '2027-01-04', true,  73.58,  'registered'),
      ('F2b registered, 6% item, very remote',   '01_011_0107_1_1', 'very_remote', date '2027-01-04', true,  110.37, 'registered'),
      ('F3 unregistered, 20% item',              '04_104_0125_6_1', 'national',    date '2027-01-04', false, 58.86,  'unregistered'),
      ('F3b unregistered, 20% establishment fee', '04_049_0125_1_1', 'national',   date '2027-01-04', false, 588.64, 'unregistered'),
      ('F4 the day before (31 Dec 2026), unregistered', '01_011_0107_1_1', 'national', date '2026-12-31', false, 73.58, 'not_differentiated'),
      ('F4b the day before, 20% item',           '04_104_0125_6_1', 'national',    date '2026-12-31', false, 73.58,  'not_differentiated'),
      ('F4c 1 Jan 2027 itself',                  '04_104_0125_6_1', 'national',    date '2027-01-01', false, 58.86,  'unregistered'),
      ('F5 home and yard is exempt',             '01_019_0120_1_1', 'national',    date '2027-01-04', false, null,   'not_differentiated'),
      ('F5b group activities are exempt',        '04_102_0136_6_1', 'national',    date '2027-01-04', false, null,   'not_differentiated'),
      ('F6 not saying (NULL) is unregistered',   '04_104_0125_6_1', 'national',    date '2027-01-04', null,  58.86,  'unregistered'),
      ('F7 registered-only SIL item, unregistered', '01_801_0138_1_1', 'national', date '2027-01-04', false, null,   'registered_only'),
      ('F7b registered-only SIL item, registered',  '01_801_0138_1_1', 'national', date '2027-01-04', true,  73.58,  'registered')
    ) v(label, item, geo, d, registered, want_cap, want_basis)
  loop
    select l.cap, l.registered_cap, l.basis into v_cap, v_reg, v_basis
      from public.ndis_price_limit(r.item, r.geo, r.d, r.registered) l;
    -- "null" wanted for an exempt item means: exactly the catalogue cap.
    if v_basis is distinct from r.want_basis
       or (r.want_cap is not null and v_cap is distinct from r.want_cap)
       or (r.want_cap is null and r.want_basis = 'not_differentiated'
           and (v_cap is distinct from public.ndis_price_cap(r.item, r.geo, r.d) or v_cap is null))
       or (r.want_basis = 'registered_only' and v_cap is not null)
       or v_reg is distinct from public.ndis_price_cap(r.item, r.geo, r.d) then
      fails := fails || coalesce(format('[%s: cap %s (registered %s) basis %s, wanted %s %s] ',
        r.label, v_cap, v_reg, v_basis, coalesce(r.want_cap::text, 'catalogue'), r.want_basis), '[ndis_unregistered_pricing_regression.sql:109 failure (message had a NULL part)]');
    end if;
  end loop;

  -- F8: therapy and nursing items, whatever they are, keep the catalogue cap for everyone.
  for r in select c.item_number, c.registration_group
             from ndis.papl_catalogue c
            where c.registration_group in ('0128', '0114') and c.price_national > 0
              and c.effective_from <= date '2027-01-04' and (c.effective_to is null or c.effective_to >= date '2027-01-04')
            order by c.item_number limit 6
  loop
    select l.cap, l.basis into v_cap, v_basis from public.ndis_price_limit(r.item_number, 'national', date '2027-01-04', false) l;
    if v_basis is distinct from 'not_differentiated'
       or v_cap is distinct from public.ndis_price_cap(r.item_number, 'national', date '2027-01-04') then
      fails := fails || coalesce(format('[F8 exempt %s item %s: cap %s basis %s] ', r.registration_group, r.item_number, v_cap, v_basis), '[ndis_unregistered_pricing_regression.sql:123 failure (message had a NULL part)]');
    end if;
  end loop;

  -- F9: the lower amount is never above the registered cap, and a region with no unregistered
  -- amount listed falls back to the unregistered national amount (synthetic items, this run only).
  insert into ndis.papl_catalogue (item_number, item_name, unit, price_national, price_remote, price_very_remote,
                                   effective_from, catalogue_version, source)
  values ('ZZ_UNR_0107_1_1', 'test only', 'H', 50, 70, 75, date '2026-07-01', 'test', 'test');
  insert into ndis.papl_unregistered_amounts (item_number, registration_group, effective_from, registered_only,
                                              price_national, price_remote, price_very_remote, source)
  values ('ZZ_UNR_0107_1_1', '0107', date '2027-01-01', false, 60, null, null, 'test');
  if (select cap from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'national', date '2027-01-04', false)) is distinct from 50
     or (select cap from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'remote', date '2027-01-04', false)) is distinct from 60
     or (select cap from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'very_remote', date '2027-01-04', false)) is distinct from 60 then
    fails := fails || coalesce(format('[F9 national %s (want 50, the registered cap), remote %s / very remote %s (want 60)] ',
      (select cap from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'national', date '2027-01-04', false)),
      (select cap from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'remote', date '2027-01-04', false)),
      (select cap from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'very_remote', date '2027-01-04', false))), '[ndis_unregistered_pricing_regression.sql:141 failure (message had a NULL part)]');
  end if;
  -- F10: an amount with an end date stops applying after it.
  update ndis.papl_unregistered_amounts set effective_to = date '2027-01-31'
   where item_number = 'ZZ_UNR_0107_1_1';
  if (select basis from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'remote', date '2027-02-01', false)) is distinct from 'not_differentiated'
     or (select cap from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'remote', date '2027-02-01', false)) is distinct from 70 then
    fails := fails || coalesce('[F10 an unregistered amount still applied after its end date] ', '[ndis_unregistered_pricing_regression.sql:148 failure (message had a NULL part)]');
  end if;

  -- ---- fixtures --------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('Unreg Pricing Co', 'up-'||substr(md5(random()::text),1,8), 'starter') returning id into v_tenant;
  insert into public.tenants (name, slug, plan)
  values ('Unreg Pricing Other', 'uo-'||substr(md5(random()::text),1,8), 'starter') returning id into v_other;
  insert into public.tenants (name, slug, plan)
  values ('Unreg Pricing Pending', 'uu-'||substr(md5(random()::text),1,8), 'starter') returning id into v_unverified;
  insert into public.tenant_registrations (tenant_id, program, status, registration_number, verified_at) values
    (v_tenant, 'ndis', 'registered', '4050011111', now()),
    (v_other, 'ndis', 'registered', '4050022222', now()),
    (v_unverified, 'ndis', 'registered', '4050033333', null);
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (v_tenant, 'enforce')
  on conflict (tenant_id) do update set price_cap_mode = 'enforce';

  v_admin := gen_random_uuid(); v_platform := gen_random_uuid(); v_other_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'up-'||substr(md5(random()::text),1,10)||'@example.test', crypt('x',gen_salt('bf')), now(),
         '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_admin, v_platform, v_other_admin]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_admin, v_tenant, 'UP Admin'), (v_platform, v_other, 'UP Platform'), (v_other_admin, v_other, 'UP Other Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values
    (v_admin, 'company_admin'), (v_platform, 'platform_admin'), (v_other_admin, 'company_admin')
    on conflict do nothing;

  -- No address: national, so the region never decides these checks.
  insert into public.clients (tenant_id, name, segment, status)
  values (v_tenant, 'UP Participant', 'ndis', 'active') returning id into v_client;
  -- Alice Springs is remote (MMM 6).
  insert into public.clients (tenant_id, name, segment, status, city, state, zip_code)
  values (v_tenant, 'UP Remote Participant', 'ndis', 'active', 'Alice Springs', 'NT', '0870') returning id into v_remote_client;

  -- The organisation holds 0107 (daily personal activities) and 0138 from 1 Jul 2026; not 0125 or 0133.
  insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from) values
    (v_tenant, '0107', date '2026-07-01');
  -- The pending (unverified) organisation holds 0107 on paper only.
  insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from) values
    (v_unverified, '0107', date '2026-07-01');

  -- ---- R: registered for a group, on a date ---------------------------------------------------
  if not public.ndis_provider_registered_for(v_tenant, '0107', v_after) then
    fails := fails || coalesce('[R1 a verified organisation holding 0107 was not registered for it] ', '[ndis_unregistered_pricing_regression.sql:193 failure (message had a NULL part)]'); end if;
  if public.ndis_provider_registered_for(v_tenant, '0125', v_after) then
    fails := fails || coalesce('[R2 registered for a group it does not hold] ', '[ndis_unregistered_pricing_regression.sql:195 failure (message had a NULL part)]'); end if;
  if public.ndis_provider_registered_for(v_tenant, '0107', date '2026-06-30') then
    fails := fails || coalesce('[R3 registered for 0107 before the group started] ', '[ndis_unregistered_pricing_regression.sql:197 failure (message had a NULL part)]'); end if;
  if public.ndis_provider_registered_for(v_unverified, '0107', v_after) then
    fails := fails || coalesce('[R4 an unverified registration counted as registered] ', '[ndis_unregistered_pricing_regression.sql:199 failure (message had a NULL part)]'); end if;
  insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from, registered_to)
  values (v_other, '0133', date '2026-07-01', date '2027-01-10');
  if not public.ndis_provider_registered_for(v_other, '0133', date '2027-01-10')
     or public.ndis_provider_registered_for(v_other, '0133', date '2027-01-11') then
    fails := fails || coalesce('[R5 a group period ending 10 Jan 2027 was read wrongly on 10/11 Jan] ', '[ndis_unregistered_pricing_regression.sql:204 failure (message had a NULL part)]'); end if;
  if public.ndis_provider_registered_for(v_other, '0107', v_after) then
    fails := fails || coalesce('[R6 another organisation''s group counted] ', '[ndis_unregistered_pricing_regression.sql:206 failure (message had a NULL part)]'); end if;
  begin
    insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from)
    values (v_other, '0133', date '2027-01-05');
    fails := fails || coalesce('[R7 two overlapping periods for one group were accepted] ', '[ndis_unregistered_pricing_regression.sql:210 failure (message had a NULL part)]');
  exception when exclusion_violation then null; end;

  -- ---- G: the claim gate (enforce) -------------------------------------------------------------
  -- G1: a group it holds is capped at the registered amount.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '01_011_0107_1_1', 1, 73.58, 73.58, current_date, 'draft', v_after)
    returning id, price_cap_at_claim, price_cap_basis, price_cap_verified into v_id, v_cap, v_basis, v_verified;
    if v_cap is distinct from public.ndis_price_cap('01_011_0107_1_1', 'national', v_after)
       or v_basis is distinct from 'registered' or not coalesce(v_verified, false) then
      fails := fails || coalesce(format('[G1 held group: cap %s basis %s verified %s] ', v_cap, v_basis, v_verified), '[ndis_unregistered_pricing_regression.sql:222 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G1 a registered provider was refused the registered price: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:225 failure (message had a NULL part)]');
  end;

  -- G2: a group it does not hold: the registered price is refused, and the message says why.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '04_104_0125_6_1', 1, 73.58, 73.58, current_date, 'draft', v_after);
    fails := fails || coalesce('[G2 a provider not registered for 0125 was paid the registered price] ', '[ndis_unregistered_pricing_regression.sql:233 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%not registered for registration group 0125%' then
      fails := fails || coalesce(format('[G2 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:236 failure (message had a NULL part)]');
    end if;
  end;

  -- G3: at the unregistered amount it is accepted, stamped and verified.
  select l.cap into v_reg from public.ndis_price_limit('04_104_0125_6_1', 'national', v_after, false) l;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '04_104_0125_6_1', 1, v_reg, v_reg, current_date, 'draft', v_after)
  returning id, price_cap_at_claim, price_cap_basis, price_cap_verified into v_id2, v_cap, v_basis, v_verified;
  if v_cap is distinct from v_reg or v_reg >= public.ndis_price_cap('04_104_0125_6_1', 'national', v_after)
     or v_basis is distinct from 'unregistered' or not coalesce(v_verified, false) then
    fails := fails || coalesce(format('[G3 unregistered claim: cap %s (want %s, below %s) basis %s verified %s] ',
      v_cap, v_reg, public.ndis_price_cap('04_104_0125_6_1', 'national', v_after), v_basis, v_verified), '[ndis_unregistered_pricing_regression.sql:249 failure (message had a NULL part)]');
  end if;

  -- G4: an exempt item (group activities) keeps the catalogue cap for a provider without the group.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '04_102_0136_6_1', 1, public.ndis_price_cap('04_102_0136_6_1', 'national', v_after),
            public.ndis_price_cap('04_102_0136_6_1', 'national', v_after), current_date, 'draft', v_after)
    returning price_cap_basis, price_cap_at_claim into v_basis, v_cap;
    if v_basis is distinct from 'not_differentiated'
       or v_cap is distinct from public.ndis_price_cap('04_102_0136_6_1', 'national', v_after) then
      fails := fails || coalesce(format('[G4 exempt item: basis %s cap %s] ', v_basis, v_cap), '[ndis_unregistered_pricing_regression.sql:261 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G4 an exempt item was refused its catalogue cap: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:264 failure (message had a NULL part)]');
  end;

  -- G5: the same claim moved to 31 Dec 2026 is priced at the catalogue cap again (by service date).
  update public.ndis_claims set supports_delivered_from = date '2026-12-31' where id = v_id2
  returning price_cap_at_claim, price_cap_basis into v_cap, v_basis;
  if v_basis is distinct from 'not_differentiated'
     or v_cap is distinct from public.ndis_price_cap('04_104_0125_6_1', 'national', date '2026-12-31') then
    fails := fails || coalesce(format('[G5 a support delivered on 31 Dec 2026 was not at the catalogue cap: %s %s] ', v_cap, v_basis), '[ndis_unregistered_pricing_regression.sql:272 failure (message had a NULL part)]');
  end if;
  update public.ndis_claims set supports_delivered_from = v_after where id = v_id2;

  -- G6: an item only a registered provider may claim is refused when the group is not held.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '01_801_0138_1_1', 1, 50, 50, current_date, 'draft', v_after);
    fails := fails || coalesce('[G6 a registered-only SIL item was claimed without its registration group] ', '[ndis_unregistered_pricing_regression.sql:281 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Only a provider registered%0138%' then
      fails := fails || coalesce(format('[G6 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:284 failure (message had a NULL part)]');
    end if;
  end;

  -- G7: the stamps cannot be written around: writing either one alone is recomputed.
  update public.ndis_claims set price_cap_basis = 'registered' where id = v_id2
  returning price_cap_basis, price_cap_at_claim into v_basis, v_cap;
  if v_basis is distinct from 'unregistered' or v_cap is distinct from v_reg then
    fails := fails || coalesce(format('[G7 a written basis survived: basis %s cap %s] ', v_basis, v_cap), '[ndis_unregistered_pricing_regression.sql:292 failure (message had a NULL part)]');
  end if;
  update public.ndis_claims set price_cap_at_claim = 999 where id = v_id2
  returning price_cap_basis, price_cap_at_claim into v_basis, v_cap;
  if v_basis is distinct from 'unregistered' or v_cap is distinct from v_reg then
    fails := fails || coalesce(format('[G7b a written cap survived: basis %s cap %s] ', v_basis, v_cap), '[ndis_unregistered_pricing_regression.sql:297 failure (message had a NULL part)]');
  end if;

  -- G8 (set up): an unregistered claim that is then submitted to the NDIA.
  select l.cap into v_cap from public.ndis_price_limit('04_105_0125_6_1', 'national', v_after, false) l;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '04_105_0125_6_1', 1, v_cap, v_cap, current_date, 'draft', v_after)
  returning id into v_lock;
  update public.ndis_claims set status = 'submitted' where id = v_lock;

  -- ---- W: warn mode (the default) records, never blocks ----------------------------------------
  update public.claim_gate_config set price_cap_mode = 'warn' where tenant_id = v_tenant;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '04_801_0133_5_1', 1, 73.58, 73.58, current_date, 'draft', v_after)
  returning id, price_cap_verified, evidence_note, price_cap_basis into v_id, v_verified, v_note, v_basis;
  if coalesce(v_verified, true) or v_basis is distinct from 'unregistered'
     or position('not registered for registration group 0133' in coalesce(v_note, '')) = 0 then
    fails := fails || coalesce(format('[W1 warn mode: verified %s basis %s note %s] ', v_verified, v_basis, v_note), '[ndis_unregistered_pricing_regression.sql:316 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs a where a.entity_id = v_id and a.action = 'claim_priced_above_recommended_max'
                    and a.new_data ->> 'price_cap_basis' = 'unregistered') then
    fails := fails || coalesce('[W2 the above-cap audit row does not say the cap was the unregistered one] ', '[ndis_unregistered_pricing_regression.sql:320 failure (message had a NULL part)]');
  end if;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '01_802_0138_1_1', 1, 50, 50, current_date, 'draft', v_after)
  returning id, price_cap_verified, evidence_note, price_cap_basis into v_id, v_verified, v_note, v_basis;
  if coalesce(v_verified, true) or v_basis is distinct from 'registered_only'
     or position('registration group 0138' in coalesce(v_note, '')) = 0
     or not exists (select 1 from public.audit_logs a where a.entity_id = v_id and a.action = 'claim_registration_group_missing') then
    fails := fails || coalesce(format('[W3 warn mode, registered-only item: verified %s basis %s note %s] ', v_verified, v_basis, v_note), '[ndis_unregistered_pricing_regression.sql:329 failure (message had a NULL part)]');
  end if;
  -- Re-saving does not add the note twice.
  update public.ndis_claims set unit_price = 50 where id = v_id returning evidence_note into v_note;
  if coalesce((length(v_note) - length(replace(v_note, 'registration group 0138', ''))) / length('registration group 0138'), 0) <> 1 then
    fails := fails || coalesce(format('[W4 the registered-only note was added again on re-save: %s] ', v_note), '[ndis_unregistered_pricing_regression.sql:334 failure (message had a NULL part)]');
  end if;
  -- W5: a registered-only item is still checked against its published (registered) amount.
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '01_804_0138_1_1', 1, 500, 500, current_date, 'draft', v_after)
  returning price_cap_at_claim, price_cap_verified, evidence_note into v_cap, v_verified, v_note;
  if v_cap is distinct from public.ndis_price_cap('01_804_0138_1_1', 'national', v_after) or coalesce(v_verified, true)
     or position('recommended maximum' in coalesce(v_note, '')) = 0
     or position('registration group 0138' in coalesce(v_note, '')) = 0 then
    fails := fails || coalesce(format('[W5 registered-only item priced at $500 in warn mode: cap %s verified %s note %s] ', v_cap, v_verified, v_note), '[ndis_unregistered_pricing_regression.sql:344 failure (message had a NULL part)]');
  end if;

  -- G13: strict refuses a registered-only item too; off records it without refusing.
  update public.claim_gate_config set price_cap_mode = 'strict' where tenant_id = v_tenant;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '01_803_0138_1_1', 1, 50, 50, current_date, 'draft', v_after);
    fails := fails || coalesce('[G13 strict mode accepted a registered-only item without its group] ', '[ndis_unregistered_pricing_regression.sql:353 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Only a provider registered%' then
      fails := fails || coalesce(format('[G13 strict: unexpected refusal %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:356 failure (message had a NULL part)]');
    end if;
  end;
  update public.claim_gate_config set price_cap_mode = 'off' where tenant_id = v_tenant;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '01_803_0138_1_1', 1, 50, 50, current_date, 'draft', v_after)
    returning price_cap_basis, price_cap_verified into v_basis, v_verified;
    if v_basis is distinct from 'registered_only' or coalesce(v_verified, true) then
      fails := fails || coalesce(format('[G13b off mode: basis %s verified %s] ', v_basis, v_verified), '[ndis_unregistered_pricing_regression.sql:366 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G13b off mode refused a claim: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:369 failure (message had a NULL part)]');
  end;
  update public.claim_gate_config set price_cap_mode = 'enforce' where tenant_id = v_tenant;

  -- G14: in a remote place the unregistered REMOTE amount applies.
  select l.cap into v_reg from public.ndis_price_limit('04_104_0125_6_1', 'remote', v_after, false) l;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_remote_client, '04_104_0125_6_1', 1, v_reg, v_reg, current_date, 'draft', v_after)
    returning pricing_region, price_cap_basis, price_cap_at_claim into v_txt, v_basis, v_cap;
    if v_txt is distinct from 'remote' or v_basis is distinct from 'unregistered' or v_cap is distinct from v_reg
       or v_reg >= public.ndis_price_cap('04_104_0125_6_1', 'remote', v_after)
       or v_reg <= public.ndis_price_cap('04_104_0125_6_1', 'national', v_after) then
      fails := fails || coalesce(format('[G14 remote unregistered claim: region %s basis %s cap %s (want %s)] ', v_txt, v_basis, v_cap, v_reg), '[ndis_unregistered_pricing_regression.sql:383 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G14 a remote unregistered claim at its cap was refused: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:386 failure (message had a NULL part)]');
  end;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_remote_client, '04_104_0125_6_1', 1, v_reg + 0.01, v_reg + 0.01, current_date, 'draft', v_after);
    fails := fails || coalesce('[G14b one cent over the remote unregistered amount was accepted] ', '[ndis_unregistered_pricing_regression.sql:392 failure (message had a NULL part)]');
  exception when others then null; end;

  -- ---- A: recording registration groups --------------------------------------------------------
  perform set_config('role', 'authenticated', true);

  -- A1: a company admin cannot record a group, even for their own organisation.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.set_tenant_registration_group(v_tenant, '0125', date '2026-07-01');
    fails := fails || coalesce('[A1 a company admin recorded its own registration group] ', '[ndis_unregistered_pricing_regression.sql:402 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  -- A2: nor write the table directly.
  begin
    insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from)
    values (v_tenant, '0125', date '2026-07-01');
    fails := fails || coalesce('[A2 a company admin inserted a registration group directly] ', '[ndis_unregistered_pricing_regression.sql:408 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.tenant_registration_groups set registered_from = date '2020-01-01' where tenant_id = v_tenant;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || coalesce('[A2b a company admin updated a registration group directly] ', '[ndis_unregistered_pricing_regression.sql:413 failure (message had a NULL part)]'); end if;
  exception when insufficient_privilege then null; end;
  -- A3: it can read its own organisation's groups, and only those.
  select count(*) into v_n from public.tenant_registration_groups where tenant_id = v_tenant;
  select count(*) into v_n2 from public.tenant_registration_groups where tenant_id in (v_other, v_unverified);
  if v_n <> 1 or v_n2 <> 0 then
    fails := fails || coalesce(format('[A3 a company admin sees %s own and %s other organisations'' groups (want 1 and 0)] ', v_n, v_n2), '[ndis_unregistered_pricing_regression.sql:419 failure (message had a NULL part)]');
  end if;
  -- A4: the internal registration check is not callable by a signed-in user.
  begin
    perform public.ndis_provider_registered_for(v_other, '0133', v_after);
    fails := fails || coalesce('[A4 a signed-in user called ndis_provider_registered_for] ', '[ndis_unregistered_pricing_regression.sql:424 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  -- A5: the cap lookup is: it reads reference data only.
  if (select cap from public.ndis_price_limit('04_104_0125_6_1', 'national', date '2027-01-04', false)) is distinct from 58.86 then
    fails := fails || coalesce('[A5 ndis_price_limit gave a signed-in user the wrong cap] ', '[ndis_unregistered_pricing_regression.sql:428 failure (message had a NULL part)]');
  end if;

  -- A11: the claims screen's preview prices for the signed-in user's own organisation.
  select l.cap, l.basis into v_cap, v_basis from public.ndis_claim_price_limit_preview('01_011_0107_1_1', 'national', v_after) l;
  if v_basis is distinct from 'registered' or v_cap is distinct from public.ndis_price_cap('01_011_0107_1_1', 'national', v_after) then
    fails := fails || coalesce(format('[A11 preview for a held group: %s %s] ', v_cap, v_basis), '[ndis_unregistered_pricing_regression.sql:434 failure (message had a NULL part)]');
  end if;
  select l.cap, l.basis into v_cap, v_basis from public.ndis_claim_price_limit_preview('04_104_0125_6_1', 'national', v_after) l;
  if v_basis is distinct from 'unregistered' or v_cap is distinct from 58.86 then
    fails := fails || coalesce(format('[A11b preview for a group not held: %s %s] ', v_cap, v_basis), '[ndis_unregistered_pricing_regression.sql:438 failure (message had a NULL part)]');
  end if;
  -- A12: only Protector & Care lists every organisation's groups.
  begin
    perform * from public.list_ndis_registration_groups();
    fails := fails || coalesce('[A12 a company admin listed every organisation''s registration groups] ', '[ndis_unregistered_pricing_regression.sql:443 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;

  -- A6: Protector & Care records 0125 from 1 Jul 2026; audited.
  perform set_config('request.jwt.claims', json_build_object('sub', v_platform, 'role', 'authenticated')::text, true);
  v_grp := public.set_tenant_registration_group(v_tenant, ' 0125 ', date '2026-07-01', null, 'Certificate checked'); perform set_config('role', 'postgres', true); -- audit_logs is read as the owner: RLS hides other organisations' rows
  if not exists (select 1 from public.audit_logs a where a.entity_id = v_grp and a.action = 'tenant_registration_group_set'
                    and a.tenant_id = v_tenant and a.new_data ->> 'registration_group' = '0125') then
    fails := fails || coalesce('[A6 recording a registration group was not audited] ', '[ndis_unregistered_pricing_regression.sql:451 failure (message had a NULL part)]');
  end if; perform set_config('role', 'authenticated', true);
  -- A7: bad input is refused.
  for r in select * from (values ('A7a not four digits', '125', date '2026-07-01', null::date),
                                 ('A7b ends before it starts', '0133', date '2027-02-01', date '2027-01-01'),
                                 ('A7c overlaps', '0125', date '2026-09-01', null::date)) v(label, g, f, t)
  loop
    begin
      perform public.set_tenant_registration_group(v_tenant, r.g, r.f, r.t);
      fails := fails || coalesce(format('[%s: accepted] ', r.label), '[ndis_unregistered_pricing_regression.sql:460 failure (message had a NULL part)]');
    exception when others then null; end;
  end loop;
  -- A8: recording the same start again updates that period (an end date), audited with the old one.
  perform public.set_tenant_registration_group(v_tenant, '0125', date '2026-07-01', date '2030-06-30'); perform set_config('role', 'postgres', true); -- audit_logs is read as the owner: RLS hides other organisations' rows
  if (select registered_to from public.tenant_registration_groups where id = v_grp) is distinct from date '2030-06-30'
     or not exists (select 1 from public.audit_logs a where a.entity_id = v_grp and a.action = 'tenant_registration_group_set'
                       and a.old_data ->> 'registered_to' is null and a.old_data ->> 'registration_group' = '0125'
                       and a.new_data ->> 'registered_to' = '2030-06-30') then
    fails := fails || coalesce('[A8 correcting a period did not update it or was not audited with the old value] ', '[ndis_unregistered_pricing_regression.sql:469 failure (message had a NULL part)]');
  end if; perform set_config('role', 'authenticated', true);
  -- A9: remove (a record made in error), audited; then record 0138 for the SIL checks.
  v_id := public.set_tenant_registration_group(v_tenant, '0133', date '2026-07-01');
  perform public.remove_tenant_registration_group(v_id); perform set_config('role', 'postgres', true); -- audit_logs is read as the owner: RLS hides other organisations' rows
  if exists (select 1 from public.tenant_registration_groups where id = v_id)
     or not exists (select 1 from public.audit_logs a where a.entity_id = v_id and a.action = 'tenant_registration_group_removed'
                       and a.old_data ->> 'registration_group' = '0133') then
    fails := fails || coalesce('[A9 removing a registration group did not remove it, or was not audited] ', '[ndis_unregistered_pricing_regression.sql:477 failure (message had a NULL part)]');
  end if; perform set_config('role', 'authenticated', true);
  perform public.set_tenant_registration_group(v_tenant, '0138', date '2026-07-01');
  -- A12b: the overview lists verified NDIS organisations with their groups, and not an unverified one.
  if not exists (select 1 from public.list_ndis_registration_groups() o
                  where o.tenant_id = v_tenant and o.groups @> '[{"registration_group": "0107"}]'::jsonb
                    and o.groups @> '[{"registration_group": "0138"}]'::jsonb)
     or exists (select 1 from public.list_ndis_registration_groups() o where o.tenant_id = v_unverified) then
    fails := fails || coalesce('[A12b the overview is missing a verified organisation''s groups or lists an unverified one] ', '[ndis_unregistered_pricing_regression.sql:485 failure (message had a NULL part)]');
  end if;

  -- A10: a company admin cannot remove one either.
  perform set_config('request.jwt.claims', json_build_object('sub', v_other_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.remove_tenant_registration_group(v_grp);
    fails := fails || coalesce('[A10 a company admin removed a registration group] ', '[ndis_unregistered_pricing_regression.sql:492 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  reset role; perform set_config('request.jwt.claims', '', true);

  -- ---- G (continued): after the groups are recorded --------------------------------------------
  -- G9: the claim made while 0125 was not recorded is re-saved at the registered price: accepted.
  begin
    update public.ndis_claims set unit_price = 73.58, total = 73.58 where id = v_id2
    returning price_cap_basis, price_cap_at_claim into v_basis, v_cap;
    if v_basis is distinct from 'registered'
       or v_cap is distinct from public.ndis_price_cap('04_104_0125_6_1', 'national', v_after) then
      fails := fails || coalesce(format('[G9 after 0125 was recorded: basis %s cap %s] ', v_basis, v_cap), '[ndis_unregistered_pricing_regression.sql:503 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G9 a backdated registration group did not lift the cap on a draft claim: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:506 failure (message had a NULL part)]');
  end;
  -- G10: the submitted claim keeps the answer it was made with.
  update public.ndis_claims set unit_price = unit_price where id = v_lock returning price_cap_basis into v_basis;
  if v_basis is distinct from 'unregistered' then
    fails := fails || coalesce(format('[G10 a submitted claim was repriced by a later registration record: %s] ', v_basis), '[ndis_unregistered_pricing_regression.sql:511 failure (message had a NULL part)]');
  end if;
  -- G11: with 0138 recorded, the SIL item is claimable at its registered cap.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '01_801_0138_1_1', 1, 50, 50, current_date, 'draft', v_after)
    returning price_cap_basis into v_basis;
    if v_basis is distinct from 'registered' then
      fails := fails || coalesce(format('[G11 SIL item with its group recorded: basis %s] ', v_basis), '[ndis_unregistered_pricing_regression.sql:520 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G11 a registered SIL provider was refused: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:523 failure (message had a NULL part)]');
  end;
  -- G12: a registration group that ends before the service date no longer counts.
  update public.tenant_registration_groups set registered_to = v_after - 1 where id = v_grp;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '04_106_0125_6_1', 1, public.ndis_price_cap('04_106_0125_6_1', 'national', v_after),
            public.ndis_price_cap('04_106_0125_6_1', 'national', v_after), current_date, 'draft', v_after);
    fails := fails || coalesce('[G12 a group that had ended still gave the registered price] ', '[ndis_unregistered_pricing_regression.sql:532 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[G12 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:535 failure (message had a NULL part)]');
    end if;
  end;

  -- G15: a claim priced as registered is checked again when it leaves draft.
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '01_013_0107_1_1', 1, public.ndis_price_cap('01_013_0107_1_1', 'national', v_after),
          public.ndis_price_cap('01_013_0107_1_1', 'national', v_after), current_date, 'draft', v_after)
  returning id, price_cap_basis into v_d1, v_basis;
  select l.cap into v_reg from public.ndis_price_limit('01_014_0107_1_1', 'national', v_after, false) l;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '01_014_0107_1_1', 1, v_reg, v_reg, current_date, 'draft', v_after)
  returning id into v_d2;
  if v_basis is distinct from 'registered' then
    fails := fails || coalesce(format('[G15 setup: a held group priced as %s] ', v_basis), '[ndis_unregistered_pricing_regression.sql:551 failure (message had a NULL part)]');
  end if;
  -- 0107 is then ended the day before the service.
  update public.tenant_registration_groups set registered_to = v_after - 1
   where tenant_id = v_tenant and registration_group = '0107';
  begin
    update public.ndis_claims set status = 'submitted' where id = v_d1;
    fails := fails || coalesce('[G15a a claim priced for a registration that is no longer on record was submitted] ', '[ndis_unregistered_pricing_regression.sql:558 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'This claim was priced for a provider registered for registration group 0107%' then
      fails := fails || coalesce(format('[G15a unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:561 failure (message had a NULL part)]');
    end if;
  end;
  -- Already within the lower cap: submitted, and re-stamped as unregistered.
  update public.ndis_claims set status = 'submitted' where id = v_d2
  returning price_cap_basis, price_cap_at_claim, price_cap_verified into v_basis, v_cap, v_verified;
  if v_basis is distinct from 'unregistered' or v_cap is distinct from v_reg or not coalesce(v_verified, false) then
    fails := fails || coalesce(format('[G15b re-stamp on submission: basis %s cap %s verified %s] ', v_basis, v_cap, v_verified), '[ndis_unregistered_pricing_regression.sql:568 failure (message had a NULL part)]');
  end if;
  -- Warn mode submits it, flagged and audited.
  update public.claim_gate_config set price_cap_mode = 'warn' where tenant_id = v_tenant;
  update public.ndis_claims set status = 'submitted' where id = v_d1
  returning price_cap_basis, price_cap_verified, evidence_note into v_basis, v_verified, v_note;
  if v_basis is distinct from 'unregistered' or coalesce(v_verified, true)
     or position('registration group 0107 not on record' in coalesce(v_note, '')) = 0
     or not exists (select 1 from public.audit_logs a where a.entity_id = v_d1
                       and a.action = 'claim_priced_above_recommended_max' and a.new_data ->> 'stage' = 'left_draft') then
    fails := fails || coalesce(format('[G15c warn mode submission: basis %s verified %s note %s] ', v_basis, v_verified, v_note), '[ndis_unregistered_pricing_regression.sql:578 failure (message had a NULL part)]');
  end if;
  update public.claim_gate_config set price_cap_mode = 'enforce' where tenant_id = v_tenant;

  -- G16: a claim re-opened to draft and sent again is checked again.
  insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from)
  values (v_tenant, '0107', v_after) returning id into v_id;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '01_002_0107_1_1', 1, public.ndis_price_cap('01_002_0107_1_1', 'national', v_after),
          public.ndis_price_cap('01_002_0107_1_1', 'national', v_after), current_date, 'draft', v_after)
  returning id into v_d4;
  update public.ndis_claims set status = 'submitted' where id = v_d4 returning price_cap_basis into v_basis;
  delete from public.tenant_registration_groups where id = v_id;
  update public.ndis_claims set status = 'draft' where id = v_d4;
  begin
    update public.ndis_claims set status = 'submitted' where id = v_d4;
    fails := fails || coalesce(format('[G16 a re-opened claim (first sent as %s) went out again at the registered price after its group was removed] ', v_basis), '[ndis_unregistered_pricing_regression.sql:595 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'This claim was priced for a provider registered for registration group 0107%' then
      fails := fails || coalesce(format('[G16 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:598 failure (message had a NULL part)]');
    end if;
  end;

  -- G17: the re-check of a registered-only item, by payment status alone and by the export's update.
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '01_805_0138_1_1', 1, public.ndis_price_cap('01_805_0138_1_1', 'national', v_after),
          public.ndis_price_cap('01_805_0138_1_1', 'national', v_after), current_date, 'draft', v_after)
  returning id, price_cap_basis into v_d5, v_basis;
  update public.tenant_registration_groups set registered_to = v_after - 1
   where tenant_id = v_tenant and registration_group = '0138';
  begin
    update public.ndis_claims set payment_status = 'pending' where id = v_d5;
    fails := fails || coalesce(format('[G17a a registered-only item (stamped %s) was exported after its group ended] ', v_basis), '[ndis_unregistered_pricing_regression.sql:612 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'This claim was priced for a provider registered for registration group 0138%Only a registered provider may claim this support.' then
      fails := fails || coalesce(format('[G17a unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:615 failure (message had a NULL part)]');
    end if;
  end;
  begin
    update public.ndis_claims set supports_delivered_from = v_after, supports_delivered_to = v_after,
                                  payment_status = 'pending', claim_reference = 'UP-G17B'
     where id = v_d5;
    fails := fails || coalesce('[G17b the export update sent a registered-only item after its group ended] ', '[ndis_unregistered_pricing_regression.sql:622 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like '%registration group 0138%' then
      fails := fails || coalesce(format('[G17b unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:625 failure (message had a NULL part)]');
    end if;
  end;

  -- G18: a claim stamped before this change (no basis) is checked when it leaves draft.
  select l.cap into v_reg from public.ndis_price_limit('04_103_0125_6_1', 'national', v_after, false) l;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '04_103_0125_6_1', 1, v_reg, v_reg, current_date, 'draft', v_after)
  returning id into v_d6;
  alter table public.ndis_claims disable trigger trg_ndis_claims_gates;
  update public.ndis_claims set price_cap_basis = null,
         unit_price = public.ndis_price_cap('04_103_0125_6_1', 'national', v_after),
         total = public.ndis_price_cap('04_103_0125_6_1', 'national', v_after)
   where id = v_d6;
  alter table public.ndis_claims enable trigger trg_ndis_claims_gates;
  begin
    update public.ndis_claims set status = 'submitted' where id = v_d6;
    fails := fails || coalesce('[G18 a claim stamped before this change went out at the registered price for a group not on record] ', '[ndis_unregistered_pricing_regression.sql:643 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'This claim was priced for a provider registered for registration group 0125%' then
      fails := fails || coalesce(format('[G18 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:646 failure (message had a NULL part)]');
    end if;
  end;

  -- G19: a claim spanning 1 Jan 2027 is capped by its stricter day (0133 is not held).
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from, supports_delivered_to)
  values (v_tenant, v_client, '04_801_0133_5_1', 1, 58.86, 58.86, current_date, 'draft', v_after, v_after)
  returning id into v_d7;
  begin
    update public.ndis_claims set supports_delivered_from = date '2026-12-30', supports_delivered_to = date '2027-01-02',
                                  unit_price = 73.58, total = 73.58
     where id = v_d7;
    fails := fails || coalesce('[G19 a claim running 30 Dec 2026 to 2 Jan 2027 got the registered price for an unregistered provider] ', '[ndis_unregistered_pricing_regression.sql:659 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%not registered for registration group 0133%02 Jan 2027%' then
      fails := fails || coalesce(format('[G19 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:662 failure (message had a NULL part)]');
    end if;
  end;
  begin
    update public.ndis_claims set supports_delivered_from = date '2026-12-30', supports_delivered_to = date '2026-12-31',
                                  unit_price = 73.58, total = 73.58
     where id = v_d7 returning price_cap_basis into v_basis;
    if v_basis is distinct from 'not_differentiated' then
      fails := fails || coalesce(format('[G19b a claim within December 2026: basis %s] ', v_basis), '[ndis_unregistered_pricing_regression.sql:670 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G19b a claim within December 2026 was refused the registered price: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:673 failure (message had a NULL part)]');
  end;
  -- Changing only the last day runs the gate too.
  begin
    update public.ndis_claims set supports_delivered_to = date '2027-01-02' where id = v_d7;
    fails := fails || coalesce('[G19c moving only the last day into 2027 kept the registered price] ', '[ndis_unregistered_pricing_regression.sql:678 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[G19c unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:681 failure (message had a NULL part)]');
    end if;
  end;

  -- G20: a group that ends part-way through a claim's dates after it was priced is caught when it
  -- leaves draft (registered on the first day, not on the last).
  insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from)
  values (v_tenant, '0133', date '2026-07-01') returning id into v_id;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from, supports_delivered_to)
  values (v_tenant, v_client, '04_802_0133_5_1', 1, public.ndis_price_cap('04_802_0133_5_1', 'national', v_after),
          public.ndis_price_cap('04_802_0133_5_1', 'national', v_after), current_date, 'draft', v_after, v_after + 2)
  returning id, price_cap_basis into v_d7, v_basis;
  update public.tenant_registration_groups set registered_to = v_after + 1 where id = v_id;
  begin
    update public.ndis_claims set status = 'submitted' where id = v_d7;
    fails := fails || coalesce(format('[G20 a claim (stamped %s) whose group ended before its last day went out at the registered price] ', v_basis), '[ndis_unregistered_pricing_regression.sql:697 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'This claim was priced for a provider registered for registration group 0133%' then
      fails := fails || coalesce(format('[G20 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:700 failure (message had a NULL part)]');
    end if;
  end;

  -- ---- P: plan-manager claim lines --------------------------------------------------------------
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, ndis_registration_id)
  values (v_tenant, 'plan_management', 'UP Plan Managers', 'active', '4050044444') returning id into v_pm;
  v_pm_admin := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_pm_admin, 'up-pm-'||substr(md5(random()::text),1,10)||'@example.test', crypt('x',gen_salt('bf')), now(),
          '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_pm_admin, null, 'UP PM Admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (v_pm, v_pm_admin, 'owner', true);
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status)
  values (v_tenant, v_client, v_pm, 'pm', 'active');
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values
    (v_tenant, 'INV-UP-1', 500, 500, 'payable') returning id into v_inv1;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values
    (v_tenant, 'INV-UP-2', 500, 500, 'payable') returning id into v_inv2;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values
    (v_tenant, 'INV-UP-3', 500, 500, 'payable') returning id into v_inv3;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values
    (v_tenant, 'INV-UP-4', 500, 500, 'payable') returning id into v_inv4;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values
    (v_tenant, 'INV-UP-5', 500, 500, 'payable') returning id into v_inv5;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values
    (v_tenant, 'INV-UP-6', 500, 500, 'payable') returning id into v_inv6;
  insert into ndis.providers (entity_name, abn, ndis_registration_status)
  values ('UP Unregistered Provider', '12345678901', 'Unregistered') returning id into v_unreg_provider;
  insert into ndis.providers (entity_name, abn, ndis_registration_status)
  values ('UP Suspended Provider', '12345678902', 'Suspended') returning id into v_susp_provider;
  insert into ndis.providers (entity_name, abn, ndis_registration_status)
  values ('UP Registered Provider', '12345678903', 'Registered') returning id into v_reg_provider;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values
    (v_tenant, 'INV-UP-7', 500, 500, 'payable') returning id into v_inv7;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values
    (v_tenant, 'INV-UP-8', 500, 500, 'payable') returning id into v_inv8;
  insert into public.invoices (tenant_id, invoice_number, subtotal, total, invoice_type) values
    (v_tenant, 'INV-UP-9', 500, 500, 'payable') returning id into v_inv9;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, decision)
  select v_tenant, i, v_client, v_pm, 'approved' from unnest(array[v_inv1, v_inv2, v_inv3, v_inv4, v_inv5, v_inv6, v_inv7, v_inv8, v_inv9]) i
  on conflict (invoice_id) do update set decision = 'approved', entity_id = excluded.entity_id,
                                         participant_id = excluded.participant_id;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_pm_admin, 'role', 'authenticated')::text, true);
  -- P1: a line that does not say, says false, or says "true" as a string is priced for an
  -- unregistered provider: the registered price is refused.
  for r in select * from (values
      ('P1a not said', '{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":73.58}'),
      ('P1b false',    '{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":73.58,"provider_registered":false}'),
      ('P1c a string', '{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":73.58,"provider_registered":"true"}')
    ) v(label, line)
  loop
    begin
      perform public.pm_draft_ndia_claims(v_inv1, jsonb_build_array(r.line::jsonb));
      fails := fails || coalesce(format('[%s: an unregistered provider''s line was drafted at the registered price] ', r.label), '[ndis_unregistered_pricing_regression.sql:757 failure (message had a NULL part)]');
    exception when others then
      if sqlerrm is distinct from 'over_unregistered_price_cap:04_104_0125_6_1:58.86' then
        fails := fails || coalesce(format('[%s: unexpected %s] ', r.label, sqlerrm), '[ndis_unregistered_pricing_regression.sql:760 failure (message had a NULL part)]');
      end if;
    end;
  end loop;
  -- P2: registered: drafted at the registered price, and the line says so.
  begin
    v_n := public.pm_draft_ndia_claims(v_inv1, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":73.58,"provider_registered":true}]');
    select provider_registered::text || '|' || price_cap_basis || '|' || price_cap::text into v_txt
      from public.pm_ndia_claims where invoice_id = v_inv1;
  exception when others then v_n := -1; v_txt := 'refused: ' || sqlerrm;
  end;
  if v_n is distinct from 1 or v_txt is distinct from 'true|registered|73.58' then
    fails := fails || coalesce(format('[P2 registered provider''s line: %s lines, %s] ', v_n, v_txt), '[ndis_unregistered_pricing_regression.sql:772 failure (message had a NULL part)]');
  end if;
  -- P3: unregistered at the unregistered price: drafted, stamped unregistered.
  begin
    v_n := public.pm_draft_ndia_claims(v_inv2, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":58.86}]');
    select provider_registered::text || '|' || price_cap_basis || '|' || price_cap::text into v_txt
      from public.pm_ndia_claims where invoice_id = v_inv2;
  exception when others then v_n := -1; v_txt := 'refused: ' || sqlerrm;
  end;
  if v_n is distinct from 1 or v_txt is distinct from 'false|unregistered|58.86' then
    fails := fails || coalesce(format('[P3 unregistered provider''s line: %s lines, %s] ', v_n, v_txt), '[ndis_unregistered_pricing_regression.sql:782 failure (message had a NULL part)]');
  end if;
  -- P4: delivered on 31 Dec 2026: the catalogue cap for everyone.
  begin
    v_n := public.pm_draft_ndia_claims(v_inv3, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2026-12-31","hours":1,"unit_price":73.58}]');
    select price_cap_basis into v_txt from public.pm_ndia_claims where invoice_id = v_inv3;
  exception when others then v_n := -1; v_txt := 'refused: ' || sqlerrm;
  end;
  if v_n is distinct from 1 or v_txt is distinct from 'not_differentiated' then
    fails := fails || coalesce(format('[P4 a line delivered before 1 Jan 2027: %s lines, basis %s] ', v_n, v_txt), '[ndis_unregistered_pricing_regression.sql:791 failure (message had a NULL part)]');
  end if;
  -- P5: a registered-only item from an unregistered provider is refused outright.
  begin
    perform public.pm_draft_ndia_claims(v_inv4, '[{"support_item_number":"01_801_0138_1_1","delivered_from":"2027-01-04","hours":1,"unit_price":10}]');
    fails := fails || coalesce('[P5 an unregistered provider''s registered-only SIL line was drafted] ', '[ndis_unregistered_pricing_regression.sql:796 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'registered_provider_only:01_801_0138_1_1' then
      fails := fails || coalesce(format('[P5 unexpected %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:799 failure (message had a NULL part)]');
    end if;
  end;
  -- P6: an exempt item keeps the catalogue cap for an unregistered provider.
  begin
    v_n := public.pm_draft_ndia_claims(v_inv4, '[{"support_item_number":"01_019_0120_1_1","delivered_from":"2027-01-04","hours":1,"unit_price":59.01}]');
    select price_cap_basis into v_txt from public.pm_ndia_claims where invoice_id = v_inv4;
  exception when others then v_n := -1; v_txt := 'refused: ' || sqlerrm;
  end;
  if v_n is distinct from 1 or v_txt is distinct from 'not_differentiated' then
    fails := fails || coalesce(format('[P6 exempt item on a PM line: %s lines, basis %s] ', v_n, v_txt), '[ndis_unregistered_pricing_regression.sql:809 failure (message had a NULL part)]');
  end if;
  -- P7: a remote line for an unregistered provider is capped at the unregistered remote amount.
  begin
    v_n := public.pm_draft_ndia_claims(v_inv5, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":82.40,"geography":"remote"}]');
    select price_cap_basis || '|' || price_cap::text into v_txt from public.pm_ndia_claims where invoice_id = v_inv5;
  exception when others then v_n := -1; v_txt := 'refused: ' || sqlerrm;
  end;
  if v_n is distinct from 1 or v_txt is distinct from 'unregistered|82.40' then
    fails := fails || coalesce(format('[P7 remote unregistered PM line: %s lines, %s] ', v_n, v_txt), '[ndis_unregistered_pricing_regression.sql:818 failure (message had a NULL part)]');
  end if;
  -- P8: a line cannot say "registered" for a provider recorded as unregistered.
  reset role;
  update public.pm_invoice_reviews set provider_id = v_unreg_provider where invoice_id = v_inv6;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.pm_draft_ndia_claims(v_inv6, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":73.58,"provider_registered":true}]');
    fails := fails || coalesce('[P8 a provider recorded as unregistered was claimed at the registered price] ', '[ndis_unregistered_pricing_regression.sql:826 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'provider_recorded_unregistered:04_104_0125_6_1' then
      fails := fails || coalesce(format('[P8 unexpected %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:829 failure (message had a NULL part)]');
    end if;
  end;
  -- P9: only a recorded "registered" (or no status) lets a line say registered.
  reset role;
  update public.pm_invoice_reviews set provider_id = v_susp_provider where invoice_id = v_inv7;
  update public.pm_invoice_reviews set provider_id = v_reg_provider where invoice_id = v_inv8;
  perform set_config('role', 'authenticated', true);
  begin
    perform public.pm_draft_ndia_claims(v_inv7, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":73.58,"provider_registered":true}]');
    fails := fails || coalesce('[P9 a suspended provider was claimed at the registered price] ', '[ndis_unregistered_pricing_regression.sql:839 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'provider_recorded_unregistered:04_104_0125_6_1' then
      fails := fails || coalesce(format('[P9 unexpected %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:842 failure (message had a NULL part)]');
    end if;
  end;
  begin
    v_n := public.pm_draft_ndia_claims(v_inv8, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":73.58,"provider_registered":true}]');
  exception when others then v_n := -1; v_txt := sqlerrm;
  end;
  if v_n is distinct from 1 then
    fails := fails || coalesce(format('[P9b a provider recorded as registered was refused the registered price: %s] ', v_txt), '[ndis_unregistered_pricing_regression.sql:850 failure (message had a NULL part)]');
  end if;
  -- P10: a line spanning 1 Jan 2027 is capped by its stricter day.
  begin
    perform public.pm_draft_ndia_claims(v_inv9, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2026-12-30","delivered_to":"2027-01-02","hours":1,"unit_price":73.58}]');
    fails := fails || coalesce('[P10 a PM line spanning 1 Jan 2027 got the registered price for an unregistered provider] ', '[ndis_unregistered_pricing_regression.sql:855 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'over_unregistered_price_cap:04_104_0125_6_1:58.86' then
      fails := fails || coalesce(format('[P10 unexpected %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:858 failure (message had a NULL part)]');
    end if;
  end;
  reset role; perform set_config('request.jwt.claims', '', true);

  -- ---- S: surface ------------------------------------------------------------------------------
  foreach v_txt in array array['claim_registration_group_missing', 'tenant_registration_group_removed',
                               'tenant_registration_group_set', 'claim_pricing_region_set'] loop
    if not (v_txt = any (public.audit_server_only_actions())) then
      fails := fails || coalesce(format('[S1 %s is not a server-only audit action] ', v_txt), '[ndis_unregistered_pricing_regression.sql:867 failure (message had a NULL part)]');
    end if;
  end loop;
  if has_function_privilege('anon', 'public.ndis_price_limit(text, text, date, boolean)', 'execute')
     or has_function_privilege('anon', 'public.set_tenant_registration_group(uuid, text, date, date, text)', 'execute')
     or has_function_privilege('authenticated', 'public.ndis_provider_registered_for(uuid, text, date)', 'execute')
     or has_function_privilege('anon', 'public.ndis_claim_price_limit_preview(text, text, date)', 'execute')
     or has_function_privilege('anon', 'public.list_ndis_registration_groups()', 'execute')
     or has_function_privilege('authenticated', 'public.tg_ndis_claims_registration_recheck()', 'execute')
     or has_table_privilege('authenticated', 'ndis.papl_unregistered_amounts', 'select')
     or has_table_privilege('authenticated', 'public.tenant_registration_groups', 'insert')
     or has_table_privilege('authenticated', 'public.tenant_registration_groups', 'update')
     or has_table_privilege('authenticated', 'public.tenant_registration_groups', 'delete') then
    fails := fails || coalesce('[S2 a client role can reach a function or table it must not] ', '[ndis_unregistered_pricing_regression.sql:880 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'NDIS UNREGISTERED PRICING REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'ndis unregistered pricing regression: all checks passed';
end $$;

rollback;
