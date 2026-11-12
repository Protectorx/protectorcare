# NDIS Website Implementation Plan — Reconciliation Review

Review of the "PRTCAS — NDIS Website Implementation Plan" against the live schema (`vdvjthiuabourrnhmgjr`) and the locked platform decisions. 18 Jul 2026.

**Verdict:** strong plan with the right instincts — P0-first RLS gate, non-silent outcomes, integer cents, append-only audit, native WCAG 2.1 AA, `pg_policies` CI check. Those directly answer the audit findings we're already remediating. **The one thing to fix before building: §1's data model largely duplicates existing tables.** Reconcile first (this doc), then build the genuinely-new public-site surface on top.

---

## 1. Data-model reconciliation (§1) — 13 of 18 already exist

| Plan table | Existing table | Action |
|---|---|---|
| `participants` | **`clients`** | **REUSE** — `clients` *is* the participant table. Add missing NDIS cols (`plan_management_type` enum, `ndis_number` unique-per-tenant) if absent. |
| `nominees` | `client_contacts` | **EXTEND** — add `type`/`authority_evidence_ref`. |
| `participant_consents` | **`client_consents`** | **REUSE** (append-only already). |
| `ndis_plans` | `care_plans` | **EXTEND** — add `plan_start/end`, `management_type`, `plan_document_ref`. |
| `plan_budgets` | `ndis_funding_categories` / `funding_buckets` | **RECONCILE** — both exist; pick one as the budget-per-category primitive. |
| `plan_budget_ledger` | **`budget_ledger`** | **REUSE** — the drawdown primitive already exists. |
| `ndis_support_items` | **`ndis_price_guide`** | **REUSE** — already versioned by `effective_from` for point-in-time validation. |
| `provider_compliance` | `compliance_documents` / `employee_qualifications` | **REUSE pattern** — expiry-gating already exists (`qualification-expiry-reminders`). |
| `invoices` | **`invoices`** | **REUSE** (44 cols incl. PRODA). |
| `invoice_lines` | **`invoice_line_items`** | **REUSE**. |
| `reimbursements` | `km_reimbursements` | **EXTEND/GENERALISE** — km-specific today; generalise or add a sibling. |
| `incidents` | **`incidents`** | **EXTEND** — verify/add §6 fields: `notification_due_at`, six-value `category` enum, `commission_reference`, `in_connection_with_supports`. Do NOT replace. |
| `funding_buckets` | **`funding_buckets`** | **REUSE**. |
| `form_attachments` | `file_attachments` | **REUSE** + add submission linkage. |
| comms (`comms_*`) | `communications`/`message_threads`/`secure_messages` | **REUSE** (plan already says so). |
| USIGN (`usign_*`) | `usign_*` | **REUSE** (plan already says so). |
| **`providers`** | — none — | **NEW** — build as `ndis` schema provider entity (master `ndis_providers`). Not a `public` table. |
| **`form_submissions`** | — none — | **NEW** — the form-engine intake pipeline. |
| **`submission_events`** | — none — | **NEW** — append-only submission audit. |
| **`feedback_submissions`** | `family_portal_feedback` (partial) | **NEW** — dedicated compliments/feedback/complaints intake. |

**Genuinely new = the form-engine pipeline (`form_submissions` + `submission_events` + `feedback_submissions`) and the `providers` entity.** Everything else is REUSE/EXTEND.

## 2. Tenant model vs. the locked allocation decision

The plan mandates `tenant_id` + cross-tenant isolation on every table. That's fine for the **public website + participant forms**, which are PRTCAS's own single-operator surface → `tenant_id` = the PRTCAS tenant, reusing existing tenant RLS + the `cross-tenant-rls.test.ts` suite we already built.

But note the locked model: the **provider-facing surface is ALLOCATION-based, not tenant-isolated** (Kol logs in → sees participants *allocated* to him, under PRTCAS umbrella). The plan doesn't cover that — it's the provider portal, a separate access pattern (`providers` + participant↔provider allocation), layered on, not `tenant_id`. Keep the public site tenant-scoped; build the provider portal allocation-scoped.

## 3. P0 RLS gate ↔ the security remediation (synergy)

The plan's P0 asks are already half-built:
- `FORCE ROW LEVEL SECURITY` + no `USING(true)` + append-only-via-trigger → matches the pattern in `usign_audit_events` and our remediation.
- "Public form submission via a narrow SECURITY DEFINER RPC that derives `tenant_id` server-side, not an anon INSERT policy" → **exactly** our anon-definer discipline; and it's the correct replacement for the `demo_requests`/`family_verification` `WITH CHECK(true)` policies we risk-accepted (both are gone now: `demo_requests` in `20260929070000`, `family_verification_attempts` in `20261029150000` — its only writer is the service-role family-verify function).
- "Query `pg_policies` in CI, fail on RLS-disabled or `USING(true)`" → **extend `src/test/security-definer-guard.test.ts`** (already drafted) to add these assertions rather than a new harness.

## 4. §13 open decisions — resolved against locked facts

| # | Decision | Status |
|---|---|---|
| 1 | Registered vs unregistered provider | **DECIDED** — PRTCAS is registered (11 groups + adding 0127/0137). Unblocks `/services`, `/pricing`. |
| 2 | Plan management offered? | **DECIDED** — yes (registering 0127). `plan_budget_ledger`/`budget_ledger` in scope. |
| 3 | Advocacy independence | **OPEN — highest stakes.** Entity is "…Advocacy Services"; advocacy + provider under one brand is a real COI (Practice Standards). The mandatory `/conflict-of-interest` page is correct but not sufficient — routes to Ozzie + legal. |
| 4 | Current price limits + item numbers `[VERIFY]` | Pull live into `ndis_price_guide` (already versioned). |
| 5 | Referral incentive | **HOLD pending legal** (matches earlier risk note — voucher-for-referral where referrer is a participant is a Code-of-Conduct risk). |
| 6 | Responsible officer for the incident 24h clock | **OPEN** — needs a named person + backup + contact. Blocks P4. Routes to Ozzie. |

## 5. The real deliverable

Strip the duplicated data model and what remains is genuinely new and valuable — **the public NDIS front door**: routes (§3), the schema-driven native form engine replacing Trilogy's Zoho iframes (§4), the plan budget calculator with burn-rate (§7, the differentiator), knowledge hub + SEO (§6, §11), and native accessibility (§10). Build that on the existing operational tables via the form-engine intake + REUSE mappings above.

## Recommended sequencing

Insert a **Phase 0.5 — data-model gap-map** before P0: for each plan table, confirm REUSE / EXTEND / NEW per §1 above, write the extend-migrations (add missing columns to `clients`/`care_plans`/`incidents`), and only then run the P0 RLS proof suite over the reconciled set. This avoids duplicating `clients`/`incidents`/`invoices`/`budget_ledger` and keeps the public site feeding the existing operational spine.

### Phase 0.5 status — extend-migration drafted
`supabase/migrations/20260718180000_ndis_website_gapmap_extends.sql` (idempotent, unapplied) adds only the missing NDIS columns:
- `clients` → `plan_management_type` + unique `(tenant_id, ndis_number)`
- `care_plans` → `management_type`
- `client_consents` → `consent_text_version`, `ip`
- `client_contacts` → `nominee_type`, `authority_evidence_ref`
- `incidents` → the §6 reportable-workflow fields (`reportable_category` enum, `occurred_at`, `location`, `notification_due_at`, `notified_at`, `commission_reference`, …)
- `funding_buckets` → `support_category`, `is_stated_support`, `is_quoted`
- `budget_ledger` → `idempotency_key` (unique) — the drawdown double-spend guard
- `ndis_price_guide` → `support_category`, `gst_treatment`
- `invoice_line_items` → `support_item_number` (for rate ≤ cap validation), `unit`, `gst_treatment`
- **NEW** `ndis_support_category_rules` reference table (+ seed of all 16 categories with flexibility group) — encodes §1.1 flexibility as data.

**Two calls to make:**
1. **Money units.** Existing reused tables use numeric dollars, not integer cents. Not converting (invasive). New money paths (reimbursements, calculator) use cents. Confirm that split is acceptable, or schedule a cents migration for the money tables.
2. **`gst_treatment` default.** Plan wants GST-free default (correct for NDIS). Enum added; the *default* is set at write time by the invoice/line logic, not the column — wire the generator to default `gst_free`.

**Still NEW (separate create-migration, P0/P1):** `form_submissions` + `submission_events` + `feedback_submissions` (form-engine intake), `reimbursements` (integer cents), and the `ndis`-schema `providers`/allocation entity (provider portal).
