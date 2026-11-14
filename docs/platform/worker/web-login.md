---
title: Signing in to the web Worker Portal
personas: [worker]
roles: [employee]
modules: [client-management]
routes: [/login, /worker, /forgot-password, /reset-password]
sources:
  - src/pages/WorkerPortal.tsx
  - src/pages/Login.tsx
  - src/contexts/AuthContext.tsx
  - supabase/migrations/20260924100000_batchA_employee_link_anacc_policy.sql
  - supabase/migrations/20260924130000_batchC_security.sql
  - src/lib/auth-bootstrap.ts
  - src/components/QueryError.tsx
  - src/components/ProtectedRoute.tsx
  - src/pages/Mfa.tsx
  - src/lib/mfa.ts
  - src/lib/mobile-redirect.ts
  - src/lib/coordination.ts
  - src/pages/ForgotPassword.tsx
  - src/pages/ResetPassword.tsx
  - src/lib/password-schema.ts
  - src/lib/auth-config.ts
  - src/pages/mobile/Messages.tsx
  - src/hooks/use-worker-chat.ts
  - src/lib/worker-mobile.ts
  - src/pages/Settings.tsx
  - src/pages/Requests.tsx
  - supabase/migrations/20260929020100_approval_requests_sla.sql
covers: [W05, W06]
gaps: [GAP-001, GAP-044, GAP-054, GAP-055, NEW-worker-10, NEW-worker-11, NEW-worker-12, NEW-worker-13]
status: current
last_verified: 444becf
---

# Signing in to the web Worker Portal

The web Worker Portal (`/worker`) is the browser version of your worker tools: today's shifts, check-in,
timesheets, leave, pay slips and your details. It needs a staff login, which is an email address and a
password. That is separate from the phone app's PIN. This page covers getting a staff login, how the
login is linked to your worker record, signing in, and resetting a forgotten password. Setting up the
phone app is covered in [Getting started with the worker app](getting-started.md).

## Get a staff login for the web Worker Portal

### What it's for
A staff login is an email address and password that opens the web Worker Portal, and Messages and Team
chat in the phone app. A phone-app PIN on its own is not a staff login.

### Who can do this
- You can't create a staff login yourself. Your organisation arranges it, so ask your manager.
- If you work for a care provider that operates under PRTCAS, that business adds you for the worker phone app. That login doesn't open the web Worker Portal: signing in on the web takes it to the provider portal instead.

### Before you start
- Your employee record must hold the email address you will sign in with. Your login is linked to your record by matching that email.

### Where
| You are | How to get there |
|---|---|
| Worker | There is no screen to ask for a staff login. Ask your manager. Once you have one, sign in at `/login`. |

Page: `/login`

### Steps
1. Tell your manager the email address you want to sign in with, and check that it is the email on your employee record.
2. Ask your manager for a staff login for that email address.
3. When your manager says the login is ready, and you weren't given a way to set a password, click **Forgot password?** on the sign-in page to set one. `→ /login`
4. Sign in as shown in [Sign in to the web Worker Portal](#sign-in-to-the-web-worker-portal).

### What you see after
- "Welcome, {your name}" — the Worker Portal opens with your shifts once your login is linked to your worker record. If it doesn't, see [Link your login to your worker record](#link-your-login-to-your-worker-record).
- The phone app's Messages and Team chat use the staff login that is linked to your worker record, so they stop asking for one.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Messages need a staff login linked to your worker record. Ask your manager to set one up — until then, call the office." | You use the phone app with a PIN only, and no staff login is linked to your worker record. | Ask your manager for a staff login. Call the office in the meantime. |
| "Team chat needs a staff login linked to your worker record. Ask your manager to set one up." | Team chat needs a staff login linked to your worker record, and you don't have one. | Ask your manager for a staff login. |
| "This needs a staff login linked to your worker record. Ask your manager to set one up." | Another phone-app feature needs a staff login, and you don't have one. | Ask your manager for a staff login. |

### Rules behind it
- The phone app's PIN sign-in runs on its own session, not on a staff login. — *Source:* `src/lib/mfa.ts` · `"portals (worker-mobile PIN, family magic-link) don't use Supabase Auth sessions"`
- Phone-app chat finds your staff login from your worker record, and refuses when there is none. — *Source:* `src/hooks/use-worker-chat.ts` · `"the PIN session is resolved to the worker's own staff login server-side"` ; `src/hooks/use-worker-chat.ts` · `"if (m.includes("no_account"))"`
- A worker added by a care provider that operates under PRTCAS gets a login with no organisation workspace and the provider portal role, and works through the phone app. Such a login is sent to the provider portal, not the Worker Portal. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"and they work through the worker phone app"` ; `src/components/ProtectedRoute.tsx` · `"if (roles.includes("provider") && !tenant) {"`

### Not available
> Your manager can't send you a staff login from Settings. The **Invite** button on the **Invite Team Member** card only shows "Email invites aren't enabled yet" and sends nothing. A company admin who needs a new staff login for you contacts ProtectorCare support. Don't use **Sign up** on the sign-in page to make your own login: it creates a new organisation, not a login in your employer's organisation (GAP-001, NEW-worker-11).
>
> The phone app's messages tell you to ask your manager to set up a staff login, but your manager can't create one in the app. (NEW-worker-13)

### Related
- Guide `invite-team-member` (for your admin: what works today for giving someone a login)
- [Link your login to your worker record](#link-your-login-to-your-worker-record)
- [Reset a forgotten password](#reset-a-forgotten-password)

## Sign in to the web Worker Portal

### What it's for
Open the web Worker Portal in a browser with your staff email address and password. Use it on a
computer or tablet, or in a phone's browser.

### Who can do this
- Workers whose staff login holds the employee role. The page also opens for company admins and platform admins. Other logins, such as a manager without the employee role, are sent to their own home page.
- Your organisation must have the Client Management module switched on.

### Before you start
- You have a staff login and know its password. See [Get a staff login for the web Worker Portal](#get-a-staff-login-for-the-web-worker-portal).
- If you turned on two-factor authentication, or your organisation requires it, have your authenticator app with you.
- If your organisation requires two-factor authentication and you haven't set it up, your first sign-in shows **Set up two-factor authentication** with a code to scan in an authenticator app.

### Where
| You are | How to get there |
|---|---|
| Worker on a computer or tablet | Go to `/login` in your browser. |
| Worker on a phone | Go to `/login` in your browser. If you open `/worker` while signed out on a phone, you are sent to the worker app instead. |

Page: `/login`, then `/worker`

### Steps
1. Open the sign-in page. `→ /login`
2. Type your staff email address in **Email**.
3. Type your password in **Password**.
4. Click **Sign in**.
5. If **Enter your authenticator code** appears, type the 6-digit code from your authenticator app in **Authenticator code**.
6. Click **Verify & continue**.

### What you see after
- "Welcome, {your name}" — the Worker Portal opens. To leave, click **Sign out** at the top of the portal.
- If your login isn't linked to a worker record yet, **Worker Portal** shows a message instead of your shifts. See [Link your login to your worker record](#link-your-login-to-your-worker-record).
- If you coordinate participants and have no worker record of your own, you go to Coordination instead of the Worker Portal.
- On a phone where you are already signed in to the worker app, you are taken to the worker app instead.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Please enter a valid email" | The **Email** box is empty or doesn't hold an email address. | Type your full email address. |
| "Password is required" | The **Password** box is empty. | Type your password. |
| "That code didn't match. Check your authenticator app and try again." | The 6-digit code was wrong, or it changed before you clicked. | Type the code the app shows now, then click **Verify & continue**. |
| "We couldn't load your account" | Your account details didn't load, often because of a connection problem. | Click **Try again**. If it still fails, click **Sign out** and sign in again. |
| "{module} is not switched on" | Your organisation hasn't switched on Client Management, which the Worker Portal needs. | Tell your manager. |

If your email or password is wrong, the sign-in service's own message appears above the boxes. Check
both, or click **Forgot password?**.

### Rules behind it
- The Worker Portal admits the employee, company admin and platform admin roles, and needs the Client Management module. Any other login is sent to its own home page. — *Source:* `src/App.tsx` · `"path="/worker" element={<ProtectedRoute requiredRoles={["employee", "company_admin", "platform_admin"]} moduleId="client-management">"` ; `src/components/ProtectedRoute.tsx` · `"return <Navigate to={landingRouteForRoles(roles)} replace />;"`
- After sign-in, a login with the employee role and no admin or manager role goes to the Worker Portal, unless it coordinates participants and has no worker record. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("employee")) return employeeHomeRoute(coordination);"` ; `src/lib/coordination.ts` · `"if (access && access.active_assignments > 0 && !access.is_support_worker) return "/coordination";"`
- A code is asked for only when you turned two-factor authentication on, or your organisation's policy covers you. A policy for everyone includes employee logins. — *Source:* `src/lib/mfa.ts` · `"MFA is the USER'S CHOICE"` ; `src/lib/mfa.ts` · `"return roles.some((r) => r === "company_admin" || r === "manager" || r === "employee" || r === "viewer");"`
- After a correct code you go on to the page you were opening. — *Source:* `src/pages/Mfa.tsx` · `"navigate(dest, { replace: true });"`
- On a phone, a signed-in worker with no worker-app session stays on the web portal, and one with a worker-app session goes to the worker app. A signed-out visit to the portal on a phone goes to the worker app. — *Source:* `src/lib/mobile-redirect.ts` · `"if (i.hasPinSession) return "/m/today";"` ; `src/lib/mobile-redirect.ts` · `"if (i.hasPinSession || isWorkerPath(i.path)) return "/m/today";"`

### Not available
> When Client Management is switched off, the screen also shows **Open Modules** and **Upgrade plan**. Those buttons are for admins and don't help a worker, so tell your manager instead (GAP-055).

### Related
- Guide `turn-on-mfa` · [MFA](../_glossary.md#mfa)
- [Link your login to your worker record](#link-your-login-to-your-worker-record)
- [Reset a forgotten password](#reset-a-forgotten-password)

## Link your login to your worker record

### What it's for
Get the Worker Portal to show your shifts when it says no employee record matches your email address.
Your staff login is linked to your worker record automatically when you sign in, as long as both use the
same email address. If the portal still can't find your record, ask an admin to link it for you.

The link is what lets the Worker Portal show your own shifts, pay and details.

### Who can do this
- Any worker signed in with a staff login in their organisation. The automatic link runs for every staff login except auditor logins and logins that are only participant or family logins.
- An access request goes to your organisation's admins, who review it on their Requests page. Giving your login the employee role needs a company admin.

### Before you start
- The email address on your employee record must be the same as your login email. Capital letters don't matter.
- Your employee record must not already be linked to a different login.

### Where
| You are | How to get there |
|---|---|
| Worker | Sign in at `/login`. The Worker Portal opens at `/worker`. |

Page: `/worker`

### Steps
1. Open the Worker Portal. `→ /worker`
2. If it says "No employee record matches your email address.", refresh the page once so the link runs again.
3. If the message is still there, click **Request Access**.
4. Ask your manager to tell you when your request is approved, then refresh the page. `→ /worker`

### What you see after
- "Welcome, {your name}" — your login is linked and the portal shows your shifts.
- "Access request submitted. An admin will review it." — **Request Access** changes to **Request Submitted**. Your request waits on your organisation's Requests page until an admin picks your worker record.
- **Request Submitted** shows only until you leave or refresh the page. After that **Request Access** shows again while your request is still waiting, so don't send it again.
- Nothing on screen tells you when an admin approves or declines your request. Refresh the page: once it's approved, the portal opens with your shifts.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No employee record matches your email address." | No worker record is linked to your login, and the automatic link found none to link. The email on your record may be different, the record may be linked to another login, or there may be no record for you. | Refresh the page once. If it stays, click **Request Access**, or ask your manager to check the email on your employee record. |
| "Failed to submit request" | Your access request couldn't be saved. | Check your connection and click **Request Access** again. If it keeps failing, tell your manager. |
| "Your employee record is currently inactive. Please contact your administrator to restore access." | Your login is linked, but your employee record has been made inactive. | Contact your manager or administrator. Click **Sign out** to leave. |
| "Couldn't load {your employee record}" | The portal couldn't read your employee record, usually because of a connection problem. It doesn't mean you have no record. | Click **Try again**. |

### Rules behind it
- The link runs each time the app loads your account: when you sign in, and when you refresh a page. — *Source:* `src/contexts/AuthContext.tsx` · `"dbUntyped.rpc("link_my_employee_record")"`
- It links only your own login, to a record in your organisation that has no login yet and whose email matches your login email, ignoring capital letters. If several match, it takes the oldest. — *Source:* `supabase/migrations/20260924100000_batchA_employee_link_anacc_policy.sql` · `"and lower(e2.email) = v_email"` ; `supabase/migrations/20260924100000_batchA_employee_link_anacc_policy.sql` · `"order by e2.created_at"`
- It doesn't run for auditor logins, or for logins that are only participant or family logins. — *Source:* `src/lib/auth-bootstrap.ts` · `"if (roles.includes("auditor")) return false;"`
- A worker login can read only the employee record linked to it, so the portal can't show you a record that isn't linked yet. — *Source:* `supabase/migrations/20260924130000_batchC_security.sql` · `"an unlinked account has no employee record to see"`
- Request Access files a worker portal access request for your organisation's admins. — *Source:* `src/pages/WorkerPortal.tsx` · `"request_type: "worker_access","`
- Approving the request links the record the admin chose and, if your login doesn't have it yet, gives it the employee role. — *Source:* `src/pages/Requests.tsx` · `"Approving a worker-access request has to actually GRANT access"`
- A request still waiting after the organisation's approval response time (48 hours unless changed) is reminded to company admins, or to managers when there is no company admin. — *Source:* `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"where ts.tenant_id = _tenant), 48);"` ; `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"array['company_admin'], r.requested_by"`
- An inactive employee record shows Account Inactive instead of the portal. — *Source:* `src/pages/WorkerPortal.tsx` · `"if (!currentEmployee.is_active) {"`
- A login with no worker record that coordinates participants is sent to Coordination instead. — *Source:* `src/pages/WorkerPortal.tsx` · `"if (!currentEmployee && (coordAccess?.active_assignments ?? 0) > 0) {"`

### Not available
> **Link This Account** on the **Employee Record Found** card isn't something a worker can use. A worker login can't read a record that isn't linked to it yet, so the card doesn't appear for workers. The automatic link when you sign in, or **Request Access**, is how your login gets linked (GAP-054).
>
> **Request Submitted** isn't remembered after you leave or refresh the page, and the portal doesn't tell you when your request is approved or declined. (NEW-worker-10)
>
> The automatic link may still be running when the portal first loads, so "No employee record matches your email address." can show until you refresh once. (NEW-worker-12)

### Related
- Guide `invite-team-member` (for your admin: what works today for giving someone a login)
- [Get a staff login for the web Worker Portal](#get-a-staff-login-for-the-web-worker-portal)
- [Sign in to the web Worker Portal](#sign-in-to-the-web-worker-portal)

### Help guide
```help-guide
id: worker-link-account
version: 1
keywords: [no employee record, link account, request access, worker record, not linked, account inactive, employee record found]
roles: []
personas: [worker]
modules: []
surface: desktop
route: /worker
lead: Workers don't get a Link This Account button. Your login links itself when you sign in.
```

## Reset a forgotten password

### What it's for
Set a new password for your staff login when you have forgotten it, or when you were given a login
without a password. You do this on the web: the worker app has no reset link.

### Who can do this
- Anyone with a staff login. You don't need to be signed in.

### Before you start
- You can open the email inbox of your staff login's email address.

### Where
| You are | How to get there |
|---|---|
| Signed out | On the sign-in page (`/login`), click **Forgot password?**. |

Page: `/forgot-password`, then `/reset-password` from the email link

### Steps
1. On the sign-in page, click **Forgot password?**. `→ /forgot-password`
2. Type your staff email address in **Email**.
3. Click **Send reset link**.
4. Open the email and follow its link to the **Set new password** page.
5. Type a new password in **New password** and again in **Confirm password**.
6. Click **Update password**.
7. Click **Sign in with new password**, then sign in. `→ /login`

### What you see after
- "We've sent password reset instructions to your email address." — shown under **Check your email** after you click **Send reset link**.
- "Your password has been reset successfully." — shown under **Password updated**. Use the new password from now on.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Please enter a valid email" | The **Email** box is empty or doesn't hold an email address. | Type your full email address. |
| "This password reset link is invalid or has expired. Please request a new one." | The link is old or was already used. | Click **Request new link** and start again. |
| "Password must be at least 8 characters" | The new password is too short. | Use at least 8 characters. |
| "Password must contain at least one uppercase letter" | The new password has no capital letter. | Add a capital letter. |
| "Password must contain at least one number" | The new password has no digit. | Add a number. |
| "Passwords do not match" | The two boxes hold different text. | Type the same password in both boxes. |

If no email arrives, check your junk folder, then ask your manager for help.

### Rules behind it
- The email link brings you back to this site's **Set new password** page. — *Source:* `src/lib/auth-config.ts` · `"${getAppUrl()}/reset-password"`
- A new password needs at least 8 characters, an uppercase letter and a number. — *Source:* `src/lib/password-schema.ts` · `".min(8, "Password must be at least 8 characters")"`
- The page accepts a new password only when you opened it from a reset link. — *Source:* `src/pages/ResetPassword.tsx` · `"if (type === "recovery") {"`

### Not available
> The worker app's sign-in on a phone has no link to reset a forgotten password or PIN. Reset a staff-login password here on the web. If you only use the app's PIN, ask your manager for a new invite link (GAP-044).

### Related
- Guide `change-password` (change a password you still know, in Settings)
- [Sign in to the web Worker Portal](#sign-in-to-the-web-worker-portal)
