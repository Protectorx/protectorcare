---
title: Registration and subcontractors
personas: [staff_admin]
roles: [platform_admin, company_admin]
modules: []
routes: [/admin?tab=registration, /admin?tab=proda]
sources:
  - src/pages/Admin.tsx
  - src/App.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/components/admin/TenantRegistrationPanel.tsx
  - src/lib/registration.ts
  - src/components/registration/ClaimingGate.tsx
  - src/pages/ClientManagement.tsx
  - src/components/client-management/NDISClaimsManager.tsx
  - src/components/client-management/AgedCareClaimsTab.tsx
  - src/components/OnboardingWizard.tsx
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql
  - supabase/migrations/20260802100000_provider_register_lookup.sql
  - supabase/migrations/20260803170000_auto_validate_provider_registrations.sql
  - supabase/migrations/20260814120000_registration_workflow_operability.sql
  - src/components/subcontractor/SubcontractorRulePanels.tsx
  - supabase/functions/refer-subcontractor/index.ts
  - supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql
  - supabase/functions/_shared/abn.ts
  - src/lib/edge-function-error.ts
  - src/components/admin/ProdaSetupPanel.tsx
  - supabase/functions/proda-activate-device/index.ts
  - supabase/functions/proda-refresh-key/index.ts
  - supabase/migrations/20260807103000_fix_rate_watch_and_proda_crons.sql
  - docs/business-rules.md
covers: [declare-registration, add-subcontractor, SUB-01]
gaps: [GAP-016, GAP-020, GAP-027, GAP-029, NEW-staff-admin-setup-101, NEW-staff-admin-setup-102, NEW-staff-admin-setup-103, NEW-staff-admin-setup-104]
status: current
last_verified: 444becf
---

# Registration and subcontractors

The **Registration** tab of the Admin page records, for NDIS and for aged care, whether your
organisation is a registered provider or works under the Protector & Care umbrella. That declaration
decides whether you can build and submit claims for the program yourself. Declaring "registered" does
not unlock claiming on its own: Protector & Care verifies the number first. The same tab is where you
refer a care provider that isn't registered, so PRTCAS can onboard it as a subcontractor. The **PRODA**
tab stores a PRODA B2B device for your organisation; it does not send claims anywhere (see the last
task).

## Declare your NDIS or aged-care registration

### What it's for
Tell ProtectorCare, program by program, whether your organisation is registered or works under the Protector & Care umbrella.
Only a registered declaration that Protector & Care has verified lets you build and submit claims for
that program yourself.

### Who can do this
- Company admins and platform admins. The Admin page admits only these two roles, and the server
  refuses a declaration from anyone else.
- A platform admin's declaration for their own organisation counts as verified straight away.

### Before you start
- Have your number ready: the NDIS registration number from the NDIS Commission, or your approved provider number for aged care.
- If you answered the registration question in the set-up wizard, that program already shows a status here. Change it only if it's wrong: saving a registered declaration again sends it back for verification.
- If your workspace belongs to a PRTCAS subcontractor, you can't declare it registered here. Use **Registration — leave PRTCAS** on the same tab instead.

### Where
| You are | How to get there |
|---|---|
| Company admin | Ctrl/Cmd+K → **Navigation** → **Admin** → **Registration** tab, or, while a program is not declared, the **Admin → Registration** link on the NDIS **Claims** or **SaH Claims** tab of Client Management |
| Platform admin | Ctrl/Cmd+K → **Navigation** → **Admin** → **Registration** tab |

Page: `/admin?tab=registration` · Tab: **Registration** (`?tab=registration`)

> Not available: The Admin page has no sidebar link (GAP-016), and its heading reads **Platform Admin** even for a company admin (GAP-020).

### Steps
1. Press Ctrl/Cmd+K and choose **Admin** under **Navigation**.
2. Open the **Registration** tab. `→ /admin?tab=registration`
3. In **Provider registration**, find **NDIS** or **Aged Care** and click **Declare registration** (it reads **Update** once the program is declared).
4. Click **Registered** if your organisation holds that registration, or **Not registered (under umbrella)** if it doesn't.
5. If you chose **Registered**, type your number in the **NDIS registration number** or **Approved provider number** box.
6. Click **Save**.

### What you see after
- "{program} registration submitted — pending Protector & Care verification before you can claim {program} directly" — after **Registered**. The badge changes to **Registered — pending verification**, every company admin gets a "{PROGRAM} registration submitted for verification" notification, and Protector & Care's platform admins are told it is waiting.
- "{program} registration updated" — after **Not registered (under umbrella)**. The badge changes to **Under umbrella**. A platform admin sees this message after **Registered** too, and the badge goes straight to **Registered & verified**.
- If your number matches an active entry in the copy of the official register that ProtectorCare holds, the badge reads **Registered & verified** "(register)" straight away, even though the message says pending.
- When Protector & Care verifies the number by hand, the badge changes to **Registered & verified**. If they reject it, the program goes back to **Under umbrella** and the number is cleared. Neither sends a notification, so check this tab.
- Once ProtectorCare's copy of the official register is loaded, a daily check can also verify a pending number. Your company admins then get a "{PROGRAM} registration verified" notification.
- Each declaration is written to your organisation's audit log.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load registration. Refresh to retry." | The tab couldn't read your organisation's declarations. | Refresh the page. If it keeps happening, contact ProtectorCare support. |
| "subcontractor_cannot_register: this workspace belongs to a PRTCAS subcontractor, which operates under PRTCAS and cannot claim on its own." | Your workspace belongs to a PRTCAS subcontractor, and a subcontractor can't be registered while it works under PRTCAS. | If your business is now registered, use **We're now registered** in **Registration — leave PRTCAS** on the same tab. |

### Rules behind it
- Only company admins and platform admins can declare; anyone else is refused by the server. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"ELSIF public.has_role(v_uid,'company_admin'::app_role) THEN"`
- A registered declaration needs a number. **Save** stays greyed out until the box has text, and the server refuses a blank number. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"a registration number is required for a registered provider"`
- A company admin's registered declaration is verified at once only when the number matches a currently registered provider in the register ProtectorCare holds. Otherwise it waits for Protector & Care, and you stay under the umbrella meanwhile. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_method := 'register_auto';"`
- A platform admin's declaration is trusted and verified immediately. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_method := 'platform_admin';"`
- Every save replaces the whole declaration, including whether it is verified. Saving a verified registration again, even unchanged, makes it pending again unless the register matches it (NEW-staff-admin-setup-101). — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"verified_at = EXCLUDED.verified_at"`
- A pending declaration notifies your company admins and Protector & Care's platform admins. Saving the same status and number again notifies no one. — *Source:* `supabase/migrations/20260814120000_registration_workflow_operability.sql` · `"registration submitted for verification"` ; `supabase/migrations/20260814120000_registration_workflow_operability.sql` · `"and NEW.registration_number is not distinct from OLD.registration_number then"`
- When Protector & Care rejects a declaration, the program is set to not registered and the number is removed. — *Source:* `supabase/migrations/20260802100000_provider_register_lookup.sql` · `"SET status = 'unregistered', registration_number = NULL"`
- Each declaration is logged with who made it, the program and the number. — *Source:* `src/components/admin/TenantRegistrationPanel.tsx` · `"declared_under_umbrella"`
- The set-up wizard records the answer to its registration question for the program you chose. — *Source:* `src/components/OnboardingWizard.tsx` · `"Record the registration declaration for the chosen program."`
- A PRTCAS subcontractor's workspace can only be declared not registered. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"if new.status is distinct from 'unregistered' then"`

### Related
- [Check whether you can claim directly yet](#check-whether-you-can-claim-directly-yet)
- [Add a non-registered provider as a PRTCAS subcontractor](#add-a-non-registered-provider-as-a-prtcas-subcontractor)
- [PRTCAS](../../_glossary.md#prtcas) in the glossary

### Help guide
```help-guide
id: declare-registration
version: 1
keywords: [registered provider, registration, umbrella, claim directly, ndis number, ndis registration number, approved provider number, aged care registration, pending verification, not declared]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /admin?tab=registration
lead: Declaring Registered doesn't unlock claiming by itself. The number has to be verified first.
checks:
  - file: src/lib/modules.ts
    text: 'id: "admin", name: "Admin"'
```

## Check whether you can claim directly yet

### What it's for
See what your registration status means for claiming: whether you can build and submit claims yourself, or are still waiting.
A pending declaration is treated like not registered until it is verified.

### Who can do this
- Company admins and platform admins read the badges on the Registration tab.
- Managers can't open the Admin page. They see the same status as a banner on the NDIS **Claims** and
  **SaH Claims** tabs of Client Management.

### Before you start
Nothing is needed.

### Where
| You are | How to get there |
|---|---|
| Company admin | Ctrl/Cmd+K → **Navigation** → **Admin** → **Registration** tab |
| Platform admin | Ctrl/Cmd+K → **Navigation** → **Admin** → **Registration** tab |

Page: `/admin?tab=registration` · Tab: **Registration** (`?tab=registration`)

### Steps
1. Press Ctrl/Cmd+K and choose **Admin** under **Navigation**.
2. Open the **Registration** tab. `→ /admin?tab=registration`
3. In **Provider registration**, read the badge next to **NDIS** and the badge next to **Aged Care**.

### What you see after
- **Registered & verified** — you can build and submit claims for that program yourself.
- **Registered — pending verification** — you can't claim that program directly yet. The claims tab shows "Your {program} registration is pending Protector & Care verification." and its claim buttons stay greyed out.
- **Under umbrella** — you aren't registered for that program, so you can't claim it directly. The claims tab shows "Your organisation isn't {program}-registered — you can't claim {program} directly."
- **Not declared** — you can't claim that program directly until you declare. The claims tab shows "Registration not declared for {program}." with an **Admin → Registration** link.
- Until you're verified, **Bulk Claim CSV** and the button that submits selected claims stay greyed out on the NDIS **Claims** tab, and **Build claims** stays greyed out on the **SaH Claims** tab.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This organisation is not a verified {program} provider — {program} claims must be lodged through your umbrella provider, not directly." | A claim was created (for example with **New Claim**) before your registration was verified, and the database refused it. The program shows as `ndis` or `aged_care`. | Check your declaration on the **Registration** tab and wait until it reads **Registered & verified**. |
| "{PROGRAM} registration needs review" | A notification: the daily register check could no longer match your verified number to an active entry in the official register. The program is back to **Registered — pending verification**, so you can't claim it directly. | Open the **Registration** tab with Ctrl/Cmd+K → **Admin**; the notification's link opens Settings instead (NEW-staff-admin-setup-102). If the number is wrong, click **Update** and save the right one. If it is right, contact ProtectorCare support. |

### Rules behind it
- Only a registered declaration that has been verified lets an organisation claim directly. — *Source:* `supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql` · `"AND status = 'registered' AND verified_at IS NOT NULL"`
- With no declaration at all, you can't claim directly: the check fails closed. — *Source:* `supabase/migrations/20260802100000_provider_register_lookup.sql` · `"'can_claim_directly', false, 'verification_pending', false"`
- The rule is enforced in the database, not only on screen: a direct NDIS or aged-care claim is refused when it is saved. — *Source:* `supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql` · `"BEFORE INSERT ON public.ndis_claims"` ; `supabase/migrations/20260802090000_registration_verification_and_claim_gate.sql` · `"BEFORE INSERT ON public.aged_care_claims"`
- The claim buttons read the same status. — *Source:* `src/components/client-management/NDISClaimsManager.tsx` · `"draftClaims.length === 0 || !canClaimNdis"` ; `src/components/client-management/AgedCareClaimsTab.tsx` · `"unclaimedRecords.length === 0 || !canClaimAged"`
- Protector & Care can send your company admins a "registration not declared" reminder for a program your organisation runs but hasn't declared. — *Source:* `supabase/migrations/20260814120000_registration_workflow_operability.sql` · `"registration not declared"`
- Once ProtectorCare's copy of the official register is loaded, a daily job re-checks verified numbers. A number that no longer matches an active entry goes back to pending, unless Protector & Care verified it by hand. — *Source:* `supabase/migrations/20260803170000_auto_validate_provider_registrations.sql` · `"'revalidate-provider-registrations', '0 5 * * *'"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"ELSIF r.verification_method = 'manual' THEN"`

### Related
- Guide `declare-registration` · [Declare your NDIS or aged-care registration](#declare-your-ndis-or-aged-care-registration)

## Add a non-registered provider as a PRTCAS subcontractor

### What it's for
Refer a care provider that isn't NDIS or aged-care registered, so PRTCAS can onboard it as a subcontractor.
The business is held by PRTCAS, not by your organisation, and it can't provide care until PRTCAS
approves its completed onboarding.

### Who can do this
- Company admins and platform admins. The card is on the Admin page, which managers can't open
  (GAP-029).

### Before you start
- Make sure the business isn't registered for NDIS or aged care. A registered provider can't be a PRTCAS subcontractor; it signs up for its own workspace instead.
- Have the business's legal name and a contact email. The onboarding invite goes to that email address.
- The ABN is optional, but if you enter one it must be a real ABN: 11 digits that pass the ATO check.

### Where
| You are | How to get there |
|---|---|
| Company admin | Ctrl/Cmd+K → **Navigation** → **Admin** → **Registration** tab → **Add a subcontractor** |
| Platform admin | Ctrl/Cmd+K → **Navigation** → **Admin** → **Registration** tab → **Add a subcontractor** |

Page: `/admin?tab=registration` · Tab: **Registration** (`?tab=registration`)

### Steps
1. Press Ctrl/Cmd+K and choose **Admin** under **Navigation**.
2. Open the **Registration** tab. `→ /admin?tab=registration`
3. Scroll down to **Add a subcontractor**.
4. Type the business's legal name in **Legal name**.
5. Type its **Trading name** and **ABN** if you have them.
6. Type the email address of the person who will complete onboarding in **Contact email**.
7. Click **Add subcontractor**.

### What you see after
- "Added. PRTCAS will onboard them — they've been sent an invite, and you'll hear when PRTCAS approves them." — the form clears. The business is recorded under PRTCAS, with your organisation as the one that added it, and PRTCAS staff are notified.
- When PRTCAS approves or turns down the business, your organisation's managers and admins get a "Subcontractor approved by PRTCAS" or "Subcontractor not approved by PRTCAS" notification. That outcome is all your organisation is told.
- The message appears even if the invite couldn't be sent. If the contact says nothing arrived, ask ProtectorCare support: the business is still recorded, so PRTCAS can follow it up.
- When someone in PRTCAS's own organisation adds the business (a platform admin, for example), no referring organisation is recorded and neither notification is sent (NEW-staff-admin-setup-104).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That business is a registered provider (it is on the NDIS or aged care provider register), so it can't be a PRTCAS subcontractor. A registered provider signs up for its own tenancy." | The provider register that ProtectorCare holds lists the business, matched on its ABN or legal name. | Don't add it. A registered provider signs up for its own workspace. |
| "An ABN is 11 digits — this has {count}." | Shown under **ABN** while the number has the wrong length. **Add subcontractor** stays greyed out. | Fix the number, or clear the box. |
| "That ABN fails the ATO checksum — check for a mistyped or swapped digit." | The 11 digits aren't a number the ATO could have issued. **Add subcontractor** stays greyed out. | Check the ABN against the business's records, or clear the box. |
| "Only an organisation admin or manager can add a subcontractor." | Your login no longer holds an admin or manager role in an organisation. | Ask a company admin to add the business. |
| "PRTCAS isn't configured on this platform yet." | The platform has no PRTCAS organisation set up to hold subcontractors. | Contact ProtectorCare support. |
| "Your session has expired — sign in again." | Your sign-in timed out. | Sign in again and re-enter the details. |
| `could_not_refer` | The server couldn't record the business and didn't give a reason. | Try again. If it keeps happening, contact ProtectorCare support. |
| `internal_error` | Something failed on the server, and the business may not have been added. | Try again. If it keeps happening, contact ProtectorCare support. |

### Rules behind it
- Company admins, managers and platform admins of an organisation may add a subcontractor; auditor logins are refused. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"public.has_role(v_uid, 'company_admin'::app_role) or public.has_role(v_uid, 'manager'::app_role)"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"or public.has_role(v_uid, 'platform_admin'::app_role)) then"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"if public.current_user_is_auditor() then raise exception 'read_only'; end if;"`
- The business is always created under PRTCAS, never under your organisation, and your organisation is kept as the one that referred it. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"values (v_platform, 'provider', btrim(_legal_name)"`
- The business is checked against the NDIS and aged-care provider registers by ABN or legal name. A program whose register data hasn't been loaded can't be checked. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"on registration number, ABN, or normalised legal name"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"A program whose register holds no rows cannot be checked"`
- The register check runs again when the name or ABN changes, and when PRTCAS approves the business. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"and at the moment it is approved to operate"`
- The business can't be allocated clients or claim for care until its onboarding is complete and PRTCAS has approved it. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"cannot provide care services until it has completed onboarding and PRTCAS has approved it"`
- PRTCAS staff are notified of every referral from another organisation. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"'New subcontractor referral'"`
- Your organisation hears only the outcome of the onboarding. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"hears the outcome of its onboarding"`
- Sending the invite is best effort: if it fails, the business is still recorded. — *Source:* `supabase/functions/refer-subcontractor/index.ts` · `"Best-effort: the record exists for"`
- **Add subcontractor** stays greyed out until the legal name has at least 2 characters, the email looks like an email address and the ABN is blank or valid. — *Source:* `src/components/subcontractor/SubcontractorRulePanels.tsx` · `"f.legal_name.trim().length >= 2"`
- Care-provider subcontractors are non-registered and operate only under PRTCAS (business rule BR-1). — *Source:* `docs/business-rules.md` · `"Care-provider subcontractors are non-registered and operate under PRTCAS"`

### Not available
> Managers can't add a subcontractor. BR-1 says a manager may, and the server would accept one, but the card is only on the Admin page, which managers can't open. Ask a company admin to add the business. (GAP-029)

### Related
- [Declare your NDIS or aged-care registration](#declare-your-ndis-or-aged-care-registration)
- [BR-1](../../_glossary.md#br-1) and [PRTCAS](../../_glossary.md#prtcas) in the glossary

### Help guide
```help-guide
id: add-subcontractor
version: 1
keywords: [subcontractor, add provider, refer, referral, non-registered, unregistered provider, prtcas, onboard provider, add subcontractor]
roles: [platform_admin, company_admin]
modules: []
surface: desktop
route: /admin?tab=registration
checks:
  - file: src/lib/modules.ts
    text: 'id: "admin", name: "Admin"'
```

## Activate a PRODA device

### What it's for
Store your organisation's PRODA B2B device in ProtectorCare, using the one-time Device Activation Code from the PRODA web app.
It does not send claims anywhere (see Not available below).

### Who can do this
- Company admins and platform admins. The Admin page admits only these roles, and the activation
  service checks the role again.

### Before you start
- Register the device in the PRODA web app first and note its **Device Activation Code**. The panel says the code works once and expires in 7 days for production (30 days for vendor test).
- Have your **PRODA Organisation ID (RA)**, the device name exactly as it is registered in PRODA, and the **OAuth client_id**.
- An expired or locked device needs a new **Device Activation Code**, used with the same device name.

### Where
| You are | How to get there |
|---|---|
| Company admin | Ctrl/Cmd+K → **Navigation** → **Admin** → **PRODA** tab |
| Platform admin | Ctrl/Cmd+K → **Navigation** → **Admin** → **PRODA** tab |

Page: `/admin?tab=proda` · Tab: **PRODA** (`?tab=proda`)

### Steps
1. Press Ctrl/Cmd+K and choose **Admin** under **Navigation**.
2. Open the **PRODA** tab. `→ /admin?tab=proda`
3. Click **Activate device**.
4. In **Environment**, choose **Production**, or **Vendor test** for a test device.
5. Type your **PRODA Organisation ID (RA)**, which is numbers only.
6. Type the **Device name** exactly as it is registered in PRODA.
7. Type the **OAuth client_id**.
8. Type the 10-character **Device Activation Code**.
9. Click **Activate**.

### What you see after
- "Device activated in PRODA" — the device appears under **Configured devices** as **Active**, with how long is left in **Key expires in** and **Device expires in**.
- **Rotate now** on an **Active** row replaces its signing key, and you see "Signing key rotated".
- If a device shows **Expired** or **Locked**, **Manual reactivation required** appears: request a new code in the PRODA web app, then activate again with the same device name.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Edge Function returned a non-2xx status code" | The activation was refused or failed. This screen doesn't show the reason (NEW-staff-admin-setup-103). After you refresh the page, the device is listed as **Pending**, **Expired** or **Locked**. | Look in **Recent PRODA activity** for an *activate failed* row and its PRODA code. A code works only once, so get a new one in the PRODA web app before you try again. |
| `device_expired` or `key_already_expired` | **Rotate now** found that the device or its signing key had already expired, so it can't be rotated. After you refresh the page, the device shows **Expired**. | Request a new **Device Activation Code** in the PRODA web app, then activate again with the same device name. |
| `token_exchange`, `refresh_call`, `no_old_key` or `store_new_key`, sometimes after a PRODA code | **Rotate now** failed at that step. | Look in **Recent PRODA activity** for the *refresh failed* row. Try again later, and contact ProtectorCare support if it keeps failing. |

### Rules behind it
- Activation makes a new key pair, stores the private key encrypted, then sends the public key and the code to PRODA. Every attempt is logged in Recent PRODA activity. — *Source:* `supabase/functions/proda-activate-device/index.ts` · `"Generates a fresh 2048-bit RSA keypair."` ; `supabase/functions/proda-activate-device/index.ts` · `"activate_attempted"`
- Only company admins and platform admins can activate a device; the service refuses other roles. — *Source:* `supabase/functions/proda-activate-device/index.ts` · `"Insufficient role"`
- **Activate** stays greyed out until the organisation ID is numbers only, the device name is 1 to 40 letters, numbers, dashes or underscores, the client_id is filled in and the code is 10 letters or numbers. — *Source:* `src/components/admin/ProdaSetupPanel.tsx` · `"/^[A-Za-z0-9]{10}$/.test(dac.trim())"`
- There is one device row per environment and device name; activating the same name again replaces that row. — *Source:* `supabase/functions/proda-activate-device/index.ts` · `"tenant_id,environment,device_name"`
- Signing keys are refreshed by a scheduled job once a day, although the panel says every 6 hours. — *Source:* `supabase/migrations/20260807103000_fix_rate_watch_and_proda_crons.sql` · `"perform cron.schedule('proda-refresh-keys', '30 18 * * *'"`
- **Rotate now** works only on an **Active** row. — *Source:* `src/components/admin/ProdaSetupPanel.tsx` · `"disabled={c.status !== "active" || refreshMutation.isPending}"`

### Not available
> Activating a device doesn't make ProtectorCare lodge claims through PRODA. The panel says the device is for "NDIS claim submission", but direct PRODA lodgement isn't built; the NDIS claims tab says "Lodge via Bulk Claim CSV in myplace — direct PRODA submission isn't available yet." It needs Services Australia software-vendor registration, which isn't in place. Use **Bulk Claim CSV** on the NDIS **Claims** tab and upload the file in myplace. (GAP-027)

### Related
- [Check whether you can claim directly yet](#check-whether-you-can-claim-directly-yet)
- [PRODA](../../_glossary.md#proda) in the glossary
- [PRODA B2B implementation notes](../../../proda-setup.md), for engineers
