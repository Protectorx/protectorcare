-- Support at Home contribution category by service date (20261223140100_sah_contribution_category_by_service_date.sql).
--
-- From 1 Oct 2026 personal care is a Clinical support for contribution purposes: no participant contribution
-- for personal care DELIVERED on or after that date; delivered before it, the Independence rate still applies,
-- whenever it is claimed (health.gov.au "Personal care contribution change", updated 21 Aug 2026; Support at
-- Home service list, 24 Sep 2026). Every line is priced at its service date: the price row and cap in force
-- that day, the client's own means-test class and the tenant's rate for it that day. A line that cannot be
-- priced carries a problem and no contribution, never a contribution of 0.
--
-- R  reference data, sah_contribution_category() and the personal care backfill
-- Q  sah_quote_service_records(): both sides of 1 Oct 2026, cap and rate by date, the client's class, problems
-- K  sah_recheck_claims(): a claim already sent with the old contribution is flagged; a correct one is not
-- P  sah_reprice_draft_claims(): drafts and validated claims are rewritten and logged; sent claims never are
-- A  who may call what; other organisations' rows are invisible

\set ON_ERROR_STOP on
begin;

do $$
declare
  v_a uuid; v_b uuid; v_admin uuid; v_worker uuid; v_admin_b uuid; v_emp uuid; v_emp_b uuid;
  v_fp uuid; v_none uuid; v_sf uuid; v_cb uuid;
  s_pc_sep uuid; s_pc_oct uuid; s_da_sep uuid; s_da_oct uuid; s_rn uuid; s_raw_pc uuid; s_noclass uuid;
  s_sf_pc uuid; s_sf_da uuid; s_b uuid; s_pc_oct2 uuid; s_da_oct2 uuid; s_unk uuid;
  s_soc_sep uuid; s_soc_oct uuid; s_clx_sep uuid; s_clx_oct uuid; s_norate uuid; s_pc_moved uuid;
  c_sent uuid; c_ok uuid; c_draft uuid; c_valid uuid; c_exported uuid; c_span uuid; c_b uuid; c_noclass uuid; c_moved uuid;
  v_sh uuid; v_n int; v_j jsonb; r record; q record; v_txt text;
  fails text := '';
begin
  -- ---- R: reference data ------------------------------------------------------------------------
  select count(*) into v_n from public.sah_service_types;
  if v_n is distinct from 14 then
    fails := fails || coalesce(format('[R1 expected the 14 official service types, got %s] ', v_n), '[sah_contribution_category_regression.sql:33 failure (message had a NULL part)]');
  end if;

  for r in select * from (values
      ('R2a personal care on the first day of Support at Home', 'personal_care', null::text, date '2025-11-01', 'independence'),
      ('R2b personal care on 30 Sep 2026',                      'personal_care', null,       date '2026-09-30', 'independence'),
      ('R2c personal care on 1 Oct 2026',                       'personal_care', null,       date '2026-10-01', 'clinical'),
      ('R2d personal care today-ish',                           'personal_care', null,       date '2026-12-23', 'clinical'),
      ('R2e the service type wins over a stale stored category','personal_care', 'everyday_living', date '2026-10-01', 'clinical'),
      ('R2f ... and before 1 Oct too',                          'PERSONAL_CARE ', 'clinical', date '2026-09-30', 'independence'),
      ('R2g domestic assistance',                               'domestic_assistance', null, date '2026-10-01', 'everyday_living'),
      ('R2h social support',                                    'social_support', null,      date '2026-10-01', 'independence'),
      ('R2i nursing',                                           'nursing_care', null,        date '2026-09-30', 'clinical'),
      ('R2j AT-HM is Independence',                             'assistive_technology_home_modifications', null, date '2026-10-01', 'independence'),
      ('R2k no type: the stored category, normalised',          null, 'Clinical care',       date '2026-10-01', 'clinical'),
      ('R2l no type: everyday living spelt with a space',       null, 'Everyday living',     date '2026-10-01', 'everyday_living'),
      ('R2m no type: home modifications is Independence',       null, 'home_modifications',  date '2026-10-01', 'independence'),
      ('R2n an unknown type falls back to the category',        'no_such_type', 'independence', date '2026-10-01', 'independence'),
      ('R2o before Support at Home began: the category',        'personal_care', 'independence', date '2025-10-31', 'independence')
    ) v(label, t, cat, d, want)
  loop
    v_txt := public.sah_contribution_category(r.t, r.cat, r.d);
    if v_txt is distinct from r.want then
      fails := fails || coalesce(format('[%s: got %s, want %s] ', r.label, coalesce(v_txt, 'NULL'), r.want), '[sah_contribution_category_regression.sql:56 failure (message had a NULL part)]');
    end if;
  end loop;

  -- R3: no date, or a category nobody knows, has no category (never a guess).
  if public.sah_contribution_category('personal_care', 'independence', null) is not null
     or public.sah_contribution_category(null, 'mx-something', date '2026-10-01') is not null
     or public.sah_contribution_category(null, null, date '2026-10-01') is not null then
    fails := fails || coalesce('[R3 a missing date or an unknown category resolved to a category] ', '[sah_contribution_category_regression.sql:64 failure (message had a NULL part)]');
  end if;

  -- R4: the periods of one service type cannot overlap.
  begin
    insert into public.sah_service_type_categories (service_type, contribution_category, effective_from, effective_to, source, verified_on)
    values ('personal_care', 'everyday_living', date '2026-09-15', date '2026-10-15', 'test', current_date);
    fails := fails || coalesce('[R4 an overlapping category period for personal care was accepted] ', '[sah_contribution_category_regression.sql:71 failure (message had a NULL part)]');
  exception when exclusion_violation then null;
  end;


  -- ---- fixtures -----------------------------------------------------------------------------------
  insert into public.tenants (name, slug, plan) values ('SaH Cat A', 'sahc-a-'||substr(md5(random()::text),1,8), 'starter') returning id into v_a;
  insert into public.tenants (name, slug, plan) values ('SaH Cat B', 'sahc-b-'||substr(md5(random()::text),1,8), 'starter') returning id into v_b;
  insert into public.tenant_registrations (tenant_id, program, status, verified_at)
  values (v_a, 'aged_care', 'registered', now()), (v_b, 'aged_care', 'registered', now())
  on conflict (tenant_id, program) do update set status = 'registered', verified_at = now();

  v_admin := gen_random_uuid(); v_worker := gen_random_uuid(); v_admin_b := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'sahc-'||substr(md5(random()::text),1,10)||'@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated', 'authenticated'
    from unnest(array[v_admin, v_worker, v_admin_b]) u;
  insert into public.profiles (id, tenant_id, full_name) values (v_admin, v_a, 'SaHC Admin'), (v_worker, v_a, 'SaHC Worker'), (v_admin_b, v_b, 'SaHC Admin B')
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  insert into public.user_roles (user_id, role) values (v_admin, 'company_admin'), (v_worker, 'employee'), (v_admin_b, 'company_admin')
    on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_a, v_worker, 'SaHC Worker', true) returning id into v_emp;
  insert into public.employees (tenant_id, full_name, is_active) values (v_b, 'SaHC Worker B', true) returning id into v_emp_b;

  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_a, 'SaHC Full Pensioner', 'aged_care', 'active', 'full_pensioner') returning id into v_fp;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_a, 'SaHC No Class', 'aged_care', 'active', null) returning id into v_none;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_a, 'SaHC Self Funded', 'aged_care', 'active', ' Self_Funded ') returning id into v_sf;
  insert into public.clients (tenant_id, name, segment, status, means_test_class) values (v_b, 'SaHC B Client', 'aged_care', 'active', 'full_pensioner') returning id into v_cb;

  -- Tenant A's prices. Personal care is typed; domestic assistance is not (its stored category decides) and its
  -- cap rises on 1 Oct 2026; the nurse is Clinical.
  insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, service_type, unit, price_cap, effective_from) values
    (v_a, 'SAH-PC', 'Assistance with self-care', 'independence', 'personal_care', 'Hour', 80, date '2025-11-01'),
    (v_a, 'SAH-DA', 'General house cleaning', 'everyday_living', null, 'Hour', 70, date '2025-11-01'),
    (v_a, 'SAH-DA', 'General house cleaning', 'everyday_living', null, 'Hour', 75, date '2026-10-01'),
    (v_a, 'SAH-RN', 'Registered nurse', 'clinical', 'nursing_care', 'Hour', 150, date '2025-11-01'),
    -- untyped rows in categories personal care moves out of (Independence) and into (Clinical)
    (v_a, 'SAH-SOC', 'Individual social support', 'independence', null, 'Hour', 65, date '2025-11-01'),
    (v_a, 'SAH-CLX', 'Clinical service', 'clinical', null, 'Hour', 120, date '2025-11-01');
  -- Tenant B's figures differ from A's and start later, so a lookup that lost its tenant filter would pick them.
  insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, service_type, unit, price_cap, effective_from) values
    (v_b, 'SAH-PC', 'Assistance with self-care', 'independence', 'personal_care', 'Hour', 60, date '2026-09-01'),
    (v_b, 'SAH-DA', 'General house cleaning', 'everyday_living', null, 'Hour', 50, date '2026-09-01');

  -- Tenant A's rates (percent). Independence for full pensioners changes on 1 Jul 2026; a bogus Clinical rate
  -- must be ignored; self-funded has an Independence rate but no Everyday living one.
  insert into public.sah_contribution_rates (tenant_id, service_category, means_test_class, contribution_percent, effective_from) values
    (v_a, 'independence',    'full_pensioner', 5,    date '2025-11-01'),
    (v_a, 'independence',    'full_pensioner', 7,    date '2026-07-01'),
    (v_a, 'everyday_living', 'full_pensioner', 17.5, date '2025-11-01'),
    (v_a, 'clinical',        'full_pensioner', 10,   date '2025-11-01'),
    (v_a, 'independence',    'self_funded',    50,   date '2025-11-01'),
    (v_b, 'independence',    'full_pensioner', 9,    date '2026-09-01'),
    (v_b, 'everyday_living', 'full_pensioner', 30,   date '2026-09-01');

  -- Shifts and delivered services (fixture rows: triggers off while they are written; each shift in its own
  -- hour so the worker is never double-booked either way).
  set local session_replication_role = replica;
  v_n := 0;
  for r in select * from (values
      ('pc_sep',   v_fp,   'SAH-PC',        date '2026-09-30', 2::numeric, 90::numeric),
      ('pc_oct',   v_fp,   'SAH-PC',        date '2026-10-01', 2,          80),
      ('pc_oct2',  v_fp,   'SAH-PC',        date '2026-10-02', 1,          80),
      ('da_sep',   v_fp,   'SAH-DA',        date '2026-09-30', 1,          72),
      ('da_oct',   v_fp,   'SAH-DA',        date '2026-10-01', 1,          72),
      ('da_oct2',  v_fp,   'SAH-DA',        date '2026-10-03', 2,          72),
      ('rn',       v_fp,   'SAH-RN',        date '2026-10-02', 1,          150),
      ('raw_pc',   v_fp,   'personal_care', date '2026-10-05', 1,          60),
      ('noclass',  v_none, 'SAH-DA',        date '2026-10-06', 1,          70),
      ('sf_pc',    v_sf,   'SAH-PC',        date '2026-09-01', 1,          80),
      ('sf_da',    v_sf,   'SAH-DA',        date '2026-09-01', 1,          70),
      ('unk',      v_fp,   'community_access', date '2026-10-07', 1,       50),
      ('soc_sep',  v_fp,   'SAH-SOC',       date '2026-09-15', 1,          60),
      ('soc_oct',  v_fp,   'SAH-SOC',       date '2026-10-15', 1,          60),
      ('clx_sep',  v_fp,   'SAH-CLX',       date '2026-09-16', 1,          100),
      ('clx_oct',  v_fp,   'SAH-CLX',       date '2026-10-16', 1,          100),
      ('norate',   v_fp,   'SAH-DA',        date '2026-10-08', 1,          0),
      ('pc_moved', v_fp,   'SAH-PC',        date '2026-09-29', 1,          80)
    ) v(k, client, svc, d, hrs, rate)
  loop
    v_n := v_n + 1;
    insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, service_type)
    values (v_a, r.client, v_emp, r.d, make_time(v_n, 0, 0), make_time(v_n, 50, 0), 'completed', 'aged_care', r.svc) returning id into v_sh;
    insert into public.service_records (tenant_id, client_id, shift_id, employee_id, service_date, service_type, hours, rate, total, status)
    values (v_a, r.client, v_sh, v_emp, r.d, r.svc, r.hrs, r.rate, r.hrs * r.rate, 'approved') returning id into v_sh;
    case r.k
      when 'pc_sep' then s_pc_sep := v_sh; when 'pc_oct' then s_pc_oct := v_sh; when 'pc_oct2' then s_pc_oct2 := v_sh;
      when 'da_sep' then s_da_sep := v_sh; when 'da_oct' then s_da_oct := v_sh; when 'da_oct2' then s_da_oct2 := v_sh;
      when 'rn' then s_rn := v_sh; when 'raw_pc' then s_raw_pc := v_sh; when 'noclass' then s_noclass := v_sh;
      when 'sf_pc' then s_sf_pc := v_sh; when 'sf_da' then s_sf_da := v_sh; when 'unk' then s_unk := v_sh;
      when 'soc_sep' then s_soc_sep := v_sh; when 'soc_oct' then s_soc_oct := v_sh; when 'clx_sep' then s_clx_sep := v_sh;
      when 'clx_oct' then s_clx_oct := v_sh; when 'norate' then s_norate := v_sh; when 'pc_moved' then s_pc_moved := v_sh;
    end case;
  end loop;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment, service_type)
  values (v_b, v_cb, v_emp_b, date '2026-10-01', '09:00', '11:00', 'completed', 'aged_care', 'SAH-PC') returning id into v_sh;
  insert into public.service_records (tenant_id, client_id, shift_id, employee_id, service_date, service_type, hours, rate, total, status)
  values (v_b, v_cb, v_sh, v_emp_b, date '2026-10-01', 'SAH-PC', 1, 80, 80, 'approved') returning id into s_b;
  set local session_replication_role = origin;

  -- R5: a price row can only name an official service type.
  begin
    insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, service_type, price_cap, effective_from)
    values (v_a, 'X', 'X', 'independence', 'not_a_type', 1, date '2026-01-01');
    fails := fails || coalesce('[R5 a price row named an unknown service type] ', '[sah_contribution_category_regression.sql:174 failure (message had a NULL part)]');
  exception when foreign_key_violation then null;
  end;

  -- R6: the backfill types only INDEPENDENCE rows that say personal care; a clinical "personal care worker" row
  -- and an independence row that is not personal care stay untyped.
  insert into public.sah_price_guide (tenant_id, service_code, service_name, service_category, service_type, unit, price_cap, effective_from) values
    (v_b, 'PC-WKD', 'Personal care - weekday', 'independence', null, 'Hour', 70, date '2025-11-01'),
    (v_b, 'ADL', 'Help with activities of daily living', 'Independence', null, 'Hour', 70, date '2025-11-01'),
    (v_b, 'AIN', 'Assistant in Nursing / Personal Care Worker', 'clinical', null, 'Hour', 90, date '2025-11-01'),
    (v_b, 'SOC', 'Individual social support', 'independence', null, 'Hour', 60, date '2025-11-01');
  v_n := public._sah_type_personal_care_prices(v_b);
  select string_agg(service_code || '=' || coalesce(service_type, '-'), ',' order by service_code) into v_txt
    from public.sah_price_guide where tenant_id = v_b and service_code in ('PC-WKD', 'ADL', 'AIN', 'SOC');
  if v_n is distinct from 2 or v_txt is distinct from 'ADL=personal_care,AIN=-,PC-WKD=personal_care,SOC=-' then
    fails := fails || coalesce(format('[R6 backfill typed %s rows: %s] ', v_n, v_txt), '[sah_contribution_category_regression.sql:189 failure (message had a NULL part)]');
  end if;

  -- ---- Q: quotes, as tenant A's administrator --------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  for r in select * from (values
      -- label, record, category, unit price, total, pct, contribution, subsidy, problem
      ('Q1 personal care on 30 Sep 2026: Independence at the July rate, capped at 80', 'pc_sep', 'independence', 80::numeric, 160::numeric, 7::numeric, 11.20::numeric, 148.80::numeric, null::text),
      ('Q2 personal care on 1 Oct 2026: Clinical, no contribution',                    'pc_oct', 'clinical',     80, 160, 0, 0, 160, null),
      ('Q3 domestic assistance on 30 Sep: the 70 cap, 17.5%',                          'da_sep', 'everyday_living', 70, 70, 17.5, 12.25, 57.75, null),
      ('Q4 domestic assistance on 1 Oct: the 75 cap (rate 72 under it), 17.5%',        'da_oct', 'everyday_living', 72, 72, 17.5, 12.60, 59.40, null),
      ('Q5 a nurse: Clinical, the loaded Clinical rate is ignored',                    'rn',     'clinical',     150, 150, 0, 0, 150, null),
      ('Q6 self-funded personal care on 1 Sep: the self-funded rate, class matched trimmed and in any case', 'sf_pc', 'independence', 80, 80, 50, 40, 40, null),
      ('Q6b an untyped Independence row before 1 Oct: its stored category is trusted', 'soc_sep', 'independence', 60, 60, 7, 4.20, 55.80, null),
      ('Q6c an untyped Clinical row from 1 Oct: Clinical, nil',                       'clx_oct', 'clinical', 100, 100, 0, 0, 100, null)
    ) v(label, k, cat, up, tot, pct, contrib, subsidy, problem)
  loop
    select * into q from public.sah_quote_service_records(array[
      case r.k when 'pc_sep' then s_pc_sep when 'pc_oct' then s_pc_oct when 'da_sep' then s_da_sep
               when 'da_oct' then s_da_oct when 'rn' then s_rn when 'sf_pc' then s_sf_pc
               when 'soc_sep' then s_soc_sep when 'clx_oct' then s_clx_oct end]);
    if q.service_record_id is null
       or q.contribution_category is distinct from r.cat or q.unit_price is distinct from r.up or q.total is distinct from r.tot
       or q.contribution_percent is distinct from r.pct or q.participant_contribution is distinct from r.contrib
       or q.subsidy_amount is distinct from r.subsidy or q.problem is distinct from r.problem then
      fails := fails || coalesce(format('[%s: got %s] ', r.label, to_jsonb(q)), '[sah_contribution_category_regression.sql:216 failure (message had a NULL part)]');
    end if;
  end loop;

  -- Q7: a service record that names the official type itself, with no price row: Clinical by its date, but no cap.
  select * into q from public.sah_quote_service_records(array[s_raw_pc]);
  if q.service_type is distinct from 'personal_care' or q.contribution_category is distinct from 'clinical'
     or q.problem is distinct from 'no_price_cap' or q.participant_contribution is distinct from 0::numeric then
    fails := fails || coalesce(format('[Q7 an unpriced personal care record: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:224 failure (message had a NULL part)]');
  end if;

  -- Q8-Q10: what cannot be priced has no contribution (NULL), never 0.
  select * into q from public.sah_quote_service_records(array[s_noclass]);
  if q.problem is distinct from 'no_means_test_class' or q.participant_contribution is not null or q.subsidy_amount is not null then
    fails := fails || coalesce(format('[Q8 a client with no means-test class: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:230 failure (message had a NULL part)]');
  end if;
  select * into q from public.sah_quote_service_records(array[s_sf_da]);
  if q.problem is distinct from 'no_contribution_rate' or q.participant_contribution is not null then
    fails := fails || coalesce(format('[Q9 no rate for the client''s class and category: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:234 failure (message had a NULL part)]');
  end if;
  select * into q from public.sah_quote_service_records(array[s_unk]);
  if q.problem is distinct from 'no_price_cap' or q.contribution_category is not null or q.participant_contribution is not null then
    fails := fails || coalesce(format('[Q10 a service that is neither priced nor a known type: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:238 failure (message had a NULL part)]');
  end if;

  -- Q13: an untyped Independence row from 1 Oct 2026 may be personal care (now Clinical), and an untyped Clinical
  -- row before then may be personal care (then Independence): neither is priced until its service type is set.
  for r in select * from (values ('Q13a untyped Independence on 15 Oct 2026', 'soc_oct'), ('Q13b untyped Clinical on 16 Sep 2026', 'clx_sep')) v(label, k) loop
    select * into q from public.sah_quote_service_records(array[case r.k when 'soc_oct' then s_soc_oct else s_clx_sep end]);
    if q.problem is distinct from 'service_type_needed' or q.contribution_category is not null
       or q.participant_contribution is not null or q.subsidy_amount is not null then
      fails := fails || coalesce(format('[%s: got %s] ', r.label, to_jsonb(q)), '[sah_contribution_category_regression.sql:247 failure (message had a NULL part)]');
    end if;
  end loop;

  -- Q14: no unit price is a problem, never priced at the cap.
  select * into q from public.sah_quote_service_records(array[s_norate]);
  if q.problem is distinct from 'no_unit_price' or q.unit_price is not null or q.total is distinct from 0::numeric then
    fails := fails || coalesce(format('[Q14 a service with no rate: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:254 failure (message had a NULL part)]');
  end if;

  -- Q11: another organisation's record is not quoted, and the batch returns only the caller's rows.
  select count(*) into v_n from public.sah_quote_service_records(array[s_b, s_pc_oct, s_pc_sep]);
  if v_n is distinct from 2 then
    fails := fails || coalesce(format('[Q11 tenant B''s record was quoted to tenant A (rows: %s)] ', v_n), '[sah_contribution_category_regression.sql:260 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.sah_quote_service_records(null);
  if v_n is distinct from 0 then
    fails := fails || coalesce(format('[Q12 a null id list returned rows: %s] ', v_n), '[sah_contribution_category_regression.sql:264 failure (message had a NULL part)]');
  end if;

  perform set_config('role', 'postgres', true);
  reset role;

  -- ---- claims (written as the platform would have before this change) --------------------------------
  -- c_sent: personal care delivered 1 Oct, sent with the old 7% Independence contribution (no service record).
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_fp, 'SAHC-SENT', 'SAH-PC', 'independence', date '2026-10-01', date '2026-10-01', 2, 'Hour', 80, 11.20, 148.80, 160, 'submitted')
  returning id into c_sent;
  -- c_ok: personal care on 30 Sep, correctly at 7%, as this change builds it (service type and rate recorded).
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_fp, 'SAHC-OK', s_pc_sep, 'SAH-PC', 'independence', 'personal_care', 7, date '2026-09-30', date '2026-09-30', 2, 'Hour', 80, 11.20, 148.80, 160, 'draft')
  returning id into c_ok;
  -- c_draft: personal care on 1 Oct built with the old rule.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_fp, 'SAHC-DRAFT', s_pc_oct, 'SAH-PC', 'independence', date '2026-10-01', date '2026-10-01', 2, 'Hour', 80, 11.20, 148.80, 160, 'draft')
  returning id into c_draft;
  -- c_valid: personal care on 2 Oct, validated with the old rule.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_fp, 'SAHC-VALID', s_pc_oct2, 'SAH-PC', 'independence', date '2026-10-02', date '2026-10-02', 1, 'Hour', 80, 5.60, 74.40, 80, 'validated')
  returning id into c_valid;
  -- c_exported: domestic assistance on 3 Oct, exported with today's cap logic gone wrong (contribution 0).
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_fp, 'SAHC-EXP', s_da_oct2, 'SAH-DA', 'everyday_living', date '2026-10-03', date '2026-10-03', 2, 'Hour', 72, 0, 144, 144, 'exported')
  returning id into c_exported;
  -- c_span: personal care across 1 Oct.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_fp, 'SAHC-SPAN', 'SAH-PC', 'independence', date '2026-09-28', date '2026-10-03', 4, 'Hour', 80, 22.40, 297.60, 320, 'draft')
  returning id into c_span;
  -- c_noclass: a draft for the client with no means-test class, stored with a contribution of 0.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_none, 'SAHC-NOCLASS', s_noclass, 'SAH-DA', 'everyday_living', date '2026-10-06', date '2026-10-06', 1, 'Hour', 70, 0, 70, 70, 'draft')
  returning id into c_noclass;
  -- c_moved: built for 1 Oct (no contribution), but the service record's date was since corrected to 29 Sep.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, sah_service_type,
                                       contribution_percent, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_a, v_fp, 'SAHC-MOVED', s_pc_moved, 'SAH-PC', 'clinical', 'personal_care', 0, date '2026-10-01', date '2026-10-01', 1, 'Hour', 80, 0, 80, 80, 'draft')
  returning id into c_moved;
  -- c_b: tenant B's own claim, with the old rule.
  insert into public.aged_care_claims (tenant_id, client_id, claim_reference, service_record_id, service_code, service_category, service_date_from, service_date_to,
                                       quantity, unit, unit_price, participant_contribution, subsidy_amount, total, status)
  values (v_b, v_cb, 'SAHC-B', s_b, 'SAH-PC', 'independence', date '2026-10-01', date '2026-10-01', 1, 'Hour', 80, 4, 76, 80, 'draft')
  returning id into c_b;

  -- ---- K: recheck --------------------------------------------------------------------------------
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);

  select * into q from public.sah_recheck_claims(array[c_sent]);
  if q.claim_id is null or q.contribution_mismatch is distinct from true or q.expected_contribution is distinct from 0::numeric
     or q.expected_subsidy is distinct from 160::numeric or q.contribution_category is distinct from 'clinical' or q.problem is not null
     or q.category_mismatch is distinct from true then
    fails := fails || coalesce(format('[K1 a submitted claim charging 7%% for personal care on 1 Oct is not flagged: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:327 failure (message had a NULL part)]');
  end if;
  select * into q from public.sah_recheck_claims(array[c_ok]);
  if q.contribution_mismatch is distinct from false or q.expected_contribution is distinct from 11.20::numeric or q.problem is not null
     or q.category_mismatch is distinct from false then
    fails := fails || coalesce(format('[K2 a correct 30 Sep personal care claim is flagged: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:332 failure (message had a NULL part)]');
  end if;
  select * into q from public.sah_recheck_claims(array[c_exported]);
  if q.contribution_mismatch is distinct from true or q.expected_contribution is distinct from 25.20::numeric or q.price_cap is distinct from 75::numeric then
    fails := fails || coalesce(format('[K3 an exported claim with no contribution is not flagged, or the 1 Oct cap was not used: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:336 failure (message had a NULL part)]');
  end if;
  select * into q from public.sah_recheck_claims(array[c_span]);
  if q.problem is distinct from 'category_changes_within_dates' then
    fails := fails || coalesce(format('[K4 a personal care line across 1 Oct is not refused: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:340 failure (message had a NULL part)]');
  end if;
  select * into q from public.sah_recheck_claims(array[c_noclass]);
  if q.problem is distinct from 'no_means_test_class' or q.expected_contribution is not null or q.contribution_mismatch is distinct from false then
    fails := fails || coalesce(format('[K5 a claim for a client with no class: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:344 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.sah_recheck_claims(array[c_b, c_ok]);
  if v_n is distinct from 1 then
    fails := fails || coalesce(format('[K6 tenant B''s claim was rechecked for tenant A (rows: %s)] ', v_n), '[sah_contribution_category_regression.sql:348 failure (message had a NULL part)]');
  end if;

  -- ---- P: reprice --------------------------------------------------------------------------------
  v_j := public.sah_reprice_draft_claims(array[c_sent, c_ok, c_draft, c_valid, c_exported, c_noclass, c_b, c_moved]);
  if v_j is distinct from '{"repriced": 4, "unchanged": 1, "not_draft": 2}'::jsonb then
    fails := fails || coalesce(format('[P1 reprice counts: %s] ', v_j), '[sah_contribution_category_regression.sql:354 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true);
  reset role;

  select * into r from public.aged_care_claims where id = c_draft;
  if r.participant_contribution is distinct from 0::numeric or r.subsidy_amount is distinct from 160::numeric
     or r.service_category is distinct from 'clinical' or r.sah_service_type is distinct from 'personal_care'
     or r.contribution_percent is distinct from 0::numeric or r.status is distinct from 'draft' then
    fails := fails || coalesce(format('[P2 the 1 Oct personal care draft was not repriced: %s] ', to_jsonb(r)), '[sah_contribution_category_regression.sql:363 failure (message had a NULL part)]');
  end if;
  select * into r from public.aged_care_claims where id = c_valid;
  if r.participant_contribution is distinct from 0::numeric or r.status is distinct from 'draft' then
    fails := fails || coalesce(format('[P3 a repriced validated claim must go back to draft: %s] ', to_jsonb(r)), '[sah_contribution_category_regression.sql:367 failure (message had a NULL part)]');
  end if;
  select * into r from public.aged_care_claims where id = c_noclass;
  if r.participant_contribution is not null or r.subsidy_amount is not null then
    fails := fails || coalesce(format('[P4 a claim that cannot be priced kept a contribution of 0: %s] ', to_jsonb(r)), '[sah_contribution_category_regression.sql:371 failure (message had a NULL part)]');
  end if;
  select * into r from public.aged_care_claims where id = c_sent;
  if r.participant_contribution is distinct from 11.20::numeric or r.status is distinct from 'submitted' then
    fails := fails || coalesce(format('[P5 a submitted claim was changed: %s] ', to_jsonb(r)), '[sah_contribution_category_regression.sql:375 failure (message had a NULL part)]');
  end if;
  select * into r from public.aged_care_claims where id = c_exported;
  if r.participant_contribution is distinct from 0::numeric or r.status is distinct from 'exported' then
    fails := fails || coalesce(format('[P6 an exported claim was changed: %s] ', to_jsonb(r)), '[sah_contribution_category_regression.sql:379 failure (message had a NULL part)]');
  end if;
  select * into r from public.aged_care_claims where id = c_b;
  if r.participant_contribution is distinct from 4::numeric then
    fails := fails || coalesce(format('[P7 tenant A repriced tenant B''s claim: %s] ', to_jsonb(r)), '[sah_contribution_category_regression.sql:383 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.aged_care_claim_events
   where claim_id in (c_draft, c_valid, c_noclass) and event_type = 'repriced' and created_by = v_admin;
  if v_n is distinct from 3 then
    fails := fails || coalesce(format('[P8 expected 3 repriced events, got %s] ', v_n), '[sah_contribution_category_regression.sql:388 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from public.audit_logs
   where entity_id in (c_draft, c_valid, c_noclass) and action = 'sah_claim_repriced' and user_id = v_admin
     and (old_data ->> 'participant_contribution') is not null;
  if v_n is distinct from 3 then
    fails := fails || coalesce(format('[P9 expected 3 audit rows with the old amounts, got %s] ', v_n), '[sah_contribution_category_regression.sql:394 failure (message had a NULL part)]');
  end if;
  -- P11: repricing from the service record takes its corrected date too, so the claim and its recheck agree.
  select * into r from public.aged_care_claims where id = c_moved;
  if r.service_date_from is distinct from date '2026-09-29' or r.service_date_to is distinct from date '2026-09-29'
     or r.service_category is distinct from 'independence' or r.participant_contribution is distinct from 5.60::numeric then
    fails := fails || coalesce(format('[P11 a claim whose service record moved to 29 Sep: %s] ', to_jsonb(r)), '[sah_contribution_category_regression.sql:400 failure (message had a NULL part)]');
  end if;
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  select * into q from public.sah_recheck_claims(array[c_moved]);
  if q.contribution_mismatch is distinct from false or q.category_mismatch is distinct from false or q.problem is not null then
    fails := fails || coalesce(format('[P12 the repriced claim does not pass its own recheck: %s] ', to_jsonb(q)), '[sah_contribution_category_regression.sql:406 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true);
  reset role;

  select count(*) into v_n from public.aged_care_claim_events where claim_id = c_ok and event_type = 'repriced';
  if v_n is distinct from 0 then
    fails := fails || coalesce('[P10 an unchanged claim was logged as repriced] ', '[sah_contribution_category_regression.sql:413 failure (message had a NULL part)]');
  end if;

  -- ---- A: who may call what ------------------------------------------------------------------------
  -- A1: a worker of the same organisation may not quote, recheck or reprice.
  perform set_config('request.jwt.claims', json_build_object('sub', v_worker, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    perform * from public.sah_quote_service_records(array[s_pc_oct]);
    fails := fails || coalesce('[A1a a worker quoted service records] ', '[sah_contribution_category_regression.sql:422 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform * from public.sah_recheck_claims(array[c_ok]);
    fails := fails || coalesce('[A1b a worker rechecked claims] ', '[sah_contribution_category_regression.sql:427 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.sah_reprice_draft_claims(array[c_span]);
    fails := fails || coalesce('[A1c a worker repriced claims] ', '[sah_contribution_category_regression.sql:432 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- A2: the internal quote is not callable by a client role, even an administrator.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  begin
    perform * from public._sah_line_quote(v_a, v_fp, 'SAH-PC', date '2026-10-01', 1, 80);
    fails := fails || coalesce('[A2 authenticated can call _sah_line_quote] ', '[sah_contribution_category_regression.sql:439 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  begin
    perform public._sah_type_personal_care_prices(v_a);
    fails := fails || coalesce('[A2b authenticated can call _sah_type_personal_care_prices] ', '[sah_contribution_category_regression.sql:444 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  -- A2c: a signed-in user cannot write a look-alike reprice audit row (a server-only action).
  begin
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (v_a, v_admin, 'sah_claim_repriced', 'aged_care_claims', c_ok, '{"participant_contribution": 0}');
    fails := fails || coalesce('[A2c a user inserted a sah_claim_repriced audit row] ', '[sah_contribution_category_regression.sql:451 failure (message had a NULL part)]');
  exception when others then null;
  end;
  -- A3: the reference data is read-only to clients.
  begin
    insert into public.sah_service_type_categories (service_type, contribution_category, effective_from, source, verified_on)
    values ('meals', 'clinical', date '2030-01-01', 'x', current_date);
    fails := fails || coalesce('[A3 authenticated wrote sah_service_type_categories] ', '[sah_contribution_category_regression.sql:458 failure (message had a NULL part)]');
  exception when insufficient_privilege then null;
  end;
  select count(*) into v_n from public.sah_service_type_categories where service_type = 'personal_care';
  if v_n is distinct from 2 then
    fails := fails || coalesce(format('[A4 authenticated cannot read the category periods (personal care rows: %s)] ', v_n), '[sah_contribution_category_regression.sql:463 failure (message had a NULL part)]');
  end if;
  -- A5: tenant B's administrator sees only tenant B.
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin_b, 'role', 'authenticated')::text, true);
  select count(*) into v_n from public.sah_recheck_claims(array[c_sent, c_ok, c_b]);
  if v_n is distinct from 1 then
    fails := fails || coalesce(format('[A5 tenant B''s administrator rechecked %s claims, expected only its own] ', v_n), '[sah_contribution_category_regression.sql:469 failure (message had a NULL part)]');
  end if;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  -- A6: anon may execute none of the RPCs.
  if has_function_privilege('anon', 'public.sah_quote_service_records(uuid[])', 'execute')
     or has_function_privilege('anon', 'public.sah_recheck_claims(uuid[])', 'execute')
     or has_function_privilege('anon', 'public.sah_reprice_draft_claims(uuid[])', 'execute')
     or has_function_privilege('anon', 'public._sah_line_quote(uuid, uuid, text, date, numeric, numeric)', 'execute') then
    fails := fails || coalesce('[A6 anon can execute a Support at Home pricing function] ', '[sah_contribution_category_regression.sql:479 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'SAH CONTRIBUTION CATEGORY REGRESSION FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'sah contribution category regression: all checks passed';
end $$;

rollback;
