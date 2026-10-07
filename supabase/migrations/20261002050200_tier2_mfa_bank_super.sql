-- Tier 2: bank and super profile changes need MFA even with the dual-factor override OFF.
--
-- Owner decision on PR #45 ("When two-approver mode is off, should bank and super changes still need
-- MFA? Yes."). 20261002050000 made review_profile_change() ask for aal2 only while
-- public._dual_factor_on(); with the override off a password-only (aal1) session could approve a bank
-- or super change on its own. Now:
--
--   * approving a bank or super change needs an MFA-verified session (aal2) in BOTH modes;
--   * the second, distinct Tier 2 approver is still required only while the override is on;
--   * rejecting stays a single action at any level (declining a change can't move money);
--   * emergency contact changes are unchanged (one Tier 2 approver, applied at once, no MFA).
--
-- Body is 20261002050000's with the aal2 check moved ahead of the override branch.

create or replace function public.review_profile_change(p_id uuid, p_approve boolean, p_note text default null)
returns jsonb language plpgsql volatile security definer set search_path to 'public', 'pg_catalog' as $$
declare v_uid uuid := auth.uid(); r public.profile_change_requests; v_eff timestamptz; v_name text;
begin
  select * into r from public.profile_change_requests where id = p_id for update;
  if not found then raise exception 'change request not found'; end if;

  -- H3: reviewer must be tenant staff in the request's tenant, and not the requester.
  if not (public.is_tenant_staff(v_uid) and r.tenant_id = public.get_user_tenant_id(v_uid)) then
    raise exception 'only tenant staff may review change requests';
  end if;
  if v_uid = r.requested_by then raise exception 'you cannot review your own change request'; end if;
  if r.status <> 'pending' then raise exception 'this request has already been reviewed (%).', r.status; end if;
  if r.field_section not in ('bank', 'super', 'emergency_contact') then
    raise exception 'unsupported change section: %', r.field_section;
  end if;

  if not p_approve then
    update public.profile_change_requests
       set status = 'rejected', reviewed_by = v_uid, reviewed_at = now(), review_notes = p_note
     where id = p_id;
    insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
    values (r.tenant_id, v_uid, 'profile_change_rejected', 'profile_change_requests', r.id,
            jsonb_build_object('section', r.field_section, 'first_approved_by', r.first_approved_by));
    perform public._pcr_notify(r.tenant_id, r.requested_by, 'Change request declined',
      format('Your %s change was declined.%s', replace(r.field_section, '_', ' '),
             case when p_note is not null then ' Note: ' || p_note else '' end), 'warning');
    return jsonb_build_object('status', 'rejected');
  end if;

  -- Approve. Contact details apply now; bank/super queue for a 24h cooling-off.
  if r.field_section = 'emergency_contact' then
    perform public._pcr_apply(r);
    update public.profile_change_requests
       set status = 'applied', reviewed_by = v_uid, reviewed_at = now(), review_notes = p_note,
           effective_at = now(), applied_at = now()
     where id = p_id;
    perform public._pcr_notify(r.tenant_id, r.requested_by, 'Change request applied',
      'Your emergency contact change has been applied.', 'success');
    return jsonb_build_object('status', 'applied');
  end if;

  -- Tier 2 rule: approving a bank or super change ALWAYS needs MFA (aal2), whatever the dual-factor
  -- override says (owner decision on PR #45, 20261002050200). The override only adds the second step:
  -- while it is on, two distinct approvers; the first approval is recorded, the cooling-off starts at
  -- the second.
  if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if public._dual_factor_on() then
    if r.first_approved_by is null then
      select coalesce(nullif(btrim(p.full_name), ''), 'a Tier 2 approver') into v_name from public.profiles p where p.id = v_uid;
      update public.profile_change_requests
         set first_approved_by = v_uid, first_approved_by_name = coalesce(v_name, 'a Tier 2 approver'), first_approved_at = now(),
             review_notes = p_note
       where id = p_id;
      insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
      values (r.tenant_id, v_uid, 'profile_change_first_approval', 'profile_change_requests', r.id,
              jsonb_build_object('section', r.field_section));
      return jsonb_build_object('status', 'pending_second_approval', 'first_approved_by', v_uid);
    end if;
    if r.first_approved_by = v_uid then raise exception 'second_approver_required' using errcode = '42501'; end if;
  end if;

  v_eff := now() + interval '24 hours';
  update public.profile_change_requests
     set status = 'approved', reviewed_by = v_uid, reviewed_at = now(),
         review_notes = coalesce(nullif(btrim(coalesce(p_note, '')), ''), review_notes), effective_at = v_eff
   where id = p_id;
  insert into public.audit_logs (tenant_id, user_id, action, entity_type, entity_id, new_data)
  values (r.tenant_id, v_uid, 'profile_change_approved', 'profile_change_requests', r.id,
          jsonb_build_object('section', r.field_section, 'first_approved_by', r.first_approved_by, 'effective_at', v_eff,
                             'dual_factor', public._dual_factor_on()));
  perform public._pcr_notify(r.tenant_id, r.requested_by, 'Change request approved',
    format('Your %s change was approved and will take effect after a 24-hour safety window (about %s). You can cancel it before then.',
           replace(r.field_section, '_', ' '), to_char(v_eff, 'FMDay DD Mon HH24:MI')), 'info');
  return jsonb_build_object('status', 'approved', 'effective_at', v_eff);
end; $$;
revoke all on function public.review_profile_change(uuid, boolean, text) from public, anon;
grant execute on function public.review_profile_change(uuid, boolean, text) to authenticated;

comment on function public.review_profile_change(uuid, boolean, text) is
  'Review a worker profile change. Tier 2 (manager / company_admin / platform_admin of the request''s tenant), never the requester. Bank and super approvals need MFA (aal2) always, and two distinct approvers while the dual-factor override is on; the 24 h cooling-off starts at the final approval. Emergency contact applies at once. Reject is a single action.';
