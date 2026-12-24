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
| `worker_mobile_get_client_risks` | `OnShift.tsx:78`, `CheckIn.tsx:128` via `use-worker-mobile.ts:176` (Q15, migration 20261224152600). Validates the session token; returns only the current approved risk assessments (hazards, controls, ratings) of the client of a shift of the session's worker that is not cancelled and dated within the last 30 days or later, of a client that is not deleted. Added 2026-12-24. |
| `worker_mobile_observation_chart` | `CompleteShift.tsx:64` via `use-worker-mobile.ts:143` (P03 observation charts, migration 20261224000400). Validates the session token; returns the client's active charts and last reading of each only for a shift of the session's worker, checked in, not cancelled, off sick, approved or locked, dated today or yesterday, of a client that is not deleted. Added 2026-12-24. |
| `worker_mobile_record_observations` | `CompleteShift.tsx:129` via `use-worker-mobile.ts:155`, just before `worker_mobile_complete_shift`. Same session and shift checks; writes only that shift's readings (one per kind, an active chart of the client, timed after check-in), each value range-checked; a changed reading replaces the earlier one, which stays marked entered in error. Added 2026-12-24. |
| `worker_mobile_submit_timesheet` | `use-worker-work.ts` (`useSubmitTimesheetWeek`, Work > Timesheets) — refuses a subcontractor's worker (`_worker_mobile_space_guard`), then submits the week of the session's own worker only, after `worker_mobile_validate_session`; the counting body `_submit_timesheet_for` is closed to anon and authenticated. Added 2026-12-24 (migration 20261224102400, Q08). |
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
5. ✅ CI gate — `src/test/security-definer-guard.test.ts` + helper `20260718170000_ci_definer_guard_helper.sql`. Since 19 Dec 2026 the same checks run on every pull request as `supabase/tests/security_catalogue_gate_regression.sql`, on the database CI builds from the branch's migrations; that suite holds the allowlists and the TypeScript test reads them from it.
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
  The tie policies are `TO authenticated`. None of the helpers is on the anon allowlist (`anon_definer` in
  `supabase/tests/security_catalogue_gate_regression.sql`), and `src/test/security-definer-guard.test.ts` asserts
  that they never join it and are not anon-executable.
- **Gate (BYP-6):** `public.client_write_tie_gaps()` splits each client write policy into its OR-branches and reads
  each branch's dependencies from pg_depend. Rules: G1 row tie, G2 `tenant_id` tie, G3 every reference tied (FK and
  declared, per kind, and a line table's anchor; logins on UPDATE by an enabled guard trigger), G4 every uuid column of a client-writable table
  is an FK or in the map, G5 no anon write (round 3 adds G6 and G7, round 4 G8; see those sections). The migration fails if the gate finds anything outside the tables other
  in-flight tasks own (`ndis_claims`: task #10; `subcontractor_shift_claims`: #4; `user_roles`, `auditor_*`,
  `audit_section_reviews`: #5; helpdesk: #7). `restrictive_auditor_policies_regression`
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
- **Left open (separate items):** the tables other tasks own (above) keep their findings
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
| `compliance-docs` | none (staff uploads go through bulk-upload-compliance) | bulk-upload-compliance (path must start with the caller's tenant) | insert / delete: `platform_admin` only | a `completed` purchase row of the caller's tenant for that document | reviewed, unchanged (ST-1 closed in round 3) |
| `compliance-logos` | none (the browser uploads to a signed URL the function mints) | compliance-business-profile → `{email}/logo-{ts}.{ext}` | none for clients (`service_role` policy only) | none | reviewed, unchanged |
| `intake-uploads` | none | submit-form → `ndis-intake/…` or `claims/{submission}/{uuid}.{ext}` | none | platform-tenant staff, and only once the scan is clean | reviewed, unchanged |
| `pm-invoices` | PmInvoiceIntakePanel → `{entity}/{intake}/{file}` (upsert) | pm-invoice-email-inbound → same shape | insert: owner/admin member of the entity in the first folder | owner/admin members of that entity (not infected; email intakes only once clean) | reviewed, unchanged |
| `pm-onboarding` | use-pm-workspace → `{entity}/{request}/{file}` | none | `pm_onboarding_upload_allowed`: owner/admin of the active plan-management entity in the first folder, second folder a uuid | the entity's members; staff of the tenant a request was sent to (`submit_pm_onboarding` checks the path prefix) | reviewed, unchanged |
| `sub-onboarding` | use-subcontractor-workspace → `{entity}/{request}/{file}` | none | first folder = `_my_subcontractor_entity()` | the entity; staff of the request's tenant (`submit_sub_client_onboarding` checks the prefix) | reviewed, unchanged |
| `subcontractor-docs` | OnboardingForm → `{entity}/{doc_type}-{ts}.{ext}` (a new path each time, no upsert) | none | insert only (`subdocs_member_upload`): active member of the entity in the first folder; no client update or delete, so a verified document's file cannot be swapped at its path (20261114120000) | members (`subdocs_member_read`); staff of the entity's tenant | narrowed in 20261114120000 (was FOR ALL `subdocs_member_rw`) |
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

- **ST-1 (compliance-docs paid download)** and **`audit_logs` (E5)** were left open here in round 2 and are closed
  in round 3 (next section: the client purchase insert is gone; a client audit row must be the signed-in user's own,
  now that the offline queues are per user).
- **Same-tenant breadth:** the `files` policies do not check roles within a tenant. Partner and auditor logins whose
  profile is in the tenant read the whole `{tenant}/…` namespace, and partners can write it. Not a cross-tenant
  write; noted for a later review.

---

## Round 3 (task #12): external ids, the approval engine, compliance purchases, audit rows

`20261029152000_external_ids_and_audit_ties.sql`, pinned by `supabase/tests/external_ids_audit_ties_regression.sql`
(registered after `storage_audit_ties_regression.sql`). It closes the round-2 abuse test's F1 and F2, fixer B's ST-1
and the `audit_logs` item (E5) the two sections above leave open; those "left open" notes are superseded by this
section. It redefines the reference map and the gate of `20261029150000` (re-apply the three migrations in order).

### External ids are server-only (F1)

`basiq_connections` took any `basiq_user_id` / `connection_id` from a client (its FOR ALL policy tied only
`tenant_id`), and any login could set its own `profiles.basiq_user_id`. `basiq-sync` then read tenant B's Basiq user's
transactions with the platform's `SERVER_ACCESS` token into tenant A's bank account, and `basiq-connect` minted a
consent token for B's Basiq user. The attacker needed B's ids from elsewhere: RLS never showed them.

- **`basiq_connections`:** clients can no longer insert a connection or change its Basiq ids. The only client update
  left is `disconnectBasiq`'s (`src/lib/basiq-sync.ts`: `status` + `updated_at`, column grant), and a RESTRICTIVE
  policy (`basiq_connections_client_disconnect_only`) only lets it set `status = 'disconnected'`. No server code creates
  a connection yet; building that flow is not part of this task (see "Left open").
- **`profiles`:** the client UPDATE is now a grant of exactly the columns `src/` updates, and nothing else: `full_name`
  and `updated_at` (`src/pages/Settings.tsx` `handleSaveProfile`) and `avatar_url` (`handleAvatarUpload`). These are the
  only client writes to `profiles` in `src/`. The generic writers (`DataMigration`, `DataRecycle`, `data-transfer`)
  have fixed table lists without `profiles`, and every edge writer (`atomic-onboard`, `basiq-connect`,
  `invite-entity-member`, `create-auditor`, `portal-invite`) uses the service role. The self-insert keeps every column
  except `basiq_user_id`, so `handle_new_user` (definer) and the orphaned-login recreate still work. `basiq_user_id` is
  written only by `basiq-connect` (service role). The suite proves each update as each persona: signup, family, client
  portal, partner, entity owner, worker, manager, company_admin, PRTCAS operator and tenant B's logins each save both;
  the auditor's write is still refused by its own read-only trigger. Behaviour change: a client can no longer write
  `profiles.id`, `tenant_id` or `created_at`, even to the same value (the policy already kept them unchanged).
- **The edge functions:** `basiq-sync` no longer trusts a client-writable column for a Basiq identity. It reads a
  connection only after checking that the connection's Basiq user is the one the server recorded
  (`profiles.basiq_user_id`, now server-only) for a login of the connection's tenant, and of no other tenant. That
  check runs before any Basiq call (`supabase/functions/basiq-sync/identity.ts`), and both ids are URL-encoded into the
  request. `basiq-connect` refuses to mint a consent token for a Basiq user that is also recorded on a login of another
  tenant (or on a tenant-less login), which would be a value left over from before the column was locked (production
  holds none; `supabase/functions/basiq-connect/identity.ts`).
- **The sweep:** every column that `supabase/functions` reads and then sends to an external API, or uses to route
  inbound provider data, is in the reference map. A provider-side id or credential that server code uses with the
  platform's credentials (or with one only the server holds), or routes inbound data by, has the new kind `external`
  and must not be client-writable. The gate's rule **G6** fails when anon or authenticated holds INSERT or UPDATE on
  such a column. The one exception is a column whose map row names a guard trigger that is attached as an enabled
  BEFORE INSERT AND UPDATE row trigger on every column. Columns the tenant enters by design are `exempt`, with the
  reason: they are bound to a credential the client can neither read nor write, or they only reach the tenant's own
  data.

| Provider | Column | Server reader | Client writes before | Round 3 |
|---|---|---|---|---|
| Basiq | `basiq_connections.basiq_user_id`, `.connection_id` | basiq-sync (platform `SERVER_ACCESS`) | any tenant member | `external`; insert and id updates revoked; edge check |
| Basiq | `profiles.basiq_user_id` | basiq-connect (mints `CLIENT_ACCESS`), basiq-sync (identity check) | any login | `external`; column grant |
| Basiq | `childcare_parent_dd_authorisations.basiq_user_id`, `.basiq_account_id` | none: stored by record-dd-authorisation from the request | childcare managers | `exempt` (stored only; a debit flow must record them server-side first) |
| Basiq | `bank_transactions.external_id` | basiq-sync dedupe key | staff | `exempt` (own bank account only; `bank_account_id` is tied) |
| Stripe | `subscriptions.stripe_customer_id`, `.stripe_subscription_id` | billing/portal, billing/invoices, billing/change-plan, billing/resync, billing-seats; payments-webhook routes by it | refused by `subscriptions_guard_billing` (platform admins by design) | `external`, guarded by that trigger (see Deviations) |
| Stripe | `subscription_plans.stripe_price_monthly_id`, `.stripe_price_annual_id` | stripe-checkout, billing/change-plan | none (no client policy) | `external`; grant revoked |
| Xero / MYOB / QuickBooks | `accounting_connections.access_token`, `.refresh_token`, `.external_org_id` | accounting/sync, _shared/accounting/* | none (no client policy) | `external`; grant revoked |
| Xero / MYOB / QuickBooks | `accounting_oauth_states.state`, `.code_verifier` | accounting-callback routes the code by `state` | none (no client policy) | `external`; grant revoked |
| Xero / MYOB / QuickBooks | `invoices.external_id`, `.external_provider` | accounting/sync pulls statuses with the tenant's own token | staff | `exempt` (the tenant's own books) |
| PRODA | `proda_token_cache.access_token` | submit-proda-claims | none (no client policy) | `external`; grant revoked |
| PRODA | `tenant_proda_credentials.org_id`, `.device_name` | proda-activate-device / refresh / submit | company admin (ProdaSetupPanel) | `exempt` (bound to the server-held device key; `private_key_secret_id` is pinned) |
| CCSS | `tenant_ccss_credentials.client_id`, `.software_id` | ccss-set-key, submit-ccs-claims | staff (ChildcareBilling) | `exempt` (round 2; bound to the server-held key) |
| SES | `email_send_log.provider_message_id` | ses-sns-events, then `record_email_feedback`, routes bounces to the tenant | none (service-role policy only) | `external`; grant revoked |
| SES | `tenant_email_domains.domain`, `.mail_from_domain`, `.configuration_set` | tenant-email-domain, process-email-queue (platform AWS account) | none (SELECT only) | `external` |
| Inbound mail | `pm_intake_mailboxes.local_part`, `platform_inbound_email.domain` | pm-invoice-email-inbound (`pm_email_intake_mailbox`) | none (SELECT only; definer RPCs) | `external` |
| Twilio | `sms_logs.provider_sid` | twilio-sms-webhook routes delivery receipts | none | `external` |
| Webhooks | `webhook_endpoints.url` | deliver-webhooks (SSRF-guarded) | company admin | `exempt` (the tenant's own events) |

Not in the map: sender numbers and AWS / Basiq / Stripe / Twilio keys live in the platform environment, not in the
database; phone numbers and email addresses are data, not identities; `sso_configs` is a UI hint (sign-in goes through
Supabase Auth); `tenant_ai_connections` and workflow webhook URLs send only the tenant's own data to the tenant's own
endpoint, and no client policy writes `tenant_ai_connections`.

### start_approval_workflow (F2)

The RLS ties never run inside a SECURITY DEFINER function, because its owner bypasses RLS. `start_approval_workflow`
wrote any caller-supplied `entity_id` into `approval_instances`. Clients cannot insert there directly, so this function
is the only way in. It now looks the entity up by the type's parent in the reference map (the `approval_instances`
rows the tie reads) and raises 42501, writing no instance, when the type is unmapped, the id is NULL or unknown, or the
entity belongs to another tenant than the caller's. The map gains the types the app really starts: `expense`
(`Expenses`, `WorkerExpensesTab`), `leave` (`TimeOff`), `restrictive_practice` (`RestrictivePracticeTab`) and
`service_change_request` (`request_service_change`, which catches the error and keeps the request). `care_plan`,
`incident` and `invoice` were already mapped. Behaviour change: the builder's `general` type is unmapped, and nothing
starts it today, so it is refused.

### compliance_doc_purchases (ST-1)

No code writes this table. `src/` has no writer, and paid downloads run on `compliance_doc_entitlements`, which
payments-webhook writes with the service role after stripe-checkout. The client INSERT policy, its round-2 tie and the
client INSERT / UPDATE grants are gone. A company admin can no longer record a `completed` purchase for nothing, nor
download the paid document without one. A purchase the service role records still opens the download for its tenant.

### audit_logs (E5)

Every client writer sets `user_id` to the signed-in user: `logAudit` / `logAuditAction` (which, since round 3's
frontend fix, always record the session's user), RosteringTab's override row, and the offline replay, which now sends
only the signed-in user's own queued rows (round 3, G4 part 1). The RESTRICTIVE insert policy
`audit_logs_client_own_row` requires `user_id = auth.uid()` (a NULL `user_id` is refused). It also refuses every name in
`public.audit_server_only_actions()`: 246 action names that only SECURITY DEFINER functions and edge functions (service
role) write. The list was derived from their `INSERT INTO audit_logs` literals, CASE branches and prefixed values (for
example `'timesheet_' || v_new`), plus task #5's `user_role_granted` / `user_role_revoked`. Every name a client call site
in `src/` writes was then removed, so `created`, `updated`, `deleted`, `data_import` and `childcare_rostering_override`
stay client-writable. The merge with #4, #5 and #7 added eight names: #4's `subcontractor_claim_amount_reset`,
`subcontractor_claim_authorized`, `subcontractor_claim_item_reset`, `subcontractor_claim_leg_recorded`,
`subcontractor_claim_rejected`, `subcontractor_claim_reopened` and `funder_payment_recorded` (its definer functions),
and `ai_connection_unreadable` (#7's tenant-AI helper, service role). No `src/` call site writes any of them. The
gate's new rule **G7** reads the constant: when a client can insert into `audit_logs`, a RESTRICTIVE policy must refuse
those names in every branch. The suite checks that each literal action a definer
function inserts in the common shape
(`insert into audit_logs (tenant_id, user_id, action, …) values (…, …, '<name>'`, 121 names after the merge) is in the
constant or is a shared name. A new definer writer of that shape with a new name fails CI until the name is added; a
writer in another shape (a CASE, a prefix, another column order) must be added by hand. The policy is ANDed with
every permissive insert branch and with the auditor's own rule. Definer functions and the service role are not
affected. A replay batch that carries another user's row is refused whole; that is the contract the offline engine's
per-owner queue relies on.

### The gate and the pins

`client_write_tie_gaps()` keeps G1–G5 and adds G6 (external ids) and G7 (server-only audit actions). It drops round 2's
excuse for `audit_logs` / `storage.objects`, so a regression there is listed with no owner. The suite pins:

- **E1–E4:** each persona against each external id, INSERT and UPDATE. The Basiq plant, re-point, re-enable and
  bank-account link are refused; `disconnectBasiq` still works for tenant A's members. The Stripe ids are refused (for
  tenant members, by the billing guard itself) while the customer contract still saves. Settings' profile saves work
  as every persona.
- **E5:** G6 and G7 positive controls. A granted column is listed, and so is a column granted to anon only. A guard is
  listed when it fires on some columns only, fires after, fires per statement, fires on UPDATE only, is disabled or
  names another function; a missing column or table is listed too. A revoked column and a column behind a proper guard
  are not. A policy that ORs the action refusal away or inverts it is listed. Today's catalog lists nothing new.
- **A:** forging another login's row and a NULL `user_id` are refused for every persona. All 246 server-only names are
  refused. `logAuditAction`, the shared names, RosteringTab's row and a three-row offline replay still insert, and the
  service role and a definer writer are unaffected.
- **S:** tenant B's client, invoice, shift, care plan, incident, expense, leave request, restrictive practice and change
  request are refused for manager A; B's client is refused for every persona outside B. Each type still starts on A's
  own rows, and `request_service_change` still routes into the engine.
- **P:** the purchase forgery and the download without a purchase are refused for every persona, and the
  service-recorded purchase still opens the download.
- **C:** catalog checks.

Mutation check: 63 single-change mutants of the migration's grants, policies, constant, `start_approval_workflow`,
map rows and gate rules each make the suite fail. Ten mutants of the two edge identity checks (six of
`basiq-sync/identity.ts`, four of `basiq-connect/identity.ts`) make their checks fail. Those checks were scratch scripts
in round 3; since round 4 they are `src/test/basiq-identity.test.ts`, which CI runs with vitest. No mutant survives. Run
against the round-2 state (every round-3 grant, policy and function reverted in the suite's transaction), the suite
fails on the E1, E2, E4, E5, A, S, P and C pins. E3 holds there too, because the billing guard predates round 3.

Round 3's verifier found one survivor (MUT-C08): adding an offline action name such as `insert_client_notes` to the
constant failed no suite, because the A6 replay used a table that does not exist. Round 4 fixes A6 to the offline queue's
real names (`insert_client_notes`, `update_client_shifts`), lists them in A9, and adds A11: the suite fails when any
`insert_` / `update_` name is in `audit_server_only_actions()`.

**Re-apply:** the migration is idempotent; a second apply and an in-order re-apply of all three #12 migrations leave the
catalog fingerprint (policies, table and column ACLs, functions, triggers) unchanged.

### Deviations and follow-ups

- **`subscriptions`' Stripe ids keep their client grant.** Their protection is the existing `subscriptions_guard_billing`
  trigger, which refuses any client write of a row carrying billing state, except a platform admin's by design. G6
  therefore accepts a map row that names a guard trigger it can verify (`update_mode 'guard:<function>'`). Revoking the
  grant would change the refusal that `billing_row_guard_regression` B1 pins (`billing_row_forbidden`; task #6's suite)
  and would break platform admins' manual billing correction. Accepted by the coordinator in round 4 (FIXES4, DEV-G6).
- **`cross_tenant_write_ties_regression.sql` needed a one-line change** (its G manifest listed the
  `compliance_doc_purchases` INSERT tie, which ST-1 removes). The coordinator applied it with the round-3 work
  (commit 030ece1).

### Left open

- **The Basiq connection-creation flow** (no server code creates `basiq_connections`; the coordinator's task #20). When
  it is built, it must create the row server-side for the Basiq user `basiq-connect` recorded, so that `basiq-sync`'s
  identity check passes.
- **The definer-RPC tenancy sweep** (task #18): every SECURITY DEFINER RPC that writes a caller-supplied reference must
  check it itself, as `start_approval_workflow` now does.
- **`files` same-tenant role breadth** (task #19).
- **New columns of `profiles` and `basiq_connections` are not client-writable** until they are granted, because these
  two tables now use column grants.

---

## Round 4 (task #12): storage paths that server code opens

`20261029153000_storage_path_ties.sql`, pinned by `supabase/tests/storage_path_ties_regression.sql` (registered after
`external_ids_audit_ties_regression.sql`). It redefines the reference map and the gate of `20261029152000` (re-apply
the four #12 migrations in order).

Edge functions read an object path from a row and open it with the service role, which bypasses the storage
policies. Round 3's verifier (NEW-1) showed that a client could write such a path: manager A inserted an envelope of
tenant A whose `source_document_path` was a file of tenant B, then set `sealed_document_path` to the same file
(`usign_env_update` ties only `tenant_id`). `usign/seal` then downloaded B's file into A's sealed copy, and
`usign/verify` returned a signed URL for it. The verifier also saw `check-claim` open any tenant's submission
(OBS-CHECKCLAIM). The sweep below found the same class in more places. The worst were two SECURITY DEFINER RPCs that
store any path a client sends: `set_qualification_document_url` (manager A could point a qualification of A at B's
certificate, which `qualification-signed-url` then signed, and `worker-mobile-qualification-upload` deleted when the
worker replaced the file) and `create_pm_invoice_intake` (an admin of plan manager E1 could name E2's invoice, which
`extract-provider-invoice` then read out to E1).

### The sweep

Every `download`, `createSignedUrl` and `remove` in `supabase/functions` whose path comes from a row or a stored JSON
payload. (No function uses `copy` or `move`. The uploads write paths the function builds itself.)

| Function | Opens | Column (bucket) | Writers | Client writes before | Round 4 |
|---|---|---|---|---|---|
| usign/seal | download | `usign_envelopes.source_document_path` (files) | EsignPrepare: `{tenant}/usign/{envelope}/source.pdf`; start-agreement-esign (service role): `agreements/{entity}-{ts}.pdf` | any path (usign_env_update) | rule `usign`; seal checks the envelope's folder (or its own entity's agreement) |
| usign/verify | download, sign | `usign_envelopes.sealed_document_path`, `.certificate_path` (files) | usign/seal only | any path | rule `server` (with `document_hash`, `seal_signature`, `seal_key_fingerprint`, `sealed_at`); verify checks the envelope's folder |
| usign-public/session | sign | `usign_envelopes.source_document_path` | as above | any path | unchanged: it already checked `{tenant}/usign/{envelope}/` |
| check-claim | download | `form_submissions.payload->>'claim_file'` (intake-uploads) | submit-form (service role): `claims/{submission}/{uuid}.{ext}`; it drops a client-sent `claim_file` | none (no client policy) | grants revoked; the caller's own tenant only (404 otherwise); the claim's own `claims/{submission}/` file only |
| compliance-doc-download | sign, download | `compliance_documents.file_path` (compliance-docs) | platform admins (policy) | platform admins | rule `platform`: never inside a tenant's `{tenant}/` folder of the bucket (bulk-upload-compliance keeps tenants' files there) |
| compliance-doc-download, compliance-business-profile | download, sign | `compliance_business_profiles.logo_path` (compliance-logos) | compliance-business-profile `attach-logo` (service role), from the request body | none (no client policy); `attach-logo` stored any path | grants revoked; `attach-logo` and both readers require the caller's own `{email}/logo-…` |
| participant-reports (sign) | sign | `client_documents.file_path` (files) | DocumentsTab: `client-docs/{tenant}/{client}/…` (or `''` for a request); record_service_agreement_signed / mportal_coord_file_document (definer, checked); participant-reports: `{tenant}/participant-reports/{client}/…` | any path (tenant policy) | rule `files`; participant-reports signs only `{tenant}/participant-reports/{participant}/…` |
| print-document | sign | `client_documents.file_path`; `document_compliance.file_path` (compliance-docs / worker-documents) | as above; worker_mobile_add_document (definer, checked), bulk-upload-compliance's `{tenant}/…` | any path (tenant policies) | rules `files` / `tenant`; the edge check accepted the tenant id as any later folder (`{other}/{tenant}/x.pdf` passed) and now uses the bucket's namespace |
| mportal-document-url | sign | `client_documents.file_path` (via mportal_document_access) | as above | any path | rule `files`; the RPC already required `client-docs/{tenant}/{client}/` (`_client_document_shareable`) |
| qualification-signed-url, worker-mobile-qualification-signed-url | sign | `employee_qualifications.document_url` (qualification-documents) | set_qualification_document_url (definer, QualificationDialog), worker_mobile_set_qualification_document_url (service role): `{tenant}/{employee}/{qualification}/…` | any path (the definer RPC and the tenant policy) | rule `qualification`: `{row tenant}/{row employee}/…`; both signers check it |
| worker-mobile-qualification-upload | remove | `employee_qualifications.document_url` | as above | any path | the old file is removed only from the worker's own folder |
| extract-provider-invoice | download | `pm_invoice_intake.file_path` (`file_bucket`, pm-invoices) | create_pm_invoice_intake (definer, stored any path) / attach_pm_intake_file (definer, checked), pm-invoice-email-inbound (service role): `{entity}/…` | none directly; any path through create_pm_invoice_intake | rule `pm_entity`: `{row entity}/…`; the function also refuses another bucket |
| scan-upload (internal), tg_remove_infected_public_object | download, delete | `upload_scans.path` (`bucket`) | submit-form (service role), tg_storage_object_quarantine (the stored object's own name), the two pm intake RPCs (the path checked above) | none (no client policy) | grants revoked |

### The database rule

Each column is in the reference map with the new kind `storage_path`: `parent` is the bucket, `type_col` the column
naming the bucket where it varies, `type_value` the key of a stored JSON payload, and `update_mode` the rule. A
client write of such a path must stay inside the row's own namespace:

- `public.storage_path_ok(rule, path, row)`: NULL or `''` names no object. Otherwise the path must be a plain object
  key (no empty, `.` or `..` segment, no backslash, no C0 / C1 control character) and, by rule: `files` - `{tenant}/…`,
  `client-docs/{tenant}/…` or `compliance/{tenant}/…` (the files bucket's write rule); `usign` - `{tenant}/usign/{id}/…`;
  `qualification` - `{tenant}/{employee}/…`; `tenant` - `{tenant}/…`; `pm_entity` - `{entity}/…`; `platform` - the first
  folder of a nested path is not a uuid. Rule `server`: a client may not set the column or change it.
- `trg_storage_path_guard` (`tg_storage_path_guard('column:rule', …)`), a BEFORE INSERT OR UPDATE row trigger on
  `usign_envelopes`, `client_documents`, `employee_qualifications`, `document_compliance`, `pm_invoice_intake` and
  `compliance_documents`. On INSERT it checks every non-NULL path. On UPDATE it checks a path when the path or the row's
  namespace (`tenant_id`, `id`, `employee_id`, `entity_id`) changed, so a legacy row whose path predates the rule stays
  editable, while a path cannot be moved into another namespace and a row cannot be moved away from its path. It judges
  a client request: a client role, or a SECURITY DEFINER function a client called. Inside such a function
  `current_user` is the function's owner, but the request's JWT role (`auth.role()`) is still the client's. This is
  what covers `set_qualification_document_url` and `create_pm_invoice_intake` without changing them. The service role
  (edge functions), migrations and cron jobs (no JWT) are not judged.
- The server-written tables (`form_submissions`, `compliance_business_profiles`, `upload_scans`) lose the client
  INSERT / UPDATE grants. No client policy admitted a write there, and no `src/` code writes them.
- **Gate rule G8:** a `storage_path` column with no rule has no client INSERT or UPDATE grant. Any other has an
  enabled BEFORE INSERT AND UPDATE row trigger on every column running `tg_storage_path_guard` with `<column>:<rule>`
  among its arguments. A map row naming a missing table or column, or an unknown rule, is listed too.

The edge functions apply the same rules before they open a path read from a row
(`supabase/functions/_shared/storage-path.ts`: pure functions, tested by `src/test/storage-path-ties.test.ts`, which also
checks that each call site checks before it opens). So a row written before the guard, or past it, is refused too.

**Behaviour changes:** a client can no longer store a path outside its row's namespace in the six tables, set or change
usign's seal columns, or move such a row away from its path. `set_qualification_document_url` and
`create_pm_invoice_intake` refuse such a path with 42501. `check-claim` answers 404 for another tenant's submission,
platform admins' included (FIXES4). The edge functions refuse a legacy path outside the row's namespace instead of
opening it (`bad_document_path`, or for the readers that degrade gracefully, a manual-review note).
`compliance-business-profile` `attach-logo` refuses a path outside the caller's folder.

**Pins** (`storage_path_ties_regression`, 846 probes): the verifier's NEW-1 rows 408 / 409 are refused. Every persona is
refused on every guarded column, INSERT and UPDATE: B's file, the V4 shape, another envelope's or employee's folder,
traversal, the seal columns set or cleared. The real writers still work: EsignPrepare's draft and source,
DocumentsTab's upload and request rows, QualificationDialog's RPC with its own path and its removal, a worker document,
PmInvoiceIntakePanel's create + attach, a platform admin's template, and the service-role writers (usign/seal,
start-agreement-esign, participant-reports, pm-invoice-email-inbound, submit-form, compliance-business-profile). Legacy
rows stay editable. The definer channel is judged (Z), a JWT without a role still is, and a session without a JWT is
not. `storage_path_ok` is pinned rule by rule (R). G8 has positive controls for every bad shape (G), and the catalog is
checked (K). The round-1 and round-2 legit-writer replays still pass. One placeholder path in the round-2 replay
(`{tenant}/usign/x/source.pdf`) is now refused; with EsignPrepare's real path it passes.

**Mutation check:** 63 single-change database mutants and 46 edge mutants. The database mutants cover the guard
(client detection, the server rule, each namespace anchor, the errcode), each rule of `storage_path_ok`, each trigger
(dropped, an argument dropped, AFTER, UPDATE-only, per statement, disabled, the wrong rule), the revoked grants, the
map rows, every condition of G8, and MUT-C08 with a sibling. The edge mutants cover each helper condition, each of the
15 call-site checks, and the basiq checks. All are killed but one: E06, which drops the non-empty test of the tenant id
in `filesPathInTenant`. It is equivalent, because `objectPathSegments` refuses empty segments, so no segment can equal
`''`. The first run also left D61 (the G8 control with another trigger function had no arguments, so the argument
test hid the function test), E08 (no test path had the envelope id third under another category) and E19 (the test's
tenant id had no hex letters to upper-case) alive. Their pins were strengthened and all three are killed. The
verifier's round-3 probe script (`vp_r3.sql`) now refuses row 408. Row 409 updates the envelope 408 creates, so there
it no longer runs; U1 pins it against an existing envelope.

**Re-apply:** a second apply, and an in-order re-apply of all four #12 migrations, leave the catalog fingerprint
unchanged.

**Production preflight (READ-ONLY):** `scratchpad/t12/fix4-db/preflight_storage_paths.sql` counts, per column, the
existing rows whose path is outside its row's namespace under these rules (counts only). The migration changes no
row, but the edge functions will refuse to open such a path.

### Left open

- **The definer-RPC sweep (task #18)** should still give `set_qualification_document_url` and
  `create_pm_invoice_intake` their own path checks, as `attach_pm_intake_file` has. The trigger refuses their bad paths
  today.
- **The compliance logo folder** is derived from the email by replacing every character outside `[a-z0-9._-]` with
  `_`, so two addresses can share a folder (`a+b@x` and `a_b@x`). The path scheme predates this task and is unchanged.
- **The self-serve subcontractor agreement** (by code reading; no functions runtime here): `usign-public/session`
  accepts only `{tenant}/usign/{envelope}/` sources, so it refuses `start-agreement-esign`'s
  `agreements/{entity}-{ts}.pdf` (`bad_document_path`). This is a functional bug from before this task, left unchanged. `usign/seal` accepts that agreement shape for the envelope's own entity, so sealing works
  once session does.

## Round 5 (task #12): encoded paths, and the scenario matrix as a suite

`20261029154000_encoded_path_ties.sql` (pinned by `supabase/tests/storage_path_ties_regression.sql`, section E) and
`supabase/tests/cross_tenant_matrix_regression.sql` (generated; registered right after the storage path suite). Re-apply
the five #12 migrations in order: re-applying `20261029153000` alone brings back its `storage_path_ok`.

### Encoded paths (H1-ENC, FIXES5 J1)

Round 4's verifier stored `{A}/usign/{env}/%2e%2e/%2e%2e/%2e%2e/{B}/client-docs/secret.pdf` as A's envelope source: both
`storage_path_ok` and the edge helper split on `/` and refused only literal `.` / `..`. `@supabase/storage-js` puts the
path into the request URL unencoded, the WHATWG URL parser (fetch) reads `%2e` / `%2E` as `.` and drops dot segments, and
the storage API (storage-api v1.84.19, Fastify / find-my-way) decodes the object name once more, so the service role
opened B's object. (Checked against that router's code from the local image: `scratchpad/t12/fix5/edge/storage_resolve.out`.)

**Rule (b): judge the path as the storage service resolves it.** Each segment is percent-decoded until no `%XX` escape is
left (`%252e` -> `%2e` -> `.`). The path is refused if an escape decodes to a control character or to a byte above 0x7E
(part of a UTF-8 sequence, or an overlong `.` such as `%c0%ae`), or if a decoded segment is `.` / `..` or holds `/` or
`\`. The bucket rule must hold for the segments as written **and** as decoded, so an id the rule anchors on is never an
escape, and an escaped uuid folder (`%32...`) still counts as a tenant's folder for the platform rule. A `%` that starts no
escape (`50% off.pdf`) stays as it is; `?` and `#` stay too. (Corrected in round 6: the claim made here, that the URL
parser's cut at `?` / `#` stays inside segments the rule has already judged, was wrong; a cut-off `..` climbs out of the
last judged folder. See Round 6.) The edge helper (`objectPathViews`) applies the same rule; `src/test/fixtures/storage-paths.json`
(63 cases) is run by both, and a vitest check fails unless the SQL suite has exactly the same rows inline.

Why not rule (a), refusing every `%`: DocumentsTab stores the user's own file name unchanged
(`client-docs/{tenant}/{client}/{ts}-{file.name}`), so `My%20Report.pdf` is a real upload today (the storage API stores it
as `My Report.pdf`). Every other writer replaces `%` with `_` or builds a fixed name: ServiceAgreementsRegister and
CoordCase (`[^\w.-]+` -> `_`), QualificationDialog and worker-mobile-qualification-upload (`[^A-Za-z0-9._-]+`),
PmInvoiceIntakePanel and pm-invoice-email-inbound (`[^\w.-]+`), worker-mobile-document-upload (`workerDocumentPath`),
participant-reports (`[^\w.\-() ]+`), EsignPrepare (`source.pdf`), start-agreement-esign, usign/seal, submit-form and
compliance-business-profile (ids, timestamps, fixed names). Note that the storage API itself refuses an object key with
`%`, `#` or any non-ASCII character (`VALID_OBJECT_KEY`), so DocumentsTab cannot upload `50% off.pdf` or `résumé.pdf`
today, rule or no rule (left as it is; not this task).

**Edge sites that judged the raw text** now use the helper: `usign-public/session` (a `startsWith` on the source),
`mportal-document-url` (the RPC's prefix test plus `objectPathSegments` before signing) and `bulk-upload-compliance`
(`startsWith` + `includes("..")` let `{tenant}/%2e%2e/{other}/x.pdf` upload into another tenant's folder of
compliance-docs with the service role; it now also requires `tenantFolderPathOk`). Every other caller of the helper
gains the rule unchanged.

**Pins:** storage path suite E1 (the shared list), E2-E7 (every guarded column and RPC refuses `%2e%2e`, `.%2e`, `%2e.`,
`%2E%2E`, `%2e%2E`, `%252e%252e`, `%25252e%25252E` and mixed forms, for every persona, with the exact refusal), E8 (spaces,
brackets, unicode, a `%` sign, an escaped space and a `#` still save), E9 (the server-only path columns too; 2,046 probes
in all); `src/test/storage-path-encoding.test.ts` (the list
through every helper, the storage resolution of every accepted path, the encoded variants on every helper, the three call
sites). Mutation: 18 SQL and 20 TS mutants of the decode / refuse logic, all killed (`scratchpad/t12/fix5/mut/j1/`).

### The scenario matrix (MATRIX-NOT-RUN, FIXES5 J2)

A generator (`scratchpad/t12/fix5/gen/`, rules in `RULES.md` there) reads the catalog and writes a static suite: for each
of the 302 client-writable tables (300 covered) and 16 personas, the base write, ON CONFLICT DO UPDATE on every
primary key / unique key against tenant B's row and on A's own row re-pointed at B, every login column set to an
unlinked tenant-less login and to a linked one, updates and inserts naming B's rows with the logins unchanged, worker
A's own row on the tables that let a login update its own rows (nobody hands it to another login or moves it to B),
unmapped polymorphic types, encoded storage paths, and the tie helpers with NULL ids, missing anchors and relations
outside the map: 4,307 probes, 68,912 runs, 47 s on the CI wrapper (the whole CI replica: 117/117, 3 min 19 s). Each outcome is exact, and the generator refuses to write
the file unless every outcome meets its rule; the header lists coverage, what was not covered, and every accepted case.
Mutation: 22 mutants that loosen a tie, a guard or a policy (restrictive ties dropped or checking nothing, the guard
triggers disabled or blind to a kind, each helper returning true, a permissive policy opened, the storage guard and the
pre-round-5 path rule, the owner-update check of notifications), each run inside the suite's transaction: all 22 make
the suite fail (`scratchpad/t12/fix5/mut/j2/summary.txt`). 20 are caught by a probe that then writes what it must not,
J10 by a helper answering for a relation outside the map, and J11 (the auditor read-only trigger disabled) by the
auditor's refusal changing from the trigger's to RLS's or to nothing matched. The first run left one alive
(notifications' owner check), which is why K9 exists. Accepted (pinned as they are, owned elsewhere): `ndis_claims` (tenant A's managers can insert / re-point claims naming
tenant B's client, invoice, shift, booking, funding period, classification: task #10's policies, which the gate already
lists as #10's; the pins flip when #10 lands, so regenerate then) and `auditor_assignments` (platform admins assign
auditors to any tenant: task #5's surface). Observed, pinned: an unmapped polymorphic type naming B's client is stored on
10 tables (the generated ties' ELSE branch); the readers checked (ActivityTimeline, ChatterBox, FileUpload,
communication-service, run_retention_sweep) filter on type and id within the tenant, so it names nothing for them.

### Report correction (REPORT-REPLAY, FIXES5 J3)

Round 1's replay #4 (`verify/legit/replay.sql`) used the placeholder path `client-docs/a.pdf`, which names no tenant
folder; since round 4 the storage path guard refuses it (42501), with and without the ties, and that is now its expected
outcome. DocumentsTab's real shape (`client-docs/{tenant}/{client}/{ts}-{name}`) inserts. The corrected copy with
explicit expectations is `scratchpad/t12/fix5/legit/replay_r5.sql`.

## Round 6 (task #12): the key storage opens, and the matrix's true coverage

`20261029155000_path_cut_and_actor_ties.sql` (pinned by `storage_path_ties_regression.sql` section F and the shared list)
and the regenerated `cross_tenant_matrix_regression.sql`. Re-apply the six #12 migrations in order.

**The URL parser's cut (J1-CUT, FIXES6 K1).** `storage-js` puts a path into the request URL as it is, and the URL parser
ends the path at the first literal `?` or `#` (with neither, it trims the path's trailing spaces) before it drops dot
segments. So `compliance/{A}/..?/x.pdf` passed every rule and opened `compliance/`, and `{A}/usign/{env}/%2e%2e?/x.pdf`
opened `{A}/usign/` (the round-5 verifier confirmed both on storage-api v1.84.19). Not cross-tenant (tenant B cannot
create those folder keys), but outside the row's folder. `storage_path_ok` and the edge helper (`openedKeyText`) now also
judge that key: the same segment tests as written and decoded, the same bucket rule, an empty key refused. A `?` / `#`
that stays inside a file name (`.../1712-Invoice #12.pdf` opens `.../1712-Invoice `) still passes. Rows DocumentsTab wrote
before this round pass the cut rule: its `{timestamp}-` prefix means a cut there never leaves an empty or dot segment. That
is all the prefix guarantees (corrected in round 7, R6-DOCCLAIM): a raw file name holding an escaped `/` or dot segment,
such as `%2e%2e%2f..pdf`, gave a key the round-5 decode rule already refuses, so such a row fails `storage_path_ok` (and
storage stored that upload as `...-../..pdf`); the sanitiser below removes the case for new uploads. DocumentsTab,
the one writer that put the raw file name into the key, now sanitises it like ServiceAgreementsRegister and CoordCase
(`[^\w.-]+` -> `_`; the row keeps the name as chosen), so the uploaded key and the recorded key are the same.
Pins: the shared list grows to 91 cases (28 new: the verifier's `..?`, `..#`, `%2e%2e?x`, `%2E%2E#frag`, `.#`,
`%252e%252e?`, trailing spaces, empty keys, two cuts, on every rule); storage path suite F2-F7 (every guarded column and
RPC refuses 8 cut forms for every persona) and F8 (names with `?` / `#` and DocumentsTab's sanitised names still save);
`src/test/documents-tab-file-name.test.tsx` (renders the tab and uploads 9 awkward names). Mutation: 12 SQL and 13 TS
mutants; 22 killed, 3 equivalent (judging the bucket rule on the cut key again cannot change a verdict once its
segments pass: the cut falls after the segments a rule anchors on, so the key either ends in an empty segment or keeps
them; seeded fuzz, 274,686 cut paths in SQL and 141,868 in TS, 0 differences; `scratchpad/t12/fix6/mut/k1/`).

**The matrix states its true coverage (FIXES6 K2).** Regenerated by `scratchpad/t12/fix6/gen/`:
- every mapped type of every polymorphic pair (59 on 10 tables) in K4 and K8, not one per pair (J2-POLY);
- the self-references (`departments.parent_id`, `document_folders.parent_id`, `client_consents.supersedes`) (J2-SELFREF);
- base rows that pass the tables' own triggers (no subcontractor link, a shift on a free day, a house with room, a
  check-in inside the shift, three providers, a draft campaign, a manual invoice line), and a reachability check: the
  generator calibrates every probe twice, with the ties and with every tie removed, and fails unless every table's
  insert and update tie is seen by some probe, or the header says why not (J2-BASEROW). Of 916 tie terms (each column a
  tie names), 876 are seen; the other 40 are refused or rewritten first by another rule for the same value (a BEFORE
  trigger, `clinical_plan_write_*`, a permissive policy), each listed in the header. (Corrected in round 7,
  R6-HEADER-REACH: that check looked only at tables with K3 / K4 / K8 / K9 probes and at three term shapes, so
  `tenant_ccss_credentials`' ties and the pinned and tenant-column terms were neither seen nor listed. See Round 7.)
  30 tables still have no persona whose
  base row is written: 20 stop on a one-row-per-parent unique key after RLS has admitted the row, 5 have no client
  insert writer, and 5 are refused by a business trigger, a retired-table policy, a check or an exclusion constraint.
  Their tie probes still reach RLS, apart from the listed ones;
- `storage.objects`: 11 buckets x (a new object in A's and B's namespace, an encoded and a literal climb, a move into B's
  namespace or another bucket, an in-place edit, upserts against B's object and moving A's) for every persona; the
  platform admin's writes anywhere in `compliance-docs` are listed as accepted (the bucket is the platform's)
  (J2-STORAGE-OBJECTS). The header says where the probes cannot show a namespace check: three buckets have no client
  write policy, and no persona of the matrix's world holds the write branch of `pm-onboarding` (an active plan-management
  firm's owner) or `sub-onboarding` (an activated subcontractor space's owner), whose own / other checks
  `storage_audit_ties_regression.sql` pins (O09-O12); only `avatars` has a client UPDATE branch (`subcontractor-docs` lost its member UPDATE branch in 20261114120000);
- a run-time coverage check: the relations a client role can write through RLS must be exactly the ones the suite covers
  or lists as not covered;
- the actor rule on tables with no tenant (J2-TENANTLESS-K3): `integration_status.updated_by` gets a RESTRICTIVE insert
  policy (`= auth.uid()`) and an update guard. The regenerated matrix then found the same gap on
  `audit_section_reviews.created_by`: the assigned auditor could record a section review as any login. It gets the same
  insert policy; its one writer, AuditorShiftReview, passes the signed-in user.

Header: 303 client-writable relations (302 tables and `storage.objects`), 301 covered x 16 personas, 4,510 probes =
72,160 runs, about 100 s under the CI wrapper (round 5: 47 s). About half of that is `storage.objects`: with its 29
policies a statement there takes 4-60 ms just to plan, and a run averages about 33 ms, against under 1 ms on a public
table. The CI replica: 117/117 in 4 min 3 s.

Mutation (each mutant injected into the matrix suite's own transaction, under the CI wrapper): the round-5 verifier's
four gap mutants now fail the matrix itself (G01, activities' `client` branch: K4 `entity_type = client`; G02,
`departments.parent_id`: the self-reference K4; G03, a new client-writable table: the coverage check; G04,
client_shifts' insert tie dropped: K8 naming B's care plan). So do 16 new ones (other polymorphic types, the other
self-references, the base-row tables, four storage policies loosened, the three actor ties dropped) and the verifier's
16 loosening mutants. V01, round 5's equivalent survivor, is now caught too, because a manual invoice line reaches RLS.
36 of 36 killed (`scratchpad/t12/fix6/mut/k2/results.tsv`).

## Round 7 (task #12): the matrix judges a write by what landed

No migration changes. `cross_tenant_matrix_regression.sql` is regenerated by `scratchpad/t12/fix7/gen/` (its rules:
`RULES.md` there); the doc sentence on DocumentsTab rows is narrowed above (R6-DOCCLAIM). The same claim in the header
comment of `20261029155000_path_cut_and_actor_ties.sql` ("every row it wrote still passes") is left as written, because
this round changes no migration; it holds for the cut rule only.

**What landed, not what the writer can read back (R6-MASK, FIXES7 L1).** The round-6 write probes ended in
`RETURNING <col> ...` or updated through a WHERE that the SELECT policies also checked, so a write whose new row the
table's SELECT policy hides looked refused. A permissive WITH CHECK loosened under a SELECT policy that repeats the same
condition was therefore invisible: the verifier's N05 (ai_conversations' new-row check without `user_id`) passed the
matrix and all of CI. Every write now runs in the shape a client sends it (no RETURNING that reads the row:
postgrest-js `insert()` asks for no representation and PostgREST writes `RETURNING 1`; an update by the row's key), and
the suite then looks, as its own role (postgres, bypassing RLS) and before the undo, for a row at the probe's key holding
every value the probe wrote (`T`), another value (`F`, a trigger stored it) or no row (`W`). Recalibrated with that rule,
18 persona outcomes on 5 probes changed, all `r` -> `T`, all K3 with a person column set to the family login linked to
tenant A: `data_breach_assessments.assessed_by` and `.discovered_by` and `privacy_complaints.assigned_to` (partner,
worker, viewer, manager A), `notifications.user_id` (the same four and company_admin A) and `thread_participants.user_id`
(manager A, the thread's creator). Each is a real write the old probes could not see: the table's SELECT policy (own rows,
or only admins and the privacy officer) refused the read-back. None is cross-tenant. The same personas' base writes (K0)
already landed in round 6; the tie admits a login linked to the row's tenant (the K3 rule: a person column is admitted
wherever the base write is), and the unlinked self-signup in the same columns is still refused, by the tie (`y`)
wherever a permissive policy admits the row. Rolled-back reproduction with both shapes side by side:
`scratchpad/t12/fix7/recal/repro_linked.sql`. That
`partner`, `worker_a` and `viewer_a` may create a breach assessment or a privacy complaint they cannot read is a
same-tenant role question, not a tie (left as it is).

**The files bucket's other namespaces (R6-SOI-FILES, FIXES7 L2).** The `files` probes now cover every namespace
`files_write_allowed` admits: `client-docs/{tenant}/`, `compliance/{tenant}/` and `{tenant}/`, each with A's and B's
tenant written literally, escaped (`%XX`) and cut (`?`, `#`), the climbs inside A's folder, a move and the two upserts;
and `{tenant}/employee-docs/{employee}/` for worker A's own employee, another employee of A and B's (44 probes, was 9).

**Every tie and term the header claims is reached (R6-HEADER-REACH, FIXES7 L3).** New probe kinds K10 / K10U (a column
a tie pins: the insert tie's `IS NULL`, the update guard's `pinned`) and K11 / K11U (a tenant column the tie holds to
the row's or the caller's tenant, set to tenant B): `business_entities.own_tenant_id` and `.referred_by_tenant_id`,
`clients.source_participant_id`, `tenant_ccss_credentials.private_key_secret_id` and
`tenant_proda_credentials.private_key_secret_id`. Where `business_entities`' own BEFORE trigger refuses the value before
the guard sees it, the update probes use another row of tenant A that the trigger lets through (a plan-management entity
with no referrer). The reachability check now runs over every covered table and every term shape, and the header
lists what no probe sees with the reason: insert ties seen on 247 of 253 covered tables, update ties on 229 of 234; of
1,143 tie terms, 1,093 are seen and the other 50 are refused or rewritten first by another rule. `subscription_plans`
is no longer counted among the relations not covered: the header now says it is not client-writable (anon and
authenticated hold no INSERT or UPDATE on it), so it is not a gap. 4,555 probes = 72,880 runs.

**Mutation check.** The verifier's five mutants now fail the matrix suite itself. Each is named with the probe that
catches it:
- N05: M166 / M168, ai_conversations K3. A `user_id` naming the signup login or the family login lands for A's writers.
- N10: 22 files probes under `client-docs/` and `compliance/` (M3682-M3706). For example, M3683 is A's staff writing
  B's namespace, and M3682 is B's staff writing A's.
- X1: M3377, tenant_ccss_credentials K10.
- X2: M498 / M500, business_entities K10 / K11.
- X3: M499 / M501, business_entities K10U / K11U.

X1U is the update-side counterpart of X1 (tenant_ccss_credentials' guard trigger dropped). It is caught by M3378 (K10U).

So are 13 new mutants, each loosening a permissive WITH CHECK:
- L01 agent_sessions: `user_id` dropped (M136 / M138).
- L02 ai_conversations: the tenant dropped (M162 K0).
- L03 notification_preferences: any `user_id` (M2138 / M2140).
- L04 audit_results: `auditor_user_id = auth.uid()` dropped (M283 / M285).
- L05 portal_requests: `requested_by` dropped (M2287 / M2289).
- L06 worker_referrals and L07 profile_change_requests: the requester dropped (M3618-M3622 and M2374-M2376). The row
  now reaches the tie, which refuses it (`y` where `r` was).
- L08 thread_participants: any `user_id` (M3418-M3423).
- L09 bom_items, L10 campaign_contacts, L11 cart_items: any parent row (M432, M546, M622 K0, and their K8s).
- L12 business_entity_members: the entity's tenant dropped (M517 K0).
- L13 user_presence: `user_id` dropped (M3435 K0U).

In L01-L12 the table's SELECT policy (or the USING of the same FOR ALL policy) repeats the condition that was dropped;
L13's USING is weaker (an OR). L01, L03 and L04 pass round 6's suite (990c6a9), so they belong to the masked kind that
L1 makes visible. L09 already failed round 6's suite. 19 of 19 killed (`scratchpad/t12/fix7/mut/results.tsv`; the
round-6 runs are in `scratchpad/t12/fix7/mut/r6/`).

The CI replica (all 117 suites of db-regression.yml, as CI runs them, with the two pending patches applied to scratch
copies) is green, and the matrix suite took 97.9 s.

## Merge with #4, #5 and #7 (task #12)

The branch now carries main with #4 (subcontractor claim two legs), #5 (two-person identity), #6 (suite null-safety),
#7 (helpdesk chatbot fixes) and the hotfix. The database was rebuilt from the merged migrations, and the self-check
of 20261029150000 passes.

**The gate.** On the rebuilt database `client_write_tie_gaps()` lists only `ndis_claims` (task #10, still open). No
earlier PR added a client-writable table or a client write policy. #5 revoked every client write on `user_roles` and
`auditor_assignments`, so they are no longer client-writable. #4's, #5's and #7's own tables (`shift_authorized_amounts`,
`shift_awaiting_reauthorisation`, `auditor_accounts`, `user_role_history`, the help tables, `platform_support_tickets`)
have no client write grant. The gate's owner exemptions for #4, #5 and #7 now match nothing and are stale. They are
left in place. The hotfix's auditor_no_* policies on its five tables are still RESTRICTIVE.

**The audit constant.** #4's definer functions write seven new audit actions: `subcontractor_claim_amount_reset`,
`subcontractor_claim_authorized`, `subcontractor_claim_item_reset`, `subcontractor_claim_leg_recorded`,
`subcontractor_claim_rejected`, `subcontractor_claim_reopened` and `funder_payment_recorded`. #7's tenant-AI helper
writes `ai_connection_unreadable` with the service role. All eight are now in `audit_server_only_actions()`
(20261029152000), so a client can no longer forge them. `external_ids_audit_ties_regression` A8 failed on the merged
tree until then. A10 now names the three that A8's scan cannot see.

**The matrix, regenerated** (`cross_tenant_matrix_regression.sql`; generator `scratchpad/t12/merge/gen/`):
- Coverage is 301 client-writable relations, 299 of them covered, with 4,519 probes = 72,304 runs. `user_roles` and
  `auditor_assignments` left the matrix, and so did their accepted entries.
- #4's `invoices_no_client_shift_source` refuses a client's invoice whose source is a shift before RLS runs. Left
  as it was, the regenerated suite would have stopped seeing ten of invoices' insert-tie terms. One rolled-back mutant
  shows the gap: with `billing_care_plan_id` dropped from the insert tie, that version of the suite still passed.
- The fix: invoices' fixture rows and probe row now carry the `expense` source type. The regenerated suite catches that
  mutant (M1808).
- The `client_shift` and `shift` types are still probed by K4 and K8. Every persona now gets #4's refusal (`x`).
- 1,094 of 1,143 tie terms are seen. Probe numbers (M<n>) in the round sections above refer to the round-7 file.

**Other suites.**
- `subcontractor_claim_two_legs_regression` R5c used to insert a forged `shift_authorization_reset` row as a client.
  Now it checks that the client insert is refused (`audit_logs_client_own_row`). It then writes the forged row as the
  owner, so the rest of R5c still runs on it.
- `two_person_identity_regression` EM2 and EM10 used to link a tenant-less login with no link to the tenant. #12's
  insert tie refuses that. These two checks now use an ordinary login of the admin's own tenant. No app code writes
  `business_entity_members` directly; invite-entity-member uses the service role, and EM2 still covers it.

---

## Advisor re-sort (12 Dec 2026)

**Trigger:** prod security advisors `anon_security_definer_function_executable` and
`authenticated_security_definer_function_executable`. Prod held 690 client-executable SECURITY DEFINER overloads in
`public` (73 anon, 617 authenticated only; no other schema). Each was sorted by its callers: `supabase.rpc` names in
`src/`, every edge function (and whether it calls with the user's JWT or the service role), RLS policy expressions,
and non-definer function bodies (a definer helper called from invoker code keeps its client grant).

**Public by design, anon kept (73 → 68):**
- Knowledge Hub feeds (3) and careers pages `public_careers`, `public_career_position` (owner decision,
  `20261001010000`; return published positions only).
- Policy helpers `tenant_tz`, `upload_read_allowed` (already allowlisted, phase A4).
- 61 `worker_mobile_*` RPCs the `/m` worker app calls with the anon key and a PIN session token; each validates the
  token (directly or through `_worker_mobile_space_guard`). The anon allowlist now holds all 68 (`anon_definer` in
  `supabase/tests/security_catalogue_gate_regression.sql`, read by `security-definer-guard.test.ts`; 19 Dec 2026).
  Added since: `worker_mobile_report_absence` (P06, 23 Dec 2026, migration `20261223140000`): the worker says they
  can't work one of their own rostered shifts. It validates the session and that the shift is the session's worker's,
  and `_record_shift_absence` checks again under the shift's row lock; pinned by
  `supabase/tests/missed_checkin_sick_call_regression.sql` (S8-S11, S16).
  Added since: `worker_mobile_get_telehealth` (P11, 24 Dec 2026, migration `20261224152500`): read-only. It
  validates the PIN session and returns the telehealth link of one shift only when that shift is the session's
  worker's, in the session's organisation, booked and not ended more than 12 hours ago; any other shift gives null.
  Not anon, but noted here because it is served without a login: `calendar_feed_ics` (same migration) is the service
  role's only, called by the `calendar-feed` edge function and the Rust route with a feed token from the URL path.
  Accepted risk while the edge function serves feeds: Supabase's own function logs may record request paths, so
  whoever can read those logs could read a live token. The Rust route redacts the token (`loggable_path`); until the
  cut-over, a link that may have leaked is stopped with `revoke_calendar_feed` (or by its maker making a new one).
  Since P11B (migration `20261224215900`) links are on the app's own host, `/calendar/<token>.ics`, which
  `vercel.json` rewrites to the edge function, so Vercel's request logs see the path too: the same risk, the same
  remedy. The same migration made the tenant checks null-safe and took the ICS helpers away from anon and
  authenticated, and made the line folding linear (a long field no longer costs seconds per fetch). The function counts
  a caller's misses by Vercel's forwarded address only when the request carries `CALENDAR_FEED_PROXY_SECRET`, since a
  direct caller can forge the header. Accepted until the owner decides: nothing sends that secret yet (vercel.json can
  add request headers only through legacy routes, which this vercel.json cannot use; Routing Middleware would need the
  `@vercel/functions` package), so misses through the proxy share Vercel's addresses. That only turns other misses
  into 429s; live feeds are looked up first. A Vercel Firewall rate limit on `/calendar/*` is the other remedy.
  The TypeScript list it replaces held 7 worker RPCs (3 of them closed below), `has_role` and `get_user_tenant_id`;
  on a database built from the migrations anon can execute none of those five.

**Signed-in use, authenticated kept (~600):** ~530 called from `src/`; 44 RLS / invoker helpers; 6 called by edge
functions with the caller's JWT (`_caller_delivery_entity`, `auditor_open_worker_document`, `mportal_document_access`,
`mportal_request_statement_resend`, `refer_provider_subcontractor`, `save_pm_intake_extraction`); ~20 with no UI
caller yet but a caller check in the body (`client_record_for_caller`, `complete_breach_assessment`,
`set_engagement_classification`, `enable_upload_enforcement`, …). The authenticated advisor warning stays on these:
it is the expected shape of an RPC API, and each body's guard is what protects it.

**Closed by `20261212121420_close_unused_definer_grants.sql` (18; service_role kept):**

| Function | Was | Why closed |
|---|---|---|
| `family_portal_user_from_token` | anon + auth | Only the family-portal-chat/-data/-feedback edge functions call it, with the service role. July's sweep revoked it; `20260930020100` granted it back. |
| `worker_mobile_clock_in`, `_clock_out`, `_get_board`, `_list_qualifications` | anon + auth | No caller; the app moved to `check_in`, `complete_shift`, `get_work_board` and the profile RPCs. |
| `privacy_obligations_due(_tenant)` | auth | **Cross-tenant read:** any signed-in user could pass another tenant's id and read its open privacy complaints and breach descriptions. No caller. |
| `unverified_price_claims(_tenant)` | auth | **Cross-tenant read** of another tenant's unverified NDIS claim lines and amounts. No caller. |
| `resolve_engagement_classification`, `resolve_engagement_config` | auth | Any care plan's classification by id, no caller check. No client caller. |
| `sah_price_cap`, `tenant_has_capability`, `contractor_on_hold`, `resolve_invoice_provider`, `roc_version_for` | auth | Lookups by another tenant's id, no caller check. No client caller. |
| `add_business_days`, `incident_notification_due`, `scanner_is_working`, `tenant_jurisdiction` | auth | Harmless, but no client caller. |

Pinned by `supabase/tests/close_unused_definer_grants_regression.sql` (P: closed set; X: client calls refused;
K: public set still anon, feeds still run as anon; E: the user-JWT edge RPCs still authenticated).

## Forms that capture answers (23 Dec 2026, board task P01)

Migration `20261223120500_forms_capture_answers.sql`. Two new tables, `form_responses` and `form_requests`: client
roles hold SELECT only and there is no insert, update or delete policy, so every write goes through a definer function.

**Anon kept (2), added to `anon_definer`:** `worker_mobile_get_forms` and `worker_mobile_submit_form`, called by the
`/m` worker app with the anon key and a PIN session token. Each validates the token with
`worker_mobile_validate_session` first, then accepts only a shift of that session's organisation rostered to that
session's employee; the response is about the shift's client. Published, live forms of the same organisation only.

**Authenticated only (5):** `form_submit` (staff of the organisation, or a worker for a client they have a care
relationship with and only their own shift; office readers and auditors refused), `form_send_request` and
`form_cancel_request` (staff only, auditors refused), `mportal_forms` and `mportal_form_answer` (the participant or
family login through `_mportal_subject`; only requests addressed to that login).

**Not executable by client roles (10):** `_form_definition_check`, `_form_definition_ok`, `_form_answers_check`,
`_form_trim`, `_form_worker_shift_current`, `_form_portal_record` (invoker), `_form_snapshot`, `_form_fillable`, `_form_response_record`
(definer), and the trigger function `tg_surveys_published_definition` (definer only so it can call the definition
check when a form is published; it reads nothing else).

Pinned by `supabase/tests/forms_capture_answers_regression.sql` (X1 to X4, plus the S, P and M probes).
