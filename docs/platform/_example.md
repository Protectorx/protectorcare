---
title: "Worked example: two Settings tasks"
personas: [staff_admin, staff_employee]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: []
routes: [/settings?tab=security, /settings?tab=customize]
sources:
  - src/components/AccountMenu.tsx
  - src/pages/Settings.tsx
  - src/lib/password-schema.ts
  - src/pages/Login.tsx
  - src/components/ProtectedRoute.tsx
  - supabase/migrations/20260929020100_approval_requests_sla.sql
covers: []
gaps: [GAP-067]
status: current
last_verified: 681b95a
---

# Worked example: two Settings tasks

This page shows the documentation format on two real tasks from the Settings page: changing your own
password, and setting how long approval requests wait before they escalate. Copy its shape when you
write a page. It is checked like every other page, but it sits outside the persona folders, so it
covers no workflow and no in-app guide is generated from it.

## Change your password

### What it's for
Set a new password for the login you are using now. Use it when you know your current password and
want to replace it.

### Who can do this
- Anyone with a back-office login. The Security tab is shown to every role.

### Before you start
- Choose a new password with at least 10 characters, including a lower-case letter, an upper-case letter and a number.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** → **Security** tab |

Page: `/settings?tab=security` · Tab: **Security** (`?tab=security`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Security** tab. `→ /settings?tab=security`
3. In **Change Password**, type the new password in **New Password**, then type it again in **Confirm New Password**.
4. Click **Update Password**.

### What you see after
- "Password updated" — the new password is saved and both boxes are cleared.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Passwords don't match" | The two boxes hold different text. | Type the same new password in both boxes. |
| "Password must be at least 10 characters" | The new password is shorter than 10 characters. | Choose a longer password. |
| "Password must contain at least one lower-case letter" | The new password has no small letter. | Add at least one small letter. |
| "Password must contain at least one upper-case letter" | The new password has no capital letter. | Add at least one capital letter. |
| "Password must contain at least one number" | The new password has no digit. | Add at least one number. |

### Rules behind it
- These checks run in your browser before anything is sent: the two boxes must match, and the password needs at least 10 characters, a lower-case letter, an upper-case letter and a number, the same rule the server applies. — *Source:* `src/lib/password-schema.ts` · `"export const PASSWORD_MIN_CHARS = 10;"` ; `src/pages/Settings.tsx` · `"const problem = passwordProblem(newPassword);"`
- **Update Password** stays greyed out until the **New Password** box has something in it. — *Source:* `src/pages/Settings.tsx` · `"disabled={changingPw || !newPassword}"`
- Provider-portal and firm logins that have no organisation workspace are sent back to their portal before this page opens. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (roles.includes("provider") && !tenant) {"` ; `src/components/ProtectedRoute.tsx` · `"if (roles.includes("partner") && !tenant) {"`

### Not available
> If your login has no organisation workspace (some provider-portal and firm logins), this page doesn't open for you, so you can't change your password here. Use **Forgot password?** on the sign-in page instead. (GAP-067)

### Related
- Guide `change-password` (the hand-written in-app guide for the same task)
- [Set how long approvals wait before they escalate](#set-how-long-approvals-wait-before-they-escalate)

### Help guide
```help-guide
id: example-change-password
version: 1
keywords: [password, change password, new password]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: []
surface: desktop
route: /settings?tab=security
```

## Set how long approvals wait before they escalate

### What it's for
Choose how many hours a request on the Approvals and Requests pages can wait before it is overdue.
Overdue requests are escalated, and the people who can approve them are reminded.

### Who can do this
- Company admins and platform admins. The Customize tab is shown only to them.

### Before you start
- Your workspace settings must load. If they can't be loaded, the hours box is greyed out and changes are blocked until they load.

### Where
| You are | How to get there |
|---|---|
| Company admin | Top-right avatar (**Account menu**) → **Profile & settings** → **Customize** tab |

Page: `/settings?tab=customize` · Tab: **Customize** (`?tab=customize`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Customize** tab. `→ /settings?tab=customize`
3. In **Approval response time**, type the number of hours in the box before **hours (default 48)**.
4. Click anywhere outside the box to save it.

### What you see after
- "Approvals escalate after {hours} h" — requests raised from now on are due that many hours after they are raised. Requests already waiting keep their due time.
- If the number is the one already saved, nothing is saved again and no message appears.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter between 1 and 9,999 hours." | The box is empty, or the number is below 1 or above 9,999. | Type a whole number from 1 to 9,999, then click outside the box. |

### Rules behind it
- A request's due time is set once, when the request is raised, from the response time in force at that moment. — *Source:* `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"if new.due_at is null then"`
- If no response time has been saved, requests are due 48 hours after they are raised. — *Source:* `supabase/migrations/20260929020100_approval_requests_sla.sql` · `"where ts.tenant_id = _tenant), 48);"`
- A number with a decimal part is rounded down to whole hours before it is saved. — *Source:* `src/pages/Settings.tsx` · `"Math.floor(Number(e.target.value))"`

### Related
- [Change your password](#change-your-password)

### Help guide
```help-guide
id: example-approval-response-time
version: 1
keywords: [approval, approvals, sla, escalate, overdue, response time]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /settings?tab=customize
```
