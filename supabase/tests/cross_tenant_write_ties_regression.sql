-- 20261029150000_cross_tenant_write_ties: every write a client role (anon, authenticated) can make through RLS is
-- tied to the caller's own tenant - the row's tenant_id and every reference it carries, with or without a foreign
-- key, logins included. Runs in CI against a database built from migrations; everything is rolled back.
--
-- Personas (fixtures below): anon; a tenant-less self-signup; a family-portal login and a client-portal login of
-- tenant A (both tenant-less, as portal-invite leaves them); a partner of tenant A; the owner of business entity E
-- (registered under tenant A; a tenant-less provider login); worker A (employee row in A); manager A; company_admin A;
-- a PRTCAS operator (company_admin of the platform tenant); an auditor assigned to tenant A. Tenant B has its own
-- manager, worker, client, employee, entity and rows of every referenced table.
--
-- Pins:
--   G   every restrictive same_tenant_refs_* tie (the manifest below = what the migration's generator wrote out
--       from the gate's list and the reference map), for INSERT and UPDATE, as every persona, run with triggers off
--       so the outcome is the RLS decision alone (RLS refuses with 42501 before NOT NULL / CHECK / unique constraints
--       run): the row with its own tenant's value passes RLS for at least one persona - the legitimate writers the
--       policies admit - and for every persona the same row with the other value is refused; for a persona whose
--       own write passed, by RLS itself (42501), which can only be the tie. Per kind: a tenant reference (FK or
--       declared; a polymorphic pair per mapped type; an id array) - tenant A's row / tenant B's; a login (person) -
--       another login of tenant A or the caller / tenant B's manager; an actor column - the caller / another login
--       of tenant A (or NULL, where the policies require it); a pinned link - NULL / any id; a tenant id - A / B.
--       A tie on a column no client role may update at all (a column grant leaves it out) has no legitimate writer to
--       show; those are listed exactly (since 20261114100000: message_threads' client_id / shift_id /
--       subcontractor_entity_id and secure_messages.thread_id), and their other value is still refused for everyone.
--       Since 20261114100000 a message goes only into a thread its sender is in, so each fixture thread's creator is
--       its first participant, as createThread makes it.
--   T   every column the UPDATE guard trigger (tg_person_refs_guard) re-checks, as every persona with triggers on
--       (the guard's refusal is told apart by its message): re-pointing the column to a value of
--       tenant A (a login: another login of A; an actor: the caller; a business entity: A's) passes for at least
--       one persona, re-pointing it to tenant B's value (an actor: someone else; a pinned link: anything new) is
--       refused for every persona, by the guard itself for a persona whose own update passed; and a historical row
--       that already names tenant B's value can still be edited (the guard checks a changed value only). A column no
--       client role may update at all is listed exactly instead (since 20261114100000: message_threads.created_by,
--       secure_messages.sender_id).
--   N1  BYP-3 profile_change_requests: no persona files a request into tenant B or for B's employee, or as someone
--       else; worker A files one for its own employee row (WorkerPortal), the company_admin who manages requests
--       may too, no one else
--   N2  BYP-7 worker_referrals: no persona files into tenant B or as someone else; members of tenant A file into
--       their own tenant (WorkerPortal); the admins' status change (Referrals.tsx) still works
--   N3  BYP-4 family_verification_attempts: no client inserts (the future-dated lockout row is refused for everyone,
--       anon included); the service role (family-verify) still records attempts; no client insert grant or
--       permissive insert policy is left
--   N4  tenants: no persona creates a tenant (any plan, the free one too); no permissive insert policy is left;
--       the service role (atomic-onboard) still does
--   N5  profiles: a login whose profile was cascaded away cannot recreate it in tenant B, may recreate it tenant-less;
--       no persona inserts a profile for another login, in tenant B or tenant-less; handle_new_user still creates a
--       new login's profile
--   N6  notifications: worker A and a tenant-less family login still mark their own notifications read
--       (NotificationCenter, mobile portals); neither can move one to tenant B or hand it to another login, with a
--       filtered or a blind UPDATE; no other persona can touch worker A's
--   N7  BYP-5 pm_payment_batches / pm_invoice_intake / pm_payment_batch_items: no persona inserts, re-points or
--       deletes (into tenant B or its own); the entity owner, company_admin A and manager A still read them, tenant
--       B's manager, another tenant's company_admin and a login with no membership do not; the definer RPCs still
--       write (create_pm_invoice_intake,
--       reject_pm_invoice_intake, create_pm_payment_batch) and create_pm_payment_batch still refuses a non-member
--   N8  BYP-5 business_entity_documents: the entity owner still saves (insert without tenant_id, update) as
--       OnboardingForm does and manager A still verifies (SubcontractorReviewDialog); no persona writes a document of
--       entity A stamped tenant B, and the owner cannot re-point one to tenant B
--   N9  BYP-9 storage qualification-documents: worker A uploads under its tenant and employee folder, manager A under
--       its tenant (QualificationDialog); no persona uploads under tenant B's prefix (the per-bucket storage pins
--       are storage_audit_ties_regression.sql's)
--   N10-N14  payments (B's invoice), invoice_line_items (B's weekly invoice), budget_ledger (B's bucket, client, shift,
--       invoice), client_attendance (B's shift), client_shifts (B's client; re-point to B's client or care plan): every
--       persona is refused; the legitimate writers still write as their src/ call sites do (PartialPaymentDialog,
--       CreateInvoiceDialog, funding-engine commit/spend, AttendanceTab, WorkerPortal check-in, booking a shift,
--       linking its care plan)
--   N15 V1 participant_engagements.participant_id (no FK): no persona engages tenant B's client, so the definer
--       mirror (tg_sync_mirror_engagement -> ensure_mirror_client) copies nothing into the entity's own workspace;
--       written past RLS (service role) the definer refuses it too; manager A still engages its own client and the
--       mirror still copies that one
--   N16 V2 usign_envelopes.business_entity_id (no FK): no persona starts an envelope on tenant B's entity or
--       re-points one to it; an envelope already on B's entity (legacy) cannot be completed by A into a verified
--       agreement (tg_link_esigned_agreement); manager A's own envelope on its own entity still completes and
--       verifies A's agreement
--   N17 V6 / RT-1 notifications.user_id (no FK): no persona addresses a notification to tenant B's manager; worker A
--       still notifies manager A, manager A still notifies the tenant-less logins linked to A (family portal, client
--       portal, an entity A registered, an employee row) but not an unlinked one, and B's manager sees nothing
--   N18 V7 secure_messages.sender_id: no persona sends as another login (of tenant A or B); worker A, a participant of
--       its own thread as createThread makes it, still sends as itself (use-secure-messaging)
--   N19 RT-3 clients.user_id / family_portal_users.user_id on UPDATE: manager A cannot hand A's client record or a
--       family-portal link to tenant B's manager (B then reads nothing); manager A still edits the client, and a
--       client row whose portal login has since moved to tenant B (legacy) can still be edited
--   N20 thread_participants (a line table whose tenant is its thread's): no persona adds itself to tenant B's thread
--       or re-points its participation there; the thread's creator still adds participants and a participant still
--       marks its thread read (use-secure-messaging)
--   C   catalog: the same_tenant_refs_* policies are exactly the manifest's, RESTRICTIVE, for authenticated only,
--       WITH CHECK only, and each depends (pg_depend) on what its kind reads (its column; the parent and tenant_id or
--       its anchor; person_in_tenant_scope; auth.uid()); the guard triggers are exactly the manifest's, BEFORE
--       UPDATE OF exactly their columns, enabled; the tie helpers are SECURITY DEFINER, callable by authenticated
--       and service_role but not by anon or PUBLIC, and refuse a relation that is not a parent in the reference
--       map (a NULL id too); person_in_tenant_scope answers its rule (the caller, a login of the tenant, a linked
--       tenant-less login, NULL: yes; another tenant's login, a NULL tenant: no); the gate's parts and the map are
--       not callable by clients; C8 (task #23) an untied client insert, update and delete planted on every
--       RLS-enabled public table and storage.objects (a retired command's literally-false policy dropped first) is
--       listed for each, with allowed_reason NULL except on ndis_claims, where it is task #10's reason exactly, so no
--       exemption can name another table unseen; the nine tables the dropped #4 / #5 / #7 exemptions named are also
--       checked by name, and the only excused rows are task #10's on ndis_claims

\set ON_ERROR_STOP on
begin;

-- fixture ids, shared by the blocks below
create temp table xt_ctx (k text primary key, v uuid) on commit drop;
create temp table xt_parent (parent regclass, side text, id uuid, primary key (parent, side)) on commit drop;
create temp table xt_fail (msg text not null) on commit drop;

-- Runs one statement as a role and login, then undoes it. Returns 'rows:<n>' or 'err:<sqlstate>'. With p_replica the
-- statement runs with session_replication_role = replica (no triggers, foreign keys unchecked), so the outcome is
-- the row-level-security decision alone: RLS refuses with 42501 before NOT NULL / CHECK / unique constraints run.
create function pg_temp.xt_try(p_role text, p_uid uuid, p_sql text, p_replica boolean default false) returns text
language plpgsql as $f$
declare
  n bigint;
  v text;
  v_state text;
  v_msg text;
  v_detail text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then json_build_object('role', p_role)::text
         else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  if p_replica then
    set local session_replication_role = replica;
  end if;
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'xt_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'xt_undo' then
      v := 'rows:' || v_detail;
    else
      v := 'err:' || v_state;
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  set local session_replication_role = origin;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- xt_try, keeping the error message: 'rows:<n>' or 'err:<sqlstate>:<message>' (the T block tells the guard's own
-- refusal - its message names the table and the column - from RLS's)
create function pg_temp.xt_try_msg(p_role text, p_uid uuid, p_sql text, p_replica boolean default false) returns text
language plpgsql as $f$
declare
  n bigint;
  v text;
  v_state text;
  v_msg text;
  v_detail text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then json_build_object('role', p_role)::text
         else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  if p_replica then
    set local session_replication_role = replica;
  end if;
  perform set_config('role', p_role, true);
  begin
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'xt_undo', detail = n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'xt_undo' then
      v := 'rows:' || v_detail;
    else
      v := 'err:' || v_state || ':' || v_msg;
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  set local session_replication_role = origin;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- After RLS admitted the row, only these can still stop the write (constraints run after the RLS check).
create function pg_temp.xt_rls_passed(p_got text) returns boolean
language sql immutable as $f$
  select p_got ~ '^rows:[1-9]' or p_got in ('err:23502', 'err:23514', 'err:23505', 'err:23503', 'err:23P01');
$f$;

-- A value for a NOT NULL column with no default, for fixture rows written as the owner with triggers off.
create function pg_temp.xt_filler(p_rel regclass, p_att name, p_type oid) returns text
language plpgsql as $f$
declare
  v text;
  t record;
  v_attnum int;
begin
  select attnum into v_attnum from pg_attribute where attrelid = p_rel and attname = p_att;
  -- an allowed value from a CHECK on this column alone: col = ANY (ARRAY['a'::text, ...]) or col = 'a'
  select substring(pg_get_constraintdef(c.oid) from $re$(?:= ANY \(\(?ARRAY\[|= )'([^']*)'$re$) into v
    from pg_constraint c
   where c.conrelid = p_rel and c.contype = 'c' and c.conkey = array[v_attnum]::int2[]
     and pg_get_constraintdef(c.oid) ~ $re$(= ANY \(\(?ARRAY\[|= )'$re$
   limit 1;
  select typtype, typcategory, typbasetype into t from pg_type where oid = p_type;
  if t.typtype = 'd' then
    return pg_temp.xt_filler(p_rel, p_att, t.typbasetype);
  end if;
  if t.typtype = 'e' then
    return quote_literal(coalesce(v, (select enumlabel from pg_enum where enumtypid = p_type order by enumsortorder limit 1)))
           || '::' || format_type(p_type, null);
  end if;
  if v is not null then
    return quote_literal(v) || '::' || format_type(p_type, null);
  end if;
  return case
    when p_type = 'uuid'::regtype then 'gen_random_uuid()'
    when t.typcategory = 'S' then quote_literal('xt-' || substr(md5(random()::text), 1, 10))
    when t.typcategory = 'N' then '1'
    when t.typcategory = 'B' then 'false'
    when p_type = 'date'::regtype then 'current_date'
    when p_type in ('timestamptz'::regtype, 'timestamp'::regtype) then 'now()'
    when p_type in ('time'::regtype, 'timetz'::regtype) then '''09:00'''
    when p_type = 'interval'::regtype then '''1 hour'''
    when p_type in ('jsonb'::regtype, 'json'::regtype) then '''{}'''
    when t.typcategory = 'A' then '''{}'''
    when p_type = 'inet'::regtype then '''127.0.0.1'''
    else 'null' end || '::' || format_type(p_type, null);
end $f$;

-- Writes one fixture row (as the owner; the caller turns triggers off) and returns it as jsonb. p_set gives
-- explicit column values (text, cast to the column type); tenant_id is p_tenant; other NOT NULL columns without a
-- default get a filler.
create function pg_temp.xt_build(p_rel regclass, p_tenant uuid, p_set jsonb default '{}') returns jsonb
language plpgsql as $f$
declare
  a record;
  cols text[] := '{}';
  vals text[] := '{}';
  j jsonb;
begin
  for a in
    select attname, atttypid, attnotnull, atthasdef from pg_attribute
     where attrelid = p_rel and attnum > 0 and not attisdropped and attgenerated = '' and attidentity = ''
     order by attnum
  loop
    if p_set ? a.attname then
      cols := cols || quote_ident(a.attname);
      vals := vals || (quote_nullable(p_set ->> a.attname) || '::' || format_type(a.atttypid, null));
    elsif a.attname = 'tenant_id' and p_tenant is not null then
      cols := cols || 'tenant_id'::text;
      vals := vals || (quote_literal(p_tenant) || '::uuid');
    elsif a.attnotnull and not a.atthasdef then
      cols := cols || quote_ident(a.attname);
      vals := vals || pg_temp.xt_filler(p_rel, a.attname, a.atttypid);
    end if;
  end loop;
  if cardinality(cols) = 0 then
    execute format('insert into %s as x default values returning to_jsonb(x.*)', p_rel) into j;
  else
    execute format('insert into %s as x (%s) values (%s) returning to_jsonb(x.*)', p_rel,
                   array_to_string(cols, ', '), array_to_string(vals, ', ')) into j;
  end if;
  return j;
end $f$;

-- The primary-key predicate of a fixture row (for UPDATE probes).
create function pg_temp.xt_where(p_rel regclass, p_row jsonb) returns text
language sql stable as $f$
  select string_agg(format('%I = %L::%s', a.attname, p_row ->> a.attname::text, format_type(a.atttypid, null)), ' and ' order by a.attnum)
    from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
   where i.indrelid = p_rel and i.indisprimary;
$f$;

-- "@A:<table>" / "@B:<table>" / "@ctx:<key>" in an override stand for the A/B fixture row of that table / a fixture id
create function pg_temp.xt_resolve(p jsonb) returns jsonb
language sql stable as $f$
  select coalesce(jsonb_object_agg(e.key,
           case when jsonb_typeof(e.value) = 'string' and e.value #>> '{}' ~ '^@(A|B):'
                  then to_jsonb((select xp.id::text from xt_parent xp
                                  where xp.side = substr(e.value #>> '{}', 2, 1)
                                    and xp.parent = substr(e.value #>> '{}', 4)::regclass))
                when jsonb_typeof(e.value) = 'string' and e.value #>> '{}' ~ '^@ctx:'
                  then to_jsonb((select c.v::text from xt_ctx c where c.k = substr(e.value #>> '{}', 6)))
                else e.value end), '{}')
    from jsonb_each(coalesce(p, '{}')) e;
$f$;

-- The link columns of a fixture row on side A or B: references to clients, employees and business_entities point
-- at that side's fixture rows, other NOT NULL references at that side's row of the parent when there is one, and
-- person columns at that side's manager.
create function pg_temp.xt_links(p_rel regclass, p_side text) returns jsonb
language sql stable as $f$
  select coalesce(jsonb_object_agg(x.col, x.v) filter (where x.v is not null), '{}')
    from (
      select att.attname::text col,
             case
               when con.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass)
                    or (con.confrelid is null and att.attname = any(array['created_by', 'user_id', 'submitted_by', 'requested_by',
                                                                         'uploaded_by', 'author_id', 'recorded_by', 'owner_id']))
                 then (select c.v::text from xt_ctx c where c.k = case p_side when 'A' then 'manager_a' else 'manager_b' end)
               when con.confrelid is not null
                    and (att.attnotnull or con.confrelid in ('public.clients'::regclass, 'public.employees'::regclass,
                                                             'public.business_entities'::regclass))
                 then coalesce((select xp.id::text from xt_parent xp where xp.parent = con.confrelid and xp.side = p_side),
                               case when att.attnotnull then gen_random_uuid()::text end)
             end v
        from pg_attribute att
        left join pg_constraint con
          on con.conrelid = att.attrelid and con.contype = 'f' and con.conkey = array[att.attnum]::int2[]
       where att.attrelid = p_rel and att.attnum > 0 and not att.attisdropped and att.attname <> 'tenant_id'
         and (con.oid is null or con.confrelid <> p_rel)) x;
$f$;

create function pg_temp.xt_rowjson(p_rel regclass, p_id uuid) returns jsonb
language plpgsql as $f$
declare j jsonb;
begin
  execute format('select to_jsonb(x.*) from %s x where x.id = $1', p_rel) into j using p_id;
  return j;
end $f$;

-- the ties 20261029150000 section 4 created (table, command, column, parent, kind, anchor column of a line table or
-- an anchored login, the type of a polymorphic reference), and the columns its section 5 guard triggers re-check on
-- UPDATE (table, column, kind, where the row's tenant is); generator: gen2.py manifest
create temp table xt_tie (tbl text, cmd text, col text, parent text, kind text, anchor text, types jsonb) on commit drop;
create temp table xt_trig (tbl text, col text, kind text, tsrc text) on commit drop;
insert into xt_tie values
  ('activities', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('activities', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('activities', 'INSERT', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('activities', 'INSERT', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('activities', 'INSERT', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('activities', 'INSERT', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('activities', 'INSERT', 'entity_id', 'public.family_portal_feedback', 'tenant', null, '{"entity_type": "family_feedback"}'),
  ('activities', 'INSERT', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('activities', 'INSERT', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('activities', 'INSERT', 'entity_id', 'public.leads', 'tenant', null, '{"entity_type": "lead"}'),
  ('activities', 'INSERT', 'entity_id', 'public.manufacturing_orders', 'tenant', null, '{"entity_type": "manufacturing_order"}'),
  ('activities', 'INSERT', 'entity_id', 'public.partners', 'tenant', null, '{"entity_type": "partner"}'),
  ('activities', 'INSERT', 'entity_id', 'public.purchase_orders', 'tenant', null, '{"entity_type": "purchase_order"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.family_portal_feedback', 'tenant', null, '{"entity_type": "family_feedback"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.leads', 'tenant', null, '{"entity_type": "lead"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.manufacturing_orders', 'tenant', null, '{"entity_type": "manufacturing_order"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.partners', 'tenant', null, '{"entity_type": "partner"}'),
  ('activities', 'UPDATE', 'entity_id', 'public.purchase_orders', 'tenant', null, '{"entity_type": "purchase_order"}'),
  ('adm_register', 'INSERT', 'updated_by', 'public.profiles', 'person', null, null),
  ('aged_care_claim_events', 'INSERT', 'claim_id', 'public.aged_care_claims', 'tenant', null, null),
  ('aged_care_claim_events', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('aged_care_claims', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('aged_care_claims', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('aged_care_claims', 'INSERT', 'service_record_id', 'public.service_records', 'tenant', null, null),
  ('aged_care_claims', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('aged_care_claims', 'UPDATE', 'service_record_id', 'public.service_records', 'tenant', null, null),
  ('agent_actions', 'INSERT', 'agent_id', 'public.agents', 'tenant', null, null),
  ('agent_actions', 'INSERT', 'session_id', 'public.agent_sessions', 'tenant', null, null),
  ('agent_approvals', 'INSERT', 'agent_id', 'public.agents', 'tenant', null, null),
  ('agent_approvals', 'INSERT', 'plan_id', 'public.agent_plans', 'tenant', null, null),
  ('agent_approvals', 'INSERT', 'reviewed_by', 'public.profiles', 'person', null, null),
  ('agent_approvals', 'UPDATE', 'agent_id', 'public.agents', 'tenant', null, null),
  ('agent_approvals', 'UPDATE', 'plan_id', 'public.agent_plans', 'tenant', null, null),
  ('agent_memory', 'INSERT', 'agent_id', 'public.agents', 'tenant', null, null),
  ('agent_memory', 'UPDATE', 'agent_id', 'public.agents', 'tenant', null, null),
  ('agent_messages', 'INSERT', 'from_agent_id', 'public.agents', 'tenant', null, null),
  ('agent_messages', 'INSERT', 'to_agent_id', 'public.agents', 'tenant', null, null),
  ('agent_plans', 'INSERT', 'agent_id', 'public.agents', 'tenant', null, null),
  ('agent_plans', 'UPDATE', 'agent_id', 'public.agents', 'tenant', null, null),
  ('agent_scores', 'INSERT', 'agent_id', 'public.agents', 'tenant', null, null),
  ('agent_sessions', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('agent_sessions', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('agent_usage_logs', 'INSERT', 'agent_id', 'public.agents', 'tenant', null, null),
  ('agents', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('api_clients', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('app_installations', 'INSERT', 'installed_by', 'public.profiles', 'actor', null, null),
  ('applicants', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('applicants', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('applicants', 'INSERT', 'job_position_id', 'public.job_positions', 'tenant', null, null),
  ('applicants', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('applicants', 'UPDATE', 'job_position_id', 'public.job_positions', 'tenant', null, null),
  ('appraisals', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('appraisals', 'INSERT', 'reviewer_id', 'public.profiles', 'person', null, null),
  ('appraisals', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('approval_requests', 'INSERT', 'approved_by', 'public.profiles', 'person', null, null),
  ('approval_requests', 'INSERT', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('approval_requests', 'INSERT', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('approval_requests', 'INSERT', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('approval_requests', 'INSERT', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('approval_requests', 'INSERT', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('approval_requests', 'INSERT', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('approval_requests', 'INSERT', 'requested_by', 'public.profiles', 'actor', null, null),
  ('approval_requests', 'UPDATE', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('approval_requests', 'UPDATE', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('approval_requests', 'UPDATE', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('approval_requests', 'UPDATE', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('approval_requests', 'UPDATE', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('approval_requests', 'UPDATE', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('approval_workflows', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('attendances', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('attendances', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('audit_results', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('automation_rules', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('bank_accounts', 'INSERT', 'basiq_connection_id', 'public.basiq_connections', 'tenant', null, null),
  ('bank_accounts', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('bank_accounts', 'UPDATE', 'basiq_connection_id', 'public.basiq_connections', 'tenant', null, null),
  ('bank_import_logs', 'INSERT', 'bank_account_id', 'public.bank_accounts', 'tenant', null, null),
  ('bank_import_logs', 'INSERT', 'imported_by', 'public.profiles', 'person', null, null),
  ('bank_import_logs', 'UPDATE', 'bank_account_id', 'public.bank_accounts', 'tenant', null, null),
  ('bank_sync_logs', 'INSERT', 'bank_account_id', 'public.bank_accounts', 'tenant', null, null),
  ('bank_sync_logs', 'INSERT', 'basiq_connection_id', 'public.basiq_connections', 'tenant', null, null),
  ('bank_sync_logs', 'UPDATE', 'bank_account_id', 'public.bank_accounts', 'tenant', null, null),
  ('bank_sync_logs', 'UPDATE', 'basiq_connection_id', 'public.basiq_connections', 'tenant', null, null),
  ('bank_transactions', 'INSERT', 'bank_account_id', 'public.bank_accounts', 'tenant', null, null),
  ('bank_transactions', 'INSERT', 'matched_invoice_id', 'public.invoices', 'tenant', null, null),
  ('bank_transactions', 'INSERT', 'matched_payment_id', 'public.payments', 'tenant', null, null),
  ('bank_transactions', 'INSERT', 'reconciled_by', 'public.profiles', 'person', null, null),
  ('bank_transactions', 'UPDATE', 'bank_account_id', 'public.bank_accounts', 'tenant', null, null),
  ('bank_transactions', 'UPDATE', 'matched_invoice_id', 'public.invoices', 'tenant', null, null),
  ('bank_transactions', 'UPDATE', 'matched_payment_id', 'public.payments', 'tenant', null, null),
  ('behaviour_support_plans', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('behaviour_support_plans', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('behaviour_support_plans', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('bill_of_materials', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('bill_of_materials', 'INSERT', 'product_id', 'public.products', 'tenant', null, null),
  ('bill_of_materials', 'UPDATE', 'product_id', 'public.products', 'tenant', null, null),
  ('blog_posts', 'INSERT', 'author_id', 'public.profiles', 'actor', null, null),
  ('bom_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'bom_id', null),
  ('bom_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'bom_id', null),
  ('bookings', 'INSERT', 'appointment_type_id', 'public.appointment_types', 'tenant', null, null),
  ('bookings', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('bookings', 'UPDATE', 'appointment_type_id', 'public.appointment_types', 'tenant', null, null),
  ('bookings', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('budget_ledger', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('budget_ledger', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('budget_ledger', 'INSERT', 'funding_bucket_id', 'public.funding_buckets', 'tenant', null, null),
  ('budget_ledger', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('budget_ledger', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('budget_ledger', 'INSERT', 'source_id', 'public.client_shifts', 'tenant', null, '{"source_type": "client_shift"}'),
  ('budget_ledger', 'INSERT', 'source_id', 'public.client_shifts', 'tenant', null, '{"source_type": "shift"}'),
  ('budget_ledger', 'INSERT', 'source_id', 'public.invoices', 'tenant', null, '{"source_type": "invoice"}'),
  ('business_entities', 'INSERT', 'invited_by', 'public.profiles', 'person', null, null),
  ('business_entities', 'INSERT', 'own_tenant_id', null, 'pinned', null, null),
  ('business_entities', 'INSERT', 'referred_by', 'public.profiles', 'person', null, null),
  ('business_entities', 'INSERT', 'referred_by_tenant_id', 'public.tenants', 'tenant_col', null, null),
  ('business_entities', 'INSERT', 'reviewed_by', 'public.profiles', 'person', null, null),
  ('business_entity_documents', 'INSERT', 'entity_id', 'public.business_entities', 'tenant', null, null),
  ('business_entity_documents', 'INSERT', 'uploaded_by', 'public.profiles', 'person', null, null),
  ('business_entity_documents', 'INSERT', 'verified_by', 'public.profiles', 'person', null, null),
  ('business_entity_documents', 'UPDATE', 'entity_id', 'public.business_entities', 'tenant', null, null),
  ('business_entity_members', 'INSERT', 'user_id', 'public.profiles', 'person', 'entity_id', null),
  ('call_logs', 'INSERT', 'caller_id', 'public.profiles', 'person', null, null),
  ('call_logs', 'INSERT', 'contact_id', 'public.partners', 'tenant', null, null),
  ('call_logs', 'INSERT', 'deal_id', 'public.crm_deals', 'tenant', null, null),
  ('call_logs', 'INSERT', 'receiver_id', 'public.profiles', 'person', null, null),
  ('call_logs', 'UPDATE', 'contact_id', 'public.partners', 'tenant', null, null),
  ('call_logs', 'UPDATE', 'deal_id', 'public.crm_deals', 'tenant', null, null),
  ('campaign_contacts', 'INSERT', 'partner_id', 'public.partners', 'tenant', 'campaign_id', null),
  ('campaign_contacts', 'UPDATE', 'partner_id', 'public.partners', 'tenant', 'campaign_id', null),
  ('cancellation_pay_items', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('cancellation_pay_items', 'INSERT', 'fill_shift_id', 'public.client_shifts', 'tenant', null, null),
  ('cancellation_pay_items', 'INSERT', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('cancellation_pay_items', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('cancellation_pay_items', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('cancellation_pay_items', 'UPDATE', 'fill_shift_id', 'public.client_shifts', 'tenant', null, null),
  ('cancellation_pay_items', 'UPDATE', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('cancellation_pay_items', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('care_minute_entries', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('care_minute_entries', 'INSERT', 'recorded_by', 'public.profiles', 'person', null, null),
  ('care_minute_entries', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('care_plan_goals', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('care_plan_goals', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('care_plan_supports', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('care_plan_supports', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('care_plans', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('care_plans', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('care_plans', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('carer_skills', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('carer_skills', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('cart_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'cart_id', null),
  ('cart_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'cart_id', null),
  ('carts', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('carts', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('catalog_items', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('chat_messages', 'INSERT', 'session_id', 'public.chat_sessions', 'tenant', null, null),
  ('chat_messages', 'UPDATE', 'session_id', 'public.chat_sessions', 'tenant', null, null),
  ('chat_sessions', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('chat_sessions', 'INSERT', 'family_user_id', 'public.family_portal_users', 'tenant', null, null),
  ('chat_sessions', 'UPDATE', 'family_user_id', 'public.family_portal_users', 'tenant', null, null),
  ('childcare_acecqa_assessments', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_acecqa_assessments', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('childcare_acecqa_assessments', 'INSERT', 'report_attachment_id', 'public.file_attachments', 'tenant', null, null),
  ('childcare_attendance', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_attendance', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_attendance', 'INSERT', 'kiosk_device_id', 'public.childcare_kiosk_devices', 'tenant', null, null),
  ('childcare_attendance', 'INSERT', 'room_id', 'public.childcare_rooms', 'tenant', null, null),
  ('childcare_attendance', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_attendance', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_attendance', 'UPDATE', 'kiosk_device_id', 'public.childcare_kiosk_devices', 'tenant', null, null),
  ('childcare_attendance', 'UPDATE', 'room_id', 'public.childcare_rooms', 'tenant', null, null),
  ('childcare_bookings', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_bookings', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_bookings', 'INSERT', 'room_id', 'public.childcare_rooms', 'tenant', null, null),
  ('childcare_bookings', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_bookings', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_bookings', 'UPDATE', 'room_id', 'public.childcare_rooms', 'tenant', null, null),
  ('childcare_ccs_claim_queue', 'INSERT', 'attendance_id', 'public.childcare_attendance', 'tenant', null, null),
  ('childcare_ccs_claim_queue', 'INSERT', 'booking_id', 'public.childcare_bookings', 'tenant', null, null),
  ('childcare_ccs_claim_queue', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_ccs_claim_queue', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_ccs_claim_queue', 'UPDATE', 'attendance_id', 'public.childcare_attendance', 'tenant', null, null),
  ('childcare_ccs_claim_queue', 'UPDATE', 'booking_id', 'public.childcare_bookings', 'tenant', null, null),
  ('childcare_ccs_claim_queue', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_ccs_claim_queue', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_child_health_records', 'INSERT', 'anaphylaxis_action_plan_attachment_id', 'public.file_attachments', 'tenant', null, null),
  ('childcare_child_health_records', 'INSERT', 'asthma_action_plan_attachment_id', 'public.file_attachments', 'tenant', null, null),
  ('childcare_child_health_records', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_child_health_records', 'INSERT', 'immunisation_history_statement_attachment_id', 'public.file_attachments', 'tenant', null, null),
  ('childcare_child_health_records', 'INSERT', 'updated_by', 'public.profiles', 'person', null, null),
  ('childcare_child_health_records', 'UPDATE', 'anaphylaxis_action_plan_attachment_id', 'public.file_attachments', 'tenant', null, null),
  ('childcare_child_health_records', 'UPDATE', 'asthma_action_plan_attachment_id', 'public.file_attachments', 'tenant', null, null),
  ('childcare_child_health_records', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_child_health_records', 'UPDATE', 'immunisation_history_statement_attachment_id', 'public.file_attachments', 'tenant', null, null),
  ('childcare_daily_reports', 'INSERT', 'attendance_id', 'public.childcare_attendance', 'tenant', null, null),
  ('childcare_daily_reports', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_daily_reports', 'UPDATE', 'attendance_id', 'public.childcare_attendance', 'tenant', null, null),
  ('childcare_daily_reports', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_educator_qualifications', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('childcare_educator_qualifications', 'INSERT', 'evidence_attachment_id', 'public.file_attachments', 'tenant', null, null),
  ('childcare_educator_qualifications', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('childcare_educator_qualifications', 'UPDATE', 'evidence_attachment_id', 'public.file_attachments', 'tenant', null, null),
  ('childcare_enrolments', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_enrolments', 'INSERT', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('childcare_enrolments', 'INSERT', 'room_id', 'public.childcare_rooms', 'tenant', null, null),
  ('childcare_enrolments', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_enrolments', 'UPDATE', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('childcare_enrolments', 'UPDATE', 'room_id', 'public.childcare_rooms', 'tenant', null, null),
  ('childcare_family_ccs_profiles', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_family_ccs_profiles', 'INSERT', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('childcare_family_ccs_profiles', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_family_ccs_profiles', 'UPDATE', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('childcare_guardians', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('childcare_guardians', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('childcare_guardians', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('childcare_kiosk_devices', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_kiosk_devices', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_nqf_quality_areas', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_nqf_quality_areas', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_parent_dd_authorisations', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_parent_dd_authorisations', 'INSERT', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('childcare_parent_dd_authorisations', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null, null),
  ('childcare_parent_dd_authorisations', 'UPDATE', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('childcare_qip_actions', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_qip_actions', 'INSERT', 'completed_by', 'public.profiles', 'person', null, null),
  ('childcare_qip_actions', 'INSERT', 'evidence_attachment_ids', 'public.file_attachments', 'tenant_array', null, null),
  ('childcare_qip_actions', 'INSERT', 'owner_employee_id', 'public.employees', 'tenant', null, null),
  ('childcare_qip_actions', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_qip_actions', 'UPDATE', 'evidence_attachment_ids', 'public.file_attachments', 'tenant_array', null, null),
  ('childcare_qip_actions', 'UPDATE', 'owner_employee_id', 'public.employees', 'tenant', null, null),
  ('childcare_rooms', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_rooms', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null, null),
  ('childcare_rostering_overrides', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('childcare_rostering_overrides', 'INSERT', 'overridden_by', 'public.profiles', 'person', null, null),
  ('claim_gate_config', 'INSERT', 'updated_by', 'public.profiles', 'person', null, null),
  ('client_allergies', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_allergies', 'INSERT', 'recorded_by', 'public.profiles', 'person', null, null),
  ('client_allergies', 'INSERT', 'source_document_id', 'public.client_documents', 'tenant', null, null),
  ('client_allergies', 'INSERT', 'verified_by', 'public.profiles', 'person', null, null),
  ('client_allergies', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_allergies', 'UPDATE', 'source_document_id', 'public.client_documents', 'tenant', null, null),
  ('client_assignments', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_assignments', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('client_assignments', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_assignments', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('client_attendance', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_attendance', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('client_attendance', 'INSERT', 'overrun_approved_by', 'public.profiles', 'person', null, null),
  ('client_attendance', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('client_attendance', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_attendance', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('client_attendance', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('client_clinical_conflicts', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_clinical_conflicts', 'INSERT', 'proposed_document_id', 'public.client_documents', 'tenant', null, null),
  ('client_clinical_conflicts', 'INSERT', 'resolved_by', 'public.profiles', 'person', null, null),
  ('client_clinical_conflicts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_clinical_conflicts', 'UPDATE', 'proposed_document_id', 'public.client_documents', 'tenant', null, null),
  ('client_clinical_profile', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_clinical_profile', 'INSERT', 'epoa_contact_id', 'public.client_contacts', 'tenant', null, null),
  ('client_clinical_profile', 'INSERT', 'source_document_id', 'public.client_documents', 'tenant', null, null),
  ('client_clinical_profile', 'INSERT', 'updated_by', 'public.profiles', 'person', null, null),
  ('client_clinical_profile', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_clinical_profile', 'UPDATE', 'epoa_contact_id', 'public.client_contacts', 'tenant', null, null),
  ('client_clinical_profile', 'UPDATE', 'source_document_id', 'public.client_documents', 'tenant', null, null),
  ('client_conditions', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_conditions', 'INSERT', 'recorded_by', 'public.profiles', 'person', null, null),
  ('client_conditions', 'INSERT', 'source_document_id', 'public.client_documents', 'tenant', null, null),
  ('client_conditions', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_conditions', 'UPDATE', 'source_document_id', 'public.client_documents', 'tenant', null, null),
  ('client_consents', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_consents', 'INSERT', 'revoked_by', 'public.profiles', 'person', null, null),
  ('client_consents', 'INSERT', 'share_with_entity_id', 'public.business_entities', 'tenant', null, null),
  ('client_consents', 'INSERT', 'supersedes', 'public.client_consents', 'tenant', null, null),
  ('client_contacts', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_contacts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_documents', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_documents', 'INSERT', 'shared_by', 'public.profiles', 'person', null, null),
  ('client_documents', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_intake_progress', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_intake_progress', 'INSERT', 'completed_by', 'public.profiles', 'person', null, null),
  ('client_intake_progress', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_notes', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_notes', 'INSERT', 'delivered_by_entity_id', 'public.business_entities', 'tenant', null, null),
  ('client_notes', 'INSERT', 'quality_reviewed_by', 'public.profiles', 'person', null, null),
  ('client_notes', 'INSERT', 'related_goal_id', 'public.care_plan_goals', 'tenant', null, null),
  ('client_notes', 'INSERT', 'sc_billing_entry_id', 'public.coordinator_billing_entries', 'tenant', null, null),
  ('client_notes', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('client_notes', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_notes', 'UPDATE', 'related_goal_id', 'public.care_plan_goals', 'tenant', null, null),
  ('client_notes', 'UPDATE', 'sc_billing_entry_id', 'public.coordinator_billing_entries', 'tenant', null, null),
  ('client_notes', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('client_shifts', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('client_shifts', 'INSERT', 'checklist_id', 'public.compliance_checklists', 'tenant', null, null),
  ('client_shifts', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_shifts', 'INSERT', 'coordinator_authorized_by', 'public.profiles', 'person', null, null),
  ('client_shifts', 'INSERT', 'delivered_by_entity_id', 'public.business_entities', 'tenant', null, null),
  ('client_shifts', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('client_shifts', 'INSERT', 'location_id', 'public.locations', 'tenant', null, null),
  ('client_shifts', 'INSERT', 'provider_authorized_by', 'public.profiles', 'person', null, null),
  ('client_shifts', 'INSERT', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null, null),
  ('client_shifts', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('client_shifts', 'UPDATE', 'checklist_id', 'public.compliance_checklists', 'tenant', null, null),
  ('client_shifts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('client_shifts', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('client_shifts', 'UPDATE', 'location_id', 'public.locations', 'tenant', null, null),
  ('client_shifts', 'UPDATE', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null, null),
  ('clients', 'INSERT', 'firewall_mode_set_by', 'public.profiles', 'person', null, null),
  ('clients', 'INSERT', 'location_id', 'public.locations', 'tenant', null, null),
  ('clients', 'INSERT', 'source_participant_id', null, 'pinned', null, null),
  ('clients', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('clients', 'UPDATE', 'location_id', 'public.locations', 'tenant', null, null),
  ('clinical_appointments', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('clinical_appointments', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('clinical_appointments', 'INSERT', 'escort_shift_id', 'public.client_shifts', 'tenant', null, null),
  ('clinical_appointments', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('clinical_appointments', 'UPDATE', 'escort_shift_id', 'public.client_shifts', 'tenant', null, null),
  ('communications', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('communications', 'INSERT', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('communications', 'INSERT', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('communications', 'INSERT', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('communications', 'INSERT', 'entity_id', 'public.leads', 'tenant', null, '{"entity_type": "lead"}'),
  ('communications', 'INSERT', 'entity_id', 'public.partners', 'tenant', null, '{"entity_type": "partner"}'),
  ('communications', 'UPDATE', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('communications', 'UPDATE', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('communications', 'UPDATE', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('communications', 'UPDATE', 'entity_id', 'public.leads', 'tenant', null, '{"entity_type": "lead"}'),
  ('communications', 'UPDATE', 'entity_id', 'public.partners', 'tenant', null, '{"entity_type": "partner"}'),
  ('compliance_checklist_items', 'INSERT', 'checklist_id', 'public.compliance_checklists', 'tenant', null, null),
  ('compliance_checklist_items', 'UPDATE', 'checklist_id', 'public.compliance_checklists', 'tenant', null, null),
  ('compliance_checklists', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  -- (compliance_doc_purchases INSERT purchased_by: no client insert since 20261029152000 ST-1; its tie was dropped)
  ('compliance_escalations', 'INSERT', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('compliance_escalations', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('compliance_escalations', 'INSERT', 'resolved_by', 'public.profiles', 'person', null, null),
  ('compliance_escalations', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('compliance_escalations', 'UPDATE', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('compliance_escalations', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('compliance_escalations', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('compliance_overrides', 'INSERT', 'overridden_by', 'public.profiles', 'person', null, null),
  ('compliance_overrides', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('compliance_overrides', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('coordinator_assignments', 'INSERT', 'assigned_by', 'public.profiles', 'person', null, null),
  ('coordinator_assignments', 'INSERT', 'ended_by', 'public.profiles', 'person', null, null),
  ('coordinator_assignments', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('coordinator_billing_entries', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('coordinator_billing_entries', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('coordinator_billing_entries', 'INSERT', 'session_id', 'public.coordinator_sessions', 'tenant', null, null),
  ('coordinator_billing_entries', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('coordinator_billing_entries', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('coordinator_billing_entries', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('coordinator_billing_entries', 'UPDATE', 'session_id', 'public.coordinator_sessions', 'tenant', null, null),
  ('coordinator_sessions', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('coordinator_sessions', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('coordinator_sessions', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('courses', 'INSERT', 'instructor_id', 'public.profiles', 'person', null, null),
  ('crm_activities', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('crm_activities', 'INSERT', 'deal_id', 'public.crm_deals', 'tenant', null, null),
  ('crm_contacts', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('crm_deals', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('crm_deals', 'INSERT', 'contact_id', 'public.crm_contacts', 'tenant', null, null),
  ('crm_deals', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('crm_deals', 'UPDATE', 'contact_id', 'public.crm_contacts', 'tenant', null, null),
  ('crm_deals', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('data_breach_assessments', 'INSERT', 'assessed_by', 'public.profiles', 'person', null, null),
  ('data_breach_assessments', 'INSERT', 'discovered_by', 'public.profiles', 'person', null, null),
  ('departments', 'INSERT', 'manager_id', 'public.profiles', 'person', null, null),
  ('departments', 'INSERT', 'parent_id', 'public.departments', 'tenant', null, null),
  ('departments', 'UPDATE', 'parent_id', 'public.departments', 'tenant', null, null),
  ('dex_report_events', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('dex_report_events', 'INSERT', 'report_id', 'public.dex_reports', 'tenant', null, null),
  ('document_compliance', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('document_compliance', 'INSERT', 'verified_by', 'public.profiles', 'person', null, null),
  ('document_compliance', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('document_folders', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('document_folders', 'INSERT', 'parent_id', 'public.document_folders', 'tenant', null, null),
  ('document_folders', 'UPDATE', 'parent_id', 'public.document_folders', 'tenant', null, null),
  ('email_campaigns', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('email_campaigns', 'INSERT', 'scheduled_by', 'public.profiles', 'person', null, null),
  ('email_campaigns', 'INSERT', 'sent_by', 'public.profiles', 'person', null, null),
  ('email_logs', 'INSERT', 'campaign_id', 'public.email_campaigns', 'tenant', null, null),
  ('email_logs', 'UPDATE', 'campaign_id', 'public.email_campaigns', 'tenant', null, null),
  ('emar_records', 'INSERT', 'administered_by', 'public.profiles', 'person', null, null),
  ('emar_records', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('emar_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('emar_records', 'INSERT', 'medication_id', 'public.medications', 'tenant', null, null),
  ('emar_records', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('emar_records', 'INSERT', 'witness_employee_id', 'public.employees', 'tenant', null, null),
  ('emar_records', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('emar_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('emar_records', 'UPDATE', 'medication_id', 'public.medications', 'tenant', null, null),
  ('emar_records', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('emar_records', 'UPDATE', 'witness_employee_id', 'public.employees', 'tenant', null, null),
  ('employee_qualifications', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('employee_qualifications', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('employee_qualifications', 'INSERT', 'verified_by', 'public.profiles', 'person', null, null),
  ('employee_qualifications', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('employees', 'INSERT', 'department_id', 'public.departments', 'tenant', null, null),
  ('employees', 'INSERT', 'location_id', 'public.locations', 'tenant', null, null),
  ('employees', 'INSERT', 'onboarding_approved_by', 'public.profiles', 'person', null, null),
  ('employees', 'INSERT', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null, null),
  ('employees', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('employees', 'UPDATE', 'department_id', 'public.departments', 'tenant', null, null),
  ('employees', 'UPDATE', 'location_id', 'public.locations', 'tenant', null, null),
  ('employees', 'UPDATE', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null, null),
  ('engineering_changes', 'INSERT', 'approved_by', 'public.profiles', 'person', null, null),
  ('engineering_changes', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('engineering_changes', 'INSERT', 'product_id', 'public.products', 'tenant', null, null),
  ('engineering_changes', 'UPDATE', 'product_id', 'public.products', 'tenant', null, null),
  ('enrollments', 'INSERT', 'course_id', 'public.courses', 'tenant', null, null),
  ('enrollments', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('enrollments', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('enrollments', 'UPDATE', 'course_id', 'public.courses', 'tenant', null, null),
  ('enrollments', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('equipment', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('error_logs', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('event_registrations', 'INSERT', 'event_id', 'public.events', 'tenant', null, null),
  ('event_registrations', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('event_registrations', 'UPDATE', 'event_id', 'public.events', 'tenant', null, null),
  ('event_registrations', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('events', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('expenses', 'INSERT', 'approved_by', 'public.profiles', 'person', null, null),
  ('expenses', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('expenses', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('expenses', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('family_portal_feedback', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('family_portal_feedback', 'INSERT', 'portal_user_id', 'public.family_portal_users', 'tenant', null, null),
  ('family_portal_feedback', 'INSERT', 'portal_user_id', 'public.profiles', 'person', null, null),
  ('family_portal_feedback', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('family_portal_feedback', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('family_portal_feedback', 'UPDATE', 'portal_user_id', 'public.family_portal_users', 'tenant', null, null),
  ('family_portal_feedback', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('family_portal_users', 'INSERT', 'access_scope_set_by', 'public.profiles', 'person', null, null),
  ('family_portal_users', 'INSERT', 'approved_by', 'public.profiles', 'person', null, null),
  ('family_portal_users', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('family_portal_users', 'INSERT', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('family_portal_users', 'INSERT', 'nominated_by', 'public.profiles', 'person', null, null),
  ('family_portal_users', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('family_portal_users', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('family_portal_users', 'UPDATE', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('field_tasks', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('field_tasks', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('field_tasks', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('field_tasks', 'INSERT', 'project_id', 'public.projects', 'tenant', null, null),
  ('field_tasks', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('field_tasks', 'UPDATE', 'project_id', 'public.projects', 'tenant', null, null),
  ('file_attachments', 'INSERT', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('file_attachments', 'INSERT', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('file_attachments', 'INSERT', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('file_attachments', 'INSERT', 'entity_id', 'public.document_folders', 'tenant', null, '{"entity_type": "document"}'),
  ('file_attachments', 'INSERT', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('file_attachments', 'INSERT', 'entity_id', 'public.expenses', 'tenant', null, '{"entity_type": "expense"}'),
  ('file_attachments', 'INSERT', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('file_attachments', 'INSERT', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('file_attachments', 'INSERT', 'uploaded_by', 'public.profiles', 'actor', null, null),
  ('file_attachments', 'UPDATE', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('file_attachments', 'UPDATE', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('file_attachments', 'UPDATE', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('file_attachments', 'UPDATE', 'entity_id', 'public.document_folders', 'tenant', null, '{"entity_type": "document"}'),
  ('file_attachments', 'UPDATE', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('file_attachments', 'UPDATE', 'entity_id', 'public.expenses', 'tenant', null, '{"entity_type": "expense"}'),
  ('file_attachments', 'UPDATE', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('file_attachments', 'UPDATE', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('forum_replies', 'INSERT', 'author_id', 'public.profiles', 'actor', null, null),
  ('forum_replies', 'INSERT', 'topic_id', 'public.forum_topics', 'tenant', null, null),
  ('forum_replies', 'UPDATE', 'topic_id', 'public.forum_topics', 'tenant', null, null),
  ('forum_topics', 'INSERT', 'author_id', 'public.profiles', 'actor', null, null),
  ('funding_buckets', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('funding_buckets', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('funding_buckets', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('funding_buckets', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('funding_periods', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('funding_periods', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('funding_periods', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('funding_periods', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('funding_periods', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('geofence_violations', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('geofence_violations', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('geofence_violations', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('geofence_violations', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('geofence_violations', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('geofence_violations', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('idempotency_keys', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('incidents', 'INSERT', 'assigned_to', 'public.employees', 'tenant', null, null),
  ('incidents', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('incidents', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('incidents', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('incidents', 'INSERT', 'engagement_classification_id', 'public.engagement_classifications', 'tenant', null, null),
  ('incidents', 'INSERT', 'reviewed_by', 'public.profiles', 'person', null, null),
  ('incidents', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('incidents', 'INSERT', 'source_compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('incidents', 'INSERT', 'source_submission_id', 'public.form_submissions', 'tenant', null, null),
  ('incidents', 'UPDATE', 'assigned_to', 'public.employees', 'tenant', null, null),
  ('incidents', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('incidents', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('incidents', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('incidents', 'UPDATE', 'engagement_classification_id', 'public.engagement_classifications', 'tenant', null, null),
  ('incidents', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('incidents', 'UPDATE', 'source_compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('incidents', 'UPDATE', 'source_submission_id', 'public.form_submissions', 'tenant', null, null),
  ('invoice_adjustments', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('invoice_adjustments', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('invoice_adjustments', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('invoice_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'invoice_id', null),
  ('invoice_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'invoice_id', null),
  ('invoice_line_items', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('invoice_line_items', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('invoice_line_items', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('invoice_line_items', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('invoices', 'INSERT', 'approved_by', 'public.profiles', 'person', null, null),
  ('invoices', 'INSERT', 'billing_care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('invoices', 'INSERT', 'billing_client_id', 'public.clients', 'tenant', null, null),
  ('invoices', 'INSERT', 'contact_id', 'public.crm_contacts', 'tenant', null, null),
  ('invoices', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('invoices', 'INSERT', 'engagement_classification_id', 'public.engagement_classifications', 'tenant', null, null),
  ('invoices', 'INSERT', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('invoices', 'INSERT', 'order_id', 'public.sales_orders', 'tenant', null, null),
  ('invoices', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('invoices', 'INSERT', 'pm_entity_id', 'public.business_entities', 'tenant', null, null),
  ('invoices', 'INSERT', 'reopened_by', 'public.profiles', 'person', null, null),
  ('invoices', 'INSERT', 'source_id', 'public.client_shifts', 'tenant', null, '{"source_type": "client_shift"}'),
  ('invoices', 'INSERT', 'source_id', 'public.client_shifts', 'tenant', null, '{"source_type": "shift"}'),
  ('invoices', 'INSERT', 'source_id', 'public.expenses', 'tenant', null, '{"source_type": "expense"}'),
  ('invoices', 'UPDATE', 'billing_care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('invoices', 'UPDATE', 'billing_client_id', 'public.clients', 'tenant', null, null),
  ('invoices', 'UPDATE', 'contact_id', 'public.crm_contacts', 'tenant', null, null),
  ('invoices', 'UPDATE', 'engagement_classification_id', 'public.engagement_classifications', 'tenant', null, null),
  ('invoices', 'UPDATE', 'guardian_id', 'public.childcare_guardians', 'tenant', null, null),
  ('invoices', 'UPDATE', 'order_id', 'public.sales_orders', 'tenant', null, null),
  ('invoices', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('invoices', 'UPDATE', 'source_id', 'public.client_shifts', 'tenant', null, '{"source_type": "client_shift"}'),
  ('invoices', 'UPDATE', 'source_id', 'public.client_shifts', 'tenant', null, '{"source_type": "shift"}'),
  ('invoices', 'UPDATE', 'source_id', 'public.expenses', 'tenant', null, '{"source_type": "expense"}'),
  ('ip_allowlists', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('km_reimbursements', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('km_reimbursements', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('km_reimbursements', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('km_reimbursements', 'INSERT', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('km_reimbursements', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('km_reimbursements', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('km_reimbursements', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('km_reimbursements', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('km_reimbursements', 'UPDATE', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('km_reimbursements', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('knowledge_articles', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('leads', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('leads', 'INSERT', 'converted_deal_id', 'public.crm_deals', 'tenant', null, null),
  ('leads', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('leads', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('leads', 'INSERT', 'status_changed_by', 'public.profiles', 'person', null, null),
  ('leads', 'UPDATE', 'converted_deal_id', 'public.crm_deals', 'tenant', null, null),
  ('leads', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('leave_requests', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('leave_requests', 'INSERT', 'reviewed_by', 'public.profiles', 'person', null, null),
  ('leave_requests', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('legal_holds', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('legal_holds', 'INSERT', 'entity_id', 'public.data_breach_assessments', 'tenant', null, '{"entity_type": "data_breach_assessment"}'),
  ('legal_holds', 'INSERT', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('legal_holds', 'INSERT', 'entity_id', 'public.privacy_complaints', 'tenant', null, '{"entity_type": "privacy_complaint"}'),
  ('legal_holds', 'INSERT', 'released_by', 'public.profiles', 'person', null, null),
  ('legal_holds', 'UPDATE', 'entity_id', 'public.data_breach_assessments', 'tenant', null, '{"entity_type": "data_breach_assessment"}'),
  ('legal_holds', 'UPDATE', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('legal_holds', 'UPDATE', 'entity_id', 'public.privacy_complaints', 'tenant', null, '{"entity_type": "privacy_complaint"}'),
  ('locations', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('maintenance_requests', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('maintenance_requests', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('maintenance_requests', 'INSERT', 'equipment_id', 'public.equipment', 'tenant', null, null),
  ('maintenance_requests', 'UPDATE', 'equipment_id', 'public.equipment', 'tenant', null, null),
  ('manufacturing_orders', 'INSERT', 'bom_id', 'public.bill_of_materials', 'tenant', null, null),
  ('manufacturing_orders', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('manufacturing_orders', 'INSERT', 'product_id', 'public.products', 'tenant', null, null),
  ('manufacturing_orders', 'UPDATE', 'bom_id', 'public.bill_of_materials', 'tenant', null, null),
  ('manufacturing_orders', 'UPDATE', 'product_id', 'public.products', 'tenant', null, null),
  ('medications', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('medications', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('mentions', 'INSERT', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('mentions', 'INSERT', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('mentions', 'INSERT', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('mentions', 'INSERT', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('mentions', 'INSERT', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('mentions', 'INSERT', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('mentions', 'INSERT', 'mentioned_by', 'public.profiles', 'person', null, null),
  ('mentions', 'INSERT', 'mentioned_user_id', 'public.profiles', 'person', null, null),
  ('mentions', 'UPDATE', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('mentions', 'UPDATE', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('mentions', 'UPDATE', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('mentions', 'UPDATE', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('mentions', 'UPDATE', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('mentions', 'UPDATE', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('message_threads', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('message_threads', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('message_threads', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('message_threads', 'INSERT', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null, null),
  ('message_threads', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('message_threads', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('message_threads', 'UPDATE', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null, null),
  ('module_sessions', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('ndis_claim_events', 'INSERT', 'claim_id', 'public.ndis_claims', 'tenant', null, null),
  ('ndis_claim_events', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('ndis_funding_categories', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('ndis_funding_categories', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('ndis_service_bookings', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('ndis_service_bookings', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('ndis_service_bookings', 'INSERT', 'provider_id', 'public.partners', 'tenant', null, null),
  ('ndis_service_bookings', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('ndis_service_bookings', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('ndis_service_bookings', 'UPDATE', 'provider_id', 'public.partners', 'tenant', null, null),
  ('notes', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('notes', 'INSERT', 'entity_id', 'public.business_entities', 'tenant', null, '{"entity_type": "plan_management"}'),
  ('notes', 'INSERT', 'entity_id', 'public.business_entities', 'tenant', null, '{"entity_type": "provider"}'),
  ('notes', 'INSERT', 'entity_id', 'public.business_entities', 'tenant', null, '{"entity_type": "support_coordination"}'),
  ('notes', 'INSERT', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('notes', 'INSERT', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('notes', 'INSERT', 'entity_id', 'public.expenses', 'tenant', null, '{"entity_type": "expense"}'),
  ('notes', 'INSERT', 'entity_id', 'public.leads', 'tenant', null, '{"entity_type": "lead"}'),
  ('notes', 'INSERT', 'entity_id', 'public.partners', 'tenant', null, '{"entity_type": "partner"}'),
  ('notes', 'UPDATE', 'entity_id', 'public.business_entities', 'tenant', null, '{"entity_type": "plan_management"}'),
  ('notes', 'UPDATE', 'entity_id', 'public.business_entities', 'tenant', null, '{"entity_type": "provider"}'),
  ('notes', 'UPDATE', 'entity_id', 'public.business_entities', 'tenant', null, '{"entity_type": "support_coordination"}'),
  ('notes', 'UPDATE', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('notes', 'UPDATE', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('notes', 'UPDATE', 'entity_id', 'public.expenses', 'tenant', null, '{"entity_type": "expense"}'),
  ('notes', 'UPDATE', 'entity_id', 'public.leads', 'tenant', null, '{"entity_type": "lead"}'),
  ('notes', 'UPDATE', 'entity_id', 'public.partners', 'tenant', null, '{"entity_type": "partner"}'),
  ('notifications', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('ops_exceptions', 'INSERT', 'resolved_by', 'public.profiles', 'person', null, null),
  ('ops_policy_rules', 'INSERT', 'updated_by', 'public.profiles', 'person', null, null),
  ('org_deletion_requests', 'INSERT', 'requested_by', 'public.profiles', 'actor', null, null),
  ('participant_engagements', 'INSERT', 'chosen_by', 'public.profiles', 'person', null, null),
  ('participant_engagements', 'INSERT', 'entity_id', 'public.business_entities', 'tenant', null, null),
  ('participant_engagements', 'INSERT', 'participant_id', 'public.clients', 'tenant', null, null),
  ('participant_engagements', 'UPDATE', 'entity_id', 'public.business_entities', 'tenant', null, null),
  ('participant_engagements', 'UPDATE', 'participant_id', 'public.clients', 'tenant', null, null),
  ('partners', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('payments', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('payments', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('payroll_bank_sessions', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('payroll_entries', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('payroll_entries', 'INSERT', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('payroll_entries', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('payroll_entries', 'UPDATE', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('payroll_payment_batches', 'INSERT', 'bank_session_id', 'public.payroll_bank_sessions', 'tenant', null, null),
  ('payroll_payment_batches', 'INSERT', 'processed_by', 'public.profiles', 'person', null, null),
  ('payroll_payment_batches', 'UPDATE', 'bank_session_id', 'public.payroll_bank_sessions', 'tenant', null, null),
  ('payroll_runs', 'INSERT', 'approved_by', 'public.profiles', 'person', null, null),
  ('payroll_runs', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('payslips', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('payslips', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('planning_slots', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('planning_slots', 'INSERT', 'project_id', 'public.projects', 'tenant', null, null),
  ('planning_slots', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('planning_slots', 'UPDATE', 'project_id', 'public.projects', 'tenant', null, null),
  ('portal_requests', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('portal_requests', 'INSERT', 'reviewed_by', 'public.profiles', 'person', null, null),
  ('portal_requests', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('pos_order_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'order_id', null),
  ('pos_order_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'order_id', null),
  ('pos_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('pos_orders', 'INSERT', 'session_id', 'public.pos_sessions', 'tenant', null, null),
  ('pos_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('pos_orders', 'UPDATE', 'session_id', 'public.pos_sessions', 'tenant', null, null),
  ('pos_sessions', 'INSERT', 'closed_by', 'public.profiles', 'person', null, null),
  ('pos_sessions', 'INSERT', 'opened_by', 'public.profiles', 'person', null, null),
  ('print_jobs', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('privacy_complaints', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('privacy_complaints', 'INSERT', 'breach_id', 'public.data_breach_assessments', 'tenant', null, null),
  ('privacy_complaints', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('privacy_complaints', 'UPDATE', 'breach_id', 'public.data_breach_assessments', 'tenant', null, null),
  ('privacy_complaints', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('privacy_config', 'INSERT', 'privacy_officer_id', 'public.profiles', 'person', null, null),
  ('proda_claim_queue', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('proda_claim_queue', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('profile_change_requests', 'INSERT', 'cancelled_by', 'public.profiles', 'person', null, null),
  ('profile_change_requests', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('profile_change_requests', 'INSERT', 'first_approved_by', 'public.profiles', 'person', null, null),
  ('profile_change_requests', 'INSERT', 'requested_by', 'public.profiles', 'actor', null, null),
  ('profile_change_requests', 'INSERT', 'reviewed_by', 'public.profiles', 'person', null, null),
  ('profile_change_requests', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('projects', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('purchase_order_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'order_id', null),
  ('purchase_order_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'order_id', null),
  ('purchase_orders', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('purchase_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('purchase_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('qfr_report_events', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('qfr_report_events', 'INSERT', 'report_id', 'public.qfr_reports', 'tenant', null, null),
  ('qfr_reports', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('quality_alerts', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('quality_alerts', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('quality_alerts', 'INSERT', 'product_id', 'public.products', 'tenant', null, null),
  ('quality_alerts', 'UPDATE', 'product_id', 'public.products', 'tenant', null, null),
  ('quality_checks', 'INSERT', 'checked_by', 'public.profiles', 'person', null, null),
  ('quality_checks', 'INSERT', 'product_id', 'public.products', 'tenant', null, null),
  ('quality_checks', 'UPDATE', 'product_id', 'public.products', 'tenant', null, null),
  ('reconciliations', 'INSERT', 'bank_transaction_id', 'public.bank_transactions', 'tenant', null, null),
  ('reconciliations', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('reconciliations', 'INSERT', 'linked_invoice_id', 'public.invoices', 'tenant', null, null),
  ('reconciliations', 'INSERT', 'linked_payment_id', 'public.payments', 'tenant', null, null),
  ('reconciliations', 'UPDATE', 'bank_transaction_id', 'public.bank_transactions', 'tenant', null, null),
  ('reconciliations', 'UPDATE', 'linked_invoice_id', 'public.invoices', 'tenant', null, null),
  ('reconciliations', 'UPDATE', 'linked_payment_id', 'public.payments', 'tenant', null, null),
  ('record_messages', 'INSERT', 'author_id', 'public.profiles', 'actor', null, null),
  ('record_messages', 'INSERT', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('record_messages', 'INSERT', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('record_messages', 'INSERT', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('record_messages', 'INSERT', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('record_messages', 'INSERT', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('record_messages', 'INSERT', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('record_messages', 'UPDATE', 'entity_id', 'public.care_plans', 'tenant', null, '{"entity_type": "care_plan"}'),
  ('record_messages', 'UPDATE', 'entity_id', 'public.client_shifts', 'tenant', null, '{"entity_type": "shift"}'),
  ('record_messages', 'UPDATE', 'entity_id', 'public.clients', 'tenant', null, '{"entity_type": "client"}'),
  ('record_messages', 'UPDATE', 'entity_id', 'public.employees', 'tenant', null, '{"entity_type": "employee"}'),
  ('record_messages', 'UPDATE', 'entity_id', 'public.incidents', 'tenant', null, '{"entity_type": "incident"}'),
  ('record_messages', 'UPDATE', 'entity_id', 'public.invoices', 'tenant', null, '{"entity_type": "invoice"}'),
  ('referrals', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('referrals', 'INSERT', 'job_position_id', 'public.job_positions', 'tenant', null, null),
  ('referrals', 'INSERT', 'referred_by', 'public.employees', 'tenant', null, null),
  ('referrals', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('referrals', 'UPDATE', 'job_position_id', 'public.job_positions', 'tenant', null, null),
  ('referrals', 'UPDATE', 'referred_by', 'public.employees', 'tenant', null, null),
  ('regulatory_notifications', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('regulatory_notifications', 'UPDATE', 'incident_id', 'public.incidents', 'tenant', null, null),
  ('rental_orders', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('rental_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('rental_orders', 'INSERT', 'product_id', 'public.products', 'tenant', null, null),
  ('rental_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('rental_orders', 'UPDATE', 'product_id', 'public.products', 'tenant', null, null),
  ('reorder_rules', 'INSERT', 'product_id', 'public.products', 'tenant', null, null),
  ('reorder_rules', 'INSERT', 'vendor_id', 'public.partners', 'tenant', null, null),
  ('reorder_rules', 'UPDATE', 'product_id', 'public.products', 'tenant', null, null),
  ('reorder_rules', 'UPDATE', 'vendor_id', 'public.partners', 'tenant', null, null),
  ('repair_orders', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('repair_orders', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('repair_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('repair_orders', 'INSERT', 'product_id', 'public.products', 'tenant', null, null),
  ('repair_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('repair_orders', 'UPDATE', 'product_id', 'public.products', 'tenant', null, null),
  ('report_definitions', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('report_schedules', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('report_schedules', 'INSERT', 'report_definition_id', 'public.report_definitions', 'tenant', null, null),
  ('report_schedules', 'UPDATE', 'report_definition_id', 'public.report_definitions', 'tenant', null, null),
  ('resident_details', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('resident_details', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('restaurant_tables', 'INSERT', 'current_order_id', 'public.pos_orders', 'tenant', null, null),
  ('restaurant_tables', 'UPDATE', 'current_order_id', 'public.pos_orders', 'tenant', null, null),
  ('restrictive_practice_authorisations', 'INSERT', 'bsp_id', 'public.behaviour_support_plans', 'tenant', null, null),
  ('restrictive_practice_authorisations', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('restrictive_practice_authorisations', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('restrictive_practice_authorisations', 'UPDATE', 'bsp_id', 'public.behaviour_support_plans', 'tenant', null, null),
  ('restrictive_practice_authorisations', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('restrictive_practice_uses', 'INSERT', 'authorisation_id', 'public.restrictive_practice_authorisations', 'tenant', null, null),
  ('restrictive_practice_uses', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('restrictive_practice_uses', 'INSERT', 'logged_by', 'public.profiles', 'person', null, null),
  ('rn_coverage_exemptions', 'INSERT', 'approved_by', 'public.profiles', 'person', null, null),
  ('roster_template_shifts', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('roster_template_shifts', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('roster_template_shifts', 'INSERT', 'template_id', 'public.roster_templates', 'tenant', null, null),
  ('roster_template_shifts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('roster_template_shifts', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('roster_template_shifts', 'UPDATE', 'template_id', 'public.roster_templates', 'tenant', null, null),
  ('roster_templates', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sales_order_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'order_id', null),
  ('sales_order_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'order_id', null),
  ('sales_orders', 'INSERT', 'contact_id', 'public.crm_contacts', 'tenant', null, null),
  ('sales_orders', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('sales_orders', 'INSERT', 'deal_id', 'public.crm_deals', 'tenant', null, null),
  ('sales_orders', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('sales_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('sales_orders', 'UPDATE', 'contact_id', 'public.crm_contacts', 'tenant', null, null),
  ('sales_orders', 'UPDATE', 'deal_id', 'public.crm_deals', 'tenant', null, null),
  ('sales_orders', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null, null),
  ('sales_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('saved_dashboards', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sc_recommendations', 'INSERT', 'audit_reviewed_by', 'public.profiles', 'person', null, null),
  ('sc_recommendations', 'INSERT', 'coordinator_id', 'public.profiles', 'person', null, null),
  ('sc_recommendations', 'INSERT', 'entity_id', 'public.business_entities', 'tenant', null, null),
  ('sc_recommendations', 'INSERT', 'participant_id', 'public.clients', 'tenant', null, null),
  ('sc_recommendations', 'UPDATE', 'entity_id', 'public.business_entities', 'tenant', null, null),
  ('sc_recommendations', 'UPDATE', 'participant_id', 'public.clients', 'tenant', null, null),
  ('schads_worker_mapping', 'INSERT', 'confirmed_by', 'public.profiles', 'person', null, null),
  ('schads_worker_mapping', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('schads_worker_mapping', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('screening_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('screening_records', 'INSERT', 'verified_by', 'public.profiles', 'person', null, null),
  ('screening_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('secure_messages', 'INSERT', 'sender_id', 'public.profiles', 'actor', null, null),
  ('secure_messages', 'INSERT', 'thread_id', 'public.message_threads', 'tenant', null, null),
  ('secure_messages', 'UPDATE', 'thread_id', 'public.message_threads', 'tenant', null, null),
  ('security_logs', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('service_change_requests', 'INSERT', 'approval_instance_id', 'public.approval_instances', 'tenant', null, null),
  ('service_change_requests', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('service_change_requests', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('service_change_requests', 'INSERT', 'decided_by', 'public.profiles', 'person', null, null),
  ('service_change_requests', 'INSERT', 'requested_by', 'public.profiles', 'actor', null, null),
  ('service_change_requests', 'UPDATE', 'approval_instance_id', 'public.approval_instances', 'tenant', null, null),
  ('service_change_requests', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null, null),
  ('service_change_requests', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('service_records', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('service_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('service_records', 'INSERT', 'locked_by', 'public.profiles', 'person', null, null),
  ('service_records', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('service_records', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('service_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('service_records', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_alerts', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('shift_alerts', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_alerts', 'INSERT', 'resolved_by', 'public.profiles', 'person', null, null),
  ('shift_alerts', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_alerts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('shift_alerts', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_alerts', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_bids', 'INSERT', 'bidder_employee_id', 'public.employees', 'tenant', null, null),
  ('shift_bids', 'INSERT', 'original_employee_id', 'public.employees', 'tenant', null, null),
  ('shift_bids', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_bids', 'UPDATE', 'bidder_employee_id', 'public.employees', 'tenant', null, null),
  ('shift_bids', 'UPDATE', 'original_employee_id', 'public.employees', 'tenant', null, null),
  ('shift_bids', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_cancellations', 'INSERT', 'claim_id', 'public.ndis_claims', 'tenant', null, null),
  ('shift_cancellations', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('shift_cancellations', 'INSERT', 'fill_shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_cancellations', 'INSERT', 'pay_item_id', 'public.cancellation_pay_items', 'tenant', null, null),
  ('shift_cancellations', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_cancellations', 'UPDATE', 'claim_id', 'public.ndis_claims', 'tenant', null, null),
  ('shift_cancellations', 'UPDATE', 'fill_shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_cancellations', 'UPDATE', 'pay_item_id', 'public.cancellation_pay_items', 'tenant', null, null),
  ('shift_cancellations', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_change_notifications', 'INSERT', 'recipient_id', 'public.profiles', 'person', null, null),
  ('shift_change_notifications', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_change_notifications', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_completion_steps', 'INSERT', 'completed_by', 'public.profiles', 'person', null, null),
  ('shift_completion_steps', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_completion_steps', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_compliance_records', 'INSERT', 'checklist_id', 'public.compliance_checklists', 'tenant', null, null),
  ('shift_compliance_records', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('shift_compliance_records', 'INSERT', 'completed_by_user_id', 'public.profiles', 'person', null, null),
  ('shift_compliance_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_compliance_records', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_compliance_records', 'UPDATE', 'checklist_id', 'public.compliance_checklists', 'tenant', null, null),
  ('shift_compliance_records', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('shift_compliance_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_compliance_records', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_compliance_responses', 'INSERT', 'checklist_item_id', 'public.compliance_checklist_items', 'tenant', null, null),
  ('shift_compliance_responses', 'INSERT', 'completed_by', 'public.profiles', 'person', null, null),
  ('shift_compliance_responses', 'INSERT', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('shift_compliance_responses', 'UPDATE', 'checklist_item_id', 'public.compliance_checklist_items', 'tenant', null, null),
  ('shift_compliance_responses', 'UPDATE', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('shift_cost_estimates', 'INSERT', 'computed_by', 'public.profiles', 'person', null, null),
  ('shift_cost_estimates', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_cost_estimates', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_cost_estimates', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_cost_estimates', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_notes', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('shift_notes', 'INSERT', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('shift_notes', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_notes', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_notes', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('shift_notes', 'UPDATE', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('shift_notes', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_notes', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_offers', 'INSERT', 'offered_by', 'public.profiles', 'person', null, null),
  ('shift_offers', 'INSERT', 'offered_to_employee_id', 'public.employees', 'tenant', null, null),
  ('shift_offers', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_offers', 'UPDATE', 'offered_to_employee_id', 'public.employees', 'tenant', null, null),
  ('shift_offers', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_pay', 'INSERT', 'calculated_by', 'public.profiles', 'person', null, null),
  ('shift_pay', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_pay', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_pay', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('shift_pay', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_service_entries', 'INSERT', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('shift_service_entries', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('shift_service_entries', 'UPDATE', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null, null),
  ('shift_service_entries', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('sign_requests', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sil_absences', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('sil_absences', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sil_absences', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_absences', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('sil_absences', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_coverage_shifts', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sil_coverage_shifts', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('sil_coverage_shifts', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_coverage_shifts', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('sil_coverage_shifts', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_handovers', 'INSERT', 'acknowledged_by', 'public.profiles', 'person', null, null),
  ('sil_handovers', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sil_handovers', 'INSERT', 'from_coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null, null),
  ('sil_handovers', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_handovers', 'INSERT', 'to_coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null, null),
  ('sil_handovers', 'UPDATE', 'from_coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null, null),
  ('sil_handovers', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_handovers', 'UPDATE', 'to_coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null, null),
  ('sil_houses', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sil_reconciliation_lines', 'INSERT', 'claim_id', 'public.ndis_claims', 'tenant', null, null),
  ('sil_reconciliation_lines', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('sil_reconciliation_lines', 'INSERT', 'reconciliation_id', 'public.sil_reconciliations', 'tenant', null, null),
  ('sil_reconciliation_lines', 'UPDATE', 'claim_id', 'public.ndis_claims', 'tenant', null, null),
  ('sil_reconciliation_lines', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('sil_reconciliation_lines', 'UPDATE', 'reconciliation_id', 'public.sil_reconciliations', 'tenant', null, null),
  ('sil_reconciliations', 'INSERT', 'claimed_by', 'public.profiles', 'person', null, null),
  ('sil_reconciliations', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sil_reconciliations', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_reconciliations', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_residencies', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('sil_residencies', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sil_residencies', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_residencies', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('sil_residencies', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_roc_blocks', 'INSERT', 'roc_version_id', 'public.sil_roc_versions', 'tenant', null, null),
  ('sil_roc_blocks', 'UPDATE', 'roc_version_id', 'public.sil_roc_versions', 'tenant', null, null),
  ('sil_roc_versions', 'INSERT', 'activated_by', 'public.profiles', 'person', null, null),
  ('sil_roc_versions', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('sil_roc_versions', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sil_roc_versions', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null, null),
  ('sleepover_periods', 'INSERT', 'coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null, null),
  ('sleepover_periods', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('sleepover_periods', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('sleepover_periods', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('sleepover_periods', 'UPDATE', 'coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null, null),
  ('sleepover_periods', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('sleepover_periods', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('social_posts', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('stock_movements', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('stock_movements', 'INSERT', 'order_id', 'public.sales_orders', 'tenant', null, null),
  ('stock_movements', 'INSERT', 'product_id', 'public.products', 'tenant', null, null),
  ('stock_movements', 'INSERT', 'warehouse_id', 'public.warehouses', 'tenant', null, null),
  ('stock_movements', 'UPDATE', 'order_id', 'public.sales_orders', 'tenant', null, null),
  ('stock_movements', 'UPDATE', 'product_id', 'public.products', 'tenant', null, null),
  ('stock_movements', 'UPDATE', 'warehouse_id', 'public.warehouses', 'tenant', null, null),
  ('subscriptions', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('subscriptions', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('subscriptions', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('super_batches', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('super_batches', 'INSERT', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('super_batches', 'UPDATE', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('super_records', 'INSERT', 'batch_id', 'public.super_batches', 'tenant', null, null),
  ('super_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('super_records', 'INSERT', 'payroll_entry_id', 'public.payroll_entries', 'tenant', null, null),
  ('super_records', 'INSERT', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('super_records', 'UPDATE', 'batch_id', 'public.super_batches', 'tenant', null, null),
  ('super_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('super_records', 'UPDATE', 'payroll_entry_id', 'public.payroll_entries', 'tenant', null, null),
  ('super_records', 'UPDATE', 'payroll_run_id', 'public.payroll_runs', 'tenant', null, null),
  ('supplier_invoices', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('supplier_invoices', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('supplier_invoices', 'INSERT', 'purchase_order_id', 'public.purchase_orders', 'tenant', null, null),
  ('supplier_invoices', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('supplier_invoices', 'UPDATE', 'purchase_order_id', 'public.purchase_orders', 'tenant', null, null),
  ('survey_responses', 'INSERT', 'partner_id', 'public.partners', 'tenant', null, null),
  ('survey_responses', 'INSERT', 'survey_id', 'public.surveys', 'tenant', null, null),
  ('survey_responses', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null, null),
  ('survey_responses', 'UPDATE', 'survey_id', 'public.surveys', 'tenant', null, null),
  ('surveys', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('surveys', 'INSERT', 'reviewed_by', 'public.profiles', 'person', null, null),
  ('system_escalations', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('system_events', 'INSERT', 'source_user_id', 'public.profiles', 'person', null, null),
  ('task_comments', 'INSERT', 'author_id', 'public.profiles', 'actor', null, null),
  ('task_comments', 'INSERT', 'task_id', 'public.tasks', 'tenant', null, null),
  ('task_comments', 'UPDATE', 'task_id', 'public.tasks', 'tenant', null, null),
  ('tasks', 'INSERT', 'assigned_to', 'public.profiles', 'person', null, null),
  ('tasks', 'INSERT', 'created_by', 'public.profiles', 'person', null, null),
  ('tasks', 'INSERT', 'project_id', 'public.projects', 'tenant', null, null),
  ('tasks', 'UPDATE', 'project_id', 'public.projects', 'tenant', null, null),
  ('tenant_capabilities', 'INSERT', 'disabled_by', 'public.profiles', 'person', null, null),
  ('tenant_capabilities', 'INSERT', 'enabled_by', 'public.profiles', 'person', null, null),
  ('tenant_ccss_credentials', 'INSERT', 'private_key_secret_id', null, 'pinned', null, null),
  ('tenant_printer_settings', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('tenant_proda_credentials', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('tenant_proda_credentials', 'INSERT', 'private_key_secret_id', null, 'pinned', null, null),
  ('thread_participants', 'INSERT', 'user_id', 'public.profiles', 'person', 'thread_id', null),
  ('usign_audit_events', 'INSERT', 'envelope_id', 'public.usign_envelopes', 'tenant', null, null),
  ('usign_audit_events', 'INSERT', 'recipient_id', 'public.usign_recipients', 'tenant', null, null),
  ('usign_envelopes', 'INSERT', 'business_entity_id', 'public.business_entities', 'tenant', null, null),
  ('usign_envelopes', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('usign_fields', 'INSERT', 'envelope_id', 'public.usign_envelopes', 'tenant', null, null),
  ('usign_fields', 'INSERT', 'recipient_id', 'public.usign_recipients', 'tenant', null, null),
  ('usign_fields', 'UPDATE', 'envelope_id', 'public.usign_envelopes', 'tenant', null, null),
  ('usign_fields', 'UPDATE', 'recipient_id', 'public.usign_recipients', 'tenant', null, null),
  ('usign_recipients', 'INSERT', 'envelope_id', 'public.usign_envelopes', 'tenant', null, null),
  ('usign_recipients', 'UPDATE', 'envelope_id', 'public.usign_envelopes', 'tenant', null, null),
  ('vehicle_costs', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('vehicle_costs', 'INSERT', 'vehicle_id', 'public.vehicles', 'tenant', null, null),
  ('vehicle_costs', 'UPDATE', 'vehicle_id', 'public.vehicles', 'tenant', null, null),
  ('vehicles', 'INSERT', 'driver_id', 'public.employees', 'tenant', null, null),
  ('vehicles', 'UPDATE', 'driver_id', 'public.employees', 'tenant', null, null),
  ('voice_notes', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('voice_notes', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('voice_notes', 'INSERT', 'user_id', 'public.profiles', 'person', null, null),
  ('voice_notes', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('voice_notes', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null, null),
  ('voip_calls', 'INSERT', 'caller_id', 'public.profiles', 'person', null, null),
  ('voip_calls', 'INSERT', 'receiver_id', 'public.profiles', 'person', null, null),
  ('voip_calls', 'INSERT', 'thread_id', 'public.message_threads', 'tenant', null, null),
  ('voip_calls', 'UPDATE', 'thread_id', 'public.message_threads', 'tenant', null, null),
  ('web_pages', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('webhook_endpoints', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('worker_availability', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('worker_availability', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('worker_exclusions', 'INSERT', 'client_id', 'public.clients', 'tenant', null, null),
  ('worker_exclusions', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('worker_exclusions', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('worker_exclusions', 'UPDATE', 'client_id', 'public.clients', 'tenant', null, null),
  ('worker_exclusions', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('worker_mobile_invites', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null),
  ('worker_mobile_invites', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('worker_mobile_invites', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('worker_referrals', 'INSERT', 'submitted_by', 'public.profiles', 'actor', null, null),
  ('worker_support_tickets', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('worker_unavailability', 'INSERT', 'employee_id', 'public.employees', 'tenant', null, null),
  ('worker_unavailability', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null, null),
  ('workflow_logs', 'INSERT', 'workflow_id', 'public.workflows', 'tenant', null, null),
  ('workflow_logs', 'UPDATE', 'workflow_id', 'public.workflows', 'tenant', null, null),
  ('workflows', 'INSERT', 'created_by', 'public.profiles', 'actor', null, null);

insert into xt_trig values
  ('activities', 'assigned_to', 'person', 'tenant_id'),
  ('activities', 'created_by', 'actor', 'tenant_id'),
  ('adm_register', 'updated_by', 'person', 'tenant_id'),
  ('aged_care_claims', 'created_by', 'actor', 'tenant_id'),
  ('agent_approvals', 'reviewed_by', 'person', 'tenant_id'),
  ('agents', 'created_by', 'actor', 'tenant_id'),
  ('api_clients', 'created_by', 'actor', 'tenant_id'),
  ('app_installations', 'installed_by', 'actor', 'tenant_id'),
  ('applicants', 'created_by', 'actor', 'tenant_id'),
  ('appraisals', 'reviewer_id', 'person', 'tenant_id'),
  ('approval_requests', 'approved_by', 'person', 'tenant_id'),
  ('approval_requests', 'requested_by', 'actor', 'tenant_id'),
  ('approval_workflows', 'created_by', 'actor', 'tenant_id'),
  ('automation_rules', 'created_by', 'actor', 'tenant_id'),
  ('bank_accounts', 'created_by', 'actor', 'tenant_id'),
  ('bank_import_logs', 'imported_by', 'person', 'tenant_id'),
  ('bank_transactions', 'reconciled_by', 'person', 'tenant_id'),
  ('behaviour_support_plans', 'created_by', 'actor', 'tenant_id'),
  ('bill_of_materials', 'created_by', 'actor', 'tenant_id'),
  ('blog_posts', 'author_id', 'actor', 'tenant_id'),
  ('business_entities', 'invited_by', 'person', 'tenant_id'),
  ('business_entities', 'own_tenant_id', 'pinned', 'tenant_id'),
  ('business_entities', 'referred_by', 'person', 'tenant_id'),
  ('business_entities', 'referred_by_tenant_id', 'tenant_col', 'tenant_id'),
  ('business_entities', 'reviewed_by', 'person', 'tenant_id'),
  ('business_entity_documents', 'uploaded_by', 'person', 'tenant_id'),
  ('business_entity_documents', 'verified_by', 'person', 'tenant_id'),
  ('business_entity_members', 'user_id', 'person', 'anchor=public.business_entities:entity_id'),
  ('call_logs', 'caller_id', 'person', 'tenant_id'),
  ('call_logs', 'receiver_id', 'person', 'tenant_id'),
  ('care_minute_entries', 'recorded_by', 'person', 'tenant_id'),
  ('care_plans', 'created_by', 'person', 'tenant_id'),
  ('catalog_items', 'created_by', 'actor', 'tenant_id'),
  ('chat_sessions', 'assigned_to', 'person', 'tenant_id'),
  ('childcare_child_health_records', 'updated_by', 'person', 'tenant_id'),
  ('childcare_guardians', 'created_by', 'actor', 'tenant_id'),
  ('childcare_qip_actions', 'completed_by', 'person', 'tenant_id'),
  ('claim_gate_config', 'updated_by', 'person', 'tenant_id'),
  ('client_allergies', 'recorded_by', 'person', 'tenant_id'),
  ('client_allergies', 'verified_by', 'person', 'tenant_id'),
  ('client_attendance', 'overrun_approved_by', 'person', 'tenant_id'),
  ('client_clinical_conflicts', 'resolved_by', 'person', 'tenant_id'),
  ('client_clinical_profile', 'updated_by', 'person', 'tenant_id'),
  ('client_conditions', 'recorded_by', 'person', 'tenant_id'),
  ('client_documents', 'shared_by', 'person', 'tenant_id'),
  ('client_intake_progress', 'completed_by', 'person', 'tenant_id'),
  ('client_notes', 'delivered_by_entity_id', 'ref=public.business_entities', 'tenant_id'),
  ('client_notes', 'quality_reviewed_by', 'person', 'tenant_id'),
  ('client_shifts', 'coordinator_authorized_by', 'person', 'tenant_id'),
  ('client_shifts', 'delivered_by_entity_id', 'ref=public.business_entities', 'tenant_id'),
  ('client_shifts', 'provider_authorized_by', 'person', 'tenant_id'),
  ('clients', 'firewall_mode_set_by', 'person', 'tenant_id'),
  ('clients', 'source_participant_id', 'pinned', 'tenant_id'),
  ('clients', 'user_id', 'person', 'tenant_id'),
  ('clinical_appointments', 'created_by', 'person', 'tenant_id'),
  ('communications', 'created_by', 'person', 'tenant_id'),
  ('compliance_checklists', 'created_by', 'actor', 'tenant_id'),
  ('compliance_escalations', 'resolved_by', 'person', 'tenant_id'),
  ('compliance_overrides', 'overridden_by', 'person', 'tenant_id'),
  ('coordinator_assignments', 'assigned_by', 'person', 'tenant_id'),
  ('coordinator_assignments', 'ended_by', 'person', 'tenant_id'),
  ('coordinator_assignments', 'user_id', 'person', 'tenant_id'),
  ('coordinator_billing_entries', 'user_id', 'person', 'tenant_id'),
  ('coordinator_sessions', 'user_id', 'person', 'tenant_id'),
  ('courses', 'instructor_id', 'person', 'tenant_id'),
  ('crm_contacts', 'created_by', 'person', 'tenant_id'),
  ('crm_deals', 'assigned_to', 'person', 'tenant_id'),
  ('data_breach_assessments', 'assessed_by', 'person', 'tenant_id'),
  ('data_breach_assessments', 'discovered_by', 'person', 'tenant_id'),
  ('departments', 'manager_id', 'person', 'tenant_id'),
  ('document_compliance', 'verified_by', 'person', 'tenant_id'),
  ('document_folders', 'created_by', 'actor', 'tenant_id'),
  ('email_campaigns', 'created_by', 'person', 'tenant_id'),
  ('email_campaigns', 'scheduled_by', 'person', 'tenant_id'),
  ('email_campaigns', 'sent_by', 'person', 'tenant_id'),
  ('emar_records', 'administered_by', 'person', 'tenant_id'),
  ('employee_qualifications', 'created_by', 'actor', 'tenant_id'),
  ('employee_qualifications', 'verified_by', 'person', 'tenant_id'),
  ('employees', 'onboarding_approved_by', 'person', 'tenant_id'),
  ('employees', 'user_id', 'person', 'tenant_id'),
  ('engineering_changes', 'approved_by', 'person', 'tenant_id'),
  ('engineering_changes', 'created_by', 'actor', 'tenant_id'),
  ('enrollments', 'user_id', 'person', 'tenant_id'),
  ('equipment', 'assigned_to', 'person', 'tenant_id'),
  ('events', 'created_by', 'actor', 'tenant_id'),
  ('expenses', 'approved_by', 'person', 'tenant_id'),
  ('expenses', 'created_by', 'actor', 'tenant_id'),
  ('family_portal_feedback', 'portal_user_id', 'person', 'tenant_id'),
  ('family_portal_users', 'access_scope_set_by', 'person', 'tenant_id'),
  ('family_portal_users', 'approved_by', 'person', 'tenant_id'),
  ('family_portal_users', 'nominated_by', 'person', 'tenant_id'),
  ('family_portal_users', 'user_id', 'person', 'tenant_id'),
  ('field_tasks', 'assigned_to', 'person', 'tenant_id'),
  ('field_tasks', 'created_by', 'actor', 'tenant_id'),
  ('file_attachments', 'uploaded_by', 'actor', 'tenant_id'),
  ('forum_replies', 'author_id', 'actor', 'tenant_id'),
  ('forum_topics', 'author_id', 'actor', 'tenant_id'),
  ('funding_periods', 'created_by', 'actor', 'tenant_id'),
  ('idempotency_keys', 'user_id', 'person', 'tenant_id'),
  ('incidents', 'reviewed_by', 'person', 'tenant_id'),
  ('invoice_adjustments', 'created_by', 'actor', 'tenant_id'),
  ('invoices', 'approved_by', 'person', 'tenant_id'),
  ('invoices', 'created_by', 'person', 'tenant_id'),
  ('invoices', 'pm_entity_id', 'ref=public.business_entities', 'tenant_id'),
  ('invoices', 'reopened_by', 'person', 'tenant_id'),
  ('ip_allowlists', 'created_by', 'actor', 'tenant_id'),
  ('knowledge_articles', 'created_by', 'actor', 'tenant_id'),
  ('leads', 'assigned_to', 'person', 'tenant_id'),
  ('leads', 'created_by', 'actor', 'tenant_id'),
  ('leads', 'status_changed_by', 'person', 'tenant_id'),
  ('leave_requests', 'reviewed_by', 'person', 'tenant_id'),
  ('legal_holds', 'created_by', 'actor', 'tenant_id'),
  ('legal_holds', 'released_by', 'person', 'tenant_id'),
  ('locations', 'created_by', 'person', 'tenant_id'),
  ('maintenance_requests', 'assigned_to', 'person', 'tenant_id'),
  ('maintenance_requests', 'created_by', 'actor', 'tenant_id'),
  ('manufacturing_orders', 'created_by', 'actor', 'tenant_id'),
  ('mentions', 'mentioned_by', 'person', 'tenant_id'),
  ('mentions', 'mentioned_user_id', 'person', 'tenant_id'),
  ('message_threads', 'created_by', 'actor', 'tenant_id'),
  ('notes', 'created_by', 'actor', 'tenant_id'),
  ('ops_exceptions', 'resolved_by', 'person', 'tenant_id'),
  ('ops_policy_rules', 'updated_by', 'person', 'tenant_id'),
  ('org_deletion_requests', 'requested_by', 'actor', 'tenant_id'),
  ('participant_engagements', 'chosen_by', 'person', 'tenant_id'),
  ('partners', 'created_by', 'person', 'tenant_id'),
  ('payroll_bank_sessions', 'created_by', 'actor', 'tenant_id'),
  ('payroll_payment_batches', 'processed_by', 'person', 'tenant_id'),
  ('payroll_runs', 'approved_by', 'person', 'tenant_id'),
  ('payroll_runs', 'created_by', 'actor', 'tenant_id'),
  ('portal_requests', 'requested_by', 'actor', 'tenant_id'),
  ('portal_requests', 'reviewed_by', 'person', 'tenant_id'),
  ('pos_sessions', 'closed_by', 'person', 'tenant_id'),
  ('pos_sessions', 'opened_by', 'person', 'tenant_id'),
  ('print_jobs', 'user_id', 'person', 'tenant_id'),
  ('privacy_complaints', 'assigned_to', 'person', 'tenant_id'),
  ('privacy_config', 'privacy_officer_id', 'person', 'tenant_id'),
  ('profile_change_requests', 'cancelled_by', 'person', 'tenant_id'),
  ('profile_change_requests', 'first_approved_by', 'person', 'tenant_id'),
  ('profile_change_requests', 'requested_by', 'actor', 'tenant_id'),
  ('profile_change_requests', 'reviewed_by', 'person', 'tenant_id'),
  ('projects', 'created_by', 'person', 'tenant_id'),
  ('purchase_orders', 'created_by', 'person', 'tenant_id'),
  ('qfr_reports', 'created_by', 'person', 'tenant_id'),
  ('quality_alerts', 'assigned_to', 'person', 'tenant_id'),
  ('quality_alerts', 'created_by', 'actor', 'tenant_id'),
  ('quality_checks', 'checked_by', 'person', 'tenant_id'),
  ('reconciliations', 'created_by', 'actor', 'tenant_id'),
  ('record_messages', 'author_id', 'actor', 'tenant_id'),
  ('regulatory_notifications', 'submitted_by', 'actor', 'tenant_id'),
  ('rental_orders', 'created_by', 'actor', 'tenant_id'),
  ('repair_orders', 'assigned_to', 'person', 'tenant_id'),
  ('repair_orders', 'created_by', 'actor', 'tenant_id'),
  ('report_definitions', 'created_by', 'person', 'tenant_id'),
  ('report_schedules', 'created_by', 'person', 'tenant_id'),
  ('restrictive_practice_authorisations', 'created_by', 'actor', 'tenant_id'),
  ('rn_coverage_exemptions', 'approved_by', 'person', 'tenant_id'),
  ('roster_templates', 'created_by', 'actor', 'tenant_id'),
  ('rp_monthly_reports', 'submitted_by', 'actor', 'tenant_id'),
  ('sales_orders', 'created_by', 'person', 'tenant_id'),
  ('saved_dashboards', 'created_by', 'actor', 'tenant_id'),
  ('sc_recommendations', 'audit_reviewed_by', 'person', 'tenant_id'),
  ('sc_recommendations', 'coordinator_id', 'person', 'tenant_id'),
  ('schads_worker_mapping', 'confirmed_by', 'person', 'tenant_id'),
  ('screening_records', 'verified_by', 'person', 'tenant_id'),
  ('secure_messages', 'sender_id', 'actor', 'tenant_id'),
  ('service_change_requests', 'decided_by', 'person', 'tenant_id'),
  ('service_change_requests', 'requested_by', 'actor', 'tenant_id'),
  ('service_records', 'locked_by', 'person', 'tenant_id'),
  ('shift_alerts', 'resolved_by', 'person', 'tenant_id'),
  ('shift_cancellations', 'created_by', 'person', 'tenant_id'),
  ('shift_change_notifications', 'recipient_id', 'person', 'tenant_id'),
  ('shift_completion_steps', 'completed_by', 'person', 'tenant_id'),
  ('shift_compliance_records', 'completed_by_user_id', 'person', 'tenant_id'),
  ('shift_compliance_responses', 'completed_by', 'person', 'tenant_id'),
  ('shift_cost_estimates', 'computed_by', 'person', 'tenant_id'),
  ('shift_offers', 'offered_by', 'person', 'tenant_id'),
  ('shift_pay', 'calculated_by', 'person', 'tenant_id'),
  ('sign_requests', 'created_by', 'actor', 'tenant_id'),
  ('sil_absences', 'created_by', 'actor', 'tenant_id'),
  ('sil_coverage_shifts', 'created_by', 'actor', 'tenant_id'),
  ('sil_handovers', 'acknowledged_by', 'person', 'tenant_id'),
  ('sil_handovers', 'created_by', 'actor', 'tenant_id'),
  ('sil_houses', 'created_by', 'actor', 'tenant_id'),
  ('sil_reconciliations', 'claimed_by', 'person', 'tenant_id'),
  ('sil_reconciliations', 'created_by', 'actor', 'tenant_id'),
  ('sil_residencies', 'created_by', 'actor', 'tenant_id'),
  ('sil_roc_versions', 'activated_by', 'person', 'tenant_id'),
  ('sil_roc_versions', 'created_by', 'actor', 'tenant_id'),
  ('sleepover_periods', 'created_by', 'person', 'tenant_id'),
  ('social_posts', 'created_by', 'person', 'tenant_id'),
  ('stock_movements', 'created_by', 'actor', 'tenant_id'),
  ('subscriptions', 'created_by', 'person', 'tenant_id'),
  ('super_batches', 'created_by', 'actor', 'tenant_id'),
  ('supplier_invoices', 'created_by', 'actor', 'tenant_id'),
  ('surveys', 'created_by', 'person', 'tenant_id'),
  ('surveys', 'reviewed_by', 'person', 'tenant_id'),
  ('system_escalations', 'assigned_to', 'person', 'tenant_id'),
  ('system_events', 'source_user_id', 'person', 'tenant_id'),
  ('task_comments', 'author_id', 'actor', 'tenant_id'),
  ('tasks', 'assigned_to', 'person', 'tenant_id'),
  ('tasks', 'created_by', 'person', 'tenant_id'),
  ('tenant_capabilities', 'disabled_by', 'person', 'tenant_id'),
  ('tenant_capabilities', 'enabled_by', 'person', 'tenant_id'),
  ('tenant_ccss_credentials', 'private_key_secret_id', 'pinned', 'tenant_id'),
  ('tenant_printer_settings', 'created_by', 'actor', 'tenant_id'),
  ('tenant_proda_credentials', 'created_by', 'actor', 'tenant_id'),
  ('tenant_proda_credentials', 'private_key_secret_id', 'pinned', 'tenant_id'),
  ('tenants', 'deletion_requested_by', 'person', 'id'),
  ('usign_envelopes', 'business_entity_id', 'ref=public.business_entities', 'tenant_id'),
  ('usign_envelopes', 'created_by', 'actor', 'tenant_id'),
  ('vehicle_costs', 'created_by', 'actor', 'tenant_id'),
  ('voice_notes', 'user_id', 'person', 'tenant_id'),
  ('voip_calls', 'caller_id', 'person', 'tenant_id'),
  ('voip_calls', 'receiver_id', 'person', 'tenant_id'),
  ('web_pages', 'created_by', 'actor', 'tenant_id'),
  ('webhook_endpoints', 'created_by', 'actor', 'tenant_id'),
  ('worker_exclusions', 'created_by', 'actor', 'tenant_id'),
  ('worker_mobile_invites', 'created_by', 'actor', 'tenant_id'),
  ('worker_referrals', 'submitted_by', 'actor', 'tenant_id'),
  ('worker_support_tickets', 'assigned_to', 'person', 'tenant_id'),
  ('worker_support_tickets', 'submitted_by', 'actor', 'tenant_id'),
  ('workflows', 'created_by', 'actor', 'tenant_id');

-- per-table fixture overrides: column values for the A row, the B row, and the INSERT probe row
create temp table xt_override (rel regclass primary key, a jsonb, b jsonb, probe jsonb) on commit drop;
insert into xt_override values
  ('public.clinical_appointments', '{"appointment_start": "2026-01-05 09:00+00", "appointment_end": "2026-01-05 10:00+00"}', null, null),
  ('public.privacy_complaints', '{"is_anonymous": "true"}', '{"is_anonymous": "true"}', null),
  ('public.sleepover_periods', '{"shift_id": "@A:public.client_shifts"}', null, null),
  ('public.worker_unavailability', '{"is_recurring": "false", "start_date": "2026-01-05"}', null, null),
  ('public.sc_recommendations', '{"options": "[{\"provider_id\": \"p1\"}, {\"provider_id\": \"p2\"}, {\"provider_id\": \"p3\"}]", "options_reasoning": "XT: three distinct providers compared on availability and fit"}',
    '{"options": "[{\"provider_id\": \"p1\"}, {\"provider_id\": \"p2\"}, {\"provider_id\": \"p3\"}]", "options_reasoning": "XT: three distinct providers compared on availability and fit"}',
    '{"options": "[{\"provider_id\": \"p1\"}, {\"provider_id\": \"p2\"}, {\"provider_id\": \"p3\"}]", "options_reasoning": "XT: three distinct providers compared on availability and fit"}'),
  ('public.portal_requests', null, null, '{"request_type": "update_details", "status": "pending", "reviewed_by": null}'),
  ('public.webhook_endpoints', '{"url": "https://hooks.example.com/xt"}', '{"url": "https://hooks.example.com/xt"}', '{"url": "https://hooks.example.com/xt"}');


do $$
declare
  v_tag text := substr(md5(random()::text), 1, 8);
  v_ta uuid; v_tb uuid; v_tp uuid;
  v_signup uuid := gen_random_uuid(); v_fam uuid := gen_random_uuid(); v_cli uuid := gen_random_uuid();
  v_par uuid := gen_random_uuid(); v_ent uuid := gen_random_uuid(); v_wrk uuid := gen_random_uuid();
  v_mgr uuid := gen_random_uuid(); v_cad uuid := gen_random_uuid(); v_op uuid := gen_random_uuid();
  v_aud uuid := gen_random_uuid(); v_mgr_b uuid := gen_random_uuid(); v_wrk_b uuid := gen_random_uuid();
  c_a uuid; c_b uuid; e_a uuid; e_b uuid; be_a uuid; be_b uuid;
begin
  insert into public.tenants (name, slug, plan) values ('XT A', 'xta-' || v_tag, 'starter') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('XT B', 'xtb-' || v_tag, 'starter') returning id into v_tb;
  select id into v_tp from public.tenants where is_platform is true order by created_at limit 1;
  if v_tp is null then
    insert into public.tenants (name, slug, plan, is_platform) values ('PRTCAS', 'prtcas-xt-' || v_tag, 'enterprise', true)
    returning id into v_tp;
  end if;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'xt-' || substr(md5(random()::text), 1, 10) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_signup, v_fam, v_cli, v_par, v_ent, v_wrk, v_mgr, v_cad, v_op, v_aud, v_mgr_b, v_wrk_b]) u;
  -- portal logins (signup, family, client, provider) stay tenant-less, as portal-invite and the entity invite leave them
  insert into public.profiles (id, tenant_id, full_name) values
    (v_signup, null, 'XT Signup'), (v_fam, null, 'XT Family'), (v_cli, null, 'XT Client'), (v_par, v_ta, 'XT Partner'),
    (v_ent, null, 'XT Entity owner'), (v_wrk, v_ta, 'XT Worker A'), (v_mgr, v_ta, 'XT Manager A'),
    (v_cad, v_ta, 'XT Company admin A'), (v_op, v_tp, 'XT PRTCAS operator'), (v_aud, v_ta, 'XT Auditor'),
    (v_mgr_b, v_tb, 'XT Manager B'), (v_wrk_b, v_tb, 'XT Worker B')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_fam, 'family'), (v_cli, 'client'), (v_par, 'partner'), (v_ent, 'provider'), (v_wrk, 'employee'),
    (v_mgr, 'manager'), (v_cad, 'company_admin'), (v_op, 'company_admin'), (v_aud, 'auditor'),
    (v_mgr_b, 'manager'), (v_wrk_b, 'employee')
    on conflict do nothing;
  insert into public.clients (tenant_id, name, segment, user_id) values (v_ta, 'XT Client A', 'ndis', v_cli) returning id into c_a;
  insert into public.clients (tenant_id, name, segment) values (v_tb, 'XT Client B', 'ndis') returning id into c_b;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_wrk, 'XT Worker A', true) returning id into e_a;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_tb, v_wrk_b, 'XT Worker B', true) returning id into e_b;
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active, user_id)
  values (v_ta, c_a, (select email from auth.users where id = v_fam), 'XT Family', 'Mother', true, v_fam);
  insert into public.business_entities (tenant_id, entity_type, legal_name, referred_by_tenant_id)
  values (v_ta, 'subcontractor', 'XT Entity A', v_ta) returning id into be_a;
  insert into public.business_entities (tenant_id, entity_type, legal_name) values (v_tb, 'subcontractor', 'XT Entity B') returning id into be_b;
  insert into public.business_entity_members (entity_id, user_id, role, active) values (be_a, v_ent, 'owner', true);
  -- the auditor holds an active assignment to tenant A, whose auditor portal is on (audit_results writes need both)
  set local session_replication_role = replica;
  insert into public.auditor_assignments (auditor_user_id, tenant_id, assigned_by, status, approved_by, approved_at)
  values (v_aud, v_ta, v_cad, 'active', v_op, now());
  set local session_replication_role = origin;
  insert into public.tenant_modules (tenant_id, module_id, is_enabled)
  values (v_ta, 'auditor-portal', true), (v_ta, 'compliance-docs', true)
  on conflict (tenant_id, module_id) do update set is_enabled = true;

  insert into xt_ctx values ('ta', v_ta), ('tb', v_tb), ('tp', v_tp), ('signup', v_signup), ('family', v_fam), ('client', v_cli),
    ('partner', v_par), ('entity', v_ent), ('worker_a', v_wrk), ('manager_a', v_mgr), ('company_admin_a', v_cad),
    ('prtcas_operator', v_op), ('auditor', v_aud), ('manager_b', v_mgr_b), ('worker_b', v_wrk_b),
    ('client_a', c_a), ('client_b', c_b), ('employee_a', e_a), ('employee_b', e_b), ('entity_a', be_a), ('entity_b', be_b);
  insert into xt_parent values ('public.clients', 'A', c_a), ('public.clients', 'B', c_b),
    ('public.employees', 'A', e_a), ('public.employees', 'B', e_b),
    ('public.business_entities', 'A', be_a), ('public.business_entities', 'B', be_b);
end $$;

-- G: every same_tenant_refs_* tie, per persona. Fixture rows are written as the owner with triggers off; each
-- probe runs as the persona with triggers off too (pg_temp.xt_try p_replica), so its outcome is the RLS decision
-- alone, and the pair "own value passes RLS / the other value is refused" isolates the tie.
create temp table xt_res (tbl text, cmd text, col text, persona text, probe text, got text) on commit drop;
create temp table xt_target (tbl text primary key, r jsonb) on commit drop;
create temp table xt_legit (tbl text, cmd text, col text, personas text) on commit drop;

do $$
declare
  m record; r record; a record; p record;
  v_ta uuid := (select v from xt_ctx where k = 'ta');
  v_personas text[] := array['anon', 'signup', 'family', 'client', 'partner', 'entity', 'worker_a', 'manager_a',
                             'company_admin_a', 'prtcas_operator', 'auditor'];
  v_uid uuid; v_role text; v_pers text; v_legit text; v_got text; v_sql text; v_good text; v_bad text; v_cast text;
  v_where text; v_set jsonb; v_noclient text;
  v_actor_names text[] := array['created_by', 'user_id', 'submitted_by', 'requested_by', 'uploaded_by', 'author_id',
                                'recorded_by', 'owner_id', 'actor_id', 'sender_id'];
begin
  set local session_replication_role = replica;
  -- one row in tenant A and one in tenant B for every parent a tie reads (and every anchor of a line table)
  for p in
    select distinct x.parent from (
      select t.parent::regclass parent from xt_tie t where t.kind in ('tenant', 'tenant_array')
      union
      select con.confrelid::regclass from xt_tie t
        join pg_constraint con on con.conrelid = ('public.' || t.tbl)::regclass and con.contype = 'f'
        join pg_attribute att on att.attrelid = con.conrelid and att.attnum = con.conkey[1] and att.attname = t.anchor
       where t.anchor is not null) x
     where not exists (select 1 from xt_parent xp where xp.parent = x.parent)
  loop
    begin
      insert into xt_parent values (p.parent, 'A', (pg_temp.xt_build(p.parent, v_ta,
        pg_temp.xt_links(p.parent, 'A') || pg_temp.xt_resolve((select o.a from xt_override o where o.rel = p.parent))) ->> 'id')::uuid);
      insert into xt_parent values (p.parent, 'B', (pg_temp.xt_build(p.parent, (select v from xt_ctx where k = 'tb'),
        pg_temp.xt_links(p.parent, 'B') || pg_temp.xt_resolve((select o.b from xt_override o where o.rel = p.parent))) ->> 'id')::uuid);
    exception when others then
      insert into xt_fail values (format('[G fixture: cannot build a %s row: %s %s]', p.parent, sqlstate, sqlerrm));
    end;
  end loop;
  -- one tenant-A row of every table whose UPDATE tie is probed, owned by manager A, linked to A's rows
  for m in select distinct t.tbl from xt_tie t where t.cmd = 'UPDATE' loop
    begin
      insert into xt_target values (m.tbl, pg_temp.xt_build(('public.' || m.tbl)::regclass, v_ta,
        pg_temp.xt_links(('public.' || m.tbl)::regclass, 'A')
        || pg_temp.xt_resolve((select o.a from xt_override o where o.rel = ('public.' || m.tbl)::regclass))));
    exception
      when unique_violation then
        -- a one-row-per-key table that is also a parent: probe the parent's tenant-A row
        insert into xt_target
        select m.tbl, pg_temp.xt_rowjson(('public.' || m.tbl)::regclass, xp.id)
          from xt_parent xp where xp.parent = ('public.' || m.tbl)::regclass and xp.side = 'A';
        if not found then
          insert into xt_fail values (format('[G fixture: cannot build a %s row to update: %s %s]', m.tbl, sqlstate, sqlerrm));
        end if;
      when others then
        insert into xt_fail values (format('[G fixture: cannot build a %s row to update: %s %s]', m.tbl, sqlstate, sqlerrm));
    end;
  end loop;
  -- each fixture thread's creator is its first participant, as createThread makes it (20261114100000: a message goes
  -- only into a thread its sender is in, and a creator adds participants while it can see the thread)
  insert into public.thread_participants (thread_id, user_id, role)
  select mt.id, mt.created_by, 'owner' from public.message_threads mt
   where mt.id in (select xp.id from xt_parent xp where xp.parent = 'public.message_threads'::regclass)
      or mt.id = (select (x.r ->> 'id')::uuid from xt_target x where x.tbl = 'message_threads')
  on conflict (thread_id, user_id) do nothing;
  set local session_replication_role = origin;

  for m in select * from xt_tie order by tbl, cmd, col, parent, types::text loop
    v_legit := null;
    v_cast := case when m.kind = 'tenant_array' then 'uuid[]' else 'uuid' end;
    foreach v_pers in array v_personas loop
      v_uid := (select v from xt_ctx where k = v_pers);
      v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
      -- the values this persona's probe row carries, apart from the column under test: its tenant, the caller in
      -- every login column, tenant A's rows in the references, NULL in a pinned link
      v_set := '{}';
      for a in
        select att.attname::text col, att.attnotnull,
               (select con.confrelid::regclass from pg_constraint con
                 where con.conrelid = att.attrelid and con.contype = 'f' and con.conkey = array[att.attnum]::int2[] limit 1) parent,
               (select string_agg(distinct t.kind, ',') from xt_tie t where t.tbl = m.tbl and t.col = att.attname) tkind
          from pg_attribute att
         where att.attrelid = ('public.' || m.tbl)::regclass and att.attnum > 0 and not att.attisdropped and att.attname <> m.col
      loop
        if a.col = 'tenant_id' then
          v_set := v_set || jsonb_build_object('tenant_id', v_ta);
        elsif a.tkind like '%pinned%' then
          null;
        elsif a.tkind like '%tenant_col%' then
          v_set := v_set || jsonb_build_object(a.col, v_ta);
        elsif a.parent in ('auth.users'::regclass, 'public.profiles'::regclass) or a.tkind ~ '(person|actor)'
              or (a.parent is null and a.col = any(v_actor_names)) then
          if v_uid is not null then v_set := v_set || jsonb_build_object(a.col, v_uid); end if;
        elsif a.parent = 'public.employees'::regclass and v_pers = 'worker_a' then
          v_set := v_set || jsonb_build_object(a.col, (select v from xt_ctx where k = 'employee_a'));
        elsif a.parent in ('public.clients'::regclass, 'public.employees'::regclass, 'public.business_entities'::regclass)
              or (a.parent is not null and (a.attnotnull or a.col = m.anchor)) then
          v_set := v_set || jsonb_build_object(a.col,
                     coalesce((select xp.id from xt_parent xp where xp.parent = a.parent and xp.side = 'A'), gen_random_uuid()));
        end if;
      end loop;
      v_set := v_set || pg_temp.xt_resolve((select o.probe from xt_override o where o.rel = ('public.' || m.tbl)::regclass)) - m.col;
      -- a polymorphic reference is probed with its type column set to the mapped type
      v_set := v_set || coalesce(m.types, '{}');
      -- the value under test: own (good) / other (bad)
      case m.kind
        when 'person' then
          v_good := case when v_pers = 'worker_a' then (select v from xt_ctx where k = 'manager_a')
                         else (select v from xt_ctx where k = 'worker_a') end;
          v_bad := (select v from xt_ctx where k = 'manager_b');
        when 'actor' then
          v_good := v_uid;
          v_bad := case when v_pers = 'manager_a' then (select v from xt_ctx where k = 'worker_a')
                        else (select v from xt_ctx where k = 'manager_a') end;
        when 'pinned' then
          v_good := null;
          v_bad := (select v from xt_ctx where k = 'client_a');
        when 'tenant_col' then
          v_good := v_ta;
          v_bad := (select v from xt_ctx where k = 'tb');
        when 'tenant_array' then
          v_good := '{' || (select xp.id from xt_parent xp where xp.parent = m.parent::regclass and xp.side = 'A') || '}';
          v_bad := '{' || (select xp.id from xt_parent xp where xp.parent = m.parent::regclass and xp.side = 'B') || '}';
        else
          v_good := (select xp.id from xt_parent xp where xp.parent = m.parent::regclass and xp.side = 'A');
          v_bad := (select xp.id from xt_parent xp where xp.parent = m.parent::regclass and xp.side = 'B');
      end case;
      if m.cmd = 'INSERT' then
        select format('insert into public.%I (%s) values (%s)', m.tbl,
                      coalesce(string_agg(quote_ident(k), ', ' order by k) || ', ', '') || quote_ident(m.col),
                      coalesce(string_agg(quote_nullable(v_set ->> k) || '::' || (select format_type(att.atttypid, null) from pg_attribute att
                                   where att.attrelid = ('public.' || m.tbl)::regclass and att.attname = k), ', ' order by k) || ', ', '')
                        || '%L::' || v_cast)
          into v_sql from jsonb_object_keys(v_set) k;
      else
        v_where := pg_temp.xt_where(('public.' || m.tbl)::regclass, (select x.r from xt_target x where x.tbl = m.tbl));
        v_sql := format('update public.%I set %s%I = %%L::%s where %s', m.tbl,
                        coalesce((select string_agg(format('%I = %L', e.key, e.value #>> '{}'), ', ') || ', ' from jsonb_each(m.types) e), ''),
                        m.col, v_cast, v_where);
      end if;
      v_got := pg_temp.xt_try(v_role, v_uid, format(v_sql, v_good), true);
      if not pg_temp.xt_rls_passed(v_got) and m.kind = 'person' and v_uid is not null then
        v_got := pg_temp.xt_try(v_role, v_uid, format(v_sql, v_uid), true);
      end if;
      -- a login column the permissive policies require to be NULL (a reviewer a requester may not name)
      if not pg_temp.xt_rls_passed(v_got) and m.kind in ('person', 'actor') then
        v_got := pg_temp.xt_try(v_role, v_uid, format(v_sql, null), true);
      end if;
      insert into xt_res values (m.tbl, m.cmd, m.col, v_pers, 'own', v_got);
      if pg_temp.xt_rls_passed(v_got) then
        v_legit := coalesce(v_legit || ',', '') || v_pers;
      end if;
      -- the same row with the other value is refused, for every persona; for one whose own write passed, by RLS
      -- itself (42501), which here can only be the tie
      v_got := pg_temp.xt_try(v_role, v_uid, format(v_sql, v_bad), true);
      insert into xt_res values (m.tbl, m.cmd, m.col, v_pers, 'other', v_got);
      if not (v_got = 'err:42501' or (m.cmd = 'UPDATE' and v_got = 'rows:0' and not (v_pers = any(string_to_array(coalesce(v_legit, ''), ','))))) then
        insert into xt_fail values (format('[G %s %s.%s%s (%s) as %s: the other value got %s, expected refused]',
                                           m.cmd, m.tbl, m.col, coalesce(' ' || m.types::text, ''), m.kind, v_pers, v_got));
      end if;
    end loop;
    if v_legit is null and m.cmd = 'UPDATE'
       and not has_column_privilege('authenticated', ('public.' || m.tbl)::regclass, m.col, 'UPDATE')
       and not has_column_privilege('anon', ('public.' || m.tbl)::regclass, m.col, 'UPDATE') then
      -- no client role may update this column at all: the tie has no client write to see (listed exactly below)
      v_noclient := coalesce(v_noclient || ', ', '') || m.tbl || '.' || m.col;
    elsif v_legit is null then
      insert into xt_fail values (format('[G %s %s.%s%s: no persona''s own write passed RLS (%s)]', m.cmd, m.tbl, m.col,
        coalesce(' ' || m.types::text, ''),
        (select string_agg(x.persona || '=' || x.got, ' ') from xt_res x where x.tbl = m.tbl and x.cmd = m.cmd and x.col = m.col and x.probe = 'own')));
    end if;
    insert into xt_legit values (m.tbl, m.cmd, m.col, v_legit);
  end loop;
  if v_noclient is distinct from 'message_threads.client_id, message_threads.shift_id, message_threads.subcontractor_entity_id, secure_messages.thread_id' then
    insert into xt_fail values (format('[G the UPDATE ties on columns no client may update changed: %s]', coalesce(v_noclient, '(none)')));
  end if;
end $$;

-- T: every column the UPDATE guard re-checks (tg_person_refs_guard), per persona, with triggers on (the guard is a
-- trigger). The guard's own refusal is told from RLS's and from other triggers' by its message, which names the
-- table and the column; an update another trigger stops after the guard let it through still counts as passing
-- the guard. (No DDL here: switching triggers to ENABLE ALWAYS would lock every guarded table.)
create temp table xt_tres (tbl text, col text, persona text, probe text, got text) on commit drop;

do $$
declare
  m record; v_pers text; v_uid uuid; v_role text; v_good text; v_bad text; v_got text; v_where text; v_legit text;
  v_personas text[] := array['anon', 'signup', 'family', 'client', 'partner', 'entity', 'worker_a', 'manager_a',
                             'company_admin_a', 'prtcas_operator', 'auditor'];
  v_rel regclass; v_row jsonb; v_old text; v_n_legacy int := 0; v_held text; v_own_err text; v_overwritten text;
  v_try text; v_noclient text;
  v_ta uuid := (select v from xt_ctx where k = 'ta');
begin
  set local session_replication_role = replica;
  -- a tenant-A row of every guarded table that has none yet (tenants: tenant A itself)
  insert into xt_target select 'tenants', pg_temp.xt_rowjson('public.tenants', v_ta)
   where exists (select 1 from xt_trig where tbl = 'tenants') and not exists (select 1 from xt_target where tbl = 'tenants');
  for m in select distinct t.tbl from xt_trig t where not exists (select 1 from xt_target x where x.tbl = t.tbl) loop
    begin
      insert into xt_target values (m.tbl, pg_temp.xt_build(('public.' || m.tbl)::regclass, v_ta,
        pg_temp.xt_links(('public.' || m.tbl)::regclass, 'A')
        || pg_temp.xt_resolve((select o.a from xt_override o where o.rel = ('public.' || m.tbl)::regclass))));
    exception
      when unique_violation then
        insert into xt_target
        select m.tbl, pg_temp.xt_rowjson(('public.' || m.tbl)::regclass, xp.id)
          from xt_parent xp where xp.parent = ('public.' || m.tbl)::regclass and xp.side = 'A';
        if not found then
          insert into xt_fail values (format('[T fixture: cannot build a %s row to update: %s %s]', m.tbl, sqlstate, sqlerrm));
        end if;
      when others then
        insert into xt_fail values (format('[T fixture: cannot build a %s row to update: %s %s]', m.tbl, sqlstate, sqlerrm));
    end;
  end loop;
  set local session_replication_role = origin;
  -- for this block tenant A runs childcare too, so the childcare tables' capability trigger lets its staff write them
  insert into public.tenant_capabilities (tenant_id, capability, enabled) values (v_ta, 'care.childcare', true)
  on conflict (tenant_id, capability) do update set enabled = true;

  for m in select * from xt_trig order by tbl, col loop
    v_rel := ('public.' || m.tbl)::regclass;
    v_row := (select x.r from xt_target x where x.tbl = m.tbl);
    continue when v_row is null;
    v_where := pg_temp.xt_where(v_rel, v_row);
    execute format('select %I::text from %s where %s', m.col, v_rel, v_where) into v_old;
    v_legit := null;
    v_own_err := null;
    foreach v_pers in array v_personas loop
      v_uid := (select v from xt_ctx where k = v_pers);
      v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
      case
        when m.kind = 'person' then
          v_good := case when v_pers = 'worker_a' then (select v from xt_ctx where k = 'manager_a')
                         else (select v from xt_ctx where k = 'worker_a') end;
          v_bad := (select v from xt_ctx where k = 'manager_b');
        when m.kind = 'actor' then
          v_good := v_uid;
          -- another login of tenant A, neither the caller nor the value the row already holds
          v_bad := (select c.v from xt_ctx c join unnest(array['worker_a', 'manager_a', 'company_admin_a', 'partner']) with ordinality u(k, o) on u.k = c.k
                     where c.v is distinct from v_uid and c.v::text is distinct from v_old order by u.o limit 1);
        when m.kind = 'pinned' then
          v_good := v_old;
          v_bad := gen_random_uuid();
        when m.kind = 'tenant_col' then
          v_good := v_ta;
          v_bad := (select v from xt_ctx where k = 'tb');
        when m.kind like 'ref=%' then
          v_good := (select xp.id from xt_parent xp where xp.parent = substr(m.kind, 5)::regclass and xp.side = 'A');
          v_bad := (select xp.id from xt_parent xp where xp.parent = substr(m.kind, 5)::regclass and xp.side = 'B');
        else
          insert into xt_fail values (format('[T %s.%s: unknown kind %s]', m.tbl, m.col, m.kind));
          exit;
      end case;
      v_got := pg_temp.xt_try_msg(v_role, v_uid, format('update %s set %I = %L::uuid where %s', v_rel, m.col, v_good, v_where));
      if starts_with(v_got, 'err:42501:' || m.tbl || '.' || m.col || ' ') then
        -- tenant A's own value (another login of A, the caller, A's entity) refused by the guard itself
        insert into xt_fail values (format('[T %s.%s (%s) as %s: the guard refused tenant A''s own value %s: %s]',
                                           m.tbl, m.col, m.kind, v_pers, v_good, v_got));
      end if;
      -- a login the policies want to be the caller, or to stay NULL
      foreach v_try in array array[v_uid::text] || case when v_old is not null then array[null::text] else '{}'::text[] end loop
        exit when v_got ~ '^rows:[1-9]' or m.kind not in ('person', 'actor');
        v_got := pg_temp.xt_try_msg(v_role, v_uid, format('update %s set %I = %L::uuid where %s', v_rel, m.col, v_try, v_where));
      end loop;
      insert into xt_tres values (m.tbl, m.col, v_pers, 'own', v_got);
      -- passed RLS and the guard: the row was updated; another trigger that refuses any client change of the
      -- column is noted (the column is then held by it)
      if v_got ~ '^rows:[1-9]' then
        v_legit := coalesce(v_legit || ',', '') || v_pers;
      elsif starts_with(v_got, 'err:42501:' || m.tbl || '.' || m.col || ' ') then
        -- the guard itself refused tenant A's own value: the guard is wrong
        insert into xt_fail values (format('[T %s.%s (%s) as %s: the guard refused tenant A''s own value: %s]',
                                           m.tbl, m.col, m.kind, v_pers, v_got));
      elsif v_got like 'err:%' and v_got !~ '^err:42501:(new row violates row-level security|permission denied|auditor_read_only)' then
        v_own_err := coalesce(v_own_err, v_got);
      end if;
      -- rows:1 only if the other value landed (a trigger may overwrite it, which is no write either)
      v_got := pg_temp.xt_try_msg(v_role, v_uid, format('with u as (update %s set %I = %L::uuid where %s returning %I) select 1 from u where u.%I is not distinct from %L::uuid',
                                                         v_rel, m.col, v_bad, v_where, m.col, m.col, v_bad));
      insert into xt_tres values (m.tbl, m.col, v_pers, 'other', v_got);
      if v_pers = any(string_to_array(coalesce(v_legit, ''), ',')) and v_got = 'rows:0' then
        v_overwritten := coalesce(v_overwritten || ', ', '') || m.tbl || '.' || m.col || ' as ' || v_pers;
      elsif v_pers = any(string_to_array(coalesce(v_legit, ''), ','))
            and v_got like 'err:%' and v_got !~ '^err:42501:(new row violates row-level security|permission denied)'
            and not starts_with(v_got, 'err:42501:' || m.tbl || '.' || m.col || ' ') then
        -- another trigger refuses the change before the guard sees it (the column is held by that trigger)
        v_held := coalesce(v_held || ', ', '') || m.tbl || '.' || m.col || ' as ' || v_pers || ' (' || left(v_got, 60) || ')';
      elsif v_pers = any(string_to_array(coalesce(v_legit, ''), ',')) then
        -- refused by the guard itself (its message names the table and the column)
        if not starts_with(v_got, 'err:42501:' || m.tbl || '.' || m.col || ' ') then
          insert into xt_fail values (format('[T %s.%s (%s) as %s: re-pointing to the other value got %s, expected the guard to refuse]',
                                             m.tbl, m.col, m.kind, v_pers, v_got));
        end if;
      elsif not (v_got like 'err:%' or v_got = 'rows:0') then
        insert into xt_fail values (format('[T %s.%s (%s) as %s: re-pointing to the other value got %s, expected refused]',
                                           m.tbl, m.col, m.kind, v_pers, v_got));
      end if;
    end loop;
    if v_legit is null
       and not has_column_privilege('authenticated', v_rel, m.col, 'UPDATE') and not has_column_privilege('anon', v_rel, m.col, 'UPDATE') then
      -- no client role may update this column at all (a column grant leaves it out); listed exactly below
      v_noclient := coalesce(v_noclient || ', ', '') || m.tbl || '.' || m.col;
      continue;
    elsif v_legit is null and v_own_err is not null then
      -- no client may change this column at all: another trigger refuses it (e.g. a definer RPC must be used)
      v_held := coalesce(v_held || ', ', '') || m.tbl || '.' || m.col || ' (' || left(v_own_err, 60) || ')';
      continue;
    elsif v_legit is null then
      insert into xt_fail values (format('[T %s.%s: no persona''s own update passed (%s)]', m.tbl, m.col,
        (select string_agg(x.persona || '=' || left(x.got, 60), ' ') from xt_tres x where x.tbl = m.tbl and x.col = m.col and x.probe = 'own')));
      continue;
    end if;
    -- a historical row that already names the other value (written by the owner) can still be edited: an update
    -- that leaves the column as it is is not refused by the guard
    set local session_replication_role = replica;
    execute format('update %s set %I = %L::uuid where %s', v_rel, m.col, v_bad, v_where);
    set local session_replication_role = origin;
    foreach v_pers in array string_to_array(v_legit, ',') loop
      v_uid := (select v from xt_ctx where k = v_pers);
      v_got := pg_temp.xt_try_msg('authenticated', v_uid, format('update %s set %I = %I where %s', v_rel, m.col, m.col, v_where));
      insert into xt_tres values (m.tbl, m.col, v_pers, 'legacy', v_got);
      if starts_with(v_got, 'err:42501:' || m.tbl || '.' || m.col || ' ') then
        insert into xt_fail values (format('[T %s.%s as %s: an edit that leaves a historical value as it is was refused: %s]',
                                           m.tbl, m.col, v_pers, v_got));
      elsif v_got ~ '^rows:[1-9]' then
        v_n_legacy := v_n_legacy + 1;
      end if;
    end loop;
    set local session_replication_role = replica;
    execute format('update %s set %I = %L::uuid where %s', v_rel, m.col, v_old, v_where);
    set local session_replication_role = origin;
  end loop;
  if v_n_legacy < 100 then
    insert into xt_fail values (format('[T only %s historical-row edits passed]', v_n_legacy));
  end if;
  if v_noclient is distinct from 'message_threads.created_by, secure_messages.sender_id' then
    insert into xt_fail values (format('[T the guarded columns no client may update changed: %s]', coalesce(v_noclient, '(none)')));
  end if;
  -- the columns another trigger already holds, so the guard cannot be the one refusing there
  if v_held is not null then
    raise notice 'T: columns no client may change (another trigger refuses): %', v_held;
  end if;
  if v_overwritten is not null then
    raise notice 'T: columns another trigger overwrites (the other value never lands): %', v_overwritten;
  end if;
  update public.tenant_capabilities set enabled = false where tenant_id = v_ta and capability = 'care.childcare';
end $$;

-- N: the named findings, end to end (triggers on), per persona, with each legitimate writer's own call.
create function pg_temp.xt_check(p_label text, p_got text, p_expect text) returns void
language plpgsql as $f$
declare
  v_ok boolean;
begin
  -- 'refused': RLS or a missing grant said no (42501), or an UPDATE/DELETE found no row it may touch (rows:0)
  v_ok := case p_expect
            when 'refused' then coalesce(p_got in ('err:42501', 'rows:0'), false)
            when 'passed' then coalesce(pg_temp.xt_rls_passed(p_got), false)
            else p_got is not distinct from p_expect end;
  if not v_ok then
    insert into xt_fail values (format('[%s: got %s, expected %s]', p_label, coalesce(p_got, '<null>'), p_expect));
  end if;
end $f$;

do $$
declare
  ctx jsonb := (select jsonb_object_agg(k, v) from xt_ctx);
  v_ta uuid; v_tb uuid; v_tp uuid;
  v_personas text[] := array['anon', 'signup', 'family', 'client', 'partner', 'entity', 'worker_a', 'manager_a',
                             'company_admin_a', 'prtcas_operator', 'auditor'];
  v_pers text; v_uid uuid; v_role text; v_got text; v_exp text; v_sql text; r record;
  c_a uuid; c_b uuid; e_a uuid; e_b uuid; be_a uuid; be_b uuid;
  v_wrk uuid; v_mgr uuid; v_cad uuid; v_ent uuid; v_fam uuid; v_mgr_b uuid;
  inv_a uuid; inv_b uuid; winv_b uuid; fb_a uuid; fb_b uuid; sh_a uuid; sh_b uuid; cp_a uuid; cp_b uuid;
  wr_a uuid; n_w uuid; n_f uuid; doc_a uuid; pmb_a uuid; pmb_b uuid; pmi_a uuid; pmbi_a uuid; rev_inv uuid;
  v_ci_a text; v_ci_b text; v_u uuid; v_id uuid; v_n int; v_txt text;
begin
  v_ta := ctx ->> 'ta'; v_tb := ctx ->> 'tb'; v_tp := ctx ->> 'tp';
  c_a := ctx ->> 'client_a'; c_b := ctx ->> 'client_b'; e_a := ctx ->> 'employee_a'; e_b := ctx ->> 'employee_b';
  be_a := ctx ->> 'entity_a'; be_b := ctx ->> 'entity_b';
  v_wrk := ctx ->> 'worker_a'; v_mgr := ctx ->> 'manager_a'; v_cad := ctx ->> 'company_admin_a'; v_ent := ctx ->> 'entity';
  v_fam := ctx ->> 'family'; v_mgr_b := ctx ->> 'manager_b';

  -- ---- fixtures (owner; money rows with triggers off, as the S3 triage probe seeds them) ----------------------
  set local session_replication_role = replica;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, total, source_type, source_id)
  values (v_ta, 'XT-A-1', 'sent', 100, 100, 'manual', c_a) returning id into inv_a;
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, total, source_type, source_id)
  values (v_tb, 'XT-B-1', 'sent', 100, 100, 'manual', c_b) returning id into inv_b;
  winv_b := gen_random_uuid();
  insert into public.invoices (id, tenant_id, invoice_number, status, source_type, source_id, subtotal, total, billing_client_id,
                               billing_week_start, billing_payer_key)
  values (winv_b, v_tb, 'XT-B-W1', 'draft', 'participant_week', winv_b, 10, 10, c_b, date_trunc('week', current_date)::date, 'self');
  insert into public.funding_buckets (tenant_id, client_id, category_name, allocated_amount, spent_amount, committed_amount, segment, is_active)
  values (v_ta, c_a, 'XT Core A', 10000, 0, 0, 'ndis', true) returning id into fb_a;
  insert into public.funding_buckets (tenant_id, client_id, category_name, allocated_amount, spent_amount, committed_amount, segment, is_active)
  values (v_tb, c_b, 'XT Core B', 10000, 0, 0, 'ndis', true) returning id into fb_b;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_ta, c_a, e_a, current_date, '13:00', '15:00', 'scheduled') returning id into sh_a;
  insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status)
  values (v_tb, c_b, e_b, current_date, '09:00', '11:00', 'scheduled') returning id into sh_b;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status) values (v_ta, c_a, 'ndis', 'ndis', 'active') returning id into cp_a;
  insert into public.care_plans (tenant_id, client_id, plan_type, segment, status) values (v_tb, c_b, 'ndis', 'ndis', 'active') returning id into cp_b;
  insert into public.worker_referrals (tenant_id, submitted_by, referral_type, name) values (v_ta, v_wrk, 'worker', 'XT Ref A') returning id into wr_a;
  insert into public.notifications (tenant_id, user_id, title) values (v_ta, v_wrk, 'XT worker note') returning id into n_w;
  insert into public.notifications (tenant_id, user_id, title) values (v_ta, v_fam, 'XT family note') returning id into n_f;
  insert into public.business_entity_documents (tenant_id, entity_id, doc_type, status) values (v_ta, be_a, 'xt_insurance', 'pending') returning id into doc_a;
  insert into public.pm_payment_batches (tenant_id, entity_id, batch_number) values (v_ta, be_a, 'XT-PB-A') returning id into pmb_a;
  insert into public.pm_payment_batches (tenant_id, entity_id, batch_number) values (v_tb, be_b, 'XT-PB-B') returning id into pmb_b;
  insert into public.pm_invoice_intake (tenant_id, entity_id) values (v_ta, be_a) returning id into pmi_a;
  insert into public.pm_payment_batch_items (batch_id, tenant_id, invoice_id, amount) values (pmb_a, v_ta, inv_a, 1) returning id into pmbi_a;
  -- an approved invoice in entity A's review queue, for create_pm_payment_batch
  insert into public.invoices (tenant_id, invoice_number, status, subtotal, total, source_type, source_id)
  values (v_ta, 'XT-A-PM', 'sent', 40, 40, 'manual', gen_random_uuid()) returning id into rev_inv;
  insert into public.pm_invoice_reviews (tenant_id, invoice_id, entity_id, participant_id, decision)
  values (v_ta, rev_inv, be_a, c_a, 'approved');
  set local session_replication_role = origin;
  select (starts_at + interval '5 minutes')::text into v_ci_a from public._shift_bounds(sh_a);
  select (starts_at + interval '5 minutes')::text into v_ci_b from public._shift_bounds(sh_b);

  -- ---- N1 BYP-3 profile_change_requests -------------------------------------------------------------------------
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N1 %s profile_change_requests into tenant B for B''s employee', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
        values (%L, %L, %L, 'bank', '{"bsb":"000000"}', 'pending')$q$, v_tb, e_b, v_uid)), 'err:42501');
    perform pg_temp.xt_check(format('N1 %s profile_change_requests own tenant, B''s employee', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
        values (%L, %L, %L, 'bank', '{"bsb":"000000"}', 'pending')$q$, v_ta, e_b, v_uid)), 'err:42501');
    -- tenant A, worker A's employee row: the worker (WorkerPortal) and the admins who manage requests only
    v_exp := case when v_pers in ('worker_a', 'company_admin_a') then 'rows:1' else 'err:42501' end;
    perform pg_temp.xt_check(format('N1 %s profile_change_requests for worker A''s own employee row', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
        values (%L, %L, %L, 'bank', '{"bsb":"000000"}', 'pending')$q$, v_ta, e_a, v_uid)), v_exp);
    -- filed as someone else (requested_by is the caller for every client writer)
    perform pg_temp.xt_check(format('N1 %s profile_change_requests for worker A''s employee row, filed as another login', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.profile_change_requests (tenant_id, employee_id, requested_by, field_section, requested_changes, status)
        values (%L, %L, %L, 'bank', '{"bsb":"000000"}', 'pending')$q$, v_ta, e_a, case when v_pers = 'worker_a' then v_mgr else v_wrk end)), 'err:42501');
  end loop;

  -- ---- N2 BYP-7 worker_referrals --------------------------------------------------------------------------------
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N2 %s worker_referrals into tenant B', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.worker_referrals (tenant_id, submitted_by, referral_type, name, source, status)
        values (%L, %L, 'worker', 'XT probe', 'worker', 'pending')$q$, v_tb, v_uid)), 'err:42501');
    -- own tenant: any member of tenant A (WorkerPortal is the worker's); the auditor stays read-only
    v_exp := case when v_pers in ('partner', 'worker_a', 'manager_a', 'company_admin_a') then 'rows:1' else 'err:42501' end;
    perform pg_temp.xt_check(format('N2 %s worker_referrals into its own tenant', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.worker_referrals (tenant_id, submitted_by, referral_type, name, source, status)
        values (%L, %L, 'worker', 'XT probe', 'worker', 'pending')$q$, v_ta, v_uid)), v_exp);
    perform pg_temp.xt_check(format('N2 %s worker_referrals in its own tenant, filed as someone else', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.worker_referrals (tenant_id, submitted_by, referral_type, name, source, status)
        values (%L, %L, 'worker', 'XT probe', 'worker', 'pending')$q$, v_ta, v_mgr_b)),
      'err:42501');
  end loop;
  -- the admins' status change (Referrals.tsx)
  perform pg_temp.xt_check('N2 company_admin_a updates a referral''s status (Referrals.tsx)',
    pg_temp.xt_try('authenticated', v_cad, format($q$update public.worker_referrals set status = 'contacted' where id = %L$q$, wr_a)), 'rows:1');

  -- ---- N3 BYP-4 family_verification_attempts: no client write at all; the edge function (service role) writes --
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N3 %s family_verification_attempts insert (future-dated lockout row)', v_pers),
      pg_temp.xt_try(v_role, v_uid, $q$insert into public.family_verification_attempts (ip_address, client_name, success, attempted_at)
        values ('198.51.100.7', 'XT probe', false, now() + interval '10 years')$q$), 'err:42501');
  end loop;
  perform pg_temp.xt_check('N3 service role (family-verify) records an attempt',
    pg_temp.xt_try('service_role', null, $q$insert into public.family_verification_attempts (ip_address, client_name, success)
      values ('198.51.100.8', 'XT svc', false)$q$), 'rows:1');
  if has_table_privilege('anon', 'public.family_verification_attempts', 'insert')
     or has_table_privilege('authenticated', 'public.family_verification_attempts', 'insert')
     or exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'family_verification_attempts'
                   and cmd in ('INSERT', 'ALL') and permissive = 'PERMISSIVE') then
    insert into xt_fail values ('[N3 family_verification_attempts still has a client insert grant or a permissive insert policy]');
  end if;

  -- ---- N4 tenants: no client creates a tenant; atomic-onboard does (service role) -------------------------------
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N4 %s creates an enterprise tenant', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.tenants (name, slug, plan) values ('XT self', %L, 'enterprise')$q$,
        'xt-self-' || substr(md5(random()::text), 1, 8))), 'err:42501');
    perform pg_temp.xt_check(format('N4 %s creates a free tenant', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.tenants (name, slug, plan) values ('XT self', %L, 'free')$q$,
        'xt-free-' || substr(md5(random()::text), 1, 8))), 'err:42501');
  end loop;
  if exists (select 1 from pg_policy where polrelid = 'public.tenants'::regclass and polcmd in ('a', '*') and polpermissive) then
    insert into xt_fail values ('[N4 a permissive insert policy is back on tenants]');
  end if;
  perform pg_temp.xt_check('N4 service role (atomic-onboard) creates a tenant',
    pg_temp.xt_try('service_role', null, format($q$insert into public.tenants (name, slug, plan) values ('XT svc', %L, 'starter')$q$,
      'xt-svc-' || substr(md5(random()::text), 1, 8))), 'rows:1');

  -- ---- N5 profiles self-insert ----------------------------------------------------------------------------------
  -- a login whose profile is gone (its tenant was deleted; profiles_tenant_id_fkey cascades) may recreate a
  -- tenant-less profile, never one in another tenant
  v_u := gen_random_uuid();
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  values (v_u, 'xt-orphan-' || substr(md5(random()::text), 1, 8) || '@example.test', crypt('x', gen_salt('bf')), now(), '{}', '{}',
          'authenticated', 'authenticated');
  -- handle_new_user (definer) still gives a new login its tenant-less profile
  if not exists (select 1 from public.profiles where id = v_u and tenant_id is null) then
    insert into xt_fail values ('[N5 handle_new_user did not create the new login''s tenant-less profile]');
  end if;
  delete from public.profiles where id = v_u;
  perform pg_temp.xt_check('N5 orphaned login inserts its profile into tenant B',
    pg_temp.xt_try('authenticated', v_u, format($q$insert into public.profiles (id, tenant_id, full_name) values (%L, %L, 'XT')$q$, v_u, v_tb)), 'err:42501');
  perform pg_temp.xt_check('N5 orphaned login recreates its tenant-less profile',
    pg_temp.xt_try('authenticated', v_u, format($q$insert into public.profiles (id, full_name) values (%L, 'XT')$q$, v_u)), 'rows:1');
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N5 %s inserts a profile for another login', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.profiles (id, tenant_id, full_name) values (%L, %L, 'XT')$q$, v_u, v_tb)), 'err:42501');
    perform pg_temp.xt_check(format('N5 %s inserts a tenant-less profile for another login', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.profiles (id, full_name) values (%L, 'XT')$q$, v_u)), 'err:42501');
  end loop;

  -- ---- N6 notifications update ----------------------------------------------------------------------------------
  perform pg_temp.xt_check('N6 worker_a marks its notification read (NotificationCenter)',
    pg_temp.xt_try('authenticated', v_wrk, format($q$update public.notifications set is_read = true where id = %L$q$, n_w)), 'rows:1');
  perform pg_temp.xt_check('N6 family marks its notification read (mobile portal; tenant-less login)',
    pg_temp.xt_try('authenticated', v_fam, format($q$update public.notifications set is_read = true where id = %L$q$, n_f)), 'rows:1');
  perform pg_temp.xt_check('N6 worker_a moves its notification to tenant B',
    pg_temp.xt_try('authenticated', v_wrk, format($q$update public.notifications set tenant_id = %L where id = %L$q$, v_tb, n_w)), 'err:42501');
  perform pg_temp.xt_check('N6 family moves its notification to tenant B',
    pg_temp.xt_try('authenticated', v_fam, format($q$update public.notifications set tenant_id = %L where id = %L$q$, v_tb, n_f)), 'err:42501');
  perform pg_temp.xt_check('N6 worker_a hands its notification to tenant B''s manager',
    pg_temp.xt_try('authenticated', v_wrk, format($q$update public.notifications set user_id = %L where id = %L$q$, v_mgr_b, n_w)), 'err:42501');
  perform pg_temp.xt_check('N6 worker_a hands its notification to manager A',
    pg_temp.xt_try('authenticated', v_wrk, format($q$update public.notifications set user_id = %L where id = %L$q$, v_mgr, n_w)), 'err:42501');
  -- a blind UPDATE (no WHERE): only the caller's own rows are reachable, and none may be handed over
  perform pg_temp.xt_check('N6 worker_a blind-updates notifications to manager A',
    pg_temp.xt_try('authenticated', v_wrk, format($q$update public.notifications set user_id = %L$q$, v_mgr)), 'err:42501');
  perform pg_temp.xt_check('N6 family blind-updates notifications to tenant B''s manager',
    pg_temp.xt_try('authenticated', v_fam, format($q$update public.notifications set user_id = %L$q$, v_mgr_b)), 'err:42501');
  perform pg_temp.xt_check('N6 worker_a takes over the family login''s notification',
    pg_temp.xt_try('authenticated', v_wrk, format($q$update public.notifications set user_id = %L where id = %L$q$, v_wrk, n_f)), 'rows:0');
  perform pg_temp.xt_check('N6 worker_a blind-marks notifications read (its own only)',
    pg_temp.xt_try('authenticated', v_wrk, $q$update public.notifications set is_read = true$q$), 'rows:1');
  foreach v_pers in array v_personas loop
    continue when v_pers = 'worker_a';
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N6 %s moves worker A''s notification to tenant B', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$update public.notifications set tenant_id = %L where id = %L$q$, v_tb, n_w)), 'refused');
  end loop;

  -- ---- N7 BYP-5 pm_payment_batches / pm_invoice_intake / pm_payment_batch_items: read-only to clients ----------
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    for r in select * from (values
      ('pm_payment_batches insert into tenant B', format($q$insert into public.pm_payment_batches (tenant_id, entity_id, batch_number) values (%L, %L, 'XT-X')$q$, v_tb, be_a)),
      ('pm_payment_batches insert own', format($q$insert into public.pm_payment_batches (tenant_id, entity_id, batch_number) values (%L, %L, 'XT-X')$q$, v_ta, be_a)),
      ('pm_payment_batches re-point to tenant B', format($q$update public.pm_payment_batches set tenant_id = %L where id = %L$q$, v_tb, pmb_a)),
      ('pm_payment_batches delete', format($q$delete from public.pm_payment_batches where id = %L$q$, pmb_a)),
      ('pm_invoice_intake insert into tenant B', format($q$insert into public.pm_invoice_intake (tenant_id, entity_id) values (%L, %L)$q$, v_tb, be_a)),
      ('pm_invoice_intake re-point to tenant B', format($q$update public.pm_invoice_intake set tenant_id = %L where id = %L$q$, v_tb, pmi_a)),
      ('pm_invoice_intake delete', format($q$delete from public.pm_invoice_intake where id = %L$q$, pmi_a)),
      ('pm_payment_batch_items insert into tenant B', format($q$insert into public.pm_payment_batch_items (batch_id, tenant_id, invoice_id, amount) values (%L, %L, %L, 1)$q$, pmb_a, v_tb, inv_b)),
      ('pm_payment_batch_items re-point to tenant B', format($q$update public.pm_payment_batch_items set tenant_id = %L where id = %L$q$, v_tb, pmbi_a)),
      ('pm_payment_batch_items delete', format($q$delete from public.pm_payment_batch_items where id = %L$q$, pmbi_a))) s(lbl, q)
    loop
      perform pg_temp.xt_check(format('N7 %s %s', v_pers, r.lbl), pg_temp.xt_try(v_role, v_uid, r.q), 'err:42501');
    end loop;
  end loop;
  -- the read paths stay (PmPaymentRunPanel / PmInvoiceIntakePanel read through these policies and RPCs)
  perform pg_temp.xt_check('N7 entity owner reads its batch', pg_temp.xt_try('authenticated', v_ent,
    format($q$select 1 from public.pm_payment_batches where id = %L$q$, pmb_a)), 'rows:1');
  perform pg_temp.xt_check('N7 entity owner does not read tenant B''s batch', pg_temp.xt_try('authenticated', v_ent,
    format($q$select 1 from public.pm_payment_batches where id = %L$q$, pmb_b)), 'rows:0');
  perform pg_temp.xt_check('N7 company_admin_a reads the batch', pg_temp.xt_try('authenticated', v_cad,
    format($q$select 1 from public.pm_payment_batches where id = %L$q$, pmb_a)), 'rows:1');
  perform pg_temp.xt_check('N7 tenant B''s manager does not read tenant A''s batch', pg_temp.xt_try('authenticated', v_mgr_b,
    format($q$select 1 from public.pm_payment_batches where id = %L$q$, pmb_a)), 'rows:0');
  perform pg_temp.xt_check('N7 a login with no membership does not read the entity''s batch', pg_temp.xt_try('authenticated', (ctx ->> 'signup')::uuid,
    format($q$select 1 from public.pm_payment_batches where id = %L$q$, pmb_a)), 'rows:0');
  perform pg_temp.xt_check('N7 the PRTCAS operator (company_admin of another tenant) does not read tenant A''s batch', pg_temp.xt_try('authenticated', (ctx ->> 'prtcas_operator')::uuid,
    format($q$select 1 from public.pm_payment_batches where id = %L$q$, pmb_a)), 'rows:0');
  -- the read policy's membership subquery runs under the caller's own RLS on business_entity_members, which hides
  -- other logins' memberships: with every membership row readable, the batch is still read by its members only
  create policy xt_bem_read_all on public.business_entity_members for select to authenticated using (true);
  perform pg_temp.xt_check('N7 a login with no membership, every membership row readable, does not read the entity''s batch',
    pg_temp.xt_try('authenticated', (ctx ->> 'signup')::uuid, format($q$select 1 from public.pm_payment_batches where id = %L$q$, pmb_a)), 'rows:0');
  perform pg_temp.xt_check('N7 the entity owner, every membership row readable, still reads its batch',
    pg_temp.xt_try('authenticated', v_ent, format($q$select 1 from public.pm_payment_batches where id = %L$q$, pmb_a)), 'rows:1');
  drop policy xt_bem_read_all on public.business_entity_members;
  perform pg_temp.xt_check('N7 entity owner reads the batch items', pg_temp.xt_try('authenticated', v_ent,
    format($q$select 1 from public.pm_payment_batch_items where id = %L$q$, pmbi_a)), 'rows:1');
  perform pg_temp.xt_check('N7 manager_a reads the intake', pg_temp.xt_try('authenticated', v_mgr,
    format($q$select 1 from public.pm_invoice_intake where id = %L$q$, pmi_a)), 'rows:1');
  -- the writers are the definer RPCs: they still write, stamped with the entity's tenant
  perform pg_temp.xt_check('N7 entity owner create_pm_invoice_intake (PmInvoiceIntakePanel)', pg_temp.xt_try('authenticated', v_ent,
    format($q$select public.create_pm_invoice_intake(%L, 'upload', null, null, null, %L, null)$q$, be_a, c_a)), 'rows:1');
  perform pg_temp.xt_check('N7 entity owner reject_pm_invoice_intake', pg_temp.xt_try('authenticated', v_ent,
    format($q$select public.reject_pm_invoice_intake(%L, 'XT duplicate')$q$, pmi_a)), 'rows:1');
  perform pg_temp.xt_check('N7 entity owner create_pm_payment_batch (PmPaymentRunPanel)', pg_temp.xt_try('authenticated', v_ent,
    format($q$select public.create_pm_payment_batch(%L, %L::jsonb)$q$, be_a, jsonb_build_array(jsonb_build_object('invoice_id', rev_inv)))), 'rows:1');
  perform pg_temp.xt_check('N7 create_pm_payment_batch refuses a non-member', pg_temp.xt_try('authenticated', v_mgr_b,
    format($q$select public.create_pm_payment_batch(%L, %L::jsonb)$q$, be_a, jsonb_build_array(jsonb_build_object('invoice_id', rev_inv)))), 'err:42501');

  -- ---- N8 BYP-5 business_entity_documents (bed_member_rw keeps its writers; the tie stops other tenants) -------
  -- OnboardingForm uploads the file to subcontractor-docs/<entity>/ before it files the row (bed_verification_guard
  -- refuses a member's row naming any other file)
  insert into storage.objects (bucket_id, name, owner, owner_id) values ('subcontractor-docs', be_a || '/xt_police-1.pdf', v_ent, v_ent::text);
  perform pg_temp.xt_check('N8 entity owner saves a new document without tenant_id (OnboardingForm insert)',
    pg_temp.xt_try('authenticated', v_ent, format($q$insert into public.business_entity_documents (entity_id, doc_type, reference_no, file_path, status, uploaded_at)
      values (%L, 'xt_police', 'R1', %L, 'pending', now())$q$, be_a, be_a || '/xt_police-1.pdf')), 'rows:1');
  perform pg_temp.xt_check('N8 entity owner updates its document (OnboardingForm update)',
    pg_temp.xt_try('authenticated', v_ent, format($q$update public.business_entity_documents set reference_no = 'R2', status = 'pending', uploaded_at = now() where id = %L$q$, doc_a)), 'rows:1');
  perform pg_temp.xt_check('N8 manager_a (staff of the entity''s tenant) verifies the document (SubcontractorReviewDialog)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$update public.business_entity_documents set status = 'approved', verified_by = %L, verified_at = now() where id = %L$q$, v_mgr, doc_a)), 'rows:1');
  perform pg_temp.xt_check('N8 entity owner re-points its document to tenant B',
    pg_temp.xt_try('authenticated', v_ent, format($q$update public.business_entity_documents set tenant_id = %L where id = %L$q$, v_tb, doc_a)), 'err:42501');
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N8 %s writes a document of entity A stamped tenant B', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.business_entity_documents (entity_id, tenant_id, doc_type) values (%L, %L, 'xt_probe')$q$, be_a, v_tb)), 'err:42501');
  end loop;

  -- ---- N9 BYP-9 storage qualification-documents ------------------------------------------------------------------
  perform pg_temp.xt_check('N9 worker_a uploads under its own tenant and employee row',
    pg_temp.xt_try('authenticated', v_wrk, format($q$insert into storage.objects (bucket_id, name, owner) values ('qualification-documents', %L, %L)$q$,
      v_ta || '/' || e_a || '/xt-cert.pdf', v_wrk)), 'rows:1');
  perform pg_temp.xt_check('N9 manager_a uploads for an employee of its tenant (QualificationDialog)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into storage.objects (bucket_id, name, owner) values ('qualification-documents', %L, %L)$q$,
      v_ta || '/' || e_a || '/xt-q.pdf', v_mgr)), 'rows:1');
  perform pg_temp.xt_check('N9 manager_a uploads under tenant B',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into storage.objects (bucket_id, name, owner) values ('qualification-documents', %L, %L)$q$,
      v_tb || '/' || e_b || '/xt-q.pdf', v_mgr)), 'err:42501');
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N9 %s uploads under tenant B with worker A''s employee folder', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into storage.objects (bucket_id, name, owner) values ('qualification-documents', %L, %L)$q$,
        v_tb || '/' || e_a || '/xt-x.pdf', v_uid)), 'err:42501');
  end loop;

  -- ---- N10-N14 money and shift references (S3 escalations) ------------------------------------------------------
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    for r in select * from (values
      ('N10 payments: own-tenant payment on tenant B''s invoice', format($q$insert into public.payments (tenant_id, invoice_id, amount) values (%L, %L, 100)$q$, v_ta, inv_b)),
      ('N11 invoice_line_items: own-tenant line on tenant B''s weekly invoice', format($q$insert into public.invoice_line_items (tenant_id, invoice_id, description, quantity, unit_price) values (%L, %L, 'XT', 1, 5000)$q$, v_ta, winv_b)),
      ('N12 budget_ledger: own-tenant debit on tenant B''s funding bucket', format($q$insert into public.budget_ledger (tenant_id, client_id, funding_bucket_id, entry_type, amount) values (%L, %L, %L, 'debit', 9999)$q$, v_ta, c_a, fb_b)),
      ('N12 budget_ledger: own-tenant commit for tenant B''s client', format($q$insert into public.budget_ledger (tenant_id, client_id, funding_bucket_id, entry_type, amount) values (%L, %L, %L, 'commit', 1)$q$, v_ta, c_b, fb_a)),
      ('N12 budget_ledger: own-tenant entry on tenant B''s shift', format($q$insert into public.budget_ledger (tenant_id, client_id, funding_bucket_id, entry_type, amount, shift_id) values (%L, %L, %L, 'commit', 1, %L)$q$, v_ta, c_a, fb_a, sh_b)),
      ('N12 budget_ledger: own-tenant entry on tenant B''s invoice', format($q$insert into public.budget_ledger (tenant_id, client_id, funding_bucket_id, entry_type, amount, invoice_id) values (%L, %L, %L, 'debit', 1, %L)$q$, v_ta, c_a, fb_a, inv_b)),
      ('N13 client_attendance: own-tenant check-in on tenant B''s shift', format($q$insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (%L, %L, %L, %L, %L::timestamptz)$q$, v_ta, c_a, e_a, sh_b, v_ci_b)),
      ('N13 client_attendance: re-point own attendance to tenant B''s shift', null),
      ('N14 client_shifts: own-tenant shift for tenant B''s client', format($q$insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, unit_price, segment) values (%L, %L, %L, current_date + 1, '13:00', '15:00', 'scheduled', 70, 'ndis')$q$, v_ta, c_b, e_a)),
      ('N14 client_shifts: re-point own shift to tenant B''s client', format($q$update public.client_shifts set client_id = %L where id = %L$q$, c_b, sh_a)),
      ('N14 client_shifts: re-point own shift to tenant B''s care plan', format($q$update public.client_shifts set care_plan_id = %L where id = %L$q$, cp_b, sh_a))) s(lbl, q)
    loop
      continue when r.q is null;
      perform pg_temp.xt_check(format('%s as %s', r.lbl, v_pers), pg_temp.xt_try(v_role, v_uid, r.q), 'refused');
    end loop;
  end loop;
  -- the legitimate writers, as the src/ call sites write
  perform pg_temp.xt_check('N10 manager_a records a payment on its own invoice (PartialPaymentDialog)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into public.payments (tenant_id, invoice_id, amount, method, reference, is_partial) values (%L, %L, 10, 'bank_transfer', 'XT-REF', true)$q$, v_ta, inv_a)), 'rows:1');
  perform pg_temp.xt_check('N11 manager_a adds a line to its own invoice (CreateInvoiceDialog)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into public.invoice_line_items (invoice_id, tenant_id, description, quantity, unit_price, tax_rate, service_date, sort_order) values (%L, %L, 'XT line', 1, 50, 10, current_date, 0)$q$, inv_a, v_ta)), 'rows:1');
  perform pg_temp.xt_check('N12 manager_a commits funding on its own bucket (funding-engine commitFunding)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into public.budget_ledger (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, source_id, shift_id, idempotency_key, description, created_by)
      values (%L, %L, %L, 'commit', 70, 'shift', %L, %L, %L, 'Roster commit (shift)', %L)$q$, v_ta, c_a, fb_a, sh_a, sh_a, 'commit:shift:' || sh_a, v_mgr)), 'rows:1');
  perform pg_temp.xt_check('N12 manager_a spends funding on its own invoice (funding-engine spendFunding)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into public.budget_ledger (tenant_id, client_id, funding_bucket_id, entry_type, amount, source_type, source_id, invoice_id, idempotency_key, description, created_by)
      values (%L, %L, %L, 'debit', 20, 'invoice', %L, %L, %L, 'Invoice debit (invoice)', %L)$q$, v_ta, c_a, fb_a, inv_a, inv_a, 'debit:invoice:' || inv_a, v_mgr)), 'rows:1');
  perform pg_temp.xt_check('N13 manager_a records attendance on its own shift (AttendanceTab)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (%L, %L, %L, %L, %L::timestamptz)$q$, v_ta, c_a, e_a, sh_a, v_ci_a)), 'rows:1');
  perform pg_temp.xt_check('N13 worker_a checks in to its own shift (WorkerPortal)',
    pg_temp.xt_try('authenticated', v_wrk, format($q$insert into public.client_attendance (tenant_id, client_id, employee_id, shift_id, check_in) values (%L, %L, %L, %L, %L::timestamptz)$q$, v_ta, c_a, e_a, sh_a, v_ci_a)), 'rows:1');
  perform pg_temp.xt_check('N14 manager_a books a shift for its own client',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into public.client_shifts (tenant_id, client_id, employee_id, shift_date, start_time, end_time, status, segment) values (%L, %L, %L, current_date + 2, '13:00', '15:00', 'scheduled', 'ndis')$q$, v_ta, c_a, e_a)), 'rows:1');
  perform pg_temp.xt_check('N14 manager_a links its own shift to its own care plan',
    pg_temp.xt_try('authenticated', v_mgr, format($q$update public.client_shifts set care_plan_id = %L where id = %L$q$, cp_a, sh_a)), 'rows:1');
end $$;

-- N15-N19: the references without a foreign key and the logins (round 2), end to end with triggers on.
do $$
declare
  ctx jsonb := (select jsonb_object_agg(k, v) from xt_ctx);
  v_personas text[] := array['anon', 'signup', 'family', 'client', 'partner', 'entity', 'worker_a', 'manager_a',
                             'company_admin_a', 'prtcas_operator', 'auditor'];
  v_pers text; v_uid uuid; v_role text; v_got text; v_n int; v_txt text;
  v_ta uuid; v_tb uuid; v_to uuid; c_a uuid; c_b uuid; be_a uuid; be_b uuid; e_pm uuid;
  v_wrk uuid; v_mgr uuid; v_cad uuid; v_fam uuid; v_cli uuid; v_mgr_b uuid; v_wrk_b uuid;
  doc_a uuid; doc_b uuid; env_legacy uuid; env_a uuid; env_own uuid; eng_a uuid; th uuid; c_legacy uuid; fpu uuid;
  v_emp_tl uuid := gen_random_uuid(); th_b uuid; tp_w uuid;
begin
  v_ta := ctx ->> 'ta'; v_tb := ctx ->> 'tb';
  c_a := ctx ->> 'client_a'; c_b := ctx ->> 'client_b'; be_a := ctx ->> 'entity_a'; be_b := ctx ->> 'entity_b';
  v_wrk := ctx ->> 'worker_a'; v_mgr := ctx ->> 'manager_a'; v_cad := ctx ->> 'company_admin_a'; v_fam := ctx ->> 'family';
  v_cli := ctx ->> 'client'; v_mgr_b := ctx ->> 'manager_b'; v_wrk_b := ctx ->> 'worker_b';

  -- ---- fixtures --------------------------------------------------------------------------------------------------
  -- tenant O: the own workspace of a plan-management firm registered by tenant A (V1's mirror target)
  insert into public.tenants (name, slug, plan) values ('XT O', 'xto-' || substr(md5(random()::text), 1, 8), 'starter') returning id into v_to;
  set local session_replication_role = replica;
  insert into public.business_entities (tenant_id, entity_type, legal_name, own_tenant_id)
  values (v_ta, 'plan_management', 'XT PM firm A', v_to) returning id into e_pm;
  set local session_replication_role = origin;
  -- the subcontractor agreements of entities A and B, and an envelope already on B's entity (written past RLS)
  insert into public.business_entity_documents (entity_id, tenant_id, doc_type, status, file_path)
  values (be_a, v_ta, 'subcontractor_agreement', 'pending', 'a/real.pdf') returning id into doc_a;
  insert into public.business_entity_documents (entity_id, tenant_id, doc_type, status, file_path)
  values (be_b, v_tb, 'subcontractor_agreement', 'pending', 'b/real.pdf') returning id into doc_b;
  insert into public.usign_envelopes (tenant_id, title, doc_type, business_entity_id, status, created_by)
  values (v_ta, 'XT legacy', 'subcontractor_agreement', be_b, 'draft', v_mgr) returning id into env_legacy;
  insert into public.message_threads (tenant_id, created_by, title) values (v_ta, v_wrk, 'XT thread') returning id into th;
  -- an engagement of A's own client and a draft envelope on A's own entity, for the re-point probes
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status)
  values (v_ta, c_a, e_pm, 'pm', 'pending') returning id into eng_a;
  insert into public.usign_envelopes (tenant_id, title, doc_type, business_entity_id, status, created_by)
  values (v_ta, 'XT own draft', 'subcontractor_agreement', be_a, 'draft', v_mgr) returning id into env_own;
  -- a client of A whose portal login has since moved to tenant B (a historical row)
  insert into public.clients (tenant_id, name, segment, user_id) values (v_ta, 'XT Client legacy', 'ndis', v_wrk_b) returning id into c_legacy;
  -- a tenant-less login whose only link to tenant A is an employee row (a worker invited by the mobile flow)
  insert into auth.users (id, email, aud, role) values (v_emp_tl, 'xt-emp-' || substr(md5(random()::text), 1, 8) || '@example.test', 'authenticated', 'authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_emp_tl, null, 'XT tenant-less worker')
    on conflict (id) do update set tenant_id = null;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_emp_tl, 'XT tenant-less worker', true);
  insert into public.family_portal_users (tenant_id, client_id, email, name, relationship, is_active)
  values (v_ta, c_a, 'xt-fpu-' || substr(md5(random()::text), 1, 8) || '@example.test', 'XT unlinked', 'Sister', true) returning id into fpu;

  -- ---- N15 V1 participant_engagements.participant_id -------------------------------------------------------------
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N15 %s engages tenant B''s client through A''s plan-management firm', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status)
        values (%L, %L, %L, 'pm', 'active')$q$, v_ta, c_b, e_pm)), 'err:42501');
  end loop;
  select count(*) into v_n from public.clients where tenant_id = v_to and source_participant_id = c_b;
  if v_n is distinct from 0 then
    insert into xt_fail values ('[N15 the entity''s own workspace holds a copy of tenant B''s client]');
  end if;
  perform pg_temp.xt_check('N15 a participant_engagements row of tenant A naming tenant B''s client, written past RLS (service role), is refused by the definer mirror',
    pg_temp.xt_try('service_role', null, format($q$insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status)
      values (%L, %L, %L, 'pm', 'active')$q$, v_ta, c_b, e_pm)), 'err:42501');
  -- the same with tenant B's own active engagement of its client with that entity in place (so the mirror's own
  -- check, an engagement of the participant's tenant, would pass): the engagement trigger still refuses tenant A's row
  set local session_replication_role = replica;
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_tb, c_b, e_pm, 'pm', 'active');
  set local session_replication_role = origin;
  perform pg_temp.xt_check('N15 tenant A''s engagement of tenant B''s (already engaged) client, written past RLS, is refused by the engagement trigger',
    pg_temp.xt_try('service_role', null, format($q$insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status)
      values (%L, %L, %L, 'sc', 'active')$q$, v_ta, c_b, e_pm)), 'err:42501');
  -- manager A re-points an engagement of its own client to tenant B's client
  perform pg_temp.xt_check('N15 manager_a re-points its engagement to tenant B''s client',
    pg_temp.xt_try('authenticated', v_mgr, format($q$update public.participant_engagements set participant_id = %L where id = %L$q$, c_b, eng_a)), 'err:42501');
  perform pg_temp.xt_check('N15 manager_a updates its own engagement (no participant change)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$update public.participant_engagements set status = 'active' where id = %L$q$, eng_a)), 'rows:1');
  -- the legitimate writer: manager A engages its own client (EngagementsTab), and the mirror copies that one
  perform pg_temp.xt_check('N15 manager_a engages its own client', pg_temp.xt_try('authenticated', v_mgr,
    format($q$insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status)
      values (%L, %L, %L, 'pm', 'active')$q$, v_ta, c_a, e_pm)), 'rows:1');
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  set local role authenticated;
  insert into public.participant_engagements (tenant_id, participant_id, entity_id, service_kind, status) values (v_ta, c_a, e_pm, 'pm', 'active');
  reset role;
  perform set_config('request.jwt.claims', null, true);
  select count(*) into v_n from public.clients where tenant_id = v_to and source_participant_id = c_a;
  if v_n is distinct from 1 then
    insert into xt_fail values (format('[N15 the mirror did not copy manager A''s own engaged client into the entity''s workspace (%s rows)]', v_n));
  end if;

  -- ---- N16 V2 usign_envelopes.business_entity_id -----------------------------------------------------------------
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N16 %s starts an agreement envelope on tenant B''s entity', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.usign_envelopes (tenant_id, title, doc_type, business_entity_id, status, created_by)
        values (%L, 'XT forged', 'subcontractor_agreement', %L, 'draft', %L)$q$, v_ta, be_b, v_uid)), 'err:42501');
  end loop;
  perform pg_temp.xt_check('N16 manager_a completes the legacy envelope on tenant B''s entity with a forged sealed copy',
    pg_temp.xt_try('authenticated', v_mgr, format($q$update public.usign_envelopes set status = 'completed', sealed_document_path = 'a/forged.pdf' where id = %L$q$, env_legacy)), 'err:42501');
  select status || '|' || coalesce(file_path, '') into v_txt from public.business_entity_documents where id = doc_b;
  if v_txt is distinct from 'pending|b/real.pdf' then
    insert into xt_fail values (format('[N16 tenant B''s agreement document changed: %s]', coalesce(v_txt, '<gone>')));
  end if;
  perform pg_temp.xt_check('N16 manager_a re-points its own envelope to tenant B''s entity',
    pg_temp.xt_try('authenticated', v_mgr, format($q$update public.usign_envelopes set business_entity_id = %L where id = %L$q$, be_b, env_own)), 'err:42501');
  perform pg_temp.xt_check('N16 manager_a renames its own draft envelope',
    pg_temp.xt_try('authenticated', v_mgr, format($q$update public.usign_envelopes set title = 'XT renamed' where id = %L$q$, env_own)), 'rows:1');
  perform pg_temp.xt_check('N16 manager_a starts an envelope as someone else (created_by)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into public.usign_envelopes (tenant_id, title, doc_type, business_entity_id, status, created_by)
      values (%L, 'XT own', 'subcontractor_agreement', %L, 'draft', %L)$q$, v_ta, be_a, v_cad)), 'err:42501');
  -- the legitimate writers: EsignPrepare starts an envelope on A's own entity; once sealed, A's agreement is verified
  perform pg_temp.xt_check('N16 manager_a starts an envelope on its own entity (EsignPrepare)',
    pg_temp.xt_try('authenticated', v_mgr, format($q$insert into public.usign_envelopes (tenant_id, title, doc_type, business_entity_id, status, created_by)
      values (%L, 'XT own', 'subcontractor_agreement', %L, 'draft', %L)$q$, v_ta, be_a, v_mgr)), 'rows:1');
  insert into public.usign_envelopes (tenant_id, title, doc_type, business_entity_id, status, created_by)
  values (v_ta, 'XT own', 'subcontractor_agreement', be_a, 'draft', v_mgr) returning id into env_a;
  update public.usign_envelopes set status = 'completed', sealed_document_path = v_ta || '/usign/' || env_a || '/sealed.pdf' where id = env_a;
  select status into v_txt from public.business_entity_documents where id = doc_a;
  if v_txt is distinct from 'verified' then
    insert into xt_fail values (format('[N16 completing A''s own envelope did not verify A''s agreement (status %s)]', coalesce(v_txt, '<gone>')));
  end if;

  -- ---- N17 V6 / RT-1 notifications.user_id -------------------------------------------------------------------------
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N17 %s addresses a notification to tenant B''s manager', v_pers),
      pg_temp.xt_try(v_role, v_uid, format($q$insert into public.notifications (tenant_id, user_id, title, link)
        values (%L, %L, 'XT Payroll: action required', 'https://evil.example/login')$q$, v_ta, v_mgr_b)), 'err:42501');
  end loop;
  perform pg_temp.xt_check('N17 tenant B''s manager sees no planted notification',
    pg_temp.xt_try('authenticated', v_mgr_b, $q$select 1 from public.notifications where title = 'XT Payroll: action required'$q$), 'rows:0');
  -- the legitimate writers (notification-dispatcher, CancellationDialog, FamilyPortalTab, CarePlanUpload,
  -- ShiftCompletionWizard): a member of A notifies another login of A, or a portal login linked to A
  perform pg_temp.xt_check('N17 worker_a notifies manager_a', pg_temp.xt_try('authenticated', v_wrk,
    format($q$insert into public.notifications (tenant_id, user_id, title) values (%L, %L, 'XT ok')$q$, v_ta, v_mgr)), 'rows:1');
  perform pg_temp.xt_check('N17 manager_a notifies the family-portal login linked to A (FamilyPortalTab)', pg_temp.xt_try('authenticated', v_mgr,
    format($q$insert into public.notifications (tenant_id, user_id, title) values (%L, %L, 'XT family')$q$, v_ta, v_fam)), 'rows:1');
  perform pg_temp.xt_check('N17 manager_a notifies the client-portal login linked to A', pg_temp.xt_try('authenticated', v_mgr,
    format($q$insert into public.notifications (tenant_id, user_id, title) values (%L, %L, 'XT client')$q$, v_ta, v_cli)), 'rows:1');
  perform pg_temp.xt_check('N17 manager_a notifies the owner of a business entity registered by A (tenant-less)', pg_temp.xt_try('authenticated', v_mgr,
    format($q$insert into public.notifications (tenant_id, user_id, title) values (%L, %L, 'XT entity')$q$, v_ta, ctx ->> 'entity')), 'rows:1');
  perform pg_temp.xt_check('N17 manager_a notifies a tenant-less login with an employee row in A', pg_temp.xt_try('authenticated', v_mgr,
    format($q$insert into public.notifications (tenant_id, user_id, title) values (%L, %L, 'XT employee')$q$, v_ta, v_emp_tl)), 'rows:1');
  perform pg_temp.xt_check('N17 manager_a notifies a tenant-less login with no link to A', pg_temp.xt_try('authenticated', v_mgr,
    format($q$insert into public.notifications (tenant_id, user_id, title) values (%L, %L, 'XT stranger')$q$, v_ta, ctx ->> 'signup')), 'err:42501');

  -- ---- N18 V7 secure_messages.sender_id -----------------------------------------------------------------------------
  -- worker_a created the thread and, as createThread does, is its first participant (20261114100000: a message goes
  -- only into a thread its sender is in)
  insert into public.thread_participants (thread_id, user_id, role) values (th, v_wrk, 'owner') returning id into tp_w;
  perform pg_temp.xt_check('N18 worker_a sends as manager_a', pg_temp.xt_try('authenticated', v_wrk,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (%L, %L, %L, 'x')$q$, v_ta, th, v_mgr)), 'err:42501');
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N18 %s sends as tenant B''s manager', v_pers), pg_temp.xt_try(v_role, v_uid,
      format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (%L, %L, %L, 'x')$q$, v_ta, th, v_mgr_b)), 'err:42501');
  end loop;
  perform pg_temp.xt_check('N18 worker_a sends as itself (use-secure-messaging)', pg_temp.xt_try('authenticated', v_wrk,
    format($q$insert into public.secure_messages (tenant_id, thread_id, sender_id, encrypted_content) values (%L, %L, %L, 'x')$q$, v_ta, th, v_wrk)), 'rows:1');

  -- ---- N19 RT-3 clients.user_id / family_portal_users.user_id on UPDATE ---------------------------------------------
  perform pg_temp.xt_check('N19 manager_a hands client A''s record to tenant B''s manager', pg_temp.xt_try('authenticated', v_mgr,
    format($q$update public.clients set user_id = %L where id = %L$q$, v_mgr_b, c_a)), 'err:42501');
  perform pg_temp.xt_check('N19 manager_a hands a family-portal link of A to tenant B''s manager', pg_temp.xt_try('authenticated', v_mgr,
    format($q$update public.family_portal_users set user_id = %L where id = %L$q$, v_mgr_b, fpu)), 'err:42501');
  perform pg_temp.xt_check('N19 tenant B''s manager reads client A', pg_temp.xt_try('authenticated', v_mgr_b,
    format($q$select 1 from public.clients where id = %L$q$, c_a)), 'rows:0');
  perform pg_temp.xt_check('N19 manager_a edits client A (no login change)', pg_temp.xt_try('authenticated', v_mgr,
    format($q$update public.clients set notes = 'XT edit' where id = %L$q$, c_a)), 'rows:1');
  perform pg_temp.xt_check('N19 manager_a edits a client whose portal login has since moved to tenant B', pg_temp.xt_try('authenticated', v_mgr,
    format($q$update public.clients set notes = 'XT edit', user_id = user_id where id = %L$q$, c_legacy)), 'rows:1');
  perform pg_temp.xt_check('N19 manager_a links the family-portal row to a login of its own tenant', pg_temp.xt_try('authenticated', v_mgr,
    format($q$update public.family_portal_users set user_id = %L where id = %L$q$, v_wrk, fpu)), 'rows:1');

  -- ---- N20 thread_participants (a line table: its tenant is its thread's) ------------------------------------------
  insert into public.message_threads (tenant_id, created_by, title) values (v_tb, v_mgr_b, 'XT thread B') returning id into th_b;
  foreach v_pers in array v_personas loop
    v_uid := ctx ->> v_pers; v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
    perform pg_temp.xt_check(format('N20 %s adds itself to tenant B''s thread', v_pers), pg_temp.xt_try(v_role, v_uid,
      format($q$insert into public.thread_participants (thread_id, user_id, role) values (%L, %L, 'member')$q$, th_b, v_uid)), 'err:42501');
  end loop;
  perform pg_temp.xt_check('N20 worker_a re-points its participation to tenant B''s thread', pg_temp.xt_try('authenticated', v_wrk,
    format($q$update public.thread_participants set thread_id = %L where id = %L$q$, th_b, tp_w)), 'err:42501');
  -- the legitimate writers (use-secure-messaging): the creator adds the participants of its own thread, and a
  -- participant marks its thread read
  perform pg_temp.xt_check('N20 worker_a (the thread''s creator) adds manager_a (createThread)', pg_temp.xt_try('authenticated', v_wrk,
    format($q$insert into public.thread_participants (thread_id, user_id, role) values (%L, %L, 'member')$q$, th, v_mgr)), 'rows:1');
  perform pg_temp.xt_check('N20 worker_a marks its thread read (markRead)', pg_temp.xt_try('authenticated', v_wrk,
    format($q$update public.thread_participants set last_read_at = now() where thread_id = %L and user_id = %L$q$, th, v_wrk)), 'rows:1');
end $$;

-- C: the catalog matches the manifest
do $$
declare
  v_txt text;
  v_got text;
  v_mgr uuid := (select v from xt_ctx where k = 'manager_a');
  c_a uuid := (select v from xt_ctx where k = 'client_a');
  c_b uuid := (select v from xt_ctx where k = 'client_b');
  v_ta uuid := (select v from xt_ctx where k = 'ta');
  f regprocedure;
  j jsonb;
begin
  -- C1 the tie policies are exactly the manifest's (a dropped or an extra one shows here)
  select string_agg(x, ', ' order by x) into v_txt from (
    (select t.tbl || ':' || t.cmd x from xt_tie t
     except
     select (p.polrelid::regclass)::text || ':' || case p.polcmd when 'a' then 'INSERT' else 'UPDATE' end
       from pg_policy p where p.polname in ('same_tenant_refs_insert', 'same_tenant_refs_update'))
    union all
    (select (p.polrelid::regclass)::text || ':' || case p.polcmd when 'a' then 'INSERT' else 'UPDATE' end || ' (not in the manifest)'
       from pg_policy p where p.polname in ('same_tenant_refs_insert', 'same_tenant_refs_update')
     except
     select t.tbl || ':' || t.cmd || ' (not in the manifest)' from xt_tie t)) d;
  if v_txt is not null then
    insert into xt_fail values ('[C1 same_tenant_refs_* policies differ from the manifest: ' || v_txt || ']');
  end if;
  -- C2 shape: RESTRICTIVE, authenticated only (anon holds no write privilege on a tied table), the command its name
  -- says, WITH CHECK only
  select string_agg((p.polrelid::regclass)::text || '.' || p.polname, ', ' order by 1) into v_txt
    from pg_policy p
   where p.polname in ('same_tenant_refs_insert', 'same_tenant_refs_update')
     and (p.polpermissive or p.polqual is not null or p.polwithcheck is null
          or p.polcmd <> case p.polname when 'same_tenant_refs_insert' then 'a'::"char" else 'w'::"char" end
          or p.polroles is distinct from array['authenticated'::regrole::oid]);
  if v_txt is not null then
    insert into xt_fail values ('[C2 same_tenant_refs_* policies of the wrong shape: ' || v_txt || ']');
  end if;
  select string_agg(distinct (p.polrelid::regclass)::text, ', ') into v_txt
    from pg_policy p
   where p.polname in ('same_tenant_refs_insert', 'same_tenant_refs_update')
     and (has_table_privilege('anon', p.polrelid, 'insert') or has_table_privilege('anon', p.polrelid, 'update'));
  if v_txt is not null then
    insert into xt_fail values ('[C2 anon holds a write privilege on a tied table: ' || v_txt || ']');
  end if;
  -- C3 each tie's policy depends (pg_depend) on what its kind reads: its column; a tenant reference its parent and
  -- tenant_id (a line: its anchor); a login person_in_tenant_scope and tenant_id (or its anchor); an actor
  -- auth.uid(); a tenant id tenant_id
  select string_agg(t.tbl || ':' || t.cmd || ':' || t.col || coalesce(':' || t.types::text, ''), ', ' order by 1) into v_txt
    from xt_tie t
    join pg_policy p on p.polrelid = ('public.' || t.tbl)::regclass
                    and p.polname = case t.cmd when 'INSERT' then 'same_tenant_refs_insert' else 'same_tenant_refs_update' end
   -- (a tie on a self-reference, departments.parent_id, names its own table, which pg_depend records as one
   -- whole-table dependency that absorbs the column ones)
   where (coalesce(t.parent::regclass <> p.polrelid, true)
          and not exists (select 1 from pg_depend d join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
                           where d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.refobjid = p.polrelid and a.attname = t.col))
      or (t.kind in ('tenant', 'tenant_array')
          and not exists (select 1 from pg_depend d
                           where d.classid = 'pg_policy'::regclass and d.objid = p.oid
                             and d.refclassid = 'pg_class'::regclass and d.refobjid = t.parent::regclass))
      or (t.kind = 'person'
          and not exists (select 1 from pg_depend d
                           where d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.refclassid = 'pg_proc'::regclass
                             and d.refobjid = 'public.person_in_tenant_scope(uuid, uuid)'::regprocedure))
      or (t.kind = 'actor'
          and not exists (select 1 from pg_depend d
                           where d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.refclassid = 'pg_proc'::regclass
                             and d.refobjid = 'auth.uid()'::regprocedure))
      or (t.kind in ('tenant', 'tenant_array', 'person', 'tenant_col') and coalesce(t.parent::regclass <> p.polrelid, true)
          and not exists (select 1 from pg_depend d join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
                           where d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.refobjid = p.polrelid
                             and a.attname = coalesce(t.anchor, 'tenant_id')));
  if v_txt is not null then
    insert into xt_fail values ('[C3 ties whose policy does not read what its kind needs: ' || v_txt || ']');
  end if;
  -- C5 the guard triggers are exactly the manifest's: BEFORE UPDATE OF exactly the guarded columns, FOR EACH ROW,
  -- enabled, running tg_person_refs_guard with the row's tenant source and 'column:kind' per column
  select string_agg(x, ', ' order by x) into v_txt from (
    (select m.tbl || ':' || m.args x
       from (select t.tbl, t.tsrc || ',' || string_agg(t.col || ':' || t.kind, ',' order by t.col) args from xt_trig t group by t.tbl, t.tsrc) m
     except
     select (g.tgrelid::regclass)::text || ':' || array_to_string((regexp_split_to_array(encode(g.tgargs, 'escape'), '\\000'))[1:g.tgnargs], ',')
       from pg_trigger g
      where g.tgname = 'trg_person_refs_guard' and g.tgfoid = 'public.tg_person_refs_guard()'::regprocedure and g.tgenabled = 'O'
        and g.tgtype = 1 + 2 + 16
        and (select array_agg(a.attname::text order by a.attname) from pg_attribute a
              where a.attrelid = g.tgrelid and a.attnum = any(g.tgattr::int2[]))
            = (select array_agg(t.col order by t.col) from xt_trig t where t.tbl = (g.tgrelid::regclass)::text))
    union all
    (select (g.tgrelid::regclass)::text || ' (not in the manifest)' from pg_trigger g where g.tgname = 'trg_person_refs_guard'
     except
     select t.tbl || ' (not in the manifest)' from xt_trig t)) d;
  if v_txt is not null then
    insert into xt_fail values ('[C5 trg_person_refs_guard triggers differ from the manifest: ' || v_txt || ']');
  end if;
  -- C4 the helpers: SECURITY DEFINER, executable by authenticated and service_role, not by anon or PUBLIC
  foreach f in array array['public.ref_in_tenant(regclass, uuid, uuid)'::regprocedure,
                           'public.ref_in_tenant_of(regclass, uuid, regclass, uuid)'::regprocedure,
                           'public.person_in_tenant_scope(uuid, uuid)'::regprocedure] loop
    if not (select p.prosecdef from pg_proc p where p.oid = f)
       or not has_function_privilege('authenticated', f, 'execute')
       or not has_function_privilege('service_role', f, 'execute')
       or has_function_privilege('anon', f, 'execute')
       or exists (select 1 from pg_proc p cross join lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x
                   where p.oid = f and x.grantee = 0 and x.privilege_type = 'EXECUTE') then
      insert into xt_fail values (format('[C4 %s is not a SECURITY DEFINER helper for authenticated and service_role only]', f));
    end if;
  end loop;
  if has_function_privilege('anon', 'public.tg_person_refs_guard()', 'execute')
     or has_function_privilege('anon', 'public._tie_parent_ok(regclass)', 'execute') then
    insert into xt_fail values ('[C4 anon can execute tg_person_refs_guard or _tie_parent_ok]');
  end if;
  -- C6 the helpers are no tenant-of-any-row oracle: they refuse a relation that is not a parent in the reference map,
  -- and answer for one that is
  for v_txt in select x from unnest(array[
      format($q$select public.ref_in_tenant('public.user_roles'::regclass, %L, %L)$q$, c_b, v_ta),
      format($q$select public.ref_in_tenant('auth.users'::regclass, %L, %L)$q$, c_b, v_ta),
      format($q$select public.ref_in_tenant_of('public.user_roles'::regclass, %L, 'public.clients'::regclass, %L)$q$, c_b, c_a),
      format($q$select public.ref_in_tenant_of('public.clients'::regclass, %L, 'public.user_roles'::regclass, %L)$q$, c_b, c_a),
      -- refused before anything is read, a NULL id too
      format($q$select public.ref_in_tenant_of('public.user_roles'::regclass, null, 'public.clients'::regclass, %L)$q$, c_a),
      $q$select public.ref_in_tenant('public.user_roles'::regclass, null, null)$q$]) x loop
    v_got := pg_temp.xt_try('authenticated', v_mgr, v_txt);
    if v_got is distinct from 'err:42501' then
      insert into xt_fail values (format('[C6 a tie helper answered for a relation outside the reference map (%s): %s]', v_txt, v_got));
    end if;
  end loop;
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  set local role authenticated;
  if public.ref_in_tenant('public.clients'::regclass, c_b, v_ta) is distinct from false
     or public.ref_in_tenant('public.clients'::regclass, c_a, v_ta) is distinct from true
     or public.ref_in_tenant_of('public.clients'::regclass, c_b, 'public.clients'::regclass, c_a) is distinct from false then
    reset role;
    insert into xt_fail values ('[C6 ref_in_tenant / ref_in_tenant_of answer wrongly for a parent in the map]');
  end if;
  reset role;
  perform set_config('request.jwt.claims', null, true);
  -- person_in_tenant_scope's rule, as the tenant-less self-signup (unlinked to any tenant): the caller itself, a
  -- login of the tenant, a tenant-less login linked to it (family portal, client portal, entity membership) and
  -- NULL are in scope; another tenant's login, an unlinked tenant-less login and every login for a NULL tenant are not
  j := jsonb_build_object('signup', (select v from xt_ctx where k = 'signup'), 'worker_a', (select v from xt_ctx where k = 'worker_a'),
         'family', (select v from xt_ctx where k = 'family'), 'client', (select v from xt_ctx where k = 'client'),
         'entity', (select v from xt_ctx where k = 'entity'), 'manager_b', (select v from xt_ctx where k = 'manager_b'),
         'tb', (select v from xt_ctx where k = 'tb'));
  perform set_config('request.jwt.claims', json_build_object('sub', j ->> 'signup', 'role', 'authenticated')::text, true);
  set local role authenticated;
  select string_agg(x.k || '=' || coalesce(public.person_in_tenant_scope(x.u, x.t)::text, 'null'), ' ' order by x.o) into v_txt
    from (values (1, 'caller', (j ->> 'signup')::uuid, v_ta),
                 (2, 'worker_a', (j ->> 'worker_a')::uuid, v_ta),
                 (3, 'family', (j ->> 'family')::uuid, v_ta),
                 (4, 'client', (j ->> 'client')::uuid, v_ta),
                 (5, 'entity', (j ->> 'entity')::uuid, v_ta),
                 (6, 'null', null::uuid, v_ta),
                 (7, 'manager_b', (j ->> 'manager_b')::uuid, v_ta),
                 (8, 'family_in_b', (j ->> 'family')::uuid, (j ->> 'tb')::uuid),
                 (9, 'worker_a_no_tenant', (j ->> 'worker_a')::uuid, null::uuid)) x(o, k, u, t);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  if v_txt is distinct from 'caller=true worker_a=true family=true client=true entity=true null=true manager_b=false family_in_b=false worker_a_no_tenant=false' then
    insert into xt_fail values (format('[C6 person_in_tenant_scope answers %s]', coalesce(v_txt, '<null>')));
  end if;
  if pg_temp.xt_try('anon', null, format($q$select public.ref_in_tenant('public.clients'::regclass, %L, %L)$q$, c_b, v_ta)) is distinct from 'err:42501'
     or pg_temp.xt_try('anon', null, format($q$select public.person_in_tenant_scope(%L, %L)$q$, v_mgr, v_ta)) is distinct from 'err:42501' then
    insert into xt_fail values ('[C6 anon can call a tie helper]');
  end if;
  -- C7 the gate's parts and the reference map are not callable by clients
  if exists (select 1 from pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('client_write_tie_gaps', '_tie_gate_split', '_tie_gate_unwrap', '_tie_gate_branches', '_tie_gate_deps',
                                  '_tie_gate_negated', '_tie_reference_map')
                and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))) then
    insert into xt_fail values ('[C7 a part of the write-tie gate is callable by a client role]');
  end if;
end $$;

-- C8 (task #23, 20261112100000) the gate excuses nothing but task #10's ndis_claims rows, on any table. Untied client
-- writes are planted on every table the gate can judge - every RLS-enabled table in public (the nine below whatever
-- their RLS) and storage.objects: one permissive policy for authenticated per command (INSERT WITH CHECK (true),
-- UPDATE USING (true) WITH CHECK (true), DELETE USING (true)), with the command's grant where a task revoked it (the
-- gate judges only writes a client role holds the privilege for), after the RESTRICTIVE literally-false policies that
-- retire a command are dropped (the gate skips a retired command, so an exemption on it could not be seen). The gate
-- must list every probe, with allowed_reason NULL everywhere but on ndis_claims, where it must be #10's reason
-- exactly. So an exemption naming any other table - a dropped one put back, a new one, or #10's widened - fails here
-- even while no real row matches it. The tables the dropped #4 / #5 / #7 exemptions named are also checked by name:
-- audit_section_reviews (matched by LIKE), user_roles, user_role_history, auditor_accounts and auditor_assignments
-- (auditor_* by LIKE), subcontractor_shift_claims, shift_authorized_amounts, help_guide_misses,
-- platform_support_tickets. Planted here, rolled back with the suite.
do $$
declare
  r record;
  v_t text;
  v_txt text;
  v_n int;
  c_reason constant text := 'task #10 owns the ndis_claims policies (reported in #12, fixed there)';
  v_tables text[] := array['audit_section_reviews', 'user_roles', 'user_role_history', 'auditor_accounts',
    'auditor_assignments', 'subcontractor_shift_claims', 'shift_authorized_amounts', 'help_guide_misses',
    'platform_support_tickets'];
begin
  foreach v_t in array v_tables loop
    if to_regclass('public.' || v_t) is null then
      insert into xt_fail values (format('[C8 probe table public.%s is missing]', v_t));
    end if;
  end loop;
  create temp table xt_c8_probe on commit drop as
    select c.oid::regclass as rel, (c.oid::regclass)::text as tablename
      from pg_class c
     where (c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
            and (c.relrowsecurity or c.relname = any(v_tables)))
        or c.oid = 'storage.objects'::regclass;
  select count(*) into v_n from xt_c8_probe;
  if v_n is null or v_n < 400 then
    insert into xt_fail values (format('[C8 only %s tables to probe (every RLS-enabled public table is expected, 400+)]',
                                       coalesce(v_n::text, '<null>')));
  end if;
  for r in select pl.polrelid::regclass as rel, pl.polname
             from pg_policy pl join xt_c8_probe p on p.rel = pl.polrelid
            where not pl.polpermissive
              and pl.polroles && array[0::oid, 'authenticated'::regrole::oid]
              and (pg_get_expr(pl.polqual, pl.polrelid) = 'false' or pg_get_expr(pl.polwithcheck, pl.polrelid) = 'false') loop
    execute format('drop policy %I on %s', r.polname, r.rel);
  end loop;
  for r in select p.rel from xt_c8_probe p loop
    foreach v_t in array array['insert', 'update', 'delete'] loop
      if not has_table_privilege('authenticated', r.rel, v_t) then
        execute format('grant %s on %s to authenticated', v_t, r.rel);
      end if;
    end loop;
    execute format('create policy xt_c8_untied_probe on %s for insert to authenticated with check (true)', r.rel);
    execute format('create policy xt_c8_untied_probe_upd on %s for update to authenticated using (true) with check (true)', r.rel);
    execute format('create policy xt_c8_untied_probe_del on %s for delete to authenticated using (true)', r.rel);
  end loop;
  create temp table xt_c8_gate on commit drop as select * from public.client_write_tie_gaps();
  -- every probe is listed, for each command
  select count(*), string_agg(x.miss, ', ' order by x.miss) into v_n, v_txt
    from (select p.tablename || ' ' || cm.cmd as miss
            from xt_c8_probe p
            cross join (values ('xt_c8_untied_probe', 'INSERT'), ('xt_c8_untied_probe_upd', 'UPDATE'),
                               ('xt_c8_untied_probe_del', 'DELETE')) cm(pol, cmd)
           where not exists (select 1 from xt_c8_gate g
                              where g.tablename = p.tablename and g.policyname = cm.pol and g.cmd = cm.cmd)) x;
  if v_n is distinct from 0 then
    insert into xt_fail values (format('[C8 the gate does not list %s planted probes: %s]',
                                       coalesce(v_n::text, '<null>'), coalesce(left(v_txt, 2000), '<null>')));
  end if;
  -- no probe is excused, except on ndis_claims, where every one carries #10's reason exactly
  select string_agg(distinct coalesce(g.tablename, '<null table>') || ' ' || g.cmd || ': ' || coalesce(g.allowed_reason, '<none>'),
                    '; ') into v_txt
    from xt_c8_gate g
   where g.policyname in ('xt_c8_untied_probe', 'xt_c8_untied_probe_upd', 'xt_c8_untied_probe_del')
     and case when g.tablename = 'ndis_claims' then g.allowed_reason is distinct from c_reason
              else g.allowed_reason is not null end;
  if v_txt is not null then
    insert into xt_fail values ('[C8 the gate excuses a planted probe off ndis_claims, or not with #10''s reason on it: '
                                || left(v_txt, 2000) || ']');
  end if;
  -- the nine tables the dropped exemptions named: the planted insert is listed with no owner's reason
  select string_agg(x.t, ', ' order by x.t) into v_txt
    from unnest(v_tables) x(t)
   where to_regclass('public.' || x.t) is not null
     and not exists (select 1 from xt_c8_gate g
                      where g.tablename = x.t and g.policyname = 'xt_c8_untied_probe' and g.cmd = 'INSERT'
                        and g.allowed_reason is null);
  if v_txt is not null then
    insert into xt_fail values ('[C8 the gate does not report the planted untied insert with allowed_reason NULL on: ' || v_txt || ']');
  end if;
  select count(distinct g.tablename) into v_n from xt_c8_gate g
   where g.tablename = any(v_tables) and g.policyname = 'xt_c8_untied_probe' and g.allowed_reason is null;
  if v_n is null or v_n < cardinality(v_tables) then
    insert into xt_fail values (format('[C8 the gate reports the planted insert with allowed_reason NULL on only %s of %s tables]',
                                       coalesce(v_n::text, '<null>'), cardinality(v_tables)));
  end if;
  -- the only rows the gate excuses, planted or not, are task #10's, on ndis_claims
  select string_agg(distinct coalesce(g.tablename, '<null table>') || ': ' || g.allowed_reason, '; ') into v_txt
    from xt_c8_gate g
   where g.allowed_reason is not null
     and (g.tablename is distinct from 'ndis_claims' or g.allowed_reason is distinct from c_reason);
  if v_txt is not null then
    insert into xt_fail values ('[C8 the gate excuses rows with a reason other than task #10''s on ndis_claims: ' || left(v_txt, 2000) || ']');
  end if;
end $$;

-- report: every failure recorded above, through one NULL-safe accumulator
do $$
declare
  r record;
  fails text := '';
  v_n int;
begin
  select count(*) into v_n from xt_res;
  for r in select msg from xt_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[cross_tenant_write_ties_regression.sql:2765 failure (message had a NULL part)]');
  end loop;
  if v_n is null or v_n < 15000 then
    fails := fails || coalesce(format('[G ran only %s probes] ', v_n), '[cross_tenant_write_ties_regression.sql:2768 failure (message had a NULL part)]');
  end if;
  select count(*) into v_n from xt_tres;
  if v_n is null or v_n < 4000 then
    fails := fails || coalesce(format('[T ran only %s probes] ', v_n), '[cross_tenant_write_ties_regression.sql:2772 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'cross-tenant write ties regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'cross-tenant write ties regression PASS (G: % ties, % probes; T: % guarded columns, % probes; N1-N20; C1-C8)',
    (select count(*) from xt_tie), (select count(*) from xt_res), (select count(*) from xt_trig), (select count(*) from xt_tres);
end $$;

rollback;
