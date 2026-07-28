# 01 — ISMS Scope & Context

**Clauses:** 4.1 (context), 4.2 (interested parties), 4.3 (scope), 5.1 (leadership).
**Owner:** [CONFIRM — ISMS owner / founder name] · **Approved:** [CONFIRM date] · **Review cycle:** annual.

## 1. Organisation & context (4.1)

PRTCAS (ProtectorCare) is a SaaS platform for Australian care-sector providers — NDIS registered
providers, plan managers, support coordinators, and (historically) aged care. It handles participant
personal and health-adjacent information, worker/employee records, rostering, claiming/payments, and
regulatory reporting (NDIS, DEX). It is operated by a **solo founder** [CONFIRM name/entity] with
outsourced/AI-assisted development.

**Internal issues:** solo operator (concentration of duties — see compensating control in doc 06);
rapid feature development; reliance on managed cloud (Supabase, Vercel).
**External issues:** Australian privacy law (Privacy Act 1988 + APPs, Notifiable Data Breaches scheme);
NDIS regulatory obligations (NDIS Act, Practice Standards, NDIS Code of Conduct); customer trust as a
sales prerequisite; evolving threat landscape for health-adjacent data.

## 2. Interested parties & their requirements (4.2)

| Party | Requirement |
|-------|-------------|
| NDIS participants (data subjects) | Confidentiality, accuracy, and lawful handling of their personal/health information |
| Provider/PM/SC customers (tenants) | Tenant isolation, availability, breach transparency, contractual security assurances |
| OAIC | Compliance with the Privacy Act / APPs; NDB notification within required timeframes |
| NDIS Quality & Safeguards Commission | Provider obligations, incident/complaint handling, record-keeping |
| Sub-processors (Supabase, Vercel, email/SMS, AI) | Lawful, contracted data processing; DPAs |
| The founder / business | Certifiable, defensible security posture to win and retain customers |

## 3. Scope of the ISMS (4.3)

**In scope:** the ProtectorCare SaaS application (frontend + Supabase backend: Postgres, RLS, edge
functions, storage, Auth), its data (participant/worker PII, claims, documents), the production
Supabase project `vdvjthiuabourrnhmgjr` (region **ap-southeast-2, Sydney**), the Vercel deployment,
the GitHub source repository, and the founder's development endpoint(s) and identities used to operate
them.

**Boundaries / interfaces:** physical and hypervisor security is inherited from Supabase and Vercel
(their data centres — see doc 09). Customer-side devices and customer personnel are the customers'
responsibility. Sub-processors are governed by contract (doc 09).

**Out of scope:** [CONFIRM — e.g. any separate marketing site infra, personal devices not used for
operations]. Exclusions must be justified; nothing that processes participant data may be excluded.

## 4. Leadership & commitment (5.1)

The ISMS owner [CONFIRM] is accountable for information security, allocates the resources to run the
ISMS (doc 06), approves this scope and the policy (doc 02), and chairs the management review (doc 06).
Security objectives are in doc 03. **[CONFIRM: signed statement of leadership commitment + date.]**
