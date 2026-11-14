---
title: Getting into the participant and family portals
personas: [participant, family]
roles: []
modules: []
routes: [/reset-password, /forgot-password, /login, /client, /family, /family-portal, /m/login, /m/p, /m/f, /m/consent]
sources:
  - supabase/functions/portal-invite/index.ts
  - src/pages/ResetPassword.tsx
  - src/pages/ForgotPassword.tsx
  - src/lib/password-schema.ts
  - src/pages/Login.tsx
  - src/pages/mobile/Login.tsx
  - src/components/mobile/PortalLayout.tsx
  - src/components/family-portal/CareAppCard.tsx
  - src/lib/mobile-portal.ts
  - src/pages/ClientPortal.tsx
  - src/pages/FamilyPortal.tsx
  - src/components/client-management/FamilyVerificationForm.tsx
  - supabase/functions/family-verify/index.ts
  - src/lib/edge-function-error.ts
  - src/lib/intake-chain.ts
covers: [fp-get-login, fp-request-access]
gaps: [GAP-083, GAP-086, NEW-participant-family-11, NEW-participant-family-12, NEW-participant-family-13, NEW-participant-family-14, NEW-participant-family-15, NEW-participant-family-17]
status: current
last_verified: 444becf
---

# Getting into the participant and family portals

Participants and their family members see visits, care notes, budgets and messages from their provider in
two places: a website for computers (the Client Portal at `/client` for participants, the Family Portal at
`/family` for family) and a phone app that runs in the phone's web browser (`/m/p` for participants, `/m/f`
for family). Both use the same login. This page covers getting that login from your provider, signing in
on a computer or a phone, what to do when the portal opens but shows nothing, and the two ways a family
member can get in without a login: an access token, and the Request Access form.

> Not available: Participant and family logins have no in-app help assistant (GAP-086). If you are stuck,
> contact your provider.

## Get a login from your provider

### What it's for
Set the password for the portal login your provider creates for you. You can't create a participant or
family login yourself: your provider sends you an invite.

### Who can do this
- Participants and family contacts. Only your provider's managers, company admins and platform admins can send the invite. The server refuses anyone else.
- A family member is added only once the participant has agreed to share their information with family. Your provider adds you, or the participant nominates you in their app and the provider approves the nomination.

### Before you start
- Your provider must have your email address on your record. The invite goes to that address, and your login is matched to your record by it.
- Your provider usually sends the invite when they approve your care plan, and can send it from your record at any time.
- If your provider has your mobile number, you may also get a text message telling you to check your email.

### Where
| You are | How to get there |
|---|---|
| Participant or family member | Open the invite email from your provider and click the link in it |
| Your invite link has expired | The sign-in page → **Forgot password?** |

Page: `/reset-password`

### Steps
1. Open the invite email and click the link in it. `→ /reset-password`
2. Type a password in **New password**. It needs at least 8 characters, an uppercase letter and a number.
3. Type the same password in **Confirm password**.
4. Click **Update password**.
5. Click **Sign in with new password**. `→ /login`

### What you see after
- "Password updated" — your password is saved and you are signed in.
- **Sign in with new password** takes you straight into your portal: the Family Portal for a family login, the Client Portal for a participant login. Next time, sign in with your email and the new password.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Invalid or expired link" | The link in the invite email has expired or has already been used. | Click **Request new link**, type your email and click **Send reset link**. Then use the link in the new email to set your password. |
| "Check your email" | You asked for a new link for the address you typed. | Open the newest password email and click its link. If nothing arrives, check the address is the one your provider has on record. |
| "Password must be at least 8 characters" | The new password is too short. | Choose a longer password. |
| "Password must contain at least one uppercase letter" | The new password has no capital letter. | Add at least one capital letter. |
| "Password must contain at least one number" | The new password has no digit. | Add at least one number. |
| "Passwords do not match" | The two boxes hold different text. | Type the same password in both boxes. |

### Rules behind it
- Only managers, company admins and platform admins of your provider can send a portal invite, and only for a record in their own organisation. — *Source:* `supabase/functions/portal-invite/index.ts` · `"const STAFF_ROLES = ["manager", "company_admin", "platform_admin"];"`
- The invite can't be sent when your record has no email address. — *Source:* `supabase/functions/portal-invite/index.ts` · `"if (!rec.email) return json(400, { error: "Record has no email" });"`
- The link in the invite email opens the set-password page. — *Source:* `supabase/functions/portal-invite/index.ts` · `"/reset-password"`
- If your email address already has a ProtectorCare login, no invite email is sent. Your existing login is linked to your record instead, so sign in with the password you already use. — *Source:* `supabase/functions/portal-invite/index.ts` · `"Invite failed (usually: email already registered)"`
- Once your login is linked to your record, sending the invite again sends no new email. If you lost the first one, use **Forgot password?** to set a password. — *Source:* `supabase/functions/portal-invite/index.ts` · `"let invitedId: string | null = rec.user_id ?? null;"`
- A family member can be added by the provider only when the participant's consent to share information with family is recorded. — *Source:* `src/components/client-management/FamilyPortalTab.tsx` · `"if (consentErr || consented !== true) throw new Error(CONSENT_REQUIRED_MESSAGE);"`
- When a care plan is approved, the approval says who still needs a portal login, and the invites go out through the same invite service. — *Source:* `src/lib/intake-chain.ts` · `"The approval RPCs say who still needs a portal account"`
- Portal logins don't belong to the provider's organisation workspace, so they can only see what the portals show them. — *Source:* `supabase/functions/portal-invite/index.ts` · `"Do NOT set profiles.tenant_id for portal users."`
- The password needs at least 8 characters, an uppercase letter and a number. — *Source:* `src/lib/password-schema.ts` · `".min(8, "Password must be at least 8 characters")"`

### Related
- [Sign in on a computer](#sign-in-on-a-computer)
- [Sign in on a phone](#sign-in-on-a-phone)
- [Fix a login the portal doesn't recognise](#fix-a-login-the-portal-doesnt-recognise)
- [Nominate a family member or carer](sharing-with-family.md#nominate-a-family-member-or-carer)

## Sign in on a computer

### What it's for
Open the Client Portal (participants) or the Family Portal (family members) in a web browser on a
computer, tablet or phone.

### Who can do this
- Participants and family contacts who have set their portal password. The sign-in page reads your login: a family login opens the Family Portal, and a participant login opens the Client Portal.

### Before you start
- Set your password from the invite email first.
- Don't use **Sign up** on the sign-in page. It starts a free trial for a new business, not a portal login.

### Where
| You are | How to get there |
|---|---|
| Participant or family member | Go to the sign-in page `/login` |
| On the Client Portal while signed out | Click **Go to sign in** |

Page: `/login`

### Steps
1. Go to the sign-in page. `→ /login`
2. Type your email address in **Email**.
3. Type your password in **Password**.
4. Click **Sign in**.

### What you see after
- A family login opens the Family Portal (`/family`). A participant login opens the Client Portal (`/client`).
- On the **Overview** tab, the care app card (**Your care app** for a participant) has an **Open** button. It opens the phone app in the same browser without signing in again.
- Your provider's name and logo appear in the header once the provider's registration has been verified. Until then the header shows ProtectorCare.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Please enter a valid email" | The email box is empty or isn't an email address. | Type the email address your provider has on your record. |
| "Password is required" | The password box is empty. | Type your password. |
| "Too many login attempts. Please wait a minute and try again." | There have been too many sign-in attempts with this email in a short time. | Wait a minute, then try again. |
| "Please sign in" | You opened the Client Portal without being signed in. | Click **Go to sign in**. |

If your email or password is wrong, the sign-in page shows a red message from the sign-in service. Check
both, or click **Forgot password?** to set a new password.

### Rules behind it
- A family login lands on the Family Portal and a participant login lands on the Client Portal. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("family")) return "/family";"` ; `src/pages/Login.tsx` · `"if (roles.includes("client")) return "/client";"`
- If a portal login opens a page meant for staff, it is sent back to its own portal. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (roles.includes("family") && !tenant) {"` ; `src/components/ProtectedRoute.tsx` · `"if (roles.includes("client") && !tenant) {"`
- On a phone, the sign-in page and both portals open as they are. They are never switched to the worker app. — *Source:* `src/lib/mobile-redirect.ts` · `"Public / token-based external entry points and portals with their own phone layout."`
- Sign-in attempts are limited per email address. — *Source:* `src/pages/Login.tsx` · `"checkRateLimit("login", data.email)"`
- The provider's name and logo are shown only once the provider's registration is verified. — *Source:* `src/components/family-portal/CareAppCard.tsx` · `"name and logo only once its registration is verified, otherwise ProtectorCare."`

### Related
- [Get a login from your provider](#get-a-login-from-your-provider)
- [Sign in on a phone](#sign-in-on-a-phone)
- [Fix a login the portal doesn't recognise](#fix-a-login-the-portal-doesnt-recognise)

## Sign in on a phone

### What it's for
Open the participant or family app on your phone. It shows today's visit, upcoming visits, care notes,
your budget or statements, and messages with your coordinator.

### Who can do this
- Participants and approved family contacts with a portal login. When you sign in, the server works out who you are: a login linked to a participant record opens the participant app, and a login linked to an approved family contact opens the family app.

### Before you start
- Set your password from the invite email first.
- The app runs in your phone's web browser, with the same login as the computer portals.

### Where
| You are | How to get there |
|---|---|
| Participant or family member | In your phone's browser, go to `/m/login` |
| Signed in to the Client Portal or Family Portal | **Overview** tab → the care app card → **Open** |

Page: `/m/login`

### Steps
1. In your phone's browser, open the sign-in page. `→ /m/login`
2. Type your email address in **Email**.
3. Type your password in **Password**.
4. Tap **Sign in**.

### What you see after
- A participant goes to Home (`/m/p`). If a family contact is still waiting for you to choose what they can see, the app asks you that first (`/m/consent`).
- A family member goes to Home (`/m/f`).
- The bottom tabs are **Home**, **Notes**, **Budget** (**Statements** for aged care) and **Messages**. A family member without full access has no **Budget** tab. The **Participant** or **Family** tag at the top opens your settings.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter your email." | The email box is empty or isn't an email address. | Type the email address your provider has on your record. |
| "Enter your password." | The password box is empty. | Type your password. |
| "Email or password isn’t right." | The email or the password is wrong. | Check both. To set a new password, go to `/forgot-password` in your browser. |
| "This login isn’t linked to a worker, participant or family profile. Providers, plan managers and admins use the browser workspace." | Your password is right, but the login isn't linked to a participant record or an approved, active family contact. | See [Fix a login the portal doesn't recognise](#fix-a-login-the-portal-doesnt-recognise). |
| "Couldn’t sign you in. Try again." | The server couldn't finish signing you in. | Tap **Sign in** again. If it keeps happening, contact your provider. |
| "Couldn’t reach the server. Check your connection and try again." | The phone couldn't reach ProtectorCare. | Check your internet connection and try again. |

### Rules behind it
- Workers, participants and family members use the same sign-in form. A login that isn't a worker is sent to the portal the server finds for it. — *Source:* `src/pages/mobile/Login.tsx` · `"rpcErr?.message.includes("not_a_worker")"` ; `src/pages/mobile/Login.tsx` · `"const dest = portalHomePath(ctx);"`
- A participant with a family contact still waiting for a sharing choice goes to that choice first. — *Source:* `src/lib/mobile-portal.ts` · `"(ctx.consent_pending?.length ?? 0) > 0 ? "/m/consent" : "/m/p""`
- Until you choose, you can still open your settings, your updates and the feedback page, and sign out. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"["/m/consent", "/m/me", "/m/p/speak", "/m/inbox"]"`
- If you open a page of the app without being signed in, you are sent to the sign-in page. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"if (!user) return <Navigate to="/m/login" replace"`
- The first time you open the app, your login is linked to your record by matching your email address. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"perform public.claim_client_access();"` ; `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"where lower(email) = lower(_email)"`
- The app shows your provider's name and logo only once the provider's registration is verified, otherwise ProtectorCare. — *Source:* `supabase/migrations/20260928150000_mobile_portals.sql` · `"'provider_name', case when v_verified then v_name else 'ProtectorCare' end"`
- The **Budget** tab is labelled **Statements** for aged care, and a family member sees it only with full access. — *Source:* `src/components/mobile/PortalLayout.tsx` · `"const budgetLabel = ctx.funding === "aged_care" ? "Statements" : "Budget";"` ; `src/components/mobile/PortalLayout.tsx` · `"const full = role !== "family" || ctx.scope === "full";"`

### Related
- [Sign in on a computer](#sign-in-on-a-computer)
- [Fix a login the portal doesn't recognise](#fix-a-login-the-portal-doesnt-recognise)

## Fix a login the portal doesn't recognise

### What it's for
Find out why the portal opens but shows nothing for you, and get it fixed. It happens when your login
can't be matched to a participant record or to an approved family contact.

### Who can do this
- Anyone signed in with a portal login. Only your provider can change your record or your access.

### Before you start
- Know which email address your provider has on your record. Your login is matched to your record by that address.

### Where
| You are | How to get there |
|---|---|
| Phone app | Any page of the app after you sign in, for example `/m/p` or `/m/f` |
| Computer, participant | The Client Portal `/client` |
| Computer, family member | The Family Portal `/family` |

### Steps
1. If the app couldn't load, tap **Try again**.
2. Otherwise, tap **Sign out**. The computer sign-in page opens, even on a phone.
3. On a phone, go to the phone sign-in page in your browser. `→ /m/login`
4. Sign in again with the email address your provider has on your record.
5. If the portal still shows nothing for you, contact your provider and ask them to check your record and your portal access.

### What you see after
- When your login matches an active record, the app opens on Home. A participant may be asked first what a family contact can see.
- If you signed in again on the computer sign-in page instead, the computer portal opens (the Client Portal or the Family Portal), not the phone app.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing to show for this login" | Phone app: you are signed in, but the login isn't linked to a participant record or to an approved, active family contact. | Tap **Sign out**, go to `/m/login` in your browser, and sign in with the email address your provider has on record. If that doesn't help, contact your provider. |
| "Couldn’t load your app" | Phone app: it couldn't reach the server to find out who you are. | Check your connection and tap **Try again**. |
| "No client record is linked to your account yet. Please contact your provider." | Client Portal on a computer: no participant record matches your login. | Click **Sign out** and contact your provider. |
| "Invalid or expired token" | Family Portal on a computer, while signed in: your login isn't linked to an active, approved family contact. The page talks about a token even though you used a password. A second line may say "Edge Function returned a non-2xx status code". | Click **Try a different token**, which signs you out. Then contact your provider. |

### Rules behind it
- You are recognised as a participant only when a participant record is linked to your login, it hasn't been deleted, and your portal access isn't suspended. — *Source:* `supabase/migrations/20261019120100_mportal_designated_coordinator.sql` · `"where cl.user_id = v_uid and cl.deleted_at is null and not public._client_portal_suspended(v_uid)"`
- You are recognised as a family contact only when your contact record is switched on, hasn't been withdrawn, is approved, and hasn't passed its end date. — *Source:* `supabase/migrations/20261019120100_mportal_designated_coordinator.sql` · `"coalesce(fu.approval_status, 'approved') = 'approved'"` ; `supabase/migrations/20261019120100_mportal_designated_coordinator.sql` · `"(fu.expires_at is null or fu.expires_at > now())"`
- The Family Portal on a computer checks the same things for a signed-in family member. — *Source:* `supabase/functions/family-portal-data/index.ts` · `"a withdrawn, unapproved or expired"`
- Your login is linked to your record by email address, ignoring capital letters. If your provider has a different address on record, nothing is linked. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"where lower(email) = lower(_email)"`
- **Sign out** ends with the computer sign-in page, and a portal login signed in there goes to the computer portal. — *Source:* `src/contexts/AuthContext.tsx` · `"window.location.assign("/login");"` ; `src/pages/Login.tsx` · `"if (roles.includes("family")) return "/family";"` ; `src/pages/Login.tsx` · `"if (roles.includes("client")) return "/client";"`
- If your provider removed your participant portal access, signing in again doesn't restore it. Only a new invite from the provider does. — *Source:* `supabase/functions/portal-invite/index.ts` · `"is linked again only by a new invite"`
- A family contact your provider creates directly gets an end date 90 days away, and each access email your provider sends sets a new end date 90 days away. When the end date passes, your login stops being recognised too, until the provider sends a new access email. — *Source:* `supabase/migrations/20260925150000_portal_access_hardening.sql` · `"new.expires_at := coalesce(new.expires_at, now() + interval '90 days');"` ; `supabase/functions/send-family-access/index.ts` · `"each send issues a fresh 90-day token"` ; `supabase/migrations/20261019120100_mportal_designated_coordinator.sql` · `"(fu.expires_at is null or fu.expires_at > now())"`

### Not available
> **Sign out** in the phone app opens the computer sign-in page (`/login`), not the phone one. To sign in to the phone app again, go to `/m/login` in your browser. (NEW-participant-family-17)

> A family login stops working when the family contact's end date passes: 90 days after your provider created the contact, or after the last access email it sent you. Until then nothing warns you. Ask your provider to send a new access email. (NEW-participant-family-14)

> On the Family Portal, a signed-in family login that isn't recognised sees "Invalid or expired token", although no token was used, and **Try a different token** signs you out. (NEW-participant-family-15)

### Related
- [Get a login from your provider](#get-a-login-from-your-provider)
- [Sign in on a phone](#sign-in-on-a-phone)

## Open the Family Portal with an access token

### What it's for
Open the Family Portal with an access token instead of a login. A token is a long code your provider can
email you as a link, or that the Request Access form shows you when your provider has already given you
access with an end date that hasn't passed (for example, it emailed you an access link in the last 90
days).

### Who can do this
- Family contacts who have a token. A token works only while your access is switched on, approved, not withdrawn and within its end date. Participants sign in with their login instead.

### Before you start
- Have the newest token or link you were sent. Each new token replaces the one before it.

### Where
| You are | How to get there |
|---|---|
| Family member with an access email | Click the link in the email (it opens `/family-portal`) |
| Family member with a token to paste | The Family Portal `/family` → **I Have a Token** |

Page: `/family`

### Steps
1. Go to the Family Portal. `→ /family`
2. Click **I Have a Token**.
3. Paste the token into the box (**Paste your access token**).
4. Click **Access Portal**.

### What you see after
- The Family Portal opens with the tabs **Overview**, **Shift History**, **Schedule**, **Care Information**, **Feedback** and **Referrals**.
- Without a login, there is no **Requests** tab and no **Your care app** card. For those, ask your provider for a login invite.
- This browser remembers the token, so the portal opens straight away next time. Click **Sign Out** to make it forget the token.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Invalid or expired token" | The token is mistyped, has passed its 90 days, was replaced by a newer one, or your access was switched off or withdrawn. A second line may say "Edge Function returned a non-2xx status code". | Click **Try a different token** and paste the newest token you have. If it still fails, ask your provider to send you a new access email. |

### Rules behind it
- A token is accepted only while your access is switched on, not withdrawn, approved and within its end date. — *Source:* `supabase/migrations/20260930020100_participant_family_review.sql` · `"and coalesce(fpu.approval_status, 'approved') = 'approved'"` ; `supabase/migrations/20260930020100_participant_family_review.sql` · `"and (fpu.expires_at is null or fpu.expires_at > now())"`
- Each access email carries a new 90-day token, and the previous link stops working. — *Source:* `supabase/functions/send-family-access/index.ts` · `"the previous link stops working"`
- The link in the email opens the portal directly, and the token is then removed from the address bar. — *Source:* `src/pages/FamilyPortal.tsx` · `"Strip the token from the URL"`
- The browser keeps the token until you click **Sign Out**. A token that fails is forgotten straight away. — *Source:* `src/pages/FamilyPortal.tsx` · `"if (error && !loggedIn) localStorage.removeItem(TOKEN_KEY);"`
- If you are signed in with a login, the portal uses the login and ignores any saved token. — *Source:* `src/pages/FamilyPortal.tsx` · `"body: loggedIn ? {} : { access_token: accessToken },"`
- The **Requests** tab and the care app card appear only for a signed-in login. — *Source:* `src/pages/FamilyPortal.tsx` · `"{loggedIn && <div className="mb-4"><CareAppCard /></div>}"`

### Related
- [Request access to the Family Portal](#request-access-to-the-family-portal)
- [Get a login from your provider](#get-a-login-from-your-provider)

## Request access to the Family Portal

### What it's for
Ask for access to a family member's care information when you have no login and no token. You prove who
you are by entering the participant's details.

### Who can do this
- Family members without a login or a working token. A request can be approved only if the participant has agreed to share their information with family, and an organisation working with the participant approves it. Approval by itself doesn't open access: see Not available below (NEW-participant-family-12).

### Before you start
- You need the participant's full name as their provider has it, their date of birth, and their NDIS number or My Aged Care ID.
- If your provider has already approved you as a family contact, don't use this form. Ask the provider to send you an access email or a login invite instead: verifying again can put your access back to waiting and switch off a login that works.
- You can try 5 times an hour from the same internet connection.

### Where
| You are | How to get there |
|---|---|
| Family member, signed out | The Family Portal `/family` → **Request Access** |

Page: `/family`

### Steps
1. Go to the Family Portal. `→ /family`
2. Click **Request Access**.
3. Type the participant's name in **Client's Full Name**, spelt as their provider has it.
4. In **Which programme is your family member supported under?**, choose **NDIS** or **Aged care (Support at Home)**.
5. Type the participant's number in **NDIS number** (9 digits starting with 43) or **My Aged Care ID**.
6. Choose the date in **Client's Date of Birth**.
7. If you like, type the street address in **Client's Address (optional — improves match)**.
8. Type your own name in **Your Name**.
9. Type your email address in **Your Email**.
10. If you like, type how you are related in **Relationship to Client**.
11. Click **Verify & Get Access**.

### What you see after
- If you are already an approved family contact and your access has an end date that hasn't passed (for example, your provider emailed you an access link in the last 90 days): "Verification successful!", then "A new portal link has been issued. Keep it private — it cannot be retrieved again." with the token underneath. Click the copy button next to the token ("Portal token copied to clipboard") and keep it somewhere safe. Any older token stops working.
- The provider's managers are told in the app ("Family portal access granted") whenever a token is issued this way.
- In every other case the screen doesn't change after you click. See Not available below.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | The check failed, and the screen doesn't say why. The details may not match the participant's record, the participant may not have agreed to share information with family, or there have been 5 tries in the last hour from your connection. | Check each detail against the participant's NDIS plan or My Aged Care letter. If you have tried several times, wait an hour. Ask the provider whether the participant's consent to share with family is recorded. |
| "Failed to send a request to the Edge Function" | Your request didn't reach ProtectorCare. | Check your internet connection and try again. |

**Verify & Get Access** stays greyed out until the name, date of birth, your name, your email and the
number are all filled in.

### Rules behind it
- Each internet connection can try 5 times an hour. — *Source:* `supabase/functions/family-verify/index.ts` · `"if ((recentAttempts ?? 0) >= 5) {"`
- The name must match the record exactly, ignoring capital letters and extra spaces, and the date of birth must match too. — *Source:* `supabase/functions/family-verify/index.ts` · `"if (normalizeName(c.name) !== normName) return false;"` ; `supabase/functions/family-verify/index.ts` · `"if (inputDob !== clientDob) return false;"`
- If you give an address and the participant's record has one, the first 20 characters you type must appear in the address on record. Spaces and punctuation count towards the 20, and are then ignored in the comparison, as are capitals. — *Source:* `supabase/functions/family-verify/index.ts` · `"if (address && c.address) {"` ; `supabase/functions/family-verify/index.ts` · `"normalize(String(address).substring(0, 20))"`
- A match isn't enough: the participant must have a current consent to share information with family. A missing consent gives the same answer as a wrong detail, so the form can't be used to find out who is a participant. — *Source:* `supabase/functions/family-verify/index.ts` · `"_consent_type: "share_information","` ; `supabase/functions/family-verify/index.ts` · `"ONE message, ONE status code"`
- A token is issued only when you are already an approved family contact with a current end date. It lasts 90 days. — *Source:* `supabase/functions/family-verify/index.ts` · `"existing?.approval_status === "approved" &&"` ; `supabase/functions/family-verify/index.ts` · `"const TOKEN_LIFETIME_DAYS = 90;"`
- Otherwise your request is saved as waiting for approval and no token is issued. A family contact record you already had is switched off while it waits, even if your login worked before. — *Source:* `supabase/functions/family-verify/index.ts` · `"Otherwise the request goes PENDING"` ; `supabase/functions/family-verify/index.ts` · `"is_active: false,"`
- A waiting request is listed for approval in the workspaces of plan managers, support coordinators and subcontractors actively working with the participant. — *Source:* `supabase/migrations/20260722130000_family_request_approval.sql` · `"Pending family requests for participants the caller is ACTIVELY engaged to"`
- When a token is issued, it is also queued to be emailed to you as a link, but that email isn't guaranteed to arrive. Copy the token from the screen. — *Source:* `supabase/functions/family-verify/index.ts` · `"Best-effort — a delivery hiccup never fails verification"`

### Not available
> Nothing on screen tells you that your request was saved. The server's confirmation ("Thanks — your request to access {name}'s information has been submitted. Their provider will review and approve it, and your access will be enabled once they do.") is never shown. Errors appear only as "Edge Function returned a non-2xx status code", so you can't tell a typing mistake from a missing consent or too many tries. (GAP-083)

> Nobody is told that a request is waiting, and the provider's own staff have no screen to approve a request made this way. Approval doesn't give you a token or a login by itself either: verifying again after approval puts the request back to waiting. Contact the participant's provider, tell them you have asked, and ask them for an access email or a login invite. (NEW-participant-family-12, NEW-participant-family-13)

> If you are already an approved family contact, verifying again can switch your access off. A contact record without an end date is set back to waiting, and a login that worked stops working. If this happens, contact the provider. (NEW-participant-family-11)

### Related
- [Open the Family Portal with an access token](#open-the-family-portal-with-an-access-token)
- [Get a login from your provider](#get-a-login-from-your-provider)
