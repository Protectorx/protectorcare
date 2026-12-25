-- 20261226060300_module_entitlement_on_data and 20261226060400_tenant_lapse_window_purge (board task SEC6, owner
-- decision 25 Dec 2026): an expired organisation keeps read-only access for 30 days, its administrators are told,
-- and then a purge deletes its data and files. Runs in CI against a database built from migrations; rolled back.
--
-- Pins:
--   W  the access state: open (not expired), read_only (expired, no window yet or inside it), closed (window over);
--      renewing makes it open whatever the window says; the app's status answer is for the organisation's own logins
--   N  the hourly job: an expired organisation gets a 30-day window ending at midnight and its company admins (only)
--      are told in the app and by email, with the last day; a second run sends nothing again; a renewed
--      organisation's window goes; the platform and open organisations get none; the 7-day and 1-day notices go
--      out on time without moving the close, the 1-day one never before the 7-day one, and a late one moves the
--      close so that what it says holds, reopening a window that had closed; an organisation with no admin is
--      recorded as nobody told
--   P  the purge: it refuses an organisation that is not closed, the platform, one with a notice missing or no admin
--      told, a legal hold, a real run while the setting is off, and a row of another organisation that a cascade
--      would delete (each refusal recorded, the latest replacing the one before); a dry run reports the real
--      counts and changes nothing (rows, logins, roles, triggers); a real run leaves no row with the
--      organisation's tenant_id in any table, removes its row, keeps its logins without it or their roles,
--      clears another organisation's link to it, touches no other organisation's rows, restores every trigger
--      (the audit log and retention guards hold again), lists its files and no one else's, and records one row of
--      counts with no personal data; its files are removed through the edge route's two functions; a second
--      purge is refused; the daily runner dry-runs once per closed window, and purges once live
--   G  grants: everything is the service role's, the setting is not even that; the schedules

begin;

create temp table tl_fail (msg text) on commit drop;
create temp table tl_res (probe text) on commit drop;
create temp table tl_ids (k text primary key, v uuid) on commit drop;
create temp table tl_snap (k text primary key, val text) on commit drop;
grant insert, select on tl_fail, tl_res, tl_ids, tl_snap to authenticated, anon;

create function pg_temp.tl(k text) returns uuid language sql stable as $f$ select v from tl_ids where tl_ids.k = $1 $f$;

create function pg_temp.tl_expect(p_probe text, p_got text, p_want text) returns void
language plpgsql as $f$
begin
  insert into tl_res values (p_probe);
  if p_got is distinct from p_want then
    insert into tl_fail values (coalesce(format('[%s got %s, want %s]', p_probe, coalesce(p_got, '<null>'), p_want),
                                         '[tenant_lapse_purge_regression.sql: a failure message had a NULL part]'));
  end if;
end $f$;

-- the same check for blocks that are undone afterwards (their writes to tl_fail would be undone too): the failure
-- text, or '' when it holds
create function pg_temp.tl_chk(p_probe text, p_got text, p_want text) returns text
language sql stable as $f$
  select case when p_got is distinct from p_want
              then coalesce(format('[%s got %s, want %s] ', p_probe, coalesce(p_got, '<null>'), p_want),
                            '[tenant_lapse_purge_regression.sql: a failure message had a NULL part] ')
              else '' end $f$;

-- a value (as text) a query gives when run as `p_uid` (authenticated), or 'err:<sqlstate>'
create function pg_temp.tl_as(p_uid uuid, p_sql text) returns text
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

-- the same, on a session verified with a second factor (aal2)
create function pg_temp.tl_as2(p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_state text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', 'aal2')::text, true);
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

-- the first word of the error a call as `p_uid` raises ('ok' when none); p_aal2 for a verified session
create function pg_temp.tl_err(p_uid uuid, p_sql text, p_aal2 boolean default false) returns text
language plpgsql as $f$
declare v text; v_msg text;
begin
  perform set_config('request.jwt.claims', case when p_aal2
    then json_build_object('sub', p_uid, 'role', 'authenticated', 'aal', 'aal2')::text
    else json_build_object('sub', p_uid, 'role', 'authenticated')::text end, true);
  perform set_config('role', 'authenticated', true);
  begin
    execute p_sql;
    v := 'ok';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := split_part(v_msg, ':', 1);
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return v;
end $f$;

-- rows with this tenant_id in every public table that has the column
create function pg_temp.tl_rows(p_tenant uuid) returns bigint
language plpgsql as $f$
declare r record; n bigint; total bigint := 0;
begin
  for r in select c.oid::regclass as t from pg_class c
            where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
              and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
  loop
    execute format('select count(*) from %s where tenant_id = $1', r.t) into n using p_tenant;
    total := total + n;
  end loop;
  return total;
end $f$;

-- every user trigger and whether it is enabled
create function pg_temp.tl_triggers() returns text language sql stable as $f$
  select md5(string_agg(g.tgrelid::regclass::text || '.' || g.tgname || ':' || g.tgenabled::text, ',' order by g.tgrelid::regclass::text, g.tgname))
    from pg_trigger g where not g.tgisinternal $f$;

-- ── fixtures ──────────────────────────────────────────────────────────────────────────────────────────────────────
do $$
declare k text; t text;
begin
  -- x, n, z: Business, trial ended (expired); o: on trial (open); p: the platform stand-in, past its trial
  foreach t in array array['x', 'n', 'z', 'o', 'p'] loop
    insert into tl_ids values ('t_' || t, gen_random_uuid());
    insert into public.tenants (id, name, slug, plan, trial_ends_at, is_platform, timezone)
    values (pg_temp.tl('t_' || t), 'TL ' || t, 'tl-' || t || '-' || substr(md5(random()::text), 1, 8), 'business',
            case t when 'o' then now() + interval '20 days' else now() - interval '1 day' end, t = 'p', 'Australia/Perth');
  end loop;

  update public.tenants set trial_ends_at = now() - interval '32 days' where id = pg_temp.tl('t_z');

  -- xa: x's company admin; xm: x's manager; nm: n's manager (n has no admin); za: z's admin; zw: z's worker;
  -- oa: o's admin
  foreach k in array array['xa', 'xm', 'nm', 'za', 'zw', 'zaud', 'zx', 'zo', 'zp', 'zq', 'oa'] loop
    insert into tl_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.tl(k), 'authenticated', 'authenticated', k || '-' || pg_temp.tl(k) || '@tl.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.tl(k), null, 'TL person ' || k)
    on conflict (id) do update set tenant_id = null;
  end loop;
  update public.profiles set tenant_id = pg_temp.tl('t_x') where id in (pg_temp.tl('xa'), pg_temp.tl('xm'));
  update public.profiles set tenant_id = pg_temp.tl('t_n') where id = pg_temp.tl('nm');
  update public.profiles set tenant_id = pg_temp.tl('t_z') where id in (pg_temp.tl('za'), pg_temp.tl('zw'), pg_temp.tl('zaud'), pg_temp.tl('zx'), pg_temp.tl('zp'), pg_temp.tl('zq'));
  update public.profiles set tenant_id = pg_temp.tl('t_o') where id in (pg_temp.tl('oa'), pg_temp.tl('zo'));
  insert into public.user_roles (user_id, role) values
    (pg_temp.tl('xa'), 'company_admin'), (pg_temp.tl('xm'), 'manager'), (pg_temp.tl('nm'), 'manager'),
    (pg_temp.tl('za'), 'company_admin'), (pg_temp.tl('zw'), 'employee'), (pg_temp.tl('zw'), 'family'), (pg_temp.tl('zaud'), 'auditor'),
    (pg_temp.tl('zx'), 'viewer'), (pg_temp.tl('zp'), 'viewer'), (pg_temp.tl('zq'), 'viewer'), (pg_temp.tl('oa'), 'company_admin')
  on conflict do nothing;

  -- z's records, and o's (the other organisation, which must come through untouched)
  foreach t in array array['z', 'o'] loop
    insert into tl_ids values ('c_' || t, gen_random_uuid());
    insert into public.clients (id, tenant_id, name, segment, status)
    values (pg_temp.tl('c_' || t), pg_temp.tl('t_' || t), 'TL ' || t || ' client Margaret Example', 'ndis', 'active');
    insert into public.client_notes (tenant_id, client_id, content) values (pg_temp.tl('t_' || t), pg_temp.tl('c_' || t), 'TL note ' || t);
    insert into public.incidents (tenant_id, client_id, description) values (pg_temp.tl('t_' || t), pg_temp.tl('c_' || t), 'TL incident ' || t);
    insert into public.audit_logs (tenant_id, action, entity_type) values (pg_temp.tl('t_' || t), 'tl_check', 'client');
  end loop;
  insert into tl_ids values ('e_zw', gen_random_uuid()), ('ent_z', gen_random_uuid()), ('ent_o', gen_random_uuid());
  insert into public.employees (id, tenant_id, full_name, user_id, is_active)
  values (pg_temp.tl('e_zw'), pg_temp.tl('t_z'), 'TL Worker Z', pg_temp.tl('zw'), true);
  -- zw also works for o (a login with access elsewhere: it only leaves z, keeping its family role); zx is named by one
  -- of o's tasks (deleting zx would clear that task's creator: it stays)
  insert into public.employees (tenant_id, full_name, user_id, is_active) values (pg_temp.tl('t_o'), 'TL Worker Z at O', pg_temp.tl('zw'), true);
  insert into public.tasks (tenant_id, title, created_by) values (pg_temp.tl('t_o'), 'TL o task', pg_temp.tl('zx'));
  -- zp and zq left o for z: o's enrolment names zp's profile and o's print job zq's (not auth.users). Deleting them would
  -- delete the enrolment and clear the print job's user: both stay (SEC6D)
  insert into tl_ids values ('course_o', gen_random_uuid());
  set local session_replication_role = replica;
  insert into public.courses (id, tenant_id, title) values (pg_temp.tl('course_o'), pg_temp.tl('t_o'), 'TL o course');
  insert into public.enrollments (course_id, tenant_id, user_id) values (pg_temp.tl('course_o'), pg_temp.tl('t_o'), pg_temp.tl('zp'));
  insert into public.print_jobs (tenant_id, document_type, user_id) values (pg_temp.tl('t_o'), 'invoice', pg_temp.tl('zq'));
  set local session_replication_role = origin;
  -- zo: o's login (its profile is in o) that also works for z: it only loses z's worker record
  insert into public.employees (tenant_id, full_name, user_id, is_active) values (pg_temp.tl('t_z'), 'TL O Login at Z', pg_temp.tl('zo'), true);
  -- ws: a subcontractor workspace (an entity's own tenant), its trial over and unpaid: exempt from the lapse
  insert into tl_ids values ('t_ws', gen_random_uuid());
  insert into public.tenants (id, name, slug, plan, trial_ends_at, timezone)
  values (pg_temp.tl('t_ws'), 'TL ws', 'tl-ws-' || substr(md5(random()::text), 1, 8), 'professional', now() - interval '40 days', 'Australia/Perth');
  insert into public.business_entities (tenant_id, entity_type, legal_name, status, own_tenant_id)
  values (pg_temp.tl('t_o'), 'plan_manager', 'TL WS Firm', 'active', pg_temp.tl('t_ws'));
  insert into public.notifications (tenant_id, user_id, title) values (pg_temp.tl('t_z'), pg_temp.tl('za'), 'TL note for za');
  insert into tl_ids values ('so_z', gen_random_uuid()), ('c_x', gen_random_uuid());
  set local session_replication_role = replica;
  insert into public.sales_orders (id, tenant_id, order_number) values (pg_temp.tl('so_z'), pg_temp.tl('t_z'), 'TL-SO-Z');
  insert into public.sales_order_items (order_id) values (pg_temp.tl('so_z'));
  set local session_replication_role = origin;
  insert into public.clients (id, tenant_id, name, segment, status, ndis_number_enc)
  values (pg_temp.tl('c_x'), pg_temp.tl('t_x'), 'TL x client', 'ndis', 'active', pgp_sym_encrypt('431234567', public._pii_key()));
  insert into public.clients (tenant_id, name, segment, status) values (pg_temp.tl('t_x'), 'TL x client two', 'ndis', 'active');
  insert into tl_ids values ('inv_x', gen_random_uuid()), ('inv_o', gen_random_uuid());
  set local session_replication_role = replica;
  insert into public.invoices (id, tenant_id, invoice_number) values (pg_temp.tl('inv_x'), pg_temp.tl('t_x'), 'TL-INV-X'),
                                                                     (pg_temp.tl('inv_o'), pg_temp.tl('t_o'), 'TL-INV-O');
  insert into public.invoice_items (invoice_id, description, quantity, unit_price) values
    (pg_temp.tl('inv_x'), 'TL x line 1', 1, 10), (pg_temp.tl('inv_x'), 'TL x line 2', 2, 20), (pg_temp.tl('inv_o'), 'TL o line', 1, 5);
  set local session_replication_role = origin;
  insert into public.employees (tenant_id, full_name, is_active, bank_account_number_enc)
  values (pg_temp.tl('t_x'), 'TL Worker X', true, pgp_sym_encrypt('123456789', public._pii_key())),
         (pg_temp.tl('t_x'), 'TL Worker X bad key', true, pgp_sym_encrypt('999', 'not-the-platform-key'));
  -- a tax file number, encrypted, with its mask (only the mask may leave the database)
  set local session_replication_role = replica;
  insert into public.employee_tax_declarations (tenant_id, employee_id, tfn_status, tfn_enc, tfn_mask, residency,
                                                claims_tax_free_threshold, signed_name, source)
  select pg_temp.tl('t_x'), e.id, 'provided', pgp_sym_encrypt('123456782', public._pii_key()), '••• ••• 782', 'resident', true,
         'TL Worker X', 'staff_paper'
    from public.employees e where e.tenant_id = pg_temp.tl('t_x') and e.full_name = 'TL Worker X';
  set local session_replication_role = origin;
  insert into tl_ids values ('prod_x', gen_random_uuid());
  set local session_replication_role = replica;
  insert into public.products (id, tenant_id, name) values (pg_temp.tl('prod_x'), pg_temp.tl('t_x'), 'TL x product');
  insert into public.invoice_items (invoice_id, description, quantity, unit_price, product_id)
  values (pg_temp.tl('inv_o'), 'TL o line naming x', 1, 1, pg_temp.tl('prod_x'));
  set local session_replication_role = origin;
  -- a plan-manager firm z holds (care-provider subcontractors are always held by PRTCAS), and o's entity whose own
  -- workspace is z (a link the purge clears)
  insert into public.business_entities (id, tenant_id, entity_type, legal_name)
  values (pg_temp.tl('ent_z'), pg_temp.tl('t_z'), 'plan_manager', 'TL Z Plan Manager'),
         (pg_temp.tl('ent_o'), pg_temp.tl('t_o'), 'provider', 'TL O Entity');
  -- (it has exited PRTCAS, so z is not a subcontractor workspace: only the link remains)
  update public.business_entities set own_tenant_id = pg_temp.tl('t_z'), status = 'exited', exited_at = now() - interval '60 days'
   where id = pg_temp.tl('ent_o');

  -- stored files (where this database has the storage schema)
  if to_regclass('storage.objects') is not null and to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name) values ('files', 'files'), ('subcontractor-docs', 'subcontractor-docs')
    on conflict do nothing;
    insert into storage.objects (bucket_id, name) values
      ('files', pg_temp.tl('t_z') || '/care-plan.pdf'),
      ('files', 'client-docs/' || pg_temp.tl('t_z') || '/referral.pdf'),
      ('files', 'agreements/' || pg_temp.tl('ent_z') || '-1735000000.pdf'),
      ('subcontractor-docs', pg_temp.tl('ent_z') || '/insurance.pdf'),
      ('files', pg_temp.tl('t_o') || '/keep.pdf');
  end if;

  -- z's window closed an hour ago, with every notice sent and its admin told the last one
  insert into public.tenant_lapse_windows (tenant_id, lock_reason, opened_at, closes_at, notice_opened_at, notice_7d_at, notice_1d_at)
  values (pg_temp.tl('t_z'), 'trial_ended', now() - interval '31 days', now() - interval '1 hour',
          now() - interval '31 days', now() - interval '7 days', now() - interval '1 day');
  insert into public.tenant_lapse_notices (tenant_id, window_opened_at, stage, channel, recipient_user_id, status)
  select pg_temp.tl('t_z'), w.opened_at, s.stage, c.channel, pg_temp.tl('za'), case c.channel when 'email' then 'queued' else 'sent' end
    from public.tenant_lapse_windows w, unnest(array['opened', '7_days', '1_day']) s(stage), unnest(array['in_app', 'email']) c(channel)
   where w.tenant_id = pg_temp.tl('t_z');
end $$;

-- ── W: the access state ───────────────────────────────────────────────────────────────────────────────────────────
do $$
begin
  perform pg_temp.tl_expect('W1 the states the fixtures meant (o open, x read_only without a window, z closed, p open)',
    concat_ws(',', public.tenant_access_state(pg_temp.tl('t_o')), public.tenant_access_state(pg_temp.tl('t_x')),
              public.tenant_access_state(pg_temp.tl('t_z')), public.tenant_access_state(pg_temp.tl('t_p')),
              public.tenant_access_state(null)),
    'open,read_only,closed,open,open');
  perform pg_temp.tl_expect('W1b a lapsed subcontractor workspace is open (exempt)', concat_ws(',',
    public.tenant_trial_status(pg_temp.tl('t_ws')) ->> 'state', public.tenant_access_state(pg_temp.tl('t_ws'))), 'expired,open');
  perform pg_temp.tl_expect('W2 the read and write checks follow it', concat_ws(',',
    public.tenant_read_open(pg_temp.tl('t_x')), public.tenant_access_open(pg_temp.tl('t_x')),
    public.tenant_read_open(pg_temp.tl('t_z')), public.tenant_access_open(pg_temp.tl('t_o'))), 't,f,f,t');
  perform pg_temp.tl_expect('W3 an admin reads their own organisation''s status', pg_temp.tl_as(pg_temp.tl('za'),
    format('select public.tenant_lapse_status(%L) ->> ''access''', pg_temp.tl('t_z'))), 'closed');
  perform pg_temp.tl_expect('W4 but not another organisation''s', pg_temp.tl_as(pg_temp.tl('xa'),
    format('select public.tenant_lapse_status(%L) ->> ''access''', pg_temp.tl('t_o'))), 'err:42501');
  perform pg_temp.tl_expect('W5 the status names the close', pg_temp.tl_as(pg_temp.tl('za'),
    format('select (public.tenant_lapse_status(%L) ->> ''closes_at'')::timestamptz < now()', pg_temp.tl('t_z'))), 'true');
  -- renewing (here: a new trial) makes z open whatever its window says
  update public.tenants set trial_ends_at = now() + interval '5 days' where id = pg_temp.tl('t_z');
  perform pg_temp.tl_expect('W6 a renewed organisation is open again before the purge', public.tenant_access_state(pg_temp.tl('t_z')), 'open');
  update public.tenants set trial_ends_at = now() - interval '32 days' where id = pg_temp.tl('t_z');
end $$;

-- ── N: the hourly notices ─────────────────────────────────────────────────────────────────────────────────────────
do $$
declare w public.tenant_lapse_windows; v_n int; v_last text; v_title text;
begin
  perform public.run_tenant_lapse_notices();
  select * into w from public.tenant_lapse_windows where tenant_id = pg_temp.tl('t_x');
  perform pg_temp.tl_expect('N1 an expired organisation gets a window: opened now, 30 days to local midnight, notice sent',
    concat_ws(',', w.opened_at = now(), w.closes_at > now() + interval '30 days', w.closes_at <= now() + interval '31 days',
              w.closes_at = public._tenant_lapse_midnight_after(now() + interval '30 days', 'Australia/Perth'),
              w.notice_opened_at = now(), w.lock_reason),
    't,t,t,t,t,trial_ended');
  perform pg_temp.tl_expect('N2 its company admin is told in the app and by email; its manager is not', (
    select string_agg(n.channel || ':' || n.status, ',' order by n.channel)
      from public.tenant_lapse_notices n where n.tenant_id = pg_temp.tl('t_x') and n.stage = 'opened'
       and n.recipient_user_id = pg_temp.tl('xa')) || '|' || (
    select count(*) from public.tenant_lapse_notices n where n.tenant_id = pg_temp.tl('t_x') and n.recipient_user_id = pg_temp.tl('xm')),
    'email:queued,in_app:sent|0');
  v_last := to_char(((w.closes_at at time zone 'Australia/Perth') - interval '1 second')::date, 'FMDD Mon YYYY');
  select title into v_title from public.notifications where user_id = pg_temp.tl('xa') and title like 'Your subscription has ended%';
  perform pg_temp.tl_expect('N3 the notice names the last day', v_title, 'Your subscription has ended: your records are read-only until ' || v_last);
  perform pg_temp.tl_expect('N3c while the purge is dry-run only, the notice says the data goes after 30 days unless they renew', (
    select (message like '%will be deleted after 30 days unless you renew%')::text from public.notifications
     where user_id = pg_temp.tl('xa') and title like 'Your subscription has ended%'), 'true');
  perform pg_temp.tl_expect('N3b the app is given the same last day, in the organisation''s time zone', pg_temp.tl_as(pg_temp.tl('xa'),
    format('select public.tenant_lapse_status(%L) ->> ''last_day''', pg_temp.tl('t_x'))), v_last);
  perform pg_temp.tl_expect('N4 the platform, an open organisation and a lapsed workspace get no window', (select count(*)::text from public.tenant_lapse_windows
    where tenant_id in (pg_temp.tl('t_p'), pg_temp.tl('t_o'), pg_temp.tl('t_ws'))), '0');

  select count(*) into v_n from public.tenant_lapse_notices where tenant_id = pg_temp.tl('t_x');
  perform public.run_tenant_lapse_notices();
  perform pg_temp.tl_expect('N5 a second run sends nothing again', (select count(*) from public.tenant_lapse_notices
    where tenant_id = pg_temp.tl('t_x'))::text, v_n::text);

  insert into public.tenant_lapse_windows (tenant_id, opened_at, closes_at) values (pg_temp.tl('t_o'), now() - interval '40 days', now() - interval '10 days');
  perform public.run_tenant_lapse_notices();
  perform pg_temp.tl_expect('N6 a renewed organisation''s window goes', (select count(*)::text from public.tenant_lapse_windows
    where tenant_id = pg_temp.tl('t_o')), '0');

  -- the 7-day notice is not sent early
  update public.tenant_lapse_windows set closes_at = now() + interval '7 days' + interval '1 hour' where tenant_id = pg_temp.tl('t_x');
  perform public.run_tenant_lapse_notices();
  perform pg_temp.tl_expect('N7a the 7-day notice waits for its day', (select (notice_7d_at is null)::text from public.tenant_lapse_windows
    where tenant_id = pg_temp.tl('t_x')), 'true');
  -- the 7-day notice on time: the close does not move
  update public.tenant_lapse_windows set closes_at = now() + interval '7 days' - interval '30 minutes' where tenant_id = pg_temp.tl('t_x');
  perform public.run_tenant_lapse_notices();
  select * into w from public.tenant_lapse_windows where tenant_id = pg_temp.tl('t_x');
  perform pg_temp.tl_expect('N7 the 7-day notice on time leaves the close where it was',
    concat_ws(',', w.notice_7d_at = now(), w.closes_at = now() + interval '7 days' - interval '30 minutes', w.notice_1d_at is null,
              (select count(*) from public.tenant_lapse_notices where tenant_id = pg_temp.tl('t_x') and stage = '7_days' and recipient_user_id = pg_temp.tl('xa'))),
    't,t,t,2');
  perform public.run_tenant_lapse_notices();
  perform pg_temp.tl_expect('N8 the 1-day notice waits for its day', (select (notice_1d_at is null)::text from public.tenant_lapse_windows
    where tenant_id = pg_temp.tl('t_x')), 'true');
  update public.tenant_lapse_windows set closes_at = now() + interval '23 hours' where tenant_id = pg_temp.tl('t_x');
  perform public.run_tenant_lapse_notices();
  select * into w from public.tenant_lapse_windows where tenant_id = pg_temp.tl('t_x');
  perform pg_temp.tl_expect('N9 the 1-day notice on time leaves the close where it was',
    concat_ws(',', w.notice_1d_at = now(), w.closes_at = now() + interval '23 hours'), 't,t');

  -- n has no admin: its notices are recorded as nobody told; a late 7-day notice moves the close
  perform pg_temp.tl_expect('N10 an organisation with no admin is recorded as nobody told', (
    select string_agg(stage || ':' || status || ':' || (recipient_user_id is null), ',') from public.tenant_lapse_notices
     where tenant_id = pg_temp.tl('t_n')), 'opened:no_contact:true');
  update public.tenant_lapse_windows set closes_at = now() + interval '2 days' where tenant_id = pg_temp.tl('t_n');
  perform public.run_tenant_lapse_notices();
  select * into w from public.tenant_lapse_windows where tenant_id = pg_temp.tl('t_n');
  perform pg_temp.tl_expect('N11 a late 7-day notice gives the 7 days it promises',
    concat_ws(',', w.notice_7d_at = now(), w.closes_at >= now() + interval '7 days'), 't,t');
  -- the 1-day notice never goes before the 7-day one
  update public.tenant_lapse_windows set closes_at = now() + interval '12 hours', notice_7d_at = null where tenant_id = pg_temp.tl('t_n');
  perform public.run_tenant_lapse_notices();
  select * into w from public.tenant_lapse_windows where tenant_id = pg_temp.tl('t_n');
  perform pg_temp.tl_expect('N12 when both are due the 7-day notice goes first, and moves the close',
    concat_ws(',', w.notice_7d_at = now(), w.notice_1d_at is null, w.closes_at >= now() + interval '7 days'), 't,t,t');
  -- a window that closed without its last notice opens again until that notice's day has passed
  update public.tenant_lapse_windows set opened_at = now() - interval '23 hours', closes_at = now() - interval '1 hour'
   where tenant_id = pg_temp.tl('t_n');
  perform pg_temp.tl_expect('N13a n is closed before the run', public.tenant_access_state(pg_temp.tl('t_n')), 'closed');
  perform public.run_tenant_lapse_notices();
  select * into w from public.tenant_lapse_windows where tenant_id = pg_temp.tl('t_n');
  perform pg_temp.tl_expect('N13 the late last notice reopens it for at least a day',
    concat_ws(',', w.notice_1d_at = now(), w.closes_at >= now() + interval '1 day', public.tenant_access_state(pg_temp.tl('t_n'))),
    't,t,read_only');
  -- a window left from an earlier lapse (opened before this one began) does not count, and the job replaces it
  update public.tenant_lapse_windows set opened_at = now() - interval '40 days', closes_at = now() - interval '9 days',
         notice_opened_at = now() - interval '40 days', notice_7d_at = now() - interval '16 days', notice_1d_at = now() - interval '10 days'
   where tenant_id = pg_temp.tl('t_n');
  perform pg_temp.tl_expect('N14a an earlier lapse''s window leaves the organisation read-only, not closed', public.tenant_access_state(pg_temp.tl('t_n')), 'read_only');
  perform public.run_tenant_lapse_notices();
  select * into w from public.tenant_lapse_windows where tenant_id = pg_temp.tl('t_n');
  perform pg_temp.tl_expect('N14 the job replaces it with a new window and tells them again',
    concat_ws(',', w.opened_at = now(), w.notice_opened_at = now(), w.notice_7d_at is null, w.notice_1d_at is null,
              w.closes_at > now() + interval '30 days'), 't,t,t,t,t');
end $$;

-- ── P: the purge ──────────────────────────────────────────────────────────────────────────────────────────────────
-- Fire the fixtures' deferred triggers now, as a committed transaction would have, so the purge runs on what it
-- would find in production.
set constraints all immediate;

do $$
declare v jsonb;
begin
  perform pg_temp.tl_expect('P0 the purge ships as dry runs only', (select live::text || ',' || batch_size from public.tenant_purge_setting), 'false,1');
  v := public.purge_lapsed_tenant(pg_temp.tl('t_x'));
  perform pg_temp.tl_expect('P1 a read-only organisation is not purged', split_part(v ->> 'refusal', ':', 1) || ':' || (v ->> 'status'), 'not_closed:refused');
  v := public.purge_lapsed_tenant(pg_temp.tl('t_p'));
  perform pg_temp.tl_expect('P2 nor the platform', v ->> 'refusal', 'platform_organisation');
  v := public.purge_lapsed_tenant(gen_random_uuid());
  perform pg_temp.tl_expect('P3 nor an organisation that does not exist', v ->> 'refusal', 'no_such_organisation');
  v := public.purge_lapsed_tenant(pg_temp.tl('t_ws'));
  perform pg_temp.tl_expect('P3b nor a subcontractor workspace, lapsed or not', v ->> 'refusal', 'not_closed: the organisation is open');
  update public.tenant_lapse_windows set notice_7d_at = null where tenant_id = pg_temp.tl('t_z');
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  perform pg_temp.tl_expect('P4 nor one whose notices did not all go out', split_part(v ->> 'refusal', ':', 1), 'notices_incomplete');
  update public.tenant_lapse_windows set notice_7d_at = now() - interval '7 days' where tenant_id = pg_temp.tl('t_z');
  update public.tenant_lapse_notices set status = 'no_contact' where tenant_id = pg_temp.tl('t_z') and stage = '1_day';
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  perform pg_temp.tl_expect('P5 nor one whose admins were not told the last notice', split_part(v ->> 'refusal', ':', 1), 'no_administrator_told');
  update public.tenant_lapse_notices set status = case channel when 'email' then 'queued' else 'sent' end
   where tenant_id = pg_temp.tl('t_z') and stage = '1_day';
  update public.tenant_lapse_notices set status = 'no_contact' where tenant_id = pg_temp.tl('t_z') and stage = '1_day' and channel = 'email';
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  perform pg_temp.tl_expect('P5b nor one whose admins were told in the app only (no email)', split_part(v ->> 'refusal', ':', 1), 'no_administrator_emailed');
  update public.tenant_lapse_notices set status = 'queued' where tenant_id = pg_temp.tl('t_z') and stage = '1_day' and channel = 'email';
  insert into public.legal_holds (tenant_id, entity_type, entity_id, reason) values (pg_temp.tl('t_z'), 'tenant', pg_temp.tl('t_z'), 'TL hold');
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  perform pg_temp.tl_expect('P6 nor one under a legal hold', split_part(v ->> 'refusal', ':', 1), 'legal_hold');
  update public.legal_holds set released_at = now() where tenant_id = pg_temp.tl('t_z');
  insert into public.subscriptions (tenant_id, name, status, is_platform_billing, stripe_subscription_id)
  values (pg_temp.tl('t_z'), 'Platform', 'incomplete', true, 'sub_tl_z');
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  perform pg_temp.tl_expect('P6b nor one whose Stripe subscription has not ended', split_part(v ->> 'refusal', ':', 1), 'stripe_subscription_open');
  update public.subscriptions set status = 'canceled' where stripe_subscription_id = 'sub_tl_z';
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'), false);
  perform pg_temp.tl_expect('P7 a real run while the setting is off is refused', split_part(v ->> 'refusal', ':', 1), 'purge_not_live');
  perform pg_temp.tl_expect('P8 the latest refusal replaced the ones before it', (select string_agg(status, ',') from public.tenant_data_purges
    where purged_tenant_id = pg_temp.tl('t_z')), 'refused');
  perform pg_temp.tl_expect('P8b and nothing was deleted on the way', (pg_temp.tl_rows(pg_temp.tl('t_z')) > 0)::text, 'true');
end $$;

-- the dry run: the real counts, nothing changed
do $$
declare v jsonb; v_before bigint := pg_temp.tl_rows(pg_temp.tl('t_z')); v_other bigint := pg_temp.tl_rows(pg_temp.tl('t_o'));
        v_trig text := pg_temp.tl_triggers(); v_files int := 0;
begin
  insert into tl_snap values ('z_rows', v_before::text), ('o_rows', v_other::text), ('triggers', v_trig) on conflict (k) do update set val = excluded.val;
  if to_regclass('storage.objects') is not null and to_regprocedure('storage.foldername(text)') is not null then v_files := 4; end if;
  insert into tl_snap values ('files', v_files::text) on conflict (k) do update set val = excluded.val;
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  insert into tl_snap values ('dry_counts', v ->> 'row_counts') on conflict (k) do update set val = excluded.val;
  perform pg_temp.tl_expect('P9 a dry run reports what a real run deletes',
    -- rows_total: z's rows less its logins' profiles (kept, not deleted), plus the order line without tenant_id
    concat_ws(',', v ->> 'status', v ->> 'dry_run',
              (v ->> 'rows_total')::bigint = v_before - (select count(*) from public.profiles where tenant_id = pg_temp.tl('t_z')) + 1,
              v -> 'row_counts' ->> 'public.clients',
              v -> 'row_counts' ->> 'public.incidents', v -> 'row_counts' ->> 'public.client_notes', v -> 'row_counts' ->> 'public.employees',
              v ->> 'logins_detached' || '/' || (v ->> 'logins_deleted') || '/' || (v ->> 'logins_kept'), v -> 'links_cleared' ->> 'public.business_entities.own_tenant_id', v ->> 'files_total',
              (v ->> 'triggers_paused')::int > 0, v -> 'row_counts' ->> 'public.sales_order_items (with public.sales_orders)'),
    concat_ws(',', 'dry_run', 'true', 't', '1', '1', '1', '2', '6/1/6', '1', v_files, 't', '1'));
  perform pg_temp.tl_expect('P10 and changes nothing: rows, logins, roles, triggers, the file list', concat_ws(',',
    pg_temp.tl_rows(pg_temp.tl('t_z')) = v_before, pg_temp.tl_rows(pg_temp.tl('t_o')) = v_other,
    exists (select 1 from public.tenants where id = pg_temp.tl('t_z')),
    (select count(*) from public.profiles where tenant_id = pg_temp.tl('t_z')),
    (select count(*) from public.user_roles where user_id in (pg_temp.tl('za'), pg_temp.tl('zw'))),
    (select count(*) from auth.users where id in (pg_temp.tl('za'), pg_temp.tl('zw'), pg_temp.tl('zaud'))),
    pg_temp.tl_triggers() = v_trig,
    (select count(*) from public.tenant_purge_files),
    (select own_tenant_id = pg_temp.tl('t_z') from public.business_entities where id = pg_temp.tl('ent_o'))),
    't,t,t,6,3,3,t,0,t');
  perform pg_temp.tl_expect('P11 its report is the only row for the organisation', (select string_agg(status || ':' || rows_total, ',')
    from public.tenant_data_purges where purged_tenant_id = pg_temp.tl('t_z')), 'dry_run:' || (v ->> 'rows_total'));
end $$;

-- a row of another organisation that a cascade would delete: refused, nothing changed
do $$
declare v jsonb; v_note uuid := gen_random_uuid();
begin
  set local session_replication_role = replica;   -- a cross-organisation tie the app would refuse, written past its triggers
  insert into public.client_notes (id, tenant_id, client_id, content) values (v_note, pg_temp.tl('t_o'), pg_temp.tl('c_z'), 'TL tie');
  set local session_replication_role = origin;
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  perform pg_temp.tl_expect('P12 a cascade into another organisation''s row is refused, by table and count only',
    (v ->> 'status') || '|' || (v ->> 'refusal'),
    'refused|cross_tenant_link: 1 rows of other organisations in public.client_notes.client_id point at this organisation''s public.clients; a purge would delete them');
  perform pg_temp.tl_expect('P13 and nothing is deleted', (pg_temp.tl_rows(pg_temp.tl('t_z')) = (select val::bigint from tl_snap where k = 'z_rows'))::text, 'true');
  delete from public.client_notes where id = v_note;
end $$;

-- another organisation's membership of a group z owns (it goes with z's own row): refused
do $$
declare v jsonb; v_group uuid := gen_random_uuid();
begin
  if not exists (select 1 from public.tenants where id = pg_temp.tl('t_z')) then
    perform pg_temp.tl_expect('P12c (z must still exist here: an earlier probe purged it)', 'purged', 'present');
    return;
  end if;
  insert into public.tenant_groups (id, name, owner_tenant_id) values (v_group, 'TL group', pg_temp.tl('t_z'));
  insert into public.tenant_group_members (group_id, tenant_id) values (v_group, pg_temp.tl('t_o'));
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  perform pg_temp.tl_expect('P12c another organisation''s membership of a group it owns is refused',
    (v ->> 'status') || '|' || (v ->> 'refusal'),
    'refused|cross_tenant_link: 1 rows of other organisations in public.tenant_group_members.group_id belong to this organisation''s public.tenant_groups; a purge would delete them');
  delete from public.tenant_groups where id = v_group;
end $$;

-- a row naming z in a column that cannot be cleared: refused, with the reason kept
do $$
declare v jsonb;
begin
  if not exists (select 1 from public.tenants where id = pg_temp.tl('t_z')) then
    perform pg_temp.tl_expect('P13c (z must still exist here: an earlier probe purged it)', 'purged', 'present');
    return;
  end if;
  create table public.tl_link (id serial primary key, org uuid not null references public.tenants(id));
  insert into public.tl_link (org) values (pg_temp.tl('t_z'));
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  perform pg_temp.tl_expect('P13c a link that cannot be cleared is refused, with its reason',
    (v ->> 'status') || '|' || (v ->> 'refusal'),
    'refused|linked_record: 1 rows of public.tl_link name this organisation in org, which cannot be cleared; a person decides what happens to them');
  drop table public.tl_link;
end $$;

-- a row with no tenant_id that would cascade from z's row but also names another organisation's row: refused too
do $$
declare v jsonb; v_order uuid := gen_random_uuid(); v_product uuid := gen_random_uuid();
begin
  if not exists (select 1 from public.tenants where id = pg_temp.tl('t_z')) then
    perform pg_temp.tl_expect('P13b (z must still exist here: an earlier probe purged it)', 'purged', 'present');
    return;
  end if;
  set local session_replication_role = replica;
  insert into public.sales_orders (id, tenant_id, order_number) values (v_order, pg_temp.tl('t_z'), 'TL-SO-1');
  insert into public.products (id, tenant_id, name) values (v_product, pg_temp.tl('t_o'), 'TL o product');
  insert into public.sales_order_items (order_id, product_id) values (v_order, v_product);
  set local session_replication_role = origin;
  v := public.purge_lapsed_tenant(pg_temp.tl('t_z'));
  perform pg_temp.tl_expect('P13b a cascade into a row that also names another organisation''s row is refused',
    (v ->> 'status') || '|' || (v ->> 'refusal'),
    'refused|cross_tenant_link: 1 rows of public.sales_order_items that also point at other organisations'' rows (public.products.id) cascade from this organisation''s public.sales_orders; a purge would delete them');
  set local session_replication_role = replica;
  delete from public.sales_order_items where order_id = v_order;
  delete from public.sales_orders where id = v_order;
  delete from public.products where id = v_product;
  set local session_replication_role = origin;
end $$;

-- the real purge (undone at the end of the block, so its locks go with it)
update public.tenant_purge_setting set live = true;
do $$
declare v jsonb; f text[] := '{}'; n int := 0; r record; v_rep public.tenant_data_purges; v_names text[]; v_files int; v_other bigint;
begin
  v_files := (select val::int from tl_snap where k = 'files');
  v_other := pg_temp.tl_rows(pg_temp.tl('t_o'));
  begin
    v := public.purge_lapsed_tenant(pg_temp.tl('t_z'), false);
    f := f || pg_temp.tl_chk('P14 a real run purges', (v ->> 'status') || ',' || (v ->> 'dry_run'),
                             case when v_files > 0 then 'files_pending' else 'purged' end || ',false'); n := n + 1;
    f := f || pg_temp.tl_chk('P15 no row with the organisation''s tenant_id is left in any table', pg_temp.tl_rows(pg_temp.tl('t_z'))::text, '0'); n := n + 1;
    f := f || pg_temp.tl_chk('P16 the organisation''s row is gone', exists (select 1 from public.tenants where id = pg_temp.tl('t_z'))::text, 'false'); n := n + 1;
    f := f || pg_temp.tl_chk('P17 a login with no other access is deleted; one working elsewhere only leaves, keeping its portal role; an auditor is kept with its role', concat_ws('|',
      (select count(*) from auth.users where id = pg_temp.tl('za')), (select count(*) from public.profiles where id = pg_temp.tl('za')),
      (select coalesce(p.tenant_id::text, 'none') from public.profiles p where p.id = pg_temp.tl('zw')),
      (select string_agg(role::text, ',') from public.user_roles where user_id = pg_temp.tl('zw')),
      (select count(*) from public.employees where user_id = pg_temp.tl('zw') and tenant_id = pg_temp.tl('t_o')),
      (select coalesce(p.tenant_id::text, 'none') from public.profiles p where p.id = pg_temp.tl('zaud')),
      (select string_agg(role::text, ',') from public.user_roles where user_id = pg_temp.tl('zaud'))),
      '0|0|none|family|1|none|auditor'); n := n + 1;
    f := f || pg_temp.tl_chk('P17b a login another organisation''s record still names is kept, and the record is untouched', concat_ws('|',
      (select count(*) from auth.users where id = pg_temp.tl('zx')),
      (select count(*) from public.user_roles where user_id = pg_temp.tl('zx')),
      (select (created_by = pg_temp.tl('zx'))::text from public.tasks where tenant_id = pg_temp.tl('t_o') and title = 'TL o task')),
      '1|0|true'); n := n + 1;
    f := f || pg_temp.tl_chk('P17c a login whose own profile is in another organisation keeps it, losing only this one''s worker record', concat_ws('|',
      (select count(*) from auth.users where id = pg_temp.tl('zo')),
      (select (p.tenant_id = pg_temp.tl('t_o'))::text from public.profiles p where p.id = pg_temp.tl('zo')),
      (select count(*) from public.employees where user_id = pg_temp.tl('zo'))), '1|true|0'); n := n + 1;
    f := f || pg_temp.tl_chk('P17d a login another organisation''s enrolment names through its profile is kept, and so is one its print job names; both records untouched', concat_ws('|',
      (select count(*) from auth.users where id = pg_temp.tl('zp')),
      (select count(*) from public.enrollments where user_id = pg_temp.tl('zp') and tenant_id = pg_temp.tl('t_o')),
      (select count(*) from auth.users where id = pg_temp.tl('zq')),
      (select count(*) from public.print_jobs where user_id = pg_temp.tl('zq') and tenant_id = pg_temp.tl('t_o'))), '1|1|1|1'); n := n + 1;
    f := f || pg_temp.tl_chk('P18 another organisation''s link to it is cleared, its entity kept', (
      select coalesce(own_tenant_id::text, 'none') from public.business_entities where id = pg_temp.tl('ent_o')), 'none'); n := n + 1;
    f := f || pg_temp.tl_chk('P19 no other organisation''s row is touched', pg_temp.tl_rows(pg_temp.tl('t_o'))::text, v_other::text); n := n + 1;
    f := f || pg_temp.tl_chk('P20 every trigger is back as it was', (pg_temp.tl_triggers() = (select val from tl_snap where k = 'triggers'))::text, 'true'); n := n + 1;
    -- the guards it went past hold again for everyone else
    begin
      delete from public.audit_logs where tenant_id = pg_temp.tl('t_o');
      f := f || pg_temp.tl_chk('P21 the audit log is append-only again', 'deleted', 'refused');
    exception when others then
      f := f || pg_temp.tl_chk('P21 the audit log is append-only again (its own refusal)', sqlstate || ':' || (sqlerrm ~* 'immutable|append-only')::text, '42501:true');
    end;
    n := n + 1;
    begin
      delete from public.incidents where tenant_id = pg_temp.tl('t_o');
      f := f || pg_temp.tl_chk('P22 the statutory retention guard holds again', 'deleted', 'refused');
    exception when others then
      f := f || pg_temp.tl_chk('P22 the statutory retention guard holds again (its own refusal)', sqlstate || ':' || (sqlerrm like 'this record class carries a statutory retention period%')::text, '42501:true');
    end;
    n := n + 1;
    select * into v_rep from public.tenant_data_purges where purged_tenant_id = pg_temp.tl('t_z');
    f := f || pg_temp.tl_chk('P23 one row of counts, the dry run''s counts', concat_ws(',', v_rep.status, v_rep.dry_run,
      v_rep.row_counts::text = (select val from tl_snap where k = 'dry_counts'), v_rep.logins_detached, v_rep.logins_deleted, v_rep.logins_kept,
      v_rep.files_total, v_rep.window_closed_at < now(), v_rep.refusal is null),
      concat_ws(',', case when v_files > 0 then 'files_pending' else 'purged' end, 'f', 't', '6', '1', '6', v_files, 't', 't')); n := n + 1;
    f := f || pg_temp.tl_chk('P24 and no personal data: table names and counts only', concat_ws(',',
      row_to_json(v_rep)::text like '%Margaret%', row_to_json(v_rep)::text like '%@tl.test%', row_to_json(v_rep)::text like '%TL %',
      (select bool_and(k ~ '^public\.[a-z0-9_]+(\.[a-z0-9_]+| \(with public\.[a-z0-9_]+(, public\.[a-z0-9_]+)*\))?$') from jsonb_object_keys(v_rep.row_counts || v_rep.links_cleared) k)),
      'f,f,f,t'); n := n + 1;
    v := public.purge_lapsed_tenant(pg_temp.tl('t_z'), false);
    f := f || pg_temp.tl_chk('P25 a second purge is refused and the record stays', (v ->> 'refusal') || '|' || (
      select string_agg(status, ',' order by status) from public.tenant_data_purges where purged_tenant_id = pg_temp.tl('t_z')),
      'no_such_organisation|' || case when v_files > 0 then 'files_pending' else 'purged' end || ',refused'); n := n + 1;

    if v_files > 0 then
      f := f || pg_temp.tl_chk('P26 its files are listed, and no one else''s', (
        select string_agg(x, ',' order by x collate "C") from (
          select bucket_id || ':' || replace(replace(name, pg_temp.tl('t_z')::text, 'Z'), pg_temp.tl('ent_z')::text, 'E') as x
            from public.tenant_purge_files where purge_id = v_rep.id) q),
        'files:Z/care-plan.pdf,files:agreements/E-1735000000.pdf,files:client-docs/Z/referral.pdf,subcontractor-docs:E/insurance.pdf'); n := n + 1;
      f := f || pg_temp.tl_chk('P27 the edge route claims them', (select count(*)::text || ',' || min(attempts) from public.tenant_purge_pending_files(10)), '4,1'); n := n + 1;
      select array_agg(name) into v_names from public.tenant_purge_files where bucket_id = 'files' and purge_id = v_rep.id;
      perform public.record_tenant_purge_files('files', v_names, false, 'TL storage down');
      f := f || pg_temp.tl_chk('P28 a failed removal keeps them, with the error', (select count(*)::text || ',' || min(last_error)
        from public.tenant_purge_files where purge_id = v_rep.id and bucket_id = 'files'), '3,TL storage down'); n := n + 1;
      perform public.record_tenant_purge_files('files', v_names, true);
      f := f || pg_temp.tl_chk('P29 removed files go and are counted; the purge waits for the last one', (
        select status || ',' || files_deleted from public.tenant_data_purges where id = v_rep.id), 'files_pending,3'); n := n + 1;
      perform public.record_tenant_purge_files('subcontractor-docs', array[pg_temp.tl('ent_z') || '/insurance.pdf'], true);
      f := f || pg_temp.tl_chk('P30 with the last file gone the purge is done', (
        select status || ',' || files_deleted || ',' || (finished_at is not null) from public.tenant_data_purges where id = v_rep.id), 'purged,4,true'); n := n + 1;
    end if;
    raise exception using errcode = 'PCUND', message = 'tl_undo';
  exception when sqlstate 'PCUND' then null;
  end;
  insert into tl_res select 'P14-P30 #' || g from generate_series(1, n) g;
  insert into tl_fail select x from unnest(f) x where x is distinct from '';
end $$;

-- the daily runner: one dry run per closed window while live is off; a refusal tried again a week later (at the next
-- run after a lock timeout); a purge once live; never an organisation that is only read-only
update public.tenant_purge_setting set live = false;
do $$
declare v jsonb; f text[] := '{}'; n int := 0; v_id uuid; v_xn text;
begin
  begin
    delete from public.tenant_data_purges where purged_tenant_id = pg_temp.tl('t_z');
    -- o renewed with a window left over that its dates would close: the runner must not try it
    insert into public.tenant_lapse_windows (tenant_id, opened_at, closes_at) values (pg_temp.tl('t_o'), now() - interval '40 days', now() - interval '10 days')
    on conflict (tenant_id) do update set opened_at = excluded.opened_at, closes_at = excluded.closes_at;
    select coalesce(string_agg(id::text, ',' order by id), 'none') into v_xn from public.tenant_data_purges where purged_tenant_id = pg_temp.tl('t_o');
    v := public.run_tenant_purges(50);
    select id into v_id from public.tenant_data_purges where purged_tenant_id = pg_temp.tl('t_z');
    f := f || pg_temp.tl_chk('P31 the runner dry-runs a closed organisation', (select status || coalesce(' (' || refusal || ')', '') from public.tenant_data_purges where id = v_id), 'dry_run'); n := n + 1;
    v := public.run_tenant_purges(50);
    f := f || pg_temp.tl_chk('P32 once per closed window', (select string_agg(id::text, ',') from public.tenant_data_purges
      where purged_tenant_id = pg_temp.tl('t_z')), v_id::text); n := n + 1;
    f := f || pg_temp.tl_chk('P33 and leaves it in place', exists (select 1 from public.tenants where id = pg_temp.tl('t_z'))::text, 'true'); n := n + 1;
    f := f || pg_temp.tl_chk('P35b and never tries an organisation that is not closed, whatever its window''s dates say', (select coalesce(string_agg(id::text, ',' order by id), 'none')
      from public.tenant_data_purges where purged_tenant_id = pg_temp.tl('t_o')), v_xn); n := n + 1;
    -- a refusal made since the window closed waits for its week; a lock timeout is tried at the next run
    update public.tenant_data_purges set status = 'refused', refusal = 'legal_hold: a legal hold is active for this organisation',
           created_at = now() - interval '30 minutes' where id = v_id;
    v := public.run_tenant_purges(50);
    f := f || pg_temp.tl_chk('P36 a refusal is not tried again within the week', (select string_agg(id::text, ',') from public.tenant_data_purges
      where purged_tenant_id = pg_temp.tl('t_z')), v_id::text); n := n + 1;
    update public.tenant_data_purges set refusal = 'error 55P03 on clients' where id = v_id;
    v := public.run_tenant_purges(50);
    f := f || pg_temp.tl_chk('P37 a lock timeout is tried at the next run', (select string_agg(status, ',') from public.tenant_data_purges
      where purged_tenant_id = pg_temp.tl('t_z')), 'dry_run'); n := n + 1;
    update public.tenant_purge_setting set live = true;
    v := public.run_tenant_purges(50);
    f := f || pg_temp.tl_chk('P34 once live, the runner purges it', concat_ws(',', exists (select 1 from public.tenants where id = pg_temp.tl('t_z')),
      v ->> 'live', (select string_agg(status, ',') from public.tenant_data_purges where purged_tenant_id = pg_temp.tl('t_z') and not dry_run)),
      'f,true,' || case when (select val::int from tl_snap where k = 'files') > 0 then 'files_pending' else 'purged' end); n := n + 1;
    f := f || pg_temp.tl_chk('P35 and not an organisation that is only read-only', exists (select 1 from public.tenants where id = pg_temp.tl('t_x'))::text, 'true'); n := n + 1;
    raise exception using errcode = 'PCUND', message = 'tl_undo';
  exception when sqlstate 'PCUND' then null;
  end;
  insert into tl_res select 'P31-P37 #' || g from generate_series(1, n) g;
  insert into tl_fail select x from unnest(f) x where x is distinct from '';
end $$;

-- ── P17e-h: an own table's other keys, and keys of several columns (undone: profiles changed for the probe) ───────
do $$
declare f text[] := '{}'; n int := 0; v_lone uuid := gen_random_uuid();
begin
  begin
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (v_lone, 'authenticated', 'authenticated', 'lone-' || v_lone || '@tl.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (v_lone, null, 'TL lone') on conflict (id) do nothing;
    f := f || pg_temp.tl_chk('P17e a login nothing names is not named', public._login_still_named(v_lone)::text, 'false'); n := n + 1;
    alter table public.profiles add column tl_manager uuid references public.profiles (id) on delete set null;
    update public.profiles set tl_manager = v_lone where id = v_lone;
    f := f || pg_temp.tl_chk('P17f its own profile naming it is not a reference', public._login_still_named(v_lone)::text, 'false'); n := n + 1;
    update public.profiles set tl_manager = v_lone where id = pg_temp.tl('oa');
    f := f || pg_temp.tl_chk('P17g another login''s profile naming it is (deleting it would clear that profile''s column)', public._login_still_named(v_lone)::text, 'true'); n := n + 1;
    -- a key of several columns to a login's table is not checked row by row: every login is kept
    update public.profiles set tl_manager = null where id = pg_temp.tl('oa');
    alter table public.profiles add constraint tl_profiles_id_tenant unique (id, tenant_id);
    create table public.tl_comp_sec6d (a uuid, b uuid, foreign key (a, b) references public.profiles (id, tenant_id));
    f := f || pg_temp.tl_chk('P17h a key of several columns to a profile keeps every login (fails closed)', public._login_still_named(v_lone)::text, 'true'); n := n + 1;
    raise exception using errcode = 'PCUND', message = 'tl_undo';
  exception when sqlstate 'PCUND' then null;
  end;
  insert into tl_res select 'P17e-h #' || g from generate_series(1, n) g;
  insert into tl_fail select x from unnest(f) x where x is distinct from '';
end $$;

-- ── X: the organisation's own export ──────────────────────────────────────────────────────────────────────────────
do $$
declare v jsonb; v2 jsonb; v_n bigint;
begin
  -- the export decrypts NDIS numbers and bank and super details (a tax file number stays masked): never at aal1
  perform pg_temp.tl_expect('X0a without a second factor an administrator is asked to set one up', pg_temp.tl_err(pg_temp.tl('xa'),
    'select public.tenant_export_tables()'), 'mfa_enrolment_required');
  insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at)
  values (gen_random_uuid(), pg_temp.tl('xa'), 'TL phone', 'totp', 'verified', now(), now());
  perform pg_temp.tl_expect('X0b with one, but not verified this session, to verify it', pg_temp.tl_err(pg_temp.tl('xa'),
    'select public.tenant_export_tables()'), 'mfa_step_up_required');
  perform pg_temp.tl_expect('X0c the files list too', pg_temp.tl_err(pg_temp.tl('xa'),
    'select public.tenant_export_files()'), 'mfa_step_up_required');
  perform pg_temp.tl_expect('X1 a read-only organisation''s admin lists its tables, the ones hanging off them too', pg_temp.tl_as2(pg_temp.tl('xa'),
    'select string_agg(e ->> ''table_name'', '','' order by e ->> ''table_name'') from jsonb_array_elements(public.tenant_export_tables()) e
      where e ->> ''table_name'' in (''clients'', ''employees'', ''invoice_items'', ''tenants'', ''worker_mobile_sessions'')'), 'clients,employees,invoice_items');
  v := pg_temp.tl_as2(pg_temp.tl('xa'), format('select public.tenant_export_rows(''clients'', null, 1)::text'))::jsonb;
  v2 := pg_temp.tl_as2(pg_temp.tl('xa'), format('select public.tenant_export_rows(''clients'', %L, 1)::text', v ->> 'next'))::jsonb;
  perform pg_temp.tl_expect('X2 page by page: its two clients, each once', concat_ws(',', jsonb_array_length(v -> 'rows'), jsonb_array_length(v2 -> 'rows'),
    (v -> 'rows' -> 0 ->> 'id') <> (v2 -> 'rows' -> 0 ->> 'id'), (v ->> 'next') is not null,
    (select count(*) from jsonb_array_elements((v -> 'rows') || (v2 -> 'rows')) e where (e ->> 'tenant_id')::uuid = pg_temp.tl('t_x'))),
    '1,1,t,t,2');
  perform pg_temp.tl_expect('X3 the NDIS number decrypted, the encrypted columns left out', (
    select string_agg(coalesce(e ->> 'ndis_number', '-') || ':' || (e ? 'ndis_number_enc')::text, ',' order by e ->> 'name')
      from jsonb_array_elements((v -> 'rows') || (v2 -> 'rows')) e), '431234567:false,-:false');
  perform pg_temp.tl_expect('X3b every encrypted column is decrypted: a worker''s bank account', pg_temp.tl_as2(pg_temp.tl('xa'),
    'select string_agg((e ->> ''bank_account_number'') || '':'' || (e ? ''bank_account_number_enc'')::text, '','')
       from jsonb_array_elements(public.tenant_export_rows(''employees'') -> ''rows'') e where e ->> ''full_name'' = ''TL Worker X'''), '123456789:false');
  perform pg_temp.tl_expect('X3c an invoice''s lines (no tenant_id of their own) come with it, and only its organisation''s', pg_temp.tl_as2(pg_temp.tl('xa'),
    'select string_agg(e ->> ''description'', '','' order by e ->> ''description'') from jsonb_array_elements(public.tenant_export_rows(''invoice_items'') -> ''rows'') e'),
    'TL x line 1,TL x line 2');
  perform pg_temp.tl_expect('X3d a line of another organisation''s invoice naming this organisation''s product is not its to download', pg_temp.tl_as2(pg_temp.tl('xa'),
    'select count(*)::text from jsonb_array_elements(public.tenant_export_rows(''invoice_items'') -> ''rows'') e where e ->> ''description'' = ''TL o line naming x'''), '0');
  perform pg_temp.tl_expect('X3e a value that does not decrypt is said, not dropped', pg_temp.tl_as2(pg_temp.tl('xa'),
    'select string_agg(e ->> ''bank_account_number'', '','') from jsonb_array_elements(public.tenant_export_rows(''employees'') -> ''rows'') e where e ->> ''full_name'' = ''TL Worker X bad key'''),
    '<could not be decrypted>');
  perform pg_temp.tl_expect('X3f a tax file number stays in the database: the mask is exported, the number is not (SEC6D)', pg_temp.tl_as2(pg_temp.tl('xa'),
    'select string_agg(coalesce(e ->> ''tfn_mask'', ''-'') || '':'' || (e ? ''tfn'')::text || '':'' || (e ? ''tfn_enc'')::text, '','')
       from jsonb_array_elements(public.tenant_export_rows(''employee_tax_declarations'') -> ''rows'') e
       where e::text not like ''%123456782%'''), '••• ••• 782:false:false');
  -- the call first, then the count (one statement would read the log as it was before the call)
  select count(*) into v_n from public.audit_logs where tenant_id = pg_temp.tl('t_x') and action = 'client_pii_decrypt';
  v2 := to_jsonb(pg_temp.tl_as2(pg_temp.tl('xa'), 'select string_agg(e ->> ''ndis_number'', '','') from jsonb_array_elements(public.tenant_export_rows(''clients'', ''00000000-0000-0000-0000-000000000000'') -> ''rows'') e'));
  perform pg_temp.tl_expect('X9b a page that starts at a made-up cursor decrypts like the first, and is in the audit log too (SEC6D)', concat_ws('|',
    v2 #>> '{}',
    (select count(*) from public.audit_logs where tenant_id = pg_temp.tl('t_x') and action = 'client_pii_decrypt') - v_n,
    coalesce((select string_agg((new_data ->> 'page') || ':' || (new_data ->> 'rows'), ',') from public.audit_logs
      where tenant_id = pg_temp.tl('t_x') and action = 'client_pii_decrypt' and (new_data ->> 'page') = 'next' and (new_data ->> 'rows') = '2'), '<no such audit row>')),
    '431234567|1|next:2');
  perform pg_temp.tl_expect('X4c a support ticket raised from a help chat (left out with it)', pg_temp.tl_as2(pg_temp.tl('xa'),
    'select public.tenant_export_rows(''platform_support_tickets'')::text'), 'err:22023');
  if to_regclass('public.help_conversation_turns') is not null then
    perform pg_temp.tl_expect('X4b a table hanging off one the export leaves out is left out too (help chat turns)', pg_temp.tl_as2(pg_temp.tl('xa'),
      'select public.tenant_export_rows(''help_conversation_turns'')::text'), 'err:22023');
  end if;
  perform pg_temp.tl_expect('X4 credentials are not exportable', pg_temp.tl_as2(pg_temp.tl('xa'),
    'select public.tenant_export_rows(''worker_mobile_sessions'')::text'), 'err:22023');
  perform pg_temp.tl_expect('X5 nor anything outside the organisation''s tables', pg_temp.tl_as2(pg_temp.tl('xa'),
    'select public.tenant_export_rows(''tenants'')::text'), 'err:22023');
  perform pg_temp.tl_expect('X6 a manager is not an administrator', pg_temp.tl_err(pg_temp.tl('xm'),
    'select public.tenant_export_tables()', true), 'not_authorised');
  perform pg_temp.tl_expect('X7 nor is anyone of another organisation reading this one''s rows', pg_temp.tl_as2(pg_temp.tl('oa'),
    'select count(*)::text from jsonb_array_elements(public.tenant_export_rows(''clients'') -> ''rows'') e where (e ->> ''name'') like ''TL x%'''), '0');
  perform pg_temp.tl_expect('X8 a closed organisation exports nothing', pg_temp.tl_err(pg_temp.tl('za'),
    'select public.tenant_export_tables()', true), 'organisation_closed');
  perform pg_temp.tl_expect('X9 each export is in the audit log, the decryption too', (select string_agg(distinct action, ',' order by action) from public.audit_logs
    where tenant_id = pg_temp.tl('t_x') and action in ('tenant_data_export', 'client_pii_decrypt', 'tenant_data_export_decrypt')),
    'client_pii_decrypt,tenant_data_export,tenant_data_export_decrypt');
  if to_regclass('storage.objects') is not null and to_regprocedure('storage.foldername(text)') is not null then
    insert into storage.objects (bucket_id, name) values ('files', pg_temp.tl('t_o') || '/keep-2.pdf'), ('files', pg_temp.tl('t_o') || '/keep-3.pdf');
    v := pg_temp.tl_as2(pg_temp.tl('oa'), 'select public.tenant_export_files(null, 2)::text')::jsonb;
    v2 := pg_temp.tl_as2(pg_temp.tl('oa'), format('select public.tenant_export_files(%L, 2)::text', v ->> 'next'))::jsonb;
    perform pg_temp.tl_expect('X10 an organisation''s files are listed page by page, all of them, no one else''s', concat_ws('|',
      (select string_agg(replace(e ->> 'name', pg_temp.tl('t_o')::text, 'O'), ',' order by e ->> 'name') from jsonb_array_elements(v -> 'files') e),
      (select string_agg(replace(e ->> 'name', pg_temp.tl('t_o')::text, 'O'), ',' order by e ->> 'name') from jsonb_array_elements(v2 -> 'files') e),
      coalesce(v2 ->> 'next', 'end')), 'O/keep-2.pdf,O/keep-3.pdf|O/keep.pdf|end');
  end if;
end $$;

-- ── G: grants and schedules ───────────────────────────────────────────────────────────────────────────────────────
do $$
declare v text;
begin
  select string_agg(format('%s:%s%s%s', p.proname,
           case when has_function_privilege('service_role', p.oid, 'execute') then 's' else '-' end,
           case when has_function_privilege('authenticated', p.oid, 'execute') then 'a' else '-' end,
           case when has_function_privilege('anon', p.oid, 'execute') then 'n' else '-' end), ',' order by p.proname)
    into v from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('run_tenant_lapse_notices', 'purge_lapsed_tenant', 'run_tenant_purges', 'tenant_purge_pending_files',
                       'record_tenant_purge_files', '_tenant_purge_apply', '_tenant_purge_record', '_tenant_purge_refusal',
                       '_tenant_lapse_notify', 'tenant_access_state', 'tenant_lapse_status', 'apply_tenant_access_gate',
                       '_tenant_storage_objects', '_tenant_export_caller', 'tenant_export_tables', 'tenant_export_rows',
                       'tenant_export_files', '_login_is_protected', '_login_has_other_access');
  perform pg_temp.tl_expect('G1 who may run what', v,
    '_login_has_other_access:---,_login_is_protected:---,_tenant_export_caller:---,_tenant_lapse_notify:---,_tenant_purge_apply:---,_tenant_purge_record:---,_tenant_purge_refusal:---,'
    '_tenant_storage_objects:---,apply_tenant_access_gate:---,purge_lapsed_tenant:s--,record_tenant_purge_files:s--,run_tenant_lapse_notices:s--,'
    'run_tenant_purges:s--,tenant_access_state:s--,tenant_export_files:sa-,tenant_export_rows:sa-,tenant_export_tables:sa-,'
    'tenant_lapse_status:sa-,tenant_purge_pending_files:s--');
  perform pg_temp.tl_expect('G2 the tables: read by the service role at most; the setting changed by nobody it serves', concat_ws(',',
    has_table_privilege('service_role', 'public.tenant_data_purges', 'select'), has_table_privilege('service_role', 'public.tenant_data_purges', 'insert'),
    has_table_privilege('service_role', 'public.tenant_purge_setting', 'select'), has_table_privilege('service_role', 'public.tenant_purge_setting', 'update'),
    has_table_privilege('service_role', 'public.tenant_purge_files', 'select'),
    has_table_privilege('authenticated', 'public.tenant_data_purges', 'select'), has_table_privilege('authenticated', 'public.tenant_purge_setting', 'select'),
    has_table_privilege('authenticated', 'public.tenant_lapse_windows', 'select'), has_table_privilege('authenticated', 'public.tenant_lapse_notices', 'select')),
    't,f,t,f,f,f,f,f,f');
  if to_regclass('cron.job') is not null then
    perform pg_temp.tl_expect('G3 the schedules', (select string_agg(jobname || ' ' || schedule, ',' order by jobname) from cron.job
      where jobname in ('tenant-lapse-notices', 'tenant-data-purge')), 'tenant-data-purge */15 16-18 * * *,tenant-lapse-notices 40 * * * *');
  end if;
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from tl_res;
  for r in select msg from tl_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 103 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[tenant_lapse_purge_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'tenant lapse and purge regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'tenant lapse and purge regression PASS (% probes: W, N, P, G)', v_n;
end $$;

rollback;
