# Master v4 §3 — Schema Reconciliation (the §2A "first artifact")

v4 §3 data model mapped to the live/already-built schema. Rule: **extend existing, only create where nothing exists.** As of 18 Jul 2026 the security remediation (§2B) and the participant/budget extends are already applied. Note: v4 lists `ndis_participants`/`ndis_plans`/`ndis_plan_budgets` as "new" — but they already exist as `clients`/`care_plans`/`funding_buckets`, so they are REUSE, per §2A's own directive.

## v4 "new where nothing exists" → reality

| v4 table | Reality | Action | Status |
|---|---|---|---|
| `ndis_participants` | `public.clients` | REUSE + extend (`plan_management_type` added) | ✅ done |
| `ndis_plans` | `public.care_plans` | REUSE + extend (`management_type` added) | ✅ done |
| `ndis_plan_budgets` | `public.funding_buckets` | REUSE + extend (`support_category`,`is_stated_support`,`is_quoted`) | ✅ done |
| `ndis_provider_affiliations` (segregated) | `ndis.provider_affiliations` | BUILT (segregated, service-role only) | ✅ done |
| `ndis_providers` (marketplace/external) | `ndis.providers` | BUILT — **add `kind` discriminator** {subcontractor, marketplace, external} | 🔧 refine |
| `ndis_subcontractors` (umbrella employers) | `ndis.providers` (kind=subcontractor) | same table via `kind`, don't split prematurely | 🔧 refine |
| `ndis_worker_screenings` (NDISWC, banning-order, publication) | — none — (distinct from `employee_qualifications`) | **NEW** | ⬜ |
| `ndis_payment_decisions` (append-only) | — none — | **NEW** (engine) | ⬜ |
| `ndis_exceptions` | — none — | **NEW** (engine) | ⬜ |
| `ndis_remittances` (90/10 + GST) | — none — | **NEW** | ⬜ |
| `ndis_statements` (7yr) | — none — | **NEW** | ⬜ |
| `ndis_coordinator_orgs` + `ndis_coordinator_choice_events` | — none — | **NEW** (coordinator model, §5A) | ⬜ |
| `ndis_audit_events` (append-only, hash-chained) | pattern exists (`usign_audit_events`, `submission_events`) | **NEW** — hash-chaining is a stronger requirement; reuse the immutability-trigger pattern + add a prev-hash column | ⬜ |

## v4 "extend existing" → status

| Target | Extend with | Status |
|---|---|---|
| `client_shifts` | `evidence_type`, `channel` enum, gate snapshot | ⬜ |
| `ndis_claims` / `ndis_claim_events` | rule-set version, canary cohort | ⬜ |
| `schads_pay_rates` (312 rows) | versioning / effective-dating (if absent) | ⬜ verify |
| `ndis_price_guide` | versioning present (`effective_from/to`); add point-in-time `cap(item, geography, service_date)` fn | 🔧 fn pending |
| `employee_qualifications` | registration-group mapping | ⬜ |
| `incidents` | §6 reportable fields added; **subcontractor escalation path** pending | 🔧 partial |
| `budget_ledger` / `funding_buckets` | idempotency key + support_category | ✅ done |

## Where the just-built provider portal fits
`ndis.providers` / `provider_users` / `provider_allocations` / `provider_affiliations` + the `provider-portal` edge fn + page ARE the marketplace/umbrella provider surface. Reconciliation to v4: add a `kind` discriminator to `ndis.providers` so subcontractor (umbrella) vs marketplace vs external are one table, not three. The **coordinator portal (§5A) is a SEPARATE persona** — new build with INV-C1 (blind unranked search), INV-C2 (no payment path — schema-level absence), and the append-only choice-evidence flow.

## Net: what v4 changes vs. what's done
- **Done:** §2B remediation, §2A participant/budget reconciliation + extends, provider portal foundation, affiliation segregation.
- **Resolved by v4:** advocacy independence open item → advocacy is simply out of scope (Decision 9).
- **New scope from v4:** coordinator portal + in-house coordination controls (§5A), R8a self-claim block, INV-C1/C2, `ndis_coordinator_*` tables, hash-chained `ndis_audit_events`.
- **Refinements:** `ndis.providers.kind` discriminator; price-guide point-in-time cap function; the extend items above.
