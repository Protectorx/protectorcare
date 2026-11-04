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

`20261029150000_cross_tenant_write_ties.sql` (tables) and `20261029151000_storage_and_audit_ties.sql` (storage and
`audit_logs`, next section). **The rule:** every write a client role (anon, authenticated) can make through RLS
(INSERT, and UPDATE on both the row it touches and the row it produces) ties the row's `tenant_id` and every value
in it that names something tenant-bound: a row of a tenant-scoped table (client, employee, shift, invoice, care
plan, entity, …), with or without a foreign key, and a login. Platform-wide tables are written only by platform
operators or not by clients at all. Public forms only where a real anonymous writer exists; none does today
(`family_verification_attempts` is service-role only, see HIGH 4 above), and the gate's rule G5 keeps anon off every
write. This is what the migration enforces and the gate checks. It is **not** a claim that every client write is
tied: the exemptions and the open items are listed below.

- **Named holes closed (round 1):** `profile_change_requests` and `worker_referrals` inserts tied only the actor
  (BYP-3/7); the `family_verification_attempts` public insert (BYP-4); entity-member branches that never tied
  `tenant_id` on `pm_payment_batches` / `pm_invoice_intake` / `pm_payment_batch_items` (now read-only to clients:
  every writer is a definer RPC or the service-role inbound-email function) and `business_entity_documents`
  (BYP-5); the `qualification-documents` employee upload branch (BYP-9; the bucket is now `20261029151000`'s);
  tenants self-insert on any plan; a notifications update with no WITH CHECK; a profiles self-insert that could
  join another tenant after the user's own tenant was deleted.
- **References with a foreign key:** a single-column FK (other than `tenant_id`) to a table that has `tenant_id`
  may not name a row of another tenant than the written row's (`ref_in_tenant`; a line table with no `tenant_id` is
  tied through its anchor row, `ref_in_tenant_of`). One RESTRICTIVE `same_tenant_refs_insert` /
  `same_tenant_refs_update` policy per table and command (430 policies on 254 tables). On `payments`,
  `invoice_line_items`, `budget_ledger`, `client_attendance` and `client_shifts` the untied references had let
  definer triggers rewrite another tenant's invoice status, invoice totals, funding-bucket balances and shift
  delivery.
- **The reference map (round 2, V1-V3):** `public._tie_reference_map()` declares every uuid column of a
  client-writable table that has no FK, and every login column (FK or not), with its kind: `tenant` (a row of a
  tenant-scoped parent; a polymorphic `entity_type` / `entity_id` pair has one line per mapped type), `person` or
  `actor` (a login), `pinned` (set by definer code only: `clients.source_participant_id`,
  `business_entities.own_tenant_id`, the vault secret ids, …), `tenant_col` (a tenant id, e.g.
  `business_entities.referred_by_tenant_id`, which `person_in_tenant_scope` trusts as a link), or why it is not
  tied: `exempt` (15 columns, each with its proof in the map: external ids such as the Basiq and CCSS ids, the
  platform provider directory `ndis.providers`, free display handles, `storage.objects.owner`) and `not_ref` (7:
  trace correlation ids, a generated batch key). 450 rows over 234 tables, built from the triage's
  `implicit_consumers.jsonl`, the round-1 fixer's list and a sweep of every remaining uuid column. The generator is
  a script in the task's scratch folder; the migration itself is plain SQL. The map closed two high findings:
  `participant_engagements.participant_id` (V1: a tenant-A manager engaged tenant B's client through an entity whose
  own workspace is tenant O, and the definer mirror copied B's client, health data included, into O) and
  `usign_envelopes.business_entity_id` (V2: a forged completed envelope overwrote B's agreement as verified). As
  defence in depth, `tg_sync_mirror_engagement` / `ensure_mirror_client` now refuse a participant that is not a
  client of the engagement's tenant, and `tg_link_esigned_agreement` refuses an entity of another tenant, even for
  a row written past RLS.
- **Logins (round 2, V6/RT-1, V7, RT-3):** a login column may name the caller, a login whose profile is in the
  row's tenant, or a tenant-less login linked to that tenant (a family-portal or client-portal link, an employee
  row, a membership of a business entity registered or referred by that tenant). It may never name a login of
  another tenant (`person_in_tenant_scope(uid, tenant)`). On INSERT this is a RESTRICTIVE policy. On UPDATE it is
  the guard trigger `trg_person_refs_guard` (168 tables, 223 columns), which checks only a value that changed, so a
  historical row whose login has since moved tenant can still be edited. **Actor columns** (90: `sender_id`,
  `requested_by`, `submitted_by`, `uploaded_by`, `author_id`, and `created_by` where every client writer in the
  writer map sets it to the signed-in user) must equal `auth.uid()` on client INSERT; among them
  `secure_messages.sender_id` (V7) and `profile_change_requests.requested_by`. 25 actor-named columns stay `person`,
  because a client writer omits them, sets another value or writes an unresolved CSV-import payload; each map row
  names the call site (e.g. `tasks.created_by`: `lib/task-orchestrator.ts:24` omits it). The offline queue's replays
  (`client_notes`, `client_attendance`, `shift_compliance_*`, `sleepover_periods`) carry only `person` columns, so
  a same-tenant replay under another login still passes. `notifications` keeps its client INSERT (it has real
  `src/` writers) with `user_id` tied as a login, and its UPDATE keeps `user_id = auth.uid()` on the new row, so a
  notification cannot be handed over by a filtered or a blind UPDATE.
- **Line tables (round 2):** a table with no `tenant_id` of its own takes its tenant from an anchor row (an order
  line from its order, a thread participant from its thread); the anchor must be tied to the caller and every other
  reference to the anchor (`ref_in_tenant_of`). `thread_participants` broke this: "Users see own thread
  participations" (FOR ALL, `user_id = auth.uid()`) let any login add itself to any thread, another tenant's
  included, or re-point its own participation there, and the participant readers
  (`get_my_subcontractor_thread_messages`, `_mportal_sub_threads`, `worker_mobile_get_messages`) then show that
  thread. A new participation must now name a thread of the caller's own tenant (RESTRICTIVE
  `thread_participants_thread_of_my_tenant`), and clients may update only `last_read_at` (column grant). The client
  writers are unaffected: in `use-secure-messaging` the creator adds the participants of its own thread and a
  participant marks its thread read; the definer RPCs add portal and subcontractor participants.
- **References re-checked on UPDATE by the trigger instead of a static policy:** a static tie on the new row would
  refuse edits of legitimate legacy rows for every login, pinned link and tenant id column above, and for the four
  business-entity references `client_notes.delivered_by_entity_id`, `client_shifts.delivered_by_entity_id`,
  `invoices.pm_entity_id` and `usign_envelopes.business_entity_id`. A business entity is registered under the tenant
  that referred it (PRTCAS for a subcontractor), so older rows legitimately name an entity of another tenant. Every
  other tenant reference is re-checked on the new row by the RESTRICTIVE update policy.
- **Helper surface (E4, V8):** `ref_in_tenant`, `ref_in_tenant_of` and `person_in_tenant_scope` are SECURITY
  DEFINER and executable by `authenticated` and `service_role` only (revoked from PUBLIC and anon). Each raises for
  a relation that is not a parent in the reference map (`_tie_parent_ok`), so none is a tenant-of-any-row oracle.
  The tie policies are `TO authenticated`. None of the helpers is in `ANON_ALLOWLIST`, and
  `src/test/security-definer-guard.test.ts` asserts that they never join it and are not anon-executable.
- **Gate (BYP-6):** `public.client_write_tie_gaps()` splits each client write policy into its OR-branches and reads
  each branch's dependencies from pg_depend. Rules: G1 row tie, G2 `tenant_id` tie, G3 every reference tied (FK and
  declared, per kind, and a line table's anchor; logins on UPDATE by an enabled guard trigger), G4 every uuid column of a client-writable table
  is an FK or in the map, G5 no anon write. The migration fails if the gate finds anything outside the tables other
  in-flight tasks own (`ndis_claims`: task #10; `subcontractor_shift_claims`: #4; `user_roles`, `auditor_*`,
  `audit_section_reviews`: #5; helpdesk: #7; `audit_logs`: E5, open below). `restrictive_auditor_policies_regression`
  R3 runs it with positive controls for every bad shape, including the round-1 verifier's X1-X8 and G04 / G09
  shapes, each kind of the map and the `thread_participants` line-table shape.
- **Pins:** `cross_tenant_write_ties_regression` checks every tie per persona (G: 1017 ties, about 22,000 probes),
  every guarded column per persona with triggers on (T: 223 columns; the cross-tenant value is refused and a
  historical row stays editable), the named findings end to end with the definer triggers on (N1-N20: V1, V2, V6,
  V7, RT-3, `thread_participants` and the round-1 mutation survivors), and the catalog (C1-C7: the policies and
  triggers against the manifest, the helpers' grants and rule). A replay of the writer map (430 `src/` writers on
  the 176 tied tables, as their personas with triggers on) found no client writer the ties or the guard refuse.
  Mutation-checked: re-creating a fixed policy or trigger in its old form, or weakening a helper or the gate, makes
  a suite fail.
- **Production preflight:** `pending/preflight_existing_cross_tenant_refs.sql` in the task's scratch folder
  (READ-ONLY) lists existing rows that already break the new ties: references (FK and declared) to another
  tenant's row, logins of another tenant, pinned links and tenant ids. Storage paths are covered by
  `pending/preflight_storage_audit.sql`.
- **Left open (separate items):** `audit_logs`: an authenticated user can still insert same-tenant rows (`user_id`
  untied), because the offline sync engine replays queued rows under whichever login is signed in; the fix needs
  the coordinator's decision (details in the next section). The tables other tasks own (above) keep their findings
  until those tasks land. The gate reads which columns, functions and relations an atom uses, not how it compares
  them; the executed pins prove the comparisons. Same-tenant breadth (which roles inside a tenant may write a row)
  is outside this rule: for example any member of a tenant can still add itself to a thread of its own tenant
  (the FOR ALL `thread_participants` policy) and then read it through `worker_mobile_get_messages`.

---

## Storage buckets (task #12 round 2)

`20261029151000_storage_and_audit_ties.sql`, pinned by `supabase/tests/storage_audit_ties_regression.sql`. The rule is the
same as for tables. A client write to `storage.objects` (INSERT, UPDATE, DELETE) must be tied to the caller's own
tenant, employee row, login or business entity. A client read must not reach another tenant's namespace. Every bucket
was reviewed against the paths its writers in `src/` and `supabase/functions/` build. Two buckets were fixed:

- **`files` (V4 / RT-2):** `file_belongs_to_my_tenant()` gates read, insert and delete. It accepted a path whose
  *second* folder was the caller's tenant, whatever came first. So tenant A could plant `<B>/<A>/x.pdf` in B's
  namespace (B's staff saw it as their own), read and delete such objects, and B could do the mirror image. The only
  writers that put the tenant second are `client-docs/{tenant}/…` and `compliance/{tenant}/…`; the repo has never used
  another category prefix.
- **`qualification-documents` (V5, rest of BYP-9):** the staff upload branch tied only the first folder, so manager A
  could upload `A/<employee of B>/…`. The worker read branch matched the second folder alone, so B's worker then
  read it.

| Bucket | Client writers (`src/`) → path | Service-role writers → path | Client write policy ties | Client reads | Round 2 |
|---|---|---|---|---|---|
| `files` | DocumentsTab, ServiceAgreementsRegister, CoordCase → `client-docs/{tenant}/{client}/…`; ShiftCompletionWizard and its offline replay → `compliance/{tenant}/{shift}/…`; InvoiceSettingsDialog, WhiteLabel → `{tenant}/branding/…`; WorkerExpensesTab, Expenses → `{tenant}/receipts/…`; WorkerDocumentsTab → `{tenant}/employee-docs/{employee}/…`; EsignPrepare → `{tenant}/usign/{envelope}/source.pdf`; FileUpload → `{tenant}/{entityType}/{entityId}/…`; Documents → `{tenant}/documents/{folder}/…`; CarePlanUpload → `{tenant}/care-plans/…`; HcpPriceUploader → `{tenant}/hcp-prices/…` | usign seal → `{tenant}/usign/{envelope}/sealed.pdf`, `certificate.pdf`; participant-reports → `{tenant}/participant-reports/{client}/…`; start-agreement-esign → `agreements/{entity}-{ts}.pdf` | insert, delete: new `files_write_allowed(name)`. First folder = caller's tenant, or `client-docs`/`compliance` then the caller's tenant. `{tenant}/employee-docs/{employee}/…`: tenant staff, or the worker whose folder it is. No update policy. | `files_read_own_tenant`: what the caller may write, plus `agreements/{entity}` objects for an entity of the caller's tenant | **Fixed (V4)** |
| `qualification-documents` | QualificationDialog (EmployeeProfile, manager roles) → `{tenant}/{employee}/{qualification}/{ts}-{file}`, and its remove | worker-mobile-qualification-upload → same shape | `qualification_docs_write`: first folder = caller's tenant, and the second must be an employee of that tenant (any employee for company_admin / manager, else only the caller's own row). `qualification_docs_delete`: first folder = caller's tenant, staff only. | staff of the first folder's tenant; the worker whose employee row is the second folder, and only when that row belongs to the first folder's tenant; an auditor with an active assignment to that tenant | **Fixed (V5)** |
| `avatars` | Settings → `{uid}/avatar.{ext}` (upsert) | none | insert / update / delete: first folder = `auth.uid()` | public (profile pictures, by design) | reviewed, unchanged |
| `compliance-docs` | none (staff uploads go through bulk-upload-compliance) | bulk-upload-compliance (path must start with the caller's tenant) | insert / delete: `platform_admin` only | a `completed` purchase row of the caller's tenant for that document | reviewed, unchanged; **ST-1 open** (below) |
| `compliance-logos` | none (the browser uploads to a signed URL the function mints) | compliance-business-profile → `{email}/logo-{ts}.{ext}` | none for clients (`service_role` policy only) | none | reviewed, unchanged |
| `intake-uploads` | none | submit-form → `ndis-intake/…` or `claims/{submission}/{uuid}.{ext}` | none | platform-tenant staff, and only once the scan is clean | reviewed, unchanged |
| `pm-invoices` | PmInvoiceIntakePanel → `{entity}/{intake}/{file}` (upsert) | pm-invoice-email-inbound → same shape | insert: owner/admin member of the entity in the first folder | owner/admin members of that entity (not infected; email intakes only once clean) | reviewed, unchanged |
| `pm-onboarding` | use-pm-workspace → `{entity}/{request}/{file}` | none | `pm_onboarding_upload_allowed`: owner/admin of the active plan-management entity in the first folder, second folder a uuid | the entity's members; staff of the tenant a request was sent to (`submit_pm_onboarding` checks the path prefix) | reviewed, unchanged |
| `sub-onboarding` | use-subcontractor-workspace → `{entity}/{request}/{file}` | none | first folder = `_my_subcontractor_entity()` | the entity; staff of the request's tenant (`submit_sub_client_onboarding` checks the prefix) | reviewed, unchanged |
| `subcontractor-docs` | OnboardingForm → `{entity}/{doc_type}-{ts}.{ext}` (upsert) | none | all commands: active member of the entity in the first folder | members; staff of the entity's tenant | reviewed, unchanged |
| `worker-documents` | none | worker-mobile-document-upload → `{tenant}/{employee}/…` | none for clients | first folder = caller's tenant, and staff or the caller's own employee row second | reviewed, unchanged |

The other `storage` tables (`buckets`, multipart uploads, …) have RLS on and no client policy. The suite's catalog
pins (C1–C3) fail when a client policy or a bucket is added that is not in this table, so new buckets must be reviewed
here first. `storage.objects.owner` is stamped by the Storage API from the caller's JWT, and the `storage` schema is
not exposed through PostgREST, so a client cannot set it.

**Behaviour changes** (no current writer or reader in `src/` or `supabase/functions/` depends on the old behaviour):

- `files`: a tenant id in the second folder counts only after `client-docs/` or `compliance/`, for reads too.
- `files`: clients can no longer create or delete `agreements/…` objects; staff of the entity's tenant still read
  them. Only the service role writes them.
- `qualification-documents`: a staff upload needs the second folder to be a real employee of the tenant (before, any
  uuid passed).

**Pins:** the suite checks every persona (anon, a tenant-less signup, family, client portal, partner, the
subcontractor / plan-management / provider entity owners, workers A and A2, manager A, company_admin A, the PRTCAS
operator, an active and a revoked auditor, manager B, worker B) against every write shape and every planted read
shape. It also replays each upload above as its real persona with triggers on, plus the removes and upserts. Then
it runs the `qualification-documents` probes again with every row of `employees`, `auditor_assignments` and
`user_roles` readable. The policies' subqueries run under the caller's own RLS, which already hides another
tenant's employees, a colleague's row and a revoked assignment. Without this second pass, seven clauses of the
qualification policies were pinned only by those tables' RLS, so a wider `employees` read policy would have opened
the bucket unnoticed. The same pass checks a login employed by two providers: it sees its own qualification files
in the other tenant but cannot delete them. 62 single-clause mutants of the new helpers and policies and of the
reviewed bucket policies all make the suite fail. The read-only production preflight is `pending/preflight_storage_audit.sql` in the task's scratch folder. It lists bucket
and policy drift, objects in a shape no writer produces, objects already planted through V4 / V5, and the audit facts
below.

**Left open:**

- **ST-1 (compliance-docs paid download):** `compliance_doc_purchases` has a client INSERT policy that ties only
  `tenant_id`, so `payment_status` and `amount_paid` are client-chosen. A company_admin of a registered provider can
  insert `payment_status = 'completed', amount_paid = 0` and then download that paid document straight from the
  bucket ("Purchasers can download compliance docs"). Same-tenant, not cross-tenant, so it is not fixed here. No
  `src/` code inserts purchases; `stripe-checkout` and the payment webhook use the service role. The obvious fix is
  to drop the client INSERT policy.
- **`audit_logs` (E5):** not changed. Its online client writers (`logAudit` / `logAuditAction` in
  `src/lib/audit-log.ts`, RosteringTab's override row) set `user_id` to the signed-in user. The offline sync engine
  does not: `syncAuditLogs()` in `src/lib/offline/sync-engine.ts` inserts every unsynced row of the device-wide
  IndexedDB queue `offlineDb.auditLog` (filled by `logOfflineAction`, via `enqueueWrite` in
  `src/lib/offline/sync-queue.ts`) under whichever login is signed in. It copies `user_id` from the queued row
  (`log.user_id || null`), and sign-out clears neither that queue nor the write queue. On a shared device, one login's
  rows are replayed under another's session. A `user_id = auth.uid()` check would refuse that 50-row chunk, and since
  the engine never drops audit rows it would retry forever. So the policy was left for a decision.
  `syncPendingFiles()` replays queued `compliance/{tenant}/…` uploads the same way: a same-tenant replay still passes
  and another tenant's queued file is refused, as before.
- **Same-tenant breadth:** the `files` policies do not check roles within a tenant. Partner and auditor logins whose
  profile is in the tenant read the whole `{tenant}/…` namespace, and partners can write it. Not a cross-tenant
  write; noted for a later review.
