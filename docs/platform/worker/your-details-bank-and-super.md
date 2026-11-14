---
title: "Your details, bank and super"
personas: [worker]
roles: []
modules: []
routes: [/m/profile?sec=details, /m/profile?sec=emergency, /m/profile?sec=bank, /m/profile?sec=summaries, /worker?tab=profile, /worker?tab=payslips]
sources:
  - src/pages/mobile/Profile.tsx
  - src/components/mobile/BankSuperForms.tsx
  - src/components/mobile/MobileLayout.tsx
  - src/pages/WorkerPortal.tsx
  - src/components/worker/WorkerPayslipsTab.tsx
  - src/components/worker/RequiresOnline.tsx
  - src/components/AccountMenu.tsx
  - src/hooks/use-worker-mobile.ts
  - src/hooks/use-worker-readiness.ts
  - src/lib/worker-mobile.ts
  - src/lib/worker-readiness.ts
  - src/lib/worker-queue.ts
  - src/lib/query-errors.ts
  - src/lib/payroll-engine.ts
  - supabase/migrations/20260930030000_worker_onboarding_readiness.sql
  - supabase/migrations/20260927180000_worker_mobile_design_a2.sql
  - supabase/migrations/20260926150000_worker_mobile_more.sql
  - supabase/migrations/20260926160000_payslip_complete.sql
  - supabase/migrations/20260927200000_worker_mobile_design_c.sql
  - supabase/migrations/20260724010000_module6b_profile_change_review_cooling_off.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20260503133340_fca8f372-0b80-4686-b958-b45a1804d91b.sql
covers: [W09, W10, W11]
gaps: [GAP-042, GAP-052, GAP-059, NEW-worker-15, NEW-worker-18, NEW-worker-19, NEW-worker-20, NEW-worker-21, NEW-worker-51]
status: current
last_verified: 444becf
---

# Your details, bank and super

Keep the details your organisation holds about you up to date: your mobile, email, home address, date of
birth and emergency contact, the bank account your pay goes into, your super fund, and any extra super you
put in from your pay. You can do this in the worker app on your phone (Profile) or in the web Worker Portal
(the Profile and Payslips tabs). Contact details save straight away. Bank and super changes wait for an admin
at your organisation to approve them, then for a 24-hour safety window, before they are used. You can't
change your legal name here: ask your manager.

## Change your mobile, email, address or date of birth (phone)

### What it's for
Update the mobile number, email and home address on your worker record from the worker app, and add your
date of birth if it's missing. These changes save straight away, and no one needs to approve them.

### Who can do this
- Any worker signed in to the worker app on their phone. The changes go to the worker record your sign-in belongs to.

### Before you start
- You need a connection. Profile changes aren't kept on your phone to send later.
- If you sign in to the worker app with your email and PIN, a new email becomes the email you sign in with.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **My details** |

Page: `/m/profile?sec=details`

### Steps
1. Tap **Profile** in the bar at the bottom of the screen. `→ /m/profile`
2. Under **Employee file**, tap **My details**. `→ /m/profile?sec=details`
3. Tap **Change mobile or email**. If your date of birth, mobile or email is missing, the button says **Add missing details** instead.
4. Edit **Mobile** and **Email**. If a **Date of birth** box shows, enter your date of birth too.
5. Tap **Save details**.
6. To change your home address, tap **Change address**.
7. Type your address in **Home address**.
8. Tap **Save address**.

### What you see after
- "Saved" — the change is on your record straight away and shows in **My details**.
- If you tap **Save details** without changing anything, the form closes and nothing is saved.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter an Australian mobile number, like 0412 336 902." | The number isn't an Australian mobile number. | Type your 10-digit mobile number, starting with 04. |
| "Enter a valid email address." | The email is missing an @ or a domain, or is too long. | Check the email for typing mistakes. |
| "Another worker here already uses that email." | Another worker in your organisation has that email on their record. | Use your own email address. If it is yours, ask your manager. |
| "Enter your date of birth (you must be at least 15)." | The date is less than 15 years ago, or before 1900. | Check the date and try again. |
| "That’s too long — shorten it." | The address is longer than 300 characters. | Shorten the address. |
| "Invalid or expired session" | Your worker app sign-in has ended. | Sign in again, then make the change again. |

### Rules behind it
- A date of birth can only be added when none is on file. Once it is on file, the box no longer shows, and only your manager can correct it. — *Source:* `src/pages/mobile/Profile.tsx` · `"const dob = !p.date_of_birth && pd.dob ? pd.dob : null;"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if e.date_of_birth is not null and e.date_of_birth <> _date_of_birth then raise exception 'dob_on_file'; end if;"`
- Only a mobile or email that you changed is sent. If nothing changed, nothing is saved. — *Source:* `src/pages/mobile/Profile.tsx` · `"if (!phone && !email && !dob) { setEditing(null); return; }"`
- The mobile must be an Australian mobile number, and no other worker in your organisation can have the same email. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"regexp_replace(_phone, '\D', '', 'g') !~ '^(0|61)?4\d{8}$'"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"raise exception 'email_in_use';"`
- **Save address** stays greyed out until the address has at least 5 characters. — *Source:* `src/pages/mobile/Profile.tsx` · `"ec.address.trim().length < 5"`
- Signing in to the worker app with a PIN looks you up by the email on your worker record. — *Source:* `supabase/migrations/20260503133340_fca8f372-0b80-4686-b958-b45a1804d91b.sql` · `"WHERE lower(e.email) = lower(_email)"`
- Your full name, bank, super and employment details can't be changed this way: a worker can edit only their contact details. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"safe text[] := array['phone','email','address','emergency_contact_name','emergency_contact_phone','emergency_contact_relationship','updated_at'];"`
- Only offers, timesheets, unavailability, leave and expenses are kept on the phone to send later. Profile changes are not. — *Source:* `src/lib/worker-queue.ts` · `"export type QueueKind = "offer" | "timesheet" | "unav" | "leave" | "expense";"`

### Not available
> When your sign-in has ended, the form shows the raw text "Invalid or expired session" and doesn't sign you out. (NEW-worker-21)

### Related
- Guide `mobile-my-details` (the hand-written in-app guide for the same task)
- [Add or change your emergency contact](#add-or-change-your-emergency-contact)
- [Update your phone, email, address or emergency contact (web)](#update-your-phone-email-address-or-emergency-contact-web)

## Add or change your emergency contact

### What it's for
Keep one emergency contact on file in the worker app, with their name, relationship to you and phone number.
It's shared with your manager for use in an emergency only.

### Who can do this
- Any worker signed in to the worker app on their phone.

### Before you start
- Have your contact's full name and phone number. You need both.
- You need a connection. The change isn't kept on your phone to send later.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **Emergency contacts** |

Page: `/m/profile?sec=emergency`

### Steps
1. Tap **Profile** in the bar at the bottom of the screen. `→ /m/profile`
2. Tap **Emergency contacts**. `→ /m/profile?sec=emergency`
3. Tap **Add emergency contact**, or **Change emergency contact** if one is already on file.
4. Fill in **Name**, **Relationship** and **Phone**.
5. Tap **Save contact**.

### What you see after
- "Saved" — the contact is on your record straight away and shows under **Emergency contacts**.
- Your onboarding checklist ticks off **Emergency contact** once a name and a phone number are on file.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "An emergency contact needs a name and a phone number." | You filled in the name or the phone number, but not both. | Fill in both. |
| "Enter the contact’s full name." | The name is only one character long. | Type their full name. |
| "Enter the contact’s phone number, like 0401 882 145." | The phone number isn't an Australian number. | Type their 10-digit number starting with 0, or their number starting with +61. |
| "That’s too long — shorten it." | The relationship is longer than 60 characters. | Shorten it. |
| "Invalid or expired session" | Your worker app sign-in has ended. | Sign in again, then make the change again. |

### Rules behind it
- Only one emergency contact is kept. Saving replaces the one on file. — *Source:* `src/pages/mobile/Profile.tsx` · `"One contact is kept on file."`
- The name and the phone number go together: the server refuses one without the other. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"raise exception 'contact_name_and_phone'"`
- If you empty all three boxes and save, your emergency contact is removed, and the checklist item opens again. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"Empty strings clear it."`
- The phone number must be 0 followed by 9 digits, or +61 followed by 9 digits. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"regexp_replace(_ec_phone, '[^\d+]', '', 'g') !~ '^(\+?61|0)\d{9}$'"`
- The checklist counts the emergency contact as done when both a name and a phone number are on file. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'done', nullif(btrim(e.emergency_contact_name), '') is not null and nullif(btrim(e.emergency_contact_phone), '') is not null"`

### Not available
> When your sign-in has ended, the form shows the raw text "Invalid or expired session" and doesn't sign you out. (NEW-worker-21)

### Related
- [Update your phone, email, address or emergency contact (web)](#update-your-phone-email-address-or-emergency-contact-web)
- [Change your mobile, email, address or date of birth (phone)](#change-your-mobile-email-address-or-date-of-birth-phone)

### Help guide
```help-guide
id: mobile-emergency-contact
version: 1
keywords: [emergency contact, next of kin, emergency, contact person, in case of emergency]
roles: [employee]
modules: []
surface: mobile
route: /m/profile?sec=emergency
checks:
  - file: src/components/mobile/MobileLayout.tsx
    text: 'label="Profile"'
  - file: src/hooks/use-worker-readiness.ts
    text: 'toast.success("Saved")'
```

## Update your phone, email, address or emergency contact (web)

### What it's for
Change the phone number, email, home address and emergency contact on your worker record from the web Worker
Portal. The changes save straight away, and no one needs to approve them.

### Who can do this
- Workers signed in on the web with a staff login that is linked to their worker record. The changes go to that record only.

### Before you start
- Your details must show on the **Profile** tab. If the Worker Portal can't find your worker record, link your login first.
- The web form doesn't check the phone number or email before saving, so check them yourself.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Worker Portal (`/worker`) → **Profile** tab. From a back-office page: top-right avatar (**Account menu**) → **Worker portal**. |

Page: `/worker?tab=profile` · Tab: **Profile** (`?tab=profile`)

### Steps
1. Open the **Profile** tab in the Worker Portal. `→ /worker?tab=profile`
2. In **Personal Information**, click **Edit Contact Details**.
3. Change **Phone**, **Email** or **Address**.
4. Under **Emergency Contact**, change **Name**, **Phone** or **Relationship**.
5. Click **Save**.

### What you see after
- "Profile updated" — the new details are on your worker record straight away.
- To leave without saving, click **Cancel** instead.

### If something goes wrong
The form has no checks of its own. If saving fails, the message shown comes straight from the server: note
it and tell your manager.

### Rules behind it
- The form saves exactly what is in the boxes. An empty box clears that detail. — *Source:* `src/pages/WorkerPortal.tsx` · `"phone: form.phone || null,"`
- The details are written straight to your worker record, without the format and duplicate-email checks the phone app makes. — *Source:* `src/pages/WorkerPortal.tsx` · `"updateMutation("employees", employee.id, {"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"raise exception 'email_in_use';"`
- A worker can change only contact details and the emergency contact. Name, bank, super and employment details are refused. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"workers can self-edit only contact details; bank, super and employment changes need a manager or a change request"`
- If you also sign in to the worker app with your email and PIN, use the new email there next time. — *Source:* `supabase/migrations/20260503133340_fca8f372-0b80-4686-b958-b45a1804d91b.sql` · `"WHERE lower(e.email) = lower(_email)"`

### Not available
> **Edit Contact Details** saves what you type without checking it. A mistyped mobile or email is saved as it is, and a new email also becomes the email you sign in to the worker app with. Check each box before you click **Save**. (NEW-worker-20)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Profile** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Add your date of birth if it's missing (web)](#add-your-date-of-birth-if-its-missing-web)
- [Add or change your emergency contact](#add-or-change-your-emergency-contact)

### Help guide
```help-guide
id: worker-edit-contact-web
version: 1
keywords: [phone, email, address, emergency contact, contact details, my details, next of kin, update details]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=profile
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<User className="h-3.5 w-3.5" /> Profile'
  - file: src/pages/WorkerPortal.tsx
    text: '<Label className="text-xs text-muted-foreground">Phone</Label>'
  - file: src/pages/WorkerPortal.tsx
    text: '<Label className="text-xs text-muted-foreground">Email</Label>'
  - file: src/pages/WorkerPortal.tsx
    text: '<Label className="text-xs text-muted-foreground">Address</Label>'
  - file: src/pages/WorkerPortal.tsx
    text: '<Label className="text-xs text-muted-foreground">Name</Label>'
  - file: src/pages/WorkerPortal.tsx
    text: '<Label className="text-xs text-muted-foreground">Relationship</Label>'
  - file: src/pages/WorkerPortal.tsx
    text: 'disabled={saveProfile.isPending}>Save</Button>'
  - file: src/pages/WorkerPortal.tsx
    text: 'onClick={() => setEditing(false)}>Cancel</Button>'
```

## Add your date of birth if it's missing (web)

### What it's for
Fill in your date of birth on the web when your worker record doesn't have one yet. Once it is on file, only
your manager can change it.

### Who can do this
- Workers signed in to the web Worker Portal whose worker record has no date of birth.

### Before you start
- The **Profile** tab shows **Date of birth (missing)**. If it shows a date with a lock, your date of birth is already on file.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Worker Portal (`/worker`) → **Profile** tab → **Personal Information** |

Page: `/worker?tab=profile`

### Steps
1. Open the **Profile** tab in the Worker Portal. `→ /worker?tab=profile`
2. In **Date of birth (missing)**, pick your date of birth.
3. Click **Save** next to the date.

### What you see after
- "Date of birth saved" — the date is on your record, and it now shows with a lock.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter your date of birth (you must be at least 15)." | The date is less than 15 years ago, or before 1900. | Check the date and try again. |

### Rules behind it
- A date of birth can only be added when none is on file. A manager corrects one that is wrong. — *Source:* `src/pages/WorkerPortal.tsx` · `"Date of birth: read-only once on file (identity — a manager corrects it)."` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if e.date_of_birth is not null and e.date_of_birth <> _date_of_birth then raise exception 'dob_on_file'; end if;"`
- The date must make you at least 15 years old, and can't be before 1900. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"if _date_of_birth > v_today - interval '15 years' or _date_of_birth < date '1900-01-01' then raise exception 'invalid_dob'; end if;"`

### Related
- [Change your mobile, email, address or date of birth (phone)](#change-your-mobile-email-address-or-date-of-birth-phone)

## Change your bank account or super fund (phone)

### What it's for
Send new bank account or super fund details from the worker app. An admin at your organisation approves the
change, and it is used 24 hours after approval.

### Who can do this
- Any worker signed in to the worker app on their phone, except workers of a PRTCAS subcontractor space: the app refuses the request for them.

### Before you start
- Have your BSB, account number and account name, or your super fund's name and your member number. The USI is optional.
- You need a connection. The request isn't kept on your phone to send later.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **Bank & super** |

Page: `/m/profile?sec=bank`

### Steps
1. Tap **Profile** in the bar at the bottom of the screen. `→ /m/profile`
2. Tap **Bank & super**. `→ /m/profile?sec=bank`
3. Tap **Change bank** (or **Change super**).
4. For bank, fill in **BSB**, **Account number** and **Account name**. For super, fill in **Super fund** and **Member number**, and **USI (optional)** if you know it.
5. Tap **Send bank details** (or **Send super details**).

### What you see after
- "Sent — your manager approves the change before it’s used for pay" — the form closes, and **Change pending** shows next to your account or fund.
- Your old details stay on file until the change applies, 24 hours after it is approved.
- **Change pending** goes away once the request has been reviewed. The phone doesn't show whether it was approved or declined, or when it takes effect.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "BSB is 6 digits, like 062-000." | The BSB isn't 6 digits. | Type the 6-digit BSB, with or without the dash. |
| "Account number is 5–10 digits." | The account number has letters, spaces, or fewer than 5 or more than 10 digits. | Type the digits only. |
| "Enter the account name." | The account name is empty or one character long. | Type the name on the account. |
| "Enter your super fund’s name." | The fund name is empty or one character long. | Type your fund's name. |
| "Enter your member number." | The member number has fewer than 3 characters. | Type your full member number. |
| "The USI is 9–20 letters and numbers." | The USI you typed isn't 9 to 20 letters and numbers. | Fix it, or leave the box empty. |
| `not_available_in_subcontractor_space` | You work for a PRTCAS subcontractor space. Your pay, bank and super are handled by that subcontractor, not in this app (GAP-042, GAP-059). | Ask your employer (the subcontractor). |
| "Your session has ended — sign in again." | Your worker app sign-in has ended. | Sign in again, then send the details again. |

### Rules behind it
- Nothing you send changes your pay details until it is approved. — *Source:* `src/components/mobile/BankSuperForms.tsx` · `"nothing changes pay until a manager approves it"`
- A company admin reviews the request on the profile change approvals page. Nobody can approve their own request, approving a bank or super change needs MFA, and if your organisation needs two approvers, a second admin must approve too. — *Source:* `src/App.tsx` · `"<Route path="/admin/profile-change-approvals" element={<ModuleRoute roles={["platform_admin", "company_admin"]}>"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"if v_uid = r.requested_by then raise exception 'you cannot review your own change request'; end if;"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"if r.first_approved_by = v_uid then raise exception 'second_approver_required'"`
- An approved change waits 24 hours. A background job then applies it; the job runs every 30 minutes. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_eff := now() + interval '24 hours';"` ; `supabase/migrations/20260724010000_module6b_profile_change_review_cooling_off.sql` · `"PERFORM cron.schedule('apply-due-profile-changes', '*/30 * * * *', 'SELECT public.apply_due_profile_changes();');"`
- **Change pending** shows only while a request is waiting for review. — *Source:* `supabase/migrations/20260926150000_worker_mobile_more.sql` · `"where employee_id = _session.employee_id and status = 'pending'));"`
- The server checks the BSB and the account number again. — *Source:* `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"if coalesce(_changes->>'bank_bsb', '') !~ '^\d{3}-?\d{3}$' then raise exception 'invalid_bsb'; end if;"`
- If you leave the USI empty, the USI on file is kept. — *Source:* `src/components/mobile/BankSuperForms.tsx` · `"if (v.usi.trim()) changes.super_usi = v.usi.trim().toUpperCase();"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"super_usi = COALESCE(c->>'super_usi', super_usi),"`
- Until you choose a fund, your employer pays into their default fund. — *Source:* `src/components/mobile/BankSuperForms.tsx` · `"No fund? Your employer pays into their default fund until you choose one."`
- The onboarding checklist counts your bank account as done once the details are on file, so a change still waiting doesn't tick it. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'done', e.bank_bsb is not null and e.bank_account_number_mask is not null,"`
- Workers of a PRTCAS subcontractor space are refused bank, super and extra super requests in the app. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"raise exception 'not_available_in_subcontractor_space'"` ; `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_request_profile_change', 'worker_mobile_get_leave'"`

### Not available
> The phone app has no way to cancel a change once it is approved, and doesn't show when it takes effect. To cancel a queued change, use the **Profile** tab in the web Worker Portal, or ask an admin to cancel it. (GAP-052)

### Related
- Guide `mobile-change-bank` (the hand-written in-app guide for the same task)
- [Change your bank account or super fund (web)](#change-your-bank-account-or-super-fund-web)
- [Cancel a queued bank or super change (web)](#cancel-a-queued-bank-or-super-change-web)

## Change your bank account or super fund (web)

### What it's for
Ask for your bank account or super fund details to be changed from the web Worker Portal. An admin at your
organisation approves the request, and the change is used 24 hours after approval.

### Who can do this
- Workers signed in on the web with a staff login that is linked to their worker record.

### Before you start
- Have all your new details ready, and fill in every box, even ones that aren't changing. When the change applies, an empty box clears that detail.
- Some boxes start with what's on file. The account number, member number and USI start empty because they are stored hidden.
- The web form doesn't check the BSB or account number, so check them before you submit.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Worker Portal (`/worker`) → **Profile** tab → **Bank Details** or **Superannuation** |

Page: `/worker?tab=profile` · Tab: **Profile** (`?tab=profile`)

### Steps
1. Open the **Profile** tab in the Worker Portal. `→ /worker?tab=profile`
2. On the **Bank Details** card (or the **Superannuation** card), click **Request Change**.
3. Fill in every box: **BSB**, **Account Number** and **Account Name** for bank, or **Super Fund Name**, **Member Number** and **USI** for super.
4. Click **Submit Request**.

### What you see after
- "Change request submitted for admin approval" — the request shows in **Pending Change Requests** with the status pending.
- After an admin approves it, the status shows "queued (24h)" and **Takes effect** shows when it applies. You can cancel it until then.
- Once it applies, the status shows "applied" and the new details show on the card. A declined request shows "rejected".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Missing data" | The page hadn't finished loading your sign-in or your worker record. | Reload the page and try again. |

### Rules behind it
- The web form sends every box, and when the change applies an empty box replaces what's on file. — *Source:* `src/pages/WorkerPortal.tsx` · `"requested_changes: fields,"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"bank_account_number = COALESCE(c->>'bank_account_number', bank_account_number),"`
- The boxes start with the values on file only for the details that aren't stored hidden. — *Source:* `src/pages/WorkerPortal.tsx` · `"init[f.key] = employee?.[f.key] || "";"`
- The request goes straight in as pending, without the BSB and account number checks the phone app makes. — *Source:* `src/pages/WorkerPortal.tsx` · `"await insertMutation("profile_change_requests", {"` ; `supabase/migrations/20260927180000_worker_mobile_design_a2.sql` · `"raise exception 'invalid_account_number'"`
- A company admin reviews it. Nobody can approve their own request, approving needs MFA, and if your organisation needs two approvers, a second admin must approve too. — *Source:* `supabase/migrations/20260724010000_module6b_profile_change_review_cooling_off.sql` · `"AND ur.role IN ('company_admin','platform_admin')"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"if not public._is_aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;"`
- An approved change waits 24 hours, then a background job that runs every 30 minutes applies it. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"v_eff := now() + interval '24 hours';"` ; `supabase/migrations/20260724010000_module6b_profile_change_review_cooling_off.sql` · `"PERFORM cron.schedule('apply-due-profile-changes', '*/30 * * * *', 'SELECT public.apply_due_profile_changes();');"`

### Not available
> When a change applies, any box you left empty clears that detail on file. The account number, member number and USI start empty, so changing only the BSB or the fund name would wipe them: fill in every box. (NEW-worker-18)
>
> The form doesn't check the BSB, account number or USI before sending. (NEW-worker-19)
>
> The Worker Portal doesn't show you a notification when an admin approves, declines or applies your change. Check the request on the **Profile** tab. (NEW-worker-15)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Profile** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Cancel a queued bank or super change (web)](#cancel-a-queued-bank-or-super-change-web)
- [Change your bank account or super fund (phone)](#change-your-bank-account-or-super-fund-phone)

### Help guide
```help-guide
id: worker-change-bank-web
version: 1
keywords: [bank, super, account, bsb, change bank, bank details, superannuation, super fund, change super]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=profile
checks:
  - file: src/pages/WorkerPortal.tsx
    text: '<User className="h-3.5 w-3.5" /> Profile'
  - file: src/pages/WorkerPortal.tsx
    text: '{ label: "BSB", key: "bank_bsb" }'
  - file: src/pages/WorkerPortal.tsx
    text: '{ label: "USI", key: "super_usi" }'
```

## Cancel a queued bank or super change (web)

### What it's for
Stop an approved bank or super change during its 24-hour wait, before it is used. Use it if the details are
wrong or you didn't ask for the change.

### Who can do this
- The worker who sent the request, signed in to the web Worker Portal. Admins can also cancel a queued change.

### Before you start
- The request shows **queued (24h)** in **Pending Change Requests**. A request still waiting for approval can't be cancelled here.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Worker Portal (`/worker`) → **Profile** tab → **Pending Change Requests** |

Page: `/worker?tab=profile`

### Steps
1. Open the **Profile** tab in the Worker Portal. `→ /worker?tab=profile`
2. In **Pending Change Requests**, find the row marked **queued (24h)**.
3. Click **Cancel** on that row.

### What you see after
- "Queued change cancelled." — the status changes to cancelled, and the details on file stay as they were.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "the cooling-off window has closed; this change is being applied" | The 24 hours are up, so the change is being applied. | If the new details are wrong, send a new request with the right ones. |
| "only a queued (approved, not-yet-applied) change can be cancelled" | The request has already been applied, declined or cancelled. | Reload the page to see its status. |

### Rules behind it
- **Cancel** shows only while a change is approved and its take-effect time hasn't passed. — *Source:* `src/pages/WorkerPortal.tsx` · `"cr.status === "approved" && cr.effective_at"`
- Only an approved change that hasn't applied yet can be cancelled, and only before its take-effect time. A request still waiting for approval is declined by an admin instead. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF r.status <> 'approved' OR r.applied_at IS NOT NULL OR r.cancelled_at IS NOT NULL THEN"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"IF r.effective_at IS NOT NULL AND r.effective_at <= now() THEN"`

### Not available
> The phone app has no cancel. If you use only the phone app, ask an admin to cancel a queued change for you. (GAP-052)

### Related
- [Change your bank account or super fund (web)](#change-your-bank-account-or-super-fund-web)

## Put extra money into super

### What it's for
Choose to put an extra 5%, 10% or 20% of your gross pay into super from the worker app, on top of your
employer's contribution. The choice applies from the next payroll run.

### Who can do this
- Any worker signed in to the worker app on their phone, except workers of a PRTCAS subcontractor space: the app refuses the change for them.

### Before you start
- You need a connection.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **Bank & super** → **Extra super contribution** |

Page: `/m/profile?sec=bank`

### Steps
1. Tap **Profile** in the bar at the bottom of the screen. `→ /m/profile`
2. Tap **Bank & super**. `→ /m/profile?sec=bank`
3. Under **Extra super contribution**, tap +5%, +10% or +20%, or tap **None** to stop extra super.

### What you see after
- "Extra super set to {n}% from your next pay" — your choice is highlighted, with "+{n}% of gross" and "Applies from the next payroll run" under it.
- "Extra super turned off from your next pay" — after you tap **None**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `not_available_in_subcontractor_space` | You work for a PRTCAS subcontractor space. Your pay and super are handled by that subcontractor (GAP-042, GAP-059). | Ask your employer (the subcontractor). |
| "Your session has ended — sign in again." | Your worker app sign-in has ended. | Sign in again, then choose again. |

### Rules behind it
- Only no extra, 5%, 10% or 20% is accepted. — *Source:* `supabase/migrations/20260926150000_worker_mobile_more.sql` · `"if _pct is null or _pct not in (0, 5, 10, 20) then raise exception 'invalid_super_pct'; end if;"`
- Payroll reads your choice when it runs a pay, so it applies from the next pay run. — *Source:* `src/lib/payroll-engine.ts` · `"id, voluntary_super_pct"`
- It is the same setting as **Extra super** on the web Payslips tab: a change in one shows in the other. — *Source:* `supabase/migrations/20260926160000_payslip_complete.sql` · `"update public.employees set voluntary_super_pct = _pct, voluntary_super_changed_at = now() where id = v_emp;"`
- Workers of a PRTCAS subcontractor space are refused. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_add_expense', 'worker_mobile_add_manual_timesheet', 'worker_mobile_request_leave', 'worker_mobile_set_voluntary_super',"`

### Related
- [Put extra money into super (web)](#put-extra-money-into-super-web)

### Help guide
```help-guide
id: mobile-extra-super
version: 1
keywords: [extra super, salary sacrifice, voluntary super, super contribution, more super, superannuation]
roles: [employee]
modules: []
surface: mobile
route: /m/profile?sec=bank
checks:
  - file: src/components/mobile/MobileLayout.tsx
    text: 'label="Profile"'
  - file: src/hooks/use-worker-mobile.ts
    text: 'Extra super set to ${r.pct}% from your next pay'
```

## Put extra money into super (web)

### What it's for
Choose to put an extra 5%, 10% or 20% of your pay into super from the web Worker Portal. It starts from your
next pay run and lowers your take-home pay.

### Who can do this
- Workers signed in on the web with a staff login that is linked to their worker record.

### Before you start
- You need a connection. The **Payslips** tab doesn't open offline.
- The card asks you to check your concessional cap before you choose a high amount.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Worker Portal (`/worker`) → **Payslips** tab → **Extra super** |

Page: `/worker?tab=payslips` · Tab: **Payslips** (`?tab=payslips`)

### Steps
1. Open the **Payslips** tab in the Worker Portal. `→ /worker?tab=payslips`
2. On the **Extra super** card, click +5%, +10% or +20%, or click **None** to stop extra super.

### What you see after
- "Extra super set to {n}% from your next pay" — the button you chose is highlighted.
- "Extra super turned off from your next pay" — after you click **None**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn’t change your extra super — try again." | The change wasn't saved. | Try again. If it keeps failing, tell your manager. |
| "{tab} needs a connection" | You're offline, so the **Payslips** tab can't open. | Reconnect, then open the tab again. |

### Rules behind it
- The buttons stay greyed out until your current choice has loaded. — *Source:* `src/components/worker/WorkerPayslipsTab.tsx` · `"disabled={setSuper.isPending || !extraSuper}"`
- Only no extra, 5%, 10% or 20% is accepted, and only through this button, which the server marks as allowed. — *Source:* `supabase/migrations/20260926160000_payslip_complete.sql` · `"if _pct is null or _pct not in (0, 5, 10, 20) then raise exception 'invalid_super_pct'; end if;"` ; `supabase/migrations/20260926160000_payslip_complete.sql` · `"perform set_config('app.voluntary_super_rpc', 'on', true);"`
- Payroll reads your choice when it runs a pay. — *Source:* `src/lib/payroll-engine.ts` · `"id, voluntary_super_pct"`

### Not available
> If the help panel's Take me there link doesn't switch tabs, click the **Payslips** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Put extra money into super](#put-extra-money-into-super)

### Help guide
```help-guide
id: worker-extra-super-web
version: 1
keywords: [extra super, salary sacrifice, voluntary super, super contribution, more super]
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=payslips
checks:
  - file: src/components/worker/WorkerPayslipsTab.tsx
    text: '<CardTitle className="text-base">Extra super</CardTitle>'
  - file: src/components/worker/WorkerPayslipsTab.tsx
    text: '{pct === 0 ? "None" : `+${pct}%`}'
```

## See your payment summaries (phone)

### What it's for
See your gross pay and tax withheld for this financial year so far, and for the two years before it. It is a
read-only summary: your official income statement is finalised through the ATO.

### Who can do this
- Any worker signed in to the worker app on their phone, except workers of a PRTCAS subcontractor space: the summaries don't load for them.

### Before you start
Nothing is needed. The totals come from pay runs your organisation has approved.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **Payment summaries** |

Page: `/m/profile?sec=summaries`

### Steps
1. Tap **Profile** in the bar at the bottom of the screen. `→ /m/profile`
2. Tap **Payment summaries**. `→ /m/profile?sec=summaries`

### What you see after
- "YTD ({year})" — this financial year so far, shown as "{gross} gross · {tax} tax".
- "{year} income statement" — each of the two financial years before.
- "No pay in this year" — no approved pay run for you in that year.
- "Income statements are finalised through the ATO — this is a read-only summary."

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Nothing on file yet." | The summaries didn't load. | Check your connection, go back, and open **Payment summaries** again. |
| "Couldn't load some data on this page" | The summaries couldn't be read. Workers of a PRTCAS subcontractor space always see this, with `not_available_in_subcontractor_space` in the message (GAP-059). | Check your connection and try again. Subcontractor workers ask their employer. |

### Rules behind it
- A financial year runs from 1 July to 30 June, and the list shows the current year and the two before it. — *Source:* `supabase/migrations/20260927200000_worker_mobile_design_c.sql` · `"from generate_series(v_fy - 2, v_fy) y(fy)"` ; `supabase/migrations/20260927200000_worker_mobile_design_c.sql` · `"make_date(y.fy, 7, 1)"`
- Only pay runs that have been approved are counted. — *Source:* `supabase/migrations/20260927200000_worker_mobile_design_c.sql` · `"pr.approved_at is not null"`
- Workers of a PRTCAS subcontractor space are refused PRTCAS pay views. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"'worker_mobile_get_payslips', 'worker_mobile_get_payslip_detail', 'worker_mobile_get_payment_summaries',"`

### Related
- [Put extra money into super](#put-extra-money-into-super)
- [Change your bank account or super fund (phone)](#change-your-bank-account-or-super-fund-phone)
- On the web, the Payslips tab of the Worker Portal shows an income summary for each financial year, with Print.
