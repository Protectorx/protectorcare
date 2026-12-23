-- A manager's check of a qualification (verified_by, verified_at) is a check of one file: the file the qualification
-- names when it is ticked off. This migration makes the check follow the file.
--
-- 1. audit_server_only_actions() reserves 'worker_qualification_document_uploaded' for the server, as every other
--    server-written action is (20261217100000); appended in place, so the entries added since
--    (claim_pricing_region_set, 20261220100000) are kept. The Rust service's worker-mobile-qualification-upload writes it for each
--    certificate a worker files from the phone (as the service, in the transaction that points the qualification at the
--    new file and clears the manager's check and the replaced file's AI read), set_qualification_document_url (3.)
--    for an employee's own file changed through the web, and worker_mobile_set_qualification_document_url (5.) for the
--    Supabase edge function's phone upload. Without it, any signed-in member could add entries under it
--    for themselves through the data API (audit_logs_client_own_row admits any name not in this constant), and the
--    record of when a checked certificate was replaced could carry replacements that never happened. The list is
--    otherwise unchanged.
--
-- 2. verify_employee_qualification(_qualification_id uuid, _document_url text) replaces
--    verify_employee_qualification(_qualification_id uuid), which is dropped. The old one ticked whatever file the row
--    named at that moment: a file the phone uploaded after the manager's page loaded, or while the tick waited on the
--    upload's row lock, was ticked unseen, and the qualification_verified entry recorded only the expiry and the AI
--    read, not the file. Now the tick names the file the manager's page showed; the row is locked (for update), and
--    when it names another file (or none where the page showed one, or one where the page showed none) the tick is
--    refused with errcode P0001 and the message 'certificate_changed', nothing ticked or logged. The
--    qualification_verified entry records document_url beside expiry_date and ai_read. Kept: staff (manager,
--    company_admin, platform_admin) of the qualification's own organisation only, else 'not allowed' (checked before
--    the file, so the refusal says nothing about it); a qualification with no file is ticked with _document_url null;
--    SECURITY DEFINER, search_path public, pg_catalog; executable by authenticated, not anon (nor PUBLIC).
--    Deploy with the frontend of the same change: the employee page's Tick off
--    (src/components/employees/QualificationCheck.tsx) passes the file the row's View button opens (the document_url
--    of list_employee_qualifications, the same row the button reads) and, on certificate_changed, says "The
--    certificate changed — reload to see the new file." and fetches the qualifications and their checks again (as it
--    does after a tick that went through). A page from before this change calls the one-argument version, which no longer exists: its Tick off fails
--    until the page is reloaded.
--
-- 3. set_qualification_document_url, on the caller's own qualification (the employee's own login: a worker with a web
--    login, or a manager who is also the employee), now does what the phone's upload does whenever document_url
--    actually changes (a new file, or the file removed): it clears the manager's check (verified_by, verified_at) and
--    the AI read (ai_read, ai_read_at), writes 'worker_qualification_document_uploaded' (entity employee_qualification,
--    the caller as user_id, old_data the previous file, check and AI read, new_data the new file,
--    verification_cleared, ai_read_cleared and via 'web') and tells the organisation's managers
--    (_notify_tenant_managers: "Certificate uploaded", "<worker> uploaded a <type> — tick it off when checked." for a
--    qualification with no file before, "<worker> uploaded a new <type> — ..." for one with a file before, "... — its
--    check was cleared; tick it off when checked." for one that was checked; or "Certificate removed", "<worker> removed
--    the file of their <type>." / "... — its check was cleared."). The same file again changes nothing. The row is
--    locked for the change, and re-read under the lock (it must still be the same employee's). "The caller's own" is
--    the caller's live employee record in their current organisation (my_employee_id()): a login whose employee record
--    was deleted, or that has moved to another organisation, is no longer treated as that employee (before, any
--    employee record ever linked to the login counted). This protects a direct call of the function: the app's only
--    caller, QualificationDialog, is for staff (add_employee_qualification refuses anyone else, and /hr/employees/:id
--    is a managers' page), and every save there soft-deletes the row and inserts a new one with no check, no AI read
--    and no file before setting the file, so through the dialog the function never sees a checked row. Staff setting
--    the file of someone else's qualification in a hand-made call are unchanged: the file is replaced and the check
--    and AI read are kept, with no entry or notification (whether they should be cleared is the owner's question,
--    backend/README.md; the app cannot produce the case).
--
-- 4. A client's own write (the data API: the authenticated or anon role, not a SECURITY DEFINER function) may no longer
--    set verified_by, verified_at, ai_read, ai_read_at, document_url or deleted_at of a qualification: on INSERT each
--    must be NULL, on UPDATE each must stay as it is, else 42501 "employee_qualifications: <column> is set by the
--    platform only" (trigger trg_tick_and_file_guard, tg_qualification_tick_and_file_guard()). These change only
--    through the functions that keep their record: verify_employee_qualification (the tick, with its file compared and
--    its qualification_verified entry), set_qualification_document_url and the phone's upload (a new file, with the
--    check cleared and an entry), delete_employee_qualification and add_employee_qualification (deletion), the
--    phone's AI read. Before, authenticated's table grant and worker_self_scope let a worker with a web login mark their
--    own certificate checked (PATCH verified_by / verified_at, the person guard only asks that verified_by be someone
--    of the organisation), insert a qualification that was already checked, soft-delete the current row and un-delete
--    an older checked one, or swap the file under a check (any path in their own {tenant}/{employee}/ folder), with no
--    entry; and staff could set verified_* with no file compared and no qualification_verified entry. No screen writes
--    these columns directly (src/ reads employee_qualifications and calls the functions). The service role (the Rust
--    service, edge functions), definer functions, migrations and cron jobs pass untouched. The trigger's name sorts
--    after trg_person_refs_guard and trg_storage_path_guard, so a login of another organisation or a path outside the
--    row's folder is still refused by those guards, in their words. On a checked qualification (verified_at or verified_by
--    set) a client's own UPDATE may not change what the check vouches for either: tenant_id, employee_id,
--    qualification_type, qualification_number, issuing_state, issue_date, expiry_date (42501 "employee_qualifications:
--    <column> of a checked qualification is set by the platform only"). Before, a worker with a web login could turn a
--    checked first aid into a checked police check, or move its expiry, and staff could move a checked qualification
--    to another employee, keeping the check, with no entry. Staff change details through QualificationDialog
--    (add_employee_qualification, a new row with no check), so no screen is refused. Still open (backend/README.md):
--    on an unchecked row those details stay writable, so a tick records the expiry the row has when it is made, which
--    may have changed since the manager's page loaded.
--
-- 5. worker_mobile_set_qualification_document_url (service role only: the Supabase edge function
--    worker-mobile-qualification-upload, which the Rust service replaces and which stays deployed until cut-over) does
--    what the Rust upload does when the file changes: the row is locked, the check and the AI read are cleared,
--    'worker_qualification_document_uploaded' is written (the worker's login as user_id, via 'worker_mobile') and the
--    managers are told in the same words. Before, it swapped the file and kept the check, so during cut-over or a
--    rollback a replaced police check stayed checked whenever the edge function's AI read failed or was not configured.
--    When the edge function's AI read does work, worker_mobile_set_qualification_ai_read tells the managers again, as
--    before.

-- 1. Appended in place, as 20261220100000 appends claim_pricing_region_set, so no entry added since 20261217100000 is
--    lost (a later replacement of the whole list must keep this entry).
do $$
declare
  v_def text := pg_get_functiondef('public.audit_server_only_actions()'::regprocedure);
  v_new text;
begin
  if position('''worker_qualification_document_uploaded''' in v_def) = 0 then
    v_new := replace(v_def, '''worker_qualification_added''',
                     '''worker_qualification_added'', ''worker_qualification_document_uploaded''');
    if v_new = v_def then
      raise exception 'audit_server_only_actions(): anchor worker_qualification_added not found';
    end if;
    execute v_new;
  end if;
  if not ('worker_qualification_document_uploaded' = any (public.audit_server_only_actions())) then
    raise exception 'worker_qualification_document_uploaded is not a server-only audit action';
  end if;
end $$;

-- 2. The tick names the file it is for.
DROP FUNCTION IF EXISTS public.verify_employee_qualification(uuid);

CREATE OR REPLACE FUNCTION public.verify_employee_qualification(_qualification_id uuid, _document_url text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare q record;
begin
  if not public.is_tenant_staff(auth.uid()) then raise exception 'not allowed'; end if;
  -- locked until the tick commits: a new file waits for it, or it waits for the new file and then sees it
  select * into q from public.employee_qualifications
   where id = _qualification_id and deleted_at is null and tenant_id = public.get_user_tenant_id(auth.uid())
   for update;
  if q.id is null then raise exception 'not allowed'; end if;
  if q.document_url is distinct from _document_url then
    raise exception 'certificate_changed' using errcode = 'P0001',
      detail = 'The qualification names another file than the one this tick was for; show the new file and tick it off again.';
  end if;
  update public.employee_qualifications set verified_by = auth.uid(), verified_at = now() where id = q.id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (q.tenant_id, auth.uid(), 'qualification_verified', 'employee_qualification', q.id,
          jsonb_build_object('expiry_date', q.expiry_date, 'ai_read', q.ai_read, 'document_url', q.document_url));
end; $function$;

REVOKE ALL ON FUNCTION public.verify_employee_qualification(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.verify_employee_qualification(uuid, text) TO authenticated;

-- 3. The employee's own file changed through the web: as the phone's upload.
CREATE OR REPLACE FUNCTION public.set_qualification_document_url(_qualification_id uuid, _document_url text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _tenant uuid; _employee uuid; _is_admin boolean; _is_self boolean; _uid uuid := auth.uid(); q record; _what text;
BEGIN
  SELECT e.tenant_id, eq.employee_id INTO _tenant, _employee
    FROM public.employee_qualifications eq
    JOIN public.employees e ON e.id = eq.employee_id
   WHERE eq.id = _qualification_id AND eq.deleted_at IS NULL;
  IF _tenant IS NULL THEN RAISE EXCEPTION 'Qualification not found'; END IF;

  SELECT (_tenant IS NOT DISTINCT FROM public.get_user_tenant_id(_uid)
          AND EXISTS (SELECT 1 FROM public.user_roles ur
                      WHERE ur.user_id = _uid
                        AND ur.role IN ('company_admin','manager','platform_admin')))
    INTO _is_admin;

  -- the caller's live employee record in their current organisation, not any record ever linked to the login
  _is_self := _employee IS NOT DISTINCT FROM public.my_employee_id();

  IF NOT (_is_admin OR _is_self) THEN
    RAISE EXCEPTION 'Not authorised to set document for this qualification';
  END IF;

  IF NOT _is_self THEN
    -- Staff, on someone else's qualification: the file only; the check and the AI read are kept (the owner's question,
    -- backend/README.md).
    UPDATE public.employee_qualifications
       SET document_url = _document_url, updated_at = now()
     WHERE id = _qualification_id;
    RETURN;
  END IF;

  -- The employee's own qualification (a manager who is also the employee included): the check and the AI read were of
  -- the file it named, so they go with it, as worker-mobile-qualification-upload does. Locked, and read again under
  -- the lock: a tick or an upload that got there first is what this change replaces.
  SELECT * INTO q FROM public.employee_qualifications
   WHERE id = _qualification_id AND deleted_at IS NULL AND employee_id = _employee
   FOR UPDATE;
  IF q.id IS NULL THEN RAISE EXCEPTION 'Qualification not found'; END IF;
  IF q.document_url IS NOT DISTINCT FROM _document_url THEN RETURN; END IF;

  UPDATE public.employee_qualifications
     SET document_url = _document_url, ai_read = NULL, ai_read_at = NULL, verified_by = NULL, verified_at = NULL,
         updated_at = now()
   WHERE id = q.id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  VALUES (_tenant, _uid, 'worker_qualification_document_uploaded', 'employee_qualification', q.id,
          jsonb_build_object('document_url', q.document_url, 'verified_by', q.verified_by, 'verified_at', q.verified_at,
                             'ai_read', q.ai_read, 'ai_read_at', q.ai_read_at),
          jsonb_build_object('document_url', _document_url, 'verification_cleared', q.verified_at IS NOT NULL,
                             'ai_read_cleared', q.ai_read IS NOT NULL, 'via', 'web'));

  _what := replace(q.qualification_type::text, '_', ' ');
  PERFORM public._notify_tenant_managers(_tenant,
    CASE WHEN _document_url IS NULL THEN 'Certificate removed' ELSE 'Certificate uploaded' END,
    coalesce((SELECT full_name FROM public.employees WHERE id = _employee), 'A worker')
      || CASE WHEN _document_url IS NULL
              THEN ' removed the file of their ' || _what
                   || CASE WHEN q.verified_at IS NOT NULL THEN ' — its check was cleared.' ELSE '.' END
              ELSE CASE WHEN nullif(q.document_url, '') IS NOT NULL THEN ' uploaded a new ' ELSE ' uploaded a ' END || _what
                   || CASE WHEN q.verified_at IS NOT NULL THEN ' — its check was cleared; tick it off when checked.'
                           ELSE ' — tick it off when checked.' END
         END,
    'info', '/hr/employees/' || _employee);
END;
$function$;

REVOKE ALL ON FUNCTION public.set_qualification_document_url(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_qualification_document_url(uuid, text) TO authenticated;

-- 4. The tick, the AI read, the file and the deletion are the platform's: a client's own write may not set them.
CREATE OR REPLACE FUNCTION public.tg_qualification_tick_and_file_guard()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
declare v_col text;
begin
  -- a client's own statement only: definer functions (current_user is their owner), the service role, migrations and
  -- cron jobs pass. SECURITY INVOKER, so current_user is the caller's role.
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    v_col := case when new.verified_by is not null then 'verified_by'
                  when new.verified_at is not null then 'verified_at'
                  when new.ai_read is not null then 'ai_read'
                  when new.ai_read_at is not null then 'ai_read_at'
                  when new.document_url is not null then 'document_url'
                  when new.deleted_at is not null then 'deleted_at' end;
  else
    v_col := case when new.verified_by is distinct from old.verified_by then 'verified_by'
                  when new.verified_at is distinct from old.verified_at then 'verified_at'
                  when new.ai_read is distinct from old.ai_read then 'ai_read'
                  when new.ai_read_at is distinct from old.ai_read_at then 'ai_read_at'
                  when new.document_url is distinct from old.document_url then 'document_url'
                  when new.deleted_at is distinct from old.deleted_at then 'deleted_at' end;
  end if;
  if v_col is not null then
    raise exception 'employee_qualifications: % is set by the platform only', v_col
      using errcode = '42501',
            hint = 'verify_employee_qualification ticks a qualification off; set_qualification_document_url sets its file; delete_employee_qualification removes it.';
  end if;
  -- a checked qualification: what the check vouches for (whose it is, what it is, its number, state and dates) stays
  -- as it was checked; a change is a new qualification, through add_employee_qualification, with no check
  if tg_op = 'UPDATE' and (old.verified_at is not null or old.verified_by is not null) then
    v_col := case when new.tenant_id is distinct from old.tenant_id then 'tenant_id'
                  when new.employee_id is distinct from old.employee_id then 'employee_id'
                  when new.qualification_type is distinct from old.qualification_type then 'qualification_type'
                  when new.qualification_number is distinct from old.qualification_number then 'qualification_number'
                  when new.issuing_state is distinct from old.issuing_state then 'issuing_state'
                  when new.issue_date is distinct from old.issue_date then 'issue_date'
                  when new.expiry_date is distinct from old.expiry_date then 'expiry_date' end;
    if v_col is not null then
      raise exception 'employee_qualifications: % of a checked qualification is set by the platform only', v_col
        using errcode = '42501',
              hint = 'add_employee_qualification records changed details as a new qualification, to be ticked off again.';
    end if;
  end if;
  return new;
end $function$;

REVOKE ALL ON FUNCTION public.tg_qualification_tick_and_file_guard() FROM PUBLIC, anon;

-- named to run after trg_person_refs_guard and trg_storage_path_guard (row triggers fire in name order)
DROP TRIGGER IF EXISTS trg_tick_and_file_guard ON public.employee_qualifications;
CREATE TRIGGER trg_tick_and_file_guard BEFORE INSERT OR UPDATE ON public.employee_qualifications
  FOR EACH ROW EXECUTE FUNCTION public.tg_qualification_tick_and_file_guard();

-- 5. The Supabase edge function's phone upload: as the Rust upload.
CREATE OR REPLACE FUNCTION public.worker_mobile_set_qualification_document_url(_session_token text, _qualification_id uuid, _document_url text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE _session record; q record; _what text;
BEGIN
  SELECT * INTO _session FROM public.worker_mobile_validate_session(_session_token) LIMIT 1;
  IF _session.session_id IS NULL THEN RAISE EXCEPTION 'Invalid or expired session'; END IF;
  SELECT * INTO q FROM public.employee_qualifications
   WHERE id = _qualification_id AND deleted_at IS NULL
   FOR UPDATE;
  IF q.id IS NULL OR q.employee_id <> _session.employee_id THEN
    RAISE EXCEPTION 'Qualification not found or not yours';
  END IF;
  IF q.document_url IS NOT DISTINCT FROM _document_url THEN RETURN; END IF;

  -- the check and the AI read were of the file it named (the edge function's AI read, when it works, writes a new one
  -- next, through worker_mobile_set_qualification_ai_read)
  UPDATE public.employee_qualifications
     SET document_url = _document_url, ai_read = NULL, ai_read_at = NULL, verified_by = NULL, verified_at = NULL,
         updated_at = now()
   WHERE id = q.id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  VALUES (_session.tenant_id, (SELECT user_id FROM public.employees WHERE id = q.employee_id),
          'worker_qualification_document_uploaded', 'employee_qualification', q.id,
          jsonb_build_object('document_url', q.document_url, 'verified_by', q.verified_by, 'verified_at', q.verified_at,
                             'ai_read', q.ai_read, 'ai_read_at', q.ai_read_at),
          jsonb_build_object('document_url', _document_url, 'verification_cleared', q.verified_at IS NOT NULL,
                             'ai_read_cleared', q.ai_read IS NOT NULL, 'via', 'worker_mobile'));

  -- in the words of the Rust upload and set_qualification_document_url (3.)
  _what := replace(q.qualification_type::text, '_', ' ');
  PERFORM public._notify_tenant_managers(_session.tenant_id,
    CASE WHEN _document_url IS NULL THEN 'Certificate removed' ELSE 'Certificate uploaded' END,
    coalesce((SELECT full_name FROM public.employees WHERE id = q.employee_id), 'A worker')
      || CASE WHEN _document_url IS NULL
              THEN ' removed the file of their ' || _what
                   || CASE WHEN q.verified_at IS NOT NULL THEN ' — its check was cleared.' ELSE '.' END
              ELSE CASE WHEN nullif(q.document_url, '') IS NOT NULL THEN ' uploaded a new ' ELSE ' uploaded a ' END || _what
                   || CASE WHEN q.verified_at IS NOT NULL THEN ' — its check was cleared; tick it off when checked.'
                           ELSE ' — tick it off when checked.' END
         END,
    'info', '/hr/employees/' || q.employee_id);
END;
$function$;

REVOKE ALL ON FUNCTION public.worker_mobile_set_qualification_document_url(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_mobile_set_qualification_document_url(text, uuid, text) TO service_role;
