---
title: Your firm workspace
personas: [plan_manager, support_coordinator]
roles: []
modules: []
routes: [/entity, /entity?s=organisation, /dashboard, /login, /forgot-password, /reset-password]
sources:
  - src/pages/EntityPortal.tsx
  - src/lib/entity-sections.ts
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/pages/ForgotPassword.tsx
  - src/pages/ResetPassword.tsx
  - src/pages/Login.tsx
  - src/lib/password-schema.ts
  - src/components/AppSidebar.tsx
  - src/components/AccountMenu.tsx
  - src/components/entities/OnboardingForm.tsx
  - src/hooks/use-entity-badges.ts
  - src/lib/sc-approvals.ts
  - src/lib/sc-burn-rate.ts
  - src/hooks/use-pm-design.ts
  - supabase/migrations/20260928110000_pm_design.sql
  - src/App.tsx
  - src/components/ProtectedRoute.tsx
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20261002020700_subcontractor_prtcas_space.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - src/components/help/HelpAssistant.tsx
  - src/lib/help/handover.ts
  - src/lib/help/personas.ts
  - src/lib/help/capabilities.ts
  - supabase/migrations/20261028190000_help_handover.sql
  - supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql
  - supabase/migrations/20260930050000_helpdesk.sql
covers: [EO-13]
gaps: [GAP-062, GAP-066, GAP-067, GAP-074, NEW-firms-11, NEW-firms-12, NEW-firms-15, NEW-firms-16]
status: current
last_verified: 5a172483
---

# Your firm workspace

This page is for everyone who works in an approved plan-management or support-coordination firm. It
explains how the firm workspace at `/entity` is laid out, what the counts beside each section mean, how
your firm's sections move into the main sidebar once your firm has its own organisation workspace, how
to change your password, and how to get help from the help assistant or a person. Until ProtectorCare
approves your firm, `/entity` shows your onboarding pack instead of the workspace (see
[Register your business](../applicant/register-your-business.md)).

> Not available: a password or MFA setting inside the firm workspace. A login with no organisation workspace of its own can't open Settings either, so it changes its password from the sign-in page (GAP-067).

## Move between the sections of your firm workspace

### What it's for
Open each part of your firm's work from the rail on the left of the workspace, or from the Section picker on a phone.
The sections you see depend on your firm's type and on your role in the firm.

### Who can do this
- Any member of an approved plan-management or support-coordination firm. `/entity` has no role or
  module gate: your firm memberships decide what it shows.
- Owners and admins see more sections than other members. The rail shows these groups, in this order:

| Group | Sections, in rail order | Who sees them |
|---|---|---|
| Coordination | **Home**, **RFS inbox**, **Participants**, **Job board approvals**, **Plan & budgets**, **Goals**, **Case notes**, **Report builder**, **Provider directory**, **Agreements & consents**, **Onboarding board**, **Approvals** | Members of a support-coordination firm |
| Plan management | **Onboard client**, **Invoice intake**, **Claims board**, **Validation**, **Submission queue**, **Rejections**, **Remittance**, **Risk review**, **Statements** | Owners and admins of an approved plan-management firm see all of them. Other members see only **Claims board** and **Statements**. |
| Finance | **My billing** | Members of a support-coordination firm |
| Organisation | **Organisation** | Everyone |
| Organisation | **Team** | Owners and admins of an approved firm |

- A firm that only does plan management has no **Home**, **Participants** or **Plan & budgets**.
- In the rail, the first group you have runs without a heading; the groups after it have one.

### Before you start
- ProtectorCare has approved your firm. Until then the page shows your onboarding pack and the rail has no sections.
- If your firm has its own organisation workspace and your login uses MFA, you enter your code before the workspace opens. A login with no organisation workspace can't use MFA (see Not available).

### Where
| You are | How to get there |
|---|---|
| A login with no organisation workspace, on a computer | The rail on the left of `/entity` |
| A login with no organisation workspace, on a phone | The **Section** picker at the top of `/entity` |
| In a firm that has its own organisation workspace | The top of the main sidebar (see [Find your firm's sections in your own workspace](#find-your-firms-sections-in-your-own-workspace)) |

Page: `/entity` · Section: shown in the address as `?s=` and the section's id, for example **Organisation** (`?s=organisation`)

### Steps
1. Open your workspace. `→ /entity`
2. Click a section name in the rail. On a phone, choose it in the **Section** picker.
3. To bookmark or share a section, copy the page address: it ends in `?s=` and the section's id.

### What you see after
- The section opens with its title and a one-line description, and its name is highlighted in the rail.
- Under every section is the line "You see only the participants engaged with your business. Protector & Care is the registered provider; plan management and support coordination operate independently under its umbrella."
- If you open a link to a section you can't see, or a link with no section in it, the first section in your rail opens instead. Older links that end in `?s=ndia` open **Submission queue**, and links that end in `?s=payments` open **Remittance**.
- At the bottom of the rail are your name, **Sign out** and the bell for your notifications. On a phone, the bell and the sign-out icon sit beside the **Section** picker.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No active entity membership. Contact Protector & Care if you believe this is an error." | Your login isn't a member of any firm, so there is nothing to show. | Contact ProtectorCare. |
| "Complete your business details and compliance documents. Once everything's in, it's submitted to Protector & Care for review automatically." | Your firm isn't approved yet, so the page shows the onboarding pack and the rail is empty. | Finish the onboarding pack. ProtectorCare reviews it once everything is in. |
| "Suspended" | ProtectorCare has suspended your firm, for example because a required compliance document expired. The page shows the onboarding pack again instead of your sections. | Contact ProtectorCare. |

### Rules behind it
- `/entity` sits outside the back-office role and module gates; the only check before it opens is the MFA step-up. — *Source:* `src/App.tsx` · `"<Route path="/entity" element={<PortalMfaGate><LP><EntityPortal /></LP></PortalMfaGate>} />"` ; `src/App.tsx` · `"if (mfaRequired) return <Navigate to="/mfa" state={{ from: location }} replace />;"`
- The MFA code page sits behind the back-office checks, which send a login with no organisation workspace back to `/entity`, so such a login never reaches it. — *Source:* `src/App.tsx` · `"<Route path="/mfa" element={<ProtectedRoute><LP><Mfa /></LP></ProtectedRoute>} />"` ; `src/components/ProtectedRoute.tsx` · `"if (roles.includes("partner") && !tenant) {"`
- Which sections you get is worked out from your memberships: whether you belong to a support-coordination firm, a plan-management firm, and whether you are an owner or admin of an active firm. — *Source:* `src/pages/EntityPortal.tsx` · `"const caps = { hasSC, hasPM, pmAdmin: !!pmEntity, owner: !!ownedEntity };"`
- The plan-management admin sections need the owner or admin role in an active plan-management firm. — *Source:* `src/pages/EntityPortal.tsx` · `"e.entity_type === "plan_management" && e.status === "active" && ["owner", "admin"].includes(e.member_role)"`
- Home, Participants and Plan & budgets belong to coordination, so a firm that only does plan management doesn't get them. — *Source:* `src/lib/entity-sections.ts` · `"const scShared = (c: EntityCaps) => c.hasSC || !c.hasPM;"`
- An unknown or missing section opens your first section, and the old `ndia` and `payments` links are redirected. — *Source:* `src/lib/entity-sections.ts` · `"return sections.find((s) => s.id === id) ?? sections[0];"` ; `src/lib/entity-sections.ts` · `"const MOVED: Record<string, EntitySectionId> = { ndia: "submissions", payments: "remittance" };"`
- While onboarding isn't finished, the rail is empty. — *Source:* `src/pages/EntityPortal.tsx` · `"sections={onboardingIncomplete ? [] : sections}"`
- A firm whose required compliance document has expired is suspended automatically, which puts it back into the onboarding pack. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"SET onboarding_status='suspended', status='suspended'"`

### Not available
> A firm that only does plan management has no **Home**, so the work queue and the family access requests that sit on Home can't be reached (GAP-066).

> After approval, a plan-management or support-coordination firm has no way to renew its compliance documents, and a suspended firm needs ProtectorCare to approve it again (GAP-062).

> There's no phone app for firm members: open the workspace in your phone's browser instead. The coordinator phone app is for coordinators a provider employs, not for support-coordination firms (GAP-074).

> A login with no organisation workspace can't set up MFA. If MFA is already turned on for such a login, the page for entering the code never opens and the workspace can't be reached. Contact ProtectorCare (GAP-067, NEW-firms-16).

### Related
- [Check what's waiting from the counts beside each section](#check-whats-waiting-from-the-counts-beside-each-section)
- [Find your firm's sections in your own workspace](#find-your-firms-sections-in-your-own-workspace)
- [Register your business](../applicant/register-your-business.md)

## Check what's waiting from the counts beside each section

### What it's for
See at a glance how many items are waiting in a section: the number beside the section's name in the rail.

### Who can do this
- Coordination counts: members of a support-coordination firm.
- Plan-management counts: owners and admins of an approved plan-management firm.

### Before you start
- ProtectorCare has approved your firm. No counts show while the onboarding pack is open.

### Where
| You are | How to get there |
|---|---|
| A login with no organisation workspace, on a computer | Beside the section names in the rail on `/entity` |
| A login with no organisation workspace, on a phone | In brackets after the section names in the **Section** picker on `/entity` |
| In a firm that has its own organisation workspace | Beside the section names at the top of the main sidebar (coordination counts only) |

Page: `/entity`

### Steps
1. Look for a number beside a section name in the rail. On a phone, open the **Section** picker and look for a number in brackets.
2. Click the section to see the items it counts.

### What you see after
- A count shows only while something is waiting. When nothing is waiting, there's no number.
- The counts mean:

| Section | What the number counts |
|---|---|
| **RFS inbox** | New requests for service you haven't accepted or declined yet |
| **Job board approvals** | Job board listings waiting for your approval |
| **Approvals** | Client and family service requests still waiting, plus delivered shifts you haven't reviewed yet |
| **Plan & budgets** | Participants with at least one support category that is used up, or on track to run out before the plan ends |
| **Invoice intake** | Invoices not dealt with yet: just received, read and waiting for you, or waiting for more information |
| **Validation** | Invoices waiting for your decision that fail at least one line check |
| **Risk review** | Flagged claims with a risk score of 50 or more |

- The plan-management counts (**Invoice intake**, **Validation** and **Risk review**) refresh every minute.
- In the main sidebar of a firm that has its own organisation workspace, only the coordination counts appear. The plan-management counts show only in the rail on `/entity` for a login with no organisation workspace.

### If something goes wrong
No error message is shown for the counts. If they can't be loaded, no number appears: open the section to see what's waiting.

### Rules behind it
- The coordination counts are only worked out once onboarding is finished. — *Source:* `src/pages/EntityPortal.tsx` · `"const badges = useEntitySectionBadges(hasSC && !onboardingIncomplete);"`
- A count of zero shows no number. — *Source:* `src/lib/sc-approvals.ts` · `"export const badge = (n: number) => (n > 0 ? String(n) : "");"`
- The Approvals count adds pending client and family requests to delivered shifts not yet reviewed; job board listings have their own count. — *Source:* `src/hooks/use-entity-badges.ts` · `"approvals: badge(c.requests + c.shifts),"` ; `src/lib/sc-approvals.ts` · `"const shifts = i.shifts.filter((s) => !s.reviewed_at).length;"`
- The Plan & budgets count is the number of participants with a category that is used up or projected to run out before the plan ends. — *Source:* `src/hooks/use-entity-badges.ts` · `"Participants with at least one category burning ahead of plan pace."` ; `src/lib/sc-burn-rate.ts` · `"if (u.pace === "exhausted") {"`
- The plan-management counts are fetched only for an owner or admin of an active plan-management firm, once a minute. — *Source:* `src/pages/EntityPortal.tsx` · `"const pmBadges = usePmBadges(pmEntity?.entity_id ?? null);"` ; `src/hooks/use-pm-design.ts` · `"refetchInterval: 60_000,"`
- Invoice intake counts invoices received, read or needing information; Validation counts undecided invoices with line problems; Risk review counts flags scoring 50 or more. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"pi.status in ('received','extracted','needs_info')"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"lp.problem_count > 0"` ; `supabase/migrations/20260928110000_pm_design.sql` · `"where f.score >= 50"`
- The main sidebar shows only the coordination counts. — *Source:* `src/components/AppSidebar.tsx` · `"const partnerBadges = useEntitySectionBadges(isPartnerWorkspace && partnerCaps.hasSC);"`

### Not available
> Once your firm has its own organisation workspace, the main sidebar doesn't show the plan-management counts for **Invoice intake**, **Validation** and **Risk review**. Open those sections to see what's waiting (NEW-firms-11).

### Related
- [Move between the sections of your firm workspace](#move-between-the-sections-of-your-firm-workspace)

## Find your firm's sections in your own workspace

### What it's for
Once ProtectorCare approves your firm, it sets up an organisation workspace for the firm, and your firm's sections move to the top of the main sidebar.

### Who can do this
- The firm's owners and admins at the time of approval, if their login doesn't already belong to another
  organisation on ProtectorCare. They become admins of the new workspace and land on the dashboard after
  signing in.
- Members the firm invites after approval, if their login doesn't already belong to another
  organisation. They join the same workspace and land on `/entity` after signing in.
- A login that already belongs to another organisation isn't moved into the firm's workspace (see Not
  available).

### Before you start
- ProtectorCare has approved your firm. You get a notification titled "Application approved" that links to the dashboard.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of the firm | Sign in → the dashboard (`/dashboard`) → your firm's sections at the top of the left sidebar |
| Member the firm invited | Sign in → the firm workspace (`/entity`) → your firm's sections at the top of the left sidebar |

Page: `/dashboard` and `/entity`

### Steps
1. Sign in. `→ /login`
2. In the left sidebar, find your firm's sections at the top, under their group headings, for example **Coordination**, **Plan management** and **Organisation**.
3. Click a section. It opens inside the main app. `→ /entity`
4. For your profile and password, click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.

### What you see after
- The section opens inside the main app, with your firm's sections highlighted at the top of the sidebar and the rest of your workspace's links below them.
- The sidebar shows the coordination counts beside the section names, but not the plan-management counts.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No active entity membership. Contact Protector & Care if you believe this is an error." | Your login isn't linked to your firm, so the sidebar has no firm sections. | Contact ProtectorCare. |

### Rules behind it
- Approving a plan-management or support-coordination firm sets up its own organisation workspace. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"perform public.provision_subcontractor_workspace(_entity_id);"`
- The firm's owners and admins are moved into that workspace, with the admin role, only if their login doesn't already belong to another organisation. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"update public.profiles set tenant_id = v_new_tenant, updated_at = now() where id = m.user_id and tenant_id is null;"` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"values (m.user_id, 'company_admin')"`
- A member the firm invites is added to the same workspace, again only if their login doesn't already belong to another organisation. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"UPDATE public.profiles SET tenant_id=v_ws, updated_at=now() WHERE id=_user_id AND tenant_id IS NULL;"`
- After sign-in, a firm member without an admin role goes to `/entity`, and an admin goes to the dashboard. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("partner")) return "/entity";"` ; `src/pages/Login.tsx` · `"return "/dashboard";"`
- The main sidebar lists the firm's sections whenever the login has an organisation workspace. — *Source:* `src/components/AppSidebar.tsx` · `"const isPartnerWorkspace = !!tenant && partnerEntities.length > 0;"`
- With an organisation workspace, `/entity` opens inside the main app instead of the standalone rail. — *Source:* `src/pages/EntityPortal.tsx` · `"return <AppLayout>{content}{dialogs}</AppLayout>;"`

### Not available
> A member your firm invited is also given a support worker's login in the workspace. If they open the dashboard, they're taken to the support-worker portal, and below the firm's sections their sidebar is a support worker's. They reach the firm's sections from `/entity` (NEW-firms-12).

> A login that already belongs to another organisation on ProtectorCare isn't moved into your firm's workspace, whether it is an owner's or admin's at approval or a member's who accepts an invitation. It stays in the organisation it already belongs to and opens that organisation's dashboard. If this is you, contact ProtectorCare (NEW-firms-15).

### Related
- Guide `change-password` (changing your password in Settings, for a login with an organisation workspace)
- [Move between the sections of your firm workspace](#move-between-the-sections-of-your-firm-workspace)

## Change your password from the sign-in page

### What it's for
Set a new password from the sign-in page, because the firm workspace has no password setting of its own.
You can do it whether or not you remember your current password.

### Who can do this
- Anyone with a firm login. The sign-in, reset and new-password pages are public, so no firm role is
  needed.
- If your firm has its own organisation workspace, you can also change your password while signed in,
  in Settings (see guide `change-password`).

### Before you start
- You can open the email account your login uses: the reset link is sent there.

### Where
| You are | How to get there |
|---|---|
| Signed in | **Sign out**, then **Forgot password?** on the sign-in page |
| Signed out | The sign-in page (`/login`) → **Forgot password?** |

Page: `/forgot-password`, then `/reset-password` from the link in the email

### Steps
1. Click **Sign out**. It's at the bottom of the rail or sidebar on the left, at the top right on a phone, or in the **Account menu**.
2. On the sign-in page, click **Forgot password?** beside **Password**.
3. Type the email address you sign in with in **Email**.
4. Click **Send reset link**.
5. Open the email and click the link in it.
6. On **Set new password**, type your new password in **New password** and again in **Confirm password**.
7. Click **Update password**.
8. Click **Sign in with new password**. You're still signed in from the link, so it takes you straight to your workspace.

### What you see after
- "Check your email" — the reset link is on its way to that address.
- "Password updated" — your new password is saved. Use it next time you sign in.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Please enter a valid email" | The email box is empty, or what you typed isn't an email address. | Type the email address you sign in with. |
| "Invalid or expired link" | The page opened without a valid reset link, usually because the link has expired or was already used. | Click **Request new link** and use the newest email. |
| "Passwords do not match" | The two boxes hold different text. | Type the same new password in both boxes. |
| "Password must be at least 8 characters" | The new password is shorter than 8 characters. | Choose a longer password. |
| "Password must contain at least one uppercase letter" | The new password has no capital letter. | Add at least one capital letter. |
| "Password must contain at least one number" | The new password has no digit. | Add at least one number. |

### Rules behind it
- A login with no organisation workspace is sent back to the firm workspace whenever it opens a back-office page, Settings included. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (roles.includes("partner") && !tenant) {"`
- The sign-in page sends anyone who is already signed in straight to their home page, which is why you sign out first. The link in the email signs you in again, so after the new password is saved, **Sign in with new password** opens your workspace without asking for it. — *Source:* `src/pages/Login.tsx` · `"navigate(next ?? home, { replace: true });"` ; `src/pages/ResetPassword.tsx` · `"<Link to="/login">Sign in with new password</Link>"`
- The link in the reset email opens the Set new password page. — *Source:* `src/pages/ForgotPassword.tsx` · `"redirectTo: getPasswordResetUrl(),"`
- A new password needs at least 8 characters, an uppercase letter and a number. — *Source:* `src/lib/password-schema.ts` · `".regex(/[A-Z]/, "Password must contain at least one uppercase letter")"`

### Not available
> If your login has no organisation workspace of its own, it can't open Settings, so you can't change your password or set up MFA while signed in. Use **Forgot password?** on the sign-in page instead. (GAP-067)

### Related
- Guide `change-password` (Settings, for a login with an organisation workspace)
- [Ask the help assistant or talk to a person](#ask-the-help-assistant-or-talk-to-a-person)

### Help guide
```help-guide
id: firm-change-password
version: 1
keywords: [password, change password, reset password, forgot password, new password, mfa]
personas: [plan_manager, support_coordinator]
entitySection: organisation
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=organisation
lead: The firm workspace has no password setting of its own, so you change your password from the sign-in page.
```

## Ask the help assistant or talk to a person

### What it's for
Get an answer about using the workspace from the help assistant, or send your question to a real person when it can't help.

### Who can do this
- Members of a plan-management or support-coordination firm, on `/entity`.
- Only members of an approved, active firm get answers from the guides. While your firm is still being
  onboarded, or while it is suspended, the assistant can only pass your question to a person.
- On your firm's own workspace pages outside `/entity` (for example the dashboard), the assistant treats
  you as staff of your organisation and offers staff guides instead.

### Before you start
- Don't type participant names or other personal details. The assistant is about how to use the app.

### Where
| You are | How to get there |
|---|---|
| Any firm member | The round help button at the bottom right of any `/entity` page (**Open the help assistant**) |

Page: `/entity`

### Steps
1. Click the round help button at the bottom right of the page (**Open the help assistant**).
2. Type your question in the **How do I…?** box and press Enter.
3. If guides match your question, follow the steps in the first one, which is the best match.
4. If nothing answers your question, click **Talk to a person**. You can also type *talk to a person* as your question.
5. Read who your question goes to, then type anything that helps in the message box. If you haven't asked anything yet, type your question there.
6. Click **Send to a person**.
7. To read a reply later, open the assistant again and click **Your questions**.

### What you see after
- If nothing has been written for your pages yet, the assistant says "I can't answer questions on this page yet — nothing has been written for it, so I won't guess. A person can help instead." and shows **Talk to a person** straight away.
- "Sent to {audience}" with "Reference {ref}" — your question is with a person. It goes to "the ProtectorCare support team" if you own or run the firm, or if your login has no organisation workspace. If you're a member your firm invited, it goes to "your organisation's admins and managers", or to "your organisation's Helpdesk" when your firm has one.
- "A person will reply here, and you'll get a notification." — the reply shows in the assistant. A reply from ProtectorCare also arrives in the bell as "ProtectorCare replied to your question"; click it to open the conversation in the assistant.
- Under **Your questions**, each question you sent shows "With a person", "A person replied" or "Resolved by a person".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nobody is available to take questions right now." | ProtectorCare has no support team set up to receive questions, so there is nobody to send yours to. | Contact ProtectorCare outside the app. |
| "This login can't ask for help here." | The server found no help access for your login, so there is nobody it may ask. | Contact ProtectorCare outside the app. |
| "This login isn't set up to ask for help here yet — it has no organisation, worker record or provider account. Ask whoever invited you to finish setting it up." | Your login isn't linked to a firm that can ask for help. | Ask whoever invited you to finish setting up your login. |
| "You've sent a lot of questions today. Reply on one you already sent instead." | You've reached the daily limit: 10 questions in 24 hours to ProtectorCare, or 20 to your own organisation. | Open **Your questions** and reply on a question you already sent. |
| "This conversation is already with a person — reply below instead." | You already sent this conversation to a person. | Type in the reply box under the conversation and click **Send reply**. |
| "That request is closed. Ask a new question to start again." | The person closed your request, so it takes no more replies. | Click **New question** and ask again. |
| "This conversation couldn't be saved, so it can't be sent to a person yet. Check your connection and press Send again — it will try to save it again." | Your questions couldn't be saved, so there is nothing to send yet. | Check your connection, then click **Send to a person** again. |
| "Couldn't check which organisations you belong to ({error}), so the help assistant can't tell which pages are yours." | The assistant couldn't look up your firm memberships, so it can't start. | Click **Try again**. The panel stays open and says "Checking again…"; when the check works, the assistant opens straight away. |
| "Tried again {count} — it still didn't work." (after the message above) | Checking again failed too. The message counts how many times you pressed **Try again** since the check last worked. | Wait a little and click **Try again** again, or reload the page. Until the check works there is no **Talk to a person**, so if it keeps failing, contact ProtectorCare outside the app. |
| "Couldn't {action}. Try again in a minute." | The request failed for another reason. | Wait a minute and try again. |

### Rules behind it
- On `/entity`, the help button is for your plan-management and support-coordination memberships. — *Source:* `src/lib/help/personas.ts` · `"if (types.includes("plan_management")) out.push("plan_manager");"`
- Answers from guides are offered only for firms whose status is active; a member of a firm still being onboarded or suspended can only hand the question to a person. — *Source:* `src/lib/help/personas.ts` · `"export const HELP_ANSWER_ENTITY_STATUS = "active";"` ; `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"and b.status not in ('active', 'rejected', 'exited')) then 'plan_manager' end,"`
- A login with a staff record in its own organisation (a member the firm invited) sends its question to that organisation, when it has a Helpdesk or an admin or manager to receive it; everyone else, owners and admins included, sends it to ProtectorCare while ProtectorCare has a support team. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"return 'organisation';"` ; `supabase/migrations/20261028190000_help_handover.sql` · `"return 'protectorcare';"` ; `supabase/migrations/20260930050000_helpdesk.sql` · `"kind := 'worker'; tenant := e.tenant_id;"`
- A member the firm invites gets a staff record in the firm's workspace, which is why their questions go to the firm. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"THEN 'Plan management' ELSE 'Support coordination'"`
- With nobody to receive it, the assistant says so instead of sending. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"return jsonb_build_object('to', null, 'reason', 'no_operators');"`
- You can send at most 10 questions to ProtectorCare, or raise 20 requests with your own organisation, in any 24 hours. — *Source:* `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if v_recent >= 10 then"` ; `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"if v_recent >= 20 then"`
- The message you add is kept to 1,000 characters. — *Source:* `src/components/help/HelpAssistant.tsx` · `"maxLength={1000}"` ; `supabase/migrations/20261029140000_helpdesk_chatbot_fixes.sql` · `"left(public._help_redact(_message), 1000)"`
- A reply notification for a plan manager or support coordinator links back to `/entity` and opens the conversation. — *Source:* `supabase/migrations/20261028190000_help_handover.sql` · `"when 'plan_manager' then '/entity'"`

### Related
- [Change your password from the sign-in page](#change-your-password-from-the-sign-in-page)
- [Move between the sections of your firm workspace](#move-between-the-sections-of-your-firm-workspace)
