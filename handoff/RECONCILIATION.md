# Handoff ↔ codebase reconciliation — 2 Sep 2026

Synthesis of: prod DB evidence (queried live 2 Sep), four codebase gap reports
(`gap-reports/01–04`), and HANDOFF.md's build order. This supersedes HANDOFF.md §4 item 1's
prod claims, which were stale.

Handoff v2 (same day) added `specs/` — DATA-MODEL.md, RBAC-MATRIX.md, openapi.yaml, NFR-SPEC.md —
which are the schema/RBAC/API/NFR authority for Phases B–H below. Three spec rules map directly
onto defects found here: `schads_rates` global "select by date, never an is_active flag" (the
dual-active bug), screening "state derives from NDISWSD, no manual override to cleared", and
"the roc_version effective on the service date governs claiming". NFR §7's seven CI gates are the
program's definition of done; NFR §1's "zero exposed SECURITY DEFINER" is stricter than current
practice (233 exposed, many deliberately) — reconciling that posture is part of Phase A's
definer review, not a blanket revoke.

## Corrections to the handoff's premises

| Handoff claim | Reality (verified) |
|---|---|
| `ndis_price_guide` is EMPTY | 972 items, current 2026-27, matching engine to the cent, SIL 0138 included — **but only for the PRTCAS tenant; 41 SaaS tenants have zero rows** |
| `schads_pay_rates` wrong stream, award ×12 tenants | Verified SACS 2026 load (matching engine cells incl. cent-rounded casual) exists for all 42 tenants **but is_active for only 1 (PRTCAS)**. 41 tenants actively resolve `legacy_placeholder` with **both FY25 and FY26 rows simultaneously active** — nondeterministic; FY25 rows carry sleepover $58.71 / broken $18.68 / night 0.30 |
| ~85 SECURITY DEFINER exposed | 233 exposed to authenticated, 22 to anon (many deliberate RPCs with internal gates — targeted review, not blanket revoke) |

## New P1s the gap analysis surfaced (live money defects, not in the handoff)

1. **Every completed shift is costed at SCHADS Level 2, stream-blind, with no PH penalty, no
   sleepover/broken allowance, no casual loading** (`ShiftCompletionWizard` omits 4 args;
   nothing writes `client_shifts.schads_level`/`day_type`).
2. **`verify_payroll_schads()` compares that broken number against correct payroll and writes
   `schads_underpayment` contractor faults** feeding the two-strike remittance hold —
   subcontractors are being penalised by an invalid comparison.
3. **Unit-of-measure bug**: `bill_completed_shift` does `hours × unit_price` unconditionally —
   per-Each items (sleepover $311.79) are overbilled by the shift's worked hours.
4. **The claim-window gate is skipped by the dominant path** (shift billing never sets
   `supports_delivered_from`); window is a flat 30 days, not the enacted 730/90 date-conditional
   rule; `ndis_claims.hours` never written ⇒ BPR Hours column exports blank.
5. Price control hard-rejects where 2026-27 policy says warn; SQL gate and TS validator read
   two different price stores that nothing reconciles.
6. Payslips always print "PAYG 20%"; UI copy says SG 11.5% vs engine 12%.
7. `worker-allocation-engine` compliance query missing tenant scope; `RegulatoryNotifications`
   regulator union omits 'acqsc'; offer-acceptance compliance gate triplicated across migrations.
8. Webhooks.tsx and ApiKeys.tsx are shipped UIs whose backends don't exist (keys never verified,
   webhooks never fire).
9. `public_holidays` seeded with only 7 national 2026 dates — no states, no future years.
10. `/m/` field PWA lacks the geofence enforcement and offline queue the web WorkerPortal has.

## Differentiator status

- **"Margin survives rostering → payslip → claim": BROKEN.** Only revenue snapshots; cost
  re-derived 3× with divergent inputs (see gap-reports/01). All three surfaces call the same
  `calculateSchadsPay` — fix the inputs, then store the interpretation once.
- **"Exception-only administration": ABSENT.** ~7 disconnected alert/log tables drain into
  `notifications`. One genuine STP path exists (timesheet auto-approval: opt-in, tolerance-based,
  audited) but is weekly-aggregate and geofence-blind.

## What is genuinely strong and must be preserved

Regulator-rules deadline engine (deadlines-as-data + business-day math + fail-safe triage);
16-column BPR CSV writer; budget_ledger single-source-of-truth pattern; funding-period burn-rate
derivation; shift-offer DB hard gate; offline sync engine; tenant_ai_connections crypto;
tenant-module entitlement with transitive deps; upload quarantine (all buckets, hardened 2 Sep).

## Revised build order (dependency- and risk-honest)

- **Phase A — stop the bleeding (prod correctness, small diffs):** items 1–7 above +
  SCHADS cutover of the 41 stale tenants (**needs operator go — changes live pay**) + price-guide
  propagation decision (global vs per-tenant; recommend global cap table + tenant overlay, the
  papl_catalogue pattern already proves it) + state/future public-holiday load + 'warn' price-cap
  tier defaulting per 2026-27 policy.
- **Phase B — engine flow-through (handoff #2–3):** single costing path: write day_type/
  schads_level/rate ids at roster; completion and profitability REUSE the stored interpretation;
  margin stored at roster and carried to payslip and claim. rates-engine.ts (ported, 20 tests
  green) becomes the constants cross-check; DB tables stay the tenant-facing store.
- **Phase C — SIL suite (handoff #4):** greenfield: houses, residencies, versioned RoC,
  house-owned coverage (requires relaxing client_shifts' 1-participant assumption — likely a
  parallel coverage_shifts entity bridged to client_shifts per resident), reconciliation → 0138
  claims, IRSS, handover ack. 1 Oct 2026 application deadline pressure.
- **Phase D — clocks + screening gate (handoff #5):** awareness timestamp + s20 7-field form +
  60-BD final report + RP monthly cycle + BSP entity; screening state machine + hard block on ALL
  four assignment paths (manual rostering, matching, rebidding, gap suggester) via one DB-level
  gate function (consolidate the triplicated offer gate into it).
- **Phase E — claims pipeline (handoff #6):** complete claim rows at insert; date-conditional
  730/90 window BEFORE 1 Dec 2026; HHH:MM; GST derivation; 0138 selection for SIL context;
  cancellation codes; funding-period write path + claim-time check + auto-split.
- **Phase F — ops inbox (handoff #7):** typed exception record; retrofit existing emitters.
- **Phase G — cancellation dual rule-set + escort shifts + bookings Tier A/C (handoff #3.1/§5).**
- **Phase H — public API + webhooks (wire or remove the dead UIs) + ADM register (10 Dec 2026).**
- **Parallel long-lead:** NDIA aggregator, ATO SSP, HotDoc/HealthEngine partnerships, 0137 legal.

## Design-system decision

Build new Modernist surfaces as a scoped second token set + `ui-modernist/` primitive layer
(2px dividers and accent-text #ae1800 force new primitives; HSL vs hex token formats don't
interoperate). Do not mutate the global theme under 100+ existing pages.

## Open product decisions (HANDOFF §7 — not to be picked silently)

1. Pricing per-worker vs per-active-participant. 2. 48h vs 7-day cancellation policy (both rule
sets modelled regardless). 3. Managed-AI paid tier vs BYO-only. 4. Casual-cell rounding
(published vs computed) — payroll signoff. 5. Read the 32 Senate amendments (C2026A00066).
Plus: SCHADS cutover timing/back-pay handling for the 41 tenants (operator decision).
