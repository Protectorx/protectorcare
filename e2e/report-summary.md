## E2E click-through — every portal, desktop browser + phone app

Owner request: "need an Advanced click through in a browser and app version where applies for all the portals".

Playwright suite under `e2e/` that drives the real app — built from `release/2026-10-07` @ `ca07f49`, **no app code changed** — against an isolated **local** Supabase stack seeded with clearly-labelled E2E fixtures (`@e2e.test` logins, "E2E …" names). Projects: `desktop` (Chrome 1440×900), `iphone14-app` (phone apps), `pixel7-smoke` (key desktop pages + public site at 412px), plus `setup` (signs all 14 roles in through `/login`). Childcare is parked and was not visited. Nothing touches production: `e2e/support/env.ts` refuses any non-loopback URL.

### Results (whole suite, fresh seed)

**94 tests** in 15.6 min (2 workers) on 2026-10-08 against `ca07f49`: **68 passed**, **25 failed**, 1 skipped, 0 flaky. Of the passes, 14 are the `setup` sign-ins (every role through `/login`, landing recorded).

Every one of the 25 failing tests fails only on recorded app bugs (soft assertions — the rest of each flow still ran and its outcomes were asserted); none is a test issue. The 1 skip is the pay-slip test, unreachable because of bug 15. Run on a private local stack (project `e2eportals`, ports 556xx), separate from the shared dev stack.

### Coverage matrix (portal × desktop / phone)

| Portal | Desktop browser | Phone (app / phone width) |
|---|---|---|
| Auditor | 2/3 pass, 1 fail (bug #5) | 1/1 pass |
| Coordinator | 3/3 pass | 2/4 pass, 2 fail (bug #18, #20) |
| Plan manager | 2/4 pass, 2 fail (bug #16, #22) | 0/1 pass, 1 fail (bug #19, #20) |
| Provider admin | 8/15 pass, 7 fail (bug #1, #3, #10, #11, #12, #13, #14, #15) | 0/1 pass, 1 fail (bug #19, #20, #21) |
| PRTCAS admin | 3/5 pass, 2 fail (bug #1, #4, #17) | 0/1 pass, 1 fail (bug #19, #20, #21) |
| Public website | 6/8 pass, 2 fail (bug #9) | 3/4 pass, 1 fail (bug #9) |
| Subcontractor PRTCAS space | 7/8 pass, 1 fail (bug #2) | 1/1 pass |
| Support coordination | 3/3 pass | 0/1 pass, 1 fail (bug #19, #20) |
| Participant /m/p + family /m/f | n/a | 8/9 pass, 1 fail (bug #8) |
| Worker phone app | n/a | 5/8 pass, 2 fail (bug #6, #7), 1 skipped |

Notes: subcontractor *worker* is covered by sign-in/landing only. Phone column = `iphone14-app` for the phone apps (worker `/m`, participant `/m/p`, family `/m/f`, coordinator `/m/c`) and `pixel7-smoke` for desktop portals and the public site at phone width.

### What each portal run does

| Portal | Desktop browser | Phone |
|---|---|---|
| Public website | Header/footer sweep (every destination health-checked), Contact sales → `demo_requests` row, Book a demo (honest "email isn't set up"), Knowledge Hub article, careers listing → application (`applicants` row), contact form, signup with Turnstile unconfigured (auth user created), `/join` subcontractor registration + registered provider → `/pricing?registered=1` | Menu opens/navigates/closes, every menu + footer destination at 412px (no sideways scroll), contact form by tap, `/join` dialog fits and submits (`business_entities` row) |
| Provider admin | Sidebar sweep (~70 destinations), care-plan intake "Approve chain & run" (plan active, agreement drafted, client portal invite), registers, roster publish, Portals (client invite/suspend/reactivate/remove, family suspend/reactivate), email-domain SES state, **Tier 2 bank change** (worker asks on phone → admin 1 refused without MFA → opts in → 1 of 2 → admin 2 → 2 of 2 → approved), data-migration CSV dry run + commit, weekly invoices from completed shifts (one per participant-week), payroll award cutover + dry run, helpdesk, team chat, KB publish, email campaign, help assistant (AI stub) | Reload on a phone, 11 key pages at 412px, account menu, sidebar drawer |
| Coordinator | Lands on `/coordination`, sweep, caseload → record tabs, Add Goal (`care_plan_goals` row) | `/coordination` at 412px; `/m/c`: designated-coordinator sign-in, home/caseload/case/approvals/messages, **approve a participant's extra-service request from the phone** (request approved, shift created and offered) |
| Plan manager | `/entity` sections + workspace sweep, onboard a client from an NDIS plan PDF (AI stub reads it) → PRTCAS confirms in Portals, invoice photo intake (stub reader, over-cap flag) → check → enter → claims board, validation/submissions/rejections/remittance/risk/statements, re-sent invoice duplicate check | 5 key sections at 412px |
| Support coordination | Sweep, NDIA RFS logged → accepted → onboarding board (drag + keyboard) → active, engaged participant hub, goals, NDIA report compiled | 5 key sections at 412px |
| Subcontractor PRTCAS space | Landing, home panels, sweep, invite worker + send screening, onboard client → PRTCAS "Verify & activate" → counter n of 5, booking needs a cleared worker, invoices/remittance, accounting "not configured", message PRTCAS, leave PRTCAS (declare registration → PRTCAS verifies → choose plan → cancel) | `/entity`, `/provider-portal` at 412px |
| PRTCAS admin | Sweep, sales enquiry from the public site listed as a lead, public reimbursement claim → release → review → approve → queue → record payment → paid (`submission_payments` row), email domains / inbound card / access / monitoring, **audit export with dual MFA approval** | 5 key pages at 412px |
| Auditor | Every tab read-only, employee documents sheet, DB writes with the auditor's JWT refused | `/auditor` at 412px |
| Worker phone app | n/a | New starter sets PIN from the invite, PIN sign-in, geofenced check-in → shift wizard → done (status completed + note), Work tabs / Messages / Profile, leave + expense rows, shift swap w1 → w2, **participant request → coordinator approval → offer accepted** (shift rostered to the worker), document upload, pay slips |
| Participant `/m/p` + family `/m/f` | `/client`, `/family` at 412px | Every participant tab, agreement (preferred name refused, legal name signs), budget → statement → print + email resend (honest SES message), document request, nominate family + change sharing; full-access family budget/statements + nominee signs a variation; care-only family has no budget/statements/agreement |

### Real app bugs found (22)

Screenshots: `<report>/screens/<project>/<name>.png` in the run's report folder (every checked page and step is captured, pass or fail); failing steps also carry screenshot + trace in the HTML report.

| # | Sev. | Portal / page | Expected → actual | Evidence | Suspected file |
|---|---|---|---|---|---|
| 14 | **High** | Provider admin → billing | Completed shifts of an approved plan can never be invoiced in a new tenant: `bill_completed_shift` → `no_classification` for every shift; nothing (UI, approval chain, functions) calls `set_engagement_classification`. Repro: `bill_selected_shifts` on 3 completed priced shifts → billed 0. Seed sets it via the RPC so invoicing could be tested. | care-plan intake test (soft check), seed log | approval chain (`approve_pending_care_plan` / intake chain); `supabase/migrations/20260811110000_phase0_shift_engagement_binding.sql` |
| 15 | **High** | Provider admin → Payroll | Payroll can never run for a tenant created after 24 Jul 2026: Award Cutover "0/0 confirmed" with 8 active employees, cutover disabled; pay run "blocked — no active SCHADS award rates". `schads_worker_mapping` only filled by a one-off backfill. Pay slips unreachable. | `desktop/provider-payroll-cutover-blocked.png` | missing trigger/RPC on employee insert; `supabase/migrations/20260724080000_schads_worker_mapping.sql` |
| 16 | **High** | Plan manager → Onboard client | Attaching the NDIS plan → "Send to provider" fails with raw "new row violates row-level security policy": storage policy `pm_onboarding_entity_write` joins `business_entities`, unreadable for an approved PM. | `desktop/pm-onboard-sent.png` | storage policy `pm_onboarding_entity_write` |
| 22 | Med | Plan manager → Invoice intake | Re-sent invoice (same ABN + number) not flagged: reader's save hits `pm_invoice_intake_dedupe_idx`, function swallows it and returns 200 → UI "Details read from the document" while the row stays unread ("Unidentified provider — no number … duplicate check can't run"). Entering the number again shows raw "duplicate key value violates unique constraint invoices_tenant_number_live_uq". | `desktop/pm-invoice-duplicate-upload.png` | `supabase/functions/extract-provider-invoice/index.ts:196`; `PmInvoiceIntakePanel.tsx` |
| 19 | Med | Every staff portal on a phone | Signed-in admin / PM / SC / PRTCAS admin who reloads or opens a back-office URL on a phone lands on the worker PIN login (`/dashboard → /m/today → /m/login`): `MobileRedirector` runs before the session is restored (no `isLoading` check). Only `?desktop=1` escapes. | `pixel7-smoke/*-phone-reload.png` | `src/App.tsx` `MobileRedirector` |
| 18 | Med | Coordinator phone portal `/m/c` | Designated (employee) coordinator can't use it: sign-in ends at `/login?reason=session_expired`; `_mportal_viewer()` admits only `is_tenant_staff()`. Their participants' requests can only be decided by a manager-role coordinator. | `iphone14-app/coord-app-designated-login.png` | `public._mportal_viewer` |
| 17 | Med | PRTCAS → Form submissions | "Release (manual review)" of a public reimbursement receipt always fails: `release_quarantined_upload()` writes `audit_logs.tenant_id` NULL (23502). Receipt can never be opened while scanning is down. | `desktop/prtcas-submission-open.png` | `public.release_quarantined_upload` |
| 8 | Med | Participant / family → Agreement | Lines offered for signature are "$0.00" each while "Total agreed value" is the plan budget ($45,800), not the sum of lines. | `iphone14-app/participant-agreement-before-signing.png` | `public._draft_service_agreement`; `CarePlanUpload.tsx` |
| 7 | Med | Worker app → Check-in | After a successful check-in (RPC ok, "Checked in" toast) the screen stays on Check in — stale `["wm-shift", …]` cache. | `iphone14-app/worker-after-checkin.png` | `src/hooks/use-worker-mobile.ts` (`useCheckIn`), `OnShift.tsx` |
| 9 | Med | Public → Knowledge Hub | Every article crashes to the error boundary: `dbRpc(...).catch is not a function` (desktop and phone). | `desktop/public-knowledge-article.png` | `src/pages/public/KnowledgeArticle.tsx:47` |
| 1 | Med | Provider admin / PRTCAS → Franchise & Group | `/group-reporting`: `tenant_groups` → 500 "infinite recursion detected in policy". | `desktop/provider-admin-group-reporting.png` | RLS on `public.tenant_groups` |
| 2 | Med | Subcontractor owner sign-in | Approved subcontractor owner lands on `/entity` (partner portal) not `/provider-portal`: `invite-entity-member` grants `partner`; Login checks partner first. | `setup/login-subowner.png` | `supabase/functions/invite-entity-member/index.ts`; `src/pages/Login.tsx` |
| 4 | Med | PRTCAS → Compliance Docs | `/compliance-docs` bounces a signed-in admin to `/login` (→ `/dashboard`): checks `user` before auth loads. | `desktop/prtcas-admin-compliance-docs.png` | `src/pages/ComplianceDocs.tsx` |
| 20 | Med | Back-office pages on a phone | At 412px the top bar is 464px (GlobalSearch fixed `w-72`): bell + account menu off-screen, whole page scrolls sideways. | `pixel7-smoke/*-phone-topbar.png` | `src/components/GlobalSearch.tsx:222`; `AppLayout.tsx` |
| 3 | Med | Signup → demo workspace | "Demo workspace ready" but 0 shifts / 0 invoices: demo shifts refused by the qualification gate, `atomic-onboard` discards the errors. | `desktop/provider-dashboard-demo-banner.png` | `supabase/functions/_shared/demo-seed.ts`; `atomic-onboard/index.ts` |
| 12 | Low-Med | Provider admin → Finance | With no invoices yet only the empty state renders — no tab bar, so "From Shifts" (where Billing Ops sends you) is unreachable. | `desktop/provider-finance.png` | `src/pages/Finance.tsx` (~l.306) |
| 10 | Low-Med | Provider admin → Portals → Family | Full-access and care-only contacts both read "Consented access to care updates" (`access_scope` never read). | `desktop/provider-portals-family-suspended.png` | `src/lib/portal-users.ts` `familyRows()` |
| 11 | Low-Med | Provider admin → Email campaigns | With SES unconfigured "Send now" says "Queued 7 emails…" with no warning. | `desktop/provider-campaign-send.png` | `src/pages/EmailMarketing.tsx` |
| 21 | Low-Med | Back-office phone menu | After tapping a sidebar item on a phone the drawer stays open over the new page. | `pixel7-smoke/provider-admin-phone-drawer-navigated.png` | `src/components/AppSidebar.tsx` |
| 6 | Low | Worker app → Messages | PIN-only worker sees raw "no_account" next to the friendly message. | `iphone14-app/worker-messages-raw-error.png` | `src/pages/mobile/Messages.tsx` |
| 13 | Low | Provider admin → Payroll | Message says "re-run with allowLegacyRates" — an internal option the user can't set. | `desktop/provider-payroll-dry-run.png` | `src/lib/payroll-engine.ts` |
| 5 | Low | Auditor portal | Every load fires `link_my_employee_record` → 403. | `desktop/auditor-home.png` + check attachment | `src/contexts/AuthContext.tsx` |

Observations not filed (unconfirmed): an SC RFS moved to Active creates no engaged participant; PRTCAS Admin shows "Total Tenants 1".

### Not exercised / stubbed

- **SES (email):** unconfigured on purpose; every emailing flow was checked for an honest result (bug 11 is the exception). Auth mails go to the stack's Mailpit and the seed/tests follow the real links.
- **Twilio (SMS):** unconfigured → `sms_unavailable` path. **Stripe:** unconfigured, no payment taken. **Xero/QuickBooks/MYOB:** "Connect" → not-configured error.
- **AI:** deterministic OpenAI-shaped stub `e2e/support/ai-stub.mjs` (LLM_PROVIDER=ollama → `:55690`): fixed plan ("Erin Extracted"), fixed invoice E2E-INV-001, canned assistant answer — proves wiring, not model quality.
- **Malware scanning:** none locally → uploads stay quarantined; manual-release path tested (bug 17). **Turnstile:** unconfigured. **GPS:** test double at the participant's address. **PRODA/PACE, NDIA bulk upload:** not reachable; claims stop at the submission queue. **Pay slips:** unreachable (bug 15). **Childcare:** parked.

### Test data (local DB only)

`e2e/seed/seed.ts` wipes previous E2E fixtures (only `@e2e.test` users, "E2E …" organisations, and the PM-intake records tests create in the PRTCAS tenant) and rebuilds through real flows where one exists; each step is logged with how it was made (`e2e/.state/fixtures.json` → `seedLog`).
- **Real flows:** public signup → atomic onboarding; worker invite → PIN setup; portal-invite → Mailpit link → password (participant + 2 family); create-auditor; register-business-entity → PRTCAS invite-entity-member → record_onboarding_review (PM, SC, subcontractor); invite-entity-worker.
- **App RPCs:** recruitment_save_position, mportal_set_family_access, set_coordinator_designation / assign_coordinator, approve_pending_care_plan, draft_service_agreement_for_plan / send_service_agreement, staff_set_legal_nominee, set_participant_engagement, set_engagement_classification (bug 14 workaround).
- **PostgREST as the signed-in manager/coordinator (what the screens do):** employees, qualifications, participants, family contacts, care plans, funding buckets, shifts; TOTP enrolment via the Auth MFA API.
- **SQL (prerequisites with no in-app flow):** PRTCAS tenant `is_platform`; vault `service_role_key`; PRTCAS platform admin + approver role grants; tenant upgraded to Enterprise + all modules (operator step); second company admin / manager / coordinator joined to the tenant (no in-app staff-login invite). Tests use SQL to read outcomes and to reset subcontractor transitions between runs.

### How to run

```bash
e2e/stack/make-stack.sh                    # isolated project e2eportals, ports 556xx (local only)
cd e2e/.stack && supabase start && supabase db reset && cd -
npm run e2e:build                          # build against the local stack → e2e/.dist
npm run e2e                                # seed, start AI stub + preview (:5199), run all projects
E2E_SKIP_SEED=1 npm run e2e -- --project iphone14-app   # reuse the last seed
```
Chromium only (`E2E_CHROMIUM_PATH` or `/opt/pw-browsers/chromium`). Reports go to `E2E_REPORT_DIR` (default `e2e/.report`): `html/`, `results.json`, `screens/<project>/…png`, traces for failures. Sandbox-only (not committed): the edge runtime needed the proxy CA and pre-cached `esm.sh`/`deno.land` imports in a scratch copy of `supabase/functions`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01NyeZFuAc7qvfFRTe1T8bDV
