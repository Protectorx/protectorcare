---
title: Qualifications and documents
personas: [worker]
roles: []
modules: []
routes:
  - /m/profile
  - /m/profile?sec=quals
  - /m/profile?sec=docs
  - /m/today
  - /worker?tab=documents
  - /worker?tab=skills
sources:
  - src/components/mobile/MobileLayout.tsx
  - src/pages/mobile/Profile.tsx
  - src/lib/worker-profile.ts
  - supabase/functions/_shared/worker-document.ts
  - src/components/mobile/OtherDocumentUpload.tsx
  - src/lib/worker-document-upload.ts
  - src/lib/worker-readiness.ts
  - src/hooks/use-worker-readiness.ts
  - src/pages/mobile/Today.tsx
  - src/components/mobile/ReadinessCard.tsx
  - src/pages/WorkerPortal.tsx
  - src/components/worker/WorkerDocumentsTab.tsx
  - src/components/worker/RequiresOnline.tsx
  - src/components/worker/WorkerReadinessPanel.tsx
  - src/components/AppLayout.tsx
  - supabase/functions/worker-mobile-qualification-upload/index.ts
  - supabase/functions/worker-mobile-document-upload/index.ts
  - supabase/functions/compliance-expiry-reminders/index.ts
  - supabase/migrations/20260505135048_7aae98c8-df8b-4468-854a-d608614057a3.sql
  - supabase/migrations/20260926140000_worker_mobile_app.sql
  - supabase/migrations/20260929020200_qualification_expiry_reminders.sql
  - supabase/migrations/20260930030000_worker_onboarding_readiness.sql
  - supabase/migrations/20261002040300_worker_documents_bucket.sql
  - supabase/migrations/20261029151000_storage_and_audit_ties.sql
covers: [W12, W13, W34]
gaps: [GAP-049, GAP-050, NEW-worker-15, NEW-worker-22, NEW-worker-23, NEW-worker-24, NEW-worker-25, NEW-worker-26, NEW-worker-51]
status: current
last_verified: 444becf
---

# Qualifications and documents

Your organisation keeps your qualifications (first aid, CPR, police check, worker screening and the like)
and other documents (licence, car insurance, rego, visa, signed contract) on your employee record, and a
manager checks each one. You send them from the worker app on your phone: **Profile** → **Qualifications**
for certificates, **Profile** → **Other documents** for everything else. The app reads the dates from what
you upload, shows what is expiring, and reminds you on **Today** when a qualification is close to expiry.
The web Worker Portal is different: its **Documents** tab is a private folder that doesn't count towards
your compliance, and its **My Skills** tab shows a separate list kept by the office.

> Not available: the web Worker Portal can't upload a qualification, and a file stored on its **Documents** tab isn't added to your qualifications or compliance documents. Use the worker app for anything your manager needs to check. (GAP-049, GAP-050)

## Upload a renewed qualification from your phone

### What it's for
Send the renewed certificate for a qualification that is already on your file, so your record shows the
new copy and its new expiry date. Use it when a qualification is expiring or has expired.

### Who can do this
- A worker signed in to the worker app on their phone. Each upload carries your app session, and the
  server checks that the qualification is yours before it saves anything.

### Before you start
- You need a connection. The file goes straight to the server; it isn't saved on the phone to send later.
- Have the certificate as a PDF or a photo (JPG, PNG or HEIC), no bigger than 10 MB.
- The qualification must already be listed under **Qualifications**. If it isn't, add it instead (see the next task).

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **Qualifications**, or tap the **My compliance** card at the top of **Profile** |
| Worker with a reminder | **Today** → **Upload renewal** on the **AI document watch** card |
| Worker before their first shift | **Today** → **Upload** next to **Screening & compliance documents** |

Page: `/m/profile?sec=quals`

### Steps
1. Tap **Profile** at the bottom of the screen. `→ /m/profile`
2. Tap **Qualifications**. `→ /m/profile?sec=quals`
3. Tap **Upload** at the top right.
4. If you have more than one qualification, tap the one you are renewing under **Which document is this?**.
5. Choose the PDF or photo of the renewed certificate.

### What you see after
- "Uploading and reading the document…" — the file is on its way, and the app is reading the dates from it.
- "Filed to your record — read expiry {date}. Your manager ticks it off." — the file is saved and the app read the expiry date. A **↳ AI read from upload** line appears under the qualification, tagged **Awaiting manager check** until a manager ticks it off, then **Verified**.
- "Filed to your record — your manager checks the details." — the file is saved, but no expiry date was read from it, so the expiry date on your record stays as it was. If nothing at all could be read, your managers aren't notified either, so tell your manager you've uploaded a renewal.
- Each qualification is tagged by its expiry date: **Valid**, **Expiring** (90 days or less), the number of days left (31 days or less), **Expired**, or **Upload needed** when no file is on record.
- The **My compliance** card sums them up, for example "{valid} valid · {expiring} expiring · {action} action needed".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "File too large — max 10MB" | The file is bigger than 10 MB. | Use a smaller file, for example a PDF scan or a lower-resolution photo. |
| "Use a PDF or a photo (JPG, PNG, HEIC)" | The file is another type, such as a Word document. | Save or scan the certificate as a PDF, or take a photo of it. |
| "Qualification not found or not yours" | The qualification is no longer on your file. | Go back to **Qualifications**, check the list, and add the qualification if it is missing. |
| "Upload failed" | The file couldn't be stored. | Try again. If it keeps failing, tell your manager. |
| "Invalid or expired session" | Your sign-in on this phone has ended. | Sign in to the worker app again, then upload the file again. |

### Rules behind it
- The phone and the server both accept only PDF, JPG, PNG and HEIC files up to 10 MB. — *Source:* `src/pages/mobile/Profile.tsx` · `"const ALLOWED = ["application/pdf", "image/jpeg", "image/png", "image/heic", "image/heif"];"` ; `supabase/functions/worker-mobile-qualification-upload/index.ts` · `"const MAX = 10 * 1024 * 1024"`
- With one qualification on file, **Upload** opens the file picker for it straight away; with none, it opens the form to add one. — *Source:* `src/pages/mobile/Profile.tsx` · `"if (!pick) { setEditing("addqual"); return; }"`
- The new file replaces the old one in your folder. — *Source:* `supabase/functions/worker-mobile-qualification-upload/index.ts` · `"If there was a previous file, remove it"`
- Reading the certificate is best effort, and only files up to 6 MB are read. The upload stands even when nothing can be read. — *Source:* `supabase/functions/worker-mobile-qualification-upload/index.ts` · `"buf.length <= 6 * 1024 * 1024"` ; `supabase/functions/worker-mobile-qualification-upload/index.ts` · `"Best-effort: the upload stands even when nothing can read it"`
- When the certificate is read, any earlier manager tick is cleared, your managers get a "Certificate uploaded" notification to check it, and a read expiry date replaces the one on file only if it is later. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"(expiry_date is null or v_exp > expiry_date)"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"verified_by = null, verified_at = null"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'Certificate uploaded'"`
- The read result is saved, and managers are told, only when the certificate could be read. — *Source:* `supabase/functions/worker-mobile-qualification-upload/index.ts` · `"await admin.rpc('worker_mobile_set_qualification_ai_read'"`
- The upload goes straight to the server; uploads aren't queued while you are offline. — *Source:* `src/pages/mobile/Profile.tsx` · `"/functions/v1/worker-mobile-qualification-upload"`

### Not available
> The **Qualifications** screen says your coordinator is notified automatically. When nothing can be read from the file, no manager is notified, an earlier manager tick stays on the new file, and the expiry date on your record doesn't change. Tell your manager you've uploaded a renewal. (NEW-worker-22)

### Related
- Guide `mobile-upload-qualification` (the hand-written in-app guide for this task)
- [Add a qualification that isn't on your file](#add-a-qualification-that-isnt-on-your-file)
- [Act on a qualification expiry reminder](#act-on-a-qualification-expiry-reminder)
- [Check what you still need before your first shift](before-your-first-shift.md#check-what-you-still-need-before-your-first-shift)

## Add a qualification that isn't on your file

### What it's for
Add a certificate your organisation hasn't recorded for you yet, with its expiry date and a copy of the
certificate. Your manager then checks it.

### Who can do this
- A worker signed in to the worker app on their phone.

### Before you start
- You need a connection.
- Have the expiry date shown on the certificate. It can't be added without one.
- Have the certificate as a PDF or a photo (JPG, PNG or HEIC), no bigger than 10 MB.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **Qualifications** → **+ Add a qualification that isn't listed** |

Page: `/m/profile?sec=quals`

### Steps
1. Tap **Profile** at the bottom of the screen. `→ /m/profile`
2. Tap **Qualifications**. `→ /m/profile?sec=quals`
3. Tap **+ Add a qualification that isn't listed** below the list.
4. In **Qualification**, choose the kind of certificate.
5. In **Expiry date**, enter the expiry date shown on the certificate.
6. If the certificate has a number, type it in **Certificate number (optional)**.
7. In **Certificate file**, choose the PDF or photo.
8. Tap **Add and upload**.

### What you see after
- The button shows **Adding…** while the qualification is added. Then the file uploads, with the same messages as a renewal: "Uploading and reading the document…", then "Filed to your record — read expiry {date}. Your manager ticks it off." or "Filed to your record — your manager checks the details."
- The qualification appears under **Qualifications**. Your managers get a notification that you added it, and it waits for a manager to tick it off.
- If the qualification was added but the file didn't upload, it stays on your file tagged **Upload needed**. Tap **Upload** to send the file again.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter the expiry date shown on the certificate." | The expiry date is more than 10 years in the past or too far in the future. | Check the date on the certificate and enter it again. |
| "That qualification is already on your file — upload the renewal against it instead." | This kind of qualification is already listed for you. | Tap **Cancel**, then tap **Upload** and send the file for the qualification that is already listed. |
| "Choose the kind of qualification." | The kind you chose wasn't recognised. | Choose the kind again from the **Qualification** list. |
| "File too large — max 10MB" | The file is bigger than 10 MB. | Use a smaller file. |
| "Use a PDF or a photo (JPG, PNG, HEIC)" | The file is another type. | Save or scan the certificate as a PDF, or take a photo of it. |
| "Invalid or expired session" | Your sign-in on this phone has ended. | Sign in to the worker app again and add the qualification again. |

### Rules behind it
- **Add and upload** stays greyed out until you have chosen a kind, an expiry date and a file. — *Source:* `src/pages/mobile/Profile.tsx` · `"disabled={addQual.isPending || upload.isPending || !nq.type || !nq.expiry || !nq.file}"`
- The **Qualification** list leaves out kinds already on your file, and the server refuses a second one of the same kind. — *Source:* `src/pages/mobile/Profile.tsx` · `"QUAL_OPTIONS.filter(([k]) => !p.qualifications.some((q) => q.type === k))"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"raise exception 'qualification_exists'"`
- The expiry date must be no more than 10 years in the past. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"_expiry_date < v_today - 3650"`
- The qualification is added first and the file is uploaded against it straight after. — *Source:* `src/pages/mobile/Profile.tsx` · `"onSuccess: (id) => { upload.mutate({ qualId: id, f });"`
- Adding one notes it as added by you and tells your managers to tick it off. — *Source:* `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'Added by the worker from the app'"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'Qualification added'"`

### Related
- [Upload a renewed qualification from your phone](#upload-a-renewed-qualification-from-your-phone)

## Upload a licence, insurance, visa or contract

### What it's for
Send a driver's licence, car insurance, rego, visa or signed contract from your phone to your employee
record. Your manager is notified and checks the details.

### Who can do this
- A worker signed in to the worker app on their phone.

### Before you start
- You need a connection. The upload isn't saved on the phone to send later.
- Have the document as a PDF, JPG or PNG, no bigger than 10 MB. HEIC photos aren't accepted here: on an iPhone, choose Most Compatible for photos.
- Certificates such as first aid or a police check go under **Qualifications**, not here.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Profile** → **Other documents** → **Upload** |

Page: `/m/profile?sec=docs`

### Steps
1. Tap **Profile** at the bottom of the screen. `→ /m/profile`
2. Tap **Other documents**. `→ /m/profile?sec=docs`
3. Tap **Upload** at the top right.
4. In **What is it?**, choose **Driver's licence**, **Car insurance**, **Vehicle registration**, **Visa / work rights**, **Signed contract** or **Other document**.
5. Check or type the **Name** (at least 2 characters). The app fills it in from the kind or the file name.
6. If the document has an expiry date, enter it in **Expiry date (if it has one)**.
7. In **File (PDF, JPG or PNG, up to 10 MB)**, choose the file.
8. Tap **Upload** at the bottom of the form.

### What you see after
- While it sends, a bar shows "Uploading… {percent}%", then "Checking and filing…".
- "Filed to your record (expires {date}) — your manager checks the details." or "Filed to your record — your manager checks the details." — the document is saved and your managers are notified.
- It appears under **Other documents** tagged **Awaiting manager check** until a manager ticks it off, then **Checked**. Past its expiry date it is tagged **Expired**.
- If you left the expiry date empty, the app tries to read it from the file.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That file is empty." | The file has nothing in it. | Choose the file again, or export it again. |
| "File too large — max 10 MB." | The file is bigger than 10 MB. | Use a smaller file. |
| "Use a PDF, JPG or PNG. On iPhone, choose “Most Compatible” for photos." | The file isn't a PDF, JPG or PNG, for example an iPhone HEIC photo. | Save it as a PDF, JPG or PNG. On an iPhone, set photos to Most Compatible and take the photo again. |
| "That file isn't the type its name says — export it again as a PDF, JPG or PNG." | The file was renamed, so its contents don't match its type. | Export or save it again as a real PDF, JPG or PNG. |
| "That expiry date doesn't look right." | The expiry date you typed is more than 10 years in the past or too far in the future. | Check the date on the document and type it again. |
| "No connection — the document wasn't sent. Try again when you're back online." | The phone has no connection. | Tap **Try again** when you have signal. What you entered is kept. |
| "The upload timed out — the document wasn't filed. Try again." | The upload took more than 2 minutes. | Tap **Try again** with a better connection, or use a smaller file. |
| "Your session has ended — sign in again." | Your sign-in on this phone has ended. | Sign in to the worker app again, then upload the document again. |
| "Upload failed — try again." | The file couldn't be stored. | Tap **Try again**. |
| "Couldn't file the document — try again." | The file was stored but couldn't be added to your record, so it was removed. | Tap **Try again**. If it keeps failing, tell your manager. |
| "Failed virus scan" | The tag on a document in the list: the virus scan flagged the file. | Tell your manager, and upload a clean copy. |

### Rules behind it
- The kinds you can choose are driver's licence, car insurance, vehicle registration, visa or work rights, signed contract and other. Screening, police checks and qualifications have their own flows and aren't filed here. — *Source:* `supabase/functions/_shared/worker-document.ts` · `"qualifications have their own flows and are not filed here."`
- **Upload** stays greyed out until you have chosen a kind, the name has at least 2 characters and a file is chosen. — *Source:* `src/components/mobile/OtherDocumentUpload.tsx` · `"const ready = !!type && name.trim().length >= 2 && !!file && !up.isPending;"`
- The server checks the size, the type and the file's own first bytes, so a renamed file is refused. — *Source:* `supabase/functions/_shared/worker-document.ts` · `"a renamed file is refused"`
- Dates you type win; the read from the file only fills what you left blank. — *Source:* `supabase/migrations/20261002040300_worker_documents_bucket.sql` · `"Dates the worker typed win; the AI read only fills what they left blank."`
- The document is filed as pending review and never blocks your shifts. Your managers get a "Document uploaded" notification with a link to your employee file. — *Source:* `supabase/migrations/20261002040300_worker_documents_bucket.sql` · `"'worker-documents', 'pending_review', false, 'worker_mobile'"` ; `supabase/migrations/20261002040300_worker_documents_bucket.sql` · `"'Document uploaded'"`
- The file is kept in a private folder that only you and staff of your organisation can open. — *Source:* `supabase/migrations/20261002040300_worker_documents_bucket.sql` · `"or (storage.foldername(name))[2] = public.my_employee_id()::text))"`
- If the document can't be added to your record, the stored file is removed, so the phone never says "filed" for something that wasn't. — *Source:* `supabase/functions/worker-mobile-document-upload/index.ts` · `"If recording fails the stored file is removed"`
- Each upload adds a new document. To renew one, upload the new copy; the old one stays in the list. — *Source:* `supabase/migrations/20261002040300_worker_documents_bucket.sql` · `"insert into public.document_compliance (tenant_id, employee_id, document_type, document_name, issued_date, expiry_date,"`

### Related
- [Upload a renewed qualification from your phone](#upload-a-renewed-qualification-from-your-phone)
- [Store a document in My documents](#store-a-document-in-my-documents)

### Help guide
```help-guide
id: mobile-upload-document
version: 1
keywords: [licence, drivers licence, insurance, car insurance, rego, registration, visa, work rights, contract, upload, document]
roles: [employee]
modules: []
surface: mobile
route: /m/profile?sec=docs
```

## Store a document in My documents

### What it's for
Keep a copy of a personal document in your private folder on the web Worker Portal. It doesn't count as a
qualification or a compliance document.

### Who can do this
- A worker signed in to the web Worker Portal with a staff login linked to their worker record.

### Before you start
- You need a connection. Offline, the tab says it needs a connection instead of showing your documents.
- The file can be a PDF, an image or a Word document, no bigger than 15 MB.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Sign in on the web. In the Worker Portal, click the **Documents** tab. |

Page: `/worker?tab=documents` · Tab: **Documents** (`?tab=documents`)

### Steps
1. Open the **Documents** tab of the Worker Portal. `→ /worker?tab=documents`
2. Under **My documents**, click **Upload document**.
3. Choose the file.

### What you see after
- "Document uploaded." — the file is listed under **Uploaded documents**, newest first, with the date and its size.
- Only you and staff of your organisation can open files in your folder.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "File is larger than 15 MB." | The file is bigger than 15 MB. | Use a smaller file. |
| "Couldn't upload the file — try again." | The file couldn't be stored. | Try again. |
| "{tab} needs a connection" | You are offline. | Reconnect, then open the tab again. |

### Rules behind it
- Files go to a folder of your own in the organisation's private file store, separate from your employee record. — *Source:* `src/components/worker/WorkerDocumentsTab.tsx` · `"Storage RLS scopes this subtree to the worker"`
- Only the worker whose folder it is and staff of the organisation can read, add or delete files there. — *Source:* `supabase/migrations/20261029151000_storage_and_audit_ties.sql` · `"or v_segs[3] = public.my_employee_id()::text"`
- The 15 MB limit is checked in your browser before the upload starts. — *Source:* `src/components/worker/WorkerDocumentsTab.tsx` · `"const MAX_BYTES = 15 * 1024 * 1024"`
- On the web readiness panel, the link under the screening item opens this tab, but the item is done only when no screening or compliance block applies to you and none of your qualifications has expired. — *Source:* `src/components/worker/WorkerReadinessPanel.tsx` · `"onOpenTab?.(i.key === "screening" ? "documents" : "profile")"` ; `supabase/migrations/20260930030000_worker_onboarding_readiness.sql` · `"'done', v_gap is null and v_expired = 0"`

### Not available
> A file stored here isn't added to your qualifications or your compliance documents, doesn't tick off **Screening & compliance documents**, and your manager isn't notified. The web Worker Portal can't upload a qualification. Send certificates and documents your manager needs to check from the worker app: **Profile** → **Qualifications** or **Other documents**. (GAP-049, GAP-050)
>
> The card says only you and your administrators can see these files, but no staff screen lists them, so your administrators won't come across them. (NEW-worker-23)
>
> If the help panel's Take me there link doesn't switch tabs, click the **Documents** tab yourself. The portal picks the tab from the link only when the page first opens. (NEW-worker-51)

### Related
- [Download or delete a document you stored](#download-or-delete-a-document-you-stored)
- [Upload a licence, insurance, visa or contract](#upload-a-licence-insurance-visa-or-contract)
- [Link your login to your worker record](web-login.md#link-your-login-to-your-worker-record)

### Help guide
```help-guide
id: worker-upload-document-web
version: 1
keywords: [document, upload file, store document, my documents, upload document, certificate, private]
roles: []
personas: [worker]
modules: []
surface: desktop
route: /worker?tab=documents
lead: Files stored here are private and don't count as qualifications. Send certificates from the worker app on your phone.
```

## Download or delete a document you stored

### What it's for
Open a document from your private folder on the web Worker Portal, or delete one you no longer need.

### Who can do this
- A worker signed in to the web Worker Portal with a staff login linked to their worker record.

### Before you start
- You need a connection.
- Deleting is immediate. There is no confirmation and no undo.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Worker Portal → **Documents** tab → **Uploaded documents** |

Page: `/worker?tab=documents` · Tab: **Documents** (`?tab=documents`)

### Steps
1. Open the **Documents** tab of the Worker Portal. `→ /worker?tab=documents`
2. Find the document under **Uploaded documents**.
3. To open it, click the download icon (**Download**) beside it.
4. To delete it, click the bin icon (**Delete**) beside it.

### What you see after
- The document opens in a new browser tab.
- "Document deleted." — the file is gone from your folder and from the list.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't open the document." | A link to the file couldn't be made. | Try again. If the file was just deleted, it is no longer there. |

### Rules behind it
- The link that opens the document works for 60 seconds. — *Source:* `src/components/worker/WorkerDocumentsTab.tsx` · `"createSignedUrl(path, 60)"`
- The bin icon deletes the file as soon as you click it. — *Source:* `src/components/worker/WorkerDocumentsTab.tsx` · `"onClick={() => remove.mutate(doc.path)}"`
- The list shows your 100 most recent files. — *Source:* `src/components/worker/WorkerDocumentsTab.tsx` · `"limit: 100, sortBy: { column: "updated_at", order: "desc" }"`

### Not available
> Deleting asks for no confirmation and can't be undone. (NEW-worker-26)

### Related
- [Store a document in My documents](#store-a-document-in-my-documents)

## Act on a qualification expiry reminder

### What it's for
See which qualification is about to expire, or has expired, and upload the renewal from your phone.

### Who can do this
- Any worker with a qualification on file that has an expiry date. The **Today** card is in the worker app
  on your phone.

### Before you start
- The card appears on **Today** once a qualification is 30 days or less from its expiry date, or has expired.

### Where
| You are | How to get there |
|---|---|
| Worker (phone app) | Bottom bar → **Today** → the **AI document watch** card under the greeting |

Page: `/m/today`, then `/m/profile?sec=quals`

### Steps
1. Tap **Today** at the bottom of the screen. `→ /m/today`
2. Read the **AI document watch** card. It names the qualification that expires soonest and its expiry date.
3. Tap **Upload renewal**. `→ /m/profile?sec=quals`
4. Tap **Upload** and choose the renewed certificate, as in [Upload a renewed qualification from your phone](#upload-a-renewed-qualification-from-your-phone).
5. To hide the card on this phone until the next reminder instead, tap the ✕ on the card.

### What you see after
- Before expiry the card ends "Next reminders at {days} days if not renewed." when a later reminder is still to come. After expiry it says "Your {qualification} expired {date} — upload the renewal so you can keep working."
- The card goes once the expiry date on your record is more than 30 days away. That happens when the app reads a later expiry date from your renewal, or when your manager updates it.
- The ✕ hides the card only on this phone and only for this reminder. It comes back at the next one (7 days before, then after expiry).
- Under **Profile** → **Qualifications**, a qualification 90 days or less from expiry is tagged **Expiring** (from 31 days, with the number of days left), and the **My compliance** card says "{qualification} expires {date} — reminders at 90/30/7 days".

### If something goes wrong
If you've uploaded a renewal and the card is still there, the expiry date on your record hasn't changed:
the app couldn't read a later date from the file. Ask your manager to update the expiry date when they
tick off the renewal.

### Rules behind it
- The card lists only qualifications whose expiry date is within the next 30 days or already past, and shows the one that expires soonest. — *Source:* `supabase/migrations/20260926140000_worker_mobile_app.sql` · `"q.expiry_date <= current_date + 30"` ; `src/pages/mobile/Today.tsx` · `"sort((x, y) => x.days - y.days)[0]"`
- Dismissing is remembered on this phone only, per qualification and reminder stage. — *Source:* `src/pages/mobile/Today.tsx` · `"pc_wm_docwatch_${doc.name}_${stage.kicker}"`
- A daily job sends a qualification's reminders at 90, 30 and 7 days before expiry and once more when it expires (up to 7 days after). Each goes once per expiry date, and a renewed qualification with a new expiry date starts again. The next three rules say who gets them. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"when v_days <= 0 then 0 when v_days <= 7 then 7 when v_days <= 30 then 30 else 90 end"` ; `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"unique (qualification_id, expiry_date, tier)"`
- Your managers are told from the 30-day reminder on. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"managers, in-app, from the 30-day tier on"`
- The reminder is emailed to you only if your organisation has switched on expiry emails and your worker record has an email address. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"coalesce((ts.settings->>'expiry_reminders_enabled')::boolean, false)"`
- If you also have a staff login, each reminder is saved as a "Document expiring" notification. The worker app and the Worker Portal have no notification bell, so it shows only on the bell of other ProtectorCare pages your login can open. — *Source:* `supabase/migrations/20260929020200_qualification_expiry_reminders.sql` · `"perform public._notify_user(q.tenant_id, q.user_id, 'Document expiring',"` ; `src/components/AppLayout.tsx` · `"<NotificationCenter />"`
- Documents under **Other documents** are not on the **Today** card. For a document on your record with an expiry date, a reminder email is queued to the address on your worker record 90, 60 and 30 days before it expires and on the day. — *Source:* `supabase/functions/compliance-expiry-reminders/index.ts` · `"{ offset: 60, label: "60_days", urgency: "in 60 days" }"`

### Not available
> The **Qualifications** screen says reminders come at 90, 30 and 7 days, but the **Today** card starts only 30 days before expiry. Without a staff login you get no 90-day reminder in the app. (NEW-worker-24)
>
> Reminder notifications have nowhere to show in the worker app or the Worker Portal. (NEW-worker-15)
>
> The reminder email for a document under **Other documents** tells you to upload a renewed copy in your worker portal, but the web **Documents** tab doesn't update those documents. Upload the renewal from the worker app's **Other documents** instead. (NEW-worker-25)

### Related
- Guide `mobile-upload-qualification`
- [Upload a renewed qualification from your phone](#upload-a-renewed-qualification-from-your-phone)

## Check your skills and certifications on the web

### What it's for
See the skills and certifications the office has recorded for you, with their expiry dates, on the web
Worker Portal. This list is read-only.

### Who can do this
- A worker signed in to the web Worker Portal with a staff login linked to their worker record.

### Before you start
Nothing is needed first.

### Where
| You are | How to get there |
|---|---|
| Worker (web) | Sign in on the web. In the Worker Portal, click the **My Skills** tab. |

Page: `/worker?tab=skills` · Tab: **My Skills** (`?tab=skills`)

### Steps
1. Open the **My Skills** tab of the Worker Portal. `→ /worker?tab=skills`
2. Read each row: **Skill / Certification**, **Certified**, **Expiry** and **Status**.

### What you see after
- **Status** shows **Expired** when the expiry date has passed, otherwise **Valid**.
- The **Certifications** number above the tabs counts the rows on this list.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No certifications recorded. Contact your admin." | The office hasn't recorded any skills for you, or the list couldn't load. | Check your connection and reload the page. If it still shows, ask your manager. |

### Rules behind it
- The list comes from the skills the office records for each worker, not from the qualifications in the worker app. — *Source:* `src/pages/WorkerPortal.tsx` · `"dbUntyped.from("carer_skills")"`
- A row is expired when its expiry date is before today. — *Source:* `src/pages/WorkerPortal.tsx` · `"const expired = sk.expiry_date && new Date(sk.expiry_date) < new Date();"`

### Not available
> **My Skills** is a separate list from **Qualifications** in the worker app, so the two can differ, and you can't upload or change anything here. To send a certificate, use the worker app: **Profile** → **Qualifications**. (GAP-050)

### Related
- [Upload a renewed qualification from your phone](#upload-a-renewed-qualification-from-your-phone)
- [Store a document in My documents](#store-a-document-in-my-documents)
