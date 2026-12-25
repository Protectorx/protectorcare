-- 20261226034700_history_cascade_order (RISK1): deleting a client or an organisation goes through whichever order the
-- foreign-key cascades fire in, and takes the history with it; a history row still never goes on its own.
--   D  direct deletes: a risk's, a waitlist entry's and a referral's history is not deleted (or changed, or truncated)
--      while its entry, client and organisation exist, by the owner or the service role; a soft-deleted client keeps
--      it; a risk itself is kept too (its own guard, already order-safe); a waitlist entry or referral takes its own
-- (An organisation is deleted here only before anything was audited for it: audit_logs is append-only, so an
-- organisation with audit rows is never hard-deleted. That is older than this change and not its subject.)
--   A  the history's own cascades fire last (recreated where needed): deleting a client, and an organisation, go through
--   B  each parent's cascade fires last (recreated where needed): the same, the order the old guards refused
--   M  a history row naming another client or organisation than its entry does not go with that other one
--   K  no app login deletes history directly (the guards' lookups run with the caller's rights)
-- Postgres fires a table's foreign-key action triggers in name order (RI_ConstraintTrigger_a_<oid>, compared byte by
-- byte); a recreated constraint gets new, higher OIDs. Each phase checks the order it set up before it relies on it.
-- Runs in CI against a database built from migrations; everything is rolled back.
begin;

create temp table hc_fail (msg text) on commit drop;
create temp table hc_res (probe text) on commit drop;
create temp table hc_ids (k text primary key, v uuid) on commit drop;
grant insert, select, update on hc_fail, hc_res, hc_ids to authenticated, anon, service_role;

create function pg_temp.hc(k text) returns uuid language sql stable as $f$ select v from hc_ids where hc_ids.k = $1 $f$;

-- run `p_sql` as the owner (no SET ROLE) or as `p_role`, and undo it: 'rows:<n>' or 'err:<sqlstate>'
create function pg_temp.hc_try(p_role text, p_sql text) returns text
language plpgsql as $f$
declare n bigint; v text; v_state text; v_msg text; v_detail text;
begin
  if p_role is not null then
    perform set_config('request.jwt.claims', json_build_object('role', p_role)::text, true);
    perform set_config('role', p_role, true);
  end if;
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'hc_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'hc_undo' then v := 'rows:' || v_detail; else v := 'err:' || v_state; end if;
  end;
  if p_role is not null then
    perform set_config('role', 'postgres', true);
    reset role;
    perform set_config('request.jwt.claims', null, true);
  end if;
  return coalesce(v, 'err:<null>');
end $f$;

-- run `p_sql` as the owner and undo it: the refusal's message, or 'no error'
create function pg_temp.hc_msg(p_sql text) returns text
language plpgsql as $f$
declare v_msg text;
begin
  execute p_sql;
  raise exception using errcode = 'P0001', message = 'hc_undo';
exception when others then
  get stacked diagnostics v_msg = message_text;
  return case when v_msg = 'hc_undo' then 'no error' else v_msg end;
end $f$;

-- run `p_sql` as the owner and keep it: 'ok' or 'err:<sqlstate> <message>'
create function pg_temp.hc_do(p_sql text) returns text
language plpgsql as $f$
declare v_state text; v_msg text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
  return 'err:' || v_state || ' ' || v_msg;
end $f$;

-- drop and re-add a foreign key with the same definition (it gets new, higher OIDs)
create function pg_temp.hc_recreate(p_table text, p_con text) returns void
language plpgsql as $f$
declare d text;
begin
  select pg_get_constraintdef(o.oid) into d from pg_constraint o where o.conname = p_con and o.conrelid = p_table::regclass;
  if d is null then raise exception 'hc_recreate: no constraint % on %', p_con, p_table; end if;
  execute format('alter table %s drop constraint %I', p_table, p_con);
  execute format('alter table %s add constraint %I %s', p_table, p_con, d);
end $f$;

-- the name of a foreign key's ON DELETE action trigger (on the referenced table)
create function pg_temp.hc_trig(p_con text) returns text language sql stable as $f$
  select t.tgname::text from pg_trigger t join pg_constraint c on c.oid = t.tgconstraint
   where c.conname = p_con and c.contype = 'f' and t.tgrelid = c.confrelid and (t.tgtype & 8) = 8 $f$;

-- whether `p_late`'s action fires after `p_early`'s (names compared byte by byte, as Postgres orders triggers)
create function pg_temp.hc_after(p_late text, p_early text) returns boolean language sql stable as $f$
  select pg_temp.hc_trig(p_late) collate "C" > pg_temp.hc_trig(p_early) collate "C" $f$;

-- set a phase's whole firing order: `p` is (late table, late constraint, early table, early constraint) four at a
-- time. Where a pair does not hold yet, its late one is recreated (new, higher OIDs); where an OID digit boundary fell
-- between the two, the early one is recreated too and the late one again. Recreating one can undo another pair, so the whole order is checked again
-- and set again, a few times at most; true once every pair holds
create function pg_temp.hc_set_order(p text[]) returns boolean
language plpgsql as $f$
declare i int; v_try int; v_ok boolean;
begin
  for v_try in 1..4 loop
    for i in 1 .. array_length(p, 1) by 4 loop
      if not pg_temp.hc_after(p[i + 1], p[i + 3]) then
        perform pg_temp.hc_recreate(p[i], p[i + 1]);
        if not pg_temp.hc_after(p[i + 1], p[i + 3]) then
          perform pg_temp.hc_recreate(p[i + 2], p[i + 3]);
          perform pg_temp.hc_recreate(p[i], p[i + 1]);
        end if;
      end if;
    end loop;
    v_ok := true;
    for i in 1 .. array_length(p, 1) by 4 loop
      v_ok := v_ok and pg_temp.hc_after(p[i + 1], p[i + 3]);
    end loop;
    if v_ok then return true; end if;
  end loop;
  return false;
end $f$;

-- an organisation `p` with two clients: each with a risk and its history; the organisation with a waitlist entry and
-- a referral, each with history. Written as the owner with triggers off.
create function pg_temp.hc_org(p text) returns uuid
language plpgsql as $f$
declare t uuid := gen_random_uuid(); k text;
begin
  set local session_replication_role = replica;
  insert into hc_ids values (p, t);
  foreach k in array array['c1', 'c2', 'r1', 'r2', 'w', 'f'] loop insert into hc_ids values (p || k, gen_random_uuid()); end loop;
  insert into public.tenants (id, name, slug) values (t, 'HC ' || p, 'hc-' || p || '-' || substr(md5(random()::text), 1, 10));
  insert into public.clients (id, tenant_id, name) values (pg_temp.hc(p || 'c1'), t, 'HC One'), (pg_temp.hc(p || 'c2'), t, 'HC Two');
  insert into public.coordination_client_risks (id, tenant_id, client_id, category, severity, title, raised_by) values
    (pg_temp.hc(p || 'r1'), t, pg_temp.hc(p || 'c1'), 'other', 'high', 'HC risk one', gen_random_uuid()),
    (pg_temp.hc(p || 'r2'), t, pg_temp.hc(p || 'c2'), 'other', 'low', 'HC risk two', gen_random_uuid());
  insert into public.coordination_client_risk_updates (tenant_id, client_id, risk_id, kind, severity, status) values
    (t, pg_temp.hc(p || 'c1'), pg_temp.hc(p || 'r1'), 'raised', 'high', 'open'),
    (t, pg_temp.hc(p || 'c1'), pg_temp.hc(p || 'r1'), 'escalated', 'critical', 'escalated'),
    (t, pg_temp.hc(p || 'c2'), pg_temp.hc(p || 'r2'), 'raised', 'low', 'open');
  insert into public.client_waitlist (id, tenant_id, person_name, added_on) values (pg_temp.hc(p || 'w'), t, 'HC Wait', current_date);
  insert into public.client_waitlist_events (tenant_id, waitlist_id, kind) values (t, pg_temp.hc(p || 'w'), 'added'), (t, pg_temp.hc(p || 'w'), 'updated');
  insert into public.client_referrals (id, tenant_id, source, received_at, received_on, due_on, person_name)
    values (pg_temp.hc(p || 'f'), t, 'self', now(), current_date, current_date + 3, 'HC Referral');
  insert into public.client_referral_events (tenant_id, referral_id, kind) values (t, pg_temp.hc(p || 'f'), 'received'), (t, pg_temp.hc(p || 'f'), 'contact');
  -- (set local lasts to the end of the transaction: the probes run with triggers on)
  set local session_replication_role = origin;
  return t;
end $f$;

-- what is left of organisation `p`: 'clients|risks|risk history|waitlist|waitlist history|referrals|referral history'
create function pg_temp.hc_left(p text) returns text language sql stable as $f$
  select concat_ws('|',
    (select count(*) from public.clients where tenant_id = pg_temp.hc(p)),
    (select count(*) from public.coordination_client_risks where tenant_id = pg_temp.hc(p)),
    (select count(*) from public.coordination_client_risk_updates where tenant_id = pg_temp.hc(p)),
    (select count(*) from public.client_waitlist where tenant_id = pg_temp.hc(p)),
    (select count(*) from public.client_waitlist_events where tenant_id = pg_temp.hc(p)),
    (select count(*) from public.client_referrals where tenant_id = pg_temp.hc(p)),
    (select count(*) from public.client_referral_events where tenant_id = pg_temp.hc(p))) $f$;

create function pg_temp.hc_expect(p_label text, p_got text, p_expected text) returns void
language plpgsql as $f$
begin
  insert into hc_res values (p_label);
  if p_got is distinct from p_expected then
    insert into hc_fail values (coalesce(format('[%s: got %s, expected %s]', p_label, p_got, p_expected),
                                         '[history_cascade_order_regression.sql: a probe message had a NULL part]'));
  end if;
end $f$;

-- ---- D: a history row never goes on its own -------------------------------------------------------------------------
do $$
declare v_t uuid := pg_temp.hc_org('d');
begin
  perform pg_temp.hc_expect('D the organisation is set up', pg_temp.hc_left('d'), '2|2|3|1|2|1|2');
  perform pg_temp.hc_expect('D a risk''s history is not deleted while its risk, client and organisation exist (owner)',
    pg_temp.hc_try(null, format('delete from public.coordination_client_risk_updates where risk_id = %L', pg_temp.hc('dr1'))), 'err:55000');
  perform pg_temp.hc_expect('D ... nor by the service role',
    pg_temp.hc_try('service_role', format('delete from public.coordination_client_risk_updates where risk_id = %L', pg_temp.hc('dr1'))), 'err:55000');
  perform pg_temp.hc_expect('D a waitlist entry''s history is not deleted on its own (owner)',
    pg_temp.hc_try(null, format('delete from public.client_waitlist_events where waitlist_id = %L', pg_temp.hc('dw'))), 'err:55000');
  perform pg_temp.hc_expect('D ... nor by the service role',
    pg_temp.hc_try('service_role', format('delete from public.client_waitlist_events where waitlist_id = %L', pg_temp.hc('dw'))), 'err:55000');
  perform pg_temp.hc_expect('D a referral''s history is not deleted on its own (owner)',
    pg_temp.hc_try(null, format('delete from public.client_referral_events where referral_id = %L', pg_temp.hc('df'))), 'err:55000');
  perform pg_temp.hc_expect('D ... nor by the service role',
    pg_temp.hc_try('service_role', format('delete from public.client_referral_events where referral_id = %L', pg_temp.hc('df'))), 'err:55000');
  perform pg_temp.hc_expect('D history does not change',
    concat_ws(',', pg_temp.hc_try(null, format('update public.coordination_client_risk_updates set note = ''x'' where risk_id = %L', pg_temp.hc('dr1'))),
                   pg_temp.hc_try(null, format('update public.client_waitlist_events set note = ''x'' where waitlist_id = %L', pg_temp.hc('dw'))),
                   pg_temp.hc_try(null, format('update public.client_referral_events set note = ''x'' where referral_id = %L', pg_temp.hc('df')))),
    'err:55000,err:55000,err:55000');
  perform pg_temp.hc_expect('D ... because it is history (not because its entry exists)',
    concat_ws(' / ', pg_temp.hc_msg(format('update public.coordination_client_risk_updates set note = ''x'' where risk_id = %L', pg_temp.hc('dr1'))),
                     pg_temp.hc_msg(format('update public.client_waitlist_events set note = ''x'' where waitlist_id = %L', pg_temp.hc('dw'))),
                     pg_temp.hc_msg(format('update public.client_referral_events set note = ''x'' where referral_id = %L', pg_temp.hc('df')))),
    'coordination_client_risk_updates is history and does not change / client_waitlist_events is history and does not change / client_referral_events is history and does not change');
  perform pg_temp.hc_expect('D history is not truncated',
    concat_ws(',', pg_temp.hc_try(null, 'truncate public.coordination_client_risk_updates'),
                   pg_temp.hc_try(null, 'truncate public.client_waitlist_events'),
                   pg_temp.hc_try(null, 'truncate public.client_referral_events')),
    'err:55000,err:55000,err:55000');
  perform pg_temp.hc_expect('D a client is soft-deleted', pg_temp.hc_do(format('update public.clients set deleted_at = now() where id = %L', pg_temp.hc('dc2'))), 'ok');
  perform pg_temp.hc_expect('D ... and keeps its risk history',
    pg_temp.hc_try(null, format('delete from public.coordination_client_risk_updates where risk_id = %L', pg_temp.hc('dr2'))), 'err:55000');
  perform pg_temp.hc_expect('D a risk itself is kept while its client and organisation exist',
    pg_temp.hc_try(null, format('delete from public.coordination_client_risks where id = %L', pg_temp.hc('dr1'))), 'err:55000');
  perform pg_temp.hc_expect('D the waitlist entry itself takes its history',
    pg_temp.hc_do(format('delete from public.client_waitlist where id = %L', pg_temp.hc('dw'))), 'ok');
  perform pg_temp.hc_expect('D the referral itself takes its history',
    pg_temp.hc_do(format('delete from public.client_referrals where id = %L', pg_temp.hc('df'))), 'ok');
  perform pg_temp.hc_expect('D ... leaving the clients, risks and their history', pg_temp.hc_left('d'), '2|2|3|0|0|0|0');
end $$;

-- ---- A: the history's own cascades fire last ------------------------------------------------------------------------
do $$
begin
  perform pg_temp.hc_org('a');
  perform pg_temp.hc_org('a2');
  perform pg_temp.hc_org('a3');
  perform pg_temp.hc_expect('A the firing order is set: each history table''s own cascades fire after its entry''s',
    pg_temp.hc_set_order(array[
      'public.coordination_client_risk_updates', 'coordination_client_risk_updates_client_id_fkey', 'public.coordination_client_risks', 'coordination_client_risks_client_id_fkey',
      'public.coordination_client_risk_updates', 'coordination_client_risk_updates_tenant_id_fkey', 'public.coordination_client_risks', 'coordination_client_risks_tenant_id_fkey',
      'public.client_waitlist_events', 'client_waitlist_events_tenant_id_fkey', 'public.client_waitlist', 'client_waitlist_tenant_id_fkey',
      'public.client_referral_events', 'client_referral_events_tenant_id_fkey', 'public.client_referrals', 'client_referrals_tenant_id_fkey'])::text, 'true');
  perform pg_temp.hc_expect('A ... the risk history''s client cascade after the risk''s',
    pg_temp.hc_after('coordination_client_risk_updates_client_id_fkey', 'coordination_client_risks_client_id_fkey')::text, 'true');
  perform pg_temp.hc_expect('A ... the risk history''s organisation cascade after the risk''s',
    pg_temp.hc_after('coordination_client_risk_updates_tenant_id_fkey', 'coordination_client_risks_tenant_id_fkey')::text, 'true');
  perform pg_temp.hc_expect('A ... the waitlist history''s organisation cascade after the entry''s',
    pg_temp.hc_after('client_waitlist_events_tenant_id_fkey', 'client_waitlist_tenant_id_fkey')::text, 'true');
  perform pg_temp.hc_expect('A ... the referral history''s organisation cascade after the referral''s',
    pg_temp.hc_after('client_referral_events_tenant_id_fkey', 'client_referrals_tenant_id_fkey')::text, 'true');

  perform pg_temp.hc_expect('A deleting a client with a risk and its history goes through',
    pg_temp.hc_do(format('delete from public.clients where id = %L', pg_temp.hc('ac1'))), 'ok');
  perform pg_temp.hc_expect('A ... and takes that client''s risk and history, nothing else', pg_temp.hc_left('a'), '1|1|1|1|2|1|2');
  perform pg_temp.hc_expect('A deleting an organisation goes through',
    pg_temp.hc_do(format('delete from public.tenants where id = %L', pg_temp.hc('a3'))), 'ok');
  perform pg_temp.hc_expect('A ... and takes every history with it', pg_temp.hc_left('a3'), '0|0|0|0|0|0|0');
  perform pg_temp.hc_expect('A ... and nothing of another organisation', pg_temp.hc_left('a2'), '2|2|3|1|2|1|2');
end $$;

-- ---- B: each parent's cascade fires last (the order the old guards refused) ----------------------------------------
do $$
begin
  perform pg_temp.hc_org('b');
  perform pg_temp.hc_org('b2');
  perform pg_temp.hc_org('b3');
  perform pg_temp.hc_expect('B the firing order is set: each entry''s cascades, and the clients'', fire after its history''s own',
    pg_temp.hc_set_order(array[
      'public.coordination_client_risks', 'coordination_client_risks_client_id_fkey', 'public.coordination_client_risk_updates', 'coordination_client_risk_updates_client_id_fkey',
      'public.coordination_client_risks', 'coordination_client_risks_tenant_id_fkey', 'public.coordination_client_risk_updates', 'coordination_client_risk_updates_tenant_id_fkey',
      'public.clients', 'clients_tenant_id_fkey', 'public.coordination_client_risk_updates', 'coordination_client_risk_updates_tenant_id_fkey',
      'public.client_waitlist', 'client_waitlist_tenant_id_fkey', 'public.client_waitlist_events', 'client_waitlist_events_tenant_id_fkey',
      'public.client_referrals', 'client_referrals_tenant_id_fkey', 'public.client_referral_events', 'client_referral_events_tenant_id_fkey'])::text, 'true');
  perform pg_temp.hc_expect('B ... the risk''s client cascade after its history''s',
    pg_temp.hc_after('coordination_client_risks_client_id_fkey', 'coordination_client_risk_updates_client_id_fkey')::text, 'true');
  perform pg_temp.hc_expect('B ... the risk''s organisation cascade after its history''s',
    pg_temp.hc_after('coordination_client_risks_tenant_id_fkey', 'coordination_client_risk_updates_tenant_id_fkey')::text, 'true');
  perform pg_temp.hc_expect('B ... the clients'' organisation cascade after the risk history''s',
    pg_temp.hc_after('clients_tenant_id_fkey', 'coordination_client_risk_updates_tenant_id_fkey')::text, 'true');
  perform pg_temp.hc_expect('B ... the waitlist entry''s organisation cascade after its history''s',
    pg_temp.hc_after('client_waitlist_tenant_id_fkey', 'client_waitlist_events_tenant_id_fkey')::text, 'true');
  perform pg_temp.hc_expect('B ... the referral''s organisation cascade after its history''s',
    pg_temp.hc_after('client_referrals_tenant_id_fkey', 'client_referral_events_tenant_id_fkey')::text, 'true');

  perform pg_temp.hc_expect('B a risk''s history is still not deleted on its own',
    pg_temp.hc_try(null, format('delete from public.coordination_client_risk_updates where risk_id = %L', pg_temp.hc('br1'))), 'err:55000');
  perform pg_temp.hc_expect('B deleting a client with a risk and its history goes through',
    pg_temp.hc_do(format('delete from public.clients where id = %L', pg_temp.hc('bc1'))), 'ok');
  perform pg_temp.hc_expect('B ... and takes that client''s risk and history, nothing else', pg_temp.hc_left('b'), '1|1|1|1|2|1|2');
  perform pg_temp.hc_expect('B deleting an organisation goes through',
    pg_temp.hc_do(format('delete from public.tenants where id = %L', pg_temp.hc('b3'))), 'ok');
  perform pg_temp.hc_expect('B ... and takes every history with it', pg_temp.hc_left('b3'), '0|0|0|0|0|0|0');
  perform pg_temp.hc_expect('B ... and nothing of another organisation', pg_temp.hc_left('b2'), '2|2|3|1|2|1|2');
  perform pg_temp.hc_expect('B deleting a whole organisation''s clients at once goes through',
    pg_temp.hc_do(format('delete from public.clients where tenant_id = %L', pg_temp.hc('b2'))), 'ok');
  perform pg_temp.hc_expect('B ... and takes their risks and history; the waitlist and referrals stay', pg_temp.hc_left('b2'), '0|0|0|1|2|1|2');
end $$;

-- ---- M: a history row that names another client or organisation than its entry does not go with that one ------
-- (only a direct write by the owner or the service role makes one; written here with triggers off)
do $$
declare v_mt uuid := gen_random_uuid(); v_x uuid := gen_random_uuid();
begin
  perform pg_temp.hc_org('m');
  insert into hc_ids values ('mt', v_mt), ('mx', v_x);
  set local session_replication_role = replica;
  insert into public.tenants (id, name, slug) values (v_mt, 'HC other', 'hc-mt-' || substr(md5(random()::text), 1, 10));
  insert into public.coordination_client_risk_updates (id, tenant_id, client_id, risk_id, kind, severity, status)
    values (v_x, pg_temp.hc('m'), pg_temp.hc('mc2'), pg_temp.hc('mr1'), 'updated', 'high', 'open');
  set local session_replication_role = origin;
  perform pg_temp.hc_expect('M a risk history row naming another client does not go with that client',
    pg_temp.hc_try(null, format('delete from public.clients where id = %L', pg_temp.hc('mc2'))), 'err:55000');

  set local session_replication_role = replica;
  update public.coordination_client_risk_updates set client_id = pg_temp.hc('mc1'), tenant_id = v_mt where id = v_x;
  set local session_replication_role = origin;
  perform pg_temp.hc_expect('M a risk history row naming another organisation does not go with that organisation',
    pg_temp.hc_try(null, format('delete from public.tenants where id = %L', v_mt)), 'err:55000');

  set local session_replication_role = replica;
  delete from public.coordination_client_risk_updates where id = v_x;
  insert into public.client_waitlist_events (id, tenant_id, waitlist_id, kind) values (v_x, v_mt, pg_temp.hc('mw'), 'updated');
  set local session_replication_role = origin;
  perform pg_temp.hc_expect('M a waitlist history row naming another organisation does not go with that organisation',
    pg_temp.hc_try(null, format('delete from public.tenants where id = %L', v_mt)), 'err:55000');

  set local session_replication_role = replica;
  delete from public.client_waitlist_events where id = v_x;
  insert into public.client_referral_events (id, tenant_id, referral_id, kind) values (v_x, v_mt, pg_temp.hc('mf'), 'contact');
  set local session_replication_role = origin;
  perform pg_temp.hc_expect('M a referral history row naming another organisation does not go with that organisation',
    pg_temp.hc_try(null, format('delete from public.tenants where id = %L', v_mt)), 'err:55000');

  set local session_replication_role = replica;
  delete from public.client_referral_events where id = v_x;
  set local session_replication_role = origin;
  perform pg_temp.hc_expect('M ... and without such a row, that organisation goes',
    pg_temp.hc_try(null, format('delete from public.tenants where id = %L', v_mt)), 'rows:1');
  perform pg_temp.hc_expect('M ... and so does that client, with its own risk and history',
    pg_temp.hc_try(null, format('delete from public.clients where id = %L', pg_temp.hc('mc2'))), 'rows:1');
  perform pg_temp.hc_expect('M the entries kept all their own history', pg_temp.hc_left('m'), '2|2|3|1|2|1|2');
end $$;

-- ---- K: the catalogue ----------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.hc_expect('K no app login may delete history directly (the guards'' lookups run with the caller''s rights)',
    (select string_agg(r || ':' || tbl || ':' || has_table_privilege(r, tbl, 'delete')::text, ',' order by r, tbl)
       from unnest(array['anon', 'authenticated']) r,
            unnest(array['public.client_referral_events', 'public.client_waitlist_events', 'public.coordination_client_risk_updates']) tbl),
    'anon:public.client_referral_events:false,anon:public.client_waitlist_events:false,anon:public.coordination_client_risk_updates:false,'
    'authenticated:public.client_referral_events:false,authenticated:public.client_waitlist_events:false,authenticated:public.coordination_client_risk_updates:false');
  perform pg_temp.hc_expect('K ... and no policy lets one',
    (select count(*) from pg_policy p where p.polrelid in ('public.client_referral_events'::regclass, 'public.client_waitlist_events'::regclass,
                                                            'public.coordination_client_risk_updates'::regclass)
        and p.polcmd in ('d', '*') and p.polpermissive)::text, '0');
  perform pg_temp.hc_expect('K the guards are on the three history tables, before update or delete, and before truncate',
    (select string_agg(g.tgrelid::regclass::text || ':' || g.tgname, ',' order by g.tgrelid::regclass::text, g.tgname)
       from pg_trigger g join pg_proc p on p.oid = g.tgfoid
      where not g.tgisinternal and p.proname in ('tg_p10_history_append_only', 'tg_client_referral_events_append_only')),
    'client_referral_events:trg_client_referral_events_append_only,client_referral_events:trg_client_referral_events_no_truncate,'
    'client_waitlist_events:trg_client_waitlist_events_append_only,client_waitlist_events:trg_client_waitlist_events_no_truncate,'
    'coordination_client_risk_updates:trg_coordination_client_risk_updates_append_only,coordination_client_risk_updates:trg_coordination_client_risk_updates_no_truncate');
end $$;

do $$
declare r record; fails text := ''; v_n int;
begin
  select count(*) into v_n from hc_res;
  for r in select msg from hc_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 50 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[history_cascade_order_regression.sql: the probe count message had a NULL part]');
  end if;
  if fails is distinct from '' then
    raise exception 'history cascade order regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'history cascade order regression PASS (% probes: D, A, B, M, K)', v_n;
end $$;

rollback;
