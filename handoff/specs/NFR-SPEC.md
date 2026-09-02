# Non-Functional Requirements — Tenancy, Audit, Resilience, Security

**Companion to `DATA-MODEL.md` and `RBAC-MATRIX.md`.** These are build requirements, not aspirations; each has an acceptance test a coder can automate.

## 1. Tenancy isolation

- **RLS-first:** every tenant table has `tenant_id NOT NULL` and a row-level-security policy keyed to the session's tenant claim. The app layer adds convenience filtering; **the database is the boundary**. Acceptance: an integration test suite that, for every table, attempts cross-tenant read/write with a foreign tenant's JWT and asserts zero rows / permission error.
- **No SECURITY DEFINER escape hatches:** functions exposed via PostgREST run as invoker; any definer function must be in a non-exposed schema with an explicit justification comment. Acceptance: CI check that the exposed schema contains no SECURITY DEFINER functions; security advisors report zero WARN on definer/RLS classes. (This is remediation of a known live finding — treat as release-blocking.)
- **External grants** (`external_grant`) are the only cross-boundary read path (coordinator/PM/auditor); they are time-boxed (auditor default 30 days), participant-enumerated, and revocation takes effect ≤60 s (token invalidation).
- **Global reference data** (schads_rates, ndis_price_list) is read-only to tenants and versioned by effective date — never duplicated per tenant.
- Per-tenant encryption context for stored credentials (`adapter_connection.credentials_ref`, PRODA device keys): envelope encryption, tenant-scoped data keys, keys never in application logs or client payloads.

## 2. Audit log

- **One append-only `audit_log`**: actor (user/api_client/system-rule), `via_ai` flag, action, entity ref, before/after hashes (not full payloads for PII-heavy rows), tenant_id, reason (required for break-glass and force paths), request id. Insert-only at the DB grant level; no UPDATE/DELETE privilege exists for any role including migrations user (schema changes via separate migration role).
- **Tamper evidence:** per-tenant hash chain (each entry stores `prev_hash`; nightly anchor of the head hash into cold storage). Acceptance: verification job replays the chain and alerts on break.
- **Coverage:** every state transition on the money spine (shift → timesheet → pay_item → claim_line → remittance), every hard-gate denial (screening block attempts are themselves audit events), every policy/rule_version change, every exception resolution, every external grant issue/use, every platform_op cross-tenant read.
- Audit reads: tenant_owner + auditor (their grant window) + platform_op; never writable, never purgeable inside retention.

## 3. Retention & destruction

- `retention_class` on documents/records drives schedule: incidents, complaints, RP, screening, claim-related records — **7 years** (statutory, live since 27 Aug 2026); worker records 7 years post-employment; general operational per policy.
- Destruction is a scheduled, legal-hold-aware job producing its own audit entries; **no interactive delete of retention-classed data exists in any UI or API**. Legal hold flag freezes destruction per entity subtree.
- Data export: tenant offboarding produces a complete, documented export (JSON + files) within 30 days; participant access requests (APP 12) served from the same machinery.

## 4. Availability, performance, DR

- **Targets (initial, tenant-facing):** 99.5% monthly for the app; the worker app is **offline-first** — check-in/out, notes, sleepover logging queue locally and sync, so field operation tolerates total backend outage (this is the real availability story for care delivery).
- **Performance budgets:** roster board interactions < 200 ms server time at 500 workers/2,000 shifts-week; claim batch generation (5,000 lines) < 60 s; ops-inbox query < 300 ms; booking availability fan-out < 3 s with per-adapter 2 s timeout + partial results.
- **RPO ≤ 15 min / RTO ≤ 4 h:** PITR-capable backups, daily full + WAL; quarterly restore drill into an isolated project with checksum comparison — a backup that hasn't been restored is a hope, not a backup. DR runbook lives with the on-call docs.
- **Degradation order under stress:** claims/payroll batch jobs pause before interactive rostering; adapters trip circuit breakers independently (one dead partner never queues-up the core).
- Deadline jobs (incident clocks, screening expiries, funding-period opens, webhook retries) run on a scheduler with missed-tick detection — a silent scheduler failure is itself a statutory risk; alert if any clock tick is > 5 min late.

## 5. Security baseline

- TLS 1.2+ everywhere; HSTS; data at rest encrypted (provider default) + envelope encryption for credential/secret columns (§1).
- Secrets: API client secrets and webhook secrets stored hashed (argon2id); shown once; PRODA/adapter credentials in the encrypted store, rotated on schedule; nothing secret in logs, URLs, or error bodies.
- AuthN: OIDC for humans (MFA required for owner/ops_admin/hr_admin; step-up prompt before pay-run commit and claim-batch export); OAuth2 client-credentials for machines; worker app device-bound refresh tokens with remote revoke.
- Input rule: parse, don't trust — every boundary payload (API, webhooks in, adapter responses, uploaded documents/OCR) schema-validated before touching the domain; file uploads virus-scanned, content-type pinned, served from a no-script origin.
- Headers/CSP on all web surfaces; no third-party scripts on tenant-data pages.
- **Data residency: all primary data and backups in Australian regions.** Sub-processors documented; health-information handling per APPs (every tenant is an APP entity — platform provides the controls).
- Vulnerability management: dependency scanning in CI; annual external pen test — required anyway for the NDIA aggregator/ISO 27001 track, so budget it once; ISO 27001 SoA exists (`ProtectorCare_ISO27001_SoA.xlsx`) — keep controls traceable to it.
- Incident response (security): 30-day NDB assessment clock modelled like other statutory clocks — a suspected eligible data breach raises a statutory-severity exception with its own timer.

## 6. Observability

- Per-integration dashboards (success rate, latency percentiles, retry rate, circuit state, token-refresh health, webhook lag, reconciliation deltas) — an integration you can't see fails silently into participant harm.
- Product honesty metrics from OPS-INBOX-SPEC §5 (STP rate, touches-per-claim, $ at risk, median clear time) are first-class, not an afterthought.
- Error tracking with tenant + request id correlation; PII scrubbing in events; statutory-clock and pay-run jobs page a human on failure, everything else alerts async.

## 7. Acceptance summary (CI gates)

1. Cross-tenant RLS fuzz suite green on every table.
2. Zero exposed SECURITY DEFINER; advisors clean.
3. Audit-chain verification job green; audit grants prove insert-only.
4. Engine parity: `engine/rates.js` values == reference-table query.
5. Restore drill evidence ≤ 90 days old.
6. Screening-gate DB trigger test: assignment attempt with expired clearance fails at the database even with app checks removed.
7. Idempotency test: duplicate `Idempotency-Key` on every POST returns the original result, never a double effect.
