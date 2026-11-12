# Gap register

Things ProtectorCare does not do, does differently from what people expect, or shows in a misleading way.
A page that touches one of these cites its id (`GAP-nnn`) and follows the **Doc rule**. A page never
describes a gap as if it worked. The gap goes in a `Not available` callout, and the page says what to do
instead.

- **Citing a gap.** Write the id in the text, for example `(GAP-027)`, and list it in the page's front
  matter `gaps:`. The documentation test fails on an id that is not in this file or in a folder README.
- **New gaps.** A writer who finds a new one adds it to the "New gaps found" section of their folder
  `README.md` as `NEW-<folder-key>-<n>` (for example `NEW-worker-1`) and cites that id. They are
  collected here later; this file is changed only with the owner (decision D9).
- **Type:** **fix** = engineering follow-up; **decide** = owner decision; **explain** = by design, but
  people need it explained; **verify** = a map was unsure, so check the source before writing anything.
- "WP" names a work package of the documentation programme that fixes or handles the gap.

Ids GAP-097 to GAP-099 are not used.

## Organisation administration

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-001 | Settings → Team "Invite" sends nothing ("Email invites aren't enabled yet"). Self sign-up always creates a **new** organisation. There is no in-app way to add a new office login to an existing organisation. | Never promise staff invites. Explain what works: role changes for existing logins, and worker app invites. Say how to get a new office login per owner decision D1. | decide/fix |
| GAP-002 | Guide `invite-team-member` says "They get an email…". Guide `add-employee` points to it. | Fixed by WP2. | fix |
| GAP-003 | Guide `enable-module` says App Store is in the sidebar. It is in the footer menu. | Fixed by WP2. | fix |
| GAP-004 | IP allow-lists are not built, but the module description and the Apps & modules Enterprise card advertise them. | "Not available" callout only. | fix |
| GAP-005 | SSO **Enforce SSO** is not enforced. No code registers a SAML provider with the auth server, so SAML sign-in may fail. The SSO tab is shown on every plan. | Describe saving a configuration. Say plainly that Enforce does not block passwords and SAML may not start. | fix |
| GAP-006 | Admin → Permissions saves `role_permissions`, but nothing enforces them. | "Changing these has no effect today." | fix |
| GAP-007 | Enterprise → Field Permissions is a reference only. The Soft-Delete card claims admins can restore, but there is no control there. | Point to the Data Recycle Bin. | fix |
| GAP-008 | Field Visibility affects only Finance. | State "Finance only". | fix |
| GAP-009 | Enterprise posture "MFA — company admins (enforced at sign-in)" is misleading. | MFA is required only when the organisation policy says so. | fix |
| GAP-010 | Settings → Subscription & Billing "Recent Invoices" shows the organisation's own customer invoices, not ProtectorCare invoices. | ProtectorCare invoices are on Subscription → Invoices. | fix |
| GAP-011 | Control Wizard → Exit → Unsubscribe opens the email-unsubscribe page. | Cancel via Subscription → Manage billing & cancel. | fix |
| GAP-012 | Control Wizard "Create Organisation" and "Users & Permissions" just open `/settings`. | Do not document them as features. | fix |
| GAP-013 | The Delete organisation wizard mixes "permanently deleted" with "archived, retained 5 years". Deletion is written from the browser, and no server job was verified. | Describe the grace period and restore only. Do not promise permanent deletion timing. | verify/fix |
| GAP-014 | The 7-step GuidedOnboardingWizard is unreachable. | Do not document it. | fix |
| GAP-015 | Managers see dead-end links: footer App Store, the "Open Modules" and "Upgrade plan" buttons, Subscription & Billing buttons. Each silently redirects to `/dashboard`. | Manager Where rows: "Ask a company admin". | fix |
| GAP-016 | Missing sidebar links: company admins have none for Compliance register or Audit Reports; managers have none for Client Management, Rostering, Helpdesk, Billing Ops, Subcontractor Claims, Restricted payments, Reportable incidents, Ops Inbox, Worker support, Job board approvals, Form Submissions, Coordination. `/admin` is reachable only from the palette. `/requests` and `/maintenance` are unlinked. | Every Where row gives the real way in (Ctrl/Cmd+K, notification, Take me there). | fix/decide |
| GAP-017 | The "Compliance Docs" tile opens a policy-template store limited to verified registered providers. It is not tracking. | Tracking lives in Worker Docs and the Compliance register. | fix |
| GAP-018 | The Reporting module is described as NDIS and compliance reporting, but the page has commercial KPIs and a builder only. | List the data sources that actually exist. | fix |
| GAP-019 | The qualification grace was back-filled once. New employees have no grace. | The banner applies to older records only. | explain |
| GAP-020 | The Admin page is headed "Platform Admin" for tenant admins. The Modules tab is read-only. | Call it "the Admin page". Switching modules is in App Store. | fix |
| GAP-021 | The Demo Data card is hidden in production. | Clear demo data from the banner. | explain |
| GAP-022 | The currency list offers non-AUD currencies, while billing is AUD. | Do not suggest other currencies are supported for billing. | fix |

## Day-to-day operations

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-023 | Guides say "In the left sidebar, open Client Management/Helpdesk", which is false for managers. | Fixed by WP2. | fix |
| GAP-024 | Viewers see tiles that bounce them back. Time Off and Attendances are only in the HR group. | `staff-employee/what-you-can-open.md` lists what works. | fix |
| GAP-025 | `/timesheets` is project time tracking, not care-shift timesheets. | State it on both pages. | explain |
| GAP-026 | Sidebar "Accounting" opens "Finance"; "Leave Management" opens "Time Off". | Name both in Where rows. | explain |
| GAP-027 | There is no direct PRODA lodgement. Support at Home claims are staged with a DRAFT CSV format, and **Mark submitted (staged)** sends nothing to Services Australia. | "Not available" callouts. Never say "lodge". | explain/fix |
| GAP-028 | Aged-care plan upload still says "Home Care Package" / "HCP Level". | Describe the labels as shown, and note that Support at Home replaced HCP. | fix |
| GAP-029 | BR-1 says managers can add a subcontractor, but the UI is admin-only. | Document admin-only. | decide |
| GAP-030 | An empty week can be published from the Daily view. | Do not claim the server refuses an empty week. | fix |
| GAP-031 | `screens.json` is empty, so there are no written answers for anyone. | Do not mention screenshot answers until captured. | fix (owner logins) |
| GAP-032 | The PRTCAS leg of a subcontractor sign-off can only be given by PRTCAS. | Explain the two-person rule. | explain |
| GAP-033 | Remittance payments and payee release need an MFA-verified Tier 2 session, while MFA is optional by default. | "Turn on MFA first" in Before you start. | explain |
| GAP-034 | The Assign Workers icon has no label. | Describe it as "the person-plus icon". | fix |
| GAP-035 | Rostering "Roster a shift" navigates away to the Schedule. | Describe as is. | fix |
| GAP-036 | A manager cannot complete a shift the worker never checked into. | State it. | decide |
| GAP-037 | The Communications page title is "Communications \| ERP". | — | fix |
| GAP-038 | `/worker` needs the employee role, so managers without it are redirected. | State it. | explain |

## Worker

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-039 | Guide `mobile-my-details` is out of date: details are now editable. | Fixed by WP2. | fix |
| GAP-040 | Phone expense claims have no receipt upload and no date field, yet show "receipt required". | Never tell PIN-only workers to attach a receipt on the phone. | fix |
| GAP-041 | The help assistant on `/worker` answers nothing. | Fixed by WP1b and WP9. | fix |
| GAP-042 | Raw refusal codes appear on the phone: `manual_entry_window`, `overlapping_entry`, `invalid_times`, `overlapping_leave`, `invalid_dates`, `past_dates`, `invalid_type`, `invalid_category`, `invalid_amount`, `invalid_super_pct`, `invalid_bsb`, `invalid_account_number`, `no_changes`, `empty_message`, `message_too_long`, `not_a_participant`, `not_available_in_subcontractor_space`. Offer refusals show lowercase server sentences. | Error tables list the raw code with its meaning (the code is what people see). | fix |
| GAP-043 | The offline banner implies everything queues, but check-in and Submit & check out need a connection. | State exactly what queues. | fix |
| GAP-044 | There is no "Forgot PIN" or "Forgot password" on `/m/login`. | Ask your manager for a new invite link. Workers with a staff login reset on `/login`. | fix |
| GAP-045 | The phone app is phone-only (iPad and desktop are redirected to `/login`). | State it. | decide |
| GAP-046 | Web leave balances are probably 0, because the query lacks `hire_date` and `schads_employment_type`. | Do not quote web balances until verified or fixed. | verify/fix |
| GAP-047 | Leave types differ: phone has Annual/Personal/FDV; web has five types. | Table of both. | fix |
| GAP-048 | Phone unavailability is one-off and all-day, with no remove. | Point to the web Availability tab for the rest. | fix |
| GAP-049 | The web readiness "Documents tab" upload does not clear the screening item. | Say what clears it (staff record screening; current qualifications). | fix |
| GAP-050 | Web My Skills reads `carer_skills`; the phone uses `employee_qualifications`. There is no web qualification upload. | Phone for qualifications. | fix |
| GAP-051 | Worker `help-content.ts` labels have drifted. | Fixed by WP9. | fix |
| GAP-052 | The 24-hour bank/super cancel is available on the web only. | State it. | fix |
| GAP-053 | Weekly timesheet submit is web-only. Whether payroll needs it is unknown. | Do not promise either way. | verify |
| GAP-054 | Web "Link This Account" may fail under RLS. | Document the automatic link at sign-in; mention the button only if verified. | verify |
| GAP-055 | ModuleDisabled shows admin buttons to workers (same as GAP-015). | — | fix |
| GAP-056 | Settings shows "Subscription & Billing" to employees. | Do not document it for workers. | fix |
| GAP-057 | "Pending Compliance" means shifts awaiting completion, not documents. | Explain. | fix |
| GAP-058 | Sleepover log, support requests, referrals and pay flags are web-only. | State "web only". | explain |
| GAP-059 | Subcontractor-space workers see the raw `not_available_in_subcontractor_space`. | Explain in `worker/subcontractor-space-workers.md`. | fix |

## External organisations

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-060 | Registered providers are sent to `/pricing` (the participant page), not `/software/pricing`, and the saved details are not shown. | Do not promise a prefilled plan chooser. | fix |
| GAP-061 | A plan manager approved without an NDIS registration ID cannot add one, but export requires it. | "Contact Protector & Care". | fix |
| GAP-062 | PM and SC firms have no compliance renewal after approval, yet they are auto-suspended on expiry. A provider renewal does not reinstate a suspended firm either. | Explain suspension and that PRTCAS must re-approve. | fix |
| GAP-063 | The copy says reminders at 90/30/7 days, but the job also reminds at 1 day. | Document 90/30/7/1. | fix |
| GAP-064 | These personas had no guides (fixed here). Provider applicants get no help button. | D3. | decide |
| GAP-065 | Rejected applicants keep the help panel (status `suspended`). | Do not claim they lose help. | fix |
| GAP-066 | PM-only firms have no Home, so family requests and the work queue are unreachable. | State it. | fix |
| GAP-067 | Tenant-less logins cannot open `/settings`: no in-app password change or MFA. | Forgot password route. | fix |
| GAP-068 | Space subcontractors have no Organisation nav. `/entity` shows SC sections to providers. | Link `/entity?s=organisation` for contact details. | fix |
| GAP-069 | Raw codes appear on provider booking. Cancel uses a browser prompt. | Error table with codes. | fix |
| GAP-070 | The 18%/82% fee is hard-coded in copy while rows show the stored `platform_fee_pct`. | "The retention shown on each row". Owner to confirm. | decide |
| GAP-071 | `/provider-portal/api` is useless for space owners, and its label does not match. | Reference only. | fix |
| GAP-072 | Approved PM/SC workspaces may hit the 30-day trial lock. | Verify with the owner before writing. | verify |
| GAP-073 | The e-sign page has no link back. | "Return to the onboarding tab and refresh". | fix |
| GAP-074 | `/m/c` and `/coordination` are for in-tenant coordinators, not SC firm members. | Clarify. | explain |
| GAP-075 | `docs/subcontractor-onboarding-spec.md` is labelled draft although it is built. | Never cite it as a user-facing source. | fix |

## PRTCAS operator and portals

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-076 | Admin → Tenants probably shows only the operator's own tenant (RLS) and is read-only. | Use Tenant billing, NDIS Providers or the audit tenant picker instead. | verify/fix |
| GAP-077 | Admin → Plan "Set to …" changes only the signed-in tenant. | State it. | fix |
| GAP-078 | `/admin/ndis-providers` has no AppLayout. | "Use Back". | fix |
| GAP-079 | The Tenant email domains link shows to a PRTCAS company_admin, but the page is platform_admin-only. | State it. | fix |
| GAP-080 | Many platform features are platform_admin-only, while the support@ claim grants only company_admin. | Table of who can do what. | decide |
| GAP-081 | Support inbox has no assign, no search and a 200-request cap. Closed is final. A `?ticket=` link to a resolved request opens under the Open filter. | State each. | fix |
| GAP-082 | create-auditor and ndis-admin errors appear as "Edge Function returned a non-2xx status code". | List the generic message and its likely causes. | fix |
| GAP-083 | Family "Request Access" shows no confirmation when pending. Its errors appear generic. | "Your provider reviews it; nothing appears on screen yet". | fix |
| GAP-084 | Family Support Chat goes to Live Chat with no module check. | Tell providers to switch Live Chat on, or chats go unseen. | fix |
| GAP-085 | Portal "Get help" needs the provider's Helpdesk. | State it. | explain |
| GAP-086 | Portal logins have no help assistant. | By design. | explain |
| GAP-087 | The Access & roles matrix and the Launch Checklist are static text. | Say so. | fix |
| GAP-088 | Audit exports are CSV only. | — | explain |
| GAP-089 | Sales enquiries show raw `note_too_long` and `enquiry_not_found`. Auditor confirm/revoke show raw English errors. | Error tables. | fix |

## Help system

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-090 | The capture script lets every POST `/rest/v1/rpc/*` through, including write RPCs. | Fixed by WP16 (read-RPC allow-list). | fix |
| GAP-091 | The capture manifest and tests use `?section=`, but the app reads `?s=`. | WP16. | fix |
| GAP-092 | The capture README leaves out the allowlist regeneration step. `HELP_CAPTURE_*` is not in `.env.example`. | WP16. | fix |
| GAP-093 | The guide version-bump rule is not enforced. | WP1a lock test. | fix |
| GAP-094 | A catalogue over 80 entries gives a 400 and a generic error. | WP1b top-40. | fix |
| GAP-095 | `invalid_help_request` is not a known code, so it shows as "Something went wrong…". | Add to `ai-errors.ts` (WP1b). | fix |
| GAP-096 | `src/components/worker/help-content.ts` is untested. | WP9. | fix |

## Not mapped

| ID | Gap | Doc rule | Type |
|---|---|---|---|
| GAP-100 | Areas no persona map covers: the coordinator phone app `/m/c`, Sales & CRM modules, Projects, Fleet, Supplies & Inventory, Purchase Orders, Field Service, Appointments, Appraisals, Worker Training (`/elearning`), U-Sign envelopes for staff, Workflows, AI Agents, AI Form Generation, AI Assistant, Live Chat (as a module), Email/SMS marketing, Recruitment (only the `create-job-position` guide exists), Staff Referrals (`/hr/referrals`), Laya review queue. | No pages, and no guides other than the existing `create-job-position`, until the area has been mapped. | — |
