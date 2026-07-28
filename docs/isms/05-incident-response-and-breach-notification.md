# 05 — Incident Response & Breach Notification

**Controls:** A.5.24–5.28, A.6.8, A.8.16. **Legal:** Privacy Act 1988 Notifiable Data Breaches (NDB)
scheme; NDIS incident obligations. **Owner:** [CONFIRM] · **Approved:** [CONFIRM date].

## 1. Purpose

How PRTCAS prepares for, detects, assesses, responds to, and learns from information-security incidents,
and how it meets mandatory breach-notification timeframes.

## 2. Detection & reporting (A.6.8 / A.8.16)

Sources: Sentry (app + edge, request-ID correlated), Supabase logs & security advisors, failed-login /
lockout signals (worker-PIN, OTP), customer reports, and the append-only audit log. Anyone noticing a
suspected incident reports it immediately to the ISMS owner [CONFIRM contact channel].

## 3. Assessment & triage (A.5.25)

On report, the ISMS owner records the event in the **incident log** [CONFIRM location — e.g.
`docs/isms/incident-log.md`, kept out of the repo if it may contain PII] with: time, source, systems/
data involved, and an initial severity:

| Severity | Definition | Initial response time |
|----------|------------|-----------------------|
| Critical | Confirmed/likely exposure of participant PII; cross-tenant breach; ransomware | Immediate |
| High | Suspected exposure; auth bypass; malware in a bucket | Within hours |
| Medium | Control failure without confirmed exposure | Within 1 business day |
| Low | Policy deviation, near-miss | Routine |

Assess whether personal information is involved and whether it is likely to result in **serious harm**
(the NDB threshold).

## 4. Response & containment (A.5.26 / A.5.28)

1. **Contain** — revoke sessions/keys, quarantine affected files (upload gate), disable compromised
   accounts, or take the surface offline. Rotate secrets (`SUPABASE_SERVICE_ROLE_KEY`, provider keys)
   if exposure is suspected.
2. **Preserve evidence** — the audit log and usign/submission logs are append-only; export relevant
   ranges by request-ID/time before further changes (A.5.28).
3. **Eradicate & recover** — patch the cause; if data integrity/availability is affected, use Supabase
   PITR per `docs/RESTORE-DRILL.md`.
4. **Assess breach threshold** — decide if it is an "eligible data breach" under the NDB scheme.

## 5. Breach notification timelines

- **OAIC / affected individuals (NDB scheme):** if an eligible data breach is confirmed, notify the
  OAIC and affected individuals **as soon as practicable**. If serious harm is only *suspected*, complete
  the assessment **within 30 days** of becoming aware. [CONFIRM OAIC process/contact.]
- **NDIS Quality & Safeguards Commission:** report reportable incidents per NDIS timeframes (e.g. 24h /
  5 business days depending on type) where a participant is affected. [CONFIRM applicability to PRTCAS
  as a platform vs the provider customer's own obligations — likely a shared/contractual matter.]
- **Affected customers (tenants):** notify per contract without undue delay [CONFIRM contractual term].

## 6. Authorities & contacts (A.5.5)

[CONFIRM] OAIC, NDIS Commission, Supabase/Vercel support, cyber-incident support (e.g. ACSC/ReportCyber).

## 7. Learning (A.5.27)

Every incident closes with a corrective action recorded in doc 06 (root cause, fix, preventive control,
risk-register update). Post-incident review within [CONFIRM] days.
