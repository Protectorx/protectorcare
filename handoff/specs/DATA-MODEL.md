# Data Model — Entities, Relationships, Invariants

**Companion to `HANDOFF.md` §2–3.** Naming follows the existing codebase convention (`ndis_*` for NDIA-shaped data, plain names for platform domain). Every table carries `tenant_id` unless marked **global**; RLS on `tenant_id` is the isolation primitive (see NFR-SPEC §1). Money in cents (integer), times in UTC + `timezone` on tenant, dates as service-date in tenant TZ.

## 1. ERD (core domains)

```mermaid
erDiagram
    TENANT ||--o{ USER_ACCOUNT : has
    TENANT ||--o{ PARTICIPANT : serves
    TENANT ||--o{ WORKER : employs
    PARTICIPANT ||--o{ NDIS_PLAN : holds
    NDIS_PLAN ||--o{ FUNDING_LINE : contains
    FUNDING_LINE ||--o{ FUNDING_PERIOD : releases
    PARTICIPANT ||--o{ CARE_TEAM_MEMBER : "treating practitioners"
    WORKER ||--|| SCREENING_RECORD : "current clearance"
    WORKER ||--o{ WORKER_CREDENTIAL : holds
    HOUSE ||--o{ RESIDENCY : rooms
    PARTICIPANT ||--o{ RESIDENCY : lives
    HOUSE ||--o{ ROC_VERSION : "roster of care"
    ROC_VERSION ||--o{ ROC_BLOCK : "hour blocks + shares"
    HOUSE ||--o{ SHIFT : "SIL shift belongs to house"
    PARTICIPANT ||--o{ SHIFT : "1:1 shift belongs to participant"
    WORKER ||--o{ SHIFT : assigned
    SHIFT ||--o| TIMESHEET : produces
    TIMESHEET ||--o{ PAY_ITEM : prices
    PAY_RUN ||--o{ PAY_ITEM : collects
    TIMESHEET ||--o{ CLAIM_LINE : generates
    CLAIM_BATCH ||--o{ CLAIM_LINE : exports
    CLAIM_LINE ||--o| REMITTANCE_LINE : "matched by"
    SHIFT ||--o{ SLEEPOVER_PERIOD : "device-logged active time"
    PARTICIPANT ||--o{ APPOINTMENT : books
    APPOINTMENT ||--o| SHIFT : "escort shift (linked)"
    APPOINTMENT }o--|| CLINIC : at
    CLINIC ||--o| ADAPTER_CONNECTION : "Tier A PMS link"
    INCIDENT ||--o{ INCIDENT_NOTIFICATION : "s20 clock"
    PARTICIPANT ||--o{ INCIDENT : involves
    EXCEPTION_ITEM }o--|| RULE_VERSION : "raised by"
    TENANT ||--o{ API_CLIENT : registers
    API_CLIENT ||--o{ WEBHOOK_ENDPOINT : notifies
    TENANT ||--o{ ADM_REGISTER_ENTRY : discloses
```

## 2. Tables (key fields only — a coder adds housekeeping: id/uuid PK, created_at, updated_at, created_by)

### Tenancy & people
- **tenant** — name, abn, registration_groups[], timezone, settings jsonb (cancellation_policy_hours, timesheet_tolerance_min, geofence_radius_m, price_control_mode). **Global reference data is never per-tenant** (see rates note below).
- **user_account** — tenant_id, auth_uid, role (see RBAC-MATRIX), status. External roles (coordinator, plan manager, auditor) get **scoped grants**, not tenant membership: `external_grant(user_id, tenant_id, participant_ids[], role, expires_at)`.
- **participant** — ndis_number, name, dob, plan_management_type (agency|plan|self), contacts, consents jsonb, risk_flags. `care_team_member` — participant_id, discipline (gp|physio|psych|…), practitioner_name, clinic_id, is_treating.
- **worker** — classification (schads level/pay-point), employment_type (perm_ft|perm_pt|casual), sub_stream (disability|aged_care|home_care), availability jsonb, home_geo. `screening_record` — worker_id, check_number, application_number, outcome, state (cleared|in_process_s14|interim_bar|suspended|excluded|expired), expiry_date, verified_at, source (NDISWSD). **7-yr retention post-employment; s18(3) fields mandatory.**
- **worker_credential** — type, doc ref, expiry, verification_state (auto_verified|human_verify|failed).

### Plans & funding
- **ndis_plan** — participant_id, start/end, pace_flag. **funding_line** — plan_id, support_category, item_scope, total_cents, management_type. **funding_period** — funding_line_id, opens_on, closes_on, allocated_cents, spent_cents (derived, cached). *Invariant:* a claim line cannot draw on an unopened period; spanning claims split (funding_period_gap exception otherwise).

### Rostering & SIL
- **house** — address, capacity, sda_link, access_notes, emergency_plan_ref. **residency** — house_id, participant_id, room, move_in/out, tenancy_ref (held separately from service agreement).
- **roc_version** — house_id, version_no, effective_from/to, ndia_submitted flag, status (draft|active|superseded). **roc_block** — roc_version_id, dow, start/end, ratio, worker_count, shares jsonb ({participant_id: fraction}) — supports asymmetric shares. *Invariant:* **the roc_version effective on the service date governs claiming**; versions are immutable once active.
- **shift** — owner (house_id XOR participant_id), worker_id, planned_start/end, type (active_day|evening|sleepover|active_night|escort|community), state (offered|accepted|in_progress|completed|cancelled_by_clinic|cancelled_by_participant|cancelled_by_provider), appointment_id?, travel_lead_min, geofence checkins jsonb, cancellation jsonb (notice_hours, payable, pay_item_id, superseded_by_shift_id). *Invariant:* assignment requires screening state = cleared (or s14 exception with supervision flag) — **enforced in DB constraint/trigger, not just UI**.
- **sleepover_period** — shift_id, start_ts, end_ts, source (device). Append-only.
- **handover** — house_id, from_shift_id, to_shift_id, content jsonb, acknowledged_at. *Invariant:* incoming SIL shift record opens only after acknowledgment.

### Time → money (the flow-through spine)
- **timesheet** — shift_id, actual_start/end, breaks jsonb, state (auto_approved|pending_exception|approved|trimmed), stp_rule_version, notes. 
- **pay_item** — timesheet_id?, worker_id, kind (ordinary|penalty|overtime|sleepover_allowance|broken_shift|cancelled_shift|min_engagement_topup), rate_window, hours, rate_cents, source_cell (published|computed), schads_refs jsonb (classification, multipliers, clause). *The SCHADS interpretation travels here — payroll never re-derives.*
- **pay_run** — period, state, totals; export artifacts (EH/KeyPay/STP-SSP payloads) stored as generated documents.
- **claim_line** — timesheet_id/roc apportionment ref, participant_id, item_number, hhmm, unit_price_cents, claim_type (''|CANC|TRAN|NF2F|THLT|REPW|IRSS), cancellation_reason?, state (staged|exported|paid|rejected|written_off), rejection_code?, funding_period_id. *Invariant:* SIL lines use the **0138 series**; generated only from coverage reconciled against RoC.
- **claim_batch** — BPR export: filename (≤20 chars), 16-column spec ref, row_count (≤5000), submitted_at. **remittance_line** — remit ref, amount, matched claim_line_id?, variance_state.

### Clinical bookings & escorts
- **clinic** — name, address, disciplines[], booking_tier (A|B|C), adapter_connection_id?, booking_url. **appointment** — participant_id, clinic_id, practitioner, discipline, start/end, tier, state (draft|handed_off|confirmed|cancelled_by_clinic|completed|expired), funding_line_id? (nullable → `unfunded` flag), consent_record_id, invoice_routing (pm|participant|ndia|medicare), external_ref (PMS booking id), idempotency_key. Escort link: `shift.appointment_id`. Lifecycle coupling per INTEGRATION-ARCHITECTURE §3.1.

### Compliance
- **incident** — participant_id?, category (1–6), occurred_at, aware_at (**clock anchor**), s20 fields jsonb (7 required), state, final_report_due. **incident_notification** — incident_id, kind (24h|5bd|final), due_at, submitted_at, submission_ref. Append-only with version history; 7-yr retention.
- **restrictive_practice_use** — participant_id, bsp_ref, authorised flag, used_at, details; monthly report generation. **document** — owner refs, type, storage_ref, retention_class, destroy_after.

### Ops inbox & policy
- **exception_item** — the typed record from OPS-INBOX-SPEC §1 (type, severity, cause, rule_version_id, entity refs jsonb, impact jsonb, deadline, group_key, actions jsonb, state, resolved_by/at, resolution). **rule_version** — rule_id, version, params jsonb, effective_from. Every auto-approval and every exception stamps its rule_version.

### Integration plane
- **api_client** — tenant_id, name, hashed_secret, scopes[], sandbox flag, revoked_at. **webhook_endpoint** — url, secret_hash, events[], circuit_state, last_delivery. **webhook_delivery** — event_id, attempt, status, next_retry (backoff to 24h). **adapter_connection** — vendor (cliniko|splose|halaxy|xero|eh|…), port, credentials_ref (encrypted, per-tenant), health, circuit_state. **idempotency_key** — key, request_hash, response_ref, expires (per-client uniqueness).
- **adm_register_entry** — tenant_id, feature, personal_info_kinds[], decision_kind, active; privacy-policy paragraph generated from these.

### Global reference (no tenant_id — the prod P1 fix)
- **schads_rates** — one national copy, dimensions: classification × employment_category × sub_stream × rate_window, effective_from/to (**select by date, never an is_active flag**), source_cell_published_cents. **ndis_price_list** — item_number, name, unit, price limits by geo, per-item flags (nf2f, travel, cancellation, reports, irss), catalogue_version, effective range. Loaded from the catalogue XLSX; `engine/rates.js` values must equal a query of these tables in CI.

## 3. Cross-cutting invariants (enforce in the database)

1. `tenant_id` NOT NULL + RLS on every tenant table; **no SECURITY DEFINER bypass paths**.
2. Immutable/append-only via triggers: roc_version (once active), incident + notifications, sleepover_period, claim_batch, pay_item after pay_run lock, audit_log.
3. Cancellation chain integrity: `shift.cancellation.pay_item_id` and `superseded_by_shift_id` maintained atomically with state transitions.
4. Screening hard block: trigger rejects shift assignment where screening not in (cleared, in_process_s14).
5. Claim line item/period validation against `ndis_price_list` + funding_period at insert (warn-not-reject mode configurable for price, hard for period/item existence).
6. Retention: `retention_class` drives scheduled legal-hold-aware destruction, never manual deletes (see NFR-SPEC §3).
