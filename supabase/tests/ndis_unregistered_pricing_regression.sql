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
  v_pm uuid; v_pm_admin uuid; v_inv1 uuid; v_inv2 uuid; v_inv3 uuid; v_inv4 uuid;
begin
  -- ---- D: the reference data -------------------------------------------------------------------
  select count(*) filter (where not registered_only), count(*) filter (where registered_only)
    into v_n, v_n2
    from ndis.papl_unregistered_amounts where effective_from = date '2027-01-01';
  if v_n is distinct from 69 or v_n2 is distinct from 38 then
    fails := fails || coalesce(format('[D1 expected 69 lower and 38 registered-only items from 1 Jan 2027, got %s and %s] ', v_n, v_n2), '[ndis_unregistered_pricing_regression.sql:31 failure (message had a NULL part)]');
  end if;
  if exists (select 1 from ndis.papl_unregistered_amounts where effective_from < date '2027-01-01') then
    fails := fails || coalesce('[D2 an unregistered amount starts before 1 Jan 2027] ', '[ndis_unregistered_pricing_regression.sql:34 failure (message had a NULL part)]');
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
    fails := fails || coalesce(format('[D3 %s lower amounts are missing from the catalogue, above the registered cap or outside categories 01/04] ', v_n), '[ndis_unregistered_pricing_regression.sql:48 failure (message had a NULL part)]');
  end if;
  -- The percentages the NDIA announced: 6% lower in category 01, 20% lower in category 04 (rounded).
  select count(*) into v_n
    from ndis.papl_unregistered_amounts a
   where not a.registered_only
     and abs(a.price_national / a.registered_national
             - case split_part(a.item_number, '_', 1) when '01' then 0.94 else 0.80 end) > 0.005;
  if v_n is distinct from 0 then
    fails := fails || coalesce(format('[D4 %s lower amounts are not 6%% (01) or 20%% (04) below the registered amount] ', v_n), '[ndis_unregistered_pricing_regression.sql:57 failure (message had a NULL part)]');
  end if;
  -- Exempt: home and yard (0120), group activities (0136), therapy (0128), nursing (0114), and the
  -- SIL items of group 0115.
  if exists (select 1 from ndis.papl_unregistered_amounts
              where registration_group in ('0120', '0136', '0128', '0114')
                 or item_number in ('01_801_0115_1_1', '01_811_0115_1_1', '01_832_0115_1_1')) then
    fails := fails || coalesce('[D5 an exempt support (home and yard, group, therapy, nursing or SIL) has an unregistered amount] ', '[ndis_unregistered_pricing_regression.sql:64 failure (message had a NULL part)]');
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
        r.label, v_cap, v_reg, v_basis, coalesce(r.want_cap::text, 'catalogue'), r.want_basis), '[ndis_unregistered_pricing_regression.sql:96 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[F8 exempt %s item %s: cap %s basis %s] ', r.registration_group, r.item_number, v_cap, v_basis), '[ndis_unregistered_pricing_regression.sql:110 failure (message had a NULL part)]');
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
      (select cap from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'very_remote', date '2027-01-04', false))), '[ndis_unregistered_pricing_regression.sql:128 failure (message had a NULL part)]');
  end if;
  -- F10: an amount with an end date stops applying after it.
  update ndis.papl_unregistered_amounts set effective_to = date '2027-01-31'
   where item_number = 'ZZ_UNR_0107_1_1';
  if (select basis from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'remote', date '2027-02-01', false)) is distinct from 'not_differentiated'
     or (select cap from public.ndis_price_limit('ZZ_UNR_0107_1_1', 'remote', date '2027-02-01', false)) is distinct from 70 then
    fails := fails || coalesce('[F10 an unregistered amount still applied after its end date] ', '[ndis_unregistered_pricing_regression.sql:135 failure (message had a NULL part)]');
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

  -- The organisation holds 0107 (daily personal activities) and 0138 from 1 Jul 2026; not 0125 or 0133.
  insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from) values
    (v_tenant, '0107', date '2026-07-01');
  -- The pending (unverified) organisation holds 0107 on paper only.
  insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from) values
    (v_unverified, '0107', date '2026-07-01');

  -- ---- R: registered for a group, on a date ---------------------------------------------------
  if not public.ndis_provider_registered_for(v_tenant, '0107', v_after) then
    fails := fails || coalesce('[R1 a verified organisation holding 0107 was not registered for it] ', '[ndis_unregistered_pricing_regression.sql:177 failure (message had a NULL part)]'); end if;
  if public.ndis_provider_registered_for(v_tenant, '0125', v_after) then
    fails := fails || coalesce('[R2 registered for a group it does not hold] ', '[ndis_unregistered_pricing_regression.sql:179 failure (message had a NULL part)]'); end if;
  if public.ndis_provider_registered_for(v_tenant, '0107', date '2026-06-30') then
    fails := fails || coalesce('[R3 registered for 0107 before the group started] ', '[ndis_unregistered_pricing_regression.sql:181 failure (message had a NULL part)]'); end if;
  if public.ndis_provider_registered_for(v_unverified, '0107', v_after) then
    fails := fails || coalesce('[R4 an unverified registration counted as registered] ', '[ndis_unregistered_pricing_regression.sql:183 failure (message had a NULL part)]'); end if;
  insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from, registered_to)
  values (v_other, '0133', date '2026-07-01', date '2027-01-10');
  if not public.ndis_provider_registered_for(v_other, '0133', date '2027-01-10')
     or public.ndis_provider_registered_for(v_other, '0133', date '2027-01-11') then
    fails := fails || coalesce('[R5 a group period ending 10 Jan 2027 was read wrongly on 10/11 Jan] ', '[ndis_unregistered_pricing_regression.sql:188 failure (message had a NULL part)]'); end if;
  if public.ndis_provider_registered_for(v_other, '0107', v_after) then
    fails := fails || coalesce('[R6 another organisation''s group counted] ', '[ndis_unregistered_pricing_regression.sql:190 failure (message had a NULL part)]'); end if;
  begin
    insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from)
    values (v_other, '0133', date '2027-01-05');
    fails := fails || coalesce('[R7 two overlapping periods for one group were accepted] ', '[ndis_unregistered_pricing_regression.sql:194 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[G1 held group: cap %s basis %s verified %s] ', v_cap, v_basis, v_verified), '[ndis_unregistered_pricing_regression.sql:206 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G1 a registered provider was refused the registered price: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:209 failure (message had a NULL part)]');
  end;

  -- G2: a group it does not hold: the registered price is refused, and the message says why.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '04_104_0125_6_1', 1, 73.58, 73.58, current_date, 'draft', v_after);
    fails := fails || coalesce('[G2 a provider not registered for 0125 was paid the registered price] ', '[ndis_unregistered_pricing_regression.sql:217 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%not registered for registration group 0125%' then
      fails := fails || coalesce(format('[G2 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:220 failure (message had a NULL part)]');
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
      v_cap, v_reg, public.ndis_price_cap('04_104_0125_6_1', 'national', v_after), v_basis, v_verified), '[ndis_unregistered_pricing_regression.sql:233 failure (message had a NULL part)]');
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
      fails := fails || coalesce(format('[G4 exempt item: basis %s cap %s] ', v_basis, v_cap), '[ndis_unregistered_pricing_regression.sql:245 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G4 an exempt item was refused its catalogue cap: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:248 failure (message had a NULL part)]');
  end;

  -- G5: the same claim moved to 31 Dec 2026 is priced at the catalogue cap again (by service date).
  update public.ndis_claims set supports_delivered_from = date '2026-12-31' where id = v_id2
  returning price_cap_at_claim, price_cap_basis into v_cap, v_basis;
  if v_basis is distinct from 'not_differentiated'
     or v_cap is distinct from public.ndis_price_cap('04_104_0125_6_1', 'national', date '2026-12-31') then
    fails := fails || coalesce(format('[G5 a support delivered on 31 Dec 2026 was not at the catalogue cap: %s %s] ', v_cap, v_basis), '[ndis_unregistered_pricing_regression.sql:256 failure (message had a NULL part)]');
  end if;
  update public.ndis_claims set supports_delivered_from = v_after where id = v_id2;

  -- G6: an item only a registered provider may claim is refused when the group is not held.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '01_801_0138_1_1', 1, 50, 50, current_date, 'draft', v_after);
    fails := fails || coalesce('[G6 a registered-only SIL item was claimed without its registration group] ', '[ndis_unregistered_pricing_regression.sql:265 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Only a provider registered%0138%' then
      fails := fails || coalesce(format('[G6 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:268 failure (message had a NULL part)]');
    end if;
  end;

  -- G7: the stamps cannot be written around: writing either one alone is recomputed.
  update public.ndis_claims set price_cap_basis = 'registered' where id = v_id2
  returning price_cap_basis, price_cap_at_claim into v_basis, v_cap;
  if v_basis is distinct from 'unregistered' or v_cap is distinct from v_reg then
    fails := fails || coalesce(format('[G7 a written basis survived: basis %s cap %s] ', v_basis, v_cap), '[ndis_unregistered_pricing_regression.sql:276 failure (message had a NULL part)]');
  end if;
  update public.ndis_claims set price_cap_at_claim = 999 where id = v_id2
  returning price_cap_basis, price_cap_at_claim into v_basis, v_cap;
  if v_basis is distinct from 'unregistered' or v_cap is distinct from v_reg then
    fails := fails || coalesce(format('[G7b a written cap survived: basis %s cap %s] ', v_basis, v_cap), '[ndis_unregistered_pricing_regression.sql:281 failure (message had a NULL part)]');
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
    fails := fails || coalesce(format('[W1 warn mode: verified %s basis %s note %s] ', v_verified, v_basis, v_note), '[ndis_unregistered_pricing_regression.sql:300 failure (message had a NULL part)]');
  end if;
  if not exists (select 1 from public.audit_logs a where a.entity_id = v_id and a.action = 'claim_priced_above_recommended_max'
                    and a.new_data ->> 'price_cap_basis' = 'unregistered') then
    fails := fails || coalesce('[W2 the above-cap audit row does not say the cap was the unregistered one] ', '[ndis_unregistered_pricing_regression.sql:304 failure (message had a NULL part)]');
  end if;
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                  claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '01_802_0138_1_1', 1, 50, 50, current_date, 'draft', v_after)
  returning id, price_cap_verified, evidence_note, price_cap_basis into v_id, v_verified, v_note, v_basis;
  if coalesce(v_verified, true) or v_basis is distinct from 'registered_only'
     or position('registration group 0138' in coalesce(v_note, '')) = 0
     or not exists (select 1 from public.audit_logs a where a.entity_id = v_id and a.action = 'claim_registration_group_missing') then
    fails := fails || coalesce(format('[W3 warn mode, registered-only item: verified %s basis %s note %s] ', v_verified, v_basis, v_note), '[ndis_unregistered_pricing_regression.sql:313 failure (message had a NULL part)]');
  end if;
  -- Re-saving does not add the note twice.
  update public.ndis_claims set unit_price = 50 where id = v_id returning evidence_note into v_note;
  if coalesce((length(v_note) - length(replace(v_note, 'registration group 0138', ''))) / length('registration group 0138'), 0) <> 1 then
    fails := fails || coalesce(format('[W4 the registered-only note was added again on re-save: %s] ', v_note), '[ndis_unregistered_pricing_regression.sql:318 failure (message had a NULL part)]');
  end if;
  update public.claim_gate_config set price_cap_mode = 'enforce' where tenant_id = v_tenant;

  -- ---- A: recording registration groups --------------------------------------------------------
  perform set_config('role', 'authenticated', true);

  -- A1: a company admin cannot record a group, even for their own organisation.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.set_tenant_registration_group(v_tenant, '0125', date '2026-07-01');
    fails := fails || coalesce('[A1 a company admin recorded its own registration group] ', '[ndis_unregistered_pricing_regression.sql:329 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  -- A2: nor write the table directly.
  begin
    insert into public.tenant_registration_groups (tenant_id, registration_group, registered_from)
    values (v_tenant, '0125', date '2026-07-01');
    fails := fails || coalesce('[A2 a company admin inserted a registration group directly] ', '[ndis_unregistered_pricing_regression.sql:335 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  begin
    update public.tenant_registration_groups set registered_from = date '2020-01-01' where tenant_id = v_tenant;
    get diagnostics v_n = row_count;
    if v_n <> 0 then fails := fails || coalesce('[A2b a company admin updated a registration group directly] ', '[ndis_unregistered_pricing_regression.sql:340 failure (message had a NULL part)]'); end if;
  exception when insufficient_privilege then null; end;
  -- A3: it can read its own organisation's groups, and only those.
  select count(*) into v_n from public.tenant_registration_groups where tenant_id = v_tenant;
  select count(*) into v_n2 from public.tenant_registration_groups where tenant_id in (v_other, v_unverified);
  if v_n <> 1 or v_n2 <> 0 then
    fails := fails || coalesce(format('[A3 a company admin sees %s own and %s other organisations'' groups (want 1 and 0)] ', v_n, v_n2), '[ndis_unregistered_pricing_regression.sql:346 failure (message had a NULL part)]');
  end if;
  -- A4: the internal registration check is not callable by a signed-in user.
  begin
    perform public.ndis_provider_registered_for(v_other, '0133', v_after);
    fails := fails || coalesce('[A4 a signed-in user called ndis_provider_registered_for] ', '[ndis_unregistered_pricing_regression.sql:351 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  -- A5: the cap lookup is: it reads reference data only.
  if (select cap from public.ndis_price_limit('04_104_0125_6_1', 'national', date '2027-01-04', false)) is distinct from 58.86 then
    fails := fails || coalesce('[A5 ndis_price_limit gave a signed-in user the wrong cap] ', '[ndis_unregistered_pricing_regression.sql:355 failure (message had a NULL part)]');
  end if;

  -- A6: Protector & Care records 0125 from 1 Jul 2026; audited.
  perform set_config('request.jwt.claims', json_build_object('sub', v_platform, 'role', 'authenticated')::text, true);
  v_grp := public.set_tenant_registration_group(v_tenant, ' 0125 ', date '2026-07-01', null, 'Certificate checked'); perform set_config('role', 'postgres', true); -- audit_logs is read as the owner: RLS hides other organisations' rows
  if not exists (select 1 from public.audit_logs a where a.entity_id = v_grp and a.action = 'tenant_registration_group_set'
                    and a.tenant_id = v_tenant and a.new_data ->> 'registration_group' = '0125') then
    fails := fails || coalesce('[A6 recording a registration group was not audited] ', '[ndis_unregistered_pricing_regression.sql:363 failure (message had a NULL part)]');
  end if; perform set_config('role', 'authenticated', true);
  -- A7: bad input is refused.
  for r in select * from (values ('A7a not four digits', '125', date '2026-07-01', null::date),
                                 ('A7b ends before it starts', '0133', date '2027-02-01', date '2027-01-01'),
                                 ('A7c overlaps', '0125', date '2026-09-01', null::date)) v(label, g, f, t)
  loop
    begin
      perform public.set_tenant_registration_group(v_tenant, r.g, r.f, r.t);
      fails := fails || coalesce(format('[%s: accepted] ', r.label), '[ndis_unregistered_pricing_regression.sql:372 failure (message had a NULL part)]');
    exception when others then null; end;
  end loop;
  -- A8: recording the same start again updates that period (an end date), audited with the old one.
  perform public.set_tenant_registration_group(v_tenant, '0125', date '2026-07-01', date '2030-06-30'); perform set_config('role', 'postgres', true); -- audit_logs is read as the owner: RLS hides other organisations' rows
  if (select registered_to from public.tenant_registration_groups where id = v_grp) is distinct from date '2030-06-30'
     or not exists (select 1 from public.audit_logs a where a.entity_id = v_grp and a.action = 'tenant_registration_group_set'
                       and a.old_data ->> 'registered_to' is null and a.old_data ->> 'registration_group' = '0125'
                       and a.new_data ->> 'registered_to' = '2030-06-30') then
    fails := fails || coalesce('[A8 correcting a period did not update it or was not audited with the old value] ', '[ndis_unregistered_pricing_regression.sql:381 failure (message had a NULL part)]');
  end if; perform set_config('role', 'authenticated', true);
  -- A9: remove (a record made in error), audited; then record 0138 for the SIL checks.
  v_id := public.set_tenant_registration_group(v_tenant, '0133', date '2026-07-01');
  perform public.remove_tenant_registration_group(v_id); perform set_config('role', 'postgres', true); -- audit_logs is read as the owner: RLS hides other organisations' rows
  if exists (select 1 from public.tenant_registration_groups where id = v_id)
     or not exists (select 1 from public.audit_logs a where a.entity_id = v_id and a.action = 'tenant_registration_group_removed'
                       and a.old_data ->> 'registration_group' = '0133') then
    fails := fails || coalesce('[A9 removing a registration group did not remove it, or was not audited] ', '[ndis_unregistered_pricing_regression.sql:389 failure (message had a NULL part)]');
  end if; perform set_config('role', 'authenticated', true);
  perform public.set_tenant_registration_group(v_tenant, '0138', date '2026-07-01');

  -- A10: a company admin cannot remove one either.
  perform set_config('request.jwt.claims', json_build_object('sub', v_other_admin, 'role', 'authenticated')::text, true);
  begin
    perform public.remove_tenant_registration_group(v_grp);
    fails := fails || coalesce('[A10 a company admin removed a registration group] ', '[ndis_unregistered_pricing_regression.sql:397 failure (message had a NULL part)]');
  exception when insufficient_privilege then null; end;
  reset role; perform set_config('request.jwt.claims', '', true);

  -- ---- G (continued): after the groups are recorded --------------------------------------------
  -- G9: the claim made while 0125 was not recorded is re-saved at the registered price: accepted.
  begin
    update public.ndis_claims set unit_price = 73.58, total = 73.58 where id = v_id2
    returning price_cap_basis, price_cap_at_claim into v_basis, v_cap;
    if v_basis is distinct from 'registered'
       or v_cap is distinct from public.ndis_price_cap('04_104_0125_6_1', 'national', v_after) then
      fails := fails || coalesce(format('[G9 after 0125 was recorded: basis %s cap %s] ', v_basis, v_cap), '[ndis_unregistered_pricing_regression.sql:408 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G9 a backdated registration group did not lift the cap on a draft claim: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:411 failure (message had a NULL part)]');
  end;
  -- G10: the submitted claim keeps the answer it was made with.
  update public.ndis_claims set unit_price = unit_price where id = v_lock returning price_cap_basis into v_basis;
  if v_basis is distinct from 'unregistered' then
    fails := fails || coalesce(format('[G10 a submitted claim was repriced by a later registration record: %s] ', v_basis), '[ndis_unregistered_pricing_regression.sql:416 failure (message had a NULL part)]');
  end if;
  -- G11: with 0138 recorded, the SIL item is claimable at its registered cap.
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '01_801_0138_1_1', 1, 50, 50, current_date, 'draft', v_after)
    returning price_cap_basis into v_basis;
    if v_basis is distinct from 'registered' then
      fails := fails || coalesce(format('[G11 SIL item with its group recorded: basis %s] ', v_basis), '[ndis_unregistered_pricing_regression.sql:425 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce(format('[G11 a registered SIL provider was refused: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:428 failure (message had a NULL part)]');
  end;
  -- G12: a registration group that ends before the service date no longer counts.
  update public.tenant_registration_groups set registered_to = v_after - 1 where id = v_grp;
  begin
    insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total,
                                    claim_date, status, supports_delivered_from)
    values (v_tenant, v_client, '04_106_0125_6_1', 1, public.ndis_price_cap('04_106_0125_6_1', 'national', v_after),
            public.ndis_price_cap('04_106_0125_6_1', 'national', v_after), current_date, 'draft', v_after);
    fails := fails || coalesce('[G12 a group that had ended still gave the registered price] ', '[ndis_unregistered_pricing_regression.sql:437 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce(format('[G12 unexpected refusal: %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:440 failure (message had a NULL part)]');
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
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, participant_id, entity_id, decision)
  select v_tenant, i, v_client, v_pm, 'approved' from unnest(array[v_inv1, v_inv2, v_inv3, v_inv4]) i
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
      fails := fails || coalesce(format('[%s: an unregistered provider''s line was drafted at the registered price] ', r.label), '[ndis_unregistered_pricing_regression.sql:481 failure (message had a NULL part)]');
    exception when others then
      if sqlerrm is distinct from 'over_unregistered_price_cap:04_104_0125_6_1:58.86' then
        fails := fails || coalesce(format('[%s: unexpected %s] ', r.label, sqlerrm), '[ndis_unregistered_pricing_regression.sql:484 failure (message had a NULL part)]');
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
    fails := fails || coalesce(format('[P2 registered provider''s line: %s lines, %s] ', v_n, v_txt), '[ndis_unregistered_pricing_regression.sql:496 failure (message had a NULL part)]');
  end if;
  -- P3: unregistered at the unregistered price: drafted, stamped unregistered.
  begin
    v_n := public.pm_draft_ndia_claims(v_inv2, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2027-01-04","hours":1,"unit_price":58.86}]');
    select provider_registered::text || '|' || price_cap_basis || '|' || price_cap::text into v_txt
      from public.pm_ndia_claims where invoice_id = v_inv2;
  exception when others then v_n := -1; v_txt := 'refused: ' || sqlerrm;
  end;
  if v_n is distinct from 1 or v_txt is distinct from 'false|unregistered|58.86' then
    fails := fails || coalesce(format('[P3 unregistered provider''s line: %s lines, %s] ', v_n, v_txt), '[ndis_unregistered_pricing_regression.sql:506 failure (message had a NULL part)]');
  end if;
  -- P4: delivered on 31 Dec 2026: the catalogue cap for everyone.
  begin
    v_n := public.pm_draft_ndia_claims(v_inv3, '[{"support_item_number":"04_104_0125_6_1","delivered_from":"2026-12-31","hours":1,"unit_price":73.58}]');
    select price_cap_basis into v_txt from public.pm_ndia_claims where invoice_id = v_inv3;
  exception when others then v_n := -1; v_txt := 'refused: ' || sqlerrm;
  end;
  if v_n is distinct from 1 or v_txt is distinct from 'not_differentiated' then
    fails := fails || coalesce(format('[P4 a line delivered before 1 Jan 2027: %s lines, basis %s] ', v_n, v_txt), '[ndis_unregistered_pricing_regression.sql:515 failure (message had a NULL part)]');
  end if;
  -- P5: a registered-only item from an unregistered provider is refused outright.
  begin
    perform public.pm_draft_ndia_claims(v_inv4, '[{"support_item_number":"01_801_0138_1_1","delivered_from":"2027-01-04","hours":1,"unit_price":10}]');
    fails := fails || coalesce('[P5 an unregistered provider''s registered-only SIL line was drafted] ', '[ndis_unregistered_pricing_regression.sql:520 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm is distinct from 'registered_provider_only:01_801_0138_1_1' then
      fails := fails || coalesce(format('[P5 unexpected %s] ', sqlerrm), '[ndis_unregistered_pricing_regression.sql:523 failure (message had a NULL part)]');
    end if;
  end;
  -- P6: an exempt item keeps the catalogue cap for an unregistered provider.
  begin
    v_n := public.pm_draft_ndia_claims(v_inv4, '[{"support_item_number":"01_019_0120_1_1","delivered_from":"2027-01-04","hours":1,"unit_price":59.01}]');
    select price_cap_basis into v_txt from public.pm_ndia_claims where invoice_id = v_inv4;
  exception when others then v_n := -1; v_txt := 'refused: ' || sqlerrm;
  end;
  if v_n is distinct from 1 or v_txt is distinct from 'not_differentiated' then
    fails := fails || coalesce(format('[P6 exempt item on a PM line: %s lines, basis %s] ', v_n, v_txt), '[ndis_unregistered_pricing_regression.sql:533 failure (message had a NULL part)]');
  end if;
  reset role; perform set_config('request.jwt.claims', '', true);

  -- ---- S: surface ------------------------------------------------------------------------------
  foreach v_txt in array array['claim_registration_group_missing', 'tenant_registration_group_removed',
                               'tenant_registration_group_set', 'claim_pricing_region_set'] loop
    if not (v_txt = any (public.audit_server_only_actions())) then
      fails := fails || coalesce(format('[S1 %s is not a server-only audit action] ', v_txt), '[ndis_unregistered_pricing_regression.sql:541 failure (message had a NULL part)]');
    end if;
  end loop;
  if has_function_privilege('anon', 'public.ndis_price_limit(text, text, date, boolean)', 'execute')
     or has_function_privilege('anon', 'public.set_tenant_registration_group(uuid, text, date, date, text)', 'execute')
     or has_function_privilege('authenticated', 'public.ndis_provider_registered_for(uuid, text, date)', 'execute')
     or has_table_privilege('authenticated', 'ndis.papl_unregistered_amounts', 'select')
     or has_table_privilege('authenticated', 'public.tenant_registration_groups', 'insert')
     or has_table_privilege('authenticated', 'public.tenant_registration_groups', 'update')
     or has_table_privilege('authenticated', 'public.tenant_registration_groups', 'delete') then
    fails := fails || coalesce('[S2 a client role can reach a function or table it must not] ', '[ndis_unregistered_pricing_regression.sql:551 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'NDIS UNREGISTERED PRICING REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'ndis unregistered pricing regression: all checks passed';
end $$;

rollback;
