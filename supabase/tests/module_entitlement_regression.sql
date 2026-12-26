-- 20261226060300_module_entitlement_on_data (board task SEC6): module entitlement, role and subscription state are
-- enforced on the data, not only by the menu. Runs in CI against a database built from migrations; rolled back.
--
-- Pins:
--   M  module gate: a module's tables are usable only while the organisation has it switched on, its plan includes
--      it and it is not expired. A manager of a Business organisation reads and writes CRM deals; with CRM switched
--      off, or after a downgrade that left the row switched on, they see none and cannot write; an Enterprise-only
--      module (payroll, purchase) switched on in a Business organisation stays closed; the platform organisation is
--      not held to its plan; one of several modules is enough (products: inventory, sales or purchase)
--   R  roles: a support worker cannot insert, update or delete CRM deals, e-learning courses or enrollments (no
--      self-marked completion), or their own appraisal; managers can; a viewer cannot write
--   E  expiry: once the organisation's trial has ended with no paid subscription, or a failed payment's grace has
--      run out, it is read-only: its members read its data (clients, CRM) and change nothing (insert, update,
--      delete); once its 30-day window has ended it is closed: they read none of it; profile, subscription and
--      module rows stay readable so an administrator can pay; during payment grace and before the trial ends
--      everything works; the platform organisation never expires; a login with no organisation (portal) is not
--      affected; the worker app's session stops while read-only and starts again with access
--   T  definer paths: a write made inside a definer function (past the policies) is still held to the row's
--      organisation's modules by the write trigger, and so is an expired organisation; a service-role call is not,
--      nor is a write made by another trigger; a read-only organisation's login writes no core record through a
--      definer function either (the read-only guard); the email campaign functions and a worker's payslips list
--      check the module too, the payslips list still answering while read-only
--   L  what else an expired organisation keeps while read-only (notifications, marking them read, its customer
--      contracts) and loses once closed, and keeps throughout (writing logs); an administrator cannot set the
--      platform flag
--   F  the functions: who may execute them, and what they answer; a subcontractor workspace keeps payroll as an
--      add-on (and only payroll, and only until it exits); the definer functions that read paid modules' tables,
--      pinned so a new one is reviewed
--   C  catalogue: every gated table carries the module gate with its modules (read: module_data_readable; write:
--      module_in_use), staff writes where listed and the write trigger; every tenant table but the listed
--      exemptions carries the access gate (read: caller_read_open; write and delete: caller_access_open) and the
--      read-only guard trigger; the log, contract and file gates exist

begin;

create temp table me_fail (msg text) on commit drop;
create temp table me_res (probe text) on commit drop;
create temp table me_ids (k text primary key, v uuid) on commit drop;
grant insert, select on me_fail, me_res, me_ids to authenticated, anon;

create function pg_temp.me(k text) returns uuid language sql stable as $f$ select v from me_ids where me_ids.k = $1 $f$;

create function pg_temp.me_expect(p_probe text, p_got text, p_want text) returns void
language plpgsql as $f$
begin
  insert into me_res values (p_probe);
  if p_got is distinct from p_want then
    insert into me_fail values (coalesce(format('[%s got %s, want %s]', p_probe, coalesce(p_got, '<null>'), p_want),
                                         '[module_entitlement_regression.sql: a failure message had a NULL part]'));
  end if;
end $f$;

-- a count (as text) run as `p_uid` (authenticated), or 'err:<sqlstate>'
create function pg_temp.me_count(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_state text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    v := 'err:' || v_state;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return v;
end $f$;

-- a write as `p_uid`, undone: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.me_try(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'me_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'me_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- the first word of the error a call as `p_uid` raises ('ok' when none), undone either way
create function pg_temp.me_err(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_msg text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    raise exception using errcode = 'P0001', message = 'me_undo';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := case when v_msg = 'me_undo' then 'ok' else split_part(v_msg, ':', 1) end;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return v;
end $f$;

-- ── fixtures (triggers on: a new organisation gets its plan's modules from tenant_plan_sync_modules) ──────────────
do $$
declare k text; t text; v_today date := current_date;
begin
  -- b: Business, live trial; x: Business, trial ended; g: Business, payment failed 3 days ago (in grace);
  -- l: Business, payment failed 15 days ago (grace over); p: the platform organisation stand-in (is_platform)
  foreach t in array array['b', 'x', 'g', 'l', 'p'] loop
    insert into me_ids values ('t_' || t, gen_random_uuid());
    insert into public.tenants (id, name, slug, plan, trial_ends_at, is_platform)
    values (pg_temp.me('t_' || t), 'ME ' || t, 'me-' || t || '-' || substr(md5(random()::text), 1, 8), 'business',
            case t when 'x' then now() - interval '1 day' else now() + interval '20 days' end, t = 'p');
  end loop;
  -- the platform stand-in is past its trial too: it must never expire
  update public.tenants set trial_ends_at = now() - interval '1 day' where id = pg_temp.me('t_p');
  insert into public.subscriptions (tenant_id, name, status, is_platform_billing, stripe_subscription_id, past_due_since)
  values (pg_temp.me('t_g'), 'Platform', 'past_due', true, 'sub_me_g', now() - interval '3 days'),
         (pg_temp.me('t_l'), 'Platform', 'past_due', true, 'sub_me_l', now() - interval '15 days');

  foreach k in array array['mgr', 'worker', 'viewer', 'cadm', 'mgr_x', 'worker_x', 'mgr_g', 'mgr_l', 'mgr_p', 'portal'] loop
    insert into me_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.me(k), 'authenticated', 'authenticated', k || '-' || pg_temp.me(k) || '@me.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.me(k), null, k)
    on conflict (id) do update set tenant_id = null;
  end loop;
  update public.profiles set tenant_id = pg_temp.me('t_b') where id in (pg_temp.me('mgr'), pg_temp.me('worker'), pg_temp.me('viewer'), pg_temp.me('cadm'));
  update public.profiles set tenant_id = pg_temp.me('t_x') where id in (pg_temp.me('mgr_x'), pg_temp.me('worker_x'));
  update public.profiles set tenant_id = pg_temp.me('t_g') where id = pg_temp.me('mgr_g');
  update public.profiles set tenant_id = pg_temp.me('t_l') where id = pg_temp.me('mgr_l');
  update public.profiles set tenant_id = pg_temp.me('t_p') where id = pg_temp.me('mgr_p');
  insert into public.user_roles (user_id, role) values
    (pg_temp.me('mgr'), 'manager'), (pg_temp.me('worker'), 'employee'), (pg_temp.me('viewer'), 'viewer'), (pg_temp.me('cadm'), 'company_admin'),
    (pg_temp.me('mgr_x'), 'manager'), (pg_temp.me('worker_x'), 'employee'), (pg_temp.me('mgr_g'), 'manager'),
    (pg_temp.me('mgr_l'), 'manager'), (pg_temp.me('mgr_p'), 'manager'), (pg_temp.me('portal'), 'client')
  on conflict do nothing;

  insert into me_ids values ('e_w', gen_random_uuid()), ('e_wx', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id, is_active) values
    (pg_temp.me('e_w'), pg_temp.me('t_b'), 'ME Worker', pg_temp.me('worker'), true),
    (pg_temp.me('e_wx'), pg_temp.me('t_x'), 'ME Worker X', pg_temp.me('worker_x'), true);

  -- data in each organisation
  foreach t in array array['b', 'x', 'g', 'l', 'p'] loop
    insert into me_ids values ('c_' || t, gen_random_uuid()), ('d_' || t, gen_random_uuid());
    insert into public.clients (id, tenant_id, name, segment, status) values (pg_temp.me('c_' || t), pg_temp.me('t_' || t), 'ME client ' || t, 'ndis', 'active');
    insert into public.crm_deals (id, tenant_id, title, stage, value) values (pg_temp.me('d_' || t), pg_temp.me('t_' || t), 'ME deal ' || t, 'new', 1000);
  end loop;
  -- the portal login is the participant of b's client (a login with no organisation)
  update public.clients set user_id = pg_temp.me('portal') where id = pg_temp.me('c_b');

  insert into me_ids values ('course', gen_random_uuid()), ('enrol', gen_random_uuid()), ('appraisal', gen_random_uuid());
  insert into public.courses (id, tenant_id, title, status) values (pg_temp.me('course'), pg_temp.me('t_b'), 'ME course', 'published');
  insert into public.enrollments (id, tenant_id, course_id, user_id, status, progress)
  values (pg_temp.me('enrol'), pg_temp.me('t_b'), pg_temp.me('course'), pg_temp.me('worker'), 'not_started', 0);

  -- appraisals is an Enterprise module: turn b into an Enterprise organisation's twin for that probe below
  -- purchase orders in b (Business) and in the platform organisation; l's own customer contract;
  -- notifications for l's and g's managers; an approved pay run with the b worker's entry
  insert into public.purchase_orders (tenant_id, order_number) values (pg_temp.me('t_b'), 'ME-PO-B'), (pg_temp.me('t_p'), 'ME-PO-P');
  insert into public.subscriptions (tenant_id, name, status, is_platform_billing) values (pg_temp.me('t_l'), 'ME contract', 'active', false);
  insert into me_ids values ('inv_l', gen_random_uuid());
  set local session_replication_role = replica;   -- an issued invoice with one line, as the invoicing steps leave it
  insert into public.invoices (id, tenant_id, invoice_number) values (pg_temp.me('inv_l'), pg_temp.me('t_l'), 'ME-INV-L');
  insert into public.invoice_items (invoice_id, description, quantity, unit_price) values (pg_temp.me('inv_l'), 'ME line', 1, 10);
  set local session_replication_role = origin;
  insert into public.notifications (tenant_id, user_id, title) values (pg_temp.me('t_l'), pg_temp.me('mgr_l'), 'ME note l'), (pg_temp.me('t_g'), pg_temp.me('mgr_g'), 'ME note g');
  insert into me_ids values ('run', gen_random_uuid());
  set local session_replication_role = replica;   -- an approved run as it stands after the pay-run steps
  insert into public.payroll_runs (id, tenant_id, run_number, period_start, period_end, status, approved_at)
  values (pg_temp.me('run'), pg_temp.me('t_b'), 'ME-P', current_date - 14, current_date - 1, 'approved', now());
  insert into public.payroll_entries (tenant_id, payroll_run_id, employee_id) values (pg_temp.me('t_b'), pg_temp.me('run'), pg_temp.me('e_w'));
  set local session_replication_role = origin;

  insert into public.worker_mobile_sessions (tenant_id, employee_id, session_token_hash, expires_at)
  values (pg_temp.me('t_x'), pg_temp.me('e_wx'), encode(digest('me-token-x', 'sha256'), 'hex'), now() + interval '1 day'),
         (pg_temp.me('t_b'), pg_temp.me('e_w'), encode(digest('me-token-b', 'sha256'), 'hex'), now() + interval '1 day');
end $$;

-- ── M: the module gate ────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare q_deals text := format('select count(*)::text from public.crm_deals where tenant_id = %L', pg_temp.me('t_b'));
        ins_deal text := format($q$insert into public.crm_deals (tenant_id, title, stage, value) values (%L, 'ME new', 'new', 5)$q$, pg_temp.me('t_b'));
begin
  perform pg_temp.me_expect('M0 a new Business organisation has CRM switched on by its plan',
    (select is_enabled::text from public.tenant_modules where tenant_id = pg_temp.me('t_b') and module_id = 'crm'), 'true');
  perform pg_temp.me_expect('M1 a manager reads the CRM deals', pg_temp.me_count(pg_temp.me('mgr'), q_deals), '1');
  perform pg_temp.me_expect('M2 a manager adds a deal', pg_temp.me_try(pg_temp.me('mgr'), ins_deal), 'rows:1');

  update public.tenant_modules set is_enabled = false where tenant_id = pg_temp.me('t_b') and module_id = 'crm';
  perform pg_temp.me_expect('M3 with CRM switched off the deals are hidden', pg_temp.me_count(pg_temp.me('mgr'), q_deals), '0');
  perform pg_temp.me_expect('M4 and cannot be added', pg_temp.me_try(pg_temp.me('mgr'), ins_deal), 'err:42501');
  update public.tenant_modules set is_enabled = true where tenant_id = pg_temp.me('t_b') and module_id = 'crm';

  -- a downgrade that left CRM switched on (the row written around the plan sync)
  update public.tenants set plan = 'starter' where id = pg_temp.me('t_b');
  update public.tenant_modules set is_enabled = true where tenant_id = pg_temp.me('t_b') and module_id = 'crm';
  perform pg_temp.me_expect('M5 a module the plan does not include stays closed even if switched on', pg_temp.me_count(pg_temp.me('mgr'), q_deals), '0');
  update public.tenants set plan = 'business' where id = pg_temp.me('t_b');
  perform pg_temp.me_expect('M6 back on Business the deals are there again', pg_temp.me_count(pg_temp.me('mgr'), q_deals), '1');

  -- Enterprise-only modules forced on in a Business organisation
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (pg_temp.me('t_b'), 'payroll', true), (pg_temp.me('t_b'), 'purchase', true)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  perform pg_temp.me_expect('M7 payroll is closed to a Business organisation', pg_temp.me_try(pg_temp.me('mgr'), format(
    $q$insert into public.payroll_runs (tenant_id, run_number, period_start, period_end, status) values (%L, 'ME-1', current_date - 14, current_date - 1, 'draft')$q$, pg_temp.me('t_b'))), 'err:42501');
  perform pg_temp.me_expect('M8 purchase orders are closed to a Business organisation', pg_temp.me_count(pg_temp.me('mgr'),
    format('select count(*)::text from public.purchase_orders where tenant_id = %L', pg_temp.me('t_b'))), '0');
  -- one of several modules is enough: products serve sales (Business) as well as inventory and purchase
  perform pg_temp.me_expect('M9 products are open through sales', pg_temp.me_try(pg_temp.me('mgr'), format(
    $q$insert into public.products (tenant_id, name) values (%L, 'ME product')$q$, pg_temp.me('t_b'))), 'rows:1');
  -- the platform organisation is not held to its plan
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (pg_temp.me('t_p'), 'payroll', true)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  perform pg_temp.me_expect('M10 the platform organisation uses a module outside its plan', pg_temp.me_count(pg_temp.me('mgr_p'),
    'select public.module_in_use(''{payroll}'')::text'), 'true');
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (pg_temp.me('t_p'), 'purchase', true)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  perform pg_temp.me_expect('M11 and reads its purchase orders (the M8 count is not empty for want of rows)', pg_temp.me_count(pg_temp.me('mgr_p'),
    format('select count(*)::text from public.purchase_orders where tenant_id = %L', pg_temp.me('t_p'))), '1');
end $$;

-- ── R: roles on the module tables ─────────────────────────────────────────────────────────────────────────────────
do $$
declare probe record;
begin
  for probe in select * from (values
    ('R1 a worker adds a CRM deal', format($q$insert into public.crm_deals (tenant_id, title, stage, value) values (%L, 'W', 'new', 1)$q$, pg_temp.me('t_b')), 'err:42501'),
    ('R2 a worker edits a CRM deal', format($q$update public.crm_deals set value = 2 where id = %L$q$, pg_temp.me('d_b')), 'rows:0'),
    ('R3 a worker deletes a CRM deal', format($q$delete from public.crm_deals where id = %L$q$, pg_temp.me('d_b')), 'rows:0'),
    ('R4 a worker creates a course', format($q$insert into public.courses (tenant_id, title, status) values (%L, 'W', 'draft')$q$, pg_temp.me('t_b')), 'err:42501'),
    ('R5 a worker marks their own enrollment completed', format($q$update public.enrollments set status = 'completed', progress = 100 where id = %L$q$, pg_temp.me('enrol')), 'rows:0')
  ) p(name, sql, want) loop
    perform pg_temp.me_expect(probe.name, pg_temp.me_try(pg_temp.me('worker'), probe.sql), probe.want);
  end loop;
  perform pg_temp.me_expect('R6 a worker still reads the deals', pg_temp.me_count(pg_temp.me('worker'),
    format('select count(*)::text from public.crm_deals where id = %L', pg_temp.me('d_b'))), '1');
  perform pg_temp.me_expect('R7 a manager records a completion', pg_temp.me_try(pg_temp.me('mgr'),
    format($q$update public.enrollments set status = 'completed', progress = 100 where id = %L$q$, pg_temp.me('enrol'))), 'rows:1');
  perform pg_temp.me_expect('R8 a viewer adds a CRM deal', pg_temp.me_try(pg_temp.me('viewer'),
    format($q$insert into public.crm_deals (tenant_id, title, stage, value) values (%L, 'V', 'new', 1)$q$, pg_temp.me('t_b'))), 'err:42501');

  -- appraisals (Enterprise): with the module on, a worker still cannot change their own appraisal
  update public.tenants set plan = 'enterprise' where id = pg_temp.me('t_b');
  insert into me_ids values ('appr', gen_random_uuid());
  insert into public.appraisals (id, tenant_id, employee_id, rating, appraisal_date)
  values (pg_temp.me('appr'), pg_temp.me('t_b'), pg_temp.me('e_w'), 3, current_date);
  perform pg_temp.me_expect('R9 a worker changes their own appraisal', pg_temp.me_try(pg_temp.me('worker'),
    format($q$update public.appraisals set rating = 5 where id = %L$q$, pg_temp.me('appr'))), 'rows:0');
  perform pg_temp.me_expect('R10 a manager changes it', pg_temp.me_try(pg_temp.me('mgr'),
    format($q$update public.appraisals set rating = 4 where id = %L$q$, pg_temp.me('appr'))), 'rows:1');
  update public.tenants set plan = 'business' where id = pg_temp.me('t_b');
end $$;

-- ── E: expiry ─────────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare t text; who text; v text;
begin
  perform pg_temp.me_expect('E0 the states the fixtures meant',
    concat_ws(',', public.tenant_trial_status(pg_temp.me('t_b')) ->> 'state', public.tenant_trial_status(pg_temp.me('t_x')) ->> 'state',
              public.tenant_trial_status(pg_temp.me('t_g')) ->> 'state', public.tenant_trial_status(pg_temp.me('t_l')) ->> 'state',
              public.tenant_trial_status(pg_temp.me('t_p')) ->> 'state'),
    'trial,expired,paid,expired,exempt');
  perform pg_temp.me_expect('E0b and their access (no window recorded yet: read-only)',
    concat_ws(',', public.tenant_access_state(pg_temp.me('t_b')), public.tenant_access_state(pg_temp.me('t_x')),
              public.tenant_access_state(pg_temp.me('t_g')), public.tenant_access_state(pg_temp.me('t_l')),
              public.tenant_access_state(pg_temp.me('t_p'))),
    'open,read_only,open,read_only,open');

  -- read-only: trial over (x) and grace over (l): everything readable, nothing changed
  foreach t in array array['x', 'l'] loop
    who := 'mgr_' || t;
    perform pg_temp.me_expect('E1 ' || t || ': clients readable', pg_temp.me_count(pg_temp.me(who),
      format('select count(*)::text from public.clients where tenant_id = %L', pg_temp.me('t_' || t))), '1');
    perform pg_temp.me_expect('E2 ' || t || ': CRM readable', pg_temp.me_count(pg_temp.me(who),
      format('select count(*)::text from public.crm_deals where tenant_id = %L', pg_temp.me('t_' || t))), '1');
    perform pg_temp.me_expect('E3 ' || t || ': no new client', pg_temp.me_try(pg_temp.me(who), format(
      $q$insert into public.clients (tenant_id, name, segment, status) values (%L, 'ME late', 'ndis', 'active')$q$, pg_temp.me('t_' || t))), 'err:42501');
    perform pg_temp.me_expect('E4 ' || t || ': no change to a client', pg_temp.me_try(pg_temp.me(who), format(
      $q$update public.clients set name = 'ME changed' where id = %L$q$, pg_temp.me('c_' || t))), 'err:42501');
    perform pg_temp.me_expect('E4b ' || t || ': no client removed', pg_temp.me_try(pg_temp.me(who), format(
      $q$delete from public.clients where id = %L$q$, pg_temp.me('c_' || t))), 'rows:0');
    perform pg_temp.me_expect('E4c ' || t || ': no CRM deal added (the module''s write check)', pg_temp.me_try(pg_temp.me(who), format(
      $q$insert into public.crm_deals (tenant_id, title, stage, value) values (%L, 'ME late', 'new', 1)$q$, pg_temp.me('t_' || t))), 'err:42501');
    -- what an administrator needs to pay stays readable
    perform pg_temp.me_expect('E5 ' || t || ': own profile readable', pg_temp.me_count(pg_temp.me(who),
      format('select count(*)::text from public.profiles where id = %L', pg_temp.me(who))), '1');
    perform pg_temp.me_expect('E6 ' || t || ': modules readable', pg_temp.me_count(pg_temp.me(who),
      format('select (count(*) > 0)::text from public.tenant_modules where tenant_id = %L', pg_temp.me('t_' || t))), 'true');
    perform pg_temp.me_expect('E7 ' || t || ': caller_access_open, caller_read_open', pg_temp.me_count(pg_temp.me(who),
      'select public.caller_access_open()::text || '','' || public.caller_read_open()::text'), 'false,true');
  end loop;
  -- a table with no tenant_id of its own (an invoice's lines) is held through its parent's organisation
  perform pg_temp.me_expect('E7b l: no change to an invoice''s lines either', pg_temp.me_err(pg_temp.me('mgr_l'), format(
    $q$update public.invoice_items set description = 'ME changed' where invoice_id = %L$q$, pg_temp.me('inv_l'))), 'organisation_read_only');
  perform pg_temp.me_expect('E7c l: the lines are still readable', pg_temp.me_count(pg_temp.me('mgr_l'), format(
    'select count(*)::text from public.invoice_items where invoice_id = %L', pg_temp.me('inv_l'))), '1');
  perform pg_temp.me_expect('E7d l: printing is recorded (print_jobs), so prints keep working', pg_temp.me_try(pg_temp.me('mgr_l'), format(
    $q$insert into public.print_jobs (tenant_id, user_id, document_type, document_title, status) values (%L, %L, 'invoice', 'ME', 'completed')$q$,
    pg_temp.me('t_l'), pg_temp.me('mgr_l'))), 'rows:1');
  perform pg_temp.me_expect('E7e l: a client''s numbers still decrypt for a manager', pg_temp.me_count(pg_temp.me('mgr_l'), format(
    'select count(*)::text from public.decrypt_client_pii(%L)', pg_temp.me('c_l'))), '1');
  perform pg_temp.me_expect('E8 l: the subscription screen''s rows and its own contract are readable', pg_temp.me_count(pg_temp.me('mgr_l'),
    format('select count(*)::text from public.subscriptions where tenant_id = %L', pg_temp.me('t_l'))), '2');
  -- a lapsed trial is moved to the free plan (expire_trials), which switches its paid modules off: its CRM deals
  -- stay readable in the window, and still cannot be added to
  update public.tenants set plan = 'free' where id = pg_temp.me('t_x');
  perform pg_temp.me_expect('E8b x on free, CRM switched off by the plan sync', (select is_enabled::text from public.tenant_modules
    where tenant_id = pg_temp.me('t_x') and module_id = 'crm'), 'false');
  perform pg_temp.me_expect('E8c x: its CRM deals are still readable in the window', pg_temp.me_count(pg_temp.me('mgr_x'),
    format('select count(*)::text from public.crm_deals where tenant_id = %L', pg_temp.me('t_x'))), '1');
  perform pg_temp.me_expect('E8d x: and still not added to', pg_temp.me_try(pg_temp.me('mgr_x'), format(
    $q$insert into public.crm_deals (tenant_id, title, stage, value) values (%L, 'ME late', 'new', 1)$q$, pg_temp.me('t_x'))), 'err:42501');
  perform pg_temp.me_expect('E8e x: in the window every module reads, none acts', concat_ws(',',
    public.module_readable_for_tenant(pg_temp.me('t_x'), 'payroll'), public.module_readable_for_tenant(pg_temp.me('t_x'), 'crm'),
    public.module_active_for_tenant(pg_temp.me('t_x'), 'crm'), public.module_allowed_for_tenant(pg_temp.me('t_x'), 'crm')), 't,t,f,f');
  perform pg_temp.me_expect('E9 x: a worker reads too (their own employee record)', pg_temp.me_count(pg_temp.me('worker_x'),
    format('select count(*)::text from public.employees where user_id = %L', pg_temp.me('worker_x'))), '1');

  -- in grace (g), on trial (b) and the platform organisation (p): business as usual
  perform pg_temp.me_expect('E10 in payment grace the clients are there', pg_temp.me_count(pg_temp.me('mgr_g'),
    format('select count(*)::text from public.clients where tenant_id = %L', pg_temp.me('t_g'))), '1');
  perform pg_temp.me_expect('E11 on trial the clients are there', pg_temp.me_count(pg_temp.me('mgr'),
    format('select count(*)::text from public.clients where tenant_id = %L', pg_temp.me('t_b'))), '1');
  perform pg_temp.me_expect('E12 the platform organisation never expires', pg_temp.me_count(pg_temp.me('mgr_p'),
    format('select count(*)::text from public.clients where tenant_id = %L', pg_temp.me('t_p'))), '1');
  perform pg_temp.me_expect('E13 a login with no organisation is not held to it', pg_temp.me_count(pg_temp.me('portal'),
    'select public.caller_access_open()::text'), 'true');

  -- the worker app records work: it stops while read-only
  select string_agg(coalesce(s.employee_id::text, 'none'), ',') into v from public.worker_mobile_validate_session('me-token-x') s;
  perform pg_temp.me_expect('E14 the worker app session of a read-only organisation stops', coalesce(v, 'none'), 'none');
  select string_agg(s.employee_id::text, ',') into v from public.worker_mobile_validate_session('me-token-b') s;
  perform pg_temp.me_expect('E15 a live organisation''s session works', v, pg_temp.me('e_w')::text);

  -- closed: x's window has ended
  insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at)
  values (pg_temp.me('t_x'), 'trial_ended', now() - interval '12 hours', now() - interval '1 hour');
  perform pg_temp.me_expect('E18 x: closed once its window has ended', public.tenant_access_state(pg_temp.me('t_x')), 'closed');
  perform pg_temp.me_expect('E19 x closed: clients hidden', pg_temp.me_count(pg_temp.me('mgr_x'),
    format('select count(*)::text from public.clients where tenant_id = %L', pg_temp.me('t_x'))), '0');
  perform pg_temp.me_expect('E20 x closed: CRM hidden', pg_temp.me_count(pg_temp.me('mgr_x'),
    format('select count(*)::text from public.crm_deals where tenant_id = %L', pg_temp.me('t_x'))), '0');
  perform pg_temp.me_expect('E21 x closed: no new client', pg_temp.me_try(pg_temp.me('mgr_x'), format(
    $q$insert into public.clients (tenant_id, name, segment, status) values (%L, 'ME late', 'ndis', 'active')$q$, pg_temp.me('t_x'))), 'err:42501');
  perform pg_temp.me_expect('E22 x closed: own profile and modules still readable', pg_temp.me_count(pg_temp.me('mgr_x'),
    format('select (select count(*) from public.profiles where id = %L) || '','' || ((select count(*) from public.tenant_modules where tenant_id = %L) > 0)',
           pg_temp.me('mgr_x'), pg_temp.me('t_x'))), '1,true');
  perform pg_temp.me_expect('E23 x closed: a worker sees nothing (not even their own employee record)', pg_temp.me_count(pg_temp.me('worker_x'),
    format('select count(*)::text from public.employees where user_id = %L', pg_temp.me('worker_x'))), '0');
  perform pg_temp.me_expect('E24 x closed: caller_read_open', pg_temp.me_count(pg_temp.me('mgr_x'), 'select public.caller_read_open()::text'), 'false');
  perform pg_temp.me_expect('E25 x closed: no client''s numbers decrypt', pg_temp.me_count(pg_temp.me('mgr_x'), format(
    'select count(*)::text from public.decrypt_client_pii(%L)', pg_temp.me('c_x'))), '0');
  -- a window left from an earlier lapse (opened before this one began) does not close it
  update public.tenant_lapse_windows set opened_at = now() - interval '40 days', closes_at = now() - interval '9 days' where tenant_id = pg_temp.me('t_x');
  perform pg_temp.me_expect('E26 x: an earlier lapse''s window does not count: read-only again', public.tenant_access_state(pg_temp.me('t_x')), 'read_only');
  update public.tenant_lapse_windows set opened_at = now() - interval '12 hours', closes_at = now() - interval '1 hour' where tenant_id = pg_temp.me('t_x');

  -- renewing (here a new trial) brings everything back, whatever the window said
  update public.tenants set trial_ends_at = now() + interval '5 days' where id = pg_temp.me('t_x');
  select string_agg(s.employee_id::text, ',') into v from public.worker_mobile_validate_session('me-token-x') s;
  perform pg_temp.me_expect('E16 with access back the session works again', v, pg_temp.me('e_wx')::text);
  perform pg_temp.me_expect('E17 and so does the data', pg_temp.me_count(pg_temp.me('mgr_x'),
    format('select count(*)::text from public.clients where tenant_id = %L', pg_temp.me('t_x'))), '1');
end $$;

-- ── T: definer paths ──────────────────────────────────────────────────────────────────────────────────────────────
-- A definer function owned by a superuser writes past every policy, like the app's RPCs; a temp table's trigger
-- stands in for a write made by another trigger.
create function pg_temp.me_definer_deal(p_tenant uuid) returns void language sql security definer as $f$
  insert into public.crm_deals (tenant_id, title, stage, value) values (p_tenant, 'ME definer', 'new', 7) $f$;
create function pg_temp.me_definer_move(p_deal uuid, p_tenant uuid) returns void language sql security definer as $f$
  update public.crm_deals set tenant_id = p_tenant where id = p_deal $f$;
create function pg_temp.me_definer_clear(p_tenant uuid) returns void language sql security definer as $f$
  delete from public.crm_deals where tenant_id = p_tenant and title = 'ME definer' $f$;
create function pg_temp.me_definer_client(p_tenant uuid) returns void language sql security definer as $f$
  insert into public.clients (tenant_id, name, segment, status) values (p_tenant, 'ME definer client', 'ndis', 'active') $f$;
create function pg_temp.me_definer_rename(p_client uuid) returns void language sql security definer as $f$
  update public.clients set name = 'ME renamed by a definer' where id = p_client $f$;
create temp table me_side (tenant_id uuid) on commit drop;
grant insert on me_side to authenticated;
create function pg_temp.me_side_deal() returns trigger language plpgsql security definer as $f$
begin
  insert into public.crm_deals (tenant_id, title, stage, value) values (new.tenant_id, 'ME side', 'new', 8);
  return new;
end $f$;
create trigger me_side_deal after insert on me_side for each row execute function pg_temp.me_side_deal();

do $$
declare q text := format('select pg_temp.me_definer_deal(%L)', pg_temp.me('t_b'));
begin
  perform pg_temp.me_expect('T1 a manager writes a deal through a definer function', pg_temp.me_try(pg_temp.me('mgr'), q), 'rows:1');
  update public.tenant_modules set is_enabled = false where tenant_id = pg_temp.me('t_b') and module_id = 'crm';
  perform pg_temp.me_expect('T2 with CRM switched off the definer function cannot write it either', pg_temp.me_try(pg_temp.me('mgr'), q), 'err:42501');
  perform pg_temp.me_expect('T3 a service-role call (no signed-in login) is not held to it', pg_temp.me_try(null, q), 'rows:1');
  perform pg_temp.me_expect('T4 a write made by another trigger is not held to it', pg_temp.me_try(pg_temp.me('mgr'),
    format('insert into me_side values (%L)', pg_temp.me('t_b'))), 'rows:1');
  perform pg_temp.me_expect('T5 a direct write by the same manager is refused', pg_temp.me_try(pg_temp.me('mgr'), format(
    $q$insert into public.crm_deals (tenant_id, title, stage, value) values (%L, 'ME direct', 'new', 9)$q$, pg_temp.me('t_b'))), 'err:42501');
  insert into public.crm_deals (tenant_id, title, stage, value) values (pg_temp.me('t_b'), 'ME definer', 'new', 7);
  perform pg_temp.me_expect('T5b a definer function still clears the module''s rows after it is switched off', pg_temp.me_try(pg_temp.me('mgr'),
    format('select pg_temp.me_definer_clear(%L)', pg_temp.me('t_b'))), 'rows:1');
  perform pg_temp.me_expect('T5d the refusal is the module''s', pg_temp.me_err(pg_temp.me('mgr'), q), 'module_not_enabled');
  update public.tenant_modules set is_enabled = true where tenant_id = pg_temp.me('t_b') and module_id = 'crm';
  perform pg_temp.me_expect('T6 an expired organisation cannot write through a definer function', pg_temp.me_try(pg_temp.me('mgr_l'),
    format('select pg_temp.me_definer_deal(%L)', pg_temp.me('t_l'))), 'err:42501');
  perform pg_temp.me_expect('T7 the row''s organisation counts, not the caller''s: b''s manager writes into l', pg_temp.me_try(pg_temp.me('mgr'),
    format('select pg_temp.me_definer_deal(%L)', pg_temp.me('t_l'))), 'err:42501');
  perform pg_temp.me_expect('T7b an update counts the organisation a row moves into: b''s deal moved to l', pg_temp.me_err(pg_temp.me('mgr'),
    format('select pg_temp.me_definer_move(%L, %L)', pg_temp.me('d_b'), pg_temp.me('t_l'))), 'module_not_enabled');
  perform pg_temp.me_expect('T7c and an update within b goes through', pg_temp.me_try(pg_temp.me('mgr'),
    format('select pg_temp.me_definer_move(%L, %L)', pg_temp.me('d_b'), pg_temp.me('t_b'))), 'rows:1');

  -- email campaigns (Enterprise marketing): every campaign function starts with _email_campaign_caller_tenant
  perform pg_temp.me_expect('T8 a Business organisation''s manager cannot list email campaigns (the module, not the role)',
    pg_temp.me_err(pg_temp.me('mgr'), 'select public.email_campaign_list()'), 'module_not_enabled');
  -- the scheduled sender (a job: no signed-in login) skips a campaign whose organisation may not send now
  insert into me_ids values ('camp', gen_random_uuid());
  set local session_replication_role = replica;
  insert into public.email_campaigns (id, tenant_id, name, status, scheduled_at, scheduled_by)
  values (pg_temp.me('camp'), pg_temp.me('t_b'), 'ME scheduled', 'scheduled', now() - interval '1 minute', pg_temp.me('mgr'));
  set local session_replication_role = origin;
  perform public.dispatch_due_email_campaigns(500);
  perform pg_temp.me_expect('T8b the scheduled sender marks a Business organisation''s campaign failed, unsent',
    (select status || ':' || split_part(coalesce(last_error, ''), ':', 1) from public.email_campaigns where id = pg_temp.me('camp')),
    'failed:module_not_enabled');
  -- a worker's payslips: none without payroll, the entry with it
  perform pg_temp.me_expect('T9 a Business organisation''s worker gets no payslips', pg_temp.me_count(pg_temp.me('worker'),
    'select count(*)::text from public.get_my_payslips()'), '0');
  update public.tenants set plan = 'enterprise' where id = pg_temp.me('t_b');
  perform pg_temp.me_expect('T10 on Enterprise the campaigns list', pg_temp.me_try(pg_temp.me('mgr'), 'select public.email_campaign_list()'), 'rows:1');
  perform pg_temp.me_expect('T11 and the payslip is there', pg_temp.me_count(pg_temp.me('worker'),
    'select count(*)::text from public.get_my_payslips()'), '1');
  -- b read-only (Enterprise, a failed payment's grace over): the payslip is still there to download, the campaigns
  -- (an action) stop
  insert into public.subscriptions (tenant_id, name, status, is_platform_billing, stripe_subscription_id, past_due_since)
  values (pg_temp.me('t_b'), 'Platform', 'past_due', true, 'sub_me_b', now() - interval '15 days');
  perform pg_temp.me_expect('T11a b is read-only now', public.tenant_access_state(pg_temp.me('t_b')), 'read_only');
  perform pg_temp.me_expect('T11b read-only: the payslip is still listed', pg_temp.me_count(pg_temp.me('worker'),
    'select count(*)::text from public.get_my_payslips()'), '1');
  perform pg_temp.me_expect('T11c read-only: email campaigns stop', pg_temp.me_err(pg_temp.me('mgr'), 'select public.email_campaign_list()'), 'module_not_enabled');
  delete from public.subscriptions where stripe_subscription_id = 'sub_me_b';
  update public.tenants set plan = 'business' where id = pg_temp.me('t_b');

  -- the read-only guard: l is read-only; its manager writes no core record through a definer function either
  perform pg_temp.me_expect('T12 a read-only organisation''s login adds no client through a definer function', pg_temp.me_try(pg_temp.me('mgr_l'),
    format('select pg_temp.me_definer_client(%L)', pg_temp.me('t_l'))), 'err:42501');
  perform pg_temp.me_expect('T13 the refusal is the read-only guard''s', pg_temp.me_err(pg_temp.me('mgr_l'),
    format('select pg_temp.me_definer_rename(%L)', pg_temp.me('c_l'))), 'organisation_read_only');
  perform pg_temp.me_expect('T14 a service-role call is not held to it', pg_temp.me_try(null,
    format('select pg_temp.me_definer_client(%L)', pg_temp.me('t_l'))), 'rows:1');
  perform pg_temp.me_expect('T15 an open organisation''s login writes through the same function', pg_temp.me_try(pg_temp.me('mgr'),
    format('select pg_temp.me_definer_client(%L)', pg_temp.me('t_b'))), 'rows:1');
end $$;

-- ── L: what else an expired organisation keeps while read-only, and loses once closed ─────────────────────────────
do $$
begin
  perform pg_temp.me_expect('L1 a read-only organisation''s manager still reads their notifications', pg_temp.me_count(pg_temp.me('mgr_l'),
    'select count(*)::text from public.notifications'), '1');
  perform pg_temp.me_expect('L1b and marks them read', pg_temp.me_try(pg_temp.me('mgr_l'),
    format('update public.notifications set is_read = true where user_id = %L', pg_temp.me('mgr_l'))), 'rows:1');
  perform pg_temp.me_expect('L1c but removes none', pg_temp.me_try(pg_temp.me('mgr_l'),
    format('delete from public.notifications where user_id = %L', pg_temp.me('mgr_l'))), 'rows:0');
  perform pg_temp.me_expect('L4b its own customer contracts are readable while read-only', pg_temp.me_count(pg_temp.me('mgr_l'),
    format('select string_agg(coalesce(is_platform_billing, false)::text, '','' order by is_platform_billing) from public.subscriptions where tenant_id = %L', pg_temp.me('t_l'))), 'false,true');
  perform pg_temp.me_expect('L4c but not changed', pg_temp.me_try(pg_temp.me('mgr_l'),
    format($q$update public.subscriptions set name = 'ME changed' where tenant_id = %L and not coalesce(is_platform_billing, false)$q$, pg_temp.me('t_l'))), 'err:42501');
  -- l's window ends
  insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at)
  values (pg_temp.me('t_l'), 'payment_failed', now() - interval '4 days', now() - interval '1 hour');
  perform pg_temp.me_expect('L1d closed: their notifications are hidden', pg_temp.me_count(pg_temp.me('mgr_l'),
    'select count(*)::text from public.notifications'), '0');
  perform pg_temp.me_expect('L2 in payment grace they are there', pg_temp.me_count(pg_temp.me('mgr_g'),
    'select count(*)::text from public.notifications'), '1');
  perform pg_temp.me_expect('L3 a closed organisation still writes its audit log', pg_temp.me_try(pg_temp.me('mgr_l'), format(
    $q$insert into public.audit_logs (tenant_id, user_id, action, entity_type) values (%L, %L, 'me_check', 'client')$q$,
    pg_temp.me('t_l'), pg_temp.me('mgr_l'))), 'rows:1');
  perform pg_temp.me_expect('L4 closed: its own customer contracts are hidden, the platform billing row is not', pg_temp.me_count(pg_temp.me('mgr_l'),
    format('select string_agg(coalesce(is_platform_billing, false)::text, '','' order by is_platform_billing) from public.subscriptions where tenant_id = %L', pg_temp.me('t_l'))), 'true');
  perform pg_temp.me_expect('L7 an organisation''s administrator cannot set the platform flag', pg_temp.me_try(pg_temp.me('cadm'),
    format('update public.tenants set is_platform = true where id = %L', pg_temp.me('t_b'))), 'err:42501');
  perform pg_temp.me_expect('L8 and still renames the organisation', pg_temp.me_try(pg_temp.me('cadm'),
    format($q$update public.tenants set name = 'ME b renamed' where id = %L$q$, pg_temp.me('t_b'))), 'rows:1');
end $$;

-- ── F: the functions ──────────────────────────────────────────────────────────────────────────────────────────────
do $$
begin
  perform pg_temp.me_expect('F1 service-only helpers', (select string_agg(format('%s:%s%s%s', p.proname,
      case when has_function_privilege('service_role', p.oid, 'execute') then 's' else '-' end,
      case when has_function_privilege('authenticated', p.oid, 'execute') then 'a' else '-' end,
      case when has_function_privilege('anon', p.oid, 'execute') then 'n' else '-' end), ',' order by p.proname)
      from pg_proc p where p.pronamespace = 'public'::regnamespace
       and p.proname in ('module_active_for_tenant', 'module_readable_for_tenant', 'module_allowed_for_tenant',
                         'tenant_access_open', 'tenant_read_open', 'tenant_access_state')),
    'module_active_for_tenant:s--,module_allowed_for_tenant:s--,module_readable_for_tenant:s--,tenant_access_open:s--,tenant_access_state:s--,tenant_read_open:s--');
  perform pg_temp.me_expect('F2 caller helpers: signed-in only', (select string_agg(format('%s:%s%s', p.proname,
      case when has_function_privilege('authenticated', p.oid, 'execute') then 'a' else '-' end,
      case when has_function_privilege('anon', p.oid, 'execute') then 'n' else '-' end), ',' order by p.proname)
      from pg_proc p where p.pronamespace = 'public'::regnamespace
       and p.proname in ('module_in_use', 'module_data_readable', 'caller_access_open', 'caller_read_open', 'tenant_lapse_status')),
    'caller_access_open:a-,caller_read_open:a-,module_data_readable:a-,module_in_use:a-,tenant_lapse_status:a-');
  perform pg_temp.me_expect('F3 definer with a fixed search path', (select string_agg(p.proname || ':' || p.prosecdef || ':' || (p.proconfig is not null), ',' order by p.proname)
      from pg_proc p where p.pronamespace = 'public'::regnamespace
       and p.proname in ('module_active_for_tenant', 'module_readable_for_tenant', 'module_allowed_for_tenant', 'tenant_access_open',
                         'tenant_read_open', 'tenant_access_state', 'module_in_use', 'module_data_readable', 'caller_access_open',
                         'caller_read_open', 'tenant_lapse_status', 'tg_tenant_read_only_guard')),
    'caller_access_open:true:true,caller_read_open:true:true,module_active_for_tenant:true:true,module_allowed_for_tenant:true:true,'
    'module_data_readable:true:true,module_in_use:true:true,module_readable_for_tenant:true:true,tenant_access_open:true:true,'
    'tenant_access_state:true:true,tenant_lapse_status:true:true,tenant_read_open:true:true,tg_tenant_read_only_guard:true:true');
  -- l is closed by now (L), g is in grace (open)
  perform pg_temp.me_expect('F4 the module checks answer', concat_ws(',',
    public.module_active_for_tenant(pg_temp.me('t_b'), 'crm'), public.module_active_for_tenant(pg_temp.me('t_b'), 'payroll'),
    public.module_active_for_tenant(pg_temp.me('t_l'), 'crm'), public.module_active_for_tenant(gen_random_uuid(), 'crm'),
    public.module_readable_for_tenant(pg_temp.me('t_b'), 'crm'), public.module_readable_for_tenant(pg_temp.me('t_l'), 'crm'),
    public.module_allowed_for_tenant(pg_temp.me('t_l'), 'crm'),
    public.tenant_access_open(pg_temp.me('t_l')), public.tenant_access_open(null), public.tenant_read_open(pg_temp.me('t_g'))),
    't,f,f,f,t,f,t,f,t,t');
end $$;

-- a subcontractor workspace (an entity's own tenant on professional, payroll switched on) keeps payroll as an add-on
do $$
declare v_w uuid := gen_random_uuid(); v_w2 uuid := gen_random_uuid(); v_e uuid := gen_random_uuid();
begin
  insert into public.tenants (id, name, slug, plan, trial_ends_at) values
    (v_w, 'ME workspace', 'me-ws-' || substr(md5(random()::text), 1, 8), 'professional', now() + interval '20 days'),
    (v_w2, 'ME not a workspace', 'me-nws-' || substr(md5(random()::text), 1, 8), 'professional', now() + interval '20 days');
  insert into public.tenant_modules (tenant_id, module_id, is_enabled) values (v_w, 'payroll', true), (v_w, 'purchase', true), (v_w2, 'payroll', true)
  on conflict (tenant_id, module_id) do update set is_enabled = true;
  insert into public.business_entities (id, tenant_id, entity_type, legal_name, status, own_tenant_id)
  values (v_e, pg_temp.me('t_p'), 'provider', 'ME Subcontractor', 'active', v_w);
  perform pg_temp.me_expect('F5 a workspace keeps payroll on professional; only payroll; not a tenant that is no workspace', concat_ws(',',
    public.module_allowed_for_tenant(v_w, 'payroll'), public.module_active_for_tenant(v_w, 'payroll'),
    public.module_allowed_for_tenant(v_w, 'purchase'), public.module_allowed_for_tenant(v_w2, 'payroll')), 't,t,f,f');
  update public.tenant_modules set is_enabled = false where tenant_id = v_w and module_id = 'payroll';
  perform pg_temp.me_expect('F6 switched off, the add-on is off', public.module_allowed_for_tenant(v_w, 'payroll')::text, 'false');
  update public.tenant_modules set is_enabled = true where tenant_id = v_w and module_id = 'payroll';
  -- a workspace is exempt from the lapse (owner decision, 26 Dec 2026): its trial over and unpaid, it stays open
  update public.tenants set trial_ends_at = now() - interval '40 days' where id in (v_w, v_w2);
  perform pg_temp.me_expect('F8 a lapsed workspace stays fully open, payroll included; a lapsed tenant that is no workspace does not', concat_ws(',',
    public.tenant_trial_status(v_w) ->> 'state', public.tenant_access_state(v_w), public.tenant_access_open(v_w),
    public.module_active_for_tenant(v_w, 'payroll'), public.tenant_is_subcontractor_workspace(v_w),
    public.tenant_access_state(v_w2)), 'expired,open,t,t,t,read_only');
  -- the hourly trial job leaves a workspace's plan alone (it would move it to free, switching payroll off)
  perform public.expire_trials();
  perform pg_temp.me_expect('F8b expire_trials keeps a workspace on its plan with payroll on, and moves a tenant that is no workspace', concat_ws(',',
    (select plan::text from public.tenants where id = v_w), (select is_enabled::text from public.tenant_modules where tenant_id = v_w and module_id = 'payroll'),
    (select plan::text from public.tenants where id = v_w2)), 'professional,true,free');
  update public.business_entities set status = 'exited', exited_at = now() where id = v_e;
  perform pg_temp.me_expect('F7 once the entity has exited PRTCAS, its plan decides', public.module_allowed_for_tenant(v_w, 'payroll')::text, 'false');
  perform pg_temp.me_expect('F9 and, unpaid, it lapses like any organisation', public.tenant_access_state(v_w), 'read_only');
end $$;

-- ── C: catalogue ──────────────────────────────────────────────────────────────────────────────────────────────────
create temp table me_gated (tbl text primary key, modules text, staff boolean) on commit drop;
insert into me_gated values
  ('crm_deals', 'crm', true), ('crm_contacts', 'crm,contacts,sales-agent', true), ('crm_activities', 'crm', true),
  ('leads', 'crm,sales-agent', true), ('sales_orders', 'sales', true), ('sales_order_items', 'sales', true),
  ('purchase_orders', 'purchase', true), ('purchase_order_items', 'purchase', true), ('supplier_invoices', 'purchase', true),
  ('reorder_rules', 'purchase,inventory', true), ('products', 'inventory,sales,purchase', true),
  ('stock_movements', 'inventory,sales,purchase', true), ('warehouses', 'inventory', true), ('projects', 'projects', true),
  ('workflows', 'workflows', true), ('workflow_actions', 'workflows', true), ('workflow_logs', 'workflows', true),
  ('vehicles', 'fleet', true), ('vehicle_costs', 'fleet', true), ('automation_rules', 'marketing-automation', true),
  ('email_campaigns', 'marketing-automation,sms-marketing,email-marketing', true),
  ('campaign_contacts', 'marketing-automation,sms-marketing,email-marketing', true),
  ('email_campaign_recipients', 'marketing-automation,sms-marketing,email-marketing', false),
  ('social_posts', 'social-marketing', true), ('courses', 'elearning', true), ('lessons', 'elearning', true),
  ('enrollments', 'elearning', true), ('appraisals', 'appraisals', true), ('field_tasks', 'field-service', true),
  ('referrals', 'referrals', true), ('bookings', 'appointments', true), ('appointment_types', 'appointments', true),
  ('locations', 'locations', true), ('applicants', 'recruitment', false), ('job_positions', 'recruitment,referrals', true),
  ('payroll_runs', 'payroll', false), ('payroll_entries', 'payroll', false), ('payslips', 'payroll', false),
  ('super_batches', 'payroll', false), ('super_records', 'payroll', true), ('payroll_entry_corrections', 'payroll', false),
  ('payroll_entry_flags', 'payroll', false), ('payroll_payment_batches', 'payroll', false), ('payroll_bank_sessions', 'payroll', false),
  ('usign_envelopes', 'usign', false), ('usign_recipients', 'usign', false), ('usign_fields', 'usign', false),
  ('usign_audit_events', 'usign', false), ('agents', 'agents,ai', true), ('agent_actions', 'agents,ai', true),
  ('agent_approvals', 'agents,ai', true), ('agent_memory', 'agents,ai', true), ('agent_messages', 'agents,ai', true),
  ('agent_plans', 'agents,ai', true), ('agent_scores', 'agents,ai', true), ('agent_sessions', 'agents,ai', true),
  ('agent_usage_logs', 'agents,ai', true), ('manufacturing_orders', 'inventory', true);

do $$
declare v text; v_n int;
  v_exempt constant text[] := array['profiles','subscriptions','tenant_modules','tenant_capabilities','tenant_settings',
    'billing_grace_notices','notifications','audit_logs','error_logs','security_logs','user_presence','user_role_history',
    'module_sessions','rate_limit_counters','help_conversations','help_guide_feedback','help_guide_misses',
    'tenant_lapse_windows','print_jobs',
    -- MPW1 (20261226124000): a login's memberships and role grants, read to sign in like its profile (user_roles had
    -- no tenant_id before MPW1, so it was never behind the gate); a worker whose active organisation has closed keeps
    -- its other memberships
    'tenant_memberships','user_role_grants'];
begin
  -- the gate: restrictive, every command, signed-in logins, the table's own modules in both USING and WITH CHECK
  select string_agg(g.tbl, ',' order by g.tbl) into v from me_gated g
   where not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = g.tbl
                      and p.policyname = 'entitlement_module_gate' and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL'
                      and p.roles = '{authenticated}'
                      and p.qual = format('( SELECT module_data_readable(%L::text[]) AS module_data_readable)', '{' || g.modules || '}')
                      and p.with_check = format('( SELECT module_in_use(%L::text[]) AS module_in_use)', '{' || g.modules || '}'));
  perform pg_temp.me_expect('C1 every paid module table has the module gate on its modules', v, null);
  select string_agg(g.tbl, ',' order by g.tbl) into v from me_gated g
   where g.staff
     and (select count(*) from pg_policies p where p.schemaname = 'public' and p.tablename = g.tbl
           and p.policyname in ('entitlement_staff_insert', 'entitlement_staff_update', 'entitlement_staff_delete')
           and p.permissive = 'RESTRICTIVE' and p.roles = '{authenticated}'
           and coalesce(p.qual, p.with_check) = '( SELECT is_tenant_staff(auth.uid()) AS is_tenant_staff)'
           and (p.cmd = 'DELETE' or p.with_check = '( SELECT is_tenant_staff(auth.uid()) AS is_tenant_staff)')) <> 3;
  perform pg_temp.me_expect('C2 staff-only writes where listed', v, null);
  select string_agg(c.relname, ',' order by c.relname) into v
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
     and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
     and not (c.relname = any (v_exempt))
     and not (exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                       and p.policyname = 'entitlement_access_open' and p.permissive = 'RESTRICTIVE' and p.cmd = 'ALL'
                       and p.roles = '{authenticated}'
                       and p.qual = '( SELECT caller_read_open() AS caller_read_open)'
                       and p.with_check = '( SELECT caller_access_open() AS caller_access_open)')
              and exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                           and p.policyname = 'entitlement_access_open_delete' and p.permissive = 'RESTRICTIVE' and p.cmd = 'DELETE'
                           and p.roles = '{authenticated}'
                           and p.qual = '( SELECT caller_access_open() AS caller_access_open)')
              and exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'trg_tenant_read_only_guard'
                           and t.tgenabled = 'O'
                           and pg_get_triggerdef(t.oid) = format('CREATE TRIGGER trg_tenant_read_only_guard BEFORE INSERT OR DELETE OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION tg_tenant_read_only_guard()', c.relname)));
  perform pg_temp.me_expect('C3 every tenant table has the access gate and the read-only guard (a new table needs them too)', v, null);
  -- (audit_logs, notifications and user_role_history have their own read, update and delete gates: C6)
  select count(*) into v_n from pg_policies p where p.schemaname = 'public' and p.tablename = any (v_exempt)
     and p.policyname = 'entitlement_access_open';
  select v_n + count(*) into v_n from pg_trigger t join pg_class c on c.oid = t.tgrelid
   where c.relnamespace = 'public'::regnamespace and c.relname = any (v_exempt) and t.tgname = 'trg_tenant_read_only_guard';
  perform pg_temp.me_expect('C4 the exempt tables do not', v_n::text, '0');
  -- tables without tenant_id whose rows hang off a gated tenant table carry the guard too
  select string_agg(c.relname, ',' order by c.relname) into v
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and c.relrowsecurity
     and not exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
     and exists (select 1 from pg_constraint con join pg_class pc on pc.oid = con.confrelid
                  where con.conrelid = c.oid and con.contype = 'f' and con.confrelid <> c.oid
                    and pc.relnamespace = 'public'::regnamespace and not (pc.relname = any (v_exempt))
                    and exists (select 1 from pg_attribute a where a.attrelid = con.confrelid and a.attname = 'tenant_id' and not a.attisdropped))
     and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'trg_tenant_read_only_guard' and t.tgenabled = 'O');
  perform pg_temp.me_expect('C3b every child table of a tenant table has the read-only guard', v, null);
  perform pg_temp.me_expect('C3c and there are such tables (invoice_items among them)', (select count(*) > 20 from pg_trigger t join pg_class c on c.oid = t.tgrelid
     where t.tgname = 'trg_tenant_read_only_guard' and not exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id'))::text
     || ',' || exists (select 1 from pg_trigger t where t.tgrelid = 'public.invoice_items'::regclass and t.tgname = 'trg_tenant_read_only_guard')::text, 'true,true');
  -- the write triggers (insert, update; once per statement), with the same modules (agent_memory: also written when
  -- AI drafts are rejected, on any plan; agents: laya_update_settings checks the ai module itself and switches Laya
  -- off after a downgrade)
  select string_agg(g.tbl, ',' order by g.tbl) into v from me_gated g
   where g.tbl not in ('agent_memory', 'agents')
     and (select string_agg(pg_get_triggerdef(t.oid), ' | ' order by t.tgname) from pg_trigger t
           where t.tgrelid = ('public.' || g.tbl)::regclass and not t.tgisinternal and t.tgname like 'trg_module_write_gate%')
         is distinct from
         (select format('CREATE TRIGGER trg_module_write_gate_ins AFTER INSERT ON public.%1$I REFERENCING NEW TABLE AS gate_new FOR EACH STATEMENT EXECUTE FUNCTION tg_module_write_gate(%2$s)'
                        || ' | CREATE TRIGGER trg_module_write_gate_upd AFTER UPDATE ON public.%1$I REFERENCING OLD TABLE AS gate_old NEW TABLE AS gate_new FOR EACH STATEMENT EXECUTE FUNCTION tg_module_write_gate(%2$s)',
                        g.tbl, string_agg(quote_literal(m), ', '))
            from unnest(string_to_array(g.modules, ',')) m);
  perform pg_temp.me_expect('C5 every paid module table but agent_memory and agents has the write trigger on its modules', v, null);
  -- r: caller_read_open, w: caller_access_open, -: none (USING / WITH CHECK)
  select string_agg(format('%s.%s:%s:%s/%s', p.tablename, p.policyname, p.cmd,
                           case when p.qual like '%caller_read_open()%' then 'r' when p.qual like '%caller_access_open()%' then 'w' else '-' end,
                           case when p.with_check like '%caller_read_open()%' then 'r' when p.with_check like '%caller_access_open()%' then 'w' else '-' end),
                    ', ' order by p.tablename, p.policyname) into v
    from pg_policies p
   where p.schemaname in ('public', 'storage') and p.permissive = 'RESTRICTIVE' and p.roles = '{authenticated}'
     and p.tablename in ('audit_logs', 'notifications', 'user_role_history', 'print_jobs', 'subscriptions', 'objects')
     and p.policyname like 'entitlement_access_open%';
  perform pg_temp.me_expect('C6 the log, contract and file gates', v,
    'audit_logs.entitlement_access_open_delete:DELETE:w/-, audit_logs.entitlement_access_open_read:SELECT:r/-, audit_logs.entitlement_access_open_update:UPDATE:w/w, '
    'notifications.entitlement_access_open_delete:DELETE:w/-, notifications.entitlement_access_open_read:SELECT:r/-, notifications.entitlement_access_open_update:UPDATE:r/r, '
    'objects.entitlement_access_open:ALL:r/w, objects.entitlement_access_open_delete:DELETE:w/-, '
    'print_jobs.entitlement_access_open_delete:DELETE:w/-, print_jobs.entitlement_access_open_read:SELECT:r/-, print_jobs.entitlement_access_open_update:UPDATE:w/w, '
    'subscriptions.entitlement_access_open_contracts:ALL:r/w, subscriptions.entitlement_access_open_contracts_delete:DELETE:w/-, '
    'user_role_history.entitlement_access_open_delete:DELETE:w/-, user_role_history.entitlement_access_open_read:SELECT:r/-, user_role_history.entitlement_access_open_update:UPDATE:w/w');
  -- Definer functions signed-in logins may call that touch a paid module's tables run past the module gate. Each one
  -- here was reviewed (SEC6): it checks the module itself (the email campaign functions, get_my_payslips, SEC7 part d's
  -- pay-run functions through _payroll_caller_tenant or their own check, and discard_payroll_run_draft: SEC7E,
  -- 20261226070700), it writes
  -- and its writes meet the write trigger (payroll, sales, purchase, stock, recruitment, the AI assistant's settings),
  -- it reads a summary or a setting (dashboard_stats, admin_nav_badges, location_rollup, get_income_statement,
  -- verify_payroll_schads, laya_settings_get, create_api_client; invoice_timesheet_entries reads project names for
  -- the invoice lines, and referral_first_contact_report only names referrals in a comment: it reads
  -- client_referrals; review_manual_timesheet reads payroll_runs only to refuse a manual entry inside a run that is
  -- no longer a draft, and fix_attendance_record only to say a fixed record is inside such a run, Q65), it is the
  -- worker app (expiry stops its session), the
  -- public careers page, platform-only (prtcas_*), or it records a manager rejecting an AI draft (agent_memory).
  -- Definer triggers are listed too, because the write triggers do not hold a write made by another trigger: these
  -- fire on the module's own tables (tg_link_esigned_agreement, tg_payroll_entry_lock, tg_workflow_event) or write
  -- the platform's leads from anonymous demo requests (tg_demo_request_to_lead); one only reads the status of the
  -- row's own pay run, to refuse changes to an approved or paid run's travel reimbursement, and writes nothing
  -- (tg_km_reimbursements_guard, SEC2; reviewed 2026-12-25). Functions anon may call are listed
  -- as well (no signed-in login, so the write triggers do not hold them).
  -- A new one fails this probe until it is reviewed and added.
  select string_agg(distinct p.proname, ',' order by p.proname) into v
    from pg_proc p, me_gated g
   where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.proname <> 'tg_module_write_gate'
     and (p.prorettype = 'trigger'::regtype
          or has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))
     and p.prosrc ~ ('\m' || g.tbl || '\M');
  perform pg_temp.me_expect('C8 the reviewed definer functions that touch paid modules'' tables', v,
    'adjust_stock,admin_nav_badges,approve_payroll_run,confirm_sales_order,correct_payroll_entry,'
    'create_api_client,dashboard_stats,discard_payroll_run_draft,dismiss_payroll_entry_flag,'
    'email_campaign_audience,email_campaign_delete,email_campaign_list,email_campaign_report,email_campaign_save,'
    'email_campaign_schedule,email_campaign_send_now,email_campaign_send_test,email_campaign_unschedule,'
    'fix_attendance_record,flag_payroll_entry,generate_payroll_run,get_income_statement,get_my_payslips,hire_applicant,'
    'invoice_timesheet_entries,laya_settings_get,laya_update_settings,location_rollup,mark_payroll_run_paid,'
    'payroll_run_status_for_super_batch,prtcas_sales_enquiries,prtcas_set_enquiry_status,public_career_position,'
    'public_careers,receive_purchase_order,recruitment_delete_position,recruitment_save_position,'
    'referral_first_contact_report,reject_pending_care_plan,reject_pending_hcp_prices,review_manual_timesheet,'
    'set_payroll_run_notes,'
    'tg_demo_request_to_lead,tg_km_reimbursements_guard,tg_link_esigned_agreement,tg_payroll_entry_lock,tg_workflow_event,'
    'verify_payroll_schads,worker_mobile_get_profile,worker_mobile_get_work_board');
  -- every table carrying an entitlement policy still plans for a signed-in login: a gate in a subquery on a table
  -- whose own policies read it again makes Postgres refuse the query as recursive (42P17)
  select string_agg(x.t, ',' order by x.t) into v from (
    select c.relname t, (select a.attname from pg_attribute a where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped order by a.attnum limit 1) col
      from pg_class c where c.relnamespace = 'public'::regnamespace
       and exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname and p.policyname like 'entitlement_%')) x
   where pg_temp.me_count(pg_temp.me('mgr'), format('explain select * from public.%1$I', x.t)) like 'err:42P17'
      or pg_temp.me_count(pg_temp.me('mgr'), format('explain update public.%1$I set %2$I = %2$I', x.t, x.col)) like 'err:42P17'
      or pg_temp.me_count(pg_temp.me('mgr'), format('explain delete from public.%1$I', x.t)) like 'err:42P17'
      or pg_temp.me_count(pg_temp.me('mgr'), format('explain insert into public.%1$I select * from public.%1$I', x.t)) like 'err:42P17';
  perform pg_temp.me_expect('C9 no gated table is refused as recursive', v, null);
  select count(*) into v_n from me_gated;
  perform pg_temp.me_expect('C7 the list above is the migration''s', (select count(distinct tablename)::text from pg_policies
    where schemaname = 'public' and policyname = 'entitlement_module_gate'), v_n::text);
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from me_res;
  for r in select msg from me_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 120 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[module_entitlement_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'module entitlement regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'module entitlement regression PASS (% probes: M, R, T, L, E, F, C)', v_n;
end $$;

rollback;
