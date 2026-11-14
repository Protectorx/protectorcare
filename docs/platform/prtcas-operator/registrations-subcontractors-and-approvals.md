---
title: Registrations, subcontractors and approvals
personas: [prtcas_operator]
roles: [platform_admin]
modules: []
routes: [/admin/ndis-providers, /admin?tab=registration, /prtcas-approvals, /admin/subcontractor-claims]
sources:
  - src/pages/NdisProviderAdmin.tsx
  - src/components/entities/SubcontractorReviewDialog.tsx
  - src/components/admin/RegistrationWorkflowPanel.tsx
  - src/components/admin/TenantRegistrationPanel.tsx
  - src/pages/PrtcasApprovalInbox.tsx
  - src/pages/SubcontractorClaims.tsx
  - src/lib/subcontractor-claims.ts
  - src/lib/admin-design.ts
  - src/components/AppSidebar.tsx
  - src/components/CommandPalette.tsx
  - src/lib/modules.ts
  - src/pages/Admin.tsx
  - src/components/QueryError.tsx
  - src/lib/edge-function-error.ts
  - src/components/hr/OnboardingReviewDrawer.tsx
  - src/hooks/use-prtcas-operator.ts
  - src/App.tsx
  - docs/business-rules.md
  - supabase/functions/ndis-admin/index.ts
  - supabase/functions/refresh-provider-register/index.ts
  - supabase/functions/register-business-entity/index.ts
  - supabase/migrations/20260718240000_ndis_provider_kind_and_admin_rpcs.sql
  - supabase/migrations/20260802100000_provider_register_lookup.sql
  - supabase/migrations/20260803170000_auto_validate_provider_registrations.sql
  - supabase/migrations/20260803180000_provider_register_ingestion.sql
  - supabase/migrations/20260814120000_registration_workflow_operability.sql
  - supabase/migrations/20260928130000_admin_prtcas_design.sql
  - supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql
  - supabase/migrations/20261028150000_resync_function_text_to_repo.sql
  - supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql
  - supabase/migrations/20261029130000_two_person_identity.sql
covers: [op-verify-registration, op-register-sources, op-subcontractor-onboarding, op-providers-allocations, op-prtcas-approvals, op-prtcas-signoff]
gaps: [GAP-016, GAP-032, GAP-062, GAP-078, GAP-080, GAP-082, NEW-prtcas-operator-65, NEW-prtcas-operator-610]
status: current
last_verified: 444becf
---

# Registrations, subcontractors and approvals

PRTCAS is the registered provider of record on ProtectorCare. A provider that declares an NDIS or aged-care
registration claims directly only once that registration is verified; until then, and for every provider that
isn't registered, claims go through the PRTCAS umbrella. Care-provider subcontractors are never registered: they
operate only under PRTCAS, and they can't be given participants or claim for care until PRTCAS has approved their
onboarding (business rule BR-1). This page covers the PRTCAS side of that: verifying or declining declared
registrations, setting up the official registers that check them automatically, reviewing onboarding
applications, clearing the other items in PRTCAS Approvals, creating providers and allocating participants, and
giving the PRTCAS sign-off on a subcontractor's shift. Several of these are for platform admins only; the other
tasks are open to any PRTCAS operator. Who counts as a PRTCAS operator, and how to switch views, is on
[PRTCAS access, views and staff](access-views-and-staff.md). The official registers ship empty, so until a
platform admin loads them, every declaration and every subcontractor check needs a person to look at it.

## Verify or decline a provider's registration

### What it's for
Confirm a provider's declared NDIS or aged-care registration so it can claim directly, or reject it so it stays under the PRTCAS umbrella.
Declarations the official register matched are verified automatically; the ones it couldn't match, or couldn't
check because the register isn't loaded, wait for you on the Admin page's **Registration** tab.

### Who can do this
- Platform admins only. The **Registrations awaiting verification** card shows only to them, and the server refuses the decision from anyone else.

### Before you start
- The provider has declared itself registered on its own Admin page, and the declaration hasn't been verified yet.
- Have the regulator's register open, so you can check the registration number yourself.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Press Ctrl+K (Cmd+K on a Mac), choose **Admin** under **Navigation** without typing, then open the **Registration** tab. The **Registrations awaiting verification** card is at the top. There is no sidebar link to Admin. |
| Platform admin, from a notification | The bell → the **Provider registration awaiting verification** notification. It opens the Admin page on **Users & Roles**; click the **Registration** tab. |

Page: `/admin?tab=registration` · Tab: **Registration** (`?tab=registration`)

### Steps
1. Press Ctrl+K (Cmd+K on a Mac). Without typing anything, scroll the **Navigation** list and choose **Admin**.
2. Open the **Registration** tab. `→ /admin?tab=registration`
3. In the **Registrations awaiting verification** card, find the provider. Each row shows the program and the registration number, and a line saying whether the official register matched it.
4. Compare the number with the regulator's register.
5. To verify it, click **Verify** on that row.
6. To reject it instead, click **Reject** on that row. There is no confirmation box: it takes effect straight away.

### What you see after
- "Registration verified — provider can now claim directly" — the row leaves the card. The declaration now counts as registered and verified, so the provider claims that program directly.
- "Rejected — provider stays under the umbrella" — the row leaves the card. The declaration is set to not registered, its number is cleared, and PRTCAS becomes the provider's umbrella. The provider has to declare again to be considered.
- When no declaration is waiting, the card doesn't show at all.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "no registered declaration to verify" | The provider changed its declaration after the page loaded, so there is no longer a registered declaration to verify. | Reload the page and check the card again. |
| "not authorised" | Your login isn't a platform admin, so the server refused the decision. | Ask a platform admin to make the decision. |

### Rules behind it
- Only a platform admin sees the card or can decide, and only a declaration that says registered can be verified. — *Source:* `src/components/admin/TenantRegistrationPanel.tsx` · `"{isPlatform && <PendingVerifications />}"` ; `supabase/migrations/20260802100000_provider_register_lookup.sql` · `"IF NOT FOUND THEN RAISE EXCEPTION 'no registered declaration to verify'"`
- The card lists every declaration, from any organisation, that says registered and isn't verified yet. It shows nothing while that list is empty. — *Source:* `supabase/migrations/20260802100000_provider_register_lookup.sql` · `"WHERE tr.status = 'registered' AND tr.verified_at IS NULL"` ; `src/components/admin/TenantRegistrationPanel.tsx` · `"if (isLoading || pending.length === 0) return null;"`
- A declaration the official register can't confirm stays under the PRTCAS umbrella until you decide. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"pending PRTCAS review, under umbrella meanwhile"`
- Verifying records a manual verification and takes the provider off the umbrella. Rejecting sets the program to not registered, clears the number and puts the provider under PRTCAS. — *Source:* `supabase/migrations/20260802100000_provider_register_lookup.sql` · `"verification_method = 'manual'"` ; `supabase/migrations/20260802100000_provider_register_lookup.sql` · `"umbrella_tenant_id = v_platform_tenant"`
- **Reject** acts at once, without asking you to confirm. — *Source:* `src/components/admin/TenantRegistrationPanel.tsx` · `"onClick={() => decide.mutate({ tenant_id: p.tenant_id, program: p.program, approve: false })}"`
- Only a registered and verified declaration can claim directly. — *Source:* `supabase/migrations/20260814120000_registration_workflow_operability.sql` · `"status='registered' AND verified_at IS NOT NULL"`
- The automatic register check never overwrites a manual verification; it only flags one that the register later disagrees with. — *Source:* `supabase/migrations/20260803170000_auto_validate_provider_registrations.sql` · `"is respected and never auto-overwritten"`
- Platform admins of PRTCAS get an in-app notification when a declaration is waiting for a decision. It says when the official register didn't match the number, or wasn't loaded. — *Source:* `supabase/migrations/20260814120000_registration_workflow_operability.sql` · `"'Provider registration awaiting verification'"`

### Not available
> PRTCAS company admins don't see the **Registrations awaiting verification** card and can't verify registrations: that is for platform admins only, so ask a platform admin to make the decision. If you need the role yourself, only a platform admin whose own login is in the PRTCAS organisation can give it to you on Admin → **Users & Roles** (GAP-080). NDIS Providers → **Registered providers** shows its verify and **Decline** buttons only for an organisation already in that list, and a declaration waiting for verification normally isn't there, because it sits under the PRTCAS umbrella until it is verified. Use the card on the Admin page instead. The card also hides itself when its list fails to load, so a loading error looks the same as nothing waiting: if you expected a declaration, reload the page (NEW-prtcas-operator-610). The Admin page has no sidebar link, so open it with Ctrl/Cmd+K (GAP-016).

### Related
- [Set up the provider registers for auto-verification](#set-up-the-provider-registers-for-auto-verification)

### Help guide
```help-guide
id: op-verify-registration
version: 1
keywords: [verify registration, registered provider, decline registration, reject registration, awaiting verification, ndis registration, aged care registration, claim directly]
roles: [platform_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin?tab=registration
checks:
  - file: src/components/admin/TenantRegistrationPanel.tsx
    text: '<Check className="h-3.5 w-3.5 mr-1" /> Verify'
  - file: src/components/admin/TenantRegistrationPanel.tsx
    text: '<X className="h-3.5 w-3.5 mr-1" /> Reject'
```

## Set up the provider registers for auto-verification

### What it's for
Point each official provider register at a CSV link and load it, so declarations are checked automatically instead of by hand.
The same registers drive the hard stop that keeps a registered provider from becoming a PRTCAS subcontractor.

### Who can do this
- Platform admins only. The **Registration workflow** card shows only to them, and saving a source or refreshing the registers is refused for anyone else.

### Before you start
- Have the web address of a CSV download of the register: the NDIS Commission's for NDIS, or the aged-care register for aged care. It must start with http:// or https://.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Press Ctrl+K (Cmd+K on a Mac), choose **Admin** under **Navigation** without typing, then open the **Registration** tab and scroll to the **Registration workflow** card. There is no sidebar link to Admin. |

Page: `/admin?tab=registration` · Tab: **Registration** (`?tab=registration`)

### Steps
1. Press Ctrl+K (Cmd+K on a Mac). Without typing anything, scroll the **Navigation** list and choose **Admin**.
2. Open the **Registration** tab. `→ /admin?tab=registration`
3. Scroll to the **Registration workflow** card. If it shows **Auto-verification cannot run**, at least one register holds no rows.
4. Under the program, type the register's address in **Register data URL (CSV)**.
5. Tick **Active**, then click **Save**.
6. Click **Refresh registers now** to load every active register.
7. If you want to, click **Remind undeclared providers** to remind organisations that haven't declared a registration.

### What you see after
- "Source saved and activated" — or "Source saved (inactive)" when **Active** wasn't ticked.
- "Ingested {rows} rows from {count} source(s)" — the program's **Register not loaded** badge is replaced by the number of register entries, and every declaration is checked against the registers again.
- "No active sources to refresh — configure a URL and activate it first." — no source is active, so nothing was loaded.
- "Reminded {n} admin(s) to declare their registration" — or "Nobody to remind — every eligible tenant has declared".

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "{n} source(s) failed: {errors}" | A register couldn't be downloaded or read. The previous register data is kept, and platform admins get a **Provider register refresh failed** notification. | Check the address opens a CSV file, then click **Refresh registers now** again. |
| "url must be http(s)" | The address doesn't start with http:// or https://. Nothing was saved. | Correct the address, then click **Save**. |
| "Register loaded, but re-validation failed: {error}" | The register loaded, but checking the declarations against it failed. | Click **Refresh registers now** again. If it keeps failing, report it to the platform's technical team. |
| "Couldn't load registration workflow status." | The card's data didn't load. | Reload the page. |

### Rules behind it
- Both register sources ship inactive with no address, so until one is loaded every declaration goes to a person to review. — *Source:* `docs/business-rules.md` · `"ship inactive with no URL"`
- A program whose register holds no rows is reported as not loaded, never treated as a match. — *Source:* `docs/business-rules.md` · `"never treated as a match"`
- A source can't be made active without an address, and the address must start with http or https. The card saves every source as CSV. — *Source:* `supabase/migrations/20260814120000_registration_workflow_operability.sql` · `"cannot activate a source with no url"` ; `src/components/admin/RegistrationWorkflowPanel.tsx` · `"_format: "csv""`
- Refreshing loads every active source, then checks every declaration against the registers again. — *Source:* `supabase/functions/refresh-provider-register/index.ts` · `"sb.rpc("auto_validate_provider_registrations")"`
- A source that fails keeps its previous register data, and platform admins are notified. — *Source:* `supabase/functions/refresh-provider-register/index.ts` · `"The previous register data is unchanged."`
- A scheduled job also refreshes the active registers on the 1st of January, April, July and October. — *Source:* `supabase/migrations/20260803180000_provider_register_ingestion.sql` · `"'0 4 1 1,4,7,10 *'"`
- The reminder goes to company admins of organisations that haven't declared a registration for a program they operate in. — *Source:* `supabase/migrations/20260814120000_registration_workflow_operability.sql` · `"Only nudge about a programme they actually operate in."`
- The card renders nothing for anyone who isn't a platform admin. — *Source:* `src/components/admin/RegistrationWorkflowPanel.tsx` · `"if (!isPlatform) return null;"`

### Not available
> The Admin page has no sidebar link, so open it with Ctrl/Cmd+K (GAP-016). PRTCAS company admins see the **Registration** tab without the **Registration workflow** card, so only a platform admin can set up the registers (GAP-080).

### Related
- [Verify or decline a provider's registration](#verify-or-decline-a-providers-registration)
- [Review a subcontractor's onboarding application](#review-a-subcontractors-onboarding-application)

### Help guide
```help-guide
id: op-register-sources
version: 1
keywords: [register source, auto verification, provider register, ndis commission register, aged care register, refresh registers, register not loaded]
roles: [platform_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin?tab=registration
```

## Review a subcontractor's onboarding application

### What it's for
Check a firm's onboarding details and compliance documents, then approve it, ask for changes or reject it.
A care-provider subcontractor can't be given participants or claim for care until PRTCAS approves it. The same
list also holds applications from plan-management and support-coordination firms.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS workspace. PRTCAS Approvals is a PRTCAS-only page.
- Platform admins can also open care-provider applications from NDIS Providers.
- The server takes the decision from a manager, company admin or platform admin of the PRTCAS workspace, which holds every application.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**. The **PRTCAS Approvals** link is hidden in the tenant-admin view. Expand the sidebar if you can't see **Signed in as**.
- An application reaches you once the firm has filled in its business and bank details and uploaded every required document that hasn't expired.

### Where
| You are | How to get there |
|---|---|
| Platform admin or PRTCAS company admin | Sidebar (PRTCAS view) → **Care Operations** → **PRTCAS Approvals** → the **Subcontractor onboarding** row → **Review** |
| Platform admin, care-provider applications | Sidebar (PRTCAS view) → **Platform** → **NDIS Providers** → **Unregistered providers** tab → **Onboard as PRTCAS subcontractor** (`/admin/ndis-providers`) |

Page: `/prtcas-approvals`

### Steps
1. In the sidebar, under **Care Operations**, click **PRTCAS Approvals**. `→ /prtcas-approvals`
2. Find the **Subcontractor onboarding** row for the firm and click **Review**.
3. In the review window that opens, check the firm's details. The **Type** line says whether it is a care provider, or a plan-management or support-coordination firm.
4. Under **Documents**, open each document with the open icon next to it and read it.
5. Mark each document with the tick icon when it is acceptable, or the cross icon when it isn't.
6. If you will ask for changes or reject, type a note for the firm in the **Notes to the subcontractor (required to request changes or reject)…** box.
7. Click **Approve**, **Request changes** or **Reject**.

### What you see after
- "Approved — the subcontractor is now active." — the firm's members get an in-app notification titled "Application approved". A care-provider subcontractor gets its PRTCAS space in the provider portal and its provider record; a plan-management or support-coordination firm gets its own business workspace.
- "Changes requested." — the firm's members get your note as a notification. The row stays in PRTCAS Approvals with the status **Resubmitted** even though the firm hasn't changed anything yet; it changes to **Awaiting you** once the firm saves a complete pack again.
- "Application declined." — the firm's members get your note, and the firm is suspended.
- The tick and cross marks save straight away with no message: the document shows **verified** or **rejected**.
- If another organisation added the subcontractor, that organisation's managers are told the outcome, for example "Subcontractor approved by PRTCAS".
- On NDIS Providers an approved subcontractor's status reads active, not PRTCAS subcontractor. The list there updates when you reload the page.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "a note is required when requesting changes or rejecting" | You clicked **Request changes** or **Reject** with a note shorter than 5 characters. Nothing changed. | Type a note that tells the firm what to fix, then click the button again. |
| "subcontractor_registered_provider: the {program} provider register lists this business (matched on {field}), so it cannot be a PRTCAS subcontractor. A registered provider chooses a plan and signs up for its own tenancy." | The official register lists the business as a registered provider, so it can't be approved as a subcontractor. Nothing was approved. | Reject the application with a note telling the business to choose a plan and sign up for its own workspace. |
| "Could not open document" | The document's link couldn't be created. | Try again. If it keeps failing, click **Request changes** and ask the firm to upload the document again. |
| "Couldn't load {list}" | The compliance documents didn't load, so the decision buttons are greyed out. This is a loading error, not an empty list. | Click **Try again**. |
| "not authorised" | Your login isn't a manager, company admin or platform admin of the PRTCAS workspace. | Ask a platform admin to check your role. |

### Rules behind it
- Every application, including plan-management and support-coordination firms, is held by the PRTCAS workspace, and PRTCAS Approvals labels each one Subcontractor onboarding. — *Source:* `supabase/functions/register-business-entity/index.ts` · `"Attach to the platform/umbrella tenant (the owner/operator that approves onboardings)."` ; `src/pages/PrtcasApprovalInbox.tsx` · `"Subcontractor onboarding — ${e.trading_name || e.legal_name}"`
- An application reaches review only once every required document is uploaded and unexpired and the business and bank details are complete. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"update public.business_entities set onboarding_status='submitted'"`
- Approving a care-provider subcontractor creates its provider record, links the firm's owners and admins to it, and opens a PRTCAS-managed space with no organisation of its own. Approving a plan-management or support-coordination firm sets up its own business workspace. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"perform public.activate_subcontractor_space(_entity_id);"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"perform public.provision_subcontractor_workspace(_entity_id);"`
- Request changes and Reject need a note of at least 5 characters, and the note is what the firm's members are sent. Reject also suspends the firm. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"coalesce(length(btrim(_notes)),0) < 5"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"when 'request_changes' then coalesce(_notes, 'Please review and update your application.')"` ; `supabase/migrations/20261029130000_two_person_identity.sql` · `"when 'reject' then 'suspended'"`
- At approval a care-provider business is checked against the NDIS and aged-care registers, matching on ABN or legal name; a listed business can't be a subcontractor. While a register isn't loaded nothing matches, so the check lets the application through for you to judge. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"or (new.status = 'active' and old.status is distinct from 'active')"` ; `docs/business-rules.md` · `"lets the applicant through for PRTCAS to review"`
- The decision buttons don't depend on the tick marks. **Approve** works whether or not each document is marked verified, so check them before you approve. — *Source:* `src/components/entities/SubcontractorReviewDialog.tsx` · `"disabled={decide.isPending || !!docsError || !!reqsError}"`
- Until it is approved, a care-provider subcontractor can't be allocated participants or stage claims. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"subcontractor_not_onboarded: this subcontractor cannot provide care services until it has completed onboarding and PRTCAS has approved it"`
- A row reads Resubmitted whenever its application is at changes requested, including before the firm has changed anything. — *Source:* `src/pages/PrtcasApprovalInbox.tsx` · `"status: e.onboarding_status === "changes_requested" ? "Resubmitted" : "Awaiting you""`
- Approval records the application as active, while NDIS Providers looks for a different value before it shows PRTCAS subcontractor. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"onboarding_status = case _decision when 'approve' then 'active'"` ; `src/pages/NdisProviderAdmin.tsx` · `"const approved = e.onboarding_status === "approved";"`
- The organisation that added a care-provider subcontractor is notified when it is approved or rejected. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"'Subcontractor approved by PRTCAS'"`
- The bank account number is read through a gated, audit-logged function. — *Source:* `src/components/entities/SubcontractorReviewDialog.tsx` · `"read via the gated, audit-logged decrypt RPC"`

### Not available
> When a required document expires, an approved firm is suspended automatically. Renewing the document doesn't reinstate it, and a suspended firm doesn't come back to PRTCAS Approvals, so there is no in-app way to approve it again. Report it to the platform's technical team (GAP-062).

### Related
- [Create a provider and allocate participants](#create-a-provider-and-allocate-participants)
- [Switch between the PRTCAS and tenant-admin views](access-views-and-staff.md#switch-between-the-prtcas-and-tenant-admin-views)

### Help guide
```help-guide
id: op-review-subcontractor-application
version: 1
keywords: [subcontractor application, onboarding pack, approve provider, approve subcontractor, request changes, reject application, compliance documents, firm application]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /prtcas-approvals
```

## Approve or reject requests in PRTCAS Approvals

### What it's for
Clear the multi-level approvals, worker onboarding and care plan reviews waiting on PRTCAS, from one list.
Onboarding applications from firms are in the same list; see
[Review a subcontractor's onboarding application](#review-a-subcontractors-onboarding-application).

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS workspace. The page is PRTCAS-only, and the server refuses the approval list to anyone else.
- On a multi-level approval you can act on a step when you hold the role it is assigned to. A platform admin can act on any step.

### Before you start
- Under **Signed in as** at the top of the sidebar, choose **PRTCAS platform admin**. Choosing it opens this page.

### Where
| You are | How to get there |
|---|---|
| Platform admin or PRTCAS company admin | Sidebar (PRTCAS view) → **Care Operations** → **PRTCAS Approvals**. The number beside the link counts what is waiting. |

Page: `/prtcas-approvals`

### Steps
1. In the sidebar, under **Care Operations**, click **PRTCAS Approvals**. `→ /prtcas-approvals`
2. For a multi-level approval whose **Status** is **Awaiting you**, check the request and its **Level**, then click **Approve** or **Reject**. Rows whose status starts with With are waiting on someone else and have no buttons.
3. For a **Worker onboarding** row, click **Detail** to check the worker's details first, then come back and click **Approve** or **Reject**.
4. For a **Care plan review** row, click **Review** to open Client Management and review the plan there.

### What you see after
- "Approved — recorded in the request's approval history" — the request moves to its next level, or is approved when this was the last level. "Rejected — recorded in the request's approval history" ends it.
- "Approved — actioned and audit-logged" — the worker's onboarding is approved and the worker is made active straight away. "Onboarding rejected" when you reject it.
- The row leaves the list, and the number beside **PRTCAS Approvals** in the sidebar updates.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "not pending" | Someone else decided the request after your page loaded. | Reload the page. |
| "forbidden" | The step isn't assigned to a role you hold. | Leave it for someone with that role, or ask a platform admin. |
| "Couldn't load {list}" | One of the lists on the page didn't load, so the page shows the error instead of a list that might be missing items. | Click **Try again**. |

### Rules behind it
- The page lists, from the PRTCAS workspace only: multi-level approvals, onboarding applications, worker onboarding submissions and care plans waiting for review. — *Source:* `src/pages/PrtcasApprovalInbox.tsx` · `".eq("review_status", "pending_review")"` ; `supabase/migrations/20260928130000_admin_prtcas_design.sql` · `"where i.tenant_id = v_tenant and i.status = 'pending'"`
- You can act on a step when you hold its approver role; a platform admin can act on any step. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"OR EXISTS (SELECT 1 FROM public.user_roles ur WHERE ur.user_id = v_uid AND ur.role::text = v_role)) THEN"`
- Approve moves the request to its next level and approves it at the last level. Reject ends it. — *Source:* `supabase/migrations/20261028150000_resync_function_text_to_repo.sql` · `"v_status := CASE WHEN v_next >= v_steps THEN 'approved' ELSE 'pending' END;"`
- **Approve** on a worker row approves the onboarding and makes the worker active at once, without the readiness warning the Onboarding Approvals page shows before it approves. — *Source:* `src/pages/PrtcasApprovalInbox.tsx` · `"is_active: true"` ; `src/components/hr/OnboardingReviewDrawer.tsx` · `"Approve anyway"`
- If any list fails to load, the page shows the error rather than a partial list or "Nothing awaiting approval.". — *Source:* `src/pages/PrtcasApprovalInbox.tsx` · `"One failed source means the inbox is incomplete"`
- Choosing PRTCAS platform admin under Signed in as opens PRTCAS Approvals; the page itself is wrapped in the PRTCAS-only route gate. — *Source:* `src/components/AppSidebar.tsx` · `"navigate(href(view === "prtcas" ? "/prtcas-approvals" : "/apps"));"` ; `src/App.tsx` · `"<PrtcasOnly><PrtcasApprovalInbox /></PrtcasOnly>"`

### Related
- [Review a subcontractor's onboarding application](#review-a-subcontractors-onboarding-application)

## Create a provider and allocate participants

### What it's for
Set up a subcontractor, marketplace or external provider record, link its logins, and give it PRTCAS participants.
The **Contractor oversight** table on the same screen shows how each subcontractor is tracking.

### Who can do this
- Platform admins only. The page is gated to platform admins, and the server function behind every action refuses anyone else.

### Before you start
- For a care-provider subcontractor, don't create the provider here: approve its onboarding application, which creates its provider record. An allocation to it is then refused whenever it isn't approved or has left PRTCAS.
- A login you link must already exist: the box takes the email address of an existing account.

### Where
| You are | How to get there |
|---|---|
| Platform admin | Sidebar (PRTCAS view) → **Platform** → **NDIS Providers** → **Unregistered providers** tab → **Providers & allocations** |

Page: `/admin/ndis-providers` · Tab: **Unregistered providers**

### Steps
1. In the sidebar, under **Platform**, click **NDIS Providers**. `→ /admin/ndis-providers`
2. Click the **Unregistered providers** tab and scroll down to **Providers & allocations**.
3. To add a provider, click **New Provider**, then type the **Entity name** and, if you have it, the **ABN (optional)**.
4. Choose the **Kind** (**Subcontractor (umbrella)**, **Marketplace** or **External**) and the **Supplier type** (**Organisation** or **Sole trader**), then click **Create**.
5. On the provider's card, under **Logins**, type an existing account's email address in the **user@email.com (existing account)** box and click **Link**.
6. Under **Allocated participants**, pick a participant in **Choose a participant…** and click **Allocate**.
7. To end an allocation, click the cross on the participant's name.

### What you see after
- "Provider created" — the provider gets its own card, with the status active.
- "User linked" — the email address appears under **Logins**. "Participant allocated" — the participant's name appears under **Allocated participants**.
- "Allocation ended" — the participant's name leaves the card.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| `no_user_with_that_email` | No account has that email address, so nothing was linked. | Check the address. The person needs an account before you can link it. |
| "Edge Function returned a non-2xx status code" | The server refused or failed the action and didn't say why. An allocation to a care-provider subcontractor that PRTCAS hasn't approved, or that has left PRTCAS, is refused this way. | Check the subcontractor's application is approved, then try again. If it still fails, report it to the platform's technical team. |
| "Couldn't load providers. Please refresh and try again." | The provider list didn't load. | Reload the page. |

### Rules behind it
- Every action on this screen goes through one server function that accepts platform admins only. — *Source:* `supabase/functions/ndis-admin/index.ts` · `"if (!roleRow?.length) return json({ error: "forbidden" }, 403);"`
- Linking adds an existing account to the provider as a provider admin. It doesn't create an account or send an invitation. — *Source:* `supabase/migrations/20260718240000_ndis_provider_kind_and_admin_rpcs.sql` · `"VALUES (_uid, _provider_id, 'provider_admin')"`
- An unknown email address comes back as a code, which the page shows as it is. — *Source:* `supabase/migrations/20260718240000_ndis_provider_kind_and_admin_rpcs.sql` · `"RETURN jsonb_build_object('ok', false, 'error', 'no_user_with_that_email');"` ; `src/pages/NdisProviderAdmin.tsx` · `"if (data?.error) throw new Error(data.error);"`
- Allocating a participant who is already allocated to that provider changes nothing. Ending an allocation marks it ended; nothing is deleted. — *Source:* `supabase/migrations/20260718240000_ndis_provider_kind_and_admin_rpcs.sql` · `"ON CONFLICT (provider_id, participant_id) WHERE (status = 'active') DO NOTHING"` ; `supabase/migrations/20260718240000_ndis_provider_kind_and_admin_rpcs.sql` · `"SET status = 'ended', ended_at = now()"`
- The participant list holds up to 500 clients of your own workspace, by name. — *Source:* `supabase/functions/ndis-admin/index.ts` · `".order("name").limit(500)"`
- An allocation to a care-provider subcontractor is refused until it has completed onboarding, PRTCAS has approved it, and it hasn't left. A provider with no onboarding application behind it, such as a marketplace or external provider, isn't checked. — *Source:* `supabase/migrations/20261002020600_subcontractor_unregistered_prtcas_only.sql` · `"A provider with no subcontractor record (marketplace/external) is not affected."`
- Approving a care-provider subcontractor's application creates its provider record as a subcontractor, so it then appears here. — *Source:* `supabase/migrations/20261029130000_two_person_identity.sql` · `"values (v_name, v_abn, 'organisation', 'subcontractor', 'active') returning id into v_pid;"`
- The **Contractor oversight** table shows, per subcontractor, workers, participants, screening or insurance gaps, open incidents, shifts and missing notes in the last 30 days, and liability shifts. It appears only when it has rows. — *Source:* `src/pages/NdisProviderAdmin.tsx` · `"{oversight.length > 0 && ("`

### Not available
> When the server refuses an action here, including an allocation to a subcontractor that isn't approved, the page shows only "Edge Function returned a non-2xx status code", not the reason (GAP-082). NDIS Providers opens without the sidebar; use your browser's Back button to leave it (GAP-078).
>
> A provider you create here with **Subcontractor (umbrella)** has no onboarding application behind it, so nothing stops a participant being allocated to it before PRTCAS has approved the business. For a care-provider subcontractor, use the provider record its approved application creates instead. (NEW-prtcas-operator-65)

### Related
- [Review a subcontractor's onboarding application](#review-a-subcontractors-onboarding-application)

### Help guide
```help-guide
id: op-allocate-participant
version: 1
keywords: [allocate participant, new provider, link login, providers and allocations, marketplace provider, external provider, end allocation, contractor oversight]
roles: [platform_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/ndis-providers
```

## Give the PRTCAS sign-off on a subcontractor shift

### What it's for
Record PRTCAS's half of the two sign-offs a subcontractor-delivered shift needs before it is billed.
A coordinator gives the other half. Once both are recorded, a completed shift is billed straight away.

### Who can do this
- PRTCAS operators: platform admins, and company admins of the PRTCAS workspace. Only they see **Authorise (PRTCAS)**, and the server refuses the PRTCAS sign-off from anyone else.
- A manager can open the page and give the coordinator sign-off, but not the PRTCAS one.
- The two sign-offs on a shift must come from two different people, and an auditor login can give neither.

### Before you start
- The shift was delivered by a subcontractor's worker and isn't staged as a subcontractor claim. Staged visits are signed in the claims list at the top of the same page.
- Check the row's amount and support item before you sign: your sign-off covers exactly those.

### Where
| You are | How to get there |
|---|---|
| Platform admin or PRTCAS company admin | Sidebar → **Finance** → **Subcontractor Claims** → **Shift authorisations** card. The link shows in both the PRTCAS and the tenant-admin view. |

Page: `/admin/subcontractor-claims`

### Steps
1. In the sidebar, under **Finance**, click **Subcontractor Claims**. `→ /admin/subcontractor-claims`
2. Scroll to **Shift authorisations** and find the shift. Each row shows the participant and worker, the date, the rostered times, the status, the amount and how it is worked out, and the NDIS support item.
3. Check the amount and the support item. A row that shows "· SC ✓" already has the coordinator's sign-off.
4. Click **Authorise (PRTCAS)**, or click **Reject** to refuse the shift.

### What you see after
- "PRTCAS sign-off recorded — a coordinator must sign next." — the row now shows the PRTCAS tick and waits for a coordinator.
- "Shift authorised — {amount} added to the week's draft invoice." — both sign-offs are in and the completed shift is billed on the week's draft invoice. "Shift authorised and billed {at amount} ({invoice number})." means it was billed on the invoice named in brackets.
- "Shift authorised. It hasn't been billed yet." — both sign-offs are in, but the shift isn't completed, so nothing was billed now.
- "Shift authorised, but it wasn't billed." — both sign-offs are in, but billing didn't happen. The reason shows under the message.
- "Shift authorisation rejected." — both sign-offs are cleared. The shift stays in the list marked **Rejected**, so it can be authorised later.
- "PRTCAS sign-off recorded, but the coordinator's earlier sign-off no longer counts." — the coordinator signed for something different from what the shift bills now, so a coordinator must sign again.

### If something goes wrong
| You see | What it means | What to do |
|---|---|---|
| "The amount changed since the list was loaded, so nothing was recorded." | The shift now bills a different amount from the one you were shown. The list has been refreshed. | Check the new amount, then sign or reject again. |
| "The support item changed since the list was loaded, so nothing was recorded." | The shift now bills on a different support item. The list has been refreshed. | Check the new support item, then sign or reject again. |
| "Nothing was recorded: the amount you were shown wasn't sent with your decision." | Your page is out of date. | Reload the page, check the amount, then sign again. |
| "The amount didn't load — reload the page before signing." | Shown on the row instead of an amount. The buttons stay greyed out, because you can't sign without seeing the amount. | Reload the page. |
| "This shift was already authorised." | Both sign-offs were already recorded. | Nothing to do. |
| "the same person cannot provide both authorization legs" | You already gave the coordinator sign-off on this shift. | Ask another PRTCAS operator to give the PRTCAS sign-off. |
| "Auditor logins can't sign off deliveries." | Your login holds the auditor role. | Use a login without the auditor role. |
| "You don't have permission to do that." | The server doesn't count your login as a PRTCAS operator, or the shift isn't in your workspace. | Ask a platform admin to check your role. |
| "The server didn't confirm the result — reload to check this shift." | The answer from the server was incomplete. | Reload the page and look at the shift. |
| "Couldn't load {list}" | The list of shifts didn't load. This is a loading error, not an empty list. | Click **Try again**. |

### Rules behind it
- Only a PRTCAS operator can give the PRTCAS sign-off. The **Authorise (PRTCAS)** button is shown only to them. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"if not public.is_prtcas_operator(v_uid) then"` ; `src/pages/SubcontractorClaims.tsx` · `"{!s.provider_done && isPrtcasOperator && ("` ; `src/hooks/use-prtcas-operator.ts` · `"return hasRole("platform_admin") || (hasRole("company_admin") && !!tenant?.is_platform);"`
- The same person can't give both sign-offs, and an auditor login can't give either. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"the same person cannot provide both authorization legs"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"raise exception 'auditor_login_cannot_sign'"`
- Your sign-off covers the amount and support item the row showed. If the shift now bills a different amount, to the cent, or on another item, nothing is recorded. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"raise exception 'amount_changed'"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"raise exception 'item_changed'"`
- If the coordinator signed for a different amount, unit or item, their sign-off is cleared and yours counts as the first. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"perform public._reset_shift_legs(_shift_id, 'amount_at_sign_off');"`
- With both sign-offs in, the shift is authorised, its unauthorised-subcontractor alert is resolved, and a completed shift is billed at once. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"resolution_notes = 'Shift authorized (coordinator + provider)'"` ; `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"v_bill := public.bill_completed_shift(_shift_id, v_uid);"`
- Reject clears both sign-offs, and the shift stays listed so a wrong rejection can be put right. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"Rejected shifts stay visible so a wrong rejection can be re-authorised."`
- A later change that would bill more, or on another unit or support item, clears both sign-offs. — *Source:* `docs/business-rules.md` · `"clears both sign-offs, whoever makes it"`
- Visits a subcontractor staged as claims aren't on this card; they are signed in the claims list above it. — *Source:* `src/pages/SubcontractorClaims.tsx` · `"Visits a subcontractor stages as claims are signed in the claims list above, not here."`
- The buttons are greyed out when the row shows no amount or no support item. — *Source:* `src/pages/SubcontractorClaims.tsx` · `"const blocked = authorize.isPending || amount.kind === "missing" || item.kind === "missing";"`
- Every sign-off and rejection is written to the audit log. — *Source:* `supabase/migrations/20261029120000_subcontractor_claim_two_legs.sql` · `"'shift_authorization_leg', 'client_shift'"`

### Not available
> A manager of the PRTCAS workspace can see this card and give the coordinator sign-off, but the PRTCAS sign-off needs a platform admin or a company admin of the PRTCAS workspace (GAP-032).

### Related
- [Approve or reject requests in PRTCAS Approvals](#approve-or-reject-requests-in-prtcas-approvals)

### Help guide
```help-guide
id: op-prtcas-signoff
version: 1
keywords: [prtcas sign off, authorise prtcas, subcontractor shift, shift authorisation, two sign-offs, authorise shift, sign off shift]
roles: [platform_admin, company_admin]
prtcasOnly: true
modules: []
surface: desktop
route: /admin/subcontractor-claims
```
