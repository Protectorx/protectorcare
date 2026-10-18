# 09 — Supplier / Sub-processor & Legal Register

**Controls:** A.5.19–5.23, A.5.31. **Owner:** [CONFIRM] · **Approved:** [CONFIRM date] · **Review:** annual.

## 1. Sub-processor register (A.5.19–5.23)

Every third party that processes PRTCAS data. [CONFIRM: obtain each provider's security attestation
(SOC 2 / ISO 27001) and sign a DPA; record links + dates.]

| Sub-processor | Purpose | Data exposed | Region | DPA on file | Attestation |
|---------------|---------|--------------|--------|:-----------:|-------------|
| Supabase (AWS) | Database, Auth, storage, edge functions | All app data incl. PII (encrypted) | **ap-southeast-2 (Sydney)** | [CONFIRM] | [CONFIRM SOC2/ISO] |
| Vercel | Frontend hosting/CDN | No DB PII (static app + serverless) | [CONFIRM edge region] | [CONFIRM] | [CONFIRM] |
| Sentry | Error monitoring | Scrubbed telemetry (frontend PII-scrubbed; **add edge scrubber**) | [CONFIRM] | [CONFIRM] | [CONFIRM] |
| Email (SES) | Transactional email | Recipient email/name | [CONFIRM] | [CONFIRM] | [CONFIRM] |
| SMS (Twilio) | Transactional SMS | Recipient phone | [CONFIRM] | [CONFIRM] | [CONFIRM] |
| AI provider (Ollama / Anthropic) | Claim-doc + receipt extraction | Document contents at inference | [CONFIRM region / no-retention] | [CONFIRM] | [CONFIRM] |
| AV provider (ClamAV self-host / Cloudmersive / Scanii) | Malware scanning of uploads | File bytes at scan | [CONFIRM — prefer in-region self-host] | [CONFIRM] | [CONFIRM] |
| Laya decision server (self-hosted `laya-serve` 0.3.21 in the operator's own cloud account — no third-party API) | Add-only triage suggestions (urgency, possible incident, team, document type); off by default (docs/laya-hosting.md) | Minimised message / note / feedback text at inference (emails, numbers, links, and the record's known names in any letter case replaced — a single name that is also an everyday word, e.g. "Will", only when capitalised; see docs/laya-hosting.md §2); text not stored by ProtectorCare or the server | [CONFIRM — must be an Australian region; the value set in `LAYA_HOST_REGION`] | Cloud provider DPA [CONFIRM] | Cloud provider's [CONFIRM]; weights licence [CONFIRM on the Hugging Face model card] |
| Stripe | Payments/billing | Billing data | [CONFIRM] | [CONFIRM PCI] | PCI DSS |
| Basiq / PRODA / CCSS | Banking / NDIS / childcare gov integrations | Financial / claim data | AU | [CONFIRM] | Gov |

**Data residency (A.5.23 / APP 8):** production data is in Australia (Supabase Sydney). Any sub-processor
that would process participant PII **offshore** requires an APP 8 cross-border-disclosure assessment and
the operator's documented decision **before** enabling it. This is why the AV and AI provider choices
matter — prefer in-region / no-retention options for PII-bearing content.

## 2. Supply-chain security (A.5.21)

Application dependencies (npm) are a supply-chain surface. [CONFIRM] add Dependabot + CodeQL + `npm
audit` to CI (risk R6) and a remediation SLA for high/critical CVEs.

## 3. Legal, statutory & contractual register (A.5.31)

| Requirement | Relevance | Evidence |
|-------------|-----------|----------|
| Privacy Act 1988 + APPs | Handling of personal/health-adjacent information | Doc 02, 07; update product Privacy Policy to cite APPs |
| Notifiable Data Breaches scheme | Breach notification | Doc 05 |
| NDIS Act / Practice Standards / Code of Conduct | Provider-platform obligations, records | In-app ComplianceMapping; [CONFIRM platform vs customer split] |
| Electronic Transactions Act (ETA) | E-signatures (usign) | usign spec + immutable audit |
| Fair Work / SCHADS | Payroll correctness | SCHADS award work |
| Records retention | 7-year defaults | In-app retention defaults; [CONFIRM formal policy] |

[CONFIRM] a named person maintains this register and reviews it annually and on regulatory change.
