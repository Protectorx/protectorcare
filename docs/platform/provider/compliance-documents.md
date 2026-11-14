---
title: Compliance documents
personas: [provider]
roles: []
modules: []
routes: [/provider-portal/compliance, /provider-portal/messages, /provider-portal, /entity]
sources:
  - src/pages/subcontractor/SubCompliance.tsx
  - src/components/entities/OnboardingForm.tsx
  - src/hooks/use-subcontractor-workspace.ts
  - src/hooks/use-sub-nav-badges.ts
  - src/pages/subcontractor/SubcontractorShell.tsx
  - src/pages/ProviderPortal.tsx
  - src/components/AppSidebar.tsx
  - src/components/workspace/EntityWorkspaceLayout.tsx
  - src/pages/subcontractor/SubMessages.tsx
  - src/pages/subcontractor/SubShifts.tsx
  - src/hooks/use-job-board.ts
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql
  - supabase/migrations/20260721040000_subcontractor_onboarding_phase_b.sql
  - supabase/migrations/20260722020000_encrypt_entity_bank.sql
  - supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql
  - supabase/migrations/20261002020700_subcontractor_prtcas_space.sql
  - supabase/migrations/20261002020800_subcontractor_space_workspace.sql
  - supabase/migrations/20261002021000_subcontractor_space_shifts.sql
  - supabase/migrations/20260925100000_job_board.sql
  - supabase/migrations/20260928140000_subcontractor_design.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
  - supabase/migrations/20261028130000_cross_tenant_function_guards.sql
covers: [PR-06]
gaps: [GAP-062, GAP-063, GAP-068, NEW-provider-11, NEW-provider-41, NEW-provider-42]
status: current
last_verified: 444becf
---

# Compliance documents

Your business delivers care under [PRTCAS](../_glossary.md#prtcas) ([BR-1](../_glossary.md#br-1)), so PRTCAS
keeps a set of compliance documents for it: insurance, screening, a witnessed statutory declaration, the
subcontractor agreement and a conflict-of-interest declaration. The **Compliance documents** page shows
each one, its expiry date and its status, and is where you upload a renewal. Keep the documents that expire
current: once a day ProtectorCare checks expiry dates, sends reminders before a document expires, and
suspends your business when a required document has expired.

> Not available: Uploading a renewal doesn't lift a suspension that has already happened. PRTCAS has to reinstate your business (GAP-062).

## Upload a compliance document renewal

### What it's for
Replace an expiring, expired or rejected compliance document with the new one, so PRTCAS has it on record.
Renew before the old document expires: an expired required document gets your business suspended.

### Who can do this
- Owners and admins of your business's [subcontractor space](../_glossary.md#subcontractor-space). In a
  PRTCAS space the page opens for them only.
- In a legacy workspace (a business approved before PRTCAS spaces, with its own ProtectorCare workspace):
  the business's owners and admins, who are company admins or managers there. Another manager of that
  workspace can open the page but sees "No subcontractor agreement found for your account."
- Field workers can't. They are sent back to the provider portal overview.

### Before you start
- Have the new document ready as a PDF, PNG, JPG or WEBP file of 25 MB or less.
- Renew it before the current document's expiry date. When a required document's expiry date has passed, your business is suspended at the next daily check.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Provider portal → **Open my workspace** → **Compliance** in the row of links at the top |
| Owner or admin of a business with its own workspace (legacy) | Sidebar → **Care Operations** → **Compliance documents** |

Page: `/provider-portal/compliance`

### Steps
1. Open the **Compliance documents** page. `→ /provider-portal/compliance`
2. Click **+ Upload renewal**.
3. In **Document**, choose the document you are renewing. The first document that needs attention is already chosen.
4. In **Reference #**, type the new document's number. The boxes start with the details of the document on record.
5. In **Issued**, set the date the new document was issued.
6. In **Expires**, set the new expiry date. This box appears only for documents that expire.
7. Click **Replace** (**Upload** when no file is on record yet) and choose the new file.
8. Click **Save**.

### What you see after
- "{document} saved" — the window closes and the list shows the new details.
- The document's status changes to "Awaiting PRTCAS verification" and stays that way until PRTCAS marks it verified.
- The daily expiry check uses the new expiry date straight away, whether or not PRTCAS has verified the document yet.
- If the date in **Expires** has already passed, the status shows "Expired — cannot deliver".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No subcontractor agreement found for your account." | Your login isn't an active member of a care-provider business, so there are no documents to show and **+ Upload renewal** is greyed out. | Ask your business's owner to check your access, or contact PRTCAS. |
| "Couldn't load this section. Please try again shortly." | The documents couldn't be loaded. | Refresh the page. If it keeps happening, contact PRTCAS. |

If saving fails, a pop-up shows the system's own error message and the document on record doesn't
change. Try again, and contact PRTCAS if it keeps failing.

### Rules behind it
- In a PRTCAS space the page opens only for the business's owners and admins. In a legacy workspace it opens for company admins and managers, but it shows documents only to active members of the business. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"m.active and m.role in ('owner', 'admin')"` ; `src/pages/subcontractor/SubcontractorShell.tsx` · `"if (!tenant || !isManager) return <Navigate to="/provider-portal" replace />;"` ; `supabase/migrations/20260722020000_encrypt_entity_bank.sql` · `"WHERE m.user_id = auth.uid() AND m.active AND (_entity_id IS NULL OR m.entity_id = _entity_id)"`
- A renewal replaces the document on record: the same record gets the new details and file, and goes back to waiting for PRTCAS. — *Source:* `src/components/entities/OnboardingForm.tsx` · `".update(row).eq("id", doc.id)"` ; `src/components/entities/OnboardingForm.tsx` · `"status: "pending""`
- If you don't choose a new file, Save keeps the file on record and saves only the details, and the document still goes back to waiting for PRTCAS. When nothing is on record yet, Save stays greyed out until you choose a file. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"let path = doc?.file_path ?? null;"` ; `src/components/entities/OnboardingForm.tsx` · `"disabled={busy || (!file && !doc?.id)}"`
- The file picker accepts PDF, PNG, JPG and WEBP files, and the Expires box is shown only for documents that expire. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"accept=".pdf,.png,.jpg,.jpeg,.webp""` ; `src/components/entities/OnboardingForm.tsx` · `"{req.has_expiry && <div"`
- The document store takes files of up to 25 MB. — *Source:* `supabase/migrations/20261028130000_cross_tenant_function_guards.sql` · `"update storage.buckets set file_size_limit = 26214400"` ; `supabase/migrations/20261028130000_cross_tenant_function_guards.sql` · `"'sub-onboarding', 'subcontractor-docs')"`
- On your side, only an active member of the business can save its documents. — *Source:* `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"m.entity_id = business_entity_documents.entity_id AND m.user_id = auth.uid() AND m.active"`
- Saving a renewal stores only the file and the document's details. Once your business is approved, the check that reacts to document changes stops straight away, so nothing tells PRTCAS. — *Source:* `src/components/entities/OnboardingForm.tsx` · `".update(row).eq("id", doc.id)"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"if v_status not in ('invited','onboarding','submitted','changes_requested') then return; end if;"`
- Files are kept in a private store, in a folder for your business. Only your business's members and PRTCAS staff can open them. — *Source:* `supabase/migrations/20260721040000_subcontractor_onboarding_phase_b.sql` · `"A member reads/writes only their own entity's"` ; `supabase/migrations/20260721040000_subcontractor_onboarding_phase_b.sql` · `"tenant staff (verifiers) read any folder in their tenant. Signed-URL access only (private)."`
- The daily suspension check reads only the expiry date on record, not whether PRTCAS has verified the document. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"AND d.expires_at IS NOT NULL AND d.expires_at < current_date);"`

### Not available
> A renewal doesn't lift a suspension that has already happened. ProtectorCare doesn't recheck a suspended business, so PRTCAS has to reinstate it. Once every document is current, message PRTCAS from **Messages** to ask. (GAP-062)

> PRTCAS has no screen yet to verify a renewal from a business it has already approved, and isn't notified of it, so a renewed document can stay "Awaiting PRTCAS verification". Tell PRTCAS in **Messages** that you've uploaded it. (NEW-provider-41)

### Related
- Guide `provider-message` (message PRTCAS)
- [Check which compliance documents need renewing](#check-which-compliance-documents-need-renewing)
- [Get your business reinstated after an automatic suspension](#get-your-business-reinstated-after-an-automatic-suspension)
- [Your Provider Portal](your-portal.md)

### Help guide
```help-guide
id: provider-upload-renewal
version: 1
keywords: [renewal, renew, insurance, expiring, compliance document, expired, expired document, upload document, public liability, worker screening, suspended, suspension, reinstate]
personas: [provider]
entityCap: owner
prtcasOnly: false
modules: []
surface: desktop
route: /provider-portal/compliance
```

## Check which compliance documents need renewing

### What it's for
See each document your PRTCAS agreement needs, when it expires, and whether it needs renewing.
ProtectorCare also sends expiry reminders, but this page is the reliable place to check.

### Who can do this
- Owners and admins of your business's PRTCAS space.
- In a legacy workspace: the business's owners and admins, who are company admins or managers there.
- Field workers can't.

### Before you start
Nothing is needed first.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Provider portal → **Open my workspace** → **Compliance** in the row of links at the top |
| Owner or admin of a business with its own workspace (legacy) | Sidebar → **Care Operations** → **Compliance documents** |

Page: `/provider-portal/compliance`

### Steps
1. Open the **Compliance documents** page. `→ /provider-portal/compliance`
2. Find the document in the **Document** column. Documents you don't have to hold are marked optional.
3. Read its **Status**, and its **Expiry** date if it has one. **Detail** shows the reference number on record.
4. Renew every document whose status isn't **Current** or **Awaiting PRTCAS verification**.

### What you see after
- Each document shows one of these statuses:

| Status | What it means |
|---|---|
| "Missing" | No file is on record for this document. |
| "Expired — cannot deliver" | The expiry date has passed. This shows first, whatever PRTCAS decided about the file. For a required document, your business is suspended at the next daily check. |
| "Rejected — re-upload" | PRTCAS rejected the file. Upload a new one. |
| "Awaiting PRTCAS verification" | The document is saved but PRTCAS hasn't verified it. This shows even when the document expires within 90 days. |
| "{days} days — renew soon" | PRTCAS verified it, and it expires within 90 days. |
| "Current" | PRTCAS verified it, and it expires in more than 90 days or doesn't expire. |

- In a legacy workspace, the number beside **Compliance documents** in the sidebar counts the required documents that are missing, expired, rejected or due for renewal.
- Expiry reminders: once a day, ProtectorCare checks every document that expires. When one first comes within 90, 30, 7 and 1 day of its expiry date, every active member of your business gets a notification called "Compliance document expiring" that says "{business}: {document} expires in {days} day(s). Renew it to avoid suspension." It names the document by its code (for example `public_liability_insurance`), not by its label. In a legacy workspace it appears under the bell at the top of the page.
- A renewed document keeps the step of the last reminder sent for the old one. If you renewed after the 90-day reminder, the new document's 90-day reminder doesn't come; its 30, 7 and 1-day reminders still do.
- Reminders stop once your business is suspended.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No subcontractor agreement found for your account." | Your login isn't an active member of a care-provider business. | Ask your business's owner to check your access, or contact PRTCAS. |
| "Couldn't load this section. Please try again shortly." | The documents couldn't be loaded. | Refresh the page. If it keeps happening, contact PRTCAS. |

### Rules behind it
- The status is worked out in this order: missing, expired, rejected, waiting for PRTCAS, due within 90 days, current. — *Source:* `src/hooks/use-subcontractor-workspace.ts` · `"if (!doc || !doc.file_path) return { label: "Missing""` ; `src/hooks/use-subcontractor-workspace.ts` · `"if (daysLeft != null && daysLeft < 0) return { label: "Expired — cannot deliver""` ; `src/hooks/use-subcontractor-workspace.ts` · `"if (doc.status !== "verified") return { label: "Awaiting PRTCAS verification""` ; `src/hooks/use-subcontractor-workspace.ts` · `"if (daysLeft != null && daysLeft <= 90) return"`
- The list comes from PRTCAS's requirements for care-provider subcontractors. As set up, public liability insurance and the NDIS Worker Screening Check are required and expire, and professional indemnity insurance expires but is optional. — *Source:* `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','public_liability_insurance','Public liability insurance',true,true,10),"` ; `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','ndis_worker_check','NDIS Worker Screening Check',true,true,40),"` ; `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','professional_indemnity_insurance','Professional indemnity insurance',false,true,20),"`
- The police check, the witnessed statutory declaration and the subcontractor agreement are required and don't expire. The conflict-of-interest declaration is optional. — *Source:* `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','police_check','Police check',true,false,30),"` ; `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','statutory_declaration','Statutory declaration (witnessed)',true,false,50),"` ; `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','subcontractor_agreement','Subcontractor agreement',true,false,60),"` ; `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"('provider','conflict_of_interest','Conflict-of-interest declaration',false,false,70),"`
- The expiry check runs once a day. — *Source:* `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"SELECT cron.schedule('subcontractor-doc-expiries', '0 2 * * *'"`
- A reminder goes out once for each step of 90, 30, 7 and 1 day before expiry. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_window := CASE WHEN v_days <= 1 THEN '1d' WHEN v_days <= 7 THEN '1w' WHEN v_days <= 30 THEN '1m' WHEN v_days <= 90 THEN '3m' ELSE NULL END;"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"IF v_window IS NOT NULL AND r.last_reminder_window IS DISTINCT FROM v_window THEN"`
- Every active member of the business gets the reminder, but only while the business is active and the document hasn't expired yet. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"FROM public.business_entity_members m WHERE m.entity_id = r.entity_id AND m.active;"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"WHERE be.onboarding_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at >= current_date"`
- The reminder links to the firm portal, whose pages show the notification bell. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"'compliance_expiry', '/entity'"` ; `src/components/workspace/EntityWorkspaceLayout.tsx` · `"<NotificationCenter />"`
- A renewal doesn't clear the record of the last reminder sent, and a step that matches it is skipped. — *Source:* `src/components/entities/OnboardingForm.tsx` · `"status: "pending", uploaded_at: new Date().toISOString() };"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"UPDATE public.business_entity_documents SET last_reminder_window = v_window, last_reminder_at = now() WHERE id = r.id;"`
- The sidebar number counts required documents only. — *Source:* `src/hooks/use-sub-nav-badges.ts` · `"const docs = (ob?.requirements ?? []).filter((r) => r.is_required)"` ; `src/hooks/use-subcontractor-workspace.ts` · `""sub-compliance": (i.docs ?? []).filter((d) => d.tone === "accent").length"`

### Not available
> The page heading says "Kept current for the PRTCAS agreement — reminders at 90, 30 and 7 days before expiry.", but there is also a reminder 1 day before (GAP-063).

> The reminder's link opens the firm portal at `/entity`, which is built for plan-management and support-coordination firms, not this page (GAP-068). The pages of a PRTCAS space have no notification bell, so a space owner sees the reminders only under the bell in that firm portal (NEW-provider-11). Check the **Expiry** column here yourself.

### Related
- [Upload a compliance document renewal](#upload-a-compliance-document-renewal)
- [Get your business reinstated after an automatic suspension](#get-your-business-reinstated-after-an-automatic-suspension)

## Get your business reinstated after an automatic suspension

### What it's for
Find out what an automatic suspension stops, and ask PRTCAS to reinstate your business once every document
is current. ProtectorCare suspends a business by itself when a required document that expires is past its
expiry date, and it doesn't send a message when it does.

### Who can do this
- Owners and admins of your business's PRTCAS space, or of a business with its own workspace (legacy).
  Your workspace pages, including Compliance and Messages, stay open while your business is suspended.

### Before you start
- Upload a renewal for every document that shows **Expired — cannot deliver** (see [Upload a compliance document renewal](#upload-a-compliance-document-renewal)).

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | **Compliance** and **Messages** in the row of links at the top of your workspace |
| Owner or admin of a business with its own workspace (legacy) | Sidebar → **Care Operations** → **Compliance documents**, and Sidebar → **Communications** → **Messages** |

Page: `/provider-portal/compliance` and `/provider-portal/messages`

### Steps
1. Open the **Compliance documents** page. `→ /provider-portal/compliance`
2. Check that no document shows **Expired — cannot deliver**.
3. Open **Messages**. `→ /provider-portal/messages`
4. Click **New message**.
5. In **To**, leave **PRTCAS operations** chosen.
6. In the **Write a message** box, ask PRTCAS to reinstate your business and list the documents you renewed.
7. Click **Send**.

### What you see after
- "Reply sent" — your message is in your conversation with PRTCAS operations, who reply from their messaging centre.
- Your business stays suspended until PRTCAS reinstates it.

### If something goes wrong
While your business is suspended, these messages appear when you try to do something it stops.

| You see | What it means | What to do |
|---|---|---|
| "Booking not saved — {reason}", with the reason `subcontractor_not_active` | Visits can't be booked in your PRTCAS space while your business is suspended. | Renew the expired documents and ask PRTCAS to reinstate your business. |
| `subcontractor_not_active` | You tried to cancel a visit in your PRTCAS space while your business is suspended. | Ask PRTCAS to reinstate your business, or ask them to cancel the visit. |
| "Your subcontractor agreement isn't active — contact PRTCAS." | You tried to send a new client to PRTCAS for onboarding while your business is suspended. | Ask PRTCAS to reinstate your business first. |
| "Your subcontractor agreement isn't active, so you can't take on new clients." | You tried to accept a job board offer while your business is suspended. | Ask PRTCAS to reinstate your business first. |

### Rules behind it
- Once a day, ProtectorCare suspends any active business that holds a required, expiring document whose expiry date has passed. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"WHERE rq.entity_type = be.entity_type AND rq.is_required AND rq.has_expiry"` ; `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"AND d.expires_at IS NOT NULL AND d.expires_at < current_date);"` ; `supabase/migrations/20260721030000_subcontractor_onboarding_phase_a.sql` · `"SELECT cron.schedule('subcontractor-doc-expiries', '0 2 * * *'"`
- The suspension only changes the business's status to suspended. No notification is sent for it. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"UPDATE public.business_entities be SET onboarding_status='suspended', status='suspended', updated_at=now()"`
- While suspended, a PRTCAS space can't book or cancel visits, no business can send new clients to PRTCAS or accept job board offers, and no new claim to PRTCAS can be recorded for its visits. — *Source:* `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"if e.status <> 'active' or e.exited_at is not null then raise exception 'subcontractor_not_active'; end if;"` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"if v_status <> 'active' then raise exception 'subcontractor_not_active'; end if;"` ; `supabase/migrations/20260925100000_job_board.sql` · `"IF v_provider IS NULL OR v_estatus <> 'active' THEN RAISE EXCEPTION 'subcontractor_not_active'; END IF;"` ; `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"this subcontractor cannot claim for care until it has completed onboarding and PRTCAS has approved it"`
- A renewal doesn't change a suspended business's status: the automatic check that moves a business forward only runs while it is still onboarding. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"if v_status not in ('invited','onboarding','submitted','changes_requested') then return; end if;"`
- Only PRTCAS staff can set a business back to active, by approving it. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"onboarding_status = case _decision when 'approve' then 'active'"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"if not (public.get_user_tenant_id(v_uid) is not distinct from v_tenant"`
- Your workspace and your messages to PRTCAS keep working while you are suspended, because they don't check the business's status. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"where b.entity_type = 'provider' and b.exited_at is null"` ; `supabase/migrations/20260928140000_subcontractor_design.sql` · `"if v_uid is null or v_entity is null then raise exception 'not_authorised'; end if;"`
- Expiry reminders stop while the business is suspended. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"WHERE be.onboarding_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at >= current_date"`

### Not available
> A renewal doesn't reinstate a suspended business, and there is no button to ask for it. PRTCAS has to approve your business again (GAP-062). PRTCAS's own screens can't yet fully reinstate a business that was suspended automatically, so ask PRTCAS early and keep in touch until your business is active again (NEW-provider-42).

### Related
- Guide `provider-message` (message PRTCAS)
- [Upload a compliance document renewal](#upload-a-compliance-document-renewal)
- [Check which compliance documents need renewing](#check-which-compliance-documents-need-renewing)
