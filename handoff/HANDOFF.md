# ProtectorCare — Engineering Handoff

**Date:** 2 Sep 2026 · **Owner:** ozzie (PRTCAS) · **Prepared from:** the full design + regulatory research program, Aug–Sep 2026.
**Start here.** This is the single entry point. Everything referenced ships in this package; the one thing that does NOT is `their-project/` (the canonical ProtectorCare design set, `Mobile app design kickoff.zip`) — that stays the design source of truth, untouched, fingerprint `eb292a3aa423cae9` (`find their-project -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16`).

---

## 0. What you are building

An NDIS provider platform (SaaS + PRTCAS's own operation) whose two differentiators are: **(1) the SCHADS margin computed at rostering survives unchanged to the payslip and the claim** — no payroll re-derivation; **(2) exception-only administration** — everything matching policy processes straight through, humans touch only a typed exception queue. Every screen in `design/` demonstrates a mechanic, not just a layout; treat the interactions and the maths in them as acceptance criteria.

## 1. Package layout

```
handoff/
├── HANDOFF.md                     ← you are here
├── engine/
│   ├── rates.js                   ← THE single source of truth (see §2)
│   └── engine.test.js             ← 18 assertions; must stay green
├── specs/
│   ├── DATA-MODEL.md              ← ERD + tables + DB-enforced invariants
│   ├── RBAC-MATRIX.md             ← roles × capabilities, hard gates, API scopes
│   ├── openapi.yaml               ← public API contract (validated skeleton)
│   └── NFR-SPEC.md                ← tenancy isolation, audit chain, DR, security; CI gates
├── docs/
│   ├── README-ADDENDUM-regulatory.md   ← behavioural REQUIREMENTS (not suggestions)
│   ├── VERIFICATION-STATUS.md          ← what is verified against which primary source
│   ├── INTEGRATION-ARCHITECTURE.md     ← ports & adapters, public API, bookings, escort shifts
│   ├── OPS-INBOX-SPEC.md               ← exception record, policy engine, queue mechanics
│   ├── AGED-CARE-RESEARCH.md           ← aged-care branch table (future expansion)
│   ├── sil-module-spec.html            ← SIL domain spec (houses, RoC, apportionment)
│   ├── ndis-product-brief.html         ← product brief
│   ├── design-build-checklist.html     ← surface-by-surface completeness checklist
│   ├── qa-flow-map.html                ← every flow's next-step map
│   └── project-diff-report.html        ← how this set relates to their-project/
├── design/
│   ├── modernist-ports/           ← BUILD FROM THESE (Modernist DS, match their-project tokens)
│   │   ├── worker-app.html · sil-suite.html · compliance-clocks.html · payrun.html
│   │   ├── auditor-portal.html · api-adapters.html · ops-inbox.html
│   │   ├── density-states-annex.html   ← density + the six canonical UI states
│   │   ├── verify-*.js                 ← Playwright harnesses (see §5)
│   │   └── _modernist-base.css         ← inlined DS tokens (link the real DS in-repo)
│   ├── provider-os/               ← earlier full-surface set (teal DS) — REFERENCE for flows
│   │   └── 11 prototypes + tokens.css (marketing, portals, roster, recon, AI, payroll)
│   └── protectorcare-offline.zip  ← their 3 prototypes, vendored React, opens on file://
```

**Which design set wins:** `their-project/` Modernist DS is canonical for look & feel (Archivo, `#ec3013`, radius 0, 2px dividers, mono-accent severity: `tag-accent`=urgent, `tag-accent-2`=attention, `tag-neutral`=ok, **accent-700 `#ae1800` for accent-coloured text**). `modernist-ports/` are restyled to it — build those. `provider-os/` keeps flow/coverage value for the surfaces not yet ported (marketing site + pricing module, coordinator/plan-manager/participant portals, AI integrations, full roster).

## 2. The rates engine is law

`engine/rates.js` is the ONLY place prices, award rates, multipliers, clocks, item numbers, and feature flags live. Every prototype carries an inlined copy of the values; `engine.test.js` proves the copies match. In the real codebase: **import it, never re-type a number**, and port `engine.test.js` into CI. Non-obvious contents you must not "simplify" away:

- **SIL claims use the dedicated 0138 series** (`silItems`: 01_801–806 standard, 01_811–816 high-intensity, sleepover `01_832_0138_1_1`) — verified from the catalogue XLSX 2 Sep 2026. The IRSS flag exists only on these items. The core 0107 series is for non-SIL supports.
- **Casual pay cells are published cent-rounded** (`casualCellsPublished`) — pay guide says $45.28 where base×mult gives $45.275. Pay the published cell; the rounding policy needs payroll-compliance signoff before go-live.
- **Securing Act flags are flipped** (Act No. 66 of 2026, assent 20 Aug): 7-year retention live since 27 Aug 2026; `claimWindowDays.from20261201 = 90`; `rolloverEndsFrom 2027-02-01`. Build the claim-window check date-conditional, not hardcoded.
- `providerTravelNonLabour` (`01_799_0138_1_1`) is a **$1/Each** item — claim quantity = dollars.
- Therapy items are canonical (`therapyItems`); `_CA/_NF/_PT/_RR/_TH` suffix items are real catalogue rows with **blank ClaimType** in the BPR (vendor-corroborated; NDIA guide silent).
- `bpr`: exact 16 columns in order, `HHH:MM` hours, 20-char filename, GST `P2`, max 5000 rows.

## 3. Hard behavioural rules (each is demonstrated in a prototype — click it before coding it)

1. **Screening gate is a hard block, not a warning** — expired clearance cannot be rostered or offered a shift; matching filters on screening state before availability. (`worker-app`, `api-adapters` booking dialog, addendum §3.)
2. **Incident clocks start at key-personnel awareness**, not record creation. 24h (cat 1–5) / 5 BD (cat 6) / 60 BD final; the s20 form gates submission on 7 fields but allows partial save. (`compliance-clocks`, `ops-inbox`.)
3. **The RoC version effective on the service date is the claiming source of truth**; claims generate from coverage reconciled against it, never from the roster. Deltas queue for review showing cost AND revenue. Absences → IRSS or write-off — never silent redistribution. (`sil-suite`.)
4. **Cancellations run two independent rule sets** — worker-pay policy and NDIS claimability — evaluated per event, both outcomes shown at cancellation time. Clinic cancellation chain: shift disappears from the worker's roster → payability evaluated → payable pay item flows to payroll carrying the SCHADS interpretation → freed window enters the fill pool → an accepted fill shift supersedes the pay item (no double-pay), full chain audited. (`api-adapters`, addendum §5.)
5. **Escort shifts**: booking a clinical appointment with escort ON creates a linked shift `appt.start − travel_lead (default 30 min)` → `appt.end + return`; rate-window by day (Sat/Sun cut both cost and revenue); SCHADS 2h disability minimum engagement priced honestly; broken-shift allowance when it's a second engagement; appointment/shift lifecycle coupled. (`api-adapters` booking tab, INTEGRATION-ARCHITECTURE §3.1.)
6. **Exception-only ops**: every module emits the typed Exception record (OPS-INBOX-SPEC §1) or it doesn't ship. Statutory items never auto-resolve; suggested actions always human-committed; bulk actions cause-level only. (`ops-inbox`.)
7. **"Never surface AI"** in tenant UX + ADM register behind it auto-generating each tenant's APP 1 privacy-policy paragraph (mandatory 10 Dec 2026, every tenant is an APP entity). The Act's automated-decision provisions strengthen this. (addendum §4.)
8. **Sleepover active periods are device-logged live** (start/stop), never reconstructed — they drive pay and claims. (`worker-app` sleepover mode.)

## 4. Build order (dependency-honest)

1. **Fix-first (prod, before features):** per the care-sentinel lessons log — `schads_pay_rates` diverges from MA000100 (P1: wrong stream, no employee_category/sub_stream dims, dual `is_active` FY rows, award duplicated ×12 tenants → make it global, select by effective date); `ndis_price_guide` table is EMPTY — load from the catalogue; the ~85 SECURITY DEFINER PostgREST-exposed functions (incl. anon-executable) must go before any new surface ships.
2. **Engine in, everywhere:** rates/engine module + CI test port; migrate any existing pricing/payroll math onto it.
3. **Roster + timesheets + payroll flow-through** (margin survives to payslip; min-engagement, broken shift, sleepover).
4. **SIL suite** (house-owns-shift, versioned RoC, reconciliation → 0138 claims, IRSS) — registration deadline pressure is live.
5. **Compliance clocks + screening gate** (statutory; smallest scope, highest downside).
6. **Claims pipeline** (BPR export now; 90-day window logic BEFORE 1 Dec 2026; rejection-code → exception mapping).
7. **Ops inbox + policy engine** (needs 3–6 emitting exceptions; tolerance preview needs 4 weeks of timesheet history).
8. **Public API + webhooks + sandbox**, then **booking Tier A adapter (Cliniko first) + Tier C handoff + escort shifts**.
9. Portals (coordinator/plan-manager/participant/auditor), marketing + pricing, AI/MCP surface — flows exist in `provider-os/`.
10. **Parallel long-lead (start now):** NDIA aggregator relationship, ATO SSP selection, HotDoc/HealthEngine partnership talks, group 0137 legal advice.

## 5. Verification discipline (non-negotiable, inherited by CI)

Run: `node engine/engine.test.js` · `node design/modernist-ports/verify-ports.js` · `verify-api-adapters.js` (52 checks) · `verify-ops-inbox.js` (31 checks). Chromium: `executablePath /opt/pw-browsers/chromium-1194/chrome-linux/chrome`, `--no-sandbox` (adjust per environment). The harness patterns to keep for every new surface: **independent recomputation** of every displayed number from the engine constants (never assert against the page's own code path); **MutationObserver dead-control audit** (every visible enabled control produces an observable change — skip disabled); **overflow probes** at 375/768/1360 (`scrollWidth − clientWidth ≤ 0`); **alpha-blend-aware contrast** on any new text colour (55% ink fails, 70% passes on Modernist bg); zero page errors. Layout traps already paid for: column-flex children need `width:100%` in narrow media queries; off-canvas `transform`ed fixed elements join scroll overflow (toggle `visibility`); hidden-input switches need `pointer-events:none` on visual spans; `.nav a` beats `.btn-primary` specificity.

## 6. Regulatory calendar (all enacted/operative — build against these)

| Date | Obligation |
|---|---|
| **live now** | SIL registration (0138) mandatory; platform ops (0137) mandatory; screening renewal wave; RP monthly reports ≤5 BD after month end; prices "recommended max" (warn-not-reject, keep flippable); 7-yr retention (since 27 Aug 2026) |
| **1 Oct 2026** | 0137/0138 application deadline for already-operating providers |
| **1 Dec 2026** | 90-day claim window (supports delivered from this date) |
| **10 Dec 2026** | APP 1 ADM privacy-policy disclosure |
| **1 Jan 2027** | s13D platform conditions: verify screening + display credentials/banning status for every person offering services |
| **1 Feb 2027** | No rollover of unspent funds at plan renewal |

## 7. Open decisions (product, not code — don't let an implementer pick silently)

1. Pricing model: per-worker vs per-active-participant (addendum §7).
2. 48h vs 7-day cancellation policy interaction (addendum §5) — model both rule sets regardless.
3. Managed-AI paid tier vs free BYO-only.
4. Casual-cell rounding policy (published cell vs computed) — payroll signoff.
5. Read the **32 Senate amendments** (C2026A00066) before relying on clause-level Act detail.

## 8. Reading order for a new engineer

`HANDOFF.md` → `specs/DATA-MODEL.md` → `specs/RBAC-MATRIX.md` → `docs/README-ADDENDUM-regulatory.md` → open the prototypes for the domain you're building → `specs/openapi.yaml` + `docs/INTEGRATION-ARCHITECTURE.md` when you touch the boundary → `specs/NFR-SPEC.md` before your first deploy. The NFR §7 CI gates and §5's harness patterns are the definition of done.

## 9. Known unknowns / flagged assumptions

Aged-care doc carries explicit `UNVERIFIED-PRIMARY` flags — don't build on those without the checks listed in it. SCHADS overtime in the engine is simplified (`verify clause detail`). Super OTE base for sleepover allowance needs signoff. HotDoc/HealthEngine have **no self-serve API** — Tier B is a commercial conversation; don't roadmap it as an engineering task.
