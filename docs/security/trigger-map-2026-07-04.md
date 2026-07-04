# ProtectorCare — Trigger Relationship Map

**Generated:** 2026-07-04 (report-only audit; no source files modified)

**Scope:** Postgres triggers & CASCADE FKs, app event bus / automations, workflow engine, webhooks, edge functions, pg_cron, and direct cross-module call chains.

---

## BLOCKERS & FLAGS (read first)

| Severity | Issue | Evidence | Impact |
|----------|-------|----------|--------|
| **BLOCKER** | **Automation registry event names do not match what `migrateMutation` / `emitEvent` actually emit.** Registry listens for semantic names (`shift_completed`, `client_created`, `incident_logged`, `deal_won`, …) but the mutation pipeline emits `{module}.{action}` (e.g. `client_management.updated`, `client_management.created`). | `src/lib/module-action.ts:46-50` emits `` `${module}.${action}` ``; `src/lib/automation-registrations.ts:20,35,96,307` register `client_created`, `shift_completed`, `incident_logged`, `deal_won`; `src/lib/migrate-mutation.ts:151-157` maps tables → modules | **Most registered automations never fire via the event bus.** Care chains (shift→invoice, incident→escalation, client onboard) rely on direct imperative calls instead (see cross-module table). |
| **BLOCKER** | **Incident app-level escalation (`onIncidentLogged`) is not wired from incident creation UI.** `IncidentsTab` uses `insertMutation("incidents")` which emits `client_management.created`, not `incident_logged`. No direct call to `onIncidentLogged`. | `src/components/client-management/IncidentsTab.tsx:87-90`; `src/lib/automation-registrations.ts:96-109`; DB trigger `trg_route_incident_to_regulator` handles regulatory path only | App escalation (system_escalations, follow-up activity, manager notify via `dispatchNotification`) is **dead code** unless something manually emits `incident_logged`. DB regulatory routing still runs. |
| **BLOCKER** | **Duplicate / divergent execution paths for the same business outcome.** Shift completion calls finance automations **directly** inside `ShiftCompletionWizard` while the registry also defines the same chains on `shift_completed`. Deal-won calls `onDealWon` directly **and** registers `deal_won → onDealWon`. | `src/components/compliance/ShiftCompletionWizard.tsx:814-818`; `src/pages/CRM.tsx:182-190`; `src/lib/automation-registrations.ts:33-75,306-319` | If event naming is ever fixed without removing direct calls, **double invoices / double sales orders** become likely. Idempotency keys partially mitigate invoices (`idx_invoices_source_dedup`) but not all chains. |
| **FLAG** | **`emitEvent` and `triggerWorkflow` swallow failures** (console.error only; no rollback, no user toast, no DLQ). | `src/lib/event-bus.ts:80-82`; `src/lib/workflow-trigger.ts:18-22`; `triggerWorkflow` not awaited in `event-bus.ts:79` | Orphaned state: DB write succeeds, downstream workflow/automation silently skipped. |
| **FLAG** | **DB agent dispatch fails silently when Vault secrets missing.** | `supabase/migrations/20260414115616_ea1fcf27-8ccc-42da-8f30-a654c8a437f5.sql:56-58` `RAISE WARNING` only | `system_events` rows persist but agents never run; no DLQ entry. |
| **FLAG** | **Childcare billing trigger fails open** (sign-out never blocked; errors swallowed). | `supabase/migrations/20260427140439_0a23c21a-63d8-48a2-befa-ead0439c2cbc.sql:27-44,62-73` | CCS claims may never enqueue; only `system_events` diagnostic rows. |
| **FLAG** | **Tenant DELETE CASCADE is unbounded** — `tenants(id) ON DELETE CASCADE` on 100+ child tables deletes entire tenant subgraph in one statement. | Representative: `supabase/migrations/20260308125952_e14d4e49-499f-4b60-b8c7-f7a43429924c.sql:20,38`; pattern repeated across migrations | Single DELETE can lock DB for seconds; no soft-delete guard at FK level. |
| **FLAG** | **Potential event loop (guarded):** `emitEvent` → `system_events` INSERT → `trigger_agent_on_event` → `agent-trigger` → may INSERT `billing_warning` into `system_events` (`_depth: 4`). Depth guards at 3 in DB + app limit re-trigger. | `src/lib/event-bus.ts:42-46`; `supabase/functions/agent-trigger/index.ts:392-398`; `20260414115616…sql:18-23` | Currently safe; misconfigured depth would recurse. |
| **FLAG** | **`execute-workflow` webhook failures are logged and skipped** (`continue`); workflow still logged as `success`. | `supabase/functions/execute-workflow/index.ts:242-245,250-255` | External integrations silently miss events. |
| **FLAG** | **Workflow UI trigger list ≠ runtime triggers.** Editor offers `deal_won`, `order_confirmed`, etc.; many fire only via explicit `triggerWorkflow()` with different names (`order_created`, `shift_completed_notify`). | `src/components/WorkflowVisualEditor.tsx:22-36` vs call sites in finance/CRM/compliance | Tenant-configured workflows may never match production events. |
| **FLAG** | **Audit DB trigger fails open** (user write proceeds if audit INSERT fails). | `supabase/migrations/20260628002100_audit_row_trigger_exception_safe.sql:49-58` | Compliance gap if app also skips `logAuditAction`. |

---

## 1. Database triggers (Postgres)

Side-effect triggers only. **Mechanical `set_updated_at` / `touch_*_updated_at` triggers** exist on ~40 tables (childcare, SSO, subscription_plans, compliance profiles, etc.) — they only stamp `updated_at` and are omitted row-by-row below.

### 1.1 Auth & onboarding

| Source event | Triggered action | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|------------|------------------|
| `auth.users` INSERT (`20260308125952…sql:125-127`) | INSERT `profiles` row via `handle_new_user()` (`112-121`) | DB trigger `on_auth_user_created` | Sync (same txn) | Auth signup rolls back if profile INSERT fails |
| `tenants` INSERT (`20260628001600…sql:154-156`) | `seed_default_rates(tenant_id)` — NDIS/SCHADS rate tables | DB trigger `trg_tenants_seed_default_rates` | Sync | Tenant INSERT rolls back on seed failure |
| `tenants` INSERT or UPDATE OF `plan` (`20260704120000…sql:51-53`) | UPSERT `tenant_modules` enabled set from `plan_default_modules()` | DB trigger `trg_tenant_plan_sync_modules` (`37-47`) | Sync | Runs in same txn as plan write |
| `tenants` UPDATE OF `plan` BEFORE (`20260628050000…sql:76-78`) | Set `max_modules` from `plan_max_modules()` | DB trigger `trg_tenant_plan_set_cap` | Sync | In-place NEW row mutation |

### 1.2 Billing, finance & payments

| Source event | Triggered action | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|------------|------------------|
| `payments` INSERT (`20260308152931…sql:33-36`) | SUM payments; if ≥ invoice total → UPDATE `invoices.status='paid'` | DB trigger `trg_check_invoice_paid` | Sync | Payment INSERT rolls back if invoice UPDATE fails |
| `invoices` INSERT BEFORE (`20260427095258…sql:23-26`) | Enforce `source_type` + `source_id` NOT NULL | DB trigger `invoices_enforce_source_integrity` | Sync | INSERT rejected (EXCEPTION) |
| `budget_ledger` INSERT/UPDATE/DELETE (`20260420145911…sql:79-82`) | Recompute `funding_buckets.spent_amount` / `committed_amount` | DB trigger `trg_recompute_bucket_balance` | Sync | Ledger change rolls back if bucket UPDATE fails |
| `billing_snapshots` UPDATE/DELETE when `locked=true` (`20260414115616…sql:98-101`) | RAISE EXCEPTION — immutability guard | DB trigger `protect_billing_snapshot_immutability` | Sync | Blocks mutation |

### 1.3 Care, compliance & incidents

| Source event | Triggered action | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|------------|------------------|
| `clients` INSERT/UPDATE OF PII cols (`20260628001300…sql:71-75`) | Encrypt `ndis_number` / `aged_care_number` → `_enc` columns | DB trigger `tg_clients_encrypt_pii` | Sync | INSERT/UPDATE fails if vault key missing (by design) |
| `incidents` INSERT/UPDATE OF `severity` BEFORE (`20260405162503…sql:52-55`) | Set `requires_review=true` for high/critical | DB trigger `trg_incident_auto_review` | Sync | N/A (field mutation only) |
| `incidents` INSERT AFTER (`20260430143043…sql:193-195`) | INSERT `regulatory_notifications` + manager `notifications`; optional `system_events` | DB trigger `trg_route_incident_to_regulator` (`72-189`) | Sync | Incident INSERT rolls back on failure; idempotent via `regulatory_notifications` check (`89-91`) |
| `incidents` UPDATE (resolution) (`20260405112835…sql:51-55`) | Validate resolution fields | DB trigger `trg_validate_incident_resolution` | Sync | UPDATE rejected if invalid |
| `client_shifts` INSERT/UPDATE BEFORE (`20260502023241…sql:54-58`) | Regulatory educator qualification check | DB trigger `trg_client_shifts_regulatory_check` | Sync | RAISE EXCEPTION blocks roster |
| `client_shifts` UPDATE BEFORE (`20260420145911…sql:39-41`) | Block pay-field edits when `shift_pay_locked` | DB trigger `trg_lock_shift_pay` | Sync | RAISE EXCEPTION |
| `client_shifts` completion date (`20260505144728…sql:37-39`) | Validate completion date rules | DB trigger `trg_client_shifts_completion_date` | Sync | UPDATE rejected |
| `attendances` INSERT (`20260505144728…sql:70-72`) | Dedupe check | DB trigger `trg_attendances_dedupe` | Sync | INSERT rejected on duplicate |
| `childcare_attendance` INSERT/UPDATE OF `sign_out_at` (`20260427140439…sql:81-84`) | `net.http_post` → edge fn `enqueue-ccs-claims` | DB trigger `trg_attendance_billing` | **Async** (pg_net) | **Fails open** — sign-out succeeds; logs `billing_trigger_*` events on misconfig/error |
| PII tables INSERT/UPDATE/DELETE (`20260628000600…sql:104-106`) | INSERT `audit_logs` via `tg_audit_row()` | DB trigger `audit_row_trigger` on clients, care_plans, invoices, payments, employees | Sync (after row) | **Fails open** since `20260628002100` — user write not rolled back |

### 1.4 Agents, events & platform

| Source event | Triggered action | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|------------|------------------|
| `system_events` INSERT (`20260414115616…sql:66-69`) | `net.http_post` → edge fn `agent-trigger` | DB trigger `on_system_event_agent_trigger` | **Async** (pg_net) | **Silent skip** if vault URL/key missing (WARNING only); original event row committed |
| `tenant_capabilities` INSERT/UPDATE OF `enabled` (`20260628001800…sql:103-105`) | INSERT `rate_update_subscriptions` per care segment | DB trigger `trg_auto_subscribe_rate_sources` | Sync | Capability write rolls back on failure |
| `demo_requests` INSERT (`20260628001100…sql:65-67`) | Rate-limit enforcement | DB trigger `trg_demo_requests_rate_limit` | Sync | INSERT rejected when over limit |
| `family_verification_*` INSERT (`20260427092326…sql:58-61`) | Rate-limit enforcement | DB trigger `trg_family_verification_rate_limit` | Sync | INSERT rejected |
| Childcare tables INSERT/UPDATE (`20260427132731`, `20260427135302`, `20260503062725`) | Capability gate via `enforce_childcare_capability()` | Multiple `*_cap` triggers | Sync | INSERT/UPDATE rejected if capability off |
| `childcare_centres` INSERT (`20260427142347…sql:43-45`) | Seed NQF quality areas | DB trigger `trg_centres_seed_nqf` | Sync | Centre INSERT rolls back |
| `childcare_educator_qualifications` INSERT/UPDATE (`20260427142347…sql:178-180`) | Auto-expire qualifications | DB trigger `trg_qual_auto_expire` | Sync | Row mutation in trigger |
| `childcare_family_ccs_profiles` INSERT/UPDATE OF activity hours (`20260427135302…sql:162-164`) | Set CCS band | DB trigger `trg_ccs_profile_band` | Sync | Row mutation |

### 1.5 Audit & section review

| Source event | Triggered action | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|------------|------------------|
| `audit_section_reviews` INSERT/UPDATE (`20260405114616…sql:150-152`) | Validate review completeness | DB trigger `trg_validate_audit_section_review` | Sync | Rejected if invalid |

---

## 2. Foreign key ON DELETE / ON UPDATE CASCADE

**Pattern:** Nearly every tenant-scoped table references `tenants(id) ON DELETE CASCADE`. Deleting a tenant cascades to clients, employees, invoices, shifts, workflows, agents, childcare entities, etc.

| Source event | Triggered action | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|------------|------------------|
| DELETE `tenants` row | CASCADE DELETE all rows in ~100+ child tables with `tenant_id → tenants ON DELETE CASCADE` | FK CASCADE | Sync (single txn) | **Unbounded cascade** — all-or-nothing; long lock |
| DELETE `clients` row | CASCADE: `care_plans`, `client_contacts`, `client_shifts`, `incidents`, portal links, etc. | FK CASCADE | Sync | Client subtree wiped |
| DELETE `care_plans` row | CASCADE: `care_plan_goals`, ghost-table links | FK CASCADE | Sync | Goals deleted |
| DELETE `invoices` row | CASCADE: `invoice_items`, `invoice_line_items`, payments-linked rows | FK CASCADE | Sync | Invoice lines deleted |
| DELETE `workflows` row | CASCADE: `workflow_actions`, `workflow_logs` | FK CASCADE | Sync | Workflow config deleted |
| DELETE `auth.users` row | CASCADE: `profiles`, `user_roles`; SET NULL on nullable `created_by`/`reviewed_by` cols | FK CASCADE / SET NULL | Sync | `20260629000000_fix_auth_user_deletion_fk_ondelete.sql` documents 13 SET NULL fixes |
| DELETE `client_shifts` row | CASCADE: compliance records, shift pay links; SET NULL on `client_notes.shift_id` | FK CASCADE / SET NULL | Sync | Shift compliance chain removed |

**No `ON UPDATE CASCADE` patterns found** in migrations (UUID PKs are immutable).

---

## 3. Event bus (`src/lib/event-bus.ts`) — central app trigger hub

Every `emitEvent` call fans out to **four** downstream mechanisms:

| Step | Triggered action | File:line | Mechanism | Sync/Async | Failure handling |
|------|------------------|-----------|-----------|------------|------------------|
| 1 | INSERT `system_events` | `event-bus.ts:54-61` | DB write → DB trigger → `agent-trigger` | Async agent path | try/catch swallows; no rollback of caller |
| 2 | `runAutomations(eventName, …)` | `event-bus.ts:66` | Automation registry | Sync await | Per-handler try/catch; errors collected, not propagated |
| 3 | In-memory `onEvent` handlers | `event-bus.ts:69-76` | Callback | Sync await | Per-handler try/catch |
| 4 | `triggerWorkflow(eventName, …)` | `event-bus.ts:79` | Edge fn invoke | **Async** (not awaited) | Errors logged in `workflow-trigger.ts:18-22` |

**Depth guard:** `_depth > 3` stops chain (`event-bus.ts:42-46`). Same limit in `execute-workflow` (`141-146`) and DB agent trigger (`20260414115616…sql:18-23`).

### 3.1 Who calls `emitEvent`

| Source event | Triggered action(s) | File:line | Mechanism | Sync/Async | Failure handling |
|--------------|---------------------|-----------|-----------|------------|------------------|
| Any `migrateMutation` / `insertMutation` / `updateMutation` | Full event-bus fan-out with `{module}.{action}` | `module-action.ts:46-50` via `migrate-mutation.ts:155` | callback chain | Async workflow leg | Caller txn already committed; downstream orphan on failure |
| `communication_sent` | Event bus fan-out | `communication-service.ts:69` | callback | Mixed | Swallowed |
| `communication_received` | Event bus fan-out | `communication-service.ts:113` | callback | Mixed | Swallowed |
| Agent lifecycle events (`agent_created`, `agent_status_changed`, …) | Event bus → agents | `agent-engine.ts:178,185,223,267,311,321,428,620` | callback | Mixed | Swallowed |
| `agent_action:{type}` | Event bus fan-out | `agent-engine.ts:428` | callback | Mixed | Could re-enter agent pipeline via system_events |

### 3.2 Automation registry (`src/lib/automation-registrations.ts`)

Each row: **registry trigger_event** → **handler** → **downstream writes**. Unless noted, handlers are **only reachable if `emitEvent` uses the exact `trigger_event` string** (see BLOCKER above).

| Source event (registered) | Triggered action | Handler file:line | Mechanism | Sync/Async | Failure handling |
|---------------------------|------------------|-------------------|-----------|------------|------------------|
| `client_created` | Checklists + notes | `client-onboard.ts` via `registrations.ts:24-30` | workflow/automation | Sync | try/catch in handler; `logAutomation` fire-and-forget |
| `shift_completed` | NDIS invoice | `clientmgmt-finance.ts:49+` via `registrations.ts:39-52` | cross-module | Sync | Idempotent invoice dedup index |
| `shift_completed` | HCP invoice | `agedcare-finance.ts` via `registrations.ts:61-74` | cross-module | Sync | Same |
| `shift_completed` | Family notify | `shift-family-notify.ts` via `registrations.ts:83-91` | notification | Sync | Silent catch in dispatcher |
| `shift_completed` | Aged care service record | `agedcare-service-record.ts` via `registrations.ts:118-131` | cross-module | Sync | — |
| `shift_completed` | Shift completion email | `communication-service.ts` via `registrations.ts:743-756` | comms | Sync | Skips if no email |
| `incident_logged` | Escalation + notify + activity | `incident-lifecycle.ts:11-64` via `registrations.ts:100-109` | cross-module | Sync | **Unreachable from UI** (see BLOCKER) |
| `applicant_hired` | Employee record | `recruitment-hr.ts` via `registrations.ts:144-153` | cross-module | Sync | — |
| `referral_submitted` | Applicant | `referrals-recruitment.ts` via `registrations.ts:162-165` | cross-module | Sync | — |
| `payroll_generate_requested` | Payroll run | `attendance-payroll.ts:18+` via `registrations.ts:174-182` | cross-module | Sync | — |
| `payroll_approved` | Finance bills | `payroll-finance.ts` via `registrations.ts:191-203` | cross-module | Sync | — |
| `leave_approved` | Attendance rows | `timeoff-attendance.ts` via `registrations.ts:212-215` | cross-module | Sync | — |
| `appraisal_completed` | HR training log | `appraisals-hr.ts` via `registrations.ts:224-227` | cross-module | Sync | — |
| `course_completed` | HR training log | `elearning-hr.ts` via `registrations.ts:236-239` | cross-module | Sync | — |
| `expense_approved` | Vendor bill | `expenses-finance.ts` via `registrations.ts:252-261` | cross-module | Sync | — |
| `timesheet_approved` | Invoices | `timesheets-finance.ts` via `registrations.ts:270-274` | cross-module | Sync | — |
| `subscription_renewal_due` | Invoices | `subscriptions-finance.ts` via `registrations.ts:283-286` | cross-module | Sync | — |
| `fleet_cost_recorded` | Finance expense | `fleet-finance.ts` via `registrations.ts:295-298` | cross-module | Sync | — |
| `deal_won` | Sales order | `cross-module-automation.ts:10-78` via `registrations.ts:311-318` | cross-module | Sync | **Duplicate path** with CRM direct call |
| `sales_order_confirmed` | Stock + invoice | `sales-inventory.ts` via `registrations.ts:328-335` | cross-module | Sync | — |
| `sales_order_stock_shortfall` | Purchase order | `sales-purchase.ts` via `registrations.ts:344-351` | cross-module | Sync | — |
| `ecommerce_order_placed` | Sales order + CRM | `ecommerce-sales.ts` via `registrations.ts:360-363` | cross-module | Sync | — |
| `subscription_churn_detected` | CRM deal | `subscriptions-crm.ts` via `registrations.ts:372-375` | cross-module | Sync | — |
| `purchase_order_received` | Inventory | `purchase-inventory.ts` via `registrations.ts:388-395` | cross-module | Sync | — |
| `manufacturing_order_completed` | Inventory | `manufacturing-inventory.ts` via `registrations.ts:404-410` | cross-module | Sync | — |
| `manufacturing_material_shortage` | PO | `manufacturing-purchase.ts` via `registrations.ts:419-427` | cross-module | Sync | — |
| `engineering_change_approved` | BOM update | `plm-manufacturing.ts` via `registrations.ts:436-439` | cross-module | Sync | — |
| `quality_check_failed` | Project task | `quality-manufacturing.ts` via `registrations.ts:448-451` | cross-module | Sync | — |
| `pos_sale_recorded` | Stock deduct | `pos-inventory.ts` via `registrations.ts:464-467` | cross-module | Sync | — |
| `pos_session_closed` | Revenue invoice | `pos-finance.ts` via `registrations.ts:476-479` | cross-module | Sync | — |
| `rental_dispatched` / `rental_returned` | Inventory / invoice | `rental-*.ts` via `registrations.ts:488-503` | cross-module | Sync | — |
| `field_task_completed` | Invoice | `fieldservice-finance.ts` via `registrations.ts:516-519` | cross-module | Sync | — |
| `ticket_escalated` | Project task | `helpdesk-projects.ts` via `registrations.ts:528-537` | cross-module | Sync | — |
| `project_completed` | Final invoice | `projects-finance.ts` via `registrations.ts:546-549` | cross-module | Sync | — |
| `repair_completed` | Invoice | `repairs-finance.ts` via `registrations.ts:558-566` | cross-module | Sync | — |
| `maintenance_completed` / `maintenance_needs_parts` | Inventory / PO | `maintenance-*.ts` via `registrations.ts:578-598` | cross-module | Sync | — |
| `fleet_maintenance_due` | Maintenance request | `fleet-maintenance.ts` via `registrations.ts:607-610` | cross-module | Sync | — |
| `sensor_threshold_breach` | Maintenance request | `iot-maintenance.ts` via `registrations.ts:619-622` | cross-module | Sync | — |
| Marketing events (`booking_created`, `event_registration`, `chat_session_ended`, `survey_response_received`, `campaign_engagement`, `sms_reply_received`, `social_lead_captured`) | CRM activities/deals | respective `*-crm.ts` via `registrations.ts:629-714` | cross-module | Sync | — |
| `approval_decision` | Module dispatch | `approvals-dispatch.ts` via `registrations.ts:727-730` | workflow | Sync | Also called directly from Approvals page |
| `invoice_created` / `client_created` / `incident_escalated` | Email comms | `communication-service.ts` via `registrations.ts:759-824` | comms | Sync | Skips if no recipient email |

**Idempotency:** In-memory 60s dedupe per `{automation.key}:{entityId}` (`automation-registry.ts:74-83`) — **per browser session only**, not durable.

---

## 4. Workflow engine

**Entry:** `triggerWorkflow()` → edge fn `execute-workflow` (`src/lib/workflow-trigger.ts:10-17`).

**Matching:** Active `workflows` where `trigger_type` equals passed string (`execute-workflow/index.ts:163-168`).

| Source event (trigger_type) | Triggered action | File:line | Mechanism | Sync/Async | Failure handling |
|-----------------------------|------------------|-----------|-----------|------------|------------------|
| Any matched trigger | INSERT `notifications` | `execute-workflow/index.ts:183-195` | workflow | Sync | Per-workflow try/catch; logs error row |
| Any matched trigger | INSERT `tasks` | `execute-workflow/index.ts:198-208` | workflow | Sync | Same |
| Any matched trigger | HTTP POST external URL | `execute-workflow/index.ts:211-246` | webhook | Async fetch | **Silent continue** on failure; SSRF guard blocks unsafe URLs |
| Any matched trigger | INSERT `workflow_logs` success/error | `execute-workflow/index.ts:250-266` | workflow | Sync | — |

### 4.1 Production `triggerWorkflow` call sites (explicit)

| Source event | trigger_type | Triggered action | File:line |
|--------------|--------------|------------------|-----------|
| Shift SLA breach | `sla_breach` | Tenant workflows | `ShiftCompletionWizard.tsx:866` |
| Shift completed (notify) | `shift_completed_notify` | Tenant workflows | `ShiftCompletionWizard.tsx:929` |
| Care plan saved | `care_plan_created`, `care_plan_pending_review`, `shift_roster_created` | Tenant workflows | `CarePlanUpload.tsx:508-528` |
| Invoice created (many paths) | `invoice_created` | Tenant workflows | `clientmgmt-finance.ts:200`, `agedcare-finance.ts:155`, `CreateInvoiceDialog.tsx:394`, `ShiftInvoiceGenerator.tsx:220`, `timesheets-finance.ts:96`, `subscriptions-finance.ts:89`, `payroll-finance.ts:146`, etc. |
| Payroll approved | `payroll_approved` | Tenant workflows | `payroll-engine.ts:338` |
| Payroll run created | `payroll_run_created` | Tenant workflows | `attendance-payroll.ts:152` |
| Budget warning | `budget_warning` | Tenant workflows | `agedcare-service-record.ts:125` |
| Service record | `service_record_created` | Tenant workflows | `agedcare-service-record.ts:168` |
| Employee added | `employee_added` | Tenant workflows | `recruitment-hr.ts:110`, `HR.tsx:79` |
| Deal → order | `order_created` | Tenant workflows | `cross-module-automation.ts:62`, `Sales.tsx:93` |
| Task/project lifecycle | `task_created`, `task_completed` | Tenant workflows | `Projects.tsx:118,130` |
| Approval decision | `approval_{approved\|rejected}` | Tenant workflows | `approvals-dispatch.ts:12` |
| 30+ automation modules | various (`deal_created`, `stock_moved`, `purchase_order_created`, …) | Tenant workflows | `src/lib/automations/*.ts` (grep `triggerWorkflow`) |

**Note:** `emitEvent` also calls `triggerWorkflow(eventName, …)` (`event-bus.ts:79`), so `{module}.{action}` events can drive workflows if tenants configure matching trigger names.

---

## 5. Webhooks & edge-function chains

### 5.1 Stripe `payments-webhook`

| Source event | Triggered action | File:line | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|-----------|------------|------------------|
| `checkout.session.completed` (payment) | UPSERT `compliance_doc_entitlements` | `payments-webhook/index.ts:116-126` | webhook | Sync | 500 response rolls back nothing (webhook retried by Stripe) |
| Same | Invoke `send-transactional-email` (receipt) | `payments-webhook/index.ts:129-145` | webhook→edge | Async invoke | **Best-effort** — catch logs warning |
| `checkout.session.completed` (subscription) | Sync `subscriptions` + UPDATE `tenants.plan` | `payments-webhook/index.ts:165-173`, `67-72` | webhook | Sync | Plan change → DB trigger `trg_tenant_plan_sync_modules` |
| `customer.subscription.*` | Sync subscription + tenant plan | `payments-webhook/index.ts:177-184` | webhook | Sync | — |

### 5.2 Auth email hook

| Source event | Triggered action | File:line | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|-----------|------------|------------------|
| Supabase Auth email action webhook | INSERT `email_send_log` pending | `auth-email-hook/index.ts:249-254` | webhook | Sync | — |
| Same | RPC `enqueue_email('auth_emails', payload)` | `auth-email-hook/index.ts:256-271` | webhook→queue | Sync | 500 if enqueue fails; log failed row |
| Queue drain (pg_cron) | `process-email-queue` sends mail | `20260703000200…sql:23-43` | cron→webhook | Async | Empty bearer if vault missing → rejected |

### 5.3 Agent pipeline

| Source event | Triggered action | File:line | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|-----------|------------|------------------|
| `system_events` INSERT | pg_net POST `agent-trigger` | `20260414115616…sql:39-53` | DB→webhook | Async | Silent if no vault config |
| `agent-trigger` invocation | POST `agent-engine` | `agent-trigger/index.ts:255-267` | webhook chain | Async | DLQ insert on failure (`50-63`, `274`) |
| Agent decisions | INSERT `agent_actions` / `agent_approvals` / `agent_plans` / `agent_memory` | `agent-trigger/index.ts:300-361` | webhook | Sync | Billing via `increment_usage` |
| Agent failure | INSERT `dead_letter_events` | `agent-trigger/index.ts:274,405` | webhook | Sync | Retried by `dlq-processor` |
| Billing ≥80% | INSERT `system_events` `billing_warning` | `agent-trigger/index.ts:392-398` | webhook | Sync | `_depth: 4` prevents re-trigger |

### 5.4 Other edge-function trigger chains

| Source event | Triggered action | File:line | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|-----------|------------|------------------|
| Child sign-out (DB trigger) | `enqueue-ccs-claims` | `20260427140439…sql:49-61` | DB→webhook | Async | Fails open |
| `dispatchNotification` email channel | `send-transactional-email` | `notification-dispatcher.ts:86-97` | callback→edge | Async | `Promise.allSettled` |
| `dispatchNotification` SMS channel | `send-sms` | `notification-dispatcher.ts:103-109` | callback→edge | Async | Same |
| `sendCommunication` | `send-transactional-email` + `emitEvent` | `communication-service.ts:49,69` | callback chain | Mixed | — |
| `check-rate-updates` cron | INSERT notifications / `system_events` `rate_update_available` | `check-rate-updates/index.ts` (probes + notify) | cron | Async | Per-source outcome logged |
| `dlq-processor` cron/manual | Re-POST `agent-trigger` for DLQ items | `dlq-processor/index.ts:85-94` | cron→webhook | Async | Exponential backoff; max 5 retries |
| `atomic-onboard` | INSERT tenant, profile, modules, capabilities | `atomic-onboard/index.ts:52+` | edge fn | Sync txn | Tenant INSERT triggers seed rates + plan sync modules |

---

## 6. pg_cron scheduled triggers

| Source event | Triggered action | Migration / schedule | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|----------------------|-----------|------------|------------------|
| Every 2 min | POST `process-email-queue` | `20260703000200…sql:23-43` `*/2 * * * *` | cron→webhook | Async | Silent if vault key empty |
| Daily 19:00 UTC | POST `check-rate-updates` | `20260628001900…sql:35-48` | cron→webhook | Async | X-Cron-Secret auth |
| Daily 19:00 UTC | POST `childcare-compliance-daily-checks` | `20260503050536…sql:28-41` | cron→webhook | Async | Warns if vault missing |
| Hourly | POST `auto-reorder` | `20260503050536…sql:50-63` `0 * * * *` | cron→webhook | Async | — |
| (Documented, manual setup) | POST `proda-refresh-key` every 6h | `20260427125125…sql:210` comment | cron→webhook | Async | Operator responsibility |

---

## 7. Direct cross-module calls (bypass event bus)

These **imperatively** chain modules without relying on `emitEvent` semantic names.

| Source event | Triggered action | File:line | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|-----------|------------|------------------|
| Shift completion wizard | `createAgedCareServiceRecord` + `onAgedCareShiftCompleted` OR `onClientShiftCompleted` | `ShiftCompletionWizard.tsx:814-818` | direct await | Sync | catch → `escalateFailure`; compliance record **not** rolled back |
| Shift completion onSuccess | `insertMutation(notifications)` SLA breach | `ShiftCompletionWizard.tsx:858-865` | callback | Async `.then` | console.warn on fail |
| Shift completion onSuccess | `triggerWorkflow('sla_breach')` | `ShiftCompletionWizard.tsx:866` | workflow | Async | — |
| Shift completion onSuccess | `insertMutation('shift_pay')` SCHADS pay | `ShiftCompletionWizard.tsx:897+` | callback chain | Async `.then` | console.warn |
| CRM deal → Won stage | `onDealWon` → sales order INSERT | `CRM.tsx:182-190` → `cross-module-automation.ts:36-49` | direct call | Sync | console.error; early return |
| Approvals status change | `onApprovalDecision` → `triggerWorkflow` | `Approvals.tsx:52-59` → `approvals-dispatch.ts:12` | direct call | Sync | — |
| Payroll approve | `triggerWorkflow('payroll_approved')` + finance side effects | `payroll-engine.ts:338+` | direct + workflow | Mixed | — |
| Care plan upload | AI extract → notifications → NDIS bookings → workflows | `CarePlanUpload.tsx:269,471,492,508-528` | await chain | Sync | Partial failure leaves orphan rows |
| Worker check-in geofence violation | `logGeofenceViolation` → audit | `WorkerPortal.tsx:848` → `geofence-engine.ts:66+` | direct | Sync | — |
| Offline sync queue flush | Sequential `migrateMutation` per queued write | offline sync processor (via `ShiftCompletionWizard.tsx:777-778` `processSyncQueue`) | callback chain | Sync | Each write emits `{module}.{action}` |

---

## 8. Realtime & UI listeners

| Source event | Triggered action | File:line | Mechanism | Sync/Async | Failure handling |
|--------------|------------------|-----------|-----------|------------|------------------|
| `system_events` INSERT (Realtime) | UI callback | `event-bus.ts:92-106` `subscribeToEvents` | Realtime listener | Async push | Client-side only |
| `notifications` INSERT (Realtime) | NotificationCenter refresh | `NotificationCenter.tsx:59-82` | Realtime listener | Async push | — |

---

## 9. Circular & cascade analysis

```mermaid
flowchart TD
  A[migrateMutation / emitEvent] --> B[INSERT system_events]
  B --> C[DB trigger_agent_on_event]
  C --> D[agent-trigger edge fn]
  D --> E[agent-engine]
  D --> F[agent_actions INSERT]
  D --> G[billing_warning system_event]
  G -.->_depth=4 blocked .-> C
  A --> H[runAutomations]
  H --> I[insertMutation downstream]
  I --> A
  A --> J[triggerWorkflow - not awaited]
  J --> K[execute-workflow]
  K --> L[notifications/tasks/webhook]
```

| Chain | Circular? | Guard | Orphan risk |
|-------|-----------|-------|-------------|
| emitEvent → automation → insertMutation → emitEvent | Possible | `_depth > 3` | Medium — partial writes committed |
| system_events → agent-trigger → system_events | Possible | `_depth: MAX+1` on billing_warning | Low |
| payment INSERT → invoice UPDATE → audit INSERT | No | — | Audit fail-open |
| tenant plan UPDATE → tenant_modules UPSERT | No | — | Additive only (no disable on downgrade) |
| shift complete → invoice + shift_pay + workflows | No | Invoice dedup index | **High** if direct + event paths both active |

---

## 10. Summary statistics

| Category | Count (approx.) |
|----------|-----------------|
| Side-effect DB triggers | 35+ |
| Mechanical `updated_at` triggers | 40+ |
| Tables with `ON DELETE CASCADE` to tenants | 100+ |
| Automation registry entries | 47 |
| Explicit `triggerWorkflow` call sites | 50+ |
| pg_cron jobs (in migrations) | 4 active + 1 documented |
| Edge functions acting as webhook targets | 10+ |

---

## 11. Recommended follow-ups (informational — not implemented)

1. **Unify event naming:** Either map `{module}.{action}` → semantic aliases in `runAutomations`, or emit semantic names from `executeModuleAction`.
2. **Pick one path** for care-critical chains (shift→invoice, incident→escalation): event bus **or** direct calls, not both.
3. **Wire `incident_logged`** from `IncidentsTab` or rely solely on DB `trg_route_incident_to_regulator` and delete dead app escalation.
4. **Await or queue `triggerWorkflow`** with durable retry (DLQ pattern used for agents).
5. **Alert on silent DB agent dispatch** when vault secrets missing.

---

*End of report.*
