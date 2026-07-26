# PRTCAS ISMS — Information Security Management System

This folder is the documented ISMS for ProtectorCare / PRTCAS, structured to ISO/IEC 27001:2022. It
turns the platform's strong *technical* controls (RLS, encryption, audit logging, restore drills, the
[2026-07-26 codebase audit](../security/iso-27001-codebase-audit-2026-07-26.md)) into the
*management-system* evidence a certification auditor requires.

> **Status: DRAFT for operator review.** These documents were authored from the codebase, live database,
> and existing runbooks. Anything a human must own — approvals, dates, sign-offs, risk-acceptance
> decisions — is marked **[CONFIRM]**. Nothing here is a substitute for the operator (the ISMS owner)
> reading, editing, approving, and dating each document. An ISMS is only real once it is *operated*:
> reviews held, risks treated, evidence retained.

## Documents

| # | Document | ISO clauses covered |
|---|----------|---------------------|
| 01 | [ISMS Scope & Context](01-isms-scope-and-context.md) | 4.1, 4.2, 4.3, 5.1 |
| 02 | [Information Security Policy](02-information-security-policy.md) | 5.2, 5.3, 7.4, A.5.1 |
| 03 | [Risk Methodology, Register & Objectives](03-risk-methodology-and-register.md) | 6.1.1–6.1.3, 6.2, 8.2, 8.3, 9.1 |
| 04 | [Statement of Applicability](04-statement-of-applicability.md) | 6.1.3 |
| 05 | [Incident Response & Breach Notification](05-incident-response-and-breach-notification.md) | A.5.24–5.28, NDB (Privacy Act), NDIS |
| 06 | [ISMS Operation: audit, review, improvement, people](06-isms-operation.md) | 7.1–7.5, 9.2, 9.3, 10.1, 10.2, A.5.3, A.6.x |
| 07 | [Cryptographic & Key-Management Policy](07-cryptographic-policy.md) | A.8.24 |
| 08 | [Access Control Policy](08-access-control-policy.md) | A.5.15–5.18, A.8.2–8.5 |
| 09 | [Supplier & Data-Processing Register](09-supplier-and-dpa-register.md) | A.5.19–5.23, A.5.31 |

## How the ISMS hangs together

Context (01) → Policy (02) → Risk assessment against Annex A produces the Risk Register (03) → the
Statement of Applicability (04) records which controls apply and their status → operating procedures
(05, 07, 08) implement the controls → the ISMS is run and improved (06). The SoA (04) is the spine an
auditor works from; every "Applicable" control there points to its implementing document or evidence.

## What only the operator can close (not authored here)

- Holding and minuting the first **management review** and **internal audit** (06).
- **Approving + dating** each policy (they are drafts until signed).
- Third-party (independent) penetration test / review (A.5.35) — current reports are self-performed.
- Executing the staged technical fixes from the audit (upload AV scanning, applying the audit-log and
  test-password migrations) and the AV provider decision.
- Signing DPAs with sub-processors and completing the supplier register (09).
