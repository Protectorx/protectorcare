# SECURITY DEFINER Function Triage

**Source:** live `pg_proc` inventory (schema `public`, `prosecdef=true`) + forensic body-review of the 22 risky functions, project `vdvjthiuabourrnhmgjr`, 18 Jul 2026.
**Total:** 104 SECURITY DEFINER functions. **Forensic pass: complete.**
**Purpose:** first coder task of the Live Security Audit & Remediation Directive. Core Module *Information Management* audit evidence — keep updated as fixes land.

**Actions:** RETIRE · CODE-FIX+EDGE-WRAP · EDGE-WRAP · REVOKE-ANON · TRIGGER-LOCK · KEEP-VERIFY.

> **Forensic headline:** No function is CRITICAL and none warrants RETIRE on security grounds — every `claim_*` self-grant is bounded to the caller's own email/assignment, and every privileged write requires an admin role or a secret token. **BUT** two functions have real exploitable logic flaws (cross-tenant write; over-broad PII decrypt) that the metadata scan could not see. The bulk of the rest is least-privilege hygiene (drop dead `anon` grants) that will read as audit findings even though tenant guards neutralise most today.

---

## Summary

| Action | Count | Priority |
|---|---:|---|
| CODE-FIX + EDGE-WRAP (real bugs) | 2 | **HIGH — done, drafted** |
| SELF-FIRE grants | 3 | `claim_auditor_access` retired (drafted); client/family kept |
| EDGE-WRAP (service-role-only, verified) | 6 | surface reduction |
| KEEP-ANON (token-secured, risk-accept) | 5 | **do NOT revoke — breaks mobile app** |
| REVOKE-ANON (hygiene; 2 need added role check) | 18 | least-privilege |
| TRIGGER-LOCK | 25 | 10 currently anon-exec |
| KEEP-VERIFY | 45 | audit confirm |
| **Total** | **104** | |

---

## 🔴 CODE-FIX + EDGE-WRAP — real exploitable flaws (HIGH, do first)

Not just a grant change — the function logic is wrong. Fix the logic, then invoke only via a service-role edge function.

| Function | Flaw | Fix |
|---|---|---|
| `create_shift_with_override` | Role is checked but **tenant is taken from the `_shift` payload, never from the caller** → a company_admin of tenant A can insert regulatory-override shifts **and forged override-audit rows into tenant B**. Cross-tenant write + audit forgery. | Derive `tenant_id` from `get_user_tenant_id(auth.uid())`, ignore any payload tenant; add cross-tenant negative test. |
| `decrypt_client_pii` | Tenant-scoped (fail-closed) but **no role gate** → any authenticated tenant member (e.g. a support worker) can decrypt every client's NDIS + aged-care number. | Add a role/consent gate; move behind a service-role edge function; log every decrypt. |

## 🟠 SELF-FIRE grants — DECISION PENDING (routes to Ozzie)

The directive lists `claim_auditor_access` as **BLOCKER 1 (retire the self-fire)**. Forensic evidence says all three are **bounded, not escalation**:
- `claim_auditor_access` — gated on an active, unexpired `auditor_assignments` row for `auth.uid()`.
- `claim_client_access` / `claim_family_access` — bound to the caller's **own** `auth.users.email`; role grant limited to a record already bearing that email.

**Conflict to resolve:** exploitability = LOW (keep), but the *doc + audit optics* argue to retire a role-granting definer that self-fires on every login (`AuthContext.tsx:181`). Recommendation: **still retire the client self-fire path** (move provisioning into the admin/assignment flow + `auditor_begin_session`) — cheap, removes an auditor talking-point, honours the doc. Awaiting confirmation before building.

## 🟡 EDGE-WRAP — service-role-only, revoke anon+auth (call-site verified)

Confirmed reached **only** via service-role edge functions (`worker-mobile-pin-verify`, `worker-mobile-setup`, `worker-mobile-qualification-*`, `family-portal-data`), never directly from an anon client. Safe to revoke `anon`+`authenticated`.

`worker_mobile_verify_pin` · `worker_mobile_validate_invite` · `worker_mobile_complete_setup` · `worker_mobile_get_qualification_meta` · `worker_mobile_set_qualification_document_url` · `family_portal_user_from_token`

## ⛔ KEEP-ANON — token-secured surface, do NOT revoke (risk-accept)

> **Correction:** the worker-mobile app authenticates with a **custom session token, not a Supabase JWT**, so these pages call the RPCs **directly with the anon key**. Revoking `anon` would break the live mobile app. Each validates its session/invite token internally (forensic-confirmed). These are documented risk-acceptances in the AQA log, not revocations.

| Function | Direct anon caller |
|---|---|
| `worker_mobile_validate_session` | `WorkerSessionContext.tsx:45` |
| `worker_mobile_get_today_shifts` | `Today.tsx:27` |
| `worker_mobile_get_self` | `Profile.tsx:24` |
| `worker_mobile_list_qualifications` | `MyQualifications.tsx:35` |
| `family_portal_update_health_record` | `ChildcarePortalSection.tsx:179` — ⏳ confirm anon vs JWT (`family_health_update_jwt` migration) before deciding |
| `list_public_knowledge_articles` | `KnowledgeIndex.tsx` — public SEO hub list feed. Definer; returns ONLY whitelisted public+published columns (slug/title/category/excerpt/hero_alt/reading_time/published_at/seo_title/meta_desc). No PII/tenant internals. Anon-by-design (public marketing content). Added 2026-07-20 (migration 20260720060000). |
| `get_public_knowledge_article` | `KnowledgeArticle.tsx` — public SEO hub article detail. Definer; safe-column allowlist only; replaced the broad `knowledge_public_read` anon SELECT policy (dropped) so anon never reads the table directly. Added 2026-07-20 (migration 20260720080000). |
| `knowledge_article_record_view` | `KnowledgeArticle.tsx` — Knowledge Hub view beacon (G12). Definer, VOLATILE, search_path pinned. Counts one view per page load only for a published public article; rate-limited per client IP (1 per article per 30 min, 120 per hour) through `check_rate_limit_window`; writes only the per-day counter in `knowledge_article_views` and bumps `knowledge_articles.views`; returns a boolean, reads back nothing. Added 2026-10-02 (migration 20261002010200). |

## 🟡 REVOKE-ANON — drop dead anon grants (least-privilege)

| Function | Forensic severity | Extra action |
|---|---|---|
| `get_tenant_plan` | MED — **anon IDOR**, billing/subscription disclosure, trusts param | scope to caller tenant |
| `add_employee_qualification` | MED — anon grant + **no role check** on write | add manager/admin role check |
| `delete_employee_qualification` | MED — same | add role check |
| `sah_price_cap` | LOW — anon, param-trust (reference data) | — |
| `tenant_has_capability` | LOW — anon, feature-flag disclosure | — |
| `set_qualification_document_url` | LOW — authz sound; dead anon grant | — |
| `get_qualification_document_path` | LOW — authz sound; dead anon grant | — |
| `list_employee_qualifications` | LOW — tenant-filtered; dead anon grant | — |
| `is_childcare_manager` | LOW — authz helper | — |
| `current_user_is_auditor` | LOW — authz helper | — |
| `can_roster_educator` | LOW | — |
| `childcare_room_ratio_status` | LOW | — |
| `auditor_begin_session` | LOW — self-scoped to auth.uid | — |
| `migration_find_duplicate` | LOW | — |
| `migration_resolve_client` | LOW | — |
| `notify_managers_of_audit` | LOW | — |
| `has_role` | LOW — **must stay DEFINER** (RLS helper) | ⚠️ verify anon-readable RLS paths before dropping anon grant |
| `get_user_tenant_id` | LOW — **must stay DEFINER** (RLS backbone) | ⚠️ same caution |

## TRIGGER-LOCK — revoke PUBLIC+anon+authenticated (25)

Return `trigger`/`event_trigger`; never RPC-callable. The 10 currently anon-executable are the advisor hits.

`enforce_childcare_capability`, `enforce_invoice_source_integrity`, `process_childcare_attendance_billing`, `auto_expire_educator_qualification`, `ccs_profile_set_band`, `client_shifts_regulatory_check`, `rls_auto_enable`, `seed_nqf_areas_for_centre`, `tenant_plan_sync_modules`, `tg_auto_subscribe_rate_sources` *(10 → revoke)* · `tg_clients_encrypt_pii`, `check_invoice_paid`, `lock_shift_pay_trigger`, `protect_locked_billing_snapshot`, `recompute_funding_bucket_balance`, `auto_flag_incident_review`, `enforce_demo_requests_rate_limit`, `enforce_family_verification_rate_limit`, `handle_new_user`, `route_incident_to_regulator`, `tg_audit_row`, `tg_tenants_seed_default_rates`, `trigger_agent_on_event`, `validate_audit_section_review`, `validate_incident_resolution` *(15 — already tight)*

## KEEP-VERIFY — already `anon=F`, confirmed/assumed safe (45)

**Secret/key mgmt (9)** service-role only: `_pii_key`, `ccss_get_decrypted_private_key`, `encrypt_client_pii`, `proda_get_decrypted_private_key`, `usign_get_decrypted_private_key`, `ccss_set_private_key`, `proda_set_private_key`, `usign_set_signing_key`, `evaluate_system_health`.
**Cron/service-internal (24):** `calculate_tenant_billing`, `check_billing_limit`, `generate_billing_snapshot`, `agent_record_error`, `archive_old_events`, `atomic_rate_check`, `cleanup_agent_memory`, `complete_manufacturing_order`, `confirm_sales_order`, `delete_email`, `enqueue_email`, `get_usage_summary`, `increment_usage`, `match_user_by_email`, `move_to_dlq`, `process_pending_events`, `prune_error_logs`, `read_email_batch`, `receive_purchase_order`, `seed_default_rates`, `validate_agent_scope`, `check_public_rate_limit`, `worker_mobile_issue_session`, `adjust_stock`.
**Authenticated user ops — forensic-confirmed guarded (12):** `approve_pending_hcp_prices`, `reject_pending_hcp_prices`, `claim_auditor_access`, `claim_client_access`, `claim_family_access` *(bounded — see decision above)*, `dashboard_stats`, `global_search`, `compute_intake_completeness`, `portal_user_tenant`, `list_employee_qualifications_for_auditor`, `list_tenant_employees_for_auditor`, `worker_mobile_lookup_by_email`. Plus `approve_pending_care_plan`, `reject_pending_care_plan`, `mark_overdue_regulatory_notifications`.

---

## Next steps — status

1. ✅ Triage + forensic (this file).
2. ✅ 2 HIGH logic flaws — `20260718130000_fix_high_definer_flaws.sql` + cross-tenant negative test.
3. ✅ SELF-FIRE decision (Ozzie: retire `claim_auditor_access`) — `20260718140000_retire_claim_auditor_self_fire.sql` + `AuthContext` change. `claim_client/family` kept (bounded).
4. ✅ Grant-sweep — `20260718150000_definer_grant_sweep.sql` (EDGE-WRAP 6 · REVOKE-ANON 15 · TRIGGER-LOCK 10). RLS-helper check done: `has_role`/`get_user_tenant_id`/`is_childcare_manager` kept anon (used in `{public}` policies).
5. ✅ CI gate — `src/test/security-definer-guard.test.ts` + helper `20260718170000_ci_definer_guard_helper.sql`.
6. ✅ **HIGH 4** — `demo_requests`/`family_verification_attempts` `WITH CHECK(true)` INSERT. The "intentional public form" premise did not hold for either: `demo_requests` left the anon surface in `20260929070000` (Turnstile-verified submit-demo-request function), and nothing in the app inserts `family_verification_attempts` as a client — the only writer is the service-role client in `supabase/functions/family-verify` (`index.ts:328`, `:482`). The public insert let anon future-date `attempted_at` and lock any IP out of family verification (BYP-4, task #12). `20261029150000_cross_tenant_write_ties.sql` dropped the policy and revoked INSERT from anon and authenticated; family-verify is unaffected. Pinned by `cross_tenant_write_ties_regression` N3 and `restrictive_auditor_policies_regression` R6.
7. ⬜ **HIGH 5** — `usign_signing_authority`, `worker_mobile_pin_ip_attempts` zero-policy: deny-all by design (service-role only via edge fns), they do NOT silently fail today → **confirm-intended, document**. Optional: add explicit `TO service_role` comment policies for clarity.
8. ⬜ **MED 6** — move `pgcrypto` out of `public`: **deferred** — needs a search_path dependency audit first (breaks unqualified `crypt()`/`pgp_sym_*` in definer fns like the `*_get_decrypted_private_key` set). Do as its own change.
9. ⬜ **MED 7** — enable leaked-password protection: Supabase Auth dashboard toggle (not a migration).
10. ⬜ **FOLLOW-UP** — `add_employee_qualification`/`delete_employee_qualification` need an internal manager/admin role check (currently any authenticated tenant member can mutate quals).
11. ⬜ Apply the batch on staging → re-run `get_advisors(security)` → zero WARN on definer classes → apply to prod.

---

## Phase A4 re-review (3 Sep 2026) — prod-drift sweep

Prod had drifted past the July remediation because Postgres grants EXECUTE to
PUBLIC by default on new functions. Migration
`20260903130000_phaseA4_definer_surface_hardening.sql` (applied to prod):

- **TRIGGER-LOCK resweep:** 13 post-July trigger functions were anon/authenticated-
  executable (tg_breach_clocks, tg_enforce_claim_gates, tg_storage_object_quarantine,
  tg_remove_infected_public_object, …). All trigger functions revoked from client
  roles, and the sweep is now assertion-backed in the migration.
- **ROOT CAUSE closed:** `alter default privileges in schema public revoke execute
  on functions from public` — every new RPC must now carry an explicit
  GRANT EXECUTE (house style already; failure mode is a loud permission error).
- **IDOR fixes (in-body tenant guards, browser callers are legitimate):**
  `adjust_stock` (trusted caller-supplied _tenant_id — cross-tenant stock
  mutation), `migration_find_duplicate` (decrypts NDIS numbers under a
  caller-supplied tenant — cross-tenant PII existence oracle),
  `migration_resolve_client`, `claim_gates_for`. Guard pattern: allow when
  auth.uid() IS NULL (service/cron), platform_admin, or caller tenant matches.
  NOTE: the July triage misfiled `adjust_stock` as service-internal —
  Inventory.tsx calls it from the browser.
- **Service-role-only revokes (no client callers exist):**
  `worker_mobile_lookup_by_email` (email→employee oracle; only
  worker-mobile-pin-verify calls it), `mark_overdue_regulatory_notifications`
  (cron), `recompute_entity_onboarding` (SQL-internal), `lodge_privacy_complaint`
  (public path is submit-form → form_submissions → bridge trigger),
  `unattributed_upload_scans` (authenticated grant had crept back).
- **ANON_ALLOWLIST additions (kept-by-design):** `tenant_tz`,
  `upload_read_allowed` — policy-context helpers, read-only.

**Flagged follow-ups (UUID-keyed, low sensitivity — not fixed this pass):**
`ensure_pm_invoice_review` and `evaluate_change_request_gates` accept a bare
row UUID with no tenant check (any authenticated user knowing a foreign UUID
could queue a PM review / read gate booleans). Add the same tenant guard when
those surfaces are next touched. `recompute_entity_onboarding` revocation
assumes no invoker-context SQL path calls it — if an entity-portal flow breaks
with permission denied, re-grant with an affiliation guard instead.

---

## Task #12 (Oct–Nov 2026) — client writes tied to the caller's tenant

`20261029150000_cross_tenant_write_ties.sql`. Rule: every write a client role (anon, authenticated) can make
through RLS ties the row's `tenant_id` **and every reference it carries** (client, employee, shift, invoice, care
plan, entity, person, …) to a tenant the caller acts for. Public forms only where a real anonymous writer exists
(none does today: `family_verification_attempts` is service-role only, see HIGH 4 above).

- **Named holes closed:** `profile_change_requests` and `worker_referrals` inserts tied only the actor (BYP-3/7);
  the `family_verification_attempts` public insert (BYP-4); entity-member branches that never tied `tenant_id` on
  `pm_payment_batches` / `pm_invoice_intake` / `pm_payment_batch_items` (now read-only to clients — every writer is
  a definer RPC or the service-role inbound-email function) and `business_entity_documents` (BYP-5); the
  `qualification-documents` employee upload branch with no tenant prefix tie (BYP-9); tenants self-insert on any
  plan; a notifications update with no WITH CHECK; a profiles self-insert that could join another tenant after the
  user's own tenant was deleted.
- **Reference ties:** one RESTRICTIVE `same_tenant_refs_insert` / `same_tenant_refs_update` policy per table (~175
  tables) calling the definer helpers `ref_in_tenant(parent, id, tenant)` / `ref_in_tenant_of(...)`: a reference to
  a row of another tenant is refused; NULL, shared (tenant-less) rows and tenant-less portal logins pass. On
  `payments`, `invoice_line_items`, `budget_ledger`, `client_attendance` and `client_shifts` the untied references had
  let definer triggers rewrite another tenant's invoice status, invoice totals, funding-bucket balances and shift
  delivery. Person references (FKs to `auth.users` / `profiles`) are tied on INSERT only — a person's tenant can
  change after the row is written.
- **Gate (BYP-6):** `public.client_write_tie_gaps()` replaces the text-matching R3 gate. It splits each client write
  policy into its OR-branches and reads each branch's dependencies from pg_depend (rules G1 row tie, G2 tenant_id
  tie, G3 reference ties). The migration fails if it finds anything outside the tables other in-flight tasks own
  (`ndis_claims` — task #10; `subcontractor_shift_claims` — #4; `user_roles`/`auditor_*` — #5; helpdesk — #7), and
  `restrictive_auditor_policies_regression` R3 runs it with positive controls for every bad shape.
- **Left open (separate items):** an authenticated user can still insert same-tenant `audit_logs` rows (forgery
  within their own tenant, not cross-tenant; a fix needs a decision on offline-queue replay attribution). Person
  references are not re-checked on UPDATE.
