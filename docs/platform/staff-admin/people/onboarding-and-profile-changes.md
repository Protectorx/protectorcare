---
title: Worker onboarding and profile changes
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: [onboarding-approvals]
routes: [/hr/onboarding-approvals, /admin/profile-change-approvals]
sources:
  - src/pages/OnboardingApprovals.tsx
  - src/components/hr/OnboardingReviewDrawer.tsx
  - src/hooks/use-worker-readiness.ts
  - src/lib/worker-readiness.ts
  - src/components/worker/TaxDeclarationForm.tsx
  - src/pages/ProfileChangeApprovals.tsx
  - src/components/admin/Tier2StepUp.tsx
  - src/lib/admin-design.ts
  - src/components/QueryError.tsx
  - src/components/AppSidebar.tsx
  - src/components/provider/ProviderSidebarBody.tsx
  - src/lib/provider-workspace.ts
  - src/lib/modules.ts
  - src/App.tsx
  - src/pages/Admin.tsx
  - src/components/security/MfaSettingsCard.tsx
  - src/lib/payg-tax.ts
  - src/lib/payroll-engine.ts
  - supabase/migrations/20260930030000_worker_onboarding_readiness.sql
  - supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql
  - supabase/migrations/20260807104000_shift_not_taken_path.sql
  - supabase/migrations/20260722070000_employees_bank_cutover.sql
  - supabase/migrations/20261028100000_worker_shift_guards.sql
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
  - supabase/migrations/20261002050200_tier2_mfa_bank_super.sql
  - supabase/migrations/20260724010000_module6b_profile_change_review_cooling_off.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [review-onboarding, approve-profile-change]
gaps: [GAP-001, GAP-049, GAP-052, NEW-staff-admin-people-31, NEW-staff-admin-people-32]
status: current
last_verified: 444becf
---

# Worker onboarding and profile changes

Two review queues for the details workers give you. **Onboarding Approvals** is where a new worker's
onboarding lands once they send it from the phone app or the web Worker Portal: you check their details,
their first-shift checklist and their tax file number (TFN) declaration, then approve and activate them or
send the onboarding back with a note. **Profile Change Approvals** is where a worker's later changes to
their bank, super or emergency-contact details wait for a company admin. Emergency-contact changes apply
as soon as they are approved. Bank and super changes need an approver whose session is verified with
MFA, can need a second approver, and apply only after a 24-hour cooling-off. During it, an admin can
cancel the change, and so can the worker from the web Worker Portal.

## Approve a worker's onboarding or ask for changes

### What it's for
Check a new worker's details, first-shift checklist and tax declaration, then approve and activate them or send the onboarding back with a note.
Until you approve it, the worker's checklist shows "Approved by your manager" as not done.

### Who can do this
- Company admins, managers and platform admins — the page admits these roles, and the **Onboarding Approvals** module must be switched on for your organisation.
- The server accepts the decision only from a manager, company admin or platform admin of the worker's own organisation.

### Before you start
- The worker has sent their onboarding from the phone app or the web Worker Portal. Managers and admins get an "Onboarding ready for review" notification that opens this page.
- Have the worker's bank document to hand if you want to check their account: the panel shows the full account number, but only a masked super member number and USI.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Onboarding Approvals**, or the "Onboarding ready for review" notification |
| Manager | Sidebar → **Human Resources** → **Onboarding Approvals**, or the "Onboarding ready for review" notification |

Page: `/hr/onboarding-approvals` · Tab: **Pending**

### Steps
1. In the sidebar, under **Human Resources**, open **Onboarding Approvals**. `→ /hr/onboarding-approvals`
2. On the **Pending** tab, click **Review** on the worker's row.
3. Check **Personal**, **Bank details**, **Superannuation** and **Emergency contact** in the panel that opens.
4. Check **Before the first shift**: a red cross marks a required item that is still missing.
5. Check **Tax file number declaration**. If the worker gave you a signed paper form, click **Record a paper declaration** and key it in first.
6. To send the onboarding back, type what needs fixing in **Feedback (required if requesting changes)** and click **Request changes**.
7. To approve, click **Approve & activate**.
8. If the panel then lists items that are still outstanding, click **Approve anyway** to approve regardless, or close the panel and wait for the worker to finish them.

### What you see after
- "Onboarding approved — worker activated" — the panel closes and the worker moves to the **Approved** tab. If the worker has a web login, they also get a notification that they are approved to work.
- "Changes requested — the worker sees your note" — the worker moves to the **Changes requested** tab. Your note shows on their checklist in the phone app and in the web Worker Portal, and a worker with a web login also gets it as a notification.
- When the worker sends their onboarding again, it comes back to the **Pending** tab and you get another notification.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Still outstanding: {items}." | You clicked **Approve & activate** while a required checklist item is still missing. Approving doesn't fill it in. | Click **Approve anyway** to approve regardless, or close the panel and wait for the worker to finish it. |
| "Please provide at least 10 characters of feedback" | You clicked **Request changes** with less than 10 characters in **Feedback (required if requesting changes)**. | Say what the worker needs to fix, in at least 10 characters. |
| "Couldn't load onboarding submissions." | The list of workers didn't load. | Click **Try again**. |
| "Couldn't check" | The **Before first shift** column didn't load for the list. | Reload the page. |
| "Couldn't load the readiness checklist." | The **Before the first shift** checklist didn't load. Without it, the panel can't warn you about missing items before you approve. | Click **Try again** in that section before you decide. |
| "Couldn't load the declaration." | The worker's TFN declaration didn't load. | Close the panel and open it again. |
| "You don't have permission to do that." | The server refused the decision: your login isn't a manager or admin of the worker's organisation, or the worker's record has been removed. | Reload the page. If it happens again, ask a company admin. |

### Rules behind it
- Only a manager, company admin or platform admin of the worker's own organisation can approve or send back onboarding. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if e.id is null or not public.is_tenant_staff(v_uid) or e.tenant_id is distinct from public.get_user_tenant_id(v_uid) then"` ; `supabase/migrations/20260723060000_worker_scoped_rls_foundation.sql` · `"OR public.has_role(_uid,'company_admin'::app_role)"`
- Sending the onboarding back needs at least 10 characters of feedback. The server checks this too, not just the panel. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"length(btrim(coalesce(_reason, ''))) < 10"`
- Approving marks the worker approved and active, and clears any earlier feedback. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"onboarding_rejection_reason = null, is_active = true"`
- **Approve anyway** appears when a required checklist item, other than the approval itself, is still missing. It is a warning only: you can still approve. — *Source:* `src/components/hr/OnboardingReviewDrawer.tsx` · `"r.items.filter((i) => i.required && !i.done && i.key !== "approval")"`
- **Approve & activate** stays greyed out while the checklist is loading. — *Source:* `src/components/hr/OnboardingReviewDrawer.tsx` · `"disabled={review.isPending || readiness.isLoading}"`
- Approving doesn't clear anything still missing: a screening gap still stops the worker being rostered, and payroll warns when no TFN declaration is on file. — *Source:* `supabase/migrations/20261028100000_worker_shift_guards.sql` · `"Cannot roster this worker: %"` ; `src/lib/payg-tax.ts` · `"no TFN declaration on file"`
- The worker app and a super fund are optional on the checklist. Personal details, emergency contact, bank account, TFN declaration, screening documents and your approval are required. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"jsonb_build_object('key', 'app', 'label', 'Worker app set up', 'required', false"`
- The full bank account number is shown to managers and admins of the organisation, and each time it is shown an entry is written to the audit log. — *Source:* `supabase/migrations/20260722070000_employees_bank_cutover.sql` · `"'employee_bank_decrypt'"`
- Each decision is written to the audit log together with the checklist as it stood. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'readiness', public._worker_readiness(e.id)->'items'"`
- When a worker sends their onboarding, every manager, company admin and platform admin of the organisation is notified, with a link to this page. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"perform public._notify_tenant_managers(e.tenant_id, 'Onboarding ready for review',"`

### Not available
> A document the worker uploads on the Documents tab of the web Worker Portal doesn't tick **Screening & compliance documents** on the checklist. Record the worker's screening result and keep their qualifications current instead. (GAP-049)

### Related
- [Record a worker's paper tax file number declaration](#record-a-workers-paper-tax-file-number-declaration)
- [Approve or reject a worker's bank, super or emergency-contact change](#approve-or-reject-a-workers-bank-super-or-emergency-contact-change)

### Help guide
```help-guide
id: approve-onboarding
version: 1
keywords: [onboarding, approve, activate, new worker, readiness, tfn, request changes, approve anyway, before the first shift]
roles: [platform_admin, company_admin, manager]
modules: [onboarding-approvals]
surface: desktop
route: /hr/onboarding-approvals
```

## Record a worker's paper tax file number declaration

### What it's for
Key in a TFN declaration the worker signed on paper, so payroll withholds their tax the way they declared.

### Who can do this
- Company admins, managers and platform admins — on the Onboarding Approvals page, which needs the **Onboarding Approvals** module.
- The server accepts it only from a manager, company admin or platform admin of the worker's own organisation.

### Before you start
- Have the worker's signed paper TFN declaration in front of you.
- The worker must be listed on the **Pending**, **Approved** or **Changes requested** tab. This panel is the only place staff can record a declaration.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Onboarding Approvals** → **Review** on the worker's row |
| Manager | Sidebar → **Human Resources** → **Onboarding Approvals** → **Review** on the worker's row |

Page: `/hr/onboarding-approvals`

### Steps
1. In the sidebar, under **Human Resources**, open **Onboarding Approvals**. `→ /hr/onboarding-approvals`
2. Click **Review** on the worker's row.
3. In **Tax file number declaration**, click **Record a paper declaration**.
4. Under **Tax file number**, choose the answer the worker gave. If it is **I have a tax file number**, type the number in the box below.
5. Under **Residency for tax purposes**, choose the worker's residency.
6. If the worker is an Australian resident, answer **Claim the tax-free threshold from this employer?**
7. Answer **Do you have a HELP, VSL, SFSS, SSL or TSL study loan?**
8. Check the name in **Name as signed on the paper form**.
9. Tick **I've checked this matches the worker's signed TFN declaration.**
10. Click **Record declaration**.

### What you see after
- "Paper TFN declaration recorded" — the section shows the declaration marked "paper form", and the checklist marks the TFN declaration as done.
- A number is shown only by its last 3 digits.
- Recording a declaration replaces the one that was on file.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Say whether you have a tax file number." | No answer is chosen under **Tax file number**. | Choose the answer on the paper form. |
| "That tax file number isn't valid — check the 9 digits." | The number fails the tax file number check. | Check each digit against the paper form. |
| "That tax file number isn't valid — check the digits." | The server refused the number for the same reason. | Check each digit against the paper form. |
| "Choose your residency for tax." | No residency is chosen. | Choose the residency on the paper form. |
| "Answer the tax-free threshold question." | The threshold question has no answer. It appears once you choose **Australian resident for tax**. | Choose the residency, then the threshold answer on the paper form. |
| "Answer the study and training loan question." | The study loan question has no answer. | Choose **Yes** or **No**. |
| "Type your full name to sign." | The name box has fewer than 2 characters. | Type the name as signed on the paper form. |
| "Confirm the declaration is true and correct." | The confirmation box isn't ticked. | Tick the box once you've checked the form. |
| "You don't have permission to do that." | The server refused: your login isn't a manager or admin of the worker's organisation, or the worker's record has been removed. | Reload the page. If it happens again, ask a company admin. |

### Rules behind it
- The number is checked against the ATO check digit in the browser and again on the server. — *Source:* `src/lib/worker-readiness.ts` · `"ATO check digit"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if not public._tfn_valid(v_digits) then raise exception 'invalid_tfn'; end if;"`
- A new declaration replaces the current one; the old one is kept as superseded. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"update public.employee_tax_declarations set superseded_at = now()"`
- The number is stored encrypted, and only its last 3 digits are kept for display. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"pgp_sym_encrypt(v_digits, public._pii_key())"`
- The declaration is recorded as a paper form entered by you, and the audit log records it without the number. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"_study_loan, _signed_name, 'staff_paper', auth.uid());"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"-- Audit without the number."`
- Payroll uses each worker's current declaration to work out the tax withheld. — *Source:* `src/lib/payroll-engine.ts` · `"Each worker's current TFN declaration decides how their pay is withheld."`

### Not available
> A worker who hasn't sent their onboarding yet isn't listed on **Pending**, **Approved** or **Changes requested**, so you can't record their paper declaration until they send it. The employee profile has no place to record one either (NEW-staff-admin-people-32).

### Related
- [Approve a worker's onboarding or ask for changes](#approve-a-workers-onboarding-or-ask-for-changes)

## Approve or reject a worker's bank, super or emergency-contact change

### What it's for
Decide on the bank, super or emergency-contact details a worker has asked to change.
Emergency-contact changes apply when you approve them. Bank and super changes need an MFA-verified approver and apply after a 24-hour cooling-off.

### Who can do this
- Company admins and platform admins — the page admits only these roles, and the sidebar link is shown only to them. Managers can't open it.
- Not the person who raised the request: the server refuses a review of your own change request.
- Bank and super only: your session must be verified with MFA, and while Tier 2 dual approval is on, a second, different approver must also approve.
- Tier 2 dual approval is one platform-wide setting that PRTCAS controls. You can't switch it for your organisation.

### Before you start
- A worker has asked to change their details. Company admins and platform admins get a "Profile change request" notification when one arrives. Open this page from the sidebar to decide it.
- To approve a bank or super change, your session must be verified with MFA. If the page shows a note that approving needs your second factor, use its **Settings → Security** link and click **Turn on two-factor authentication** first.
- The line under the page heading says whether Tier 2 dual approval is on. If it is, a second company admin must approve each bank or super change after you.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Profile Change Approvals** |
| Manager | You can't open this page. Ask a company admin. |

Page: `/admin/profile-change-approvals`

### Steps
1. In the sidebar, under **Human Resources**, open **Profile Change Approvals**. `→ /admin/profile-change-approvals`
2. Find the request in the table: **Change** lists the new details the worker sent, and **Risk** says what approving needs.
3. To approve, click **Approve**. While dual approval is on, a bank or super change shows **Approve (1 of 2)** for the first approver and **Approve (2 of 2)** for the second.
4. To reject instead, click **Reject**.
5. In the dialog, type a reason in **Reason (shown to the worker)…** if you want to give one, then click **Reject**.

### What you see after
- "Approved — the change applies after the 24 h cooling-off." — the change moves to **In cooling-off**, where **Takes effect** shows when it applies. A worker with a web login gets a notification saying roughly when.
- "First approval recorded — a second Tier 2 approver with MFA must approve before the 24 h cooling-off starts." — the row stays in the table and shows who gave the first approval. Your button now reads **Waiting for 2nd approver**.
- "Approved and applied." — an emergency-contact change is saved to the worker's record straight away.
- "Request rejected." — nothing changes on the worker's record. A worker with a web login gets a notification that the change was declined, with your reason.
- Decided requests leave the table. The page shows only requests waiting for a decision and changes still in cooling-off.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This needs a session verified with two-factor authentication. Turn MFA on in Settings → Security (or sign in again with your code), then try again." | Approving a bank or super change needs a session verified with MFA, and yours isn't. | Turn on MFA (**Turn on two-factor authentication** on the Security tab), then click **Approve** again. If you already use MFA, sign out and sign in again with your code. |
| "Waiting for 2nd approver" | You gave the first approval. A different approver must give the second. | Ask another company admin to open the page and click **Approve (2 of 2)**. |
| "A second Tier 2 approver must approve this — not the person who requested or first approved it." | You tried to give the second approval to a change you approved first. | Ask another company admin to approve it. |
| "you cannot review your own change request" | You raised this request yourself. | Ask another company admin to decide it. |
| "this request has already been reviewed ({status})." | Someone else decided the request after your page loaded. | Reload the page. |
| "Couldn't load {what}" | The change requests, the worker names or the approval policy didn't load. Until the approval policy loads, no requests are shown and you can't review. | Click **Try again**, or reload the page. |

### Rules behind it
- Only company admins and platform admins can open the page. — *Source:* `src/App.tsx` · `"/admin/profile-change-approvals" element={<ModuleRoute roles={["platform_admin", "company_admin"]}>"`
- The reviewer must be staff of the request's organisation and can't be the person who raised it. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"if v_uid = r.requested_by then raise exception 'you cannot review your own change request'; end if;"`
- Approving a bank or super change always needs an MFA-verified session, whether dual approval is on or off. — *Source:* `supabase/migrations/20261002050200_tier2_mfa_bank_super.sql` · `"if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;"`
- While dual approval is on, the first approval is only recorded. The second must come from a different person, and the 24-hour cooling-off starts at the second approval. — *Source:* `supabase/migrations/20261002050200_tier2_mfa_bank_super.sql` · `"if r.first_approved_by = v_uid then raise exception 'second_approver_required' using errcode = '42501'; end if;"`
- Dual approval is one platform-wide setting, switched by PRTCAS on its Access & roles page. It starts on, and counts as on when no setting is saved. — *Source:* `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"insert into public.platform_policies (key, value) values ('dual_factor_override', 'true'::jsonb)"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"where p.key = 'dual_factor_override'), true);"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"-- Access & roles (PRTCAS-only): the policy switch"`
- An approved bank or super change takes effect 24 hours after the final approval. A scheduled job applies due changes every 30 minutes, so it can land up to half an hour after the time shown. — *Source:* `supabase/migrations/20261002050200_tier2_mfa_bank_super.sql` · `"v_eff := now() + interval '24 hours';"` ; `supabase/migrations/20260724010000_module6b_profile_change_review_cooling_off.sql` · `"'apply-due-profile-changes', '*/30 * * * *'"`
- An emergency-contact change applies as soon as it is approved, with no MFA check and no second approver. — *Source:* `supabase/migrations/20261002050200_tier2_mfa_bank_super.sql` · `"emergency contact changes are unchanged (one Tier 2 approver, applied at once, no MFA)."`
- Rejecting is always a single action, and a reason is optional. — *Source:* `supabase/migrations/20261002050200_tier2_mfa_bank_super.sql` · `"rejecting stays a single action at any level"` ; `src/pages/ProfileChangeApprovals.tsx` · `"p_note: reviewNote || null"`
- Company admins and platform admins of the organisation are notified when a worker raises a request. — *Source:* `supabase/migrations/20260724010000_module6b_profile_change_review_cooling_off.sql` · `"AND ur.role IN ('company_admin','platform_admin')"`

### Not available
> There's no in-app way to add a new office login to your organisation (GAP-001). If dual approval is on and you are the only company admin, give the company admin role to another existing login in your organisation on the **Users & Roles** tab of the Admin page, or contact ProtectorCare support for a new login.

> The "Profile change request" notification opens the Worker Portal, not this page. Open **Profile Change Approvals** from the sidebar instead (NEW-staff-admin-people-31).

### Related
- [Cancel a bank or super change during its cooling-off](#cancel-a-bank-or-super-change-during-its-cooling-off)
- Guide `turn-on-mfa` (turn on MFA for your login)
- Guide `mobile-change-bank` (how a worker sends new bank or super details from the phone)

### Help guide
```help-guide
id: approve-bank-change
version: 1
keywords: [bank change, super change, emergency contact, profile change, approve, reject, second approver, cooling off, mfa]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /admin/profile-change-approvals
```

## Cancel a bank or super change during its cooling-off

### What it's for
Stop an approved bank or super change before it takes effect, for example if you think the request isn't genuine.

### Who can do this
- Company admins and platform admins — on the Profile Change Approvals page.
- The worker who asked for the change can also cancel it before it applies.

### Before you start
- The change is listed under **In cooling-off**: it has been approved and its cooling-off hasn't ended.
- **Cancel** acts at once. There is no confirmation step.

### Where
| You are | How to get there |
|---|---|
| Company admin | Sidebar → **Human Resources** → **Profile Change Approvals** → **In cooling-off** |
| Manager | You can't open this page. Ask a company admin. |

Page: `/admin/profile-change-approvals`

### Steps
1. In the sidebar, under **Human Resources**, open **Profile Change Approvals**. `→ /admin/profile-change-approvals`
2. Under **In cooling-off**, find the change. **Takes effect** shows when it applies and how long is left.
3. Click **Cancel** on its row.

### What you see after
- "Queued change cancelled." — the change will not apply. A worker with a web login gets a notification that it was cancelled by an administrator.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "only a queued (approved, not-yet-applied) change can be cancelled" | The change has already been applied or cancelled. | Reload the page to see where it is now. |
| "the cooling-off window has closed; this change is being applied" | The time in **Takes effect** has passed, so the change can no longer be stopped. | Ask the worker to send a new change request with the correct details. |

### Rules behind it
- Only an approved change that hasn't been applied or cancelled can be cancelled, and only before its effective time. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF r.effective_at IS NOT NULL AND r.effective_at <= now() THEN"`
- Staff of the organisation can cancel any queued change; a worker can cancel only their own. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF NOT (v_is_staff OR coalesce(r.requested_by = v_uid, false)) THEN"`
- The page records the reason "cancelled by administrator" on the request, and the worker is told an administrator cancelled it. — *Source:* `src/pages/ProfileChangeApprovals.tsx` · `"p_reason: "cancelled by administrator""` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"THEN ' by an administrator' ELSE '' END"`
- **In cooling-off** lists only approved changes whose effective time is still ahead. — *Source:* `src/pages/ProfileChangeApprovals.tsx` · `"new Date(r.effective_at).getTime() > Date.now()"`

### Not available
> A worker can cancel their own queued change from the web Worker Portal only. The phone app has no cancel. (GAP-052)

### Related
- [Approve or reject a worker's bank, super or emergency-contact change](#approve-or-reject-a-workers-bank-super-or-emergency-contact-change)
