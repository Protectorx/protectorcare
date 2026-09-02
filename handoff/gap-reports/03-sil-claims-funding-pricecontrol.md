# Gap report 3/4 — SIL domain, claims pipeline, claim window, funding periods, price control

Produced 2 Sep 2026 by read-only codebase sweep (368 CREATE TABLEs enumerated across 448 migrations).

## Headline: src/lib/rates-engine.ts (ported today) holds verified constants for almost everything
here — SIL 0138 items, HHH:MM, 90/730 date-conditional window, NSDH codes, funding-period defaults,
shareRatio/splitMinutes — and has zero production consumers yet. The constants exist; wiring doesn't.

## 1. SIL domain model — ABSENT

- No sil_*/house*/residenc*/roster_of_care/apportion*/occupanc*/tenanc* tables at all.
- locations = branch/office, not a dwelling. resident_details = aged-care AN-ACC only.
- roster_templates = flat weekly recurrence per client+employee; no version/house/ratio/share.
- **client_shifts.client_id NOT NULL — a shift cannot exist without exactly one participant**
  (structural blocker for house-owned shifts).
- Handover = free-text ≥20 chars on consecutive-shift detection; not a house log.
- "SIL" today = a fee-tier regex (`/^01[_\s]?8/` → 20% umbrella fee) + printable RP forms.

## 2. Claims pipeline — PARTIAL

- **BPR CSV: 16 columns correct, correct order, CRLF, RFC4180, 5000-row cap** (ndis-bulk-claim.ts).
- **But claim generation (bill_completed_shift → ndis_claims) writes NO supports_delivered_from,
  hours, gst_code, claim_type, registration/abn** — filled only at export; `ndis_claims.hours` is
  never written by ANY path ⇒ Hours column always exports blank (and no HHH:MM formatting).
- Claim types validated but never SET by any code path (no CANC/IRSS/TRAN/NF2F generation).
- Cancellation reason codes: requirement enforced, code set never offered (NSDH etc. only in
  rates-engine + one test literal).
- 0138 SIL series: in papl_catalogue (22 rows) but no code ever selects 0138 over 0107 — item
  number comes from client_shifts.ndis_support_item_number set by hand.
- GST: P2 hardcoded fallback; ndis_gst_treatment column exists, never read to derive P-code.
- Filename 27 chars vs documented 20-char max — unenforced.
- PRODA submission honestly stubbed (throws by design; 412 before reaching it);
  proda_claim_queue.line_items is a second divergent claim representation.
- Reconciliation back from myplace/PACE works (claim_reference-keyed, audit-logged).

## 3. Claim window (20260816140000_phase5_claiming_gates.sql) — PARTIAL, near-inert

- Flat **30 days** tenant-configurable (0–3650), NOT the enacted 730/90 date-conditional rule.
  The correct rule exists as dead code: claimWindowDaysFor() in rates-engine.ts.
- Trigger-enforced on ndis_claims BEFORE INSERT/UPDATE — good design — **but the window branch
  requires supports_delivered_from NOT NULL, which the shift-billing path never sets ⇒
  auto-generated claims (the dominant path) skip the window check entirely.**
- No admin UI for claim_gate_config (mode/window changeable only by direct SQL).
- Geography hardcoded 'national' — remote caps never used server-side.
- A third 90-day implementation lives INSIDE a test file testing a function that doesn't exist.

## 4. Funding periods (20260815120000_ndis_funding_periods.sql) — PARTIAL, reporting-only

- Tranche table with overlap-exclusion + burn-rate status derived from budget_ledger on read
  (well designed) — but: no 3-month default, no SIL-monthly list, no rollover logic
  (carryover_in manual), **no claim-time check, no auto-split, and NO write path at all**
  (no INSERT anywhere; FundingPeriods.tsx read-only) ⇒ returns empty for every tenant.

## 5. Price control — EXISTS but rejects where 2026-27 policy says warn

- DB trigger stamps price_cap_at_claim/verified, raises on unit_price > cap; modes off|enforce|
  strict (default enforce), no 'warn' tier — contradicts RATES.meta.priceControlMode
  'recommended_max' (warn-don't-reject, keep flippable).
- Client validator also hard-rejects, region-aware.
- **Two-source hazard**: SQL gate reads GLOBAL ndis.papl_catalogue; TS validator reads
  TENANT-SCOPED public.ndis_price_guide; nothing reconciles ⇒ pass-browser-fail-postgres and
  vice versa.
- Invoices: no price cap at all (classification_configs.enforce_price_cap gates nothing;
  sah_price_cap() has no enforcement caller).
