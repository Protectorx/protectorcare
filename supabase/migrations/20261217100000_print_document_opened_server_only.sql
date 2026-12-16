-- The Rust service's print-document records each open of a stored client or compliance file in audit_logs as
-- 'print_document_opened' (as the service, with the link it makes). Reserve that name for the server, as every other
-- server-written action is: without it, any signed-in member could add entries under it for themselves through the
-- data API (audit_logs_client_own_row admits any name not in this constant), and the record of who opened which file
-- could carry opens that never happened. The list is otherwise unchanged (20261207100000).

CREATE OR REPLACE FUNCTION public.audit_server_only_actions()
 RETURNS text[]
 LANGUAGE sql
 IMMUTABLE PARALLEL SAFE
 SET search_path TO 'pg_catalog'
AS $function$
  select array[
    'ai_auto_act_mistake', 'ai_connection_unreadable', 'api_client_created', 'applicant_hired', 'approve',
    'audit_export',
    'audit_export_approved', 'audit_export_declined', 'audit_export_requested', 'auditor_consent_bypass',
    'auditor_document_opened', 'auditor_export', 'auditor_session_started', 'auto_linked', 'billing_resync',
    'billing_resync_dry_run', 'billing_run_created', 'billing_run_status', 'br1_subcontractor_referred',
    'br1_transition_cancelled', 'br1_transition_completed', 'br1_transition_declared',
    'br1_transition_notice_started', 'br1_transition_rejected', 'br1_transition_verified', 'branding_updated',
    'cancellation_pay_superseded', 'care_plan_approved', 'care_plan_ndis_decrypt', 'care_plan_rejected',
    'chat_channel_archived', 'claim_ndis_decrypt', 'claim_ndis_draft_failed',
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
    'hcp_prices_approved', 'hcp_prices_rejected',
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
    'portal_request_rejected', 'print_document_opened', 'profile_change_applied', 'profile_change_approved',
    'profile_change_cancelled', 'profile_change_first_approval', 'profile_change_rejected',
    'provider_remittance_created',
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
$function$;
