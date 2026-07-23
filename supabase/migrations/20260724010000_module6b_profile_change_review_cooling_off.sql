-- Module 6 Part B — bank/super change review with a 24h cooling-off + fraud safeguards.
-- Completes the create-only profile_change_requests pipeline: a worker submits a bank/super change,
-- a manager approves it, and it applies to `employees` only after a 24h cooling-off window during which
-- either side can cancel. Hardenings:
--   H1  Workers can NEVER write bank/super directly (enforced by the Part-A field guard); the ONLY
--       path to those columns is this staff-approved definer RPC.
--   H2  Apply is column-whitelisted per section — a crafted requested_changes payload can only ever
--       touch the three fields of its own section, never salary/role/is_active/etc.
--   H3  No self-review: the reviewer must be tenant staff and cannot be the requester.
--   H4  Cancellable cooling-off: worker (own) or admin can cancel a queued change before it applies.
-- Contact-only sections (emergency_contact) apply immediately — those are already worker-editable.

-- ── 1. Queue columns ───────────────────────────────────────────────────────────────────────────
ALTER TABLE public.profile_change_requests
  ADD COLUMN IF NOT EXISTS effective_at  timestamptz,
  ADD COLUMN IF NOT EXISTS applied_at    timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_at  timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by  uuid;

-- lifecycle: pending → (approved → applied | cancelled) | rejected. emergency_contact goes pending → applied.

-- ── 2. Internal helpers (never anon/authenticated-executable) ────────────────────────────────────
CREATE OR REPLACE FUNCTION public._pcr_notify(p_tenant uuid, p_user uuid, p_title text, p_msg text, p_type text DEFAULT 'info')
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
BEGIN
  IF p_user IS NULL OR p_tenant IS NULL THEN RETURN; END IF;
  INSERT INTO public.notifications (tenant_id, user_id, title, message, type, link)
    VALUES (p_tenant, p_user, p_title, p_msg, COALESCE(p_type,'info'), '/worker');
END; $$;
REVOKE ALL ON FUNCTION public._pcr_notify(uuid,uuid,text,text,text) FROM public, anon, authenticated;

-- Applies ONE approved request's whitelisted columns to employees. Explicit columns == the whitelist.
CREATE OR REPLACE FUNCTION public._pcr_apply(r public.profile_change_requests)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE c jsonb := r.requested_changes;
BEGIN
  IF r.field_section = 'bank' THEN
    UPDATE public.employees SET
      bank_bsb            = COALESCE(c->>'bank_bsb', bank_bsb),
      bank_account_number = COALESCE(c->>'bank_account_number', bank_account_number),
      bank_account_name   = COALESCE(c->>'bank_account_name', bank_account_name),
      updated_at = now()
    WHERE id = r.employee_id;
  ELSIF r.field_section = 'super' THEN
    UPDATE public.employees SET
      super_fund_name     = COALESCE(c->>'super_fund_name', super_fund_name),
      super_member_number = COALESCE(c->>'super_member_number', super_member_number),
      super_usi           = COALESCE(c->>'super_usi', super_usi),
      updated_at = now()
    WHERE id = r.employee_id;
  ELSIF r.field_section = 'emergency_contact' THEN
    UPDATE public.employees SET
      emergency_contact_name         = COALESCE(c->>'emergency_contact_name', emergency_contact_name),
      emergency_contact_phone        = COALESCE(c->>'emergency_contact_phone', emergency_contact_phone),
      emergency_contact_relationship = COALESCE(c->>'emergency_contact_relationship', emergency_contact_relationship),
      updated_at = now()
    WHERE id = r.employee_id;
  ELSE
    RAISE EXCEPTION 'unsupported change section: %', r.field_section;
  END IF;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    VALUES (r.tenant_id, auth.uid(), 'profile_change_applied', 'profile_change_requests', r.id,
            jsonb_build_object('section', r.field_section));
END; $$;
REVOKE ALL ON FUNCTION public._pcr_apply(public.profile_change_requests) FROM public, anon, authenticated;

-- ── 3. Staff review (approve / reject) ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.review_profile_change(p_id uuid, p_approve boolean, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); r public.profile_change_requests; v_status text; v_eff timestamptz;
BEGIN
  SELECT * INTO r FROM public.profile_change_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'change request not found'; END IF;

  -- H3: reviewer must be tenant staff in the request's tenant, and not the requester.
  IF NOT (public.is_tenant_staff(v_uid) AND r.tenant_id = public.get_user_tenant_id(v_uid)) THEN
    RAISE EXCEPTION 'only tenant staff may review change requests';
  END IF;
  IF v_uid = r.requested_by THEN RAISE EXCEPTION 'you cannot review your own change request'; END IF;
  IF r.status <> 'pending' THEN RAISE EXCEPTION 'this request has already been reviewed (%).', r.status; END IF;
  IF r.field_section NOT IN ('bank','super','emergency_contact') THEN
    RAISE EXCEPTION 'unsupported change section: %', r.field_section;
  END IF;

  IF NOT p_approve THEN
    UPDATE public.profile_change_requests
       SET status='rejected', reviewed_by=v_uid, reviewed_at=now(), review_notes=p_note
     WHERE id=p_id;
    PERFORM public._pcr_notify(r.tenant_id, r.requested_by, 'Change request declined',
      format('Your %s change was declined.%s', replace(r.field_section,'_',' '),
             CASE WHEN p_note IS NOT NULL THEN ' Note: '||p_note ELSE '' END), 'warning');
    RETURN jsonb_build_object('status','rejected');
  END IF;

  -- Approve. Contact details apply now; bank/super queue for a 24h cooling-off.
  IF r.field_section = 'emergency_contact' THEN
    PERFORM public._pcr_apply(r);
    UPDATE public.profile_change_requests
       SET status='applied', reviewed_by=v_uid, reviewed_at=now(), review_notes=p_note,
           effective_at=now(), applied_at=now()
     WHERE id=p_id;
    PERFORM public._pcr_notify(r.tenant_id, r.requested_by, 'Change request applied',
      'Your emergency contact change has been applied.', 'success');
    RETURN jsonb_build_object('status','applied');
  END IF;

  v_eff := now() + interval '24 hours';
  UPDATE public.profile_change_requests
     SET status='approved', reviewed_by=v_uid, reviewed_at=now(), review_notes=p_note, effective_at=v_eff
   WHERE id=p_id;
  PERFORM public._pcr_notify(r.tenant_id, r.requested_by, 'Change request approved',
    format('Your %s change was approved and will take effect after a 24-hour safety window (about %s). You can cancel it before then.',
           replace(r.field_section,'_',' '), to_char(v_eff, 'FMDay DD Mon HH24:MI')), 'info');
  RETURN jsonb_build_object('status','approved','effective_at',v_eff);
END; $$;
REVOKE ALL ON FUNCTION public.review_profile_change(uuid,boolean,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.review_profile_change(uuid,boolean,text) TO authenticated;

-- ── 4. Cancel a queued change (H4) — worker (own) or staff, before it applies ────────────────────
CREATE OR REPLACE FUNCTION public.cancel_profile_change(p_id uuid, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE v_uid uuid := auth.uid(); r public.profile_change_requests; v_is_staff boolean;
BEGIN
  SELECT * INTO r FROM public.profile_change_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'change request not found'; END IF;
  v_is_staff := public.is_tenant_staff(v_uid) AND r.tenant_id = public.get_user_tenant_id(v_uid);
  IF NOT (v_is_staff OR r.requested_by = v_uid) THEN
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
END; $$;
REVOKE ALL ON FUNCTION public.cancel_profile_change(uuid,text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.cancel_profile_change(uuid,text) TO authenticated;

-- ── 5. Scheduled apply of due (cooling-off elapsed) changes ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.apply_due_profile_changes()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE r public.profile_change_requests; v_count int := 0;
BEGIN
  FOR r IN
    SELECT * FROM public.profile_change_requests
     WHERE status='approved' AND applied_at IS NULL AND cancelled_at IS NULL
       AND effective_at IS NOT NULL AND effective_at <= now()
     ORDER BY effective_at
     FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public._pcr_apply(r);
    UPDATE public.profile_change_requests SET status='applied', applied_at=now() WHERE id=r.id;
    PERFORM public._pcr_notify(r.tenant_id, r.requested_by, 'Change applied',
      format('Your %s change is now in effect.', replace(r.field_section,'_',' ')), 'success');
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END; $$;
REVOKE ALL ON FUNCTION public.apply_due_profile_changes() FROM public, anon, authenticated;

-- ── 6. Notify tenant admins when a bank/super/emergency request is raised ─────────────────────────
CREATE OR REPLACE FUNCTION public.pcr_notify_admins() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public','pg_catalog' AS $$
DECLARE a record;
BEGIN
  IF NEW.status = 'pending' AND NEW.field_section IN ('bank','super','emergency_contact') THEN
    FOR a IN
      SELECT DISTINCT ur.user_id
        FROM public.user_roles ur
        JOIN public.profiles pr ON pr.id = ur.user_id
       WHERE pr.tenant_id = NEW.tenant_id
         AND ur.role IN ('company_admin','platform_admin')
    LOOP
      PERFORM public._pcr_notify(NEW.tenant_id, a.user_id, 'Profile change request',
        format('A worker submitted a %s change for review.', replace(NEW.field_section,'_',' ')), 'info');
    END LOOP;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS pcr_notify_admins ON public.profile_change_requests;
CREATE TRIGGER pcr_notify_admins AFTER INSERT ON public.profile_change_requests
  FOR EACH ROW EXECUTE FUNCTION public.pcr_notify_admins();

-- ── 7. Cron: apply due changes every 30 minutes ──────────────────────────────────────────────────
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='apply-due-profile-changes') THEN
    PERFORM cron.unschedule('apply-due-profile-changes');
  END IF;
  PERFORM cron.schedule('apply-due-profile-changes', '*/30 * * * *', 'SELECT public.apply_due_profile_changes();');
END $$;
