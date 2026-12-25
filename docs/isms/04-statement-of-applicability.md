# 04 — Statement of Applicability (SoA)

**Clause:** 6.1.3(d). **Owner:** [CONFIRM] · **Approved:** [CONFIRM date] · **Version:** 0.1 (draft, 2026-07-26).

The SoA lists every ISO/IEC 27001:2022 Annex A control, whether it applies to PRTCAS (scope in doc 01),
its implementation status, and the evidence/justification. Status derived from the
[2026-07-26 codebase audit](../security/iso-27001-codebase-audit-2026-07-26.md).

**Status key:** Implemented · Partial · Planned · Inherited (from Supabase/Vercel) · N/A (with
justification). "Applicable" = Y unless a justified exclusion.

## A.5 Organizational controls

| Ctrl | Title | Appl. | Status | Evidence / justification |
|------|-------|:----:|--------|--------------------------|
| 5.1 | Policies for information security | Y | Implemented | Doc 02 (this ISMS) [CONFIRM approval] |
| 5.2 | Roles & responsibilities | Y | Partial | Doc 01 §4, 02 §4; solo op |
| 5.3 | Segregation of duties | Y | Partial | Compensating control, doc 06 §5 (solo founder) |
| 5.4 | Management responsibilities | Y | Planned | Doc 06 (review cadence) [CONFIRM] |
| 5.5 | Contact with authorities | Y | Planned | OAIC/NDIS contacts — doc 05 §6 [CONFIRM] |
| 5.6 | Contact with special interest groups | Y | Partial | Supabase/security advisories; [CONFIRM] |
| 5.7 | Threat intelligence | Y | Planned | Supabase advisors + dependency scanning (R6) |
| 5.8 | Infosec in project management | Y | Partial | Security tests + audits per change |
| 5.9 | Inventory of assets | Y | Planned | Asset register [CONFIRM] — stack in doc 01 §3 |
| 5.10 | Acceptable use | Y | Planned | [CONFIRM] acceptable-use statement |
| 5.11 | Return of assets | Y | N/A→Planned | Solo op; applies if staff/contractors added |
| 5.12 | Classification of information | Y | Partial | PII vs operational; retention defaults in-app |
| 5.13 | Labelling of information | Y | Planned | [CONFIRM] |
| 5.14 | Information transfer | Y | Partial | TLS everywhere; usign e-sign; no transfer policy yet |
| 5.15 | Access control | Y | Implemented | RLS 324/324, 8 roles, auditor read-only; doc 08 |
| 5.16 | Identity management | Y | Implemented | Supabase Auth; doc 08 |
| 5.17 | Authentication information | Y | Partial | PBKDF2 PINs/OTPs; [CONFIRM] pin auth policy in config.toml |
| 5.18 | Access rights | Y | Partial | Role grants; periodic review [CONFIRM] doc 08 §4 |
| 5.19 | Infosec in supplier relationships | Y | Planned | Doc 09 |
| 5.20 | Supplier agreements | Y | Planned | DPAs — doc 09 [CONFIRM] |
| 5.21 | ICT supply-chain security | Y | Partial | Managed PaaS; dependency scanning (R6) |
| 5.22 | Monitoring supplier services | Y | Partial | Supabase/Vercel status; doc 09 |
| 5.23 | Cloud services security | Y | Implemented | Supabase (Sydney) + Vercel; doc 09 |
| 5.24 | Incident management planning | Y | Planned | Doc 05 [CONFIRM approval] |
| 5.25 | Assessment of events | Y | Planned | Doc 05 §3 |
| 5.26 | Response to incidents | Y | Planned | Doc 05 §4 |
| 5.27 | Learning from incidents | Y | Planned | Doc 05 §5 / doc 06 CAPA |
| 5.28 | Collection of evidence | Y | Partial | Append-only audit logs; doc 05 §4 |
| 5.29 | Infosec during disruption | Y | Partial | Restore drill; full BCP [CONFIRM] |
| 5.30 | ICT readiness for continuity | Y | Partial | `docs/RESTORE-DRILL.md`; RTO/RPO [CONFIRM] |
| 5.31 | Legal/statutory requirements | Y | Partial | Privacy Act, NDIS, ETA register — doc 09 §3 [CONFIRM] |
| 5.32 | Intellectual property | Y | Partial | Proprietary licence; [CONFIRM] |
| 5.33 | Protection of records | Y | Implemented | Immutable audit/usign logs; retention defaults |
| 5.34 | Privacy & PII protection | Y | Partial | PII encrypted; update Privacy Policy to APPs (audit 72) |
| 5.35 | Independent review | Y | Planned | Reports self-performed; commission third-party pentest |
| 5.36 | Compliance with policies | Y | Planned | Doc 06 (internal audit) |
| 5.37 | Documented operating procedures | Y | Partial | RESTORE-DRILL, PII_CUTOVER, proda-setup; central index [CONFIRM] |

## A.6 People controls

| Ctrl | Title | Appl. | Status | Evidence / justification |
|------|-------|:----:|--------|--------------------------|
| 6.1 | Screening | Y | Planned | Solo op; applies on first hire/contractor [CONFIRM] |
| 6.2 | Terms & conditions of employment | Y | Planned | [CONFIRM] — security clauses in contracts |
| 6.3 | Awareness, education, training | Y | Planned | [CONFIRM] founder awareness record |
| 6.4 | Disciplinary process | Y | Planned | [CONFIRM] |
| 6.5 | Responsibilities after termination | Y | Planned | [CONFIRM] |
| 6.6 | Confidentiality / NDA | Y | Planned | Add infosec/NDA clause to subcontractor template (audit) |
| 6.7 | Remote working | Y | Planned | Doc 08 endpoint + remote-work note [CONFIRM] |
| 6.8 | Event reporting | Y | Partial | Sentry + doc 05 |

## A.7 Physical controls

Physical security is **inherited** from Supabase (AWS ap-southeast-2) and Vercel data centres; PRTCAS
operates no data-centre infrastructure. Controls 7.1–7.6, 7.8, 7.11–7.14 are inherited (evidence:
provider SOC 2 / ISO 27001 attestations — doc 09 [CONFIRM obtained]). Solo-operator endpoint items:

| Ctrl | Title | Appl. | Status | Evidence / justification |
|------|-------|:----:|--------|--------------------------|
| 7.1–7.6, 7.8 | Perimeters, entry, offices, monitoring, environmental, secure areas, siting | Y | Inherited | Supabase/Vercel DC attestations (doc 09) |
| 7.7 | Clear desk / clear screen | Y | Planned | Solo-op screen-lock practice [CONFIRM] |
| 7.9 | Assets off-premises | Y | Planned | Dev laptop — encrypt disk + doc 08 |
| 7.10 | Storage media | Y | Inherited/Planned | Cloud storage; media disposal inherited |
| 7.11–7.13 | Utilities, cabling, maintenance | Y | Inherited | Provider DCs |
| 7.14 | Secure disposal / re-use | Y | Inherited | Provider media lifecycle; dev device wipe [CONFIRM] |

## A.8 Technological controls

| Ctrl | Title | Appl. | Status | Evidence / justification |
|------|-------|:----:|--------|--------------------------|
| 8.1 | User endpoint devices | Y | Planned | Dev endpoint policy + disk encryption [CONFIRM] |
| 8.2 | Privileged access rights | Y | Partial | platform_admin role; PAM procedure [CONFIRM] doc 08 |
| 8.3 | Information access restriction | Y | Implemented | RLS + role-gated RPCs; audit item 86 PASS |
| 8.4 | Access to source code | Y | Partial | Private GitHub repo; branch protection [CONFIRM] |
| 8.5 | Secure authentication | Y | Partial | Supabase Auth; **enforce MFA** + pin policy in config.toml |
| 8.6 | Capacity management | Y | Inherited | Supabase/Vercel managed scaling |
| 8.7 | Protection against malware | Y | Partial | Upload quarantine + AV adapter staged (R1) — **wire AV** |
| 8.8 | Technical vulnerability mgmt | Y | Partial | Dependabot + `npm audit` (high, prod deps) + Semgrep SAST in CI — `docs/security/ci-security-scanning.md`; enable Dependabot *alerts* in repo settings [CONFIRM] |
| 8.9 | Configuration management | Y | Partial | HSTS/CSP/headers; migrations; process doc [CONFIRM] |
| 8.10 | Information deletion | Y | Partial | Retention defaults; PII NULLed post-encrypt; policy [CONFIRM] |
| 8.11 | Data masking | Y | Implemented | Masked PII read columns (clients cutover) |
| 8.12 | Data leakage prevention | Y | Partial | Server-only decrypt; egress limited; formal DLP [CONFIRM] |
| 8.13 | Information backup | Y | Implemented | Supabase PITR + `docs/RESTORE-DRILL.md` |
| 8.14 | Redundancy of processing | Y | Inherited | Supabase/Vercel |
| 8.15 | Logging | Y | Implemented | Append-only audit_logs (migration `20260726170000`), usign/submission immutable |
| 8.16 | Monitoring activities | Y | Partial | Sentry app+edge + request-ID; alert thresholds [CONFIRM] |
| 8.17 | Clock synchronization | Y | Inherited | Cloud NTP; ISO-8601 timestamps |
| 8.18 | Privileged utility programs | Y | Inherited | Managed platform |
| 8.19 | Software install on operational systems | Y | Inherited | Managed PaaS; deploys via CI |
| 8.20 | Networks security | Y | Inherited | Supabase/Vercel network |
| 8.21 | Security of network services | Y | Inherited | TLS; provider network |
| 8.22 | Segregation of networks | Y | Inherited | Provider tenancy |
| 8.23 | Web filtering | Y | Partial→Planned | Outbound-link reputation not implemented (audit 101/109) |
| 8.24 | Use of cryptography | Y | Implemented | Doc 07; PII encrypted, Vault keys, TLS/HSTS |
| 8.25 | Secure development life cycle | Y | Partial | Tests + audits; written SDLC [CONFIRM] |
| 8.26 | Application security requirements | Y | Partial | Upload gate, RLS, input validation; audit 95–111 |
| 8.27 | Secure architecture & engineering | Y | Partial | Multi-tenant RLS, least privilege, fail-closed |
| 8.28 | Secure coding | Y | Partial | Patterns enforced; written standard [CONFIRM] |
| 8.29 | Security testing in dev/acceptance | Y | Partial | Semgrep SAST gate live; whole-schema security catalogue gate (`security_catalogue_gate_regression.sql`, #145) and cross-tenant SQL suites run in DB regression on each pull request's own migrations. Live Auth/Storage isolation suites have no runner until the Rust backend's isolation tests (test project retired 2026-12-25) [CONFIRM] |
| 8.30 | Outsourced development | Y | Planned | Prior contractor access; control doc [CONFIRM] |
| 8.31 | Separation of dev/test/prod | Y | Partial | Single Supabase project; add staging [CONFIRM] |
| 8.32 | Change management | Y | Implemented | 333 timestamped migrations, CHANGES.md, conventional commits |
| 8.33 | Test information | Y | Partial | Synthetic seeds; test-account pw de-credentialed (`20260726180000`) |
| 8.34 | Protection during audit testing | Y | Planned | [CONFIRM] read-only/minimised prod audit access |

## Summary

93 controls, all Applicable (no exclusions — a health-adjacent platform can justify none). Implemented:
~12; Partial: ~40; Planned: ~26; Inherited: ~15. The Planned/Partial items are the certification work —
tracked as risks in doc 03 and (for technical items) as staged commits from the audit.
