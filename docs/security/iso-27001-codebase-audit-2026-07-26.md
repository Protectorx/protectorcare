# ISO 27001 Codebase Audit — ProtectorCare / PRTCAS

**Date:** 2026-07-26 · **Scope:** full codebase + live DB (`vdvjthiuabourrnhmgjr`) + edge functions + CI/CD + repo docs · **Method:** static code review (grep/read across `src/`, `supabase/functions/`, `supabase/migrations/`, `.github/`), live DB introspection (RLS, grants, triggers, storage buckets, security advisors), and documentation inventory. Read-only; nothing changed.

## How to read this

ISO 27001 certification is ~20% technical controls and ~80% a documented management system (ISMS). This audit checks **111 items** the operator supplied. They fall into three buckets:

- **Code/DB/infra-verifiable (~30 items)** — audited for real below, with file:line / table evidence.
- **ISMS documentation/process (~65 items)** — there is no code to "check"; the question is whether the artifact exists. Inventoried below.
- **Physical / org / endpoint (~15 items)** — inherited from Supabase/Vercel or not applicable to a solo cloud operator; noted as such.

**Headline:** No *technical* clause failure blocks certification outright — RLS isolation, authorization, secret handling, and encryption are fundamentally sound. The genuine blocker is the **absent ISMS document layer** (no risk register, SoA, scope, infosec policy, internal-audit programme, or management review). The technical remediation list is short and mostly hardening.

Status legend: **PASS** (control present & effective) · **PARTIAL** (present but incomplete/weak) · **GAP** (absent, actionable) · **DOC** (documentation artifact missing — author it) · **INHERIT** (provided by Supabase/Vercel) · **N/A** (not applicable to solo cloud op).

---

## Tier 1 — Management-system clauses (1–9)

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 1 | Risk assessment/treatment + register (6.1) | **DOC** | No methodology or risk register anywhere in repo |
| 2 | Internal audit programme, independent (9.2) | **DOC** | Point-in-time security reports exist (`docs/security/*`) but no ISMS audit programme |
| 3 | Statement of Applicability (6.1.3) | **DOC** | No SoA |
| 4 | Management review (9.3) | **DOC** | None |
| 5 | ISMS scope (4.3) | **DOC** | None |
| 6 | Corrective-action/nonconformity (10.1) | **DOC** | Remediation tracked ad hoc; no CAPA process |
| 7 | Information-security policy (5.2) | **DOC** | No top-level infosec policy (customer PrivacyPolicy ≠ infosec policy) |
| 8 | Security objectives & measurement (6.2/9.1) | **DOC** | None |
| 9 | Competence/awareness evidence (7.2–7.3) | **DOC** | None |

Every core clause artifact is missing. This is the certification blocker.

---

## Tier 2 — Critical Annex A technical controls (10–19)

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 10 | RLS / cross-tenant isolation (A.8.3) | **PASS** | 324/324 public tables RLS-enabled, 0 disabled (live). `src/test/cross-tenant-rls.test.ts` asserts per-table isolation |
| 11 | SECURITY DEFINER RPC bypassing authz (A.8.2) | **PASS** | All 15 anon-executable definer fns reviewed: token/session-authorized, genuinely public, or self-check `auth.uid()`+role. None bypasses authz. `docs/security/security-definer-triage.md` |
| 12 | service_role key in client/git/logs (A.8.24) | **PASS** | No service_role key or JWT in `src/`/bundle; only publishable key client-side; no `.env` committed. Server keys via `Deno.env` only |
| 13 | Over-broad grants / least-privilege (A.8.2) | **PARTIAL** | anon DML down to **2** tables (July sweep held). But `authenticated` holds UPDATE/DELETE on `audit_logs`; anon has stray SELECT/TRUNCATE grants on `audit_logs` (unreachable via PostgREST but untidy) |
| 14 | Audit trail on sensitive ops (A.8.15) | **PASS** | `audit_logs` populated (~8k+ rows); e.g. `family_portal_update_health_record` writes an audit row per change |
| 15 | Key-management lifecycle (A.8.24) | **PARTIAL** | Keys in Vault, rotation pattern in `docs/PII_CUTOVER_RUNBOOK.md`; no formal lifecycle procedure. Referenced `RUNBOOK.md` rotation section absent |
| 16 | TLS/HSTS + headers, encryption at rest (A.8.24) | **PASS** | `vercel.json` HSTS 2yr+preload, CSP, X-Frame DENY, nosniff, Referrer-Policy, Permissions-Policy. PII encrypted at rest (Vault key). *Note:* CSP `script-src` allows `'unsafe-eval'`; two divergent CSPs (vercel.json=Stripe, index.html meta=Paddle) |
| 17 | Incident-response procedure (A.5.24–26) | **DOC** | README points to `RUNBOOK.md` incident playbooks — file does not exist |
| 18 | Breach-notification / NDB timelines (A.5.24) | **DOC** | Only a to-do in `OPERATIONAL_READINESS.md`; no NDB/OAIC process |
| 19 | Tamper-proof audit log (A.8.15) | **PARTIAL/GAP** | `usign_audit_events` + `submission_events` are truly append-only (no-mutate triggers, live-verified). **But `audit_logs` has NO immutability trigger and `authenticated` holds UPDATE/DELETE** — the general audit trail is mutable |

---

## Tier 3 — High (20–35)

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 20 | Secure SDLC policy (A.8.25) | **PARTIAL** | Security practised (reports, tests) but no documented lifecycle |
| 21 | Code review / branch protection (A.8.28) | **PARTIAL** | `.github/workflows/ci.yml` (lint/tsc/test/build on PR); no CODEOWNERS; branch protection is a GitHub setting (`CHANGES.md:16` = manual TODO) |
| 22 | Dependency/vuln scanning (A.8.8) | **GAP** | No Dependabot, CodeQL, `npm audit`, Snyk or Trivy anywhere |
| 23 | CVE remediation SLA (A.8.8) | **GAP** | No scanning → no surfacing/remediation pipeline |
| 24 | Dev/test/prod separation (A.8.31) | **PARTIAL** | Clean build-time env split; but single Supabase project ref (prod), no staging instance |
| 25 | Real PII in test data (A.8.33) | **PASS** | Seeds fully synthetic — `@example.com.au`/`.test` TLD, invented NDIS numbers, `is_demo_data:true`, prod-gated |
| 26 | PII/secrets in logs — Sentry (A.5.34) | **PARTIAL** | Frontend Sentry scrubs PII (`beforeSend`, no `sendDefaultPii`, replay masked). Edge Sentry has **no `beforeSend`**; several email fns `console.log` recipient emails + 1 unsubscribe token plaintext. No NDIS/medical/credential logged |
| 27 | Monitoring/alerting on anomalies (A.8.16) | **PARTIAL** | Sentry app+edge with request-ID correlation; no documented alert thresholds/review cadence |
| 28 | Vendor/sub-processor risk assessments (A.5.19–22) | **DOC** | None |
| 29 | Data-residency / offshore PII (A.5.23) | **PARTIAL** | `ap-southeast-2` asserted in checklist; no control doc |
| 30 | DPAs with processors (A.5.20) | **DOC** | None |
| 31 | Tested backups / PITR restore (A.8.13) | **PASS** | `docs/RESTORE-DRILL.md` — full dated quarterly PITR drill with verification. Strongest artifact in repo |
| 32 | Business-continuity/DR plan (A.5.29–30) | **DOC** | Referenced `disaster-recovery.md` absent; restore-drill covers data slice only |
| 33 | Change-management record (A.8.32) | **PASS** | 333 timestamped migrations, `CHANGES.md`, conventional commits |
| 34 | MFA on admin/root (A.8.5) | **GAP** | Supported by auth provider; **0 users enrolled**, not enforced |
| 35 | Hardening baseline; CORS (A.8.9) | **GAP** | Headers strong, but **CORS is `*` on ~77 of ~79 edge fns**; `PUBLIC_SITE_ORIGIN ?? "*"` fallback silently opens to `*` if env unset. Wildcard on **public** PII/session endpoints (`family-portal-chat`, `usign-*`, `worker-mobile-*`, `compliance-doc-download`) — only `family-verify`/`check-rate-updates` restrict origin |

---

## Tier 4 — Medium (36–49)

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 36 | Verbose errors / debug in prod (A.8.9) | **PASS** | No stack traces to client; sourcemaps off; client logs DEV-gated. Minor: `submit-proda-claims` echoes upstream gov error to staff |
| 37 | Configuration-management process (A.8.9) | **DOC** | Migrations+CI as practice; no process doc |
| 38 | Access provisioning/de-provisioning (A.5.16–18) | **DOC** | RBAC in product; no joiner/mover/leaver procedure |
| 39 | Periodic access review (A.5.18) | **DOC** | None |
| 40 | Cryptographic policy (A.8.24) | **DOC** | Algorithms in use documented; no policy. (Code: no hardcoded keys — PASS) |
| 41 | Asset inventory (A.5.9) | **DOC** | None |
| 42 | Information-classification scheme (A.5.12) | **DOC** | None |
| 43 | Data-retention/disposal (A.8.10) | **PARTIAL** | `ComplianceMapping.tsx` retention defaults (7yr) + PII disposal in runbook; no standalone policy |
| 44 | Secure-authentication policy (A.8.5) | **PARTIAL** | Client-side password rules (min8/upper/digit) only; **no `[auth]` block in `config.toml`** (policy = unversioned dashboard); primary login lockout is client-side fail-open. Worker-PIN lockout is real server-side |
| 45 | Network-controls doc (A.8.20–23) | **PARTIAL** | Header/HSTS notes; no network-controls doc |
| 46 | Threat-intelligence process (A.5.7) | **DOC** | None |
| 47 | Capacity/availability management (A.8.6) | **INHERIT** | Supabase/Vercel managed; no documented process |
| 48 | Clock synchronisation (A.8.17) | **INHERIT/PASS** | Cloud NTP; logs use ISO-8601 `now()` |
| 49 | Anti-malware on endpoints (A.8.7) | **DOC/N/A** | Operator endpoint concern; see uploads (97) for the app-relevant malware surface |

---

## Tier 5 — Lower + extended clauses (50–94)

| # | Item | Status | Note |
|---|------|--------|------|
| 50 | Device/endpoint policy (A.8.1) | **DOC** | None |
| 51 | Teleworking policy (A.6.7) | **DOC** | None |
| 52 | Physical security (A.7.x) | **INHERIT** | Supabase/Vercel DCs; document the inheritance |
| 53 | Supplier-agreement security clauses (A.5.20) | **PARTIAL** | `docs/legal/subcontractor-agreement-template.md` has compliance/indemnity but no infosec/confidentiality clauses |
| 54 | ICT continuity testing (A.5.30) | **PARTIAL** | Restore-drill only |
| 55 | Secure media disposal (A.7.10/A.8.10) | **INHERIT/DOC** | Cloud-inherited; document |
| 56 | Screen-lock/clear-desk (A.7.7) | **DOC** | Solo op; note compensating control |
| 57 | Segregation-of-duties compensating control (A.5.3) | **DOC** | Solo-founder gap needs explicit documented mitigation |
| 58 | Data-masking where feasible (A.8.11) | **PARTIAL** | Masked PII read columns exist (clients cutover); no masking policy |
| 59 | DLP consideration (A.8.12) | **DOC** | None |
| 60 | Source-code access control (A.8.4) | **PARTIAL** | Private repo; no documented access control |
| 61–67 | Context/leadership/doc-control/comms/measurement/resources (4.1–7.5) | **DOC** | All missing |
| 68 | Information-transfer rules (A.5.14) | **DOC** | Technical transfer exists; no policy |
| 69 | Identity-management process (A.5.16) | **DOC** | Supabase Auth in product; no process doc |
| 70 | Auth-info handling policy (A.5.17) | **PARTIAL** | README auth checklist = settings, not policy |
| 71 | IP/records-protection (A.5.32–33) | **DOC** | Retention defaults touch it; no control |
| 72 | Privacy/PII protection (A.5.34) | **PARTIAL** | Code strong (encrypted, server-side decrypt only). `PrivacyPolicy.tsx` cites GDPR/CCPA not AU Privacy Act/APPs — fix |
| 73 | Legal/statutory register (A.5.31) | **PARTIAL** | `ComplianceMapping.tsx` enumerates standards/regs; no consolidated register; ETA/NDIS Act uncovered |
| 74 | Independent security review (A.5.35) | **PARTIAL** | Security reports exist but self-performed; third-party pentest still a to-do |
| 75 | Documented operating procedures (A.5.37) | **PARTIAL** | Real runbooks (RESTORE-DRILL, PII_CUTOVER, proda-setup…); no managed complete set; `RUNBOOK.md` referenced but absent |
| 76–80 | HR security: screening/T&Cs/disciplinary/post-employment/NDA (A.6.1–6.6) | **DOC** | All missing; subcontractor template has no confidentiality/NDA clause |
| 81–84 | Physical/equipment/endpoint (A.7.2–8.1) | **INHERIT/DOC** | Cloud-inherited; document inheritance |
| 85 | Privileged-access management (A.8.2) | **PARTIAL** | RBAC (8 roles) + platform_admin; no PAM procedure |
| 86 | App-level access restriction (A.8.3) | **PASS** | RLS + role-gated RPCs enforce app-level restriction |
| 87 | Redundancy of processing (A.8.14) | **INHERIT** | Supabase/Vercel |
| 88 | Software-install control on prod (A.8.19) | **INHERIT** | Managed platform |
| 89 | Networks security/segregation (A.8.20–22) | **INHERIT** | Managed platform |
| 90 | Secure-coding standard (A.8.28) | **PARTIAL** | Patterns enforced in code/tests; no written standard |
| 91 | Security testing in dev/acceptance (A.8.29) | **PARTIAL** | Excellent security suite (cross-tenant RLS, definer-guard, storage isolation, auth lockouts) but the strong tests are **skipped in CI** (no test-DB secrets) |
| 92 | Outsourced-development control (A.8.30) | **DOC** | Prior contractor repo access; no control doc |
| 93 | Protection of test information (A.8.33) | **GAP** | `20260725120000_seed_prtcas_test_accounts.sql` commits a shared cleartext password (`PrtcasTest!2026`) via an **un-gated** migration into `auth.users` — on a single prod project this can materialize known-password logins in prod |
| 94 | Audit-of-operational-systems minimisation (A.8.34) | **DOC** | None |

---

## Tier 6 — Upload / file-handling attack surface (95–111)

The public claim-document intake (`submit-form` → `intake-uploads` → `check-claim`/`extract-receipt` → staff inbox) was audited end-to-end.

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 95 | Stored XSS via served file (A.8.26) | **PASS** | Private bucket + `createSignedUrl` on isolated `*.supabase.co` origin; forced server-side `contentType`; PDF/DOC/DOCX-only MIME allowlist |
| 96 | Public unauth intake w/ attachments (A.5.14) | **PARTIAL** | Honeypot + per-IP 10/hr + size caps + IP/UA/time logged; **no CAPTCHA**, IP basis (left-most XFF) spoofable |
| 97 | Malware in buckets redistributed (A.8.7) | **GAP** | **No AV scanning at all.** `scan_status` enum/column exist but are never written/read — dead scaffolding. File retrievable + streamed to AI the instant it lands |
| 98 | Blind/stored XSS in back-office (A.8.26) | **PASS** | SubmissionsInbox renders all user data via React (auto-escaped); no `dangerouslySetInnerHTML` on submission/filename/feedback paths |
| 99 | Malicious doc opened by staff (A.8.7) | **GAP** | Same root as 97 — no scan/quarantine before staff/AI open it |
| 100 | Form abused for cost exhaustion (A.8.6) | **PARTIAL** | Honeypot+rate-limit+size cap; no CAPTCHA/proof-of-work |
| 101 | Malicious/phishing URL via comms pipeline (A.8.23) | **GAP** | No URL-reputation check on outbound links |
| 102 | MIME-confusion / magic-byte bypass (A.8.26) | **PARTIAL/GAP** | Validation is **extension-only** (filename regex); file bytes never inspected. Mitigated for XSS by forced content-type + MIME allowlist, but macro/polyglot content passes if named `.pdf`/`.docx` |
| 103 | Public submission self-assigning tenant (A.8.3) | **PASS** | Tenant server-pinned to `is_platform` tenant; lands in neutral triage; no privileged RPC from anon path |
| 104 | No AV scan before retrievable (A.8.7) | **GAP** | Same as 97 |
| 105 | SVG/HTML served inline (A.8.9) | **PASS** | SVG/HTML cannot be stored (MIME allowlist); *nit:* PDFs open inline not forced-download |
| 106 | Zip/decompression bomb (A.8.6) | **PASS** | No archive decompression on upload path |
| 107 | Path-traversal filename (A.8.26) | **PASS** | Storage key is UUID-only; user filename stored as inert clamped field. *Finding:* `claim_file` path is client-injectable when no file is attached — should be server-set only |
| 108 | EXIF/metadata leakage (A.8.11) | **GAP (latent)** | No EXIF stripping; currently masked because image MIME isn't in the `intake-uploads` allowlist (also breaks image claim evidence) |
| 109 | URL-reputation on outbound comms (A.8.23) | **GAP** | None |
| 110 | Files served from app origin (A.8.9) | **PASS** | Served from isolated `*.supabase.co`, not app origin |
| 111 | Submission logging (IP/time/hash) (A.8.15) | **PARTIAL** | IP+UA+time recorded; **no file content hash** (no dedup/takedown/known-malware trace) |

**The one control that collapses most of Tier 6:** an AV-scan-on-upload + quarantine-until-clean gate (files stay in a pending state, unreadable by staff/AI, until scanned), plus forced-download serving, magic-byte validation, a stored SHA-256, and EXIF stripping when images are enabled. That single pipeline change neutralises 97/99/102/104/108/111 together.

---

## What is genuinely solid (do not re-litigate)

RLS on all 324 tables · every SECURITY DEFINER function guarded · no secret leaked to client/git · PII encrypted at rest, decrypted server-side only · all storage buckets private with signed-URL, isolated-origin access · React-escaped back-office (no stored XSS) · server-pinned neutral triage tenant · strong HTTP header baseline (HSTS/CSP/frame-deny) · `usign_audit_events`+`submission_events` truly append-only · synthetic test data · 333 ordered migrations + conventional commits + a real PITR restore drill · a strong (if CI-skipped) security test suite.

---

## Prioritised technical remediation (code-fixable)

**HIGH**
1. **AV-scan + quarantine gate on uploads** (97/99/102/104/108/111) — wire the dormant `scan_status`; hold files pending; forced-download; magic-byte check; store SHA-256.
2. **Lock CORS** (35) — replace `?? "*"` with fail-closed origin; restrict public PII/session endpoints to the allowlist pattern `family-verify` already uses.
3. **Make `audit_logs` append-only** (19) — add a no-mutate trigger; `REVOKE UPDATE, DELETE ON audit_logs FROM authenticated`; drop stray anon grants.
4. **Gate/rotate the committed test-account password** (93) — non-prod-only guard or randomize; never a known password reachable in prod.

**MEDIUM**
5. Edge Sentry `beforeSend` PII scrubber + stop logging recipient emails/token in the email pipeline (26).
6. Add Dependabot + `npm audit` + CodeQL to CI (22/23); wire test-DB secrets so the security suite actually gates merges (91).
7. Pin `[auth]` policy (min length, leaked-password, MFA) in `config.toml`; server-side login lockout (44/34).
8. `claim_file`/`plan_file` server-set only, never from client `fields` (107).

**LOW**
9. Forced-download serving + EXIF strip when images enabled (105/108); size/MIME caps on the open buckets (`files`, `compliance-docs`, `avatars`, `subcontractor-docs`).
10. Consolidate the two CSPs; drop `'unsafe-eval'` if Stripe.js permits (16). Fix `PrivacyPolicy.tsx` to cite AU Privacy Act/APPs (72).

## The actual certification blocker

~40 items are **DOC** — the ISMS document layer doesn't exist (risk register, SoA, scope, infosec policy, internal-audit programme, management review, IR/breach procedures, HR/supplier clauses). This is authoring work, not code. The repo has strong *evidence* to cite (restore drill, PII runbook, security reports, header baseline, this audit) — it needs the governance documents that reference that evidence.
