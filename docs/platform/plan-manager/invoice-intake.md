---
title: Invoice intake
personas: [plan_manager]
roles: []
modules: []
routes: [/entity?s=invoices, /entity?s=claims]
sources:
  - src/components/entities/PmInvoiceIntakePanel.tsx
  - src/hooks/use-pm-gaps.ts
  - src/lib/pm-intake-read.ts
  - src/lib/pm-intake-lines.ts
  - src/lib/edge-function-error.ts
  - supabase/functions/_shared/pm-intake-duplicate.ts
  - supabase/functions/extract-provider-invoice/index.ts
  - supabase/functions/pm-invoice-email-inbound/index.ts
  - src/lib/entity-sections.ts
  - src/pages/EntityPortal.tsx
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/components/AppSidebar.tsx
  - src/components/entities/pm/PmClaimsBoard.tsx
  - src/lib/pm-claims-board.ts
  - supabase/migrations/20260806100000_pm_invoice_intake.sql
  - supabase/migrations/20260926120000_pm_workspace.sql
  - supabase/migrations/20260928110000_pm_design.sql
  - supabase/migrations/20260930010000_pm_gaps.sql
  - supabase/migrations/20261019110100_pm_intake_duplicates.sql
  - supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20260925120000_pm_subcontractor_redirect.sql
covers: [PM-03, PM-04]
gaps: [NEW-plan-manager-22, NEW-plan-manager-23, NEW-plan-manager-24, NEW-plan-manager-26]
status: current
last_verified: 444becf
---

# Invoice intake

Invoice intake is where your plan-management firm receives the invoices providers send for your
plan-managed participants. You upload each invoice, or providers email it to your firm's own intake
address once Protector & Care ([PRTCAS](../_glossary.md#prtcas)) has switched email intake on.
ProtectorCare tries to read each uploaded document straight away (an emailed one when you ask), then you
check every figure, choose the participant and enter the invoice. Only then does it go onto the **Claims board** to be approved. Reading is only a typing aid:
it never chooses the participant and never enters an invoice by itself. Entering an invoice doesn't pay
anyone, and rejecting one here sends nothing to the provider.

> Not available: The line under the **Invoice intake** heading says details are
> "read and matched automatically". Nothing is matched for you: you choose the participant on every
> invoice, and an emailed invoice isn't read until you click **Read again**. (NEW-plan-manager-22)

## Add a provider invoice by upload or email

### What it's for
Get a provider's invoice into ProtectorCare by uploading the PDF or photo, or by having providers email it
to your firm's intake address. Each document becomes a card in Invoice intake, ready for you to check and
enter.

### Who can do this
- Owners and admins of an approved plan-management firm. **Invoice intake** appears in your sections only
  for them, and the server checks your role again when the invoice is added.
- Other members of the firm don't see Invoice intake. They can read the **Claims board**, without its buttons.

### Before you start
- Have the invoice as a PDF, JPG, PNG or WEBP file of 15 MB or less.
- You can add an invoice before the participant has engaged your firm, but you can't enter it until they have.

### Where
| You are | How to get there |
|---|---|
| An owner or admin in the firm workspace (a left rail under your firm's name) | Rail → **Invoice intake** |
| An owner or admin in the full app (your firm's sections are at the top of the left sidebar) | Sidebar → under the **Plan management** heading, click **Invoice intake** |
| On a phone, in the firm workspace | The section list under your firm's name at the top → **Invoice intake** |

Page: `/entity?s=invoices`

### Steps
1. Open **Invoice intake**. `→ /entity?s=invoices`
2. Click **Add invoice**.
3. Choose the invoice file on your computer or phone.
4. Wait while the file uploads and is read. The button shows a spinner until it has finished.
5. If an intake address is shown above the list, click **Copy** beside it and send it to your providers so they can email their invoices instead.

### What you see after
- "Invoice received" — a new card for the invoice appears at the top of the list, tagged **Received**.
- "Details read from the document — please check them." — the reader filled in what it could and the card is tagged **Extracted — review**. The card's last line lists what was found: the line items against their price limits, the ABN, the invoice number and the total, each marked ✓ or missing.
- "Automatic reading isn’t set up — enter the invoice details yourself." or "The document couldn’t be read automatically. Enter the details yourself." — the invoice was still added. The card stays **Received** and you type the details when you check it.
- "Duplicate of {invoice} — {where}. This copy won’t be entered or paid twice." — the document shows the same provider and invoice number as an invoice your firm already has, so the card is tagged **Duplicate**. See [Dismiss a duplicate copy](#dismiss-a-duplicate-copy).
- An emailed invoice arrives as its own card, one per attached PDF or photo, and isn't read until you ask. See [Give providers your intake email address](#give-providers-your-intake-email-address).

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "That file is larger than 15 MB. Please attach a smaller copy." | The file is over 15 MB, so nothing was uploaded. | Save a smaller copy of the invoice and add it again. |
| "The invoice couldn’t be uploaded. Please try again." | The file couldn't be stored. The card may already have been made before the file failed (NEW-plan-manager-24). | Try again. If a card with no document is left in the list, reject it (see [Reject an invoice at intake](#reject-an-invoice-at-intake)). |
| "Not an administrator of this plan management entity" | Your login is no longer an active owner or admin of the firm, for example because your role changed after the page opened. | Refresh the page. If **Invoice intake** has gone from your sections, ask your firm's owner. |
| "{message} — the server could not be reached. Check your connection and try again." | The message starts "Couldn’t read the document". The invoice was uploaded, but the reader couldn't be reached. | Check your connection, then click **Read again** on the card, or type the details yourself when you check it. |
| "Document is too large to read automatically — enter the details manually." | The invoice was uploaded, but the reader only reads documents up to 8 MB. | Type the details yourself when you check the invoice. |
| "Only your firm’s owners and admins can read invoices in this intake." | The reader refused because your login isn't an active owner or admin of the firm. | Refresh the page. If it keeps happening, ask your firm's owner. |

### Rules behind it
- Your browser refuses a file over 15 MB before anything is sent. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"if (file.size > 15 * 1024 * 1024)"`
- The file picker offers PDF, JPG, PNG and WEBP files. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `".pdf,.jpg,.jpeg,.png,.webp"`
- Only active owners and admins of the firm can add an invoice, and the server checks it. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"raise exception 'Not an administrator of this plan management entity'"`
- The card is created before the file is stored, so a failed upload can leave a card with no document. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"The row is created first so its id can key the storage path"`
- The file is stored in your firm's own folder and can't be attached to another firm's invoice. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"raise exception 'Document path does not belong to this entity'"`
- What the reader finds is only a typing aid. Nothing it reads is used until a person has checked it and entered the invoice. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"Extraction is a typing aid, never an"` ; `supabase/functions/extract-provider-invoice/index.ts` · `"Advisory only: there is no auto-convert path."`
- The reader reads documents up to 8 MB, and only PDFs and images. — *Source:* `supabase/functions/extract-provider-invoice/index.ts` · `"if (bytes.length > 8 * 1024 * 1024)"` ; `supabase/functions/extract-provider-invoice/index.ts` · `"automatic reading needs a PDF or an image"`
- Every document is queued for malware scanning. A document flagged as infected is never opened or read. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"values ('pm-invoices', _file_path, v_tenant, _file_mime, _file_size_bytes, 'pending')"` ; `supabase/functions/extract-provider-invoice/index.ts` · `"A confirmed-infected file is never opened, by anything."`
- **Invoice intake** is shown only to owners and admins of an active plan-management firm. — *Source:* `src/lib/entity-sections.ts` · `"label: "Invoice intake""` ; `src/pages/EntityPortal.tsx` · `"e.status === "active" && ["owner", "admin"].includes(e.member_role)"`

### Not available
> An emailed invoice can be opened or read only after malware scanning has passed it. If no malware
> scanner is set up for the platform, the scan never passes and emailed documents stay closed. Until you
> know emailed invoices open, keep uploading invoices with **Add invoice**, and tell Protector & Care if
> an emailed one keeps waiting. (NEW-plan-manager-23)

### Related
- [Give providers your intake email address](#give-providers-your-intake-email-address)
- [Check and enter a provider invoice](#check-and-enter-a-provider-invoice)
- [Read an invoice again](#read-an-invoice-again)

### Help guide
```help-guide
id: pm-upload-invoice
version: 1
keywords: [upload invoice, email invoice, intake address, add invoice, attach invoice, pdf invoice, intake email, invoice intake]
personas: [plan_manager]
entitySection: invoices
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=invoices
```

## Give providers your intake email address

### What it's for
Let providers email their invoices straight to your firm. Each PDF or photo attached to the email becomes
its own card in Invoice intake.

### Who can do this
- Owners and admins of an approved plan-management firm. Your firm's address is made the first time one of
  you opens **Invoice intake**.
- Protector & Care must have switched email intake on for the platform. Until then no address is shown.

### Before you start
- Email intake must be switched on for the platform. If it isn't, Invoice intake says so where the address would be.

### Where
| You are | How to get there |
|---|---|
| An owner or admin in the firm workspace (a left rail under your firm's name) | Rail → **Invoice intake** |
| An owner or admin in the full app (your firm's sections are at the top of the left sidebar) | Sidebar → under the **Plan management** heading, click **Invoice intake** |
| On a phone, in the firm workspace | The section list under your firm's name at the top → **Invoice intake** |

Page: `/entity?s=invoices`

### Steps
1. Open **Invoice intake**. `→ /entity?s=invoices`
2. Find the line that starts **Providers can email invoices to**, just above the list of invoices.
3. Click **Copy** beside the address.
4. Send the address to your providers in your usual way.

### What you see after
- "Address copied" — the address is on your clipboard.
- Each email that reaches the address adds one card per attached PDF or photo, tagged **Received**, with the sender's address and the email's subject. Owners and admins of your firm get the in-app notification "Invoice received by email", which opens Invoice intake.
- The card says "✓ verified sender" when the email's sending domain passed the mail service's check, or "sender not verified" when it didn't.
- Until malware scanning has passed an emailed document, the card says "Emailed document — it can be opened and read once malware scanning has passed it."
- An emailed invoice isn't read by itself. Once malware scanning has passed it, click **Read again** on its card to have it read, or type the details yourself when you check it.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Email intake isn’t switched on for the platform yet, so there is no address to give providers — upload invoices here instead." | Protector & Care hasn't switched email intake on, so your firm has no working address yet. | Upload invoices with **Add invoice**. |
| "Couldn’t copy — select the address instead" | Your browser didn't allow the address to be copied. | Select the address with your mouse and copy it yourself. |
| "Couldn’t load your intake address: {message}" | The address couldn't be fetched. | Refresh the page. If it keeps happening, contact Protector & Care. |
| "The email had no PDF or image attached — ask the sender to attach the invoice, then reject this entry." | An email reached your address with nothing to read. | Ask the sender to email the invoice again as an attachment, then reject this card (see [Reject an invoice at intake](#reject-an-invoice-at-intake)). |
| "This emailed document can be opened once malware scanning has passed it." | You clicked **Open** on an emailed document that hasn't passed malware scanning yet. | Try again later. If it stays this way, contact Protector & Care. |
| "Flagged by malware scanning — the document cannot be opened." | Malware scanning found a problem with the document, so nobody can open or read it. | Ask the provider for a clean copy, and reject this card. |

### Rules behind it
- Each plan-management firm has its own address, made the first time an owner or admin asks for it. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"The firm's intake address (created on first ask)"`
- The address is shown only while Protector & Care has email intake switched on. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"'address', case when coalesce(s.enabled, false) and v_local is not null"`
- Email is filed only for a firm that is an active plan-management firm. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"and b.entity_type = 'plan_management' and b.status = 'active';"`
- Each attachment becomes its own card. An email with no attachment still makes one card, so you can see that something arrived. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"No attachment → one row without a document"`
- An email delivered twice is filed once. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"Idempotent per (message id, attachment)"`
- An emailed invoice is filed for your firm's owners and admins to read, check and enter. Only the Invoice intake page asks for a document to be read, after an upload or when you click **Read again**. — *Source:* `supabase/functions/pm-invoice-email-inbound/index.ts` · `"for the firm's owners/admins to read, check"` ; `src/components/entities/PmInvoiceIntakePanel.tsx` · `"Upload, then attempt an automatic read."`
- Anyone can send an email, so an emailed document can't be opened or read until malware scanning has passed it. — *Source:* `supabase/migrations/20260806100000_pm_invoice_intake.sql` · `"Email-sourced files — genuinely"` ; `supabase/functions/extract-provider-invoice/index.ts` · `"An emailed document comes from an untrusted sender"`
- "✓ verified sender" comes only from the mail service's check of the sending domain, never from what the email says about itself. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"SES: the From domain passed DMARC."` ; `supabase/functions/pm-invoice-email-inbound/index.ts` · `"Only the envelope/From checked by SES counts"`
- Messages the mail service marks as containing a virus are dropped. — *Source:* `supabase/functions/pm-invoice-email-inbound/index.ts` · `"Messages SES marks as containing a virus are dropped."`
- The notification goes to the firm's owners and admins only. — *Source:* `supabase/migrations/20260930010000_pm_gaps.sql` · `"to your intake address.', 'info', '/entity?s=invoices', true);"` ; `supabase/migrations/20260926120000_pm_workspace.sql` · `"(not _admins_only or m.role in ('owner','admin'))"`

### Not available
> An emailed document can be opened or read only after malware scanning has passed it. If no malware
> scanner is set up for the platform, the scan never passes and the document stays closed. If an emailed
> invoice keeps waiting, ask the provider for the file and add it with **Add invoice**, then reject the
> emailed card. Tell Protector & Care too. (NEW-plan-manager-23)

### Related
- [Add a provider invoice by upload or email](#add-a-provider-invoice-by-upload-or-email)
- [Check and enter a provider invoice](#check-and-enter-a-provider-invoice)

## Check and enter a provider invoice

### What it's for
Check every figure on a received invoice against the document, then enter it so it goes onto the Claims
board for approval. Entering creates a payable invoice. It doesn't pay the provider.

### Who can do this
- Owners and admins of an approved plan-management firm. The server checks your role again when you click
  **Enter invoice**.

### Before you start
- The participant must have engaged your firm for plan management. Only those participants are listed in **Participant**.
- To have the invoice beside you, click **Open** PDF (or **Open** document for a photo) on its card. It opens in a new tab.
- If the card says "sender not verified", check the invoice and the provider's bank details with the provider directly before it is paid.

### Where
| You are | How to get there |
|---|---|
| An owner or admin in the firm workspace (a left rail under your firm's name) | Rail → **Invoice intake** |
| An owner or admin in the full app (your firm's sections are at the top of the left sidebar) | Sidebar → under the **Plan management** heading, click **Invoice intake** |
| On a phone, in the firm workspace | The section list under your firm's name at the top → **Invoice intake** |
| On the Claims board | A card under **To Review** → **Check & enter** (this opens Invoice intake) |

Page: `/entity?s=invoices`

### Steps
1. Open **Invoice intake**. `→ /entity?s=invoices`
2. On the invoice's card, click **Add to claims board**. If the card shows **Review flagged lines** or **Check details** instead, click that.
3. In **Check the invoice before entering it**, choose who the invoice is for in **Participant**.
4. Check **Provider**, **Provider ABN**, **Invoice number**, **Invoice date**, **Due date**, **Total (inc. GST)** and **GST** against the document, and correct anything that is wrong.
5. Under **Lines (before GST)**, check each line's support item, service date, quantity and unit price, and fill in anything marked "To confirm".
6. Click **Add line** for each charged line that is missing.
7. Check that the sum under the lines ends in ✓ rather than "must match".
8. Click **Enter invoice**.

### What you see after
- "Added to the claims board — {lines}, all within the price limits" — the invoice is on the **Claims board** under **Awaiting Approval**, and its card here is tagged **On claims board**.
- "Added to the claims board — {lines} failed validation (see Validation)." — the invoice is on the Claims board, but some lines have no support item, an item that isn't in the price list on that date, or a price over the limit. **Validation** shows which.
- Owners and admins of your firm get the notification "New invoice to review", which opens the Claims board.
- "Invoice entered, but it is not on the claims board — the participant has no active plan-management engagement." — the invoice was saved but isn't waiting for a decision. Contact Protector & Care.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This provider has already sent an invoice with this number (same ABN, or the same provider name when there’s no ABN), and it has already been received or entered. A re-sent invoice can’t be paid twice, so nothing was entered." | Your firm already has an invoice from this provider with this number. | If it is a copy, dismiss it (see [Dismiss a duplicate copy](#dismiss-a-duplicate-copy)). If the ABN or number was typed or read wrongly, correct it and click **Enter invoice** again. |
| "The sender {email} couldn’t be verified — anyone can put a provider’s address on an email." | The emailed invoice's sending domain didn't pass the mail service's check, so the sender could be someone pretending to be the provider. | Check the invoice and the provider's bank details with the provider directly before it is paid. |
| "No participants have engaged you for plan management yet, so there is nobody to bill this to." | Nobody is listed in **Participant**, because no participant has an active plan-management engagement with your firm. | Onboard the client in **Onboard client**. You can enter their invoices once the provider has confirmed the request. |
| "This participant hasn’t engaged your firm for plan management." | The participant's engagement with your firm isn't active, for example because it ended after the page opened. | Refresh the page and check the participant. |
| "An ABN has 11 digits." | The provider ABN has more or fewer than 11 digits. Spaces don't count. | Correct the ABN, or clear the box if the invoice has none. |
| "The due date is before the invoice date." | The due date is earlier than the invoice date. | Correct one of the dates. |
| "Check the total and GST — the total must be more than zero and at least the GST." | The GST is below zero or more than the total. | Correct the total or the GST. |
| "An invoice can have at most 100 lines here." | The invoice has more than 100 lines. | Contact Protector & Care. |
| "This invoice has already been entered." | Someone else in your firm entered it after your page opened. | Refresh the page. The invoice is already on the Claims board. |
| "This invoice was rejected at intake." | Someone else in your firm rejected it after your page opened. | Refresh the page. |
| "Only your firm’s owners and admins can do this." | Your login is no longer an active owner or admin of the firm. | Refresh the page. If **Invoice intake** has gone, ask your firm's owner. |
| "Couldn’t load your participants: {message}" | The list of participants didn't load. | Close the box, refresh the page and try again. |

### Rules behind it
- Only participants with an active plan-management engagement with your firm are listed, and the server checks it again when you enter the invoice. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"const pmParticipants = participants.filter"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"raise exception 'not_engaged';"`
- The reader fills in the provider, ABN, invoice number, dates, amounts and lines, but never the participant: you choose them every time. — *Source:* `supabase/migrations/20261019110100_pm_intake_duplicates.sql` · `"provider_name        = coalesce(nullif(_extraction->>'provider_name',''), provider_name),"` ; `src/components/entities/PmInvoiceIntakePanel.tsx` · `"participant_id: row.participant_id ??"`
- **Enter invoice** stays greyed out until you have chosen a participant, filled in the provider, invoice number and invoice date, entered a total above zero, completed every line, and the lines add up. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"check.incomplete.length === 0 &&"`
- The lines must add up to the total minus GST, to within one cent. — *Source:* `src/lib/pm-intake-lines.ts` · `"matches: Math.abs(linesTotal - exGst) <= 0.01"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"if abs(round(v_sum, 2) - v_sub) > 0.01 then"`
- Each line needs a service date that isn't in the future, a quantity above zero and a unit price. The support item can be left blank, and Validation then flags the line. — *Source:* `src/lib/pm-intake-lines.ts` · `"out.push("service date is in the future")"` ; `src/components/entities/PmInvoiceIntakePanel.tsx` · `"no support item — Validation will flag it"`
- Invoice numbers are checked per provider within your firm: the same ABN and number as any invoice already received or entered, or, when there is no ABN, the same provider name and number as an invoice already entered. Another provider using the same number is fine. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"another provider using the same number is NOT a duplicate"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"and pi.status = 'converted' end)"`
- An ABN, when given, must have 11 digits. Anything that isn't a digit is ignored. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"if v_abn is not null and length(v_abn) <> 11 then raise exception 'invalid_abn'; end if;"`
- You can remove a line with the bin button at its end, but an invoice always keeps at least one line. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"disabled={form.lines.length === 1}"`
- An invoice can have at most 100 lines. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"if jsonb_array_length(_lines) > 100 then raise exception 'too_many_lines'; end if;"`
- When the GST box is above zero, every line is recorded as carrying GST, and a draft NDIA claim then starts those lines as taxable. Check them when you draft the claim. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"case when v_tax > 0 then 10 else 0 end"` ; `src/lib/pm-intake-lines.ts` · `"Number(l.tax_rate ?? 0) > 0 ?"`
- Entering creates a payable invoice and sends it for approval on the Claims board, and the firm's owners and admins are notified. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"Entering this creates a payable invoice and sends it for approval."` ; `supabase/migrations/20260926120000_pm_workspace.sql` · `"'New invoice to review'"`
- A line fails validation when it has no support item, its item isn't in the price list on its service date, or its unit price is over the national price limit. — *Source:* `supabase/migrations/20260928110000_pm_design.sql` · `"count(*) filter (where c.item is null or not c.known or (c.cap is not null and c.unit_price > c.cap))::integer"`
- If the provider's ABN belongs to a PRTCAS subcontractor, the Claims board only lets you send the invoice back: subcontractors bill PRTCAS, and PRTCAS invoices your firm ([BR-1](../_glossary.md#br-1)). — *Source:* `supabase/migrations/20260925120000_pm_subcontractor_redirect.sql` · `"the provider record on the review/intake or by ABN"` ; `src/components/entities/pm/PmClaimsBoard.tsx` · `"Send back — bill via PRTCAS"`

### Related
- Guide `pm-approve-invoice` (approve, query or reject the invoice on the Claims board)
- Guide `pm-validation-results` (read why a line failed validation)
- Guide `pm-onboard-client` (onboard a participant so their invoices can be entered)
- [Dismiss a duplicate copy](#dismiss-a-duplicate-copy)

### Help guide
```help-guide
id: pm-enter-invoice
version: 1
keywords: [invoice, enter, check, provider invoice, lines, gst, duplicate, enter invoice, line items]
personas: [plan_manager]
entitySection: invoices
entityCap: pmAdmin
prtcasOnly: false
modules: []
surface: desktop
route: /entity?s=invoices
```

## Reject an invoice at intake

### What it's for
Turn away a received invoice you won't enter, with a reason that stays on the record. Use it for anything
you won't pay from a participant's plan.

### Who can do this
- Owners and admins of an approved plan-management firm. The server checks your role again when you reject.

### Before you start
- The invoice must not have been entered yet. Once it is on the **Claims board**, decide it there instead.

### Where
| You are | How to get there |
|---|---|
| An owner or admin in the firm workspace (a left rail under your firm's name) | Rail → **Invoice intake** |
| An owner or admin in the full app (your firm's sections are at the top of the left sidebar) | Sidebar → under the **Plan management** heading, click **Invoice intake** |
| On a phone, in the firm workspace | The section list under your firm's name at the top → **Invoice intake** |

Page: `/entity?s=invoices`

### Steps
1. Open **Invoice intake**. `→ /entity?s=invoices`
2. On the invoice's card, click **Reject**.
3. In **Reject this invoice**, type why you are rejecting it.
4. Click **Reject**.

### What you see after
- "Invoice rejected" — the card is tagged **Rejected** and shows "Rejected: {reason}". On the **Claims board** it is listed under **Exceptions** as "Rejected at intake", and it stays there: it doesn't drop off after 30 days like an invoice rejected on the board (NEW-plan-manager-26).
- Nothing is sent to the provider. Tell them yourself why the invoice was turned away.
- A rejected invoice can't be entered later, but it doesn't block a corrected invoice from the same provider with the same number.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "The invoice couldn’t be rejected. Please try again." | The rejection wasn't saved. | Try again. |
| "Cannot reject an invoice that has already been entered" | Someone in your firm entered the invoice after your page opened. | Refresh the page, then approve, query or reject it on the **Claims board**. |
| "Not an administrator of this plan management entity" | Your login is no longer an active owner or admin of the firm. | Refresh the page. If **Invoice intake** has gone, ask your firm's owner. |

### Rules behind it
- A reason is required: **Reject** stays greyed out until you type one, and the server refuses an empty reason. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"disabled={!rejectReason.trim() || reject.isPending}"` ; `supabase/migrations/20260806100000_pm_invoice_intake.sql` · `"raise exception 'A reason is required to reject an invoice';"`
- An invoice that has been entered can't be rejected here. — *Source:* `supabase/migrations/20260806100000_pm_invoice_intake.sql` · `"raise exception 'Cannot reject an invoice that has already been entered';"`
- Rejecting only records the status and the reason. Nobody is notified. — *Source:* `supabase/migrations/20260806100000_pm_invoice_intake.sql` · `"set status = 'rejected', rejected_reason = _reason"`
- A rejected invoice is left out of the duplicate check, so a corrected invoice with the same ABN and number can still be entered. — *Source:* `supabase/migrations/20260806100000_pm_invoice_intake.sql` · `"a rejected intake does not block a corrected resubmission"` ; `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"and pi.status not in ('rejected', 'duplicate')"`
- Invoices rejected at intake are listed under Exceptions on the Claims board. — *Source:* `src/lib/pm-claims-board.ts` · `"tag: "Rejected at intake""`

### Related
- [Dismiss a duplicate copy](#dismiss-a-duplicate-copy)
- Guide `pm-approve-invoice` (decide an invoice that is already on the Claims board)

## Dismiss a duplicate copy

### What it's for
Clear away a re-sent copy of an invoice your firm already has, so it can't be entered or paid twice. The
invoice it copies isn't changed.

### Who can do this
- Owners and admins of an approved plan-management firm.

### Before you start
- The card is tagged **Duplicate**. A card is set aside as a duplicate when its document is read and shows the same provider and invoice number as an invoice your firm has already received or entered.
- If it was flagged only because the ABN or invoice number was misread, don't dismiss it: click **Check details**, correct **Provider ABN** or **Invoice number**, and click **Enter invoice**.

### Where
| You are | How to get there |
|---|---|
| An owner or admin in the firm workspace (a left rail under your firm's name) | Rail → **Invoice intake** |
| An owner or admin in the full app (your firm's sections are at the top of the left sidebar) | Sidebar → under the **Plan management** heading, click **Invoice intake** |
| On a phone, in the firm workspace | The section list under your firm's name at the top → **Invoice intake** |
| On the Claims board | A card under **Exceptions** tagged "Duplicate — not entered" → **Check & enter** (this opens Invoice intake) |

Page: `/entity?s=invoices`

### Steps
1. Open **Invoice intake**. `→ /entity?s=invoices`
2. On the card tagged **Duplicate**, read which invoice it copies, then click **Dismiss copy**.
3. In **Dismiss this duplicate copy**, keep the reason that is filled in for you, or change it.
4. Click **Reject**.

### What you see after
- "Invoice rejected" — the copy is tagged **Rejected**, with the reason "Duplicate of invoice {number}" unless you changed it.
- The invoice it copies keeps its place: still waiting to be checked, or already on the **Claims board**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Duplicate of {invoice} — {where}. This copy won’t be entered or paid twice." | This is the card's explanation. It names the invoice it copies and says whether that one is already on the claims board or still waiting to be checked. | If that is right, dismiss the copy. If the ABN or number was misread, click **Check details** and correct it instead. |
| "The invoice couldn’t be rejected. Please try again." | The dismissal wasn't saved. | Try again. |

### Rules behind it
- A copy is found with the same rule that entering an invoice uses: the same provider and number within your firm. — *Source:* `supabase/migrations/20261019110200_pm_invoice_numbers_per_provider.sql` · `"Shared by save_pm_intake_extraction and pm_enter_intake_invoice"`
- A copy keeps what was read off it, but it is never entered or paid while it is a copy. — *Source:* `supabase/migrations/20261019110100_pm_intake_duplicates.sql` · `"The copy is status ''duplicate'' and is never entered"`
- Reading a copy again checks it again: if it no longer matches anything, it goes back to the review queue. — *Source:* `supabase/migrations/20261019110100_pm_intake_duplicates.sql` · `"a fresh read that no longer matches anything: back to the review queue"`
- A copy can still be entered if the corrected ABN or number no longer matches an invoice your firm has. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"It can only be entered if the ABN or invoice number was misread"`
- Dismissing is a rejection with the reason filled in for you. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"Duplicate of invoice ${row.duplicate_of_number"`
- Until it is dismissed, a copy also waits under Exceptions on the Claims board. — *Source:* `src/lib/pm-claims-board.ts` · `"A re-sent copy is never entered; it waits in Exceptions until someone dismisses it"`

### Related
- [Reject an invoice at intake](#reject-an-invoice-at-intake)
- [Check and enter a provider invoice](#check-and-enter-a-provider-invoice)

## Read an invoice again

### What it's for
Have ProtectorCare read a received invoice's document again after a failed or poor read, or read an emailed
invoice for the first time. You still check every figure before the invoice is entered.

### Who can do this
- Owners and admins of an approved plan-management firm. The reader checks your role before it opens the document.

### Before you start
- The invoice must have a document and must not be entered or rejected yet. **Read again** appears only then.
- An emailed document can be read only after malware scanning has passed it.

### Where
| You are | How to get there |
|---|---|
| An owner or admin in the firm workspace (a left rail under your firm's name) | Rail → **Invoice intake** |
| An owner or admin in the full app (your firm's sections are at the top of the left sidebar) | Sidebar → under the **Plan management** heading, click **Invoice intake** |
| On a phone, in the firm workspace | The section list under your firm's name at the top → **Invoice intake** |

Page: `/entity?s=invoices`

### Steps
1. Open **Invoice intake**. `→ /entity?s=invoices`
2. On the invoice's card, click **Read again**.
3. When the message appears, click **Add to claims board** (or **Review flagged lines**) to check what was read.

### What you see after
- "Details read from the document — please check them." — the card shows the new details. A detail the reader couldn't read keeps its earlier value, and the reader's notes are listed at the top of the check box.
- "Duplicate of {invoice} — {where}. This copy won’t be entered or paid twice." — the read found the same provider and invoice number as an invoice your firm already has, so the card is now tagged **Duplicate**.
- A card that was a duplicate goes back to **Extracted — review** when the new read no longer matches another invoice.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Automatic reading isn’t set up — enter the invoice details yourself." | No document reader is set up. | Type the details yourself when you check the invoice. |
| "The document couldn’t be read automatically. Enter the details yourself." | The reader couldn't make out the invoice. | Type the details yourself when you check the invoice. |
| "This emailed document hasn’t passed malware scanning yet — it can be read once it has." | The emailed document is still waiting for malware scanning. | Try again later, or type the details yourself. |
| "This document was flagged by malware scanning and cannot be opened." | Malware scanning found a problem, so the document is never read. | Ask the provider for a clean copy, and reject this card. |
| "Document is too large to read automatically — enter the details manually." | The reader only reads documents up to 8 MB. | Type the details yourself when you check the invoice. |
| "The document reader was unavailable — enter the details manually." | The reader didn't answer. | Try again later, or type the details yourself. |
| "The document reader hit an error, so nothing on this invoice changed. Try “Read again”, or enter the details yourself." | The reader failed part-way. Nothing was changed. | Click **Read again**, or type the details yourself. |
| "The invoice was read, but what was read couldn’t be saved, so nothing on this invoice has changed. Try “Read again”, or enter the details yourself." | The read worked but couldn't be saved. Nothing was changed. | Click **Read again**, or type the details yourself. |
| "That invoice is no longer in your intake — refresh the page." | The invoice can't be found any more. | Refresh the page. |
| "Your session has expired — sign in again." | You have been signed out. | Sign in again and go back to Invoice intake. |

### Rules behind it
- A new read replaces a detail only when the reader found a value for it. — *Source:* `supabase/migrations/20261019110100_pm_intake_duplicates.sql` · `"invoice_number       = coalesce(nullif(_extraction->>'invoice_number',''), invoice_number),"`
- Reading never changes an invoice that has been entered or rejected: it keeps its status. — *Source:* `supabase/migrations/20261019110100_pm_intake_duplicates.sql` · `"Only an open intake can become (or stop being) a copy; an entered or rejected one keeps its status."`
- **Read again** is offered only on cards that have a document and aren't entered or rejected. — *Source:* `src/components/entities/PmInvoiceIntakePanel.tsx` · `"{open && row.file_path && ("`
- A read that couldn't be saved is never reported as a success. — *Source:* `supabase/functions/_shared/pm-intake-duplicate.ts` · `"A failed save is NEVER a success"`
- Reading never enters an invoice: a person confirms every invoice before it becomes payable. — *Source:* `supabase/functions/extract-provider-invoice/index.ts` · `"A person confirms every invoice before it"`

### Related
- [Add a provider invoice by upload or email](#add-a-provider-invoice-by-upload-or-email)
- [Check and enter a provider invoice](#check-and-enter-a-provider-invoice)
