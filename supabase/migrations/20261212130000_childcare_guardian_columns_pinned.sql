-- Follow-up to 20261212110311_childcare_schema_drop: the write-tie gate after the childcare tables went.
--
-- 20261212110311 dropped the foreign keys from invoices.guardian_id and family_portal_users.guardian_id to
-- childcare_guardians and kept the columns (all null; the deployed family-portal-data edge function and
-- resolve_family_portal_token still read family_portal_users.guardian_id). With no FK the gate (G4) reported both
-- columns as unclassified uuid columns a client can write. This migration:
--   1. declares both columns 'pinned' (no client may set them) and ties them with `guardian_id IS NULL` in the
--      RESTRICTIVE same_tenant_refs insert and update policies of each table; every row is null today, and nothing
--      in the app writes them;
--   2. re-creates public._tie_reference_map() without the 30 rows for the dropped childcare tables and
--      tenant_ccss_credentials, and with the two rows above.
-- Safe to apply before or after the edge functions from main are deployed: no column is dropped.

-- ---- 0. preconditions -------------------------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from public.invoices where guardian_id is not null)
     or exists (select 1 from public.family_portal_users where guardian_id is not null) then
    raise exception 'childcare follow-up: a guardian_id is set; resolve it before tying the column to null';
  end if;
  if to_regclass('public.childcare_guardians') is not null then
    raise exception 'childcare follow-up: 20261212110311_childcare_schema_drop has not run';
  end if;
end $$;

-- ---- 1. the guardian_id columns stay null --------------------------------------------------------------------
drop policy if exists same_tenant_refs_insert on public.family_portal_users;
create policy same_tenant_refs_insert on public.family_portal_users
  as restrictive for insert to authenticated
  with check (
    person_in_tenant_scope(access_scope_set_by, tenant_id)
    and person_in_tenant_scope(approved_by, tenant_id)
    and ref_in_tenant('clients'::regclass, client_id, tenant_id)
    and guardian_id is null
    and person_in_tenant_scope(nominated_by, tenant_id)
    and person_in_tenant_scope(user_id, tenant_id)
  );

drop policy if exists same_tenant_refs_update on public.family_portal_users;
create policy same_tenant_refs_update on public.family_portal_users
  as restrictive for update to authenticated
  with check (
    ref_in_tenant('clients'::regclass, client_id, tenant_id)
    and guardian_id is null
  );

drop policy if exists same_tenant_refs_insert on public.invoices;
create policy same_tenant_refs_insert on public.invoices
  as restrictive for insert to authenticated
  with check (
    person_in_tenant_scope(approved_by, tenant_id)
    and ref_in_tenant('care_plans'::regclass, billing_care_plan_id, tenant_id)
    and ref_in_tenant('clients'::regclass, billing_client_id, tenant_id)
    and ref_in_tenant('crm_contacts'::regclass, contact_id, tenant_id)
    and person_in_tenant_scope(created_by, tenant_id)
    and ref_in_tenant('engagement_classifications'::regclass, engagement_classification_id, tenant_id)
    and guardian_id is null
    and ref_in_tenant('sales_orders'::regclass, order_id, tenant_id)
    and ref_in_tenant('partners'::regclass, partner_id, tenant_id)
    and ref_in_tenant('business_entities'::regclass, pm_entity_id, tenant_id)
    and person_in_tenant_scope(reopened_by, tenant_id)
    and case source_type
          when 'client_shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          when 'expense' then ref_in_tenant('expenses'::regclass, source_id, tenant_id)
          when 'shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          else true
        end
  );

drop policy if exists same_tenant_refs_update on public.invoices;
create policy same_tenant_refs_update on public.invoices
  as restrictive for update to authenticated
  with check (
    ref_in_tenant('care_plans'::regclass, billing_care_plan_id, tenant_id)
    and ref_in_tenant('clients'::regclass, billing_client_id, tenant_id)
    and ref_in_tenant('crm_contacts'::regclass, contact_id, tenant_id)
    and ref_in_tenant('engagement_classifications'::regclass, engagement_classification_id, tenant_id)
    and guardian_id is null
    and ref_in_tenant('sales_orders'::regclass, order_id, tenant_id)
    and ref_in_tenant('partners'::regclass, partner_id, tenant_id)
    and case source_type
          when 'client_shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          when 'expense' then ref_in_tenant('expenses'::regclass, source_id, tenant_id)
          when 'shift' then ref_in_tenant('client_shifts'::regclass, source_id, tenant_id)
          else true
        end
  );

-- ---- 2. the reference map ------------------------------------------------------------------------------------
-- 20261029153000's map less the rows of the dropped tables, plus the two pinned guardian_id rows.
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
    ('public.client_documents', 'file_path', 'storage_path', 'files', null, null, 'files', 'files object of a client document: participant-reports (sign), print-document (client_document) and mportal-document-url (path from mportal_document_access) sign it with the service role. Writers: DocumentsTab (client-docs/{tenant}/{client}/..., '''' for a requested document), record_service_agreement_signed and mportal_coord_file_document (definer, client-docs/{tenant}/{client}/...), participant-reports (service role, {tenant}/participant-reports/{client}/...). Rule files: in the files namespace of the row''s tenant'),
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
    ('public.compliance_business_profiles', 'logo_path', 'storage_path', 'compliance-logos', null, null, null, 'logo compliance-doc-download embeds and compliance-business-profile signs (service role). Written only by compliance-business-profile attach-logo (service role), which requires the caller''s own {email}/ folder; no client write policy, client INSERT / UPDATE revoked (20261029153000)'),
    ('public.compliance_checklists', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/compliance/ComplianceChecklistManager.tsx:59, lib/automations/client-onboard.ts:58'),
    ('public.compliance_doc_entitlements', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_doc_purchases', 'purchased_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.compliance_documents', 'file_path', 'storage_path', 'compliance-docs', null, null, 'platform', 'paid template compliance-doc-download signs or downloads (service role) for an entitled buyer. Platform table, written by platform admins only (policy). Rule platform: never inside a tenant''s {tenant}/ folder of the bucket (bulk-upload-compliance stores tenant files there)'),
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
    ('public.document_compliance', 'file_path', 'storage_path', 'compliance-docs', 'file_bucket', null, 'tenant', 'worker document print-document signs (service role) from file_bucket (compliance-docs or worker-documents). Writers: worker_mobile_add_document (definer, service role only: {tenant}/{employee}/worker-uploads/...) and bulk-upload-compliance''s {tenant}/... files. Rule tenant: the first folder is the row''s tenant'),
    ('public.document_compliance', 'verified_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.document_folders', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: pages/Documents.tsx:60'),
    ('public.email_campaigns', 'created_by', 'person', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; person: pages/SmsMarketing.tsx:59 omits created_by (NULL)'),
    ('public.email_campaigns', 'scheduled_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.email_campaigns', 'sent_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.email_send_log', 'provider_message_id', 'external', null, null, null, null, 'SES MessageId: ses-sns-events -> record_email_feedback routes a bounce or complaint to this row''s tenant (and its sending reputation); written by process-email-queue (service role)'),
    ('public.emar_records', 'administered_by', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.employee_qualifications', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: no client insert writer'),
    ('public.employee_qualifications', 'document_url', 'storage_path', 'qualification-documents', null, null, 'qualification', 'qualification-signed-url and worker-mobile-qualification-signed-url sign it, worker-mobile-qualification-upload removes it (service role). Writers: set_qualification_document_url (definer, QualificationDialog) and worker_mobile_set_qualification_document_url (worker-mobile-qualification-upload, service role), both {tenant}/{employee}/{qualification}/... Rule qualification: {row tenant}/{row employee}/...'),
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
    ('public.family_portal_users', 'guardian_id', 'pinned', null, null, null, 'trigger', 'childcare guardian link, unused since the childcare segment was removed (20261212110311): always null, no writer; the restrictive same_tenant_refs policies keep it null'),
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
    ('public.form_submissions', 'payload', 'storage_path', 'intake-uploads', null, 'claim_file', null, 'payload->>''claim_file'': the claim document check-claim downloads (service role). Set only by submit-form (service role: claims/{submission}/{uuid}.{ext}; it drops a client-sent claim_file / plan_file); no client write policy, client INSERT / UPDATE revoked (20261029153000)'),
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
    ('public.invoices', 'guardian_id', 'pinned', null, null, null, 'trigger', 'childcare guardian link, unused since the childcare segment was removed (20261212110311): always null, no writer; the restrictive same_tenant_refs policies keep it null'),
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
    ('public.pm_invoice_intake', 'file_path', 'storage_path', 'pm-invoices', 'file_bucket', null, 'pm_entity', 'invoice extract-provider-invoice downloads (service role) once the caller is an admin of entity_id. Writers: create_pm_invoice_intake / attach_pm_intake_file (definer RPCs PmInvoiceIntakePanel calls: {entity}/{intake}/{file}) and pm-invoice-email-inbound (service role); no client privilege. Rule pm_entity: the first folder is the row''s entity (the trigger also judges a definer RPC a client calls)'),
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
    ('public.upload_scans', 'path', 'storage_path', null, 'bucket', null, null, 'object scan-upload downloads (internal, service role) and tg_remove_infected_public_object deletes. Writers: submit-form (service role), tg_storage_object_quarantine (the stored object''s own name), create_pm_invoice_intake / attach_pm_intake_file (definer: the path pm_invoice_intake.file_path holds, checked first), release_quarantined_upload (status only); no client write policy, client INSERT / UPDATE revoked (20261029153000)'),
    ('public.upload_scans', 'submission_id', 'tenant', 'public.form_submissions', null, null, 'static', 'names a row of public.form_submissions (column name, the writers and the definer readers)'),
    ('public.user_presence', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (profiles.id): set from the signed-in user or a chosen team member'),
    ('public.user_roles', 'user_id', 'person', 'public.profiles', null, null, 'trigger', 'a login (FK)'),
    ('public.usign_audit_events', 'envelope_id', 'tenant', 'public.usign_envelopes', null, null, 'static', 'names a row of public.usign_envelopes (column name, the writers and the definer readers)'),
    ('public.usign_audit_events', 'recipient_id', 'tenant', 'public.usign_recipients', null, null, 'static', 'names a row of public.usign_recipients (column name, the writers and the definer readers)'),
    ('public.usign_envelopes', 'business_entity_id', 'tenant', 'public.business_entities', null, null, 'trigger', 'names a row of public.business_entities (column name, the writers and the definer readers)'),
    ('public.usign_envelopes', 'certificate_path', 'storage_path', 'files', null, null, 'server', 'completion certificate usign/verify signs (service role); produced only by usign/seal ({tenant}/usign/{envelope}/certificate.pdf). Rule server: no client sets or changes it'),
    ('public.usign_envelopes', 'created_by', 'actor', 'public.profiles', null, null, 'trigger', 'the login that wrote the row; actor: every client insert sets it to the signed-in user: components/esign/EsignPrepare.tsx:56'),
    ('public.usign_envelopes', 'sealed_document_path', 'storage_path', 'files', null, null, 'server', 'sealed PDF usign/verify downloads and signs (service role); produced only by usign/seal ({tenant}/usign/{envelope}/sealed.pdf), with document_hash, seal_signature, seal_key_fingerprint and sealed_at (the same trigger keeps those server-only). Rule server: no client sets or changes it'),
    ('public.usign_envelopes', 'source_document_path', 'storage_path', 'files', null, null, 'usign', 'PDF usign/seal downloads and usign-public/session signs (service role). Writers: EsignPrepare (update: {tenant}/usign/{envelope}/source.pdf) and start-agreement-esign (service role: agreements/{entity}-{ts}.pdf). Rule usign: {row tenant}/usign/{row id}/...'),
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

revoke all on function public._tie_reference_map() from public, anon, authenticated;

-- ---- 3. self-check --------------------------------------------------------------------------------------------
do $$
declare v_txt text;
begin
  select string_agg(m.tbl || '.' || m.col, ', ') into v_txt
    from public._tie_reference_map() m where m.tbl ~ 'childcare_|tenant_ccss_credentials';
  if v_txt is not null then
    raise exception 'childcare follow-up: the reference map still names %', v_txt;
  end if;
  select string_agg(tablename || ' ' || cmd || ' ' || rule || ': ' || coalesce(detail, ''), '; ') into v_txt
    from public.client_write_tie_gaps() where detail like '%guardian_id%';
  if v_txt is not null then
    raise exception 'childcare follow-up: the write-tie gate still lists %', v_txt;
  end if;
end $$;
