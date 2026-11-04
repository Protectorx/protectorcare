-- 20261029150000_cross_tenant_write_ties: every write a client role (anon, authenticated) can make through RLS is
-- tied to the caller's own tenant - the row's tenant_id and every reference it carries. Runs in CI against a database
-- built from migrations; everything is rolled back.
--
-- Personas (fixtures below): anon; a tenant-less self-signup; a family-portal login and a client-portal login of
-- tenant A (both tenant-less, as portal-invite leaves them); a partner of tenant A; the owner of business entity E
-- (registered under tenant A; a tenant-less provider login); worker A (employee row in A); manager A; company_admin A;
-- a PRTCAS operator (company_admin of the platform tenant); an auditor assigned to tenant A. Tenant B has its own
-- manager, worker, client, employee, entity and rows of every referenced table.
--
-- Pins:
--   G   every restrictive same_tenant_refs_* tie (the manifest below = the gate's list the migration was generated
--       from), for INSERT and UPDATE, as every persona, run with triggers off so the outcome is the RLS decision alone
--       (RLS refuses with 42501 before NOT NULL / CHECK / unique constraints run): the row with its own tenant's
--       reference (for a person: another login of tenant A, or the caller) passes RLS for at least one persona - the
--       legitimate writers the policies admit - and for every persona the same row with tenant B's reference is
--       refused; for a persona whose own-tenant write passed, by RLS itself (42501), which can only be the tie.
--   N1  BYP-3 profile_change_requests: no persona files a request into tenant B or for B's employee; worker A files
--       one for its own employee row (WorkerPortal), the company_admin who manages requests may too, no one else
--   N2  BYP-7 worker_referrals: no persona files into tenant B or as someone else (the company_admin managing
--       referrals may); members of tenant A file into their own tenant (WorkerPortal); the admins' status change
--       (Referrals.tsx) still works
--   N3  BYP-4 family_verification_attempts: no client inserts (the future-dated lockout row is refused for everyone,
--       anon included); the service role (family-verify) still records attempts; no client insert grant or
--       permissive insert policy is left
--   N4  tenants: no persona creates a tenant (any plan); the service role (atomic-onboard) still does
--   N5  profiles: a login whose profile was cascaded away cannot recreate it in tenant B, may recreate it tenant-less;
--       no persona inserts a profile for another login; handle_new_user still creates a new login's profile
--   N6  notifications: worker A and a tenant-less family login still mark their own notifications read
--       (NotificationCenter, mobile portals); neither can move one to tenant B or hand it to B's manager; no other
--       persona can touch worker A's
--   N7  BYP-5 pm_payment_batches / pm_invoice_intake / pm_payment_batch_items: no persona inserts, re-points or
--       deletes (into tenant B or its own); the entity owner, company_admin A and manager A still read them; the
--       definer RPCs still write (create_pm_invoice_intake, reject_pm_invoice_intake, create_pm_payment_batch) and
--       create_pm_payment_batch still refuses a non-member
--   N8  BYP-5 business_entity_documents: the entity owner still saves (insert without tenant_id, update) as
--       OnboardingForm does and manager A still verifies (SubcontractorReviewDialog); no persona writes a document of
--       entity A stamped tenant B, and the owner cannot re-point one to tenant B
--   N9  BYP-9 storage qualification-documents: worker A uploads under its tenant and employee folder, manager A under
--       its tenant (QualificationDialog); no persona uploads under tenant B's prefix
--   N10-N14  payments (B's invoice), invoice_line_items (B's weekly invoice), budget_ledger (B's bucket, client, shift,
--       invoice), client_attendance (B's shift), client_shifts (B's client; re-point to B's client or care plan): every
--       persona is refused; the legitimate writers still write as their src/ call sites do (PartialPaymentDialog,
--       CreateInvoiceDialog, funding-engine commit/spend, AttendanceTab, WorkerPortal check-in, booking a shift,
--       linking its care plan)
--   C   catalog: the same_tenant_refs_* policies are exactly the manifest's, RESTRICTIVE, for anon and authenticated,
--       WITH CHECK only, and each depends (pg_depend) on its column, its parent and tenant_id (or its anchor); the
--       tie helpers are SECURITY DEFINER and callable by the client roles, the gate's parts are not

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

-- the ties 20261029150000 section 3 created (table, command, column, parent, tenant|person, anchor of a line table)
create temp table xt_tie (tbl text, cmd text, col text, parent text, kind text, anchor text) on commit drop;
insert into xt_tie values
  ('aged_care_claims', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('aged_care_claims', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('agent_actions', 'INSERT', 'agent_id', 'public.agents', 'tenant', null),
  ('agent_actions', 'INSERT', 'session_id', 'public.agent_sessions', 'tenant', null),
  ('agent_approvals', 'INSERT', 'agent_id', 'public.agents', 'tenant', null),
  ('agent_approvals', 'INSERT', 'plan_id', 'public.agent_plans', 'tenant', null),
  ('agent_approvals', 'INSERT', 'reviewed_by', 'public.profiles', 'person', null),
  ('agent_approvals', 'UPDATE', 'agent_id', 'public.agents', 'tenant', null),
  ('agent_approvals', 'UPDATE', 'plan_id', 'public.agent_plans', 'tenant', null),
  ('agent_memory', 'INSERT', 'agent_id', 'public.agents', 'tenant', null),
  ('agent_memory', 'UPDATE', 'agent_id', 'public.agents', 'tenant', null),
  ('agent_messages', 'INSERT', 'from_agent_id', 'public.agents', 'tenant', null),
  ('agent_messages', 'INSERT', 'to_agent_id', 'public.agents', 'tenant', null),
  ('agent_plans', 'INSERT', 'agent_id', 'public.agents', 'tenant', null),
  ('agent_plans', 'UPDATE', 'agent_id', 'public.agents', 'tenant', null),
  ('agent_scores', 'INSERT', 'agent_id', 'public.agents', 'tenant', null),
  ('agent_usage_logs', 'INSERT', 'agent_id', 'public.agents', 'tenant', null),
  ('agents', 'INSERT', 'created_by', 'public.profiles', 'person', null),
  ('applicants', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('applicants', 'INSERT', 'job_position_id', 'public.job_positions', 'tenant', null),
  ('applicants', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('applicants', 'UPDATE', 'job_position_id', 'public.job_positions', 'tenant', null),
  ('appraisals', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('appraisals', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('attendances', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('attendances', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('audit_results', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('bank_accounts', 'INSERT', 'basiq_connection_id', 'public.basiq_connections', 'tenant', null),
  ('bank_accounts', 'UPDATE', 'basiq_connection_id', 'public.basiq_connections', 'tenant', null),
  ('bank_import_logs', 'INSERT', 'bank_account_id', 'public.bank_accounts', 'tenant', null),
  ('bank_import_logs', 'UPDATE', 'bank_account_id', 'public.bank_accounts', 'tenant', null),
  ('bank_sync_logs', 'INSERT', 'bank_account_id', 'public.bank_accounts', 'tenant', null),
  ('bank_sync_logs', 'INSERT', 'basiq_connection_id', 'public.basiq_connections', 'tenant', null),
  ('bank_sync_logs', 'UPDATE', 'bank_account_id', 'public.bank_accounts', 'tenant', null),
  ('bank_sync_logs', 'UPDATE', 'basiq_connection_id', 'public.basiq_connections', 'tenant', null),
  ('bank_transactions', 'INSERT', 'bank_account_id', 'public.bank_accounts', 'tenant', null),
  ('bank_transactions', 'INSERT', 'matched_invoice_id', 'public.invoices', 'tenant', null),
  ('bank_transactions', 'INSERT', 'matched_payment_id', 'public.payments', 'tenant', null),
  ('bank_transactions', 'UPDATE', 'bank_account_id', 'public.bank_accounts', 'tenant', null),
  ('bank_transactions', 'UPDATE', 'matched_invoice_id', 'public.invoices', 'tenant', null),
  ('bank_transactions', 'UPDATE', 'matched_payment_id', 'public.payments', 'tenant', null),
  ('behaviour_support_plans', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('behaviour_support_plans', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('bill_of_materials', 'INSERT', 'product_id', 'public.products', 'tenant', null),
  ('bill_of_materials', 'UPDATE', 'product_id', 'public.products', 'tenant', null),
  ('bom_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'bom_id'),
  ('bom_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'bom_id'),
  ('bookings', 'INSERT', 'appointment_type_id', 'public.appointment_types', 'tenant', null),
  ('bookings', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('bookings', 'UPDATE', 'appointment_type_id', 'public.appointment_types', 'tenant', null),
  ('bookings', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('budget_ledger', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('budget_ledger', 'INSERT', 'funding_bucket_id', 'public.funding_buckets', 'tenant', null),
  ('budget_ledger', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null),
  ('budget_ledger', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('business_entity_documents', 'INSERT', 'entity_id', 'public.business_entities', 'tenant', null),
  ('business_entity_documents', 'UPDATE', 'entity_id', 'public.business_entities', 'tenant', null),
  ('call_logs', 'INSERT', 'contact_id', 'public.partners', 'tenant', null),
  ('call_logs', 'INSERT', 'deal_id', 'public.crm_deals', 'tenant', null),
  ('call_logs', 'UPDATE', 'contact_id', 'public.partners', 'tenant', null),
  ('call_logs', 'UPDATE', 'deal_id', 'public.crm_deals', 'tenant', null),
  ('campaign_contacts', 'INSERT', 'partner_id', 'public.partners', 'tenant', 'campaign_id'),
  ('campaign_contacts', 'UPDATE', 'partner_id', 'public.partners', 'tenant', 'campaign_id'),
  ('cancellation_pay_items', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('cancellation_pay_items', 'INSERT', 'fill_shift_id', 'public.client_shifts', 'tenant', null),
  ('cancellation_pay_items', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('cancellation_pay_items', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('cancellation_pay_items', 'UPDATE', 'fill_shift_id', 'public.client_shifts', 'tenant', null),
  ('cancellation_pay_items', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('care_minute_entries', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('care_minute_entries', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('care_plan_goals', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('care_plan_goals', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('care_plan_supports', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('care_plan_supports', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('care_plans', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('care_plans', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('carer_skills', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('carer_skills', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('cart_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'cart_id'),
  ('cart_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'cart_id'),
  ('carts', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('carts', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('chat_messages', 'INSERT', 'session_id', 'public.chat_sessions', 'tenant', null),
  ('chat_messages', 'UPDATE', 'session_id', 'public.chat_sessions', 'tenant', null),
  ('childcare_acecqa_assessments', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_attendance', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_attendance', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null),
  ('childcare_attendance', 'INSERT', 'kiosk_device_id', 'public.childcare_kiosk_devices', 'tenant', null),
  ('childcare_attendance', 'INSERT', 'room_id', 'public.childcare_rooms', 'tenant', null),
  ('childcare_attendance', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_attendance', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null),
  ('childcare_attendance', 'UPDATE', 'kiosk_device_id', 'public.childcare_kiosk_devices', 'tenant', null),
  ('childcare_attendance', 'UPDATE', 'room_id', 'public.childcare_rooms', 'tenant', null),
  ('childcare_bookings', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_bookings', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null),
  ('childcare_bookings', 'INSERT', 'room_id', 'public.childcare_rooms', 'tenant', null),
  ('childcare_bookings', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_bookings', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null),
  ('childcare_bookings', 'UPDATE', 'room_id', 'public.childcare_rooms', 'tenant', null),
  ('childcare_child_health_records', 'INSERT', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null),
  ('childcare_child_health_records', 'UPDATE', 'enrolment_id', 'public.childcare_enrolments', 'tenant', null),
  ('childcare_enrolments', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_enrolments', 'INSERT', 'guardian_id', 'public.childcare_guardians', 'tenant', null),
  ('childcare_enrolments', 'INSERT', 'room_id', 'public.childcare_rooms', 'tenant', null),
  ('childcare_enrolments', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_enrolments', 'UPDATE', 'guardian_id', 'public.childcare_guardians', 'tenant', null),
  ('childcare_enrolments', 'UPDATE', 'room_id', 'public.childcare_rooms', 'tenant', null),
  ('childcare_kiosk_devices', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_kiosk_devices', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_nqf_quality_areas', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_nqf_quality_areas', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_qip_actions', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_qip_actions', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_rooms', 'INSERT', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('childcare_rooms', 'UPDATE', 'centre_id', 'public.childcare_centres', 'tenant', null),
  ('client_allergies', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_allergies', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_assignments', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_assignments', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('client_assignments', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_assignments', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('client_attendance', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_attendance', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('client_attendance', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('client_attendance', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_attendance', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('client_attendance', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('client_clinical_conflicts', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_clinical_conflicts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_clinical_profile', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_clinical_profile', 'INSERT', 'epoa_contact_id', 'public.client_contacts', 'tenant', null),
  ('client_clinical_profile', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_clinical_profile', 'UPDATE', 'epoa_contact_id', 'public.client_contacts', 'tenant', null),
  ('client_conditions', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_conditions', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_consents', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_consents', 'INSERT', 'supersedes', 'public.client_consents', 'tenant', null),
  ('client_contacts', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_contacts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_documents', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_documents', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_notes', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_notes', 'INSERT', 'related_goal_id', 'public.care_plan_goals', 'tenant', null),
  ('client_notes', 'INSERT', 'sc_billing_entry_id', 'public.coordinator_billing_entries', 'tenant', null),
  ('client_notes', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('client_notes', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_notes', 'UPDATE', 'related_goal_id', 'public.care_plan_goals', 'tenant', null),
  ('client_notes', 'UPDATE', 'sc_billing_entry_id', 'public.coordinator_billing_entries', 'tenant', null),
  ('client_notes', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('client_shifts', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('client_shifts', 'INSERT', 'checklist_id', 'public.compliance_checklists', 'tenant', null),
  ('client_shifts', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('client_shifts', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('client_shifts', 'INSERT', 'location_id', 'public.locations', 'tenant', null),
  ('client_shifts', 'INSERT', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null),
  ('client_shifts', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('client_shifts', 'UPDATE', 'checklist_id', 'public.compliance_checklists', 'tenant', null),
  ('client_shifts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('client_shifts', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('client_shifts', 'UPDATE', 'location_id', 'public.locations', 'tenant', null),
  ('client_shifts', 'UPDATE', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null),
  ('clients', 'INSERT', 'location_id', 'public.locations', 'tenant', null),
  ('clients', 'INSERT', 'user_id', 'public.profiles', 'person', null),
  ('clients', 'UPDATE', 'location_id', 'public.locations', 'tenant', null),
  ('clinical_appointments', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('clinical_appointments', 'INSERT', 'escort_shift_id', 'public.client_shifts', 'tenant', null),
  ('clinical_appointments', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('clinical_appointments', 'UPDATE', 'escort_shift_id', 'public.client_shifts', 'tenant', null),
  ('compliance_checklist_items', 'INSERT', 'checklist_id', 'public.compliance_checklists', 'tenant', null),
  ('compliance_checklist_items', 'UPDATE', 'checklist_id', 'public.compliance_checklists', 'tenant', null),
  ('compliance_escalations', 'INSERT', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('compliance_escalations', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('compliance_escalations', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('compliance_escalations', 'UPDATE', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('compliance_escalations', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('compliance_escalations', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('coordinator_billing_entries', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('coordinator_billing_entries', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null),
  ('coordinator_billing_entries', 'INSERT', 'session_id', 'public.coordinator_sessions', 'tenant', null),
  ('coordinator_billing_entries', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('coordinator_billing_entries', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null),
  ('coordinator_billing_entries', 'UPDATE', 'session_id', 'public.coordinator_sessions', 'tenant', null),
  ('coordinator_sessions', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('coordinator_sessions', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('crm_activities', 'INSERT', 'created_by', 'public.profiles', 'person', null),
  ('crm_activities', 'INSERT', 'deal_id', 'public.crm_deals', 'tenant', null),
  ('crm_contacts', 'INSERT', 'created_by', 'public.profiles', 'person', null),
  ('crm_deals', 'INSERT', 'assigned_to', 'public.profiles', 'person', null),
  ('crm_deals', 'INSERT', 'contact_id', 'public.crm_contacts', 'tenant', null),
  ('crm_deals', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('crm_deals', 'UPDATE', 'contact_id', 'public.crm_contacts', 'tenant', null),
  ('crm_deals', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('departments', 'INSERT', 'parent_id', 'public.departments', 'tenant', null),
  ('departments', 'UPDATE', 'parent_id', 'public.departments', 'tenant', null),
  ('document_compliance', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('document_compliance', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('document_folders', 'INSERT', 'parent_id', 'public.document_folders', 'tenant', null),
  ('document_folders', 'UPDATE', 'parent_id', 'public.document_folders', 'tenant', null),
  ('email_logs', 'INSERT', 'campaign_id', 'public.email_campaigns', 'tenant', null),
  ('email_logs', 'UPDATE', 'campaign_id', 'public.email_campaigns', 'tenant', null),
  ('emar_records', 'INSERT', 'administered_by', 'public.profiles', 'person', null),
  ('emar_records', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('emar_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('emar_records', 'INSERT', 'medication_id', 'public.medications', 'tenant', null),
  ('emar_records', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('emar_records', 'INSERT', 'witness_employee_id', 'public.employees', 'tenant', null),
  ('emar_records', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('emar_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('emar_records', 'UPDATE', 'medication_id', 'public.medications', 'tenant', null),
  ('emar_records', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('emar_records', 'UPDATE', 'witness_employee_id', 'public.employees', 'tenant', null),
  ('employee_qualifications', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('employee_qualifications', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('employees', 'INSERT', 'department_id', 'public.departments', 'tenant', null),
  ('employees', 'INSERT', 'location_id', 'public.locations', 'tenant', null),
  ('employees', 'INSERT', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null),
  ('employees', 'INSERT', 'user_id', 'public.profiles', 'person', null),
  ('employees', 'UPDATE', 'department_id', 'public.departments', 'tenant', null),
  ('employees', 'UPDATE', 'location_id', 'public.locations', 'tenant', null),
  ('employees', 'UPDATE', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null),
  ('engineering_changes', 'INSERT', 'product_id', 'public.products', 'tenant', null),
  ('engineering_changes', 'UPDATE', 'product_id', 'public.products', 'tenant', null),
  ('enrollments', 'INSERT', 'course_id', 'public.courses', 'tenant', null),
  ('enrollments', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('enrollments', 'INSERT', 'user_id', 'public.profiles', 'person', null),
  ('enrollments', 'UPDATE', 'course_id', 'public.courses', 'tenant', null),
  ('enrollments', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('error_logs', 'INSERT', 'user_id', 'public.profiles', 'person', null),
  ('event_registrations', 'INSERT', 'event_id', 'public.events', 'tenant', null),
  ('event_registrations', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('event_registrations', 'UPDATE', 'event_id', 'public.events', 'tenant', null),
  ('event_registrations', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('expenses', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('expenses', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('family_portal_feedback', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('family_portal_feedback', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('family_portal_feedback', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('family_portal_feedback', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('family_portal_users', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('family_portal_users', 'INSERT', 'guardian_id', 'public.childcare_guardians', 'tenant', null),
  ('family_portal_users', 'INSERT', 'user_id', 'public.profiles', 'person', null),
  ('family_portal_users', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('family_portal_users', 'UPDATE', 'guardian_id', 'public.childcare_guardians', 'tenant', null),
  ('field_tasks', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('field_tasks', 'INSERT', 'project_id', 'public.projects', 'tenant', null),
  ('field_tasks', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('field_tasks', 'UPDATE', 'project_id', 'public.projects', 'tenant', null),
  ('forum_replies', 'INSERT', 'topic_id', 'public.forum_topics', 'tenant', null),
  ('forum_replies', 'UPDATE', 'topic_id', 'public.forum_topics', 'tenant', null),
  ('funding_buckets', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('funding_buckets', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('funding_buckets', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('funding_buckets', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('funding_periods', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('funding_periods', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('funding_periods', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('funding_periods', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('geofence_violations', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('geofence_violations', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('geofence_violations', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('geofence_violations', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('geofence_violations', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('geofence_violations', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('incidents', 'INSERT', 'assigned_to', 'public.employees', 'tenant', null),
  ('incidents', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('incidents', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('incidents', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('incidents', 'INSERT', 'engagement_classification_id', 'public.engagement_classifications', 'tenant', null),
  ('incidents', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('incidents', 'INSERT', 'source_compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('incidents', 'INSERT', 'source_submission_id', 'public.form_submissions', 'tenant', null),
  ('incidents', 'UPDATE', 'assigned_to', 'public.employees', 'tenant', null),
  ('incidents', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('incidents', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('incidents', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('incidents', 'UPDATE', 'engagement_classification_id', 'public.engagement_classifications', 'tenant', null),
  ('incidents', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('incidents', 'UPDATE', 'source_compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('incidents', 'UPDATE', 'source_submission_id', 'public.form_submissions', 'tenant', null),
  ('invoice_adjustments', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null),
  ('invoice_adjustments', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null),
  ('invoice_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'invoice_id'),
  ('invoice_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'invoice_id'),
  ('invoice_line_items', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null),
  ('invoice_line_items', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('invoice_line_items', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null),
  ('invoice_line_items', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('invoices', 'INSERT', 'billing_client_id', 'public.clients', 'tenant', null),
  ('invoices', 'INSERT', 'contact_id', 'public.crm_contacts', 'tenant', null),
  ('invoices', 'INSERT', 'created_by', 'public.profiles', 'person', null),
  ('invoices', 'INSERT', 'engagement_classification_id', 'public.engagement_classifications', 'tenant', null),
  ('invoices', 'INSERT', 'guardian_id', 'public.childcare_guardians', 'tenant', null),
  ('invoices', 'INSERT', 'order_id', 'public.sales_orders', 'tenant', null),
  ('invoices', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('invoices', 'UPDATE', 'billing_client_id', 'public.clients', 'tenant', null),
  ('invoices', 'UPDATE', 'contact_id', 'public.crm_contacts', 'tenant', null),
  ('invoices', 'UPDATE', 'engagement_classification_id', 'public.engagement_classifications', 'tenant', null),
  ('invoices', 'UPDATE', 'guardian_id', 'public.childcare_guardians', 'tenant', null),
  ('invoices', 'UPDATE', 'order_id', 'public.sales_orders', 'tenant', null),
  ('invoices', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('km_reimbursements', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('km_reimbursements', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('km_reimbursements', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null),
  ('km_reimbursements', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('km_reimbursements', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('km_reimbursements', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('km_reimbursements', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null),
  ('km_reimbursements', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('leads', 'INSERT', 'converted_deal_id', 'public.crm_deals', 'tenant', null),
  ('leads', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('leads', 'UPDATE', 'converted_deal_id', 'public.crm_deals', 'tenant', null),
  ('leads', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('leave_requests', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('leave_requests', 'INSERT', 'reviewed_by', 'public.profiles', 'person', null),
  ('leave_requests', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('maintenance_requests', 'INSERT', 'equipment_id', 'public.equipment', 'tenant', null),
  ('maintenance_requests', 'UPDATE', 'equipment_id', 'public.equipment', 'tenant', null),
  ('manufacturing_orders', 'INSERT', 'bom_id', 'public.bill_of_materials', 'tenant', null),
  ('manufacturing_orders', 'INSERT', 'product_id', 'public.products', 'tenant', null),
  ('manufacturing_orders', 'UPDATE', 'bom_id', 'public.bill_of_materials', 'tenant', null),
  ('manufacturing_orders', 'UPDATE', 'product_id', 'public.products', 'tenant', null),
  ('medications', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('medications', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('message_threads', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('message_threads', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('message_threads', 'INSERT', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null),
  ('message_threads', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('message_threads', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('message_threads', 'UPDATE', 'subcontractor_entity_id', 'public.business_entities', 'tenant', null),
  ('ndis_funding_categories', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('ndis_funding_categories', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('ndis_service_bookings', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('ndis_service_bookings', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('ndis_service_bookings', 'INSERT', 'provider_id', 'public.partners', 'tenant', null),
  ('ndis_service_bookings', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('ndis_service_bookings', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('ndis_service_bookings', 'UPDATE', 'provider_id', 'public.partners', 'tenant', null),
  ('participant_engagements', 'INSERT', 'entity_id', 'public.business_entities', 'tenant', null),
  ('participant_engagements', 'UPDATE', 'entity_id', 'public.business_entities', 'tenant', null),
  ('payments', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null),
  ('payments', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null),
  ('payroll_entries', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('payroll_entries', 'INSERT', 'payroll_run_id', 'public.payroll_runs', 'tenant', null),
  ('payroll_entries', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('payroll_entries', 'UPDATE', 'payroll_run_id', 'public.payroll_runs', 'tenant', null),
  ('payroll_payment_batches', 'INSERT', 'bank_session_id', 'public.payroll_bank_sessions', 'tenant', null),
  ('payroll_payment_batches', 'UPDATE', 'bank_session_id', 'public.payroll_bank_sessions', 'tenant', null),
  ('payslips', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('payslips', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('planning_slots', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('planning_slots', 'INSERT', 'project_id', 'public.projects', 'tenant', null),
  ('planning_slots', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('planning_slots', 'UPDATE', 'project_id', 'public.projects', 'tenant', null),
  ('portal_requests', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('portal_requests', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('pos_order_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'order_id'),
  ('pos_order_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'order_id'),
  ('pos_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('pos_orders', 'INSERT', 'session_id', 'public.pos_sessions', 'tenant', null),
  ('pos_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('pos_orders', 'UPDATE', 'session_id', 'public.pos_sessions', 'tenant', null),
  ('print_jobs', 'INSERT', 'user_id', 'public.profiles', 'person', null),
  ('privacy_complaints', 'INSERT', 'breach_id', 'public.data_breach_assessments', 'tenant', null),
  ('privacy_complaints', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('privacy_complaints', 'UPDATE', 'breach_id', 'public.data_breach_assessments', 'tenant', null),
  ('privacy_complaints', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('profile_change_requests', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('profile_change_requests', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('projects', 'INSERT', 'created_by', 'public.profiles', 'person', null),
  ('purchase_order_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'order_id'),
  ('purchase_order_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'order_id'),
  ('purchase_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('purchase_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('quality_alerts', 'INSERT', 'product_id', 'public.products', 'tenant', null),
  ('quality_alerts', 'UPDATE', 'product_id', 'public.products', 'tenant', null),
  ('quality_checks', 'INSERT', 'product_id', 'public.products', 'tenant', null),
  ('quality_checks', 'UPDATE', 'product_id', 'public.products', 'tenant', null),
  ('reconciliations', 'INSERT', 'bank_transaction_id', 'public.bank_transactions', 'tenant', null),
  ('reconciliations', 'INSERT', 'linked_invoice_id', 'public.invoices', 'tenant', null),
  ('reconciliations', 'INSERT', 'linked_payment_id', 'public.payments', 'tenant', null),
  ('reconciliations', 'UPDATE', 'bank_transaction_id', 'public.bank_transactions', 'tenant', null),
  ('reconciliations', 'UPDATE', 'linked_invoice_id', 'public.invoices', 'tenant', null),
  ('reconciliations', 'UPDATE', 'linked_payment_id', 'public.payments', 'tenant', null),
  ('referrals', 'INSERT', 'job_position_id', 'public.job_positions', 'tenant', null),
  ('referrals', 'INSERT', 'referred_by', 'public.employees', 'tenant', null),
  ('referrals', 'UPDATE', 'job_position_id', 'public.job_positions', 'tenant', null),
  ('referrals', 'UPDATE', 'referred_by', 'public.employees', 'tenant', null),
  ('regulatory_notifications', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('regulatory_notifications', 'UPDATE', 'incident_id', 'public.incidents', 'tenant', null),
  ('rental_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('rental_orders', 'INSERT', 'product_id', 'public.products', 'tenant', null),
  ('rental_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('rental_orders', 'UPDATE', 'product_id', 'public.products', 'tenant', null),
  ('reorder_rules', 'INSERT', 'product_id', 'public.products', 'tenant', null),
  ('reorder_rules', 'INSERT', 'vendor_id', 'public.partners', 'tenant', null),
  ('reorder_rules', 'UPDATE', 'product_id', 'public.products', 'tenant', null),
  ('reorder_rules', 'UPDATE', 'vendor_id', 'public.partners', 'tenant', null),
  ('repair_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('repair_orders', 'INSERT', 'product_id', 'public.products', 'tenant', null),
  ('repair_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('repair_orders', 'UPDATE', 'product_id', 'public.products', 'tenant', null),
  ('resident_details', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('resident_details', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('restaurant_tables', 'INSERT', 'current_order_id', 'public.pos_orders', 'tenant', null),
  ('restaurant_tables', 'UPDATE', 'current_order_id', 'public.pos_orders', 'tenant', null),
  ('restrictive_practice_authorisations', 'INSERT', 'bsp_id', 'public.behaviour_support_plans', 'tenant', null),
  ('restrictive_practice_authorisations', 'UPDATE', 'bsp_id', 'public.behaviour_support_plans', 'tenant', null),
  ('restrictive_practice_uses', 'INSERT', 'authorisation_id', 'public.restrictive_practice_authorisations', 'tenant', null),
  ('restrictive_practice_uses', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('roster_template_shifts', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('roster_template_shifts', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('roster_template_shifts', 'INSERT', 'template_id', 'public.roster_templates', 'tenant', null),
  ('roster_template_shifts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('roster_template_shifts', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('roster_template_shifts', 'UPDATE', 'template_id', 'public.roster_templates', 'tenant', null),
  ('sales_order_items', 'INSERT', 'product_id', 'public.products', 'tenant', 'order_id'),
  ('sales_order_items', 'UPDATE', 'product_id', 'public.products', 'tenant', 'order_id'),
  ('sales_orders', 'INSERT', 'contact_id', 'public.crm_contacts', 'tenant', null),
  ('sales_orders', 'INSERT', 'created_by', 'public.profiles', 'person', null),
  ('sales_orders', 'INSERT', 'deal_id', 'public.crm_deals', 'tenant', null),
  ('sales_orders', 'INSERT', 'invoice_id', 'public.invoices', 'tenant', null),
  ('sales_orders', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('sales_orders', 'UPDATE', 'contact_id', 'public.crm_contacts', 'tenant', null),
  ('sales_orders', 'UPDATE', 'deal_id', 'public.crm_deals', 'tenant', null),
  ('sales_orders', 'UPDATE', 'invoice_id', 'public.invoices', 'tenant', null),
  ('sales_orders', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('sc_recommendations', 'INSERT', 'entity_id', 'public.business_entities', 'tenant', null),
  ('sc_recommendations', 'UPDATE', 'entity_id', 'public.business_entities', 'tenant', null),
  ('schads_worker_mapping', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('schads_worker_mapping', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('screening_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('screening_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('secure_messages', 'INSERT', 'thread_id', 'public.message_threads', 'tenant', null),
  ('secure_messages', 'UPDATE', 'thread_id', 'public.message_threads', 'tenant', null),
  ('service_change_requests', 'INSERT', 'approval_instance_id', 'public.approval_instances', 'tenant', null),
  ('service_change_requests', 'INSERT', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('service_change_requests', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('service_change_requests', 'UPDATE', 'approval_instance_id', 'public.approval_instances', 'tenant', null),
  ('service_change_requests', 'UPDATE', 'care_plan_id', 'public.care_plans', 'tenant', null),
  ('service_change_requests', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('service_records', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('service_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('service_records', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('service_records', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('service_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('service_records', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_alerts', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('shift_alerts', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_alerts', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_alerts', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('shift_alerts', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_alerts', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_bids', 'INSERT', 'bidder_employee_id', 'public.employees', 'tenant', null),
  ('shift_bids', 'INSERT', 'original_employee_id', 'public.employees', 'tenant', null),
  ('shift_bids', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_bids', 'UPDATE', 'bidder_employee_id', 'public.employees', 'tenant', null),
  ('shift_bids', 'UPDATE', 'original_employee_id', 'public.employees', 'tenant', null),
  ('shift_bids', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_cancellations', 'INSERT', 'claim_id', 'public.ndis_claims', 'tenant', null),
  ('shift_cancellations', 'INSERT', 'fill_shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_cancellations', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_cancellations', 'UPDATE', 'claim_id', 'public.ndis_claims', 'tenant', null),
  ('shift_cancellations', 'UPDATE', 'fill_shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_cancellations', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_change_notifications', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_change_notifications', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_compliance_records', 'INSERT', 'checklist_id', 'public.compliance_checklists', 'tenant', null),
  ('shift_compliance_records', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('shift_compliance_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_compliance_records', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_compliance_records', 'UPDATE', 'checklist_id', 'public.compliance_checklists', 'tenant', null),
  ('shift_compliance_records', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('shift_compliance_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_compliance_records', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_compliance_responses', 'INSERT', 'checklist_item_id', 'public.compliance_checklist_items', 'tenant', null),
  ('shift_compliance_responses', 'INSERT', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('shift_compliance_responses', 'UPDATE', 'checklist_item_id', 'public.compliance_checklist_items', 'tenant', null),
  ('shift_compliance_responses', 'UPDATE', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('shift_cost_estimates', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_cost_estimates', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_cost_estimates', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_cost_estimates', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_notes', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('shift_notes', 'INSERT', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('shift_notes', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_notes', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_notes', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('shift_notes', 'UPDATE', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('shift_notes', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_notes', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_offers', 'INSERT', 'offered_to_employee_id', 'public.employees', 'tenant', null),
  ('shift_offers', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_offers', 'UPDATE', 'offered_to_employee_id', 'public.employees', 'tenant', null),
  ('shift_offers', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_pay', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_pay', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_pay', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('shift_pay', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_service_entries', 'INSERT', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('shift_service_entries', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('shift_service_entries', 'UPDATE', 'compliance_record_id', 'public.shift_compliance_records', 'tenant', null),
  ('shift_service_entries', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('sil_absences', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('sil_absences', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_absences', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('sil_absences', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_coverage_shifts', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('sil_coverage_shifts', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_coverage_shifts', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('sil_coverage_shifts', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_handovers', 'INSERT', 'from_coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null),
  ('sil_handovers', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_handovers', 'INSERT', 'to_coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null),
  ('sil_handovers', 'UPDATE', 'from_coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null),
  ('sil_handovers', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_handovers', 'UPDATE', 'to_coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null),
  ('sil_reconciliation_lines', 'INSERT', 'claim_id', 'public.ndis_claims', 'tenant', null),
  ('sil_reconciliation_lines', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('sil_reconciliation_lines', 'INSERT', 'reconciliation_id', 'public.sil_reconciliations', 'tenant', null),
  ('sil_reconciliation_lines', 'UPDATE', 'claim_id', 'public.ndis_claims', 'tenant', null),
  ('sil_reconciliation_lines', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('sil_reconciliation_lines', 'UPDATE', 'reconciliation_id', 'public.sil_reconciliations', 'tenant', null),
  ('sil_reconciliations', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_reconciliations', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_residencies', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('sil_residencies', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_residencies', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('sil_residencies', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_roc_blocks', 'INSERT', 'roc_version_id', 'public.sil_roc_versions', 'tenant', null),
  ('sil_roc_blocks', 'UPDATE', 'roc_version_id', 'public.sil_roc_versions', 'tenant', null),
  ('sil_roc_versions', 'INSERT', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sil_roc_versions', 'UPDATE', 'house_id', 'public.sil_houses', 'tenant', null),
  ('sleepover_periods', 'INSERT', 'coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null),
  ('sleepover_periods', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('sleepover_periods', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('sleepover_periods', 'UPDATE', 'coverage_shift_id', 'public.sil_coverage_shifts', 'tenant', null),
  ('sleepover_periods', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('sleepover_periods', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('stock_movements', 'INSERT', 'created_by', 'public.profiles', 'person', null),
  ('stock_movements', 'INSERT', 'order_id', 'public.sales_orders', 'tenant', null),
  ('stock_movements', 'INSERT', 'product_id', 'public.products', 'tenant', null),
  ('stock_movements', 'INSERT', 'warehouse_id', 'public.warehouses', 'tenant', null),
  ('stock_movements', 'UPDATE', 'order_id', 'public.sales_orders', 'tenant', null),
  ('stock_movements', 'UPDATE', 'product_id', 'public.products', 'tenant', null),
  ('stock_movements', 'UPDATE', 'warehouse_id', 'public.warehouses', 'tenant', null),
  ('subscriptions', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('subscriptions', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('super_batches', 'INSERT', 'payroll_run_id', 'public.payroll_runs', 'tenant', null),
  ('super_batches', 'UPDATE', 'payroll_run_id', 'public.payroll_runs', 'tenant', null),
  ('super_records', 'INSERT', 'batch_id', 'public.super_batches', 'tenant', null),
  ('super_records', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('super_records', 'INSERT', 'payroll_entry_id', 'public.payroll_entries', 'tenant', null),
  ('super_records', 'INSERT', 'payroll_run_id', 'public.payroll_runs', 'tenant', null),
  ('super_records', 'UPDATE', 'batch_id', 'public.super_batches', 'tenant', null),
  ('super_records', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('super_records', 'UPDATE', 'payroll_entry_id', 'public.payroll_entries', 'tenant', null),
  ('super_records', 'UPDATE', 'payroll_run_id', 'public.payroll_runs', 'tenant', null),
  ('supplier_invoices', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('supplier_invoices', 'INSERT', 'purchase_order_id', 'public.purchase_orders', 'tenant', null),
  ('supplier_invoices', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('supplier_invoices', 'UPDATE', 'purchase_order_id', 'public.purchase_orders', 'tenant', null),
  ('survey_responses', 'INSERT', 'partner_id', 'public.partners', 'tenant', null),
  ('survey_responses', 'INSERT', 'survey_id', 'public.surveys', 'tenant', null),
  ('survey_responses', 'UPDATE', 'partner_id', 'public.partners', 'tenant', null),
  ('survey_responses', 'UPDATE', 'survey_id', 'public.surveys', 'tenant', null),
  ('task_comments', 'INSERT', 'task_id', 'public.tasks', 'tenant', null),
  ('task_comments', 'UPDATE', 'task_id', 'public.tasks', 'tenant', null),
  ('tasks', 'INSERT', 'assigned_to', 'public.profiles', 'person', null),
  ('tasks', 'INSERT', 'created_by', 'public.profiles', 'person', null),
  ('tasks', 'INSERT', 'project_id', 'public.projects', 'tenant', null),
  ('tasks', 'UPDATE', 'project_id', 'public.projects', 'tenant', null),
  ('tenant_printer_settings', 'INSERT', 'created_by', 'public.profiles', 'person', null),
  ('usign_fields', 'INSERT', 'envelope_id', 'public.usign_envelopes', 'tenant', null),
  ('usign_fields', 'INSERT', 'recipient_id', 'public.usign_recipients', 'tenant', null),
  ('usign_fields', 'UPDATE', 'envelope_id', 'public.usign_envelopes', 'tenant', null),
  ('usign_fields', 'UPDATE', 'recipient_id', 'public.usign_recipients', 'tenant', null),
  ('usign_recipients', 'INSERT', 'envelope_id', 'public.usign_envelopes', 'tenant', null),
  ('usign_recipients', 'UPDATE', 'envelope_id', 'public.usign_envelopes', 'tenant', null),
  ('vehicle_costs', 'INSERT', 'vehicle_id', 'public.vehicles', 'tenant', null),
  ('vehicle_costs', 'UPDATE', 'vehicle_id', 'public.vehicles', 'tenant', null),
  ('vehicles', 'INSERT', 'driver_id', 'public.employees', 'tenant', null),
  ('vehicles', 'UPDATE', 'driver_id', 'public.employees', 'tenant', null),
  ('voice_notes', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('voice_notes', 'INSERT', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('voice_notes', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('voice_notes', 'UPDATE', 'shift_id', 'public.client_shifts', 'tenant', null),
  ('voip_calls', 'INSERT', 'thread_id', 'public.message_threads', 'tenant', null),
  ('voip_calls', 'UPDATE', 'thread_id', 'public.message_threads', 'tenant', null),
  ('worker_availability', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('worker_availability', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('worker_exclusions', 'INSERT', 'client_id', 'public.clients', 'tenant', null),
  ('worker_exclusions', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('worker_exclusions', 'UPDATE', 'client_id', 'public.clients', 'tenant', null),
  ('worker_exclusions', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('worker_mobile_invites', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('worker_mobile_invites', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('worker_support_tickets', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('worker_unavailability', 'INSERT', 'employee_id', 'public.employees', 'tenant', null),
  ('worker_unavailability', 'UPDATE', 'employee_id', 'public.employees', 'tenant', null),
  ('workflow_logs', 'INSERT', 'workflow_id', 'public.workflows', 'tenant', null),
  ('workflow_logs', 'UPDATE', 'workflow_id', 'public.workflows', 'tenant', null),
  ('workflows', 'INSERT', 'created_by', 'public.profiles', 'person', null);

-- per-table fixture overrides: column values for the A row, the B row, and the INSERT probe row
create temp table xt_override (rel regclass primary key, a jsonb, b jsonb, probe jsonb) on commit drop;
insert into xt_override values
  ('public.clinical_appointments', '{"appointment_start": "2026-01-05 09:00+00", "appointment_end": "2026-01-05 10:00+00"}', null, null),
  ('public.privacy_complaints', '{"is_anonymous": "true"}', null, null),
  ('public.sleepover_periods', '{"shift_id": "@A:public.client_shifts"}', null, null),
  ('public.worker_unavailability', '{"is_recurring": "false", "start_date": "2026-01-05"}', null, null),
  ('public.sc_recommendations', '{"options": "[1, 2, 3]"}', '{"options": "[1, 2, 3]"}', '{"options": "[1, 2, 3]"}'),
  ('public.portal_requests', null, null, '{"request_type": "update_details", "status": "pending", "reviewed_by": null}');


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
-- alone, and the pair "own-tenant reference passes RLS / other tenant's reference is refused" isolates the tie.
create temp table xt_res (tbl text, cmd text, col text, persona text, probe text, got text) on commit drop;
create temp table xt_target (tbl text primary key, r jsonb) on commit drop;
create temp table xt_legit (tbl text, cmd text, col text, personas text) on commit drop;

do $$
declare
  m record; r record; a record; p record;
  v_ta uuid := (select v from xt_ctx where k = 'ta');
  v_personas text[] := array['anon', 'signup', 'family', 'client', 'partner', 'entity', 'worker_a', 'manager_a',
                             'company_admin_a', 'prtcas_operator', 'auditor'];
  v_uid uuid; v_role text; v_pers text; v_legit text; v_got text; v_sql text; v_good text; v_bad text;
  v_where text; v_set jsonb;
  v_actor_names text[] := array['created_by', 'user_id', 'submitted_by', 'requested_by', 'uploaded_by', 'author_id',
                                'recorded_by', 'owner_id', 'actor_id', 'sender_id'];
begin
  set local session_replication_role = replica;
  -- one row in tenant A and one in tenant B for every parent a tie reads (and every anchor of a line table)
  for p in
    select distinct x.parent from (
      select t.parent::regclass parent from xt_tie t where t.kind = 'tenant'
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
  set local session_replication_role = origin;

  for m in select * from xt_tie order by tbl, cmd, col loop
    v_legit := null;
    foreach v_pers in array v_personas loop
      v_uid := (select v from xt_ctx where k = v_pers);
      v_role := case when v_pers = 'anon' then 'anon' else 'authenticated' end;
      -- the values this persona's probe row carries, apart from the column under test
      v_set := '{}';
      for a in
        select att.attname::text col, att.attnotnull,
               (select con.confrelid::regclass from pg_constraint con
                 where con.conrelid = att.attrelid and con.contype = 'f' and con.conkey = array[att.attnum]::int2[] limit 1) parent
          from pg_attribute att
         where att.attrelid = ('public.' || m.tbl)::regclass and att.attnum > 0 and not att.attisdropped and att.attname <> m.col
      loop
        if a.col = 'tenant_id' then
          v_set := v_set || jsonb_build_object('tenant_id', v_ta);
        elsif a.parent in ('auth.users'::regclass, 'public.profiles'::regclass)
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
      -- the reference under test: own tenant's row (good) / another tenant's (bad); a person: another login of
      -- tenant A (or, if the policy wants the caller, the caller) / tenant B's manager
      if m.kind = 'person' then
        v_good := case when v_pers = 'worker_a' then (select v from xt_ctx where k = 'manager_a')
                       else (select v from xt_ctx where k = 'worker_a') end;
        v_bad := (select v from xt_ctx where k = 'manager_b');
      else
        v_good := (select xp.id from xt_parent xp where xp.parent = m.parent::regclass and xp.side = 'A');
        v_bad := (select xp.id from xt_parent xp where xp.parent = m.parent::regclass and xp.side = 'B');
      end if;
      if m.cmd = 'INSERT' then
        select format('insert into public.%I (%s) values (%s)', m.tbl,
                      string_agg(quote_ident(k), ', ' order by k) || ', ' || quote_ident(m.col),
                      string_agg(quote_nullable(v_set ->> k) || '::' || (select format_type(att.atttypid, null) from pg_attribute att
                                   where att.attrelid = ('public.' || m.tbl)::regclass and att.attname = k), ', ' order by k)
                        || ', %L::uuid')
          into v_sql from jsonb_object_keys(v_set) k;
      else
        v_where := pg_temp.xt_where(('public.' || m.tbl)::regclass, (select x.r from xt_target x where x.tbl = m.tbl));
        v_sql := format('update public.%I set %I = %%L::uuid where %s', m.tbl, m.col, v_where);
      end if;
      v_got := pg_temp.xt_try(v_role, v_uid, format(v_sql, v_good), true);
      if not pg_temp.xt_rls_passed(v_got) and m.kind = 'person' and v_uid is not null then
        v_got := pg_temp.xt_try(v_role, v_uid, format(v_sql, v_uid), true);
      end if;
      insert into xt_res values (m.tbl, m.cmd, m.col, v_pers, 'own', v_got);
      if pg_temp.xt_rls_passed(v_got) then
        v_legit := coalesce(v_legit || ',', '') || v_pers;
      end if;
      -- the same row with another tenant's reference is refused, for every persona; for one whose own-tenant write
      -- passed, by RLS itself (42501), which here can only be the tie
      v_got := pg_temp.xt_try(v_role, v_uid, format(v_sql, v_bad), true);
      insert into xt_res values (m.tbl, m.cmd, m.col, v_pers, 'other', v_got);
      if not (v_got = 'err:42501' or (m.cmd = 'UPDATE' and v_got = 'rows:0' and not (v_pers = any(string_to_array(coalesce(v_legit, ''), ','))))) then
        insert into xt_fail values (format('[G %s %s.%s as %s: another tenant''s reference got %s, expected refused]',
                                           m.cmd, m.tbl, m.col, v_pers, v_got));
      end if;
    end loop;
    if v_legit is null then
      insert into xt_fail values (format('[G %s %s.%s: no persona''s own-tenant write passed RLS (%s)]', m.cmd, m.tbl, m.col,
        (select string_agg(x.persona || '=' || x.got, ' ') from xt_res x where x.tbl = m.tbl and x.cmd = m.cmd and x.col = m.col and x.probe = 'own')));
    end if;
    insert into xt_legit values (m.tbl, m.cmd, m.col, v_legit);
  end loop;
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
      case when v_pers = 'company_admin_a' then 'rows:1' else 'err:42501' end);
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
  end loop;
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
  perform pg_temp.xt_check('N8 entity owner saves a new document without tenant_id (OnboardingForm insert)',
    pg_temp.xt_try('authenticated', v_ent, format($q$insert into public.business_entity_documents (entity_id, doc_type, reference_no, file_path, status, uploaded_at)
      values (%L, 'xt_police', 'R1', 'x/y.pdf', 'pending', now())$q$, be_a)), 'rows:1');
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

-- C: the catalog matches the manifest
do $$
declare
  v_txt text;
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
  -- C2 shape: RESTRICTIVE, anon + authenticated, the command its name says, WITH CHECK only
  select string_agg((p.polrelid::regclass)::text || '.' || p.polname, ', ' order by 1) into v_txt
    from pg_policy p
   where p.polname in ('same_tenant_refs_insert', 'same_tenant_refs_update')
     and (p.polpermissive or p.polqual is not null or p.polwithcheck is null
          or p.polcmd <> case p.polname when 'same_tenant_refs_insert' then 'a'::"char" else 'w'::"char" end
          or (select array_agg(r order by r) from unnest(p.polroles) r) is distinct from
             (select array_agg(r order by r) from unnest(array['anon'::regrole::oid, 'authenticated'::regrole::oid]) r));
  if v_txt is not null then
    insert into xt_fail values ('[C2 same_tenant_refs_* policies of the wrong shape: ' || v_txt || ']');
  end if;
  -- C3 each tie's policy depends on its column, its parent, and tenant_id (or, for a line, its anchor)
  select string_agg(t.tbl || ':' || t.cmd || ':' || t.col, ', ' order by 1) into v_txt
    from xt_tie t
    join pg_policy p on p.polrelid = ('public.' || t.tbl)::regclass
                    and p.polname = case t.cmd when 'INSERT' then 'same_tenant_refs_insert' else 'same_tenant_refs_update' end
   -- (a tie on a self-reference, departments.parent_id, names its own table, which pg_depend records as one
   -- whole-table dependency that absorbs the column ones)
   where (t.parent::regclass <> p.polrelid
          and not exists (select 1 from pg_depend d join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
                           where d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.refobjid = p.polrelid and a.attname = t.col))
      or not exists (select 1 from pg_depend d
                      where d.classid = 'pg_policy'::regclass and d.objid = p.oid
                        and d.refclassid = 'pg_class'::regclass
                        and d.refobjid = case t.kind when 'person' then 'public.profiles'::regclass else t.parent::regclass end)
      or (t.parent::regclass <> p.polrelid
          and not exists (select 1 from pg_depend d join pg_attribute a on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
                           where d.classid = 'pg_policy'::regclass and d.objid = p.oid and d.refobjid = p.polrelid
                             and a.attname = coalesce(t.anchor, 'tenant_id')));
  if v_txt is not null then
    insert into xt_fail values ('[C3 ties whose policy does not read the column, its parent and the row''s tenant: ' || v_txt || ']');
  end if;
  -- C4 the helpers
  if not (select bool_and(p.prosecdef) from pg_proc p
           where p.oid in ('public.ref_in_tenant(regclass, uuid, uuid)'::regprocedure,
                           'public.ref_in_tenant_of(regclass, uuid, regclass, uuid)'::regprocedure))
     or not has_function_privilege('authenticated', 'public.ref_in_tenant(regclass, uuid, uuid)', 'execute')
     or not has_function_privilege('anon', 'public.ref_in_tenant(regclass, uuid, uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.ref_in_tenant_of(regclass, uuid, regclass, uuid)', 'execute') then
    insert into xt_fail values ('[C4 ref_in_tenant / ref_in_tenant_of are not SECURITY DEFINER helpers the client roles can call]');
  end if;
  if exists (select 1 from pg_proc p
              where p.pronamespace = 'public'::regnamespace
                and p.proname in ('client_write_tie_gaps', '_tie_gate_split', '_tie_gate_unwrap', '_tie_gate_branches', '_tie_gate_deps')
                and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))) then
    insert into xt_fail values ('[C4 a part of the write-tie gate is callable by a client role]');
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
    fails := fails || coalesce(r.msg || ' ', '[cross_tenant_write_ties_regression.sql:1414 failure (message had a NULL part)]');
  end loop;
  if v_n is null or v_n < 1000 then
    fails := fails || coalesce(format('[G ran only %s probes] ', v_n), '[cross_tenant_write_ties_regression.sql:1417 failure (message had a NULL part)]');
  end if;
  if fails is distinct from '' then
    raise exception 'cross-tenant write ties regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'cross-tenant write ties regression PASS (G: % ties, % probes; N1-N14; C1-C4)', (select count(*) from xt_tie), v_n;
end $$;

rollback;
