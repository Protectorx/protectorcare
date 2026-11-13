---
title: Sign up and create your workspace
personas: [staff_admin]
roles: [company_admin]
modules: []
routes: [/signup, /software/pricing, /login, /dashboard, /admin?tab=registration, /settings/care-services, /settings/subscription]
sources:
  - src/pages/Signup.tsx
  - src/components/OnboardingWizard.tsx
  - src/components/ProtectedRoute.tsx
  - supabase/functions/atomic-onboard/index.ts
  - supabase/functions/public-signup/index.ts
  - supabase/functions/_shared/turnstile.ts
  - supabase/functions/_shared/abn.ts
  - src/components/security/TurnstileWidget.tsx
  - src/lib/password-schema.ts
  - src/lib/turnstile.ts
  - src/lib/auth-config.ts
  - src/pages/Login.tsx
  - src/pages/Pricing.tsx
  - src/pages/Admin.tsx
  - src/components/admin/TenantRegistrationPanel.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
covers: [signup-create-workspace]
gaps: [GAP-001, NEW-staff-admin-setup-11, NEW-staff-admin-setup-12, NEW-staff-admin-setup-13, NEW-staff-admin-setup-14]
status: current
last_verified: 444becf
---

# Sign up and create your workspace

This page covers how a new organisation gets onto ProtectorCare. You create a login at `/signup`, confirm
your email address, and then a set-up wizard creates your organisation's workspace and makes you its
company admin. It also explains what happens when a login already has a workspace.

> Not available: Sign-up always creates a new organisation. It can't add you to an organisation that is already on ProtectorCare, so a colleague who signs up gets a separate workspace, not a login in yours. To add office staff to your workspace, contact ProtectorCare support. (GAP-001)

## Create your ProtectorCare account

### What it's for
Create the login you'll use to set up your organisation's workspace. The 30-day free trial starts once
the workspace exists, and no card is needed to start.

### Who can do this
- Anyone. The sign-up page doesn't need a login.

### Before you start
- Use an email address you can open now. The confirmation link is sent there.
- Use an email address that doesn't have a ProtectorCare login yet. Each login belongs to one organisation.

### Where
| You are | How to get there |
|---|---|
| Choosing a plan first | Pricing page `/software/pricing` → **Start free trial** under a plan. Enterprise has **Contact sales** instead. |
| Ready to start | Sign-in page `/login` → **Sign up**, or go straight to `/signup` |

Page: `/signup`

### Steps
1. Open the sign-up page (**Create your account**). `→ /signup`
2. If you came from a plan on the pricing page, check the **Selected plan:** line. It shows the plan's internal name, so Growth appears as *Professional*. To pick another plan, click **change**.
3. Type your name in **Full name**.
4. Type your organisation's name in **Company name**.
5. Type your email address in **Work email**.
6. Type a password in **Password**. It needs at least 8 characters, an uppercase letter and a number.
7. Tick the box to agree to the **Terms of Service** and **Privacy Policy**.
8. If a verification check is shown, complete it.
9. Click **Create account**.

### What you see after
- "Check your email" — your login is created and a confirmation link is on its way to your work email. Nothing else exists yet: your organisation is created when you finish the set-up wizard.
- "We've sent you a confirmation link. Please check your email to verify your account." — **Back to login** takes you to the sign-in page.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Full name is required" | The name has fewer than 2 characters. | Type your full name. |
| "Company name is required" | The organisation name has fewer than 2 characters. | Type your organisation's name. |
| "Please enter a valid email" | The email address isn't in a valid format. | Check the address for typing mistakes. |
| "Password must be at least 8 characters" | The password is too short. | Choose a longer password. |
| "Password must contain at least one uppercase letter" | The password has no capital letter. | Add at least one capital letter. |
| "Password must contain at least one number" | The password has no digit. | Add at least one number. |
| "Password must be at least 8 characters, include 1 uppercase letter and 1 number." | The server refused the password. It also refuses a password longer than 128 characters. | Choose a password of 8 to 128 characters with an uppercase letter and a number. |
| "An account with this email already exists. Try signing in or resetting your password." | This email address already has a ProtectorCare login. | Sign in instead, or use **Forgot password?** on the sign-in page. To set up a separate organisation, sign up with a different email address. |
| "Too many signup attempts. Please wait a while and try again." | There have been too many sign-up attempts from your internet connection, or for this email address, in the last hour. | Wait up to an hour, then try again. |
| "Please try again in a minute." | Sign-up couldn't run its checks just then. | Wait a minute, then click **Create account** again. |
| "The verification check expired. Please complete it again and resubmit." | The verification check timed out before you submitted. | Complete the check again, then click **Create account**. |
| "The verification check failed. Please complete it again and resubmit." | The verification check wasn't accepted. | Complete the check again, then click **Create account**. |
| "Please complete the verification check and try again." | The server expected a completed verification check and didn't get one. | Complete the check, then click **Create account**. If no check is shown on the page, email hello@prtcas.com.au. |
| "The verification check couldn't load. Check your connection or content blocker, then reload the page." | Your browser couldn't load the verification check, often because of a content blocker. | Allow the check, reload the page, and fill in the form again. |
| "The verification check hit an error. Reload the page and try again." | The verification check stopped working on the page. | Reload the page and fill in the form again. |
| "We couldn't verify the spam check just now. Please try again in a minute." | The verification service didn't answer. | Wait a minute and try again. If it keeps happening, email hello@prtcas.com.au. |
| "Signup failed. Please try again." | Sign-up failed without giving a reason. Any other message in the same place comes from the sign-up service and is shown as it is (NEW-staff-admin-setup-14). | Try again. If it keeps failing, email hello@prtcas.com.au. |

### Rules behind it
- Sign-up creates only your login. The organisation, your admin role and its modules are created when you finish the set-up wizard after confirming your email. — *Source:* `src/pages/Signup.tsx` · `"Tenant, profile link, roles, and modules are created AFTER email"`
- **Create account** stays greyed out until you tick the terms box, and until you complete the verification check when one is shown. — *Source:* `src/pages/Signup.tsx` · `"disabled={isLoading || !agreedToTerms || !captchaSatisfied(captchaToken)}"`
- The verification check is optional. While ProtectorCare hasn't switched it on, it isn't shown and there is nothing to complete. — *Source:* `src/lib/turnstile.ts` · `"Turnstile is OPTIONAL while unconfigured"`
- The server checks the form again: a valid email, a password of 8 to 128 characters with an uppercase letter and a number, a name and an organisation name of 2 to 200 characters, and the terms ticked. — *Source:* `supabase/functions/public-signup/index.ts` · `"password.length < 8 || password.length > 128"` ; `supabase/functions/public-signup/index.ts` · `"companyName.length < 2 || companyName.length > 200"`
- Sign-up allows at most 10 attempts an hour from one internet address, and 5 an hour for one email address. — *Source:* `supabase/functions/public-signup/index.ts` · `"p_endpoint: "signup:ip", p_max: 10, p_window_seconds: 3600"` ; `supabase/functions/public-signup/index.ts` · `"p_endpoint: "signup:email", p_max: 5, p_window_seconds: 3600"`
- The date you agreed, and the versions of the Terms of Service and Privacy Policy, are saved with your login. — *Source:* `supabase/functions/public-signup/index.ts` · `"terms_accepted_at: now"`
- When the email address already has a login, the page says so instead of telling you to check your email. — *Source:* `src/pages/Signup.tsx` · `"so users aren't told"`

### Related
- [Confirm your email and sign in](#confirm-your-email-and-sign-in)
- [Use a login that already has a workspace](#use-a-login-that-already-has-a-workspace)

## Confirm your email and sign in

### What it's for
Prove the email address is yours, then sign in so ProtectorCare can take you to the set-up wizard.

### Who can do this
- The person who signed up, using the work email and password they chose.

### Before you start
- You've clicked **Create account** and seen **Check your email**.
- If you chose a plan with **Start free trial** on the pricing page, keep the tab you signed up in open. After you click the link in the email, go back to that tab, click **Back to login** and finish there. A workspace set up in another tab or browser starts as a free workspace (NEW-staff-admin-setup-12).

### Where
| You are | How to get there |
|---|---|
| Just signed up | Your email inbox, then the sign-in page `/login`. **Back to login** on the **Check your email** screen also goes there. |

Page: `/login`

### Steps
1. Open the confirmation email and click the link in it.
2. If ProtectorCare opens the sign-in page (**Welcome back**), type your **Email** and **Password**. `→ /login`
3. Click **Sign in**.

### What you see after
- The set-up wizard opens, headed **Welcome to ProtectorCare**. It shows instead of the page you landed on until your workspace exists.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "We've sent you a confirmation link. Please check your email to verify your account." | You're still waiting for the confirmation email. You can't sign in until you've clicked the link in it; until then the sign-in page shows the sign-in service's own message. | Check your junk or spam folder. There's no button to send the email again, and signing up again with the same address doesn't send another one (NEW-staff-admin-setup-13). If it still hasn't arrived after a few minutes, email hello@prtcas.com.au. |
| "Too many login attempts. Please wait a minute and try again." | There have been too many sign-in attempts in a short time. | Wait a minute, then sign in again. |
| "We couldn't load your account" | You're signed in, but ProtectorCare couldn't read your account details. | Click **Try again**. If it keeps happening, click **Sign out**, then sign in again. |

### Rules behind it
- The confirmation link sends you back to ProtectorCare's dashboard address. — *Source:* `src/pages/Signup.tsx` · `"redirect_to: getSignupRedirectUrl()"` ; `src/lib/auth-config.ts` · `"${getAppUrl()}/dashboard"`
- After you sign in, a login that holds no role yet is sent to `/dashboard`. — *Source:* `src/pages/Login.tsx` · `"return "/dashboard";"`
- Any page that needs a login shows the set-up wizard to a signed-in login that has no workspace. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (user && !tenant) {"`
- If your account details can't be loaded, you see an error screen, never the set-up wizard. — *Source:* `src/components/ProtectedRoute.tsx` · `"never fall through to the onboarding wizard"`
- Signing up again with an address that already has a login sends no second email. — *Source:* `supabase/functions/public-signup/index.ts` · `"Supabase does not send a second email"`

### Related
- [Create your ProtectorCare account](#create-your-protectorcare-account)
- [Set up your workspace with the set-up wizard](#set-up-your-workspace-with-the-set-up-wizard)

## Set up your workspace with the set-up wizard

### What it's for
Create your organisation's workspace: its name and ABN, your name, your care segment and whether you're a
registered provider. You become the workspace's company admin.

### Who can do this
- A signed-in login that has no workspace yet and isn't a portal or firm login (those are sent to their portal instead). The server creates the workspace only if the login holds no role and isn't a member of a firm.

### Before you start
- Confirm your email address and sign in first.
- If you're a registered provider, have your number ready: **NDIS registration number** for NDIS, **Approved provider number** for aged care.
- The ABN is optional. If you enter one, it must be your organisation's 11-digit ABN.

### Where
| You are | How to get there |
|---|---|
| Signed in, with no workspace yet | Nothing to open: the wizard replaces the first page you reach after signing in, usually `/dashboard`. Each step after the welcome screen has **Back** to return to the one before. |

Page: `/dashboard`

### Steps
1. On **Welcome to ProtectorCare**, click **Get Started**.
2. On **Your Company**, check **Company Name**. It is filled in from sign-up; change it if you need to.
3. If you want your ABN saved, type it in **ABN (optional)**.
4. Click **Continue**.
5. On **Your Name**, check **Your Full Name**, then click **Continue**.
6. On **Which service do you provide?**, choose **NDIS** or **Aged Care**. NDIS is selected to begin with.
7. Click **Continue**.
8. On **Are you a registered {program} provider?** ({program} is the service you chose), choose **Yes — we're a registered {program} provider** or **No — we're not registered**.
9. If you chose yes, type your number in **NDIS registration number** or **Approved provider number**.
10. Click **Create Workspace**.

### What you see after
- "Workspace created! Reloading…" — the page reloads into your new workspace, and you are its company admin.
- Your 30-day trial starts when the workspace is created.
- To check your registration answer, press Ctrl/Cmd+K, choose **Admin** under **Navigation**, and open the **Registration** tab. The row for the service you picked shows **Registered & verified**, **Registered — pending verification** or **Under umbrella**. If that row shows **Not declared**, your answer wasn't saved: declare it there. The row for the other service shows **Not declared** until you declare it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "An ABN is 11 digits — this has {count}." | The ABN box doesn't hold 11 digits, so **Continue** stays greyed out. | Fix the ABN, or clear the box to leave it out. |
| "That ABN fails the ATO checksum — check for a mistyped or swapped digit." | Those 11 digits can't be a real ABN, so **Continue** stays greyed out. | Check for a mistyped or swapped digit, or clear the box. |
| "That ABN belongs to Protector & Care Advocacy Services. Only its support login can join it this way. Check the ABN, or leave it blank to set up your own organisation." | You typed the ABN of Protector & Care, the organisation behind ProtectorCare. No workspace was created. | Use **Back** to return to **Your Company**, correct the ABN or clear it, then finish again. |
| "Looks like your workspace is already set up. Reloading…" | The server refused to create a workspace for this login. See [Use a login that already has a workspace](#use-a-login-that-already-has-a-workspace). | Wait for the reload. If the wizard opens again, email hello@prtcas.com.au. |
| "Setup issue. Please try again or email hello@prtcas.com.au." | The workspace wasn't created, and no reason came back. Any other message in the same place is the server's reason, shown as it is. | Click **Create Workspace** again. If it keeps failing, email hello@prtcas.com.au. |
| "Something went wrong" | Something unexpected stopped the set-up. | Check your connection, then click **Create Workspace** again. |

### Rules behind it
- Continue on Your Company stays greyed out while the company name has fewer than 2 characters or the ABN box has a problem. Continue on Your Name stays greyed out while the name has fewer than 2 characters. — *Source:* `src/components/OnboardingWizard.tsx` · `"disabled={companyName.length < 2 || !!abnProblem}"` ; `src/components/OnboardingWizard.tsx` · `"disabled={fullName.length < 2}"`
- Create Workspace stays greyed out until you answer the registration question and, if you answered yes, until the number box holds at least 2 characters. — *Source:* `src/components/OnboardingWizard.tsx` · `"disabled={loading || !regStatus || (regStatus === "registered" && regNumber.trim().length < 2)}"`
- Finishing the wizard creates the organisation, links your login to it and makes you its company admin. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"role: "company_admin""`
- Every workspace created this way starts a 30-day trial. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"is a 30-day trial of whichever plan it picked"`
- The plan you picked on the pricing page is kept only in that browser tab. If you finish the wizard in another tab or browser, for example the one the confirmation link opened, the workspace starts on the free plan with no paid plan on file. The same happens if you opened `/signup` without using **Start free trial** under a plan. A company admin can choose a plan later on the Subscription page (`/settings/subscription`). — *Source:* `src/pages/Pricing.tsx` · `"sessionStorage.setItem("protectorcare:pending_plan", code);"` ; `src/components/OnboardingWizard.tsx` · `"plan: pendingPlan || "free""` ; `supabase/functions/atomic-onboard/index.ts` · `"plan_code: validPlan === "free" ? null : effectivePlanCode"`
- Enterprise can't be set up from sign-up: on the pricing page Enterprise has **Contact sales** instead of a free trial, and the server never creates an Enterprise workspace from sign-up. — *Source:* `src/pages/Pricing.tsx` · `"if (code === "enterprise") {"` ; `supabase/functions/atomic-onboard/index.ts` · `"const effectivePlanCode = enterpriseBlocked ? "professional" : plan;"`
- The wizard sets up exactly one care segment, whichever plan you picked: picking a segment replaces the one already chosen. A company admin turns on another segment later in Care Services (`/settings/care-services`). The wizard's own text says more segments come after upgrading, but Care Services lets a free workspace have two (NEW-staff-admin-setup-11). — *Source:* `src/components/OnboardingWizard.tsx` · `"setSelectedCaps([cap]);"` ; `src/components/OnboardingWizard.tsx` · `"selected_capabilities: selectedCaps"` ; `src/pages/CareServices.tsx` · `"free: "starter","` ; `src/lib/plan-schemas.ts` · `"starter: 2,"`
- Residential aged care is always switched off at sign-up, even if you pick Aged Care. A company admin turns it on in Care Services. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"DEFAULT_DISABLED_CAPS: readonly string[] = ["care.aged_care_residential"]"`
- An ABN is checked against the ATO checksum in your browser and again on the server, and is saved on the new organisation. — *Source:* `supabase/functions/_shared/abn.ts` · `"That ABN fails the ATO checksum — check for a mistyped or swapped digit."` ; `supabase/functions/atomic-onboard/index.ts` · `"abn: abnDigits || null"`
- The ABN of Protector & Care never creates a second organisation: it is treated as a request by Protector & Care's own support login to join its existing organisation, and anyone else is refused. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"PRTCAS's own ABN is a claim on the existing PRTCAS organisation"`
- A registration number that matches a currently registered provider in the provider register loaded into ProtectorCare is verified straight away. Otherwise it waits for PRTCAS to review it, and your organisation is under the Protector & Care umbrella meanwhile. Answering no puts it under the umbrella. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"Number matches a currently-registered provider in the official register"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"pending PRTCAS review, under umbrella meanwhile"`
- Your registration answer is saved after the workspace is created. If saving it fails, the workspace is still created and no message appears; the Registration tab then shows Not declared. — *Source:* `src/components/OnboardingWizard.tsx` · `"Non-fatal: it can also"`

### Not available
> The welcome screen says you'll "invite your team". You can't add another office login to your workspace from inside ProtectorCare yet, and a colleague who signs up at `/signup` gets a separate organisation. To add office staff, contact ProtectorCare support. (GAP-001)

### Related
- Guide `invite-team-member` (what adding a colleague involves today)
- [Users and roles](users-and-roles.md): what adding an office colleague involves today
- [Registration and subcontractors](registration-and-subcontractors.md): change your registration answer, or check whether you can claim directly
- [Modules and care segments](modules-and-care-segments.md): turn on another care segment, or residential aged care
- [Trial, plans and billing](trial-plans-and-billing.md): choose or change your plan during the trial
- [PRTCAS](../../_glossary.md#prtcas) in the glossary
- [Use a login that already has a workspace](#use-a-login-that-already-has-a-workspace)

## Use a login that already has a workspace

### What it's for
Each login belongs to one organisation, so a login that already has a workspace signs in to it and can't create another one.

### Who can do this
- Anyone with a ProtectorCare login.

### Before you start
Nothing to prepare.

### Where
| You are | How to get there |
|---|---|
| Anyone with a login | The sign-in page `/login`. **Sign in** on the sign-up page also goes there. |

Page: `/login`

### Steps
1. On the sign-in page, type your **Email** and **Password**. `→ /login`
2. Click **Sign in**.

### What you see after
- ProtectorCare opens the home page for your role. The set-up wizard doesn't open.
- If the wizard is still open in another tab and you click **Create Workspace** there, you see "Looks like your workspace is already set up. Reloading…" and that tab reloads into your workspace.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "An account with this email already exists. Try signing in or resetting your password." | You tried to sign up with an email address that already has a login. | Sign in instead, or use **Forgot password?**. To set up a separate organisation, sign up with a different email address. |
| "Looks like your workspace is already set up. Reloading…" | The server refused to create a workspace. Either your login already has one, or it already holds a role or belongs to a firm, and such a login can't create one. | If the page reloads into your workspace, carry on. If the wizard opens again, your login can't create a workspace: email hello@prtcas.com.au. |

### Rules behind it
- The server refuses to create a second workspace for a login that already has one. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"User already has a workspace"`
- It also refuses a login that already holds a role or belongs to a firm, such as a portal or firm login. — *Source:* `supabase/functions/atomic-onboard/index.ts` · `"This account already belongs to a business or portal and can't create a new workspace."`
- The wizard shows the same "already set up" message for both refusals and reloads the page, so the message alone doesn't tell you which one happened. — *Source:* `src/components/OnboardingWizard.tsx` · `"/already|exists/i.test(reason)"`
- Family, participant, provider and firm logins without a workspace are sent to their own portal and never see the wizard. An auditor whose access has ended is kept on the auditor page. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (roles.includes("family") && !tenant) {"` ; `src/components/ProtectedRoute.tsx` · `"if (roles.includes("partner") && !tenant) {"` ; `src/components/ProtectedRoute.tsx` · `"if (roles.includes("auditor") && !tenant) {"`

### Related
- [Set up your workspace with the set-up wizard](#set-up-your-workspace-with-the-set-up-wizard)
- Guide `invite-team-member`
