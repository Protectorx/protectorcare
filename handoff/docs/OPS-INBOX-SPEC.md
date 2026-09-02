# Ops Inbox — Exception-Only Administration

**Companion to `README-ADDENDUM-regulatory.md` and `INTEGRATION-ARCHITECTURE.md`. Additive.** Written 22 Aug 2026. Reference implementation: `modernist-ports/ops-inbox.html`.

**Thesis:** admin work is four verbs — re-keying, chasing, checking, assembling. The platform does all four automatically for everything that matches policy (**straight-through processing, STP**), and routes only the remainder into **one queue**. The admin's job becomes clearing exceptions, and the product's job is making each exception a one-click decision with both sides of the money visible. The KPI is not "tasks done" — it is **STP rate** (share of records never touched by a human) and **touches per claim**.

---

## 1. The exception record

Every module emits exceptions in one typed shape — nothing lands in the inbox as free text:

```
Exception {
  id, type,                 // from the taxonomy below
  severity,                 // statutory | money | operational
  cause,                    // human-readable root cause, from the rule that fired
  rule,                     // provenance: rule id + version that raised it (audit trail)
  entities[],               // shift / claim line / worker / participant / house refs
  impact: {cost?, revenue?, net?},   // dollars, both sides, computed not estimated
  deadline?,                // statutory clock or SLA; drives ranking
  groupKey?,                // same-cause grouping key (see §3)
  actions[]                 // pre-staged resolutions, first = suggested
}
```

## 2. Auto-approve policy engine

Tenant-configurable rules decide what never reaches a human:

- **Timesheet STP:** actual times within ±N minutes of roster (default 15), geofence check-in/out inside radius (default 200 m), worker/participant/service match the roster, no note flags → approved, priced (SCHADS interpretation attached), claim line staged. Rule id + version stamped on every auto-approval — auditable, and reversible per record.
- **Claim STP:** reconciled coverage that matches the RoC share model and passes catalogue validation → into the next BPR with no assembly step.
- **Document STP:** worker uploads renewal → OCR + registry check (NDISWSD for screening) → record updated, expiry clock reset, no human unless the check disagrees with the document.
- **Tolerance preview:** the policy screen recomputes, against the last 4 weeks of real data, what each tolerance setting *would have* auto-approved ("15 min → 90.9% STP; 20 min → 94.3%") so tuning is evidence-based, not vibes. Changes apply prospectively only.
- **Hard floor:** statutory items are never STP-able — incident notifications, restrictive-practice reports, and screening blocks always require a human commit. AI-suggested resolutions are pre-staged everywhere but committed by a person (aligned with the Bill's House amendment on human review of automated decisions; every suggestion logged in the ADM register).

## 3. Queue mechanics

- **Ranking:** statutory clocks pin to the top ordered by time remaining; then money items by |net impact|; then operational by SLA age. No manual sorting.
- **Same-cause grouping — the real admin killer.** Exceptions sharing a `groupKey` (e.g. 12 claim lines rejected because the price file is stale) render as **one card with one fix**; resolving the cause resolves the group atomically. Admins fix causes, not records.
- **Both sides of the money, always:** an approve/trim/write-off decision shows cost, revenue, and net before commit — the §5 cancellation lesson (worker-pay rules vs claimability evaluated independently) generalised to every decision.
- **Aging discipline:** anything untouched past its SLA escalates (owner → manager); the daily digest is the only email the system ever sends an admin.
- **Bulk actions are cause-level only.** No "select all → approve" across unrelated exceptions — that recreates rubber-stamping, the failure mode this design exists to remove.

## 4. Initial exception taxonomy

| Type | Severity | Example cause | Suggested action |
|---|---|---|---|
| `incident_clock` | statutory | Cat 1–5 notification due in 14 h | Open pre-filled s20 draft (7 fields), submit |
| `screening_block` | statutory | Clearance expires in 9 days; 3 rostered shifts beyond it | Notify worker + stage reassignments |
| `claim_rejection` | money | Batch repriced against stale schedule (grouped) | Reprice to current schedule, resubmit group |
| `timesheet_delta` | money | Actual +22 min vs roster (rule TS-04, tol 15) | Approve extra (net shown) / trim to roster |
| `cancellation_payable` | money | Clinic cancelled at 26 h — pay item queued | Offer fill shift (supersedes pay item) |
| `remittance_mismatch` | money | Remit short vs claim line | Match / raise variance with NDIA |
| `funding_period_gap` | money | SIL claim spans period boundary | Commit auto-split |
| `handoff_expiring` | operational | Tier-C booking unconfirmed 5 of 7 days | Nudge / mark booked / cancel |
| `roc_drift` | operational | Coverage pattern diverges from RoC ≥2 weeks | Draft RoC version for NDIA submission |
| `unfunded_booking` | operational | Clinical booking with no funding line | Attach line / confirm private |
| `document_missing` | operational | OCR/registry disagreement on upload | Human verify |

Taxonomy is extensible; every new module must declare its exception types and rules at build time — a module that can't emit exceptions can't ship.

## 5. Metrics header (the product's honesty panel)

STP rate (this week vs last), open exceptions, **$ at risk in queue** (sum of |net|), median time-to-clear, and touches-per-claim. If STP falls, the policy screen shows which rule started firing — drift is visible, not mysterious.

## 6. Verify before build

1. Tolerance defaults against your real timesheet variance distribution (the preview needs 4 weeks of data — seed from historical exports).
2. Escalation SLAs per type with the ops lead.
3. Confirm ADM-register wording for pre-staged suggestions with the privacy-policy generator (§4 of the README addendum).
