---
title: Getting started with the worker app
personas: [worker]
roles: []
modules: []
routes: [/m/setup/:token, /m/setup/:token/onboard, /m/setup/:token/pin, /m/bio, /m/login, /m/pin, /m/profile, /m/today, /worker, /login]
sources:
  - src/components/mobile/MobileLayout.tsx
  - src/pages/mobile/Profile.tsx
  - src/pages/mobile/Login.tsx
  - src/pages/mobile/SetupWelcome.tsx
  - src/pages/mobile/Onboarding.tsx
  - src/pages/mobile/SetupPin.tsx
  - src/pages/mobile/Biometric.tsx
  - src/components/mobile/LockScreen.tsx
  - src/components/mobile/PWAInstallPrompt.tsx
  - src/lib/worker-auth.ts
  - src/lib/biometric-unlock.ts
  - src/lib/worker-mobile.ts
  - src/lib/worker-queue.ts
  - src/contexts/WorkerSessionContext.tsx
  - src/pages/WorkerPortal.tsx
  - src/pages/Login.tsx
  - supabase/functions/worker-mobile-setup/index.ts
  - supabase/functions/worker-mobile-pin-verify/index.ts
  - supabase/functions/worker-mobile-issue-invite/index.ts
  - supabase/functions/_shared/transactional-email-templates/worker-mobile-invite.tsx
  - supabase/migrations/20260503130058_b9dada69-9369-4721-ae44-95a359aea863.sql
  - supabase/migrations/20260503133340_fca8f372-0b80-4686-b958-b45a1804d91b.sql
  - supabase/migrations/20260927180000_worker_mobile_design_a2.sql
  - supabase/migrations/20260930030000_worker_onboarding_readiness.sql
  - supabase/migrations/20261002020400_portal_access_suspend_remove.sql
covers: [W01, W02, W03, W04, W36]
gaps: [GAP-044, GAP-045, NEW-worker-1, NEW-worker-2, NEW-worker-3, NEW-worker-4, NEW-worker-5, NEW-worker-6, NEW-worker-7, NEW-worker-8, NEW-worker-70]
status: current
last_verified: 444becf
---

# Getting started with the worker app

The worker app is the phone app support workers use for their shifts, roster, timesheets, pay slips and
profile. This page takes a new worker from the invite their manager sends to the first time they see
**Today**: accepting the invitation, the three onboarding steps, creating a PIN and turning on fingerprint
unlock. It then covers signing in, unlocking the app when it locks, changing your PIN, signing out, and
what to do if you forget your PIN. Setting up and signing in have no in-app guide, because the worker
app's **Help & how-to** is only there once you are signed in.

> Not available: The worker app works on phones only. On an iPad, a tablet or a computer, every worker app page except the invite set-up screens sends you to the office sign-in page instead. If you have a staff login, use the web Worker Portal on those devices. (GAP-045)

## Accept your invitation to the worker app

### What it's for
Open the set-up link your manager sends you and accept the invitation, so you can set up the worker app
on your phone.

### Who can do this
- A support worker whose manager has invited them to the worker app. Only managers and admins of your
  provider can send the invite, and it goes to the email address on your worker record.
- Workers of a PRTCAS subcontractor don't get this invite: see
  [Workers of a subcontractor space](subcontractor-space-workers.md) (NEW-worker-70).

### Before you start
- Have your phone with you, and open the link on it.
- The link works for 7 days, and only once.
- If your provider's email sending isn't set up yet, there is no invite email: your manager copies the set-up link and sends it to you themselves.

### Where
| You are | How to get there |
|---|---|
| Support worker | Invite email "Set up your ProtectorCare mobile access" → **Set up mobile access**, or the set-up link your manager sent you |

Page: `/m/setup/:token`

### Steps
1. On your phone, open the invite email and tap **Set up mobile access**, or open the set-up link your manager sent you.
2. On **You're invited**, check the provider's name and who invited you.
3. Tap **Accept invitation**.

### What you see after
- **Worker onboarding** opens at step 1 of 3, **Verify your mobile**.
- Nothing is saved yet. Your answers stay in this browser tab until you create your PIN at the end.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Invite unavailable" | The link has expired (after 7 days), has already been used, or is not a current invite. | Ask your manager for a new invite link. If you've already set up the app, tap **Already set up? Sign in**. |

### Rules behind it
- An invite link expires 7 days after it is sent. — *Source:* `supabase/migrations/20260503130058_b9dada69-9369-4721-ae44-95a359aea863.sql` · `"DEFAULT (now() + interval '7 days')"`
- A link that has been used, or has expired, opens nothing. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"where invite_token = _token and used_at is null and expires_at > now()"`
- The screens show your provider's name and logo only once the provider is verified on ProtectorCare. Until then they say ProtectorCare. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"'provider_name', case when v_verified then v_name else 'ProtectorCare' end"`
- Only a manager or admin of your provider can send the invite, and your worker record needs an email address. — *Source:* `supabase/functions/worker-mobile-issue-invite/index.ts` · `"Manager or admin role required"` ; `supabase/functions/worker-mobile-issue-invite/index.ts` · `"Employee has no email on file"`
- The invite email goes out only when email sending is set up. Otherwise your manager copies the set-up link and sends it to you. — *Source:* `supabase/functions/worker-mobile-issue-invite/index.ts` · `"Outbound email only leaves the queue once SES credentials exist"`

### Not available
> The set-up screens open on a computer too, but after you create your PIN the app needs a phone: on a computer or tablet it sends you to the office sign-in page. If that happens, open the worker app on your phone and sign in with your email and the PIN you just made. (GAP-045)

### Related
- [Verify your mobile](#verify-your-mobile)
- [If you forget your PIN](#if-you-forget-your-pin)

## Verify your mobile

### What it's for
Confirm the mobile number your provider has for you, with a code sent by text message. This is step 1 of
3 of worker onboarding.

### Who can do this
- A worker who has tapped **Accept invitation** on a current invite link.

### Before you start
- Have the phone that receives texts for your mobile number.

### Where
| You are | How to get there |
|---|---|
| Support worker | **Accept invitation** → **Worker onboarding**, step 1 of 3 |

Page: `/m/setup/:token/onboard`

### Steps
1. Wait for the text message with your code. The screen shows the number it was sent to.
2. Type the code in **6-digit code**.
3. Tap **Verify code**.
4. If no text arrives, tap **Send a new code**.
5. If the screen asks for your mobile instead of a code, type your number in **Mobile** (you can leave it empty), then tap **Continue**.

### What you see after
- Step 2 of 3, **Confirm your details**, opens.
- "New code sent" — after you tap **Send a new code**. A new code replaces the old one, but at most one code a minute is texted.
- If your mobile was already verified from this invite, the screen says so and you just tap **Continue**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That code isn't right — check the text and try again." | The code doesn't match the one sent. | Check the text message and type the code again. |
| "That code has expired — send a new one." | Codes work for 10 minutes. | Tap **Send a new code**. |
| "Too many wrong codes — send a new one." | 5 wrong codes were typed for this code. | Wait a minute, then tap **Send a new code**. |
| "Couldn't check the code." | The code couldn't be checked: the phone has no connection, or the invite has just expired. | Check your signal and try again. If it keeps happening, ask your manager for a new invite link. |

### Rules behind it
- A code works for 10 minutes. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"verify_code_expires_at = now() + interval '10 minutes'"`
- After 5 wrong tries the code stops working, and you need a new one. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"if i.verify_code_attempts >= 5 then raise exception 'too_many_attempts'; end if;"`
- At most one code a minute is texted. If you tap **Send a new code** sooner, no new text is sent even though the screen says "New code sent", and the code you already have still works. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"One code a minute at most."` ; `supabase/functions/worker-mobile-setup/index.ts` · `"reason: 'recently_sent'"`
- When a code can't be texted (texting isn't set up, there is no mobile on file, or the text fails), you skip the code: the invite link you opened confirms it's you. — *Source:* `src/pages/mobile/Onboarding.tsx` · `"the invite link you opened has confirmed it's you."` ; `src/pages/mobile/Onboarding.tsx` · `"if (d.mobileOk || smsDown) { setStep(2); return; }"`
- A number typed in **Mobile** is checked at the next step, and must be an Australian mobile. — *Source:* `src/lib/worker-auth.ts` · `"Enter an Australian mobile, like 0412 336 902."`

### Not available
> **Send a new code** says "New code sent" even when no text is sent, which happens within a minute of the last code. Wait a minute before you tap it again, and use the code you already have. (NEW-worker-6)

### Related
- [Accept your invitation to the worker app](#accept-your-invitation-to-the-worker-app)
- [Confirm your details](#confirm-your-details)

## Confirm your details

### What it's for
Check your name, date of birth and email before they are saved to your worker record. This is step 2 of
3 of worker onboarding.

### Who can do this
- A worker in the middle of worker onboarding, after **Verify your mobile**.

### Before you start
- The boxes are filled in from your invite. Have your date of birth ready if it's missing.

### Where
| You are | How to get there |
|---|---|
| Support worker | **Worker onboarding**, step 2 of 3 (**Confirm your details**) |

Page: `/m/setup/:token/onboard`

### Steps
1. Check **Full name** and fix it if it's wrong.
2. Type your **Date of birth** if it's empty, in the form the box shows (14 Mar 1994).
3. Check **Email** and fix it if it's wrong.
4. Tap **Looks right**.

### What you see after
- Step 3 of 3, **Payroll & compliance**, opens.
- Your details are saved to your worker record when you create your PIN.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter your full name." | **Full name** has fewer than 2 characters. | Type your full name. |
| "Enter your date of birth, like 14 Mar 1994." | **Date of birth** is empty or isn't a date. | Type the date like 14 Mar 1994, 14/03/1994 or 1994-03-14. |
| "Enter a valid email." | **Email** isn't an email address. | Fix the email address. |
| "Enter an Australian mobile, like 0412 336 902." | The number you typed in **Mobile** at step 1 isn't an Australian mobile. | Use your phone's back button to return to the invitation, tap **Accept invitation** again and fix the number in **Mobile**. Your other answers are kept. |

### Rules behind it
- You can type the date of birth as 14 Mar 1994, 14/03/1994 or 1994-03-14. — *Source:* `src/lib/worker-auth.ts` · `"d/M/yyyy"`
- Your answers are kept in this browser tab until the PIN is set. If you close the tab before then, you start the steps again. — *Source:* `src/lib/worker-auth.ts` · `"the onboarding draft: held on this phone until the PIN creates the session, then saved"` ; `src/lib/worker-auth.ts` · `"sessionStorage.getItem(draftKey(token))"`
- When they are saved, a date of birth less than 15 years ago is refused. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"_date_of_birth > current_date - interval '15 years'"`
- An email that belongs to another worker in your organisation is refused. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"raise exception 'email_in_use'"`
- Onboarding can save these details only within a day of finishing set-up from an invite. Later changes are made from **Profile**. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"used_at > now() - interval '1 day'"`

### Not available
> A number typed in **Mobile** at step 1 is checked only on this screen, which has no **Mobile** box and no back button. (NEW-worker-7)

### Related
- [Verify your mobile](#verify-your-mobile)
- [Add your bank and super fund](#add-your-bank-and-super-fund)

## Add your bank and super fund

### What it's for
Tell your provider where your pay goes and which super fund you use. This is step 3 of 3 of worker
onboarding (**Payroll & compliance**), and every box on it is optional.

### Who can do this
- A worker in the middle of worker onboarding, after **Confirm your details**.

### Before you start
- Have your bank's BSB and your account number, and your super fund's name, if you want to add them now.

### Where
| You are | How to get there |
|---|---|
| Support worker | **Worker onboarding**, step 3 of 3 (**Payroll & compliance**) |

Page: `/m/setup/:token/onboard`

### Steps
1. Type your **BSB**.
2. Type your **Account no.**.
3. Type your **Super fund**.
4. Tap **Finish onboarding**.

### What you see after
- **Create a 4-digit PIN** opens.
- Bank and super details are sent to your manager when you create your PIN.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "BSB is 6 digits, like 062-000." | You typed a bank detail, and **BSB** isn't 6 digits. | Type the 6-digit BSB, with or without the dash. |
| "Account number is 5–10 digits." | You typed a bank detail, and **Account no.** isn't 5 to 10 digits. | Fix the account number. |

### Rules behind it
- Bank details are sent only when both **BSB** and **Account no.** are filled in. — *Source:* `src/pages/mobile/SetupPin.tsx` · `"if (d.bsb.trim() && d.acct.trim())"`
- The account name sent with them is the full name from step 2. — *Source:* `src/pages/mobile/SetupPin.tsx` · `"bank_account_name: d.name.trim()"`
- Bank and super details don't go straight onto your record. They are sent as change requests, and your managers are told so they can approve them. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"pcr_notify_admins tells the managers."`

### Related
- [Confirm your details](#confirm-your-details)
- [Create your PIN and finish setting up](#create-your-pin-and-finish-setting-up)

## Create your PIN and finish setting up

### What it's for
Choose the 4-digit PIN you use to sign in to the worker app. Creating it finishes setting up the app and
sends your onboarding to your manager.

### Who can do this
- A worker who has tapped **Finish onboarding** on a current invite link.

### Before you start
- You need a connection: creating the PIN saves your answers.
- Choose four digits you'll remember. There is no way to look up a PIN later.

### Where
| You are | How to get there |
|---|---|
| Support worker | **Finish onboarding** → **Create a 4-digit PIN** |

Page: `/m/setup/:token/pin`

### Steps
1. On **Create a 4-digit PIN**, tap four digits on the keypad.
2. On **Confirm your PIN**, tap the same four digits again.

### What you see after
- "Onboarding sent to your manager — finish the checklist on Today" — your details are saved, your bank and super details go to your manager for approval, and your managers get "Onboarding ready for review".
- **Unlock faster** opens, so you can turn on fingerprint unlock. If your phone has no fingerprint or face unlock, you go straight to **Today**.
- "Set up — but we couldn't save {what}. Add them from Profile." — your PIN works, but the part named in the message wasn't saved.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "PINs didn't match — start again" | The two PINs were different. | Create the PIN again, then confirm it with the same digits. |
| "This invite has expired — ask your manager for a new one" | The link expired or was used before you finished. | Ask your manager for a new invite link. |
| "Couldn't finish setup — try again" | Setup was refused, for example because your worker app access is suspended. | Try again. If it keeps happening, ask your manager. |
| "Couldn't reach the server — try again" | The phone has no connection. | Move to where you have signal and enter the PIN again. |
| "Set up — but we couldn't save {what}. Add them from Profile." | The app is set up, but some details were refused, for example "your details (that email belongs to another worker)". | Add them from **Profile**: **My details** for your details, **Bank & super** for bank and super. If it says it couldn't send it to your manager, send it from **Today**. |

### Rules behind it
- Nothing you typed during onboarding is written until the PIN is set. — *Source:* `src/pages/mobile/Onboarding.tsx` · `"Nothing is written until the PIN is set"`
- Creating the PIN uses up the invite link and signs you in for 30 days. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"set used_at = now(), used_ip"` ; `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"_expires_at timestamptz := now() + interval '30 days';"`
- Your onboarding goes to your managers for review, and they are notified. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'Onboarding ready for review'"`
- A worker whose app access is suspended can't finish setup. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"No session can be issued to a suspended worker, whatever path issues it (PIN sign-in, setup)."`

### Related
- [Turn on fingerprint unlock](#turn-on-fingerprint-unlock)
- [Change your app PIN](#change-your-app-pin)

## Turn on fingerprint unlock

### What it's for
Unlock the worker app with your phone's fingerprint (or face unlock) instead of typing your PIN. The
**Unlock faster** screen offers it when you first set up or sign in; you can turn it on or off later in
**Profile**.

### Who can do this
- A worker signed in to the worker app on a phone that has fingerprint or face unlock set up.

### Before you start
- Your phone has fingerprint or face unlock set up. If **Fingerprint unlock** shows **Not available on this phone**, you can't use it.

### Where
| You are | How to get there |
|---|---|
| Setting up or signing in | **Unlock faster** → **Enable fingerprint** (or **Skip for now**) |
| Any other time | **Profile** → **Security** → **Fingerprint unlock** |

Page: `/m/bio` · `/m/profile`

### Steps
1. Tap **Profile** at the bottom of the screen. `→ /m/profile`
2. Scroll to **Security**.
3. Tap the button next to **Fingerprint unlock** so it shows **On**.
4. Follow your phone's prompt.

### What you see after
- "Fingerprint unlock enabled" — from now on the app locks after 5 minutes without use and asks for your fingerprint.
- "Fingerprint unlock turned off" — when you tap the button again so it shows **Off**. The app no longer locks.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Fingerprint setup didn't finish." | The phone's prompt was cancelled or didn't finish (in **Profile**). | Tap the button again and follow the prompt. |
| "Fingerprint wasn't set up — you can turn it on later in Profile" | The phone's prompt was cancelled or didn't finish (on **Unlock faster**). | Turn it on later in **Profile** → **Security**. |

### Rules behind it
- Fingerprint unlock is kept on this phone only. It guards a sign-in already on the phone; your PIN still signs you in. — *Source:* `src/lib/biometric-unlock.ts` · `"What it is NOT: a way to sign in"`
- It uses the phone's own biometric: Face ID or fingerprint. — *Source:* `src/lib/biometric-unlock.ts` · `"Face ID / fingerprint"`
- With fingerprint unlock on, the app locks after 5 minutes without use. — *Source:* `src/lib/biometric-unlock.ts` · `"export const LOCK_AFTER_MS = 5 * 60 * 1000;"`
- **Unlock faster** is skipped when the phone can't do it, or when it's already on for you. — *Source:* `src/pages/mobile/Biometric.tsx` · `"if (supported === false || (session && biometricEnrolled(session.employee_id)))"`

### Related
- Guide `mobile-fingerprint` (the in-app guide for the same task)
- [Unlock the app when it's locked](#unlock-the-app-when-its-locked)

## Sign in to the worker app

### What it's for
Sign in on your phone with your email and either your 4-digit PIN or your staff-login password.

### Who can do this
- A worker who set up the app from an invite: email and PIN.
- A worker whose staff login is linked to their worker record: email and staff-login password.
- In both cases the worker record must be active, and worker app access not suspended.

### Before you start
- Use your phone. On an iPad, a tablet or a computer the app sends you to the office sign-in page.
- You need a connection to sign in.

### Where
| You are | How to get there |
|---|---|
| Support worker | Open the worker app on your phone: the home-screen icon if you added one when the app offered **Add ProtectorCare to your home screen**. When you're signed out it opens at **Sign in**. |

Page: `/m/login`

### Steps
1. Type your **Email**.
2. In **Password**, type your 4-digit PIN, or your staff-login password.
3. Tap **Sign in**.
4. If you signed in with your password, create a PIN for the app on **Create a 4-digit PIN**, then **Confirm your PIN**.

### What you see after
- With your PIN: **Unlock faster** (if fingerprint unlock isn't on yet and your phone can do it), then **Today**.
- With your password: you create a PIN, then **Unlock faster**, then **Today**. From then on you can sign in with the PIN.
- You stay signed in on this phone for up to 30 days, unless you sign out.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter your email." | **Email** is empty or isn't an email address. | Type your email address. |
| "Enter your password." | **Password** is empty. | Type your PIN or password. |
| "Email or password isn't right." | The PIN or password is wrong, or the email isn't one with a worker app PIN. | Check both and try again. After 5 wrong PINs the app locks you out for 15 minutes. |
| "Too many wrong attempts. Try again at {time} or ask your manager for a new invite link." | 5 wrong PINs were typed, so PIN sign-in is locked for 15 minutes. | Wait until the time shown, or ask your manager for a new invite link. |
| "Your worker app access is suspended. Ask your manager to reactivate it." | Your manager has suspended your worker app access. | Ask your manager to reactivate it. |
| "This login isn't linked to a worker, participant or family profile. Providers, plan managers and admins use the browser workspace." | Your password login has no active worker record behind it. | Ask your manager to link your login to your worker record, or use the PIN from your invite. |
| "Couldn't sign you in. Try again." | Sign-in failed. This is also what you see after 20 PIN tries from the same network in 15 minutes, or when your access is suspended and you used a password. | Wait 15 minutes and try again. If it keeps happening, ask your manager. |
| "Couldn't reach the server. Check your connection and try again." | The phone has no connection. | Move to where you have signal and try again. |
| "Your session has ended — sign in again." | Your 30-day sign-in ended, or your manager suspended or removed your worker app access, while you were using the app. | Sign in again. |

### Rules behind it
- A password of exactly 4 digits is treated as a PIN. — *Source:* `src/pages/mobile/Login.tsx` · `"if (/^\d{4}$/.test(pw)) {"`
- After 5 wrong PINs in a row, PIN sign-in is locked for 15 minutes. — *Source:* `supabase/migrations/20260503130058_b9dada69-9369-4721-ae44-95a359aea863.sql` · `"WHEN failed_attempts + 1 >= 5 THEN now() + interval '15 minutes'"`
- One network can try at most 20 PINs in 15 minutes. When that limit is hit, the app shows its general message instead of the network message. — *Source:* `supabase/functions/worker-mobile-pin-verify/index.ts` · `"const IP_MAX_ATTEMPTS = 20"` ; `src/lib/worker-auth.ts` · `"if (!r.ok) return r.body.error"`
- PIN sign-in only works for an active worker record that has a PIN. — *Source:* `supabase/migrations/20260503133340_fca8f372-0b80-4686-b958-b45a1804d91b.sql` · `"AND e.is_active = true AND e.deleted_at IS NULL"`
- A sign-in lasts 30 days. — *Source:* `supabase/functions/worker-mobile-pin-verify/index.ts` · `"issues a fresh 30-day session token"`
- Signing in with a password always asks for a new PIN, and the new PIN replaces any PIN you had. — *Source:* `src/pages/mobile/Login.tsx` · `"navigate("/m/pin", { replace: true })"` ; `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"on conflict (employee_id) do update"`
- The worker app uses its own sign-in, so after a password sign-in the browser login is signed out on the phone. — *Source:* `src/pages/mobile/Login.tsx` · `"don't leave a browser login behind on the phone"`
- A suspended worker can't get a new sign-in. — *Source:* `supabase/migrations/20261002020400_portal_access_suspend_remove.sql` · `"No session can be issued to a suspended worker, whatever path issues it (PIN sign-in, setup)."`

### Not available
> There is no forgotten-PIN or forgotten-password link on the worker app's **Sign in** screen. See [If you forget your PIN](#if-you-forget-your-pin). (GAP-044)
>
> On an iPad, a tablet or a computer, the worker app sends you to the office sign-in page. (GAP-045)
>
> After 20 PIN tries from one network in 15 minutes, the app shows "Couldn't sign you in. Try again." instead of saying why. (NEW-worker-2)

### Related
- [If you forget your PIN](#if-you-forget-your-pin)
- [Unlock the app when it's locked](#unlock-the-app-when-its-locked)

## Unlock the app when it's locked

### What it's for
Get back into the worker app after it locks, with your fingerprint or your PIN. The app locks only when
fingerprint unlock is on.

### Who can do this
- A worker signed in to the worker app with fingerprint unlock turned on.

### Before you start
- The app locks when it has been unused or in the background for more than 5 minutes, and when you open it after that.
- Unlocking with your PIN needs a connection. Your fingerprint doesn't.

### Where
| You are | How to get there |
|---|---|
| Support worker | **App locked** covers the screen by itself. |

Page: any worker app page, for example `/m/today`

### Steps
1. When **App locked** appears, use your fingerprint when your phone asks.
2. If it doesn't work, tap **Unlock** to try again.
3. Or tap **Use PIN instead** and type your 4-digit PIN on **Enter your PIN**.
4. To leave instead, tap **Sign out**. It is only on the fingerprint screen, not on the PIN keypad.

### What you see after
- The screen you were on comes back.
- Unlocking with your PIN also starts a fresh 30-day sign-in.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Didn't work — try again or use your PIN." | The fingerprint wasn't recognised, or the prompt was cancelled. | Tap **Unlock** to try again, or tap **Use PIN instead**. |
| "Email or password isn't right." | On the PIN keypad, this is what a wrong PIN shows. | Type your PIN again. After 5 wrong PINs, PIN sign-in is locked for 15 minutes. |
| "Too many wrong attempts. Try again at {time} or ask your manager for a new invite link." | 5 wrong PINs were typed. | Wait until the time shown, or ask your manager for a new invite link. |
| "Wrong PIN — {n} attempts left." | No worker app PIN was found for your email, for example because you signed in with a password and never created a PIN. The number isn't a real count. | Ask your manager for a new invite link and create a PIN from it. |
| "Couldn't reach the server — check your connection." | The phone has no connection, so the PIN can't be checked. | Move to where you have signal and enter your PIN again. The PIN keypad has no way back to the fingerprint prompt. |

### Rules behind it
- The app locks only when fingerprint unlock is on and it has been unused for more than 5 minutes. — *Source:* `src/lib/biometric-unlock.ts` · `"Locked when biometric is on and the app has been idle longer than LOCK_AFTER_MS."`
- A PIN typed on the lock screen is checked on the server with the same lock-out rules as signing in, and gives you a fresh sign-in. — *Source:* `src/components/mobile/LockScreen.tsx` · `"onUnlock(r.body.session)"`
- On the lock screen a wrong PIN shows the sign-in message. "Wrong PIN — {n} attempts left." appears only when no PIN is found for your email. — *Source:* `src/components/mobile/LockScreen.tsx` · `"r.body.reason === "invalid_credentials""` ; `supabase/migrations/20260503130058_b9dada69-9369-4721-ae44-95a359aea863.sql` · `"'wrong_pin'"`

### Not available
> On the PIN keypad, a wrong PIN doesn't say how many tries you have left. "Wrong PIN — {n} attempts left." shows only when no PIN is found for your email, and the number is always 0. (NEW-worker-1)
>
> Don't rely on the app lock to keep the app private on a phone other people use: sign out instead. (NEW-worker-3)

### Related
- [Turn on fingerprint unlock](#turn-on-fingerprint-unlock)
- [If you forget your PIN](#if-you-forget-your-pin)

## Change your app PIN

### What it's for
Replace the 4-digit PIN you use to sign in to and unlock the worker app.

### Who can do this
- A worker signed in to the worker app.

### Before you start
- You need a connection: the new PIN is saved by the server.

### Where
| You are | How to get there |
|---|---|
| Support worker | **Profile** → **Security** → **App PIN** → **Change** |

Page: `/m/profile` → `/m/pin`

### Steps
1. Tap **Profile** at the bottom of the screen. `→ /m/profile`
2. Scroll to **Security** and tap **Change** next to **App PIN**.
3. On **Create a 4-digit PIN**, tap four new digits.
4. On **Confirm your PIN**, tap the same four digits again.

### What you see after
- The new PIN is saved, with no message. You go to **Unlock faster** if fingerprint unlock is off and your phone can do it, otherwise straight to **Today**.
- Use the new PIN from now on to sign in and unlock. The old PIN stops working, and any lock-out from wrong PINs is cleared.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "PINs didn't match — start again" | The two PINs were different. | Create the new PIN again, then confirm it with the same digits. |
| "Couldn't save your PIN." | The server couldn't save the new PIN. | Try again. Your old PIN still works until a new one is saved. |
| `invalid_session` | Your sign-in on this phone has ended. | Sign out, sign in again, then change your PIN. |
| "Couldn't reach the server — try again" | The phone has no connection. | Move to where you have signal and try again. |

### Rules behind it
- A PIN is exactly 4 digits. — *Source:* `supabase/functions/worker-mobile-setup/index.ts` · `"pin must be 4 digits"`
- Your sign-in is checked before the PIN is changed. — *Source:* `supabase/functions/worker-mobile-setup/index.ts` · `"return json({ error: 'invalid_session' }, 401)"`
- The new PIN replaces the old one and clears wrong-PIN counts and lock-outs. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"failed_attempts = 0, locked_until = null"`

### Not available
> The app doesn't confirm that your new PIN was saved, and an ended sign-in shows the raw code `invalid_session`. (NEW-worker-8)

### Related
- [Sign in to the worker app](#sign-in-to-the-worker-app)
- [If you forget your PIN](#if-you-forget-your-pin)

### Help guide
```help-guide
id: mobile-change-pin
version: 1
keywords: [pin, change pin, passcode, new pin, app pin]
roles: [employee]
modules: []
surface: mobile
route: /m/profile
```

## Sign out of the worker app

### What it's for
Sign out of the worker app on this phone, for example before someone else uses it.

### Who can do this
- Any worker signed in to the worker app.

### Before you start
- If the bar at the top says **Offline — changes saved to this device**, get back online and let your saved items send first. Items waiting to be sent stay on the phone after you sign out.

### Where
| You are | How to get there |
|---|---|
| Support worker | **Profile** → **Security** → **Sign out**, or **Sign out** on the **App locked** screen |

Page: `/m/profile`

### Steps
1. Tap **Profile** at the bottom of the screen. `→ /m/profile`
2. Scroll down to **Security**.
3. Tap **Sign out**.

### What you see after
- **Sign in** opens. To use the app again, sign in with your email and PIN.

### If something goes wrong
Signing out works without a connection, so nothing here should fail.

### Rules behind it
- Signing out removes your sign-in from this phone, without needing the server. — *Source:* `src/contexts/WorkerSessionContext.tsx` · `"const STORAGE_KEY = "pc_worker_session";"` ; `src/contexts/WorkerSessionContext.tsx` · `"localStorage.removeItem(STORAGE_KEY);"`
- Items saved offline are kept on the phone, not with your sign-in, and are sent the next time someone is signed in on the phone with a connection. — *Source:* `src/lib/worker-queue.ts` · `"const KEY = "pc_wm_queue";"` ; `src/components/mobile/MobileLayout.tsx` · `"flushQueue(session.token, rpc)"`

### Not available
> Signing out doesn't clear items waiting to be sent. If another worker signs in on this phone, they are sent with that worker's sign-in. (NEW-worker-4)
>
> Signing out doesn't end your sign-in on the server. It stays valid until it expires after 30 days. (NEW-worker-5)

### Related
- [Sign out of the web Worker Portal](#sign-out-of-the-web-worker-portal)
- [Sign in to the worker app](#sign-in-to-the-worker-app)

### Help guide
```help-guide
id: mobile-sign-out
version: 1
keywords: [sign out, log out, logout, sign off]
roles: [employee]
modules: []
surface: mobile
route: /m/profile
```

## Sign out of the web Worker Portal

### What it's for
Sign out of the Worker Portal in a web browser, for example on a shared computer.

### Who can do this
- A worker with a staff login using the Worker Portal in a browser.

### Before you start
Nothing is needed.

### Where
| You are | How to get there |
|---|---|
| Support worker on the web | **Sign out** at the top of the Worker Portal |

Page: `/worker`

### Steps
1. Click **Sign out** at the top of the page.

### What you see after
- The office sign-in page opens. The copy of your schedule kept on this computer for offline use is cleared.

### If something goes wrong
Nothing here should fail.

### Rules behind it
- Signing out of the Worker Portal clears the schedule kept on the device for offline use, then signs you out. — *Source:* `src/pages/WorkerPortal.tsx` · `"await clearWorkerCache(); signOut();"`
- After signing out you are sent to the sign-in page. — *Source:* `src/contexts/AuthContext.tsx` · `"window.location.assign("/login");"`

### Related
- [Sign out of the worker app](#sign-out-of-the-worker-app)

## If you forget your PIN

### What it's for
Get back into the worker app when you can't remember your PIN. There is no forgotten-PIN button, so you
set a new PIN another way.

### Who can do this
- Any worker. The first way needs a staff login linked to your worker record. The second way needs your
  manager.

### Before you start
- If you have a staff login (a password for the web Worker Portal), you can use it on the phone instead of the PIN.
- Otherwise your manager needs to send you a new worker app invite.

### Where
| You are | How to get there |
|---|---|
| Worker with a staff login | The worker app's **Sign in** screen |
| Worker without a staff login | The new invite email or set-up link from your manager |

Page: `/m/login` · `/m/setup/:token`

### Steps
1. With a staff login: on **Sign in**, type your **Email**, and your staff-login password in **Password**.
2. Tap **Sign in**.
3. Create your new PIN on **Create a 4-digit PIN**, then **Confirm your PIN**.
4. Without a staff login: ask your manager to send you a new worker app invite.
5. Open the new invite on your phone and tap **Accept invitation**.
6. Go through the three onboarding steps again. You can leave **BSB**, **Account no.** and **Super fund** empty if they haven't changed.
7. Create your new PIN on **Create a 4-digit PIN**, then **Confirm your PIN**.

### What you see after
- The new PIN replaces the old one, and any lock-out from wrong PINs is cleared.
- If your onboarding was already sent or approved, going through it again doesn't change that.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Email or password isn't right." | The staff-login password is wrong. | Reset it with **Forgot password?** on the office sign-in page. |
| "Too many wrong attempts. Try again at {time} or ask your manager for a new invite link." | 5 wrong PINs were typed. | Wait until the time shown, or set a new PIN as above. |
| "Invite unavailable" | The new link has expired or was already used. | Ask your manager for another invite link. |

### Rules behind it
- Finishing set-up from a new invite replaces your PIN and clears lock-outs. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"on conflict on constraint worker_mobile_credentials_employee_id_key do update"`
- Signing in with your staff-login password always leads to creating a PIN. — *Source:* `src/pages/mobile/Login.tsx` · `"navigate("/m/pin", { replace: true })"`
- Onboarding that was already sent or approved isn't sent again. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if e.onboarding_status in ('submitted', 'approved') then"`

### Not available
> There is no forgotten-PIN or forgotten-password link in the worker app. Use your staff-login password, or ask your manager for a new invite link. (GAP-044)

### Related
- [Sign in to the worker app](#sign-in-to-the-worker-app)
- [Accept your invitation to the worker app](#accept-your-invitation-to-the-worker-app)
- [Change your app PIN](#change-your-app-pin)
