-- qualification_type_enum after its swap (20261225200700): the type holds exactly the 23 qualification types, in their
-- order; both columns use it; the seven functions the migration recreates or restates are the same as before the swap
-- (bodies, arguments, results, security, settings, language, attributes, grants and comments) and were rewritten with
-- it; the indexes on it are intact; adding, replacing and listing qualifications works from the web app (a manager) and
-- the worker app; and the migration's function check ignores CRLF line endings, as production has, but not real changes.

\set ON_ERROR_STOP on
begin;

-- The migration's drift guard (20261225200700) as it runs, for the G checks; normalise => false leaves out its
-- line-ending step. A change to the guard there is made here too.
create function pg_temp.qte_drift(normalise boolean) returns text language sql as $g$
  select string_agg(x.fn, ', ' order by x.fn)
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
      or concat_ws('|', md5(case when normalise then replace(pg_get_functiondef(p.oid), E'\r\n', E'\n') else pg_get_functiondef(p.oid) end), p.proowner::regrole::text,
                coalesce(obj_description(p.oid, 'pg_proc'), ''))
         is distinct from x.fingerprint
      or (x.grantees is not null and x.grantees is distinct from
            (select string_agg(g.name, ',' order by g.name)
               from (select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                            || case when a.is_grantable then '*' else '' end as name
                       from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                      where a.privilege_type = 'EXECUTE') g))
$g$;

do $$
declare
  v_t uuid; v_mgr uuid; v_wu uuid; v_emp uuid; v_tok text; v_q uuid; v_q2 uuid; v_s text; v_n int; v_n2 int;
  r record;
  fails text := '';
begin
  -- E1: exactly these values, in this order
  select string_agg(enumlabel::text, ',' order by enumsortorder) into v_s from pg_enum where enumtypid = 'public.qualification_type_enum'::regtype;
  if v_s is distinct from 'first_aid,cpr,police_check,manual_handling,ndis_worker_screening,mental_health_first_aid,'
       || 'wwcc_nsw,wwvp_act,blue_card_qld,wwcc_vic,wwcc_sa,wwcc_tas,wwcc_nt,wwcc_wa,mandatory_reporter,child_protection,'
       || 'anaphylaxis_management,asthma_first_aid,identifying_children_at_risk,aged_care_quality_standards,dementia_training,'
       || 'medication_management,palliative_care' then
    fails := fails || coalesce('[E1 values ' || v_s || '] ', '[qualification_type_enum_regression.sql:48 failure (message had a NULL part)]');
  end if;

  -- E2: both columns use the type and stay not null; the swap left no second type behind; the array type is the type's
  select count(*) into v_n from pg_attribute
   where attrelid in ('public.employee_qualifications'::regclass, 'public.qualification_type_segments'::regclass)
     and attname = 'qualification_type' and atttypid = 'public.qualification_type_enum'::regtype and attnotnull and not attisdropped;
  if v_n <> 2 then fails := fails || coalesce('[E2 columns ' || v_n || '] ', '[qualification_type_enum_regression.sql:55 failure (message had a NULL part)]'); end if;
  select string_agg(typname::text, ',' order by typname) into v_s from pg_type where typnamespace = 'public'::regnamespace and typname ~ 'qualification_type_enum';
  if v_s is distinct from '_qualification_type_enum,qualification_type_enum' then fails := fails || coalesce('[E2b types ' || v_s || '] ', '[qualification_type_enum_regression.sql:57 failure (message had a NULL part)]'); end if;
  if (select typelem from pg_type where oid = 'public._qualification_type_enum'::regtype) is distinct from 'public.qualification_type_enum'::regtype::oid then
    fails := fails || coalesce('[E2c array type] ', '[qualification_type_enum_regression.sql:59 failure (message had a NULL part)]');
  end if;

  -- E3: the four recreated functions and the three restated ones are as they were before the swap (fingerprints taken on
  -- main 310ff4b1): body, arguments, result, volatility, settings, language, then security definer, strict, leakproof,
  -- parallel, cost and rows, then the EXECUTE grantees (* marks a grant option), then the comment (none).
  -- A later migration that changes one of these on purpose updates its fingerprint here.
  for r in
    select * from (values
      ('add_employee_qualification', 'a5cb91bc8ea94fecf0ef19a8baa38195', 'f351fc243114a2e7709d8596972e8d4e', 'ef7c876f00f3acddd00fa671f52d0b1f', 'v', 'search_path=public', 'plpgsql', 't,f,f,u,100,0', 'authenticated,postgres,service_role'),
      ('list_employee_qualifications', '44e2a680817943fb71160ca53ae69bc9', '39449206738e2abbe4c0543469d22d21', 'e9faf3bddc241164477d9bc86fbaf869', 's', 'search_path=public', 'sql', 't,f,f,u,100,1000', 'authenticated,postgres,service_role'),
      ('list_employee_qualifications_for_auditor', '4fcfa7896a88f851d4c2431534c6e494', '39449206738e2abbe4c0543469d22d21', 'e9faf3bddc241164477d9bc86fbaf869', 's', 'search_path=public, pg_catalog', 'sql', 't,f,f,u,100,1000', 'authenticated,postgres,service_role'),
      ('tg_credential_verification_guard', '06cca6f73b9f17adf4a821dd4eec99ca', 'd41d8cd98f00b204e9800998ecf8427e', 'c7d08e09a44d2b453e7eeecebf0a8daf', 'v', 'search_path=public, pg_catalog', 'plpgsql', 'f,f,f,u,100,0', 'postgres,service_role'),
      ('worker_mobile_add_qualification', 'f5bba79f663672d417828eac4f012fa3', 'fab008411432a22a675663dbebd69f0b', 'ef7c876f00f3acddd00fa671f52d0b1f', 'v', 'search_path=public, pg_catalog', 'plpgsql', 't,f,f,u,100,0', 'anon,authenticated,postgres,service_role'),
      ('worker_mobile_list_qualifications', '0595218831d3fa9af74d4f67ce19560a', '19c0218a14dd45662d373b20f4223059', 'e9faf3bddc241164477d9bc86fbaf869', 'v', 'search_path=public', 'plpgsql', 't,f,f,u,100,1000', 'postgres,service_role'),
      ('worker_mobile_set_qualification_ai_read', 'c5687c36511310de8ce552eccbe0abd9', '0b6c6b4aa76223bc67f9f267a71a103b', 'cab8111fd0b710a336c898e539090e34', 'v', 'search_path=public, pg_catalog', 'plpgsql', 't,f,f,u,100,0', 'postgres,service_role')
    ) as x(fn, src, args, res, vol, cfg, lang, flags, grantees)
  loop
    select count(*),
           string_agg(concat_ws('|', md5(p.prosrc), md5(pg_get_function_arguments(p.oid)), md5(pg_get_function_result(p.oid)),
                                p.provolatile::text, coalesce(array_to_string(p.proconfig, ','), ''), l.lanname,
                                concat_ws(',', p.prosecdef, p.proisstrict, p.proleakproof, p.proparallel::text, p.procost, p.prorows),
                                (select string_agg(g.name, ',' order by g.name)
                                   from (select case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end
                                                || case when a.is_grantable then '*' else '' end as name
                                           from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                                          where a.privilege_type = 'EXECUTE') g),
                                coalesce(obj_description(p.oid, 'pg_proc'), '')), ';')
      into v_n, v_s
      from pg_proc p join pg_language l on l.oid = p.prolang
     where p.pronamespace = 'public'::regnamespace and p.proname = r.fn;
    if v_n <> 1 or v_s is distinct from concat_ws('|', r.src, r.args, r.res, r.vol, r.cfg, r.lang, r.flags, r.grantees, '') then
      fails := fails || coalesce('[E3 ' || r.fn || ' ' || v_n || ' ' || v_s || '] ', '[qualification_type_enum_regression.sql:91 failure (message had a NULL part)]');
    end if;
  end loop;

  -- E3b: all seven were written in the transaction that swapped the type, so the three restatements ran (a connection that
  -- compiled one before the swap recompiles it). A later migration that redefines one of them on purpose drops it here.
  select string_agg(p.proname::text, ',' order by p.proname) into v_s
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace
     and p.proname in ('add_employee_qualification', 'list_employee_qualifications', 'list_employee_qualifications_for_auditor', 'tg_credential_verification_guard', 'worker_mobile_add_qualification', 'worker_mobile_list_qualifications', 'worker_mobile_set_qualification_ai_read')
     and p.xmin is distinct from (select t.xmin from pg_type t where t.oid = 'public.qualification_type_enum'::regtype);
  if v_s is not null then fails := fails || coalesce('[E3b not rewritten with the type: ' || v_s || '] ', '[qualification_type_enum_regression.sql:102 failure (message had a NULL part)]'); end if;

  -- E4: the indexes and key on the type are intact
  select string_agg(pg_get_indexdef(indexrelid), ';' order by indexrelid::regclass::text) into v_s from pg_index
   where indexrelid in ('public.idx_emp_quals_type'::regclass, 'public.idx_emp_quals_unique_active'::regclass, 'public.qualification_type_segments_pkey'::regclass);
  if v_s is distinct from 'CREATE INDEX idx_emp_quals_type ON public.employee_qualifications USING btree (qualification_type) WHERE (deleted_at IS NULL);'
       || 'CREATE UNIQUE INDEX idx_emp_quals_unique_active ON public.employee_qualifications USING btree (employee_id, qualification_type) WHERE (deleted_at IS NULL);'
       || 'CREATE UNIQUE INDEX qualification_type_segments_pkey ON public.qualification_type_segments USING btree (qualification_type, segment)' then
    fails := fails || coalesce('[E4 indexes ' || v_s || '] ', '[qualification_type_enum_regression.sql:110 failure (message had a NULL part)]');
  end if;

  -- E5: the segment map kept its rows
  select string_agg(qualification_type::text || ':' || segment, ',' order by qualification_type, segment) into v_s from public.qualification_type_segments;
  if v_s is distinct from 'first_aid:all,cpr:all,police_check:all,manual_handling:all,ndis_worker_screening:ndis,mental_health_first_aid:ndis,'
       || 'aged_care_quality_standards:aged_care,dementia_training:aged_care,medication_management:aged_care,palliative_care:aged_care' then
    fails := fails || coalesce('[E5 segments ' || v_s || '] ', '[qualification_type_enum_regression.sql:117 failure (message had a NULL part)]');
  end if;

  -- Fixture: one organisation, a manager and a worker with a worker-app session
  insert into public.tenants (name, slug, plan) values ('Riverside Support', 'qte-' || substr(md5(random()::text),1,8), 'business') returning id into v_t;
  v_mgr := gen_random_uuid(); v_wu := gen_random_uuid();
  insert into auth.users (id,email,encrypted_password,email_confirmed_at,raw_app_meta_data,raw_user_meta_data,aud,role)
  values (v_mgr, 'qtem-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated'),
         (v_wu, 'qtew-' || substr(md5(random()::text),1,10) || '@example.test', crypt('x',gen_salt('bf')), now(), '{}'::jsonb, '{}'::jsonb, 'authenticated','authenticated');
  insert into public.profiles (id, tenant_id, full_name) values (v_mgr, v_t, 'Priya Sharma'), (v_wu, v_t, 'Liam Walker')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values (v_mgr, 'manager') on conflict do nothing;
  insert into public.employees (tenant_id, full_name, email, is_active, user_id)
  values (v_t, 'Liam Walker', 'liam-qte@example.test', true, v_wu) returning id into v_emp;
  select session_token into v_tok from public.worker_mobile_issue_session(v_emp, '{}'::jsonb);

  -- W1: a manager adds a qualification, replaces it, and lists it, with the type in and out
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_mgr, 'role', 'authenticated')::text, true);
  v_q := public.add_employee_qualification(v_emp, 'first_aid', 'FA-1', null, null, current_date + 100, null);
  v_q2 := public.add_employee_qualification(v_emp, 'first_aid', 'FA-2', null, null, current_date + 300, null);
  select string_agg(l.qualification_type::text || ':' || pg_typeof(l.qualification_type)::text || ':' || l.qualification_number, ',') into v_s
    from public.list_employee_qualifications(v_emp) l;
  if v_s is distinct from 'first_aid:qualification_type_enum:FA-2' then fails := fails || coalesce('[W1 list ' || v_s || '] ', '[qualification_type_enum_regression.sql:140 failure (message had a NULL part)]'); end if;
  perform set_config('role', 'postgres', true); reset role;
  select count(*), count(*) filter (where deleted_at is null and id = v_q2) into v_n, v_n2 from public.employee_qualifications where employee_id = v_emp;
  if v_n <> 2 or v_n2 <> 1 or v_q is null or v_q = v_q2 then fails := fails || coalesce('[W2 replace ' || v_n || '/' || v_n2 || '] ', '[qualification_type_enum_regression.sql:143 failure (message had a NULL part)]'); end if;

  -- W3: the worker app adds one, refuses a type the enum doesn't hold, and lists both
  perform public.worker_mobile_add_qualification(v_tok, 'cpr', current_date + 400, 'C-1');
  begin
    perform public.worker_mobile_add_qualification(v_tok, 'not_a_qualification', current_date + 400, null);
    fails := fails || coalesce('[W3 unknown type accepted] ', '[qualification_type_enum_regression.sql:149 failure (message had a NULL part)]');
  exception when others then if sqlerrm not like '%invalid_qualification_type%' then fails := fails || coalesce('[W3 ' || sqlerrm || '] ', '[qualification_type_enum_regression.sql:150 failure (message had a NULL part)]'); end if; end;
  select string_agg(l.qualification_type::text || ':' || pg_typeof(l.qualification_type)::text, ',' order by l.qualification_type) into v_s
    from public.worker_mobile_list_qualifications(v_tok) l;
  if v_s is distinct from 'first_aid:qualification_type_enum,cpr:qualification_type_enum' then fails := fails || coalesce('[W4 worker list ' || v_s || '] ', '[qualification_type_enum_regression.sql:153 failure (message had a NULL part)]'); end if;

  -- W5: one active qualification of each type per worker still holds
  begin
    insert into public.employee_qualifications (tenant_id, employee_id, qualification_type, expiry_date) values (v_t, v_emp, 'cpr', current_date + 50);
    fails := fails || coalesce('[W5 second active cpr accepted] ', '[qualification_type_enum_regression.sql:158 failure (message had a NULL part)]');
  exception when unique_violation then null; end;

  -- G1-G4: the migration's drift guard. On this database nothing differs (G1). Production stores many function bodies
  -- with CRLF line endings; a CRLF copy of an unchanged function still passes (G2), as it would not without the guard's
  -- line-ending step (G3); a real change is still caught (G4). Last, as it changes worker_mobile_add_qualification.
  -- The fingerprints are the migration's, taken before the swap. When a later migration changes one of the seven on
  -- purpose, drop G1 and point G2-G4 at one of the seven it leaves alone, rather than editing the copied fingerprints.
  perform set_config('search_path', 'public, pg_catalog', true);
  v_s := pg_temp.qte_drift(true);
  if v_s is not null then fails := fails || coalesce('[G1 guard on this database: ' || v_s || '] ', '[qualification_type_enum_regression.sql:168 failure (message had a NULL part)]'); end if;
  execute replace(pg_get_functiondef('public.worker_mobile_add_qualification(text,text,date,text)'::regprocedure), E'\n', E'\r\n');
  if position(E'\r\n' in (select prosrc from pg_proc where oid = 'public.worker_mobile_add_qualification(text,text,date,text)'::regprocedure)) = 0 then
    fails := fails || coalesce('[G2 the copy was not stored with CRLF] ', '[qualification_type_enum_regression.sql:171 failure (message had a NULL part)]');
  end if;
  v_s := pg_temp.qte_drift(true);
  if v_s is not null then fails := fails || coalesce('[G2 guard on the CRLF copy: ' || v_s || '] ', '[qualification_type_enum_regression.sql:174 failure (message had a NULL part)]'); end if;
  v_s := pg_temp.qte_drift(false);
  if v_s is distinct from 'public.worker_mobile_add_qualification(text,text,date,text)' then
    fails := fails || coalesce('[G3 without the line-ending step: ' || coalesce(v_s, 'nothing') || '] ', '[qualification_type_enum_regression.sql:177 failure (message had a NULL part)]');
  end if;
  alter function public.worker_mobile_add_qualification(text, text, date, text) cost 5;
  v_s := pg_temp.qte_drift(true);
  if v_s is distinct from 'public.worker_mobile_add_qualification(text,text,date,text)' then
    fails := fails || coalesce('[G4 a real change: ' || coalesce(v_s, 'nothing') || '] ', '[qualification_type_enum_regression.sql:182 failure (message had a NULL part)]');
  end if;

  if fails is distinct from '' then raise exception 'qualification type enum regression failed: %', coalesce(fails, '<a failure message contained NULL; see the suite>'); end if;
  raise notice 'qualification type enum regression: all checks passed';
end $$;

rollback;
