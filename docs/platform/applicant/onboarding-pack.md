---
title: Your onboarding pack
personas: [applicant]
roles: []
modules: []
routes: [/entity, /login, /dashboard, /provider-portal]
sources:
  - src/components/entities/OnboardingForm.tsx
  - src/pages/EntityPortal.tsx
  - src/pages/SignDocument.tsx
  - supabase/functions/start-agreement-esign/index.ts
  - supabase/functions/usign-public/session.ts
  - supabase/functions/usign-public/sign.ts
  - supabase/functions/_shared/abn.ts
  - src/lib/subcontractor-eligibility.ts
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/components/NotificationCenter.tsx
  - src/components/help/HelpAssistant.tsx
  - src/lib/help/personas.ts
  - src/components/entities/EntityOrganisationPanel.tsx
  - src/pages/Login.tsx
  - src/pages/ProviderPortal.tsx
  - src/components/subcontractor/SubcontractorRulePanels.tsx
  - src/pages/PrtcasApprovalInbox.tsx
  - src/lib/edge-function-error.test.ts
  - supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql
  - supabase/migrations/20260721040000_subcontractor_onboarding_phase_b.sql
  - supabase/migrations/20260722020000_encrypt_entity_bank.sql
  - supabase/migrations/20260924130000_batchC_security.sql
  - supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql
  - supabase/migrations/20261002020700_subcontractor_prtcas_space.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20261029110000_restrictive_auditor_policies.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20261029150000_cross_tenant_write_ties.sql
covers: [EO-04, EO-05, EO-06, EO-07, EO-08]
gaps: [GAP-061, GAP-062, GAP-064, GAP-073, NEW-applicant-21, NEW-applicant-22, NEW-applicant-27, NEW-applicant-28, NEW-applicant-29, NEW-firms-15]
status: current
last_verified: 5a172483
---

# Your onboarding pack

Until Protector & Care approves your firm, signing in to ProtectorCare opens your onboarding pack at
`/entity`. The pack is the same for plan-management firms, support-coordination firms and care-provider
subcontractors: your business and bank details, then a list of compliance documents. There is no Submit
button. When every required item is in, the application goes to Protector & Care for review by itself.
Protector & Care is also called [PRTCAS](../_glossary.md#prtcas). Care-provider applicants see a box at
the top that explains that PRTCAS subcontractors are non-registered providers (business rule
[BR-1](../_glossary.md#br-1)). The left rail has no sections until your firm is approved.

## Fill in your business and bank details

### What it's for
Save your firm's legal details and the bank account Protector & Care pays remittances into. The details
count as one of the required items in your pack.

### Who can do this
- Any active member of the applying firm. The person who registered the firm is its owner. The server
  accepts changes only from an active member, and only while the application isn't approved, suspended
  or declined.

### Before you start
- Have your ABN, registered address and the bank account details for remittances ready.
- Plan-management and support-coordination firms: have your NDIS registration ID ready if you hold one.

### Where
| You are | How to get there |
|---|---|
| Any member of an applying firm | Sign in. ProtectorCare opens your onboarding pack. The details are in the **Business & bank details** card. |

Page: `/entity`

### Steps
1. Sign in. ProtectorCare opens your onboarding pack. `→ /entity`
2. In **Business & bank details**, fill in **Legal name**, **ABN**, **Contact email** and **Registered address**. **Trading name** is optional.
3. Plan-management and support-coordination firms only: fill in **NDIS registration ID** if you have one.
4. Under **Bank account (for remittance)**, fill in **Account name**, **BSB** and **Account number**.
5. Click **Save details**.

### What you see after
- "Details saved" — your details are stored. A green tick appears next to **Business & bank details** once every required box is filled and the ABN is valid.
- The line under the progress bar, "{done} of {total} required items complete", counts the details as one item.
- If this save completes the pack, the badge next to your firm's name changes to **Submitted — under review**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "An ABN is 11 digits — this has {count}." | The ABN box doesn't hold 11 digits. **Save details** is greyed out. | Type the full 11-digit ABN. Spaces and hyphens are fine. |
| "That ABN fails the ATO checksum — check for a mistyped or swapped digit." | The 11 digits can't be a real ABN. **Save details** is greyed out. | Check the ABN against your ABN registration and retype it. |
| "onboarding is closed for this entity" | Protector & Care approved or declined your application after you opened the page. | Refresh the page to see the current status. |
| "not a member of this entity" | Your login is no longer an active member of the firm. | Contact Protector & Care. |
| "subcontractor_registered_provider: the {register} provider register lists this business (matched on {field}), so it cannot be a PRTCAS subcontractor. A registered provider chooses a plan and signs up for its own tenancy." | Care-provider applicants only. The ABN or legal name you saved matches a business on the NDIS or aged care provider register. A registered provider can't be a PRTCAS subcontractor. | Check the ABN and legal name. If your business is registered, it signs up for its own ProtectorCare tenancy instead. If you think the match is wrong, contact Protector & Care. |

### Rules behind it
- Changes are refused unless you are an active member of the firm, and once the application is approved, suspended or declined. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"if v_status in ('active','suspended','rejected') then raise exception 'onboarding is closed for this entity'; end if;"`
- For the application to go to review, the legal name, ABN, registered address, contact email, account name, BSB and account number must all be saved. Trading name and NDIS registration ID are not needed. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"select (legal_name is not null and abn is not null and registered_address is not null and contact_email is not null"`
- The ABN is checked against the ATO checksum in your browser and again by the database. A missing ABN doesn't stop you saving the rest, but the pack can't be submitted without one. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"const abnProblem = describeAbnProblem(f.abn, { required: false });"` ; `supabase/migrations/20260924130000_batchC_security.sql` · `"check (abn is null or public.is_valid_abn(abn)) not valid;"`
- The ABN is saved as digits only, without spaces or hyphens. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"abn: normalizeAbn(f.abn)"`
- Emptying a box and saving keeps the value saved before (except **Trading name** and **NDIS registration ID**). To correct a value, type the right one. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"coalesce(nullif(_fields->>'legal_name',''),"`
- The bank account number is encrypted when it is saved, and no plain copy is kept. Protector & Care staff who open it are logged. — *Source:* `supabase/migrations/20260722020000_encrypt_entity_bank.sql` · `"NEW.bank_account_number := NULL;"` ; `supabase/migrations/20260722020000_encrypt_entity_bank.sql` · `"'entity_bank_decrypt'"`
- Care-provider applicants have no NDIS registration ID box: a PRTCAS subcontractor is never registered (BR-1). — *Source:* `src/components/entities/OnboardingForm.tsx` · `"{!isProvider && <Field label="NDIS registration ID""` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"ndis_registration_id = case when v_type = 'provider' then null"`
- For care-provider applicants, a new ABN or legal name is checked against the NDIS and aged care provider registers when it is saved. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"v_screen := public.provider_register_screen(new.abn, new.legal_name, null);"`

### Not available
> The onboarding form closes once your firm is approved. After that, owners and admins of a plan-management or support-coordination firm can still change the trading name, contact email and registered address under **Contact details** on **Organisation** (see [Update your business contact details](../firms/organisation-and-team.md#update-your-business-contact-details)). The legal name, ABN, bank details and NDIS registration ID can only be changed by Protector & Care. A plan-management firm approved without an NDIS registration ID can't add one later in ProtectorCare, so enter it before approval, or contact Protector & Care. (GAP-061)

### Related
- [Upload your compliance documents](#upload-your-compliance-documents)
- [Check where your application is up to](#check-where-your-application-is-up-to)

## Upload your compliance documents

### What it's for
Add each document Protector & Care needs to check your firm, with its reference number and dates. The
list of documents depends on your firm type.

### Who can do this
- Any active member of the applying firm. Among applicants, only active members of the firm can save or
  read its documents. Protector & Care's managers and admins can also open them to review your
  application. The rows are read-only once the application is approved, suspended or declined.

### Before you start
- Have each document as a PDF, PNG, JPG or WEBP file.
- Have the statutory declaration witnessed by a third party, then scan or photograph the signed copy.
- Check which documents your firm type needs:

| Document | Plan management | Support coordination | Care provider (subcontractor) | Asks for an expiry date |
|---|---|---|---|---|
| **Public liability insurance** | Required | Required | Required | Yes |
| **Professional indemnity insurance** | Required | Required | Optional | Yes |
| **Police check** | Required | Required | Required | No |
| **NDIS Worker Screening Check** | Required | Required | Required | Yes |
| **Statutory declaration (witnessed)** | Required | Required | Required | No |
| **Subcontractor agreement** | Required | Required | Required | No |
| **Conflict-of-interest declaration** | Required | Required | Optional | No |

### Where
| You are | How to get there |
|---|---|
| Any member of an applying firm | Sign in. In your onboarding pack, scroll to the **Compliance documents** card. |

Page: `/entity`

### Steps
1. Sign in and scroll to **Compliance documents**. `→ /entity`
2. On a document's row, type the document's number in **Reference #**.
3. Choose the **Issued** date.
4. If the row has an **Expires** box, choose the expiry date.
5. Click **Upload** (or **Replace**, if a file is already saved) and choose the file.
6. Click **Save** on that row.
7. Repeat for each document in your list.

### What you see after
- "{document} saved" — the file and its details are stored. The row's dot turns into a green tick once a file is saved and its expiry date hasn't passed.
- Documents you don't have to provide carry an **optional** badge.
- After Protector & Care checks a document, its row shows **verified** or **rejected**. A row whose expiry date has passed shows **expired** and doesn't count until you replace it.
- When the last required item is in, the badge next to your firm's name changes to **Submitted — under review**.

### If something goes wrong
**Save** stays greyed out on a new row until you choose a file. If saving fails, the message from file
storage or the database appears as it is in a red pop-up, and nothing on that row is saved. Check the
file, then try again. If it keeps failing, contact Protector & Care.

### Rules behind it
- A required document counts when it has been saved and its expiry date is empty or not yet passed. Protector & Care doesn't have to verify it first, and a document marked rejected still counts until you replace it. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"and (d.expires_at is null or d.expires_at >= current_date))"`
- Every **Save** marks the document as waiting for review again, even if you only changed the reference number, so a **verified** badge goes until Protector & Care checks it again. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"status: "pending", uploaded_at: new Date().toISOString()"`
- Files go to private storage, in a folder for your firm. Your firm's active members and Protector & Care's managers and admins can open them. — *Source:* `supabase/migrations/20260721040000_subcontractor_onboarding_phase_b.sql` · `"subdocs_member_rw"` ; `supabase/migrations/20260721040000_subcontractor_onboarding_phase_b.sql` · `"subdocs_staff_read"`
- The file picker accepts PDF, PNG, JPG, JPEG and WEBP files. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"accept=".pdf,.png,.jpg,.jpeg,.webp""`
- The list of documents for each firm type is fixed by ProtectorCare and can't be changed from the app. — *Source:* `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','professional_indemnity_insurance','Professional indemnity insurance',false,true,20),"` ; `supabase/migrations/20261029110000_restrictive_auditor_policies.sql` · `"revoke insert, update, delete on public.subcontractor_requirements from public, anon, authenticated;"`
- The statutory declaration must be witnessed by a third party and uploaded as a signed copy. Flagged for domain review (D8). — *Source:* `src/components/entities/OnboardingForm.tsx` · `"the statutory declaration must be witnessed by a third party and uploaded as a signed copy"`

### Not available
> A document saved without an **Expires** date counts as current for good, and a document Protector & Care marked **rejected** still counts towards your submission until you replace it. Fill in **Expires** wherever the row has it, and replace any rejected document (NEW-applicant-27).

### Related
- [Provide the signed subcontractor agreement](#provide-the-signed-subcontractor-agreement)
- [Respond when Protector & Care asks for changes](#respond-when-protector--care-asks-for-changes)

## Provide the signed subcontractor agreement

### What it's for
Add a signed copy of Protector & Care's subcontractor agreement to your pack. Every firm type needs it
before the application can go to review.

### Who can do this
- Any active member of the applying firm, while the pack can be changed.

### Before you start
- Have a signed copy of the subcontractor agreement as a PDF, PNG, JPG or WEBP file. **E-sign** doesn't work yet, so if you don't have a copy of the agreement, ask Protector & Care for one (see Not available).

### Where
| You are | How to get there |
|---|---|
| Any member of an applying firm | Sign in. In your onboarding pack, scroll to the **Compliance documents** card and find the **Subcontractor agreement** row. |

Page: `/entity`

### Steps
1. Sign in and scroll to **Compliance documents**. `→ /entity`
2. On the **Subcontractor agreement** row, click **Upload** (or **Replace**, if a file is already saved) and choose the signed copy.
3. Click **Save** on that row.

### What you see after
- "{document} saved" — the signed copy is stored, and the row's dot turns into a green tick.
- After Protector & Care checks it, the row shows **verified** or **rejected**.
- If the agreement was the last required item, the badge next to your firm's name changes to **Submitted — under review**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Could not load this document." | You clicked **E-sign**. The signing tab can't open the agreement that **E-sign** prepares, so this shows every time, whatever the link. | Close the signing tab. Upload a signed copy on the **Subcontractor agreement** row instead, then click **Save**. |
| "Edge Function returned a non-2xx status code" | You clicked **E-sign** and ProtectorCare refused to prepare the agreement, for example because you aren't the firm's owner or an admin, or no contact email is saved. | Upload a signed copy on the **Subcontractor agreement** row instead, then click **Save**. |

**Save** stays greyed out until you choose a file. If saving fails, the message from file storage or the
database appears as it is in a red pop-up. Check the file, then try again.

### Rules behind it
- The agreement is a required document for plan-management, support-coordination and care-provider firms alike. — *Source:* `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('plan_management','subcontractor_agreement','Subcontractor agreement',true,false,60),"` ; `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','subcontractor_agreement','Subcontractor agreement',true,false,60),"`
- The **Subcontractor agreement** row has **Upload** like every other document, so a saved signed copy counts like any other document. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"doc?.file_path ? "Replace" : "Upload""`
- The signing page opens only a document kept in the signing envelope's own folder. **E-sign** saves the agreement it prepares in a different folder, so the signing page refuses it. — *Source:* `supabase/functions/usign-public/session.ts` · `"if (!usignPathInEnvelope(envelope.source_document_path, envelope)) return json({ error: "bad_document_path" }, 500);"` ; `supabase/functions/start-agreement-esign/index.ts` · `"agreements/${entityId}-${Date.now()}.pdf"`
- The signing page shows the same message for every refusal. — *Source:* `src/pages/SignDocument.tsx` · `"if (fnErr) { setError("Could not load this document."); return; }"`
- Only an active owner or admin of the firm can start **E-sign**, and a contact email must be saved first. — *Source:* `supabase/functions/start-agreement-esign/index.ts` · `"if (!mem || !["owner", "admin"].includes(mem.role)) return json(403, { error: "Only the business owner can sign the agreement" });"` ; `supabase/functions/start-agreement-esign/index.ts` · `"if (!signerEmail) return json(400, { error: "Add a contact email before signing" });"`

### Not available
> **E-sign** on the **Subcontractor agreement** row doesn't work yet. It shows "Opening the agreement to sign — complete it in the new tab, then refresh.", but the signing tab can't load the agreement and shows only "Could not load this document.", although the note under the documents says the agreement can be signed electronically. ProtectorCare has no other copy of the agreement for you to download: ask Protector & Care for one, sign it and upload it (NEW-applicant-28).
>
> The signing tab has no link back to your onboarding pack. Close it and go back to the onboarding tab yourself (GAP-073).
>
> When ProtectorCare refuses to prepare the agreement, the reason isn't shown: you see only "Edge Function returned a non-2xx status code" (NEW-applicant-21). The signing page shows "Could not load this document." whatever the reason (NEW-applicant-22).

### Related
- [Upload your compliance documents](#upload-your-compliance-documents)

## Check where your application is up to

### What it's for
See whether your pack is complete, whether Protector & Care has it, and what it decided. The badge
next to your firm's name and the progress bar show this.

### Who can do this
- Any member of the applying firm. `/entity` shows the pack to members of every firm that isn't approved
  yet, including declined and suspended firms (read-only).

### Before you start
Nothing is needed. Your application status shows as soon as you sign in.

### Where
| You are | How to get there |
|---|---|
| Any member of an applying firm | Sign in. The badge is next to your firm's name at the top of the pack. Messages from Protector & Care are under the bell (**Notifications**). |

Page: `/entity`

### Steps
1. Sign in. ProtectorCare opens your onboarding pack. `→ /entity`
2. Read the badge next to your firm's name at the top of the pack.
3. Read the line under the progress bar to see how many required items are complete.
4. Click the bell (**Notifications**) to read messages from Protector & Care about your application.

### What you see after
- **Not started** — your firm is registered, and nobody has clicked **Save details** yet. Saving documents alone doesn't change this badge.
- **In progress** — the business details have been saved, and at least one required item is still missing or past its expiry date.
- **Submitted — under review** — every required item is in and Protector & Care has the application. The pack shows "Submitted — Protector & Care is reviewing your application. You can still update information here until it's approved."
- **Changes requested** — Protector & Care sent the application back with a note. See [Respond when Protector & Care asks for changes](#respond-when-protector--care-asks-for-changes).
- **Rejected** — the application was declined. The notification "Application declined" carries Protector & Care's reason, and the pack is read-only.
- **Suspended** — your firm was approved, then suspended. The pack is read-only.
- Once your firm is approved, `/entity` no longer shows the pack. See [Start working after your firm is approved](#start-working-after-your-firm-is-approved).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{done} of {total} required items complete" with everything done, but the badge still says **In progress** | The progress bar counts what is typed on the screen, including details you haven't saved. | Click **Save details**, and **Save** on any document row you changed. |
| "Submitted — under review" for a long time | Protector & Care hasn't reviewed the application yet. Nothing more is needed from you. | Wait for a notification. If you are waiting a long time, contact Protector & Care. |

### Rules behind it
- The pack is checked again whenever details or a document are saved. The application moves to **Submitted — under review** by itself when the details and every required document are in, and back to **In progress** if a save leaves something missing. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"update public.business_entities set onboarding_status='submitted', submitted_at=coalesce(submitted_at,now()), updated_at=now()"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"update public.business_entities set onboarding_status='onboarding', submitted_at=null, updated_at=now()"`
- The badge moves from **Not started** to **In progress** only when the business details are saved. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"case when onboarding_status = 'invited' then 'onboarding' else onboarding_status end"`
- The progress line counts each required document plus your business details as one item: 8 items for plan-management and support-coordination firms, 6 for care providers. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"const totalItems = requiredReqs.length + 1; // +1 for the details block"` ; `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','conflict_of_interest','Conflict-of-interest declaration',false,false,70),"`
- Applications that are submitted, or waiting on changes, are listed in Protector & Care's approval inbox, oldest submission first. — *Source:* `src/pages/PrtcasApprovalInbox.tsx` · `".in("onboarding_status", ["submitted", "changes_requested"]).order("submitted_at", { ascending: true, nullsFirst: false });"`
- Every active member of the firm gets a notification when Protector & Care approves, asks for changes or declines. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"case _decision when 'approve' then 'Application approved' when 'request_changes' then 'Changes requested' else 'Application declined' end,"`
- A declined application is closed and the firm is suspended. Declining always carries a note of at least 5 characters. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"when 'reject' then 'suspended'"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"raise exception 'a note is required when requesting changes or rejecting';"`
- The pack is read-only for approved, suspended and declined firms. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"const readOnly = ["active", "suspended", "rejected"].includes(e.onboarding_status);"`
- Nothing re-checks a pack that is still being reviewed when a date passes: the daily expiry check looks only at approved firms. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"WHERE be.onboarding_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at >= current_date"`
- After approval, members get a "Compliance document expiring" notification when a document with an expiry date is 90, 30, 7 and 1 day(s) from expiry. When a required document's expiry date passes, the firm is suspended. The check runs daily. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_window := CASE WHEN v_days <= 1 THEN '1d' WHEN v_days <= 7 THEN '1w' WHEN v_days <= 30 THEN '1m' WHEN v_days <= 90 THEN '3m' ELSE NULL END;"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"UPDATE public.business_entities be SET onboarding_status='suspended', status='suspended', updated_at=now()"` ; `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"SELECT cron.schedule('subcontractor-doc-expiries', '0 2 * * *',"`

### Not available
> If your firm is suspended because a required document expired, the pack is read-only, so you can't upload the renewal here, and a renewed document doesn't lift the suspension by itself. Contact Protector & Care: they must approve your firm again. (GAP-062)
>
> Care-provider applicants have no help button on this page. Plan-management and support-coordination applicants can open help and use **Talk to a person**, but the assistant doesn't answer questions until the firm is approved. (GAP-064)
>
> A document whose expiry date passes while your application shows **Submitted — under review** doesn't move it back to **In progress**. Nothing checks the pack when a date passes, so the application stays with Protector & Care, expired document and all, until someone saves details or a document. Replace an expired document as soon as it expires, and click **Save** (NEW-applicant-29).

### Related
- [Respond when Protector & Care asks for changes](#respond-when-protector--care-asks-for-changes)
- [Start working after your firm is approved](#start-working-after-your-firm-is-approved)

## Respond when Protector & Care asks for changes

### What it's for
Fix what Protector & Care asked for and send the application back for review. There is no resubmit
button: saving a complete pack sends it back.

### Who can do this
- Any active member of the applying firm.

### Before you start
- Your application shows the **Changes requested** badge.
- Read the whole note before you save anything: any save of a complete pack sends it back for review.

### Where
| You are | How to get there |
|---|---|
| Any member of an applying firm | Sign in, or click the bell (**Notifications**) and open the **Changes requested** notification. |

Page: `/entity`

### Steps
1. Sign in, or open the **Changes requested** notification from the bell (**Notifications**). `→ /entity`
2. Read the note in the amber **Changes requested** box at the top of the pack.
3. To change your details, edit them in **Business & bank details** and click **Save details**.
4. To replace a document, click **Replace** on its row, choose the new file and click **Save**.
5. Check the badge next to your firm's name.

### What you see after
- "Details saved" or "{document} saved" — your change is stored.
- **Submitted — under review** — once every required item is in, the application goes back to Protector & Care by itself.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Changes requested" still shows after you save | A required item is still missing or past its expiry date. | Look for rows without a green tick, or with **expired**, and complete them. |

### Rules behind it
- Asking for changes always carries a note of at least 5 characters. The note is shown in the amber box and is the text of the notification. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"when 'request_changes' then coalesce(_notes, 'Please review and update your application.')"` ; `src/components/entities/OnboardingForm.tsx` · `"{e.onboarding_status === "changes_requested" && e.review_notes && ("`
- Any save while changes are requested checks the pack again. If every required item is in, the application goes back to review, even if the save didn't touch what the note asked about. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"if v_status not in ('invited','onboarding','submitted','changes_requested') then return; end if;"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"where id=_entity_id and onboarding_status <> 'submitted';"`
- A replaced document goes back to waiting for review. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"status: "pending", uploaded_at: new Date().toISOString()"`
- Protector & Care can still approve or decline an application while it shows **Changes requested**: it stays in their approval inbox. — *Source:* `src/pages/PrtcasApprovalInbox.tsx` · `".in("onboarding_status", ["submitted", "changes_requested"])"`

### Related
- [Fill in your business and bank details](#fill-in-your-business-and-bank-details)
- [Upload your compliance documents](#upload-your-compliance-documents)

## Start working after your firm is approved

### What it's for
Open the workspace your firm gets once Protector & Care approves it. What you get depends on your firm
type.

### Who can do this
- Owners and admins of the approved firm. For a plan-management or support-coordination firm, this is
  only for owners and admins whose login doesn't already belong to another organisation on ProtectorCare
  (see Not available). Other members of a plan-management or support-coordination firm keep signing in to
  `/entity`, which now shows the firm's workspace instead of the pack.

### Before you start
- Protector & Care has approved your application. Every member gets a notification when it does.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of an approved firm | Sign out, then sign in again. ProtectorCare opens your new home page. |

Page: `/dashboard` (plan-management and support-coordination firms) or `/provider-portal` (care-provider subcontractors)

### Steps
1. Click the bell (**Notifications**) and read **Application approved**.
2. Click **Sign out**.
3. Sign in again with the same email and password. `→ /login`
4. Care-provider subcontractors: on the **Provider Portal**, click **Open my workspace**. `→ /provider-portal`

### What you see after
- "Your ProtectorCare application is approved — your business workspace is ready. Sign in to manage your team, finances and operations." — the notification for plan-management and support-coordination firms. Owners and admins land on `/dashboard`, with the firm's sections at the top of the sidebar.
- "Your ProtectorCare application is approved — your PRTCAS space is ready. Sign in to the provider portal to see your clients and onboard new ones." — the notification for care-provider subcontractors. Owners and admins land on the **Provider Portal**, which shows **Your PRTCAS space**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Submitted — under review" after you sign in | Your firm isn't approved yet. | Wait for the **Application approved** notification. |

### Rules behind it
- Approving a plan-management or support-coordination firm creates a ProtectorCare workspace of its own. The firm's owners and admins are moved into it as company admins only if their login doesn't already belong to another organisation. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"update public.profiles set tenant_id = v_new_tenant, updated_at = now() where id = m.user_id and tenant_id is null;"` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"insert into public.user_roles (user_id, role) values (m.user_id, 'company_admin') on conflict (user_id, role) do nothing;"`
- A care-provider subcontractor gets no workspace of its own. It works in a space that PRTCAS manages (BR-1), and its owners and admins are linked to it as provider logins. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"perform public.activate_subcontractor_space(_entity_id);"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"perform public._sync_partner_role(m.user_id)"`
- Where you land after sign-in depends on your logins: company admins go to `/dashboard`, provider logins to `/provider-portal`, and firm members without either to `/entity`. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("provider")) return "/provider-portal";"` ; `src/pages/Login.tsx` · `"if (roles.includes("partner")) return "/entity";"`
- Only the firm's owners and admins move to the new workspace. Other members of a plan-management or support-coordination firm keep working at `/entity`. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"where bem.entity_id = _entity_id and bem.active and bem.role in ('owner','admin')"`

### Not available
> If the login of an owner or admin of a plan-management or support-coordination firm already belongs to another organisation on ProtectorCare (for example because you registered with an email that already had a login), approval doesn't move it into your firm's new workspace. It stays in the organisation it already belongs to and opens that organisation's dashboard. Contact Protector & Care before you start working (NEW-firms-15).

### Related
- [Check where your application is up to](#check-where-your-application-is-up-to)
