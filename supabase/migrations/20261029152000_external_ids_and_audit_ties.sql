-- Task #12 round 3: external ids are server-only, the approval engine checks its subject's tenant, compliance purchases
-- are not client-written, and a client audit row is the caller's own. Applies after 20261029150000 and 20261029151000.
--
-- Found in round 2's abuse test (scratchpad/t12/wf12b.json, result.abuse) and fixer B's report (result.store):
--   F1  basiq_connections took any basiq_user_id / connection_id from a client (the FOR ALL tenant policy tied only
--       tenant_id), and any login could set profiles.basiq_user_id ('Users can update own profile'). basiq-sync then
--       read tenant B's Basiq user's transactions with the platform's SERVER_ACCESS token into tenant A's bank account,
--       and basiq-connect minted a consent token for B's Basiq user. Now: a client cannot insert a connection or
--       change its Basiq ids (only disconnectBasiq's status update is left), profiles.basiq_user_id is server-only
--       (profiles' client UPDATE is an explicit column grant of the columns src/ updates: full_name, avatar_url,
--       updated_at), and basiq-sync refuses a connection whose Basiq user is not the one the server recorded on a
--       profile of the connection's tenant (supabase/functions/basiq-sync). The sweep of supabase/functions for every
--       column read and then sent to an external API (Basiq, Stripe, Xero / MYOB / QuickBooks, PRODA, CCSS, SES,
--       Twilio, inbound mail) adds the reference map's kind `external`; the gate's new rule G6 fails when a client
--       role holds INSERT or UPDATE on one (subscriptions' Stripe ids: refused by its billing guard trigger, which
--       the map names). The sweep's table is in docs/security/security-definer-triage.md, "Round 3".
--   F2  start_approval_workflow (SECURITY DEFINER, so the RLS ties never run in it: its owner bypasses RLS) wrote any
--       caller-supplied entity id into approval_instances. Now it looks the entity up by its mapped type (the
--       reference map's approval_instances rows, the ones the tie reads) and raises 42501 unless the entity is the
--       caller's tenant's; an unmapped type or a missing entity is refused. The map gains the types the app really
--       starts (expense, leave, restrictive_practice, service_change_request).
--   ST-1  compliance_doc_purchases' client INSERT policy let a company_admin record a 'completed' purchase for
--       nothing and then download the paid document ('Purchasers can download compliance docs'). No code writes
--       purchases (purchases are compliance_doc_entitlements, written by payments-webhook with the service role):
--       the policy, its tie and the client write privileges go.
--   E5  audit_logs: every client writer sets user_id to the signed-in user (logAudit / logAuditAction, RosteringTab's
--       override row; the offline replay sends only the signed-in user's own queued rows since round 3's offline
--       fix). A RESTRICTIVE insert policy now requires user_id = auth.uid() and refuses the action names only
--       SECURITY DEFINER and edge code write (public.audit_server_only_actions(), which the gate's new rule G7
--       reads), so a member can no longer forge a colleague's row or a server event.
--
-- Sections: 1 audit_logs; 2 external ids; 3 start_approval_workflow; 4 compliance_doc_purchases; 5 the reference map
-- (20261029150000's, with the round-3 rows); 6 the gate (20261029150000's, plus G6 and G7); 7 the self-check.
-- Re-applying this migration is a no-op: functions are replaced, policies dropped and re-created, revokes and
-- grants repeat. Re-applying 20261029150000 restores its map and gate: re-apply all three in order.

-- ---- 1. audit_logs: a client row is the caller's own, and never a server event --------------------------------
-- audit_server_only_actions(): the action names only SECURITY DEFINER functions (their INSERT INTO audit_logs
-- literals, CASE branches and the values of the prefixed ones such as 'timesheet_' || v_new; the
-- _coordination_audit callers) and edge functions (service role: participant-reports, generate-payslip,
-- enqueue-ccs-claims, billing/resync, print-document, family-portal-data) write, minus every name a client writer in
-- src/ writes (logAudit / logAuditAction / executeModuleAction call sites, migrateMutation's created / updated /
-- deleted / upserted, RosteringTab's childcare_rostering_override, the offline queue's insert_<table> /
-- update_<table>). Shared names (created, updated, deleted, data_import, childcare_rostering_override) stay
-- client-writable. user_role_granted / user_role_revoked are task #5's grant_user_role / revoke_user_role.
-- Merge step (with #4, #5, #7): #4's subcontractor_claim_* (review_subcontractor_claim, bill_completed_shift,
-- tg_shift_link_release_claim_reset) and funder_payment_recorded (record_funder_payment), and #7's
-- ai_connection_unreadable (supabase/functions/_shared/tenant-ai.ts, service role); no src/ client writer uses them.
-- Derivation: scratchpad/t12/fix3-db/audit_actions.py, client_actions.py. The gate (G7) and the suite read it.
create or replace function public.audit_server_only_actions()
returns text[]
language sql
immutable
parallel safe
set search_path = pg_catalog
as $f$
  select array[
    'ai_auto_act_mistake', 'ai_connection_unreadable', 'api_client_created', 'applicant_hired', 'approve',
    'audit_export',
    'audit_export_approved', 'audit_export_declined', 'audit_export_requested', 'auditor_consent_bypass',
    'auditor_document_opened', 'auditor_export', 'auditor_session_started', 'auto_linked', 'billing_resync',
    'billing_resync_dry_run', 'billing_run_created', 'billing_run_status', 'br1_subcontractor_referred',
    'br1_transition_cancelled', 'br1_transition_completed', 'br1_transition_declared',
    'br1_transition_notice_started', 'br1_transition_rejected', 'br1_transition_verified', 'branding_updated',
    'cancellation_pay_superseded', 'care_plan_approved', 'care_plan_ndis_decrypt', 'care_plan_rejected',
    'ccs_enqueue_single_booking', 'chat_channel_archived', 'claim_ndis_decrypt', 'claim_ndis_draft_failed',
    'claim_outside_funding_periods', 'claim_priced_above_recommended_max', 'cleared',
    'client_document_opened_in_app', 'client_document_shared', 'client_document_unshared', 'client_ndis_lookup',
    'client_pii_decrypt', 'client_pii_match', 'compliance_chase', 'compliance_escalate', 'coordinator_assigned',
    'coordinator_assignment_updated', 'coordinator_designated', 'coordinator_designation_revoked',
    'coordinator_unassigned', 'demo_data_cleared', 'document_request_fulfilled', 'document_verified',
    'dual_factor_disabled', 'dual_factor_enabled', 'email_campaign_failed', 'email_campaign_scheduled',
    'email_campaign_sent', 'email_campaign_unscheduled', 'employee_bank_decrypt', 'employee_details_updated',
    'engagement_classification_set', 'entity_bank_decrypt', 'entity_contact_updated', 'fairness_alert_actioned',
    'family_access_revoked', 'family_contact_nominated', 'family_request_approved', 'family_request_denied',
    'final_report_required', 'firewall_mode_changed', 'funder_payment_recorded', 'funding_period_rolled_over',
    'funding_periods_generated',
    'guardian_data_read', 'guardian_health_record_update', 'hcp_prices_approved', 'hcp_prices_rejected',
    'helpdesk_ticket_logged', 'helpdesk_ticket_updated', 'hours_overrun_approved', 'infected_public_object_removed',
    'intake_stage_moved', 'integration_status_updated', 'invoice_skipped_no_rate', 'invoice_skipped_zero_total',
    'job_position_created', 'job_position_deleted', 'job_position_updated', 'kb_article_archived',
    'kb_article_created', 'kb_article_draft', 'kb_article_published', 'kb_article_updated', 'laya_decision_flagged',
    'laya_decision_reviewed', 'laya_settings_updated', 'leave_approved', 'leave_rejected', 'leave_requested',
    'legal_nominee_ended', 'legal_nominee_marked', 'manual_timesheet_approved', 'manual_timesheet_declined',
    'mportal_caseload_imported', 'mportal_client_onboarded', 'mportal_invoice_approve', 'mportal_invoice_query',
    'mportal_invoice_resolved', 'mportal_note_dismissed', 'mportal_note_satisfied', 'ndis_claim_ndis_decrypt',
    'ndis_claims_invoiced', 'ndis_claims_submitted', 'ops_exception_group_resolved', 'ops_exception_resolved',
    'participant_provider_choice', 'payment_release_requested', 'payment_restricted', 'payment_restriction_cleared',
    'payroll_adjustments_applied', 'payroll_entry_corrected', 'payroll_entry_flag_dismissed',
    'payroll_entry_flagged', 'payroll_run_discarded', 'payslip_generated', 'plan_review_evidence_built',
    'plan_review_status', 'platform_inbound_email_changed', 'platform_operator_claimed', 'platform_support_status',
    'pm_ndia_claim_export', 'pm_ndia_claim_reexport', 'pm_risk_cleared', 'pm_risk_held', 'portal_request_actioned',
    'portal_request_rejected', 'profile_change_applied', 'profile_change_approved', 'profile_change_cancelled',
    'profile_change_first_approval', 'profile_change_rejected', 'provider_remittance_created',
    'qualification_added', 'qualification_verified', 'regulatory_notice_acknowledged', 'remittance_paid',
    'remittance_payment_request_cancelled', 'remittance_payment_requested', 'remittance_shift_netted',
    'remittance_shift_paid', 'remittance_shift_recovered', 'reportable_incident_recorded', 'retention_destruction',
    'roc_version_activated', 'roster_published', 'sah_carryover', 'sah_quarter_provisioned', 'sales_enquiry_status',
    'sc_audit_finding_recorded', 'schads_award_cutover', 'schads_award_rates_provisioned',
    'schads_mapping_confirmed', 'schads_mapping_unconfirmed', 'schads_mappings_created',
    'screening_verification_recorded', 'service_agreement_accepted_in_app', 'service_agreement_amounts_repaired',
    'service_agreement_cancelled', 'service_agreement_edited', 'service_agreement_sent', 'service_agreement_signed',
    'service_agreement_variation_started', 'shift_added', 'shift_authorization_leg', 'shift_authorization_rejected',
    'shift_authorization_reset', 'shift_authorized', 'shift_charges_reconciled', 'shift_invoices_approved',
    'shift_offer_accepted', 'shift_offer_broadcast', 'shift_offers_all_declined', 'shift_pay_recalculated',
    'shift_swap_approved', 'shift_swap_cancelled', 'shift_swap_colleague_accepted', 'shift_swap_colleague_declined',
    'shift_swap_declined', 'shift_swap_requested', 'space_coordinator_goal_added', 'space_coordinator_goal_amended',
    'space_coordinator_plan_added', 'space_coordinator_plan_amended', 'space_coordinator_support_added',
    'space_coordinator_support_amended', 'sub_space_coordinator_assigned', 'sub_space_coordinator_unassigned',
    'sub_space_shift_booked', 'sub_space_shift_cancelled', 'sub_space_shift_changed',
    'sub_worker_screening_submitted', 'subcontractor_care_note', 'subcontractor_claim_amount_reset',
    'subcontractor_claim_authorized', 'subcontractor_claim_item_reset', 'subcontractor_claim_leg_recorded',
    'subcontractor_claim_rejected', 'subcontractor_claim_reopened', 'subcontractor_disengaged',
    'subcontractor_liability_unauthorized', 'subcontractor_participant_report', 'submission_converted_to_incident',
    'submission_marked_paid', 'tax_declaration_recorded', 'tenant_holiday_override_deleted',
    'tenant_holiday_override_set', 'tenant_mfa_policy_changed', 'timesheet_approved', 'timesheet_rejected',
    'timesheet_submitted', 'umbrella_invoice_from_claim', 'umbrella_invoice_from_claim_failed',
    'upload_quarantine_manual_release', 'user_mfa_disabled', 'user_mfa_enabled', 'user_role_granted',
    'user_role_revoked', 'voluntary_super_changed', 'weekly_invoice_disputed', 'weekly_invoice_issued',
    'weekly_invoice_line_corrected', 'weekly_invoice_line_removed', 'weekly_invoice_reissued',
    'weekly_invoice_reopened', 'weekly_invoice_withdrawn_empty', 'worker_capacity_set',
    'worker_date_of_birth_added', 'worker_document_uploaded', 'worker_mobile_pin_set',
    'worker_mobile_setup_completed', 'worker_onboarding_approved', 'worker_onboarding_changes_requested',
    'worker_onboarding_details', 'worker_onboarding_submitted', 'worker_qualification_added'
  ]::text[]
$f$;

revoke all on function public.audit_server_only_actions() from public, anon;
grant execute on function public.audit_server_only_actions() to authenticated, service_role;

-- RESTRICTIVE, so every permissive insert branch ('System can insert audit logs': the caller's tenant) gets it; the
-- auditor's own restrictive rule (auditor_audit_log_self_only, task #5's surface) is unchanged. Definer functions
-- (their owner bypasses RLS) and the service role are not affected.
drop policy if exists audit_logs_client_own_row on public.audit_logs;
create policy audit_logs_client_own_row on public.audit_logs
  as restrictive for insert to authenticated
  with check (user_id = auth.uid() and action <> all (public.audit_server_only_actions()));

-- ---- 2. external ids are server-only (F1) --------------------------------------------------------------------
-- basiq_connections: no server code creates a connection yet, and the only client writer is disconnectBasiq
-- (src/lib/basiq-sync.ts: status 'disconnected' and updated_at). Clients may no longer insert a connection or touch
-- its Basiq ids; the one update left may only disconnect. (Reading and deleting the tenant's own connections is
-- unchanged.)
revoke insert, update on public.basiq_connections from anon, authenticated;
grant update (status, updated_at) on public.basiq_connections to authenticated;
drop policy if exists basiq_connections_client_disconnect_only on public.basiq_connections;
create policy basiq_connections_client_disconnect_only on public.basiq_connections
  as restrictive for update to authenticated
  using (true)
  with check (status = 'disconnected');

-- profiles: the client UPDATE becomes a grant of exactly the columns src/ updates - Settings.tsx's
-- updateMutation("profiles", ...) of full_name + updated_at (handleSaveProfile) and avatar_url (handleAvatarUpload);
-- no other src/ code updates or upserts profiles, and every edge writer (atomic-onboard, basiq-connect,
-- invite-entity-member, create-auditor, portal-invite) uses the service role. The self-insert keeps every column but
-- basiq_user_id (no src/ writer inserts a profile; handle_new_user is SECURITY DEFINER). basiq_user_id is written
-- only by basiq-connect (service role).
revoke insert, update on public.profiles from anon, authenticated;
grant insert (id, tenant_id, full_name, avatar_url, created_at, updated_at) on public.profiles to authenticated;
grant update (full_name, avatar_url, updated_at) on public.profiles to authenticated;

-- The other external ids on tables a client held INSERT / UPDATE on but no client policy admits a write to (RLS
-- already refused every client write): the grants go too, so the gate's G6 can judge the privilege alone.
-- accounting_connections / accounting_oauth_states (accounting-callback, service role), proda_token_cache (PRODA
-- edge functions), email_send_log (process-email-queue, record_email_feedback), subscription_plans (platform table).
revoke insert, update on public.accounting_connections from anon, authenticated;
revoke insert, update on public.accounting_oauth_states from anon, authenticated;
revoke insert, update on public.proda_token_cache from anon, authenticated;
revoke insert, update on public.email_send_log from anon, authenticated;
revoke insert, update on public.subscription_plans from anon, authenticated;

-- ---- 3. start_approval_workflow checks its subject's tenant (F2) ---------------------------------------------
-- The RLS ties never run inside a SECURITY DEFINER function (its owner bypasses RLS), so the function does the tie
-- itself: the entity type must be one the reference map maps for approval_instances.entity_id (the rows the tie
-- reads), the entity must exist and belong to the caller's tenant; otherwise 42501 and no instance. Callers:
-- src/lib/approval-engine.ts startApproval (care_plan, incident, invoice, expense, leave, restrictive_practice) and
-- request_service_change (service_change_request), which catches the error and keeps the request. The rest of the
-- body is unchanged.
create or replace function public.start_approval_workflow(_entity_type text, _entity_id uuid, _subject text default null::text, _amount numeric default null::numeric)
 returns uuid
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
DECLARE v_uid uuid := auth.uid(); v_tenant uuid; v_wf record; v_steps jsonb; v_sla int; v_id uuid;
  v_parent regclass; v_entity_tenant uuid;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'unauthenticated'; END IF;
  v_tenant := public.get_user_tenant_id(v_uid);
  -- the subject: a mapped type, an existing row, the caller's own tenant's
  SELECT to_regclass(m.parent) INTO v_parent
    FROM public._tie_reference_map() m
   WHERE m.tbl = 'public.approval_instances' AND m.col = 'entity_id' AND m.kind = 'tenant'
     AND m.type_col = 'entity_type' AND m.type_value = _entity_type;
  IF v_parent IS NULL THEN
    RAISE EXCEPTION 'start_approval_workflow: % is not an approval entity type', coalesce(_entity_type, '<null>')
      USING errcode = '42501';
  END IF;
  IF _entity_id IS NOT NULL THEN
    EXECUTE format('select p.tenant_id from %s p where p.id = $1', v_parent) INTO v_entity_tenant USING _entity_id;
  END IF;
  IF v_tenant IS NULL OR v_entity_tenant IS DISTINCT FROM v_tenant THEN
    RAISE EXCEPTION 'start_approval_workflow: the % is not one of your organisation''s', replace(_entity_type, '_', ' ')
      USING errcode = '42501';
  END IF;
  SELECT * INTO v_wf FROM public.approval_workflows
   WHERE tenant_id = v_tenant AND entity_type = _entity_type AND active
     AND jsonb_array_length(steps) > 0
   ORDER BY created_at DESC LIMIT 1;
  IF v_wf.id IS NULL THEN RETURN NULL; END IF;
  SELECT COALESCE(jsonb_agg(s ORDER BY ord), '[]'::jsonb) INTO v_steps
  FROM jsonb_array_elements(v_wf.steps) WITH ORDINALITY AS t(s, ord)
  WHERE _amount IS NULL
     OR ((NULLIF(s->>'min_amount','') IS NULL OR _amount >= (s->>'min_amount')::numeric)
     AND (NULLIF(s->>'max_amount','') IS NULL OR _amount <= (s->>'max_amount')::numeric));
  IF jsonb_array_length(v_steps) = 0 THEN RETURN NULL; END IF;
  v_sla := NULLIF(v_steps->0->>'sla_hours','')::int;
  INSERT INTO public.approval_instances (tenant_id, workflow_id, entity_type, entity_id, subject, steps, current_step, status, history, sla_deadline, created_by)
  VALUES (v_tenant, v_wf.id, _entity_type, _entity_id, _subject, v_steps, 0, 'pending',
    jsonb_build_array(jsonb_build_object('event','started','by',v_uid,'at',now())),
    CASE WHEN v_sla IS NOT NULL THEN now() + (v_sla || ' hours')::interval ELSE NULL END, v_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $function$;

revoke all on function public.start_approval_workflow(text, uuid, text, numeric) from public, anon;
grant execute on function public.start_approval_workflow(text, uuid, text, numeric) to authenticated, service_role;

-- ---- 4. compliance_doc_purchases is not client-written (ST-1) ------------------------------------------------
-- No code writes this table: src/ has no writer (migrate-mutation.ts only maps its module name), and the paid
-- downloads run on compliance_doc_entitlements, which payments-webhook writes with the service role after
-- stripe-checkout (service role) - neither touches compliance_doc_purchases. Its only client write was
-- "Users can create purchases for own tenant" (tenant_id only), so a company_admin could insert payment_status
-- 'completed', amount_paid 0 and download the paid document through "Purchasers can download compliance docs". The
-- policy, round 2's tie on it (same_tenant_refs_insert: it only re-checked purchased_by) and the client write grants
-- go; the read policies and the download policy stay for rows the service role writes.
drop policy if exists "Users can create purchases for own tenant" on public.compliance_doc_purchases;
drop policy if exists same_tenant_refs_insert on public.compliance_doc_purchases;
revoke insert, update on public.compliance_doc_purchases from anon, authenticated;

-- ---- 5. the reference map ----------------------------------------------------------------------------------------
-- 20261029150000's map (its section 3 explains the kinds), with the round-3 rows: audit_logs.user_id is an actor
-- column (section 1); approval_instances.entity_id maps every type the app starts (section 3); and the new kind
--   external   a provider-side id or credential that server code calls the provider with (with the platform's
--              credentials or one only the server holds) or routes inbound provider data by: no client role may
--              write it (gate G6). update_mode 'guard:<function>' names the trigger that refuses client writes
--              where the grant stays (subscriptions: its billing guard)
-- plus the sweep's other finds as exempt (read and sent to an external API, but bound to a credential the client
-- cannot write or to the tenant's own data). Generator: scratchpad/t12/fix3-db/gen/genmap.py (reads 20261029150000).
create or replace function public._tie_reference_map()
returns table(tbl text, col text, kind text, parent text, type_col text, type_value text, update_mode text, reason text)
language sql
immutable
set search_path = pg_catalog
as $f$
  select * from (values
    ('public.accounting_connections', 'access_token', 'external', null, null, null, null, 'accounting provider OAuth access token: accounting/sync.ts and _shared/accounting/{xero,myob,quickbooks}.ts call the provider with it; written only by accounting-callback and the token refresh in _shared/accounting/core.ts (service role)'),
    ('public.accounting_connections', 'connected_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.accounting_connections', 'external_org_id', 'external', null, null, null, null, 'the Xero tenant / QuickBooks realm / MYOB company file accounting/sync.ts pushes invoices into and pulls statuses from; written only by accounting-callback (service role)'),
    ('public.accounting_connections', 'refresh_token', 'external', null, null, null, null, 'accounting provider OAuth refresh token (_shared/accounting/core.ts refreshes with the platform client secret); written only by accounting-callback (service role)'),
    ('public.accounting_oauth_states', 'code_verifier', 'external', null, null, null, null, 'PKCE verifier accounting-callback sends to the provider''s token endpoint; written by the accounting connect step (service role)'),
    ('public.accounting_oauth_states', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.accounting_oauth_states', 'state', 'external', null, null, null, null, 'OAuth state: accounting-callback routes the provider''s authorisation code to this row''s tenant and owner'),
    ('public.accounting_oauth_states', 'subcontractor_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.activities', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.activities', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/ActivityTimeline.tsx:44, lib/automations/smsmarketing-crm.ts:47, lib/automations/timeoff-attendance.ts:16, lib/automations/plm-manufacturing.ts:50, lib/automations/elearning-hr.ts:18, lib/automations/incident-lifecycle.ts:47, lib/automations/appraisals-hr.ts:16'),
    ('public.activities', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = care_plan]'),
    ('public.activities', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = client]'),
    ('public.activities', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = employee]'),
    ('public.activities', 'entity_id', 'tenant', 'public.family_portal_feedback', 'entity_type', 'family_feedback', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = family_feedback]'),
    ('public.activities', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = incident]'),
    ('public.activities', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = invoice]'),
    ('public.activities', 'entity_id', 'tenant', 'public.leads', 'entity_type', 'lead', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = lead]'),
    ('public.activities', 'entity_id', 'tenant', 'public.manufacturing_orders', 'entity_type', 'manufacturing_order', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = manufacturing_order]'),
    ('public.activities', 'entity_id', 'tenant', 'public.partners', 'entity_type', 'partner', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = partner]'),
    ('public.activities', 'entity_id', 'tenant', 'public.purchase_orders', 'entity_type', 'purchase_order', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = purchase_order]'),
    ('public.activities', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'activity timeline subject (ActivityTimeline, automations) [entity_type = shift]'),
    ('public.adm_register', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.aged_care_claim_events', 'claim_id', 'tenant', 'public.aged_care_claims', null, null, 'static', 'names a row of public.aged_care_claims (column name, the writers and the definer readers)'),
    ('public.aged_care_claim_events', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/AgedCareClaimsTab.tsx:210'),
    ('public.aged_care_claims', 'claim_batch_id', 'not_ref', null, null, null, null, 'groups the claims of one exported batch (a generated batch key; no batch table exists)'),
    ('public.aged_care_claims', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/AgedCareClaimsTab.tsx:247'),
    ('public.aged_care_claims', 'service_record_id', 'tenant', 'public.service_records', null, null, 'static', 'names a row of public.service_records (column name, the writers and the definer readers)'),
    ('public.agent_actions', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.agent_approvals', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.agent_plans', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.agent_sessions', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.agent_sessions', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.agents', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: lib/agent-engine.ts:191'),
    ('public.ai_conversations', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ai_extraction_feedback', 'care_plan_id', 'tenant', 'public.care_plans', null, null, 'static', 'names a row of public.care_plans (column name, the writers and the definer readers)'),
    ('public.ai_extraction_feedback', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.api_clients', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.app_installations', 'installed_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.applicants', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/automations/referrals-recruitment.ts:39, pages/Recruitment.tsx:103'),
    ('public.appraisals', 'reviewer_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.approval_instances', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'approval subject (approval engine) [entity_type = care_plan]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'approval subject (approval engine) [entity_type = client]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'approval subject (approval engine) [entity_type = employee]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.expenses', 'entity_type', 'expense', 'static', 'approval subject (approval engine: start_approval_workflow, pages/Expenses.tsx:167, components/worker/WorkerExpensesTab.tsx:104) [entity_type = expense]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.family_portal_feedback', 'entity_type', 'feedback_submission', 'static', 'approval subject (approval engine) [entity_type = feedback_submission]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'approval subject (approval engine) [entity_type = incident]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'approval subject (approval engine) [entity_type = invoice]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.leave_requests', 'entity_type', 'leave', 'static', 'approval subject (approval engine: start_approval_workflow, pages/TimeOff.tsx:84) [entity_type = leave]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'plan_management', 'static', 'approval subject (approval engine) [entity_type = plan_management]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.restrictive_practice_authorisations', 'entity_type', 'restrictive_practice', 'static', 'approval subject (approval engine: start_approval_workflow, components/client-management/RestrictivePracticeTab.tsx:80) [entity_type = restrictive_practice]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.service_change_requests', 'entity_type', 'service_change_request', 'static', 'approval subject (approval engine: start_approval_workflow, request_service_change (definer)) [entity_type = service_change_request]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'approval subject (approval engine) [entity_type = shift]'),
    ('public.approval_instances', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'worker', 'static', 'approval subject (approval engine) [entity_type = worker]'),
    ('public.approval_instances', 'workflow_id', 'tenant', 'public.approval_workflows', null, null, 'static', 'names a row of public.approval_workflows (column name, the writers and the definer readers)'),
    ('public.approval_requests', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = care_plan]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = client]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = employee]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = incident]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = invoice]'),
    ('public.approval_requests', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'request subject; WorkerPortal writes entity_type auth_user with the caller (unmapped: names a login, not a row) [entity_type = shift]'),
    ('public.approval_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Approvals.tsx:48, pages/WorkerPortal.tsx:129'),
    ('public.approval_workflows', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/approvals/ApprovalWorkflowsAdmin.tsx:63'),
    ('public.audit_logs', 'entity_id', 'exempt', null, null, null, null, 'free-form audit subject; the readers display it and the definer writers stamp it (audit_logs ties: 20261029152000 audit_logs_client_own_row)'),
    ('public.audit_logs', 'user_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/audit-log.ts:14 (logAudit / logAuditAction), components/client-management/RosteringTab.tsx:179, and the offline replay (lib/offline/sync-engine.ts) only for the signed-in user''s own queued rows (round 3, G4 part 1); RESTRICTIVE audit_logs_client_own_row (20261029152000)'),
    ('public.audit_notes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.audit_notes', 'provider_response_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.audit_notes', 'target_id', 'tenant', 'public.employees', 'target_type', 'employee', 'static', 'auditor ad-hoc note target (auditor_add_note: shift | employee | incident) [target_type = employee]'),
    ('public.audit_notes', 'target_id', 'tenant', 'public.incidents', 'target_type', 'incident', 'static', 'auditor ad-hoc note target (auditor_add_note: shift | employee | incident) [target_type = incident]'),
    ('public.audit_notes', 'target_id', 'tenant', 'public.client_shifts', 'target_type', 'shift', 'static', 'auditor ad-hoc note target (auditor_add_note: shift | employee | incident) [target_type = shift]'),
    ('public.audit_results', 'auditor_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.audit_section_reviews', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: components/auditor/AuditorShiftReview.tsx:167'),
    ('public.auditor_assignments', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.auditor_assignments', 'assigned_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.auditor_assignments', 'auditor_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.auditor_assignments', 'auditor_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.auditor_assignments', 'confirmed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.auditor_assignments', 'result_submitted_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.automation_rules', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.bank_accounts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/finance/BankAccountsManager.tsx:58'),
    ('public.bank_import_logs', 'imported_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.bank_transactions', 'external_id', 'exempt', null, null, null, null, 'the Basiq transaction id basiq-sync dedupes by within one bank account; a client value affects only its own tenant''s account (bank_account_id is tied)'),
    ('public.bank_transactions', 'reconciled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.basiq_connections', 'basiq_user_id', 'external', null, null, null, null, 'the Basiq user basiq-sync reads transactions of with the platform''s SERVER_ACCESS token and imports into the connection''s tenant; basiq-sync also requires it to be recorded on a profile of that tenant (profiles.basiq_user_id); no server code creates connections yet'),
    ('public.basiq_connections', 'connection_id', 'external', null, null, null, null, 'the Basiq connection basiq-sync filters that user''s transactions by (platform SERVER_ACCESS token); no server code creates connections yet'),
    ('public.behaviour_support_plans', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/RpComplianceSection.tsx:112'),
    ('public.bill_of_materials', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.blog_posts', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.budget_ledger', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/funding-engine.ts:89, lib/funding-engine.ts:123'),
    ('public.budget_ledger', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.budget_ledger', 'funding_bucket_id', 'tenant', 'public.funding_buckets', null, null, 'static', 'names a row of public.funding_buckets (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'invoice_id', 'tenant', 'public.invoices', null, null, 'static', 'names a row of public.invoices (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.budget_ledger', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'client_shift', 'static', 'ledger source (funding-engine: shift / invoice; shift_rebill and shift_reversal name the same shift via shift_id) [source_type = client_shift]'),
    ('public.budget_ledger', 'source_id', 'tenant', 'public.invoices', 'source_type', 'invoice', 'static', 'ledger source (funding-engine: shift / invoice; shift_rebill and shift_reversal name the same shift via shift_id) [source_type = invoice]'),
    ('public.budget_ledger', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'shift', 'static', 'ledger source (funding-engine: shift / invoice; shift_rebill and shift_reversal name the same shift via shift_id) [source_type = shift]'),
    ('public.business_entities', 'invited_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entities', 'own_tenant_id', 'pinned', 'public.tenants', null, null, 'trigger', 'the entity''s own workspace tenant, set only by provision_subcontractor_workspace (definer); ensure_mirror_client copies participants into it (FK to tenants)'),
    ('public.business_entities', 'referred_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entities', 'referred_by_tenant_id', 'tenant_col', 'public.tenants', null, null, 'trigger', 'the referring tenant, stamped by tg_business_entities_prtcas_only as the adder''s tenant; person_in_tenant_scope trusts it as a link, so it may only be the row''s or the caller''s tenant (FK to tenants)'),
    ('public.business_entities', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entity_documents', 'uploaded_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/entities/OnboardingForm.tsx:199 omits uploaded_by (NULL)'),
    ('public.business_entity_documents', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.business_entity_members', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a member login of a business entity; FK to auth.users; no client writer (entity invite functions) (tenant: public.business_entities via entity_id)'),
    ('public.call_logs', 'caller_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.call_logs', 'receiver_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.cancellation_pay_items', 'payroll_run_id', 'tenant', 'public.payroll_runs', null, null, 'static', 'names a row of public.payroll_runs (column name, the writers and the definer readers)'),
    ('public.care_alert_log', 'care_plan_id', 'tenant', 'public.care_plans', null, null, 'static', 'names a row of public.care_plans (column name, the writers and the definer readers)'),
    ('public.care_minute_entries', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.care_plans', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/onboarding/GuidedOnboardingWizard.tsx:194 omits created_by (NULL)'),
    ('public.catalog_items', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/finance/CatalogItemsManager.tsx:57'),
    ('public.chat_sessions', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.chat_sessions', 'family_user_id', 'tenant', 'public.family_portal_users', null, null, 'static', 'names a row of public.family_portal_users (column name, the writers and the definer readers)'),
    ('public.childcare_acecqa_assessments', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/childcare/QualityPanel.tsx:390 omits created_by (NULL)'),
    ('public.childcare_acecqa_assessments', 'report_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_ccs_claim_queue', 'attendance_id', 'tenant', 'public.childcare_attendance', null, null, 'static', 'names a row of public.childcare_attendance (column name, the writers and the definer readers)'),
    ('public.childcare_ccs_claim_queue', 'booking_id', 'tenant', 'public.childcare_bookings', null, null, 'static', 'names a row of public.childcare_bookings (column name, the writers and the definer readers)'),
    ('public.childcare_ccs_claim_queue', 'centre_id', 'tenant', 'public.childcare_centres', null, null, 'static', 'names a row of public.childcare_centres (column name, the writers and the definer readers)'),
    ('public.childcare_ccs_claim_queue', 'enrolment_id', 'tenant', 'public.childcare_enrolments', null, null, 'static', 'names a row of public.childcare_enrolments (column name, the writers and the definer readers)'),
    ('public.childcare_child_health_records', 'anaphylaxis_action_plan_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_child_health_records', 'asthma_action_plan_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_child_health_records', 'immunisation_history_statement_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_child_health_records', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.childcare_daily_reports', 'attendance_id', 'tenant', 'public.childcare_attendance', null, null, 'static', 'names a row of public.childcare_attendance (column name, the writers and the definer readers)'),
    ('public.childcare_daily_reports', 'enrolment_id', 'tenant', 'public.childcare_enrolments', null, null, 'static', 'names a row of public.childcare_enrolments (column name, the writers and the definer readers)'),
    ('public.childcare_educator_qualifications', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.childcare_educator_qualifications', 'evidence_attachment_id', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_family_ccs_profiles', 'enrolment_id', 'tenant', 'public.childcare_enrolments', null, null, 'static', 'names a row of public.childcare_enrolments (column name, the writers and the definer readers)'),
    ('public.childcare_family_ccs_profiles', 'guardian_id', 'tenant', 'public.childcare_guardians', null, null, 'static', 'names a row of public.childcare_guardians (column name, the writers and the definer readers)'),
    ('public.childcare_guardians', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.childcare_guardians', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.childcare_parent_dd_authorisations', 'basiq_account_id', 'exempt', null, null, null, null, 'an external Basiq account id record-dd-authorisation stores from the request; no server code sends it to Basiq (round-3 sweep) - a debit flow must first record it server-side, as profiles.basiq_user_id is'),
    ('public.childcare_parent_dd_authorisations', 'basiq_user_id', 'exempt', null, null, null, null, 'an external Basiq user id record-dd-authorisation stores from the request; no server code sends it to Basiq (round-3 sweep) - a debit flow must first record it server-side, as profiles.basiq_user_id is'),
    ('public.childcare_parent_dd_authorisations', 'enrolment_id', 'tenant', 'public.childcare_enrolments', null, null, 'static', 'names a row of public.childcare_enrolments (column name, the writers and the definer readers)'),
    ('public.childcare_parent_dd_authorisations', 'guardian_id', 'tenant', 'public.childcare_guardians', null, null, 'static', 'names a row of public.childcare_guardians (column name, the writers and the definer readers)'),
    ('public.childcare_qip_actions', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.childcare_qip_actions', 'evidence_attachment_ids', 'tenant', 'public.file_attachments', null, null, 'static', 'names a row of public.file_attachments (column name, the writers and the definer readers)'),
    ('public.childcare_qip_actions', 'owner_employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.childcare_rostering_overrides', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.childcare_rostering_overrides', 'overridden_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.claim_gate_config', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_allergies', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_allergies', 'source_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_allergies', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_attendance', 'overrun_approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_clinical_conflicts', 'proposed_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_clinical_conflicts', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_clinical_profile', 'source_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_clinical_profile', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_conditions', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_conditions', 'source_document_id', 'tenant', 'public.client_documents', null, null, 'static', 'names a row of public.client_documents (column name, the writers and the definer readers)'),
    ('public.client_consents', 'revoked_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_consents', 'share_with_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.client_documents', 'shared_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_intake_progress', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.client_intake_progress', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_notes', 'delivered_by_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.client_notes', 'quality_reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_shifts', 'coordinator_authorized_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.client_shifts', 'delivered_by_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.client_shifts', 'delivered_provider_id', 'exempt', null, null, null, null, 'ndis.providers id (platform directory, no tenant); task #4''s tg_client_shift_authorization_guard refuses a caller-set value and tg_client_shift_authorization_scope / tg_attendance_delivering_provider stamp it'),
    ('public.client_shifts', 'provider_authorized_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.clients', 'firewall_mode_set_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.clients', 'source_participant_id', 'pinned', null, null, null, 'trigger', 'a mirror client''s source participant in the umbrella tenant (cross-tenant by design), set only by ensure_mirror_client (definer); tg_sync_mirror_location and the portal message functions follow it'),
    ('public.clients', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.clinical_appointments', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/ClinicalBookingsTab.tsx:101 omits created_by (NULL)'),
    ('public.communications', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/communication-service.ts:161 omits created_by (NULL)'),
    ('public.communications', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'communication log subject (lib/communications) [entity_type = client]'),
    ('public.communications', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'communication log subject (lib/communications) [entity_type = employee]'),
    ('public.communications', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'communication log subject (lib/communications) [entity_type = invoice]'),
    ('public.communications', 'entity_id', 'tenant', 'public.leads', 'entity_type', 'lead', 'static', 'communication log subject (lib/communications) [entity_type = lead]'),
    ('public.communications', 'entity_id', 'tenant', 'public.partners', 'entity_type', 'partner', 'static', 'communication log subject (lib/communications) [entity_type = partner]'),
    ('public.compliance_checklists', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/compliance/ComplianceChecklistManager.tsx:59, lib/automations/client-onboard.ts:58'),
    ('public.compliance_doc_entitlements', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_doc_purchases', 'purchased_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_escalations', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_overrides', 'overridden_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_overrides', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.conflict_disclosures', 'context_ref', 'exempt', null, null, null, null, 'free context handle recorded by record_conflict_disclosure (definer) for display only'),
    ('public.conflict_disclosures', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.conflict_disclosures', 'participant_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.conflict_disclosures', 'provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory (no tenant): naming any provider is by design'),
    ('public.conflict_disclosures', 'witnessed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.contractor_compliance_faults', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.contractor_compliance_faults', 'provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory (no tenant); faults are recorded by record_contractor_fault (definer)'),
    ('public.contractor_compliance_faults', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.contractor_compliance_faults', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.coordinator_assignments', 'assigned_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.coordinator_assignments', 'ended_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.coordinator_assignments', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.coordinator_billing_entries', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.coordinator_sessions', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.courses', 'instructor_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.crm_activities', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: lib/automations/socialmarketing-crm.ts:73, lib/automations/bookings-crm.ts:67, lib/automations/smsmarketing-crm.ts:36, lib/automations/subscriptions-crm.ts:39, lib/automations/emailmarketing-crm.ts:63'),
    ('public.crm_contacts', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.crm_deals', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.data_breach_assessments', 'assessed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.data_breach_assessments', 'discovered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.demo_requests', 'lead_id', 'exempt', null, null, null, null, 'demo_requests has no client write policy (prtcas enquiry functions only)'),
    ('public.departments', 'manager_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.dex_report_events', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/DexReportTab.tsx:65 omits created_by (NULL)'),
    ('public.dex_report_events', 'report_id', 'tenant', 'public.dex_reports', null, null, 'static', 'names a row of public.dex_reports (column name, the writers and the definer readers)'),
    ('public.document_compliance', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.document_folders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Documents.tsx:60'),
    ('public.email_campaigns', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/SmsMarketing.tsx:59 omits created_by (NULL)'),
    ('public.email_campaigns', 'scheduled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.email_campaigns', 'sent_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.email_send_log', 'provider_message_id', 'external', null, null, null, null, 'SES MessageId: ses-sns-events -> record_email_feedback routes a bounce or complaint to this row''s tenant (and its sending reputation); written by process-email-queue (service role)'),
    ('public.emar_records', 'administered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.employee_qualifications', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.employee_qualifications', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.employees', 'onboarding_approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.employees', 'provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory; trg_employees_provider_link_guard already restricts changes'),
    ('public.employees', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.engineering_changes', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.engineering_changes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.enrollments', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.entity_worker_invitations', 'invited_by', 'person', 'public.profiles', null, null, 'trigger', 'no client write policy (entity invite functions only)'),
    ('public.entity_worker_invitations', 'invitee_user_id', 'person', 'public.profiles', null, null, 'trigger', 'no client write policy (entity invite functions only)'),
    ('public.entity_worker_invitations', 'workspace_tenant_id', 'tenant_col', null, null, null, 'trigger', 'no client write policy (entity invite functions only)'),
    ('public.equipment', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.error_logs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.events', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.expenses', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.expenses', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/worker/WorkerExpensesTab.tsx:98, lib/automations/fleet-finance.ts:24, pages/Expenses.tsx:162'),
    ('public.fairness_alerts', 'acknowledged_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.fairness_alerts', 'metric_id', 'tenant', 'public.fairness_metrics', null, null, 'static', 'names a row of public.fairness_metrics (column name, the writers and the definer readers)'),
    ('public.family_portal_feedback', 'portal_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_feedback', 'portal_user_id', 'tenant', 'public.family_portal_users', null, null, 'static', 'names a row of public.family_portal_users (column name, the writers and the definer readers)'),
    ('public.family_portal_users', 'access_scope_set_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'nominated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.family_portal_users', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.field_tasks', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.field_tasks', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/FieldService.tsx:32'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = care_plan]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = client]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.document_folders', 'entity_type', 'document', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = document]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = employee]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.expenses', 'entity_type', 'expense', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = expense]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = incident]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = invoice]'),
    ('public.file_attachments', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'attachment owner (DocumentManager: entity_type document = the folder) [entity_type = shift]'),
    ('public.file_attachments', 'uploaded_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/FileUpload.tsx:63, pages/Documents.tsx:75'),
    ('public.form_submissions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.forum_replies', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.forum_topics', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.funding_periods', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.idempotency_keys', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.incidents', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.integration_status', 'updated_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.invoice_adjustments', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/finance/InvoiceAdjustmentLog.tsx:53'),
    ('public.invoices', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.invoices', 'billing_care_plan_id', 'tenant', 'public.care_plans', null, null, 'static', 'names a row of public.care_plans (column name, the writers and the definer readers)'),
    ('public.invoices', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: pages/DataMigration.tsx:324 writes an unresolved payload (dynamic: ''DataMigration CSV import: record.tenant_'')'),
    ('public.invoices', 'external_id', 'exempt', null, null, null, null, 'the invoice in the tenant''s own accounting system: accounting/sync.ts pulls its status with the tenant''s own OAuth token (accounting_connections, server-only), so a client value reaches only the tenant''s own books'),
    ('public.invoices', 'external_provider', 'exempt', null, null, null, null, 'which accounting provider external_id belongs to (accounting/sync.ts filter); the tenant''s own books only'),
    ('public.invoices', 'pm_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.invoices', 'reopened_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.invoices', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'client_shift', 'static', 'invoice source (participant_week names the invoice itself, manual names its client, pm_intake / plan_management / subcontractor_claim are written by definer code only) [source_type = client_shift]'),
    ('public.invoices', 'source_id', 'tenant', 'public.expenses', 'source_type', 'expense', 'static', 'invoice source (participant_week names the invoice itself, manual names its client, pm_intake / plan_management / subcontractor_claim are written by definer code only) [source_type = expense]'),
    ('public.invoices', 'source_id', 'tenant', 'public.client_shifts', 'source_type', 'shift', 'static', 'invoice source (participant_week names the invoice itself, manual names its client, pm_intake / plan_management / subcontractor_claim are written by definer code only) [source_type = shift]'),
    ('public.ip_allowlists', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.km_reimbursements', 'payroll_run_id', 'tenant', 'public.payroll_runs', null, null, 'static', 'names a row of public.payroll_runs (column name, the writers and the definer readers)'),
    ('public.knowledge_articles', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.leads', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.leads', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/CRM.tsx:394'),
    ('public.leads', 'demo_request_id', 'exempt', null, null, null, null, 'demo_requests is the platform enquiry inbox (no tenant_id); leads.demo_request_id is set only by the prtcas enquiry functions (definer) and read for display; no definer acts on a tenant lead through it'),
    ('public.leads', 'status_changed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.leave_requests', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.legal_holds', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.legal_holds', 'entity_id', 'tenant', 'public.data_breach_assessments', 'entity_type', 'data_breach_assessment', 'static', 'held record; run_retention_sweep matches lh.tenant_id = the record tenant [entity_type = data_breach_assessment]'),
    ('public.legal_holds', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'held record; run_retention_sweep matches lh.tenant_id = the record tenant [entity_type = incident]'),
    ('public.legal_holds', 'entity_id', 'tenant', 'public.privacy_complaints', 'entity_type', 'privacy_complaint', 'static', 'held record; run_retention_sweep matches lh.tenant_id = the record tenant [entity_type = privacy_complaint]'),
    ('public.legal_holds', 'released_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.locations', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/Locations.tsx:51 omits created_by (NULL)'),
    ('public.maintenance_requests', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.maintenance_requests', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/automations/fleet-maintenance.ts:17, lib/automations/iot-maintenance.ts:43, pages/Maintenance.tsx:47'),
    ('public.manufacturing_orders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.mentions', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'mention subject [entity_type = care_plan]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'mention subject [entity_type = client]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'mention subject [entity_type = employee]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'mention subject [entity_type = incident]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'mention subject [entity_type = invoice]'),
    ('public.mentions', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'mention subject [entity_type = shift]'),
    ('public.mentions', 'mentioned_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.mentions', 'mentioned_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.message_threads', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: hooks/use-secure-messaging.ts:245'),
    ('public.module_sessions', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.module_sessions', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ndis_claim_events', 'claim_id', 'tenant', 'public.ndis_claims', null, null, 'static', 'names a row of public.ndis_claims (column name, the writers and the definer readers)'),
    ('public.ndis_claim_events', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/ndis-claim-repo.ts:66'),
    ('public.notes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.notes', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'note subject [entity_type = client]'),
    ('public.notes', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'note subject [entity_type = employee]'),
    ('public.notes', 'entity_id', 'tenant', 'public.expenses', 'entity_type', 'expense', 'static', 'note subject [entity_type = expense]'),
    ('public.notes', 'entity_id', 'tenant', 'public.leads', 'entity_type', 'lead', 'static', 'note subject [entity_type = lead]'),
    ('public.notes', 'entity_id', 'tenant', 'public.partners', 'entity_type', 'partner', 'static', 'note subject [entity_type = partner]'),
    ('public.notes', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'plan_management', 'static', 'note subject [entity_type = plan_management]'),
    ('public.notes', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'provider', 'static', 'note subject [entity_type = provider]'),
    ('public.notes', 'entity_id', 'tenant', 'public.business_entities', 'entity_type', 'support_coordination', 'static', 'note subject [entity_type = support_coordination]'),
    ('public.notification_preferences', 'user_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/NotificationPreferences.tsx:56'),
    ('public.notifications', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ops_exceptions', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.ops_policy_rules', 'updated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.org_deletion_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/admin/DeleteOrganisationWizard.tsx:113'),
    ('public.participant_engagements', 'chosen_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.participant_engagements', 'participant_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.partners', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.payroll_bank_sessions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/payroll/PayrollBankPayments.tsx:119'),
    ('public.payroll_payment_batches', 'processed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.payroll_runs', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.payroll_runs', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/payroll-engine.ts:681'),
    ('public.platform_inbound_email', 'domain', 'external', null, null, null, null, 'the inbound mail domain pm-invoice-email-inbound routes PM invoices by (pm_email_intake_mailbox); set by definer RPCs (PmInboundEmailCard)'),
    ('public.pm_intake_mailboxes', 'local_part', 'external', null, null, null, null, 'inbound PM mailbox: pm-invoice-email-inbound routes an inbound email to the firm through pm_email_intake_mailbox; set by definer RPCs'),
    ('public.portal_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: defaults to auth.uid(); every client insert leaves the default'),
    ('public.portal_requests', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.pos_sessions', 'closed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.pos_sessions', 'opened_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.print_jobs', 'document_id', 'exempt', null, null, null, null, 'free document handle of the print audit log (no parent table; print-service writes it); nothing dereferences it'),
    ('public.print_jobs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.privacy_complaints', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.privacy_config', 'privacy_officer_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.proda_audit_log', 'acted_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.proda_claim_queue', 'invoice_id', 'tenant', 'public.invoices', null, null, 'static', 'names a row of public.invoices (column name, the writers and the definer readers)'),
    ('public.proda_token_cache', 'access_token', 'external', null, null, null, null, 'PRODA bearer token submit-proda-claims sends claims with; written only by the PRODA edge functions (service role)'),
    ('public.profile_change_requests', 'cancelled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.profile_change_requests', 'first_approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.profile_change_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/WorkerPortal.tsx:249'),
    ('public.profile_change_requests', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.profiles', 'basiq_user_id', 'external', null, null, null, null, 'the Basiq user basiq-connect mints a CLIENT_ACCESS consent token for (platform credentials); written only by basiq-connect (service role); the server-recorded Basiq identity basiq-sync checks a connection against'),
    ('public.projects', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.purchase_orders', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.qfr_report_events', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/QfrReportTab.tsx:75 omits created_by (NULL)'),
    ('public.qfr_report_events', 'report_id', 'tenant', 'public.qfr_reports', null, null, 'static', 'names a row of public.qfr_reports (column name, the writers and the definer readers)'),
    ('public.qfr_reports', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/QfrReportTab.tsx:87 omits created_by (NULL)'),
    ('public.quality_alerts', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.quality_alerts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.quality_checks', 'checked_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.reconciliations', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/reconciliation-engine.ts:204'),
    ('public.record_messages', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/ChatterBox.tsx:59'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.care_plans', 'entity_type', 'care_plan', 'static', 'record thread subject [entity_type = care_plan]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.clients', 'entity_type', 'client', 'static', 'record thread subject [entity_type = client]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.employees', 'entity_type', 'employee', 'static', 'record thread subject [entity_type = employee]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.incidents', 'entity_type', 'incident', 'static', 'record thread subject [entity_type = incident]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.invoices', 'entity_type', 'invoice', 'static', 'record thread subject [entity_type = invoice]'),
    ('public.record_messages', 'entity_id', 'tenant', 'public.client_shifts', 'entity_type', 'shift', 'static', 'record thread subject [entity_type = shift]'),
    ('public.referrals', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.regulatory_escalation_log', 'notification_id', 'tenant', 'public.regulatory_notifications', null, null, 'static', 'names a row of public.regulatory_notifications (column name, the writers and the definer readers)'),
    ('public.regulatory_notifications', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.reimbursements', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.rental_orders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.repair_orders', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.repair_orders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.report_definitions', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/ReportBuilder.tsx:167 omits created_by (NULL)'),
    ('public.report_schedules', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/Reporting.tsx:402 omits created_by (NULL)'),
    ('public.report_schedules', 'report_definition_id', 'tenant', 'public.report_definitions', null, null, 'static', 'names a row of public.report_definitions (column name, the writers and the definer readers)'),
    ('public.restrictive_practice_authorisations', 'client_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.restrictive_practice_authorisations', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/RestrictivePracticeTab.tsx:67'),
    ('public.restrictive_practice_uses', 'logged_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.rn_coverage_exemptions', 'approved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.roster_fill_log', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.roster_templates', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/client-management/RosteringTab.tsx:114'),
    ('public.rp_monthly_reports', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sales_orders', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/data-exchange.ts:238 writes an unresolved payload (dynamic: ''Data Exchange CSV import: {tenant_id: te'')'),
    ('public.saved_dashboards', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sc_recommendations', 'audit_reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sc_recommendations', 'coordinator_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sc_recommendations', 'participant_id', 'tenant', 'public.clients', null, null, 'static', 'names a row of public.clients (column name, the writers and the definer readers)'),
    ('public.sc_recommendations', 'participant_selected_provider_id', 'exempt', null, null, null, null, 'ndis.providers is the platform provider directory (no tenant); a participant may choose any provider'),
    ('public.schads_worker_mapping', 'confirmed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.screening_record_events', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.screening_record_events', 'recorded_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.screening_record_events', 'screening_record_id', 'tenant', 'public.screening_records', null, null, 'static', 'names a row of public.screening_records (column name, the writers and the definer readers)'),
    ('public.screening_records', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.secure_messages', 'sender_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: hooks/use-secure-messaging.ts:144'),
    ('public.security_logs', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.security_logs', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.service_change_requests', 'decided_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.service_change_requests', 'requested_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.service_records', 'locked_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_alerts', 'resolved_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_cancellations', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/client-management/CancellationDialog.tsx:189 omits created_by (NULL)'),
    ('public.shift_cancellations', 'pay_item_id', 'tenant', 'public.cancellation_pay_items', null, null, 'static', 'names a row of public.cancellation_pay_items (column name, the writers and the definer readers)'),
    ('public.shift_change_notifications', 'recipient_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_completion_steps', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_completion_steps', 'shift_id', 'tenant', 'public.client_shifts', null, null, 'static', 'names a row of public.client_shifts (column name, the writers and the definer readers)'),
    ('public.shift_compliance_records', 'completed_by_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_compliance_responses', 'completed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_cost_estimates', 'computed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_offers', 'offered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.shift_pay', 'calculated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sign_requests', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sil_absences', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/sil/SilReconcilePanel.tsx:130'),
    ('public.sil_coverage_shifts', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sil_handovers', 'acknowledged_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sil_handovers', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.sil_houses', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/SilHouses.tsx:120'),
    ('public.sil_reconciliations', 'claimed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sil_reconciliations', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: lib/sil-claims.ts:179'),
    ('public.sil_residencies', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/SilHouses.tsx:146'),
    ('public.sil_roc_versions', 'activated_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.sil_roc_versions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/SilHouses.tsx:168'),
    ('public.sleepover_periods', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: components/worker/SleepoverActiveLog.tsx:60 sets created_by = None'),
    ('public.sms_logs', 'provider_sid', 'external', null, null, null, null, 'Twilio message SID: twilio-sms-webhook routes delivery receipts to the log row; written by send-sms (service role)'),
    ('public.social_posts', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/SocialMarketing.tsx:65 omits created_by (NULL)'),
    ('public.stock_movements', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: every client insert sets it to the signed-in user: lib/automations/pos-inventory.ts:17, lib/automations/rental-inventory.ts:16, lib/automations/rental-inventory.ts:41'),
    ('public.subscription_plans', 'stripe_price_annual_id', 'external', null, null, null, null, 'Stripe price stripe-checkout and billing/change-plan charge a tenant with (platform table; no client write policy)'),
    ('public.subscription_plans', 'stripe_price_monthly_id', 'external', null, null, null, null, 'Stripe price stripe-checkout and billing/change-plan charge a tenant with (platform table; no client write policy)'),
    ('public.subscriptions', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/Subscriptions.tsx:42 omits created_by (NULL)'),
    ('public.subscriptions', 'stripe_customer_id', 'external', null, null, null, 'guard:public.tg_subscriptions_guard_billing()', 'Stripe customer billing/portal opens a billing-portal session for and billing/invoices lists; a client write of any row carrying it is refused by subscriptions_guard_billing (billing_row_forbidden; platform admins correct billing by hand by design), which billing_row_guard_regression B1/B2 pins'),
    ('public.subscriptions', 'stripe_subscription_id', 'external', null, null, null, 'guard:public.tg_subscriptions_guard_billing()', 'Stripe subscription billing/change-plan, billing/resync and _shared/billing-seats act on and payments-webhook routes events by; client writes refused by subscriptions_guard_billing as for stripe_customer_id'),
    ('public.super_batches', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.supplier_invoices', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.surveys', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/FormBuilder.tsx:78 omits created_by (NULL)'),
    ('public.surveys', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.system_escalations', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.system_events', 'execution_trace_id', 'not_ref', null, null, null, null, 'a trace correlation id (lib/trace.ts / agent runtime): groups log rows of one run, names no row'),
    ('public.system_events', 'source_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.system_events_archive', 'source_user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.task_comments', 'author_id', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.tasks', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.tasks', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK); person: lib/task-orchestrator.ts:24 omits created_by (NULL)'),
    ('public.tenant_capabilities', 'disabled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tenant_capabilities', 'enabled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tenant_ccss_credentials', 'client_id', 'exempt', null, null, null, null, 'the OAuth client id the Child Care Subsidy System issues the tenant (CcssCredentialsPanel form.client_id), not a clients row'),
    ('public.tenant_ccss_credentials', 'private_key_secret_id', 'pinned', null, null, null, 'trigger', 'a vault.secrets id, set only by ccss_set_private_key (definer); a client must not point it at another secret'),
    ('public.tenant_ccss_credentials', 'software_id', 'exempt', null, null, null, null, 'the CCSS software id issued by Services Australia (form.software_id)'),
    ('public.tenant_email_domains', 'configuration_set', 'external', null, null, null, null, 'SES configuration set process-email-queue sends a tenant''s mail through; written only by definer RPCs (tenant-email-domain)'),
    ('public.tenant_email_domains', 'domain', 'external', null, null, null, null, 'SES identity a tenant''s mail is sent from; tenant-email-domain verifies it in the platform''s AWS account; written only by definer RPCs'),
    ('public.tenant_email_domains', 'mail_from_domain', 'external', null, null, null, null, 'SES custom MAIL FROM domain of the tenant''s identity; written only by definer RPCs'),
    ('public.tenant_printer_settings', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: no client insert writer'),
    ('public.tenant_proda_credentials', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.tenant_proda_credentials', 'device_name', 'exempt', null, null, null, null, 'the tenant''s PRODA B2B device, entered by its company admin (ProdaSetupPanel); PRODA authenticates the device by its private key, which only proda-activate-device / proda-refresh-key store (private_key_secret_id is pinned), so another organisation''s device name reaches nothing'),
    ('public.tenant_proda_credentials', 'org_id', 'exempt', null, null, null, null, 'the tenant''s PRODA organisation (RA), entered by its company admin; bound to the server-held device key as for device_name'),
    ('public.tenant_proda_credentials', 'private_key_secret_id', 'pinned', null, null, null, 'trigger', 'a vault.secrets id, set only by proda_set_private_key (definer); a client must not point it at another secret'),
    ('public.tenant_registrations', 'umbrella_tenant_id', 'pinned', 'public.tenants', null, null, 'trigger', 'set only by the registration functions (definer) (FK to tenants)'),
    ('public.tenant_registrations', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tenants', 'deletion_requested_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.thread_participants', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a participant login of a message thread (use-secure-messaging adds team members and portal logins) (tenant: public.message_threads via thread_id)'),
    ('public.tickets', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.tickets', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.timesheet_automation_log', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'names a row of public.employees (column name, the writers and the definer readers)'),
    ('public.timesheets', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Timesheets.tsx:88'),
    ('public.upload_scans', 'submission_id', 'tenant', 'public.form_submissions', null, null, 'static', 'names a row of public.form_submissions (column name, the writers and the definer readers)'),
    ('public.user_presence', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.user_roles', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.usign_audit_events', 'envelope_id', 'tenant', 'public.usign_envelopes', null, null, 'static', 'names a row of public.usign_envelopes (column name, the writers and the definer readers)'),
    ('public.usign_audit_events', 'recipient_id', 'tenant', 'public.usign_recipients', null, null, 'static', 'names a row of public.usign_recipients (column name, the writers and the definer readers)'),
    ('public.usign_envelopes', 'business_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.usign_envelopes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/esign/EsignPrepare.tsx:56'),
    ('public.usign_signing_authority', 'private_key_secret_id', 'pinned', null, null, null, 'trigger', 'no client write policy (vault id set by definer)'),
    ('public.vehicle_costs', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Fleet.tsx:75'),
    ('public.voice_notes', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.voip_calls', 'caller_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.voip_calls', 'receiver_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.web_pages', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.webhook_endpoints', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/ApiIntegrations.tsx:141'),
    ('public.webhook_endpoints', 'url', 'exempt', null, null, null, null, 'destination of the tenant''s own events (deliver-webhooks, SSRF-guarded by _shared/url-safety); no other tenant''s data is sent there'),
    ('public.worker_exclusions', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.worker_mobile_invites', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.worker_mobile_pin_ip_attempts', 'employee_id', 'tenant', 'public.employees', null, null, 'static', 'no client write policy (worker-mobile edge functions only)'),
    ('public.worker_referrals', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/WorkerPortal.tsx:644'),
    ('public.worker_support_tickets', 'assigned_to', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.worker_support_tickets', 'submitted_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.worker_timesheets', 'reviewed_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.workflows', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'a login (FK); actor: no client insert writer'),
    ('storage.objects', 'owner', 'exempt', null, null, null, null, 'stamped by the Storage API from the uploader''s JWT; storage paths are reviewed per bucket (20261029151000)')
  ) m(tbl, col, kind, parent, type_col, type_value, update_mode, reason)
$f$;

-- ---- 6. the write-tie gate ---------------------------------------------------------------------------------------
-- 20261029150000's client_write_tie_gaps() (its section 6 explains G1-G5; the helpers _tie_gate_* are unchanged), plus
--   G6  an external id is server-only: no client role holds INSERT or UPDATE on it, unless the map names a guard
--       trigger that is attached as an enabled BEFORE INSERT AND UPDATE row trigger on every column; a map row naming
--       a missing table or column is listed too
--   G7  when a client can insert into audit_logs, a RESTRICTIVE insert policy refuses the server-only action names
--       (an atom action <> ALL (public.audit_server_only_actions()) in every branch)
-- and without the round-2 excuse for audit_logs / storage.objects: audit_logs.user_id is tied now (section 1), so a
-- regression there is listed with no owner's reason. Generator: scratchpad/t12/fix3-db/gen/gengate.py.
create or replace function public.client_write_tie_gaps()
returns table(tablename text, policyname text, cmd text, kind text, rule text, detail text, allowed_reason text)
language plpgsql volatile
set search_path = public, pg_catalog
as $f$
declare
  v_ident oid[];
  v_new oid[];
  v_person oid := 'public.person_in_tenant_scope(uuid, uuid)'::regprocedure;
  v_uid oid := 'auth.uid()'::regprocedure;
  v_guard oid := 'public.tg_person_refs_guard()'::regprocedure;
  v_actions oid := to_regprocedure('public.audit_server_only_actions()');
  pol record; dep record; v_expr text; v_kind text;
begin
  -- identity sources: auth.uid()/auth.jwt() and every public function that (transitively) reads them, found one
  -- call level at a time (one pass over the public function bodies per level)
  select array_agg(p.oid) into v_ident
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where (n.nspname = 'auth' and p.proname in ('uid', 'jwt'))
      or (n.nspname = 'public' and p.prosrc ~* 'auth\.(uid|jwt)\(\)|request\.jwt');
  v_new := v_ident;
  loop
    select array_agg(p.oid) into v_new
      from pg_proc p
     where p.pronamespace = 'public'::regnamespace and not (p.oid = any(v_ident))
       and p.prosrc ~* ('\m(' || (select string_agg(distinct q.proname, '|') from pg_proc q where q.oid = any(v_new)) || ')\s*\(');
    exit when v_new is null;
    v_ident := v_ident || v_new;
  end loop;

  create temp table if not exists _tie_br (bid serial, relid oid, polname text, permissive boolean, cmd "char", kind text,
    roles oid[], atoms text[], cols text[], rels oid[], fns oid[], oper boolean, is_false boolean) on commit drop;
  create temp table if not exists _tie_atom (relid oid, atom text, cols text[], rels oid[], fns oid[], negated boolean) on commit drop;
  create index if not exists _tie_atom_atom on _tie_atom (atom);
  create temp table if not exists _tie_fk (relid oid, col text, parent oid, has_tenant boolean, kind text, n_fk int,
    upd text, type_col text, type_value text) on commit drop;
  create temp table if not exists _tie_rtie (relid oid, c "char", col text, parent oid) on commit drop;
  create temp table if not exists _tie_trig (relid oid, col text, kind text) on commit drop;
  create temp table if not exists _tie_open (relid oid, c "char") on commit drop;
  create temp table if not exists _tie_wr (relid oid, c "char") on commit drop;
  truncate _tie_br, _tie_atom, _tie_fk, _tie_rtie, _tie_trig, _tie_open, _tie_wr;

  for pol in
    select pl.polrelid, pl.polname::text polname, pl.polpermissive, pl.polcmd, pl.polroles, pl.polqual, pl.polwithcheck
      from pg_policy pl join pg_class cl on cl.oid = pl.polrelid join pg_namespace n on n.oid = cl.relnamespace
     where n.nspname in ('public', 'storage') and pl.polcmd in ('a', 'w', 'd', '*')
       and pl.polroles && array[0::oid, 'anon'::regrole::oid, 'authenticated'::regrole::oid]
  loop
    foreach v_kind in array array['using', 'check'] loop
      v_expr := case
        when v_kind = 'using' and pol.polcmd in ('w', 'd', '*') then pg_get_expr(pol.polqual, pol.polrelid)
        when v_kind = 'check' and pol.polcmd = 'a' then pg_get_expr(pol.polwithcheck, pol.polrelid)
        when v_kind = 'check' and pol.polcmd in ('w', '*') then pg_get_expr(coalesce(pol.polwithcheck, pol.polqual), pol.polrelid)
      end;
      continue when v_expr is null;
      insert into _tie_br (relid, polname, permissive, cmd, kind, roles, atoms, oper, is_false)
      select pol.polrelid, pol.polname, pol.polpermissive, pol.polcmd, v_kind, pol.polroles, br.atoms,
             exists (select 1 from unnest(br.atoms) a(x)
                      where x ~* ('^(public\.)?is_prtcas_operator\((auth\.uid\(\)|\( ?SELECT auth\.uid\(\) AS uid\))\)$'
                                  || '|^(public\.)?has_role\((auth\.uid\(\)|\( ?SELECT auth\.uid\(\) AS uid\)), ''platform_admin''::(public\.)?app_role\)$')),
             cardinality(br.atoms) = 1 and br.atoms[1] ~* '^false$'
        from public._tie_gate_branches(v_expr) br(atoms);
    end loop;
  end loop;

  -- An atom with no subquery reads the same columns (by name), functions and regclass constants whichever table it
  -- is evaluated on, so it is analysed once and reused; an atom with a subquery is analysed per table.
  for pol in select distinct br.relid, x.atom from _tie_br br cross join lateral unnest(br.atoms) x(atom) loop
    if pol.atom !~* '\mSELECT\M' then
      select t.cols, t.rels, t.fns, t.negated into dep from _tie_atom t where t.atom = pol.atom limit 1;
      if found then
        insert into _tie_atom values (pol.relid, pol.atom, dep.cols, dep.rels, dep.fns, dep.negated);
        continue;
      end if;
    end if;
    select * into dep from public._tie_gate_deps(pol.relid::regclass, pol.atom);
    insert into _tie_atom values (pol.relid, pol.atom, dep.cols, dep.rels, dep.fns, public._tie_gate_negated(pol.atom));
  end loop;
  analyze _tie_atom;
  update _tie_br br set
    cols = coalesce((select array_agg(distinct u.v) from unnest(br.atoms) x(atom)
                       join _tie_atom t on t.relid = br.relid and t.atom = x.atom cross join lateral unnest(t.cols) u(v)), '{}'),
    rels = coalesce((select array_agg(distinct u.v) from unnest(br.atoms) x(atom)
                       join _tie_atom t on t.relid = br.relid and t.atom = x.atom cross join lateral unnest(t.rels) u(v)), '{}'),
    fns  = coalesce((select array_agg(distinct u.v) from unnest(br.atoms) x(atom)
                       join _tie_atom t on t.relid = br.relid and t.atom = x.atom cross join lateral unnest(t.fns) u(v)), '{}');
  analyze _tie_br;
  -- the (table, command) pairs a client can actually perform: anon or authenticated holds the privilege and no
  -- RESTRICTIVE policy for the command is literally false (a retired write); the rules only judge those
  insert into _tie_open
  select r.relid, cm.c
    from (select distinct relid from _tie_br) r
    cross join (values ('a'::"char", 'insert'), ('w'::"char", 'update'), ('d'::"char", 'delete')) cm(c, priv)
   where (has_table_privilege('anon', r.relid, cm.priv) or has_table_privilege('authenticated', r.relid, cm.priv))
     and not exists (select 1 from _tie_br f
                      where f.relid = r.relid and not f.permissive and f.is_false
                        and (f.cmd = cm.c or f.cmd = '*')
                        and (0::oid = any(f.roles) or 'authenticated'::regrole::oid = any(f.roles)));
  analyze _tie_open;
  -- a branch is judged when one of the commands it governs is open
  delete from _tie_br br
   where br.permissive
     and not exists (select 1 from _tie_open o
                      where o.relid = br.relid
                        and (o.c = br.cmd
                             or (br.cmd = '*' and br.kind = 'using' and o.c in ('w', 'd'))
                             or (br.cmd = '*' and br.kind = 'check' and o.c in ('a', 'w'))));
  -- the client-writable (table, command) pairs: open, and a permissive client branch that is not operator-only admits it
  insert into _tie_wr
  select distinct o.relid, o.c from _tie_open o
    join _tie_br br on br.relid = o.relid and br.permissive and not br.oper and not br.is_false and br.kind = 'check'
                   and (br.cmd = o.c or br.cmd = '*')
   where o.c in ('a', 'w');
  analyze _tie_wr;

  -- References a row of a client-writable table makes:
  --   'tenant'     a single-column FK (other than tenant_id) to a table that has tenant_id, or a declared reference
  --                (public._tie_reference_map(): no FK; a polymorphic pair gives one row per mapped parent);
  --                tied for INSERT and UPDATE (UPDATE by the guard trigger where the map says so)
  --   'person'     an FK to auth.users or profiles, or a declared login column; 'actor' when every client writer
  --                sets it to the signed-in user (the map says which); tied for INSERT, and for UPDATE by the guard
  --                trigger (a changed value only)
  --   'pinned' / 'tenant_col'  declared: set by definer code only / a tenant id; INSERT and UPDATE (trigger)
  -- parent is the relation a tie must read: the referenced table (profiles for a login).
  insert into _tie_fk (relid, col, parent, has_tenant, kind, upd)
  select con.conrelid, a.attname::text,
         case when con.confrelid = 'auth.users'::regclass then 'public.profiles'::regclass::oid else con.confrelid end,
         exists (select 1 from pg_attribute x where x.attrelid = con.conrelid and x.attname = 'tenant_id' and not x.attisdropped),
         case when con.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass) then 'person' else 'tenant' end,
         case when con.confrelid in ('auth.users'::regclass, 'public.profiles'::regclass) then 'trigger' else 'static' end
    from pg_constraint con
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
   where con.contype = 'f' and cardinality(con.conkey) = 1 and a.attname <> 'tenant_id'
     and con.conrelid in (select distinct relid from _tie_br)
     and not (con.conrelid = 'public.profiles'::regclass and a.attname = 'id')
     and (con.confrelid = 'auth.users'::regclass
          or exists (select 1 from pg_attribute x where x.attrelid = con.confrelid and x.attname = 'tenant_id' and not x.attisdropped));
  -- the map sets a declared login's kind (person | actor) and adds the references that carry no FK
  update _tie_fk f set kind = m.kind
    from public._tie_reference_map() m
   where to_regclass(m.tbl) = f.relid and m.col = f.col and f.kind = 'person' and m.kind in ('person', 'actor');
  insert into _tie_fk (relid, col, parent, has_tenant, kind, upd, type_col, type_value)
  select to_regclass(m.tbl), m.col,
         coalesce(to_regclass(m.parent), case when m.kind in ('person', 'actor') then 'public.profiles'::regclass end),
         exists (select 1 from pg_attribute x where x.attrelid = to_regclass(m.tbl) and x.attname = 'tenant_id' and not x.attisdropped),
         m.kind, coalesce(m.update_mode, case when m.kind = 'tenant' then 'static' else 'trigger' end), m.type_col, m.type_value
    from public._tie_reference_map() m
   where m.kind in ('tenant', 'person', 'actor', 'pinned', 'tenant_col')
     and to_regclass(m.tbl) in (select distinct relid from _tie_br)
     and not exists (select 1 from _tie_fk f where f.relid = to_regclass(m.tbl) and f.col = m.col);
  -- a table with no tenant_id of its own: a login or a pinned link is judged when the map declares it (the row's
  -- tenant is reached through another column); an FK login is not (round 1)
  delete from _tie_fk f where f.kind = 'person' and not f.has_tenant and f.relid <> 'public.tenants'::regclass
     and not exists (select 1 from public._tie_reference_map() m where to_regclass(m.tbl) = f.relid and m.col = f.col);
  update _tie_fk f set n_fk = (select count(distinct f2.col) from _tie_fk f2 where f2.relid = f.relid and f2.kind = 'tenant');
  analyze _tie_fk;

  -- an atom ties reference f when it reads the column and:
  --   tenant      its parent (and, in a RESTRICTIVE policy: on a table with tenant_id, tenant_id; on a line table,
  --               an identity source - the anchor - or ref_in_tenant_of naming it as the referenced id)
  --   person      person_in_tenant_scope (restrictive: with the row's tenant) or auth.uid() directly
  --   actor       auth.uid() directly
  --   pinned      nothing else: `col IS NULL` (a RESTRICTIVE insert check)
  --   tenant_col  tenant_id
  -- (relid, command, column, parent) tied by a RESTRICTIVE policy: every branch has such an atom
  insert into _tie_rtie
  select distinct s.relid, s.c, s.col, s.parent from (
    select br.relid, br.polname, cm.c, f.col, f.parent,
           bool_and(exists (
             select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
              where f.col = any(t.cols)
                and case f.kind
                      when 'tenant' then f.parent = any(t.rels)
                                         and case when f.has_tenant then 'tenant_id' = any(t.cols)
                                                  -- a line table (no tenant_id): its anchor is tied to the caller (an
                                                  -- identity source in the atom other than person_in_tenant_scope,
                                                  -- which reads the anchor only to find a login's tenant), any other
                                                  -- reference to the anchor (ref_in_tenant_of naming it as the id)
                                                  else exists (select 1 from unnest(t.fns) x(fn) where x.fn = any(v_ident) and x.fn <> v_person)
                                                       or t.atom ~* ('ref_in_tenant_of\(''[^'']*''::regclass, ' || f.col || ', ')
                                             end
                      when 'person' then (v_person = any(t.fns) and (not f.has_tenant or 'tenant_id' = any(t.cols)
                                                                     or f.relid = 'public.tenants'::regclass))
                                         or v_uid = any(t.fns)
                      when 'actor' then v_uid = any(t.fns)
                      when 'pinned' then t.atom ~* ('^\(?' || f.col || ' IS NULL\)?$')
                      when 'tenant_col' then 'tenant_id' = any(t.cols)
                    end)) ok
      from _tie_br br cross join (values ('a'::"char"), ('w'::"char")) cm(c)
      join _tie_fk f on f.relid = br.relid
     where not br.permissive and br.kind = 'check' and (br.cmd = cm.c or br.cmd = '*')
       and (0::oid = any(br.roles) or 'authenticated'::regrole::oid = any(br.roles))
     group by br.relid, br.polname, cm.c, f.col, f.parent) s
   where s.ok;
  analyze _tie_rtie;
  -- (relid, column, kind) re-checked on UPDATE by an enabled BEFORE UPDATE row trigger running tg_person_refs_guard
  -- with 'column:kind' among its arguments and the column among its UPDATE OF columns (or none listed)
  insert into _tie_trig
  select distinct t.tgrelid, split_part(a.arg, ':', 1), substr(a.arg, length(split_part(a.arg, ':', 1)) + 2)
    from pg_trigger t
    cross join lateral unnest((regexp_split_to_array(encode(t.tgargs, 'escape'), '\\000'))[2:t.tgnargs]) a(arg)
   where t.tgfoid = v_guard and not t.tgisinternal and t.tgenabled in ('O', 'A')
     and (t.tgtype::int & 1) = 1 and (t.tgtype::int & 2) = 2 and (t.tgtype::int & 16) = 16
     and (cardinality(t.tgattr::int2[]) = 0
          or exists (select 1 from pg_attribute x where x.attrelid = t.tgrelid and x.attname = split_part(a.arg, ':', 1)
                       and x.attnum = any(t.tgattr::int2[])));
  analyze _tie_trig;

  return query
  with g as (
    -- G1 every permissive write branch has an atom that reads a column of the row together with an identity
    -- source (an identity function, or another RLS-protected relation the row is matched against)
    select br.relid, br.polname, br.cmd, br.kind, 'G1 no row tie'::text rule, array_to_string(br.atoms, ' AND ') detail
      from _tie_br br
     where br.permissive and not br.oper and not br.is_false
       and not exists (
         select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
          where cardinality(t.cols) > 0
            and (t.fns && v_ident or exists (select 1 from pg_class rc where rc.oid = any(t.rels) and rc.relrowsecurity)))
    union all
    -- G2 on a table with tenant_id, every new-row branch has an atom that ties tenant_id: `tenant_id IS NULL` (the
    -- row names no tenant), or it reads tenant_id with an identity function (or compares it with the stored row of
    -- the table itself) and is not a negated comparison; or it reads, with an identity source, a tenant reference
    -- that a RESTRICTIVE policy ties to tenant_id
    select br.relid, br.polname, br.cmd, br.kind, 'G2 tenant_id untied', array_to_string(br.atoms, ' AND ')
      from _tie_br br
     where br.permissive and br.kind = 'check' and not br.oper and not br.is_false
       and exists (select 1 from pg_attribute x where x.attrelid = br.relid and x.attname = 'tenant_id' and not x.attisdropped)
       and not exists (
         select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
          where t.atom ~* '^\(?tenant_id IS NULL\)?$'
             or ('tenant_id' = any(t.cols) and not t.negated
                 and (t.fns && v_ident
                      or t.atom ~* ('\mFROM (public\.)?' || (select c.relname from pg_class c where c.oid = br.relid) || '\M')))
             or exists (select 1 from _tie_fk f join _tie_rtie r on r.relid = f.relid and r.col = f.col
                         where f.relid = br.relid and f.kind = 'tenant' and f.col = any(t.cols)
                           and (br.cmd = r.c or br.cmd = '*')
                           and (t.fns && v_ident or exists (select 1 from pg_class rc where rc.oid = any(t.rels) and rc.relrowsecurity))))
    union all
    -- G3 every reference is tied (see the atom rule above): by a RESTRICTIVE policy for the command, or by an atom
    -- of every permissive new-row branch; on UPDATE, a reference the guard trigger re-checks is tied by the trigger
    select n.relid, null::text, n.c, 'check', 'G3 reference untied',
           n.col || ' -> ' || coalesce(n.parent::regclass::text, '-') || case when n.kind <> 'tenant' then ' (' || n.kind || ')' else '' end
      from (select distinct br.relid, cm.c, f.col, f.parent, f.kind, f.upd
              from _tie_br br cross join (values ('a'::"char"), ('w'::"char")) cm(c)
              join _tie_fk f on f.relid = br.relid
             where br.permissive and br.kind = 'check' and not br.oper and not br.is_false
               and (br.cmd = cm.c or br.cmd = '*')
               and not exists (
                 select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
                  where f.col = any(t.cols)
                    and case f.kind
                          when 'tenant' then f.parent = any(t.rels)
                          when 'person' then v_person = any(t.fns) or v_uid = any(t.fns)
                          when 'actor' then v_uid = any(t.fns)
                          else false
                        end)) n
     where not exists (select 1 from _tie_rtie r where r.relid = n.relid and r.c = n.c and r.col = n.col
                         and r.parent is not distinct from n.parent)
       and not (n.c = 'w' and n.upd = 'trigger'
                and exists (select 1 from _tie_trig tr where tr.relid = n.relid and tr.col = n.col
                              and (tr.kind = n.kind or (n.kind = 'tenant' and tr.kind like 'ref=%' and to_regclass(substr(tr.kind, 5)) = n.parent))))
       and exists (select 1 from _tie_open o where o.relid = n.relid and o.c = n.c)
    union all
    -- G4 every uuid column of a client-writable table is a foreign key, a declared reference, or declared not to be
    -- one (public._tie_reference_map(): exempt / not_ref, each with its reason)
    select a.attrelid, null::text, w.c, 'column', 'G4 unclassified uuid column', a.attname::text
      from (select relid, min(c::text)::"char" c from _tie_wr group by relid) w
      join pg_attribute a on a.attrelid = w.relid and a.attnum > 0 and not a.attisdropped
                         and a.atttypid in ('uuid'::regtype, 'uuid[]'::regtype) and a.attname not in ('id', 'tenant_id')
     where not exists (select 1 from pg_constraint con where con.conrelid = a.attrelid and con.contype = 'f' and a.attnum = any(con.conkey))
       and not exists (select 1 from public._tie_reference_map() m where to_regclass(m.tbl) = a.attrelid and m.col = a.attname)
    union all
    -- G5 anon writes nothing: no permissive policy for anon / PUBLIC admits a write anon holds the privilege for
    -- (a public form would be listed here with its server-stamped columns; there is none)
    select br.relid, br.polname, br.cmd, br.kind, 'G5 anon write', array_to_string(br.atoms, ' AND ')
      from _tie_br br
     where br.permissive and not br.is_false and (0::oid = any(br.roles) or 'anon'::regrole::oid = any(br.roles))
       and exists (select 1 from (values ('a'::"char", 'insert'), ('w'::"char", 'update'), ('d'::"char", 'delete')) cm(c, priv)
                    where (br.cmd = cm.c or br.cmd = '*') and has_table_privilege('anon', br.relid, cm.priv))
    union all
    -- G6 an external id (the reference map's kind external: a provider-side id or credential that server code calls
    -- the provider with, or routes inbound provider data by) is server-only: neither anon nor authenticated holds
    -- INSERT or UPDATE on the column, unless the map names a guard trigger (update_mode 'guard:<function>') that is
    -- attached to the table as an enabled BEFORE INSERT AND UPDATE row trigger on every column. A map row naming a
    -- table or column that does not exist is listed too.
    select coalesce(to_regclass(m.tbl)::oid, 0::oid), null::text, cm.c, 'column', 'G6 external id client-writable',
           m.tbl || '.' || m.col || coalesce(' (' || m.update_mode || ')', '')
      from public._tie_reference_map() m
      cross join (values ('a'::"char", 'INSERT'), ('w'::"char", 'UPDATE')) cm(c, priv)
     where m.kind = 'external'
       and case
             when to_regclass(m.tbl) is null then true
             when not exists (select 1 from pg_attribute x where x.attrelid = to_regclass(m.tbl) and x.attname = m.col
                                and x.attnum > 0 and not x.attisdropped) then true
             else (has_column_privilege('anon', to_regclass(m.tbl), m.col, cm.priv)
                   or has_column_privilege('authenticated', to_regclass(m.tbl), m.col, cm.priv))
                  and not exists (
                    select 1 from pg_trigger t
                     where t.tgrelid = to_regclass(m.tbl) and not t.tgisinternal and t.tgenabled in ('O', 'A')
                       and m.update_mode like 'guard:%' and t.tgfoid = to_regprocedure(substr(m.update_mode, 7))
                       and (t.tgtype::int & 1) = 1 and (t.tgtype::int & 2) = 2 and (t.tgtype::int & 4) = 4
                       and (t.tgtype::int & 16) = 16 and cardinality(t.tgattr::int2[]) = 0)
           end
    union all
    -- G7 a client insert into audit_logs never carries a server-only action: when a client can insert into it, a
    -- RESTRICTIVE insert policy for authenticated has, in every branch, an atom reading action against the constant
    -- (action <> ALL (public.audit_server_only_actions()))
    select 'public.audit_logs'::regclass::oid, null::text, 'a'::"char", 'check', 'G7 server-only audit action admitted',
           'action -> public.audit_server_only_actions()'
     where exists (select 1 from _tie_open o where o.relid = 'public.audit_logs'::regclass and o.c = 'a')
       and not exists (
         select 1 from _tie_br br
          where br.relid = 'public.audit_logs'::regclass and not br.permissive and br.kind = 'check'
            and br.cmd in ('a', '*') and (0::oid = any(br.roles) or 'authenticated'::regrole::oid = any(br.roles))
          group by br.polname
         having bool_and(exists (
                  select 1 from unnest(br.atoms) x(atom) join _tie_atom t on t.relid = br.relid and t.atom = x.atom
                   where 'action' = any(t.cols) and v_actions = any(t.fns) and t.atom ~* '\maction <> ALL \('
                     and cardinality(t.cols) = 1)))
  )
  select g.relid::regclass::text, g.polname,
         case g.cmd when 'a' then 'INSERT' when 'w' then 'UPDATE' when 'd' then 'DELETE' else 'ALL' end,
         g.kind, g.rule, g.detail,
         case
           when g.relid = 'public.ndis_claims'::regclass
             then 'task #10 owns the ndis_claims policies (reported in #12, fixed there)'
           when g.relid::regclass::text in ('subcontractor_shift_claims', 'shift_authorized_amounts')
             then 'task #4 owns the subcontractor claim tables'
           when g.relid::regclass::text in ('user_roles', 'user_role_history', 'auditor_accounts')
             or g.relid::regclass::text like 'auditor\_%' or g.relid::regclass::text like 'audit\_section\_reviews'
             then 'task #5 owns user_roles and the auditor_* surface'
           when g.relid::regclass::text in ('help_guide_misses', 'platform_support_tickets')
             then 'task #7 owns the helpdesk tables'
         end
    from g
   order by 1, 2, 3, 4, 5, 6;
end $f$;

revoke all on function public.client_write_tie_gaps() from public, anon, authenticated;
revoke all on function public._tie_reference_map() from public, anon, authenticated;

-- ---- 7. self-check ----------------------------------------------------------------------------------------------
do $$
declare
  v text;
begin
  -- the gate (G1-G7) lists nothing that no other task owns
  select string_agg(format('%s.%s %s/%s %s: %s', g.tablename, coalesce(g.policyname, '*'), g.cmd, g.kind, g.rule, g.detail),
                    E'\n' order by g.tablename, g.policyname, g.rule, g.detail)
    into v
    from public.client_write_tie_gaps() g
   where g.allowed_reason is null;
  if v is not null then
    raise exception '20261029152000 self-check: the write-tie gate found client writes not tied to the caller:%', E'\n' || v;
  end if;
  -- F1: no client role inserts a Basiq connection or writes a Basiq id; the one client update left is the disconnect
  select string_agg(format('%s.%s %s', c.relname, a.attname, x.priv), ', ') into v
    from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    cross join (values ('INSERT'), ('UPDATE')) x(priv)
    cross join (values ('anon'), ('authenticated')) r(rol)
   where c.oid in ('public.basiq_connections'::regclass, 'public.profiles'::regclass)
     and has_column_privilege(r.rol, c.oid, a.attnum, x.priv)
     and not (c.oid = 'public.basiq_connections'::regclass and x.priv = 'UPDATE' and r.rol = 'authenticated'
              and a.attname in ('status', 'updated_at'))
     and not (c.oid = 'public.profiles'::regclass and r.rol = 'authenticated'
              and ((x.priv = 'UPDATE' and a.attname in ('full_name', 'avatar_url', 'updated_at'))
                   or (x.priv = 'INSERT' and a.attname in ('id', 'tenant_id', 'full_name', 'avatar_url', 'created_at', 'updated_at'))));
  if v is not null then
    raise exception '20261029152000 self-check: a client role holds a write privilege it must not: %', v;
  end if;
  if not exists (select 1 from pg_policy p where p.polrelid = 'public.basiq_connections'::regclass
                    and p.polname = 'basiq_connections_client_disconnect_only' and not p.polpermissive and p.polcmd = 'w'
                    and pg_get_expr(p.polwithcheck, p.polrelid) ~ 'status = ''disconnected''') then
    raise exception '20261029152000 self-check: basiq_connections_client_disconnect_only is missing';
  end if;
  -- ST-1: no client write of a compliance purchase
  if exists (select 1 from pg_policy p where p.polrelid = 'public.compliance_doc_purchases'::regclass and p.polpermissive
               and p.polcmd in ('a', 'w', '*'))
     or has_table_privilege('authenticated', 'public.compliance_doc_purchases', 'insert')
     or has_table_privilege('authenticated', 'public.compliance_doc_purchases', 'update')
     or has_table_privilege('anon', 'public.compliance_doc_purchases', 'insert') then
    raise exception '20261029152000 self-check: a client can still write compliance_doc_purchases';
  end if;
  -- F2: every approval entity type maps to a parent with tenant_id; start_approval_workflow reads the map
  select string_agg(m.type_value || ' -> ' || coalesce(m.parent, '-'), ', ') into v
    from public._tie_reference_map() m
   where m.tbl = 'public.approval_instances' and m.col = 'entity_id'
     and not exists (select 1 from pg_attribute a where a.attrelid = to_regclass(m.parent) and a.attname = 'tenant_id'
                       and not a.attisdropped);
  if v is not null then
    raise exception '20261029152000 self-check: approval entity types without a tenant-scoped parent: %', v;
  end if;
  if not exists (select 1 from pg_proc p where p.oid = 'public.start_approval_workflow(text, uuid, text, numeric)'::regprocedure
                    and p.prosecdef and p.prosrc ~ '_tie_reference_map\(\)' and p.prosrc ~ 'v_entity_tenant IS DISTINCT FROM v_tenant') then
    raise exception '20261029152000 self-check: start_approval_workflow does not check its entity''s tenant';
  end if;
  -- E5: the constant is non-empty and holds no name a client writer writes
  if coalesce(cardinality(public.audit_server_only_actions()), 0) < 200
     or public.audit_server_only_actions() && array['created', 'updated', 'deleted', 'upserted', 'data_import',
                                                     'childcare_rostering_override']
     or exists (select 1 from unnest(public.audit_server_only_actions()) a(x) where a.x ~ '^(insert|update)_') then
    raise exception '20261029152000 self-check: audit_server_only_actions() is empty or holds a client-written name';
  end if;
end $$;
