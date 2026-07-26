# 02 — Information Security Policy

**Clauses:** 5.2, 5.3, 7.4, A.5.1. **Owner:** [CONFIRM] · **Approved:** [CONFIRM date] · **Review:** annual or on major change.

## 1. Purpose & commitment

PRTCAS is committed to protecting the confidentiality, integrity, and availability of the information
it holds — especially the personal and health-adjacent information of NDIS participants and the records
of provider customers and their workers. This policy is the top-level statement of intent for the ISMS
(scope in doc 01) and applies to all information, systems, and people within that scope.

## 2. Principles

1. **Least privilege & default-deny.** Access is granted only as needed. Every database table enforces
   row-level security; cross-tenant access is prevented by design. Server-only secrets never reach the
   client.
2. **Defence in depth.** Multiple independent controls (RLS + role checks + edge validation + audit
   logging) protect sensitive operations, so no single failure exposes data.
3. **Privacy by design.** Participant identifiers (NDIS/aged-care numbers) are encrypted at rest and
   decrypted only server-side. Data is minimised and retained only as long as required (doc 09 / 03).
4. **Data residency.** Production data is hosted in Australia (Supabase `ap-southeast-2`). Offshore
   transfer of participant PII is avoided; any exception requires an APP 8 assessment (doc 09).
5. **Secure by default for uploads.** Uploaded files are treated as hostile until scanned; they are
   quarantined, served forced-download from an isolated origin, and never rendered inline in a trusted
   context (doc 04 control A.8.7/A.8.26; see the upload-quarantine implementation).
6. **Accountability & auditability.** Sensitive actions are recorded in an append-only audit log.
   Signing and audit events cannot be altered or deleted.
7. **Fail closed.** When a control cannot be applied (e.g. malware scanning unavailable), access is
   denied rather than allowed.
8. **Continual improvement.** Risks are assessed, treated, and reviewed; incidents drive corrective
   action (doc 03, 05, 06).

## 3. Objectives (measured — see doc 03 §5)

Confidentiality of participant data; zero cross-tenant data exposure; timely breach notification;
maintainable, auditable change control; and a certifiable control baseline.

## 4. Roles & responsibilities

The ISMS owner [CONFIRM] holds overall accountability. In a solo operation, the concentration of duties
is a recognised risk mitigated by the compensating controls in doc 06 §5 (automation, immutable audit
logs, least-privilege service accounts, external review). Sub-processors are responsible for the
security of their platforms under contract (doc 09).

## 5. Compliance & consequences

All activity within scope must comply with this policy, the Privacy Act 1988 (APPs), the NDB scheme,
and NDIS obligations. Breaches of policy are handled under the corrective-action process (doc 06).

## 6. Supporting policies

This policy is implemented by: Risk Methodology (03), Statement of Applicability (04), Incident Response
& Breach Notification (05), ISMS Operation (06), Cryptographic Policy (07), Access Control Policy (08),
and the Supplier/DPA Register (09).

## 7. Communication (7.4)

This policy and material changes are communicated to [CONFIRM — any staff/contractors] and made
available to customers on request. Customer-facing commitments live in the product Privacy Policy
(note: update it to cite the AU Privacy Act/APPs — audit item 72).
