---
title: "Clients, bookings and the job board"
personas: [provider]
roles: []
modules: []
routes: [/provider-portal, /provider-portal/clients, /provider-portal/shifts, /provider-portal/care-notes, /provider-portal/jobs]
sources:
  - src/pages/subcontractor/SubClients.tsx
  - src/pages/subcontractor/SubShifts.tsx
  - src/pages/subcontractor/SubCareNotes.tsx
  - src/pages/subcontractor/SubJobs.tsx
  - src/pages/subcontractor/SubcontractorShell.tsx
  - src/pages/ProviderPortal.tsx
  - src/components/AppSidebar.tsx
  - src/components/plan-extraction/PlanExtractPanel.tsx
  - src/lib/plan-extraction.ts
  - src/hooks/use-subcontractor-workspace.ts
  - src/hooks/use-job-board.ts
  - supabase/migrations/20261002021000_subcontractor_space_shifts.sql
  - supabase/migrations/20261002020800_subcontractor_space_workspace.sql
  - supabase/migrations/20261002020700_subcontractor_prtcas_space.sql
  - supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql
  - supabase/migrations/20260925100000_job_board.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql
  - supabase/migrations/20261028160000_shift_authorisation_guard.sql
covers: [PR-02, PR-03, PR-07]
gaps: [GAP-069, NEW-provider-11, NEW-provider-12, NEW-provider-21, NEW-provider-22, NEW-provider-23]
status: current
last_verified: 444becf
---

# Clients, bookings and the job board

These pages of the provider workspace are where a care-provider subcontractor brings a new client to
[PRTCAS](../_glossary.md#prtcas), books visits for its clients with its own workers, cancels a visit,
reads the notes its workers file, and takes on clients offered through the job board. Under
[BR-1](../_glossary.md#br-1) every subcontractor works under PRTCAS. A subcontractor approved since BR-1
works in a [subcontractor space](../_glossary.md#subcontractor-space) that PRTCAS manages for it, with a
bar of workspace links at the top of the screen. Subcontractors approved before BR-1 may still have their own
(legacy) workspace, with the full ProtectorCare sidebar. Each task below says where the two differ. You
only ever see your own clients: you can't add a client yourself (PRTCAS activates every client you send
it), and you can't see other subcontractors' clients.

## Onboard a new client to PRTCAS

### What it's for
Send PRTCAS the details of a new client you want to deliver services to, so PRTCAS can verify the funding
and activate them. The client appears in My clients only after PRTCAS activates them.

### Who can do this
- In a PRTCAS space: the owners and admins of your subcontractor firm. The workspace pages open only for
  them; field workers are sent back to the read-only overview at `/provider-portal`.
- In an own (legacy) workspace: company admins and managers of the workspace can open the page, but the
  request can be sent only from a login that is a member of the subcontractor firm (not a field worker).
- The server accepts the request from an owner or admin of an active subcontractor, or, in a legacy
  workspace, from its company admins and managers. The page itself enables **Send to PRTCAS** only for
  members of the firm.

### Before you start
- Have the client's care plan or service agreement to hand (PDF, DOCX or a photo). It is optional, but PRTCAS uses it to verify the funding.
- Know how the service is funded and what you will deliver: **Funding** and **Service you’ll deliver** are required.

### Where
| You are | How to get there |
|---|---|
| PRTCAS space (owner or admin) | On `/provider-portal`, click **Open my workspace**. The workspace opens on **My clients**. |
| Own (legacy) workspace (owner or admin) | Sidebar → **Care Operations** → **My clients**. Opening `/provider-portal` also takes you there. |
| Own (legacy) workspace (other company admin or manager) | Not in your sidebar (NEW-provider-12). Opening `/provider-portal` takes you to **My clients**, but **Send to PRTCAS** stays greyed out for you. |

Page: `/provider-portal/clients`

### Steps
1. Open **My clients**. `→ /provider-portal/clients`
2. Click **+ Onboard client**.
3. Optional: in **Care plan or service agreement (PDF, DOCX or photo)**, choose the file. A PDF or DOCX is read and the details it finds are filled in below. Check every field.
4. Type the **Client’s name**, and the **Date of birth** if you have it.
5. Choose how the service is paid for in **Funding**: **NDIS**, **Home Care Package**, **Support at Home**, **CHSP** or **Other**.
6. Add the plan or package detail in **Funding detail**.
7. Describe the service in **Service you’ll deliver**, and how often in **Schedule**.
8. Fill in **Service address**, **Email (for their portal invite)**, **Phone** and **Notes for PRTCAS** as needed.
9. Click **Send to PRTCAS**.

Support at Home replaced Home Care Packages on 1 November 2025, but **Funding** still lists the old name
(see [HCP](../_glossary.md#hcp)).

### What you see after
- "Sent to PRTCAS — they verify funding and activate; the client then appears in My clients" — the request is listed in **My clients** with the status **Awaiting PRTCAS activation**, and PRTCAS's managers get a notification to verify and activate it.
- When PRTCAS activates the client, the request is replaced by the client's own row with the status **Active** and a **Book service** button. The service and schedule you sent become the client's approved service.
- If PRTCAS declines, the row shows **Not activated** followed by PRTCAS's reason.
- To take back a request that is still waiting, click **Withdraw** on its row. You see "Request withdrawn" and the row disappears.
- After you choose a PDF or DOCX, "Extracted from {file} — review every field below. Nothing is saved until you confirm." means the details were read and filled in. The file is attached to the request either way.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Enter the client’s name." | The name box is empty or has only one character. | Type the client's name. |
| "Choose how the service is funded." | Nothing is chosen in **Funding**. | Choose a funding type. |
| "Describe the service you’ll deliver." | **Service you’ll deliver** is empty or has only one character. | Describe the service. |
| "The email address doesn’t look right." | The email isn't in the form name@domain. | Fix the email, or leave it empty. |
| "{file} is attached, but only PDF and DOCX plans can be read automatically — enter the details below by hand." | You chose a photo or another kind of file. It is still attached to the request. | Type the details yourself. |
| "Could not read any text from the plan. Try a text-based PDF/DOCX, or enter the details by hand." | The file has no readable text (for example a scan). It is still attached. | Type the details yourself. |
| "Your subcontractor agreement isn’t active — contact PRTCAS." | Your subcontractor isn't active with PRTCAS, so it can't take on clients. | Contact PRTCAS. |
| "The document couldn’t be attached — please try again." | The file wasn't stored in your firm's folder for this request. | Send the request again. |
| "Only your organisation’s owners and managers can do this." | Your login isn't an owner or admin of the subcontractor firm (or you tried to withdraw a request that is no longer waiting). | Ask an owner or admin of your firm to send it. |
| "Read-only access — changes aren’t allowed." | You are signed in with read-only (auditor) access. | Sign in with your own login. |
| "Something went wrong — please try again." | The request or its file couldn't be saved. | Try again. If it keeps happening, contact PRTCAS. |

### Rules behind it
- The form checks your entries before anything is sent: a name and a service of at least 2 characters, a funding type, and a valid email if you give one. — *Source:* `src/hooks/use-subcontractor-workspace.ts` · `"if (d.name.trim().length < 2)"`
- **Send to PRTCAS** stays greyed out until your login is matched to your subcontractor firm as a member who isn't a field worker. — *Source:* `src/pages/subcontractor/SubClients.tsx` · `"disabled={submit.isPending || !entity.data}"`; `src/hooks/use-subcontractor-workspace.ts` · `"The provider (subcontractor) entity the caller owns or administers."`
- The server takes the request from an owner or admin of the subcontractor, or from a company admin or manager of a legacy workspace's own organisation. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"select coalesce(public._my_subcontractor_entity(), public._my_space_entity());"` ; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"or (b.own_tenant_id = public.get_user_tenant_id(auth.uid())"`
- Reading the document only fills in the form. Nothing is saved until you click **Send to PRTCAS**. — *Source:* `src/components/plan-extraction/PlanExtractPanel.tsx` · `"nothing is saved until they press the dialog's own submit button"`
- The server refuses the request when your subcontractor isn't active, and refuses a file that isn't stored in your firm's own folder for this request. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"if v_status <> 'active' then raise exception 'subcontractor_not_active'; end if;"`; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"raise exception 'invalid_file_path'"`
- The request belongs to PRTCAS, and PRTCAS's managers and company admins are notified. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"Subcontractor client to activate"`
- You can withdraw a request only while it is still waiting for PRTCAS. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"where r.id = _request_id and r.status = 'submitted'"`
- An activated request sets the client's approved service: its service, funding detail and schedule. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"where r.entity_id = v_entity and r.client_id = m.participant_id and r.status = 'activated'"`
- Clients you onboard count towards unlocking in-house coordination at 5 clients. — *Source:* `src/pages/subcontractor/SubClients.tsx` · `"in-house coordination unlocks at 5 clients this subcontractor onboarded"`

### Related
- [Book a service visit for your client](#book-a-service-visit-for-your-client)
- [Accept a job board offer](#accept-a-job-board-offer): the other way to take on a client.
- [Subcontractor space](../_glossary.md#subcontractor-space)

### Help guide
```help-guide
id: provider-onboard-client
version: 1
keywords: [onboard client, new client, activation, add client, send to prtcas, refer client]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/clients
```

## Book a service visit for your client

### What it's for
Book a visit for one of your active clients, with one of your own workers whose screening is current. The
visit lands in the worker's app, and once it is delivered with a geofence-verified check-in it becomes a
line on your invoice to PRTCAS.

### Who can do this
- In a PRTCAS space: the owners and admins of your subcontractor firm. The booking is checked by the
  server against your clients, your workers and the client's approved service.
- In an own (legacy) workspace: company admins and managers of the workspace. The booking is saved
  straight into your own workspace.

### Before you start
- The client shows **Active** in **My clients** and has an approved service from an activated onboarding request or an accepted job-board offer.
- At least one of your workers has current screening. If none has, the **Worker** list shows **No cleared workers**.
- The visit must start and finish on the same day, today or later.

### Where
| You are | How to get there |
|---|---|
| PRTCAS space (owner or admin) | On `/provider-portal`, click **Open my workspace**, then click **Shifts & schedule** in the bar at the top. |
| Own (legacy) workspace (owner or admin) | Sidebar → **Care Operations** → **Shifts & schedule**. |
| Own (legacy) workspace (other company admin or manager) | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/shifts` in your browser. |
| Either, starting from a client | In **My clients**, click **Book service** on the client's row. The booking opens with that client already chosen. |

Page: `/provider-portal/shifts`

### Steps
1. Open **Shifts & schedule**. `→ /provider-portal/shifts`
2. Click **+ Book service**.
3. Under **Choose a client**, click **Select** on the client's card. Only cards marked **Bookable** have the button.
4. Check **Date**. It starts at the next date in the client's repeating pattern, or today.
5. Set **Start** and choose a **Duration**.
6. Choose the **Worker**. Workers whose screening isn't current are greyed out.
7. In **Repeats**, choose **One-off**, **Weekly**, **Fortnightly** or **Monthly**.
8. Click **Confirm booking**.

### What you see after
- "Booked — visit scheduled" — the visit is booked and appears on that worker's schedule in the worker app.
- The visit is listed with **Attendance** "Booked — {worker}" and **Invoice line** "Will bill on completion".
- If the client's row in **My clients** says "No service location yet — visits can’t be geofence-verified or billed until PRTCAS sets it.", the visit can still go ahead, but it can't become an invoice line until PRTCAS pins the client's location.
- After the visit, **Geofence** shows **Verified**, **Outside geofence**, **Not verifiable** or **No check-in**. Only a verified visit becomes a billable line on that month's invoice to PRTCAS.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No approved service is on record for this client yet, so there is no scope to book within. Ask PRTCAS to confirm the agreement; anything outside it needs a client request approved by the support coordinator." | The client has no approved service (shown as **Scope unknown**), so there is nothing to book against. | Ask PRTCAS to confirm the client's agreement. |
| "A visit can’t run past midnight — choose an earlier start or shorter duration." | The start time plus the duration goes past midnight. **Confirm booking** stays greyed out. | Choose an earlier **Start** or a shorter **Duration**. |
| "No clients to book yet — PRTCAS activates clients engaged to you." | You have no clients yet. | Onboard a client, or accept a job-board offer. |
| "Booking not saved — {reason}" | The booking was refused. The reason is the server's code or sentence, listed in the rows below. | See the matching row. |
| `client_not_yours` | Shown after "Booking not saved —". The client isn't allocated to your space (any more). | Refresh the page. If the client should be yours, contact PRTCAS. |
| `no_approved_scope` | Shown after "Booking not saved —". In a PRTCAS space, the client has no approved service from an activated onboarding request or an accepted job-board offer. | Ask PRTCAS to confirm the client's agreement. |
| `date_in_past` | Shown after "Booking not saved —". The date is before today. | Choose today or a later date. |
| `invalid_times` | Shown after "Booking not saved —". The visit doesn't end after it starts. | Change **Start** or **Duration**. |
| `service_required` | Shown after "Booking not saved —". The client's approved service has no service name. | Ask PRTCAS to confirm the client's agreement. |
| `worker_not_yours` | Shown after "Booking not saved —". The worker isn't one of your active workers. | Choose another worker, or check **My workers**. |
| `subcontractor_not_active` | Shown after "Booking not saved —". Your subcontractor isn't active with PRTCAS. | Contact PRTCAS. |
| "subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it" | Shown after "Booking not saved —". PRTCAS hasn't approved your subcontractor to deliver care, or has suspended it. | Contact PRTCAS. |
| "Cannot roster this worker: {reason} (screening gate — no role may override; renew the document or choose another worker)" | Shown after "Booking not saved —". The worker is missing a current screening check or another required document on the visit date. | Choose another worker, or have the document renewed first. |
| "This worker already has a shift at that time ({visit}). A worker can only be on one shift at a time — move or reassign one of them. Group activities may overlap only when both shifts bill a group-activity item." | Shown after "Booking not saved —". The worker is already booked at that time. | Choose another worker or another time. |
| "Couldn't load this section. Please try again shortly." | Your clients or visits couldn't be loaded. | Refresh the page. |

### Rules behind it
- In a PRTCAS space the server checks every booking: the client must be allocated to you and have an approved service, the date must be today or later, the visit must end after it starts, and the worker must be one of your own active workers. — *Source:* `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"raise exception 'no_approved_scope'"`; `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"raise exception 'worker_not_yours'"`
- A client's approved service comes from the onboarding request PRTCAS activated, or from the job-board listing you accepted. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"case when rq.id is not null then 'onboarding' else 'job_board' end"`
- In an own (legacy) workspace the booking is written straight into your workspace, so the approved-service and date checks run only in your browser. The screening and double-booking checks below still apply. — *Source:* `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"Legacy own-tenant workspaces keep booking directly in their tenant (unchanged)."`; `src/pages/subcontractor/SubShifts.tsx` · `"BR-1 space: no tenant — the booking goes through sub_book_shift."`
- Only workers with current screening can be chosen, and the server refuses any worker who is missing a required document on the visit date. No role can override this. — *Source:* `src/pages/subcontractor/SubShifts.tsx` · `"Only workers with current screening can be assigned."`; `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"Cannot roster this worker: % (screening gate — no role may override"`
- A worker can be on only one visit at a time. — *Source:* `supabase/migrations/20261028120000_worker_shift_guards_review_fixes.sql` · `"A worker can only be on one shift at a time"`
- **Repeats** is saved on the one visit you book. Nothing creates the later visits; the next booking's date starts at the next date in the pattern. — *Source:* `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"_recurrence is not null, _recurrence, e.id)"`; `src/hooks/use-subcontractor-workspace.ts` · `"The date a new booking defaults to: the next date on the client's repeating pattern"`
- A new visit starts unauthorised: the support coordinator and PRTCAS authorise it. — *Source:* `supabase/migrations/20261028160000_shift_authorisation_guard.sql` · `"a new shift starts unauthorised"`
- Your workers can work only your own visits, and they are paid by you, not through PRTCAS payroll. — *Source:* `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"that worker belongs to a PRTCAS subcontractor and can only work its own visits"`; `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"this worker is paid by their subcontractor, not through PRTCAS payroll"`

### Not available
> Refused bookings have no plain-English explanation yet: the message shows the server's code (such as `no_approved_scope`) or the server's own sentence. Each one is listed with what it means. (GAP-069)

> **Repeats** doesn't book the later visits. Choosing **Weekly**, **Fortnightly** or **Monthly** books this one visit and marks it as repeating, so book each later visit yourself. **Date** starts at the next date in the pattern each time. (NEW-provider-21)

> The confirmation also says the worker was "notified in the worker app", but no notification is sent. Tell the worker about the visit yourself. (NEW-provider-22)

### Related
- [Cancel an upcoming visit](#cancel-an-upcoming-visit)
- [Onboard a new client to PRTCAS](#onboard-a-new-client-to-prtcas)
- Guide `provider-add-worker`: add a worker and get their screening recorded.

### Help guide
```help-guide
id: provider-book-visit
version: 1
keywords: [book, visit, book a visit, book service, booking, shift, schedule, roster worker, repeats, recurring visit, greyed out, screening, cleared worker, can't book]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/shifts
```

## Cancel an upcoming visit

### What it's for
Cancel a booked visit that hasn't started yet, giving a reason. The page has no way to move a visit or
change its worker, so to change a visit, cancel it and book a new one.

### Who can do this
- In a PRTCAS space: the owners and admins of your subcontractor firm.
- An own (legacy) workspace has no **Cancel visit** button on this page.

### Before you start
- Your business works in a PRTCAS space. A legacy workspace has no **Cancel visit** button.
- The visit is dated today or later, isn't completed or already cancelled, and the worker hasn't checked in.
- Have the reason ready: it needs at least 3 characters.

### Where
| You are | How to get there |
|---|---|
| PRTCAS space (owner or admin) | On `/provider-portal`, click **Open my workspace**, then click **Shifts & schedule** in the bar at the top. |

Page: `/provider-portal/shifts`

### Steps
1. Open **Shifts & schedule**. `→ /provider-portal/shifts`
2. Find the visit and click **Cancel visit** on its row.
3. In the box that asks why the visit is cancelled, type the reason and click OK.

### What you see after
- "Visit cancelled" — the visit's **Attendance** shows **Cancelled** and its **Invoice line** shows a dash. Your reason is added to the visit's notes.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "A reason is needed to cancel" | You left the box empty or closed it. Nothing was cancelled. | Click **Cancel visit** again and type a reason. |
| `reason_required` | The reason has fewer than 3 characters. | Give a longer reason. |
| `visit_already_started` | The worker has already checked in. | Contact the worker; a started visit can't be cancelled here. |
| `shift_not_changeable` | The visit is completed, already cancelled, or dated before today. | Nothing to do: only upcoming visits can be cancelled. |
| `shift_not_yours` | The visit isn't in your space. | Refresh the page. |
| `subcontractor_not_active` | Your subcontractor isn't active with PRTCAS. | Contact PRTCAS. |

### Rules behind it
- The button appears only on visits dated today or later that aren't completed or cancelled and have no check-in, and only in a PRTCAS space. — *Source:* `src/pages/subcontractor/SubShifts.tsx` · `"!v?.checked_in_at && ("`; `src/pages/subcontractor/SubShifts.tsx` · `"{isSpace && ("`
- The server needs a reason of at least 3 characters, and adds it to the visit's notes. — *Source:* `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"if coalesce(length(btrim(_reason)), 0) < 3 then raise exception 'reason_required'; end if;"`; `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"Cancelled by subcontractor:"`
- The page only cancels: it never moves a visit or changes its worker. — *Source:* `src/pages/subcontractor/SubShifts.tsx` · `"_cancel: true"`
- Every cancellation is recorded in the audit log with its reason. — *Source:* `supabase/migrations/20261002021000_subcontractor_space_shifts.sql` · `"sub_space_shift_cancelled"`

### Not available
> There is no cancel form yet: **Cancel visit** opens your browser's own question box, and a refusal shows the server's code (such as `reason_required`). Each code is listed with what it means. (GAP-069)

> You can't move a visit to another time or give it to another worker from this page. Cancel it and book a new one. (NEW-provider-23)

### Related
- [Book a service visit for your client](#book-a-service-visit-for-your-client)

### Help guide
```help-guide
id: provider-cancel-visit
version: 1
keywords: [cancel visit, cancel shift, cancel booking, cancel]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/shifts
```

## Read your workers' visit notes

### What it's for
Read the notes your workers file at checkout for your own clients. The notes are read-only, and PRTCAS can
see them for compliance.

### Who can do this
- In a PRTCAS space: the owners and admins of your subcontractor firm.
- In an own (legacy) workspace: company admins and managers of the workspace.
- The notes come from a server function that returns only notes on your own visits.

### Before you start
- A note appears only after a worker files it when they check out of a visit in the worker app.

### Where
| You are | How to get there |
|---|---|
| PRTCAS space (owner or admin) | On `/provider-portal`, click **Open my workspace**, then click **Care notes** in the bar at the top. |
| Own (legacy) workspace (owner or admin) | Sidebar → **Care Operations** → **Care notes & wellbeing**. |
| Own (legacy) workspace (other company admin or manager) | Not in your sidebar (NEW-provider-12). Go to `/provider-portal/care-notes` in your browser. |

Page: `/provider-portal/care-notes`

### Steps
1. Open **Care notes** (in an own workspace, **Care notes & wellbeing**). `→ /provider-portal/care-notes`
2. Find the client in the **Client** column. **Visit** shows the visit date and the worker, and **Note** shows what the worker wrote.

### What you see after
- Each note shows **Filed** under **Status**. There is nothing to edit or approve.
- "No visit notes yet. Workers file them in the app when they check out." — none of your workers has filed a note yet.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load this section. Please try again shortly." | The notes couldn't be loaded. | Refresh the page. |

### Rules behind it
- Only notes on your own visits, for your current clients, are returned: the newest 200. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"where n.shift_id in (select public._sub_shift_ids(v_entity))"`
- The page shows the notes filed at visit checkout and has no controls to change them. — *Source:* `src/pages/subcontractor/SubCareNotes.tsx` · `"Notes filed at visit checkout for the subcontractor's own clients"`

### Related
- [Book a service visit for your client](#book-a-service-visit-for-your-client)

### Help guide
```help-guide
id: provider-care-notes
version: 1
keywords: [care notes, visit notes, wellbeing, notes, checkout notes]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/care-notes
```

## Accept a job board offer

### What it's for
Take on a client whose support coordinator has approved a request for a different subcontractor: the first
subcontractor to accept takes the client on. You can also decline an offer you don't want.

### Who can do this
- The owners and admins of your subcontractor firm, in a PRTCAS space or an own (legacy) workspace. The
  server shows and accepts offers only for owner or admin members of the firm the offer was made to, so
  other company admins and managers of a legacy workspace see no offers.

### Before you start
- An offer reaches you only after the client's support coordinator approves the listing and confirms the client agreed to a different subcontractor.
- Answer before the respond-by date shown on the offer.
- Your subcontractor must be active with PRTCAS.

### Where
| You are | How to get there |
|---|---|
| PRTCAS space (owner or admin) | On `/provider-portal`, click **Open my workspace**, then click **Job board** in the bar at the top. |
| Own (legacy) workspace (owner or admin) | Sidebar → **Care Operations** → **Job board**. |

Page: `/provider-portal/jobs`

### Steps
1. Open **Job board**. `→ /provider-portal/jobs`
2. Read the open offer: the service, how often, the hours per visit, the suburb, the start date and the support coordinator who approved it.
3. Click **Accept offer** to take the client on, or **Decline** to pass.

### What you see after
- "Accepted — client added to My clients; visits will convert to invoice lines" — the offer shows the client's name and **Accepted — client added**. The client is in **My clients** with the listing's service as their approved service, so you can book visits straight away.
- "Declined — the offer stays open to the other available subcontractors" — the offer shows **Declined**.
- An open offer is tagged "Offer · respond by {date}". Offers you didn't take change to **Taken by another subcontractor** when someone else accepts, or **Expired** after the respond-by date.
- Until you accept, the offer shows "Client requested support — identity shared on acceptance".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "This offer is no longer open — another subcontractor may have accepted it." | Someone else accepted first, or the offer was already answered. | Nothing to do. Refresh the page. |
| "This listing is no longer open." | The listing was filled or withdrawn. | Nothing to do. |
| "The response window for this offer has passed." | The respond-by date has passed. | Nothing to do: the offer can't be accepted now. |
| "Your subcontractor agreement isn’t active, so you can’t take on new clients." | Your subcontractor isn't active with PRTCAS. | Contact PRTCAS. |
| "subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it" | PRTCAS hasn't approved your subcontractor to deliver care, or has suspended it. | Contact PRTCAS. |
| "You can’t act on this listing." | Your login isn't an owner or admin of the firm the offer was made to. | Ask an owner or admin of your firm. |
| "Read-only access — changes are disabled." | You are signed in with read-only (auditor) access. | Sign in with your own login. |
| "Couldn't load this section. Please try again shortly." | The offers couldn't be loaded. | Refresh the page. |

### Rules behind it
- The first subcontractor to accept takes the client, and the offers to everyone else are withdrawn. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"First accept wins (the listing row lock serialises concurrent accepts)."`
- Accepting allocates the client to your subcontractor straight away: there is no PRTCAS activation step. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"INSERT INTO ndis.provider_allocations (provider_id, participant_id, allocated_by, status, notes)"`
- An offer can't be accepted after its respond-by date (Sydney time). The support coordinator sets the window, from 1 to 14 days (3 by default). — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"RAISE EXCEPTION 'offer_expired'"`; `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"_respond_days NOT BETWEEN 1 AND 14"`
- Only owners and admins of the firm see and answer its offers. — *Source:* `supabase/migrations/20260925100000_job_board.sql` · `"m.role IN ('owner','admin')"`
- The client's name, the funding note and the details are shown only once you have accepted. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"Free text can identify the participant: only once this subcontractor has taken the work."`
- An approved listing is offered to every active subcontractor approved by PRTCAS (spaces and own workspaces), except one already serving the client and one the listing excludes. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"BR-1: spaces get offers too"`
- The support coordinator must confirm the client consented before a listing is offered. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"RAISE EXCEPTION 'consent_required'"`

### Not available
> A PRTCAS space has no notification bell, so nothing in your workspace tells you a new offer has arrived. Check **Job board** regularly, because offers have a respond-by date. (NEW-provider-11)

### Related
- [Book a service visit for your client](#book-a-service-visit-for-your-client)
- [Onboard a new client to PRTCAS](#onboard-a-new-client-to-prtcas)

### Help guide
```help-guide
id: provider-accept-job
version: 1
keywords: [job board, offer, accept, accept offer, decline offer, new client]
personas: [provider]
entityCap: owner
modules: []
surface: desktop
route: /provider-portal/jobs
```
