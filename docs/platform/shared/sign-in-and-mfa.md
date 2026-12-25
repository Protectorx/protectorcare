---
title: Sign-in, passwords and two-factor authentication
personas: [staff_admin, staff_employee]
roles: [platform_admin, company_admin, manager, employee, viewer]
modules: []
routes: [/login, /forgot-password, /reset-password, /mfa, /settings?tab=security]
sources:
  - src/pages/Login.tsx
  - src/components/help/HelpAssistant.tsx
  - src/components/auth/SsoSignIn.tsx
  - src/pages/ForgotPassword.tsx
  - src/pages/ResetPassword.tsx
  - src/lib/password-schema.ts
  - src/pages/Mfa.tsx
  - src/components/security/MfaSettingsCard.tsx
  - src/lib/mfa.ts
  - src/pages/Settings.tsx
  - src/components/AccountMenu.tsx
  - src/components/ProtectedRoute.tsx
  - src/contexts/AuthContext.tsx
  - src/components/TrialGate.tsx
  - src/lib/trial.ts
  - src/lib/coordination.ts
  - src/lib/auth-config.ts
  - supabase/migrations/20261001040000_user_mfa_opt_in.sql
  - supabase/functions/sso-lookup/index.ts
  - supabase/config.toml
covers: [turn-on-mfa, turn-off-mfa, mfa-at-signin, change-password]
gaps: [GAP-001, GAP-005, GAP-067, NEW-shared-21, NEW-shared-22, NEW-shared-24]
status: current
last_verified: 5a172483
---

# Sign-in, passwords and two-factor authentication

How to get into ProtectorCare with a back-office login, and how to keep that login safe: signing in
with a password or your organisation's single sign-on, resetting a forgotten password, entering the
6-digit code when two-factor authentication (MFA) is on, turning MFA on or off, and changing your
password. MFA is each person's choice unless their organisation's MFA policy requires it. Codes come
only from an authenticator app: there are no codes by SMS or email and no printed backup codes. There
is no way for an administrator to set or reset your password for you in the app; use
**Forgot password?** on the sign-in page.

## Sign in to ProtectorCare

### What it's for
Open ProtectorCare with your email address and password. After you sign in, the app takes you to the
home page for your role.

### Who can do this
- Anyone with a ProtectorCare login. The sign-in page is open to everyone; what you see afterwards
  depends on your role.

### Before you start
- You need an existing login. **Sign up** on the sign-in page doesn't give you a login in your employer's organisation (see Not available below).

### Where
| You are | How to get there |
|---|---|
| Signed out | Go to the sign-in page. |
| Signed in and want to switch logins | Top-right avatar (**Account menu**) → **Sign out**. You land on the sign-in page. |

Page: `/login`

### Steps
1. Go to the sign-in page. `→ /login`
2. Type your email address in **Email**.
3. Type your password in **Password**.
4. Click **Sign in**.

### What you see after
- You go to your home page. Company admins, managers, platform admins and viewers open the dashboard. Employees open the Worker Portal, or Coordination if they coordinate support and aren't support workers.
- If a link sent you to sign in first (for example a team invitation), you go back to that page instead.
- If you were signed out while working (for example your session ended), the app sends you to the sign-in page and, after you sign in, back to the page you were on.
- If your organisation's MFA policy covers you, or you turned MFA on, you are asked for a code first. See [Enter or set up your code at sign-in](#enter-or-set-up-your-code-at-sign-in).
- If you are already signed in, opening the sign-in page takes you straight to your home page.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Please enter a valid email" | The **Email** box is empty or isn't an email address. | Type your full email address. |
| "Password is required" | The **Password** box is empty. | Type your password. |
| "We couldn't load your account" | You signed in, but your profile, organisation or roles couldn't be loaded. | Click **Try again**. If it keeps happening, click **Sign out** and try again later. |

If your email or password is wrong, the sign-in service's own message appears in red above the boxes.
Check both and try again, or use **Forgot password?**.

### Rules behind it
- Both boxes are checked in your browser before anything is sent: the email must look like an email address and the password can't be empty. — *Source:* `src/pages/Login.tsx` · `"password: z.string().min(1, "Password is required")"`
- Your home page depends on your role. An employee who has active coordination assignments and isn't a support worker goes to Coordination; other employees go to the Worker Portal; company admins, managers and platform admins go to the dashboard. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("employee")) return employeeHomeRoute(coordination);"` ; `src/lib/coordination.ts` · `"if (access && access.active_assignments > 0 && !access.is_support_worker) return "/coordination";"`
- A link that sends you back to a page after sign-in can only point to a page inside ProtectorCare. — *Source:* `src/pages/Login.tsx` · `"Validate the post-login redirect to prevent open redirects"`
- When a signed-in session ends on a back-office page, the app remembers that page and returns you to it after you sign in again. — *Source:* `src/contexts/AuthContext.tsx` · `"/login?reason=session_expired&next=${next}"`
- If your account can't be loaded, the app shows an error with **Try again** instead of guessing where to send you. — *Source:* `src/components/ProtectedRoute.tsx` · `"The account's profile / organisation / roles could not be loaded."`

### Not available
> **Sign up** always creates a new organisation. It doesn't add you to your employer's organisation, and there is no way in the app to add a new office login to an existing organisation. If you need a login, ask your organisation's administrator to contact ProtectorCare support. (GAP-001)

### Related
- [Reset a forgotten password](#reset-a-forgotten-password)
- [Sign in with single sign-on](#sign-in-with-single-sign-on)
- [Enter or set up your code at sign-in](#enter-or-set-up-your-code-at-sign-in)

## Sign in with single sign-on

### What it's for
Sign in through your organisation's own sign-in page instead of typing a ProtectorCare password. It
works only for email domains your organisation has set up for single sign-on.

### Who can do this
- People who already have a ProtectorCare login, whose organisation has set up single sign-on for their email domain. Single sign-on is meant to replace the password for existing logins, not to give you a new one.

### Before you start
- Your organisation's company admin has set up single sign-on for your email domain.
- You already have a ProtectorCare login with that email address.

### Where
| You are | How to get there |
|---|---|
| Signed out | Sign-in page → **Sign in with SSO** |

Page: `/login`

### Steps
1. Go to the sign-in page. `→ /login`
2. Click **Sign in with SSO**.
3. Type your work email address in **Work email**.
4. Click **Continue with SSO**.
5. Sign in on your organisation's sign-in page when it opens.

### What you see after
- You come back to the sign-in page and then go on to your home page, as you do after a password sign-in.
- If your organisation's MFA policy covers you, or you turned MFA on, you are asked for a code first.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter your work email address." | The **Work email** box is empty or the address has no domain. | Type your full work email address. |
| "Single sign-on isn't set up for that email domain. Sign in with your password instead." | No switched-on single sign-on set-up matches your email domain. | Sign in with your email and password, or ask your company admin whether single sign-on is set up. |
| "Single sign-on couldn't start. Ask your administrator to check the SSO setup, or sign in with your password." | The domain lookup failed, too many look-ups came from your network in the last five minutes, or your organisation's sign-in page couldn't be opened. | Sign in with your password, or wait five minutes and try again. If it keeps happening, ask your company admin to check the set-up. |

### Rules behind it
- Single sign-on is meant to replace the password for people who already have an account. — *Source:* `src/components/auth/SsoSignIn.tsx` · `"SSO replaces the password for people who already have an"`
- Only a single sign-on set-up that is switched on is found for your domain. — *Source:* `supabase/functions/sso-lookup/index.ts` · `".eq("enabled", true)"`
- Domain look-ups are limited to 20 every five minutes from one network address; over the limit, single sign-on can't start. — *Source:* `supabase/functions/sso-lookup/index.ts` · `"const MAX_LOOKUPS_PER_IP_PER_5MIN = 20;"` ; `src/components/auth/SsoSignIn.tsx` · `"if (lookupErr) throw new Error("lookup");"`

### Not available
> If your organisation uses SAML single sign-on, sign-in may not start, because nothing in ProtectorCare registers a SAML provider with the sign-in service. Turning on Enforce SSO doesn't block password sign-in either: the email and password boxes keep working for everyone. (GAP-005)

### Related
- [Sign in to ProtectorCare](#sign-in-to-protectorcare)

## Reset a forgotten password

### What it's for
Get an email link to choose a new password when you can't sign in. Use it when you have forgotten your
password, or when your login has no Settings page to change it from.

### Who can do this
- Anyone with a ProtectorCare login who can open the email inbox for that login. The pages are open to everyone.

### Before you start
- You can open the email inbox for your login.
- Choose a new password with at least 10 characters, including an upper-case letter, a lower-case letter and a number (see Not available below).

### Where
| You are | How to get there |
|---|---|
| Signed out | Sign-in page → **Forgot password?** |

Page: `/forgot-password`, then `/reset-password` from the link in the email.

### Steps
1. On the sign-in page, click **Forgot password?**. `→ /forgot-password`
2. Type your login email address in **Email**.
3. Click **Send reset link**.
4. Open the email and click the reset link in it.
5. On **Set new password**, type the new password in **New password**.
6. Type it again in **Confirm password**.
7. Click **Update password**.
8. Click **Sign in with new password**. `→ /login`

### What you see after
- "Check your email" with "We've sent password reset instructions to your email address." after you click **Send reset link**. Click **Back to login** to return to the sign-in page.
- "Password updated" with "Your password has been reset successfully." after you click **Update password**. Your new password works from now on.
- The reset link signs you in, so **Sign in with new password** can take you straight to your home page (or to the code page if MFA is due).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Please enter a valid email" | The **Email** box is empty or isn't an email address. | Type your full login email address. |
| "Invalid or expired link" | The page was opened without a valid reset link, or the link has expired or was already used. | Click **Request new link** and start again. |
| "Password must be at least 8 characters" | The new password is too short. | Choose a longer password (10 characters or more is safest). |
| "Password must contain at least one uppercase letter" | The new password has no capital letter. | Add at least one capital letter. |
| "Password must contain at least one number" | The new password has no digit. | Add at least one number. |
| "Passwords do not match" | **New password** and **Confirm password** hold different text. | Type the same password in both boxes. |

If no email arrives, check your junk or spam folder and that you typed the address you sign in with, then
ask again with **Send reset link**. If it still never arrives, ask your organisation's administrator to
contact ProtectorCare support. Any other message in red comes from the sign-in service and is shown as
it is.

### Rules behind it
- The reset email's link opens the **Set new password** page on ProtectorCare's own address. — *Source:* `src/lib/auth-config.ts` · `"Redirect URL for password reset emails"`
- The new password is checked in your browser: at least 8 characters, one upper-case letter and one number, and both boxes must match. — *Source:* `src/lib/password-schema.ts` · `".min(8, "Password must be at least 8 characters")"` ; `src/pages/ResetPassword.tsx` · `"message: "Passwords do not match""`
- The sign-in service checks the password again with its own rules, which can be stricter than the screen: the platform's auth settings ask for at least 10 characters with lower-case and upper-case letters and digits. — *Source:* `supabase/config.toml` · `"minimum_password_length = 10"` ; `supabase/config.toml` · `"lower_upper_letters_digits"`
- The form opens for a reset link, or for anyone already signed in on the same browser; otherwise you see the invalid-link message. — *Source:* `src/pages/ResetPassword.tsx` · `"if (type === "recovery") {"` ; `src/pages/ResetPassword.tsx` · `"supabase.auth.getSession().then(({ data: { session } }) => {"`

### Not available
> The hint under **New password** says "Must be at least 8 characters, include 1 uppercase letter and 1 number.", but the sign-in service's own rules can ask for more: at least 10 characters, with lower-case and upper-case letters and digits. A password that passes the screen's checks can still be refused, with the service's own message. Use at least 10 characters with an upper-case letter, a lower-case letter and a number. (NEW-shared-22)

### Related
- [Change your password](#change-your-password) (when you are signed in and know your password)
- [Sign in to ProtectorCare](#sign-in-to-protectorcare)

## Enter or set up your code at sign-in

### What it's for
Finish signing in with the 6-digit code from your authenticator app, or set one up when your
organisation requires MFA and you don't have one yet.

### Who can do this
- Anyone whose sign-in needs a code: people who turned MFA on in Settings, and people covered by their organisation's MFA policy. "Required for company admins" covers company admins; "Required for everyone in the organisation" covers company admins, managers, employees and viewers.
- No role is made to use MFA because of the role itself.

### Before you start
- Have your phone with your authenticator app ready.
- If you are asked to set up MFA, install an authenticator app first, such as Google Authenticator, Microsoft Authenticator, 1Password or Authy.

### Where
| You are | How to get there |
|---|---|
| Signing in, with a code due | The app opens this page by itself after you sign in. |

Page: `/mfa`

### Steps
1. Sign in with your email and password. `→ /login`
2. If the page says **Enter your authenticator code**, type the current 6-digit code from your app into **Authenticator code**.
3. If the page says **Set up two-factor authentication**, scan the QR code with your authenticator app, or type the key shown under **Can't scan? Enter this key manually:** into the app.
4. Then type the 6-digit code the app shows into **Authenticator code**.
5. Click **Verify & continue**.

### What you see after
- You go on to the page you were opening, or to the dashboard.
- You are asked for a code again at each new sign-in.
- **Sign out** leaves without a code and takes you back to the sign-in page.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That code didn't match. Check your authenticator app and try again." | The code was wrong or out of date, or it came from a different authenticator from the one this page checks. | Wait for a new code and type it straight away. Check that your phone sets its time automatically. If you have more than one authenticator, try the other one. |
| "Couldn't start MFA setup." | The set-up couldn't begin. | Reload the page. If it keeps happening, click **Sign out**, sign in again later, or ask your organisation's administrator to contact ProtectorCare support. |
| "Couldn't start verification." | Your code couldn't be checked. | Reload the page and enter a new code. |

The sign-in service's own message can also appear here in red. It is shown as it is.

### Rules behind it
- A code is due when your organisation's MFA policy covers you, or when you turned MFA on and have an authenticator. An authenticator that was set up but never turned on doesn't make the app ask for a code. — *Source:* `src/lib/mfa.ts` · `"if (orgRequiresMfa({ roles, tenantPolicy, optIn })) return true;"` ; `src/lib/mfa.ts` · `"return enabled && hasFactor;"`
- No role is forced to use MFA. — *Source:* `src/lib/mfa.ts` · `"export const MFA_REQUIRED_ROLES: readonly string[] = [];"`
- "Required for company admins" covers only company admins; "Required for everyone in the organisation" covers company admins, managers, employees and viewers. — *Source:* `src/lib/mfa.ts` · `"if (policy === "admins") return roles.includes("company_admin");"` ; `src/lib/mfa.ts` · `"return roles.some((r) => r === "company_admin" || r === "manager" || r === "employee" || r === "viewer");"`
- While a code is due, every signed-in page sends you to this page first. — *Source:* `src/components/ProtectedRoute.tsx` · `"if (mfaRequired && location.pathname !== "/mfa") {"`
- If nothing is due, opening this page takes you to the Security tab of Settings instead. — *Source:* `src/pages/Mfa.tsx` · `"return <Navigate to="/settings?tab=security" replace />;"`
- This page checks your code against one authenticator only: the first confirmed one the sign-in service lists for your account. — *Source:* `src/pages/Mfa.tsx` · `"const verified = totp.find((x) => x.status === "verified");"`
- If the app can't read your sign-in level, it lets you in rather than locking everyone out. Sensitive actions such as payment releases still check for a code-verified session on the server. — *Source:* `src/lib/mfa.ts` · `"Fail-open when the AAL is unknown (null)"` ; `src/lib/mfa.ts` · `"payment releases, the dual-factor safeguard"`

### Related
- [Turn on two-factor authentication](#turn-on-two-factor-authentication)
- [Get back in after losing every authenticator](#get-back-in-after-losing-every-authenticator)
- Guide `require-mfa-organisation` (company admins: the organisation MFA policy)

## Turn on two-factor authentication

### What it's for
Protect your login with a 6-digit code from an authenticator app, asked for after your password each
time you sign in. It's optional unless your organisation's policy requires it.

### Who can do this
- Anyone with a back-office login. The Security tab is shown to every role.

### Before you start
- Install an authenticator app on your phone, such as Google Authenticator, Microsoft Authenticator, 1Password or Authy.
- If the card already lists an authenticator but says MFA is off, follow [Switch on an authenticator that is already set up](#switch-on-an-authenticator-that-is-already-set-up) instead.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** → **Security** tab |

Page: `/settings?tab=security` · Tab: **Security** (`?tab=security`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Security** tab. `→ /settings?tab=security`
3. In the **Two-factor authentication (MFA)** card, click **Turn on two-factor authentication**.
4. Scan the QR code with your authenticator app. If you can't scan it, type the key under **Can't scan? Enter this setup key instead:** into the app.
5. Type the 6-digit code the app shows into the box under **2. Enter the 6-digit code the app shows**.
6. Click **Verify and turn on**.

### What you see after
- "Two-factor authentication is on. You'll be asked for a code when you sign in." — the card shows **On** and lists your authenticator with the date it was added.
- From your next sign-in, you type a code from the app after your password.
- To stop part-way, click **Cancel**. The unfinished set-up is removed.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That code didn't match. Check the time on your phone and enter the newest 6-digit code." | The code was wrong or out of date. | Make sure your phone sets its time automatically, then type the newest code. |
| "Couldn't start two-factor set-up." | The QR code couldn't be made. | Reload the page and click **Turn on two-factor authentication** again. |
| "The authenticator was added, but MFA could not be switched on: {reason}" | The code worked and the authenticator is saved, but turning MFA on was refused. | Follow [Switch on an authenticator that is already set up](#switch-on-an-authenticator-that-is-already-set-up). |
| "Couldn't cancel the set-up: {reason}" | The unfinished set-up couldn't be removed. | Click **Cancel** again, or reload the page. |
| "Activate your subscription" (instead of Settings) | Your organisation's trial or subscription has ended, so Settings is locked. | Ask your company admin to activate the subscription, then try again. |

The sign-in service's own message can also appear here in red. It is shown as it is.

### Rules behind it
- Having an authenticator is not the same as MFA being on. Your choice is recorded separately, and only a recorded "on" (or your organisation's policy) makes the app ask for a code. — *Source:* `supabase/migrations/20261001040000_user_mfa_opt_in.sql` · `"No row = MFA off, even if an authenticator is enrolled."`
- Turning MFA on or off is accepted only from a session that has just been verified with a code. — *Source:* `supabase/migrations/20261001040000_user_mfa_opt_in.sql` · `"if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;"`
- Turning MFA on or off is written to your organisation's audit log. — *Source:* `supabase/migrations/20261001040000_user_mfa_opt_in.sql` · `"case when _enabled then 'user_mfa_enabled' else 'user_mfa_disabled' end"`
- Codes come only from an authenticator app. There are no SMS or email codes and no printed backup codes. — *Source:* `src/components/security/MfaSettingsCard.tsx` · `"Authenticator codes are not sent by SMS or email and there are no printed backup codes."`

### Related
- Guide `turn-on-mfa` (the in-app guide for this task)
- [Add a backup authenticator](#add-a-backup-authenticator)
- [Turn off two-factor authentication](#turn-off-two-factor-authentication)

## Switch on an authenticator that is already set up

### What it's for
Start using an authenticator that is already on your account but was never turned on. Until you do,
you are not asked for a code when you sign in.

### Who can do this
- Anyone with a back-office login whose MFA card lists an authenticator and says MFA is off.

### Before you start
- The **Two-factor authentication (MFA)** card says **An authenticator is set up on your account, but MFA is off**.
- You have the authenticator app that holds it.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** → **Security** tab |

Page: `/settings?tab=security` · Tab: **Security** (`?tab=security`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Security** tab. `→ /settings?tab=security`
3. In the **Two-factor authentication (MFA)** card, click **Turn on two-factor authentication**.
4. In **Turn on two-factor authentication?**, type the current 6-digit code from your app into **Current authenticator code**.
5. Click **Turn on MFA**.

### What you see after
- "Two-factor authentication is on. You'll be asked for a code when you sign in." — the card shows **On**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That code didn't match any of your authenticators. Enter the newest 6-digit code from your app." | The code didn't match any authenticator on your account. | Type the newest code. If the app no longer has the authenticator, remove it with **Remove authenticator** and set up a new one. |
| "Couldn't turn two-factor authentication on: {reason}" | The code was accepted, but turning MFA on was refused. | Read the reason after the colon. Reload the page and try again. |
| "No confirmed authenticator was found on your account. Set one up first." | (Shown as the reason above.) Your account has no confirmed authenticator. | Follow [Turn on two-factor authentication](#turn-on-two-factor-authentication) to set one up. |

### Rules behind it
- Your code is tried against each authenticator on your account until one accepts it. — *Source:* `src/components/security/MfaSettingsCard.tsx` · `"so try each until one accepts it."`
- The server refuses to turn MFA on when you have no confirmed authenticator. — *Source:* `supabase/migrations/20261001040000_user_mfa_opt_in.sql` · `"raise exception 'no_verified_factor' using errcode = '22023';"`

### Related
- [Turn on two-factor authentication](#turn-on-two-factor-authentication)
- Guide `turn-on-mfa`

## Add a backup authenticator

### What it's for
Add the same login to a second authenticator app, for example on a second phone. Each device gets its
own codes.

### Who can do this
- Anyone whose MFA is on, or required by their organisation, and who already has an authenticator. The **Add a backup authenticator** button shows only then.

### Before you start
- The **Two-factor authentication (MFA)** card shows **On** or **Required by your organisation**.
- Have the second device with an authenticator app ready.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** → **Security** tab |

Page: `/settings?tab=security` · Tab: **Security** (`?tab=security`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Security** tab. `→ /settings?tab=security`
3. In the **Two-factor authentication (MFA)** card, click **Add a backup authenticator**.
4. Scan the QR code with the authenticator app on the second device, or type the key under **Can't scan? Enter this setup key instead:** into it.
5. Type the 6-digit code the second device shows into the box under **2. Enter the 6-digit code the app shows**.
6. Click **Verify and add**.

### What you see after
- "Backup authenticator added." — both authenticators are listed in the card.
- If your organisation requires MFA but you never turned it on yourself, the button says **Verify and turn on** instead, and you see "Two-factor authentication is on. You'll be asked for a code when you sign in." Your own choice is then recorded as on as well.
- The backup's codes are accepted in **Turn off two-factor authentication?**, which tries each of your authenticators.
- Keep the setup key of the authenticator you sign in with as well, for example in a password manager (see Not available below).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That code didn't match. Check the time on your phone and enter the newest 6-digit code." | The code from the second device was wrong or out of date. | Make sure the second device sets its time automatically, then type its newest code. |
| "Couldn't start two-factor set-up." | The QR code couldn't be made. | Reload the page and click **Add a backup authenticator** again. |

### Rules behind it
- Adding a backup doesn't change whether MFA is on. — *Source:* `src/components/security/MfaSettingsCard.tsx` · `"A backup device doesn't change it."`
- The button shows only when MFA is on or required and you have an authenticator. — *Source:* `src/components/security/MfaSettingsCard.tsx` · `"{(isOn || mustKeep) && hasFactor && <Button"`
- The sign-in code page checks one authenticator, while the Settings dialogs try each of them. — *Source:* `src/pages/Mfa.tsx` · `"const verified = totp.find((x) => x.status === "verified");"` ; `src/components/security/MfaSettingsCard.tsx` · `"so try each until one accepts it."`

### Not available
> Only one of your authenticators works at sign-in. The code page checks your code against just one of them, so a code from the other device is refused with "That code didn't match. Check your authenticator app and try again." Don't rely on a backup device to sign in if you lose your phone: keep the setup key of the authenticator you sign in with, so you can add it to a new phone. (NEW-shared-21)

### Related
- [Get back in after losing every authenticator](#get-back-in-after-losing-every-authenticator)
- [Turn on two-factor authentication](#turn-on-two-factor-authentication)

## Turn off two-factor authentication

### What it's for
Stop being asked for an authenticator code when you sign in. Every authenticator on your account is
removed.

### Who can do this
- Anyone with a back-office login whose organisation's MFA policy doesn't cover them. When the policy covers you, the card shows **Required by your organisation** and has no **Turn off** button.

### Before you start
- Have one of your authenticator apps ready: you need its current code to prove it's you.

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** → **Security** tab |

Page: `/settings?tab=security` · Tab: **Security** (`?tab=security`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Security** tab. `→ /settings?tab=security`
3. In the **Two-factor authentication (MFA)** card, click **Turn off**.
4. In **Turn off two-factor authentication?**, type the current 6-digit code from one of your authenticators into **Current authenticator code**.
5. Click **Turn off MFA**.

### What you see after
- "Two-factor authentication is off." — every authenticator is removed and the card shows **Off**. You sign in with just your password.
- If MFA was already off and you are removing an old authenticator, the buttons say **Remove authenticator** (in **Remove your authenticator?**) and you see "Authenticator removed."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That code didn't match any of your authenticators. Enter the newest 6-digit code from your app." | The code didn't match any authenticator on your account. | Type the newest code from one of your apps. |
| "To turn MFA off, sign out and sign back in with your authenticator code first, then try again." | The sign-in service only lets a code-verified session remove an authenticator. | Sign out, sign in again with your code, then try again. |
| "Couldn't turn two-factor authentication off: {reason}. Some authenticators may already have been removed — check the list above." | Something failed part-way. The reason can be "Your organisation requires two-factor authentication for your account, so it can't be turned off." | Check the list of authenticators in the card. If the reason is your organisation's policy, MFA stays on; ask your company admin about the policy. |
| "Activate your subscription" (instead of Settings) | Your organisation's trial or subscription has ended, so Settings is locked. | Ask your company admin to activate the subscription, then try again. |

### Rules behind it
- Turning MFA off always needs a current code, even if you signed in with one, so a signed-in browser left open isn't enough. — *Source:* `src/components/security/MfaSettingsCard.tsx` · `"turning off means an unattended, signed-in browser is not enough to strip the second factor"`
- The server refuses to turn MFA off while your organisation's policy covers you. — *Source:* `supabase/migrations/20261001040000_user_mfa_opt_in.sql` · `"raise exception 'mfa_required_by_organisation' using errcode = '42501';"`
- Your choice is recorded before anything is removed; if it is refused, no authenticator is removed. — *Source:* `src/components/security/MfaSettingsCard.tsx` · `"Record the choice first (needs this AAL2 session); if it is refused nothing is removed."`

### Related
- Guide `turn-off-mfa` (the in-app guide for this task)
- [Turn on two-factor authentication](#turn-on-two-factor-authentication)

## Change your password

### What it's for
Set a new password for the login you are using now. Use it when you know you are signed in and want to
replace your password.

### Who can do this
- Anyone with a back-office login. The Security tab is shown to every role.

### Before you start
- Choose a new password with at least 10 characters, including an upper-case letter, a lower-case letter and a number (see Not available below).

### Where
| You are | How to get there |
|---|---|
| Any back-office role | Top-right avatar (**Account menu**) → **Profile & settings** → **Security** tab |

Page: `/settings?tab=security` · Tab: **Security** (`?tab=security`)

### Steps
1. Click your avatar in the top-right corner (the **Account menu**) and choose **Profile & settings**.
2. Open the **Security** tab. `→ /settings?tab=security`
3. In **Change Password**, type the new password in **New Password**.
4. Type it again in **Confirm New Password**.
5. Click **Update Password**.

### What you see after
- "Password updated" — the new password is saved and both boxes are cleared.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Passwords don't match" | The two boxes hold different text. | Type the same new password in both boxes. |
| "Password must be at least 8 characters" | The new password is shorter than 8 characters. | Choose a longer password. |
| "Password must contain at least one uppercase letter and one number" | The new password has no capital letter, or no digit. | Add at least one capital letter and one number. |
| "Activate your subscription" (instead of Settings) | Your organisation's trial or subscription has ended, so Settings is locked. | Use **Forgot password?** on the sign-in page to set a new password, or ask your company admin to activate the subscription. |

Any other message comes from the sign-in service, for example when it wants a longer or stronger
password. It is shown as it is.

### Rules behind it
- These checks run in your browser before anything is sent: the two boxes must match, and the password needs at least 8 characters, an upper-case letter and a number. — *Source:* `src/pages/Settings.tsx` · `"if (newPassword.length < 8)"`
- **Update Password** stays greyed out until the **New Password** box has something in it. — *Source:* `src/pages/Settings.tsx` · `"disabled={changingPw || !newPassword}"`
- The sign-in service checks the password again with its own rules: the platform's auth settings ask for at least 10 characters with lower-case and upper-case letters and digits. — *Source:* `supabase/config.toml` · `"minimum_password_length = 10"`
- When your organisation's trial or subscription has ended, Settings (and so the Security tab) is locked; only the Subscription page stays open. The sign-in, forgot-password and code pages aren't affected. — *Source:* `src/components/TrialGate.tsx` · `"if (status.state === "expired" && !isTrialPathAllowed(location.pathname)) {"` ; `src/lib/trial.ts` · `"export const TRIAL_EXPIRED_ALLOWED_PATHS = ["/settings/subscription", "/mfa"];"`

### Not available
> If your login has no organisation workspace (some provider-portal and firm logins), the Settings page doesn't open for you, so you can't change your password there. Use **Forgot password?** on the sign-in page instead. (GAP-067)

> The screen checks for at least 8 characters with an upper-case letter and a number, but the sign-in service's own rules can ask for more: at least 10 characters, with lower-case and upper-case letters and digits. A password that passes the screen's checks can still be refused, with the service's own message. (NEW-shared-22)

### Related
- Guide `change-password` (the in-app guide for this task)
- [Reset a forgotten password](#reset-a-forgotten-password)

## Get back in after losing every authenticator

### What it's for
Get your login working again when MFA is on and you no longer have any device with your authenticator.
ProtectorCare support removes the authenticator after checking who you are.

### Who can do this
- Anyone with a back-office login. Your organisation's administrator asks ProtectorCare support, and support removes the authenticator. There is no button for this in the app.

### Before you start
- If you kept the setup key of the authenticator you sign in with (for example in a password manager), you may not need support: add the key to an authenticator app on a new phone and use its codes.
- If you are your organisation's administrator, contact ProtectorCare support yourself.

### Where
| You are | How to get there |
|---|---|
| Locked out at the code page | Click **Sign out**, then contact your organisation's administrator. |
| Signed in and planning ahead | Top-right avatar (**Account menu**) → **Profile & settings** → **Security** tab → **If you lose your phone** |

Page: `/login` (after support has removed the authenticator)

### Steps
1. Ask your organisation's administrator to contact ProtectorCare support for you.
2. Answer support's identity checks.
3. When support tells you the authenticator is removed, sign in with your email and password. `→ /login`
4. If you see **Set up two-factor authentication**, set up a new authenticator there, as in [Enter or set up your code at sign-in](#enter-or-set-up-your-code-at-sign-in).

### What you see after
- With no authenticator on your account, you are not asked for a code, unless your organisation's MFA policy covers you.
- If the policy covers you, sign-in takes you straight to **Set up two-factor authentication**.
- To use MFA again by choice, turn it on in Settings as in [Turn on two-factor authentication](#turn-on-two-factor-authentication).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That code didn't match. Check your authenticator app and try again." | The code page checks one authenticator only, and the code came from a different one (for example a backup device) or is out of date. | Try a code from your other authenticator. If none works, ask your organisation's administrator to contact ProtectorCare support. |

### Rules behind it
- Support removes a lost authenticator only after checking your identity. — *Source:* `src/components/security/MfaSettingsCard.tsx` · `"the authenticator has to be removed by support after your identity is checked"`
- With no authenticator, your own MFA choice doesn't ask for a code; your organisation's policy still does, and then you set up a new one. — *Source:* `src/lib/mfa.ts` · `"return enabled && hasFactor;"` ; `src/lib/mfa.ts` · `"if (orgRequiresMfa({ roles, tenantPolicy, optIn })) return true;"`

### Not available
> A backup authenticator may not get you in: the code page at sign-in checks your code against only one of your authenticators. If its codes are refused, you need ProtectorCare support as above. (NEW-shared-21)
>
> The help assistant isn't available on the code page, so **Talk to a person** can't be used from there, and ProtectorCare hasn't yet named a support channel for an administrator who is locked out. Until it does, the app gives a locked-out administrator no way to reach support (NEW-shared-24).

### Related
- [Add a backup authenticator](#add-a-backup-authenticator)
- [Enter or set up your code at sign-in](#enter-or-set-up-your-code-at-sign-in)
