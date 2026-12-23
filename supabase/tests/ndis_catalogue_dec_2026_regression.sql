-- 20261223195500_ndis_catalogue_dec_2026: ndis.papl_catalogue matches the NDIA's support catalogue 2026-27 workbook
-- (v1.2_2, linked from the NDIS support catalogue page on 23 December 2026). Runs in CI against a database built from
-- migrations; everything is rolled back.
--
-- Pins:
--   V   the four items repriced from 1 December 2026 (01_004_0107_1_1, 01_016_0104_1_1, 01_019_0120_1_1,
--       01_020_0120_1_1): the 1 July amounts up to 30 November, the new amounts from 1 December, in all three regions;
--       each has exactly its two versions, the first ending 30 November
--   G   the claim gate (enforce) prices them by the day the support was delivered: a claim at the new cap passes on
--       1 December and is refused on 30 November; one cent over the new cap is refused on 1 December. (The claim is
--       written for today and then moved to those days: the claim window is checked on INSERT only and the price cap
--       on every write, so the probe does not expire when 1 December 2026 leaves the 90-day window.)
--   F   every field of every row of the table: an md5 of the whole table matches the workbook (the generator,
--       scripts/gen-ndis-catalogue-update.py, computes the same value; re-pin it when the catalogue is next loaded)
--   N   the 22 new group 0138 '_ADL' items start on 1 October 2026 and are open-ended; none is in effect the day before
--   L   the 19 legacy items are in, with their published end dates: in effect on the end date, not the day after
--   T   in effect on 23 December 2026: 1,017 items, national amounts summing $192,185.20, which is the workbook exactly
--   O   no item has two versions in effect on the same day, and no version ends before it starts
--   B   the 'Bereavement' row is as the NDIA publishes it
--   U   the catalogue is still closed to client roles (anon and authenticated read nothing directly)

\set ON_ERROR_STOP on
begin;

do $$
declare
  fails text := ''; n int; s numeric; r record; v_tenant uuid; v_client uuid; v_cap numeric; v_claim uuid; f text;
begin
  -- ---- V: the four repriced items, all three regions -------------------------------------------------------------
  for r in select * from (values
      ('01_004_0107_1_1', 61.16, 85.62, 91.74, 65.73, 92.02, 98.6),
      ('01_016_0104_1_1', 61.16, 85.62, 91.74, 65.73, 92.02, 98.6),
      ('01_019_0120_1_1', 59.01, 82.61, 88.52, 63.42, 88.79, 95.13),
      ('01_020_0120_1_1', 60.1, 84.14, 90.15, 64.59, 90.43, 96.89)
    ) v(item, n_old, r_old, vr_old, n_new, r_new, vr_new)
  loop
    if public.ndis_price_cap(r.item, 'national', date '2026-11-30') is distinct from r.n_old
       or public.ndis_price_cap(r.item, 'remote', date '2026-11-30') is distinct from r.r_old
       or public.ndis_price_cap(r.item, 'very_remote', date '2026-11-30') is distinct from r.vr_old then
      fails := fails || coalesce('[V1 ' || r.item || ' on 30 Nov 2026 is not ' || r.n_old || '/' || r.r_old || '/' || r.vr_old || '] ', '[ndis_catalogue_dec_2026_regression.sql:34 failure (message had a NULL part)]');
    end if;
    if public.ndis_price_cap(r.item, 'national', date '2026-12-01') is distinct from r.n_new
       or public.ndis_price_cap(r.item, 'remote', date '2026-12-01') is distinct from r.r_new
       or public.ndis_price_cap(r.item, 'very_remote', date '2026-12-01') is distinct from r.vr_new then
      fails := fails || coalesce('[V2 ' || r.item || ' from 1 Dec 2026 is not ' || r.n_new || '/' || r.r_new || '/' || r.vr_new || '] ', '[ndis_catalogue_dec_2026_regression.sql:39 failure (message had a NULL part)]');
    end if;
    if public.ndis_price_cap(r.item, 'national', date '2026-07-01') is distinct from r.n_old then
      fails := fails || coalesce('[V3 ' || r.item || ' on 1 Jul 2026 lost its first amount] ', '[ndis_catalogue_dec_2026_regression.sql:42 failure (message had a NULL part)]');
    end if;
    select count(*) into n from ndis.papl_catalogue c where c.item_number = r.item;
    if n <> 2 then
      fails := fails || coalesce('[V4 ' || r.item || ' has ' || n || ' versions, not 2] ', '[ndis_catalogue_dec_2026_regression.sql:46 failure (message had a NULL part)]');
    end if;
    select count(*) into n from ndis.papl_catalogue c
     where c.item_number = r.item and c.effective_from = date '2026-07-01' and c.effective_to = date '2026-11-30';
    if n <> 1 then
      fails := fails || coalesce('[V5 ' || r.item || '''s 1 July version does not end on 30 Nov 2026] ', '[ndis_catalogue_dec_2026_regression.sql:51 failure (message had a NULL part)]');
    end if;
  end loop;

  -- ---- G: the claim gate prices by the day of delivery -----------------------------------------------------------
  insert into public.tenants (name, slug, plan)
  values ('Catalogue Dec Co', 'cd-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_tenant;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (v_tenant, 'ndis', 'registered', now());
  insert into public.claim_gate_config (tenant_id, price_cap_mode) values (v_tenant, 'enforce')
  on conflict (tenant_id) do update set price_cap_mode = 'enforce';
  insert into public.locations (tenant_id, name, suburb, state, postcode, is_active)
  values (v_tenant, 'Head office', 'Sydney', 'NSW', '2000', true);
  insert into public.clients (tenant_id, name, segment, status, city, state, zip_code)
  values (v_tenant, 'CD Sydney', 'ndis', 'active', 'Sydney', 'NSW', '2000') returning id into v_client;

  -- Today's claim, well under any cap; then moved to the boundary days and prices.
  insert into public.ndis_claims (tenant_id, client_id, support_item_number, quantity, unit_price, total, claim_date, status, supports_delivered_from)
  values (v_tenant, v_client, '01_004_0107_1_1', 1, 1.00, 1.00, current_date, 'draft', current_date)
  returning id into v_claim;
  begin
    update public.ndis_claims set unit_price = 65.73, total = 65.73, claim_date = date '2026-12-01', supports_delivered_from = date '2026-12-01'
     where id = v_claim returning price_cap_at_claim into v_cap;
    if v_cap is distinct from 65.73 then
      fails := fails || coalesce('[G1 the claim of 1 Dec 2026 was capped at ' || v_cap || ', not 65.73] ', '[ndis_catalogue_dec_2026_regression.sql:75 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce('[G1 a claim at the new cap on 1 Dec 2026 was refused: ' || sqlerrm || '] ', '[ndis_catalogue_dec_2026_regression.sql:78 failure (message had a NULL part)]');
  end;
  begin
    update public.ndis_claims set unit_price = 65.73, total = 65.73, claim_date = date '2026-11-30', supports_delivered_from = date '2026-11-30'
     where id = v_claim;
    fails := fails || coalesce('[G2 a claim at the new cap for 30 Nov 2026 was accepted] ', '[ndis_catalogue_dec_2026_regression.sql:83 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce('[G2 refused for another reason: ' || sqlerrm || '] ', '[ndis_catalogue_dec_2026_regression.sql:86 failure (message had a NULL part)]');
    end if;
  end;
  begin
    update public.ndis_claims set unit_price = 65.74, total = 65.74, claim_date = date '2026-12-01', supports_delivered_from = date '2026-12-01'
     where id = v_claim;
    fails := fails || coalesce('[G3 a claim one cent over the new cap was accepted] ', '[ndis_catalogue_dec_2026_regression.sql:92 failure (message had a NULL part)]');
  exception when others then
    if sqlerrm not like 'Price cap exceeded%' then
      fails := fails || coalesce('[G3 refused for another reason: ' || sqlerrm || '] ', '[ndis_catalogue_dec_2026_regression.sql:95 failure (message had a NULL part)]');
    end if;
  end;
  begin
    update public.ndis_claims set unit_price = 61.16, total = 61.16, claim_date = date '2026-11-30', supports_delivered_from = date '2026-11-30'
     where id = v_claim returning price_cap_at_claim into v_cap;
    if v_cap is distinct from 61.16 then
      fails := fails || coalesce('[G4 the claim of 30 Nov 2026 was capped at ' || v_cap || ', not 61.16] ', '[ndis_catalogue_dec_2026_regression.sql:102 failure (message had a NULL part)]');
    end if;
  exception when others then
    fails := fails || coalesce('[G4 a claim at the old cap on 30 Nov 2026 was refused: ' || sqlerrm || '] ', '[ndis_catalogue_dec_2026_regression.sql:105 failure (message had a NULL part)]');
  end;

  -- ---- N: the new 0138 '_ADL' items ------------------------------------------------------------------------------
  select count(*) into n from ndis.papl_catalogue c
   where c.item_number like '%\_0138\_1\_1\_ADL' and c.registration_group = '0138'
     and c.effective_from = date '2026-10-01' and c.effective_to is null;
  if n <> 22 then
    fails := fails || coalesce('[N1 expected 22 open-ended 0138 _ADL items from 1 Oct 2026, found ' || n || '] ', '[ndis_catalogue_dec_2026_regression.sql:102 failure (message had a NULL part)]');
  end if;
  if public.ndis_price_cap('01_450_0138_1_1_ADL', 'national', date '2026-10-01') is distinct from 79.6
     or public.ndis_price_cap('01_450_0138_1_1_ADL', 'national', date '2026-09-30') is not null
     or public.ndis_price_cap('01_821_0138_1_1_ADL', 'national', date '2027-12-31') is distinct from 40000
     or public.ndis_price_cap('01_832_0138_1_1_ADL', 'very_remote', date '2026-12-23') is distinct from 467.69 then
    fails := fails || coalesce('[N2 a new 0138 item is priced wrongly or on the wrong days] ', '[ndis_catalogue_dec_2026_regression.sql:109 failure (message had a NULL part)]');
  end if;

  -- ---- L: the legacy items ---------------------------------------------------------------------------------------
  for r in select * from (values
      ('01_045_0115_1_1', date '2027-06-30', 708.75::numeric),
      ('01_061_0115_1_1', date '2027-06-30', 4270.25::numeric),
      ('05_061203121_0135_1_2', date '2026-12-31', null::numeric),
      ('01_022_0120_1_1', date '2027-09-30', null::numeric)
    ) v(item, ends, cap)
  loop
    select count(*) into n from ndis.papl_catalogue c
     where c.item_number = r.item and c.effective_from = date '2026-07-01' and c.effective_to = r.ends;
    if n <> 1 then
      fails := fails || coalesce('[L1 ' || r.item || ' is not loaded to ' || r.ends || '] ', '[ndis_catalogue_dec_2026_regression.sql:122 failure (message had a NULL part)]');
    end if;
    -- In effect on its end date and not the day after (an unpriced item's cap is NULL either way, so count rows).
    select count(*) into n from ndis.papl_catalogue c where c.item_number = r.item
       and c.effective_from <= r.ends and (c.effective_to is null or c.effective_to >= r.ends);
    if n <> 1 or exists (select 1 from ndis.papl_catalogue c where c.item_number = r.item
                           and c.effective_from <= r.ends + 1 and (c.effective_to is null or c.effective_to >= r.ends + 1))
       or public.ndis_price_cap(r.item, 'national', r.ends) is distinct from r.cap
       or public.ndis_price_cap(r.item, 'national', r.ends + 1) is not null then
      fails := fails || coalesce('[L2 ' || r.item || ' is not priced up to ' || r.ends || ' and no further] ', '[ndis_catalogue_dec_2026_regression.sql:126 failure (message had a NULL part)]');
    end if;
  end loop;
  select count(*) into n from ndis.papl_catalogue c where c.source like '%v1.2_2%' and c.effective_to is not null;
  if n <> 19 then
    fails := fails || coalesce('[L3 expected 19 dated legacy items from the workbook, found ' || n || '] ', '[ndis_catalogue_dec_2026_regression.sql:131 failure (message had a NULL part)]');
  end if;

  -- ---- T: what is in effect on 23 December 2026 is the workbook --------------------------------------------------
  select count(*), coalesce(sum(price_national), 0) into n, s from ndis.papl_catalogue
   where effective_from <= date '2026-12-23' and (effective_to is null or effective_to >= date '2026-12-23');
  if n <> 1017 or s <> 192185.20 then
    fails := fails || coalesce('[T1 in effect on 23 Dec 2026: ' || n || ' items summing ' || s || ', not 1017 summing 192185.20] ', '[ndis_catalogue_dec_2026_regression.sql:138 failure (message had a NULL part)]');
  end if;

  -- ---- F: the whole table, every field -------------------------------------------------------------------------
  select md5(string_agg(concat_ws('|', item_number, coalesce(item_name, ''), coalesce(registration_group, ''),
           coalesce(category_number, ''), coalesce(category_name, ''), coalesce(unit, ''), coalesce(quotable::text, ''),
           coalesce(trim_scale(price_national)::text, ''), coalesce(trim_scale(price_remote)::text, ''),
           coalesce(trim_scale(price_very_remote)::text, ''), effective_from::text, coalesce(effective_to::text, ''),
           coalesce(non_face_to_face::text, ''), coalesce(provider_travel::text, ''),
           coalesce(short_notice_cancellation::text, ''), coalesce(claim_type, '')), E'\n'
           order by item_number collate "C", effective_from))
    into f from ndis.papl_catalogue;
  if f is distinct from '159d0bb102df05ec6c20f0029f720dd5' then
    fails := fails || coalesce('[F1 the table does not match the workbook: fingerprint ' || f || '] ', '[ndis_catalogue_dec_2026_regression.sql:158 failure (message had a NULL part)]');
  end if;
  select count(*) into n from ndis.papl_catalogue;
  if n <> 1021 then
    fails := fails || coalesce('[F2 expected 1021 rows (1017 in the workbook and the 4 versions they replaced), found ' || n || '] ', '[ndis_catalogue_dec_2026_regression.sql:162 failure (message had a NULL part)]');
  end if;

  -- ---- O: no overlapping versions --------------------------------------------------------------------------------
  select count(*) into n from ndis.papl_catalogue a join ndis.papl_catalogue b
    on a.item_number = b.item_number and a.id < b.id
   and a.effective_from <= coalesce(b.effective_to, date '9999-12-31')
   and b.effective_from <= coalesce(a.effective_to, date '9999-12-31');
  if n <> 0 then
    fails := fails || coalesce('[O1 ' || n || ' pairs of versions of one item overlap] ', '[ndis_catalogue_dec_2026_regression.sql:146 failure (message had a NULL part)]');
  end if;
  select count(*) into n from ndis.papl_catalogue where effective_to < effective_from;
  if n <> 0 then
    fails := fails || coalesce('[O2 ' || n || ' versions end before they start] ', '[ndis_catalogue_dec_2026_regression.sql:150 failure (message had a NULL part)]');
  end if;

  -- ---- B: the Bereavement row, as published ----------------------------------------------------------------------
  select count(*) into n from ndis.papl_catalogue
   where item_number = 'Bereavement' and item_name = 'Plan Management - Bereavement Payment' and registration_group = '0127'
     and category_number = '14' and unit = 'MON' and price_national = 104.45 and price_remote = 104.45 and price_very_remote = 104.45
     and effective_from = date '2026-07-01' and effective_to is null;
  if n <> 1 then
    fails := fails || coalesce('[B1 the Bereavement row is not as the NDIA publishes it] ', '[ndis_catalogue_dec_2026_regression.sql:159 failure (message had a NULL part)]');
  end if;

  -- ---- U: still closed to client roles ---------------------------------------------------------------------------
  if has_table_privilege('anon', 'ndis.papl_catalogue', 'select') or has_table_privilege('authenticated', 'ndis.papl_catalogue', 'select')
     or has_table_privilege('authenticated', 'ndis.papl_catalogue', 'insert') or has_table_privilege('authenticated', 'ndis.papl_catalogue', 'update') then
    fails := fails || coalesce('[U1 a client role holds a privilege on ndis.papl_catalogue] ', '[ndis_catalogue_dec_2026_regression.sql:165 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'ndis catalogue Dec 2026 regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'ndis catalogue Dec 2026 regression PASS';
end $$;

rollback;
