# Gap report 1/4 — rates, payroll math, margin flow-through

Produced 2 Sep 2026 by read-only codebase sweep. Question: does the margin computed at rostering
survive to payslip and claim (HANDOFF.md differentiator 1)?

## Headline: NO. Revenue snapshots; cost is re-derived THREE times with divergent inputs.

| Surface | Rate lookup | Day type | Sleepover/broken | Casual | Level |
|---|---|---|---|---|---|
| shift_pay (completion) | stream-BLIND | weekday only | IGNORED | IGNORED | hardcoded 2 |
| payroll_entries (pay run) | stream-aware via schads_worker_mapping | real holidays | applied | applied | from mapping |
| profitability (reporting) | lowest-level fallback | stored 'weekday' default | applied | casual IGNORED | null → fallback |
| invoices/ndis_claims | n/a — unit_price snapshot at roster | — | — | — | — |

All three call the same `calculateSchadsPay` — the divergence is INPUTS, not arithmetic.

## Live defects (money-affecting)

1. **ShiftCompletionWizard.tsx:907-927 omits 4 args** of calculateShiftSchadsPay → shift_pay never
   gets PH penalty, sleepover/broken allowances, casual loading; stream-blind rate lookup;
   `schads_level || 2` with nothing ever writing schads_level ⇒ **every shift costed at Level 2**.
2. **verify_payroll_schads() compares payroll_entries (correct) vs shift_pay (broken)** and writes
   `schads_underpayment` contractor faults feeding the two-strike remittance hold ⇒ subcontractors
   penalised by a comparison of two non-comparable numbers.
3. **Unit-of-measure bug in bill_completed_shift**: `v_total = v_hours × unit_price` unconditionally
   — a per-Each sleepover item ($311.79) multiplied by ~8-10 worked hours ⇒ overbilling. No `unit`
   handling in any billing path.
4. **client_shifts.day_type and schads_level are never written by anything** (defaults 'weekday'
   / NULL) ⇒ profitability systematically overstates weekend/PH margins by up to 150% of base.
5. Payslips always print "PAYG 20%" (`breakdown.taxRate || 0.20`; taxRate never written into
   breakdown_json); Payroll.tsx copy says "11.5% SG" while engine uses 12%.
6. `client_shifts.allowances_json` is a dead column (declared, never read/written).

## SCHADS engine state

- Single TS engine `src/lib/schads-engine.ts` (resolver, additive casual loading, windowed
  eve/night loadings, daily 7.6h OT; weekly-38h OT bolted onto payroll-engine.ts:298-322).
- schads_pay_rates dims: (tenant, stream, employment_type, level, pay_point, effective_from,
  is_active, source, verified_at). **No employee_category column** (handoff wants it).
- Documented backlog in-repo: permanent-night 30%, excursion/24h-care, broken-shift 2-break tier
  ($28.87 appears NOWHERE in the codebase).
- NOT implemented: **2h minimum engagement** (zero hits), on-costs beyond super (no workers comp,
  payroll tax), broken-shift tiering.
- Legacy placeholder rows carry night 0.30 / sleepover 58.71 / broken 18.68 and are what 41
  tenants actively resolve (see prod evidence in RECONCILIATION.md).

## Revenue chain (works, single-source)

ndis_price_guide.price_national → client_shifts.unit_price (ShiftsTab) → bill_completed_shift
(hours × unit_price) → invoices → invoice_line_items → ndis_claims → budget_ledger debit →
provider_remittances. `bill_completed_shift` redefined in 8 migrations; only 20260812100000 live.
Revenue and cost never meet after rostering: invoices carry no cost, payroll_entries no shift ref.

## Price reads: 4 stores, 6 read paths, no shared module

ndis_price_guide (tenant), ndis.papl_catalogue (global caps), sah_price_guide, hcp_price_guide.
Only ndis-claim-repo.ts is effective-date-aware. umbrella-fee.ts is downstream/orthogonal (18%
split of computed totals).

## Hardcoded numbers a rates-engine can absorb

super 0.12 (payroll-engine:17, attendance-payroll:27, generate-payslip:144), leave loading 0.175,
7.6 day (×2 files), 38 weekly, casual 0.25 default, level-2 fallback (ShiftCompletionWizard:901),
$30/$50 fallback hourly rates, 0.18 umbrella, ATO c/km 0.88/0.85/0.78, PAYG brackets,
legacy DEFAULT_SCHADS_RATES scale duplicated in 2 migrations. SQL migration values are reference
data — correct place, leave them.

## Public holidays

Table + jurisdiction inference fine; **seed is only 7 national 2026 dates** — no state holidays,
no future years, no loader. PH penalty reaches ONLY payroll_entries (wizard omits holidays arg;
profitability trusts defaulted day_type).
