---
title: Your Provider Portal
personas: [provider]
roles: []
modules: []
routes:
  - /provider-portal
  - /provider-portal/clients
  - /provider-portal/shifts
  - /provider-portal/care-notes
  - /provider-portal/jobs
  - /provider-portal/compliance
  - /provider-portal/invoices
  - /provider-portal/remittance
  - /provider-portal/accounting
  - /provider-portal/messages
  - /provider-portal/workers
  - /provider-portal/portals
  - /provider-portal/coordination
  - /provider-portal/api
  - /entity?s=organisation
sources:
  - src/pages/ProviderPortal.tsx
  - src/components/subcontractor/SubcontractorRulePanels.tsx
  - src/pages/subcontractor/SubcontractorShell.tsx
  - src/lib/subcontractor-eligibility.ts
  - src/hooks/use-subcontractor-workspace.ts
  - src/components/entities/ParticipantCareLog.tsx
  - src/components/entities/ParticipantReports.tsx
  - src/components/entities/FamilyRequestsPanel.tsx
  - src/components/QueryError.tsx
  - src/lib/edge-function-error.ts
  - src/components/AppSidebar.tsx
  - src/components/ProtectedRoute.tsx
  - src/pages/Login.tsx
  - src/App.tsx
  - src/lib/mobile-redirect.ts
  - supabase/functions/provider-portal/index.ts
  - supabase/functions/participant-reports/index.ts
  - supabase/migrations/20261002020700_subcontractor_prtcas_space.sql
  - supabase/migrations/20261002020800_subcontractor_space_workspace.sql
  - supabase/migrations/20261002020900_subcontractor_space_workers.sql
  - supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql
  - supabase/migrations/20260722210000_subcontractor_claim_reconciliation.sql
  - supabase/migrations/20260722220000_retire_log_participant_shift.sql
  - supabase/migrations/20260722230000_worker_authority_tightening.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql
  - supabase/migrations/20260928140000_subcontractor_design.sql
  - docs/business-rules.md
covers: [PR-01]
gaps: [GAP-067, GAP-068, GAP-070, NEW-provider-11, NEW-provider-12, NEW-provider-13, NEW-provider-15]
status: current
last_verified: 444becf
---

# Your Provider Portal

The Provider Portal is where a care-provider subcontractor works under [PRTCAS](../_glossary.md#prtcas).
Under [BR-1](../_glossary.md#br-1), a subcontractor is not NDIS- or aged-care-registered, so PRTCAS holds
the registration and the subcontractor delivers care to PRTCAS clients allocated to it. Once PRTCAS
approves your onboarding, your business works in a [subcontractor space](../_glossary.md#subcontractor-space):
an area inside PRTCAS with no organisation of its own. A few businesses approved before that change still
have their own workspace ("legacy"). This page covers the overview page at `/provider-portal`, how to get
around the workspace, how to tell which kind of workspace you have, and what field workers see. The
overview doesn't book visits, manage workers or send invoices: those are in the workspace sections, each
described on its own page in this folder. A login that works in a PRTCAS space has no account settings
page (GAP-067).

## Open the Provider Portal and get around your workspace

### What it's for
Get from the Provider Portal overview to each section of your workspace, and back again.

### Who can do this
- Owners and admins of a business that works in a PRTCAS space. The workspace pages check, through the server, that your login is an active owner or admin of an approved space. Anyone else who opens a workspace page is sent back to the overview.
- Company admins and managers of a legacy workspace. Your business has its own organisation, so the workspace pages open inside the full app. The workspace links are in the sidebar only for the business's owners and admins (its members). Another company admin or manager of the workspace can open the same pages by their address, for example `/provider-portal/clients` (NEW-provider-12).
- Field workers see the overview only. See [Use the Provider Portal as a field worker](#use-the-provider-portal-as-a-field-worker).

### Before you start
- PRTCAS has approved your business's onboarding.
- If your login must complete an MFA step, you are asked for your code before any Provider Portal page opens.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Signing in opens the **Provider Portal**. From a workspace page, click your business name beside **PRTCAS space** at the top left. |
| Owner or admin of a legacy workspace | Signing in opens your dashboard. Use the sidebar: **Care Operations** → **My clients**, and the other workspace links. |
| Other company admin or manager of a legacy workspace | The workspace links aren't in your sidebar. Go to `/provider-portal` in your browser, which takes you to **My clients**, and type the address of each other section, for example `/provider-portal/invoices`. |
| Field worker in a PRTCAS space | Signing in on the web opens the **Provider Portal**. |

Page: `/provider-portal`

### Steps
1. Sign in. The **Provider Portal** overview opens. `→ /provider-portal`
2. Click **Open my workspace**. The **My clients** section opens. `→ /provider-portal/clients`
3. Click a section in the menu across the top, for example **Shifts & schedule**. On a phone, swipe the menu sideways to see the rest of it.
4. Click your business name beside **PRTCAS space** at the top left to go back to the overview. `→ /provider-portal`
5. Click **Sign out** at the top right when you have finished.

### What you see after
- The section you are on is highlighted in the menu, and its title and a short description appear under the menu.
- The menu in a PRTCAS space has these sections, in this order: **My clients**, **Shifts & schedule**, **Care notes**, **Job board**, **Compliance**, **Invoices to PRTCAS**, **Remittance**, **Accounting**, **Messages**, **My workers**, **My portals** and **Coordination**.
- In a legacy workspace, for the business's owners and admins, the same sections are in the sidebar, grouped under **Care Operations**, **Finance**, **Human Resources**, **Communications**, **Portals** and **Platform**. Three have longer names there: **Care notes & wellbeing**, **Compliance documents** and **Accounting integrations**. The sidebar also has **API / MCP connections**, and it has no **Coordination** link.
- A company admin or manager of a legacy workspace who opens the **Provider Portal** is taken straight to **My clients**.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load this section. Please try again shortly." | The workspace section you opened couldn't load its list. | Reload the page after a few minutes. If it keeps happening, contact PRTCAS. |
| "Couldn't load your portal. Please try again shortly." | The overview couldn't load your participants and remittances. | Reload the page after a few minutes. |
| "No provider access" | Your login isn't linked to a provider record, so the overview has nothing to show. | Contact PRTCAS. |

### Rules behind it
- Signing in sends a login that holds the provider role, and no admin or manager role, to the Provider Portal. — *Source:* `src/pages/Login.tsx` · `"if (roles.includes("provider")) return "/provider-portal";"`
- A workspace page uses the slim PRTCAS space frame when your business works in a space, the full app for a company admin or manager of a legacy workspace, and sends everyone else back to the overview. — *Source:* `src/pages/subcontractor/SubcontractorShell.tsx` · `"if (ctx.data?.mode === "space") {"` ; `src/pages/subcontractor/SubcontractorShell.tsx` · `"if (!tenant || !isManager) return <Navigate to="/provider-portal" replace />;"`
- The server decides which kind of workspace you have: a business with no organisation of its own is a space. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"'mode', case when e.own_tenant_id is null then 'space' else 'tenant' end"`
- A legacy workspace's sidebar shows the workspace links, and only those, to a login that is a member of the business other than a field worker. Nobody else gets the links. — *Source:* `src/components/AppSidebar.tsx` · `"isSubcontractor: !!tenant && (myEntities ?? []).some((e) => e.entity_type === "provider" && e.member_role !== "field_worker"),"` ; `src/components/AppSidebar.tsx` · `".filter((l) => !navCtx.isSubcontractor || l.id.startsWith("sub-"))"`
- The Provider Portal pages check only for the MFA step. Which participants and records you see is decided by the server for your login. — *Source:* `src/App.tsx` · `"if (mfaRequired) return <Navigate to="/mfa" state={{ from: location }} replace />;"`
- On a phone the Provider Portal stays open in the browser. It is not swapped for the worker app. — *Source:* `src/lib/mobile-redirect.ts` · `"const PORTAL_PREFIXES = ["/family", "/family-portal", "/client", "/entity", "/auditor", "/auditor-portal", "/provider-portal"];"`

### Not available
> A login that works in a PRTCAS space has no account settings page. Opening one brings you back to the Provider Portal, so you can't change your password or turn on MFA in the app. To change your password, sign out and use **Forgot password?** on the sign-in page. (GAP-067)

> The PRTCAS space menu has no link to your business details. They are on the Organisation section of the firm portal at `/entity?s=organisation`. That portal also lists Home, Participants and Plan & budgets, which are built for support-coordination firms. (GAP-068)

> A PRTCAS space has no notification bell, so the notifications sent to you, such as new job offers, compliance document reminders, client replies and the steps of leaving PRTCAS, don't show anywhere in your workspace. Check **Job board**, **Compliance** and **Messages** yourself. (NEW-provider-11)

> In a legacy workspace, a company admin or manager who isn't a member of the business can open every workspace page, but the sidebar has no link to any of them. Type the page's address instead, for example `/provider-portal/clients`. (NEW-provider-12)

### Related
- [Tell whether your business works in a PRTCAS space or its own workspace](#tell-whether-your-business-works-in-a-prtcas-space-or-its-own-workspace)
- [Check your PRTCAS space at a glance](#check-your-prtcas-space-at-a-glance)
- [Use the Provider Portal as a field worker](#use-the-provider-portal-as-a-field-worker)

## Tell whether your business works in a PRTCAS space or its own workspace

### What it's for
Find out whether your business works in a PRTCAS space or has its own legacy workspace, because the menus and some features differ.

### Who can do this
- Owners, admins and managers of a care-provider subcontractor that PRTCAS has approved. The server works out the kind of workspace from your business's record. You can't change it yourself.

### Before you start
- PRTCAS has approved your business's onboarding.

### Where
| You are | How to get there |
|---|---|
| Owner, admin or manager of a care-provider subcontractor | Sign in and open the **Provider Portal**. |

Page: `/provider-portal`

### Steps
1. Sign in and open the **Provider Portal**. `→ /provider-portal`
2. Look at the page that opens. If it shows the **Your PRTCAS space** card and an **Open my workspace** button, your business works in a PRTCAS space.
3. If you land on **My clients** inside the full app instead, with the workspace links in a sidebar on the left, your business has its own legacy workspace.

### What you see after
- In a PRTCAS space, every workspace page shows your business name with **PRTCAS space** beside it, a menu across the top and a **Sign out** button.
- In a legacy workspace, the sidebar heading reads **PRTCAS**, and your organisation's name with **PRTCAS subcontractor** appears under your name at the bottom of the sidebar.
- In a PRTCAS space, your clients are PRTCAS clients allocated to your business, and the workers you add are held by PRTCAS for your business alone.
- A PRTCAS space has no payroll, timesheets or payslips for your workers. You pay them outside ProtectorCare.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No provider access" | Your login isn't linked to a provider record. This happens before PRTCAS has approved your business, or if your login was never linked to it. | Contact PRTCAS. |

### Rules behind it
- When PRTCAS approves a care-provider subcontractor, it works in a PRTCAS-managed space and no organisation is created for it. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"An approved care-provider subcontractor operates in a PRTCAS-managed SPACE inside the PRTCAS tenant"`
- A business gets an organisation of its own only after it becomes registered and finishes the 30-day notice to leave PRTCAS. Its clients stay with PRTCAS. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"A tenant is created only when a subcontractor that became registered"` ; `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"its clients do NOT (owner decision 3: PRTCAS arranges their supports)"`
- The kind of workspace comes from the business's record: no organisation of its own means a space. — *Source:* `supabase/migrations/20261002020800_subcontractor_space_workspace.sql` · `"'mode', case when e.own_tenant_id is null then 'space' else 'tenant' end"`
- A company admin or manager of a legacy workspace who opens the Provider Portal is sent to My clients. — *Source:* `src/pages/ProviderPortal.tsx` · `"if (tenant && roles.some((r) => r === "company_admin" || r === "manager")) return <Navigate to="/provider-portal/clients" replace />;"`
- A space's workers are paid outside the platform and are left out of PRTCAS payroll. — *Source:* `docs/business-rules.md` · `"the subcontractor pays its workers outside the platform"`

### Related
- [Open the Provider Portal and get around your workspace](#open-the-provider-portal-and-get-around-your-workspace)
- [Subcontractor space](../_glossary.md#subcontractor-space)

## Check your PRTCAS space at a glance

### What it's for
See how many clients, workers and upcoming shifts your PRTCAS space has, and how close you are to unlocking in-house coordination.

### Who can do this
- Owners and admins of a business that works in an approved PRTCAS space. The server returns the card only to an active owner or admin of a space that is approved and hasn't left PRTCAS. Nobody else sees it.

### Before you start
- PRTCAS has approved your business's onboarding.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Signing in opens the **Provider Portal**. From a workspace page, click your business name beside **PRTCAS space** at the top left. |

Page: `/provider-portal`

### Steps
1. Open the **Provider Portal**. `→ /provider-portal`
2. In **Your PRTCAS space**, read the **Clients**, **Workers** and **Upcoming shifts** counts.
3. Read the client list under the counts. A client marked **no service location yet** has no map location recorded yet.
4. Read the coordination progress line under the client list.
5. Click **Open my workspace** to start working with your clients. `→ /provider-portal/clients`

### What you see after
- "{name} operates inside PRTCAS as a non-registered provider. You see only your own clients, workers and shifts; PRTCAS manages the space." — the text under the card's title, with your business name.
- "{done} of {needed} clients onboarded — in-house coordination unlocks at {needed}" — how many clients you brought to PRTCAS are active. Once you reach the number, it reads "In-house coordination unlocked — {done} clients onboarded" and you can assign coordinators from **Coordination**.
- Below the card, **Registration — leave PRTCAS** is where a business that has become registered starts leaving PRTCAS.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No provider access" | Your login isn't linked to a provider record, so this message replaces the lists below the card. | Contact PRTCAS. |
| "Couldn't load your portal. Please try again shortly." | The lists below the card couldn't load. | Reload the page after a few minutes. |

### Rules behind it
- **Clients** counts the participants actively allocated to your business, **Workers** your active workers, and **Upcoming shifts** the shifts from today on that aren't cancelled or completed. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"and s.status not in ('cancelled', 'completed')));"`
- The card is shown only to an active owner or admin of an approved space that hasn't left PRTCAS. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"where b.entity_type = 'provider' and b.own_tenant_id is null and b.space_activated_at is not null and b.exited_at is null"`
- A client has a service location only when its map coordinates are recorded. The **My clients** page says visits for that client can't be geofence-verified or billed until PRTCAS sets it. — *Source:* `supabase/migrations/20261002020700_subcontractor_prtcas_space.sql` · `"(c.latitude is not null and c.longitude is not null)"` ; `src/pages/subcontractor/SubClients.tsx` · `"visits can't be geofence-verified or billed until PRTCAS sets it"`
- The coordination count is the clients you brought through Onboard client that PRTCAS activated and that are still active. In-house coordination unlocks at 5. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"where r.entity_id = _entity_id and r.status = 'activated' and c.status = 'active';"` ; `src/lib/subcontractor-eligibility.ts` · `"export const COORDINATION_UNLOCK_AT = 5;"`
- If the count falls below 5, coordination already in place continues, but no new coordinators or assignments can be added until you are back at 5. — *Source:* `src/components/subcontractor/SubcontractorRulePanels.tsx` · `"If the count falls below 5, existing coordination continues"`

### Not available
> If the card can't load, it doesn't appear at all and no error is shown, so a missing card doesn't always mean your business isn't a space. Reload the page, and contact PRTCAS if the card is still missing. (NEW-provider-15)

### Related
- Guide `provider-assign-coordinator`
- Guide `provider-leave-prtcas`
- Guide `provider-onboard-client`
- [Open the Provider Portal and get around your workspace](#open-the-provider-portal-and-get-around-your-workspace)

## Read and add to a participant's care log

### What it's for
Read the progress notes your business has written for a participant, add a new note, and upload their OT, physio or GP reports.

### Who can do this
- Owners and admins of a business that works in a PRTCAS space, and its field workers. Each time, the server checks that you are an active member or worker of a business the participant is actively allocated to.
- Company admins and managers of a legacy workspace are taken to **My clients** when they open the Provider Portal, so they don't see this list.

### Before you start
- The participant is listed under **My Participants**, which means they are actively allocated to your business.
- A report file is a PDF, Word document, JPG or PNG under 15 MB.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Signing in opens the **Provider Portal**. From a workspace page, click your business name beside **PRTCAS space** at the top left. |
| Field worker | In a PRTCAS space, signing in on the web opens the **Provider Portal**. In a legacy workspace, go to `/provider-portal` in your browser. |

Page: `/provider-portal`

### Steps
1. Open the **Provider Portal**. `→ /provider-portal`
2. In **My Participants**, find the participant and click **Notes** in the **Care log** column.
3. To add a progress note, type it in the box under **Progress notes**.
4. Click **Add note**.
5. To upload a report, choose its type under **External reports**: **OT report**, **Physio report**, **GP / doctor report**, **Specialist report** or **Other report**.
6. Type a title in **Title (optional)** if you want one.
7. Click **Upload report** and choose the file.
8. To open a report your business uploaded, click the open icon at the right of its row.

### What you see after
- "Progress note added." — the note appears at the top of **Progress notes** with the date and time. It is saved in the participant's record held by PRTCAS, as written by your business.
- "Report uploaded to the participant's record." — the report appears in the list under **External reports**.
- Opening a report opens it in a new browser tab. The link works for 5 minutes.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "File must be under 15 MB" | The file is 15 MB or larger. Nothing was uploaded. | Make the file smaller, or split it, and upload again. |
| `not_authorised` | The participant is no longer allocated to your business, or your login is no longer active for your business. Your note wasn't saved. | Reload the page. If the participant has gone from **My Participants**, contact PRTCAS. |
| "Couldn't load {list}" | The reports list didn't load. This is a loading error, not an empty list. | Click **Try again**. |
| "No reports uploaded yet." | Your business hasn't uploaded a report for this participant. Reports from other providers aren't shown here. | Upload one if you have it. |
| "Edge Function returned a non-2xx status code" | The report upload or open was refused, and the screen doesn't say why. The usual causes: the participant is no longer allocated to your business, or the file couldn't be stored. | Reload the page and check the participant is still under **My Participants**. If it keeps happening, contact PRTCAS. |

### Rules behind it
- You can read and add to the care log only while the participant is actively allocated to your business. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"AND a.participant_id = _participant_id AND a.status = 'active'"`
- The care log lists every progress note written by your business for that participant, not only your own. Notes from other providers aren't shown. — *Source:* `supabase/migrations/20260722220000_retire_log_participant_shift.sql` · `"WHERE client_id = _participant_id AND delivered_by_entity_id = v_entity"`
- The report list shows the latest 100 reports uploaded by your business for that participant. — *Source:* `supabase/functions/participant-reports/index.ts` · `".eq("client_id", participantId).eq("uploaded_by", uploadedBy)"` ; `supabase/functions/participant-reports/index.ts` · `".order("created_at", { ascending: false }).limit(100);"`
- The 15 MB limit is checked in your browser and again on the server. — *Source:* `src/components/entities/ParticipantReports.tsx` · `"if (file.size > 15 * 1024 * 1024)"` ; `supabase/functions/participant-reports/index.ts` · `"const MAX_BYTES = 15 * 1024 * 1024; // 15 MB"`
- A report opens through a link that expires after 5 minutes. — *Source:* `supabase/functions/participant-reports/index.ts` · `"createSignedUrl(doc.file_path as string, 300)"`
- Every progress note and report is written to the audit log. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"'subcontractor_care_note'"` ; `supabase/functions/participant-reports/index.ts` · `"action: "subcontractor_participant_report""`

### Not available
> When a report upload or open is refused, the message doesn't give the reason, because the reason the server sends never reaches the screen. (NEW-provider-13)

### Related
- Guide `provider-care-notes`
- [Use the Provider Portal as a field worker](#use-the-provider-portal-as-a-field-worker)

## Check your delivery claims and remittances

### What it's for
See where each completed visit is in PRTCAS's review, and what PRTCAS has remitted to your business.

### Who can do this
- Owners and admins of a business that works in a PRTCAS space. The server lists the claims of the business you belong to, and the remittances of your business's provider record.
- Your field workers see the same two lists. See [Use the Provider Portal as a field worker](#use-the-provider-portal-as-a-field-worker).

### Before you start
A claim appears only after one of your workers completes a visit for a participant allocated to your business.

### Where
| You are | How to get there |
|---|---|
| Owner or admin of a PRTCAS space | Signing in opens the **Provider Portal**. From a workspace page, click your business name beside **PRTCAS space** at the top left. |
| Field worker | In a PRTCAS space, signing in on the web opens the **Provider Portal**. In a legacy workspace, go to `/provider-portal` in your browser. |

Page: `/provider-portal`

### Steps
1. Open the **Provider Portal**. `→ /provider-portal`
2. Scroll to **Delivery claims** and read each row's **Participant**, **Date**, **Hours**, **Status** and **Your remittance**.
3. Scroll to **Remittances** and read each row's **Date**, **Billed**, **Platform fee**, **Your share** and **Status**.

### What you see after
- A claim's **Status** is *draft* until your business submits that month's invoice on **Invoices to PRTCAS**. After that it is *pending review* until PRTCAS checks it, then *authorized* or *rejected*. A visit with no verified check-in stays *draft* when the invoice is submitted.
- **Your remittance** shows the amount due to your business for an authorized claim, with the payment's status in brackets.
- On **Remittances**, **Platform fee** shows the percentage recorded on that remittance and the dollar amount. **Your share** is what is left for your business.
- "No delivery claims yet. Complete a shift for an engaged participant and it's staged for ProtectorCare to review and remit." — no visit has been staged for review yet.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "Couldn't load {list}" | Your delivery claims didn't load. This is a loading error, not an empty list. | Click **Try again**. |
| "Couldn't load your portal. Please try again shortly." | Your participants and remittances didn't load. | Reload the page after a few minutes. |

### Rules behind it
- A completed visit is staged as a draft claim on that month's invoice to PRTCAS. Submitting the invoice sends the claims with a verified check-in for review, and the others stay draft. PRTCAS then authorises or rejects each claim, and authorising creates your remittance: the billed amount less PRTCAS's fee. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"new.notes, 'draft', v_est)"` ; `supabase/migrations/20260928140000_subcontractor_design.sql` · `"update public.subcontractor_shift_claims set status = 'pending_review', updated_at = now() where id = any(v_verified);"` ; `supabase/migrations/20260722210000_subcontractor_claim_reconciliation.sql` · `"which creates the provider remittance at gross minus"`
- **Delivery claims** lists every claim of your business, drafts included, and shows its status as stored. — *Source:* `supabase/migrations/20260722210000_subcontractor_claim_reconciliation.sql` · `"SELECT sc.id, cli.name, sc.shift_date, sc.hours, sc.service_type, sc.status,"` ; `src/pages/ProviderPortal.tsx` · `"{c.status.replace(/_/g, " ")}"`
- Visits completed in a PRTCAS space are staged the same way. — *Source:* `docs/business-rules.md` · `"Completed space visits stage claims and draft invoices to PRTCAS as before."`
- **Delivery claims** shows your business's 200 most recent claims. — *Source:* `supabase/migrations/20260722210000_subcontractor_claim_reconciliation.sql` · `"LIMIT 200;"`
- **Remittances** shows your own provider's remittances only, and leaves out which client and shift each one covers. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"The provider's OWN remittances only."`

### Not available
> When the list is empty, the **Remittances** card quotes a fixed share for your business. The share that applies to you is the one on each row: use **Platform fee** and **Your share**. (GAP-070)

### Related
- Guide `provider-remittance`
- Guide `provider-submit-invoice`

## Use the Provider Portal as a field worker

### What it's for
See the participants your business supports, keep their care log up to date, and follow your business's claims and payments.

Your shifts and check-ins are in the worker app, not here.

### Who can do this
- Workers your business added in **My workers**, once they have accepted the invitation and signed in on the web. Your worker record links you to your business's provider record, and that link decides what you see.
- Workspace sections are for owners and admins of a space, and company admins and managers of a legacy workspace. If you open one, you are brought back to the overview.

### Before you start
- You have accepted your invitation and can sign in on the web.
- Your worker record is active. If it isn't, the portal shows **No provider access** instead of your participants.

### Where
| You are | How to get there |
|---|---|
| Field worker in a PRTCAS space | Signing in on the web opens the **Provider Portal**. |
| Field worker in a legacy workspace | Go to `/provider-portal` in your browser. |

Page: `/provider-portal`

### Steps
1. Sign in on the web. The **Provider Portal** opens. `→ /provider-portal`
2. Read **My Participants** for the participants allocated to your business.
3. Click **Notes** beside a participant to read their care log or add a progress note.
4. Scroll down to **Delivery claims** and **Remittances** to follow your business's claims and payments.

### What you see after
- The **Your PRTCAS space** card and the **Open my workspace** button don't appear. They are for owners and admins.
- **Family access requests** always shows "No pending family access requests." Only owners and admins see and decide those requests.
- In a PRTCAS space, if you coordinate clients for your business, **My coordination caseload** lists them, with **Care plan** to open each client's care plan.
- **NDIS number** shows only the last 3 digits of each participant's number.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "No provider access" | Your login isn't linked to your business, or your worker record isn't active. | Ask your business's owner to check your record in **My workers**. |
| "No participants are currently allocated to you." | No participant is allocated to your business at the moment. | Nothing to do. Ask your business's owner if you expected someone here. |
| "Couldn't load your portal. Please try again shortly." | The overview didn't load. | Reload the page after a few minutes. |

### Rules behind it
- A field worker's active worker record links them to the business's provider record, so they see the same participants and remittances as the owner. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"SELECT e.provider_id FROM public.employees e"`
- A worker added in a PRTCAS space is held by PRTCAS for that business and signs in with the provider role. — *Source:* `supabase/migrations/20261002020900_subcontractor_space_workers.sql` · `"INSERT INTO public.user_roles (user_id, role) VALUES (_user_id, 'provider')"`
- Field workers can add progress notes for participants allocated to their business. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"Provider field worker: an active employee of a provider that is actively allocated to the participant."`
- Field workers see the business's delivery claims. — *Source:* `supabase/migrations/20260722210000_subcontractor_claim_reconciliation.sql` · `"e.provider_id = sc.provider_id"`
- Only owners and admins see family access requests. — *Source:* `supabase/migrations/20260722230000_worker_authority_tightening.sql` · `"AND m.role IN ('owner','admin')"`
- Workspace sections send anyone who isn't an owner or admin of the space, or a company admin or manager of a legacy workspace, back to the overview. — *Source:* `src/pages/subcontractor/SubcontractorShell.tsx` · `"if (!tenant || !isManager) return <Navigate to="/provider-portal" replace />;"`
- NDIS numbers are masked in the list, showing only the last 3 digits. — *Source:* `src/pages/ProviderPortal.tsx` · `"Mask the NDIS number in list views — show only the last 3 digits."`

### Related
- Guide `provider-family-request`
- [Read and add to a participant's care log](#read-and-add-to-a-participants-care-log)
- [Check your delivery claims and remittances](#check-your-delivery-claims-and-remittances)
