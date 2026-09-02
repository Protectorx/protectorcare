# Gap report 2/4 — screening, incident clocks, cancellations, ops queue, ADM register

Produced 2 Sep 2026 by read-only codebase sweep (448 migrations, 88 edge functions) against the
handoff requirements (HANDOFF.md hard rules 1–2, 4–8; README-ADDENDUM §2–5; OPS-INBOX-SPEC).

## 1. Worker screening enforcement — PARTIAL (2 of 4 paths gated; highest-volume path unguarded)

Screening is a generic expiring document (`document_compliance`, `blocks_shifts` flag,
free-text `status` with no CHECK), not a screening state machine.

- **Shift offers / job board: EXISTS, strongest control.** DB-enforced HARD GATE 4 in
  `respond_shift_offer`, correctly checked against shift date. BUT duplicated verbatim in three
  migrations (20260724040000:124, 20260807104000:178, 20260809120000:200) — drift risk.
- **Auto-assign: PARTIAL, structurally wrong.** `worker-allocation-engine.ts:268-298` gates AFTER
  candidate selection (top-ranked non-compliant worker ⇒ shift left unassigned, no fallthrough),
  and the compliance query at :273-276 **lacks `.eq("tenant_id", tenantId)`** (bug).
- **Manual rostering: ABSENT.** Zero compliance checks in RosteringTab.tsx / AssignWorkerDialog.tsx;
  no DB trigger backstop on client_shifts assignment.
- **Matching engine: ABSENT as filter.** `rankCandidates` doesn't consider compliance; sick-leave
  rebidding (`triggerSickLeaveReplacement`) and roster-gap cron suggest expired-screening workers.
- **Screening states/registry: ABSENT.** No cleared/interim-bar/suspended/excluded states; no
  NDISWSD registry verification (verified_by/at are manual sign-off). A mid-term suspension goes
  unnoticed until recorded expiry passes.
- Pre-shift dialog is 5 self-attested checkboxes, never queries document_compliance.

## 2. Incident clocks — PARTIAL (deadline engine good; awareness/final-report/RP/BSP absent)

- **EXISTS, well built:** `regulator_rules` (deadlines as data: ndis 24h P1 / 5 BD P2 verified;
  aged_care & childcare rows UNVERIFIED), real business-day math over public_holidays (national
  rows only — state holidays under-count), fail-safe triage (`needs_triage` blocks resolution),
  regression-tested.
- **Awareness clock: ABSENT (most material).** Clock anchors to `reported_at` (record creation);
  no `became_aware_at` column. Shift-completion bridge sets reported_at := completed_at and
  creates 'medium' severity pending human classification — deadline computed from stale or
  classification-time anchor. Not the legal anchor.
- **s20 form: ABSENT.** RegulatoryNotifications.tsx is an external-lodgement tracker ("Mark
  submitted" + free-text ref). No 7-field gating, no partial save.
  **Bug:** its `regulator` union omits 'acqsc' which migration 20260811130000:28 made the value
  for new aged-care rows ⇒ label renders undefined.
- **60-BD final report: ABSENT.** One deadline per incident, no second-stage clock.
- **RP monthly reporting: ABSENT.** restrictive_practice_authorisations exists (free-text
  bsp_reference/frequency); no monthly cycle, no configurable day-of-month.
- **BSP interim-1mo/comprehensive-6mo: ABSENT.** No BSP entity at all.

## 3. Cancellation handling — ABSENT as a domain concept

- `client_shifts.status='cancelled'` set by one icon button. **No cancelled_at / cancelled_by /
  reason / notice_hours** ⇒ notice period not computable retrospectively (structural blocker).
- Only consequence: funding-commit release (well hardened against double-release).
- **Worker cancellation pay: ABSENT** — payroll computed strictly from attendance rows; cancelled
  shift ⇒ no pay, unconditionally.
- **Claimability: data model only.** ndis_claims.claim_type/cancellation_reason + CANC validation
  + papl_catalogue.short_notice_cancellation flag all exist, but NO rules engine: no notice-period
  computation, no 7-clear-days/2-BD test, no auto-derivation — operator hand-types "CANC".
- **Dual per-event evaluation: ABSENT.** Pay and claim concerns never meet.
- **Fill pool: PARTIAL** — shift_bids/shift_alerts + roster-gap suggester exist but keyed to sick
  leave/unfilled, not cancellations; no make-up-shift supersedes-pay-item concept.
- **2h minimum engagement: ABSENT.** No pay floor in schads-engine.
- **Broken shift: EXISTS** ($21.81 corrected; is_broken_shift flag; wired through payroll).
- **Sleepover: allowance EXISTS ($62.87, flat); active-period device logging ABSENT** — disturbed
  sleepover hours cannot be recorded or paid.

## 4. Exception/ops queue — ABSENT (STP: PARTIAL)

- **No typed exception record.** ~7 disconnected purpose-specific tables (compliance_escalations,
  shift_alerts, geofence_violations, timesheet_automation_log, roster_fill_log,
  regulatory_deadline_log) draining into `notifications`. No shared status vocabulary, queue view,
  assignment, SLA, or priority. care_alerts is a function writing notifications, not a table.
- **Timesheet STP: EXISTS** (the one genuine STP path): opt-in per tenant, tolerance default 0.5h,
  roster-compared with overnight handling, hybrid abs-or-2% band, approve+lock+audit, daily cron.
  Deviations: weekly-aggregate hours not ±N min per shift (offsetting variances cancel), and
  **geofence is never consulted** (geofence-engine also fails open when unconfigured).
- **Same-cause grouping: ABSENT** — existing dedup is idempotency-scoped, not causal.

## 5. ADM/AI register — ABSENT

- Rich AI runtime (agents/agent_actions/plans/memory/scores, ai_extraction_feedback,
  ai_field_corrections, tenant_ai_connections with careful crypto) but **no governance layer**:
  no per-tenant register of AI features/decisions, no APP 1 ADM disclosure anywhere.
- PrivacyPolicy.tsx is 89 lines of static JSX, no AI/ADM mention, not tenant-generated.
  privacy_config (phase6) is complaints/breach-only.
- **Live exposure:** platform already makes automated decisions (auto-assign, funding gate,
  compliance block, auto pay approval, AI care-plan extraction incl. complexity classification,
  regulator routing) — none disclosed, none registered. Deadline 10 Dec 2026.

## Bugs to fix regardless of build order

1. `worker-allocation-engine.ts:273-276` — compliance query missing `.eq("tenant_id", tenantId)`.
2. `RegulatoryNotifications.tsx:24` — regulator union omits 'acqsc'; labels render undefined.
3. Offer-acceptance compliance gate triplicated across migrations — consolidate to one function
   (same pattern incident routing already fixed for itself).
