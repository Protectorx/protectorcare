-- Office viewers read the worker-scoped tables but do not write them.
--
-- The worker-scoped policies (20261217150000) exempt an office reader - a `viewer` or auditor of the organisation
-- with no worker or portal role and no employee record there - so they read organisation-wide. The exemption sits in
-- every one of those policies, WITH CHECK and the write commands included, so where a table's tenant policy lets any
-- member write, a viewer could too: insert another worker's shift notes, availability or expenses, rewrite a shift,
-- update an incident. Nothing in the product needs that. Every screen and API that writes these tables is for staff
-- (manager, company_admin, platform_admin), the worker themselves, a subcontractor space or the worker phone app,
-- none of which a viewer reaches, and the schema already calls the viewer the read-only role
-- (20260924130000: "the read-only role"; 20261114110000: "a viewer is not staff"). Auditors are already refused by
-- auditor_no_* and tg_block_auditor_writes.
--
-- public._worker_scope_office_reader() names that login (and is now the second half of _worker_scope_exempt, which
-- is otherwise unchanged); every table whose policies use the exemption gets three restrictive policies that refuse
-- it any write. An update is refused loudly (WITH CHECK), not as a silent no-op; a delete reaches no row (a viewer's
-- delete of an incident, which the retention trigger used to refuse, now reaches no row).
--
-- Two other ways in are closed too. Deleting a client cascades into ten of these tables, and deleting a client
-- contact clears client_clinical_profile.epoa_contact_id; foreign-key actions run as the owner, past these policies,
-- and clients and client_contacts let any member of the organisation write. They get the same three policies (the
-- other tables whose deletes reach these - employees, payroll_runs, medications, invoices, locations, form_submissions
-- - already refuse a viewer). And two definer RPCs wrote these tables for an office reader: upsert_client_allergy
-- (client_allergies, client_clinical_conflicts) checked only the organisation, and cancel_profile_change
-- (profile_change_requests) let a login cancel a request it raised earlier as staff or a worker. Both now refuse an
-- office reader.
--
-- Staff, workers, portal and subcontractor-space logins are untouched, and what a viewer reads is unchanged. (Viewers -
-- and workers alike - still write many other organisation tables whose policies check only the organisation; that
-- wider gap is not closed here.)

create or replace function public._worker_scope_office_reader()
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.get_user_tenant_id(auth.uid()) is not null
     and not public.is_tenant_staff(auth.uid())
     and (public.has_role(auth.uid(), 'viewer'::public.app_role) or public._is_auditor_account(auth.uid()))
     and not exists (select 1 from public.user_roles r
                      where r.user_id = auth.uid()
                        and r.role in ('employee', 'family', 'client', 'partner', 'provider'))
     and not exists (select 1 from public.employees e
                      where e.user_id = auth.uid() and e.tenant_id = public.get_user_tenant_id(auth.uid()));
$$;
revoke all on function public._worker_scope_office_reader() from public, anon;
grant execute on function public._worker_scope_office_reader() to authenticated, service_role;
comment on function public._worker_scope_office_reader() is
  'True when the caller is an office reader of their organisation: not staff, a viewer or auditor, holding no worker or portal role and no employee record there. Reads the worker-scoped tables organisation-wide; writes none of them.';

-- The same exemption as before, written in terms of the office reader. (A staff login that is also a viewer was
-- exempt before and is not now; every policy that uses the exemption admits staff first, so nothing changes.)
create or replace function public._worker_scope_exempt()
returns boolean
language sql stable security definer
set search_path to 'public', 'pg_catalog'
as $$
  select public.get_user_tenant_id(auth.uid()) is null
      or public._worker_scope_office_reader();
$$;
comment on function public._worker_scope_exempt() is
  'Worker-scoped policies: true when the caller''s profile has no organisation, or the caller is an office reader (_worker_scope_office_reader: not staff, a viewer or auditor, no worker or portal role, no employee record in its organisation). Such logins are left to each table''s other policies; any other non-staff login is held to its own employee record. Every policy that uses it admits staff first.';

do $$
declare
  t record;
  v_done int := 0;
begin
  for t in
    select distinct schemaname, tablename
      from pg_policies
     where schemaname = 'public'
       and strpos(coalesce(qual, '') || coalesce(with_check, ''), '_worker_scope_exempt()') > 0
    union
    select 'public', x from unnest(array['clients', 'client_contacts']) x
     order by 2
  loop
    execute format('drop policy if exists office_reader_no_insert on %I.%I', t.schemaname, t.tablename);
    execute format('drop policy if exists office_reader_no_update on %I.%I', t.schemaname, t.tablename);
    execute format('drop policy if exists office_reader_no_delete on %I.%I', t.schemaname, t.tablename);
    execute format('create policy office_reader_no_insert on %I.%I as restrictive for insert to authenticated '
                   'with check (not (select public._worker_scope_office_reader()))', t.schemaname, t.tablename);
    execute format('create policy office_reader_no_update on %I.%I as restrictive for update to authenticated '
                   'using (true) with check (not (select public._worker_scope_office_reader()))', t.schemaname, t.tablename);
    execute format('create policy office_reader_no_delete on %I.%I as restrictive for delete to authenticated '
                   'using (not (select public._worker_scope_office_reader()))', t.schemaname, t.tablename);
    execute format('comment on policy office_reader_no_insert on %I.%I is %L', t.schemaname, t.tablename,
                   'Restrictive: an office reader (viewer or auditor with no worker role or employee record) reads this table but adds no rows.');
    execute format('comment on policy office_reader_no_update on %I.%I is %L', t.schemaname, t.tablename,
                   'Restrictive: an office reader changes no row of this table; refused with an error, not a silent no-op.');
    execute format('comment on policy office_reader_no_delete on %I.%I is %L', t.schemaname, t.tablename,
                   'Restrictive: an office reader deletes no row of this table.');
    v_done := v_done + 1;
  end loop;
  if v_done < 36 then
    raise exception 'viewers read-only: expected 34 worker-scoped tables and clients, client_contacts; found %', v_done;
  end if;
  raise notice 'viewers read-only: % tables refuse office readers any write', v_done;
end $$;

-- upsert_client_allergy as 20261029130000 left it, with one change: an office reader is refused.
create or replace function public.upsert_client_allergy(_client_id uuid, _allergen text, _reaction text DEFAULT NULL::text, _severity text DEFAULT 'unknown'::text, _source text DEFAULT 'manual'::text, _source_document_id uuid DEFAULT NULL::uuid, _notes text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_tenant uuid; v_existing record; v_id uuid;
begin
  select tenant_id into v_tenant from public.clients where id = _client_id;
  if v_tenant is null then raise exception 'client not found' using errcode='42704'; end if;
  if v_tenant is distinct from public.get_user_tenant_id(auth.uid()) then
    raise exception 'forbidden' using errcode='42501';
  end if;
  -- An office reader (a viewer or auditor with no worker role or employee record) records nothing (20261218110000).
  if public._worker_scope_office_reader() then
    raise exception 'forbidden' using errcode='42501';
  end if;
  if coalesce(btrim(_allergen),'') = '' then
    raise exception 'an allergy needs an allergen' using errcode='22023';
  end if;

  select * into v_existing from public.client_allergies
   where client_id = _client_id and lower(allergen) = lower(btrim(_allergen)) and ended_at is null;

  if v_existing.id is null then
    insert into public.client_allergies (tenant_id, client_id, allergen, reaction, severity,
                                         notes, source, source_document_id, recorded_by)
    values (v_tenant, _client_id, btrim(_allergen), _reaction, coalesce(_severity,'unknown'),
            _notes, _source, _source_document_id, auth.uid())
    returning id into v_id;
    return v_id;
  end if;

  -- Same allergen already known. A weaker source may not downgrade or contradict a stronger one.
  if public.clinical_source_rank(_source) < public.clinical_source_rank(v_existing.source)
     and (coalesce(_severity,'unknown') is distinct from v_existing.severity
          or coalesce(_reaction,'') is distinct from coalesce(v_existing.reaction,'')) then
    insert into public.client_clinical_conflicts (
      tenant_id, client_id, field_path, held_value, held_source,
      proposed_value, proposed_source, proposed_document_id)
    values (v_tenant, _client_id, 'allergy:' || lower(btrim(_allergen)),
            v_existing.severity || coalesce(' / ' || v_existing.reaction, ''), v_existing.source,
            coalesce(_severity,'unknown') || coalesce(' / ' || _reaction, ''), _source, _source_document_id);
    return v_existing.id;
  end if;

  update public.client_allergies
     set reaction = coalesce(_reaction, reaction),
         severity = case when _severity is null or _severity = 'unknown' then severity else _severity end,
         notes = coalesce(_notes, notes),
         source = _source,
         source_document_id = coalesce(_source_document_id, source_document_id)
   where id = v_existing.id;
  return v_existing.id;
end $function$;

-- cancel_profile_change as 20261029130000 left it, with one change: an office reader is refused.
create or replace function public.cancel_profile_change(p_id uuid, p_reason text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE v_uid uuid := auth.uid(); r public.profile_change_requests; v_is_staff boolean;
BEGIN
  SELECT * INTO r FROM public.profile_change_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'change request not found'; END IF;
  v_is_staff := public.is_tenant_staff(v_uid) AND r.tenant_id IS NOT DISTINCT FROM public.get_user_tenant_id(v_uid);
  -- An office reader (a viewer or auditor with no worker role or employee record) cancels nothing, even a request it
  -- raised while it was staff or a worker (20261218110000).
  IF NOT (v_is_staff OR (coalesce(r.requested_by = v_uid, false) AND NOT public._worker_scope_office_reader())) THEN
    RAISE EXCEPTION 'you may only cancel your own change request';
  END IF;
  IF r.status <> 'approved' OR r.applied_at IS NOT NULL OR r.cancelled_at IS NOT NULL THEN
    RAISE EXCEPTION 'only a queued (approved, not-yet-applied) change can be cancelled';
  END IF;
  IF r.effective_at IS NOT NULL AND r.effective_at <= now() THEN
    RAISE EXCEPTION 'the cooling-off window has closed; this change is being applied';
  END IF;

  UPDATE public.profile_change_requests
     SET status='cancelled', cancelled_at=now(), cancelled_by=v_uid,
         review_notes = COALESCE(review_notes,'') || CASE WHEN p_reason IS NOT NULL THEN ' | cancelled: '||p_reason ELSE ' | cancelled' END
   WHERE id=p_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, v_uid, 'profile_change_cancelled', 'profile_change_requests', r.id,
            jsonb_build_object('section', r.field_section));

  -- notify the counterparty (worker if staff cancelled; back to worker either way)
  PERFORM public._pcr_notify(r.tenant_id, r.requested_by, 'Change request cancelled',
    format('Your queued %s change was cancelled%s.', replace(r.field_section,'_',' '),
           CASE WHEN v_is_staff AND v_uid <> r.requested_by THEN ' by an administrator' ELSE '' END), 'warning');
  RETURN jsonb_build_object('status','cancelled');
END; $function$;
