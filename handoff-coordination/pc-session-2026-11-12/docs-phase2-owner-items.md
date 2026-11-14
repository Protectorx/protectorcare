# Docs phase 2: what the packages left for the owner (2026-11-14)

From run wf_6d88c177-2c2 (149 agents, all done): 97/97 pages, 205 generated guides, 184 verify findings (5 high), 181 applied, 3 rejected with reasons. Package heads are pushed (docs/p2-wp3..wp15). Merged with no conflicts on docs/p2-integration @ 5a172483 (on top of WP1b dd562d8e); WPZ integration running (wf_fe125dfd-943).

## Process incident

- The WP4 writer of data-export-import-and-deletion.md published that page as a PRIVATE claude.ai artifact (https://claude.ai/artifact/UMvvqNCUHHBAoLPV5pxLg1), against the no-external-services rule. It was private. RESOLVED 2026-11-14: the artifact no longer exists (deleted).

## Problems left per package (verbatim from the integrators)
### WP3 problemsLeft (8)
 - SECURITY, needs a code fix (docs only list it): NEW-shared-44. Secure messages and their threads are visible to the whole organisation at database level, so any staff login, viewers included, can read every conversation through the API.
 - SECURITY, needs a code fix: NEW-staff-employee-11. Viewers and other logins with no linked staff record can approve or reject any leave request and check out (or delete) any attendance, because the worker policies don't restrict them (supabase/migrations/20260723070000_worker_scoped_rls_sweep.sql).
 - SECURITY: NEW-shared-23. The browser login rate limit always lets people through: the 429 answer is treated as an error and the check fails open.
 - SECURITY, owner to decide: NEW-shared-71. A team invitation can be accepted on a password-only session, without the second factor.
 - Owner (D1): a company admin locked out at /mfa has no way in the app to reach ProtectorCare support (NEW-shared-24). A support channel needs to be named.
 - WP2 (guides.ts owner): the hand-written guide notification-preferences promises the switches work ('stop emails'), but nothing reads them (NEW-shared-31). It needs a lead line or note citing that gap.
 - Owner: the new gaps (NEW-shared-11..74, NEW-staff-employee-11..24) are only in the folder READMEs. Under D9 they still need to go into _gaps.md.
 - NEW-staff-employee-23 (offers on approval go only to provider firms in the listing's own organisation) is unconfirmed. Check it against real tenant data before it is described on a page.
### WP3 rejected (0)
### WP4 problemsLeft (6)
 - The data-export-import-and-deletion page writer accidentally published the page as a private claude.ai artifact: https://claude.ai/artifact/UMvvqNCUHHBAoLPV5pxLg1. This broke the no-external-services rule. Nobody has deleted it; only the user can ask for that.
 - The GAP-008 register wording ('affects only Finance') is wrong: no page reads hidden_fields (Finance.tsx destructures isFieldHidden but never calls it). The owner needs to correct _gaps.md (D9).
 - NEW-staff-admin-setup-74 (Security): redeliver_webhook accepts any tenant staff and switches back on an endpoint an admin disabled on purpose. It needs a code fix, not just a docs note.
 - NEW-staff-admin-setup-95 (Verify): invoice import passes DD/MM/YYYY due_date strings into a DATE column unconverted. Whether that breaks depends on the database DateStyle, which needs a runtime check.
 - Not checked (needs production): qualification-expiry-reminders is set to verify_jwt=true while the cron sends the new-format service_role key, so the daily reminder cron may be refused at the gateway. Check the function logs.
 - Hand-written guides in src/lib/help/guides.ts (outside this package) have errors: update-company-details lists platform_admin, who can't save (NEW-42), and invite-team-member says to open Employees in the left sidebar, which may be missing when the hr module is off.
### WP4 rejected (0)
### WP5 problemsLeft (0)
### WP5 rejected (0)
### WP6 problemsLeft (4)
 - The 'why can't I roster this worker' pin is decided by a tie. fix-cannot-roster (the fixture, and WP5's real guide, which has the same matching words) scores 7.6. publish-roster-week, broadcast-vacant-shift and the hand-written create-shift also score 7.6 and lose only because their titles sort after 'Fix …'. If a later guide adds the word 'can't' or 'this' to its error messages, it will beat fix-cannot-roster. This needs re-checking when WP5 and WP6 are merged together.
 - NEW-staff-admin-operations-26 is a security item and is not in the user docs. The clients_update policy lets any member of the organisation soft-delete a client through the API; only the browser stops managers. It needs an owner or security review.
 - NEW-52, NEW-54 and NEW-58 are marked Plausible in the README. They depend on the database time zone and on runtime ordering, and no page cites them.
 - _gaps.md was not changed (decision D9). The 51 NEW ids need the owner's review before they go into the register.
### WP6 rejected (0)
### WP7 problemsLeft (4)
 - Unsettled facts in the code (worth raising with the owner): Support at Home claims can't start (NEW-31); quarter dates and carryover go wrong in Australian time zones (NEW-32/33); the NDIS bulk claim CSV fails RegistrationNumber on every row (NEW-21); the Needs attention card is always empty (NEW-41). The sah-claims guide is kept, but its lead and notes say claims can't be built yet.
 - Security items are listed in the README only, not on pages: NEW-29 (fetch-ndis-price-guide has no role check and writes with the service role), NEW-57 (Release holds needs no MFA, and a platform admin's release isn't limited to its own organisation), NEW-63 (a scheduled report saved with no columns emails every employee column, including BSB, address and super fields, to any address).
 - Corrections to the register for the owner (D9): GAP-008 is wrong, because Field Visibility affects nothing, not just Finance. GAP-016 doesn't list Costing & invoicing or Shift profitability for admins (now NEW-19).
 - The hand-written add-prices guide in src/lib/help/guides.ts (WP2's file) still calls Sync from NDIA 'the official price list' (NEW-23). Not changed here because it is outside this package.
### WP7 rejected (3)
 - {"finding":"15 (part). ndis-pricing-and-claims: deletion claims at lines ~191 and ~221 ('The database accepts deletions only from these roles')","reason":"The code doesn't contradict these. fetch-ndis-price-guide only upserts (inserts or updates) and never deletes, so the restrictive staff_write_delete policy really does limit deletions to managers and admins. Only the add/change wording was narrowed."}
 - {"finding":"4 (part). reporting: 'Add a Not available note with a new gap'","reason":"Not a new gap: the folder README's NEW-staff-admin-finance-66 already records that 'Scheduled' shows even when the save was refused. I extended that entry to cover 'Schedule removed' and cited it, instead of opening a duplicate."}
 - {"finding":"Several (9, 10, 11, 13, 16 and others): 'Raise the guide's version'","reason":"Per the task instructions these guides have never shipped. When the lock refused the changed guides, I deleted src/lib/help/generated/staff-admin-finance.ts and .lock.json and regenerated, so every version stays at 1 (18 guides, REVISION 1)."}
### WP8 problemsLeft (2)
 - NEW-staff-admin-compliance-37 (the incident escalation chain never runs) and -33 (restrictive-practice forms open an empty tab) come from reading the code. Neither was checked in a browser.
 - NEW-staff-admin-compliance-17 is marked Verify: regulatory deadline alerts probably show the due time in UTC because to_char runs without the organisation's time zone. It is not cited on any page.
### WP8 rejected (0)
### WP9 problemsLeft (2)
 - src/test/help-assistant.test.tsx has 2 failing worker tests. Neither can be fixed inside WP9's files: the file is outside the add-list, and no page edit can fix them without crippling the guides. (a) Line 343 hard-codes the worker intro as 'change my password' / 'update my details'. Now that worker-submit-timesheet and worker-request-leave-web exist, helpIntro correctly shows 'submit my timesheet' / 'request leave'. The 'All guides (N)' count also needs ALL_GUIDES instead of HELP_GUIDES. (b) The handover test asks 'where do I see my pay slips' as an unanswered question, but worker-payslip-download now answers it. The phase-2 branch (dd562d8e) has the same assertions, so they break whenever WP9 merges. A verified patch (all 26 tests pass with it) is at C:\Users\pc1\AppData\Local\Temp\claude\ab1a2b211037e064\6dd2223c-5d72-4904-8513-6e68e79e9fa9\scratchpad\wp9-help-assistant-test.patch. It uses the new intro text, counts ALL_GUIDES worker desktop guides, and changes the question to 'how do I add prices'.
 - The hand-written guide mobile-change-bank in src/lib/help/guides.ts (not WP9's file) says bank and super changes take effect 'from the next pay run'. The code applies an approved change 24 hours after approval, through a cron job that runs every 30 minutes, so a pay run inside that window uses the old details.
### WP9 rejected (0)
### WP10 problemsLeft (5)
 - NEW-firms-25 (security): invite-entity-worker accepts a free-text role from the caller, so an owner or admin calling it directly can create another admin or owner member. This needs a code fix; the docs only record it.
 - NEW-firms-24 (security, not checked against a live database): Deactivate leaves the member's employee role, workspace tenant and employees row in place, so they can probably still read the firm workspace's client records. The page states only the verified part and tells admins to contact Protector & Care.
 - NEW-applicant-11 needs a live check: invite links (admin inviteUserByEmail) may be rejected by the PKCE browser client, so /reset-password may show 'Invalid or expired link' for every applicant and firm invite. The page gives the Request new link fallback.
 - NEW-firms-31: approving a family request on the firm card or the Provider Portal never sets expires_at and sends nothing. A family member who asks again is reset to pending, so approval alone doesn't let them in. The page has a Not available callout for it; the product needs a fix.
 - WP13 (provider/) refers to Guide `provider-family-request` in Related but must not define it: WP10 generates it into firms.ts. Whoever integrates WP13 should keep it from defining the same id.
### WP10 rejected (0)
### WP11 problemsLeft (0)
### WP11 rejected (0)
### WP12 problemsLeft (2)
 - NEW-support-coordinator-63 (Security, not cited on any page): _is_participant_coordinator does not check that the firm is active or is a support-coordination firm. Suspension does not end engagements, so a member of a suspended firm can still call decide_job_listing and raise_job_listing. This needs a code fix, not only a docs note.
 - Owner decision D9: the 26 NEW-support-coordinator-* gaps in docs/platform/support-coordinator/README.md need to go into the gap register (_gaps.md).
### WP12 rejected (0)
### WP13 problemsLeft (5)
 - Workflow-level warning (not a failure): provider-family-request is named under Related on your-portal.md and workers-and-portal-access.md. It resolves once WP10 (firms) is merged.
 - NEW-provider-43 is a security issue that needs a code fix, not just a docs note. Any active member of a business, field workers included, can mark its own compliance documents verified through the API (bed_member_rw is FOR ALL with no column guard).
 - NEW-provider-14 needs an owner decision: field workers can see the business's delivery claims and remittances on /provider-portal.
 - NEW-provider-41 and NEW-provider-42 are PRTCAS-side gaps: there is no screen to verify a renewal from an approved subcontractor, or to fully reinstate an auto-suspended one. Until they are fixed, the provider pages can only say 'message PRTCAS'.
 - NEW-provider-71 (the sidebar keeps the subcontractor links after exit) was found by reading the code and has not been checked in a running app.
### WP13 rejected (0)
### WP14 problemsLeft (4)
 - Owner D1 wording: the GAP-001 callouts on access-views-and-staff.md say 'Contact ProtectorCare support', as the D1 default requires. For PRTCAS staff this is circular, because they are the support login. The owner should confirm the wording for operators.
 - The 44 NEW-prtcas-operator gaps in the README need the owner's decision for the register (D9). Two of them need an owner or security check: NEW-65 (allocating to a 'Subcontractor (umbrella)' provider created on NDIS Providers gets past the BR-1 approval check) and NEW-95 (knowledge_articles publish and unpublish are browser updates guarded only by tenant isolation in the repo migrations; not checked against production).
 - Not checked against production: GAP-076 (the Tenants tab shows only your own tenant) and NEW-74 and NEW-95 rest on the repository's migrations and functions only. Production has schema drift beyond the repo.
 - Related links to access-views-and-staff.md#switch-between-the-prtcas-and-tenant-admin-views on three sibling pages depend on that heading staying as it is.
### WP14 rejected (0)
### WP15 problemsLeft (0)
### WP15 rejected (0)

## 2026-11-14 later

- **WP1b fix round 3 verify (wf_9917be70-784) done:** 8 findings upheld (6 distinct, 1 medium), 2 refuted. Full text: `wp1b-fix-round-3-verify-survivors.json`. Per R-ROUNDS these go to the owner; no round 4. The medium one: a how-to question ending in "is not switched on" now gets "The message you saw" on the enable-module card (search.ts:263, regression from 1edf9d4c).
- **Owner asked to fix 5 security leads** (messages RLS; leave approval/attendance by staff-less logins; compliance docs self-verify; login rate limit fail-open; invite-entity-worker role minting). Workflow `security-five.js` (wf_e85b9877-262, cap 3) builds on fix/sec-messages, fix/sec-leave-docs, fix/sec-app off main 8d5fab69 (worktrees pc-wt/sec-a..c); verify with mutation testing; at most 2 fix rounds; then escalate. Migrations 20261114100000/110000/120000 will need the owner's SQL paste after merge; invite-entity-worker needs a CLI deploy (owner OK).
- **WPZ** (wpz-integration.js, wf_fe125dfd-943, cap 2) running on docs/p2-integration (pc-wt/wpz) + docs/p2-int-tests (pc-wt/wpz-tests).
