# 03 — Risk Methodology, Register & Objectives

**Clauses:** 6.1.1–6.1.3, 6.2, 8.2, 8.3, 9.1. **Owner:** [CONFIRM] · **Approved:** [CONFIRM date] · **Review:** quarterly + on major change.

## 1. Methodology (6.1.2)

Risks are identified against the assets and processes in scope (doc 01) and the Annex A control set
(doc 04). Each risk is scored **Likelihood (1–5) × Impact (1–5) = Rating (1–25)**.

- **Impact** weights participant-data confidentiality and safety highest (health-adjacent PII, NDB
  exposure), then availability and integrity of claiming/records.
- **Likelihood** considers the control state today (from the codebase audit) and the threat.

**Risk acceptance criteria:** Rating ≥15 (High) must be treated before/at go-to-certification. 8–12
(Medium) requires a treatment plan with an owner and date. ≤6 (Low) may be accepted with rationale by
the ISMS owner. All acceptances are recorded here.

## 2. Treatment options (6.1.3)

Treat (apply/strengthen a control), Transfer (contract/insurance), Avoid (stop the activity), or Accept
(document rationale). Selected controls are recorded in the Statement of Applicability (doc 04).

## 3. Risk register (seeded from the 2026-07-26 codebase audit)

Ratings are pre-treatment. "Treatment" cites the fix; "Residual" is the expected rating once applied.
[CONFIRM ownership + target dates.]

| ID | Risk | L | I | Rating | Treatment | Residual | Status |
|----|------|---|---|--------|-----------|----------|--------|
| R1 | Malware/zero-day in an uploaded claim/plan document reaches staff/AI (no AV scanning) | 3 | 5 | 15 High | Quarantine-until-scanned gate + AV provider (staged commit `0c1b665`) | 4 | Treatment staged; **apply + wire AV** |
| R2 | General `audit_logs` tampered/deleted (was mutable by authenticated) | 2 | 4 | 8 Med | Append-only trigger + grant revoke (migration `20260726170000`) | 3 | Treatment staged; apply |
| R3 | Known/committed test-account password usable on prod | 3 | 4 | 12 Med | De-credential seed + rotate live pw (`20260726180000`) + MFA | 3 | Treatment staged; apply + rotate |
| R4 | Cross-tenant data exposure via RLS/definer flaw | 2 | 5 | 10 Med | 324/324 RLS + definer triage + cross-tenant test suite | 4 | Controlled; keep tests gating |
| R5 | Participant PII disclosed (at rest / in transit / in logs) | 2 | 5 | 10 Med | PII encrypted at rest, TLS/HSTS, frontend Sentry scrub | 4 | Controlled; add edge Sentry scrubber (audit item 26) |
| R6 | No dependency/CVE scanning → unpatched vulnerable dependency | 3 | 3 | 9 Med | Dependabot + `audit-ci` (high, prod) + Semgrep SAST in CI (CodeQL needs GHAS on private repo) — `docs/security/ci-security-scanning.md` | 3 | Treated 2026-07-29; enable Dependabot *alerts* in settings [CONFIRM] |
| R7 | Admin account compromise (no MFA enrolled) | 2 | 5 | 10 Med | Enforce MFA on admin/platform accounts; leaked-password protection | 3 | **Open (dashboard)** |
| R8 | Wildcard CORS on public endpoints | 2 | 3 | 6 Low | Fail-closed origin on sensitive public endpoints (`bfdddda`); bearer-token model limits risk | 3 | Partly treated; sweep remainder |
| R9 | Data loss / unrecoverable outage | 2 | 5 | 10 Med | Supabase PITR + quarterly restore drill (`docs/RESTORE-DRILL.md`) | 4 | Controlled; extend to full DR plan |
| R10 | Solo-operator concentration of duties (no segregation) | 3 | 3 | 9 Med | Compensating controls (doc 06 §5) | 4 | Documented |
| R11 | Sub-processor breach / no DPA on file | 2 | 4 | 8 Med | Supplier register + DPAs (doc 09) | 4 | **Open** |
| R12 | Security invariants regress unnoticed (strong tests skipped in CI) | 3 | 4 | 12 Med | Whole-schema security catalogue gate (`security_catalogue_gate_regression.sql`, #145) and the cross-tenant SQL suites, run by DB regression on the database built from each pull request's own migrations | 4 | SQL-suite gate merged 2026-12-23; old test-project gate retired 2026-12-25. Live Auth/Storage isolation suites have no runner until the Rust backend's isolation tests; **mark DB regression required** once the plan allows |
| R13 | Known dependency high (react-router `deserializeErrors`, `GHSA-337j-9hxr-rhxg`) unremediated | 2 | 3 | 6 Low | Not reachable (client-only SPA, no SSR hydration); allowlisted in `audit-ci.jsonc`; real fix = react-router v6→v7 upgrade | 2 | Accepted + tracked; do RR7 upgrade then de-allowlist |

## 4. Risk assessment process (8.2 / 8.3)

The ISMS owner re-runs this assessment quarterly and whenever a major feature, dependency, or
regulatory change lands. New findings (e.g. from `get_advisors`, incidents, or the next audit) are
added here with an ID, scored, and treated.

## 5. Security objectives & measurement (6.2 / 9.1)

| Objective | Metric | Target | Source |
|-----------|--------|--------|--------|
| Zero cross-tenant exposure | Failed cross-tenant test cases | 0 | `src/test/cross-tenant-rls.test.ts` in CI |
| No new anon-executable definer functions | Supabase security advisors (definer class) | no new WARN | `get_advisors` review each release |
| Uploads scanned before access | % served files with scan_status='clean' | 100% | `upload_scans` |
| Timely breach handling | Time-to-assess a suspected breach | ≤ NDB requirement | Incident log (doc 05) |
| Recoverability | Restore drill pass | Quarterly pass | `docs/RESTORE-DRILL.md` |
| Dependency hygiene | Open high/critical CVEs | 0 unremediated > SLA | CI scanning (R6) |

Measurements are reviewed at each management review (doc 06).
