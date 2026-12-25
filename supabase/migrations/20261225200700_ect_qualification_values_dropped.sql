-- CHC2 (owner, 25 Dec 2026): the last childcare residue goes. qualification_type_enum still holds three
-- early-childhood-teacher qualifications (ect_cert3, ect_diploma, ect_bachelor), left by 20260505132341 when the childcare
-- segment existed. Postgres can't drop an enum value, so the type is swapped:
--   * a new type with the other 23 values, in the same order;
--   * employee_qualifications.qualification_type and qualification_type_segments.qualification_type move to it;
--   * the old type is dropped and the new one takes its name;
--   * the four functions whose arguments or results name the type are dropped first and recreated as they were, with
--     the same grants (create function would otherwise add the schema's default grants, PUBLIC included);
--   * three plpgsql functions are restated unchanged: worker_mobile_add_qualification (a variable of the type),
--     tg_credential_verification_guard (compares new and old values outside any query on the table) and
--     worker_mobile_set_qualification_ai_read (a record's value used in a query on another table). A connection that
--     ran one of them before the swap would otherwise keep the old type's id, and its next use would fail with
--     "cache lookup failed for type" until it reconnected; for the trigger, that is every update of
--     employee_qualifications. Every other function uses the column only in queries on the table, which are replanned.
-- It stops, changing nothing, if any row (deleted or not) holds one of the three; if any of the seven functions differs
-- from main 310ff4b1 (whole definition with line endings made LF, owner, comment, and grants for the four recreated),
-- as recreating it would
-- overwrite the difference; or if it is not run as postgres, which owns the functions. Both tables are locked first
-- so nothing is added between the count and the swap; after 10 seconds waiting for the lock it gives up rather than
-- hold up every qualification read and write. The file commits itself: don't dry-run it inside begin ... rollback.
-- child_protection and identifying_children_at_risk stay: they are child safeguarding checks, not childcare.
-- Past migration files are not edited: they are applied history.
-- This file was edited once after it merged (ee8b042b), before it had applied on production: there the merged version
-- stopped at the function check, changing nothing, because production stores three of the seven with CRLF line
-- endings. Only the check's line-ending step and these comments changed, so a database that applied the merged
-- version is in the same state as one that applies this one.

begin;

set local lock_timeout = '10s';
set local search_path = public, pg_catalog;
lock table public.employee_qualifications, public.qualification_type_segments in access exclusive mode;

do $$
declare
  v_quals bigint;
  v_segments bigint;
  v_differ text;
begin
  if current_user <> 'postgres' then
    raise exception 'CHC2: run this as postgres, which owns the functions it recreates (it is running as %); nothing was changed',
      current_user;
  end if;

  select count(*) into v_quals from public.employee_qualifications
   where qualification_type::text in ('ect_cert3', 'ect_diploma', 'ect_bachelor');
  select count(*) into v_segments from public.qualification_type_segments
   where qualification_type::text in ('ect_cert3', 'ect_diploma', 'ect_bachelor');
  if v_quals > 0 or v_segments > 0 then
    raise exception 'CHC2: % qualification(s) and % segment row(s) still use an early-childhood-teacher type; nothing was changed',
      v_quals, v_segments;
  end if;

  -- pg_get_functiondef covers the body, arguments and defaults, result, language, security, settings, volatility,
  -- strictness, leakproof, parallel, cost and rows (printed with search_path public, pg_catalog, set above). Production
  -- stores many function bodies with CRLF line endings and a database built from these files has LF, so line endings
  -- are made LF before comparing; recreating or restating a function stores it with LF, which changes nothing else.
  select string_agg(x.fn, ', ' order by x.fn) into v_differ
    from (values
      ('public.list_employee_qualifications_for_auditor(uuid)', '584acf0c7cb182e69d2417662d464bb5|postgres|', 'authenticated,postgres,service_role'),
      ('public.list_employee_qualifications(uuid)', '4abac0928eb895759ddfc95fa5f02b00|postgres|', 'authenticated,postgres,service_role'),
      ('public.add_employee_qualification(uuid,public.qualification_type_enum,text,text,date,date,text)', '7a253654fb5d67aa0c8ecf7e8b868bf8|postgres|', 'authenticated,postgres,service_role'),
      ('public.worker_mobile_list_qualifications(text)', 'a20f4a889671084eabf52636be8960f8|postgres|', 'postgres,service_role'),
      ('public.worker_mobile_add_qualification(text,text,date,text)', '2c03df34504f6c5289c5b23545325fe4|postgres|', null),
      ('public.tg_credential_verification_guard()', 'ea3d629b6fa7838d908404c44a830888|postgres|', null),
      ('public.worker_mobile_set_qualification_ai_read(text,uuid,jsonb)', '8250ccbf5df3bc7d0c061fece458af6f|postgres|', null)
    ) as x(fn, fingerprint, grantees)
    left join pg_proc p on p.oid = to_regprocedure(x.fn)
   where p.oid is null
      or concat_ws('|', md5(replace(pg_get_functiondef(p.oid), E'\r\n', E'\n')), p.proowner::regrole::text,
                coalesce(obj_description(p.oid, 'pg_proc'), ''))
         is distinct from x.fingerprint
      or (x.grantees is not null and x.grantees is distinct from
            (select string_agg(g.name, ',' order by g.name)
               from (select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                            || case when a.is_grantable then '*' else '' end as name
                       from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      where a.privilege_type = 'EXECUTE') g));
  if v_differ is not null then
    raise exception 'CHC2: these functions differ from main 310ff4b1, and recreating them would overwrite that: %; nothing was changed',
      v_differ;
  end if;
end $$;

create type public.qualification_type_enum_chc2 as enum (
  'first_aid', 'cpr', 'police_check', 'manual_handling', 'ndis_worker_screening', 'mental_health_first_aid',
  'wwcc_nsw', 'wwvp_act', 'blue_card_qld', 'wwcc_vic', 'wwcc_sa', 'wwcc_tas',
  'wwcc_nt', 'wwcc_wa', 'mandatory_reporter', 'child_protection', 'anaphylaxis_management', 'asthma_first_aid',
  'identifying_children_at_risk', 'aged_care_quality_standards', 'dementia_training', 'medication_management', 'palliative_care'
);

drop function public.list_employee_qualifications_for_auditor(uuid);
drop function public.list_employee_qualifications(uuid);
drop function public.add_employee_qualification(uuid, public.qualification_type_enum, text, text, date, date, text);
drop function public.worker_mobile_list_qualifications(text);

alter table public.employee_qualifications
  alter column qualification_type type public.qualification_type_enum_chc2
  using qualification_type::text::public.qualification_type_enum_chc2;
alter table public.qualification_type_segments
  alter column qualification_type type public.qualification_type_enum_chc2
  using qualification_type::text::public.qualification_type_enum_chc2;

drop type public.qualification_type_enum;
alter type public.qualification_type_enum_chc2 rename to qualification_type_enum;

-- The four, recreated as they were.

CREATE FUNCTION public.list_employee_qualifications_for_auditor(_employee_id uuid)
 RETURNS TABLE(id uuid, qualification_type public.qualification_type_enum, qualification_number text, issuing_state text, issue_date date, expiry_date date, document_url text, notes text, created_at timestamp with time zone, is_expired boolean, days_until_expiry integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
  select eq.id, eq.qualification_type, eq.qualification_number, eq.issuing_state,
         eq.issue_date, eq.expiry_date, eq.document_url, eq.notes, eq.created_at,
         (eq.expiry_date < current_date) as is_expired,
         (eq.expiry_date - current_date)::int as days_until_expiry
    from public.employee_qualifications eq
    join public.employees e on e.id = eq.employee_id
   where eq.employee_id = _employee_id
     and eq.deleted_at is null
     and (public._auditor_live_assignment()).tenant_id = e.tenant_id
   order by eq.expiry_date asc;
$function$;

CREATE FUNCTION public.list_employee_qualifications(_employee_id uuid)
 RETURNS TABLE(id uuid, qualification_type public.qualification_type_enum, qualification_number text, issuing_state text, issue_date date, expiry_date date, document_url text, notes text, created_at timestamp with time zone, is_expired boolean, days_until_expiry integer)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT eq.id, eq.qualification_type, eq.qualification_number, eq.issuing_state,
         eq.issue_date, eq.expiry_date, eq.document_url, eq.notes, eq.created_at,
         (eq.expiry_date < CURRENT_DATE) AS is_expired,
         (eq.expiry_date - CURRENT_DATE)::int AS days_until_expiry
    FROM public.employee_qualifications eq
    JOIN public.employees e ON e.id = eq.employee_id
   WHERE eq.employee_id = _employee_id
     AND eq.deleted_at IS NULL
     AND e.tenant_id = public.get_user_tenant_id(auth.uid())
   ORDER BY eq.expiry_date ASC;
$function$;

CREATE FUNCTION public.add_employee_qualification(_employee_id uuid, _qualification_type public.qualification_type_enum, _qualification_number text DEFAULT NULL::text, _issuing_state text DEFAULT NULL::text, _issue_date date DEFAULT NULL::date, _expiry_date date DEFAULT NULL::date, _notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _tenant_id uuid; _new_id uuid;
BEGIN
  IF NOT (public.has_role(auth.uid(),'company_admin'::app_role) OR public.has_role(auth.uid(),'platform_admin'::app_role) OR public.has_role(auth.uid(),'manager'::app_role)) THEN
    RAISE EXCEPTION 'Only managers or admins may modify employee qualifications';
  END IF;
  SELECT tenant_id INTO _tenant_id FROM public.employees WHERE id = _employee_id;
  IF _tenant_id IS NULL THEN RAISE EXCEPTION 'Employee not found'; END IF;
  IF _tenant_id IS DISTINCT FROM public.get_user_tenant_id(auth.uid()) THEN
    RAISE EXCEPTION 'Cross-tenant write not permitted';
  END IF;
  IF _expiry_date IS NULL THEN RAISE EXCEPTION 'Expiry date is required'; END IF;

  UPDATE public.employee_qualifications SET deleted_at = now()
   WHERE employee_id = _employee_id AND qualification_type = _qualification_type AND deleted_at IS NULL;

  INSERT INTO public.employee_qualifications (
    tenant_id, employee_id, qualification_type, qualification_number,
    issuing_state, issue_date, expiry_date, notes, created_by
  ) VALUES (
    _tenant_id, _employee_id, _qualification_type, _qualification_number,
    _issuing_state, _issue_date, _expiry_date, _notes, auth.uid()
  ) RETURNING id INTO _new_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  VALUES (_tenant_id, auth.uid(), 'qualification_added', 'employees', _employee_id,
    jsonb_build_object('qualification_type', _qualification_type, 'expiry_date', _expiry_date));

  RETURN _new_id;
END $function$;

CREATE FUNCTION public.worker_mobile_list_qualifications(_session_token text)
 RETURNS TABLE(id uuid, qualification_type public.qualification_type_enum, qualification_number text, issuing_state text, issue_date date, expiry_date date, document_url text, notes text, created_at timestamp with time zone, is_expired boolean, days_until_expiry integer)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _session record;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;
  RETURN QUERY
    SELECT eq.id, eq.qualification_type, eq.qualification_number, eq.issuing_state,
           eq.issue_date, eq.expiry_date, eq.document_url, eq.notes, eq.created_at,
           (eq.expiry_date < CURRENT_DATE) AS is_expired,
           (eq.expiry_date - CURRENT_DATE)::int AS days_until_expiry
      FROM public.employee_qualifications eq
     WHERE eq.employee_id = _session.employee_id
       AND eq.deleted_at IS NULL
     ORDER BY eq.expiry_date ASC;
END;
$function$;

-- The grants each had before.
revoke all on function public.list_employee_qualifications_for_auditor(uuid) from public, anon, authenticated, service_role;
revoke all on function public.list_employee_qualifications(uuid) from public, anon, authenticated, service_role;
revoke all on function public.add_employee_qualification(uuid, public.qualification_type_enum, text, text, date, date, text) from public, anon, authenticated, service_role;
revoke all on function public.worker_mobile_list_qualifications(text) from public, anon, authenticated, service_role;
grant execute on function public.list_employee_qualifications_for_auditor(uuid) to authenticated, service_role;
grant execute on function public.list_employee_qualifications(uuid) to authenticated, service_role;
grant execute on function public.add_employee_qualification(uuid, public.qualification_type_enum, text, text, date, date, text) to authenticated, service_role;
grant execute on function public.worker_mobile_list_qualifications(text) to service_role;

-- The three, restated unchanged so that every connection recompiles them (they keep their own owner, grants and comments).

CREATE OR REPLACE FUNCTION public.worker_mobile_add_qualification(_session_token text, _type text, _expiry_date date, _number text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; v_id uuid; v_type public.qualification_type_enum; v_today date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  begin v_type := _type::public.qualification_type_enum; exception when others then raise exception 'invalid_qualification_type'; end;
  v_today := (now() at time zone public.tenant_tz(_session.tenant_id))::date;
  if _expiry_date is null or _expiry_date < v_today - 3650 or _expiry_date > v_today + 36500 then raise exception 'invalid_expiry'; end if;
  if exists (select 1 from public.employee_qualifications q where q.employee_id = _session.employee_id
               and q.qualification_type = v_type and q.deleted_at is null) then
    raise exception 'qualification_exists';
  end if;
  insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, qualification_number, expiry_date, notes)
  values (_session.tenant_id, _session.employee_id, v_type, nullif(btrim(_number), ''), _expiry_date, 'Added by the worker from the app')
  returning id into v_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (_session.tenant_id, (select user_id from public.employees where id = _session.employee_id), 'worker_qualification_added',
          'employee_qualification', v_id, jsonb_build_object('type', _type, 'expiry_date', _expiry_date, 'via', 'worker_mobile'));
  perform public._notify_tenant_managers(_session.tenant_id, 'Qualification added',
    (select full_name from public.employees where id = _session.employee_id) || ' added ' || replace(_type, '_', ' ')
      || ' (expires ' || to_char(_expiry_date, 'DD Mon YYYY') || ') — tick it off when checked.',
    'info', '/hr/employees/' || _session.employee_id);
  return v_id;
end $function$;

CREATE OR REPLACE FUNCTION public.tg_credential_verification_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_verifying boolean := coalesce(current_setting('app.credential_verification', true), '') = new.id::text;
  v_changed boolean := false;
begin
  if v_verifying then return new; end if;
  if tg_op = 'UPDATE' then
    if tg_table_name = 'employee_qualifications' then
      v_changed := (new.tenant_id, new.employee_id, new.qualification_type, new.qualification_number, new.issuing_state,
                    new.issue_date, new.expiry_date, new.document_url, new.ai_read)
                   is distinct from
                   (old.tenant_id, old.employee_id, old.qualification_type, old.qualification_number, old.issuing_state,
                    old.issue_date, old.expiry_date, old.document_url, old.ai_read)
                   -- a qualification staff removed (add_employee_qualification removes the one it replaces) comes back
                   -- unchecked
                   or (old.deleted_at is not null and new.deleted_at is null);
    else
      v_changed := (new.tenant_id, new.employee_id, new.document_type, new.document_name, new.issued_date, new.expiry_date,
                    new.file_path, new.file_bucket, new.ai_read)
                   is distinct from
                   (old.tenant_id, old.employee_id, old.document_type, old.document_name, old.issued_date, old.expiry_date,
                    old.file_path, old.file_bucket, old.ai_read)
                   -- a document sent back for review is not checked any more
                   or (new.status = 'pending_review' and old.status is distinct from 'pending_review');
      -- the verify function compares updated_at with what the screen read (employee_qualifications has its own touch)
      if v_changed then new.updated_at := now(); end if;
    end if;
  end if;
  if new.verified_at is null or v_changed then
    -- not checked, or what was checked has changed
    new.verified_at := null; new.verified_by := null; new.verification_method := null;
  elsif auth.uid() is not null
        and (tg_op = 'INSERT'
             or (new.verified_at, new.verified_by, new.verification_method)
                is distinct from (old.verified_at, old.verified_by, old.verification_method)) then
    raise exception 'staff record a credential check with verify_employee_qualification or verify_document_compliance; it can''t be written directly'
      using errcode = '42501';
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.worker_mobile_set_qualification_ai_read(_session_token text, _qualification_id uuid, _read jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare _session record; q record; v_exp date; v_iss date;
begin
  select * into _session from public.worker_mobile_validate_session(_session_token) limit 1;
  if _session.session_id is null then raise exception 'Invalid or expired session'; end if;
  select * into q from public.employee_qualifications where id = _qualification_id and deleted_at is null;
  if q.id is null or q.employee_id <> _session.employee_id then raise exception 'Qualification not found or not yours'; end if;
  begin v_exp := nullif(_read->>'expiry_date', '')::date; exception when others then v_exp := null; end;
  begin v_iss := nullif(_read->>'issue_date', '')::date; exception when others then v_iss := null; end;
  update public.employee_qualifications
     set ai_read = _read, ai_read_at = now(), verified_by = null, verified_at = null,
         expiry_date = case when v_exp is not null and (expiry_date is null or v_exp > expiry_date) then v_exp else expiry_date end,
         issue_date = coalesce(v_iss, issue_date),
         qualification_number = coalesce(qualification_number, nullif(btrim(_read->>'number'), '')),
         updated_at = now()
   where id = q.id;
  perform public._notify_tenant_managers(_session.tenant_id, 'Certificate uploaded',
    (select full_name from public.employees where id = q.employee_id) || ' uploaded a ' || replace(q.qualification_type::text, '_', ' ')
      || coalesce(' (AI read: expires ' || to_char(v_exp, 'DD Mon YYYY') || ')', '') || ' — tick it off when checked.',
    'info', '/hr/employees/' || q.employee_id);
end; $function$;

-- The rewrite cleared both tables' statistics; the bridge reloads its schema cache.
analyze public.employee_qualifications;
analyze public.qualification_type_segments;
notify pgrst, 'reload schema';

commit;
