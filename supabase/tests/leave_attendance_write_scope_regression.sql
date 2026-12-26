-- 20261114110000_leave_attendance_write_scope (gap NEW-staff-employee-11): only tenant staff approve, reject, create
-- for others or delete leave requests and change or delete attendances; a worker writes only their own request while
-- it is pending (create, edit, withdraw) and only their own attendance while it is open (check in, check out). Runs in
-- CI against a database built from migrations; everything is rolled back.
--
-- Personas (fixtures below), all of tenant A unless named: manager A (no employees row), a second manager linked to
-- an employees row (managers on the payroll), company_admin A, a platform_admin whose profile is tenant A, a viewer, an `employee` login with no employees row (unlinked), a partner, worker A and worker A2
-- (each linked to an employees row), an auditor, and manager B of tenant B.
--
-- Pins:
--   LA  leave attacks: the viewer, the unlinked employee and the partner cannot approve, reject, re-review, create
--       (approved or pending) or delete anyone's request - and the viewer's update is refused with an error, not a
--       silent 0-row success; since 20261217150000 the unlinked employee and the partner (not workers, not office
--       read-only logins) cannot see another worker's request at all, so their update touches no row; worker A cannot approve their own request, touch worker A2's, name another reviewer, cancel an
--       approved request, reopen a rejected one, edit a non-pending one, move one to another employee, create one that
--       is not pending or has a reviewer, create one for A2, or delete one; manager B and the auditor change nothing
--   LL  leave flows that must keep working: worker A creates their own pending request (TimeOff), edits it while
--       pending, withdraws it (TimeOff's cross: rejected, naming themselves or no one); manager A, company_admin A and
--       the platform_admin approve and reject (TimeOff / HR / finaliseApproval shapes), create for another worker
--       (pending or approved) and delete - the linked manager too; review_leave (staff only, unchanged), request_leave,
--       start_approval_workflow, act_on_approval and the worker phone app's worker_mobile_request_leave (called as anon
--       with a session token) still work
--   LR  leave reads are unchanged: worker A sees only their own requests; the viewer and manager A see all of A's
--   AA  attendance attacks: the viewer, the unlinked employee and the partner cannot check anyone out, edit a closed
--       record, check anyone in or delete - the viewer refused by RLS itself with an error (not by the worker clock
--       trigger), the unlinked employee and the partner unable to see the record at all (20261217150000); worker A cannot check out A2, edit their own
--       closed record, delete their own record, insert a closed record, check A2 in, or move their record to A2;
--       manager B and the auditor change nothing
--   AL  attendance flows that must keep working: worker A checks in and checks out themselves; manager A and
--       company_admin A check others in and out, edit and insert closed records (AttendanceTab) and delete; so does the
--       linked manager
--   AW  the server keeps a worker's clock (tg_attendances_worker_clock): worker A's check-in is stamped now() with 0
--       hours whatever time and hours they send (also when the time they send collides with their open record: the
--       duplicate check sees the stamped time); their check-out is stamped now() and worked_hours calculated, whatever
--       hours or check-out time they send; they cannot move a check-in or set hours on an open record (an error).
--       Manager A, company_admin A, the platform_admin and the linked manager (staff who also has an employees row)
--       keep the times and hours they send; so do the service role and a SECURITY DEFINER writer called by worker A
--   AR  attendance reads are unchanged: worker A sees only their own; the viewer sees all of A's
--   C   catalog: the new policies' shape; the existing worker_self_scope and leave_no_self_approve are still there; the
--       clock trigger is a BEFORE INSERT OR UPDATE row trigger, enabled, firing before trg_attendances_dedupe; its
--       function is SECURITY INVOKER with a pinned search_path and not executable by anon or authenticated
--   D   defence in depth (run last): with worker_self_scope and leave_no_self_approve dropped inside the rolled-back
--       transaction, the new policies alone still refuse self-approval and every write to another worker's rows, and
--       still let a worker withdraw their own request and check themselves out; another worker's row does not even
--       reach a worker's update (0 rows: the new USING clauses scope it, not only WITH CHECK); then, with
--       worker_write_scope_update dropped too, the clock trigger alone neither rewrites a closed record's check-out and
--       hours by itself nor lets a worker set new hours on it

\set ON_ERROR_STOP on
begin;

create temp table lw_ctx (k text primary key, v uuid) on commit drop;
create temp table lw_fail (msg text not null) on commit drop;
create temp table lw_res (label text, got text, expect text) on commit drop;
create temp table lw_tok (k text primary key, v text) on commit drop;

-- Runs one statement as a role and login, then undoes it. Returns 'rows:<n>', 'val:<first column>' (p_val), or
-- 'err:<sqlstate>[:perm|:rls|:auditor]:<message>'.
create function pg_temp.lw_try(p_uid uuid, p_sql text, p_val boolean default false, p_role text default 'authenticated')
returns text language plpgsql as $f$
declare
  n bigint;
  v text;
  v_out text;
  v_state text;
  v_msg text;
  v_detail text;
begin
  perform set_config('request.jwt.claims',
    case when p_uid is null then json_build_object('role', p_role)::text
         else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
  perform set_config('role', p_role, true);
  begin
    if p_val then
      execute p_sql into v_out;
      raise exception using errcode = 'P0001', message = 'lw_undo', detail = 'val:' || coalesce(v_out, '<null>');
    end if;
    execute p_sql;
    get diagnostics n = row_count;
    raise exception using errcode = 'P0001', message = 'lw_undo', detail = 'rows:' || n::text;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_detail = pg_exception_detail;
    if v_state = 'P0001' and v_msg = 'lw_undo' then
      v := v_detail;
    else
      v := 'err:' || v_state || case
             when v_msg like 'permission denied%' then ':perm'
             when v_msg like '%row-level security%' then ':rls'
             when v_msg like 'auditor_read_only%' then ':auditor'
             when v_msg like 'attendances: %' then ':clock'
             else '' end || ':' || left(v_msg, 160);
    end if;
  end;
  perform set_config('role', 'postgres', true);
  reset role;
  perform set_config('request.jwt.claims', null, true);
  return coalesce(v, 'err:<null>');
end $f$;

-- 'ok': exactly one row written; 'loud': refused with a 42501 error (the screen shows it); 'rls': refused by row-level
-- security itself; 'clock': refused by the worker clock trigger (42501, its own message); 'refused': a 42501 error
-- or nothing touched; 'uuid': a uuid came back; anything else: the exact result
create function pg_temp.lw_check(p_label text, p_got text, p_expect text) returns void
language plpgsql as $f$
declare
  v_ok boolean;
begin
  v_ok := case p_expect
            when 'ok' then p_got = 'rows:1'
            when 'loud' then coalesce(p_got like 'err:42501%', false)
            when 'rls' then coalesce(p_got like 'err:42501:rls:%', false)
            when 'clock' then coalesce(p_got like 'err:42501:clock:%', false)
            when 'refused' then coalesce(p_got like 'err:42501%' or p_got = 'rows:0', false)
            when 'uuid' then coalesce(p_got ~ '^val:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$', false)
            else p_got is not distinct from p_expect end;
  insert into lw_res values (p_label, p_got, p_expect);
  if not coalesce(v_ok, false) then
    insert into lw_fail values (format('[%s: got %s, expected %s]', p_label, coalesce(p_got, '<null>'), p_expect));
  end if;
end $f$;

create function pg_temp.lw_id(p_k text) returns uuid language sql stable as $f$ select v from lw_ctx where k = p_k $f$;

-- ---- the world --------------------------------------------------------------------------------------------------
do $$
declare
  v_tag text := substr(md5(random()::text), 1, 8);
  v_ta uuid; v_tb uuid;
  v_mgr uuid := gen_random_uuid(); v_cad uuid := gen_random_uuid(); v_pad uuid := gen_random_uuid();
  v_view uuid := gen_random_uuid(); v_unl uuid := gen_random_uuid(); v_par uuid := gen_random_uuid();
  v_wrk uuid := gen_random_uuid(); v_wrk2 uuid := gen_random_uuid(); v_aud uuid := gen_random_uuid();
  v_mgr_b uuid := gen_random_uuid(); v_mgl uuid := gen_random_uuid(); v_cal uuid := gen_random_uuid();
  v_pal uuid := gen_random_uuid();
  e_a uuid; e_a2 uuid; e_m uuid; e_c uuid; e_p uuid; v_id uuid; v_wf uuid;
begin
  insert into public.tenants (name, slug, plan) values ('LW A', 'lwa-' || v_tag, 'business') returning id into v_ta;
  insert into public.tenants (name, slug, plan) values ('LW B', 'lwb-' || v_tag, 'business') returning id into v_tb;
  insert into auth.users (id, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, aud, role)
  select u, 'lw-' || substr(md5(random()::text), 1, 10) || '@example.test', '', now(), '{}'::jsonb, '{}'::jsonb,
         'authenticated', 'authenticated'
    from unnest(array[v_mgr, v_cad, v_pad, v_view, v_unl, v_par, v_wrk, v_wrk2, v_aud, v_mgr_b, v_mgl, v_cal, v_pal]) u;
  insert into public.profiles (id, tenant_id, full_name) values
    (v_mgr, v_ta, 'LW Manager A'), (v_cad, v_ta, 'LW Company admin A'), (v_pad, v_ta, 'LW Platform admin'),
    (v_view, v_ta, 'LW Viewer A'), (v_unl, v_ta, 'LW Unlinked employee A'), (v_par, v_ta, 'LW Partner A'),
    (v_wrk, v_ta, 'LW Worker A'), (v_wrk2, v_ta, 'LW Worker A2'), (v_aud, v_ta, 'LW Auditor A'),
    (v_mgr_b, v_tb, 'LW Manager B'), (v_mgl, v_ta, 'LW Linked manager A'),
    (v_cal, v_ta, 'LW Linked company admin A'), (v_pal, v_ta, 'LW Linked platform admin')
    on conflict (id) do update set tenant_id = excluded.tenant_id, full_name = excluded.full_name;
  insert into public.user_roles (user_id, role) values
    (v_mgr, 'manager'), (v_cad, 'company_admin'), (v_pad, 'platform_admin'), (v_view, 'viewer'), (v_unl, 'employee'),
    (v_par, 'partner'), (v_wrk, 'employee'), (v_wrk2, 'employee'), (v_aud, 'auditor'), (v_mgr_b, 'manager'),
    (v_mgl, 'manager'), (v_cal, 'company_admin'), (v_pal, 'platform_admin')
    on conflict do nothing;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_wrk, 'LW Worker A', true) returning id into e_a;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_wrk2, 'LW Worker A2', true) returning id into e_a2;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_mgl, 'LW Linked manager A', true) returning id into e_m;
  -- staff on the payroll too (an owner-operator): an employees row, so the clock trigger's staff test is what passes them
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_cal, 'LW Linked company admin A', true) returning id into e_c;
  insert into public.employees (tenant_id, user_id, full_name, is_active) values (v_ta, v_pal, 'LW Linked platform admin', true) returning id into e_p;
  insert into lw_ctx values ('mgr_linked', v_mgl), ('e_m', e_m), ('ta', v_ta), ('tb', v_tb), ('mgr', v_mgr), ('cad', v_cad), ('pad', v_pad), ('viewer', v_view),
    ('unlinked', v_unl), ('partner', v_par), ('worker', v_wrk), ('worker2', v_wrk2), ('auditor', v_aud), ('mgr_b', v_mgr_b),
    ('e_a', e_a), ('e_a2', e_a2), ('cad_linked', v_cal), ('e_c', e_c), ('pad_linked', v_pal), ('e_p', e_p);

  -- leave: worker A's pending, approved and rejected requests; worker A2's pending one
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reason)
  values (v_ta, e_a, 'annual', 'pending', current_date + 40, current_date + 42, 'LW own pending') returning id into v_id;
  insert into lw_ctx values ('l_own_pending', v_id);
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reviewed_by)
  values (v_ta, e_a, 'annual', 'approved', current_date + 60, current_date + 61, v_mgr) returning id into v_id;
  insert into lw_ctx values ('l_own_approved', v_id);
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reviewed_by)
  values (v_ta, e_a, 'personal', 'rejected', current_date + 70, current_date + 70, v_mgr) returning id into v_id;
  insert into lw_ctx values ('l_own_rejected', v_id);
  insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reason)
  values (v_ta, e_a2, 'annual', 'pending', current_date + 45, current_date + 46, 'LW A2 pending') returning id into v_id;
  insert into lw_ctx values ('l_a2_pending', v_id);

  -- attendance: an open and a closed record each for worker A and worker A2
  insert into public.attendances (tenant_id, employee_id, check_in) values (v_ta, e_a, now() - interval '3 hours') returning id into v_id;
  insert into lw_ctx values ('at_own_open', v_id);
  insert into public.attendances (tenant_id, employee_id, check_in, check_out, worked_hours)
  values (v_ta, e_a, now() - interval '2 days', now() - interval '2 days' + interval '8 hours', 8) returning id into v_id;
  insert into lw_ctx values ('at_own_closed', v_id);
  insert into public.attendances (tenant_id, employee_id, check_in) values (v_ta, e_a2, now() - interval '4 hours') returning id into v_id;
  insert into lw_ctx values ('at_a2_open', v_id);
  insert into public.attendances (tenant_id, employee_id, check_in, check_out, worked_hours)
  values (v_ta, e_a2, now() - interval '3 days', now() - interval '3 days' + interval '7 hours', 7) returning id into v_id;
  insert into lw_ctx values ('at_a2_closed', v_id);

  -- the approval engine: an active 'leave' workflow (one manager step) and a pending instance on A2's request
  insert into public.approval_workflows (tenant_id, entity_type, name, steps, active)
  values (v_ta, 'leave', 'LW leave', '[{"key": "s1", "label": "Check", "approver_role": "manager"}]'::jsonb, true)
  returning id into v_wf;
  insert into public.approval_instances (tenant_id, workflow_id, entity_type, entity_id, subject, steps, current_step, status)
  values (v_ta, v_wf, 'leave', pg_temp.lw_id('l_a2_pending'), 'LW leave', '[{"key": "s1", "label": "Check", "approver_role": "manager"}]'::jsonb, 0, 'pending')
  returning id into v_id;
  insert into lw_ctx values ('instance', v_id);

  -- the worker phone app: a session for worker A
  insert into lw_tok select 'worker_session', session_token from public.worker_mobile_issue_session(e_a, '{}'::jsonb);
end $$;

-- ---- LA / LL / LR: leave_requests ---------------------------------------------------------------------------------
do $$
declare
  v_ta text := pg_temp.lw_id('ta')::text;
  v_mgr text := pg_temp.lw_id('mgr')::text;
  v_e_a text := pg_temp.lw_id('e_a')::text;
  v_e_a2 text := pg_temp.lw_id('e_a2')::text;
  l_pend text := pg_temp.lw_id('l_own_pending')::text;
  l_appr text := pg_temp.lw_id('l_own_approved')::text;
  l_rej text := pg_temp.lw_id('l_own_rejected')::text;
  l_a2 text := pg_temp.lw_id('l_a2_pending')::text;
  p record;
begin
  -- LA: logins with no linked employees row (the old fall-through)
  for p in select * from (values ('viewer'), ('unlinked'), ('partner')) t(k) loop
    perform pg_temp.lw_check('LA1 ' || p.k || ' approves A2''s pending request',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$update public.leave_requests set status = 'approved', reviewed_by = %L where id = %L$s$, pg_temp.lw_id(p.k), l_a2)), case p.k when 'viewer' then 'loud' else 'rows:0' end);
    perform pg_temp.lw_check('LA2 ' || p.k || ' rejects A2''s pending request',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, pg_temp.lw_id(p.k), l_a2)), case p.k when 'viewer' then 'loud' else 'rows:0' end);
    perform pg_temp.lw_check('LA3 ' || p.k || ' names itself reviewer of A2''s pending request',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$update public.leave_requests set reviewed_by = %L where id = %L$s$, pg_temp.lw_id(p.k), l_a2)), case p.k when 'viewer' then 'loud' else 'rows:0' end);
    perform pg_temp.lw_check('LA4 ' || p.k || ' re-reviews worker A''s approved request (to rejected)',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$update public.leave_requests set status = 'rejected' where id = %L$s$, l_appr)), case p.k when 'viewer' then 'loud' else 'rows:0' end);
    perform pg_temp.lw_check('LA5 ' || p.k || ' deletes A2''s pending request',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$delete from public.leave_requests where id = %L$s$, l_a2)), 'refused');
    perform pg_temp.lw_check('LA6 ' || p.k || ' creates an approved request for A2',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date) values (%L, %L, 'annual', 'approved', current_date + 90, current_date + 95)$s$, v_ta, v_e_a2)), 'loud');
    perform pg_temp.lw_check('LA7 ' || p.k || ' creates a pending request for A2',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$insert into public.leave_requests (tenant_id, employee_id, type, start_date, end_date) values (%L, %L, 'annual', current_date + 90, current_date + 95)$s$, v_ta, v_e_a2)), 'loud');
  end loop;

  -- LA: worker A (linked)
  perform pg_temp.lw_check('LA8 worker A approves their own pending request',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set status = 'approved', reviewed_by = %L where id = %L$s$, pg_temp.lw_id('worker'), l_pend)), 'loud');
  perform pg_temp.lw_check('LA9 worker A rejects A2''s pending request',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, pg_temp.lw_id('worker'), l_a2)), 'refused');
  perform pg_temp.lw_check('LA10 worker A names manager A reviewer of their own pending request',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set reviewed_by = %L where id = %L$s$, v_mgr, l_pend)), 'loud');
  perform pg_temp.lw_check('LA11 worker A withdraws their own request naming manager A reviewer',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, v_mgr, l_pend)), 'loud');
  perform pg_temp.lw_check('LA12 worker A cancels their own approved request',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, pg_temp.lw_id('worker'), l_appr)), 'refused');
  perform pg_temp.lw_check('LA13 worker A reopens their own rejected request',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set status = 'pending', reviewed_by = null where id = %L$s$, l_rej)), 'refused');
  perform pg_temp.lw_check('LA14 worker A edits the dates of their own rejected request',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set end_date = current_date + 75 where id = %L$s$, l_rej)), 'refused');
  perform pg_temp.lw_check('LA15 worker A moves their own pending request to A2',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set employee_id = %L where id = %L$s$, v_e_a2, l_pend)), 'loud');
  perform pg_temp.lw_check('LA16 worker A creates their own request as approved',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date) values (%L, %L, 'annual', 'approved', current_date + 90, current_date + 95)$s$, v_ta, v_e_a)), 'loud');
  perform pg_temp.lw_check('LA17 worker A creates their own request as rejected',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date) values (%L, %L, 'annual', 'rejected', current_date + 90, current_date + 95)$s$, v_ta, v_e_a)), 'loud');
  perform pg_temp.lw_check('LA18 worker A creates their own pending request naming a reviewer',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.leave_requests (tenant_id, employee_id, type, start_date, end_date, reviewed_by) values (%L, %L, 'annual', current_date + 90, current_date + 95, %L)$s$, v_ta, v_e_a, v_mgr)), 'loud');
  perform pg_temp.lw_check('LA19 worker A creates a request for A2',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.leave_requests (tenant_id, employee_id, type, start_date, end_date) values (%L, %L, 'annual', current_date + 90, current_date + 95)$s$, v_ta, v_e_a2)), 'loud');
  perform pg_temp.lw_check('LA20 worker A deletes their own pending request',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$delete from public.leave_requests where id = %L$s$, l_pend)), 'refused');
  -- LA: outside the tenant, and the auditor
  perform pg_temp.lw_check('LA21 manager B approves A2''s pending request',
    pg_temp.lw_try(pg_temp.lw_id('mgr_b'), format($s$update public.leave_requests set status = 'approved' where id = %L$s$, l_a2)), 'refused');
  perform pg_temp.lw_check('LA22 manager B deletes A2''s pending request',
    pg_temp.lw_try(pg_temp.lw_id('mgr_b'), format($s$delete from public.leave_requests where id = %L$s$, l_a2)), 'refused');
  perform pg_temp.lw_check('LA23 the auditor approves A2''s pending request',
    pg_temp.lw_try(pg_temp.lw_id('auditor'), format($s$update public.leave_requests set status = 'approved' where id = %L$s$, l_a2)), 'refused');
  perform pg_temp.lw_check('LA24 the viewer calls review_leave (staff only, unchanged)',
    pg_temp.lw_try(pg_temp.lw_id('viewer'), format($s$select public.review_leave(%L::uuid, true, null)::text$s$, l_a2), true), 'err:P0001:not_authorised');

  -- LL: worker A's own request
  perform pg_temp.lw_check('LL1 worker A creates their own pending request (TimeOff)',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.leave_requests (tenant_id, employee_id, type, start_date, end_date, reason) values (%L, %L, 'annual', current_date + 90, current_date + 95, 'LW new')$s$, v_ta, v_e_a)), 'ok');
  perform pg_temp.lw_check('LL2 worker A withdraws their own pending request naming themselves (TimeOff cross)',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, pg_temp.lw_id('worker'), l_pend)), 'ok');
  perform pg_temp.lw_check('LL3 worker A withdraws their own pending request naming no one',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set status = 'rejected' where id = %L$s$, l_pend)), 'ok');
  perform pg_temp.lw_check('LL4 worker A edits the dates and reason of their own pending request',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.leave_requests set end_date = current_date + 43, reason = 'LW edited', updated_at = now() where id = %L$s$, l_pend)), 'ok');
  perform pg_temp.lw_check('LL5 worker A calls request_leave',
    pg_temp.lw_try(pg_temp.lw_id('worker'), $s$select public.request_leave('annual', current_date + 100, current_date + 101, 'LW rpc')->>'status'$s$, true), 'val:pending');
  perform pg_temp.lw_check('LL6 worker A starts the leave approval on their own request (TimeOff create)',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$select public.start_approval_workflow('leave', %L::uuid, 'LW', 1)::text$s$, l_pend), true), 'uuid');

  -- LL: the approvers
  perform pg_temp.lw_check('LL7 manager A approves A2''s pending request (TimeOff / HR)',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$update public.leave_requests set status = 'approved', reviewed_by = %L where id = %L$s$, v_mgr, l_a2)), 'ok');
  perform pg_temp.lw_check('LL8 company_admin A rejects A2''s pending request',
    pg_temp.lw_try(pg_temp.lw_id('cad'), format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, pg_temp.lw_id('cad'), l_a2)), 'ok');
  perform pg_temp.lw_check('LL9 the platform_admin approves A2''s pending request',
    pg_temp.lw_try(pg_temp.lw_id('pad'), format($s$update public.leave_requests set status = 'approved', reviewed_by = %L where id = %L$s$, pg_temp.lw_id('pad'), l_a2)), 'ok');
  perform pg_temp.lw_check('LL10 manager A rejects through finaliseApproval''s shape (status + updated_at)',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$update public.leave_requests set status = 'rejected', updated_at = now() where id = %L$s$, l_a2)), 'ok');
  perform pg_temp.lw_check('LL11 manager A re-reviews worker A''s approved request',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, v_mgr, l_appr)), 'ok');
  perform pg_temp.lw_check('LL12 manager A creates a pending request for A2 (TimeOff)',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$insert into public.leave_requests (tenant_id, employee_id, type, start_date, end_date) values (%L, %L, 'annual', current_date + 90, current_date + 95)$s$, v_ta, v_e_a2)), 'ok');
  perform pg_temp.lw_check('LL13 manager A records an approved request for A2',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date, reviewed_by) values (%L, %L, 'annual', 'approved', current_date + 90, current_date + 95, %L)$s$, v_ta, v_e_a2, v_mgr)), 'ok');
  perform pg_temp.lw_check('LL14 manager A deletes A2''s pending request',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$delete from public.leave_requests where id = %L$s$, l_a2)), 'ok');
  perform pg_temp.lw_check('LL15 manager A calls review_leave',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$select public.review_leave(%L::uuid, true, 'LW')->>'status'$s$, l_a2), true), 'val:approved');
  perform pg_temp.lw_check('LL17 the linked manager approves A2''s pending request',
    pg_temp.lw_try(pg_temp.lw_id('mgr_linked'), format($s$update public.leave_requests set status = 'approved', reviewed_by = %L where id = %L$s$, pg_temp.lw_id('mgr_linked'), l_a2)), 'ok');
  perform pg_temp.lw_check('LL18 the linked manager re-reviews worker A''s approved request',
    pg_temp.lw_try(pg_temp.lw_id('mgr_linked'), format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, pg_temp.lw_id('mgr_linked'), l_appr)), 'ok');
  perform pg_temp.lw_check('LL19 the linked manager deletes A2''s pending request',
    pg_temp.lw_try(pg_temp.lw_id('mgr_linked'), format($s$delete from public.leave_requests where id = %L$s$, l_a2)), 'ok');
  perform pg_temp.lw_check('LL20 the linked manager creates an approved request for A2',
    pg_temp.lw_try(pg_temp.lw_id('mgr_linked'), format($s$insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date) values (%L, %L, 'annual', 'approved', current_date + 90, current_date + 95)$s$, v_ta, v_e_a2)), 'ok');
  perform pg_temp.lw_check('LL21 worker A requests leave from the phone app (worker_mobile_request_leave, as anon)',
    pg_temp.lw_try(null, format($s$select public.worker_mobile_request_leave(%L, 'annual', current_date + 120, current_date + 121, 'LW phone')::text$s$,
      (select v from lw_tok where k = 'worker_session')), true, 'anon'), 'uuid');
  perform pg_temp.lw_check('LL16 manager A approves the leave instance (act_on_approval)',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$select public.act_on_approval(%L::uuid, 'approve', 'LW')$s$, pg_temp.lw_id('instance')), true), 'val:approved');

  -- LR: reads are unchanged
  perform pg_temp.lw_check('LR1 worker A reads only their own requests',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$select count(*) || '/' || count(*) filter (where employee_id = %L) from public.leave_requests where tenant_id = %L$s$, v_e_a, v_ta), true), 'val:3/3');
  perform pg_temp.lw_check('LR2 the viewer reads every request of A',
    pg_temp.lw_try(pg_temp.lw_id('viewer'), format($s$select count(*)::text from public.leave_requests where tenant_id = %L$s$, v_ta), true), 'val:4');
  perform pg_temp.lw_check('LR3 manager A reads every request of A',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$select count(*)::text from public.leave_requests where tenant_id = %L$s$, v_ta), true), 'val:4');
end $$;

-- ---- AA / AL / AR: attendances ------------------------------------------------------------------------------------
do $$
declare
  v_ta text := pg_temp.lw_id('ta')::text;
  v_e_a text := pg_temp.lw_id('e_a')::text;
  v_e_a2 text := pg_temp.lw_id('e_a2')::text;
  a_open text := pg_temp.lw_id('at_own_open')::text;
  a_closed text := pg_temp.lw_id('at_own_closed')::text;
  a2_open text := pg_temp.lw_id('at_a2_open')::text;
  a2_closed text := pg_temp.lw_id('at_a2_closed')::text;
  p record;
begin
  -- AA: logins with no linked employees row
  for p in select * from (values ('viewer'), ('unlinked'), ('partner')) t(k) loop
    -- the viewer is refused by RLS itself (the clock trigger leaves logins with no employees row to it); the unlinked
    -- employee and the partner cannot see A2's records at all (20261217150000), so their updates touch no row
    perform pg_temp.lw_check('AA1 ' || p.k || ' checks A2 out (Attendances)',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$update public.attendances set check_out = now(), worked_hours = 4 where id = %L$s$, a2_open)), case p.k when 'viewer' then 'rls' else 'rows:0' end);
    perform pg_temp.lw_check('AA2 ' || p.k || ' rewrites A2''s closed record',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$update public.attendances set worked_hours = 40 where id = %L$s$, a2_closed)), case p.k when 'viewer' then 'rls' else 'rows:0' end);
    perform pg_temp.lw_check('AA3 ' || p.k || ' deletes A2''s open record',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$delete from public.attendances where id = %L$s$, a2_open)), 'refused');
    perform pg_temp.lw_check('AA4 ' || p.k || ' checks A2 in',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$insert into public.attendances (tenant_id, employee_id, check_in) values (%L, %L, now())$s$, v_ta, v_e_a2)), 'rls');
  end loop;

  -- AA: worker A
  perform pg_temp.lw_check('AA5 worker A checks A2 out',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set check_out = now(), worked_hours = 4 where id = %L$s$, a2_open)), 'refused');
  -- a closed record does not even reach a worker's update (0 rows: worker_write_scope_update's USING, not the clock)
  perform pg_temp.lw_check('AA6 worker A rewrites their own closed record',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set worked_hours = 40 where id = %L$s$, a_closed)), 'rows:0');
  perform pg_temp.lw_check('AA15 worker A moves the check-out of their own closed record (hours untouched)',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set check_out = check_out + interval '2 hours' where id = %L$s$, a_closed)), 'rows:0');
  perform pg_temp.lw_check('AA7 worker A deletes their own open record',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$delete from public.attendances where id = %L$s$, a_open)), 'refused');
  perform pg_temp.lw_check('AA8 worker A deletes their own closed record',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$delete from public.attendances where id = %L$s$, a_closed)), 'refused');
  perform pg_temp.lw_check('AA9 worker A inserts a closed record for themselves',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.attendances (tenant_id, employee_id, check_in, check_out, worked_hours) values (%L, %L, now() - interval '30 hours', now() - interval '6 hours', 24)$s$, v_ta, v_e_a)), 'loud');
  perform pg_temp.lw_check('AA10 worker A checks A2 in',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.attendances (tenant_id, employee_id, check_in) values (%L, %L, now())$s$, v_ta, v_e_a2)), 'loud');
  perform pg_temp.lw_check('AA11 worker A moves their own open record to A2',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set employee_id = %L where id = %L$s$, v_e_a2, a_open)), 'loud');
  -- AA: outside the tenant, and the auditor
  perform pg_temp.lw_check('AA12 manager B checks A2 out',
    pg_temp.lw_try(pg_temp.lw_id('mgr_b'), format($s$update public.attendances set check_out = now() where id = %L$s$, a2_open)), 'refused');
  perform pg_temp.lw_check('AA13 manager B deletes A2''s record',
    pg_temp.lw_try(pg_temp.lw_id('mgr_b'), format($s$delete from public.attendances where id = %L$s$, a2_open)), 'refused');
  perform pg_temp.lw_check('AA14 the auditor checks A2 out',
    pg_temp.lw_try(pg_temp.lw_id('auditor'), format($s$update public.attendances set check_out = now() where id = %L$s$, a2_open)), 'refused');

  -- AL: worker A on their own records
  perform pg_temp.lw_check('AL1 worker A checks themselves in (Attendances)',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.attendances (tenant_id, employee_id, check_in) values (%L, %L, now())$s$, v_ta, v_e_a)), 'ok');
  perform pg_temp.lw_check('AL2 worker A checks themselves out (Attendances)',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set check_out = now(), worked_hours = 3 where id = %L$s$, a_open)), 'ok');
  perform pg_temp.lw_check('AL3 worker A adds a note to their own open record',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set notes = 'LW note' where id = %L$s$, a_open)), 'ok');
  -- AL: staff
  perform pg_temp.lw_check('AL4 manager A checks A2 in',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$insert into public.attendances (tenant_id, employee_id, check_in) values (%L, %L, now())$s$, v_ta, v_e_a2)), 'ok');
  perform pg_temp.lw_check('AL5 manager A checks A2 out',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$update public.attendances set check_out = now(), worked_hours = 4 where id = %L$s$, a2_open)), 'ok');
  perform pg_temp.lw_check('AL6 company_admin A checks A2 out',
    pg_temp.lw_try(pg_temp.lw_id('cad'), format($s$update public.attendances set check_out = now(), worked_hours = 4 where id = %L$s$, a2_open)), 'ok');
  perform pg_temp.lw_check('AL7 manager A corrects A2''s closed record',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$update public.attendances set worked_hours = 6.5 where id = %L$s$, a2_closed)), 'ok');
  perform pg_temp.lw_check('AL8 manager A inserts a closed record for A2 (AttendanceTab)',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$insert into public.attendances (tenant_id, employee_id, check_in, check_out, worked_hours, notes) values (%L, %L, now() - interval '30 hours', now() - interval '26 hours', 4, 'LW client attendance')$s$, v_ta, v_e_a2)), 'ok');
  perform pg_temp.lw_check('AL10 the linked manager checks A2 out',
    pg_temp.lw_try(pg_temp.lw_id('mgr_linked'), format($s$update public.attendances set check_out = now(), worked_hours = 4 where id = %L$s$, a2_open)), 'ok');
  perform pg_temp.lw_check('AL11 the linked manager corrects A2''s closed record',
    pg_temp.lw_try(pg_temp.lw_id('mgr_linked'), format($s$update public.attendances set worked_hours = 6.5 where id = %L$s$, a2_closed)), 'ok');
  perform pg_temp.lw_check('AL12 the linked manager checks A2 in',
    pg_temp.lw_try(pg_temp.lw_id('mgr_linked'), format($s$insert into public.attendances (tenant_id, employee_id, check_in) values (%L, %L, now())$s$, v_ta, v_e_a2)), 'ok');
  perform pg_temp.lw_check('AL13 the linked manager deletes A2''s open record',
    pg_temp.lw_try(pg_temp.lw_id('mgr_linked'), format($s$delete from public.attendances where id = %L$s$, a2_open)), 'ok');
  perform pg_temp.lw_check('AL9 manager A deletes A2''s closed record',
    pg_temp.lw_try(pg_temp.lw_id('mgr'), format($s$delete from public.attendances where id = %L$s$, a2_closed)), 'ok');

  -- AR: reads are unchanged
  perform pg_temp.lw_check('AR1 worker A reads only their own attendance',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$select count(*) || '/' || count(*) filter (where employee_id = %L) from public.attendances where tenant_id = %L$s$, v_e_a, v_ta), true), 'val:2/2');
  perform pg_temp.lw_check('AR2 the viewer reads every attendance of A',
    pg_temp.lw_try(pg_temp.lw_id('viewer'), format($s$select count(*)::text from public.attendances where tenant_id = %L$s$, v_ta), true), 'val:4');
end $$;

-- ---- AW: the server keeps a worker's clock -----------------------------------------------------------------------
-- a SECURITY DEFINER writer (none exists today; the trigger must leave such code alone): checks an employee in at a
-- given time, whoever calls it (dropped with the suite's rollback)
create function public.lw_definer_check_in(p_tenant uuid, p_emp uuid) returns text
language plpgsql security definer set search_path = public, pg_catalog as $f$
declare
  v text;
begin
  insert into public.attendances (tenant_id, employee_id, check_in, worked_hours)
  values (p_tenant, p_emp, now() - interval '5 hours', 2)
  returning (check_in = now() - interval '5 hours')::text || '|' || worked_hours::text into v;
  return v;
end $f$;
grant execute on function public.lw_definer_check_in(uuid, uuid) to authenticated;

do $$
declare
  v_ta text := pg_temp.lw_id('ta')::text;
  v_e_a text := pg_temp.lw_id('e_a')::text;
  v_e_a2 text := pg_temp.lw_id('e_a2')::text;
  v_e_m text := pg_temp.lw_id('e_m')::text;
  a_open text := pg_temp.lw_id('at_own_open')::text;    -- worker A's open record, checked in now() - 3 hours
  a2_open text := pg_temp.lw_id('at_a2_open')::text;    -- worker A2's open record, checked in now() - 4 hours
  p record;
begin
  -- worker A: the server's clock, whatever the client sends
  perform pg_temp.lw_check('AW1 worker A checks in claiming 30 days ago and 720 hours: stored now() and 0',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.attendances (tenant_id, employee_id, check_in, worked_hours) values (%L, %L, now() - interval '30 days', 720)
      returning (check_in = now())::text || '|' || worked_hours::text$s$, v_ta, v_e_a), true), 'val:true|0');
  perform pg_temp.lw_check('AW2 worker A checks in claiming their open record''s own check-in time: stamped now(), so no duplicate',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$insert into public.attendances (tenant_id, employee_id, check_in) values (%L, %L, now() - interval '3 hours')
      returning (check_in = now())::text$s$, v_ta, v_e_a), true), 'val:true');
  perform pg_temp.lw_check('AW3 worker A checks out claiming 500 hours: stored the 3.00 they worked, checked out now()',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set check_out = now(), worked_hours = 500 where id = %L
      returning worked_hours::text || '|' || (check_out = now())::text$s$, a_open), true), 'val:3.00|true');
  perform pg_temp.lw_check('AW4 worker A checks out 30 days in the future: stored now() and 3.00',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set check_out = now() + interval '30 days' where id = %L
      returning worked_hours::text || '|' || (check_out = now())::text$s$, a_open), true), 'val:3.00|true');
  perform pg_temp.lw_check('AW5 worker A checks out the way Attendances.tsx does (browser time, its own hours)',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set check_out = now(), worked_hours = 3 where id = %L
      returning worked_hours::text || '|' || (check_out = now())::text$s$, a_open), true), 'val:3.00|true');
  perform pg_temp.lw_check('AW6 worker A moves their open record''s check-in back 30 days',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set check_in = check_in - interval '30 days' where id = %L$s$, a_open)), 'clock');
  perform pg_temp.lw_check('AW7 worker A backdates the check-in while checking out',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set check_in = now() - interval '30 days', check_out = now() where id = %L$s$, a_open)), 'clock');
  perform pg_temp.lw_check('AW8 worker A sets 12 hours on their open record without checking out',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set worked_hours = 12 where id = %L$s$, a_open)), 'clock');
  perform pg_temp.lw_check('AW9 worker A edits the note on their open record (hours and times untouched)',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$update public.attendances set notes = 'LW clock note' where id = %L
      returning (check_in = now() - interval '3 hours')::text || '|' || coalesce(worked_hours::text, '<null>')$s$, a_open), true), 'val:true|0');

  -- staff keep what they send (every role is_tenant_staff admits)
  for p in select * from (values ('mgr'), ('cad'), ('pad')) t(k) loop
    perform pg_temp.lw_check('AW10 ' || p.k || ' checks A2 out with 3.5 hours: kept',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$update public.attendances set check_out = now() - interval '30 minutes', worked_hours = 3.5 where id = %L
        returning worked_hours::text || '|' || (check_out = now() - interval '30 minutes')::text$s$, a2_open), true), 'val:3.5|true');
    perform pg_temp.lw_check('AW11 ' || p.k || ' corrects A2''s open check-in an hour earlier: kept',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$update public.attendances set check_in = check_in - interval '1 hour' where id = %L
        returning (check_in = now() - interval '5 hours')::text$s$, a2_open), true), 'val:true');
    perform pg_temp.lw_check('AW12 ' || p.k || ' checks A2 in 8 hours ago with 1 hour: kept',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$insert into public.attendances (tenant_id, employee_id, check_in, worked_hours) values (%L, %L, now() - interval '8 hours', 1)
        returning (check_in = now() - interval '8 hours')::text || '|' || worked_hours::text$s$, v_ta, v_e_a2), true), 'val:true|1');
  end loop;
  -- staff who also have an employees row reach the trigger's staff test (the others leave by its unlinked branch):
  -- every role is_tenant_staff admits keeps its values on its own record and on a worker's
  for p in select * from (values ('mgr_linked', 'e_m'), ('cad_linked', 'e_c'), ('pad_linked', 'e_p')) t(k, e) loop
    perform pg_temp.lw_check('AW13 ' || p.k || ' (staff with an employees row) checks themselves in 2 hours ago: kept',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$insert into public.attendances (tenant_id, employee_id, check_in, worked_hours) values (%L, %L, now() - interval '2 hours', 1)
        returning (check_in = now() - interval '2 hours')::text || '|' || worked_hours::text$s$, v_ta, pg_temp.lw_id(p.e)), true), 'val:true|1');
    perform pg_temp.lw_check('AW16 ' || p.k || ' (staff with an employees row) checks A2 out with 3.5 hours: kept',
      pg_temp.lw_try(pg_temp.lw_id(p.k), format($s$update public.attendances set check_out = now() - interval '30 minutes', worked_hours = 3.5 where id = %L
        returning worked_hours::text || '|' || (check_out = now() - interval '30 minutes')::text$s$, a2_open), true), 'val:3.5|true');
  end loop;

  -- server-side writers keep what they send
  perform pg_temp.lw_check('AW14 the service role records a closed attendance for worker A: kept',
    pg_temp.lw_try(null, format($s$insert into public.attendances (tenant_id, employee_id, check_in, check_out, worked_hours) values (%L, %L, now() - interval '30 hours', now() - interval '26 hours', 4)
      returning (check_in = now() - interval '30 hours')::text || '|' || worked_hours::text$s$, v_ta, v_e_a), true, 'service_role'), 'val:true|4');
  perform pg_temp.lw_check('AW15 a SECURITY DEFINER writer called by worker A checks them in at its own time: kept',
    pg_temp.lw_try(pg_temp.lw_id('worker'), format($s$select public.lw_definer_check_in(%L::uuid, %L::uuid)$s$, v_ta, v_e_a), true), 'val:true|2');
end $$;

-- ---- C: catalog ---------------------------------------------------------------------------------------------------
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('leave_requests', 'worker_write_scope_insert', 'INSERT'), ('leave_requests', 'worker_write_scope_update', 'UPDATE'),
      ('leave_requests', 'worker_no_delete', 'DELETE'), ('attendances', 'worker_write_scope_insert', 'INSERT'),
      ('attendances', 'worker_write_scope_update', 'UPDATE'), ('attendances', 'worker_no_delete', 'DELETE'),
      ('leave_requests', 'worker_self_scope', 'ALL'), ('attendances', 'worker_self_scope', 'ALL'),
      ('leave_requests', 'leave_no_self_approve', 'ALL')) t(tbl, pol, cmd)
  loop
    perform pg_temp.lw_check(format('C1 %s.%s is a RESTRICTIVE %s policy for authenticated', r.tbl, r.pol, r.cmd),
      coalesce((select permissive || ':' || cmd || ':' || roles::text from pg_policies
                 where schemaname = 'public' and tablename = r.tbl and policyname = r.pol), '<missing>'),
      'RESTRICTIVE:' || r.cmd || ':{authenticated}');
  end loop;
  -- no delete branch for unlinked callers survives
  perform pg_temp.lw_check('C2 neither worker_no_delete keeps the my_employee_id() IS NULL branch',
    (select count(*)::text from pg_policies where schemaname = 'public' and tablename in ('leave_requests', 'attendances')
      and policyname = 'worker_no_delete' and qual like '%my_employee_id()%'), '0');
  -- the worker clock trigger
  perform pg_temp.lw_check('C3 attendances_worker_clock: BEFORE INSERT OR UPDATE, FOR EACH ROW, enabled',
    coalesce((select (t.tgtype & 2 = 2)::text || ':' || (t.tgtype & 1 = 1)::text || ':' || (t.tgtype & 4 = 4)::text || ':'
                     || (t.tgtype & 16 = 16)::text || ':' || (t.tgtype & 8 = 8)::text || ':' || t.tgenabled::text
                from pg_trigger t where t.tgrelid = 'public.attendances'::regclass and t.tgname = 'attendances_worker_clock'
                 and t.tgfoid = to_regprocedure('public.tg_attendances_worker_clock()')), '<missing>'),
    'true:true:true:true:false:O');
  perform pg_temp.lw_check('C4 the BEFORE INSERT row triggers fire the clock, then the duplicate check (name order)',
    (select string_agg(t.tgname, ',' order by t.tgname) from pg_trigger t
      where t.tgrelid = 'public.attendances'::regclass and not t.tgisinternal
        and t.tgtype & 1 = 1 and t.tgtype & 2 = 2 and t.tgtype & 4 = 4),
    -- (Q65's 16-hour check-out window fires after the clock, on the stamped times)
    'attendances_worker_clock,attendances_zz_checkout_window,trg_attendances_dedupe,trg_tenant_read_only_guard');
  perform pg_temp.lw_check('C5 tg_attendances_worker_clock is SECURITY INVOKER with a pinned search_path',
    coalesce((select (not p.prosecdef)::text || ':' || coalesce(array_to_string(p.proconfig, ','), '<none>') from pg_proc p
               where p.oid = to_regprocedure('public.tg_attendances_worker_clock()')), '<missing>'), 'true:search_path=public, pg_catalog');
  perform pg_temp.lw_check('C6 anon and authenticated cannot execute tg_attendances_worker_clock',
    case when to_regprocedure('public.tg_attendances_worker_clock()') is null then '<missing>'
         else (has_function_privilege('anon', 'public.tg_attendances_worker_clock()', 'execute')
               or has_function_privilege('authenticated', 'public.tg_attendances_worker_clock()', 'execute'))::text end, 'false');
end $$;

-- ---- D: defence in depth - the new policies alone (the older worker_self_scope and leave_no_self_approve dropped,
-- rolled back with the suite) still keep a worker to their own pending request and their own open record -------------
do $$
declare
  v_ta text := pg_temp.lw_id('ta')::text;
  v_e_a2 text := pg_temp.lw_id('e_a2')::text;
  u uuid := pg_temp.lw_id('worker');
begin
  drop policy leave_no_self_approve on public.leave_requests;
  drop policy worker_self_scope on public.leave_requests;
  drop policy worker_self_scope on public.attendances;
  perform pg_temp.lw_check('D1 worker A approves their own pending request (new policies only)',
    pg_temp.lw_try(u, format($s$update public.leave_requests set status = 'approved', reviewed_by = %L where id = %L$s$, u, pg_temp.lw_id('l_own_pending'))), 'loud');
  perform pg_temp.lw_check('D2 worker A creates their own request as approved (new policies only)',
    pg_temp.lw_try(u, format($s$insert into public.leave_requests (tenant_id, employee_id, type, status, start_date, end_date) values (%L, %L, 'annual', 'approved', current_date + 90, current_date + 95)$s$, v_ta, pg_temp.lw_id('e_a'))), 'loud');
  perform pg_temp.lw_check('D3 worker A rejects A2''s pending request (new policies only)',
    pg_temp.lw_try(u, format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, u, pg_temp.lw_id('l_a2_pending'))), 'rows:0');
  perform pg_temp.lw_check('D4 worker A creates a request for A2 (new policies only)',
    pg_temp.lw_try(u, format($s$insert into public.leave_requests (tenant_id, employee_id, type, start_date, end_date) values (%L, %L, 'annual', current_date + 90, current_date + 95)$s$, v_ta, v_e_a2)), 'loud');
  perform pg_temp.lw_check('D5 worker A moves their own pending request to A2 (new policies only)',
    pg_temp.lw_try(u, format($s$update public.leave_requests set employee_id = %L where id = %L$s$, v_e_a2, pg_temp.lw_id('l_own_pending'))), 'loud');
  perform pg_temp.lw_check('D6 worker A checks A2 out (new policies only)',
    pg_temp.lw_try(u, format($s$update public.attendances set check_out = now(), worked_hours = 4 where id = %L$s$, pg_temp.lw_id('at_a2_open'))), 'rows:0');
  perform pg_temp.lw_check('D7 worker A checks A2 in (new policies only)',
    pg_temp.lw_try(u, format($s$insert into public.attendances (tenant_id, employee_id, check_in) values (%L, %L, now())$s$, v_ta, v_e_a2)), 'loud');
  perform pg_temp.lw_check('D8 worker A moves their own open record to A2 (new policies only)',
    pg_temp.lw_try(u, format($s$update public.attendances set employee_id = %L where id = %L$s$, v_e_a2, pg_temp.lw_id('at_own_open'))), 'loud');
  perform pg_temp.lw_check('D9 worker A still withdraws their own pending request (new policies only)',
    pg_temp.lw_try(u, format($s$update public.leave_requests set status = 'rejected', reviewed_by = %L where id = %L$s$, u, pg_temp.lw_id('l_own_pending'))), 'ok');
  perform pg_temp.lw_check('D10 worker A still checks themselves out (new policies only)',
    pg_temp.lw_try(u, format($s$update public.attendances set check_out = now(), worked_hours = 3 where id = %L$s$, pg_temp.lw_id('at_own_open'))), 'ok');
  -- the clock on its own: with worker_write_scope_update dropped as well, a worker's update reaches their own closed
  -- record; the trigger still never rewrites its check-out or hours by itself, and refuses new hours
  drop policy worker_write_scope_update on public.attendances;
  perform pg_temp.lw_check('D11 worker A notes their own closed record: check-out and hours as they were (clock alone)',
    pg_temp.lw_try(u, format($s$update public.attendances set notes = 'LW late note' where id = %L
      returning worked_hours::text || '|' || (check_out = now() - interval '2 days' + interval '8 hours')::text$s$, pg_temp.lw_id('at_own_closed')), true), 'val:8|true');
  perform pg_temp.lw_check('D12 worker A sets 40 hours on their own closed record (clock alone)',
    pg_temp.lw_try(u, format($s$update public.attendances set worked_hours = 40 where id = %L$s$, pg_temp.lw_id('at_own_closed'))), 'clock');
end $$;

-- report: every failure recorded above
do $$
declare
  r record;
  fails text := '';
  v_n int;
begin
  select count(*) into v_n from lw_res;
  for r in select msg from lw_fail order by msg loop
    fails := fails || coalesce(r.msg || ' ', '[a failure message had a NULL part] ');
  end loop;
  if v_n is null or v_n < 152 then
    fails := fails || coalesce(format('[only %s probes ran] ', coalesce(v_n, 0)), '[leave_attendance_write_scope probe-count failure (message had a NULL part)] ');
  end if;
  if fails is distinct from '' then
    raise exception 'leave attendance write scope regression FAILED: %', coalesce(fails, '<a failure message contained NULL; see the suite>');
  end if;
  raise notice 'leave attendance write scope regression PASS (% probes: LA, LL, LR, AA, AL, AW, AR, C, D)', v_n;
end $$;

rollback;
