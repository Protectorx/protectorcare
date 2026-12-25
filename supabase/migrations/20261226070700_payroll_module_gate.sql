-- The pay run's server functions check the payroll module (board task SEC7E; SEC7 part d meets SEC6).
--
-- SEC6 (20261226060300_module_entitlement_on_data) gates each paid module on its data: payroll's tables are read
-- while public.module_data_readable(array['payroll']) holds and written while public.module_in_use(array['payroll'])
-- holds (switched on, in the plan, not expired), and its write trigger holds a signed-in login's writes on every path.
-- SEC7 part d (20261225195500_server_pay_run_writes) made the server the only writer of the pay run, through
-- SECURITY DEFINER functions that run past the policies: their writes meet SEC6's write trigger, but their reads do
-- not (the preview works the run out from attendance, rates and earlier runs; the super batch's helper reads and locks
-- a run), and an organisation that may not use payroll got a table-level error at best.
--
-- Each of SEC7 part d's functions now asks SEC6's own check first, and refuses as SEC6's functions do
-- (module_not_enabled, 42501):
--   - _payroll_caller_tenant(), which every one of them but two calls first: preview_payroll_run,
--     generate_payroll_run, approve_payroll_run, mark_payroll_run_paid, set_payroll_run_notes and
--     payroll_approval_policy;
--   - set_payroll_second_approver, which checks its caller itself;
--   - payroll_run_status_for_super_batch, which answers NULL (no status, no lock) as it does for anyone else who may
--     not batch the run; the super batch itself refuses first, with module_not_enabled (SEC6B);
--   - discard_payroll_run_draft (20260929050000), the pay run's other way out of a draft, which generate also calls
--     when it replaces one (for the same caller, already checked). Like the others it judges the caller's own
--     organisation: a platform admin discarding another organisation's draft is held to the platform's.
-- Each of them acts on the pay run (or serves the screen that does), so each needs payroll in use, not only readable:
-- in the read-only window after expiry an organisation still reads and downloads its runs and payslips through the
-- policies and get_my_payslips, but works out, approves, pays or discards no run.
--
-- Not gated, on purpose (coordinator, 26 Dec 2026): the worker app's payslip reads (worker_mobile_get_work_board's
-- paid runs, worker_mobile_get_payslip_detail). A worker keeps their own payslips whatever their employer's plan
-- (payroll switched off or not in the plan hides nothing): they are the worker's own pay records, which the Fair Work
-- rules expect to stay available to them. Expiry is SEC6's: the worker app's sessions stop once the organisation is no
-- longer open (read-only or closed: worker_mobile_validate_session), and in the read-only window a worker who signs in
-- on the web still sees their payslips (get_my_payslips).

-- ── the caller: signed in, staff of their own organisation, not an auditor, and payroll in use ───────────────────
CREATE OR REPLACE FUNCTION public._payroll_caller_tenant()
RETURNS uuid LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING errcode = '28000'; END IF;
  IF public.current_user_is_auditor() THEN
    RAISE EXCEPTION 'auditor_read_only: an auditor reads pay runs but never writes them' USING errcode = '42501';
  END IF;
  IF NOT public.is_tenant_staff(v_uid) THEN
    RAISE EXCEPTION 'forbidden: only a manager, company admin or platform admin runs payroll' USING errcode = '42501';
  END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  IF v_tenant IS NULL THEN RAISE EXCEPTION 'forbidden: no organisation' USING errcode = '42501'; END IF;
  -- SEC6's check for the caller's organisation: payroll switched on, in its plan, and not expired
  IF NOT public.module_in_use(array['payroll']) THEN
    RAISE EXCEPTION 'module_not_enabled: payroll is not available to your organisation now: it is switched off, its plan does not include it, or its trial or payment has lapsed'
      USING errcode = '42501';
  END IF;
  RETURN v_tenant;
END $$;

-- ── who approves pay runs: an admin's setting, for an organisation that runs payroll ──────────────────────────────
CREATE OR REPLACE FUNCTION public.set_payroll_second_approver(_required boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_old boolean;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated' USING errcode = '28000'; END IF;
  IF public.current_user_is_auditor()
     OR NOT (public.has_role(v_uid, 'company_admin'::public.app_role) OR public.has_role(v_uid, 'platform_admin'::public.app_role)) THEN
    RAISE EXCEPTION 'forbidden: only an admin changes who approves pay runs' USING errcode = '42501';
  END IF;
  IF public._dual_factor_on() AND NOT public._is_aal2() THEN
    RAISE EXCEPTION 'mfa_required: changing who approves pay runs needs your second sign-in factor' USING errcode = '42501';
  END IF;
  IF NOT public.module_in_use(array['payroll']) THEN
    RAISE EXCEPTION 'module_not_enabled: payroll is not available to your organisation now: it is switched off, its plan does not include it, or its trial or payment has lapsed'
      USING errcode = '42501';
  END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  SELECT payroll_requires_second_approver INTO v_old FROM public.tenants WHERE id = v_tenant FOR UPDATE;
  UPDATE public.tenants SET payroll_requires_second_approver = _required WHERE id = v_tenant;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  VALUES (v_tenant, v_uid, 'payroll_second_approver_set', 'tenant', v_tenant, jsonb_build_object('payroll_requires_second_approver', v_old),
          jsonb_build_object('payroll_requires_second_approver', _required, 'in_effect', public._payroll_requires_second_approver(v_tenant)));
  RETURN public.payroll_approval_policy();
END $$;

-- ── the super batch's lock on its run: staff of an organisation that may use payroll now ──────────────────────────
CREATE OR REPLACE FUNCTION public.payroll_run_status_for_super_batch(_run_id uuid)
RETURNS text LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_catalog' AS $$
DECLARE v_status text;
BEGIN
  -- staff only, and payroll in use (the super batch checks both first): anyone else gets no status and takes no lock
  IF auth.uid() IS NULL OR NOT public.is_tenant_staff(auth.uid()) OR NOT public.module_in_use(array['payroll']) THEN
    RETURN NULL;
  END IF;
  SELECT status INTO v_status FROM public.payroll_runs
   WHERE id = _run_id AND tenant_id = public.get_user_tenant_id(auth.uid()) FOR NO KEY UPDATE;
  RETURN v_status;
END $$;

-- ── discarding a draft: the same check, after the caller's staff check and before the run is read ───────────────
CREATE OR REPLACE FUNCTION public.discard_payroll_run_draft(_run_id uuid, _reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
declare
  v_uid uuid := auth.uid(); v_run public.payroll_runs; v_reason text := btrim(coalesce(_reason, ''));
  v_adj int; v_cancel int; v_km int; v_entries int;
begin
  if v_uid is null then raise exception 'unauthenticated' using errcode = '28000'; end if;
  if not public.is_tenant_staff(v_uid) then
    raise exception 'forbidden: only a manager, company admin or platform admin can discard a pay run' using errcode = '42501';
  end if;
  -- SEC6's check for the caller's organisation (SEC7E): payroll switched on, in its plan, and not expired
  if not public.module_in_use(array['payroll']) then
    raise exception 'module_not_enabled: payroll is not available to your organisation now: it is switched off, its plan does not include it, or its trial or payment has lapsed'
      using errcode = '42501';
  end if;
  select * into v_run from public.payroll_runs where id = _run_id for update;
  if v_run.id is null then raise exception 'payroll run not found'; end if;
  if not public.has_role(v_uid, 'platform_admin'::public.app_role) and v_run.tenant_id is distinct from public.get_user_tenant_id(v_uid) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if v_run.status <> 'draft' then
    raise exception 'PAYROLL_LOCKED: run % is % and cannot be discarded — correct its entries instead', v_run.run_number, v_run.status;
  end if;
  if length(v_reason) < 10 then raise exception 'reason_required: say why the draft is discarded (at least 10 characters)'; end if;
  if exists (select 1 from public.super_batches where payroll_run_id = _run_id)
     or exists (select 1 from public.super_records where payroll_run_id = _run_id and (batch_id is not null or status = 'paid')) then
    raise exception 'super_already_batched: super from run % is already in a clearing-house batch', v_run.run_number;
  end if;

  update public.payroll_entry_corrections set adjustment_status = 'pending', applied_run_id = null,
         applied_entry_id = null, applied_at = null
   where applied_run_id = _run_id and adjustment_status = 'applied';
  get diagnostics v_adj = row_count;
  update public.cancellation_pay_items set status = 'pending', payroll_run_id = null, updated_at = now()
   where payroll_run_id = _run_id and status = 'paid';
  get diagnostics v_cancel = row_count;
  update public.km_reimbursements set added_to_payroll = false, payroll_run_id = null
   where payroll_run_id = _run_id;
  get diagnostics v_km = row_count;
  delete from public.super_records where payroll_run_id = _run_id;
  delete from public.payroll_entries where payroll_run_id = _run_id;
  get diagnostics v_entries = row_count;
  delete from public.payroll_runs where id = _run_id;

  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, old_data, new_data)
  values (v_run.tenant_id, v_uid, 'payroll_run_discarded', 'payroll_run', _run_id, to_jsonb(v_run),
          jsonb_build_object('reason', v_reason, 'entries', v_entries, 'adjustments_released', v_adj,
                             'cancellation_items_released', v_cancel, 'km_released', v_km));
  return jsonb_build_object('run_number', v_run.run_number, 'entries', v_entries, 'adjustments_released', v_adj,
                            'cancellation_items_released', v_cancel, 'km_released', v_km);
end $function$;

-- (CREATE OR REPLACE keeps each function's grants: _payroll_caller_tenant stays revoked from clients, the other three
-- granted to authenticated only.)
