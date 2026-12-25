---
title: Register your business
personas: [applicant]
roles: []
modules: []
routes: [/join, /join?as=provider, /software/pricing, /signup, /reset-password, /forgot-password, /login, /entity, /contact]
sources:
  - src/pages/JoinPortal.tsx
  - supabase/functions/register-business-entity/index.ts
  - src/lib/subcontractor-eligibility.ts
  - src/pages/ResetPassword.tsx
  - src/pages/Login.tsx
  - src/lib/password-schema.ts
  - src/pages/ForgotPassword.tsx
  - src/components/entities/OnboardingForm.tsx
  - src/pages/EntityPortal.tsx
  - src/components/ProtectedRoute.tsx
  - src/components/public/PublicLayout.tsx
  - src/pages/Pricing.tsx
  - src/components/security/TurnstileWidget.tsx
  - supabase/functions/_shared/turnstile.ts
  - src/lib/turnstile.ts
  - supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql
  - supabase/functions/refer-subcontractor/index.ts
covers: [EO-01, EO-02, EO-03]
gaps: [GAP-060, NEW-applicant-11, NEW-applicant-12, NEW-applicant-13, NEW-applicant-14]
status: current
last_verified: 444becf
---

# Register your business

This page is for a plan-management firm, a support-coordination firm or a care provider that wants to
work under the PRTCAS umbrella and hasn't applied yet. You register on the Join page, set a password
from the invitation that follows, and sign in to your onboarding pack. Nothing goes live until
ProtectorCare reviews and approves your business. A registered NDIS or aged care provider can't join as
a subcontractor and sets up its own workspace instead. Participants, support workers and family members
don't register here: the Join page sends participants to self-referral, and support workers and family
to the contact page.

## Register your business as a plan manager, support coordinator or provider

### What it's for
Tell ProtectorCare about your plan-management, support-coordination or care-provider business so a login can be set up for you.
ProtectorCare reviews and approves every registration before the business goes live.

### Who can do this
- Anyone. The Join page is public, so you don't need to sign in.
- Plan-management and support-coordination firms. Giving your NDIS registration ID is optional.
- Care providers only if the business is not registered with the NDIS Quality and Safeguards
  Commission and is not an approved aged care provider ([BR-1](../_glossary.md#br-1)). A registered
  provider follows [Join as a registered provider instead of a subcontractor](#join-as-a-registered-provider-instead-of-a-subcontractor).

### Before you start
- Your business's legal name, and a contact email you can open. The invitation to set your password goes to that email.
- Your ABN, if you have it. It's optional on this form, but if you enter one it must be a real ABN.
- If the contact email already has a ProtectorCare login, type it in lower case so your registration is linked to that login.

### Where
| You are | How to get there |
|---|---|
| On the ProtectorCare public website | Top bar → **Partner with us** |
| On the software pricing page (care providers) | **Unregistered provider** (opens the provider form straight away) |
| Anyone | Go to `/join` |

Page: `/join` · The provider form opens straight away at `/join?as=provider` (and the plan manager and support coordinator forms at `?as=pm` and `?as=sc`).

### Steps
1. Open the Join page. `→ /join`
2. On the card for your business type (**Plan Manager**, **Support Coordinator** or **Provider**), click **Register your business**.
3. Type your business's legal name in **Legal business name** (at least 2 characters).
4. If you want to, type your **Trading name** and your **ABN**.
5. Type the email address for your login in **Contact email**.
6. Plan managers and support coordinators: if you want to, type your **NDIS registration ID**. Providers: leave **Registration number (only if registered)** blank.
7. If a verification check appears under the form, complete it.
8. Click **Submit registration**.

### What you see after
- "Registration submitted — ProtectorCare will review and approve your account." — the form closes and is cleared. Your business is now on file with ProtectorCare, waiting for its onboarding pack.
- An invitation to set your password is sent to the contact email. Next, [set your password from the invitation email](#set-your-password-from-the-invitation-email).
- If the contact email already has a ProtectorCare login, that login is made your business's owner instead. Sign in with the password you already use.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "An ABN is 11 digits — this has {count}." | Shown under **ABN** while the number you typed doesn't have 11 digits. **Submit registration** stays greyed out. | Fix the ABN, or clear the box: the ABN is optional here. |
| "That ABN fails the ATO checksum — check for a mistyped or swapped digit." | The 11 digits aren't a valid ABN. **Submit registration** stays greyed out. | Check the ABN against the Australian Business Register and type it again, or clear the box. |
| "Too many registrations from your network. Please try again later." | Your network has reached the limit of 5 registration attempts an hour. Nothing was saved. | Wait an hour, then try again. |
| "Please try again in a minute." | The attempt limit couldn't be checked, so nothing was saved. | Wait a minute, then click **Submit registration** again. |
| "We couldn't check the provider registers. Please try again shortly." | Providers only: the check against the NDIS and aged care provider registers didn't run, so nothing was saved. | Wait a few minutes, then submit again. |
| "The verification check expired. Please complete it again and resubmit." | The verification check timed out or was already used. | Complete the check again, then click **Submit registration**. |
| "The verification check failed. Please complete it again and resubmit." | The verification check wasn't accepted. | Complete the check again, then click **Submit registration**. |
| "We couldn't verify the spam check just now. Please try again in a minute." | The verification service didn't answer. Nothing was saved. | Try again in a minute. The message also gives an email address you can write to for help. |
| "The verification check couldn't load. Check your connection or content blocker, then reload the page." | The verification check is blocked or your connection dropped. | Allow the check in your content blocker or fix your connection, then reload the page. |
| "The verification check hit an error. Reload the page and try again." | The verification check failed in your browser. | Reload the page and fill in the form again. |
| `could_not_register` | Your registration couldn't be saved. | Try again. If it happens again, contact ProtectorCare. |
| `platform_not_configured` | ProtectorCare's own organisation isn't set up to take registrations. | Contact ProtectorCare. |
| `internal_error` | Something failed on the server. | Try again later, or contact ProtectorCare. |

No invitation arrived? The success message appears even if the invitation couldn't be sent. Check your
junk folder first. Then, on the sign-in page, click **Forgot password?** and enter your contact email. If
nothing arrives after that either, contact ProtectorCare through the contact page (`/contact`).

### Rules behind it
- **Submit registration** stays greyed out until the legal name has at least 2 characters, the contact email looks like an email address, the ABN is blank or valid, and the verification check (when shown) is done. — *Source:* `src/pages/JoinPortal.tsx` · `"form.legal_name.trim().length >= 2 &&"`
- The server checks the ABN again, so an invalid ABN is refused however it is sent. A blank ABN is allowed and followed up at review. — *Source:* `supabase/functions/register-business-entity/index.ts` · `"const abnFault = abnProblem(abnDigits);"` ; `supabase/functions/register-business-entity/index.ts` · `"PRTCAS chases it at review"`
- The verification check appears only once ProtectorCare has switched it on. Until then the form submits without it. — *Source:* `src/lib/turnstile.ts` · `"Turnstile is OPTIONAL while unconfigured"`
- One network can make at most 5 registration attempts an hour. — *Source:* `supabase/functions/register-business-entity/index.ts` · `"p_max: 5, p_window_seconds: 3600"`
- Your business is recorded under PRTCAS, the platform's own organisation, with the status *invited*. It doesn't go live until PRTCAS approves it. — *Source:* `supabase/functions/register-business-entity/index.ts` · `".eq("is_platform", true)"` ; `supabase/functions/register-business-entity/index.ts` · `"it does NOT go live until PRTCAS"`
- A plan-management or support-coordination firm keeps the NDIS registration ID it gives. A care provider's registration number is never stored. — *Source:* `supabase/functions/register-business-entity/index.ts` · `"ndis_registration_id: (!isProvider && body.ndis_registration_id"`
- The contact email's login is invited with a link back to the password page, linked to your business as its owner, and given access to the firm portal. Sending the invitation is best-effort: the registration is kept even if it fails. — *Source:* `supabase/functions/register-business-entity/index.ts` · `"inviteUserByEmail(contact_email, { redirectTo })"` ; `supabase/functions/register-business-entity/index.ts` · `"role: "owner", active: true"` ; `supabase/functions/register-business-entity/index.ts` · `"Best-effort"`
- An existing login is found by comparing its email, in lower case, with the contact email exactly as you typed it. — *Source:* `supabase/functions/register-business-entity/index.ts` · `"(x.email || "").toLowerCase() === contact_email"`

### Not available
> The success message doesn't tell you whether the invitation email was sent, and ProtectorCare can't send it again from the app before your business is approved. If nothing arrives, use **Forgot password?** on the sign-in page as described above (NEW-applicant-12).
>
> If the contact email already has a login but you type it with capital letters, your registration isn't linked to that login, and you can't reach the onboarding pack with it. Contact ProtectorCare if this has happened (NEW-applicant-14).
>
> Some failures show a raw code, such as `could_not_register`, instead of a message (NEW-applicant-13).

### Related
- [Join as a registered provider instead of a subcontractor](#join-as-a-registered-provider-instead-of-a-subcontractor)
- [Set your password from the invitation email](#set-your-password-from-the-invitation-email)
- [PRTCAS](../_glossary.md#prtcas) and [BR-1](../_glossary.md#br-1) in the glossary

## Join as a registered provider instead of a subcontractor

### What it's for
See what happens when a registered NDIS or aged care provider uses the Join page, and how to set up your own workspace instead.
A registered provider can't be a PRTCAS subcontractor.

### Who can do this
- A care provider registered with the NDIS Quality and Safeguards Commission, or an approved aged care
  provider ([BR-1](../_glossary.md#br-1)).
- This rule doesn't apply to plan-management or support-coordination firms. They register as in the
  task above.

### Before you start
- Your registration number, if you want to enter it. If you leave it blank, ProtectorCare checks your ABN and legal name against the provider registers it has loaded.

### Where
| You are | How to get there |
|---|---|
| On the ProtectorCare public website | Top bar → **Partner with us** |
| Anyone | Go to `/join`, then later to `/software/pricing` |

Page: `/join`, then `/software/pricing`

### Steps
1. Open the Join page. `→ /join`
2. On the **Provider** card, click **Register your business**.
3. Fill in **Legal business name** and **Contact email**.
4. Type your number in **Registration number (only if registered)**.
5. Click **Submit registration**.
6. Open the software pricing page. `→ /software/pricing`
7. Under **Claim your own tenancy**, click **Registered provider**. `→ /signup`
8. Sign up for your own organisation workspace on the sign-up page.

### What you see after
- "You told us your business is registered, so you don't join as a PRTCAS subcontractor." — shown after step 5 when you typed a registration number. The message goes on to ask you to choose a plan. Nothing is saved, and the Join page moves you to a pricing page.
- "The NDIS or aged care provider register lists your business as registered" — shown instead when you left the number blank but a register lists your ABN or legal name. Nothing is saved.
- "Your login belongs to a registered provider" — shown when the contact email already belongs to a login in a registered provider's workspace. The registration is removed again.

### If something goes wrong
Typing a registration number never shows an error: the message and the move to a pricing page are the
expected result. If your business is not registered and you typed a number by mistake, open the Join page
again and leave **Registration number (only if registered)** blank. If a register lists your business but
you are not registered, contact ProtectorCare through the contact page (`/contact`).

### Rules behind it
- A provider that gives a registration number is not created at all. — *Source:* `supabase/functions/register-business-entity/index.ts` · `"A provider who gives a registration number is not a subcontractor — nothing is written."`
- Without a number, the business's ABN and legal name are checked against the NDIS and aged care provider registers. A register that hasn't been loaded can't produce a match. — *Source:* `supabase/functions/register-business-entity/index.ts` · `"A program whose register isn't loaded can't be checked"`
- The database refuses a care-provider subcontractor record that carries a registration number. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"check (entity_type <> 'provider' or ndis_registration_id is null)"`
- A login that belongs to a registered provider's workspace can't be made the owner of a care-provider subcontractor. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"A registered provider's people can't run a care-provider subcontractor."`
- Plan-management and support-coordination firms are not covered by this rule. — *Source:* `src/pages/JoinPortal.tsx` · `"PM / SC firms are not covered by BR-1"`
- A subcontractor that becomes registered later moves to its own workspace after 30 days' notice. — *Source:* `src/lib/subcontractor-eligibility.ts` · `"you choose a plan and move to your own tenancy after 30 days' notice"`

### Not available
> After the message, the Join page opens `/pricing`, a public website page, not the software pricing page where registered providers choose a plan, and the details you typed aren't shown there (GAP-060). The **Choose a plan for your own tenancy** link on the Join page opens the same page. Follow steps 6 to 8 instead.

### Related
- [Register your business as a plan manager, support coordinator or provider](#register-your-business-as-a-plan-manager-support-coordinator-or-provider)
- [BR-1](../_glossary.md#br-1) in the glossary

## Set your password from the invitation email

### What it's for
Choose the password for your new login from the link emailed to your contact email after you registered.
You do this once, before you sign in for the first time.

### Who can do this
- The contact person named when the business was registered on the Join page.
- The contact of a care-provider business that another organisation's admin or manager added for you. That
  invitation uses the same link.

### Before you start
- The invitation email sent to your contact email.
- A password of at least 8 characters, with at least one uppercase letter and one number.

### Where
| You are | How to get there |
|---|---|
| Invited contact | Click the link in the invitation email. It opens `/reset-password`. |
| Link lost or expired | Sign-in page → **Forgot password?** (`/forgot-password`) |

Page: `/reset-password`

### Steps
1. Open the invitation email and click its link. The page headed **Set new password** opens. `→ /reset-password`
2. Type your password in **New password**.
3. Type it again in **Confirm password**.
4. Click **Update password**.
5. Click **Sign in with new password**. `→ /login`

### What you see after
- "Your password has been reset successfully." — under the heading **Password updated**. Your password is saved.
- If you are still signed in from the link, **Sign in with new password** takes you past the sign-in form straight to your onboarding pack.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Invalid or expired link" | The page found no sign-in from the link: it has expired, was already used, or didn't sign you in. | Click **Request new link**, type your contact email in **Email** and click **Send reset link**. Open the new email in the same browser, click its link, and carry on from step 2. |
| "Passwords do not match" | The two boxes hold different text. | Type the same password in both boxes. |
| "Password must be at least 8 characters" | The password is shorter than 8 characters. | Choose a longer password. |
| "Password must contain at least one uppercase letter" | The password has no capital letter. | Add at least one capital letter. |
| "Password must contain at least one number" | The password has no digit. | Add at least one number. |

### Rules behind it
- Every invitation for a firm applicant is set to return to this password page. — *Source:* `supabase/functions/register-business-entity/index.ts` · `"+ "/reset-password""` ; `supabase/functions/refer-subcontractor/index.ts` · `"its contact is sent the same onboarding invite as a public sign-up"`
- The page accepts a password-reset link, or a link that has already signed you in. Otherwise it shows **Invalid or expired link**. — *Source:* `src/pages/ResetPassword.tsx` · `"if (type === "recovery") {"` ; `src/pages/ResetPassword.tsx` · `"if (session) {"`
- The password rules are checked in your browser before anything is saved. — *Source:* `src/lib/password-schema.ts` · `".min(8, "Password must be at least 8 characters")"` ; `src/pages/ResetPassword.tsx` · `"message: "Passwords do not match","`
- The new-link email from **Forgot password?** returns to this same page. — *Source:* `src/pages/ForgotPassword.tsx` · `"redirectTo: getPasswordResetUrl(),"`

### Not available
> The link in the invitation email may not sign you in, in which case the page shows "Invalid or expired link" even for a new invitation. This hasn't been checked on the live site. If it happens, click **Request new link** and use the email that sends you, opened in the same browser (NEW-applicant-11).

### Related
- [Register your business as a plan manager, support coordinator or provider](#register-your-business-as-a-plan-manager-support-coordinator-or-provider)
- [Sign in for the first time and open your onboarding pack](#sign-in-for-the-first-time-and-open-your-onboarding-pack)

## Sign in for the first time and open your onboarding pack

### What it's for
Sign in with your contact email and new password, and ProtectorCare takes you straight to your business's onboarding pack.
Until ProtectorCare approves your business, the onboarding pack is all your workspace shows.

### Who can do this
- An invited contact whose password is set. Before approval your login is a firm login with no
  organisation workspace of its own.

### Before you start
- Your password is set. See [Set your password from the invitation email](#set-your-password-from-the-invitation-email).

### Where
| You are | How to get there |
|---|---|
| On the ProtectorCare public website | Top bar → **Sign in** |
| On the Join page | **Sign in** (top right) |
| Anyone | Go to `/login` |

Page: `/login`, then `/entity`

### Steps
1. Open the sign-in page. `→ /login`
2. Type your contact email in **Email**.
3. Type your password in **Password**.
4. Click **Sign in**. `→ /entity`

### What you see after
- Your onboarding pack opens, headed with your business's trading name (or legal name) and the status **Not started**.
- "Complete your business details and compliance documents. Once everything's in, it's submitted to Protector & Care for review automatically." — with a progress bar and "{done} of {total} required items complete".
- Two cards follow: **Business & bank details** and **Compliance documents**. Care providers also see the box **PRTCAS subcontractors are non-registered providers**.
- The workspace's list of sections stays empty until your business is approved.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Too many login attempts. Please wait a minute and try again." | There have been too many sign-in attempts for this email. | Wait a minute, then try again. |
| "Please enter a valid email" | The **Email** box doesn't hold an email address. | Type your contact email in full. |
| "Password is required" | The **Password** box is empty. | Type your password. |

A message from the sign-in service, for example when the email or password is wrong, appears in the same
red box. Check both, or click **Forgot password?** to set a new password. If you land on the dashboard
instead of your onboarding pack, your login is also an admin or manager in an organisation workspace: go
to `/entity` to reach your onboarding pack.

### Rules behind it
- After sign-in, a firm login that isn't an admin or manager goes to `/entity`. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("partner")) return "/entity";"`
- A login that is also an admin or manager in an organisation workspace goes to the dashboard instead. — *Source:* `src/pages/Login.tsx` · `"roles.includes("company_admin") ||"`
- A firm login with no organisation workspace that opens a back-office page is sent back to `/entity`. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (roles.includes("partner") && !tenant) {"`
- Until your business is approved, `/entity` shows only the onboarding pack, and the list of sections is empty. — *Source:* `src/pages/EntityPortal.tsx` · `"onboarding.entity?.onboarding_status !== "active""` ; `src/pages/EntityPortal.tsx` · `"sections={onboardingIncomplete ? [] : sections}"`
- If you are already signed in, the sign-in page moves you on without asking for your password. — *Source:* `src/pages/Login.tsx` · `"if (!authLoading && user) {"`

### Related
- [Set your password from the invitation email](#set-your-password-from-the-invitation-email)
- [Register your business as a plan manager, support coordinator or provider](#register-your-business-as-a-plan-manager-support-coordinator-or-provider)
