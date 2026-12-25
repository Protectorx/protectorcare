-- 20261225201300_ndia_claiming_toggle (PRODA1): sending claims to the NDIA from the app is each organisation's choice.
--   S  the setting: off by default; only a company admin of the organisation turns it on or off, through
--      set_tenant_ndia_claiming (managers, viewers, workers, auditors, platform admins, another organisation's admin,
--      anon: refused); a direct write by an app login is refused, a definer function's too, a new organisation cannot
--      start with it on; every change is audited, whoever makes it
--   G  the submit gate (svc_proda_submit_gate): service role only; it answers allowed only for a company admin,
--      manager or platform admin of an organisation with the setting on and a verified NDIS registration who is not
--      an auditor account (an auditor role, or a marked auditor login without one), and names the reason otherwise
--   Q  the PRODA claim queue: while the organisation's setting is off, no row waiting to be sent is written (pending,
--      or any other spelling or status), whoever writes it; a finished claim's record still is
--   K  the catalogue: grants, triggers, the column
-- Runs in CI against a database built from migrations; everything is rolled back.
begin;

create temp table nc_fail (msg text) on commit drop;
create temp table nc_res (probe text) on commit drop;
create temp table nc_ids (k text primary key, v uuid) on commit drop;
grant insert, select, update on nc_fail, nc_res, nc_ids to authenticated, anon, service_role;

create function pg_temp.nc(k text) returns uuid language sql stable as $f$ select v from nc_ids where nc_ids.k = $1 $f$;

-- become `p_role` ('anon', 'authenticated' or 'service_role'), as user `p_uid` when given
create function pg_temp.nc_become(p_role text, p_uid uuid) returns void
language plpgsql as $f$
begin
  if p_uid is null then
    perform set_config('request.jwt.claims', json_build_object('role', p_role)::text, true);
  else
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  end if;
  perform set_config('role', p_role, true);
end $f$;

create function pg_temp.nc_back() returns void
language plpgsql as $f$
begin
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
end $f$;

-- run `p_sql` (one value) as `p_role` / `p_uid` and keep its effect: the value as text, or 'err:<sqlstate>'
create function pg_temp.nc_do(p_role text, p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_state text;
begin
  perform pg_temp.nc_become(p_role, p_uid);
  begin
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    v := 'err:' || v_state;
  end;
  perform pg_temp.nc_back();
  return coalesce(v, '<null>');
end $f$;

-- run a write as `p_role` / `p_uid` and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.nc_try(p_role text, p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  perform pg_temp.nc_become(p_role, p_uid);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'nc_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'nc_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  perform pg_temp.nc_back();
  return coalesce(v, 'err:<null>');
end $f$;

-- run `p_sql` as `p_role` / `p_uid` and undo it: the refusal's message, or 'no error'
create function pg_temp.nc_msg(p_role text, p_uid uuid, p_sql text) returns text
language plpgsql as $f$
declare v text; v_msg text;
begin
  perform pg_temp.nc_become(p_role, p_uid);
  begin
    execute p_sql;
    raise exception using errcode = 'P0001', message = 'nc_undo';
  exception when others then
    get stacked diagnostics v_msg = message_text;
    v := case when v_msg = 'nc_undo' then 'no error' else v_msg end;
  end;
  perform pg_temp.nc_back();
  return coalesce(v, '<null>');
end $f$;

-- run `p_sql` as the owner (no SET ROLE, triggers on, past RLS) and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.nc_owner(p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'nc_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'nc_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  return coalesce(v, 'err:<null>');
end $f$;

-- the gate's answer for a user, asked as the service role: '<allowed>|<reason>|<tenant is the given one>'
create function pg_temp.nc_gate(p_uid uuid, p_tenant uuid) returns text
language plpgsql as $f$
declare j jsonb; v_state text;
begin
  perform pg_temp.nc_become('service_role', null);
  begin
    j := public.svc_proda_submit_gate(p_uid);
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    perform pg_temp.nc_back();
    return 'err:' || v_state;
  end;
  perform pg_temp.nc_back();
  return concat_ws('|', coalesce(j->>'allowed', '<null>'), coalesce(j->>'reason', '<null>'),
                   case when p_tenant is null then coalesce(j->>'tenant_id', '<none>')
                        when j->>'tenant_id' = p_tenant::text then 'own' else coalesce(j->>'tenant_id', '<none>') end);
end $f$;

-- a SECURITY DEFINER function of the suite's owner, like a sign-up or settings function, that writes the setting
create function pg_temp.nc_definer_set(p_tenant uuid, p_on boolean) returns int
language plpgsql security definer as $f$
declare n int;
begin
  update public.tenants set ndia_claiming_enabled = p_on where id = p_tenant;
  get diagnostics n = row_count;
  return n;
end $f$;
create function pg_temp.nc_definer_new_tenant(p_on boolean) returns uuid
language plpgsql security definer as $f$
declare v uuid := gen_random_uuid();
begin
  insert into public.tenants (id, name, slug, ndia_claiming_enabled)
  values (v, 'NC New', 'nc-new-' || substr(md5(random()::text), 1, 10), p_on);
  return v;
end $f$;

create function pg_temp.nc_on(p_tenant uuid) returns boolean language sql stable as $f$
  select ndia_claiming_enabled from public.tenants where id = p_tenant $f$;

-- audit rows of the setting for an organisation, newest last: 'old>new@via/by'
create function pg_temp.nc_audit(p_tenant uuid) returns text language sql stable as $f$
  select coalesce(string_agg(concat(coalesce(a.old_data->>'ndia_claiming_enabled', '-'), '>', a.new_data->>'ndia_claiming_enabled',
                                    '@', a.new_data->>'via', '/', coalesce((select k from nc_ids where v = a.user_id), case when a.user_id is null then 'nobody' else 'someone' end)),
                             ',' order by a.chain_seq nulls last, a.id), '')
    from public.audit_logs a
   where a.tenant_id = p_tenant and a.action = 'tenant_ndia_claiming_changed' $f$;

create function pg_temp.nc_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into nc_res values (p_label);
  if p_got is distinct from p_expected then
    insert into nc_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[ndia_claiming_toggle_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;


-- fixtures, written as the owner with triggers off
do $$
declare k text;
begin
  set local session_replication_role = replica;
  foreach k in array array['t', 'tb', 'tu', 'tp', 'inv', 'invb'] loop insert into nc_ids values (k, gen_random_uuid()); end loop;
  insert into public.tenants (id, name, slug) values
    (pg_temp.nc('t'), 'NC Care', 'nc-' || substr(md5(random()::text), 1, 10)),
    (pg_temp.nc('tb'), 'NC Other', 'nb-' || substr(md5(random()::text), 1, 10)),
    (pg_temp.nc('tu'), 'NC Unregistered', 'nu-' || substr(md5(random()::text), 1, 10)),
    (pg_temp.nc('tp'), 'NC Platform', 'np-' || substr(md5(random()::text), 1, 10));
  -- t and tb are verified NDIS-registered; tu declared itself registered but is not verified yet
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values
    (pg_temp.nc('t'), 'ndis', 'registered', now()), (pg_temp.nc('tb'), 'ndis', 'registered', now()),
    (pg_temp.nc('tu'), 'ndis', 'registered', null), (pg_temp.nc('tp'), 'ndis', 'registered', now());
  foreach k in array array['adm', 'adm2', 'mgr', 'viewer', 'w1', 'aud', 'admaud', 'admmarked', 'partner', 'padm', 'padmt', 'admb', 'admu', 'mgru', 'loner'] loop
    insert into nc_ids values (k, gen_random_uuid());
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.nc(k), 'authenticated', 'authenticated', k || '-' || pg_temp.nc(k) || '@nc.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name)
    values (pg_temp.nc(k), case k when 'admb' then pg_temp.nc('tb') when 'admu' then pg_temp.nc('tu') when 'mgru' then pg_temp.nc('tu')
                                  when 'padm' then pg_temp.nc('tp') when 'loner' then null else pg_temp.nc('t') end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values
    (pg_temp.nc('adm'), 'company_admin'), (pg_temp.nc('adm2'), 'company_admin'), (pg_temp.nc('mgr'), 'manager'),
    (pg_temp.nc('viewer'), 'viewer'), (pg_temp.nc('w1'), 'employee'), (pg_temp.nc('aud'), 'auditor'),
    (pg_temp.nc('admaud'), 'company_admin'), (pg_temp.nc('admaud'), 'auditor'), (pg_temp.nc('partner'), 'partner'),
    (pg_temp.nc('padm'), 'platform_admin'), (pg_temp.nc('padmt'), 'platform_admin'),
    (pg_temp.nc('admb'), 'company_admin'), (pg_temp.nc('admu'), 'company_admin'), (pg_temp.nc('mgru'), 'manager'),
    (pg_temp.nc('loner'), 'company_admin'), (pg_temp.nc('admmarked'), 'company_admin');
  -- a login marked as an auditor account whose auditor role row was removed (it kept company_admin)
  insert into public.auditor_accounts (user_id, source, first_tenant_id) values (pg_temp.nc('admmarked'), 'backfill', pg_temp.nc('t'));
  insert into public.invoices (id, tenant_id, invoice_number) values
    (pg_temp.nc('inv'), pg_temp.nc('t'), 'NC-1'), (pg_temp.nc('invb'), pg_temp.nc('tb'), 'NB-1');
  -- (set local lasts to the end of the transaction: the probes below run with triggers on)
  set local session_replication_role = origin;
end $$;

-- ---- S: the setting ----------------------------------------------------------------------------------------------
do $$
declare t uuid := pg_temp.nc('t'); tb uuid := pg_temp.nc('tb'); v_new uuid; v text;
        q text := 'select public.set_tenant_ndia_claiming(%s)::text';
begin
  perform pg_temp.nc_expect('S an organisation starts with it off', pg_temp.nc_on(t)::text, 'false');
  perform pg_temp.nc_expect('S ... and nothing is audited yet', pg_temp.nc_audit(t), '');
  perform pg_temp.nc_expect('S a definer function run by an app login (a sign-up) still makes an organisation',
    pg_temp.nc_try('authenticated', pg_temp.nc('loner'), 'select pg_temp.nc_definer_new_tenant(false)'), 'rows:1');
  v_new := pg_temp.nc_definer_new_tenant(false);
  perform pg_temp.nc_expect('S ... which starts off', pg_temp.nc_on(v_new)::text, 'false');
  perform pg_temp.nc_expect('S a definer function run by an app login cannot make an organisation that starts with it on',
    pg_temp.nc_try('authenticated', pg_temp.nc('loner'), 'select pg_temp.nc_definer_new_tenant(true)'), 'err:42501');
  perform pg_temp.nc_expect('S ... with the reason', pg_temp.nc_msg('authenticated', pg_temp.nc('loner'), 'select pg_temp.nc_definer_new_tenant(true)'),
    'ndia_claiming_change_forbidden: use set_tenant_ndia_claiming()');

  -- who may not change it
  perform pg_temp.nc_expect('S a manager cannot turn it on', pg_temp.nc_try('authenticated', pg_temp.nc('mgr'), format(q, 'true')), 'err:42501');
  perform pg_temp.nc_expect('S ... and is told only a company admin can',
    pg_temp.nc_msg('authenticated', pg_temp.nc('mgr'), format(q, 'true')), 'forbidden: only a company admin of the organisation can change this');
  perform pg_temp.nc_expect('S a viewer cannot', pg_temp.nc_try('authenticated', pg_temp.nc('viewer'), format(q, 'true')), 'err:42501');
  perform pg_temp.nc_expect('S a worker cannot', pg_temp.nc_try('authenticated', pg_temp.nc('w1'), format(q, 'true')), 'err:42501');
  perform pg_temp.nc_expect('S a partner cannot', pg_temp.nc_try('authenticated', pg_temp.nc('partner'), format(q, 'true')), 'err:42501');
  perform pg_temp.nc_expect('S an auditor cannot', pg_temp.nc_try('authenticated', pg_temp.nc('aud'), format(q, 'true')), 'err:42501');
  perform pg_temp.nc_expect('S a company admin who is also an auditor cannot',
    pg_temp.nc_msg('authenticated', pg_temp.nc('admaud'), format(q, 'true')), 'auditor_read_only');
  perform pg_temp.nc_expect('S a platform admin in the organisation cannot (only its company admins)',
    pg_temp.nc_try('authenticated', pg_temp.nc('padmt'), format(q, 'true')), 'err:42501');
  perform pg_temp.nc_expect('S a company admin with no organisation cannot', pg_temp.nc_try('authenticated', pg_temp.nc('loner'), format(q, 'true')), 'err:42501');
  perform pg_temp.nc_expect('S anon cannot', pg_temp.nc_try('anon', null, format(q, 'true')), 'err:42501');
  perform pg_temp.nc_expect('S a signed-in session with no user cannot', pg_temp.nc_msg('authenticated', null, format(q, 'true')), 'not_authenticated');
  perform pg_temp.nc_expect('S true or false only', pg_temp.nc_try('authenticated', pg_temp.nc('adm'), format(q, 'null')), 'err:22023');
  perform pg_temp.nc_expect('S none of that changed it', pg_temp.nc_on(t)::text, 'false');
  perform pg_temp.nc_expect('S ... or audited anything', pg_temp.nc_audit(t), '');

  -- direct writes
  perform pg_temp.nc_expect('S a company admin cannot write the column directly',
    pg_temp.nc_try('authenticated', pg_temp.nc('adm'), format('update public.tenants set ndia_claiming_enabled = true where id = %L', t)), 'err:42501');
  perform pg_temp.nc_expect('S ... with the reason',
    pg_temp.nc_msg('authenticated', pg_temp.nc('adm'), format('update public.tenants set ndia_claiming_enabled = true where id = %L', t)),
    'ndia_claiming_change_forbidden: use set_tenant_ndia_claiming()');
  perform pg_temp.nc_expect('S ... but still edits the organisation''s other details',
    pg_temp.nc_try('authenticated', pg_temp.nc('adm'), format('update public.tenants set name = ''NC Care Renamed'' where id = %L', t)), 'rows:1');
  perform pg_temp.nc_expect('S ... and may write the column with its present value',
    pg_temp.nc_try('authenticated', pg_temp.nc('adm'), format('update public.tenants set ndia_claiming_enabled = false, name = ''NC Same'' where id = %L', t)), 'rows:1');
  perform pg_temp.nc_expect('S another definer function run by the admin cannot change it',
    pg_temp.nc_try('authenticated', pg_temp.nc('adm'), format('select pg_temp.nc_definer_set(%L, true)', t)), 'err:42501');

  -- the company admin turns it on
  v := pg_temp.nc_do('authenticated', pg_temp.nc('adm'), format(q, 'true'));
  perform pg_temp.nc_expect('S the company admin turns it on', (v::jsonb - 'tenant_id')::text, '{"changed": true, "ndia_claiming_enabled": true}');
  perform pg_temp.nc_expect('S ... for their own organisation', (v::jsonb->>'tenant_id' = t::text)::text, 'true');
end $$;

do $$
declare t uuid := pg_temp.nc('t'); tb uuid := pg_temp.nc('tb'); q text := 'select public.set_tenant_ndia_claiming(%s)::text'; v text;
begin
  perform pg_temp.nc_expect('S it is on for that organisation', pg_temp.nc_on(t)::text, 'true');
  perform pg_temp.nc_expect('S ... and only that one', pg_temp.nc_on(tb)::text, 'false');
  perform pg_temp.nc_expect('S the change is audited once: by whom, from what, to what, how', pg_temp.nc_audit(t), 'false>true@set_tenant_ndia_claiming/adm');
  perform pg_temp.nc_expect('S ... as the organisation''s record', (select string_agg(concat_ws('|', entity_type, (entity_id = t)::text), ',') from public.audit_logs
      where tenant_id = t and action = 'tenant_ndia_claiming_changed'), 'tenant|true');
  perform pg_temp.nc_expect('S turning it on again changes nothing',
    pg_temp.nc_do('authenticated', pg_temp.nc('adm2'), format(q, 'true'))::jsonb->>'changed', 'false');
  perform pg_temp.nc_expect('S ... and audits nothing', pg_temp.nc_audit(t), 'false>true@set_tenant_ndia_claiming/adm');
  perform pg_temp.nc_expect('S a second company admin turns it off',
    pg_temp.nc_do('authenticated', pg_temp.nc('adm2'), format(q, 'false'))::jsonb->>'changed', 'true');
  perform pg_temp.nc_expect('S ... audited too', pg_temp.nc_audit(t), 'false>true@set_tenant_ndia_claiming/adm,true>false@set_tenant_ndia_claiming/adm2');
  -- the setter's permission ends with the setter: a direct write later in the same transaction is refused
  perform pg_temp.nc_become('authenticated', pg_temp.nc('adm'));
  perform public.set_tenant_ndia_claiming(true);
  begin
    update public.tenants set ndia_claiming_enabled = false where id = t;
    v := 'no error';
  exception when others then
    get stacked diagnostics v = returned_sqlstate;
  end;
  perform pg_temp.nc_back();
  perform pg_temp.nc_expect('S the setter leaves no write permission behind in the transaction', v, '42501');
  perform pg_temp.nc_expect('S ... (it is on, from the setter)', pg_temp.nc_on(t)::text || ' ' || split_part(pg_temp.nc_audit(t), ',', 3),
    'true false>true@set_tenant_ndia_claiming/adm');
  perform pg_temp.nc_expect('S another organisation''s admin turns on only their own',
    (pg_temp.nc_do('authenticated', pg_temp.nc('admb'), format(q, 'true'))::jsonb->>'tenant_id' = tb::text)::text, 'true');
  perform pg_temp.nc_expect('S ... which is audited there, not here', pg_temp.nc_audit(tb) || ' / ' || (select count(*) from public.audit_logs
      where tenant_id = t and action = 'tenant_ndia_claiming_changed')::text, 'false>true@set_tenant_ndia_claiming/admb / 3');
  perform pg_temp.nc_expect('S other organisations keep theirs', pg_temp.nc_on(pg_temp.nc('tp'))::text, 'false');
  perform pg_temp.nc_expect('S a manager cannot turn it off either',
    pg_temp.nc_try('authenticated', pg_temp.nc('mgr'), format(q, 'false')), 'err:42501');
end $$;

-- changes outside the setter are allowed only to the service role and the database owner, and audited all the same
do $$
declare t uuid := pg_temp.nc('t'); v_svc uuid;
begin
  perform pg_temp.nc_expect('S the service role (an edge function) may change it',
    pg_temp.nc_do('service_role', null, format('with u as (update public.tenants set ndia_claiming_enabled = false where id = %L returning 1) select count(*)::text from u', t)), '1');
  perform pg_temp.nc_expect('S ... and it is audited as the service role with no user',
    split_part(pg_temp.nc_audit(t), ',', 4), 'true>false@service_role/nobody');
  update public.tenants set ndia_claiming_enabled = true where id = t;
  perform pg_temp.nc_expect('S a change in the SQL editor (no role set) is audited too',
    split_part(pg_temp.nc_audit(t), ',', 5), 'false>true@none/nobody');
  update public.tenants set ndia_claiming_enabled = false where id = t;
  -- (two statements: a query does not see what a function it calls wrote in the same statement)
  v_svc := pg_temp.nc_do('service_role', null,
    'with i as (insert into public.tenants (name, slug, ndia_claiming_enabled) values (''NC Svc'', ''nc-svc-'' || substr(md5(random()::text), 1, 10), true) returning id) select id::text from i')::uuid;
  perform pg_temp.nc_expect('S an organisation made on with the service role is audited from the start', pg_temp.nc_audit(v_svc), '->true@service_role/nobody');
end $$;

-- ---- G: the submit gate ------------------------------------------------------------------------------------------
do $$
declare t uuid := pg_temp.nc('t'); tu uuid := pg_temp.nc('tu');
begin
  perform pg_temp.nc_expect('G an app login cannot ask it', pg_temp.nc_try('authenticated', pg_temp.nc('adm'),
    format('select public.svc_proda_submit_gate(%L)', pg_temp.nc('adm'))), 'err:42501');
  perform pg_temp.nc_expect('G anon cannot ask it', pg_temp.nc_try('anon', null, format('select public.svc_proda_submit_gate(%L)', pg_temp.nc('adm'))), 'err:42501');
  perform pg_temp.nc_expect('G no user', pg_temp.nc_gate(null, null), 'false|unauthenticated|<none>');
  perform pg_temp.nc_expect('G a user with no organisation', pg_temp.nc_gate(gen_random_uuid(), null), 'false|no_tenant|<none>');
  perform pg_temp.nc_expect('G a company admin with no organisation', pg_temp.nc_gate(pg_temp.nc('loner'), null), 'false|no_tenant|<none>');
  perform pg_temp.nc_expect('G setting off: the company admin is refused', pg_temp.nc_gate(pg_temp.nc('adm'), t), 'false|ndia_claiming_off|own');
  perform pg_temp.nc_expect('G setting off: the manager is refused', pg_temp.nc_gate(pg_temp.nc('mgr'), t), 'false|ndia_claiming_off|own');
  perform pg_temp.nc_expect('G setting off: the platform admin is refused', pg_temp.nc_gate(pg_temp.nc('padmt'), t), 'false|ndia_claiming_off|own');
  perform pg_temp.nc_expect('G an auditor is read-only', pg_temp.nc_gate(pg_temp.nc('aud'), t), 'false|auditor_read_only|own');
  perform pg_temp.nc_expect('G a company admin who is also an auditor is read-only', pg_temp.nc_gate(pg_temp.nc('admaud'), t), 'false|auditor_read_only|own');
  perform pg_temp.nc_expect('G a viewer may not send claims', pg_temp.nc_gate(pg_temp.nc('viewer'), t), 'false|not_permitted|own');
  perform pg_temp.nc_expect('G a worker may not', pg_temp.nc_gate(pg_temp.nc('w1'), t), 'false|not_permitted|own');
  perform pg_temp.nc_expect('G a partner may not', pg_temp.nc_gate(pg_temp.nc('partner'), t), 'false|not_permitted|own');

  perform pg_temp.nc_do('authenticated', pg_temp.nc('adm'), 'select public.set_tenant_ndia_claiming(true)::text');
  perform pg_temp.nc_expect('G setting on: the company admin may send', pg_temp.nc_gate(pg_temp.nc('adm'), t), 'true|<null>|own');
  perform pg_temp.nc_expect('G setting on: the manager may send', pg_temp.nc_gate(pg_temp.nc('mgr'), t), 'true|<null>|own');
  perform pg_temp.nc_expect('G setting on: the platform admin in the organisation may send', pg_temp.nc_gate(pg_temp.nc('padmt'), t), 'true|<null>|own');
  perform pg_temp.nc_expect('G setting on: the auditor still may not', pg_temp.nc_gate(pg_temp.nc('aud'), t), 'false|auditor_read_only|own');
  perform pg_temp.nc_expect('G setting on: a marked auditor login with no auditor role (but company admin) may not',
    pg_temp.nc_gate(pg_temp.nc('admmarked'), t), 'false|auditor_read_only|own');
  perform pg_temp.nc_expect('G ... which the setter refuses too',
    pg_temp.nc_msg('authenticated', pg_temp.nc('admmarked'), 'select public.set_tenant_ndia_claiming(false)::text'), 'auditor_read_only');
  perform pg_temp.nc_expect('G setting on: the viewer still may not', pg_temp.nc_gate(pg_temp.nc('viewer'), t), 'false|not_permitted|own');
  perform pg_temp.nc_expect('G setting on: the worker still may not', pg_temp.nc_gate(pg_temp.nc('w1'), t), 'false|not_permitted|own');
  perform pg_temp.nc_expect('G it is the caller''s organisation that counts (a platform admin elsewhere, setting off there)',
    pg_temp.nc_gate(pg_temp.nc('padm'), pg_temp.nc('tp')), 'false|ndia_claiming_off|own');

  -- registration
  perform pg_temp.nc_do('authenticated', pg_temp.nc('admu'), 'select public.set_tenant_ndia_claiming(true)::text');
  perform pg_temp.nc_expect('G setting on but the registration is not verified', pg_temp.nc_gate(pg_temp.nc('admu'), tu), 'false|not_registered|own');
  perform pg_temp.nc_expect('G ... for the manager too', pg_temp.nc_gate(pg_temp.nc('mgru'), tu), 'false|not_registered|own');
  update public.tenant_registrations set verified_at = now(), status = 'unregistered' where tenant_id = tu and program = 'ndis';
  perform pg_temp.nc_expect('G an organisation not registered for the NDIS', pg_temp.nc_gate(pg_temp.nc('admu'), tu), 'false|not_registered|own');
  delete from public.tenant_registrations where tenant_id = tu and program = 'ndis';
  perform pg_temp.nc_expect('G an organisation that never declared it', pg_temp.nc_gate(pg_temp.nc('admu'), tu), 'false|not_registered|own');
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (tu, 'aged_care', 'registered', now());
  perform pg_temp.nc_expect('G an aged-care registration is not an NDIS one', pg_temp.nc_gate(pg_temp.nc('admu'), tu), 'false|not_registered|own');
  insert into public.tenant_registrations (tenant_id, program, status, verified_at) values (tu, 'ndis', 'registered', now());
  perform pg_temp.nc_expect('G once verified as NDIS-registered it may send', pg_temp.nc_gate(pg_temp.nc('admu'), tu), 'true|<null>|own');

  perform pg_temp.nc_do('authenticated', pg_temp.nc('adm2'), 'select public.set_tenant_ndia_claiming(false)::text');
  perform pg_temp.nc_expect('G turned off again: refused again', pg_temp.nc_gate(pg_temp.nc('adm'), t), 'false|ndia_claiming_off|own');
  perform pg_temp.nc_expect('G ... the manager too', pg_temp.nc_gate(pg_temp.nc('mgr'), t), 'false|ndia_claiming_off|own');
  perform pg_temp.nc_expect('G ... while the other organisation is unaffected', pg_temp.nc_gate(pg_temp.nc('admb'), pg_temp.nc('tb')), 'true|<null>|own');
end $$;

-- ---- Q: no claim is queued for PRODA while the setting is off ----------------------------------------------------
do $$
declare t uuid := pg_temp.nc('t'); tb uuid := pg_temp.nc('tb'); inv uuid := pg_temp.nc('inv'); q1 uuid := gen_random_uuid(); q2 uuid := gen_random_uuid();
        ins text;
begin
  insert into nc_ids values ('q1', q1), ('q2', q2);
  ins := format('insert into public.proda_claim_queue (tenant_id, invoice_id, claim_type, status) values (%L, %L, ''ndis'', %%L)', t, inv);
  perform pg_temp.nc_expect('Q setting off: the company admin cannot queue a claim', pg_temp.nc_try('authenticated', pg_temp.nc('adm'), format(ins, 'pending')), 'err:42501');
  perform pg_temp.nc_expect('Q ... and is told why', pg_temp.nc_msg('authenticated', pg_temp.nc('adm'), format(ins, 'pending')),
    'ndia_claiming_off: sending claims to the NDIA from the app is turned off for this organisation');
  perform pg_temp.nc_expect('Q setting off: the service role (an hourly or bulk job) cannot either', pg_temp.nc_try('service_role', null, format(ins, 'pending')), 'err:42501');
  perform pg_temp.nc_expect('Q setting off: nor the database owner', pg_temp.nc_owner(format(ins, 'pending')), 'err:42501');
  perform pg_temp.nc_expect('Q the default status is pending, so it is refused too',
    pg_temp.nc_owner(format('insert into public.proda_claim_queue (tenant_id, invoice_id, claim_type) values (%L, %L, ''ndis'')', t, inv)), 'err:42501');
  perform pg_temp.nc_expect('Q a finished claim''s record may still be written (failed, error, rejected, submitted, paid, cancelled)',
    concat_ws(',', pg_temp.nc_owner(format(ins, 'failed')), pg_temp.nc_owner(format(ins, 'error')), pg_temp.nc_owner(format(ins, 'rejected')),
                   pg_temp.nc_owner(format(ins, 'submitted')), pg_temp.nc_owner(format(ins, 'paid')), pg_temp.nc_owner(format(ins, 'cancelled'))),
    'rows:1,rows:1,rows:1,rows:1,rows:1,rows:1');
  perform pg_temp.nc_expect('Q ... but no other spelling of pending, and no other status, is (the rule fails closed)',
    concat_ws(',', pg_temp.nc_owner(format(ins, 'Pending')), pg_temp.nc_owner(format(ins, 'pending ')), pg_temp.nc_owner(format(ins, 'PENDING')),
                   pg_temp.nc_owner(format(ins, 'queued')), pg_temp.nc_owner(format(ins, 'retry')), pg_temp.nc_owner(format(ins, 'Failed')),
                   pg_temp.nc_try('service_role', null, format(ins, 'queued'))),
    'err:42501,err:42501,err:42501,err:42501,err:42501,err:42501,err:42501');
  perform pg_temp.nc_expect('Q ... nor with a null status',
    pg_temp.nc_owner(format('insert into public.proda_claim_queue (tenant_id, invoice_id, claim_type, status) values (%L, %L, ''ndis'', null)', t, inv)), 'err:42501');
  insert into public.proda_claim_queue (id, tenant_id, invoice_id, claim_type, status) values (q1, t, inv, 'ndis', 'failed');
  perform pg_temp.nc_expect('Q setting off: a failed claim cannot be put back in the queue',
    pg_temp.nc_owner(format('update public.proda_claim_queue set status = ''pending'' where id = %L', q1)), 'err:42501');
  perform pg_temp.nc_expect('Q ... under another name either',
    pg_temp.nc_owner(format('update public.proda_claim_queue set status = ''retry'' where id = %L', q1)), 'err:42501');
  perform pg_temp.nc_expect('Q ... by the company admin either',
    pg_temp.nc_try('authenticated', pg_temp.nc('adm'), format('update public.proda_claim_queue set status = ''pending'' where id = %L', q1)), 'err:42501');
  perform pg_temp.nc_expect('Q ... while its other details may be written',
    pg_temp.nc_owner(format('update public.proda_claim_queue set retry_count = retry_count + 1 where id = %L', q1)), 'rows:1');

  perform pg_temp.nc_do('authenticated', pg_temp.nc('adm'), 'select public.set_tenant_ndia_claiming(true)::text');
  perform pg_temp.nc_expect('Q setting on: the company admin may queue a claim', pg_temp.nc_try('authenticated', pg_temp.nc('adm'), format(ins, 'pending')), 'rows:1');
  perform pg_temp.nc_expect('Q setting on: the service role may', pg_temp.nc_try('service_role', null, format(ins, 'pending')), 'rows:1');
  perform pg_temp.nc_expect('Q setting on: another status may be written (the rule is the setting, not the spelling)',
    pg_temp.nc_owner(format(ins, 'queued')), 'rows:1');
  perform pg_temp.nc_expect('Q setting on: a failed claim may go back in the queue',
    pg_temp.nc_owner(format('update public.proda_claim_queue set status = ''pending'' where id = %L', q1)), 'rows:1');
  perform pg_temp.nc_expect('Q another organisation''s admin, with it on there, may queue its own claim',
    pg_temp.nc_try('authenticated', pg_temp.nc('admb'), format('insert into public.proda_claim_queue (tenant_id, invoice_id, claim_type, status) values (%L, %L, ''ndis'', ''pending'')', tb, pg_temp.nc('invb'))),
    'rows:1');
  insert into public.proda_claim_queue (id, tenant_id, invoice_id, claim_type, status) values (q2, t, inv, 'ndis', 'pending');

  perform pg_temp.nc_do('authenticated', pg_temp.nc('adm'), 'select public.set_tenant_ndia_claiming(false)::text');
  perform pg_temp.nc_expect('Q turned off: a claim already queued keeps its other details writable',
    pg_temp.nc_owner(format('update public.proda_claim_queue set retry_count = retry_count + 1 where id = %L', q2)), 'rows:1');
  perform pg_temp.nc_expect('Q ... even by a statement that sets its status to what it was',
    pg_temp.nc_owner(format('update public.proda_claim_queue set status = ''pending'', retry_count = retry_count + 1 where id = %L', q2)), 'rows:1');
  perform pg_temp.nc_expect('Q ... and may leave the queue (submitted, failed)',
    pg_temp.nc_owner(format('update public.proda_claim_queue set status = ''failed'' where id = %L', q2)), 'rows:1');
  perform pg_temp.nc_expect('Q ... but no new claim is queued', pg_temp.nc_owner(format(ins, 'pending')), 'err:42501');
  perform pg_temp.nc_expect('Q a queued claim cannot be moved to an organisation with it off',
    pg_temp.nc_owner(format('update public.proda_claim_queue set tenant_id = %L where id = %L', pg_temp.nc('tp'), q2)), 'err:42501');
  perform pg_temp.nc_expect('Q a finished claim''s record may be moved (it waits for nothing)',
    pg_temp.nc_owner(format('update public.proda_claim_queue set tenant_id = %L where id = %L', pg_temp.nc('tp'), q1)), 'rows:1');
end $$;

do $$
declare tb uuid := pg_temp.nc('tb');
begin
  perform pg_temp.nc_do('authenticated', pg_temp.nc('admb'), 'select public.set_tenant_ndia_claiming(false)::text');
  perform pg_temp.nc_expect('Q with the other organisation''s setting off, its admin cannot queue either',
    pg_temp.nc_try('authenticated', pg_temp.nc('admb'), format('insert into public.proda_claim_queue (tenant_id, invoice_id, claim_type, status) values (%L, %L, ''ndis'', ''pending'')', tb, pg_temp.nc('invb'))),
    'err:42501');
end $$;

-- ---- K: the catalogue --------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.nc_expect('K the column: boolean, not null, default false',
    (select concat_ws('|', data_type, is_nullable, column_default) from information_schema.columns
      where table_schema = 'public' and table_name = 'tenants' and column_name = 'ndia_claiming_enabled'), 'boolean|NO|false');
  perform pg_temp.nc_expect('K the setter: authenticated may call it, anon may not',
    concat_ws('|', has_function_privilege('authenticated', 'public.set_tenant_ndia_claiming(boolean)', 'execute')::text,
                   has_function_privilege('anon', 'public.set_tenant_ndia_claiming(boolean)', 'execute')::text), 'true|false');
  perform pg_temp.nc_expect('K the gate: the service role only',
    concat_ws('|', has_function_privilege('service_role', 'public.svc_proda_submit_gate(uuid)', 'execute')::text,
                   has_function_privilege('authenticated', 'public.svc_proda_submit_gate(uuid)', 'execute')::text,
                   has_function_privilege('anon', 'public.svc_proda_submit_gate(uuid)', 'execute')::text), 'true|false|false');
  perform pg_temp.nc_expect('K the trigger functions are no one''s to call',
    (select string_agg(p.proname || ':' || has_function_privilege('authenticated', p.oid, 'execute')::text, ',' order by p.proname)
       from pg_proc p where p.pronamespace = 'public'::regnamespace
        and p.proname in ('tg_tenants_guard_ndia_claiming', 'tg_tenants_audit_ndia_claiming', 'tg_proda_claim_queue_requires_claiming')),
    'tg_proda_claim_queue_requires_claiming:false,tg_tenants_audit_ndia_claiming:false,tg_tenants_guard_ndia_claiming:false');
  perform pg_temp.nc_expect('K the guard runs on every insert and update of an organisation',
    (select pg_get_triggerdef(g.oid) from pg_trigger g where g.tgrelid = 'public.tenants'::regclass and g.tgname = 'trg_tenants_guard_ndia_claiming'),
    'CREATE TRIGGER trg_tenants_guard_ndia_claiming BEFORE INSERT OR UPDATE ON public.tenants FOR EACH ROW EXECUTE FUNCTION tg_tenants_guard_ndia_claiming()');
  perform pg_temp.nc_expect('K the audit runs on every change of the setting',
    (select pg_get_triggerdef(g.oid) from pg_trigger g where g.tgrelid = 'public.tenants'::regclass and g.tgname = 'trg_tenants_audit_ndia_claiming'),
    'CREATE TRIGGER trg_tenants_audit_ndia_claiming AFTER INSERT OR UPDATE OF ndia_claiming_enabled ON public.tenants FOR EACH ROW EXECUTE FUNCTION tg_tenants_audit_ndia_claiming()');
  perform pg_temp.nc_expect('K the queue rule runs on every insert and every change of status or organisation',
    (select pg_get_triggerdef(g.oid) from pg_trigger g where g.tgrelid = 'public.proda_claim_queue'::regclass and g.tgname = 'trg_proda_claim_queue_requires_claiming'),
    'CREATE TRIGGER trg_proda_claim_queue_requires_claiming BEFORE INSERT OR UPDATE OF status, tenant_id ON public.proda_claim_queue FOR EACH ROW EXECUTE FUNCTION tg_proda_claim_queue_requires_claiming()');
  -- (a session-wide permission would outlive the setter's transaction on a pooled connection; one transaction cannot see that)
  perform pg_temp.nc_expect('K the setter''s write permission lasts only for its own transaction',
    (select concat_ws('|', (length(d) - length(replace(d, 'set_config(''protectorcare.ndia_claiming_write''', ''))) / length('set_config(''protectorcare.ndia_claiming_write'''),
                           (position('set_config(''protectorcare.ndia_claiming_write'', ''on'', true)' in d) > 0)::text,
                           (position('set_config(''protectorcare.ndia_claiming_write'', ''off'', true)' in d) > 0)::text)
       from (select pg_get_functiondef('public.set_tenant_ndia_claiming(boolean)'::regprocedure) d) x), '2|true|true');
  perform pg_temp.nc_expect('K the setter and the gate are SECURITY DEFINER with a fixed search path',
    (select string_agg(p.proname || ':' || p.prosecdef::text || ':' || coalesce(array_to_string(p.proconfig, ';'), '-'), ',' order by p.proname)
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('set_tenant_ndia_claiming', 'svc_proda_submit_gate')),
    'set_tenant_ndia_claiming:true:search_path=public, pg_catalog,svc_proda_submit_gate:true:search_path=public, pg_catalog');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from nc_res;
  for r in select msg from nc_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 80 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[ndia_claiming_toggle_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'ndia claiming toggle regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'ndia claiming toggle regression PASS (% probes: S, G, Q, K)', v_n;
end $$;

rollback;
