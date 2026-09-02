# Integration Architecture — Ports, Adapters & the Public API

**Companion to `README-ADDENDUM-regulatory.md` and `engine/rates.js`. Additive — changes nothing in existing designs.** Written 22 Aug 2026, failure-mode-first. Reference implementation of the admin surface: `modernist-ports/api-adapters.html`.

The question this answers: *when a third party wants to talk to us, or we want to talk to a third party, what is the structure?* Answer: **hexagonal (ports-and-adapters)**. The core owns canonical models and rules (`engine/rates.js` is the first canonical module); every external system sits behind a **port** (a stable internal interface) with one **adapter** per vendor. Nothing from a partner enters the core unvalidated, and no provider shape ever leaks into the domain model.

---

## 1. The port map

| Port | Direction | Adapters (planned/known) | Technique |
|---|---|---|---|
| **Claims** | out | NDIA via **aggregator/digital partner** (verified: no direct developer access); BPR CSV file adapter (works today) | File-based now; aggregator API later. PRODA B2B device keys, per-tenant credential isolation |
| **Payroll** | out | Native pay-run; Employment Hero / KeyPay / Xero Payroll export carrying the SCHADS interpretation | Signed export files + API where offered |
| **STP** | out | ATO via registered **SSP** (verified: DSP-OSF questionnaire or SSP route) | SSP API |
| **Accounting** | out | Xero, MYOB, QuickBooks | OAuth2 authorization-code, per-tenant tokens |
| **AI / automation** | in+out | BYO API key / MCP endpoint; subscribed managed AI | MCP + REST; ADM register entry auto-created |
| **Clinical bookings** | out | HotDoc, HealthEngine, clinic PMSs (Cliniko/Splose/Halaxy) | **Tiered — see §3** |
| **Public API** | in | Anyone adapting to *us* | REST + webhooks, OAuth2 client-credentials — §4 |
| **Platform MCP** | in | Tenants' AI agents acting on the platform | MCP server exposing scoped tools — §4.4 |

Every adapter implements the same lifecycle contract: `capabilities() → connect() → healthcheck() → operations → disconnect()`, with per-tenant credentials, circuit breaker, and an observability row (success rate, latency, retry count, token health) feeding the adapter registry UI.

## 2. What research established about HotDoc & HealthEngine

Both are **patient-facing booking layers over the clinic's practice-management system** — the PMS appointment book is the source of truth; HotDoc/HealthEngine read availability from it and write bookings into it. HotDoc integrates with Best Practice, Cliniko, Core Practice, Praktika and others, and offers embeddable **widgets** and its app/website as the booking surfaces — no published public third-party booking API. HealthEngine likewise integrates at the PMS layer (Best Practice, MedicalDirector, Coreplus, Gentu, Xestro, PracSuite) and its programmatic access is **partnership-gated** (its pharmacy rollout was a negotiated partnership, not self-serve). Design consequence: **plan for a partner agreement, not a self-serve key** — and don't make either the only path.

## 3. Clinical-bookings port — tiered adapter strategy

One port (`BookingPort`: `searchProviders`, `getAvailability`, `createBooking`, `cancelBooking`, `onBookingChanged`), three adapter tiers, chosen **per clinic** by capability detection:

- **Tier A — true API adapters (build first).** Many allied-health clinics the NDIS cares about (physio, psych, hydro, speech, OT) run cloud PMSs with real public APIs — Cliniko, Splose, Halaxy. A clinic connects by granting a key/OAuth: we search availability and create bookings directly in their appointment book, with webhooks back. This delivers the user story *today* without waiting on anyone's partnership team.
- **Tier B — partner adapters (HotDoc, HealthEngine).** Build the adapter behind the same interface; activate when a partner agreement grants API access. Until then their clinics fall through to Tier C. Commercial note: approach both — the NDIS-participant booking volume is an acquisition story for them.
- **Tier C — assisted deep-link handoff (universal fallback).** For any clinic: we hold the directory entry, deep-link the coordinator/participant into the clinic's HotDoc/HealthEngine/website booking page, and create a **provisional appointment** in our calendar. State machine: `draft → handed_off → confirmed | expired`. Confirmation lands by user tap ("booked it"), forwarded confirmation-email parse, or manual entry; `handed_off` items nag at 24/48h and expire at 7 days. Never silently assume a handoff became a booking.

**NDIS context travels with every booking** regardless of tier: participant, plan/funding line (therapy items, 15_xxx), consent record, transport/travel implications (therapist travel claims at 50%), NF2F flags, and — for plan-managed participants — who gets the clinic's invoice. A booking without a funding line is allowed but flagged `unfunded`.

### 3.1 In-profile booking → auto escort shift

The coordinator books **from inside the participant's profile**, so the flow starts with context: the care team panel supplies the **treating practitioner** per discipline (treating GP, treating physio…), and availability search surfaces that practitioner's slots first (starred), with any-practitioner as fallback — no phone call to the clinic in Tier A, provisional handoff otherwise.

Booking an appointment with "assign a support worker to attend" (default ON) auto-generates a **linked escort shift**:

- **Window:** `shift.start = appointment.start − travel_lead` (default **30 min**, configurable per participant/clinic distance) and `shift.end = appointment.end + return_travel` (default 30 min). The lead is travel *with* the participant from home to clinic — support delivery (transport), fully claimable, distinct from the worker's own provider-travel to the pickup which is capped at 30 min in MMM 1–3.
- **Worker matching:** screening state is a hard filter ahead of availability (expired = not offered, consistent with §3 of the README addendum); then participant preference/history, skills, and cost.
- **Cost preview at booking time:** SCHADS **disability minimum engagement (2 h)** — a 1:45 escort shift still pays 2:00, and the margin preview must price the paid hours, not the rostered hours; **broken-shift allowance** ($21.81/$28.87) when the escort is a worker's second engagement that day; on-costs. Revenue: support hours at the applicable rate window + non-labour travel at $0.99/km. Surfacing the min-engagement gap invites the fix — extend the visit with claimable community-access support instead of paying idle time.
- **Lifecycle coupling — clinic cancellation state machine:** appointment and shift are linked records; a clinic cancel/move (webhook or poll) drives `shift: assigned → cancelled_by_clinic`. Three things happen atomically: (1) the shift **disappears from the worker's roster** (they get a notification, not a ghost shift); (2) **payability is evaluated** against the notice window — inside it, a `cancelled_shift` **pay item flows to payroll** carrying the SCHADS interpretation (minimum-engagement hours × classification rate, e.g. 2:00 × casual L2.1 = $90.55 wage / $104.13 loaded), so the obligation survives to the payslip even though the shift is gone; (3) the freed window enters the **fill pool** — the worker is redeployable, per SCHADS's client-cancellation alternative of providing make-up work instead of paying idle. If a fill shift covering the window is accepted, it **supersedes the pay item** (worker paid for worked time, hours claim as delivered support, no double-pay); the audit trail preserves the chain `cancelled shift → pay item → fill shift`. §5 of the README addendum governs the participant-side claimability separately. Tier-C handoffs fire the escort-shift prompt only when the provisional booking is confirmed. *Verify note: confirm exact SCHADS cl. 25.5 make-up-time window and part-time/casual scope during the pay-guide check already on the human-steps list.*
- The worker sees the escort shift in the worker app with the appointment card (clinic address, practitioner, appointment time inside the shift window).

### Failure catalogue (bookings)
Double-booking (same slot taken between search and create) → treat `createBooking` 409 as normal flow, re-search, never retry blindly. Stale availability cache → TTL ≤ 60s, re-validate at booking time. Cancelled-at-clinic drift → poll/webhook reconcile daily; a clinic-side cancellation raises a task, never a silent calendar delete. Tier-C ghost bookings → the `handed_off` expiry above. PII: booking payloads carry health information — log request ids and status, never payloads.

## 4. The public API (they adapt to us)

- **Auth:** OAuth2 client-credentials per tenant integration; scoped tokens (`roster:read`, `claims:write`, `bookings:write`…); per-tenant keys revocable in the admin surface. Secrets shown once, stored hashed.
- **Shape:** REST, versioned path (`/v1/`), cursor pagination, RFC 7807 error bodies mapping our internal exception taxonomy.
- **Idempotency:** `Idempotency-Key` header honoured on every POST; duplicate key returns the original result. Non-negotiable on anything that moves money or creates shifts/claims.
- **Webhooks out:** `shift.completed`, `timesheet.approved`, `claim.submitted`, `claim.rejected`, `incident.reported`, `booking.confirmed`, `screening.expiring`. HMAC-SHA256 signed (`X-Signature`, timestamp + nonce, 5-min replay window), at-least-once delivery, exponential backoff to 24h, per-endpoint circuit breaker, redelivery console in the admin UI.
- **Rate limits:** per-token, 429 + `Retry-After`; documented.
- **Sandbox:** every tenant gets a sandbox key against seeded fake data — a partner should never test against live participants.
- **4.4 Platform MCP server:** the same scoped operations exposed as MCP tools so a tenant's AI can act on the platform ("book Maria a physio slot Thursday") under the tenant's scopes, with every AI-driven action written to the ADM register (APP 1 disclosure stays auto-generated). Aligns with the House amendment: human review gates any state-changing AI action.

## 5. Sequencing

1. **Now (design-set):** adapter registry + booking flow surface (`api-adapters.html`), this spec.
2. **Build phase 1:** public API core (auth, idempotency, webhooks, sandbox) + Tier A booking adapter (Cliniko first — largest allied-health footprint, open API) + Tier C handoff.
3. **Build phase 2:** accounting + payroll adapters; platform MCP server.
4. **Parallel, long-lead:** NDIA aggregator relationship, ATO SSP selection, HotDoc/HealthEngine partnership conversations (Tier B).

## 6. Verify before build

1. Cliniko / Splose / Halaxy API docs — confirm availability-search + booking-create endpoints, OAuth model, webhook events, rate limits (all self-serve docs; 30-minute read each).
2. HotDoc & HealthEngine partnership contacts — commercial conversation, not engineering.
3. Confirm consent model with legal: booking on a participant's behalf discloses NDIS status to the clinic — needs recorded consent per booking or standing consent per provider relationship.
4. PMS adapters handle clinic-side PII differently per vendor — DPA/BAA-equivalent review per adapter before production.

**Sources:** HotDoc product catalogue + support articles (Best Practice/Cliniko/Core Practice/Praktika configuration guides, widget docs); HealthEngine practice-solutions + support pages (MedicalDirector, Best Practice, Coreplus, Gentu, Xestro, PracSuite integrations); prior verified findings in `VERIFICATION-STATUS.md` (NDIA aggregator-only API access, ATO DSP-OSF/SSP requirement).
