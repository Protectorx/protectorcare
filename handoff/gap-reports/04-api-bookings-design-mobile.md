# Gap report 4/4 — public API, bookings, adapters, design system, flags, worker mobile

Produced 2 Sep 2026 by read-only codebase sweep against HANDOFF.md §1/§3/§5, INTEGRATION-ARCHITECTURE.

## 1. Public API — ABSENT (scattered primitives only)

- **No /v1/ third-party API, no OAuth2 client-credentials issuer.** All OAuth in repo is the app as
  CLIENT (Xero/MYOB/QBO/PRODA), never as an authorization server.
- **api_keys is decorative**: table + UI exist; key generated CLIENT-SIDE with Math.random(),
  SHA-256'd in browser; `key_hash` written in 2 places, **read nowhere** — no middleware, no scopes.
- **webhook_endpoints is a config-only shell**: 10 hardcoded event names, whsec_ secret minted —
  **nothing ever reads the table**. No dispatcher, no deliveries log, no HMAC signing out, no
  redelivery. (dlq-processor's retry ladder serves agent-triggers, not webhooks.)
  → Two shipped UIs promise behaviour that doesn't exist (Webhooks.tsx, ApiKeys.tsx).
- **Idempotency: PARTIAL** — body-level convention + DB unique constraints (payments, super,
  sms/email, funding 23505); no Idempotency-Key header handling, no replay store.
- **Sandbox: PARTIAL** — is_demo_data flag + Stripe test-mode banner; no tenant sandbox environment.
- **MCP: EXISTS but INVERSE** — tenant_ai_connections is BYO-AI (platform as MCP/LLM client;
  mcp_endpoint treated as OpenAI-compatible base URL, no real MCP protocol). No MCP SERVER
  exposing platform tools. Crypto/RLS on the connection table is strong — preserve.

## 2. Clinical bookings — ABSENT

- `bookings` table is a CRM lead-capture calendar (no client_id/practitioner/clinic/linked shift).
- Cliniko/Splose/Halaxy/HotDoc/HealthEngine: zero code matches. No adapter interface, no Tier C
  handoff state machine.
- Escort shifts: zero matches for "escort"; client_shifts has no appointment linkage.
- Care team: clinical baseline models a single free-text GP; no practitioners table, no
  discipline enum, no treating-practitioner-per-discipline.

## 3. Accounting/payroll adapters — PARTIAL

- **Works (narrow)**: Xero/MYOB/QBO one-directional draft ACCREC invoice push + status pull;
  per-tenant OAuth connections (server-only tokens — plaintext columns, vault hardening is a
  flagged follow-up); CSV fallback (xero-export.ts, fail-closed).
- **Blockers**: provider client id/secret env vars unset (.env.example has none); accounting is
  invisible to integration_status/IntegrationStatus page (postdates it).
- **STP lodgement: ABSENT** (disclaimers only). SuperStream is genuinely built (submit-super-batch,
  idempotent) — super ≠ STP.
- Employment Hero/KeyPay/ABA bank file: ABSENT. Payroll fully in-house.

## 4. Design system — Tailwind+shadcn, well tokenized for colour, NOT for geometry

- 48 shadcn primitives; HSL-variable tokens for all semantic colours; --radius 0.5rem; IBM Plex;
  current identity warm-grey + teal.
- Modernist DS delta: Archivo 800, accent #ec3013 (+accent-2 #e15b47, accent-text #ae1800),
  radius 0, **2px dividers (no border-width token exists — shadcn primitives hardcode 1px)**,
  hex/color-mix vs HSL-triplet format mismatch, inverted surface elevation, mono-accent severity
  model vs 4 semantic colours.
- Token hygiene: ~4,493 semantic usages vs 712 hardcoded palette classes (94 files) + 38 raw hex.
- **Recommendation: second token set + scoped src/components/ui-modernist/ primitive layer for NEW
  surfaces; do not mutate the global theme under 100+ existing pages.**

## 5. Feature flags — PARTIAL

- Three solid per-tenant entitlement layers (plan/max_modules; tenant_modules with transitive
  dependency resolution; tenant_capabilities care segments).
- **No generic flag service, and NO date-conditional behaviour gating** — effective_from exists
  only on rates tables. The regulatory calendar (1 Oct / 1 Dec / 10 Dec 2026, 1 Jan / 1 Feb 2027)
  has no mechanism to flip behaviour on a date. Generalise the schads_pay_rates pattern.

## 6. Worker mobile — PARTIAL; two parallel surfaces with disjoint guarantees

- **Surface A `/m/` PWA (the field app): thin.** PIN auth, clock in/out RPC stores GPS
  UNVALIDATED (may be NULL, "best-effort... never blocks"), **no geofence check in the RPC, no
  offline support** (direct rpc call fails without signal).
- **Surface B WorkerPortal.tsx (web): full.** 17 tabs; geofence HARD-BLOCKS check-in (engine
  fails open only when client has no coords); compliance-doc hard block; offline sync engine
  (1,113 lines: dependency-cycle detection, chunked flush) wired in via enqueueWrite.
- **Highest-leverage fix: port geofence + offline from B into A — existing code, not new code.**
- Sleepover: is_sleepover flag + $62.87 allowance flow to pay (regression-tested); **live active-
  period start/stop logging ABSENT** — currently reconstructed from a boolean, which the handoff
  explicitly forbids (drives pay AND claims).

## Highest-leverage gaps

1. /m/ PWA lacks geofence + offline that already exist in the web portal — port, don't write.
2. Webhooks.tsx + ApiKeys.tsx ship dead promises — wire or gate behind integration_status planned.
3. No date-conditional gating despite five dated regulatory behaviour changes.
