---
title: Before your first shift
personas: [worker]
roles: []
modules: []
routes:
  - /m/today
  - /worker?tab=today
  - /m/profile?sec=tax
  - /worker?tab=profile
  - /m/profile?sec=details
  - /m/profile?sec=emergency
  - /m/profile?sec=bank
  - /m/profile?sec=quals
sources:
  - src/components/mobile/MobileLayout.tsx
  - src/pages/mobile/Profile.tsx
  - src/components/mobile/ReadinessCard.tsx
  - src/components/worker/WorkerReadinessPanel.tsx
  - src/components/worker/WorkerTaxCard.tsx
  - src/components/worker/TaxDeclarationForm.tsx
  - src/lib/worker-readiness.ts
  - src/hooks/use-worker-readiness.ts
  - src/pages/mobile/SetupPin.tsx
  - src/components/mobile/ds.tsx
  - src/lib/worker-mobile.ts
  - src/pages/WorkerPortal.tsx
  - src/components/hr/OnboardingReviewDrawer.tsx
  - src/lib/payroll-engine.ts
  - src/lib/payg-tax.ts
  - supabase/migrations/20260930030000_worker_onboarding_readiness.sql
  - supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql
  - supabase/migrations/20260807104000_shift_not_taken_path.sql
  - supabase/functions/worker-mobile-qualification-upload/index.ts
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [W07, W08]
gaps: [GAP-049, GAP-050, NEW-worker-14, NEW-worker-15, NEW-worker-16, NEW-worker-17, NEW-worker-51]
status: current
last_verified: 444becf
---

# Before your first shift

Before you start work, your organisation needs a few things from you so it can roster you and pay you
correctly: your personal details, an emergency contact, a bank account, a tax file number declaration,
current screening and compliance documents, and your manager's approval. The phone app shows what is
still missing in a "Before your first shift" card on Today. The web Worker Portal shows the same
checklist in a panel above its tabs. This page covers reading that checklist, sending your onboarding to
your manager, sending the changes your manager asks for, and filling in your tax file number
declaration. A file you store on the web Documents tab does not tick off the screening item (GAP-049).

## Check what you still need before your first shift

### What it's for
See which onboarding items are still open and where each one is fixed. The checklist is the same on the
phone and on the web, and it disappears once your manager has approved you and nothing required is left.

### Who can do this
- Workers in the phone app (signed in with your app PIN): the card is on Today.
- Workers with a web login linked to their worker record: the panel is at the top of the Worker Portal.

### Before you start
Nothing is needed. The checklist loads by itself when you open Today or the Worker Portal.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Today** → the **Before your first shift** card under the greeting |
| Worker (web) | Sign in on the web. A worker login opens the Worker Portal, with the **Before your first shift** panel above the tabs. |

Page: `/m/today` (phone) · `/worker?tab=today` (web)

Where each item is fixed:

| Item | On the phone | On the web |
|---|---|---|
| **Personal details** (date of birth, mobile and email) | **Add** opens **My details** (`/m/profile?sec=details`), then **Add missing details** | **Profile tab**: fill in **Date of birth (missing)**, and use **Edit Contact Details** for phone and email |
| **Emergency contact** | **Add** opens **Emergency contacts** (`/m/profile?sec=emergency`), then **Add emergency contact** | **Profile tab**: **Edit Contact Details**, then the **Emergency Contact** fields |
| **Bank account for pay** | **Add** opens **Bank & super** (`/m/profile?sec=bank`), then **Change bank** | **Profile tab → Bank**: **Bank Details** → **Request Change** |
| **Tax file number declaration** | **Add** opens **Tax declaration** (`/m/profile?sec=tax`) | **Profile tab → Tax declaration** |
| **Screening & compliance documents** | **Upload** opens **Qualifications** (`/m/profile?sec=quals`) | The link says **Documents tab**, but see Not available below |
| **Approved by your manager** | Not listed: the line under the card's heading says where it is up to | Listed with no link |

The super fund is optional. If you don't name one, the employer's default fund is used. On the phone it
appears in an "Optional:" line while other items are still open; on the web it is marked "(optional)".

### Steps
1. On the phone, tap **Today** in the bottom bar. `→ /m/today`
2. On the web, open the Worker Portal. `→ /worker?tab=today`
3. Read the line under **Before your first shift**. It says where your onboarding is up to.
4. Read each item still listed, and what it says is missing.
5. To fix an item, tap **Add** (or **Upload** for screening) on the phone, or click the link under the item on the web.

### What you see after
- "Finish these, then send your onboarding to your manager." — your onboarding hasn't been sent to your manager yet.
- "With your manager for approval." — it has been sent and your manager is reviewing it. You can still add missing items.
- "Your manager asked for changes." — your manager's note is shown under it.
- "Approved — a few things still need attention." — your manager approved you, but a required item is still open.
- "Missing: {fields}" on the phone, or "{link} — missing {fields}" on the web — which of your date of birth, mobile and email is still missing.
- "Sent — waiting for your manager" — shown under the bank account (on the web, also under the super fund) while the details you sent wait for your manager's review. Once your manager approves them, the item shows as open again until the change takes effect about 24 hours later, and is ticked off then. Don't send the details again in that time.
- "First shift {date}" — the date of your next rostered shift, shown next to the heading.
- On the web, each item has a tick (done), a clock (waiting for your manager) or an empty circle (still open).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t check your onboarding status." | The checklist couldn't be loaded. | Tap or click **Try again**. On the phone, check you have signal. |
| "a required screening/compliance document is missing, invalid or expired" | Shown under **Screening & compliance documents**: a document your organisation requires before shifts is missing, not yet accepted, or past its expiry date. | Ask your manager which document it is and how to get it to them. |
| "NDIS screening clearance is barred, suspended, excluded or expired" | Shown under **Screening & compliance documents**: your NDIS worker screening clearance is not current in your organisation's records. | Contact your manager or coordinator. |
| "no verified NDIS worker-screening record on file (this organisation requires one before rostering)" | Your organisation requires a screening record before rostering, and none is recorded for you. | Give your manager your NDIS worker screening details so the office can record them. |
| "{count} qualification{s} expired" | One or more qualifications on your file are past their expiry date. | Upload the renewal in the phone app: **Profile** → **Qualifications**. Your manager checks it. |

### Rules behind it
- The checklist is worked out on the server each time it loads. The required items are personal details, an emergency contact, a bank account, a tax file number declaration, screening and compliance documents, and your manager's approval. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'label', 'Personal details', 'required', true"`
- Personal details count as done only when your date of birth, mobile and email are all on file. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'done', e.date_of_birth is not null and nullif(btrim(e.phone), '') is not null"`
- An emergency contact needs both a name and a phone number. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'done', nullif(btrim(e.emergency_contact_name), '') is not null and nullif(btrim(e.emergency_contact_phone), '') is not null"`
- The bank account counts only once the BSB and account number are on your record. The item shows as waiting only while the details you sent wait for review. An approved change takes effect 24 hours after approval, and until then the item shows as open again. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'done', e.bank_bsb is not null and e.bank_account_number_mask is not null"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"r.field_section = 'bank' and r.status = 'pending'"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_eff := now() + interval '24 hours';"`
- The super fund is not required. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"else the employer"`
- Screening is done only when no screening or compliance block applies to you and none of your qualifications is past its expiry date. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'done', v_gap is null and v_expired = 0"`
- A screening clearance recorded as barred, suspended, excluded or expired blocks you, and so does a required compliance document that is not valid. — *Source:* `supabase/migrations/20260907120000_phaseC4_screening_state_machine.sql` · `"s.state in ('interim_bar', 'suspended', 'excluded', 'expired')"`
- When a renewal you upload on the phone can be read, a later expiry date read from it replaces the one on file, the issue date read from it is saved, the number is filled in if none was on file, and your manager's tick is cleared until they check it. The checklist counts the new expiry date straight away. When nothing can be read, only the file is attached. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"(expiry_date is null or v_exp > expiry_date)"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"verified_by = null, verified_at = null"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"count(*) filter (where q.expiry_date < v_today)"` ; `supabase/functions/worker-mobile-qualification-upload/index.ts` · `"the upload stands even when nothing can read it"`
- The phone card lists only the items still open. It is hidden once you are approved and nothing required is outstanding, and the web panel follows the same rule. — *Source:* `src/components/mobile/ReadinessCard.tsx` · `"if (r.onboarding_status === "approved" && todo.length === 0) return null;"` ; `src/components/worker/WorkerReadinessPanel.tsx` · `"if (r.onboarding_status === "approved" && todo.length === 0) return null;"`

### Not available
> On the web, the link under **Screening & compliance documents** opens the **Documents** tab, but a file stored there doesn't tick off the item, and the web Worker Portal has no way to upload a qualification. Upload qualification renewals in the phone app (**Profile** → **Qualifications**), and ask your manager to record your screening clearance. (GAP-049, GAP-050)

### Related
- Guide `mobile-my-details` · Guide `mobile-change-bank` · Guide `mobile-upload-qualification`
- [Finish onboarding and send it to your manager](#finish-onboarding-and-send-it-to-your-manager)
- [Finish onboarding and submit it for approval (web)](#finish-onboarding-and-submit-it-for-approval-web)
- [Fill in your tax file number declaration](#fill-in-your-tax-file-number-declaration)
- The separate "You can’t start shifts" card on Today is about screening blocks that stop check-in. It is covered with checking in.

## Finish onboarding and send it to your manager

### What it's for
Add each item the Before your first shift card lists, then send your onboarding to your manager for
approval from the phone app. Your manager reviews it and either approves you or asks for changes.

### Who can do this
- Workers signed in to the worker app on their phone. The card uses your app session.

### Before you start
- If you set up the app from an invite, your onboarding was sent to your manager when you created your PIN. The card then says it is with your manager and has no send button: just add what is still listed.
- You can send before every item is done, but your manager sees what is still outstanding when they review it.
- New bank details go to your manager first. The bank item shows "Sent — waiting for your manager" until they review them, then **Add** again until the change takes effect about 24 hours after approval. Don't send them again in that time.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Today** → the **Before your first shift** card |

Page: `/m/today`

### Steps
1. Tap **Today** in the bottom bar. `→ /m/today`
2. In the **Before your first shift** card, tap **Add** next to an item, or **Upload** next to **Screening & compliance documents**.
3. Fill in and save the item on the Profile screen that opens.
4. Go back to **Today** and repeat for each item still listed. `→ /m/today`
5. Tap **Send to my manager for approval**. If your manager asked for changes, the button says **Send the changes to my manager**.

### What you see after
- "Sent to your manager for approval" — the card now says "With your manager for approval." and the send button goes away. Your organisation's managers and admins get a notification, "Onboarding ready for review".
- "Already with your manager" — it had already been sent or approved, so nothing changed.
- Once your manager approves you and nothing required is left, the card disappears from **Today**. If they approve you while an item is still open, the card says "Approved — a few things still need attention." and keeps listing it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t check your onboarding status." | The card couldn't load your checklist. | Check you have signal, then tap **Try again**. |
| "Your session has ended — sign in again." | Your app session expired or was ended, so the app signed you out. | Sign in to the app again, then open **Today**. |

### Rules behind it
- The send button shows whenever your onboarding hasn't been sent or approved, or your manager asked for changes, even if items are still open. — *Source:* `src/lib/worker-readiness.ts` · `"export const canSubmit = (r: Readiness) => r.onboarding_status === "not_started""`
- Sending marks your onboarding as with your manager and notifies your organisation's managers and admins. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"set onboarding_status = 'submitted', onboarding_submitted_at = now()"` ; `supabase/migrations/20260807104000_shift_not_taken_path.sql` · `"ur.role in ('manager'::app_role, 'company_admin'::app_role, 'platform_admin'::app_role)"`
- Sending again while it is with your manager, or after you are approved, changes nothing. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if e.onboarding_status in ('submitted', 'approved') then"`
- Setting up the app from an invite sends your onboarding when you create your PIN, as long as your details saved. If they didn't, use the send button on Today. — *Source:* `src/pages/mobile/SetupPin.tsx` · `"Onboarding sent to your manager — finish the checklist on Today"` ; `src/pages/mobile/SetupPin.tsx` · `"sending it to your manager (use Today to send it)"`
- Your manager sees the same checklist and is warned about anything still outstanding before approving. Approval lets shifts be offered to you, but a screening gap still blocks check-in. — *Source:* `src/components/hr/OnboardingReviewDrawer.tsx` · `"Approving lets shifts be offered. Screening gaps still block check-in"`
- Approval also marks your worker record active. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"onboarding_rejection_reason = null, is_active = true"`

### Not available
> If you set up the app from an invite, your onboarding goes to your manager as soon as you create your PIN, before you can add your tax declaration or emergency contact. You can't send it again while it is with your manager, so tell your manager once you've added the rest. (NEW-worker-14)

### Related
- Guide `mobile-tax-declaration` · Guide `mobile-my-details` · Guide `mobile-change-bank` · Guide `mobile-upload-qualification`
- [Check what you still need before your first shift](#check-what-you-still-need-before-your-first-shift)
- [Send the changes your manager asked for](#send-the-changes-your-manager-asked-for)

### Help guide
```help-guide
id: mobile-finish-onboarding
version: 1
keywords: [onboarding, before first shift, missing, send to manager, checklist, approval, ready to work, changes requested, asked for changes, resubmit, manager feedback]
roles: [employee]
modules: []
surface: mobile
route: /m/today
checks:
  - file: src/components/mobile/ReadinessCard.tsx
    text: '{i.key === "screening" ? "Upload" : "Add"}'
  - file: src/pages/mobile/Today.tsx
    text: '<ReadinessCard />'
```

## Finish onboarding and submit it for approval (web)

### What it's for
Complete each item in the Before your first shift panel, then submit your onboarding to your manager for
approval from the web Worker Portal. Your manager reviews it and either approves you or asks for changes.

### Who can do this
- Workers signed in on the web whose login is linked to their worker record. The Worker Portal admits employee, company admin and platform admin logins; manager logins can't open it.

### Before you start
- Your login must be linked to your worker record. If it isn't, the Worker Portal asks you to link it before it shows anything else.
- You can submit before every item is ticked, but your manager sees what is still outstanding when they review it.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Sign in on the web. A worker login opens the Worker Portal, with the **Before your first shift** panel above the tabs. |

Page: `/worker?tab=today`

### Steps
1. Open the Worker Portal. `→ /worker?tab=today`
2. In the **Before your first shift** panel, click the link under an item that has no tick, for example **Profile tab** or **Profile tab → Tax declaration**.
3. Complete the item on the tab that opens.
4. Repeat for each item that still has no tick.
5. Click **Submit for approval**. If your manager asked for changes, the button says **Resubmit for approval**.

### What you see after
- "Submitted — your manager has been notified" — the panel now says "With your manager for approval." and the button goes away. Your organisation's managers and admins get a notification, "Onboarding ready for review".
- "Already with your manager" — it had already been sent or approved, so nothing changed.
- Once your manager approves you and nothing required is left, the panel disappears. If they approve you while an item is still open, it says "Approved — a few things still need attention."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t check your onboarding status." | The panel couldn't load your checklist. | Click **Try again**. |

### Rules behind it
- The web panel and the phone card use the same server checklist and the same rule for when you can submit. — *Source:* `src/components/worker/WorkerReadinessPanel.tsx` · `"import { canSubmit, readinessError, readinessStatusLine } from "@/lib/worker-readiness";"`
- Submitting marks your onboarding as with your manager and notifies your organisation's managers and admins. Submitting again while it is with your manager, or after approval, changes nothing. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"return public._submit_onboarding(v_emp, auth.uid(), 'worker_web');"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if e.onboarding_status in ('submitted', 'approved') then"`
- The links under the items only switch tabs: every item opens the **Profile** tab except screening, which opens the **Documents** tab. — *Source:* `src/components/worker/WorkerReadinessPanel.tsx` · `"onOpenTab?.(i.key === "screening" ? "documents" : "profile")"`
- The Profile tab's own **Incomplete Profile** box also lists Superannuation as missing, although the checklist treats the super fund as optional. — *Source:* `src/pages/WorkerPortal.tsx` · `"if (!employee.super_fund_name) missingFields.push("Superannuation");"`
- Your manager sees the same checklist and is warned about anything still outstanding before approving. Approval lets shifts be offered to you, but a screening gap still blocks check-in. — *Source:* `src/components/hr/OnboardingReviewDrawer.tsx` · `"Approving lets shifts be offered. Screening gaps still block check-in"`

### Not available
> The link under **Screening & compliance documents** says **Documents tab**, but a file stored on that tab doesn't tick off the item, and the web Worker Portal can't upload a qualification. Upload qualification renewals in the phone app (**Profile** → **Qualifications**), and ask your manager to record your screening clearance. (GAP-049, GAP-050)
>
> The **Profile** tab's **Incomplete Profile** box lists Superannuation as missing, although the super fund is optional. (NEW-worker-17)

### Related
- Guide `worker-tax-declaration-web`
- [Check what you still need before your first shift](#check-what-you-still-need-before-your-first-shift)
- [Send the changes your manager asked for](#send-the-changes-your-manager-asked-for)

### Help guide
```help-guide
id: worker-finish-onboarding-web
version: 1
keywords: [onboarding, before first shift, submit for approval, readiness, checklist, approval, changes requested, asked for changes, resubmit, manager feedback]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=today
checks:
  - file: src/components/worker/WorkerReadinessPanel.tsx
    text: 'Before your first shift</p>'
  - file: src/pages/WorkerPortal.tsx
    text: '<WorkerReadinessPanel onOpenTab={setTab} />'
```

## Send the changes your manager asked for

### What it's for
When your manager asks for changes, fix what their note says and send your onboarding back for approval.
You can do this on the phone or on the web.

### Who can do this
- Workers whose manager chose to request changes: in the phone app on Today, or in the web Worker Portal.

### Before you start
- The checklist says "Your manager asked for changes." and shows your manager's note.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Today** → the **Before your first shift** card |
| Worker (web) | The **Before your first shift** panel above the Worker Portal tabs |

Page: `/m/today` (phone) · `/worker?tab=today` (web)

### Steps
1. Open **Today** on the phone, or the Worker Portal on the web. `→ /m/today`
2. Read the note after **Your manager:** on the phone, or **Manager feedback:** on the web.
3. Fix what the note asks for, using **Add** next to an item on the phone or the link under it on the web.
4. On the phone, tap **Send the changes to my manager**. On the web, click **Resubmit for approval**.

### What you see after
- "Sent to your manager for approval" on the phone, or "Submitted — your manager has been notified" on the web — the checklist says "With your manager for approval." again and the note is no longer shown.
- Your organisation's managers and admins get a notification, "Onboarding ready for review", saying you sent it after their requested changes.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t check your onboarding status." | The checklist couldn't be loaded. | Tap or click **Try again**. |

### Rules behind it
- Your manager has to write a note of at least 10 characters when asking for changes. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"length(btrim(coalesce(_reason, ''))) < 10 then raise exception 'reason_required'"`
- The note is shown only while changes are requested. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'changes_requested', case when e.onboarding_status = 'rejected' then e.onboarding_rejection_reason end"`
- When you send it again after changes were requested, your manager's notification says so. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"after your requested changes"`

### Not available
> Neither the phone app nor the Worker Portal shows you a notification when your manager approves your onboarding or asks for changes. Check the **Before your first shift** checklist instead. (NEW-worker-15)

### Related
- [Finish onboarding and send it to your manager](#finish-onboarding-and-send-it-to-your-manager)
- [Finish onboarding and submit it for approval (web)](#finish-onboarding-and-submit-it-for-approval-web)

## Fill in your tax file number declaration

### What it's for
Answer the tax file number declaration questions and sign it in the phone app, so payroll knows how much
tax to take from your pay. A new declaration replaces the old one from your next pay run.

### Who can do this
- Workers signed in to the worker app on their phone.

### Before you start
- Have your tax file number ready, unless you are choosing one of the other answers (applied for one, under 18, receiving a pension, or not quoting it).
- Claim the tax-free threshold from one employer only. The form suggests the one that usually pays you most.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **Tax declaration** |

Page: `/m/profile?sec=tax`

### Steps
1. Tap **Profile** in the bottom bar. `→ /m/profile`
2. Tap **Tax declaration**. `→ /m/profile?sec=tax`
3. If a declaration is already on file, tap **Make a new declaration**.
4. Under **Tax file number**, choose one answer. If you choose **I have a tax file number**, type the number in the box below it.
5. Under **Residency for tax purposes**, choose **Australian resident for tax**, **Foreign resident** or **Working holiday maker**.
6. If you chose **Australian resident for tax**, answer **Claim the tax-free threshold from this employer?** with **Yes, claim it here** or **No — I claim it elsewhere**.
7. Answer **Do you have a HELP, VSL, SFSS, SSL or TSL study loan?** with **Yes** or **No**.
8. Check your name in **Sign with your full name**.
9. Tick **I declare the information I’ve given is true and correct.**
10. Tap **Save tax declaration**.

### What you see after
- "Tax declaration saved — payroll uses it from your next pay" — the section now lists your answers, and your tax file number shows only its last 3 digits.
- The **Tax file number declaration** item is no longer listed on the **Before your first shift** card.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Say whether you have a tax file number." | No answer is chosen under **Tax file number**. | Choose one answer. |
| "That tax file number isn’t valid — check the 9 digits." | The number you typed fails the tax file number check. | Check the number and type it again. |
| "Choose your residency for tax." | No answer is chosen under **Residency for tax purposes**. | Choose one answer. |
| "Answer the tax-free threshold question." | You haven't answered the tax-free threshold question (or haven't chosen a residency yet). | Choose your residency, then answer **Claim the tax-free threshold from this employer?** if it appears. |
| "Answer the study and training loan question." | The study loan question has no answer. | Choose **Yes** or **No**. |
| "Type your full name to sign." | The name box has fewer than 2 characters. | Type your full name in **Sign with your full name**. |
| "Confirm the declaration is true and correct." | The declaration box isn't ticked. | Tick **I declare the information I’ve given is true and correct.** |
| "Check your connection and try again." | Shown under a heading saying your tax declaration couldn't be loaded: the section couldn't fetch your current declaration. | Check you have signal, then tap **Try again**. |

### Rules behind it
- The number is checked against the ATO's check-digit rule on your phone and again on the server. — *Source:* `src/lib/worker-readiness.ts` · `"ATO check digit"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if not public._tfn_valid(v_digits) then raise exception 'invalid_tfn'"`
- Your tax file number is stored encrypted, and only its last 3 digits are shown afterwards. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"pgp_sym_encrypt(v_digits, public._pii_key())"` ; `src/components/worker/TaxDeclarationForm.tsx` · `"shown only as the last 3 digits"`
- Saving replaces your current declaration. The old one is kept but no longer used. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"update public.employee_tax_declarations set superseded_at = now()"`
- Only Australian residents can claim the tax-free threshold: choosing another residency answers No for you, and the server refuses a claim from a non-resident. — *Source:* `src/components/worker/TaxDeclarationForm.tsx` · `"threshold: v === "resident" ? f.threshold : false"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if _residency <> 'resident' and _claims_threshold then raise exception 'threshold_residents_only'"`
- Payroll reads your current declaration each time it works out the tax for a pay run. — *Source:* `src/lib/payroll-engine.ts` · `"Each worker's current TFN declaration decides how their pay is withheld"`
- If you choose **I don’t want to quote it**, or 28 days pass after you first chose **I’ve applied for one**, payroll takes tax at the no-TFN rate: 47% for Australian residents, 45% otherwise. Signing a new declaration that still says applied for doesn't restart the 28 days. — *Source:* `src/lib/payg-tax.ts` · `"TFN_APPLIED_GRACE_DAYS = 28"` ; `src/lib/payg-tax.ts` · `"const NO_TFN_RATE: Record<Residency, number> = { resident: 0.47, foreign: 0.45, working_holiday: 0.45 };"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"re-signing the form can"`

### Not available
> If you choose **I’ve applied for one**, the form says tax is taken at the top rate of 47% after 28 days, whatever your residency. Payroll uses 45% for foreign residents and working holiday makers. (NEW-worker-16)

### Related
- Guide `worker-tax-declaration-web` · Guide `mobile-finish-onboarding`
- [Fill in your tax file number declaration (web)](#fill-in-your-tax-file-number-declaration-web)
- [Check what you still need before your first shift](#check-what-you-still-need-before-your-first-shift)

### Help guide
```help-guide
id: mobile-tax-declaration
version: 1
keywords: [tfn, tax file number, tax declaration, tax free threshold, residency, study loan, help debt]
roles: [employee]
modules: []
surface: mobile
route: /m/profile?sec=tax
```

## Fill in your tax file number declaration (web)

### What it's for
Answer the tax file number declaration questions and sign it in the web Worker Portal, so payroll knows
how much tax to take from your pay. A new declaration replaces the old one from your next pay run.

### Who can do this
- Workers signed in on the web whose login is linked to their worker record.

### Before you start
- Have your tax file number ready, unless you are choosing one of the other answers (applied for one, under 18, receiving a pension, or not quoting it).
- Claim the tax-free threshold from one employer only. The form suggests the one that usually pays you most.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Worker Portal → **Profile** tab → the **Tax declaration** card, below **Superannuation**. From the checklist, click **Profile tab → Tax declaration**. |

Page: `/worker?tab=profile` · Tab: **Profile** (`?tab=profile`)

### Steps
1. Open the **Profile** tab in the Worker Portal. `→ /worker?tab=profile`
2. Scroll down to the **Tax declaration** card.
3. If a declaration is already on file, click **Make a new declaration**.
4. Under **Tax file number**, choose one answer. If you choose **I have a tax file number**, type the number in the box below it.
5. Under **Residency for tax purposes**, choose **Australian resident for tax**, **Foreign resident** or **Working holiday maker**.
6. If you chose **Australian resident for tax**, answer **Claim the tax-free threshold from this employer?** with **Yes, claim it here** or **No — I claim it elsewhere**.
7. Answer **Do you have a HELP, VSL, SFSS, SSL or TSL study loan?** with **Yes** or **No**.
8. Check your name in **Sign with your full name**.
9. Tick **I declare the information I’ve given is true and correct.**
10. Click **Save tax declaration**.

### What you see after
- "Tax declaration saved — payroll uses it from your next pay" — the card shows a summary of your answers, with your tax file number as its last 3 digits, and "Signed by {name} on {date}".
- The **Tax file number declaration** item in the **Before your first shift** panel is ticked.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Say whether you have a tax file number." | No answer is chosen under **Tax file number**. | Choose one answer. |
| "That tax file number isn’t valid — check the 9 digits." | The number you typed fails the tax file number check. | Check the number and type it again. |
| "Choose your residency for tax." | No answer is chosen under **Residency for tax purposes**. | Choose one answer. |
| "Answer the tax-free threshold question." | You haven't answered the tax-free threshold question (or haven't chosen a residency yet). | Choose your residency, then answer **Claim the tax-free threshold from this employer?** if it appears. |
| "Answer the study and training loan question." | The study loan question has no answer. | Choose **Yes** or **No**. |
| "Type your full name to sign." | The name box has fewer than 2 characters. | Type your full name in **Sign with your full name**. |
| "Confirm the declaration is true and correct." | The declaration box isn't ticked. | Tick **I declare the information I’ve given is true and correct.** |
| "Couldn’t load your tax declaration." | The card couldn't load your current declaration. | Click **Try again**. |

### Rules behind it
- The web form is the same form as the phone's, and the declaration is recorded as made on the web. — *Source:* `src/components/worker/WorkerTaxCard.tsx` · `"import { TaxDeclarationForm } from "@/components/worker/TaxDeclarationForm";"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"_study_loan, _signed_name, 'worker_web', auth.uid());"`
- The server applies the same checks as on the phone: a valid tax file number, a residency, and a tax-free threshold claimed only by an Australian resident. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if _residency not in ('resident', 'foreign', 'working_holiday') then raise exception 'invalid_residency'"`
- Your tax file number is stored encrypted. Office staff can read your answers but never the number itself. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"The ciphertext never leaves the database"`
- Payroll reads your current declaration each time it works out the tax for a pay run. — *Source:* `src/lib/payroll-engine.ts` · `"Each worker's current TFN declaration decides how their pay is withheld"`

### Not available
> If you choose **I’ve applied for one**, the form says tax is taken at the top rate of 47% after 28 days, whatever your residency. Payroll uses 45% for foreign residents and working holiday makers. (NEW-worker-16)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Profile** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- Guide `mobile-tax-declaration` · Guide `worker-finish-onboarding-web`
- [Fill in your tax file number declaration](#fill-in-your-tax-file-number-declaration)
- [Finish onboarding and submit it for approval (web)](#finish-onboarding-and-submit-it-for-approval-web)

### Help guide
```help-guide
id: worker-tax-declaration-web
version: 1
keywords: [tfn, tax file number, tax declaration, tax free threshold, residency, study loan]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=profile
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<TabsTrigger value="profile"'
  - file: src/pages/WorkerPortal.tsx
    text: '<WorkerTaxCard defaultName='
  - file: src/components/worker/WorkerTaxCard.tsx
    text: 'Tax declaration</CardTitle>'
```
