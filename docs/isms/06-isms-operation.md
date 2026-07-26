# 06 — ISMS Operation: audit, review, improvement, people

**Clauses:** 7.1–7.5, 9.2, 9.3, 10.1, 10.2. **Controls:** A.5.3, A.5.35, A.5.36, A.6.x. **Owner:** [CONFIRM].

This document is how the ISMS is *run* — the part an auditor checks is actually happening, not just
written. Records referenced here [CONFIRM location; keep any PII-bearing records out of the repo].

## 1. Resources & competence (7.1–7.3)

The ISMS owner allocates time and tooling to operate the ISMS. Competence is maintained via [CONFIRM —
security reading, provider docs, any training]; keep a short **awareness/competence record** (dated
notes of security learning and decisions).

## 2. Documented information control (7.5)

ISMS documents live in `docs/isms/` under Git (versioned, change-tracked). Each document carries an
Owner, Approved date, and Review cycle in its header. Changes are made by PR/commit; approval is the
owner committing/merging with a dated note. Superseded versions remain in Git history.

## 3. Internal audit (9.2)

An internal audit is run **[CONFIRM cadence — at least annually]** against this ISMS and the SoA
(doc 04). In a solo operation, independence is achieved by [CONFIRM: engaging an external reviewer, or
the owner auditing against an objective checklist with evidence, ideally supplemented by a third-party
pentest — A.5.35]. Output: an audit report listing conformities and nonconformities → corrective
actions (§4). The 2026-07-26 codebase audit is the first technical-controls audit input.

## 4. Corrective action & nonconformity (10.1 / 10.2)

Each nonconformity (from audits, incidents, advisor findings) is recorded in a **CAPA log** [CONFIRM
location] with: description, root cause, correction, preventive action, owner, due date, verification.
The risk register (doc 03) is updated. This is the continual-improvement loop (10.2).

## 5. Management review (9.3)

The ISMS owner holds a management review **[CONFIRM cadence — at least annually]**, minuted, covering:
status of prior actions; changes in context/risk; security-objective performance (doc 03 §5); audit &
incident results; advisor/vulnerability trends; and decisions on improvements/resources. Minutes are
retained as evidence.

## 6. Segregation of duties — solo-founder compensating control (A.5.3)

True segregation of duties is not achievable with a single operator. The concentration-of-duties risk
(R10) is mitigated by compensating controls:

- **Immutable audit trail** — sensitive actions and signing events are append-only (cannot be altered
  even by the operator), providing after-the-fact accountability in lieu of separation.
- **Automation as the second party** — CI checks (lint/typecheck/tests), migration review, and the
  security test suite act as an independent gate on changes.
- **Least-privilege service accounts** — the service-role key is server-only; day-to-day operation uses
  scoped roles; the platform_admin surface is minimal.
- **External review** — periodic third-party pentest/review (A.5.35) provides the independent second set
  of eyes.
- **Provider controls** — Supabase/Vercel enforce infrastructure separation the operator cannot bypass.

[CONFIRM the operator accepts this compensating-control rationale and records it as a risk acceptance.]

## 7. People controls (A.6) — current and on-scaling

Solo operation today. **On adding any staff or contractor**, the following activate: screening (6.1),
security clauses in T&Cs (6.2), NDA/confidentiality (6.6 — also add to the subcontractor template),
awareness training (6.3), access provisioning/de-provisioning (doc 08 / 5.16–5.18), and post-employment
responsibilities (6.5). Until then these are documented as N/A-with-trigger. [CONFIRM.]
