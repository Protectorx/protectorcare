-- C17C (20261225094400): a shift's segment follows its client's programmes, and the platform clearance rule's aged care
-- exception needs both the shift and the client to say aged care.
--
-- Probes:
--   S   the segment trigger: a shift inserted, or moved to a client, as NDIS for a client with no NDIS programme is aged
--       care (any aged care spelling on the client); a client with an active, reviewed, in-date NDIS plan keeps an NDIS
--       shift (not a private plan, a lapsed one or a dismissed one); a shift carrying an NDIS support item stays NDIS; a
--       shift marked aged care keeps its segment on insert; a booking moved to a client who receives no aged care is
--       NDIS (one with an aged care plan keeps it); an explicit segment edit is kept; changing a client's segment
--       doesn't re-file their bookings (documented); a subcontractor's mirror follows the platform participant
--   G   only office staff of the organisation (not auditors) change a client's segment, and nobody a mirror's
--   R   the rule, from 1 January 2027, with a platform worker who has no clearance: a shift marked aged care for an NDIS
--       participant is screened, and so is a booking moved from an aged care client to an NDIS participant (Q29); an
--       aged care client's shift is not, even one a writer left as NDIS; a care plan never opens the exception (one a
--       manager adds through the API, one awaiting review, one that ended); an aged care client's NDIS plan makes an NDIS
--       shift NDIS; check-ins and offers follow the same rule; a cleared worker is rostered
--   B   the backfill: future, live, uninvoiced NDIS bookings of a client with no NDIS programme become aged care, even
--       with a worker the screening gate would refuse for another reason, each with an audit entry; completed, approved,
--       cancelled, past, invoiced and NDIS-item shifts, and aged care bookings of an NDIS client, are left (the latter
--       audited as now screened); the gate is back on afterwards; a second run changes nothing
--   K   the helpers are closed to clients; the backfill is closed to the service role; the trigger fires first

\set ON_ERROR_STOP on

begin;

create temp table sg_ids (k text primary key, v uuid not null) on commit drop;
create temp table sg_fail (msg text not null) on commit drop;
create temp table sg_res (probe text not null) on commit drop;

create function pg_temp.id(p_k text) returns uuid language sql stable as $$ select v from sg_ids where k = p_k $$;

-- Run SQL as the suite's own role; 'ok:<value>', 'rows:<n>' or 'err:<sqlstate>:<message>'.
create function pg_temp.try(p_sql text) returns text language plpgsql as $f$
declare v text; n bigint; v_state text; v_msg text;
begin
  begin
    if lower(ltrim(p_sql)) like 'select%' then
      execute p_sql into v;
      v := 'ok:' || coalesce(v, '');
    else
      execute p_sql;
      get diagnostics n = row_count;
      v := 'rows:' || n;
    end if;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
    v := 'err:' || v_state || ':' || v_msg;
  end;
  return coalesce(v, 'err:<null>');
end $f$;

-- Run SQL as a signed-in user; the same result shape as pg_temp.try.
create function pg_temp.as_user(p_who text, p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(p_who), 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  v := pg_temp.try(p_sql);
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return v;
end $f$;

-- As a SECURITY DEFINER function acting for a signed-in user: their auth.uid(), the owner's role (no RLS).
create function pg_temp.for_user(p_who text, p_sql text) returns text language plpgsql as $f$
declare v text;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.id(p_who), 'role', 'authenticated')::text, true);
  v := pg_temp.try(p_sql);
  perform set_config('request.jwt.claims', null, true);
  return v;
end $f$;

create function pg_temp.expect(p_label text, p_got text, p_prefix text) returns void language plpgsql as $f$
begin
  insert into sg_res values (p_label);
  if p_got is null or left(p_got, length(p_prefix)) is distinct from p_prefix then
    insert into sg_fail values (coalesce('[' || p_label || ' expected ' || p_prefix || ', got ' || p_got || ']',
                                         '[shift_segment_follows_client_regression.sql:expect failure (message had a NULL part)]'));
  end if;
end $f$;

create function pg_temp.check(p_label text, p_ok boolean, p_detail text default '') returns void language plpgsql as $f$
begin
  insert into sg_res values (p_label);
  if p_ok is not true then
    insert into sg_fail values (coalesce('[' || p_label || ' ' || p_detail || ']',
                                         '[shift_segment_follows_client_regression.sql:check failure (message had a NULL part)]'));
  end if;
end $f$;

-- A January 2027 shift for a client and worker; its id is kept under p_key. Returns what the insert did.
create function pg_temp.shift(p_key text, p_client text, p_worker text, p_day int, p_segment text default null,
                              p_status text default 'scheduled') returns text language plpgsql as $f$
declare v_id uuid := gen_random_uuid(); v text;
begin
  insert into sg_ids values (p_key, v_id) on conflict (k) do update set v = excluded.v;
  v := pg_temp.try(format(
    'insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status%s) values (%L, %L, %L, %s, date ''2027-01-01'' + %s, ''09:00'', ''10:00'', %L%s)',
    case when p_segment is null then '' else ', segment' end, v_id, pg_temp.id('t'), pg_temp.id(p_client),
    coalesce(quote_literal(pg_temp.id(p_worker)), 'null'), p_day, p_status,
    case when p_segment is null then '' else ', ' || quote_literal(p_segment) end));
  return v;
end $f$;

create function pg_temp.seg(p_key text) returns text language sql stable as $$
  select segment from public.client_shifts where id = pg_temp.id(p_key)
$$;

-- ---- fixtures, written as the owner with triggers off ------------------------------------------------------------
do $$
declare k text; t uuid;
begin
  set local session_replication_role = replica;
  -- the platform's own organisation: a worker staff mark there is a platform worker (_works_through_platform)
  select x.id into t from public.tenants x where x.is_platform is true limit 1;
  if t is null then
    t := gen_random_uuid();
    insert into public.tenants (id, name, slug, is_platform) values (t, 'SG Platform', 'sg-' || substr(md5(random()::text), 1, 10), true);
  end if;
  insert into sg_ids values ('t', t);
  foreach k in array array['e_unclr', 'e_clr', 'e_gap', 'mgr', 'wu', 'aud_mgr', 'mgr_o', 'o',
                           'm_ndis', 'm_aged', 'c_draft', 'c_odd',
                           'c_ndis', 'c_ndis2', 'c_aged', 'c_hcp', 'c_dual', 'c_pending', 'c_aged_ndisplan', 'c_dismissed', 'c_ended',
                           'c_private', 'c_lapsed', 'c_seg', 'c_viaapi']
  loop
    insert into sg_ids values (k, gen_random_uuid());
  end loop;
  -- a manager, and a support worker with a login
  insert into public.tenants (id, name, slug) values (pg_temp.id('o'), 'SG Elsewhere', 'sg-o-' || substr(md5(random()::text), 1, 10));
  foreach k in array array['mgr', 'wu', 'aud_mgr', 'mgr_o'] loop
    insert into auth.users (id, aud, role, email, created_at, updated_at)
    values (pg_temp.id(k), 'authenticated', 'authenticated', k || '-' || pg_temp.id(k) || '@sg.test', now(), now());
    insert into public.profiles (id, tenant_id, full_name) values (pg_temp.id(k), case when k = 'mgr_o' then pg_temp.id('o') else t end, k)
    on conflict (id) do update set tenant_id = excluded.tenant_id;
  end loop;
  insert into public.user_roles (user_id, role) values (pg_temp.id('mgr'), 'manager'), (pg_temp.id('wu'), 'employee'),
    (pg_temp.id('aud_mgr'), 'auditor'), (pg_temp.id('aud_mgr'), 'manager'), (pg_temp.id('mgr_o'), 'manager');
  -- platform workers (marked by staff): one in process, one cleared, one barred
  insert into public.employees (id, tenant_id, full_name, is_active, platform_worker) values
    (pg_temp.id('e_unclr'), t, 'Una Uncleared', true, true),
    (pg_temp.id('e_clr'), t, 'Cal Cleared', true, true),
    (pg_temp.id('e_gap'), t, 'Gus Gap', true, true);
  insert into public.screening_records (tenant_id, employee_id, state, check_number, expiry_date) values
    (t, pg_temp.id('e_unclr'), 'in_process_s14', null, null),
    (t, pg_temp.id('e_clr'), 'cleared', 'C-1', date '2099-01-01'),
    (t, pg_temp.id('e_gap'), 'interim_bar', null, null);
  insert into public.clients (id, tenant_id, name, segment, status) values
    (pg_temp.id('c_ndis'), t, 'Nora NDIS', 'ndis', 'active'),
    (pg_temp.id('c_ndis2'), t, 'Ned NDIS', 'ndis', 'active'),
    (pg_temp.id('c_aged'), t, 'Alma Aged', 'aged_care', 'active'),
    (pg_temp.id('c_hcp'), t, 'Hal HomeCare', 'hcp', 'active'),                   -- an older aged care spelling
    (pg_temp.id('c_dual'), t, 'Dee Dual', 'ndis', 'active'),                      -- NDIS, with an aged care plan
    (pg_temp.id('c_pending'), t, 'Pia Pending', 'ndis', 'active'),                -- an aged care plan awaiting review
    (pg_temp.id('c_aged_ndisplan'), t, 'Ada AgedWithNdis', 'aged_care', 'active'),-- aged care, with an NDIS plan
    (pg_temp.id('c_dismissed'), t, 'Dot Dismissed', 'aged_care', 'active'),      -- aged care, an NDIS plan dismissed
    (pg_temp.id('c_ended'), t, 'Eli Ended', 'ndis', 'active'),                    -- NDIS, an aged care plan that ended
    (pg_temp.id('c_private'), t, 'Pru Private', 'aged_care', 'active'),           -- aged care, a private plan (segment default)
    (pg_temp.id('c_lapsed'), t, 'Lyn Lapsed', 'aged_care', 'active'),             -- aged care, an NDIS plan past its end date
    (pg_temp.id('c_seg'), t, 'Sid Segment', 'ndis', 'active'),                    -- NDIS; staff refile them as aged care (S13)
    (pg_temp.id('c_viaapi'), t, 'Val ViaApi', 'ndis', 'active'),                  -- NDIS; a manager adds an aged care plan (R15)
    (pg_temp.id('c_draft'), t, 'Dru Draft', 'aged_care', 'active'),               -- aged care, an NDIS plan still in draft
    (pg_temp.id('c_odd'), t, 'Odo Odd', 'aged_care', 'active');                   -- aged care, an 'ndis' plan filed as aged care
  -- a subcontractor's mirrors of platform participants, each with the opposite segment (mis-set, or never re-synced)
  insert into public.clients (id, tenant_id, name, segment, status, source_participant_id) values
    (pg_temp.id('m_ndis'), t, 'Nora NDIS (mirror)', 'aged_care', 'active', pg_temp.id('c_ndis')),
    (pg_temp.id('m_aged'), t, 'Alma Aged (mirror)', 'ndis', 'active', pg_temp.id('c_aged'));
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status) values
    (t, pg_temp.id('c_dual'), 'hcp', 'aged_care', 'active', 'active'),
    (t, pg_temp.id('c_pending'), 'hcp', 'aged_care', 'active', 'pending_review'),
    (t, pg_temp.id('c_dismissed'), 'ndis', 'ndis', 'active', 'dismissed'),
    (t, pg_temp.id('c_ended'), 'hcp', 'aged_care', 'ended', 'active'),
    (t, pg_temp.id('c_private'), 'private', 'ndis', 'active', 'active'),   -- dated below, for the binding (S14)
    (t, pg_temp.id('c_aged_ndisplan'), 'ndis', 'ndis', 'active', 'active');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status, plan_end_date) values
    (t, pg_temp.id('c_lapsed'), 'ndis', 'ndis', 'active', 'active', current_date - 1);
  update public.care_plans set plan_start_date = date '2026-07-01', plan_end_date = date '2027-06-30'
   where client_id = pg_temp.id('c_private');
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status, review_status) values
    (t, pg_temp.id('c_draft'), 'ndis', 'ndis', 'draft', 'active'),
    (t, pg_temp.id('c_odd'), 'ndis', 'aged_care', 'active', 'active');
  set local session_replication_role = origin;
end $$;

-- ---- S: the segment follows the client ------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.expect('S1 a shift left as the default NDIS for an aged care client', pg_temp.shift('s1', 'c_aged', null, 4), 'rows:1');
  perform pg_temp.check('S1b is stored as aged care', pg_temp.seg('s1') = 'aged_care', coalesce(pg_temp.seg('s1'), 'null'));
  perform pg_temp.expect('S2 an older aged care spelling on the client', pg_temp.shift('s2', 'c_hcp', null, 5, 'ndis'), 'rows:1');
  perform pg_temp.check('S2b is aged care too', pg_temp.seg('s2') = 'aged_care', coalesce(pg_temp.seg('s2'), 'null'));
  perform pg_temp.expect('S3 an NDIS shift for an aged care client with an NDIS plan', pg_temp.shift('s3', 'c_aged_ndisplan', null, 6, 'ndis'), 'rows:1');
  perform pg_temp.check('S3b stays NDIS', pg_temp.seg('s3') = 'ndis', coalesce(pg_temp.seg('s3'), 'null'));
  perform pg_temp.expect('S4 a shift marked aged care for an NDIS participant', pg_temp.shift('s4', 'c_ndis', null, 7, 'aged_care'), 'rows:1');
  perform pg_temp.check('S4b keeps its segment (billing reads it)', pg_temp.seg('s4') = 'aged_care', coalesce(pg_temp.seg('s4'), 'null'));
  perform pg_temp.expect('S5 an NDIS shift for an NDIS participant', pg_temp.shift('s5', 'c_ndis', null, 8), 'rows:1');
  perform pg_temp.check('S5b stays NDIS', pg_temp.seg('s5') = 'ndis', coalesce(pg_temp.seg('s5'), 'null'));
  perform pg_temp.expect('S6 an NDIS booking moved to an aged care client',
    pg_temp.try(format('update public.client_shifts set client_id = %L where id = %L', pg_temp.id('c_aged'), pg_temp.id('s5'))), 'rows:1');
  perform pg_temp.check('S6b becomes aged care', pg_temp.seg('s5') = 'aged_care', coalesce(pg_temp.seg('s5'), 'null'));
  perform pg_temp.expect('S7 an explicit segment edit on an aged care client''s shift',
    pg_temp.try(format('update public.client_shifts set segment = ''ndis'' where id = %L', pg_temp.id('s1'))), 'rows:1');
  perform pg_temp.check('S7b is kept as written (it can only add screening)', pg_temp.seg('s1') = 'ndis', coalesce(pg_temp.seg('s1'), 'null'));
  perform pg_temp.expect('S8 a dismissed NDIS plan doesn''t make an aged care client NDIS', pg_temp.shift('s8', 'c_dismissed', null, 9), 'rows:1');
  perform pg_temp.check('S8b the shift is aged care', pg_temp.seg('s8') = 'aged_care', coalesce(pg_temp.seg('s8'), 'null'));
  perform pg_temp.expect('S10 a private plan doesn''t make an aged care client NDIS', pg_temp.shift('s10', 'c_private', null, 24), 'rows:1');
  perform pg_temp.check('S10b the shift is aged care', pg_temp.seg('s10') = 'aged_care', coalesce(pg_temp.seg('s10'), 'null'));
  perform pg_temp.expect('S11 nor does an NDIS plan past its end date', pg_temp.shift('s11', 'c_lapsed', null, 25), 'rows:1');
  perform pg_temp.check('S11b the shift is aged care', pg_temp.seg('s11') = 'aged_care', coalesce(pg_temp.seg('s11'), 'null'));
  perform pg_temp.expect('S12 a shift with an NDIS support item for an aged care client',
    pg_temp.try(format('insert into public.client_shifts (id, tenant_id, client_id, shift_date, start_time, end_time, status, ndis_support_item_number) values (%L, %L, %L, date ''2027-01-27'', ''09:00'', ''10:00'', ''scheduled'', ''01_011_0107_1_1'')',
                       gen_random_uuid(), pg_temp.id('t'), pg_temp.id('c_aged'))), 'rows:1');
  perform pg_temp.check('S12b stays NDIS',
    (select segment = 'ndis' from public.client_shifts where client_id = pg_temp.id('c_aged') and shift_date = date '2027-01-27'));
  -- S13 (documented) staff refile a client as aged care: their existing bookings are not re-filed (staff edit them)
  perform pg_temp.expect('S13 an NDIS booking', pg_temp.shift('s13', 'c_seg', null, 26), 'rows:1');
  perform pg_temp.expect('S13b staff refile the client as aged care',
    pg_temp.as_user('mgr', format('update public.clients set segment = ''aged_care'' where id = %L', pg_temp.id('c_seg'))), 'rows:1');
  perform pg_temp.check('S13c the booking stays NDIS', pg_temp.seg('s13') = 'ndis', coalesce(pg_temp.seg('s13'), 'null'));
  -- S14 a shift bound to a care plan (P08c, 20261224102600) keeps its segment: the binding decides its programme
  perform pg_temp.expect('S14 an aged care client''s shift bound to their private plan (segment ndis)',
    pg_temp.try(format('insert into public.client_shifts (id, tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status) values (%L, %L, %L, %L, date ''2027-01-28'', ''09:00'', ''10:00'', ''scheduled'')',
                       gen_random_uuid(), pg_temp.id('t'), pg_temp.id('c_private'),
                       (select id from public.care_plans where client_id = pg_temp.id('c_private') limit 1))), 'rows:1');
  perform pg_temp.check('S14b keeps its segment',
    (select segment = 'ndis' from public.client_shifts where client_id = pg_temp.id('c_private') and shift_date = date '2027-01-28'));
  -- a move to a client who receives no aged care files the booking as NDIS; one with an aged care plan keeps it
  perform pg_temp.expect('S15 an open aged care booking', pg_temp.shift('s15', 'c_aged', null, 30, 'aged_care'), 'rows:1');
  perform pg_temp.expect('S15b moved to an NDIS participant with no aged care',
    pg_temp.try(format('update public.client_shifts set client_id = %L where id = %L', pg_temp.id('c_ndis2'), pg_temp.id('s15'))), 'rows:1');
  perform pg_temp.check('S15c is NDIS (and bills as one)', pg_temp.seg('s15') = 'ndis', coalesce(pg_temp.seg('s15'), 'null'));
  perform pg_temp.expect('S16 another, moved to an NDIS participant with an aged care plan',
    pg_temp.shift('s16', 'c_aged', null, 31, 'aged_care'), 'rows:1');
  perform pg_temp.expect('S16b the move',
    pg_temp.try(format('update public.client_shifts set client_id = %L where id = %L', pg_temp.id('c_dual'), pg_temp.id('s16'))), 'rows:1');
  perform pg_temp.check('S16c keeps aged care (the plan may fund it; the rule still screens it)', pg_temp.seg('s16') = 'aged_care', coalesce(pg_temp.seg('s16'), 'null'));
  -- plans that don't count as NDIS
  perform pg_temp.expect('S17 an NDIS plan still in draft', pg_temp.shift('s17', 'c_draft', null, 32), 'rows:1');
  perform pg_temp.check('S17b doesn''t make an aged care client NDIS', pg_temp.seg('s17') = 'aged_care', coalesce(pg_temp.seg('s17'), 'null'));
  perform pg_temp.expect('S18 an ''ndis'' plan whose segment says aged care', pg_temp.shift('s18', 'c_odd', null, 33), 'rows:1');
  perform pg_temp.check('S18b doesn''t either', pg_temp.seg('s18') = 'aged_care', coalesce(pg_temp.seg('s18'), 'null'));
  -- a mirror follows the participant
  perform pg_temp.expect('S19 a default shift for the mirror of an aged care participant (mirror says ndis)', pg_temp.shift('s19', 'm_aged', null, 34), 'rows:1');
  perform pg_temp.check('S19b is aged care', pg_temp.seg('s19') = 'aged_care', coalesce(pg_temp.seg('s19'), 'null'));
end $$;

-- ---- G: only office staff change a client's segment ------------------------------------------------------------------
do $$
begin
  -- Q23 (20261224204700) already lets only staff update a client through the data API; the guard covers a SECURITY
  -- DEFINER function writing for a signed-in user who is not staff.
  perform pg_temp.expect('G1 a support worker''s update through the API reaches no client (Q23)',
    pg_temp.as_user('wu', format('update public.clients set segment = ''aged_care'' where id = %L', pg_temp.id('c_ndis2'))), 'rows:0');
  perform pg_temp.expect('G1b a function acting for a support worker can''t refile an NDIS participant as aged care',
    pg_temp.for_user('wu', format('update public.clients set segment = ''aged_care'' where id = %L', pg_temp.id('c_ndis2'))), 'err:42501:only office staff');
  perform pg_temp.check('G1c the client is still NDIS', (select segment = 'ndis' from public.clients where id = pg_temp.id('c_ndis2')));
  perform pg_temp.expect('G2 a function acting for them can still change other details',
    pg_temp.for_user('wu', format('update public.clients set notes = ''called'' where id = %L', pg_temp.id('c_ndis2'))), 'rows:1');
  -- (the auditor read-only trigger refuses first; the guard's own auditor clause is a second line)
  perform pg_temp.expect('G2b an auditor who also holds a staff role can''t',
    pg_temp.for_user('aud_mgr', format('update public.clients set segment = ''aged_care'' where id = %L', pg_temp.id('c_ndis2'))), 'err:42501:');
  perform pg_temp.expect('G2c nor another organisation''s manager',
    pg_temp.for_user('mgr_o', format('update public.clients set segment = ''aged_care'' where id = %L', pg_temp.id('c_ndis2'))), 'err:42501:only office staff');
  perform pg_temp.expect('G2d nobody changes a mirror''s segment from a session, staff included',
    pg_temp.as_user('mgr', format('update public.clients set segment = ''ndis'' where id = %L', pg_temp.id('m_ndis'))), 'err:42501:a mirrored participant');
  perform pg_temp.expect('G3 a manager refiles a client', pg_temp.as_user('mgr', format('update public.clients set segment = ''ndis'' where id = %L', pg_temp.id('c_seg'))), 'rows:1');
  perform pg_temp.expect('G4 a server-side change is not refused', pg_temp.try(format('update public.clients set segment = ''aged_care'' where id = %L', pg_temp.id('c_seg'))), 'rows:1');
end $$;

-- ---- R: the rule, with a platform worker who has no clearance -------------------------------------------------------
do $$
declare refused constant text := 'err:23514:Cannot roster this worker: from 1 January 2027';
begin
  perform pg_temp.expect('R1 a shift marked aged care for an NDIS participant is screened', pg_temp.shift('r1', 'c_ndis', 'e_unclr', 11, 'aged_care'), refused);
  perform pg_temp.expect('R2 an aged care client''s shift is not covered', pg_temp.shift('r2', 'c_aged', 'e_unclr', 12, 'aged_care'), 'rows:1');
  perform pg_temp.expect('R3 nor one a writer left as the default NDIS', pg_temp.shift('r3', 'c_aged', 'e_unclr', 13), 'rows:1');
  perform pg_temp.expect('R4 Q29: a booking moved from an aged care client to an NDIS participant is screened',
    pg_temp.try(format('update public.client_shifts set client_id = %L where id = %L', pg_temp.id('c_ndis'), pg_temp.id('r2'))), refused);
  perform pg_temp.expect('R5 a care plan doesn''t open the exception (an NDIS participant with an aged care plan)', pg_temp.shift('r5', 'c_dual', 'e_unclr', 14, 'aged_care'), refused);
  perform pg_temp.expect('R6 the same client''s NDIS shift is screened', pg_temp.shift('r6', 'c_dual', 'e_unclr', 15, 'ndis'), refused);
  perform pg_temp.expect('R7 an aged care plan awaiting review doesn''t count yet', pg_temp.shift('r7', 'c_pending', 'e_unclr', 16, 'aged_care'), refused);
  perform pg_temp.expect('R7b nor one that has ended', pg_temp.shift('r7b', 'c_ended', 'e_unclr', 23, 'aged_care'), refused);
  perform pg_temp.expect('R8 an aged care client''s active NDIS plan makes an NDIS shift NDIS', pg_temp.shift('r8', 'c_aged_ndisplan', 'e_unclr', 17, 'ndis'), refused);
  perform pg_temp.expect('R9 and their aged care shift is aged care', pg_temp.shift('r9', 'c_aged_ndisplan', 'e_unclr', 18, 'aged_care'), 'rows:1');
  perform pg_temp.expect('R10 a cleared worker is rostered on the NDIS shift', pg_temp.shift('r10', 'c_ndis', 'e_clr', 19, 'aged_care'), 'rows:1');
  -- check-ins: a shift marked aged care for an NDIS participant, with nobody on it yet
  perform pg_temp.expect('R11 an open shift marked aged care for an NDIS participant', pg_temp.shift('r11', 'c_ndis2', null, 20, 'aged_care'), 'rows:1');
  perform pg_temp.expect('R11b a check-in by the uncleared worker is refused',
    pg_temp.try(format('insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (%L, %L, %L, %L, timestamptz ''2027-01-21 09:00+11'')',
                       pg_temp.id('t'), pg_temp.id('c_ndis2'), pg_temp.id('e_unclr'), pg_temp.id('r11'))), 'err:23514:Cannot check in');
  perform pg_temp.expect('R11c a check-in to an aged care client''s shift is not',
    pg_temp.try(format('insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (%L, %L, %L, %L, timestamptz ''2027-01-14 09:00+11'')',
                       pg_temp.id('t'), pg_temp.id('c_aged'), pg_temp.id('e_unclr'), pg_temp.id('r3'))), 'rows:1');
  -- offers
  perform pg_temp.expect('R12 an offer of that shift to the uncleared worker is refused',
    pg_temp.try(format('insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (%L, %L, %L, ''pending'')',
                       pg_temp.id('t'), pg_temp.id('r11'), pg_temp.id('e_unclr'))), 'err:23514:Cannot offer this shift: from 1 January 2027');
  perform pg_temp.expect('R12b an open aged care client''s shift', pg_temp.shift('r12', 'c_aged', null, 22, 'aged_care'), 'rows:1');
  perform pg_temp.expect('R12c can be offered to them',
    pg_temp.try(format('insert into public.shift_offers (tenant_id, shift_id, offered_to_employee_id, status) values (%L, %L, %L, ''pending'')',
                       pg_temp.id('t'), pg_temp.id('r12'), pg_temp.id('e_unclr'))), 'rows:1');
  -- R15 a manager adds an aged care plan through the data API: it doesn't open the exception
  perform pg_temp.expect('R15 a manager adds an aged care plan to an NDIS participant',
    pg_temp.as_user('mgr', format('insert into public.care_plans (tenant_id, client_id, plan_type, segment, status) values (%L, %L, ''hcp'', ''aged_care'', ''active'')',
                                  pg_temp.id('t'), pg_temp.id('c_viaapi'))), 'rows:1');
  perform pg_temp.expect('R15b their shift marked aged care is still screened', pg_temp.shift('r15', 'c_viaapi', 'e_unclr', 27, 'aged_care'), refused);
  perform pg_temp.expect('R16 a shift carrying an NDIS support item is screened for an aged care client',
    pg_temp.try(format('insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, ndis_support_item_number) values (%L, %L, %L, date ''2027-01-29'', ''09:00'', ''10:00'', ''scheduled'', ''01_011_0107_1_1'')',
                       pg_temp.id('t'), pg_temp.id('c_hcp'), pg_temp.id('e_unclr'))), refused);
  perform pg_temp.expect('R17 a shift marked aged care for the mirror of an NDIS participant (mirror says aged care) is screened',
    pg_temp.shift('r17', 'm_ndis', 'e_unclr', 35, 'aged_care'), refused);
  perform pg_temp.expect('R17b a shift for the mirror of an aged care participant is not', pg_temp.shift('r17b', 'm_aged', 'e_unclr', 36, 'aged_care'), 'rows:1');
  -- the predicate itself
  perform pg_temp.check('R13 with no segment, a shift takes the client''s programme',
    public._support_is_ndis(pg_temp.id('c_ndis'), null) and not public._support_is_ndis(pg_temp.id('c_aged'), null)
    and public._support_is_ndis(pg_temp.id('c_dual'), '') and public._support_is_ndis(pg_temp.id('c_aged_ndisplan'), null));
  perform pg_temp.check('R14 any aged care spelling on the shift',
    not public._support_is_ndis(pg_temp.id('c_aged'), 'Support at Home') and not public._support_is_ndis(pg_temp.id('c_hcp'), 'HCP')
    and public._support_is_ndis(pg_temp.id('c_ndis'), 'Support at Home'));
end $$;

-- ---- B: the backfill ------------------------------------------------------------------------------------------------
do $$
declare k text; v jsonb; t uuid := pg_temp.id('t');
begin
  set local session_replication_role = replica;   -- history, as the writers left it
  foreach k in array array['b_live', 'b_done', 'b_cancel', 'b_marked', 'b_ndisplan', 'b_gap', 'b_approved', 'b_past', 'b_item', 'b_invoiced', 'b_bound',
                           'b_inprog', 'b_noshow', 'b_sick', 'b_missed'] loop
    insert into sg_ids values (k, gen_random_uuid());
  end loop;
  insert into public.client_shifts (id, tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment) values
    (pg_temp.id('b_live'), t, pg_temp.id('c_aged'), null, date '2027-02-01', '09:00', '10:00', 'scheduled', 'ndis'),
    (pg_temp.id('b_done'), t, pg_temp.id('c_aged'), null, date '2026-11-02', '09:00', '10:00', 'completed', 'ndis'),
    (pg_temp.id('b_cancel'), t, pg_temp.id('c_aged'), null, date '2027-02-03', '09:00', '10:00', 'cancelled', 'ndis'),
    (pg_temp.id('b_marked'), t, pg_temp.id('c_ndis2'), null, date '2027-02-04', '09:00', '10:00', 'scheduled', 'aged_care'),
    (pg_temp.id('b_ndisplan'), t, pg_temp.id('c_aged_ndisplan'), null, date '2027-02-05', '09:00', '10:00', 'scheduled', 'ndis'),
    (pg_temp.id('b_gap'), t, pg_temp.id('c_hcp'), pg_temp.id('e_gap'), date '2027-02-06', '09:00', '10:00', 'scheduled', 'ndis'),
    (pg_temp.id('b_approved'), t, pg_temp.id('c_aged'), null, date '2027-02-07', '09:00', '10:00', 'approved', 'ndis'),
    (pg_temp.id('b_past'), t, pg_temp.id('c_aged'), null, current_date - 3, '09:00', '10:00', 'scheduled', 'ndis'),
    (pg_temp.id('b_invoiced'), t, pg_temp.id('c_aged'), null, date '2027-02-09', '09:00', '10:00', 'scheduled', 'ndis'),
    (pg_temp.id('b_inprog'), t, pg_temp.id('c_aged'), null, date '2027-02-11', '09:00', '10:00', 'in_progress', 'ndis'),
    (pg_temp.id('b_noshow'), t, pg_temp.id('c_aged'), null, date '2027-02-12', '09:00', '10:00', 'no_show', 'ndis'),
    (pg_temp.id('b_sick'), t, pg_temp.id('c_aged'), null, date '2027-02-13', '09:00', '10:00', 'sick', 'ndis'),
    (pg_temp.id('b_missed'), t, pg_temp.id('c_aged'), null, date '2027-02-14', '09:00', '10:00', 'missed', 'ndis');
  insert into public.client_shifts (id, tenant_id, client_id, care_plan_id, shift_date, start_time, end_time, status, segment)
  values (pg_temp.id('b_bound'), t, pg_temp.id('c_private'), (select id from public.care_plans where client_id = pg_temp.id('c_private') limit 1),
          date '2027-02-10', '09:00', '10:00', 'scheduled', 'ndis');
  insert into public.client_shifts (id, tenant_id, client_id, shift_date, start_time, end_time, status, segment, ndis_support_item_number)
  values (pg_temp.id('b_item'), t, pg_temp.id('c_aged'), date '2027-02-08', '09:00', '10:00', 'scheduled', 'ndis', '01_011_0107_1_1');
  insert into public.invoices (tenant_id, invoice_number, source_type, source_id)
  values (t, 'SG-INV-1', 'client_shift', pg_temp.id('b_invoiced'));
  set local session_replication_role = origin;
  begin
    v := public._backfill_shift_segments();
  exception when others then
    insert into sg_fail values (coalesce('[B0 the backfill was refused: ' || sqlerrm || ']', '[B0]'));
  end;
  insert into sg_res values ('B0');
  perform pg_temp.check('B1 it says how many it changed, and how many aged care bookings of an NDIS client are screened',
    (v ->> 'set_to_aged_care')::int >= 2 and (v ->> 'counted')::int = (v ->> 'set_to_aged_care')::int and (v ->> 'now_screened_as_ndis')::int >= 1, coalesce(v::text, 'null'));
  perform pg_temp.check('B2 a live NDIS booking of an aged care client is aged care', pg_temp.seg('b_live') = 'aged_care');
  perform pg_temp.check('B3 even with a worker the screening gate would refuse for another reason', pg_temp.seg('b_gap') = 'aged_care');
  perform pg_temp.check('B4 completed and cancelled shifts keep their segment', pg_temp.seg('b_done') = 'ndis' and pg_temp.seg('b_cancel') = 'ndis');
  perform pg_temp.check('B4b so do approved, past, invoiced and NDIS-item shifts',
    pg_temp.seg('b_approved') = 'ndis' and pg_temp.seg('b_past') = 'ndis' and pg_temp.seg('b_invoiced') = 'ndis' and pg_temp.seg('b_item') = 'ndis'
    and pg_temp.seg('b_bound') = 'ndis');
  perform pg_temp.check('B4d and shifts under way, no-shows, sick and missed ones',
    pg_temp.seg('b_inprog') = 'ndis' and pg_temp.seg('b_noshow') = 'ndis' and pg_temp.seg('b_sick') = 'ndis' and pg_temp.seg('b_missed') = 'ndis');
  perform pg_temp.check('B4c each change has an audit entry with what it was',
    exists (select 1 from public.audit_logs a where a.action = 'shift_segment_backfilled' and a.entity_id = pg_temp.id('b_live')
              and a.old_data ->> 'segment' = 'ndis' and a.new_data ->> 'segment' = 'aged_care')
    and not exists (select 1 from public.audit_logs a where a.action = 'shift_segment_backfilled' and a.entity_id = pg_temp.id('b_past')));
  perform pg_temp.check('B5b a booking now screened as NDIS is audited',
    exists (select 1 from public.audit_logs a where a.action = 'shift_screened_as_ndis' and a.entity_id = pg_temp.id('b_marked')));
  perform pg_temp.check('B5 an aged care booking of an NDIS client is left', pg_temp.seg('b_marked') = 'aged_care');
  perform pg_temp.check('B6 an NDIS booking of a client with an NDIS plan is left', pg_temp.seg('b_ndisplan') = 'ndis');
  perform pg_temp.check('B7 the screening gate is back on',
    (select tgenabled = 'O' from pg_trigger where tgname = 'trg_shift_screening_gate' and tgrelid = 'public.client_shifts'::regclass));
  begin
    v := public._backfill_shift_segments();
  exception when others then
    v := null;
  end;
  perform pg_temp.check('B8 running it again changes nothing', (v ->> 'set_to_aged_care')::int = 0, coalesce(v::text, 'null'));
end $$;

-- ---- K: grants and order --------------------------------------------------------------------------------------------
do $$
begin
  perform pg_temp.check('K1 the helpers are closed to clients',
    not has_function_privilege('authenticated', 'public._client_has_aged_care(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._client_has_ndis(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._is_aged_care_segment(text)', 'execute')
    and not has_function_privilege('authenticated', 'public._support_is_ndis(uuid, text)', 'execute')
    and not has_function_privilege('authenticated', 'public.tg_client_shift_segment()', 'execute')
    and not has_function_privilege('authenticated', 'public.tg_client_segment_staff_only()', 'execute')
    and not has_function_privilege('authenticated', 'public._participant_of(uuid)', 'execute')
    and not has_function_privilege('authenticated', 'public._client_has_aged_care_plan(uuid)', 'execute'));
  perform pg_temp.check('K2 the backfill is closed to clients and the service role',
    not has_function_privilege('authenticated', 'public._backfill_shift_segments()', 'execute')
    and not has_function_privilege('service_role', 'public._backfill_shift_segments()', 'execute'));
  perform pg_temp.check('K3 the segment trigger fires before every other row trigger on client_shifts',
    (select min(tgname) from pg_trigger where tgrelid = 'public.client_shifts'::regclass and not tgisinternal
        and tgtype & 2 = 2 and tgtype & 1 = 1) = 'client_shift_00_segment');
end $$;

-- ---- result ---------------------------------------------------------------------------------------------------------
do $$
declare fails text := ''; r record; n int;
begin
  for r in select msg from sg_fail loop
    fails := fails || coalesce(r.msg || ' ', '[shift_segment_follows_client_regression.sql: failure (message had a NULL part)]');
  end loop;
  select count(*) into n from sg_res;
  if n < 88 then
    fails := fails || coalesce('[only ' || n || ' probes ran]', '[shift_segment_follows_client_regression.sql: probe count (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'shift segment follows client regression FAILED: %', coalesce(fails, '[shift_segment_follows_client_regression.sql: NULL failure list]');
  end if;
  raise notice 'shift segment follows client regression PASS (% probes)', n;
end $$;

rollback;
