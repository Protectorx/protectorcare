# README Addendum — Regulatory & Domain Requirements

**Additive to `README.md` — changes nothing in it.** This addendum folds in the regulatory research completed 15 August 2026 (primary sources: legislation.gov.au instruments, ndis.gov.au, NDIS Commission Rules, OAIC). Like the main README: treat the behavioural rules here as **requirements, not suggestions**. Where this document and the main README conflict, the conflicts are listed explicitly in §7 — resolve them deliberately, don't let an implementer pick silently.

Dates matter in this domain. Everything below is current to **15 Aug 2026**; items marked **[pending Bill]** depend on the *Securing the NDIS for Future Generations Bill 2026* (introduced 14 May 2026, Senate committee recommended passage, **not yet law**) and must be feature-flagged, not hardcoded.

> **STATUS UPDATE — 2 Sep 2026 (primary: aph.gov.au bill tracker r7487).** The Bill is now the **NDIS Amendment (Securing the NDIS for Future Generations) Act 2026 — No. 66 of 2026**. Senate passed 18 Aug with **32 further government amendments**; House agreed 19 Aug; **Royal Assent 20 Aug 2026**. Every [pending Bill] item below is now enacted law: 7-days-post-assent provisions (7-year record retention, enforcement powers, pricing governance) commenced **27 Aug 2026**; the **90-day claim window applies to supports delivered from 1 Dec 2026**; **no rollover of unspent funds from 1 Feb 2027**; the plan-management panel machinery is in the Act with commissioning targeted Oct 2027. **Action:** flip the feature flags per `engine/rates.js`, and review the 32 Senate amendments (Federal Register, C2026A00066) before relying on clause-level detail — early reporting says they extend transparency around automated decisions, which strengthens (not weakens) the §4 ADM-register design and the human-review posture.

---

## 1. SIL module (missing from current designs — highest priority gap)

Supported Independent Living registration became **mandatory 1 July 2026** (registration group 0138, new Practice Standards Module 5A). Existing unregistered SIL providers had to **lodge applications by 1 October 2026** to keep trading. The current designs' only SIL reference is a demo-data category string; tenants running SIL homes need all of the following.

### 1.1 Entities
- **House** — address, capacity, occupancy, vacancy state, SDA link, access notes, emergency plan. **The shift belongs to the house, not a participant.**
- **Residency** — participant ↔ house, move-in/out, room, tenancy agreement reference (tenancy held *separately* from the service agreement — Module 5A cl.5; related-party declaration where the provider/landlord are connected).
- **Roster of care (RoC)** — the funded weekly pattern: for every hour-block, the ratio, worker count, and **each resident's share**. Versioned with effective dates; NDIA-submitted flag. **The RoC version effective on the service date is the claiming source of truth.**
- **Coverage shift** — actual instance: worker, times, type (active day / evening / sleepover / active night), planned vs actual active hours.
- **Handover** — structured end-of-shift record; the incoming worker acknowledges before their shift record opens. A coverage gap in SIL is an incident, not an inconvenience.

### 1.2 Billing rules
- Apportion each coverage hour by the RoC share model, per resident, per rate window (weekday/evening/Sat/Sun/PH boundaries cut mid-shift). Support **asymmetric shares** (resident A at 1:1 in the same hour B and C share 1:2).
- **Sleepover**: per-occurrence item (`01_010_0107_1_1`, $311.79 national in the 2026-27 Schedule) + actual active hours at the applicable time-of-day rate. Active periods must be **device-logged at the time** (start/stop), not reconstructed at 6 am — they drive both pay and claims.
- **Absences** (hospital etc.): the absent resident's share claims as irregular SIL (claim type `IRSS`) where the service agreement permits, or is written off — it never silently redistributes to housemates.
- Claims generate from **coverage reconciled against the RoC**, never from the roster directly. Deltas (gaps, extra active hours, absences) queue for human review, each showing its cost *and* revenue impact.
- SIL budgets typically sit in **monthly funding periods** — a claim can't draw on an unopened period; spanning claims split automatically.
- Module 5A audit evidence: supported-decision-making records (cl.2), house risk registers (cl.3), practice governance (cl.4), tenancy/support separation (cl.5).

> Reference implementation: `modernist-ports/sil-suite.html` (RoC builder + reconciliation, in Modernist).

## 2. Statutory incident clocks (upgrade to "Advanced Incident Management")

The module exists in the plan catalogue; these mechanics are what make it compliant (NDIS Incident Management & Reportable Incidents Rules 2018 — unamended since 2018, stable to build on):

- Categories 1–5 (death, serious injury, abuse/neglect, unlawful contact, sexual misconduct incl. grooming): **notify the Commission within 24 hours** of key personnel awareness; remaining detail within 5 business days. **The clock starts at awareness, not at record creation.**
- Category 6 (restrictive practice unauthorised **or not per the behaviour support plan** — state authorisation alone doesn't exempt it): **5 business days**, written.
- Final report where the Commissioner requires it: **60 business days**.
- The s20 notification has **seven required content fields** (provider details, description, impact/harm, immediate actions, notifier contact, time/date/place, persons involved) — the form should gate submission on them, while allowing partial save.
- Restrictive practices: monthly reporting to the Commissioner (fortnightly under short-term state approvals). **The day-of-month deadline is set by the Commissioner's form, not the Rules — make it configurable.** Behaviour support plans: interim within 1 month of engagement, comprehensive within 6.
- Retention: incidents, complaints, RP records, worker-screening records — **7 years each**, immutable/append-only with version history.

> Reference implementation: `modernist-ports/compliance-clocks.html`.

## 3. Worker screening gate (extends doc-expiry automation)

The existing 90/30/7 document-reminder flow covers reminders; the screening check needs **enforcement**:

- NDIS Worker Screening Check valid up to 5 years. **The first 5-year renewal wave began expiring 1 Feb 2026** — this is live operational load for every tenant now.
- Renewal window opens **90 days** pre-expiry; providers are notified via the Worker Screening Database and must verify employment there before a renewal progresses.
- **At expiry: hard block from all risk-assessed roles — the roster must refuse the assignment**, not warn. Model the full state set: cleared / in-process-with-supervision (s14 exception) / interim bar / suspended / excluded / expired.
- Worker record fields per s18(3): full name, DOB, address, risk-assessed roles, exception details, application + check numbers, outcome, expiry, any suspension/revocation/exclusion. 7-year retention.
- Smart matching and the vacant-shift job board must treat screening state as a hard filter, ahead of availability.

## 4. APP 1 automated-decision-making register (10 December 2026)

From **10 Dec 2026** (Privacy and Other Legislation Amendment Act 2024), any APP entity using personal information in automated decision-making that could affect a person's rights or interests must disclose in its **privacy policy** the kinds of information used and the kinds of decisions made.

This is **compatible with the "never surface AI" rule** — the obligation is privacy-policy text, not UI copy:

- Keep tenant-facing UX exactly as designed ("suggested updates", no AI mentions).
- Add an **ADM register** behind the PRTCAS-only AI & automations page: every AI-driven feature a tenant has enabled (matching, ranking, flags, parsing), the personal information it uses, the kind of decision, active/inactive.
- Auto-generate the privacy-policy disclosure paragraph from the register, per tenant, so every tenant's policy is compliant the day a module is switched on. Note: NDIS providers are health service providers under OAIC guidance — **every tenant is an APP entity regardless of turnover**; none can rely on the small-business exemption.
- The three-tier training register already specced (train/review/excluded) slots in beside this; the ADM register is the outward-facing compliance twin.

## 5. Cancellation windows — 48h policy vs 7-day claiming rule

The designed rule (worker paid if cancelled <48h; family cancellation policy 48h) governs **what the provider pays the worker**. What the provider can **claim from the participant's plan** follows the NDIS short-notice cancellation rules (PAPL 2025-26 v1.1 remains the operative claiming-rules document): **7 clear days** for DSW-delivered supports, 2 clear business days otherwise, claimable up to 100% only if the time couldn't be refilled, the worker had to be paid, and the term is in the service agreement.

The gap sits between 48 hours and 7 days. A cancellation at, say, 3 days' notice: under the designed 48h rule the worker isn't paid — and because "the worker had to be paid" is one of the claiming conditions, the claim fails too. The provider absorbs a cancelled-but-claimable slot as pure loss, when paying the worker (as SCHADS or the roster commitment may separately require) would have made the claim stand. Under 48 hours the two rules align (worker paid, claim allowed). **Requirement:** model worker-pay policy and claimability as two independent rule sets evaluated per cancellation, show the provider both outcomes — including forgone claimable revenue — at the moment of cancellation, and record the three claimability conditions as attestable fields. Also surface a pattern report: the NDIA monitors short-notice cancellation claiming as a fraud signal.

## 6. Platform registration exposure (s5A / s13D) — get legal advice

The Registration Rules define an **"NDIS digital platform"** as an online application/website/system operated to *facilitate the provision of supports under participants' plans* (s5A(1)); the Commission's gloss: main purpose is connecting participants to NDIS supports **and it processes payments from plan funds**. Registration for platform operators (group 0137) became **mandatory 1 July 2026**; existing unregistered operators had to apply by **1 Oct 2026**; from **1 Jan 2027**, s13D conditions require the platform to **verify worker screening clearances and display credentials, qualifications and banning-order status** for every person offering services through it.

PRTCAS's model — onboarding subcontractors, a job board connecting clients to them, invoicing through PRTCAS which retains 18% and remits — sits close to this definition. The SC-approval gate on job-board listings is a good safeguard but doesn't obviously take the model outside s5A. **Requirements:** (a) obtain legal advice on group 0137 exposure before launch; (b) build the s13D credential-display surface (screening state, quals, banning-order check) into subcontractor profiles now — it's cheap while the data model is young and required regardless if registration applies; (c) keep the 18%-retention payment flow auditable end-to-end.

## 7. Known conflicts with the main README — decide, don't drift

1. **Pricing model**: per-worker (README) vs per-active-participant (research recommendation — per-seat pricing punishes casual workforces and caused seat-lockout complaints against incumbents). Low per-worker price points blunt this; either works if chosen deliberately.
2. **AI posture**: "never surface AI" stands for UI; §4 adds the privacy-policy obligation behind it.
3. **Cancellation**: §5 above.
4. **Assist-style AI subscription**: README replaces the AI add-on with free BYO connect; the research argued a paid managed option serves tenants without AI accounts. Optional, not required.

## 8. Verify before build (unchanged from the research brief)

1. Support catalogue XLSX (ndis.gov.au) — literal per-item flags (NF2F, travel, cancellation, report) drive claim validation.
2. Live Bulk Payment Request template — 16 columns; the 2026-27 allied-health suffix change moved modifiers into item numbers with blank ClaimType.
3. **Securing Bill status** — if passed: 90-day claim window (1 Dec 2026), no fund rollover (Feb 2027), plan-management panel (Oct 2027), SC commissioning change (Jul 2028). Feature-flag all of it.
4. Funding-period defaults (quarterly; monthly SIL; up-front AT) — statutory hook is s33; NDIA page enumeration not found.
5. SCHADS rates vs the FWC pay guide (figures herein were secondary-sourced); super OTE base for sleepover allowances needs payroll-compliance signoff.
6. STP Phase 2 lodgement requires a certified sending service provider; NDIA Digital Partnership API access requires security certification — both are 6–12-month workstreams to start early.
7. RP monthly-report deadline day — Commissioner's form, configurable.

## Sources (primary)

NDIS (Provider Registration and Practice Standards) Rules 2018 — compilation F2026C00527 (1 Jul 2026) · NDIS (Incident Management and Reportable Incidents) Rules 2018 — F2018L00633 · NDIS (Restrictive Practices and Behaviour Support) Rules 2018 — F2018L00632 · NDIS (Practice Standards—Worker Screening) Rules 2018 — F2018L00887 · NDIS Pricing Schedule 2026-27 + PAPL 2025-26 v1.1 (ndis.gov.au) · NDIS Commission mandatory-registration hub · Privacy and Other Legislation Amendment Act 2024 / OAIC ADM guidance consultation · OAIC health-service-provider guidance.
