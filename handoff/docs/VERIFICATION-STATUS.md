# Verify-Before-Build — Status Report

**Run 15 August 2026 against primary sources.** Companion to `README-ADDENDUM-regulatory.md` §8. Verdicts: ✅ verified · ⚠ verified with changes to note · ⏳ small human step remains.

| # | Item | Verdict | Key result |
|---|------|---------|-----------|
| 1 | Securing Bill status | ✅ **ENACTED** | **Re-verified 2 Sep 2026 (aph.gov.au, via linked browser): Act No. 66 of 2026.** Senate passed 18 Aug (+**32 govt amendments**), House agreed 19 Aug, **Assent 20 Aug 2026**. Commencements: 7-days-post-assent items **27 Aug 2026** (7-yr retention, enforcement, pricing governance); **90-day claim window from 1 Dec 2026**; **no rollover from 1 Feb 2027**. Flags flipped in `engine/rates.js`. Remaining: read the 32 Senate amendments (C2026A00066) for clause-level detail. |
| 2 | Support catalogue | ✅ **FULLY VERIFIED** | **XLSX v1.1 downloaded via linked browser and parsed 2 Sep 2026** (976 current items). Literal headers (21 cols) confirmed incl. per-item flags: `Non-Face-to-Face Support Provision · Provider Travel · Short Notice Cancellations. · NDIA Requested Reports · Irregular SIL Supports`. Core items ✓ ($73.58 / $311.79 / $82.57, flags NF2F=Y Trav=Y Canc=Y). `01_799_0138_1_1` = "Provider travel - non-labour costs", unit E **@ $1** (claim quantity = dollars). **Discovery: SIL has a dedicated 0138 claiming series** — `01_801–806` standard, `01_811–816` high-intensity, `01_832` sleepover $311.79, `01_821` weekly — and **the IRSS flag lives only on these**, not the core 0107 items. SIL suite + engine corrected. Therapy items now canonical: physio `15_055_0128_1_3` $183.99, psych `15_054_0128_1_3` $252.99, `_PT` travel variants at 50% (confirms the 50% therapist-travel rule). Suffix items `_CA/_NF/_PT/_RR/_TH` exist as own catalogue rows ✓. |
| 3 | BPR template | ✅ | Template CSV read directly: **all 16 columns match our implementation exactly**, same order, ending `ClaimType, CancellationReason, ABN of Support Provider`. `HHH:MM` hours, 20-char filename, claim-type and cancellation codes all confirmed from the Dec-2025 portal guide. One caveat: blank-ClaimType for the allied-health suffixes is confirmed only by vendor implementations — the NDIA's own guide hasn't been updated to say it. |
| 4 | SCHADS rates | ✅ **FULLY VERIFIED** | **FWO pay guide MA000100 dated 1 Sep 2026 downloaded via linked browser and parsed 2 Sep.** SACS FT/PT: L2.1 $36.22 (wk $1,376.49), L3.1 $40.49 (wk $1,538.59); Sat/Sun/PH cells = base × 1.5/2/2.5 exactly ✓. **Casual dollar cells confirmed**: L2.1 $45.28 / Sat $63.39 / Sun $81.50 / PH $99.61; L3.1 $50.61 / $70.86 / $91.10 / $111.35. Broken shift **$21.81 (1 break) / $28.87 (2 breaks)** ✓; sleepover **$62.87 each** ✓. **Nuance for payroll signoff:** published casual cells are cent-rounded per cell (45.28, not 45.275) — pay the published cell; engine carries both. |
| 5 | Funding periods | ⚠ | NDIA operational guideline (8 Jul 2026) confirms: **3 months default**; **monthly** for SIL — but also plan-manager fees, SDA, aged-care cross-billing, and core daily-living **>$200k/yr**; AT/home-mods funding releases fully in the first period (structurally 3-month). Model the broader monthly list. |
| 6 | RP report deadline | ✅ | Answered: Commission guidance says **within 5 business days of month end**, via the Registered providers portal, including nil-use months. Keep configurable, default to this. |
| 7 | STP + NDIA API | ⚠ | ATO: STP lodgement requires the **DSP Operational Security Framework** questionnaire (12 requirement areas, risk-tiered incl. the >10,000-client-records threshold) + STP product registration; or route via a registered SSP. NDIA: **software developers cannot apply directly** — providers connect via an existing digital partner/aggregator, ISO 27001:2022-level certification, possible pen-testing, testing against *all* NDIA APIs. **This changes the scoping: budget for an aggregator relationship, not a direct integration.** |

## New facts that feed the design

- **Mandatory human review of automated decisions** was added to the Bill by House amendment — strengthens the "AI drafts, humans submit" architecture from optional posture to likely statutory alignment.
- The pricing instrument is now titled **"NDIS Pricing Schedule"** (2026-27), not "Pricing Arrangements and Price Limits" — update any UI copy that names it.
- New SIL provider-travel item `01_799_0138_1_1` belongs in the SIL claim engine's item set.

## Remaining human steps (minutes, not weeks)

1. ~~Support catalogue XLSX~~ — **DONE 2 Sep 2026** (downloaded via linked browser, parsed; see item 2).
2. ~~MA000100 pay guide~~ — **DONE 2 Sep 2026** (pay guide dated 1 Sep 2026 parsed; see item 4).
3. ~~Senate result~~ — **DONE: Act No. 66 of 2026, assent 20 Aug** (see item 1).
4. NEW: read the **32 Senate amendments** (legislation.gov.au C2026A00066 / schedule of amendments on aph.gov.au) — early reporting says they touch automated-decision transparency; confirm nothing changed the claiming/retention clauses.

## Human steps that are projects, not checks

- **Legal advice** on group 0137 platform-registration exposure (PRTCAS model).
- **Payroll-compliance signoff** on the super OTE base for sleepover allowances.
- **Start now, long lead:** ATO DSP-OSF questionnaire (or SSP selection) for STP; NDIA aggregator/digital-partner conversation for claims API.

*All source URLs are in the underlying research log; primary sources preferred throughout; the two remaining downloads are blocked only by this environment's egress policy, not by availability.*

---

**Integrity note (22 Aug 2026):** `their-project/` re-verified untouched — all 11 files carry their original 15 Aug staging mtimes and zero files modified since. Canonical fingerprint pinned with a reproducible command for future checks: `find their-project -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum | cut -c1-16` → **eb292a3aa423cae9**.
