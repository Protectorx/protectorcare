-- Timesheet invoicing in one transaction (20261224232700_timesheet_invoice_transaction, board task SEC18).
-- Runs in CI against a database built from migrations; everything is rolled back.
--
-- Pins:
--   T1  a manager invoices open billable entries: one draft invoice a project (time without a project is its own
--       group), numbered from the organisation's TS counter, keyed to the project's first entry, for its hours at
--       the rate, and exactly those entries are marked invoiced
--   T2  all or nothing: an entry of another organisation, an unknown id, a non-billable entry, one with negative
--       hours or one already invoiced refuses the whole run, and nothing is created, marked or numbered
--   T3  a re-run after a failure: when one project's invoice cannot be inserted (a planted failure, after the other
--       project's invoice went in), nothing is left behind; once the cause is gone the same run bills every entry
--       once, and a third run with the same entries is refused, with no new invoice
--   T4  only staff of the entries' own organisation: signed out (anon), signed in with no user, a member of no
--       organisation, a worker, a dedicated auditor login, a legacy login that is both manager and auditor (planted:
--       the user_roles trigger now refuses that mix; the invoices auditor write block would refuse it later, so each
--       refusal is checked by its message) and another organisation's manager are refused, and nothing changes
--   T5  the rate and the list: no rate, 0, below 0, NaN and over 100,000 are refused; an empty or missing list does
--       nothing; more than 2,000 entries are refused
--   T6  hygiene: volatile security definer with a pinned search_path; authenticated may call it, anon may not
--   T7  a company admin and a platform admin may invoice too; hours are rounded to a hundredth of an hour first,
--       then the total, with a rate in cents
--   T8  an entry that is already the key of a live timesheet invoice of the organisation (the old two-request
--       flow's insert without its marks) refuses the run, naming every such invoice, even when another entry of the
--       project sorts before it; a deleted invoice, another source type's or another organisation's does not (T9)
--   T9  a TS number a live invoice already has (typed by hand) is skipped, not reused or failed on
--   T10 (Q44) a draft's due date is the organisation's own date + 30 (the database runs in UTC; with the TSI tenant
--       at UTC+14 the local and UTC dates differ for 14 of the 24 UTC hours, so the old current_date + 30 code fails
--       here on most runs; the migration's structural self-check is the deterministic guard)
-- Two runs at once are pinned in backend/tests/api/timesheet_invoices.rs (two connections): the second waits for
-- the first's row locks and is then refused.

\set ON_ERROR_STOP on
begin;

-- calls the function with this role and these request claims, and returns its result or 'ERR <sqlstate>: <message>';
-- the caller is reset after
create function pg_temp.run_as(_role text, _claims jsonb, _ids uuid[], _rate numeric) returns text language plpgsql as $$
declare v jsonb; e text; s text;
begin
  perform set_config('role', _role, true);
  perform set_config('request.jwt.claims', _claims::text, true);
  begin
    v := public.invoice_timesheet_entries(_ids, _rate);
  exception when others then
    get stacked diagnostics e = message_text, s = returned_sqlstate;
    reset role;
    perform set_config('request.jwt.claims', '', true);
    return 'ERR ' || s || ': ' || e;
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return v::text;
end $$;

-- the same, as a signed-in user as PostgREST would set it (null: signed out, the anon role)
create function pg_temp.run(_uid uuid, _ids uuid[], _rate numeric) returns text language sql as $$
  select case when _uid is null then pg_temp.run_as('anon', jsonb_build_object('role', 'anon'), _ids, _rate)
              else pg_temp.run_as('authenticated', jsonb_build_object('sub', _uid, 'role', 'authenticated'), _ids, _rate) end
$$;

-- a planted failure for T3: the invoice for TSI Beta cannot be inserted while this is set
create function public.tsi_regression_fail_beta() returns trigger language plpgsql as $$
begin
  if current_setting('tsi.fail_beta', true) = 'on' and new.notes like '%TSI Beta%' then
    raise exception 'planted failure for TSI Beta' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger tsi_regression_fail_beta before insert on public.invoices
  for each row execute function public.tsi_regression_fail_beta();

do $$
declare
  v_t uuid; v_tb uuid; v_mgr uuid; v_emp uuid; v_aud uuid; v_aud_only uuid; v_mgr_b uuid; v_nobody uuid; v_cadm uuid; v_padm uuid;
  v_pa uuid; v_pb uuid; v_pg uuid; v_pd uuid;
  a1 uuid; a2 uuid; a3 uuid; b1 uuid; b2 uuid; n1 uuid; x_nb uuid; x_inv uuid; x_other uuid; x_neg uuid;
  g0 uuid; g1 uuid; g2 uuid; k1 uuid; k2 uuid; k3 uuid; p1 uuid; v_old uuid; v_old2 uuid;
  res text; j jsonb; v_txt text; v_ids uuid[]; v_who text; v_uid uuid; v_expected text;
  fails text := '';
begin
  -- ---- fixtures ----------------------------------------------------------------------------------------
  -- Pacific/Kiritimati (UTC+14) keeps the organisation's date ahead of the database's UTC date for as much of the
  -- day as a timezone can, so the Q44 due-date probe below catches the old UTC-current_date code on almost any run
  insert into public.tenants (name, slug, timezone) values ('TSI', 'tsi-' || substr(md5(random()::text), 1, 8), 'Pacific/Kiritimati') returning id into v_t;
  insert into public.tenants (name, slug) values ('TSI Other', 'tso-' || substr(md5(random()::text), 1, 8)) returning id into v_tb;
  v_mgr := gen_random_uuid(); v_emp := gen_random_uuid(); v_aud := gen_random_uuid(); v_mgr_b := gen_random_uuid();
  v_nobody := gen_random_uuid(); v_cadm := gen_random_uuid(); v_padm := gen_random_uuid(); v_aud_only := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  select u, 'tsi-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'
    from unnest(array[v_mgr, v_emp, v_aud, v_mgr_b, v_nobody, v_cadm, v_padm, v_aud_only]) u;
  insert into public.profiles (id, tenant_id, full_name)
  values (v_mgr, v_t, 'TSI Manager'), (v_emp, v_t, 'TSI Worker'), (v_aud, v_t, 'TSI Auditor'), (v_mgr_b, v_tb, 'TSO Manager'),
         (v_nobody, null, 'TSI No Organisation'), (v_cadm, v_t, 'TSI Company Admin'), (v_padm, v_t, 'TSI Platform Admin'),
         (v_aud_only, v_t, 'TSI Dedicated Auditor')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role)
  values (v_mgr, 'manager'), (v_emp, 'employee'), (v_mgr_b, 'manager'),
         (v_nobody, 'manager'), (v_cadm, 'company_admin'), (v_padm, 'platform_admin'), (v_aud_only, 'auditor')
    on conflict do nothing;
  -- a legacy login holding both roles, from before trg_user_roles_auditor_dedicated (planted past that trigger, as
  -- other suites plant fixtures)
  set local session_replication_role = replica;
  insert into public.user_roles (user_id, role) values (v_aud, 'manager'), (v_aud, 'auditor') on conflict do nothing;
  set local session_replication_role = origin;
  insert into public.projects (tenant_id, name) values (v_t, 'TSI Alpha') returning id into v_pa;
  insert into public.projects (tenant_id, name) values (v_t, 'TSI Beta') returning id into v_pb;
  insert into public.projects (tenant_id, name) values (v_t, 'TSI Gamma') returning id into v_pg;
  insert into public.projects (tenant_id, name) values (v_t, 'TSI Delta') returning id into v_pd;

  -- ids in a known order, so each project's first entry is known
  a1 := '00000000-0000-4000-8000-0000000000a1'; a2 := '00000000-0000-4000-8000-0000000000a2';
  a3 := '00000000-0000-4000-8000-0000000000a3'; b1 := '00000000-0000-4000-8000-0000000000b1';
  b2 := '00000000-0000-4000-8000-0000000000b2'; n1 := '00000000-0000-4000-8000-0000000000c1';
  x_nb := '00000000-0000-4000-8000-0000000000d1'; x_inv := '00000000-0000-4000-8000-0000000000d2';
  x_other := '00000000-0000-4000-8000-0000000000d3'; x_neg := '00000000-0000-4000-8000-0000000000d4';
  g0 := '00000000-0000-4000-8000-0000000000e0'; g1 := '00000000-0000-4000-8000-0000000000e1';
  g2 := '00000000-0000-4000-8000-0000000000e2';
  k1 := '00000000-0000-4000-8000-0000000000f1'; k2 := '00000000-0000-4000-8000-0000000000f2';
  k3 := '00000000-0000-4000-8000-0000000000f3'; p1 := '00000000-0000-4000-8000-0000000000f4';
  -- the negative-hours fixture: SEC19's timesheets_hours_range check (0 to 24 hours) now refuses such a row, so it is
  -- planted past that check (dropped here, inside this rolled-back transaction); T2 pins the function's own refusal
  alter table public.timesheets drop constraint if exists timesheets_hours_range;
  insert into public.timesheets (id, tenant_id, project_id, hours, is_billable, invoiced) values
    (a2, v_t, v_pa, 1.5, true, false), (a1, v_t, v_pa, 2.25, true, false), (a3, v_t, v_pa, 0.25, true, false),
    (b2, v_t, v_pb, 3, true, false), (b1, v_t, v_pb, 1, true, false),
    (n1, v_t, null, 0.5, true, false),
    (x_nb, v_t, v_pa, 4, false, false), (x_inv, v_t, v_pa, 4, true, true), (x_neg, v_t, v_pb, -2, true, false),
    (x_other, v_tb, null, 4, true, false),
    (g0, v_t, v_pg, 1, true, false), (g1, v_t, v_pg, 1, true, false), (g2, v_t, v_pg, 1, true, false),
    (k1, v_t, v_pd, 0.333, true, false), (k2, v_t, v_pd, 0.333, true, false), (k3, v_t, v_pd, 0.333, true, false),
    (p1, v_t, null, 0.5, true, false);

  -- ---- T2 all or nothing (before T1, while every good entry is open) ------------------------------------
  for v_txt, v_ids, v_who in
    select * from (values
      ('other_org', array[a1, b1, x_other], 'ERR 22023: 1 of the entries were not found among your organisation''s timesheet entries%nothing was invoiced.'),
      ('unknown',   array[a1, b1, gen_random_uuid()], 'ERR 22023: 1 of the entries were not found among your organisation''s timesheet entries%nothing was invoiced.'),
      ('not_billable', array[a1, b1, x_nb], 'ERR 22023: 1 of the entries are not billable; nothing was invoiced.'),
      ('negative_hours', array[a1, b1, x_neg], 'ERR 22023: 1 of the entries have negative hours; nothing was invoiced.'),
      ('invoiced',  array[a1, b1, x_inv], 'ERR 22023: 1 of the entries are already invoiced%Nothing was invoiced.')) as v(k, ids, expected)
  loop
    res := pg_temp.run(v_mgr, v_ids, 80);
    if coalesce(res, '') not like v_who then
      fails := fails || coalesce('[T2 ' || v_txt || ': not refused: ' || res || '] ', '[timesheet_invoice_transaction_regression:T2 failure (message had a NULL part)]');
    end if;
  end loop;
  if exists (select 1 from public.invoices where tenant_id in (v_t, v_tb))
     or exists (select 1 from public.timesheets where id in (a1, a2, a3, b1, b2, n1, x_nb, x_neg, x_other) and invoiced)
     or exists (select 1 from public.invoice_counters where tenant_id in (v_t, v_tb)) then
    fails := fails || coalesce('[T2 a refused run left an invoice, a mark or a number behind] ', '[timesheet_invoice_transaction_regression:T2b failure (message had a NULL part)]');
  end if;

  -- ---- T4 only staff of the entries' own organisation -------------------------------------------------
  for v_who, v_uid in
    select * from (values ('signed_out', null::uuid), ('no_organisation', v_nobody), ('worker', v_emp),
                          ('dedicated_auditor', v_aud_only), ('manager_and_auditor', v_aud), ('other_manager', v_mgr_b)) as v(w, u)
  loop
    res := pg_temp.run(v_uid, array[a1, b1], 80);
    -- each refused where expected, by its own message: the auditor write block on invoices would refuse a legacy
    -- manager-and-auditor login too (42501), but only after the entries were locked and a number drawn
    -- (the pattern is set first: PL/pgSQL reads an IF condition up to its first THEN, so no CASE inside it)
    v_expected := case v_who
         when 'other_manager' then 'ERR 22023: %not found among your organisation''s timesheet entries%'
         when 'signed_out' then 'ERR 42501: permission denied for function invoice_timesheet_entries%'
         when 'no_organisation' then 'ERR 42501: Only a signed-in member of an organisation%'
         else 'ERR 42501: Only a manager or admin of the organisation%' end;
    if coalesce(res, '') not like v_expected then
      fails := fails || coalesce('[T4 ' || v_who || ': not refused as expected: ' || res || '] ', '[timesheet_invoice_transaction_regression:T4 failure (message had a NULL part)]');
    end if;
  end loop;
  -- signed in (the authenticated role) but with no user in the claims: refused by the function itself
  res := pg_temp.run_as('authenticated', jsonb_build_object('role', 'authenticated'), array[a1, b1], 80);
  if coalesce(res, '') not like 'ERR 42501: Only a signed-in member%' then
    fails := fails || coalesce('[T4 no_user: not refused as expected: ' || res || '] ', '[timesheet_invoice_transaction_regression:T4a failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.invoices where tenant_id in (v_t, v_tb))
     or exists (select 1 from public.timesheets where id in (a1, b1) and invoiced)
     or exists (select 1 from public.invoice_counters where tenant_id in (v_t, v_tb)) then
    fails := fails || coalesce('[T4 a refused caller changed something] ', '[timesheet_invoice_transaction_regression:T4b failure (message had a NULL part)]');
  end if;

  -- ---- T5 the rate and the list -----------------------------------------------------------------------
  for v_txt in select unnest(array['null', '0', '-1', 'NaN', '100000.01']) loop
    res := pg_temp.run(v_mgr, array[a1], case when v_txt = 'null' then null else v_txt::numeric end);
    if coalesce(res, '') not like 'ERR 22023: Enter the hourly rate%' then
      fails := fails || coalesce('[T5 rate ' || v_txt || ': not refused: ' || res || '] ', '[timesheet_invoice_transaction_regression:T5a failure (message had a NULL part)]');
    end if;
  end loop;
  res := pg_temp.run(v_mgr, '{}'::uuid[], 80);
  if res is distinct from '{"created": []}' then
    fails := fails || coalesce('[T5 empty list: ' || res || '] ', '[timesheet_invoice_transaction_regression:T5b failure (message had a NULL part)]');
  end if;
  res := pg_temp.run(v_mgr, null::uuid[], 80);
  if res is distinct from '{"created": []}' then
    fails := fails || coalesce('[T5 no list: ' || res || '] ', '[timesheet_invoice_transaction_regression:T5c failure (message had a NULL part)]');
  end if;
  res := pg_temp.run(v_mgr, array(select gen_random_uuid() from generate_series(1, 2001)), 80);
  if coalesce(res, '') not like 'ERR 22023: At most 2,000%' then
    fails := fails || coalesce('[T5 2,001 entries: not refused: ' || res || '] ', '[timesheet_invoice_transaction_regression:T5d failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.invoices where tenant_id = v_t) or exists (select 1 from public.timesheets where id = a1 and invoiced) then
    fails := fails || coalesce('[T5 a refused run changed something] ', '[timesheet_invoice_transaction_regression:T5e failure (message had a NULL part)]');
  end if;

  -- ---- T3 a re-run after a failure ----------------------------------------------------------------------
  -- Beta's invoice fails on insert, after Alpha's went in (Alpha's first entry sorts first)
  perform set_config('tsi.fail_beta', 'on', true);
  res := pg_temp.run(v_mgr, array[b2, a1, n1, a3, b1, a2, a1], 80);
  perform set_config('tsi.fail_beta', 'off', true);
  if coalesce(res, '') not like 'ERR P0001: planted failure for TSI Beta%' then
    fails := fails || coalesce('[T3a the run with a failing insert was not refused by it: ' || res || '] ', '[timesheet_invoice_transaction_regression:T3a failure (message had a NULL part)]');
  end if;
  if exists (select 1 from public.invoices where tenant_id = v_t)
     or exists (select 1 from public.timesheets where id in (a1, a2, a3, b1, b2, n1) and invoiced)
     or exists (select 1 from public.invoice_counters where tenant_id = v_t) then
    fails := fails || coalesce('[T3b the failed run left an invoice, a mark or a number behind] ', '[timesheet_invoice_transaction_regression:T3b failure (message had a NULL part)]');
  end if;

  -- ---- T1 the same run, once the cause is gone, bills every entry once ----------------------------------
  res := pg_temp.run(v_mgr, array[b2, a1, n1, a3, b1, a2, a1], 80);
  j := case when coalesce(res, 'ERR') like 'ERR%' then null else res::jsonb end;
  if j is null or jsonb_array_length(j->'created') is distinct from 3 then
    fails := fails || coalesce('[T1a result: ' || res || '] ', '[timesheet_invoice_transaction_regression:T1a failure (message had a NULL part)]');
  else
    select string_agg(concat_ws('|', x->>'invoice_number', x->>'project_name', x->>'hours', x->>'total', x->>'entries'), ' ' order by x->>'invoice_number')
      into v_txt from jsonb_array_elements(j->'created') x;
    if v_txt is distinct from 'TS-0001|TSI Alpha|4.00|320.00|3 TS-0002|TSI Beta|4.00|320.00|2 TS-0003|Time without a project|0.50|40.00|1' then
      fails := fails || coalesce('[T1b created: ' || v_txt || '] ', '[timesheet_invoice_transaction_regression:T1b failure (message had a NULL part)]');
    end if;
  end if;
  select string_agg(concat_ws('|', invoice_number, status, subtotal, tax_amount, total, source_type, source_id, created_by = v_mgr, due_date = (now() at time zone public.tenant_tz(v_t))::date + 30, partner_id is null), ' ' order by invoice_number)
    into v_txt from public.invoices where tenant_id = v_t and deleted_at is null;
  if v_txt is distinct from concat_ws(' ',
       concat_ws('|', 'TS-0001', 'draft', '320.00', '0.00', '320.00', 'timesheet', a1, true, true, true),
       concat_ws('|', 'TS-0002', 'draft', '320.00', '0.00', '320.00', 'timesheet', b1, true, true, true),
       concat_ws('|', 'TS-0003', 'draft', '40.00', '0.00', '40.00', 'timesheet', n1, true, true, true)) then
    fails := fails || coalesce('[T1c invoices: ' || coalesce(v_txt, '(none)') || '] ', '[timesheet_invoice_transaction_regression:T1c failure (message had a NULL part)]');
  end if;
  select notes into v_txt from public.invoices where tenant_id = v_t and invoice_number = 'TS-0001' and deleted_at is null;
  if v_txt is distinct from 'Billable hours: 4.00h @ $80/h — TSI Alpha (3 entries)' then
    fails := fails || coalesce('[T1d notes: ' || coalesce(v_txt, '(none)') || '] ', '[timesheet_invoice_transaction_regression:T1d failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.timesheets where id in (a1, a2, a3, b1, b2, n1) and invoiced) <> 6
     or (select invoiced from public.timesheets where id = x_nb) is distinct from false
     or (select invoiced from public.timesheets where id = x_neg) is distinct from false
     or (select invoiced from public.timesheets where id = x_other) is distinct from false
     or exists (select 1 from public.timesheets where id in (g0, g1, g2, k1, k2, k3, p1) and invoiced) then
    fails := fails || coalesce('[T1e not exactly the run''s entries were marked invoiced] ', '[timesheet_invoice_transaction_regression:T1e failure (message had a NULL part)]');
  end if;
  if (select last_value from public.invoice_counters where tenant_id = v_t and prefix = 'TS') is distinct from 3 then
    fails := fails || coalesce('[T1f the TS counter is not at 3] ', '[timesheet_invoice_transaction_regression:T1f failure (message had a NULL part)]');
  end if;

  -- Q44 (T10): every timesheet invoice is due on the organisation's own date + 30, never the database's UTC date + 30
  -- (the TSI tenant sits at UTC+14, so the two dates differ for most of the UTC day and the old code fails here)
  if exists (select 1 from public.invoices
              where tenant_id = v_t and deleted_at is null
                and due_date is distinct from (now() at time zone public.tenant_tz(v_t))::date + 30) then
    fails := fails || coalesce('[T10 a timesheet invoice is not due on the organisation''s date + 30] ',
                               '[timesheet_invoice_transaction_regression:T10 failure (message had a NULL part)]');
  end if;

  -- a third run with the same entries is refused and creates nothing
  res := pg_temp.run(v_mgr, array[a1, b1, n1], 80);
  if coalesce(res, '') not like 'ERR 22023: %already invoiced%' then
    fails := fails || coalesce('[T3c a run on billed entries was not refused: ' || res || '] ', '[timesheet_invoice_transaction_regression:T3c failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.invoices where tenant_id = v_t and deleted_at is null) <> 3
     or (select last_value from public.invoice_counters where tenant_id = v_t and prefix = 'TS') is distinct from 3 then
    fails := fails || coalesce('[T3d a run on billed entries created an invoice or took a number] ', '[timesheet_invoice_transaction_regression:T3d failure (message had a NULL part)]');
  end if;

  -- ---- T8 an entry already keying a live timesheet invoice ----------------------------------------------
  -- the old flow's invoice for Gamma's second entry, whose entries were never marked; g0 now sorts before it
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, total, source_type, source_id)
  values (v_t, 'OLD-1', 'draft', 2, 2, 'timesheet', g1) returning id into v_old;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, total, source_type, source_id)
  values (v_t, 'OLD-2', 'draft', 1, 1, 'timesheet', g2) returning id into v_old2;
  -- holders that must not refuse it (T9): another source type's, and another organisation's (planted past the
  -- invoice triggers, as legacy rows)
  set local session_replication_role = replica;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, total, source_type, source_id)
  values (v_t, 'EXP-1', 'draft', 1, 1, 'expense', g0), (v_tb, 'OTHER-1', 'draft', 1, 1, 'timesheet', g0);
  set local session_replication_role = origin;
  res := pg_temp.run(v_mgr, array[g0, g1, g2], 80);
  if coalesce(res, '') not like 'ERR 22023: Some of these entries are already on live timesheet invoice(s) OLD-1, OLD-2, though%Nothing was invoiced.' then
    fails := fails || coalesce('[T8a an entry on a live invoice was billed again: ' || res || '] ', '[timesheet_invoice_transaction_regression:T8a failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.invoices where tenant_id = v_t and deleted_at is null) <> 6
     or exists (select 1 from public.timesheets where id in (g0, g1, g2) and invoiced) then
    fails := fails || coalesce('[T8b the refused run changed something] ', '[timesheet_invoice_transaction_regression:T8b failure (message had a NULL part)]');
  end if;
  update public.invoices set deleted_at = now() where id in (v_old, v_old2);

  -- ---- T9 a number a live invoice already has is skipped ------------------------------------------------
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, total) values (v_t, 'TS-0004', 'draft', 1, 1);
  res := pg_temp.run(v_mgr, array[g2, g0, g1], 80);
  j := case when coalesce(res, 'ERR') like 'ERR%' then null else res::jsonb end;
  if j is null or (j->'created'->0->>'invoice_number') is distinct from 'TS-0005' or jsonb_array_length(j->'created') is distinct from 1 then
    fails := fails || coalesce('[T9 a hand-typed TS-0004 was not skipped, or a deleted, expense or other organisation''s holder refused the run: ' || res || '] ', '[timesheet_invoice_transaction_regression:T9 failure (message had a NULL part)]');
  end if;

  -- ---- T7 other staff roles; rounding -------------------------------------------------------------------
  -- three entries of 0.333h: 0.999h is billed as 1.00h, at $92.55 (not 0.999 x 92.55 = 92.46)
  res := pg_temp.run(v_cadm, array[k3, k1, k2], 92.55);
  j := case when coalesce(res, 'ERR') like 'ERR%' then null else res::jsonb end;
  if j is null or concat_ws('|', j->'created'->0->>'invoice_number', j->'created'->0->>'hours', j->'created'->0->>'total')
                  is distinct from 'TS-0006|1.00|92.55' then
    fails := fails || coalesce('[T7a company admin, rounding: ' || res || '] ', '[timesheet_invoice_transaction_regression:T7a failure (message had a NULL part)]');
  end if;
  select notes into v_txt from public.invoices where tenant_id = v_t and invoice_number = 'TS-0006' and deleted_at is null;
  if v_txt is distinct from 'Billable hours: 1.00h @ $92.55/h — TSI Delta (3 entries)' then
    fails := fails || coalesce('[T7b notes: ' || coalesce(v_txt, '(none)') || '] ', '[timesheet_invoice_transaction_regression:T7b failure (message had a NULL part)]');
  end if;
  res := pg_temp.run(v_padm, array[p1], 80);
  j := case when coalesce(res, 'ERR') like 'ERR%' then null else res::jsonb end;
  if j is null or concat_ws('|', j->'created'->0->>'invoice_number', j->'created'->0->>'total') is distinct from 'TS-0007|40.00' then
    fails := fails || coalesce('[T7c platform admin: ' || res || '] ', '[timesheet_invoice_transaction_regression:T7c failure (message had a NULL part)]');
  end if;
  if (select count(*) from public.timesheets where id in (g0, g1, g2, k1, k2, k3, p1) and invoiced) <> 7 then
    fails := fails || coalesce('[T7d not every later entry was marked] ', '[timesheet_invoice_transaction_regression:T7d failure (message had a NULL part)]');
  end if;

  -- ---- T6 hygiene -------------------------------------------------------------------------------------
  if (select p.prosecdef and p.provolatile = 'v' and coalesce(array_to_string(p.proconfig, ','), '') like '%search_path=%'
        from pg_proc p where p.oid = 'public.invoice_timesheet_entries(uuid[], numeric)'::regprocedure) is distinct from true then
    fails := fails || coalesce('[T6a not volatile security definer with a pinned search_path] ', '[timesheet_invoice_transaction_regression:T6a failure (message had a NULL part)]');
  end if;
  if not has_function_privilege('authenticated', 'public.invoice_timesheet_entries(uuid[], numeric)', 'execute')
     or has_function_privilege('anon', 'public.invoice_timesheet_entries(uuid[], numeric)', 'execute') then
    fails := fails || coalesce('[T6b authenticated must have execute and anon must not] ', '[timesheet_invoice_transaction_regression:T6b failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then
    raise exception 'timesheet_invoice_transaction_regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'timesheet_invoice_transaction_regression PASS';
end $$;

rollback;
